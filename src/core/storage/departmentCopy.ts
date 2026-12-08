import { version as appVersion } from '../../../package.json';
import { copyEntry, isCopyId, MAX_COPY_ENTRY_LENGTH } from '../model/copyEntry';
import { copyContents, type CopyChoice, type CopyContents } from '../model/departmentCopy';
import type { SbdRecord } from '../model/record';
import { loadRecords } from '../ops/ops';
import type { ProjectFile, SqlDriver } from './driver';
import { copyFileRows, importProjectJson, PROJECT_JSON_FORMAT, PROJECT_JSON_VERSION, ProjectJsonChangedError, schemaOf, type ImportReport, type JsonTable, type JsonValue, type ProjectJson } from './projectJson';
import { SLATE_NUMBERS_UNKNOWN } from './slateNumbers';

// A department's copy, written (D.1; the rules are src/core/model/departmentCopy.ts, the format docs/SBD_FORMAT.md,
// "A department's copy"). A NEW database: the schema, then only the chosen records, then only the bytes of the files
// those records name; never the project copied and rows deleted from it, since SQLite's free pages keep deleted text.
// It goes through Import project data's own writer (projectJson.ts, importProjectJson): the rows are put together here
// as that file's tables, and the import builds the schema and fills it in one transaction, every stored file checked
// against its name at the import's door. So nothing reaches the file but what is listed here:
// - meta: the schema version, the app that wrote it, a new file id, the slate numbers' flag, and the `copy` entry;
// - records: the chosen ones, each with only its props that go;
// - op_groups: one, "Copy made" (kind `copy_made`, no ops, off the undo stack), by the person exporting;
// - media_files and thumbnails: only those a chosen record names; luts: only those a chosen video names;
// - slate_numbers: only the chosen scenes' (numbers, never text: a number once on a slate is never given again).
// Every other table (ops, versions, lookups, read marks, Seen) is left empty.

/** The `copy` entry's format: a reader that finds a higher one reads the file as an ordinary project. */
export const COPY_FORMAT = 1;

/** The meta key a department's copy names itself by. */
export const COPY_META_KEY = 'copy';

/** Said when the project's own id can't be read back from a copy's entry (`error.copyProjectId`). */
export const COPY_PROJECT_ID_REFUSED = 'This project’s id can’t be written into a copy.';

/** Said when the entry, every field put in shape, still doesn't read back through copyEntry (`error.copyEntryCheck`). */
export const COPY_ENTRY_CHECK_FAILED = 'The copy’s description didn’t pass its own check, so nothing was written.';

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
export async function departmentCopyData(file: ProjectFile, run: CopyRun): Promise<{ data: ProjectJson } & CopyWritten> {
  for (let attempt = 0; attempt < READ_TRIES; attempt += 1) {
    const before = await changes(file);
    const read = await readCopy(file, run);
    if ((await changes(file)) === before) return read;
  }
  throw new ProjectJsonChangedError();
}

async function readCopy(file: ProjectFile, run: CopyRun): Promise<{ data: ProjectJson } & CopyWritten> {
  const now = (run.now ?? (() => new Date()))();
  const at = now.toISOString();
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
    copy_id: crypto.randomUUID(),
    project_id: projectId,
    made_from_step: step !== null && isCopyId(step) ? step : null,
  };
  // Every field is in shape by now, so this only fails on a bug (a department this version doesn't know, say): its own line.
  if (!copyEntry(meta)) throw new Error(COPY_ENTRY_CHECK_FAILED);

  const tables: Record<string, JsonTable> = {};
  const metaRows: [string, string][] = [
    ['schema_version', String(version?.value)],
    ['app_version', appVersion],
    ['file_id', crypto.randomUUID()],
    [COPY_META_KEY, JSON.stringify(meta)],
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
  return { data, meta, contents };
}

/** A table's rows from objects by column, in the schema's column order; a column an object lacks is null. */
function rowsFor(columns: string[], rows: Record<string, JsonValue>[]): JsonTable {
  return { columns, rows: rows.map((row) => columns.map((column) => row[column] ?? null)) };
}

/**
 * Writes a department's copy of the open project as a new .sbd at `path` (refused if one is there), through Import
 * project data's writer. Resolves to the `copy` entry it wrote, what went in, and the import's report of stored files it
 * left out as damaged (leftOutNote says them, as Import project data does).
 */
export async function writeDepartmentCopy(driver: SqlDriver, path: string, file: ProjectFile, run: CopyRun): Promise<CopyWriteResult> {
  if (run.choice.departments.length === 0) throw new Error('A department’s copy is for at least one department.');
  const { data, meta, contents } = await departmentCopyData(file, run);
  run.signal?.throwIfAborted();
  const report = await importProjectJson(driver, path, data, (run.now ?? (() => new Date()))());
  return { meta, contents, report };
}

/**
 * A file's `copy` entry, or null for a file that isn't a department's copy (or one this version can't read). Read through
 * copyEntry (src/core/model/copyEntry.ts, D.2), the one reader, so the entry is checked and bounded the same way
 * everywhere.
 */
export async function readCopyMeta(file: ProjectFile): Promise<CopyMeta | null> {
  // At most one character past the bound, so an entry too long to be one is refused without reading it whole.
  const [row] = await file.query(`SELECT substr(value, 1, ${String(MAX_COPY_ENTRY_LENGTH + 1)}) AS value FROM meta WHERE key = ?`, [COPY_META_KEY]);
  return row && typeof row.value === 'string' ? copyEntry(row.value) : null;
}
