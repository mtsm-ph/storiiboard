import { fdxHeadingOffsets, fdxScriptBody, parseFdx } from './fdx';
import { fountainBodyStart, parseFountain } from './fountain';
import { withoutBom } from './parse';
import { pdfItemsOfText, screenplayPdfScenes } from './pdfLayout';

// Where each scene starts in a kept script's text (7.7, read_script; docs/SBD_FORMAT.md "The kept script"): the scenes
// the import's own parser finds in it, by rule, each with the character offset of its heading. Free of the UI and the
// file system, as the parsers are, so the MCP server reads a kept script with the app's own rules.

export type KeptFormat = 'fountain' | 'fdx' | 'pdf';

export interface SceneAt {
  /** The number the script prints, or null. */
  number: string | null;
  /** The heading as written, spaces tidied: `INT. KITCHEN - NIGHT`. */
  heading: string;
  /** Where its heading starts in the text (UTF-16 code units, as JavaScript counts), or null when it can't be found. */
  at: number | null;
}

/** A Fountain line as its heading reads: a note taken off, a forced heading's dot, a scene number between #s. */
function fountainHeading(line: string): string {
  const bare = line.replace(/\[\[(?:(?!\]\]).)*\]\]/g, '').trim();
  const unforced = /^\.[^.]/.test(bare) ? bare.slice(1) : bare;
  return unforced
    .replace(/\s*#([^#\s][^#]*)#\s*$/, '')
    .normalize('NFC')
    .trim()
    .replace(/\s+/g, ' ');
}

/**
 * A Fountain script's scene headings found in its text, in order: each scene parseFountain finds, at the first line
 * after the one before it that reads as its heading, outside the boneyard (`/* … *\/`, which the parser leaves out),
 * and only from where the parser's body starts (round 3: a title value written like a heading, `.HEADING` included, is
 * never taken for the scene).
 */
function fountainScenes(text: string, bodyStart: number): SceneAt[] {
  const { scenes } = parseFountain(text);
  const boneyard = [...text.matchAll(/\/\*[\s\S]*?\*\//g)].map((m) => [m.index, m.index + m[0].length] as const);
  const lines: { at: number; heading: string }[] = [];
  let start = 0;
  for (const line of text.split('\n')) {
    const at = start;
    start += line.length + 1;
    // A line ending before the body is title page; one the body starts inside (after a note taken out) counts from there.
    if (at + line.length < bodyStart || boneyard.some(([from, to]) => at >= from && at < to)) continue;
    const heading = fountainHeading(withoutBom(line).replace(/\r$/, ''));
    if (heading !== '') lines.push({ at: Math.max(bodyStart, at + (line.length - line.trimStart().length)), heading });
  }
  let next = 0;
  return scenes.map((scene) => {
    const found = lines.findIndex((line, i) => i >= next && line.heading === scene.heading);
    if (found === -1) return { number: scene.number, heading: scene.heading, at: null };
    next = found + 1;
    return { number: scene.number, heading: scene.heading, at: lines[found]?.at ?? null };
  });
}

/**
 * What an assistant is given of a kept script (7.7 round 2, Phase 7 decision 14: no street address in any read tool):
 * the text from the first scene heading the format's parser finds (from its line's start, for a Fountain or a PDF's
 * text), and never from before the parser's body (round 3: a Fountain title page, a PDF's cover), so a title page (the
 * contact and address a writer puts there) is never given, even with a title written like a heading. Final Draft gives
 * only its script's paragraphs, from the first heading to the end of <Content> (fdxScriptBody). With no heading at all:
 * the text after a Fountain title block or a PDF's cover, else the whole text (Final Draft: its whole <Content>). The
 * scenes' offsets count in the text returned.
 */
export function keptScriptBody(whole: string, format: KeptFormat): { text: string; scenes: SceneAt[] } {
  if (format === 'fdx') {
    // Round 3: only the script's own paragraphs, from the first heading to the end of <Content> (fdxScriptBody).
    if (!/<FinalDraft\b/.test(whole)) return { text: '', scenes: [] };
    const { scenes } = parseFdx(whole);
    const { text, at } = fdxScriptBody(whole);
    return { text, scenes: scenes.map((scene, i) => ({ number: scene.number, heading: scene.heading, at: at[i] ?? null })) };
  }
  // Nothing before the parser's own body is ever given: the text after a Fountain title page, or after a PDF's cover
  // when the reader took its first page for one (round 3).
  const { found, bodyStart } = scenesAndBody(whole, format);
  const first = found.find((scene) => scene.at !== null)?.at ?? null;
  // From the start of the heading's line, since a PDF prints the scene number left of it; never before the body.
  const cut = Math.min(whole.length, Math.max(bodyStart, first === null ? 0 : whole.lastIndexOf('\n', first - 1) + 1));
  return {
    text: whole.slice(cut),
    scenes: found.map((scene) => ({ ...scene, at: scene.at === null ? null : scene.at - cut })),
  };
}

/** A Fountain or PDF text's scenes, and where the parser's body starts in it (after a title page or cover; else 0). */
function scenesAndBody(text: string, format: 'fountain' | 'pdf'): { found: SceneAt[]; bodyStart: number } {
  if (format === 'fountain') {
    const bodyStart = fountainBodyStart(text);
    return { found: fountainScenes(text, bodyStart), bodyStart };
  }
  const { script, at, coverEnd } = screenplayPdfScenes(pdfItemsOfText(text));
  // From the start of the line the cover's end is on (its first run may follow a scene number in the margin).
  const bodyStart = coverEnd === null ? 0 : coverEnd >= text.length ? text.length : text.lastIndexOf('\n', coverEnd - 1) + 1;
  return {
    found: script.scenes.map((scene, i) => ({ number: scene.number, heading: scene.heading, at: at[i] ?? null })),
    bodyStart,
  };
}

/** The scenes of a kept script, by its format's parser, each with where its heading starts in the text. */
export function keptScriptScenes(text: string, format: KeptFormat): SceneAt[] {
  if (format === 'fdx') {
    // A file that isn't Final Draft's XML (hand-edited) has no scenes here, rather than stopping the read.
    if (!/<FinalDraft\b/.test(text)) return [];
    const { scenes } = parseFdx(text);
    const at = fdxHeadingOffsets(text);
    return scenes.map((scene, i) => ({ number: scene.number, heading: scene.heading, at: at[i] ?? null }));
  }
  return scenesAndBody(text, format).found;
}
