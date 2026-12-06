import { parseFdx } from './fdx';
import { parseFountain } from './fountain';
import type { Script } from './script';

/** The byte order mark some editors put first in a text file, by its code so no invisible character sits in the source. */
export const BOM = String.fromCharCode(0xfeff);

/** The text without a byte order mark in front. */
export const withoutBom = (text: string): string => (text.startsWith(BOM) ? text.slice(1) : text);

/** Whether a script file's text is Final Draft's XML: what parseScript reads as .fdx, whatever the file is called. */
export const isFdxText = (text: string): boolean => /^\s*(?:<\?xml[^>]*>\s*)?<FinalDraft\b/.test(withoutBom(text));

/** A script file's scenes, by what's in it: Final Draft's XML, or Fountain (also .spmd and plain .txt). */
export function parseScript(text: string): Script {
  return isFdxText(text) ? parseFdx(text) : parseFountain(text);
}
