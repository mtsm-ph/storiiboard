import { version as appVersion } from '../../../package.json';
import { copyEntry, isCopyId, MAX_COPY_ENTRY_LENGTH, type CopyEntry } from '../model/copyEntry';
import { COPIES_FORMAT, COPIES_META_KEY, COPY_KEY_META_KEY, makeCopyKey, MAX_COPIES_LENGTH, readCopies, type CopiesRead, type CopyListed } from '../model/copyKeys';
import { copyRows, newestTaken, updateChoice, updatePlan, type CopyRow } from '../model/copyUpdate';
import { copyContents, type CopyChoice, type CopyContents } from '../model/departmentCopy';
import type { SbdRecord } from '../model/record';
import { copyListedAt, loadRecords, stepAfter } from '../ops/ops';
import type { ProjectFile, SqlDriver, Statement } from './driver';
import { copyFileRows, importProjectJson, PROJECT_JSON_FORMAT, PROJECT_JSON_VERSION, ProjectJsonChangedError, schemaOf, type ImportReport, type JsonTable, type JsonValue, type ProjectJson } from './projectJson';
import { isTwin } from './settings';
import { SLATE_NUMBERS_UNKNOWN } from './slateNumbers';

// A department's copy, written (D.1; the rules are src/core/model/departmentCopy.ts, the format docs/SBD_FORMAT.md,
// "A department's copy"). A NEW database: the schema, then only the chosen records, then only the bytes of the files
// those records name; never the project copied and rows deleted from it, since SQLite's free pages keep deleted text.
// It goes through Import project data's own writer (projectJson.ts, importProjectJson): the rows are put together here
// as that file's tables, and the import builds the schema and fills it in one transaction, every stored file checked
// against its name at the import's door. So nothing reaches the file but what is listed here:
// - meta: the schema version, the app that wrote it, a new file id, the slate numbers' flag, the `copy` entry and the
//   copy's own key (`copy_key`, D.4); never the project's list of its copies (`copies`) nor any other row;
// - records: the chosen ones, each with only its props that go;
// - op_groups: one, "Copy made" (kind `copy_made`, no ops, off the undo stack), by the person exporting;
// - media_files and thumbnails: only those a chosen record names; luts: only those a chosen video names;
// - slate_numbers: only the chosen scenes' (numbers, never text: a number once on a slate is never given again).
// Every other table (ops, versions, lookups, read marks, Seen) is left empty.
//
// Before the copy's file is made, the open project lists it in its `copies` meta row with the same key (D.4, decision 8;
// src/core/model/copyKeys.ts), `made: false` until the file is under its name, so a copy never exists that its project
// doesn't know. That row is not an op: no History step and nothing ⌘Z takes back, since the key must never be in the log
// and undo must never forget a copy.

/** The `copy` entry's format: a reader that finds a higher one reads the file as an ordinary project. */
export const COPY_FORMAT = 1;

/** The meta key a department's copy names itself by. */
export const COPY_META_KEY = 'copy';

/** Said when the project's own id can't be read back from a copy's entry (`error.copyProjectId`). */
export const COPY_PROJECT_ID_REFUSED = 'This project’s id can’t be written into a copy.';

/** Said when the entry, every field put in shape, still doesn't read back through copyEntry (`error.copyEntryCheck`). */
export const COPY_ENTRY_CHECK_FAILED = 'The copy’s description didn’t pass its own check, so nothing was written.';

/** Said when the project's `copies` row can't be read: it is never written over, so no copy is made (`error.copiesUnreadable`). */
export const COPIES_UNREADABLE = 'This project’s list of its copies can’t be read, so no copy was made.';

/** Said when one more entry would take the `copies` row past its bound (`error.copiesFull`). */
export const COPIES_FULL = 'This project’s list of its copies is full, so no copy was made.';

/** Said when Update copy… names a copy the project doesn't list as made, or can't read (`error.copyNotUpdatable`). */
export const COPY_NOT_UPDATABLE = 'This project doesn’t list that copy as made, so it can’t be updated.';

/** Said when Update copy… names a revoked copy (`error.copyRevokedNoUpdate`). */
export const COPY_REVOKED_NO_UPDATE = 'That copy was revoked, so it gets no update.';

/** Said when revoking would take the `copies` row past its bound (`error.copiesFullNoRevoke`). */
export const COPIES_FULL_NO_REVOKE = 'This project’s list of its copies is full, so the copy wasn’t revoked.';

/**
 * Said when Update copy… is asked of a twin of the project (D.6b, `error.copyUpdateTwin`): a file in a Backups folder, or
 * one this computer opened as a backup's or a version's copy or a Full archive. Its list of updates may be older than the
 * project's, so it could write a number already used. Until Kevin answers on a project's identity.
 */
export const COPY_UPDATE_TWIN = 'This project was opened from a backup, a named version or a Full archive, so it makes no update: its list of updates may be older than the project’s.';

/** Said when Update copy… is asked of a file in a backups folder (D.6b, N4; `error.copyUpdateInBackups`). */
export const COPY_UPDATE_IN_BACKUPS = 'This file sits in a backups folder: Update copy… is off here.';

/**
 * Whether names compare without case where this file is: Windows paths (a drive or a share) and a Mac's (APFS and HFS+
 * by default) do; Linux's don't. As the system compares them, so `backups` is a Backups folder only where it is one.
 */
function caseless(path: string): boolean {
  if (/^[A-Za-z]:[\\/]/.test(path) || path.startsWith('\\\\') || path.startsWith('//')) return true;
  const agent = typeof navigator === 'undefined' ? '' : navigator.userAgent;
  return !/Linux/.test(agent) || /Android/.test(agent);
}

/**
 * Whether a project file sits where backups are kept (N4), so it is a backup, or a copy made in its folder: any folder on
 * its path named `Backups` (the one beside a project, and the app's own root for a synced project's, sbd.rs's
 * local_backups_root: `<app data>/Backups/<Project> <key>/`), or a pre-migration copy's name
 * (`<Project>.sbd.bak-v<N>-YYYY-MM-DD HH-mm`, backups.ts migrationBackupName).
 */
export function inBackupsFolder(path: string): boolean {
  const parts = path.split(/[\\/]/);
  const name = parts.at(-1) ?? '';
  const folders = parts.slice(0, -1);
  const fold = caseless(path);
  if (folders.some((folder) => (fold ? folder.toLowerCase() === 'backups' : folder === 'Backups'))) return true;
  return /\.bak-v\d+-\d{4}-\d{2}-\d{2} \d{2}-\d{2}$/.test(name);
}

/** Why Update copy… is off for this file (D.6b): in a backups folder, or remembered here as a twin; null when it isn't. */
export function twinRefusal(path: string): string | null {
  if (inBackupsFolder(path)) return COPY_UPDATE_IN_BACKUPS;
  return isTwin(path) ? COPY_UPDATE_TWIN : null;
}

/** Whether a project file is a twin of its project: twinRefusal says why. */
export const isTwinFile = (path: string): boolean => twinRefusal(path) !== null;

/** Said when counting an update would take the `copies` row past its bound (`error.copiesFullNoUpdate`). */
export const COPIES_FULL_NO_UPDATE = 'This project’s list of its copies is full, so no update was made.';

/**
 * Room kept in the `copies` row for each entry not yet revoked (D.6a review, M1 and L12): its `revoked_at`, so a revoke
 * always fits. Listing a copy and reserving an update need the row, with them, to keep this room per such entry; a revoke
 * is checked against the bound alone, and only a row filled by hand can refuse it.
 */
export const REVOKE_ROOM = 32;

/** How many entries in the row (inside readable() only) aren't revoked yet: each keeps REVOKE_ROOM. */
const UNREVOKED = `(SELECT count(*) FROM json_each(meta.value, '$.copies') AS c WHERE coalesce(json_type(c.value, '$.revoked_at'), 'null') = 'null')`;

/** The op group a copy's History starts with. */
export const COPY_MADE = 'copy_made';

/** The `copy` meta entry (docs/SBD_FORMAT.md). */
export interface CopyMeta {
  format: number;
  kind: 'complete' | 'partial';
  departments: string[];
  /** The person record of whoever made it (This is me), or null. */
  made_by: string | null;
  made_at: string;
  copy_id: string;
  project_id: string;
  /** The project's newest op group when the copy was made, or null for a project with no History. */
  made_from_step: string | null;
  /** "Leave out contact details" and "Leave out dialogue and action" as chosen (D.3b), also in the project's `copies` entry. */
  leave_out_contacts: boolean;
  leave_out_text: boolean;
  /** An update's number for its copy (D.6a): 1 for the first. Absent in a copy. */
  update?: number;
  /** The copy's op group of the newest change the project has brought in from it, or null (D.6a). Absent in a copy. */
  taken_through?: string | null;
}

/** The copy an update is for (D.6a): its id and key as the project lists them, the update's number and its time. */
interface CopyIdentity {
  copyId: string;
  key: string;
  update: number;
  /** The update's `made_at`, as reserved in the project's `update_times`. */
  madeAt: string;
}

export interface CopyRun {
  choice: CopyChoice;
  /** This is me on this computer, when it's a live person in the project; else null. */
  madeBy: string | null;
  /** Who the "Copy made" step is by, as every edit names its author. */
  author: string;
  now?: () => Date;
  signal?: AbortSignal;
}

/** What was written. */
export interface CopyWritten {
  meta: CopyMeta;
  contents: CopyContents;
}

/** What was written, and what the import's door left out (a stored file whose bytes aren't the ones its name says). */
export interface CopyWriteResult extends CopyWritten {
  report: ImportReport;
}

/** How many times the read is tried again when an edit lands while it reads. */
const READ_TRIES = 3;

/** Every string anywhere in a value. */
function strings(value: unknown, out: Set<string>): void {
  if (typeof value === 'string') out.add(value);
  else if (Array.isArray(value)) for (const item of value) strings(item, out);
  else if (typeof value === 'object' && value !== null) for (const item of Object.values(value)) strings(item, out);
}

async function changes(file: ProjectFile): Promise<number> {
  const [row] = await file.query('SELECT total_changes() AS changes');
  return Number(row?.changes);
}

/** The project's root project record. */
async function projectIdOf(file: ProjectFile): Promise<string> {
  const [row] = await file.query("SELECT id FROM records WHERE type = 'project' AND parent_id IS NULL ORDER BY sort_key, id LIMIT 1");
  if (!row) throw new Error('That project file has no project in it.');
  return String(row.id);
}

/**
 * The copy's tables, read from the open project. Read again from the start when an edit landed meanwhile, as the JSON
 * export is, so a picture and the record that names it are never from two moments.
 */
export function departmentCopyData(file: ProjectFile, run: CopyRun): Promise<{ data: ProjectJson; key: string } & CopyWritten> {
  return copyData(file, run, null);
}

/** departmentCopyData, or an update's (D.6a) with its copy's identity: only writeCopyUpdate passes one. */
async function copyData(file: ProjectFile, run: CopyRun, identity: CopyIdentity | null): Promise<{ data: ProjectJson; key: string } & CopyWritten> {
  for (let attempt = 0; attempt < READ_TRIES; attempt += 1) {
    const before = await changes(file);
    const read = await readCopy(file, run, identity);
    if ((await changes(file)) === before) return read;
  }
  throw new ProjectJsonChangedError();
}

async function readCopy(file: ProjectFile, run: CopyRun, identity: CopyIdentity | null): Promise<{ data: ProjectJson; key: string } & CopyWritten> {
  const now = (run.now ?? (() => new Date()))();
  // An update is made at the time its number was reserved with (update_times, D.6a).
  const at = identity?.madeAt ?? now.toISOString();
  const schema = await schemaOf(file);
  const columnsOf = (table: string): string[] => {
    const columns = schema.get(table);
    if (!columns) throw new Error(`That project file has no ${table} table.`);
    return columns.map((c) => c.name);
  };
  const projectId = await projectIdOf(file);
  const all = await loadRecords(file);
  const records: Record<string, SbdRecord> = Object.fromEntries(all.map((r) => [r.id, r]));
  const contents = copyContents(records, projectId, run.choice);
  run.signal?.throwIfAborted();

  const [version] = await file.query("SELECT value FROM meta WHERE key = 'schema_version'");
  const [newest] = await file.query('SELECT id FROM op_groups ORDER BY seq DESC LIMIT 1');
  const [slateFlag] = await file.query('SELECT value FROM meta WHERE key = ?', [SLATE_NUMBERS_UNKNOWN]);
  // The entry is checked by the reader the copy will be opened with (copyEntry, D.2) before anything is written: a project
  // id it couldn't read refuses the export, and who made it or the step it was made at, out of shape, go as null.
  if (!isCopyId(projectId)) throw new Error(COPY_PROJECT_ID_REFUSED);
  const step = newest ? String(newest.id) : null;
  const meta: CopyMeta = {
    format: COPY_FORMAT,
    kind: 'partial',
    departments: [...run.choice.departments],
    made_by: run.madeBy !== null && isCopyId(run.madeBy) ? run.madeBy : null,
    made_at: at,
    copy_id: identity?.copyId ?? crypto.randomUUID(),
    project_id: projectId,
    made_from_step: step !== null && isCopyId(step) ? step : null,
    leave_out_contacts: run.choice.leaveOutContacts,
    leave_out_text: run.choice.leaveOutText,
    // Read in the same pass as the records, so the marker and what the file holds are from one moment.
    ...(identity ? { update: identity.update, taken_through: await takenThrough(file, projectId, identity.copyId) } : {}),
  };
  // Every field is in shape by now, so this only fails on a bug (a department this version doesn't know, say): its own line.
  if (!copyEntry(meta)) throw new Error(COPY_ENTRY_CHECK_FAILED);
  const key = identity?.key ?? makeCopyKey();

  const tables: Record<string, JsonTable> = {};
  const metaRows: [string, string][] = [
    ['schema_version', String(version?.value)],
    ['app_version', appVersion],
    ['file_id', crypto.randomUUID()],
    [COPY_META_KEY, JSON.stringify(meta)],
    [COPY_KEY_META_KEY, key],
    ...(slateFlag ? [[SLATE_NUMBERS_UNKNOWN, String(slateFlag.value)] as [string, string]] : []),
  ];
  tables.meta = rowsFor(columnsOf('meta'), metaRows.map(([key, value]) => ({ id: crypto.randomUUID(), key, value, created_at: at, updated_at: at })));
  tables.records = rowsFor(
    columnsOf('records'),
    contents.records.map((r) => ({
      id: r.id,
      type: r.type,
      parent_id: r.parentId,
      sort_key: r.sortKey,
      props: JSON.stringify(r.props),
      trashed_at: null,
      trashed_by: null,
      created_at: r.createdAt,
      updated_at: r.updatedAt,
    })),
  );
  tables.op_groups = rowsFor(columnsOf('op_groups'), [
    {
      id: crypto.randomUUID(),
      seq: 1,
      kind: COPY_MADE,
      target_group_id: null,
      restore_to: null,
      stack_below: null,
      undo_top: null,
      redo_top: null,
      author: run.author,
      timestamp: at,
      created_at: at,
      updated_at: at,
    },
  ]);

  // The stored files the chosen records name, as Project data finds them: any SHA-256 in their props (after the props
  // that don't go are taken off, so a left-out prop's file stays out too). LUTs by the id a video names.
  const named = new Set<string>();
  const ids = new Set<string>();
  for (const record of contents.records) {
    for (const match of JSON.stringify(record.props).matchAll(/[0-9a-f]{64}/g)) named.add(match[0]);
    strings(record.props, ids);
  }
  const sceneIds = new Set(contents.records.filter((r) => r.type === 'scene').map((r) => r.id));
  Object.assign(tables, await copyFileRows(file, { named, lutIds: ids, sceneIds }, run.signal));

  const data: ProjectJson = {
    format: PROJECT_JSON_FORMAT,
    format_version: PROJECT_JSON_VERSION,
    schema_version: Number(version?.value),
    app_version: appVersion,
    exported_at: at,
    contents: 'project_data',
    tables,
  };
  return { data, key, meta, contents };
}

/** A table's rows from objects by column, in the schema's column order; a column an object lacks is null. */
function rowsFor(columns: string[], rows: Record<string, JsonValue>[]): JsonTable {
  return { columns, rows: rows.map((row) => columns.map((column) => row[column] ?? null)) };
}

const MAX = String(MAX_COPIES_LENGTH);

/**
 * Whether the `copies` row (`meta.value`) is one readCopies takes as a list, and then `then`: so a row this version can't
 * read is never written over. Text within the bound, JSON, an object whose `format` is the number 1, and whose `copies`
 * is a list of objects. Nested CASEs, so no JSON function ever runs on text that isn't JSON (it would throw, failing the
 * write) whatever order SQLite takes the terms of a WHERE in. Every column is named by its table, as json_each has
 * columns of its own (`value`, `type`).
 */
const readable = (then = '1'): string => `(CASE WHEN typeof(meta.value) = 'text' AND length(meta.value) <= ${MAX} AND json_valid(meta.value) THEN
  (CASE WHEN json_type(meta.value) = 'object' AND json_type(meta.value, '$.format') IN ('integer', 'real') AND json_extract(meta.value, '$.format') = 1
    AND json_type(meta.value, '$.copies') = 'array' AND NOT EXISTS (SELECT 1 FROM json_each(meta.value, '$.copies') AS e WHERE e.type <> 'object')
  THEN (${then}) ELSE 0 END) ELSE 0 END) = 1`;

/** Where the row's entry for a copy is (`$.copies[3]`), by its id; null where it lists none. Only inside readable(). */
const ENTRY_PATH = `(SELECT e.fullkey FROM json_each(meta.value, '$.copies') AS e WHERE json_extract(e.value, '$.copy_id') = ? LIMIT 1)`;

/**
 * The open project's `copies` row, read by readCopies: read by its type first, so no bytes or number ever come back as a
 * row (a value that isn't text is unreadable), and at most one character past the bound.
 */
export async function copiesOf(file: ProjectFile): Promise<CopiesRead> {
  const [row] = await file.query(
    `SELECT typeof(value) AS kind, CASE WHEN typeof(value) = 'text' THEN substr(value, 1, ${String(MAX_COPIES_LENGTH + 1)}) END AS value FROM meta WHERE key = ?`,
    [COPIES_META_KEY],
  );
  if (row === undefined) return readCopies(undefined);
  return row.kind === 'text' ? readCopies(row.value) : { kind: 'unreadable' };
}

/** Why the row didn't take an entry: unreadable (copiesOf) or full. */
async function refusal(file: ProjectFile): Promise<Error> {
  return new Error((await copiesOf(file)).kind === 'list' ? COPIES_FULL : COPIES_UNREADABLE);
}

/**
 * Lists a copy in the open project's `copies` meta row, appended to the copies already there, with `made: false`. One
 * transaction whose statements read and write the row themselves, so two copies made at once both end up listed: the
 * entry goes at the end of a row this version can read (readable()) while the result stays within its bound, or starts the
 * row when there is none. It is not an op: no History step, nothing ⌘Z takes back. A row this version can't read is
 * never written over: the copy is refused (COPIES_UNREADABLE), as it is when the row would grow past its bound
 * (COPIES_FULL). Whether it took is read back by the copy's id.
 *
 * Its `made_at` is never before the newest step already in the file (copyListedAt, D.4d review 4), so every step before
 * the copy reads as before it, and its own gear as its department's when it was made, whatever the clocks say.
 */
export async function listCopy(file: ProjectFile, entry: CopyListed, now: Date): Promise<void> {
  const at = now.toISOString();
  const asked = Date.parse(entry.made_at);
  const listed: CopyListed = { ...entry, made_at: await copyListedAt(file, Number.isNaN(asked) ? now : new Date(asked)) };
  const json = JSON.stringify(listed);
  await file.tx([
    {
      sql: `UPDATE meta SET value = json_insert(value, '$.copies[#]', json(?)), updated_at = ?
        WHERE key = ? AND ${readable(`length(json_insert(meta.value, '$.copies[#]', json(?))) + ${String(REVOKE_ROOM)} * (${UNREVOKED} + 1) <= ${MAX}`)}`,
      params: [json, at, COPIES_META_KEY, json],
    },
    {
      sql: `INSERT INTO meta (id, key, value, created_at, updated_at)
        SELECT ?, ?, json_object('format', ${String(COPIES_FORMAT)}, 'copies', json_array(json(?))), ?, ?
        WHERE NOT EXISTS (SELECT 1 FROM meta WHERE key = ?)`,
      params: [crypto.randomUUID(), COPIES_META_KEY, json, at, at, COPIES_META_KEY],
    },
  ]);
  if (!(await isListed(file, entry.copy_id))) throw await refusal(file);
  // Every later step is stamped after the copy was made, whatever this computer's clock says (D.4d review 3).
  await stepAfter(file, listed.made_at);
}

/** Whether the project's `copies` row, read as readable() reads it, lists the copy. */
async function isListed(file: ProjectFile, copyId: string): Promise<boolean> {
  const rows = await file.query(`SELECT 1 AS listed FROM meta WHERE key = ? AND ${readable(`${ENTRY_PATH} IS NOT NULL`)}`, [COPIES_META_KEY, copyId]);
  return rows.length === 1;
}

/**
 * Marks a listed copy as made (`made: true`), once its file is under its name: one statement that finds the entry by its
 * id in the row as it is then. A row that can no longer be read, or no longer lists it, is left as it is.
 */
export async function markCopyMade(file: ProjectFile, copyId: string, now: Date): Promise<void> {
  await file.tx([
    {
      sql: `UPDATE meta SET value = json_set(value, ${ENTRY_PATH} || '.made', json('true')), updated_at = ?
        WHERE key = ? AND ${readable(`${ENTRY_PATH} IS NOT NULL`)}`,
      params: [copyId, now.toISOString(), COPIES_META_KEY, copyId],
    },
  ]);
}

/**
 * Revokes a listed copy (D.6a): sets its entry's `revoked_at`, in one transaction whose statement finds the entry by its id
 * in the row as it is then, as markCopyMade does. Not an op: no History step, so ⌘Z never un-revokes. A copy revoked
 * already keeps its first time; a row that can't be read, or doesn't list the copy, is left as it is. A row the time would
 * take past its bound is left as it is too, and said (COPIES_FULL_NO_REVOKE). Resolves to whether the copy reads as
 * revoked afterwards. From then on its change files are refused (readSignedChangeFile) and it gets no update.
 */
export async function revokeCopy(file: ProjectFile, copyId: string, now: Date): Promise<boolean> {
  const at = now.toISOString();
  const value = `json_set(meta.value, ${ENTRY_PATH} || '.revoked_at', ?)`;
  await file.tx([
    {
      sql: `UPDATE meta SET value = ${value}, updated_at = ?
        WHERE key = ? AND ${readable(
          `${ENTRY_PATH} IS NOT NULL AND coalesce(json_type(meta.value, ${ENTRY_PATH} || '.revoked_at'), 'null') = 'null' AND length(${value}) <= ${MAX}`,
        )}`,
      params: [copyId, at, at, COPIES_META_KEY, copyId, copyId, copyId, at],
    },
  ]);
  const read = await copiesOf(file);
  const row = copyRows(read).find((listed) => listed.copyId === copyId);
  if (row?.revoked) return true;
  // Listed and readable, yet not revoked: only the bound can have held it back.
  if (row !== undefined) throw new Error(COPIES_FULL_NO_REVOKE);
  return false;
}

/** The open project's copies as the Department copy… window lists them (D.6a), never their keys; or a row it can't read. */
export async function listedCopies(file: ProjectFile): Promise<CopyRow[] | 'unreadable'> {
  const read = await copiesOf(file);
  return read.kind === 'unreadable' ? 'unreadable' : copyRows(read);
}

/**
 * `taken_through` for an update (D.6a): the copy's op group of the newest change the project has brought in from the
 * copy, whatever its status since, in the copy's own order (newestTaken). Read from the project's suggestions from that
 * copy (only the bring-in writes `source` `copy`), each ordered by the first op that wrote it.
 */
export async function takenThrough(file: ProjectFile, projectId: string, copyId: string): Promise<string | null> {
  const rows = await file.query(
    `SELECT records.sort_key AS sort_key, json_extract(records.props, '$.copy_group') AS copy_group,
      (SELECT min(ops.seq) FROM ops WHERE ops.record_id = records.id) AS first
    FROM records WHERE records.type = 'suggestion' AND records.parent_id = ?
      AND json_extract(records.props, '$.source') = 'copy' AND json_extract(records.props, '$.copy_id') = ?`,
    [projectId, copyId],
  );
  return newestTaken(rows.map((row) => ({ group: row.copy_group, first: typeof row.first === 'number' ? row.first : row.first === null ? null : Number(row.first), sortKey: String(row.sort_key) })));
}

/** Update copy…'s run (D.6a): which listed copy, and where and by whom. */
export interface UpdateRun {
  copyId: string;
  madeBy: string | null;
  author: string;
  now?: () => Date;
  signal?: AbortSignal;
}

/** Each open file's reservations, one after another, so two updates in this page never read the same count. */
const reserving = new WeakMap<ProjectFile, Promise<unknown>>();

function oneAtATime<T>(file: ProjectFile, work: () => Promise<T>): Promise<T> {
  const before = reserving.get(file) ?? Promise.resolve();
  const run = before.then(work, work);
  reserving.set(
    file,
    run.catch(() => undefined),
  );
  return run;
}

/** The refusal an update plan's failure says. */
const planRefusal = (why: 'revoked' | 'not_updatable'): Error => new Error(why === 'revoked' ? COPY_REVOKED_NO_UPDATE : COPY_NOT_UPDATABLE);

/**
 * Reserves an update's number before its file is written (D.6a review, L2): in one transaction, the entry's `updates`
 * goes up by one and the update's time joins `update_times`, only while the count is still the one read (so a write from
 * elsewhere meanwhile is never counted over), the copy isn't revoked, and the row keeps every unrevoked entry's room
 * (REVOKE_ROOM). A second statement fails the transaction unless the update changed exactly one row (SQLite's changes(),
 * the same on every driver), so the reservation took exactly when the transaction did. A failed or cancelled save then
 * leaves a gap in the numbering, never a number used twice.
 *
 * Its time is never before the newest step already in the file (copyListedAt), and every later step is stamped after it
 * (stepAfter), as a copy's `made_at` is (D.6a review, M5): what changed since an update reads as after it.
 */
async function reserveUpdate(file: ProjectFile, copyId: string, now: Date): Promise<{ plan: Extract<ReturnType<typeof updatePlan>, { ok: true }>; at: string }> {
  return oneAtATime(file, async () => {
    // How the count is stored, as SQLite reads it: the reservation's own write reads only an integer (L11).
    const [stored] = await file.query(`SELECT json_type(meta.value, ${ENTRY_PATH} || '.updates') AS kind FROM meta WHERE key = ? AND ${readable(`${ENTRY_PATH} IS NOT NULL`)}`, [
      copyId,
      COPIES_META_KEY,
      copyId,
    ]);
    const plan = updatePlan(await copiesOf(file), copyId, stored === undefined ? undefined : typeof stored.kind === 'string' ? stored.kind : null);
    if (!plan.ok) throw planRefusal(plan.why);
    const at = await copyListedAt(file, now);
    const times = JSON.stringify([...plan.times, at]);
    // CAST: a driver may hand a whole number over as a real, which JSON would keep as 1.0.
    const value = `json_set(json_set(meta.value, ${ENTRY_PATH} || '.updates', CAST(? AS INTEGER)), ${ENTRY_PATH} || '.update_times', json(?))`;
    const valueParams = [copyId, plan.update, copyId, times];
    const count = `${ENTRY_PATH} || '.updates'`;
    try {
      await file.tx([
        {
          sql: `UPDATE meta SET value = ${value}, updated_at = ?
            WHERE key = ? AND ${readable(
              `${ENTRY_PATH} IS NOT NULL AND coalesce(json_type(meta.value, ${ENTRY_PATH} || '.revoked_at'), 'null') = 'null'
                AND coalesce((CASE WHEN json_type(meta.value, ${count}) = 'integer' THEN json_extract(meta.value, ${count}) END), 0) = ?
                AND length(${value}) + ${String(REVOKE_ROOM)} * ${UNREVOKED} <= ${MAX}`,
            )}`,
          params: [...valueParams, at, COPIES_META_KEY, copyId, copyId, copyId, copyId, plan.update - 1, ...valueParams],
        },
        // The update's own count of rows changed: a null key, which the table refuses, unless it is exactly one.
        { sql: "INSERT INTO meta (id, key, value, created_at, updated_at) SELECT ?, NULL, '', '', '' WHERE changes() <> 1", params: [crypto.randomUUID()] },
      ]);
    } catch (error) {
      if (!(error instanceof Error && isCopyGuardFailure(error.message))) throw error;
      const again = updatePlan(await copiesOf(file), copyId);
      if (!again.ok) throw planRefusal(again.why);
      // Still the count it was, the copy still listed and not revoked: only the room held it back.
      if (again.update === plan.update) throw new Error(COPIES_FULL_NO_UPDATE);
      throw new Error(COPY_NOT_UPDATABLE);
    }
    await stepAfter(file, at);
    return { plan, at };
  });
}

/**
 * Writes an update for a listed copy (D.6a) as a new .sbd at `path`, made exactly as a copy is (D.1's reader and Import
 * project data's writer): the departments and switches the project's entry records, never new ones, the same copy id, key
 * and project id, and in its `copy` entry the update's number and `taken_through`. Its number and time are reserved in the
 * project's entry first (reserveUpdate). Refused, writing nothing, for a copy the project doesn't list as made, one
 * revoked, one whose entry holds a department or a field this version doesn't know, and one whose list is full. A copy
 * revoked while the file is written gets none: the file is removed before it takes its name (createWhole).
 */
export async function writeCopyUpdate(driver: SqlDriver, path: string, file: ProjectFile, run: UpdateRun): Promise<CopyWriteResult> {
  run.signal?.throwIfAborted();
  // Never from a twin of the project (D.6b): refused before a number is reserved, so nothing is written.
  const twin = twinRefusal(file.path);
  if (twin !== null) throw new Error(twin);
  const now = (run.now ?? (() => new Date()))();
  const { plan, at } = await reserveUpdate(file, run.copyId, now);
  const copyRun: CopyRun = { choice: updateChoice(plan.row), madeBy: run.madeBy, author: run.author, ...(run.now ? { now: run.now } : {}), ...(run.signal ? { signal: run.signal } : {}) };
  const { data, meta, contents } = await copyData(file, copyRun, { copyId: plan.row.copyId, key: plan.key, update: plan.update, madeAt: at });
  run.signal?.throwIfAborted();
  const report = await importProjectJson(driver, path, data, now, {
    copyKey: true,
    // Read again once every row is in and before the file takes its name.
    // Only while the list still holds this update, its number written with its time, and the copy is neither revoked,
    // gone nor unreadable, does the file take its name (L13).
    beforeNamed: async () => {
      const again = updatePlan(await copiesOf(file), run.copyId);
      if (!again.ok) throw planRefusal(again.why);
      if (again.times[plan.update - 1] !== at) throw new Error(COPY_NOT_UPDATABLE);
    },
  });
  return { meta, contents, report };
}

/**
 * A statement that fails its transaction unless the project's `copies` row, read as readable() reads it, lists the copy
 * made (`made` true) and not revoked (D.4d): written in the same transaction as a copy's changes brought in, so a copy
 * revoked between its file's check and the write refuses the write whole. It inserts nothing when the copy holds; when it
 * doesn't, its row's `key` is null, which the table refuses (NOT NULL), so the whole transaction rolls back.
 */
export function copyStillHolds(copyId: string): Statement {
  return { sql: GUARD_SQL, params: [crypto.randomUUID(), COPIES_META_KEY, copyId, copyId, copyId] };
}

/**
 * Whether a write's failure is copyStillHolds refusing it (D.4d review 2, L1-a): the one statement that ever writes a
 * null `key` into `meta`, so SQLite's own words for it name that column. The store reads it as a refusal, never a failed
 * save; the bring-in says why in words.
 */
export const isCopyGuardFailure = (message: string): boolean => message.includes('NOT NULL constraint failed: meta.key');

const GUARD_SQL = guardSql();

function guardSql(): string {
  const holds = `EXISTS (SELECT 1 FROM meta WHERE key = ? AND ${readable(
    `${ENTRY_PATH} IS NOT NULL AND json_type(meta.value, ${ENTRY_PATH} || '.made') = 'true'
      AND coalesce(json_type(meta.value, ${ENTRY_PATH} || '.revoked_at'), 'null') = 'null'`,
  )})`;
  return `INSERT INTO meta (id, key, value, created_at, updated_at) SELECT ?, NULL, '', '', '' WHERE NOT ${holds}`;
}

/**
 * Writes a department's copy of the open project as a new .sbd at `path` (refused if one is there), through Import
 * project data's writer. The open project lists the copy and its key first (listCopy, `made: false`), so a copy never
 * exists that its project doesn't know, and marks it made once the file is under its name; one whose file fails to be
 * made, or whose run is cancelled, stays listed with `made: false`, never used. Resolves to the `copy` entry it wrote,
 * what went in, and the import's report of stored files it left out as damaged (leftOutNote says them, as Import project
 * data does). The key is never in what it resolves to.
 */
export async function writeDepartmentCopy(driver: SqlDriver, path: string, file: ProjectFile, run: CopyRun): Promise<CopyWriteResult> {
  if (run.choice.departments.length === 0) throw new Error('A department’s copy is for at least one department.');
  const { data, key, meta, contents } = await departmentCopyData(file, run);
  run.signal?.throwIfAborted();
  const now = (run.now ?? (() => new Date()))();
  // The switches go into the project's own entry too (D.3b): a change from the copy is held to this record of them, never
  // to the copy's file, which its holder can edit.
  const listed: CopyListed = {
    copy_id: meta.copy_id,
    departments: [...meta.departments],
    made_at: meta.made_at,
    made_by: meta.made_by,
    key,
    revoked_at: null,
    made: false,
    leave_out_contacts: meta.leave_out_contacts,
    leave_out_text: meta.leave_out_text,
  };
  await listCopy(file, listed, now);
  run.signal?.throwIfAborted();
  const report = await importProjectJson(driver, path, data, now, { copyKey: true });
  await markCopyMade(file, meta.copy_id, now);
  return { meta, contents, report };
}

/**
 * A file's `copy` entry, or null for a file that isn't a department's copy (or one this version can't read). Read through
 * copyEntry (src/core/model/copyEntry.ts, D.2), the one reader, so the entry is checked and bounded the same way
 * everywhere.
 */
export async function readCopyMeta(file: ProjectFile): Promise<CopyEntry | null> {
  // At most one character past the bound, so an entry too long to be one is refused without reading it whole.
  const [row] = await file.query(`SELECT substr(value, 1, ${String(MAX_COPY_ENTRY_LENGTH + 1)}) AS value FROM meta WHERE key = ?`, [COPY_META_KEY]);
  return row && typeof row.value === 'string' ? copyEntry(row.value) : null;
}
