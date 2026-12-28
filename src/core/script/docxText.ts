import { isUpperCue } from './fountain';
import { looksLikeHeading, withoutParentheses } from './script';

// A Word document's paragraphs as a text Fountain's own rules read (more script formats, Kevin Dec 12; docs/SBD_FORMAT.md
// "The kept script", `docx`). Word sets paragraphs apart with spacing, not blank lines, so a scene heading or a
// character's cue written in Word has no blank line round it, which Fountain needs to tell it from action. One is put
// there, and only there: nothing else is moved, trimmed or changed.
//
// The paragraphs become one list of lines (Shift+Enter ends a line inside a paragraph, and pasted scripts are full of
// them), and each line is read by the same rules wherever Word ended the one before it:
// - a scene heading gets a blank line before and after it, where there is none and something is there;
// - a cue gets a blank line before it. A cue is a line in capitals as a cue is written (`capitalLine`), not a direction,
//   followed directly by an ordinary line: not blank, not a heading, not in capitals as a cue is, not a direction;
// - a direction (`CLOSE ON MARA`, `MOMENTS LATER`, `CUT TO:`; DIRECTIONS below) is never a cue, nor what a speaker says;
// - where the writer sets cues apart with blank lines (of the cues, at least four times as many have a blank line or
//   nothing before them as follow straight on from a line of text), a cue with none isn't one: it gets no blank line,
//   so an action line in capitals inside a block makes no character.
// Rust hands over at most 200,000 paragraphs (MAX_PARAGRAPHS in src-tauri/src/docx.rs); each line is read once, then
// looked at a fixed number of times, and nothing is spread into a call.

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

/**
 * How a line in capitals that names a shot, a cut or a jump in time starts, in English and Spanish. Word scripts write
 * these as action lines in capitals, on a line of their own with the text under them, which is just how a cue looks: read
 * as one, `CLOSE ON MARA` would be a character and the line under it her dialogue. So a line that starts with one of
 * these is never a cue, nor what a speaker says. Not `SUPER` (a building's super is a character) and not `FIN` alone (a
 * name). Composed (NFC), as the line is compared.
 */
const DIRECTIONS: readonly string[] = [
  'CLOSE ON', 'CLOSER ON', 'CLOSE UP', 'CLOSE-UP', 'CLOSEUP', 'CLOSE ANGLE', 'EXTREME CLOSE', 'ANGLE ON', 'ANOTHER ANGLE',
  'NEW ANGLE', 'REVERSE ANGLE', 'LOW ANGLE', 'HIGH ANGLE', 'WIDE ON', 'WIDE SHOT', 'WIDE ANGLE', 'WIDER', 'TRACKING SHOT',
  'AERIAL SHOT', 'INSERT', 'POV', 'BACK TO', 'MONTAGE', 'BEGIN MONTAGE', 'END MONTAGE', 'END OF MONTAGE', 'SERIES OF SHOTS',
  'INTERCUT', 'FLASHBACK', 'BEGIN FLASHBACK', 'END FLASHBACK', 'END OF FLASHBACK', 'DREAM SEQUENCE', 'LATER', 'FADE IN',
  'FADE OUT', 'FADE TO', 'CUT TO', 'CUT BACK', 'SMASH CUT', 'MATCH CUT', 'JUMP CUT', 'HARD CUT', 'DISSOLVE', 'TITLE CARD',
  'OPENING TITLES', 'OPENING CREDITS', 'END CREDITS', 'THE END',
  'PRIMER PLANO', 'PRIMERÍSIMO PRIMER PLANO', 'PLANO', 'CONTRAPLANO', 'DETALLE DE', 'INSERTO', 'PUNTO DE VISTA', 'MONTAJE',
  'SECUENCIA DE MONTAJE', 'FIN DEL MONTAJE', 'FIN DE MONTAJE', 'SERIE DE PLANOS', 'FIN DEL FLASHBACK', 'FIN DE FLASHBACK',
  'VOLVEMOS A', 'DE VUELTA A', 'MÁS TARDE', 'FUNDIDO', 'CORTE A', 'DISOLVENCIA', 'DISUELVE A', 'CARTELA',
].map((start) => start.normalize('NFC'));

/** How a direction may end instead, after a space: `MARA'S POV`, `MOMENTS LATER`, `AÑOS DESPUÉS`. */
const DIRECTION_ENDS: readonly string[] = ['POV', 'LATER', 'EARLIER', 'DESPUÉS', 'ANTES', 'MÁS TARDE'].map((end) => ` ${end}`.normalize('NFC'));

/** What may follow a direction's start: the line's end, a space, a dash, a colon, a comma, a full stop or a `(`. */
const AFTER_START = new Set([' ', '-', '–', '—', ':', ',', '.', '(']);

/** Whether a line (not blank, not a heading) is a direction: in capitals, naming a shot, a cut or a jump in time. */
function isDirection(raw: string): boolean {
  const line = raw.trim().normalize('NFC');
  if (!isUpperCue(line)) return false;
  if (line.endsWith('TO:')) return true;
  for (const end of DIRECTION_ENDS) if (line.endsWith(end)) return true;
  for (const start of DIRECTIONS) {
    if (!line.startsWith(start)) continue;
    const after = line[start.length];
    if (after === undefined || AFTER_START.has(after)) return true;
  }
  return false;
}

// What the rules read of a line, as bits: each line is read once, into a byte.
const BLANK = 1;
const HEADING = 2;
/** In capitals as a cue is written (capitalLine). */
const CAPITAL = 4;
const DIRECTION = 8;

function reading(line: string): number {
  if (isBlank(line)) return BLANK;
  if (looksLikeHeading(line)) return HEADING;
  return (capitalLine(line, false) ? CAPITAL : 0) | (isDirection(line) ? DIRECTION : 0);
}

// A cue, by what is right before it.
/** A blank line, or nothing: the writer set it apart. */
const SET_APART = 1;
/** A heading: the heading's blank line after it sets it apart. */
const AFTER_HEADING = 2;
/** A line of text: it follows straight on. */
const RUN_ON = 3;

/** The paragraphs as lines, with a blank line either side of a scene heading and before a cue where none is there. */
export function docxText(paragraphs: readonly string[]): string {
  // One list of lines: most paragraphs are one line, so only those that aren't are split.
  const lines: string[] = [];
  for (const paragraph of paragraphs) {
    if (!paragraph.includes('\n')) lines.push(paragraph);
    else for (const line of paragraph.split('\n')) lines.push(line);
  }
  const n = lines.length;
  const read = new Uint8Array(n);
  for (let i = 0; i < n; i += 1) read[i] = reading(lines[i] ?? '');

  // The cues, and how many of them the writer set apart and how many follow straight on from a line of text.
  const cue = new Uint8Array(n);
  let setApart = 0;
  let runOn = 0;
  for (let i = 0; i + 1 < n; i += 1) {
    // A line in capitals that isn't a direction, followed by an ordinary line (none of the four bits).
    if ((read[i] ?? 0) !== CAPITAL || read[i + 1] !== 0) continue;
    const before = i === 0 ? BLANK : (read[i - 1] ?? 0);
    if (before & BLANK) {
      cue[i] = SET_APART;
      setApart += 1;
    } else if (before & HEADING) {
      cue[i] = AFTER_HEADING;
    } else {
      cue[i] = RUN_ON;
      runOn += 1;
    }
  }
  // Where the writer sets cues apart with blank lines, one without is an action line in capitals, not a cue.
  const runOnIsCue = setApart < 4 * runOn;

  const out: string[] = [];
  for (let i = 0; i < n; i += 1) {
    const r = read[i] ?? 0;
    const previous = i === 0 ? BLANK : (read[i - 1] ?? 0);
    // A blank line goes in before this one only when something is there and it isn't blank already.
    if (!(r & BLANK) && !(previous & BLANK)) {
      if (r & HEADING || previous & HEADING || (cue[i] === RUN_ON && runOnIsCue)) out.push('');
    }
    out.push(lines[i] ?? '');
  }
  return out.join('\n');
}
