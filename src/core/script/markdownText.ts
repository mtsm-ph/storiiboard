// A Markdown script as a text Fountain's own rules read (more script formats, Kevin Dec 12; docs/SBD_FORMAT.md "The kept
// script", `md`): Markdown's marks taken off by rule, with no library, so `**INT. KITCHEN - NIGHT**` is a heading and
// `**MARA**` a cue. Headings, emphasis, quotes, rules, a link's brackets and address and the backslash before a mark come
// off; lists, tables, inline code, entities, HTML and Fountain's boneyard marks (`/*`, `*/`) stay as written.
//
// Linear on any input, as fountain.ts's scanners are (S1.3): no regular expression here can go back over the rest of a
// line from each place it might start. The line pass looks at each line's first few characters and its end; the inline
// pass reads a paragraph left to right a fixed number of times, and every search forward (a code span's closer, a link's
// address and title, an emphasis opener) either moves a pointer that never goes back or stops at a character that ends
// every other search of its kind, so no stretch is read twice by the same search.

type Block = { kind: 'text' | 'heading' | 'code'; line: string } | { readonly kind: 'blank' };

/** Every blank block is this one object: a file of 10 MB of line ends would otherwise make ten million of them. */
const BLANK: Block = Object.freeze({ kind: 'blank' });

const isSpaceOrTab = (char: string | undefined): boolean => char === ' ' || char === '\t';

/** The line without spaces and tabs at its end, found from the end (`/[ \t]+$/` goes back over each run of spaces). */
function trimEnd(line: string): string {
  let end = line.length;
  while (end > 0 && isSpaceOrTab(line[end - 1])) end -= 1;
  return end === line.length ? line : line.slice(0, end);
}

/** Up to three spaces in: where the line's mark may start. */
function indent(line: string): number {
  let at = 0;
  while (at < 3 && line[at] === ' ') at += 1;
  return at;
}

/** The line without the quote marks at its start (`>`, nested too, each with one space after it). */
function unquoted(line: string): string {
  let at = 0;
  for (;;) {
    const mark = at + indent(line.slice(at, at + 3));
    if (line[mark] !== '>') return at === 0 ? line : line.slice(at);
    at = mark + 1;
    if (isSpaceOrTab(line[at])) at += 1;
  }
}

/** A code fence's opening: its character and length, or null (a backtick fence's words after it hold no backtick). */
function fenceOpen(line: string): { char: string; length: number } | null {
  const at = indent(line);
  const char = line[at];
  if (char !== '`' && char !== '~') return null;
  let end = at;
  while (line[end] === char) end += 1;
  if (end - at < 3) return null;
  if (char === '`' && line.indexOf('`', end) !== -1) return null;
  return { char, length: end - at };
}

/** Whether the line closes a fence: the same character, at least as many, then nothing but spaces. */
function fenceCloses(line: string, fence: { char: string; length: number }): boolean {
  const at = indent(line);
  let end = at;
  while (line[end] === fence.char) end += 1;
  if (end - at < fence.length) return false;
  while (isSpaceOrTab(line[end])) end += 1;
  return end === line.length;
}

/** A rule: three or more of one of `-`, `*` or `_`, spaces and tabs between allowed, nothing else (up to 3 spaces in). */
function isRule(line: string): boolean {
  const at = indent(line);
  const char = line[at];
  if (char !== '-' && char !== '*' && char !== '_') return false;
  let count = 0;
  for (let i = at; i < line.length; i += 1) {
    if (line[i] === char) count += 1;
    else if (!isSpaceOrTab(line[i])) return false;
  }
  return count >= 3;
}

/** A heading's underline of `=` (three or more, up to 3 spaces in). Only right under a line of text is it one. */
function isEqualsLine(line: string): boolean {
  const at = indent(line);
  let end = at;
  while (line[end] === '=') end += 1;
  return end - at >= 3 && end === line.length;
}

/** An ATX heading's words, without its #s and a closing run of #s; null when the line isn't one. */
function atxHeading(line: string): string | null {
  const at = indent(line);
  let marks = at;
  while (line[marks] === '#') marks += 1;
  const count = marks - at;
  if (count < 1 || count > 6 || (marks < line.length && !isSpaceOrTab(line[marks]))) return null;
  let start = marks;
  while (isSpaceOrTab(line[start])) start += 1;
  const words = line.slice(start);
  // A closing run of #s only after a space (or as the whole), so a scene number at the end (`#4A#`) stays.
  let close = words.length;
  while (close > 0 && words[close - 1] === '#') close -= 1;
  if (close === 0) return '';
  if (close < words.length && isSpaceOrTab(words[close - 1])) return trimEnd(words.slice(0, close));
  return words;
}

/** The lines as blocks: code kept as written, blank lines, headings and lines of text (quotes and line ends dealt with). */
function blocks(source: string): Block[] {
  const out: Block[] = [];
  let fence: { char: string; length: number } | null = null;
  // `split` with these alternatives reads each character once.
  for (const raw of source.split(/\r\n|\r|\n|\u2028|\u2029/)) {
    if (fence) {
      if (fenceCloses(unquoted(raw), fence)) {
        fence = null;
        out.push(BLANK);
      } else {
        out.push({ kind: 'code', line: raw });
      }
      continue;
    }
    const line = unquoted(trimEnd(raw));
    fence = fenceOpen(line);
    if (fence) {
      out.push(BLANK);
      continue;
    }
    if (line.trim() === '') {
      out.push(BLANK);
      continue;
    }
    const last = out[out.length - 1];
    // `===` after a blank line is Fountain's page break and stays; right under a line of text it underlines a heading.
    if (isRule(line) || (last?.kind === 'text' && isEqualsLine(line))) {
      out.push(BLANK);
      continue;
    }
    const heading = atxHeading(line);
    if (heading !== null) out.push({ kind: 'heading', line: heading });
    else out.push({ kind: 'text', line });
  }
  return out;
}

const ASCII_PUNCTUATION = new Set('!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~');
const isWhitespace = (char: string | undefined): boolean => char === undefined || /\s/.test(char);
const isPunctuation = (char: string | undefined): boolean => char !== undefined && /[\p{P}\p{S}]/u.test(char);

/**
 * One paragraph's inline marks taken off: backslash escapes, links' brackets and addresses, emphasis. Code spans stay as
 * written, their marks too. `literal` marks a character no rule reads as a mark (escaped, or in a code span); `drop`
 * marks one left out.
 */
function inline(text: string): string {
  const n = text.length;
  const literal = new Uint8Array(n);
  const drop = new Uint8Array(n);

  // Escapes and code spans, left to right. Each backtick run's closer is the next run of the same length: the runs of
  // each length are listed in order once, and a pointer per length only moves forward.
  const runsByLength = new Map<number, number[]>();
  for (let i = 0; i < n; ) {
    if (text[i] !== '`') {
      i += 1;
      continue;
    }
    let end = i;
    while (text[end] === '`') end += 1;
    const runs = runsByLength.get(end - i) ?? [];
    runs.push(i);
    runsByLength.set(end - i, runs);
    i = end;
  }
  const next = new Map<number, number>();
  for (let i = 0; i < n; ) {
    const char = text[i];
    if (char === '\\') {
      const after = text[i + 1];
      if (after === '\n' || after === undefined) {
        drop[i] = 1;
        i += 1;
      } else if (ASCII_PUNCTUATION.has(after)) {
        drop[i] = 1;
        literal[i + 1] = 1;
        i += 2;
      } else {
        i += 1;
      }
      continue;
    }
    if (char !== '`') {
      i += 1;
      continue;
    }
    let end = i;
    while (text[end] === '`') end += 1;
    const length = end - i;
    const runs = runsByLength.get(length) ?? [];
    let k = next.get(length) ?? 0;
    while (k < runs.length && (runs[k] ?? 0) < end) k += 1;
    next.set(length, k);
    const close = runs[k];
    const stop = close === undefined ? end : close + length;
    if (close !== undefined) next.set(length, k + 1);
    for (let j = i; j < stop; j += 1) literal[j] = 1;
    i = stop;
  }

  // Links: `[words](address)` and `[words](address "title")`, `![…]` too. The words' `[` is the last one before the `]`
  // with no `]` between, kept as the scan goes. An address stops at a space, a line end, `(` or `)`, and every `](`
  // starts after the last address stopped, so no address is read twice; a title runs to the next `"`, and each `"`
  // starts at most one title.
  let open = -1;
  for (let i = 0; i < n; i += 1) {
    if (literal[i]) continue;
    const char = text[i];
    if (char === '[') {
      open = i;
      continue;
    }
    if (char !== ']' || open === -1) continue;
    const words = open;
    open = -1;
    if (text[i + 1] !== '(' || literal[i + 1]) continue;
    let end = i + 2;
    while (end < n && !isWhitespace(text[end]) && text[end] !== '(' && text[end] !== ')') end += 1;
    if (end === i + 2) continue;
    if (text[end] !== ')') {
      let at = end;
      while (isSpaceOrTab(text[at])) at += 1;
      if (at === end || text[at] !== '"') continue;
      // To the next `"` on the same line: never past it, so each title's stretch is read once.
      let quote = at + 1;
      while (quote < n && text[quote] !== '"' && text[quote] !== '\n') quote += 1;
      if (text[quote] !== '"') continue;
      end = quote + 1;
      while (isSpaceOrTab(text[end])) end += 1;
      if (text[end] !== ')') continue;
    }
    drop[words] = 1;
    if (words > 0 && text[words - 1] === '!' && !literal[words - 1]) drop[words - 1] = 1;
    for (let j = i; j <= end; j += 1) drop[j] = 1;
    i = end;
  }

  emphasis(text, literal, drop);

  let out = '';
  let from = 0;
  for (let i = 0; i < n; i += 1) {
    if (!drop[i]) continue;
    out += text.slice(from, i);
    from = i + 1;
  }
  return out + text.slice(from);
}

interface Delimiter {
  char: string;
  /** Where its characters still unused start, and how many there are. */
  start: number;
  count: number;
  /** How many the run had: the rule of three reads it. */
  original: number;
  canOpen: boolean;
  canClose: boolean;
  prev: number;
  next: number;
}

/**
 * Emphasis by CommonMark's "process emphasis": runs of `*` and `_` that open and close by the flanking rules, matched
 * from each closer back to the nearest opener of its kind, the marks they use dropped. Linear as CommonMark's own is:
 * where a closer's search for an opener stopped is kept per kind (character, length mod 3, whether it can open), so no
 * later closer of that kind searches below it again, and every delimiter between a matched pair leaves the list.
 */
function emphasis(text: string, literal: Uint8Array, drop: Uint8Array): void {
  const list: Delimiter[] = [];
  for (let i = 0; i < text.length; ) {
    const char = text[i];
    if ((char !== '*' && char !== '_') || literal[i] || drop[i]) {
      i += 1;
      continue;
    }
    let end = i;
    while (text[end] === char && !literal[end] && !drop[end]) end += 1;
    const before = text[i - 1];
    const after = text[end];
    // `/*` and `*/` are Fountain's marks for text the writer cut (the boneyard): a single `*` right after a `/`, or right
    // before one, is no emphasis mark, so the cut text never comes back into the script. `/**` and `**/` are as before.
    if (char === '*' && end - i === 1 && (before === '/' || after === '/')) {
      i = end;
      continue;
    }
    const left = !isWhitespace(after) && (!isPunctuation(after) || isWhitespace(before) || isPunctuation(before));
    const right = !isWhitespace(before) && (!isPunctuation(before) || isWhitespace(after) || isPunctuation(after));
    const canOpen = char === '*' ? left : left && (!right || isPunctuation(before));
    const canClose = char === '*' ? right : right && (!left || isPunctuation(after));
    if (canOpen || canClose) {
      list.push({ char, start: i, count: end - i, original: end - i, canOpen, canClose, prev: list.length - 1, next: list.length + 1 });
    }
    i = end;
  }
  if (list.length === 0) return;
  const last = list[list.length - 1];
  if (last) last.next = -1;
  const unlink = (index: number) => {
    const d = list[index];
    if (!d) return;
    const prev = list[d.prev];
    const next = list[d.next];
    if (prev) prev.next = d.next;
    if (next) next.prev = d.prev;
  };
  // Per kind, the delimiter below which no opener is looked for (-1: the bottom of the list).
  const bottom = new Map<string, number>();
  let closer = 0;
  while (closer !== -1) {
    const c = list[closer];
    if (!c) break;
    if (!c.canClose) {
      closer = c.next;
      continue;
    }
    const kind = `${c.char}${String(c.original % 3)}${c.canOpen ? 'o' : ''}`;
    const floor = bottom.get(kind) ?? -1;
    let opener = c.prev;
    let found = -1;
    while (opener !== -1 && opener > floor) {
      const o = list[opener];
      if (!o) break;
      const three = (o.canClose || c.canOpen) && (o.original + c.original) % 3 === 0 && !(o.original % 3 === 0 && c.original % 3 === 0);
      if (o.char === c.char && o.canOpen && !three) {
        found = opener;
        break;
      }
      opener = o.prev;
    }
    if (found === -1) {
      bottom.set(kind, c.prev);
      const following = c.next;
      if (!c.canOpen) unlink(closer);
      closer = following;
      continue;
    }
    const o = list[found];
    if (!o) break;
    const used = o.count >= 2 && c.count >= 2 ? 2 : 1;
    for (let j = 0; j < used; j += 1) {
      drop[o.start + o.count - 1 - j] = 1;
      drop[c.start + j] = 1;
    }
    o.count -= used;
    c.start += used;
    c.count -= used;
    // Every delimiter between them leaves the list.
    o.next = closer;
    c.prev = found;
    if (o.count === 0) unlink(found);
    if (c.count === 0) {
      const following = c.next;
      unlink(closer);
      closer = following;
    }
  }
}

/** A Markdown file's text with its marks taken off, line ends as `\n`, as Fountain's rules read it. */
export function markdownText(source: string): string {
  const lines: string[] = [];
  // A heading's line has a blank line after it: the next line of text gets one first.
  let blankNext = false;
  const blank = () => {
    if (lines.length > 0 && lines[lines.length - 1] !== '') lines.push('');
  };
  const list = blocks(source);
  for (let i = 0; i < list.length; ) {
    const block = list[i];
    if (!block) break;
    if (block.kind === 'blank') {
      lines.push('');
      blankNext = false;
      i += 1;
      continue;
    }
    if (blankNext) blank();
    blankNext = false;
    if (block.kind === 'code') {
      lines.push(block.line);
      i += 1;
      continue;
    }
    if (block.kind === 'heading') {
      blank();
      lines.push(inline(block.line));
      blankNext = true;
      i += 1;
      continue;
    }
    // A paragraph: its lines of text read together, since emphasis and a link may run over a line end.
    let paragraph = block.line;
    i += 1;
    for (let b = list[i]; b?.kind === 'text'; b = list[i]) {
      paragraph += `\n${b.line}`;
      i += 1;
    }
    lines.push(inline(paragraph));
  }
  return lines.join('\n');
}
