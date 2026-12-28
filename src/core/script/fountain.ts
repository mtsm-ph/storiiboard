import {
  characterName,
  eighthsFromLines,
  looksLikeHeading,
  parseHeading,
  printedLines,
  withoutParentheses,
  type Script,
  type ScriptScene,
} from './script';

// Fountain (fountain.io), the plain-text screenplay format, read by its rules: scene headings, character cues and
// dialogue, with the title page, notes ([[ ]]) and the boneyard (/* */) left out. Only what an import needs is kept.

type Element =
  | { kind: 'heading'; text: string; number: string | null }
  | { kind: 'character'; name: string }
  | { kind: 'dialogue' | 'parenthetical' | 'action' | 'transition'; text: string };

/** Print widths in characters for Courier 12 on a standard page, by element. */
const WIDTH = { action: 61, dialogue: 35, parenthetical: 25 } as const;

/** The title page: `Key: value` lines at the very top, up to the first blank line. */
function splitTitlePage(text: string): { title: string | null; body: string } {
  const lines = text.split('\n');
  if (!/^\s*[A-Za-z][A-Za-z ]*:/.test(lines[0] ?? '')) return { title: null, body: text };
  const end = lines.findIndex((line) => line.trim() === '');
  const page = lines.slice(0, end === -1 ? lines.length : end);
  // A key's value is on its line or on the indented lines after it.
  const at = page.findIndex((line) => /^\s*title\s*:/i.test(line));
  const parts: string[] = [];
  if (at !== -1) {
    parts.push(page[at]?.replace(/^\s*title\s*:/i, '').trim() ?? '');
    for (const line of page.slice(at + 1)) {
      if (!/^(\s{3,}|\t)/.test(line)) break;
      parts.push(line.trim());
    }
  }
  // Emphasis marks (*, _) aren't part of the title.
  const title = parts.filter((part) => part !== '').join(' ').replace(/[*_]/g, '');
  return { title: title === '' ? null : title, body: end === -1 ? '' : lines.slice(end + 1).join('\n') };
}

/** A stretch a cleaning step finds: where it starts and how long it is. */
interface Cut {
  index: number;
  length: number;
}

/**
 * The boneyard: each /* to the first *\/ after it, as `/\/\*[\s\S]*?\*\//g` reads it, in one pass (S1.3). The pattern
 * went back over the rest of the text from every /* it couldn't close, so a hostile script hung the window. With no *\/
 * after a /*, no later /* has one either: the scan stops there.
 */
export function* boneyards(text: string): Generator<Cut> {
  let from = 0;
  for (;;) {
    const start = text.indexOf('/*', from);
    if (start === -1) return;
    const end = text.indexOf('*/', start + 2);
    if (end === -1) return;
    yield { index: start, length: end + 2 - start };
    from = end + 2;
  }
}

/** What ends a line for `^` with the m flag and for `.`. */
const LINE_ENDS = new Set(['\n', '\r', '\u2028', '\u2029']);

/**
 * Per place in `text`, the first place at or after it where a note's text must stop: a `]]`, or a line ending that ends
 * a note's room (`inLine`: any line ending, as `.` reads it; else a blank line, `\n[ \t]*\n`); text.length with none.
 * Read once from the end, so each note's end is found in one step whatever comes before it.
 */
function noteStops(text: string, inLine: boolean): Int32Array {
  const stops = new Int32Array(text.length + 1);
  stops[text.length] = text.length;
  // Whether, from the place after i, only spaces and tabs come before a \n.
  let breakAhead = false;
  for (let i = text.length - 1; i >= 0; i -= 1) {
    const char = text[i];
    const ends = inLine ? LINE_ENDS.has(char ?? '') : char === '\n' && breakAhead;
    const closes = char === ']' && text[i + 1] === ']';
    stops[i] = ends || closes ? i : (stops[i + 1] ?? text.length);
    breakAhead = char === '\n' || ((char === ' ' || char === '\t') && breakAhead);
  }
  return stops;
}

/**
 * The notes: each [[ to its ]], holding no blank line (`inLine`: no line ending), as
 * `/\[\[(?:(?!\]\]|\n[ \t]*\n)[\s\S])*\]\]/g` (`inLine`: `/\[\[(?:(?!\]\]).)*\]\]/g`) reads them, in one pass
 * (S1.3). The pattern went back over the rest of the text from every [[ it couldn't close, so a hostile script hung the
 * window; here where each note's text stops is read once (noteStops).
 */
export function* notes(text: string, inLine = false): Generator<Cut> {
  let stops: Int32Array | null = null;
  let from = 0;
  for (;;) {
    const start = text.indexOf('[[', from);
    if (start === -1) return;
    stops ??= noteStops(text, inLine);
    const stop = stops[start + 2] ?? text.length;
    if (text[stop] === ']') {
      yield { index: start, length: stop + 2 - start };
      from = stop + 2;
    } else {
      from = start + 1;
    }
  }
}

const isSpaceOrTab = (char: string | undefined) => char === ' ' || char === '\t';

/**
 * Lines that hold only notes: from a line's start, spaces and tabs, one note or more each followed by spaces and tabs,
 * and the line ending, as `/^[ \t]*(?:\[\[(?:(?!\]\]|\n[ \t]*\n)[\s\S])*\]\][ \t]*)+\n/gm` reads them, in one pass
 * (S1.3). A note can run over several lines, so the run of notes after one note's end is found once and kept.
 */
export function* noteLines(text: string): Generator<Cut> {
  if (!text.includes('[[')) return;
  const stops = noteStops(text, false);
  // Per place just after a note's ]], where the run of notes from it stops (-1 while not known).
  const runEnds = new Int32Array(text.length + 1).fill(-1);
  // Where the note at `at` ends (after its ]]), or -1 when no note starts there.
  const noteEnd = (at: number): number => {
    if (!text.startsWith('[[', at)) return -1;
    const stop = stops[at + 2] ?? text.length;
    return text[stop] === ']' ? stop + 2 : -1;
  };
  const runEnd = (from: number): number => {
    const seen: number[] = [];
    let at = from;
    for (;;) {
      const known = runEnds[at] ?? -1;
      if (known !== -1) {
        at = known;
        break;
      }
      seen.push(at);
      while (isSpaceOrTab(text[at])) at += 1;
      const end = noteEnd(at);
      if (end === -1) break;
      at = end;
    }
    for (const place of seen) runEnds[place] = at;
    return at;
  };
  let line = 0;
  while (line < text.length) {
    let at = line;
    while (isSpaceOrTab(text[at])) at += 1;
    const first = noteEnd(at);
    if (first !== -1) {
      const end = runEnd(first);
      if (text[end] === '\n') {
        yield { index: line, length: end + 1 - line };
        line = end + 1;
        continue;
      }
    }
    // The next line starts after any line ending, as ^ with the m flag reads one.
    let next = line;
    while (next < text.length && !LINE_ENDS.has(text[next] ?? '')) next += 1;
    if (next >= text.length) return;
    line = next + 1;
  }
}

/**
 * The steps parseFountain takes before it splits off the title page, in order: each match is taken out, except a lone
 * carriage return, which becomes a line break. Kept in one list so fountainBodyStart reads the text the parser reads.
 */
const CLEANING: readonly { pattern: RegExp | ((text: string) => Iterable<Cut>); to: '' | '\n' }[] = [
  // The byte order mark, by its code so no invisible character sits in the source.
  { pattern: new RegExp(`^${String.fromCharCode(0xfeff)}`, 'g'), to: '' },
  // \r\n becomes \n (its \r taken out); a lone \r becomes \n.
  { pattern: /\r(?=\n)/g, to: '' },
  { pattern: /\r/g, to: '\n' },
  // The boneyard and notes are never part of the script.
  { pattern: boneyards, to: '' },
  // A note on a line of its own goes with its line, so it never splits a cue from its dialogue.
  // (Up to its own ]] only: a note that starts a line of text isn't a whole line; several notes can be.)
  // A note holds no blank line (Fountain: two spaces keep one), so a stray [[ never swallows the scenes after it.
  { pattern: noteLines, to: '' },
  { pattern: (text) => notes(text), to: '' },
];

/**
 * The text as parseFountain reads it, and a way back from a place in it to the same place in the text as written
 * (`rawAt`: a place right after something taken out maps to right after it in the text as written). Each step keeps
 * only where its cuts fall, not a table per code unit, so a 5 MB script costs no more than its cuts.
 */
function cleanedWithPlaces(source: string): { text: string; rawAt: (at: number) => number } {
  let text = source;
  // Per step: from each `outAt` on (in that step's result), add `shift` to find the place in the step's input.
  const steps: { outAt: number; shift: number }[][] = [];
  for (const { pattern, to } of CLEANING) {
    const marks: { outAt: number; shift: number }[] = [];
    let out = '';
    let from = 0;
    let shift = 0;
    const cuts: Iterable<Cut> =
      typeof pattern === 'function'
        ? pattern(text)
        : Array.from(text.matchAll(pattern), (match) => ({ index: match.index, length: match[0].length }));
    for (const cut of cuts) {
      out += text.slice(from, cut.index) + to;
      from = cut.index + cut.length;
      const removed = cut.length - to.length;
      if (removed > 0) {
        shift += removed;
        marks.push({ outAt: out.length, shift });
      }
    }
    out += text.slice(from);
    steps.push(marks);
    text = out;
  }
  const rawAt = (at: number): number =>
    steps.reduceRight((place, marks) => {
      let shift = 0;
      for (const mark of marks) {
        if (mark.outAt > place) break;
        shift = mark.shift;
      }
      return place + shift;
    }, at);
  return { text, rawAt };
}

/** The cleaned text as parseFountain reads it. */
const cleaned = (source: string): string => cleanedWithPlaces(source).text;

/**
 * Where the text after a title page starts in a Fountain text as written (7.7, read_script): 0 when it has none, the
 * text's length when the title page runs to its end. Decided by splitTitlePage's rule on the text the parser splits
 * (round 3: notes and the boneyard taken out first, so a note above the title page doesn't hide it), then counted
 * back in the text's own code units (a byte order mark and carriage returns included). Round 4: never before where the
 * same rule ends the title page on the text as written, so a line holding only a note or the boneyard, blank to the
 * parser, doesn't end it early here: the later of the two. The import's own scenes don't change (parseFountain).
 */
export function fountainBodyStart(source: string): number {
  const { text, rawAt } = cleanedWithPlaces(source);
  const parsed = titlePageEnd(text);
  const read = parsed === null ? 0 : parsed === -1 ? source.length : Math.min(rawAt(parsed), source.length);
  const written = titlePageEnd(source);
  return Math.max(read, written === null ? 0 : written === -1 ? source.length : Math.min(written, source.length));
}

/** Where splitTitlePage's rule ends a title page in `text`: after its first blank line; -1 with none; null with no page. */
function titlePageEnd(text: string): number | null {
  const lines = text.split('\n');
  if (!/^\s*[A-Za-z][A-Za-z ]*:/.test(lines[0] ?? '')) return null;
  const end = lines.findIndex((line) => line.trim() === '');
  if (end === -1) return -1;
  return lines.slice(0, end + 1).reduce((n, line) => n + line.length + 1, 0);
}

/**
 * A scene number written at a line's end between #s, as `/\s*#([^#\s][^#]*)#\s*$/.exec` reads it: where the match
 * starts (the spaces before the first #) and what is between the #s, or null. In one pass (S1.3): the pattern started
 * again at every space of a run, so a hostile line hung the window. Only the last two #s can hold it.
 */
export function headingNumberAt(line: string): { index: number; number: string } | null {
  const last = line.lastIndexOf('#');
  if (last <= 0) return null;
  for (let i = last + 1; i < line.length; i += 1) if (!/\s/.test(line[i] ?? '')) return null;
  const first = line.lastIndexOf('#', last - 1);
  if (first === -1 || first + 1 === last || /\s/.test(line[first + 1] ?? '')) return null;
  let index = first;
  while (index > 0 && /\s/.test(line[index - 1] ?? '')) index -= 1;
  return { index, number: line.slice(first + 1, last) };
}

/** A heading's scene number, written at its end between #s: `INT. HOUSE - DAY #4A#`. */
function headingNumber(line: string): { text: string; number: string | null } {
  const match = headingNumberAt(line);
  if (!match) return { text: line, number: null };
  return { text: line.slice(0, match.index), number: match.number.trim() };
}

/** Whether a line is written in capitals as a character's cue is (its extension may not be): MARY (cont'd). */
export const isUpperCue = (line: string): boolean => {
  // The cue without its extension, which may be lowercase: MARY (cont'd).
  const bare = withoutParentheses(line, false).replace(/\^\s*$/, '').trim();
  return /[A-Z]/.test(bare) && bare === bare.toUpperCase() && !/^[\d\W]+$/.test(bare);
};

function elements(body: string): Element[] {
  const lines = body.split('\n');
  const out: Element[] = [];
  let inDialogue = false;
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i] ?? '';
    const line = raw.trim();
    const before = i === 0 || (lines[i - 1] ?? '').trim() === '';
    const after = (lines[i + 1] ?? '').trim();
    if (line === '') {
      inDialogue = false;
      continue;
    }
    if (inDialogue) {
      out.push(/^\(.*\)$/.test(line) ? { kind: 'parenthetical', text: line } : { kind: 'dialogue', text: line });
      continue;
    }
    // Sections (#), synopses (=), page breaks (===), lyrics (~) and centred text (> <) aren't scenes or speech.
    if (/^(#|=|~)/.test(line) || /^>.*<$/.test(line)) continue;
    if (line.startsWith('!')) {
      const last = out.at(-1);
      if (!before && last?.kind === 'action') last.text += `\n${line.slice(1)}`;
      else out.push({ kind: 'action', text: line.slice(1) });
      continue;
    }
    const forcedHeading = /^\.[^.]/.test(line);
    if (before && (forcedHeading || (looksLikeHeading(line) && after === ''))) {
      const { text, number } = headingNumber(forcedHeading ? line.slice(1) : line);
      out.push({ kind: 'heading', text: text.trim(), number });
      continue;
    }
    if (line.startsWith('>') || (before && after === '' && /^[A-Z\s.]+TO:$/.test(line))) {
      out.push({ kind: 'transition', text: line.replace(/^>/, '').trim() });
      continue;
    }
    const forcedCue = line.startsWith('@');
    // A heading or a transition missing its blank line after is never a speaker.
    const notCue = looksLikeHeading(line) || /TO:$/.test(line);
    if (before && after !== '' && (forcedCue || (isUpperCue(line) && !notCue))) {
      const name = characterName(forcedCue ? line.slice(1) : line);
      if (name !== '') {
        out.push({ kind: 'character', name });
        inDialogue = true;
        continue;
      }
    }
    // Action wrapped over several lines is one paragraph, with one blank line after it.
    const last = out.at(-1);
    if (!before && last?.kind === 'action') last.text += `\n${line}`;
    else out.push({ kind: 'action', text: line });
  }
  return out;
}

/** How many printed lines an element takes, with the blank line before the ones that have one. */
function lineCount(element: Element): number {
  switch (element.kind) {
    case 'heading':
      return 2;
    case 'character':
      return 2;
    case 'transition':
      return 2;
    case 'parenthetical':
      return printedLines(element.text, WIDTH.parenthetical);
    case 'dialogue':
      return printedLines(element.text, WIDTH.dialogue);
    case 'action':
      return printedLines(element.text, WIDTH.action) + 1;
  }
}

/** A Fountain script's scenes, in order. Text before the first heading belongs to no scene. */
export function parseFountain(source: string): Script {
  // The byte order mark, carriage returns, the boneyard and notes taken out (CLEANING).
  const { title, body } = splitTitlePage(cleaned(source));
  const scenes: ScriptScene[] = [];
  let current: (ScriptScene & { lines: number }) | null = null;
  const close = () => {
    if (!current) return;
    const { lines, ...scene } = current;
    scenes.push({ ...scene, eighths: eighthsFromLines(lines) });
  };
  for (const element of elements(body)) {
    if (element.kind === 'heading') {
      close();
      current = { ...parseHeading(element.text), number: element.number, characters: [], eighths: 1, lines: 0 };
    }
    if (!current) continue;
    current.lines += lineCount(element);
    if (element.kind === 'character' && !current.characters.includes(element.name)) current.characters.push(element.name);
  }
  close();
  return { title, scenes };
}
