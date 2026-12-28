import { isUpperCue } from './fountain';
import { looksLikeHeading, withoutParentheses } from './script';

// A Word document's paragraphs as a text Fountain's own rules read (more script formats, Kevin Dec 12; docs/SBD_FORMAT.md
// "The kept script", `docx`). Word sets paragraphs apart with spacing, not blank lines, so a scene heading or a
// character's cue written in Word has no blank line round it, which Fountain needs to tell it from action. One is put
// there, and only there: nothing else is moved, trimmed or changed. Rust hands over at most 200,000 paragraphs
// (MAX_PARAGRAPHS in src-tauri/src/docx.rs); this is one pass over them, each looked at a fixed number of times, and
// nothing is spread into a call.

/** The longest name a cue may have here, its extension left out: longer is an action line in capitals. */
const MAX_CUE = 40;

const isBlank = (line: string): boolean => line.trim() === '';

/**
 * A line in capitals as a cue is written: by fountain.ts's own test, not a heading, not a transition (`CUT TO:`), at most
 * 40 characters without its extension, and a name that doesn't end as a sentence does (`BANG!`, `FADE OUT.`; `JR.` and
 * `SR.` may) or hold a colon (`SUPER: 1987`). `heading`: whether the line looks like one, already read.
 */
function capitalLine(raw: string, heading: boolean): boolean {
  if (heading) return false;
  const line = raw.trim();
  if (line === '' || !/[A-Z]/.test(line) || /TO:$/.test(line) || !isUpperCue(line)) return false;
  const name = withoutParentheses(line, false).replace(/\^\s*$/, '').trim();
  if (name.length > MAX_CUE || name.includes(':')) return false;
  if (/(?:^|\s)[JS]R\.$/.test(name)) return true;
  return !/[.:!?…]$/.test(name);
}

/** What the rules read of a line: blank, a heading, or a line in capitals as a cue is written. */
interface LineReading {
  blank: boolean;
  heading: boolean;
  capital: boolean;
}

function reading(line: string): LineReading {
  const blank = isBlank(line);
  const heading = !blank && looksLikeHeading(line);
  return { blank, heading, capital: !blank && capitalLine(line, heading) };
}

/** A paragraph's lines: most are one line, so only those that aren't are split. */
const linesOf = (paragraph: string): string[] => (paragraph.includes('\n') ? paragraph.split('\n') : [paragraph]);

/**
 * The paragraphs as lines, with a blank line either side of a scene heading and before a cue where none is there. Each
 * paragraph's first line is read once: the reading made for the line after a cue is kept for the next paragraph.
 */
export function docxText(paragraphs: readonly string[]): string {
  const out: string[] = [];
  const lastBlank = () => out.length === 0 || isBlank(out[out.length - 1] ?? '');
  // The last paragraph ended on a heading: the next starts after a blank line.
  let blankAfterHeading = false;
  let kept: LineReading | null = null;
  for (let p = 0; p < paragraphs.length; p += 1) {
    const lines = linesOf(paragraphs[p] ?? '');
    const first = kept ?? reading(lines[0] ?? '');
    kept = null;
    let cue = false;
    if (first.capital) {
      // Followed directly by a line: the paragraph's own next line, else the next paragraph's first.
      let next: LineReading | null = null;
      if (lines.length > 1) next = reading(lines[1] ?? '');
      else if (p + 1 < paragraphs.length) next = kept = reading(firstLine(paragraphs[p + 1] ?? ''));
      cue = next !== null && !next.blank && !next.heading && !next.capital;
    }
    if ((first.heading || cue || (blankAfterHeading && !first.blank)) && !lastBlank()) out.push('');
    for (const line of lines) out.push(line);
    blankAfterHeading = lines.length === 1 ? first.heading : looksLikeHeading(lines[lines.length - 1] ?? '');
  }
  return out.join('\n');
}

/** A paragraph's first line, without splitting the whole of a long one. */
function firstLine(paragraph: string): string {
  const end = paragraph.indexOf('\n');
  return end === -1 ? paragraph : paragraph.slice(0, end);
}
