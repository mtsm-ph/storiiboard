// A plain text or Markdown script's bytes as text (more script formats, Kevin Dec 12): UTF-16 when the file starts with
// its mark, else UTF-8 when every byte reads as UTF-8, else Windows-1252, the code page an older Windows editor saves in,
// and the import says so. Only .txt and .md come here: a .fountain or .spmd file is decoded as before.

export interface DecodedText {
  text: string;
  /** Read as Windows-1252, since it wasn't UTF-8: the import tells the person to check its accents and quotes. */
  windows1252: boolean;
}

/** A text file's bytes as text: the mark (UTF-16's or UTF-8's) never in it. */
export function decodeText(bytes: ArrayBuffer): DecodedText {
  const head = new Uint8Array(bytes, 0, Math.min(2, bytes.byteLength));
  // `ignoreBOM: false` (the default) takes each decoder's own mark off, so the text starts after it.
  if (head[0] === 0xff && head[1] === 0xfe) return { text: new TextDecoder('utf-16le').decode(bytes), windows1252: false };
  if (head[0] === 0xfe && head[1] === 0xff) return { text: new TextDecoder('utf-16be').decode(bytes), windows1252: false };
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), windows1252: false };
  } catch {
    return { text: new TextDecoder('windows-1252').decode(bytes), windows1252: true };
  }
}
