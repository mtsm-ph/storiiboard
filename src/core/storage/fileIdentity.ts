import { COPIES_META_KEY, MAX_COPIES_LENGTH, readCopies, type CopiesRead } from '../model/copyKeys';
import { namesAnotherFile, namesThisFile } from '../model/copyFileId';
import { fileIdsSql, MAX, readable, REVOKE_ROOM, UNREVOKED, withFileIds } from './copiesSql';
import { dropMark } from './backupMark';
import type { ProjectFile, Statement } from './driver';
import { setMeta } from './migrate';
import { isTwin } from './settings';

// A file's identity for the project's department copies (D.6b's additions; docs/SBD_FORMAT.md, "The project's
// identity"). Every file the app makes as a twin of the project gets a fresh `meta.file_id`, and in the same step every
// `copies` entry lacking `file_id` gets null, so it names another file before anything else can write the row. Every
// write of entries' ids keeps the row within its bound with REVOKE_ROOM for each unrevoked entry, so a revoke always
// fits; when it wouldn't fit, nothing is written. Never an op: meta rows, outside History.

/** The file's own `meta.file_id`, or null when it has none, or an empty or non-text one (those get a fresh id). */
export async function fileIdOf(file: ProjectFile): Promise<string | null> {
  // The whole stored value, never cut short, as Rust reads it: an id of any length is the file's own.
  const [row] = await file.query("SELECT CASE WHEN typeof(value) = 'text' THEN value END AS value FROM meta WHERE key = 'file_id'");
  return row && typeof row.value === 'string' && row.value !== '' ? row.value : null;
}

/** The file's id, written first when it has none (before any entry is stamped with it). */
export async function ensureFileId(file: ProjectFile, now = new Date()): Promise<string> {
  const known = await fileIdOf(file);
  if (known !== null) return known;
  const id = crypto.randomUUID();
  await file.tx([setMeta('file_id', id, now)]);
  return id;
}

/** The `copies` row as readCopies reads it, at most one character past its bound. */
async function copiesRead(file: ProjectFile): Promise<CopiesRead> {
  const [row] = await file.query(
    `SELECT typeof(value) AS kind, CASE WHEN typeof(value) = 'text' THEN substr(value, 1, ${String(MAX_COPIES_LENGTH + 1)}) END AS value FROM meta WHERE key = ?`,
    [COPIES_META_KEY],
  );
  if (row === undefined) return readCopies(undefined);
  return row.kind === 'text' ? readCopies(row.value) : { kind: 'unreadable' };
}

/** What a file knows of itself for the copies: its id, and whether this computer remembers it as a twin. */
export interface FileSelf {
  fileId: string | null;
  rememberedTwin: boolean;
}

export async function fileSelf(file: ProjectFile): Promise<FileSelf> {
  return { fileId: await fileIdOf(file), rememberedTwin: isTwin(file.path) };
}

/**
 * Whether the copy's entry names this file (Update copy… reads so). A copy not listed names no other file either: its
 * refusal is the plan's own (not listed, not made), said in its own words.
 */
export async function entryNamesThisFile(file: ProjectFile, copyId: string): Promise<boolean> {
  const read = await copiesRead(file);
  const entry = read.kind === 'list' ? read.copies.find((listed) => listed.copy_id === copyId) : undefined;
  if (entry === undefined) return true;
  const self = await fileSelf(file);
  return namesThisFile(entry, self.fileId, self.rememberedTwin);
}

/** The copies whose entries name another file than this one: Update copy… is off for each, decided per row. */
export async function copiesNamingAnotherFile(file: ProjectFile): Promise<Set<string>> {
  const self = await fileSelf(file);
  const read = await copiesRead(file);
  if (read.kind !== 'list') return new Set();
  return new Set(read.copies.filter((entry) => !namesThisFile(entry, self.fileId, self.rememberedTwin)).flatMap((entry) => (typeof entry.copy_id === 'string' ? [entry.copy_id] : [])));
}

/** Whether any entry of the file's list names another file: Update copy… then offers the one question. */
export async function copiesNameAnotherFile(file: ProjectFile): Promise<boolean> {
  const self = await fileSelf(file);
  return namesAnotherFile(await copiesRead(file), self.fileId, self.rememberedTwin);
}

/** A statement writing the row's entries' ids (fileIdsSql), only while the result keeps every unrevoked entry's room. */
export function fileIdsStatement(mode: 'lacking' | 'all', id: string | null, untrust: boolean, at: string): Statement {
  return { sql: fileIdsSql(mode, untrust), params: [id, at, COPIES_META_KEY, id] };
}

/**
 * The statements that make a file a twin (Open version, Open backup, Open a copy, an imported Full archive): a fresh
 * `file_id`, and null `file_id` in every entry lacking one, in one transaction. When the nulls wouldn't fit the row's
 * bound, the twin is written without its `copies` row (a row this version can't read is left as it is): a twin holds no copies to update, and
 * the project keeps its own list. `trusted` stays as it was: the entries name another file, so none reads as trusted.
 * A complete backup's mark is deleted too.
 */
export function twinStatements(now: Date): Statement[] {
  const at = now.toISOString();
  return [
    setMeta('file_id', crypto.randomUUID(), now),
    fileIdsStatement('lacking', null, false, at),
    // Only a row this version reads, and only when the nulls would take it past its bound: one it can't read stays as it is.
    { sql: `DELETE FROM meta WHERE key = ? AND ${readable(`length(${withFileIds('lacking')}) + ${String(REVOKE_ROOM)} * ${UNREVOKED} > ${MAX} AND EXISTS (SELECT 1 FROM json_each(meta.value, '$.copies') AS n WHERE json_type(n.value, '$.file_id') IS NULL)`)}`, params: [COPIES_META_KEY, null] },
    // A twin is never the complete backup that passed its check, even when made from it (backupMark.ts).
    dropMark(),
  ];
}

/** Makes an open file a twin of its project (twinStatements), in one transaction. */
export async function markTwin(file: ProjectFile, now = new Date()): Promise<void> {
  await file.tx(twinStatements(now));
}
