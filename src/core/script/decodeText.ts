// A plain text or Markdown script's bytes as text (more script formats, Kevin Dec 12): UTF-16 when the file starts with
// its mark, else UTF-8 when every byte reads as UTF-8, else Windows-1252, the code page an older Windows editor saves in,
// and the import says so. Only .txt and .md come here: a .fountain or .spmd file is decoded as before.

export interface DecodedText {
  text: string;
  /** Read as Windows-1252, since it wasn't UTF-8: the import tells the person to check its accents and quotes. */
  windows1252: boolean;
}

/** A text file's bytes as text: the mark (UTF-16's or UTF-8's) never in it, at its start or anywhere else. */
export function decodeText(bytes: ArrayBuffer): DecodedText {
  const head = new Uint8Array(bytes, 0, Math.min(3, bytes.byteLength));
  // `ignoreBOM: false` (the default) takes each decoder's own mark off, so the text starts after it.
  const utf16 = head[0] === 0xff && head[1] === 0xfe ? 'utf-16le' : head[0] === 0xfe && head[1] === 0xff ? 'utf-16be' : null;
  if (utf16) return { text: withoutMarks(new TextDecoder(utf16).decode(bytes)), windows1252: false };
  try {
    return { text: withoutMarks(new TextDecoder('utf-8', { fatal: true }).decode(bytes)), windows1252: false };
  } catch {
    // A file that starts with UTF-8's mark and still holds a byte that isn't UTF-8: Windows-1252 would read the mark as
    // `ï»¿`, and the first line (a heading, often) would be no heading. Its three bytes come off first.
    const utf8Mark = head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf;
    return { text: new TextDecoder('windows-1252').decode(utf8Mark ? bytes.slice(3) : bytes), windows1252: true };
  }
}

/**
 * The text without U+FEFF anywhere: two files joined leave the second one's mark in the middle, where it would stop a
 * heading or a Markdown mark at a line's start from being read. Windows-1252 never gives one.
 */
function withoutMarks(text: string): string {
  return text.includes('\uFEFF') ? text.replaceAll('\uFEFF', '') : text;
}
