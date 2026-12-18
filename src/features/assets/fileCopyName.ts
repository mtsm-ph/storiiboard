import { isPdfName } from './attachmentEdits';

// The name Save a copy suggests for a file kept in Assets (D.7, kind `file`). The desktop app's Save dialog writes only
// names that end in a kind it knows (src-tauri/src/export.rs: an export's, a kept script's copy's, and for these files
// FILE_COPY_EXTENSIONS, which this list matches; fileCopyName.test.ts reads both), so a copy is offered only under such
// a name: never a program, a script, a project or its lock. An `.xml` is kept and given back only when its bytes aren't a
// web page, a drawing (SVG or MathML) or an Office document (xmlKind.ts), checked where the bytes are in hand.

/** export.rs's FILE_COPY_EXTENSIONS, and the export and copy kinds a file may also be (pdf, png, csv, txt…). */
export const FILE_COPY_EXTENSIONS = [
  'docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp', 'odg', 'md', 'pages', 'numbers', 'key', 'jpg', 'jpeg', 'gif', 'webp',
  'tif', 'tiff', 'heic', 'heif', 'bmp', 'dng', 'cr2', 'cr3', 'nef', 'arw', 'raf', 'orf', 'psd', 'ai', 'mov', 'm4v',
  'mxf', 'avi', 'mkv', 'webm', 'wav', 'mp3', 'm4a', 'aif', 'aiff', 'flac', 'cube', '3dl', 'srt', 'edl', 'fcpxml',
  'ale', 'otio', 'ics', 'vcf', 'ase', 'spmd', 'rtf', 'eps', 'xml',
] as const;
/** What export.rs's Save dialog takes besides (EXTENSIONS and COPY_EXTENSIONS), which a kept file can be too. */
export const ALSO_SAVED = ['csv', 'png', 'pdf', 'mp4', 'json', 'txt', 'fountain', 'fdx'];

const SAVED = new Set<string>([...FILE_COPY_EXTENSIONS, ...ALSO_SAVED]);

/** The extension a stored picture's bytes take: they were redrawn, so a HEIC's copy is a JPEG (or a PNG). */
const PICTURE_EXTENSION: Readonly<Record<string, string>> = { 'image/jpeg': 'jpg', 'image/png': 'png' };

/**
 * The name a copy is saved under: the file's own, or for a picture stored redrawn, its name with the stored picture's
 * extension. Null when that name can't be saved (a kind not on the list, or a name a disk can't take), so the row says
 * so rather than suggest a name the Save dialog refuses.
 */
export function fileCopyName(sourceName: string, mime: string): string | null {
  const name = sourceName.trim();
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  // A JPEG or PNG in Assets is always a redrawn picture (assetFiles.ts): the type is the stored bytes'.
  const pictureExtension = PICTURE_EXTENSION[mime];
  const saveAs = pictureExtension ? `${stem}.${pictureExtension}` : name;
  const extension = saveAs.lastIndexOf('.') > 0 ? saveAs.slice(saveAs.lastIndexOf('.') + 1).toLowerCase() : '';
  if (!SAVED.has(extension)) return null;
  // The same checks as a PDF's name (no folder, drive, leading dot, device name or * ? " < > |), whatever its kind.
  return isPdfName(`${saveAs.slice(0, saveAs.length - extension.length - 1)}.pdf`) ? saveAs : null;
}

/**
 * Whether Assets may add a file of this name and type (M2): only one it could give back through Save a copy, so nothing
 * goes in that can't come out. A picture redrawn (JPEG, PNG or HEIC by its bytes) always can: it is saved as its stored
 * JPEG or PNG.
 */
export function canAddKind(sourceName: string, mime: string, redrawn: boolean): boolean {
  return redrawn || fileCopyName(sourceName, mime) !== null;
}
