// The guard hooks' shared reader (Dec 12). Claude Code runs each hook before a Bash or PowerShell call, with the call as
// JSON on stdin; exit 2 refuses it and shows stderr to the model, any other exit lets it through. So every hook fails
// closed: whatever it can't read is refused. They are tripwires against mistakes, not a wall: a command inside a script
// file gets past them, and that's accepted.
//
// `parse` splits a command into what the hooks read: simple commands (split on ; && || | & and newlines outside quotes),
// the inner text of `cmd /c`, `bash -c`, `powershell -Command` (and -EncodedCommand), `$(...)`, backticks in Bash and
// script blocks in PowerShell, recursively; and as code, never split into words, what `node -e` and `python -c` run and
// every heredoc's or here-string's body (whose lines are read as commands too: a refusal is the safe side). Plain
// TypeScript Node runs as is (type stripping): no enums, no parameter properties, no dependencies.

import { fileURLToPath } from 'node:url';

export type Tool = 'Bash' | 'PowerShell';
export type Mode = 'bash' | 'pwsh' | 'cmd';

export interface HookInput {
  tool: Tool;
  command: string;
  /** True when a subagent made the call: the input carries `agent_id` or `agent_type` (any value). */
  subagent: boolean;
  /** The session's folder, from the input's `cwd`. */
  cwd?: string;
  /** The repo's root: $CLAUDE_PROJECT_DIR, which `run` adds; tests pass it. */
  projectDir?: string;
  /** Whether a path names an existing file or folder; tests pass their own, the hooks read the disk (never write). */
  exists?: (path: string) => boolean;
  /** A text file's contents (a throw when it can't be read); tests pass their own, the hooks read the disk (never write). */
  readText?: (path: string) => string;
}

export type Check = (input: HookInput) => string | null;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The hook's input, or a throw for anything malformed: the caller refuses on a throw. */
export function readInput(text: string): HookInput {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('the input is not JSON');
  }
  if (!isRecord(data)) throw new Error('the input is not a JSON object');
  const tool = data['tool_name'];
  if (tool !== 'Bash' && tool !== 'PowerShell') {
    throw new Error(`a tool these hooks don't read: ${typeof tool === 'string' ? tool : typeof tool}`);
  }
  const toolInput = data['tool_input'];
  if (!isRecord(toolInput)) throw new Error('no tool_input');
  const command = toolInput['command'];
  if (typeof command !== 'string') throw new Error('tool_input.command is not a string');
  checkSize(command);
  const input: HookInput = { tool, command, subagent: 'agent_id' in data || 'agent_type' in data };
  const cwd = data['cwd'];
  if (typeof cwd === 'string') input.cwd = cwd;
  return input;
}

/** What the hooks read. */
export interface Cmd {
  /**
   * 'command': one simple command, its words unquoted. 'code': text a command runs as a script (node -e, python -c, a
   * heredoc's or here-string's body), not split into words. 'source': a whole text that was split (the command itself and
   * every inner one), for rules that span a pipe.
   */
  kind: 'command' | 'code' | 'source';
  raw: string;
  words: string[];
  mode: Mode;
  /** A command `xargs` or `find -exec` runs: it gets more arguments than its words show. */
  fed?: boolean;
  /** For each word, whether it began with a quote or an escape (a command name written so is a word, not a name). */
  quoted?: boolean[];
  /** Where the command's output is redirected (`> x`, `2>>log`), taken out of its words. */
  outputs?: string[];
  /**
   * How far in it runs: one for each substitution, inner shell or bash `( ... )` around it. A `cd` lasts only for later
   * commands at its own depth or deeper (an approximation on the safe side: `(cd a); (b)` reads b as after the cd).
   */
  nest?: number;
}

/**
 * An unquoted redirection, with its target attached or to come: `>`, `>>`, `<`, `2>`, `2>&1`, `&>`, `*>`, `n>&m`,
 * `>out.txt`, `2>$null`. Group 2 is the operator, group 3 the attached target.
 */
const REDIRECT = /^(\d*|&|\*)(>>?|<)(.*)$/;
/** In Bash `*` is a glob, never part of a redirection: `git add *>/dev/null` stages `*`. */
const BASH_REDIRECT = /^(\d*|&)(>>?|<)(.*)$/;
/** What a word may hold when a `>` or `<` follows it and still be part of the redirection (`2>`, `&>`, `*>` in PowerShell). */
const REDIRECT_PREFIX: Record<Mode, RegExp> = { bash: /^(\d+|&)$/, pwsh: /^(\d+|&|\*)$/, cmd: /^\d+$/ };
/** Spaces PowerShell splits words on beyond the ASCII ones. */
const UNICODE_SPACES = /[\u00a0\u1680\u2000-\u200b\u202f\u205f\u3000\ufeff]/g;

const MAX_DEPTH = 16;

/** The longest command the hooks read; a longer one is refused as too long to check. */
export const MAX_BYTES = 256 * 1024;

function checkSize(command: string): void {
  if (Buffer.byteLength(command, 'utf8') > MAX_BYTES) throw new Error('the command is too long to check (over 256 KB)');
}

/** Everything in `command` the hooks read: its simple commands, inner commands, code and sources. */
export function parse(command: string, tool: Tool): Cmd[] {
  checkSize(command);
  const out: Cmd[] = [];
  parseText(command, tool === 'PowerShell' ? 'pwsh' : 'bash', out, 0);
  return out;
}

/** The command split into simple commands, inner ones and heredoc bodies included, as text. */
export function segments(command: string, tool: Tool = 'Bash'): string[] {
  return parse(command, tool)
    .filter((cmd) => cmd.kind !== 'source')
    .map((cmd) => cmd.raw);
}

function parseText(text: string, mode: Mode, out: Cmd[], depth: number): void {
  if (depth > MAX_DEPTH) throw new Error('commands nested too deep to read');
  out.push({ kind: 'source', raw: text, words: [], mode });
  new Lexer(text, mode, out, depth).run(0, null);
}

/** Script text: kept whole, and each string literal in it read as a command too (`execSync('rm -rf x')`). */
function addCode(code: string, mode: Mode, out: Cmd[], depth: number): void {
  if (depth > MAX_DEPTH) throw new Error('commands nested too deep to read');
  out.push({ kind: 'code', raw: code, words: [], mode });
  for (const inner of stringLiterals(code)) {
    if (/\s/.test(inner)) parseText(inner, 'bash', out, depth + 1);
  }
}

/**
 * The '...', "..." and `...` literals in script text, in one pass (no regex, so a long text of unclosed quotes stays
 * linear): a quote with no close on its line is skipped, and so is every later quote of its kind on that line.
 */
export function stringLiterals(code: string): string[] {
  const found: string[] = [];
  const deadUntil: Record<string, number> = { "'": -1, '"': -1, '`': -1 };
  let i = 0;
  while (i < code.length) {
    const q = code.charAt(i);
    if ((q !== "'" && q !== '"' && q !== '`') || i < (deadUntil[q] ?? -1)) {
      i++;
      continue;
    }
    let j = i + 1;
    let inner = '';
    let closed = false;
    while (j < code.length) {
      const ch = code.charAt(j);
      if (ch === '\\' && j + 1 < code.length) {
        inner += code.charAt(j + 1);
        j += 2;
        continue;
      }
      if (ch === q) {
        closed = true;
        break;
      }
      if (q !== '`' && (ch === '\n' || ch === '\r')) break;
      inner += ch;
      j++;
    }
    if (closed) {
      found.push(inner);
      i = j + 1;
    } else {
      deadUntil[q] = j;
      i++;
    }
  }
  return found;
}

/** The index of the end of the line `i` is on (a \n, a lone \r, or the text's end). */
function lineEnd(text: string, i: number): number {
  let j = i;
  while (j < text.length && text.charAt(j) !== '\n' && text.charAt(j) !== '\r') j++;
  return j;
}

class Lexer {
  text: string;
  mode: Mode;
  out: Cmd[];
  depth: number;
  words: string[] = [];
  word = '';
  inWord = false;
  segStart = 0;
  heredocs: { delim: string; strip: boolean }[] = [];
  /** Bash `<<<`: the next word is text fed to the command, read as a body rather than as an argument. */
  hereStringNext = false;
  hereStrings: string[] = [];
  /** The segment being ended is piped into the next one (a single `|`). */
  pipeNext = false;
  /** The last segment, when it was piped into the one being read. */
  pipedFrom: Cmd | null = null;
  /** The word being read began with a quote or an escape: it is never a redirection, and never a bare name. */
  startQuoted = false;
  /** For each of `words`, whether it began quoted. */
  quotedFlags: boolean[] = [];
  /** The last word was a redirection with its target still to come (`2> /dev/null`, `> out.txt`). */
  targetNext: 'out' | 'in' | null = null;
  /** Where this segment's output goes (`> x`, `2>>log`, `*> $null`): kept for the download rule, never an argument. */
  outputs: string[] = [];
  /** Bash `(` opened and not yet closed in this text. */
  parens = 0;

  constructor(text: string, mode: Mode, out: Cmd[], depth: number) {
    if (depth > MAX_DEPTH) throw new Error('commands nested too deep to read');
    // PowerShell reads curly quotes as quotes and Unicode spaces (NBSP and the like) as spaces. Each is one UTF-16 unit,
    // so the text keeps its length and every index into it stays right.
    this.text = mode === 'pwsh' ? text.replace(/[\u2018\u2019\u201a\u201b]/g, "'").replace(/[\u201c\u201d\u201e]/g, '"').replace(UNICODE_SPACES, ' ') : text;
    this.mode = mode;
    this.out = out;
    this.depth = depth;
  }

  at(i: number): string {
    return this.text.charAt(i);
  }

  add(chars: string): void {
    this.word += chars;
    this.inWord = true;
  }

  endWord(): void {
    if (this.inWord) {
      const word = this.word;
      const redirect = this.startQuoted ? null : (this.mode === 'bash' ? BASH_REDIRECT : REDIRECT).exec(word);
      if (this.hereStringNext) {
        this.hereStrings.push(word);
        this.hereStringNext = false;
      } else if (this.targetNext !== null) {
        if (this.targetNext === 'out') this.outputs.push(word);
        this.targetNext = null;
      } else if (redirect !== null) {
        // A redirection is never an argument: `git checkout main 2>&1` names one branch, not a path.
        const [, , op = '', target = ''] = redirect;
        if (target === '') this.targetNext = op.startsWith('<') ? 'in' : 'out';
        else if (!op.startsWith('<') && !target.startsWith('&')) this.outputs.push(target);
      } else {
        this.words.push(word);
        this.quotedFlags.push(this.startQuoted);
      }
    }
    this.word = '';
    this.inWord = false;
  }

  endSegment(end: number, next: number): void {
    this.endWord();
    this.hereStringNext = false;
    this.targetNext = null;
    let cmd: Cmd | null = null;
    if (this.words.length > 0) {
      const raw = this.text.slice(this.segStart, end).trim();
      // cmd reads switches glued to a name (`rd/s/q`, `del/q`) as switches.
      const glued = this.mode === 'cmd' ? /^([A-Za-z]+)(\/.+)$/.exec(this.words[0] ?? '') : null;
      if (glued !== null) {
        const switches = (glued[2] ?? '').split('/').filter((part) => part !== '').map((part) => `/${part}`);
        this.words = [glued[1] ?? '', ...switches, ...this.words.slice(1)];
        this.quotedFlags = [false, ...switches.map(() => false), ...this.quotedFlags.slice(1)];
      }
      cmd = { kind: 'command', raw, words: this.words, mode: this.mode, quoted: this.quotedFlags, nest: this.depth + this.parens };
      if (this.outputs.length > 0) cmd.outputs = this.outputs;
      this.out.push(cmd);
      expand(cmd, this.out, this.depth);
      if (this.pipedFrom !== null) fedByPipe(this.pipedFrom, cmd, this.out, this.depth);
    }
    for (const text of this.hereStrings) this.body(text);
    this.hereStrings = [];
    this.pipedFrom = this.pipeNext ? cmd : null;
    this.pipeNext = false;
    this.words = [];
    this.quotedFlags = [];
    this.outputs = [];
    this.segStart = next;
  }

  /** Reads `$(...)` or backticks from `from` (just past the opener) as commands of their own; returns the index past it. */
  substitute(from: number, close: ')' | '`'): number {
    const end = new Lexer(this.text, this.mode, this.out, this.depth + 1).run(from, close);
    const inner = this.text.slice(from, Math.max(from, end - 1));
    this.out.push({ kind: 'source', raw: inner, words: [], mode: this.mode });
    return end;
  }

  /**
   * A heredoc's body and a here-string's: code, and each line read as commands on its own, so an apostrophe in one line
   * of a message can't hide the lines after it.
   */
  body(text: string): void {
    addCode(text, this.mode, this.out, this.depth + 1);
    for (const line of text.split(/\r\n|\r|\n/)) parseText(line, this.mode, this.out, this.depth + 1);
  }

  /** True when only spaces or tabs stand between `from` and the end of the line: a here-string's opener. */
  hereStringOpens(from: number): boolean {
    let j = from;
    while (this.at(j) === ' ' || this.at(j) === '\t') j++;
    return this.at(j) === '\n' || this.at(j) === '\r';
  }

  /** Bash's heredoc bodies, read from `i` (the start of the line after the one that named them); returns where they end. */
  readHeredocs(i: number): number {
    const text = this.text;
    for (const { delim, strip } of this.heredocs) {
      const lines: string[] = [];
      while (i < text.length) {
        const nl = text.indexOf('\n', i);
        const end = nl < 0 ? text.length : nl;
        const line = text.slice(i, end).replace(/\r$/, '');
        i = nl < 0 ? text.length : nl + 1;
        if ((strip ? line.replace(/^\t+/, '') : line) === delim) break;
        lines.push(line);
      }
      this.body(lines.join('\n'));
    }
    this.heredocs = [];
    return i;
  }

  /** Bash `"..."` from `from` (past the quote): backslash escapes and substitutions inside; returns the index past it. */
  bashDouble(from: number): number {
    let j = from;
    while (j < this.text.length) {
      const ch = this.at(j);
      if (ch === '"') return j + 1;
      if (ch === '\\' && j + 1 < this.text.length) {
        const n = this.at(j + 1);
        if ('"$`\\\n'.includes(n)) {
          if (n !== '\n') this.add(n);
        } else this.add(ch + n);
        j += 2;
        continue;
      }
      if (ch === '$' && this.at(j + 1) === '(') {
        const end = this.substitute(j + 2, ')');
        this.add(this.text.slice(j, end));
        j = end;
        continue;
      }
      if (ch === '`') {
        const end = this.substitute(j + 1, '`');
        this.add(this.text.slice(j, end));
        j = end;
        continue;
      }
      this.add(ch);
      j++;
    }
    this.inWord = true;
    return j;
  }

  /** PowerShell `"..."`: backtick escapes, `""` for a quote and `$(...)` inside. */
  pwshDouble(from: number): number {
    let j = from;
    while (j < this.text.length) {
      const ch = this.at(j);
      if (ch === '"') {
        if (this.at(j + 1) === '"') {
          this.add('"');
          j += 2;
          continue;
        }
        return j + 1;
      }
      // PowerShell 7's `u{6d} is any character: kept as written, so the word stays unreadable (T6).
      if (ch === '`' && this.at(j + 1) === 'u' && this.at(j + 2) === '{') {
        this.add('`u');
        j += 2;
        continue;
      }
      if (ch === '`' && j + 1 < this.text.length) {
        this.add(this.at(j + 1));
        j += 2;
        continue;
      }
      if (ch === '$' && this.at(j + 1) === '(') {
        const end = this.substitute(j + 2, ')');
        this.add(this.text.slice(j, end));
        j = end;
        continue;
      }
      this.add(ch);
      j++;
    }
    this.inWord = true;
    return j;
  }

  /** Reads from `start` until `closer` (unmatched) or the end; returns the index past what it read. */
  run(start: number, closer: ')' | '`' | null): number {
    const text = this.text;
    const mode = this.mode;
    let i = start;
    this.segStart = start;
    while (i < text.length) {
      const c = this.at(i);
      const next = this.at(i + 1);
      if (closer === '`' && c === '`') {
        this.endSegment(i, i + 1);
        return i + 1;
      }
      if (closer === ')' && c === ')' && this.parens === 0) {
        this.endSegment(i, i + 1);
        return i + 1;
      }
      if (!this.inWord) {
        this.startQuoted =
          mode === 'bash' ? c === "'" || c === '"' || c === '\\' || (c === '$' && next === "'") : mode === 'pwsh' ? c === "'" || c === '"' || c === '`' || (c === '@' && (next === "'" || next === '"')) : c === '"' || c === '^';
      }
      // A comment runs to the end of its line, apostrophes and all.
      if (c === '#' && !this.inWord && mode !== 'cmd') {
        const end = lineEnd(text, i);
        this.endSegment(i, end);
        i = end;
        continue;
      }
      if (mode === 'bash') {
        if (c === '\\') {
          if (next === '\r' && this.at(i + 2) === '\n') i += 3;
          else {
            if (next !== '\n' && next !== '\r' && next !== '') this.add(next);
            i += 2;
          }
          continue;
        }
        if (c === '<' && next === '<' && this.at(i + 2) === '<') {
          this.endWord();
          this.hereStringNext = true;
          i += 3;
          continue;
        }
        if (c === "'") {
          const end = text.indexOf("'", i + 1);
          const stop = end < 0 ? text.length : end;
          this.add(text.slice(i + 1, stop));
          i = stop + 1;
          continue;
        }
        if (c === '$' && next === "'") {
          let j = i + 2;
          while (j < text.length && this.at(j) !== "'") j += this.at(j) === '\\' && j + 1 < text.length ? 2 : 1;
          this.add(ansiC(text.slice(i + 2, j)));
          this.inWord = true;
          i = j + 1;
          continue;
        }
        if (c === '"') {
          i = this.bashDouble(i + 1);
          continue;
        }
        if (c === '$' && next === '(') {
          const end = this.substitute(i + 2, ')');
          this.add(text.slice(i, end));
          i = end;
          continue;
        }
        if (c === '$' && next === '{') {
          const end = text.indexOf('}', i);
          const stop = end < 0 ? text.length : end + 1;
          this.add(text.slice(i, stop));
          i = stop;
          continue;
        }
        if (c === '`') {
          const end = this.substitute(i + 1, '`');
          this.add(text.slice(i, end));
          i = end;
          continue;
        }
        if (c === '<' && next === '<' && this.at(i + 2) !== '<') {
          let j = i + 2;
          let strip = false;
          if (this.at(j) === '-') {
            strip = true;
            j++;
          }
          while (this.at(j) === ' ' || this.at(j) === '\t') j++;
          let delim = '';
          while (j < text.length && !/[\s;&|<>()]/.test(this.at(j))) {
            const ch = this.at(j);
            if (ch === "'" || ch === '"') {
              const end = text.indexOf(ch, j + 1);
              const stop = end < 0 ? text.length : end;
              delim += text.slice(j + 1, stop);
              j = stop + 1;
            } else if (ch === '\\') {
              delim += this.at(j + 1);
              j += 2;
            } else {
              delim += ch;
              j++;
            }
          }
          if (delim !== '') this.heredocs.push({ delim, strip });
          this.endWord();
          i = j;
          continue;
        }
        if (c === '(' || c === ')') {
          // The segment before ends at its own depth, so a command inside `( ... )` is read as one level in.
          this.endSegment(i, i + 1);
          if (c === '(') this.parens++;
          else if (this.parens > 0) this.parens--;
          i++;
          continue;
        }
      } else if (mode === 'pwsh') {
        if (c === '`' && next === 'u' && this.at(i + 2) === '{') {
          this.add('`u');
          i += 2;
          continue;
        }
        if (c === '`') {
          if (next === '\r' && this.at(i + 2) === '\n') i += 3;
          else {
            if (next !== '\n' && next !== '') this.add(next);
            i += 2;
          }
          continue;
        }
        if (c === '@' && (next === "'" || next === '"') && this.hereStringOpens(i + 2)) {
          const eol = lineEnd(text, i);
          const from = eol + (this.at(eol) === '\r' && this.at(eol + 1) === '\n' ? 2 : 1);
          const closeAt = text.indexOf(`\n${next}@`, from - 1);
          const stop = closeAt < 0 ? text.length : closeAt;
          const inner = text.slice(from, stop).replace(/\r$/, '');
          this.add(inner);
          this.body(inner);
          i = closeAt < 0 ? text.length : closeAt + 3;
          continue;
        }
        // `(...)` and `@(...)`: what's inside runs as commands of its own; the word keeps it as written.
        if (c === '(') {
          const end = this.substitute(i + 1, ')');
          this.add(text.slice(i, end));
          i = end;
          continue;
        }
        if (c === "'") {
          let j = i + 1;
          while (j < text.length) {
            if (this.at(j) === "'") {
              if (this.at(j + 1) === "'") {
                this.add("'");
                j += 2;
                continue;
              }
              break;
            }
            this.add(this.at(j++));
          }
          this.inWord = true;
          i = j + 1;
          continue;
        }
        if (c === '"') {
          i = this.pwshDouble(i + 1);
          continue;
        }
        if (c === '$' && next === '(') {
          const end = this.substitute(i + 2, ')');
          this.add(text.slice(i, end));
          i = end;
          continue;
        }
        if (c === '$' && next === '{') {
          const end = text.indexOf('}', i);
          const stop = end < 0 ? text.length : end + 1;
          this.add(text.slice(i, stop));
          i = stop;
          continue;
        }
        // Script blocks (`& { ... }`, `ForEach-Object { ... }`) are read as commands of their own.
        if (c === '{' || c === '}') {
          this.endSegment(i, i + 1);
          i++;
          continue;
        }
      } else {
        if (c === '^') {
          if (next !== '') this.add(next);
          i += 2;
          continue;
        }
        // cmd runs `( ... )` as a block: its parentheses are never part of a word (`(rd /s /q src)` runs rd).
        if (c === '(' || c === ')') {
          this.endSegment(i, i + 1);
          i++;
          continue;
        }
        if (c === '"') {
          const end = text.indexOf('"', i + 1);
          const stop = end < 0 ? text.length : end;
          this.add(text.slice(i + 1, stop));
          i = stop + 1;
          continue;
        }
      }
      if (c === '\n' || (c === '\r' && next !== '\n')) {
        this.endSegment(i, i + 1);
        i++;
        if (this.heredocs.length > 0) {
          i = this.readHeredocs(i);
          this.segStart = i;
        }
        continue;
      }
      if (c === ';') {
        this.endSegment(i, i + 1);
        i++;
        continue;
      }
      if (c === '|') {
        const step = next === '|' ? 2 : 1;
        this.pipeNext = step === 1;
        this.endSegment(i, i + step);
        i += step;
        continue;
      }
      // An unquoted `>` or `<` ends the word before it and starts a redirection, as the shells read it: `rm>x -rf dist`
      // runs rm, and `git add -A>/dev/null` is `git add -A`. Only `2`, `&` (and `*` in PowerShell) stay with it.
      if (c === '>' || c === '<') {
        if (this.inWord && (this.startQuoted || !REDIRECT_PREFIX[mode].test(this.word))) this.endWord();
        if (!this.inWord) this.startQuoted = false;
        let j = i + 1;
        let op = c;
        if (c === '>' && this.at(j) === '>') {
          op += '>';
          j++;
        }
        if (this.at(j) === '&' && /[\d-]/.test(this.at(j + 1))) {
          op += '&';
          j++;
          while (/\d/.test(this.at(j))) op += this.at(j++);
          if (this.at(j) === '-') op += this.at(j++);
        }
        this.add(op);
        this.endWord();
        i = j;
        continue;
      }
      if (c === '&') {
        if (next === '&') {
          this.endSegment(i, i + 2);
          i += 2;
          continue;
        }
        // A redirection (`2>&1`, `&>file`), not a separator.
        const prev = this.at(i - 1);
        if (this.inWord && (prev === '>' || prev === '<')) {
          this.add(c);
          i++;
          continue;
        }
        if (next === '>') {
          this.add(c);
          i++;
          continue;
        }
        this.endSegment(i, i + 1);
        i++;
        continue;
      }
      if (c === ' ' || c === '\t' || c === '\r') {
        this.endWord();
        i++;
        continue;
      }
      this.add(c);
      i++;
    }
    this.endSegment(text.length, text.length);
    if (this.heredocs.length > 0) this.readHeredocs(text.length);
    return text.length;
  }
}

/** baseName's answers by word: the hooks ask it many times a command, and a long call repeats few words. */
const baseNames = new Map<string, string>();

/** A command's name as the hooks compare it: lower case, no folder, no `.exe`. */
export function baseName(word: string | undefined): string {
  if (word === undefined) return '';
  const known = baseNames.get(word);
  if (known !== undefined) return known;
  const name = readBaseName(word);
  // Bounded, so a call of many different words can't grow it without end.
  if (baseNames.size >= 4096) baseNames.clear();
  baseNames.set(word, name);
  return name;
}

function readBaseName(word: string): string {
  const lower = word.toLowerCase();
  // `& $env:ComSpec /c ...` and `%ComSpec% /c ...` run cmd.
  if (lower === '$env:comspec' || lower === '%comspec%' || lower === '${env:comspec}') return 'cmd';
  const last = lower.split(/[\\/]/).pop() ?? '';
  return last.replace(/\.(exe|cmd|bat|ps1)$/, '');
}

const PREFIXES = new Set(['{', '(', '!', 'then', 'do', 'else', 'elif', 'if', 'while', 'until', 'exec', 'builtin', 'nohup', 'call', '.', '&']);

/**
 * Commands that run the command after them, each with its own options that take a value (`timeout -s KILL 5 rm x`):
 * read past, so a refusal still refuses after them.
 */
const RUNNERS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['timeout', new Set(['-s', '--signal', '-k', '--kill-after'])],
  ['nice', new Set(['-n', '--adjustment'])],
  ['time', new Set(['-f', '--format', '-o', '--output'])],
  ['command', new Set<string>()],
  ['sudo', new Set(['-u', '--user', '-g', '--group', '-C', '-D', '--chdir'])],
  ['env', new Set(['-u', '--unset', '-C', '--chdir'])],
]);

/**
 * The words from the command's name on: `do`, `FOO=bar`, `$x =` and the runners (`timeout 600`, `env X=1`, `nice -n 5`,
 * `time`, `command`, `sudo`) taken off the front.
 */
export function commandWords(words: readonly string[]): string[] {
  let k = 0;
  while (k < words.length) {
    const word = words[k] ?? '';
    if (PREFIXES.has(word.toLowerCase()) || ASSIGNMENT.test(word)) {
      k++;
      continue;
    }
    if (word.startsWith('$') && ASSIGN_OPERATORS.has(words[k + 1] ?? '')) {
      k += 2;
      continue;
    }
    const name = baseName(word);
    const values = RUNNERS.get(name);
    // `command -v X` and `command -V X` only look a name up: nothing runs, so `command` stays the name.
    if (name === 'command' && (words[k + 1] === '-v' || words[k + 1] === '-V')) break;
    if (values !== undefined) {
      k++;
      while (k < words.length) {
        const option = words[k] ?? '';
        if (option === '--') {
          k++;
          break;
        }
        if (/^-./.test(option)) k += values.has(option) ? 2 : 1;
        else if (name === 'env' && option.includes('=')) k++;
        else break;
      }
      // timeout's duration comes before the command it runs.
      if (name === 'timeout' && /^\d+(\.\d+)?[smhd]?$/.test(words[k] ?? '')) k++;
      continue;
    }
    break;
  }
  return words.slice(k);
}

/** A git call's subcommand and its arguments, past git's own options (`-C dir`, `--no-pager`), or null for no git. */
export interface GitCall {
  sub: string | null;
  args: string[];
  /** `-c key=value` before the subcommand. */
  config: boolean;
}

const GIT_VALUE_OPTIONS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env', '--super-prefix']);

export function gitCall(words: readonly string[]): GitCall | null {
  if (baseName(words[0]) !== 'git') return null;
  let config = false;
  let k = 1;
  while (k < words.length) {
    const word = words[k] ?? '';
    if (!word.startsWith('-')) return { sub: word.toLowerCase(), args: words.slice(k + 1), config };
    if (word === '-c' || word.startsWith('-c') || word.startsWith('--config-env')) config = true;
    k += GIT_VALUE_OPTIONS.has(word) ? 2 : 1;
  }
  return { sub: null, args: [], config };
}

/**
 * A command's words as text for the "anywhere" rules, except a `git commit` message, which is data: `git commit -m
 * "drop rimraf"` is a commit, not a delete.
 */
export function scanText(cmd: Cmd): string {
  if (cmd.kind !== 'command') return cmd.raw;
  const git = gitCall(commandWords(cmd.words));
  if (git?.sub !== 'commit') return cmd.words.join(' ');
  const kept = ['git', 'commit'];
  for (let k = 0; k < git.args.length; k++) {
    const arg = git.args[k] ?? '';
    if (arg === '--message' || arg === '-m') {
      k++;
      continue;
    }
    if (arg.startsWith('--message=')) continue;
    const cluster = /^-[a-zA-Z]*?m(.*)$/.exec(arg);
    if (cluster !== null && !arg.startsWith('--')) {
      if (cluster[1] === '') k++;
      continue;
    }
    kept.push(arg);
  }
  return kept.join(' ');
}

function decodeUtf16Base64(text: string): string {
  const clean = text.trim();
  if (clean === '' || clean.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(clean)) {
    throw new Error('an encoded command that is not base64');
  }
  const bytes = Buffer.from(clean, 'base64');
  if (bytes.length % 2 !== 0) throw new Error('an encoded command that is not UTF-16LE');
  return bytes.toString('utf16le');
}

const PWSH_VALUE_OPTIONS = ['executionpolicy', 'windowstyle', 'version', 'workingdirectory', 'outputformat', 'inputformat', 'configurationname', 'settingsfile', 'custompipename'];

/** Programs that run script text: what's piped into one from `echo` is read as code. */
const INTERPRETERS = /^(node|python[0-9.]*|py|sh|bash|zsh|dash|pwsh|powershell|perl|ruby)$/;
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash']);
const ECHOES = new Set(['echo', 'printf', 'write-output', 'write']);

/** xargs's own options that take a value, so the command it runs is found after them. */
const XARGS_VALUES = new Set(['-n', '-I', '-P', '-d', '-L', '-s', '-E', '-a', '--max-args', '--max-procs', '--delimiter', '--arg-file']);

/** The command `xargs` runs, its own options taken off. */
export function xargsCommand(words: readonly string[]): string[] {
  let k = 1;
  while (k < words.length && (words[k] ?? '').startsWith('-')) k += XARGS_VALUES.has(words[k] ?? '') ? 2 : 1;
  return commandWords(words.slice(k));
}

/** The commands `find -exec` (`-execdir`, `-ok`, `-okdir`) runs, each up to its `;` or `+`. */
export function findCommands(words: readonly string[]): string[][] {
  const found: string[][] = [];
  for (let k = 0; k < words.length; k++) {
    if (!/^-(exec|execdir|ok|okdir)$/.test(words[k] ?? '')) continue;
    const inner: string[] = [];
    let j = k + 1;
    while (j < words.length && words[j] !== ';' && words[j] !== '+') inner.push(words[j++] ?? '');
    found.push(inner);
    k = j;
  }
  return found;
}

/** A command another one runs with words of its own (`xargs git add`, `find -exec rm {} ;`): read as a command too. */
function runInner(words: readonly string[], mode: Mode, out: Cmd[], depth: number): void {
  if (depth > MAX_DEPTH) throw new Error('commands nested too deep to read');
  const w = commandWords(words);
  if (w.length === 0) return;
  const cmd: Cmd = { kind: 'command', raw: w.join(' '), words: w, mode, fed: true, nest: depth + 1 };
  out.push(cmd);
  expand(cmd, out, depth + 1);
}

/** Text `echo`, `printf` or `Write-Output` pipes into node, python, a shell or PowerShell: read as code. */
function fedByPipe(from: Cmd, to: Cmd, out: Cmd[], depth: number): void {
  const source = commandWords(from.words);
  const fromName = baseName(source[0]);
  const toName = baseName(commandWords(to.words)[0]);
  if (!ECHOES.has(fromName) || !INTERPRETERS.test(toName)) return;
  const args = source.slice(1);
  const escapes = fromName === 'printf' || /^-[nE]*e[nE]*$/.test(args[0] ?? '');
  if (/^-[neE]+$/.test(args[0] ?? '')) args.shift();
  const text = escapes ? args.join(' ').replace(/\\n/g, '\n') : args.join(' ');
  addCode(text, to.mode, out, depth + 1);
  const shell = toName === 'pwsh' || toName === 'powershell' ? 'pwsh' : SHELLS.has(toName) ? 'bash' : null;
  if (shell !== null) for (const line of text.split(/\r\n|\r|\n/)) parseText(line, shell, out, depth + 1);
}

/** Start-Process's file and -ArgumentList, as the command line it starts (commas in an argument array as spaces). */
function startProcessLine(w: readonly string[]): string | null {
  let file: string | null = null;
  const args: string[] = [];
  for (let k = 1; k < w.length; k++) {
    const word = w[k] ?? '';
    if (word.startsWith('-')) {
      const option = word.slice(1).toLowerCase().split(':')[0] ?? '';
      if (option === 'args' || (option.length >= 2 && 'argumentlist'.startsWith(option))) {
        args.push(w[k + 1] ?? '');
        k++;
      } else if (option !== '' && 'filepath'.startsWith(option)) {
        file = w[k + 1] ?? '';
        k++;
      } else if (['workingdirectory', 'credential', 'redirectstandardoutput', 'redirectstandarderror', 'redirectstandardinput', 'windowstyle', 'verb', 'environment'].some((full) => option !== '' && full.startsWith(option))) {
        k++;
      }
      continue;
    }
    if (file === null) file = word;
    else args.push(word);
  }
  return file === null ? null : [file, ...args.map((arg) => arg.replace(/,/g, ' '))].join(' ');
}

/** wsl's command line: what follows its own options, `--` or `-e`. */
function wslLine(w: readonly string[]): string | null {
  let k = 1;
  while (k < w.length) {
    const word = w[k] ?? '';
    if (word === '--' || word === '-e' || word === '--exec') {
      k++;
      break;
    }
    if (['-d', '--distribution', '-u', '--user', '--cd'].includes(word)) k += 2;
    else if (word.startsWith('-')) k++;
    else break;
  }
  return k < w.length ? w.slice(k).join(' ') : null;
}

/**
 * The inner text a command runs, read in turn: `bash -c`, `cmd /c`, `powershell -Command`, `node -e`, `python -c`,
 * `eval`, `iex`, `wsl`, `Start-Process`, and what `xargs` and `find -exec` run.
 */
function expand(cmd: Cmd, out: Cmd[], depth: number): void {
  const w = commandWords(cmd.words);
  const name = baseName(w[0]);
  if (name === 'xargs') {
    runInner(xargsCommand(w), cmd.mode, out, depth);
    return;
  }
  if (name === 'find') {
    for (const inner of findCommands(w)) runInner(inner, cmd.mode, out, depth);
    return;
  }
  if (name === 'eval') {
    parseText(w.slice(1).join(' '), 'bash', out, depth + 1);
    return;
  }
  if (name === 'iex' || name === 'invoke-expression') {
    parseText(w.slice(1).filter((word) => !/^-c(o(m(m(a(n(d)?)?)?)?)?)?:?$/i.test(word)).join(' '), 'pwsh', out, depth + 1);
    return;
  }
  if (name === 'wsl') {
    const line = wslLine(w);
    if (line !== null) parseText(line, 'bash', out, depth + 1);
    return;
  }
  if (name === 'start-process' || name === 'saps' || (name === 'start' && cmd.mode === 'pwsh')) {
    const line = startProcessLine(w);
    if (line !== null) parseText(line, 'cmd', out, depth + 1);
    return;
  }
  if (name === 'cmd') {
    const k = w.findIndex((word, index) => index > 0 && /^\/\/?[ck]$/i.test(word));
    if (k > 0) parseText(w.slice(k + 1).join(' '), 'cmd', out, depth + 1);
    return;
  }
  if (SHELLS.has(name)) {
    const k = w.findIndex((word, index) => index > 0 && /^-[a-zA-Z]*c[a-zA-Z]*$/.test(word));
    if (k < 0) return;
    const inner = w.slice(k + 1).find((word) => !word.startsWith('-'));
    if (inner !== undefined) parseText(inner, 'bash', out, depth + 1);
    return;
  }
  if (name === 'powershell' || name === 'pwsh') {
    for (let k = 1; k < w.length; k++) {
      const word = w[k] ?? '';
      if (!word.startsWith('-') && !word.startsWith('/')) {
        // Windows PowerShell reads what follows as a command; pwsh reads it as a script file.
        if (name === 'powershell') parseText(w.slice(k).join(' '), 'pwsh', out, depth + 1);
        return;
      }
      const option = word.replace(/^[-/]+/, '').replace(/:.*$/, '').toLowerCase();
      if (option === 'cwa' || (option.length >= 8 && 'commandwithargs'.startsWith(option)) || (option !== '' && 'command'.startsWith(option))) {
        parseText(w.slice(k + 1).join(' '), 'pwsh', out, depth + 1);
        return;
      }
      if (option === 'e' || option === 'ec' || (option.length >= 2 && 'encodedcommand'.startsWith(option))) {
        parseText(decodeUtf16Base64(w[k + 1] ?? ''), 'pwsh', out, depth + 1);
        return;
      }
      if (option !== '' && 'file'.startsWith(option)) return;
      if (option === 'ep' || option === 'wd' || option === 'of' || option === 'if') k++;
      else if (option.length >= 1 && PWSH_VALUE_OPTIONS.some((full) => full.startsWith(option))) k++;
    }
    return;
  }
  if (name === 'node') {
    for (let k = 1; k < w.length; k++) {
      const word = w[k] ?? '';
      if (word.startsWith('--eval=') || word.startsWith('--print=')) {
        addCode(word.slice(word.indexOf('=') + 1), 'bash', out, depth + 1);
        return;
      }
      if (['-e', '--eval', '-p', '--print', '-pe', '-ep'].includes(word)) {
        addCode(w[k + 1] ?? '', 'bash', out, depth + 1);
        return;
      }
      if (!word.startsWith('-')) return;
    }
    return;
  }
  if (name === 'perl' || name === 'ruby') {
    for (let k = 1; k < w.length; k++) {
      const word = w[k] ?? '';
      if (/^-[a-zA-Z]*[eE]$/.test(word)) {
        addCode(w[k + 1] ?? '', 'bash', out, depth + 1);
        return;
      }
      if (!word.startsWith('-')) return;
    }
    return;
  }
  if (/^(python[0-9.]*|py)$/.test(name)) {
    for (let k = 1; k < w.length; k++) {
      const word = w[k] ?? '';
      if (/^-[a-zA-Z]*c$/.test(word)) {
        addCode(w[k + 1] ?? '', 'bash', out, depth + 1);
        return;
      }
      if (!word.startsWith('-') || word === '-m') return;
    }
  }
}

/** A path as one comparable form: forward slashes, `/c/x` as `C:/x`, relative ones from `base`, `.` and `..` resolved. */
export function resolvePath(path: string, base: string): string {
  const slashed = (p: string): string => p.replace(/\\/g, '/').replace(/^\/([a-zA-Z])(\/|$)/, (_m, drive: string) => `${drive}:/`);
  let full = slashed(path);
  if (!isAbsolute(full)) full = `${slashed(base).replace(/\/+$/, '')}/${full}`;
  const drive = /^[a-zA-Z]:/.exec(full)?.[0].toUpperCase() ?? '';
  const parts: string[] = [];
  for (const part of full.slice(drive.length).split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return `${drive}/${parts.join('/')}`;
}

export function isAbsolute(path: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(path) || path.startsWith('/') || path.startsWith('\\');
}

const ANSI_C_SIMPLE: Record<string, string> = {
  a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', '\\': '\\', "'": "'", '"': '"', '?': '?',
};

/**
 * The text of a Bash `$'...'` word as Bash makes it (T6): `\n` and the like, `\nnn` octal, `\xHH`, `\uHHHH`,
 * `\UHHHHHHHH` and `\cX`, so `$'\x2f'` reads as `/`, never as `x2f`. An unknown escape keeps its backslash, and a NUL
 * ends the text, as in Bash.
 */
export function ansiC(body: string): string {
  let out = '';
  for (let k = 0; k < body.length; k++) {
    const c = body.charAt(k);
    if (c !== '\\' || k + 1 >= body.length) {
      out += c;
      continue;
    }
    const e = body.charAt(k + 1);
    let code: number | null = null;
    let used = 1;
    const digits = (pattern: RegExp, from: number, max: number): string => {
      let found = '';
      while (found.length < max && pattern.test(body.charAt(from + found.length))) found += body.charAt(from + found.length);
      return found;
    };
    if (e in ANSI_C_SIMPLE) {
      out += ANSI_C_SIMPLE[e] ?? '';
      k += 1;
      continue;
    }
    if (/[0-7]/.test(e)) {
      const oct = digits(/^[0-7]$/, k + 1, 3);
      code = parseInt(oct, 8) & 0xff;
      used = oct.length;
    } else if (e === 'x' || e === 'u' || e === 'U') {
      const hex = digits(/^[0-9A-Fa-f]$/, k + 2, e === 'x' ? 2 : e === 'u' ? 4 : 8);
      if (hex !== '') {
        code = parseInt(hex, 16);
        used = 1 + hex.length;
      }
    } else if (e === 'c' && k + 2 < body.length) {
      const x = body.charAt(k + 2);
      code = x === '?' ? 0x7f : x.toUpperCase().charCodeAt(0) & 0x1f;
      // Bash 5.2 reads `\c\\` as one control character, both backslashes taken (T7).
      used = x === '\\' && body.charAt(k + 3) === '\\' ? 3 : 2;
    }
    if (code === null) {
      out += c;
      continue;
    }
    if (code === 0) return out;
    out += code <= 0x10ffff ? String.fromCodePoint(code) : '�';
    k += used;
  }
  return out;
}

/**
 * A word that assigns a variable (T7: the one pattern every hook uses): `A=1`, `A+=1`, `A[0]=1`, `A[0]+=1`. Its first
 * group is the name.
 */
export const ASSIGNMENT = /^([A-Za-z_][A-Za-z0-9_]*)(?:\[[^\]]*\])?\+?=/;

/** PowerShell's `$env:A=1`, `$env:A+=1`, `${env:A}=1`, or a bare `$env:A` before a separate `=` or `+=`. */
export const ENV_ASSIGNMENT = /^\$\{?env:([A-Za-z_][A-Za-z0-9_]*)\}?(\+?=|$)/i;

/** The operators of a PowerShell assignment written as its own word (`$x = 1`, `$env:A += 'b'`). */
export const ASSIGN_OPERATORS: ReadonlySet<string> = new Set(['=', '+=']);

/** Commands that change the folder later commands in the same call run in. */
export const CD_NAMES = new Set(['cd', 'set-location', 'sl', 'chdir', 'pushd', 'push-location', 'popd', 'pop-location']);

/** Words that mean nothing until they run: a variable, a substitution or a brace expansion (`$x`, `%x%`, `@{u}`). */
export const UNREADABLE = /[$%`]|\{.*\}/;

/**
 * True when PowerShell reads a word as more than its text: an unquoted `(` (a subexpression, `("v2")`) or `,` (an array:
 * `a,b` is two arguments). Never in Bash, which splits both off before a word forms.
 */
export function pwshSplits(word: string, mode: Mode, quoted: boolean): boolean {
  return mode === 'pwsh' && !quoted && /[(,]/.test(word);
}

/** True when a word can't be read before it runs (`UNREADABLE`), or PowerShell reads it as more than its text. */
export function opaque(word: string, mode: Mode, quoted: boolean): boolean {
  return UNREADABLE.test(word) || pwshSplits(word, mode, quoted);
}

/** Whether each of `args` began quoted, where `args` are the last words of `cmd` (a git or gh call's arguments). */
export function argsQuoted(cmd: Cmd, args: readonly string[]): boolean[] {
  const offset = cmd.words.length - args.length;
  return args.map((_arg, k) => cmd.quoted?.[offset + k] ?? false);
}

/**
 * The environment variables a command sets, upper case: its prefix assignments (`A=1 cmd`, `env A=1 cmd`), `export`,
 * `declare`, `set`, `setx`, `$env:A = ...`, `${env:A} = ...`, `Set-Item Env:A` (and `si`, `New-Item`, `ni`) and
 * `[Environment]::SetEnvironmentVariable('A', ...)`. A word that only mentions one (`grep GIT_DIR= docs`) is not one.
 */
export function assignedVars(cmd: Cmd, named: readonly string[] = commandWords(cmd.words)): string[] {
  const out: string[] = [];
  const raw = cmd.words;
  const front = raw.slice(0, raw.length - named.length + 1);
  for (const word of front) {
    const plain = ASSIGNMENT.exec(word);
    if (plain !== null && word !== named[0]) out.push(plain[1] ?? '');
    const env = ENV_ASSIGNMENT.exec(word);
    if (env !== null) out.push(env[1] ?? '');
  }
  const name = baseName(named[0]);
  if (['export', 'declare', 'typeset', 'local', 'readonly', 'set', 'setx'].includes(name)) {
    for (const word of named.slice(1)) {
      const set = ASSIGNMENT.exec(word) ?? /^([A-Za-z_][A-Za-z0-9_]*)$/.exec(word);
      if (set !== null) out.push(set[1] ?? '');
    }
  }
  if (['set-item', 'si', 'new-item', 'ni'].includes(name)) {
    for (const word of named.slice(1)) {
      const env = /^(?:-path:)?env:[\\/]?([A-Za-z_][A-Za-z0-9_]*)$/i.exec(word);
      if (env !== null) out.push(env[1] ?? '');
    }
  }
  const dotnet = /environment/i.test(cmd.raw) ? /SetEnvironmentVariable\s*\(\s*['"]([A-Za-z_][A-Za-z0-9_]*)/i.exec(cmd.raw) : null;
  if (dotnet !== null) out.push(dotnet[1] ?? '');
  return out.map((variable) => variable.toUpperCase());
}

/** `env -C <dir> cmd` (or `--chdir`): the command runs in another folder. */
export function runsElsewhere(cmd: Cmd, named: readonly string[] = commandWords(cmd.words)): boolean {
  const raw = cmd.words;
  if (raw.length === named.length) return false;
  const front = raw.slice(0, raw.length - named.length);
  return baseName(front[0]) === 'env' && front.some((word) => word === '-C' || word.startsWith('--chdir') || /^-[a-zA-Z]*C/.test(word));
}

/**
 * The folder a `cd` (by `words`, its name first) moves to, resolved from `from`, or null when it can't be read before it
 * runs: no folder (home), `-`, `popd`, `~`, a variable or substitution, or a relative path with no folder to start from.
 * cmd's `cd /d X` goes to X.
 */
export function cdTarget(words: readonly string[], from: string | undefined, mode: Mode = 'bash'): string | null {
  const name = baseName(words[0]);
  if (name === 'popd' || name === 'pop-location') return null;
  let target: string | undefined;
  for (let k = 1; k < words.length; k++) {
    const word = words[k] ?? '';
    if (mode === 'cmd' && word.toLowerCase() === '/d') continue;
    if (/^-(path|literalpath|lp|pspath)$/i.test(word)) {
      target = words[k + 1];
      break;
    }
    if (word.startsWith('-') && word !== '-') continue;
    target = word;
    break;
  }
  if (target === undefined || target === '-' || /^~|[$%`({]/.test(target)) return null;
  if (!isAbsolute(target) && from === undefined) return null;
  return resolvePath(target, from ?? '/');
}

/** Commands that move the folder in ways the tracker can't follow: after one, every later folder is unknown. */
const LOSES_FOLDER = /(^|[\s;&|({])(cd|chdir|set-location|sl|pushd|popd|push-location|pop-location)(\s|$|;)/i;

/** Where the `cd`s so far in a call leave each later command, by its depth (`Cmd.nest`). */
export class CdTracker {
  stack: { nest: number; folder: string | null }[] = [];

  /** The folder a command at `nest` runs in after the cds seen: undefined for no cd, null for one that can't be read. */
  at(nest: number): string | null | undefined {
    while (this.stack.length > 0 && (this.stack[this.stack.length - 1]?.nest ?? 0) > nest) this.stack.pop();
    return this.stack[this.stack.length - 1]?.folder;
  }

  /** From here on no folder is known, at any depth. */
  lose(): void {
    this.stack = [{ nest: 0, folder: null }];
  }

  /**
   * Notes a command: a cd (from `start` when none came before) moves the folder for what follows at its depth. `eval`,
   * `iex` with a cd in it, `env -C`, a CDPATH assignment, `pushd`/`popd` with an option or `+n`, and a cd inside a
   * PowerShell `( )` or `$( )` (which shares its caller's folder) leave the folder unknown.
   */
  see(cmd: Cmd, words: readonly string[], start: string | undefined, vars: readonly string[] = assignedVars(cmd, words)): void {
    const name = baseName(words[0]);
    if (name === 'eval' || vars.includes('CDPATH') || runsElsewhere(cmd, words)) {
      this.lose();
      return;
    }
    if ((name === 'iex' || name === 'invoke-expression') && LOSES_FOLDER.test(words.slice(1).join(' '))) {
      this.lose();
      return;
    }
    if (!CD_NAMES.has(name)) return;
    const nest = cmd.nest ?? 0;
    if (cmd.mode === 'pwsh' && nest > 0) {
      this.lose();
      return;
    }
    if (cmd.mode === 'bash' && (name === 'pushd' || name === 'popd') && words.slice(1).some((word) => /^[+-]/.test(word))) {
      this.lose();
      return;
    }
    const now = this.at(nest);
    this.stack.push({ nest, folder: now === null ? null : cdTarget(words, now ?? start, cmd.mode) });
  }
}

/** True when two folders are the same, compared as resolvePath spells them, case aside. */
export function sameFolder(a: string, b: string): boolean {
  const fold = (path: string): string => resolvePath(path, '/').replace(/\/+$/, '').toLowerCase();
  return fold(a) === fold(b);
}

/** The refusal's text: which hook, what it saw, and what to do instead. */
export function refusal(hook: string, what: string, why: string): string {
  return `Refused by scripts/hooks/${hook}: ${what}. ${why}`;
}

/**
 * True when this module is the file Node was started with. Compared by file name alone (case aside): a path spelled
 * another way (a lowercase drive, `..`, a junction or a link) must never leave a hook unrun, which would exit 0. Nothing
 * else in the repo is named like a hook, and importing one (Vitest, replay.ts) starts Node with another file.
 */
export function isEntry(metaUrl: string): boolean {
  const arg = process.argv[1];
  if (arg === undefined) return false;
  const name = (path: string): string => (path.replace(/\\/g, '/').split('/').pop() ?? '').toLowerCase();
  return name(arg) === name(fileURLToPath(metaUrl));
}

/** What a hook answers for a stdin text: exit 2 and the reason for a refusal or anything unreadable, else 0 and nothing. */
export function decide(text: string, check: Check, hook: string, projectDir?: string): { code: 0 | 2; stderr: string } {
  try {
    const input = readInput(text);
    const reason = check(projectDir !== undefined && projectDir !== '' ? { ...input, projectDir } : input);
    return reason === null ? { code: 0, stderr: '' } : { code: 2, stderr: reason };
  } catch (error) {
    return { code: 2, stderr: unreadable(hook, error) };
  }
}

function unreadable(hook: string, error: unknown): string {
  const why = error instanceof Error ? error.message : String(error);
  return refusal(hook, `the call could not be read (${why})`, 'A guard hook refuses what it cannot read.');
}

/** Reads the call from stdin and runs `check`: exit 2 with the reason on stderr for a refusal or any error, else 0. */
export function run(check: Check, hook: string): void {
  const answer = (code: 0 | 2, stderr: string): void => {
    if (stderr !== '') process.stderr.write(`${stderr}\n`);
    process.exitCode = code;
  };
  process.on('uncaughtException', (error) => {
    process.stderr.write(`${unreadable(hook, error)}\n`);
    process.exit(2);
  });
  try {
    const chunks: Buffer[] = [];
    process.stdin.on('data', (chunk: Buffer) => chunks.push(chunk));
    process.stdin.on('error', (error) => {
      answer(2, unreadable(hook, error));
    });
    process.stdin.on('end', () => {
      const { code, stderr } = decide(Buffer.concat(chunks).toString('utf8'), check, hook, process.env['CLAUDE_PROJECT_DIR']);
      answer(code, stderr);
    });
  } catch (error) {
    answer(2, unreadable(hook, error));
  }
}
