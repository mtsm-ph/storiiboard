import type { CopiesRead } from './copyKeys';

// The project's identity for its department copies (D.6b's additions; docs/SBD_FORMAT.md, "The project's identity").
// Each `copies` entry records the `meta.file_id` of the file that may update the copy; Update copy… writes an update only
// from that file, and a copy reads as trusted only there. Pure: the storage side reads the file's id and the row.

/** The entry field that names the file. */
export const ENTRY_FILE_ID = 'file_id';

/**
 * Whether an entry names this file. An entry with the field names this file only when it holds this file's id (null, or
 * any other value, names another file). An entry without it (listed before these additions) names this file, unless this
 * computer remembers the file as a twin of the project (a backup's, a version's or a copy's copy, an imported archive).
 * A file with no id of its own names nothing.
 */
export function namesThisFile(entry: Readonly<Record<string, unknown>>, fileId: string | null, rememberedTwin: boolean): boolean {
  if (Object.hasOwn(entry, ENTRY_FILE_ID)) return fileId !== null && fileId !== '' && entry[ENTRY_FILE_ID] === fileId;
  return !rememberedTwin;
}

/** Whether any listed entry names another file: the file is then a twin, and the one question is offered. */
export function namesAnotherFile(read: CopiesRead, fileId: string | null, rememberedTwin: boolean): boolean {
  return read.kind === 'list' && read.copies.some((entry) => !namesThisFile(entry, fileId, rememberedTwin));
}
