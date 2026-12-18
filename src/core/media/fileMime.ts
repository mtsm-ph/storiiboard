import { isJpeg, isPng } from './cleanPicture';
import { HEIF_HEAD, isHeif } from './heic';

// A file's type, as Assets shows it (D.7, kind `file`, docs/SBD_FORMAT.md, Files): from the bytes' signature where the
// app knows it, else from the name. It is shown only, never used to decide how anything opens, so a file that lies about
// itself (a picture named .docx) is still only that: a type in a row. The one thing it decides is whether a file is a
// picture the app redraws (JPEG, PNG, HEIC), and that is read from the bytes, never the name.

/** How many first bytes the signature reads: enough for a HEIC's brands, the longest. */
export const MIME_HEAD = Math.max(HEIF_HEAD, 16);

const BY_NAME: Readonly<Record<string, string>> = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odt: 'application/vnd.oasis.opendocument.text',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  odp: 'application/vnd.oasis.opendocument.presentation',
  pages: 'application/vnd.apple.pages',
  numbers: 'application/vnd.apple.numbers',
  key: 'application/vnd.apple.keynote',
  rtf: 'application/rtf',
  eps: 'application/postscript',
  xml: 'application/xml',
  txt: 'text/plain',
  md: 'text/markdown',
  csv: 'text/csv',
  srt: 'application/x-subrip',
  fdx: 'application/xml',
  fountain: 'text/plain',
  zip: 'application/zip',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  heic: 'image/heic',
  heif: 'image/heif',
  avif: 'image/avif',
  bmp: 'image/bmp',
  dng: 'image/x-adobe-dng',
  psd: 'image/vnd.adobe.photoshop',
  mov: 'video/quicktime',
  mp4: 'video/mp4',
  m4v: 'video/x-m4v',
  mxf: 'application/mxf',
  avi: 'video/x-msvideo',
  mkv: 'video/x-matroska',
  webm: 'video/webm',
  wav: 'audio/wav',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  aif: 'audio/aiff',
  aiff: 'audio/aiff',
  flac: 'audio/flac',
};

/** Kinds whose bytes are a zip (Office, OpenDocument, Apple's): the signature says zip, the name says which. */
const ZIPPED = new Set(['docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp', 'pages', 'numbers', 'key']);
/** Kinds whose bytes are an old Office compound file. */
const COMPOUND = new Set(['doc', 'xls', 'ppt']);

const extensionOf = (name: string): string => {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
};

function spells(bytes: Uint8Array, at: number, text: string): boolean {
  if (bytes.length < at + text.length) return false;
  for (let i = 0; i < text.length; i += 1) if (bytes[at + i] !== text.charCodeAt(i)) return false;
  return true;
}

const starts = (bytes: Uint8Array, list: readonly number[]): boolean => bytes.length >= list.length && list.every((b, i) => bytes[i] === b);

/**
 * An AVIF by its file type box: `avif` or `avis` as its major brand or a compatible one. It shares HEIF's container (and
 * its `mif1` brand), so it is read before a HEIC, which isHeif already never calls one.
 */
function isAvif(head: Uint8Array): boolean {
  if (!spells(head, 4, 'ftyp') || head.length < 12) return false;
  const size = new DataView(head.buffer, head.byteOffset, head.byteLength).getUint32(0);
  const end = size < 16 ? 12 : Math.min(size, head.length);
  for (let at = 8; at + 4 <= end; at += at === 8 ? 8 : 4) if (spells(head, at, 'avif') || spells(head, at, 'avis')) return true;
  return false;
}

/** The type the bytes' first bytes say, or null where the app doesn't know their signature. */
function bySignature(head: Uint8Array, extension: string): string | null {
  if (spells(head, 0, '%PDF-')) return 'application/pdf';
  if (isJpeg(head)) return 'image/jpeg';
  if (isPng(head)) return 'image/png';
  if (spells(head, 0, 'GIF87a') || spells(head, 0, 'GIF89a')) return 'image/gif';
  if (spells(head, 0, 'RIFF') && spells(head, 8, 'WEBP')) return 'image/webp';
  if (spells(head, 0, 'RIFF') && spells(head, 8, 'WAVE')) return 'audio/wav';
  if (spells(head, 0, 'RIFF') && spells(head, 8, 'AVI ')) return 'video/x-msvideo';
  if (spells(head, 0, 'FORM') && (spells(head, 8, 'AIFF') || spells(head, 8, 'AIFC'))) return 'audio/aiff';
  if (starts(head, [0x49, 0x49, 0x2a, 0x00]) || starts(head, [0x4d, 0x4d, 0x00, 0x2a])) return extension === 'dng' ? 'image/x-adobe-dng' : 'image/tiff';
  if (isAvif(head)) return 'image/avif';
  if (isHeif(head)) return 'image/heic';
  if (spells(head, 4, 'ftyp')) return spells(head, 8, 'qt  ') ? 'video/quicktime' : spells(head, 8, 'M4A ') ? 'audio/mp4' : 'video/mp4';
  if (spells(head, 0, 'fLaC')) return 'audio/flac';
  if (spells(head, 0, 'ID3') || starts(head, [0xff, 0xfb])) return 'audio/mpeg';
  if (spells(head, 0, '{\\rtf')) return 'application/rtf';
  // An EPS as PostScript text, or with the binary header that wraps it and a preview.
  if (spells(head, 0, '%!PS-Adobe') || starts(head, [0xc5, 0xd0, 0xd3, 0xc6])) return 'application/postscript';
  if (spells(head, 0, '8BPS')) return 'image/vnd.adobe.photoshop';
  if (starts(head, [0x06, 0x0e, 0x2b, 0x34])) return 'application/mxf';
  if (starts(head, [0x1a, 0x45, 0xdf, 0xa3])) return extension === 'webm' ? 'video/webm' : 'video/x-matroska';
  if (starts(head, [0x50, 0x4b, 0x03, 0x04])) return ZIPPED.has(extension) ? (BY_NAME[extension] ?? 'application/zip') : 'application/zip';
  if (starts(head, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return COMPOUND.has(extension) ? (BY_NAME[extension] ?? null) : 'application/x-ole-storage';
  return null;
}

/** A file's type: by its first bytes (at least MIME_HEAD of them) where known, else by its name's extension. */
export function fileMime(head: Uint8Array, name: string): string {
  const extension = extensionOf(name);
  return bySignature(head, extension) ?? BY_NAME[extension] ?? 'application/octet-stream';
}

/**
 * The type the bytes' signature says (the name only telling which zip or compound document), or
 * `application/octet-stream` where the app doesn't know it: what a stored file's `media_files` row is written under, so
 * a reader that decides by the stored kind (Open, a copy's files kept as they came) never takes a name's word for it.
 */
export function signatureMime(head: Uint8Array, name: string): string {
  return bySignature(head, extensionOf(name)) ?? 'application/octet-stream';
}

/** The pictures every picture's path redraws (cleaned, upright, at most 2560 px): JPEG, PNG and HEIC, by their bytes. */
const REDRAWN_PICTURES = new Set(['image/jpeg', 'image/png', 'image/heic']);

/** Whether a file of this type is stored as a picture is, never byte for byte (the door refuses EXIF in a JPEG or PNG). */
export const isRedrawnPicture = (mime: string): boolean => REDRAWN_PICTURES.has(mime);
