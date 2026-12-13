import { ASSET_OVER_LIMIT, type FileHead, type PictureFile } from '../../app/pictures';
import { t } from '../../core/i18n';
import { fileMime, isRedrawnPicture, MIME_HEAD, signatureMime } from '../../core/media/fileMime';
import { prepareImage, readablePicture } from '../../core/media/image';
import { imageStatements, mediaProps, textFileStatement, type PreparedImage } from '../../core/media/store';
import { MAX_PDF_BYTES } from '../../core/model/attachment';
import { isLiveFolder } from '../../core/model/folder';
import type { Props, SbdRecord } from '../../core/model/record';
import type { Change } from '../../core/ops/ops';
import { keyAfterKeys } from '../../core/ops/order';
import type { Statement } from '../../core/storage/driver';
import { canHold, sha256 } from './attachmentEdits';
import { canAddKind } from './fileCopyName';

// Files added in Assets (D.7 part 3a, docs/SBD_FORMAT.md, Files): any file the person chooses or drops becomes a `media`
// record of kind `file`, on what Attach to names and in the folder chosen. Inside (at most 50 MB, MAX_PDF_BYTES) its
// bytes are kept byte for byte in `media_files`, as a PDF's; a picture (JPEG, PNG or HEIC, by its bytes) is stored as
// every picture is, redrawn and cleaned, since the door refuses EXIF in any stored JPEG or PNG. Anything larger is
// refused for now: files beside the project come in part 3b. All of one add is one edit, so one ⌘Z.

type Records = Readonly<Record<string, SbdRecord>>;

/** The pictures' own cap (src-tauri/src/pictures.rs, MAX_BYTES): a picture is held by its decode limits, not 50 MB. */
export const MAX_PICTURE_BYTES = 200 * 1024 * 1024;
/** The most one Add reads into the page, all its files together (L6). */
export const MAX_ADD_BYTES = 200 * 1024 * 1024;

/** Why a file isn't added: over 50 MB, a picture over its own cap, a kind Save a copy couldn't give back, a full Add. */
export type AssetRefusal = 'tooBig' | 'pictureTooBig' | 'kind' | 'addFull';

/** A file looked at before it is read: its size and its kind, from its first bytes, else its name. */
export interface ProbedAssetFile {
  file: PictureFile;
  name: string;
  path?: string;
  size: number;
  /** Its type, by its bytes' signature, else its name: the record's `mime`, shown only. */
  mime: string;
  /** Its type by its bytes' signature alone (else application/octet-stream): its `media_files` row's. */
  storedMime: string;
  /** Stored as a picture is (redrawn), never byte for byte. */
  picture: boolean;
  /** Refused before anything is read (part 3a); null when it can be added. */
  refused: AssetRefusal | null;
}

/** A file ready to store. */
export type PreparedAssetFile =
  | { kind: 'inside'; name: string; mime: string; storedMime: string; bytes: Uint8Array<ArrayBuffer>; sha256: string }
  | { kind: 'picture'; name: string; path?: string; image: PreparedImage; sha256: string };

/** What prepares a picture: the app's own path (the HEIC decoder through readablePicture, then prepareImage). */
export type PreparePicture = (file: Blob & { name?: string }) => Promise<PreparedImage>;

export const preparePicture: PreparePicture = async (file) => prepareImage(await readablePicture(file));

/** The words for a refusal, as the window's line and as the error a prepare throws. */
export function refusalLine(refusal: AssetRefusal): string {
  switch (refusal) {
    case 'tooBig':
      return t('assets.files.overLimit');
    case 'pictureTooBig':
      return t('assets.files.pictureOverLimit');
    case 'kind':
      return t('assets.files.kindRefused');
    case 'addFull':
      return t('assets.files.addFull');
  }
}

/**
 * Looks at a chosen or dropped file without reading it whole (M1): its size (by metadata in the desktop app) and its
 * first bytes, for its kind. A picture (JPEG, PNG or HEIC by its bytes) is held to the pictures' cap; any other file to
 * 50 MB and to the kinds Save a copy can give back (canAddKind).
 */
export async function probeAssetFile(file: PictureFile): Promise<ProbedAssetFile> {
  const found = file.head ? await file.head() : await headOf(await file.read());
  const head = found.head.subarray(0, MIME_HEAD);
  const mime = fileMime(head, file.name);
  const picture = isRedrawnPicture(mime);
  const refused: AssetRefusal | null = picture
    ? found.size > MAX_PICTURE_BYTES
      ? 'pictureTooBig'
      : null
    : found.size > MAX_PDF_BYTES
      ? 'tooBig'
      : canAddKind(file.name, mime, false)
        ? null
        : 'kind';
  return { file, name: file.name, ...(file.path ? { path: file.path } : {}), size: found.size, mime, storedMime: signatureMime(head, file.name), picture, refused };
}

async function headOf(blob: Blob): Promise<FileHead> {
  return { size: blob.size, head: new Uint8Array(await blob.slice(0, MIME_HEAD).arrayBuffer()) };
}

/** Whether one Add can take this file too, `total` bytes already taken (L6): its own refusal, else a full Add. */
export function addRefusal(probed: Pick<ProbedAssetFile, 'refused' | 'size'>, total: number): AssetRefusal | null {
  return probed.refused ?? (total + probed.size > MAX_ADD_BYTES ? 'addFull' : null);
}

/**
 * Reads a probed file within its cap and prepares it: its bytes hashed as they are, or a picture redrawn. The bytes read
 * go once it is prepared (only what is stored is kept). Throws with the refusal's line for a file refused or grown past
 * its cap, and for a picture that can't be read.
 */
export async function prepareAssetFile(probed: ProbedAssetFile, prepare: PreparePicture = preparePicture): Promise<PreparedAssetFile> {
  if (probed.refused) throw new Error(refusalLine(probed.refused));
  const cap = probed.picture ? MAX_PICTURE_BYTES : MAX_PDF_BYTES;
  const over = new Error(refusalLine(probed.picture ? 'pictureTooBig' : 'tooBig'));
  let blob: Blob;
  try {
    blob = probed.file.readForAssets ? await probed.file.readForAssets(probed.picture) : await probed.file.read();
  } catch (error) {
    if ((error instanceof Error ? error.message : String(error)) === ASSET_OVER_LIMIT) throw over;
    throw error;
  }
  if (blob.size > cap) throw over;
  if (probed.picture) {
    const image = await prepare(new File([blob], probed.name, { type: probed.mime }));
    return { kind: 'picture', name: probed.name, ...(probed.path ? { path: probed.path } : {}), image, sha256: image.original.sha256 };
  }
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return { kind: 'inside', name: probed.name, mime: probed.mime, storedMime: probed.storedMime, bytes, sha256: await sha256(bytes) };
}

/** What a prepared file stores, in bytes. */
export const storedSize = (file: PreparedAssetFile): number => (file.kind === 'inside' ? file.bytes.length : file.image.original.bytes.length);

/** A file's record props: an inside file's type and size; a picture's stored picture, with its original's path. */
function fileProps(file: PreparedAssetFile, folderId: string | null, projectPath: string): Props {
  const folder = folderId === null ? {} : { folder_id: folderId };
  if (file.kind === 'inside') return { kind: 'file', file: file.sha256, source_name: file.name, byte_size: file.bytes.length, mime: file.mime, ...folder };
  const source = { name: file.name, ...(file.path ? { path: file.path } : {}) };
  return { ...mediaProps(file.image, source, projectPath), kind: 'file', byte_size: file.image.original.bytes.length, ...folder };
}

/**
 * The edit that adds files to `parentId`, in `folderId` (null: no folder), in the order they came, with their bytes in
 * the same transaction: each SHA-256 written once (INSERT OR IGNORE keeps one already in the project). Nothing when the
 * parent can no longer hold an attachment; a folder gone meanwhile files them in no folder.
 */
/**
 * The edit a window makes only into the project it opened in (L7): nothing when another project is open by the time the
 * edit's turn comes.
 */
export function onlyInto<P, E extends { changes: Change[]; alsoWrite: Statement[] }>(openedIn: P, current: P, build: () => E): E | { changes: Change[]; alsoWrite: Statement[] } {
  return current === openedIn ? build() : { changes: [], alsoWrite: [] };
}

export function addFilesEdit(
  records: Records,
  projectId: string,
  parentId: string,
  folderId: string | null,
  files: readonly PreparedAssetFile[],
  projectPath: string,
  now: Date,
): { changes: Change[]; alsoWrite: Statement[] } {
  if (!canHold(records, parentId) || files.length === 0) return { changes: [], alsoWrite: [] };
  const folder = folderId !== null && isLiveFolder(records, projectId, folderId) ? folderId : null;
  const keys = Object.values(records)
    .filter((r) => r.parentId === parentId)
    .map((r) => r.sortKey);
  const changes: Change[] = [];
  const alsoWrite: Statement[] = [];
  const written = new Set<string>();
  for (const file of files) {
    const sortKey = keyAfterKeys(keys);
    keys.push(sortKey);
    changes.push({ kind: 'create', record: { id: crypto.randomUUID(), type: 'media', parentId, sortKey, props: fileProps(file, folder, projectPath) } });
    if (written.has(file.sha256)) continue;
    written.add(file.sha256);
    alsoWrite.push(...(file.kind === 'inside' ? [textFileStatement(file.sha256, file.bytes, file.storedMime, now)] : imageStatements(file.image, now)));
  }
  return { changes, alsoWrite };
}
