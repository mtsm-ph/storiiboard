import { fdxHeadingOffsets, parseFdx } from './fdx';
import { parseFountain } from './fountain';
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
 * after the one before it that reads as its heading, outside the boneyard (`/* … *\/`, which the parser leaves out).
 */
function fountainScenes(text: string): SceneAt[] {
  const { scenes } = parseFountain(text);
  const boneyard = [...text.matchAll(/\/\*[\s\S]*?\*\//g)].map((m) => [m.index, m.index + m[0].length] as const);
  const lines: { at: number; heading: string }[] = [];
  let start = 0;
  for (const line of text.split('\n')) {
    const at = start;
    start += line.length + 1;
    if (boneyard.some(([from, to]) => at >= from && at < to)) continue;
    const heading = fountainHeading(withoutBom(line).replace(/\r$/, ''));
    if (heading !== '') lines.push({ at: at + (line.length - line.trimStart().length), heading });
  }
  let next = 0;
  return scenes.map((scene) => {
    const found = lines.findIndex((line, i) => i >= next && line.heading === scene.heading);
    if (found === -1) return { number: scene.number, heading: scene.heading, at: null };
    next = found + 1;
    return { number: scene.number, heading: scene.heading, at: lines[found]?.at ?? null };
  });
}

/** The scenes of a kept script, by its format's parser, each with where its heading starts in the text. */
export function keptScriptScenes(text: string, format: KeptFormat): SceneAt[] {
  if (format === 'fountain') return fountainScenes(text);
  if (format === 'fdx') {
    // A file that isn't Final Draft's XML (hand-edited) has no scenes here, rather than stopping the read.
    if (!/<FinalDraft\b/.test(text)) return [];
    const { scenes } = parseFdx(text);
    const at = fdxHeadingOffsets(text);
    return scenes.map((scene, i) => ({ number: scene.number, heading: scene.heading, at: at[i] ?? null }));
  }
  const { script, at } = screenplayPdfScenes(pdfItemsOfText(text));
  return script.scenes.map((scene, i) => ({ number: scene.number, heading: scene.heading, at: at[i] ?? null }));
}
