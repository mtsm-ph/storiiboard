// Guard hook (Dec 12): a subagent (the builder, the reviewer) runs git only to read, never gh or a nested `claude`, and
// never regenerates screenshot baselines; the main session does all of git (CLAUDE.md, Workflow). An allow list: a git
// subcommand not on it is refused, `xargs git …` and `find -exec git …` included. The main session's calls always pass.
// `node scripts/hooks/subagent.ts` reads the call on stdin.

// @ts-expect-error -- Node runs these files as they are and needs the extension (TS5097); the types still come through.
import { baseName, commandWords, gitCall, isEntry, parse, refusal, run, type HookInput } from './shell.ts';

const HOOK = 'subagent.ts';
const BASELINES = 'Never regenerate screenshot baselines; the main session does.';

/** What a subagent may run git for: reading. */
export const GIT_READS = new Set(['status', 'diff', 'log', 'show', 'blame', 'ls-files', 'grep', 'rev-parse', 'merge-base', 'cat-file']);

/** Programs through which `--update-snapshots` reaches Playwright. */
const NODE_RUNNERS = new Set(['node', 'npm', 'npx', 'pnpm', 'yarn', 'bunx', 'pnpx', 'playwright']);

/** True when the words run Playwright's tests: `playwright test` (however started) or `npm run e2e` and the like. */
function playwrightRun(words: readonly string[]): boolean {
  const names = words.map((word) => baseName(word));
  const at = names.findIndex((name) => name === 'playwright' || name === 'cli.js');
  if (at >= 0 && names.slice(at + 1).includes('test')) return true;
  if (names[0] !== 'npm' && names[0] !== 'pnpm' && names[0] !== 'yarn') return false;
  // `npm run --silent -w app e2e`: the script is the first word after `run` that isn't one of npm's own options.
  let k = names.findIndex((name, index) => index > 0 && RUN_WORDS.has(name));
  if (k < 0) {
    if (names[0] !== 'yarn') return false;
    k = 0;
  }
  for (k++; k < names.length; k++) {
    const name = names[k] ?? '';
    if (name === '--') continue;
    if (!name.startsWith('-')) return PLAYWRIGHT_SCRIPT.test(name);
    if (RUN_VALUES.has(name)) k++;
  }
  return false;
}

/** npm's words for running a script (`npm rum` and `npm urn` are its own aliases). */
const RUN_WORDS = new Set(['run', 'run-script', 'rum', 'urn']);
/** npm's options for `run` that take a value. */
const RUN_VALUES = new Set(['-w', '--workspace', '--prefix', '--script-shell', '-c', '--filter', '--dir']);
/** The repo's Playwright scripts: e2e, e2e:smoke, test:e2e. */
const PLAYWRIGHT_SCRIPT = /^(test:)?e2e(:|$)/;

/** A program name read as gh: `gh`, `gh.exe`, behind any folder. */
const GH_NAME = /^(.*\/)?gh(\.exe)?$/i;

/** True when a glob or brace word may expand to gh's name (`g[h]`, `g?`, `{g,x}h`): only one with a `g` in it is read. */
function globMayBeGh(segment: string): boolean {
  if (!/g/i.test(segment) || !/[*?[{]/.test(segment)) return false;
  let pattern = '';
  for (let k = 0; k < segment.length; k++) {
    const c = segment.charAt(k);
    const close = c === '[' ? segment.indexOf(']', k + 2) : c === '{' ? segment.indexOf('}', k + 1) : -1;
    if (c === '*') pattern += '.*';
    else if (c === '?') pattern += '.';
    else if (c === '[' && close > 0) {
      pattern += `[${segment.slice(k + 1, close).replace(/^!/, '^').replace(/[\\\]]/g, '\\$&')}]`;
      k = close;
    } else if (c === '{' && close > 0) {
      pattern += `(${segment.slice(k + 1, close).split(/,|\.\./).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`;
      k = close;
    } else pattern += c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  try {
    return new RegExp(`^${pattern}$`, 'i').test('gh') || new RegExp(`^${pattern}$`, 'i').test('gh.exe');
  } catch {
    return true;
  }
}

/**
 * True when the raw text may run gh (Dec 18, second review; Dec 19, third): the shared reader doesn't see gh behind
 * every runner (`stdbuf -oL gh pr list`), and a subagent runs no gh at all, so the text itself is read. Its words are
 * read through their quotes (`"g"h`, `g''h`, `g\h`, PowerShell's `` g`h ``), a double-quoted span splitting where plain
 * text does; a single-quoted span stays one piece of text, so `grep -rn 'gh api'` passes; a `#` starting a word starts
 * a comment. A backslash is read both as taken out and as a folder's (`C:\tools\gh.exe`).
 */
function rawGh(raw: string, pwsh: boolean): boolean {
  const words: string[] = [];
  let word = '';
  let quote: '' | "'" | '"' = '';
  const end = (): void => {
    if (word !== '') words.push(word);
    word = '';
  };
  for (let k = 0; k < raw.length; k++) {
    const c = raw.charAt(k);
    if (quote === "'") {
      if (c === "'") quote = '';
      else word += c;
      continue;
    }
    if (c === '\\' || (pwsh && c === '`')) {
      word += `\\${raw.charAt(k + 1)}`;
      k++;
      continue;
    }
    if (c === '"') {
      quote = quote === '"' ? '' : '"';
      continue;
    }
    if (quote === '' && c === "'") {
      quote = "'";
      continue;
    }
    if (quote === '' && c === '#' && word === '') {
      while (k + 1 < raw.length && raw.charAt(k + 1) !== '\n') k++;
      continue;
    }
    if (/[\s;&|()<>`]/.test(c)) end();
    else word += c;
  }
  end();
  return words.some((whole) => {
    for (const text of [whole.replace(/\\/g, ''), whole.replace(/\\/g, '/')]) {
      if (text.split(/[{}=$,:@]/).some((part) => GH_NAME.test(part))) return true;
      if (globMayBeGh(text.split('/').pop() ?? '')) return true;
    }
    return false;
  });
}

export function check(input: HookInput): string | null {
  if (!input.subagent) return null;
  if (rawGh(input.command, input.tool === 'PowerShell')) return refusal(HOOK, 'a subagent runs no gh command', "GitHub is the main session's; report what you need.");
  for (const cmd of parse(input.command, input.tool)) {
    if (cmd.kind !== 'command') continue;
    const words = commandWords(cmd.words);
    const name = baseName(words[0]);
    const update = words.some((word) => word.startsWith('--update-snapshot'));
    if (update && (NODE_RUNNERS.has(name) || playwrightRun(words))) {
      return refusal(HOOK, 'it regenerates screenshot baselines (--update-snapshots)', BASELINES);
    }
    if (playwrightRun(words) && words.includes('-u')) return refusal(HOOK, 'it regenerates screenshot baselines (playwright test -u)', BASELINES);
    if (name === 'gh') return refusal(HOOK, 'a subagent runs no gh command', "GitHub is the main session's; report what you need.");
    if (name === 'claude') return refusal(HOOK, 'a subagent starts no nested claude session', 'Its calls would carry no subagent mark; report what you need.');
    const git = gitCall(words);
    if (git === null) continue;
    if (git.config) return refusal(HOOK, '"git -c key=value" sets configuration for the call', 'A subagent runs git only to read, without -c.');
    if (git.sub !== null && !GIT_READS.has(git.sub)) {
      return refusal(HOOK, `"git ${git.sub}" is not one of the reads a subagent may run (${[...GIT_READS].join(', ')})`, 'The main session does all of git; report what you need.');
    }
  }
  return null;
}

if (isEntry(import.meta.url)) run(check, HOOK);
