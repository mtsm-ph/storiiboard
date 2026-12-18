import { showInfo, showNotice } from '../../app/notice';
import { projectStore } from '../../app/projectStore';
import { isTauriApp } from '../../app/fileAccess';
import type { PictureFile } from '../../app/pictures';
import { t } from '../../core/i18n';
import { attachmentFields, MAX_PDF_BYTES, sizeLabel, type AttachmentFields } from '../../core/model/attachment';
import { scriptCopyName, type ScriptFormat } from '../../core/model/keptScript';
import type { SbdRecord } from '../../core/model/record';
import { readOriginal } from '../../core/media/store';
import { keyAfterKeys } from '../../core/ops/order';
import type { Change } from '../../core/ops/ops';
import type { Statement } from '../../core/storage/driver';
import { chooseExportFile, type ExportTarget } from '../../core/storage/exportFiles';
import { savedCopyWords } from './savedCopy';
import { namesXml, xmlIsPlain } from './xmlKind';

// The edits the Assets tile makes (3.11): PDFs and links added to the project or one of its items, renamed, sent to the
// Trash. Each is one op group, so one ⌘Z; a PDF's bytes are written with it, by SHA-256, as a picture's are.

type Records = Readonly<Record<string, SbdRecord>>;

/** The key after the parent's last child's, or after its last readable one past an odd imported key (6.23). */
export const nextKey = (records: Records, parentId: string): string =>
  keyAfterKeys(
    Object.values(records)
      .filter((r) => r.parentId === parentId)
      .map((r) => r.sortKey),
  );

/** Whether `parentId` is something an attachment can be on, live. */
export function canHold(records: Records, parentId: string): boolean {
  const parent = records[parentId];
  return parent !== undefined && parent.trashedAt === null && ['project', 'scene', 'shot', 'location', 'person'].includes(parent.type);
}

/** A PDF's bytes, kept once by content as a picture's are: no width, height or colour, which only pictures have. */
export function pdfFileStatement(sha256: string, bytes: Uint8Array, at: string): Statement {
  return {
    sql: `INSERT OR IGNORE INTO media_files (id, sha256, bytes, mime, width, height, byte_size, color_space, created_at, updated_at)
      VALUES (?, ?, ?, 'application/pdf', 0, 0, ?, '', ?, ?)`,
    params: [crypto.randomUUID(), sha256, bytes, bytes.length, at, at],
  };
}

export function newPdf(records: Records, parentId: string, name: string, sha256: string, byteSize: number, id: string = crypto.randomUUID()): Change[] {
  if (!canHold(records, parentId)) return [];
  return [
    {
      kind: 'create',
      record: { id, type: 'media', parentId, sortKey: nextKey(records, parentId), props: { kind: 'pdf', file: sha256, source_name: name, byte_size: byteSize } },
    },
  ];
}

export function newLink(records: Records, parentId: string, url: string, title: string, id: string = crypto.randomUUID()): Change[] {
  if (!canHold(records, parentId)) return [];
  return [
    {
      kind: 'create',
      record: { id, type: 'media', parentId, sortKey: nextKey(records, parentId), props: { kind: 'link', url, title: title.trim() } },
    },
  ];
}

/**
 * A file name a PDF can be saved as on any computer it may travel to: ending .pdf, without a folder or a drive in it,
 * not starting with a dot (what Save a copy's Rust side refuses, src-tauri/src/export.rs), and also without the
 * characters and device names Windows can't name a file with (* ? " < > |, CON, NUL, COM1…), so a project made on a
 * Mac still saves its PDFs on Windows.
 */
export const isPdfName = (name: string): boolean =>
  /\.pdf$/i.test(name) &&
  name.length > 4 &&
  !name.startsWith('.') &&
  // eslint-disable-next-line no-control-regex -- control characters are exactly what's refused here
  !/[/\\:*?"<>|\u0000-\u001f]/.test(name) &&
  !/^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\.|$)/i.test(name);

/**
 * The name an attachment takes from what was typed: a PDF's file name (".pdf" put on when it's missing), or a link's
 * title. Null when a PDF can't be called that (see isPdfName), so the Assets tile can put the old name back and say why.
 */
export function attachmentName(fields: AttachmentFields, typed: string): string | null {
  const trimmed = typed.trim();
  if (fields.kind !== 'pdf') return trimmed;
  const next = trimmed !== '' && !/\.pdf$/i.test(trimmed) ? `${trimmed}.pdf` : trimmed;
  return isPdfName(next) ? next : null;
}

/** A new name for an attachment (see attachmentName). Nothing when it's already that, or it can't be the name. */
export function renameAttachment(records: Records, id: string, name: string): Change[] {
  const record = records[id];
  const fields = record && record.trashedAt === null ? attachmentFields(record.props) : null;
  // A kept script keeps the name it was imported with (7.7): the next import replaces it. A `file` (D.7) isn't
  // renamed here: the Assets tile lists it by its name, read only.
  const next = fields && fields.kind !== 'script' && fields.kind !== 'file' ? attachmentName(fields, name) : null;
  if (!fields || next === null || next === fields.name) return [];
  return [{ kind: 'update', id, set: { [fields.kind === 'pdf' ? 'source_name' : 'title']: next } }];
}

export function trashAttachment(records: Records, id: string): Change[] {
  const record = records[id];
  return record && record.trashedAt === null && attachmentFields(record.props) ? [{ kind: 'trash', id }] : [];
}

export async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Whether bytes are a PDF: they start "%PDF-", whatever the file was called. */
export const isPdf = (bytes: Uint8Array): boolean => bytes.length >= 5 && String.fromCharCode(...bytes.slice(0, 5)) === '%PDF-';

/**
 * PDFs picked or dropped, each attached to `parentId` in an edit of its own: read, checked to be a PDF of at most 50 MB
 * (one that isn't is said and skipped), stored by content. Resolves to how many were added.
 */
export async function addPdfs(files: readonly PictureFile[], parentId: string): Promise<number> {
  let added = 0;
  for (const file of files) {
    try {
      const blob = await file.read();
      if (blob.size > MAX_PDF_BYTES) {
        showInfo(t('assets.pdfTooBig', { name: file.name, size: sizeLabel(blob.size) }));
        continue;
      }
      const bytes = new Uint8Array(await blob.arrayBuffer());
      if (!isPdf(bytes)) {
        showInfo(t('assets.notPdf', { name: file.name }));
        continue;
      }
      const sha = await sha256(bytes);
      const at = new Date().toISOString();
      const done = await projectStore
        .getState()
        .applyWith((now) => ({ changes: newPdf(now, parentId, file.name, sha, bytes.length), alsoWrite: [pdfFileStatement(sha, bytes, at)] }));
      if (done) added += 1;
    } catch (error) {
      showNotice(error);
    }
  }
  return added;
}

/**
 * A copy of the kept script's text (7.7), saved where the person chooses through src/core/storage: a Fountain file under
 * its own name, a Final Draft file as its .fdx, a PDF's text as .txt (scriptCopyName).
 */
export async function saveScriptCopy(sha256: string, sourceName: string, format: ScriptFormat | null): Promise<void> {
  const project = projectStore.getState().project;
  if (!project) return;
  const name = sourceName || t('assets.unnamedScript');
  const stored = await readOriginal(project.file, sha256);
  if (!stored) {
    showInfo(t('assets.pdfMissing', { name }));
    return;
  }
  const saveAs = scriptCopyName(sourceName, format);
  let target: ExportTarget | null = null;
  try {
    target = await chooseExportFile(saveAs, isTauriApp, 'copy');
    if (!target) return;
    await target.write(saveAs, stored.bytes);
    showInfo(savedCopyWords(saveAs, target.notMarked === true));
  } catch (error) {
    showNotice(error);
  } finally {
    await target?.end?.().catch(() => undefined);
  }
}

/** A copy of a stored PDF, saved where the person chooses: how it's opened outside Storiiboard. */
export async function savePdfCopy(sha256: string, name: string): Promise<void> {
  // A name from before names were checked (or a newer version's) is saved under a plain one.
  await saveStoredCopy(sha256, name, isPdfName(name) ? name : 'attachment.pdf');
}

/**
 * A copy of a file kept in Assets (D.7, kind `file`), its stored bytes as they are, saved where the person chooses under
 * `saveAs` (fileCopyName.ts), through src/core/storage as a PDF's copy is.
 */
export async function saveFileCopy(sha256: string, name: string, saveAs: string): Promise<void> {
  await saveStoredCopy(sha256, name, saveAs);
}

async function saveStoredCopy(sha256: string, name: string, saveAs: string): Promise<void> {
  const project = projectStore.getState().project;
  if (!project) return;
  const stored = await readOriginal(project.file, sha256);
  if (!stored) {
    showInfo(t('assets.pdfMissing', { name }));
    return;
  }
  // One that came in a project, an update or a backup: said before the Save dialog opens. Rust refuses the write too
  // (src-tauri/src/xml_kind.rs), whatever the page says.
  if (namesXml(saveAs) && !xmlIsPlain(stored.bytes)) {
    showNotice(t('error.xmlNotPlain'));
    return;
  }
  let target: ExportTarget | null = null;
  try {
    target = await chooseExportFile(saveAs, isTauriApp, 'copy');
    if (!target) return;
    await target.write(saveAs, stored.bytes);
    showInfo(savedCopyWords(saveAs, target.notMarked === true));
  } catch (error) {
    showNotice(error);
  } finally {
    // The file chosen is let go however it went (6.15 review).
    await target?.end?.().catch(() => undefined);
  }
}
