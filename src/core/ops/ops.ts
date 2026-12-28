import { COPIES_META_KEY, readCopies } from '../model/copyKeys';
import { COMPANY_LOGO_ROLE } from '../model/company';
import { isRecordType, type Props, type RecordType, type SbdRecord } from '../model/record';
import { COPY_TRUSTED, COPY_UNTRUSTED, isTrustOp, readsTrusted, TRUST_KINDS_SQL, trustCopyId, trustLeft, trustRecordId } from '../model/copyTrust';
import { changedOneRow, MAX, readable, REVOKE_ROOM, trustMetaStatement, UNREVOKED, withFileIds } from '../storage/copiesSql';
import { ensureFileId, fileIdsStatement } from '../storage/fileIdentity';
import { forgetSeenStatement } from '../storage/seen';
import type { ProjectFile, Row, SqlValue, Statement } from '../storage/driver';
import { loadSlateNumbers, recordSlateNumbers } from '../storage/slateNumbers';

// Every change to a project is an operation (CLAUDE.md, Edits, undo and autosave). One user action is one op group:
// its record changes, its op rows and its group row commit in a single transaction, which is the autosave. Each op
// keeps the whole record before and after, so undo writes "before" back and redo writes "after", with no per-kind
// inverse to get wrong.
//
// The log is append-only: undo, redo and restore are op groups of their own, written like any edit, and no op or
// group row is ever changed or deleted. So nothing a person did is lost, not even work undone and then edited over:
// restoreTo can bring back the project as it was after any group.

/**
 * `revert` is a record set back to an earlier point by restoreTo. Undo and redo rows keep the kind they reverse.
 * `copy_trusted` and `copy_untrusted` (D.5b) are a trust step's one op: no record, `record_id` `copy-trust:<copy id>`,
 * before and after null; the copy's entry in the `copies` meta row is written with it (groupStatements).
 */
export type OpKind = 'create' | 'update' | 'move' | 'retype' | 'trash' | 'restore' | 'revert' | 'purge' | typeof COPY_TRUSTED | typeof COPY_UNTRUSTED;

/** Ids to delete for good together with a purge, given every record and the ids being purged. */
export type AlsoPurge = (records: readonly SbdRecord[], purgedIds: readonly string[]) => Iterable<string>;

/**
 * What one op group was: an edit, or one of the ways of going back and forth through the log. `bring_back` (item 7,
 * Kevin, Nov 20) takes back one undo run or one restore from History, as an edit would (bringBack). A file can hold a
 * kind this version doesn't know (a later one's): undo and redo read only ops and the stack pointers, so they work on
 * any kind, and History words it "a step". `copy_made` (D.1) is a department's copy's first step: it has no ops and is on
 * neither stack, so ⌘Z never reaches past it; its records were written with the file (src/core/storage/departmentCopy.ts).
 * `copy_root` (docs/SBD_FORMAT.md, Sharing, "its History step"): a department's root folder the project makes or brings
 * back from the Trash for a copy or an update. On the stacks it is an edit; only its line in History is its own.
 */
export type GroupKind = 'edit' | 'undo' | 'redo' | 'restore' | 'empty_trash' | 'bring_back' | 'copy_made' | 'update_taken' | 'file_adopted' | 'copy_root';

/** The group kinds that are an edit on the stacks and to every reader of an edit's ops: an edit, and a copy's root. */
export const EDIT_KINDS: ReadonlySet<string> = new Set<GroupKind>(['edit', 'copy_root']);

/**
 * A department's copy taking an update (D.6b, src/core/storage/takeUpdate.ts): a new starting point, as `copy_made` is. It
 * has no ops and is on neither stack, so ⌘Z never undoes it; the records it rewrote were written outside the log, so no
 * value the update withholds is in History, and Restore to a point before it (or an old value from a step before it) is
 * barred: going back there would bring back what the update replaced.
 */
export const UPDATE_TAKEN = 'update_taken';

/** Said when History is asked to go back before the copy took its latest update (`error.beforeUpdateTaken`). */
export const BEFORE_UPDATE_TAKEN = 'History can’t go back before this copy took its update.';

/**
 * The one question's Yes (D.6b's additions, adoptFile): this file starts updating the project's copies. Only a reset of
 * the undo and redo stacks (on neither stack, so ⌘Z and ⌘⇧Z never cross it); never a starting point for Restore, named
 * versions, Bring back or an old value put back. Trust stays guarded: a restore and Bring back only ever take trust
 * away (trustTakenAway), and nothing in History touches `meta.file_id`. It holds a `copy_untrusted` op for each copy
 * that was trusted.
 */
export const FILE_ADOPTED = 'file_adopted';

export interface OpGroup {
  id: string;
  seq: number;
  kind: GroupKind;
  /** For undo and redo: the group undone or redone. For bring_back: the newest undo of the run, or the restore, it takes back. */
  targetGroupId: string | null;
  /** For restore: the group whose end state the project went back to, or null for the project as created. */
  restoreTo: string | null;
  author: string;
  timestamp: string;
  /** How many records the group wrote. */
  opCount: number;
}

export type Change =
  | {
      kind: 'create';
      record: { id?: string; type: RecordType; parentId: string | null; sortKey: string; props?: Props };
      /**
       * Props set to the op group's own time, as an update's `stamp` (D.5b): a trusted copy's change brought in applied is
       * made with its decision in the one op, `decided_at` the bring-in's own time.
       */
      stamp?: readonly 'decided_at'[];
    }
  /**
   * Sets the props in `set` and removes the ones in `unset`; every other prop stays as it was. `stamp` names props set
   * to the op group's own time (stepTime's), which no caller knows before the group is written: a suggestion's
   * `decided_at` (7.0), so it is exactly the step's time, never a clock read before it. Only those props (7.0 round 3):
   * another joins the type when it needs the step's time too. D.4d: a copy's suggestion's `withdrawn_at`, the time of
   * the bring-in that says the copy undid it.
   */
  | { kind: 'update'; id: string; set?: Props; unset?: readonly string[]; stamp?: readonly ('decided_at' | 'withdrawn_at')[] }
  | { kind: 'move'; id: string; parentId: string | null; sortKey: string }
  /** Changes the type and keeps every prop, so a reference image can become a frame without losing anything. */
  | { kind: 'retype'; id: string; type: RecordType }
  | { kind: 'trash'; id: string }
  | { kind: 'restore'; id: string };

export interface OpOptions {
  /** `local` until people sign in. */
  author?: string;
  now?: () => Date;
  /**
   * Statements that land in the same transaction as the edit: an image's bytes (src/core/media/store.ts), so the
   * frame and its picture are saved together or not at all. Content-addressed and written with INSERT OR IGNORE, so
   * they're never part of the History themselves; the media record that points at them is.
   */
  alsoWrite?: readonly Statement[];
  /** An edit's group kind: `copy_root` for a department's root made for a copy (makeCopyRoots); `edit` when absent. */
  groupKind?: 'edit' | 'copy_root';
}

/** Each record an apply, undo or redo touched, as it is now; null where it no longer exists. */
export type Touched = Map<string, SbdRecord | null>;

const RECORD_COLUMNS = 'id, type, parent_id, sort_key, props, trashed_at, trashed_by, created_at, updated_at';

const text = (value: Row[string] | undefined) => (value === null || value === undefined ? null : String(value));

function fromRow(row: Row): SbdRecord {
  const type = row.type;
  if (!isRecordType(type)) throw new Error(`Unknown record type "${String(type)}".`);
  return {
    id: String(row.id),
    type,
    parentId: text(row.parent_id ?? null),
    sortKey: String(row.sort_key),
    props: JSON.parse(String(row.props)) as Props,
    trashedAt: text(row.trashed_at ?? null),
    trashedBy: text(row.trashed_by ?? null),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

/** The JSON kept in ops.before and ops.after: the row as stored, with props as an object. */
function snapshot(record: SbdRecord | null): string | null {
  if (record === null) return null;
  return JSON.stringify({
    id: record.id,
    type: record.type,
    parent_id: record.parentId,
    sort_key: record.sortKey,
    props: record.props,
    trashed_at: record.trashedAt,
    trashed_by: record.trashedBy,
    created_at: record.createdAt,
    updated_at: record.updatedAt,
  });
}

function fromSnapshot(json: Row[string] | undefined): SbdRecord | null {
  if (json === null || json === undefined) return null;
  const row = JSON.parse(String(json)) as Record<string, unknown> & { props: Props };
  return fromRow({ ...(row as Row), props: JSON.stringify(row.props) });
}

/** A record's row written as it is, or deleted for null (exported for a copy taking an update, D.6b). */
export function recordWrite(id: string, record: SbdRecord | null): Statement {
  return write(id, record);
}

function write(id: string, record: SbdRecord | null): Statement {
  if (record === null) return { sql: 'DELETE FROM records WHERE id = ?', params: [id] };
  return {
    sql: `INSERT INTO records (${RECORD_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET type = excluded.type, parent_id = excluded.parent_id,
        sort_key = excluded.sort_key, props = excluded.props, trashed_at = excluded.trashed_at,
        trashed_by = excluded.trashed_by, updated_at = excluded.updated_at`,
    params: [
      record.id,
      record.type,
      record.parentId,
      record.sortKey,
      JSON.stringify(record.props),
      record.trashedAt,
      record.trashedBy,
      record.createdAt,
      record.updatedAt,
    ],
  };
}

export async function getRecord(file: ProjectFile, id: string): Promise<SbdRecord | null> {
  const [row] = await file.query(`SELECT ${RECORD_COLUMNS} FROM records WHERE id = ?`, [id]);
  return row ? fromRow(row) : null;
}

/** Every record, trashed ones included, in sibling order. Views filter; they never copy. */
export async function loadRecords(file: ProjectFile): Promise<SbdRecord[]> {
  const rows = await file.query(`SELECT ${RECORD_COLUMNS} FROM records ORDER BY parent_id, sort_key`);
  return rows.map(fromRow);
}

/** What a change does to a record, or an error a person can read. */
function changed(change: Change, before: SbdRecord | null, at: string, author: string): SbdRecord {
  if (change.kind === 'create') {
    if (before) throw new Error('That item already exists.');
    const { id = crypto.randomUUID(), type, parentId, sortKey, props = {} } = change.record;
    const stamped = Object.fromEntries((change.stamp ?? []).map((key) => [key, at] as const));
    return { id, type, parentId, sortKey, props: { ...props, ...stamped }, trashedAt: null, trashedBy: null, createdAt: at, updatedAt: at };
  }
  if (!before) throw new Error('That item no longer exists.');
  const next = { ...before, updatedAt: at };
  switch (change.kind) {
    case 'update': {
      const unset = new Set(change.unset);
      const stamped = Object.fromEntries((change.stamp ?? []).map((key) => [key, at] as const));
      const props = Object.fromEntries(
        Object.entries({ ...before.props, ...change.set, ...stamped }).filter(([key]) => !unset.has(key)),
      );
      return { ...next, props };
    }
    case 'move':
      return { ...next, parentId: change.parentId, sortKey: change.sortKey };
    case 'retype':
      return { ...next, type: change.type };
    case 'trash':
      // A project is archived through its state prop, never trashed: the two must not mix (CLAUDE.md).
      if (before.type === 'project') throw new Error('A project is archived, not moved to the Trash.');
      return { ...next, trashedAt: at, trashedBy: author };
    case 'restore':
      return { ...next, trashedAt: null, trashedBy: null };
  }
}

const changeId = (change: Change) => (change.kind === 'create' ? change.record.id : change.id);

interface PendingOp {
  recordId: string;
  kind: OpKind;
  before: SbdRecord | null;
  after: SbdRecord | null;
}

/** The undo and redo stacks as they stand after the newest group: the next group ⌘Z and ⌘⇧Z would take. */
interface Tops {
  undoTop: string | null;
  redoTop: string | null;
}

async function tops(file: ProjectFile): Promise<Tops> {
  const [row] = await file.query('SELECT undo_top, redo_top FROM op_groups ORDER BY seq DESC LIMIT 1');
  return { undoTop: text(row?.undo_top), redoTop: text(row?.redo_top) };
}

interface GroupRow extends Tops {
  kind: GroupKind;
  targetGroupId?: string | null;
  restoreTo?: string | null;
  /**
   * The stacks are linked lists threaded through the log, so ⌘Z never replays it. On an edit or restore: the group
   * ⌘Z takes once this one is undone. On an undo: the group ⌘⇧Z takes once the undone group is redone.
   */
  stackBelow: string | null;
}

const isNumbered = (record: SbdRecord | null) => record?.type === 'shot' || record?.type === 'scene';

/** Per open file: the newest time any op group in it has, in ms; -Infinity for a log with none. */
const stepClocks = new WeakMap<ProjectFile, Promise<{ last: number }>>();

/**
 * The time a new op group gets (6.24): the caller's clock, but always at least a millisecond later than every group
 * already in this file. The one place a group's time comes from, for apply, undo, redo, restoreTo, Empty Trash and a
 * migration's rewrite, and so for every `trashed_at`, `updated_at` and `created_at` stamped from it.
 *
 * Why: the Trash tells what went with a room, a wall, a camera or a board item by "trashed at the same time by the same
 * person" (trashedWithPlan and its like). That is only true of one step if no two steps share a time, and a change
 * file or an assistant applying many steps can put two in one millisecond; a person's hands can't.
 *
 * A clock that jumps back (a time-zone fix, a corrected clock), or a file whose newest step is in the future because
 * another computer's clock ran ahead: times keep rising from the newest one, a millisecond a step, until the clock
 * passes them. Nothing already in the log is rewritten.
 *
 * D.4d review 3: a step is also later than every department copy's `made_at` the project lists (`copies`), read with the
 * newest step and raised when a copy is listed (stepAfter), so a computer whose clock runs slow never stamps a step made
 * after a copy before it: History says what changed since a copy was made (gearSince in src/core/ops/copyBringIn.ts).
 * The read at open takes each copy's `update_times` and `revoked_at` too (COPIES_TIMES).
 *
 * The clock hands out one time that is no step's: Revoke's `revoked_at` (historyTime, C4). It is used up as a step's
 * is, and read again at open, so no step ever shares a revoke's time or comes after it with an earlier one, even after
 * the file is closed and opened again, here or on another computer.
 *
 * The newest time is read once per open file (one read of op_groups' timestamps, which have no index: a scan of that
 * one column, once), then kept here as groups are written. The store starts the read as the project opens
 * (startStepClock), so no edit waits on a long History's scan; a step that comes before it has finished awaits it, and
 * a file never opened through the store reads it on its first step. A time handed out is never handed out again, even
 * if its write then fails.
 *
 * The one writer of groups that doesn't come through here is migration 2's backfill, which makes a v1 file's first
 * groups and writes their times itself: those may share a time (docs/SBD_FORMAT.md).
 *
 * The clock is kept per open file object, never shared between two projects, and it only knows the groups this object
 * wrote and the ones it read. That is sound because the driver checks before every write that the file on disk is
 * still the one open (CHANGED_ON_DISK), so nothing else has written groups meanwhile. A second writer of the same
 * file (the MCP server, Phase 7) needs that same check, or the time taken inside the commit's own transaction.
 */
async function stepTime(file: ProjectFile, now: () => Date): Promise<string> {
  // Before the clock is touched: a `now` that isn't a time fails this one step, as it always did (toISOString throws),
  // and leaves the clock as it was for the next.
  const asked = now();
  asked.toISOString();
  // A read begun at open that failed (or fails while this step waits on it) is asked once more, by this step itself.
  const clock = await readStepClock(file).catch(() => readStepClock(file));
  // No await between reading `last` and setting it, so no two callers can ever be handed the same time.
  const at = Math.max(asked.getTime(), clock.last + 1);
  clock.last = at;
  return new Date(at).toISOString();
}

/**
 * A time from History's clock (stepTime) for a writer that makes no step: Revoke's `revoked_at` (C4, Kevin Dec 18).
 * History sets that time against its steps' times ("(this copy was revoked)", src/features/history/trustEnded.ts), so it
 * must come from the same clock: when the file's newest step is ahead of this computer's clock, the computer's time
 * would put the revoke before steps already made. The time is used up as a step's is, so the next step is strictly
 * later; and the clock read when the file opens takes every `revoked_at` (COPIES_TIMES), so that holds after a reopen
 * too. The clock's rules don't change.
 */
export function historyTime(file: ProjectFile, now: Date): Promise<string> {
  return stepTime(file, () => now);
}

/**
 * Every `made_at` the project's `copies` meta entry lists (D.4d review 3), every update's time in its entries'
 * `update_times` (D.6a review, M5) and every `revoked_at` (C4 review: History's clock handed it out, so a reopen must
 * not hand it out again or go below it), as one JSON array of texts, read in the same statement as the newest step's
 * time. Each is stored text nothing has checked, so each goes through the same guard: only a JSON text is taken, and
 * newestTime keeps only what copyTime reads as a time no more than a year ahead (of what: readStepClock). Nested CASEs,
 * so no JSON function runs on text that isn't JSON (it would throw), and each entry is read only through a CASE that
 * passes it on when it is an object, whatever order SQLite takes the WHERE's terms in: an entry this version can't read
 * (not text, not JSON, another format, `copies` not a list) adds nothing.
 */
const COPIES_ROW = `json_each(CASE WHEN typeof(meta.value) = 'text' AND json_valid(meta.value) THEN
      (CASE WHEN json_type(meta.value) = 'object' AND json_extract(meta.value, '$.format') IS 1 AND json_type(meta.value, '$.copies') = 'array'
        THEN meta.value ELSE '{"copies":[]}' END) ELSE '{"copies":[]}' END, '$.copies') AS e`;
const COPIES_TIMES = `(SELECT json_group_array(t) FROM (
    SELECT json_extract(CASE WHEN e.type = 'object' THEN e.value END, '$.made_at') AS t
      FROM meta, ${COPIES_ROW}
      WHERE meta.key = '${COPIES_META_KEY}' AND json_type(CASE WHEN e.type = 'object' THEN e.value END, '$.made_at') IS 'text'
    UNION ALL
    SELECT json_extract(CASE WHEN e.type = 'object' THEN e.value END, '$.revoked_at') AS t
      FROM meta, ${COPIES_ROW}
      WHERE meta.key = '${COPIES_META_KEY}' AND json_type(CASE WHEN e.type = 'object' THEN e.value END, '$.revoked_at') IS 'text'
    UNION ALL
    SELECT u.value AS t
      FROM meta, ${COPIES_ROW},
        json_each(CASE WHEN e.type = 'object' AND json_type(e.value, '$.update_times') IS 'array' THEN e.value ELSE '{"update_times":[]}' END, '$.update_times') AS u
      WHERE meta.key = '${COPIES_META_KEY}' AND u.type = 'text'))`;

/** The newest of the texts that read as times, none more than a year ahead of `from`; -Infinity for none. */
function newestTime(texts: readonly unknown[], from: number): number {
  let newest = Number.NEGATIVE_INFINITY;
  for (const text of texts) {
    const at = typeof text === 'string' ? copyTime(text, from) : null;
    if (at !== null && at > newest) newest = at;
  }
  return newest;
}

/** The furthest ahead of its bound (this computer's clock unless said) a copy's time is taken: a year. */
const MAX_AHEAD = 366 * 24 * 60 * 60_000;

/**
 * A copy's time as the step clock takes it, or null: one that isn't a time, or more than a year ahead of `from` (this
 * clock unless said; D.4d review 4), adds nothing, so a hand-edited entry can neither push every step's time far away
 * nor past the last time a Date can hold (which would throw a RangeError at every step).
 */
function copyTime(text: string, from = Date.now()): number | null {
  const at = Date.parse(text);
  return Number.isNaN(at) || at > from + MAX_AHEAD ? null : at;
}

function readStepClock(file: ProjectFile): Promise<{ last: number }> {
  let reading = stepClocks.get(file);
  if (!reading) {
    // The newest step's time and every department copy's times in one statement (D.4d review 3, C4 review): a step is
    // later than a copy listed, updated or revoked before it, whatever this computer's clock says, so History tells what
    // changed since a copy and which steps came after a revoke.
    reading = file.query(`SELECT max(timestamp) AS last, ${COPIES_TIMES} AS made FROM op_groups`).then(([row]) => {
      const last = typeof row?.last === 'string' ? Date.parse(row.last) : Number.NaN;
      let made: unknown[] = [];
      try {
        const parsed: unknown = typeof row?.made === 'string' ? JSON.parse(row.made) : [];
        if (Array.isArray(parsed)) made = parsed;
      } catch {
        made = [];
      }
      const newestStep = Number.isNaN(last) ? Number.NEGATIVE_INFINITY : last;
      // Copy times are capped a year past the newer of this clock and the newest step (C4 review 2), never this clock
      // alone: a revoke is always the newest step plus a millisecond or two, so on a computer whose clock is more than
      // a year behind the file, a cap on this clock would drop every real revoke and the next step could come at or
      // before it. A hand-edited entry still reaches no further past the log than it could past this clock.
      return { last: Math.max(newestStep, newestTime(made, Math.max(Date.now(), newestStep))) };
    });
    stepClocks.set(file, reading);
    // A read that failed is asked again by the next step, never remembered.
    void reading.catch(() => stepClocks.delete(file));
  }
  return reading;
}

/**
 * Starts reading the file's newest step time (6.24, stepTime) without waiting for it: called as a project opens, so
 * the open isn't held up and the first edit finds the time already read. A read that fails is asked again by the
 * first step, which then fails or not on its own.
 */
export function startStepClock(file: ProjectFile): void {
  void readStepClock(file).catch(() => undefined);
}

/**
 * The time a department copy is listed at (D.4d review 4): `asked` (the copy's clock), but never before the newest step
 * already in this file, so every step before the copy is at or before its `made_at`, and (stepAfter) every step after it
 * strictly later, whatever the clocks say: gearSince reads only steps later than it. Hands out no step time of its own.
 */
export async function copyListedAt(file: ProjectFile, asked: Date): Promise<string> {
  const clock = await readStepClock(file).catch(() => readStepClock(file));
  return new Date(Math.max(asked.getTime(), clock.last)).toISOString();
}

/**
 * A department copy listed in this file (D.4d review 3, src/core/storage/departmentCopy.ts's listCopy): every later step
 * gets a time after its `made_at`, as the clock read at open would have given it had the copy been listed then.
 */
export async function stepAfter(file: ProjectFile, madeAt: string): Promise<void> {
  const at = copyTime(madeAt);
  if (at === null) return;
  const clock = await readStepClock(file).catch(() => null);
  // A read that failed reads the entry itself next time.
  if (clock) clock.last = Math.max(clock.last, at);
}

/**
 * The op group a failed write was for, by the error it threw (file-swapped-words). A refusal because a sync replaced
 * the file (CHANGED_ON_DISK) can come after the commit landed (a stat after it that failed), so the reopen looks each
 * refused group up in the file it opens before calling it lost.
 */
const failedGroups = new WeakMap<object, string>();

/** The id of the op group whose write threw `error`, or null when it wasn't a group's write. */
export function failedGroupId(error: unknown): string | null {
  return typeof error === 'object' && error !== null ? (failedGroups.get(error) ?? null) : null;
}

/** A group's transaction: a failure is thrown as it came, tagged with the group's id (failedGroupId). */
async function groupTx(file: ProjectFile, groupId: string, statements: readonly Statement[]): Promise<void> {
  try {
    await file.tx(statements);
  } catch (error) {
    if (typeof error === 'object' && error !== null) failedGroups.set(error, groupId);
    throw error;
  }
}

/** Writes the records, the op rows and the group row in one transaction. Nothing already in the log is touched. */
async function commit(
  file: ProjectFile,
  group: GroupRow,
  ops: readonly PendingOp[],
  author: string,
  at: string,
  alsoWrite: readonly Statement[] = [],
): Promise<string> {
  const { groupId, statements } = groupStatements(await logTop(file), group, ops, author, at, alsoWrite);
  await groupTx(file, groupId, statements);
  return groupId;
}

/** The newest op's and op group's seq in the file: a new group's rows follow them. */
async function logTop(file: ProjectFile): Promise<{ op: number; grp: number }> {
  const [top] = await file.query(
    'SELECT (SELECT coalesce(max(seq), 0) FROM ops) AS op, (SELECT coalesce(max(seq), 0) FROM op_groups) AS grp',
  );
  return { op: Number(top?.op ?? 0), grp: Number(top?.grp ?? 0) };
}

/** A group's statements (commit's), with its rows after `top`, so a caller can write two groups in one transaction. */
function groupStatements(
  top: { op: number; grp: number },
  group: GroupRow,
  ops: readonly PendingOp[],
  author: string,
  at: string,
  alsoWrite: readonly Statement[] = [],
  groupId: string = crypto.randomUUID(),
): { groupId: string; statements: Statement[] } {
  const firstSeq = top.op + 1;
  const records = new Map<string, SbdRecord | null>();
  // A trust op (D.5b) names no record: it writes the copy's entry instead, below.
  for (const op of ops) if (!isTrustOp(op)) records.set(op.recordId, op.after);
  // Any number this group gives a shot in a locked scene, or a scene as it's locked, joins its slate numbers (1.26).
  // Undo, redo and restores write through here too, and never take a number out.
  const numbered = recordSlateNumbers(
    [...new Set(ops.filter((op) => isNumbered(op.after ?? op.before)).map((op) => op.recordId))],
    at,
  );
  const statements: Statement[] = [
    ...alsoWrite,
    ...[...records].map(([id, record]) => write(id, record)),
    ...(numbered ? [numbered] : []),
    {
      sql: `INSERT INTO op_groups (id, seq, kind, target_group_id, restore_to, stack_below, undo_top, redo_top, author,
        timestamp, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        groupId,
        top.grp + 1,
        group.kind,
        group.targetGroupId ?? null,
        group.restoreTo ?? null,
        group.stackBelow,
        // An edit (a copy's root included), restore or bring_back becomes the top of the undo stack itself; its id only
        // exists here.
        EDIT_KINDS.has(group.kind) || group.kind === 'restore' || group.kind === 'bring_back' ? groupId : group.undoTop,
        group.redoTop,
        author,
        at,
        at,
        at,
      ],
    },
    ...ops.map((op, i) => ({
      sql: `INSERT INTO ops (id, seq, group_id, record_id, kind, before, after, author, timestamp, created_at,
        updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [crypto.randomUUID(), firstSeq + i, groupId, op.recordId, op.kind, snapshot(op.before), snapshot(op.after), author, at, at, at],
    })),
    // Last, so a caller's guard (setCopyTrust's) reads what the last of them changed.
    ...trustStatements(ops, group.kind, at),
  ];
  return { groupId, statements };
}

/**
 * The copies' entries a group's trust ops write, in the group's own transaction (D.5b): one statement per op, in order, so
 * the entry ends as the group's last trust op for that copy leaves it.
 */
function trustStatements(ops: readonly PendingOp[], groupKind: GroupKind, at: string): Statement[] {
  return ops.flatMap((op) => {
    const copyId = trustCopyId(op.recordId);
    if (copyId === null || (op.kind !== COPY_TRUSTED && op.kind !== COPY_UNTRUSTED)) return [];
    return [trustMetaStatement(copyId, trustLeft(op.kind, groupKind), at)];
  });
}

/** A trust op for a copy (D.5b): no record on either side. */
const trustOp = (copyId: string, trusted: boolean): PendingOp => ({ recordId: trustRecordId(copyId), kind: trusted ? COPY_TRUSTED : COPY_UNTRUSTED, before: null, after: null });

/**
 * The changes applied to records in memory, as apply writes them, by the one function that works out what a change does
 * (D.5b): a trusted copy's bring-in works out, change by change, what applying its file's changes would leave, before
 * any of it is written. `at` and `author` as the group's. Pure: the records given are never changed; what the changes
 * leave comes back as a new object, and each change as it was applied (a create without an id given one).
 */
export function applyToRecords(
  records: Readonly<Record<string, SbdRecord>>,
  changes: readonly Change[],
  at: string,
  author: string,
): { records: Record<string, SbdRecord>; changes: Change[] } {
  const { written, changes: fixed } = recordsAfter(records, changes, at, author);
  const next: Record<string, SbdRecord> = { ...records };
  for (const record of written) Object.defineProperty(next, record.id, { value: record, enumerable: true, writable: true, configurable: true });
  return { records: next, changes: fixed };
}

/**
 * applyToRecords without the new records object: each record the changes write, as they leave it, in the order first
 * written, and each change as applied. For a working copy written in place (writeInPlace in src/core/model/recordIndex.ts).
 */
export function recordsAfter(
  records: Readonly<Record<string, SbdRecord>>,
  changes: readonly Change[],
  at: string,
  author: string,
): { written: SbdRecord[]; changes: Change[] } {
  const fixed = changes.map((change): Change => (change.kind === 'create' && change.record.id === undefined ? { ...change, record: { ...change.record, id: crypto.randomUUID() } } : change));
  const { state } = changeOps((id) => (Object.hasOwn(records, id) ? (records[id] ?? null) : null), fixed, at, author);
  return { written: [...state.values()].filter((record): record is SbdRecord => record !== null), changes: fixed };
}

/** Each change's op, worked out from the records as `read` gives them and as the changes before it leave them. */
function changeOps(read: (id: string) => SbdRecord | null, changes: readonly Change[], at: string, author: string): { state: Touched; ops: PendingOp[] } {
  const state: Touched = new Map();
  const ops: PendingOp[] = [];
  for (const change of changes) {
    const id = changeId(change);
    const before = id === undefined ? null : state.has(id) ? (state.get(id) ?? null) : read(id);
    const after = changed(change, before, at, author);
    state.set(after.id, after);
    ops.push({ recordId: after.id, kind: change.kind, before, after });
  }
  return { state, ops };
}

/**
 * Applies one user action as one op group. A new edit ends the redo stack, as in every editor, but the undone groups
 * stay in the log and restoreTo can still bring them back. Resolves once the group is on disk.
 */
export async function apply(file: ProjectFile, changes: readonly Change[], options: OpOptions = {}): Promise<Touched> {
  const { author = 'local', now = () => new Date() } = options;
  if (changes.length === 0) return new Map();
  const at = await stepTime(file, now);

  // Every record the changes name, as it is now, read in one query rather than one a change (each is a round trip in
  // the desktop app: a drop of 30 pictures was 60 of them, renumbering a long scene hundreds; quality pass).
  const ids = [...new Set(changes.map(changeId).filter((id): id is string => id !== undefined))];
  const stored = new Map(
    (await file.query(`SELECT ${RECORD_COLUMNS} FROM records WHERE id IN (SELECT value FROM json_each(?))`, [JSON.stringify(ids)])).map((row) => {
      const record = fromRow(row);
      return [record.id, record] as const;
    }),
  );
  const { state, ops } = changeOps((id) => stored.get(id) ?? null, changes, at, author);

  const { undoTop } = await tops(file);
  await commit(file, { kind: options.groupKind ?? 'edit', stackBelow: undoTop, undoTop: null, redoTop: null }, ops, author, at, options.alsoWrite);
  return state;
}

async function groupOps(file: ProjectFile, groupId: string): Promise<PendingOp[]> {
  const rows = await file.query('SELECT record_id, kind, before, after FROM ops WHERE group_id = ? ORDER BY seq', [groupId]);
  return rows.map((row) => ({
    recordId: String(row.record_id),
    kind: String(row.kind) as OpKind,
    before: fromSnapshot(row.before),
    after: fromSnapshot(row.after),
  }));
}

const touchedBy = (ops: readonly PendingOp[]): Touched => new Map(ops.map((op) => [op.recordId, op.after]));

/** Undoes the newest group on the undo stack, as a new undo group. Null when there's nothing to undo. */
export async function undo(file: ProjectFile, options: OpOptions = {}): Promise<Touched | null> {
  const { author = 'local', now = () => new Date() } = options;
  const { undoTop, redoTop } = await tops(file);
  if (undoTop === null) return null;
  const [target] = await file.query('SELECT stack_below FROM op_groups WHERE id = ?', [undoTop]);
  // What the group last wrote: its newest redo's ops when it was redone, since a redo can leave a write out (a frame's
  // old picture kept out of the Trash: keepShownOnRedo). They are the group's own otherwise, so undo reads as before,
  // and the log stays true: each op's `before` is the record as it was.
  const [lastRedo] = await file.query(
    "SELECT id FROM op_groups WHERE kind = 'redo' AND target_group_id = ? ORDER BY seq DESC LIMIT 1",
    [undoTop],
  );
  const applied = text(lastRedo?.id) ?? undoTop;
  // Backwards through the group, each op swapped: the last write per record is its state before the group began.
  const ops = (await groupOps(file, applied)).reverse().map((op) => ({ ...op, before: op.after, after: op.before }));
  await commit(
    file,
    {
      kind: 'undo',
      targetGroupId: undoTop,
      stackBelow: redoTop,
      undoTop: text(target?.stack_below),
      redoTop: undoTop,
    },
    ops,
    author,
    await stepTime(file, now),
  );
  return touchedBy(ops);
}

/** Redoes the group undone most recently, as a new redo group. Null when there's nothing to redo. */
export async function redo(file: ProjectFile, options: OpOptions = {}): Promise<Touched | null> {
  const { author = 'local', now = () => new Date() } = options;
  const { redoTop } = await tops(file);
  if (redoTop === null) return null;
  // The redo stack beneath this group is what it was when the group was last undone.
  const [lastUndo] = await file.query(
    "SELECT stack_below FROM op_groups WHERE kind = 'undo' AND target_group_id = ? ORDER BY seq DESC LIMIT 1",
    [redoTop],
  );
  const ops = await keepShownOnRedo(file, await groupOps(file, redoTop));
  await commit(
    file,
    {
      kind: 'redo',
      targetGroupId: redoTop,
      stackBelow: null,
      undoTop: redoTop,
      redoTop: text(lastUndo?.stack_below),
    },
    ops,
    author,
    await stepTime(file, now),
  );
  return touchedBy(ops);
}

const isTrashed = (record: SbdRecord | null): boolean => record !== null && record.trashedAt !== null;

/**
 * Redo after Clean up old pictures (Kevin, Dec 7): Clean up may take the bytes of a picture only the redo stack shows,
 * and redo still brings that step back, its picture shown as removed. When that step replaced a frame's picture, it
 * also moved the old one into the Trash, and with no frame naming it there Empty Trash would delete it for good. So a
 * redo whose frame gets a picture with no bytes leaves out the trash of the picture that frame names now: it stays live
 * under its frame, ⌘Z brings it back on the frame, and Empty Trash never takes it. Nothing else changes; a picture
 * whose bytes are there is replaced and trashed as always. Undo reads the redo's own ops, so it puts back exactly this.
 * The project's key image and company logo are replaced the same way, and kept the same way (picturesNamed).
 *
 * Decided by the picture's last write in the group, whatever its kind (round 4): a History restore writes `revert`s, a
 * plain edit can write the picture twice. That write keeps the picture's Trash fields as they are now, so no write of it
 * in the group leaves it trashed; a write that then changes nothing is left out. A last write that deletes it (round 5)
 * writes it as it is now instead, or nothing when that changes nothing.
 */
async function keepShownOnRedo(file: ProjectFile, ops: readonly PendingOp[]): Promise<PendingOp[]> {
  // The last write per record in the group: what the redo leaves each as.
  const last = new Map<string, SbdRecord | null>();
  for (const op of ops) last.set(op.recordId, op.after);
  // Every pointer a picture is shown by (picturesNamed): a frame's, the key image, the company logo.
  const framed = [...last].flatMap(([id, after]) => picturesNamed(after).map(({ pointer, id: media }) => ({ id, pointer, media })));
  if (framed.length === 0) return [...ops];
  const fileOf = async (mediaId: string): Promise<string | null> => {
    const record = last.has(mediaId) ? (last.get(mediaId) ?? null) : await getRecord(file, mediaId);
    const sha = record?.type === 'media' ? record.props.file : undefined;
    return typeof sha === 'string' ? sha : null;
  };
  const files = await Promise.all(framed.map(({ media }) => fileOf(media)));
  const stored = await storedPictures(file, files.filter((sha): sha is string => sha !== null));
  // Each picture a frame names now, live now, that the frame's new picture (with no bytes) would replace.
  const keep = new Map<string, SbdRecord>();
  for (const [i, { id, pointer, media }] of framed.entries()) {
    const sha = files[i];
    if (sha === null || sha === undefined || stored.has(sha)) continue;
    const named = pointerOf(await getRecord(file, id), pointer);
    if (named === null || named === media || keep.has(named)) continue;
    const picture = await getRecord(file, named);
    if (picture !== null && !isTrashed(picture)) keep.set(named, picture);
  }
  if (keep.size === 0) return [...ops];
  const lastAt = new Map<string, number>();
  for (const [i, op] of ops.entries()) if (keep.has(op.recordId)) lastAt.set(op.recordId, i);
  return ops.flatMap((op, i) => {
    const is = keep.get(op.recordId);
    if (is === undefined || lastAt.get(op.recordId) !== i) return [op];
    if (op.after === null) {
      // A write that deletes it (round 5: a History restore to a point before the picture was made) keeps it as it is
      // now, like a trash does; left out when the picture already reads so before this write.
      if (sameAs(is, op.before)) return [];
      const kind: OpKind = op.kind === 'revert' ? 'revert' : op.before === null ? 'create' : 'update';
      return [{ ...op, kind, after: is }];
    }
    if (!isTrashed(op.after)) return [op];
    const after: SbdRecord = { ...op.after, trashedAt: is.trashedAt, trashedBy: is.trashedBy };
    // Nothing left to write: the picture reads as it did before this write.
    if (sameAs(after, op.before)) return [];
    const kind: OpKind = op.kind === 'trash' ? (isTrashed(op.before) ? 'restore' : 'update') : op.kind;
    return [{ ...op, kind, after }];
  });
}

/**
 * Brings the project back to how it was right after `groupId`, or as created when it's null, as one new restore
 * group: undo takes it back like any edit. Any group can be the point, undone ones and earlier restores included.
 * Null when the project is already that way.
 */
export async function restoreTo(file: ProjectFile, groupId: string | null, options: OpOptions = {}): Promise<Touched | null> {
  const { author = 'local', now = () => new Date() } = options;
  // Never before the copy's latest update (D.6b): the records it rewrote aren't in the log, so the log's older values
  // would bring back what the update replaced, a value it withholds among them.
  const start = await latestUpdateTaken(file);
  if (start !== null) {
    const [point] = groupId === null ? [] : await file.query('SELECT seq FROM op_groups WHERE id = ?', [groupId]);
    if (point === undefined || Number(point.seq) < start.seq) throw new Error(BEFORE_UPDATE_TAKEN);
  }
  let lastSeq = 0;
  if (groupId !== null) {
    const [point] = await file.query(
      'SELECT g.id, (SELECT coalesce(max(o.seq), 0) FROM ops o JOIN op_groups e ON e.id = o.group_id WHERE e.seq <= g.seq) AS last FROM op_groups g WHERE g.id = ?',
      [groupId],
    );
    if (!point) throw new Error('That point is not in this project’s history.');
    lastSeq = Number(point.last);
  }
  // Every write goes through the log, so a record's first op after the point starts from its state at the point.
  const rows = await file.query(
    'SELECT record_id, kind, before FROM ops WHERE seq IN (SELECT min(seq) FROM ops WHERE seq > ? GROUP BY record_id) ORDER BY seq',
    [lastSeq],
  );
  // Each record as it is now, read in one query rather than one a record (each is a round trip in the desktop app).
  const current = new Map(
    (
      await file.query(`SELECT ${RECORD_COLUMNS} FROM records WHERE id IN (SELECT value FROM json_each(?))`, [
        JSON.stringify(rows.map((row) => String(row.record_id))),
      ])
    ).map((row) => {
      const record = fromRow(row);
      return [record.id, record] as const;
    }),
  );
  const found: PendingOp[] = [];
  for (const row of rows) {
    const recordId = String(row.record_id);
    // A trust op (D.5b) names no record: its copy's trust is read below.
    if (isTrustOp({ recordId, kind: String(row.kind) })) continue;
    const before = current.get(recordId) ?? null;
    const after = fromSnapshot(row.before);
    if (snapshot(before) !== snapshot(after)) found.push({ recordId, kind: 'revert', before, after });
  }
  // Empty Trash deleted some records for good, and their data in the log with them, so the point can't always be
  // reached exactly. A record that would go back under a parent that won't be there stays as it is now (or stays away,
  // if it isn't there now), and a record that stays where it is keeps its parent from being deleted. Each step only
  // moves a record back to how it is now, so this ends, and every record written sits under one that exists.
  const final = new Map(found.map((op) => [op.recordId, op.after]));
  const byId = new Map(found.map((op) => [op.recordId, op]));
  const existsNow = new Map<string, boolean>();
  const exists = async (id: string): Promise<boolean> => {
    if (final.has(id)) return final.get(id) !== null;
    if (!existsNow.has(id)) existsNow.set(id, (await getRecord(file, id)) !== null);
    return existsNow.get(id) === true;
  };
  // Looked up once, so each record kept as it is now is handled once, however large the restore.
  const under = new Map<string, string[]>();
  const framesOf = new Map<string, string[]>();
  const add = (map: Map<string, string[]>, key: string | null | undefined, id: string) => {
    if (key) map.set(key, [...(map.get(key) ?? []), id]);
  };
  for (const op of found) {
    add(under, op.before?.parentId, op.recordId);
    const isShot = op.before?.type === 'shot' || op.after?.type === 'shot';
    if (isShot) for (const parentId of new Set([op.before?.parentId, op.after?.parentId])) add(framesOf, parentId, op.recordId);
  }
  let keptAny = false;
  const waiting: string[] = [];
  const keepAsNow = (id: string): boolean => {
    const before = byId.get(id)?.before ?? null;
    if (final.get(id) === before) return false;
    final.set(id, before);
    keptAny = true;
    waiting.push(id);
    return true;
  };
  /**
   * What a record kept as it is now holds on to, as it is now too:
   * - what's under it, and every record it names (a frame's picture, a scene's location, the theme's image): sent
   *   back to the point, a newer one would be deleted from under a record that still shows it;
   * - for a frame, its scene as it is now; for one in a scene it wasn't in at the point, every frame in it or going
   *   back into it too: the frame keeps the number it has there, alongside the scene's numbers as they are now;
   * - for a scene, every frame in it or going back into it: a scene kept as it is now may be locked now when it
   *   wasn't at the point, and a frame going back into it would land on a number from the point, which another shot
   *   may have been slated with since (1.26).
   */
  const settleKept = () => {
    for (let id = waiting.pop(); id !== undefined; id = waiting.pop()) {
      const kept = final.get(id);
      if (!kept) continue;
      for (const ref of namedBy(kept)) if (byId.has(ref)) keepAsNow(ref);
      for (const child of under.get(id) ?? []) keepAsNow(child);
      if (kept.type === 'scene') for (const frame of framesOf.get(id) ?? []) keepAsNow(frame);
      // Its scene too, even one it was in at the point: a scene going back to the point could come back locked
      // around a frame whose number is from now, never on a slate there (1.26). The scene then keeps its frames.
      if (kept.type === 'shot' && kept.parentId !== null && byId.has(kept.parentId)) keepAsNow(kept.parentId);
      if (kept.type === 'shot' && kept.parentId !== byId.get(id)?.after?.parentId && kept.parentId !== null) {
        for (const frame of framesOf.get(kept.parentId) ?? []) keepAsNow(frame);
      }
    }
  };
  // Once anything stays as it is now, the board is part now, part the point, and two scenes or two frames could land
  // on one number. One going back onto a number another holds stays as it is now. This always settles: each step only
  // moves a record to how it is now, once. (Two frames can share a number as the board is now, a locked scene
  // renumbered 9 keeping 4A beside a new scene 4's 4A; they stay as they are now, with their scenes.) Read only when
  // needed, since it takes every record.
  let everything: Map<string, SbdRecord> | null = null;
  const keepNumbersUnique = async (): Promise<boolean> => {
    if (!keptAny) return false;
    everything ??= new Map((await loadRecords(file)).map((r) => [r.id, r]));
    const now = everything;
    const groups = new Map<string, string[]>();
    for (const id of new Set([...now.keys(), ...final.keys()])) {
      const record = final.has(id) ? final.get(id) : now.get(id);
      if (!record || record.trashedAt !== null || (record.type !== 'scene' && record.type !== 'shot')) continue;
      const number = record.props.number;
      if (typeof number === 'string' && number !== '') add(groups, `${record.type}:${number}`, id);
    }
    let moved = false;
    for (const same of groups.values()) if (same.length > 1) for (const id of same) if (byId.has(id)) moved = keepAsNow(id) || moved;
    return moved;
  };
  for (let changed = true; changed; ) {
    changed = false;
    settleKept();
    for (const [id, record] of final) {
      const parentId = record?.parentId ?? null;
      if (!record || parentId === null || (await exists(parentId))) continue;
      const op = byId.get(id);
      const parent = byId.get(parentId);
      if (record !== op?.before) changed = keepAsNow(id) || changed;
      // As it is now, under a parent this restore would delete: the parent stays as it is now too.
      else if (parent?.before) changed = keepAsNow(parentId) || changed;
    }
    if (waiting.length > 0) changed = true;
    else if (await keepNumbersUnique()) changed = true;
  }
  const ops = found.flatMap((op) => {
    const after = final.get(op.recordId) ?? null;
    return snapshot(after) === snapshot(op.before) ? [] : [{ ...op, after }];
  });
  // A copy's trust (D.5b) as it was at the point, only where that takes trust away.
  const [pointGroup] = groupId === null ? [] : await file.query('SELECT seq FROM op_groups WHERE id = ?', [groupId]);
  const pointSeq = pointGroup === undefined ? 0 : Number(pointGroup.seq);
  ops.push(...(await trustTakenAway(file, pointSeq, pointSeq, Number.MAX_SAFE_INTEGER)));
  if (ops.length === 0) return null;
  const { undoTop } = await tops(file);
  await commit(
    file,
    { kind: 'restore', restoreTo: groupId, stackBelow: undoTop, undoTop: null, redoTop: null },
    ops,
    author,
    await stepTime(file, now),
  );
  return touchedBy(ops);
}

/** The first id after every trust op's in the log's order (`;` follows `:`), so a range read uses ops_by_record. */
const TRUST_END = `${trustRecordId('').slice(0, -1)};`;

/** Each copy's entry in the `copies` row, by id, read as readCopies reads the row; none when it can't be read. */
async function copyEntries(file: ProjectFile): Promise<Map<string, Readonly<Record<string, unknown>>>> {
  const [row] = await file.query('SELECT value FROM meta WHERE key = ?', [COPIES_META_KEY]);
  const read = readCopies(row?.value ?? undefined);
  if (read.kind !== 'list') return new Map();
  const out = new Map<string, Readonly<Record<string, unknown>>>();
  for (const entry of read.copies) if (typeof entry.copy_id === 'string' && !out.has(entry.copy_id)) out.set(entry.copy_id, entry);
  return out;
}

/** A copy's newest trust op and its group's kind, or null. */
async function newestTrust(file: ProjectFile, recordId: string): Promise<{ kind: string; groupKind: string } | null> {
  const [op] = await file.query(`SELECT o.kind AS kind, g.kind AS group_kind FROM ops o JOIN op_groups g ON g.id = o.group_id WHERE o.record_id = ? AND o.kind IN ${TRUST_KINDS_SQL} ORDER BY o.seq DESC LIMIT 1`, [recordId]);
  return op === undefined ? null : { kind: String(op.kind), groupKind: String(op.group_kind) };
}

/** The state a copy's newest trust op in a group at or before `pointSeq` left it (D.5b): untrusted with none. */
async function trustAt(file: ProjectFile, recordId: string, pointSeq: number): Promise<boolean> {
  const [op] = await file.query(
    `SELECT o.kind AS kind, g.kind AS group_kind FROM ops o JOIN op_groups g ON g.id = o.group_id WHERE o.record_id = ? AND o.kind IN ${TRUST_KINDS_SQL} AND g.seq <= ? ORDER BY o.seq DESC LIMIT 1`,
    [recordId, pointSeq],
  );
  return op !== undefined && trustLeft(String(op.kind), String(op.group_kind));
}

/**
 * Restore to a point and Bring back only ever take trust away (D.5b; whether they may grant it is Kevin's question, Dec
 * 12). For each copy with a trust op in a group after `fromSeq`, up to `toSeq`: when the state at `pointSeq` (its newest
 * trust op in a group at or before it) is untrusted and the copy reads as trusted now (readsTrusted: its entry live and
 * trusted, its newest trust op leaving it so), a `copy_untrusted` op; else nothing.
 */
async function trustTakenAway(file: ProjectFile, pointSeq: number, fromSeq: number, toSeq: number): Promise<PendingOp[]> {
  const rows = await file.query(
    `SELECT DISTINCT o.record_id AS id FROM ops o JOIN op_groups g ON g.id = o.group_id
      WHERE o.record_id >= ? AND o.record_id < ? AND o.kind IN ${TRUST_KINDS_SQL} AND g.seq > ? AND g.seq <= ? ORDER BY o.record_id`,
    [trustRecordId(''), TRUST_END, fromSeq, toSeq],
  );
  if (rows.length === 0) return [];
  const entries = await copyEntries(file);
  const ops: PendingOp[] = [];
  for (const row of rows) {
    const recordId = String(row.id);
    const copyId = trustCopyId(recordId);
    if (copyId === null || (await trustAt(file, recordId, pointSeq))) continue;
    // Only a copy that reads as trusted now (review 2): a revoked or unmade one is untrusted already, and an op for it
    // would be a step that changed nothing. This file's own trust (twin or copy) is the reader's to judge, not History's.
    if (readsTrusted({ entry: entries.get(copyId), newest: await newestTrust(file, recordId), twin: false, isCopy: false })) ops.push(trustOp(copyId, false));
  }
  return ops;
}

/**
 * The one question's Yes (D.6b's additions): this file's id written into every entry of the project's `copies` row and
 * `trusted` taken off every entry, in one op group of kind `file_adopted`, a starting point (off both stacks) holding a
 * `copy_untrusted` op for each copy whose entry said trusted. Within the row's bound with REVOKE_ROOM kept: when that
 * wouldn't fit, or there's no list this version reads, nothing is written and it resolves to null.
 */
export async function adoptFile(file: ProjectFile, options: OpOptions = {}): Promise<Touched | null> {
  const { author = 'local', now = () => new Date() } = options;
  const fileId = await ensureFileId(file, now());
  const stamp = fileIdsStatement('all', fileId, true, now().toISOString());
  const value = withFileIds('all', true);
  const [fits] = await file.query(
    `SELECT 1 AS fits FROM meta WHERE key = ? AND ${readable(`length(${value}) + ${String(REVOKE_ROOM)} * ${UNREVOKED} <= ${MAX}`)}`,
    [COPIES_META_KEY, fileId],
  );
  if (fits === undefined) return null;
  const listed = await copyEntries(file);
  const ops = [...listed].filter(([, entry]) => entry.trusted === true).map(([copyId]) => trustOp(copyId, false));
  const at = await stepTime(file, now);
  const { groupId, statements } = groupStatements(await logTop(file), { kind: FILE_ADOPTED, stackBelow: null, undoTop: null, redoTop: null }, ops, author, at, [stamp, changedOneRow()]);
  await groupTx(file, groupId, statements);
  return touchedBy(ops);
}

/** adoptFile, as whether it was written: false when the row wouldn't fit, or there's no list this version reads. */
export async function updateCopiesFromThisFile(file: ProjectFile, now = new Date(), author = 'local'): Promise<boolean> {
  return (await adoptFile(file, { author, now: () => now })) !== null;
}

/**
 * Trust this copy… or Stop trusting (D.5b): one op group, "Trusted the Wardrobe copy" or "Stopped trusting the Wardrobe
 * copy", whose one op names no record (`copy-trust:<copy id>`) and writes the copy's entry in the same transaction
 * (groupStatements). Refused whole, writing nothing, unless the entry is there as the window saw it: listed, made and not
 * revoked, in a row this version can read, with room for the field (changedOneRow fails the transaction otherwise, as
 * the copy guard, which the store reads as a refusal).
 */
export async function setCopyTrust(file: ProjectFile, copyId: string, trusted: boolean, options: OpOptions = {}): Promise<Touched> {
  const { author = 'local', now = () => new Date() } = options;
  const at = await stepTime(file, now);
  const ops = [trustOp(copyId, trusted)];
  const { undoTop } = await tops(file);
  const { groupId, statements } = groupStatements(await logTop(file), { kind: 'edit', stackBelow: undoTop, undoTop: null, redoTop: null }, ops, author, at);
  await groupTx(file, groupId, [...statements, changedOneRow()]);
  return touchedBy(ops);
}

/**
 * The run a group ends (item 7, Kevin, Nov 18), read from the log alone (`groups` oldest first, as `log` reads them):
 * for an undo, it and the undos immediately before it, with no edit, redo, restore or anything else between them (⌘Z
 * pressed five times is one run); a restore is a run of its own. Oldest first. Null for any other kind, or for an undo
 * that isn't the newest of its run (the next group is an undo too).
 */
export function undoRun<G extends Pick<OpGroup, 'id' | 'kind'>>(groups: readonly G[], index: number): G[] | null {
  const group = groups[index];
  if (!group) return null;
  if (group.kind === 'restore') return [group];
  if (group.kind !== 'undo' || groups[index + 1]?.kind === 'undo') return null;
  let start = index;
  while (groups[start - 1]?.kind === 'undo') start -= 1;
  return groups.slice(start, index + 1);
}

/**
 * The step just before `seq` in the log (`groups` oldest first): the one rule for "the step before a restore", which the
 * "Before restoring" mark and "Brought back: …" both read. The previous group in the log, never `seq - 1`: places in
 * the log needn't be one apart.
 */
export function stepBefore<G extends Pick<OpGroup, 'seq'>>(groups: readonly G[], seq: number): G | undefined {
  let found: G | undefined;
  for (const group of groups) if (group.seq < seq && (found === undefined || group.seq > found.seq)) found = group;
  return found;
}

/**
 * Why a bring_back left something as it is now (item 7, round 2), each with its own words in History (keptText):
 * - `later`: a later step changed it (or the field) since the run;
 * - `removed`: a later step took it away since the run;
 * - `gone`: what it sits under isn't there;
 * - `trashed`: it would go (or be made) under a parent in the Trash, `other`;
 * - `number`: its number is taken: by a live record, or, in a locked scene, on a slate with another shot (1.26);
 * - `slated`: a scene's lock, which would lock `other`'s number while a slate holds it for another shot;
 * - `named`: a record that stays, `other`, names it (a frame's location, its picture);
 * - `holds`: something under it, `other`, stays;
 * - `picture`: its picture's bytes were cleaned up (Clean up old pictures) since;
 * - `shown`: a picture a frame on the board, `other`, still shows, or the project, `other`, as its key image or company
 *   logo: it stays out of the Trash, or comes out of it (as it is now, in the Trash) (Kevin, Dec 7).
 */
export type KeptWhy = 'later' | 'removed' | 'gone' | 'trashed' | 'number' | 'slated' | 'named' | 'holds' | 'picture' | 'shown';

/** Something a bring_back left as it is now, by the record and the prop; null prop: the record as a whole. */
export interface KeptEdit {
  /** As it is now; as it would have come back, for one that isn't there now. */
  record: SbdRecord;
  prop: string | null;
  why: KeptWhy;
  /** The record the reason names: the parent in the Trash, the record that names or holds it, the frame on the slate. */
  other?: SbdRecord;
}

/** What bringBack did: the records it wrote, how many, and what it left as it is now. */
export interface BroughtBack {
  touched: Touched;
  written: number;
  kept: KeptEdit[];
  /** Records the run had that Empty Trash has since deleted for good: nothing of them is left to bring back. */
  deleted: number;
}

/** A record as it stands, without the time it was last written: two records the same in all else are the same here. */
const sameAs = (a: SbdRecord | null, b: SbdRecord | null): boolean =>
  snapshot(a && { ...a, updatedAt: '' }) === snapshot(b && { ...b, updatedAt: '' });

/** A live shot's or scene's number, which no other of its kind may hold; null for any other record. */
const liveNumber = (record: SbdRecord | null): string | null => {
  if (!record || record.trashedAt !== null || (record.type !== 'shot' && record.type !== 'scene')) return null;
  const { number } = record.props;
  return typeof number === 'string' && number !== '' ? number : null;
};

/**
 * Whether a frame is on the board as `read` gives records: the frame itself out of the Trash, and its scene too (a
 * frame with no parent counts as on the board).
 */
const frameOnBoard = (record: SbdRecord | null | undefined, read: (id: string) => SbdRecord | null | undefined): record is SbdRecord => {
  if (record?.type !== 'shot' || record.trashedAt !== null) return false;
  if (record.parentId === null) return true;
  const parent = read(record.parentId);
  return parent !== null && parent !== undefined && parent.trashedAt === null;
};

/**
 * Bring back what was undone (item 7, Kevin, Nov 18 and 20): takes back one undo run (undoRun) or one restore, as one
 * new `bring_back` group pointing at the run's newest undo, or at the restore. Its ops are ordinary ones writing what the
 * undone steps had made, field by field, except where a later step changed a field since: that keeps the later edit,
 * and is listed in `kept`. A settled undo never joins a new run: with `settledThrough` (a place in the log, as
 * src/app/undoSettle.ts keeps it), only the run's undos after it are taken back.
 *
 * Whatever can't come back safely stays as it is now and is listed in `kept` with why, never written (round 2):
 * - a record under a parent that won't be there, or made or moved under one in the Trash;
 * - a record the run brought in, if a record that stays is under it or names it (namedBy, as restoreTo keeps them);
 * - a shot's or scene's number that another live one holds, or that a slate holds for another shot in a locked scene,
 *   and a scene's lock while one of its frames holds a number slated with another shot (1.26, as locking does);
 * - a picture whose bytes Clean up old pictures deleted since, and a pointer to it (a frame's, the key image, the logo).
 * And a frame on the board never shows a picture in the Trash, nor the project its key image or company logo
 * (picturesShown): the picture stays out of the Trash, or comes out of it, and is listed in `kept` (`shown`).
 *
 * On the stacks it is an edit: ⌘Z undoes it, and it empties ⌘⇧Z's stack. Null when the group isn't the newest of a run,
 * is settled, or was brought back already; nothing is written when every field already reads as it would (`written` 0).
 */
export async function bringBack(
  file: ProjectFile,
  targetGroupId: string,
  options: OpOptions & { settledThrough?: number } = {},
): Promise<BroughtBack | null> {
  const { author = 'local', now = () => new Date(), settledThrough = 0 } = options;
  const groups = await log(file);
  // Never a step from before the copy's latest update (D.6b): the update rewrote what it wrote, outside the log.
  const start = groups.reduce((at, g) => (g.kind === UPDATE_TAKEN && g.seq > at ? g.seq : at), 0);
  const run = (undoRun(groups, groups.findIndex((g) => g.id === targetGroupId)) ?? []).filter((g) => g.seq > settledThrough && g.seq > start);
  if (run.length === 0 || groups.some((g) => g.kind === 'bring_back' && g.targetGroupId === targetGroupId)) return null;
  const at = await stepTime(file, now);
  // Each record as it was before the run (its first op's before) and as the run left it (its last op's after).
  const wanted = new Map<string, SbdRecord | null>();
  const undone = new Map<string, { record: SbdRecord | null; kind: OpKind }>();
  // Empty Trash empties a deleted record's older ops (both sides null): nothing of it is left to bring back.
  const purged = new Set<string>();
  for (const group of run) {
    for (const op of await groupOps(file, group.id)) {
      // A trust op (D.5b) names no record: Bring back only ever takes trust away (below).
      if (isTrustOp(op)) continue;
      if (op.before === null && op.after === null) {
        purged.add(op.recordId);
        continue;
      }
      if (!wanted.has(op.recordId)) wanted.set(op.recordId, op.before);
      undone.set(op.recordId, { record: op.after, kind: op.kind });
    }
  }
  // The project as it is now, read once: the checks below look at every record that stays.
  const everything = new Map((await loadRecords(file)).map((r) => [r.id, r] as const));
  const nowOf = (id: string): SbdRecord | null => everything.get(id) ?? null;
  const final = new Map<string, SbdRecord | null>();
  const kept: KeptEdit[] = [];
  const noted = new Set<string>();
  const note = (record: SbdRecord | null, prop: string | null, why: KeptWhy, other?: SbdRecord | null) => {
    const key = `${record?.id ?? ''}\u0000${prop ?? ''}`;
    if (!record || noted.has(key)) return;
    noted.add(key);
    kept.push({ record, prop, why, ...(other ? { other } : {}) });
  };
  for (const [id, was] of wanted) {
    const then = undone.get(id)?.record ?? null;
    const is = nowOf(id);
    if (sameAs(was, then) || sameAs(is, was)) continue;
    if (was === null) {
      // The run brought it in (an undone restore's revert): it goes again, unless a later step changed it.
      if (is === null) continue;
      if (sameAs(is, then)) final.set(id, null);
      else note(is, null, 'later');
      continue;
    }
    if (is === null) {
      // The run took it away (an undone add): it comes back, as it was, unless a later step made and took it again.
      if (then !== null) {
        note(was, null, 'removed');
        continue;
      }
      final.set(id, { ...was, updatedAt: at });
      continue;
    }
    if (then === null) {
      // Taken away by the run and made again since: as it is now.
      note(is, null, 'later');
      continue;
    }
    let next: SbdRecord = { ...is, props: { ...is.props }, updatedAt: at };
    // Props the run's state before didn't have: taken out once every field is settled.
    const unset = new Set<string>();
    const fields: (string | null)[] = [];
    // A field the run changed comes back where it still reads as the run left it; one already back is left alone, and
    // one a later step changed keeps that change.
    const step = (want: unknown, runLeft: unknown, reads: unknown, put: () => void, prop: string | null) => {
      const w = JSON.stringify(want);
      const n = JSON.stringify(reads);
      if (w === JSON.stringify(runLeft) || n === w) return;
      if (n === JSON.stringify(runLeft)) put();
      else if (!fields.includes(prop)) fields.push(prop);
    };
    for (const prop of new Set([...Object.keys(was.props), ...Object.keys(then.props)])) {
      step(was.props[prop], then.props[prop], is.props[prop], () => {
        const value = was.props[prop];
        if (value === undefined) unset.add(prop);
        else next.props[prop] = value;
      }, prop);
    }
    step([was.parentId, was.sortKey], [then.parentId, then.sortKey], [is.parentId, is.sortKey], () => {
      next.parentId = was.parentId;
      next.sortKey = was.sortKey;
    }, null);
    step(was.type, then.type, is.type, () => {
      next.type = was.type;
    }, null);
    step([was.trashedAt, was.trashedBy], [then.trashedAt, then.trashedBy], [is.trashedAt, is.trashedBy], () => {
      next.trashedAt = was.trashedAt;
      next.trashedBy = was.trashedBy;
    }, null);
    if (unset.size > 0) next = { ...next, props: Object.fromEntries(Object.entries(next.props).filter(([prop]) => !unset.has(prop))) };
    for (const prop of fields) note(is, prop, 'later');
    if (!sameAs(next, is)) final.set(id, next);
  }

  // The checks: each only takes a write out (or one field of it, back to how it is now), so this ends. The one exception
  // takes a picture a frame shows out of the Trash, at most once per picture.
  const after = (id: string): SbdRecord | null => (final.has(id) ? (final.get(id) ?? null) : nowOf(id));
  const drop = (id: string, why: KeptWhy, other?: SbdRecord | null) => {
    note(nowOf(id) ?? wanted.get(id) ?? null, null, why, other);
    final.delete(id);
  };
  /** Sets one field of a write back to how it is now (taken off if it has none now), and names it. */
  const keepField = (id: string, prop: string, why: KeptWhy, other?: SbdRecord | null) => {
    const record = final.get(id);
    if (!record) return;
    const is = nowOf(id);
    const value = is?.props[prop];
    const props = Object.fromEntries([...Object.entries(record.props).filter(([key]) => key !== prop), ...(value === undefined ? [] : [[prop, value] as const])]);
    note(is ?? record, prop, why, other);
    if (is !== null && sameAs({ ...record, props }, is)) final.delete(id);
    else final.set(id, { ...record, props });
  };
  /**
   * Sets a company's logo (`logo_id`, `logo_source`) back to how it is now, each taken off where it has none now, and
   * leaves the rest of the write's company as it is; named as the logo kept (`picture`). When the write's company is
   * another company profile than the one now (`profile_id` differs, or only one has one), the whole company stays as
   * it is now: another company's name never prints under this one's logo.
   */
  const keepLogo = (id: string, prop: string) => {
    const record = final.get(id);
    if (!record) return;
    const is = nowOf(id);
    // Props are JSON, so an object prop's values are too.
    const nowStored = objectProp(is?.props[prop]) as Props | null;
    const written = (objectProp(record.props[prop]) ?? {}) as Props;
    if (nowStored !== null && nowStored.profile_id !== written.profile_id) {
      keepField(id, prop, 'picture');
      return;
    }
    const nowCompany = nowStored ?? {};
    const logo = ['logo_id', 'logo_source'];
    // In the write's own key order (a record is compared by its JSON), each logo field as it is now; one the write lacks
    // but the company has now goes at the end.
    const company: Props = Object.fromEntries(
      [...Object.keys(written), ...logo.filter((key) => !(key in written))].flatMap((key) => {
        const value = logo.includes(key) ? nowCompany[key] : written[key];
        return value === undefined ? [] : [[key, value] as const];
      }),
    );
    const next: SbdRecord = { ...record, props: { ...record.props, [prop]: company } };
    note(is ?? record, prop, 'picture');
    if (is !== null && sameAs(next, is)) final.delete(id);
    else final.set(id, next);
  };
  // Whether a write puts a number on the board that isn't there as the record is now (one made, moved, renumbered or
  // out of the Trash).
  const givesNumber = (id: string): boolean => {
    const number = liveNumber(final.get(id) ?? null);
    return number !== null && number !== liveNumber(nowOf(id));
  };
  const slate = final.size > 0 ? await loadSlateNumbers(file) : [];
  const slatedWithOther = (shotId: string, number: string) => slate.some((row) => row.number === number && row.shotId !== shotId);
  // Pictures a write would bring back, and which of them still have their bytes in the file.
  const pictureOf = (record: SbdRecord | null | undefined): string | null =>
    record?.type === 'media' && typeof record.props.file === 'string' && record.props.file !== '' ? record.props.file : null;
  const asked = [...final].flatMap(([id, record]) => {
    const sha = pictureOf(record);
    return sha !== null && sha !== pictureOf(nowOf(id)) ? [sha] : [];
  });
  const stored = new Set(
    asked.length === 0
      ? []
      : (await file.query('SELECT sha256 FROM media_files WHERE sha256 IN (SELECT value FROM json_each(?))', [JSON.stringify([...new Set(asked)])])).map((row) =>
          String(row.sha256),
        ),
  );
  // Pictures the guard below has taken out of the Trash for a frame that shows them, each with the write it had before
  // (`had`: whether there was one), its own write (`own`: undefined where it left none) and the whole-record line its
  // `shown` line replaced, so it can be taken back.
  const shownOut = new Map<string, { had: boolean; prior: SbdRecord | null; own: SbdRecord | null | undefined; replaced: KeptEdit | null }>();
  /** Notes a `shown` line, in place of an earlier whole-record line for that picture; resolves to the one replaced. */
  const noteShown = (record: SbdRecord, frame: SbdRecord): KeptEdit | null => {
    const line: KeptEdit = { record, prop: null, why: 'shown', other: frame };
    const at = kept.findIndex((k) => k.record.id === record.id && k.prop === null);
    if (at < 0) {
      noted.add(`${record.id}\u0000`);
      kept.push(line);
      return null;
    }
    const replaced = kept[at] ?? null;
    kept[at] = line;
    return replaced;
  };
  const ids = () => new Set([...everything.keys(), ...final.keys()]);
  for (let changed = true; changed; ) {
    changed = false;
    // Under a parent that won't be there; made or moved under one in the Trash (a parent in the Trash is not there).
    for (const [id, record] of [...final]) {
      if (!record?.parentId) continue;
      const parent = after(record.parentId);
      const placed = nowOf(id)?.parentId !== record.parentId;
      if (parent === null) drop(id, 'gone');
      else if (placed && record.trashedAt === null && parent.trashedAt !== null) drop(id, 'trashed', parent);
      else continue;
      changed = true;
    }
    // A record the run brought in goes only while nothing that stays is under it or names it.
    const going = new Set([...final].filter(([, record]) => record === null).map(([id]) => id));
    if (going.size > 0) {
      for (const id of ids()) {
        const record = after(id);
        if (!record) continue;
        if (record.parentId !== null && going.has(record.parentId)) {
          drop(record.parentId, 'holds', record);
          going.delete(record.parentId);
          changed = true;
        }
        for (const ref of namedBy(record)) {
          if (!going.has(ref)) continue;
          drop(ref, 'named', record);
          going.delete(ref);
          changed = true;
        }
      }
    }
    // A picture comes back only with its bytes, and a frame points only at a picture that's there.
    for (const [id, record] of [...final]) {
      const sha = pictureOf(record);
      if (sha !== null && sha !== pictureOf(nowOf(id)) && !stored.has(sha)) {
        drop(id, 'picture');
        changed = true;
      }
    }
    // Every pointer to a picture (picturesNamed: a frame's or an underlay's `media_id`, the key image, the company logo)
    // stays as it is now when the picture it would name isn't there. A frame's and the theme's whole prop stays (the
    // theme's colours are worked out from its image); the company keeps only its logo's two fields as they are now, and
    // the rest of the run's company (its name, phone, brand kit) comes back, unless the run's company is another company
    // profile (its `profile_id`), when the whole company stays as it is now.
    for (const [id, record] of [...final]) {
      for (const { pointer, prop, id: media } of picturesNamed(record, true)) {
        if (media === pointerOf(nowOf(id), pointer) || after(media) !== null) continue;
        if (pointer === 'company_logo') keepLogo(id, prop);
        else keepField(id, prop, 'picture');
        changed = true;
      }
    }
    // A live record never shows a picture in the Trash (Kevin, Dec 7): a frame on the board, the project's key image and
    // its company logo (picturesShown). A write that would trash a picture still shown keeps it out of the Trash as it is
    // now, and one in the Trash now comes out, as Restore does. Once per picture, so this adds at most one write each and
    // the loop still ends.
    for (const id of ids()) {
      const holder = after(id);
      for (const { id: mediaId } of picturesShown(holder, after)) {
        if (!holder || shownOut.has(mediaId)) continue;
        const media = after(mediaId);
        if (media === null || media.trashedAt === null) continue;
        const had = final.has(mediaId);
        const prior = final.get(mediaId) ?? null;
        const is = nowOf(mediaId);
        const next: SbdRecord = { ...(prior ?? media), trashedAt: null, trashedBy: null, updatedAt: at };
        if (is !== null && sameAs(next, is)) final.delete(mediaId);
        else final.set(mediaId, next);
        // Said as `shown`, even where an earlier check named the picture as a whole (a later step changed it, say).
        shownOut.set(mediaId, { had, prior, own: final.get(mediaId), replaced: noteShown(is ?? media, holder) });
        changed = true;
      }
    }
    // Numbers (1.26, as restoreTo keeps them): never two live shots or scenes on one number; in a locked scene, never a
    // number a slate holds for another shot.
    const holders = new Map<string, string[]>();
    for (const id of ids()) {
      const record = after(id);
      const number = liveNumber(record);
      if (record && number !== null) holders.set(`${record.type}:${number}`, [...(holders.get(`${record.type}:${number}`) ?? []), id]);
    }
    for (const same of holders.values()) {
      if (same.length < 2) continue;
      for (const id of same) {
        if (!final.has(id) || !givesNumber(id)) continue;
        drop(id, 'number');
        changed = true;
      }
    }
    for (const [id, record] of [...final]) {
      const number = liveNumber(record ?? null);
      if (record?.type !== 'shot' || number === null || !givesNumber(id) || record.parentId === null) continue;
      if (after(record.parentId)?.props.numbers_locked !== true || !slatedWithOther(id, number)) continue;
      drop(id, 'number');
      changed = true;
    }
    // A scene's lock comes back only as locking would give it: never round a frame whose number is on a slate with
    // another shot (board.ts, setNumbersLocked's slatedWithOther). Its lock stays as it is now.
    for (const [id, record] of [...final]) {
      if (record?.type !== 'scene' || record.props.numbers_locked !== true || nowOf(id)?.props.numbers_locked === true) continue;
      const clash = [...ids()]
        .map(after)
        .find((shot): shot is SbdRecord => shot?.type === 'shot' && shot.parentId === id && liveNumber(shot) !== null && slatedWithOther(shot.id, liveNumber(shot) ?? ''));
      if (!clash) continue;
      keepField(id, 'numbers_locked', 'slated', clash);
      changed = true;
    }
  }
  // A frame's AI mark belongs to its picture (7.9, decision 13), so it moves with `media_id`, never field by field: a
  // picture that comes back brings the mark it had then (none when it had none), and a picture kept as it is now keeps
  // the mark it has now. When the run's picture is the one the frame shows now, the mark was a change of its own (a
  // mark or an unmark alone), so the field-by-field result stands. A frame made again comes back whole, mark and all,
  // but never with a mark and no picture (its picture's bytes cleaned up).
  for (const [id, record] of [...final]) {
    const is = nowOf(id);
    if (record?.type !== 'shot') continue;
    let mark = record.props.picture_ai;
    if (is !== null && wanted.get(id)?.props.media_id !== is.props.media_id) {
      mark = (record.props.media_id === is.props.media_id ? is : wanted.get(id))?.props.picture_ai;
    }
    const media = record.props.media_id;
    if (typeof media !== 'string' || media === '') mark = undefined;
    if (JSON.stringify(mark) === JSON.stringify(record.props.picture_ai)) continue;
    const props = Object.fromEntries([...Object.entries(record.props).filter(([key]) => key !== 'picture_ai'), ...(mark === undefined ? [] : [['picture_ai', mark] as const])]);
    if (is !== null && sameAs({ ...record, props }, is)) final.delete(id);
    else final.set(id, { ...record, props });
  }
  // A picture brought out for a frame whose own write a later check dropped (its number taken, say): with no frame on
  // the board showing it as the result leaves it, the guard's write is taken back (the run's own write for it, if it had
  // one, or none), and its line goes (or names a frame that does show it). Only while the guard's write is still the
  // picture's write: when a later check changed or dropped it (its frame gone, so the picture can't sit under it), that
  // check's result stands, since the write taken back could be one that check refused. A write taken back only puts a
  // picture back in the Trash as the run had it, which no other check looks at, so nothing more needs checking.
  for (const [mediaId, { had, prior, own, replaced }] of shownOut) {
    // As the guard read it (picturesShown, `fits` and all): a hand-edited pointer naming another record's picture never
    // counts as showing it.
    const showing = [...ids()].map(after).find((r): r is SbdRecord => picturesShown(r, after).some((n) => n.id === mediaId));
    const at = kept.findIndex((k) => k.why === 'shown' && k.record.id === mediaId && k.prop === null);
    const line = kept[at];
    if (showing) {
      if (line && line.other?.id !== showing.id) kept[at] = { ...line, other: showing };
      continue;
    }
    if (final.get(mediaId) === own && final.has(mediaId) === (own !== undefined)) {
      if (had && prior !== null) final.set(mediaId, prior);
      else final.delete(mediaId);
    }
    if (at < 0) continue;
    if (replaced) kept[at] = replaced;
    else {
      kept.splice(at, 1);
      noted.delete(`${mediaId}\u0000`);
    }
  }
  const ops: PendingOp[] = [...final].flatMap(([recordId, next]) => {
    const is = nowOf(recordId);
    if (sameAs(next, is)) return [];
    const left = undone.get(recordId)?.kind;
    // A restore's own ops are reverts, and so are the ones that take it back.
    const kind: OpKind =
      next === null
        ? (left ?? 'revert')
        : left === 'revert'
          ? 'revert'
          : is === null
            ? 'create'
            : next.trashedAt !== is.trashedAt
              ? next.trashedAt === null
                ? 'restore'
                : 'trash'
              : next.parentId !== is.parentId || next.sortKey !== is.sortKey
                ? 'move'
                : next.type !== is.type
                  ? 'retype'
                  : 'update';
    return [{ recordId, kind, before: is, after: next }];
  });
  // A copy's trust (D.5b) as the run's steps had left it, only where that takes trust away.
  const firstSeq = run[0]?.seq ?? 0;
  ops.push(...(await trustTakenAway(file, firstSeq - 1, firstSeq - 1, run.at(-1)?.seq ?? firstSeq)));
  if (ops.length === 0) return { touched: new Map(), written: 0, kept, deleted: purged.size };
  const { undoTop } = await tops(file);
  await commit(file, { kind: 'bring_back', targetGroupId, stackBelow: undoTop, undoTop: null, redoTop: null }, ops, author, at);
  return { touched: touchedBy(ops), written: ops.length, kept, deleted: purged.size };
}

/**
 * The kinds a person deletes to the Trash, and so the kinds Empty Trash deletes for good. An erased sketch stroke is
 * trashed too but isn't in the Trash (1.13, 1.20): it goes only with its frame, so a frame still on the board keeps
 * its sketch's History.
 */
const TRASHED_BY_PEOPLE: ReadonlySet<string> = new Set(['scene', 'shot', 'setup', 'note', 'media', 'location', 'person', 'shoot_day', 'gear_item', 'board', 'board_item', 'plan', 'plan_item']);

/** What the Trash holds as Empty Trash sees it: each trashed scene, frame, setup, note, picture, location, person, shoot day, gear item, board, board item, plan or plan item (not what's under them). */
export function trashedRoots(records: readonly SbdRecord[]): string[] {
  return records.filter((r) => r.trashedAt !== null && TRASHED_BY_PEOPLE.has(r.type)).map((r) => r.id);
}

/**
 * The records a record names in its props, which a restore keeps with it: every picture pointer (picturesNamed: a
 * frame's or an underlay's picture, the key image, the company logo), a scene's location and its characters (3.13), a
 * character's cast member. (A frame's shoot day and gear aren't among them yet: kept as now, a frame can point at a day
 * the restore leaves in the Trash, and reads as unscheduled.)
 */
function namedBy(record: SbdRecord): string[] {
  const { props } = record;
  const characters = Array.isArray(props.character_ids) ? props.character_ids : [];
  // The pointer list, read whatever the record's type, so a pointer added there is kept here too (the logo was missed).
  const pictures = picturesNamed(record, true).map((named) => named.id);
  return [...pictures, props.location_id, props.cast_id, ...characters].filter((id): id is string => typeof id === 'string' && id !== '');
}

/** Which pointer a live record names a picture by (picturesNamed). */
export type PicturePointer = 'frame' | 'key_image' | 'company_logo';

/** A picture a record names: by which pointer, the record's top-level prop that holds it, and the picture's id. */
export interface NamedPicture {
  pointer: PicturePointer;
  prop: string;
  id: string;
}

const objectProp = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

/**
 * Every pointer by which a live record shows a picture (Kevin, Dec 7): a frame's `media_id`, the project's key image
 * (`theme.image_id`, themeEdits.ts) and its company logo (`company.logo_id`, companyEdits.ts). Each is replaced and its
 * old picture trashed in one step, so each needs the same guards: Bring back, redo, Empty Trash and the mend at open all
 * read this list, and a new pointer is one line here. `holder` is the record type that shows it; `prop` the top-level
 * prop that holds it (what a Bring back keeps as it is now); `fits` whether the picture is one the app really shows for
 * it, as themeImage and companyLogo read them, so a hand-edited id naming another record's picture is never brought out
 * of the Trash for it. (A location's light reference isn't one: naming a trashed photo is a state it is designed for.)
 */
const PICTURE_POINTERS: readonly {
  pointer: PicturePointer;
  holder: RecordType;
  prop: string;
  read: (props: Props) => unknown;
  fits: (picture: SbdRecord, holder: SbdRecord) => boolean;
}[] = [
  { pointer: 'frame', holder: 'shot', prop: 'media_id', read: (p) => p.media_id, fits: () => true },
  {
    pointer: 'key_image',
    holder: 'project',
    prop: 'theme',
    read: (p) => objectProp(p.theme)?.image_id,
    // An image under the project, as themeImage reads it: a hand-edited id naming a PDF asset there is never kept for it.
    fits: (picture, holder) => picture.parentId === holder.id && picture.props.kind === 'image',
  },
  {
    pointer: 'company_logo',
    holder: 'project',
    prop: 'company',
    read: (p) => objectProp(p.company)?.logo_id,
    fits: (picture, holder) => picture.parentId === holder.id && picture.props.role === COMPANY_LOGO_ROLE,
  },
];

/**
 * The pictures a record names by those pointers, live or not. `anyType`: whatever the record's type (Bring back's check
 * for a picture whose bytes are gone reads a `media_id` on any record, as an underlay's, not only a frame's).
 */
export function picturesNamed(record: SbdRecord | null | undefined, anyType = false): NamedPicture[] {
  if (!record) return [];
  return PICTURE_POINTERS.flatMap(({ pointer, holder, prop, read }) => {
    if (!anyType && record.type !== holder) return [];
    const id = read(record.props);
    return typeof id === 'string' && id !== '' ? [{ pointer, prop, id }] : [];
  });
}

/** The picture `record` names by `pointer`, or null. */
const pointerOf = (record: SbdRecord | null | undefined, pointer: PicturePointer): string | null =>
  picturesNamed(record, true).find((n) => n.pointer === pointer)?.id ?? null;

/** Whether a record is live as a picture's holder, as `read` gives records: a frame on the board, else out of the Trash. */
const holderLive = (record: SbdRecord | null | undefined, read: (id: string) => SbdRecord | null | undefined): record is SbdRecord =>
  record !== null && record !== undefined && (record.type === 'shot' ? frameOnBoard(record, read) : record.trashedAt === null);

/**
 * The pictures a live record shows, as `read` gives records: a frame on the board (its scene out of the Trash too), the
 * project out of the Trash; each picture a `media` record that fits its pointer. In the Trash or not.
 */
function picturesShown(record: SbdRecord | null | undefined, read: (id: string) => SbdRecord | null | undefined): NamedPicture[] {
  if (!holderLive(record, read)) return [];
  return picturesNamed(record).filter((named) => {
    const picture = read(named.id);
    const fits = PICTURE_POINTERS.find((p) => p.pointer === named.pointer)?.fits;
    return picture?.type === 'media' && fits !== undefined && fits(picture, record);
  });
}

/**
 * Pictures in the Trash that a live record still shows (picturesShown): a frame on the board's, the project's key image
 * and its company logo (Kevin, Dec 7), each with the pointer that names it, a picture once (by the first that names it).
 */
export function picturesShownInTrashBy(records: readonly SbdRecord[]): NamedPicture[] {
  const byId = new Map(records.map((r) => [r.id, r] as const));
  const read = (id: string) => byId.get(id);
  const found = new Map<string, NamedPicture>();
  for (const record of records) {
    for (const named of picturesShown(record, read)) {
      if (!found.has(named.id) && read(named.id)?.trashedAt !== null) found.set(named.id, named);
    }
  }
  return [...found.values()];
}

/**
 * Pictures in the Trash that a live record still shows, by id (Kevin, Dec 7): a frame on the board's (its `media_id`),
 * the project's key image and its company logo. None of them is ever in the Trash while shown: Empty Trash keeps these
 * back, and opening a project brings them out of it.
 */
export function picturesShownInTrash(records: readonly SbdRecord[]): string[] {
  return picturesShownInTrashBy(records).map((named) => named.id);
}

/**
 * Every record Empty Trash deletes: each trashed scene, frame, setup, note, picture, location, person, shoot day, gear item, board or board item and everything under it. With `only`,
 * just those of them the person confirmed (anything trashed while the confirm was up stays in the Trash). `keep`: trashed
 * records left in the Trash with everything under them (Empty Trash's pictures a frame still shows).
 */
export function purgeIds(records: readonly SbdRecord[], only?: ReadonlySet<string>, keep?: ReadonlySet<string>): string[] {
  const children = new Map<string, SbdRecord[]>();
  for (const record of records) {
    if (!record.parentId) continue;
    const list = children.get(record.parentId);
    if (list) list.push(record);
    else children.set(record.parentId, [record]);
  }
  const ids = new Set<string>();
  const add = (record: SbdRecord) => {
    if (ids.has(record.id) || keep?.has(record.id)) return;
    ids.add(record.id);
    for (const child of children.get(record.id) ?? []) add(child);
  };
  for (const record of records) {
    if (record.trashedAt !== null && TRASHED_BY_PEOPLE.has(record.type) && (!only || only.has(record.id))) add(record);
  }
  return [...ids];
}

/** A stored picture: its address, and the space it takes with its thumbnails. */
export interface StoredPicture {
  sha256: string;
  bytes: number;
}

/** Each stored picture's space, with its thumbnails. */
const PICTURE_SIZE = `f.byte_size + coalesce((SELECT sum(length(t.bytes)) FROM thumbnails t WHERE t.sha256 = f.sha256), 0)`;

/**
 * Stored pictures nothing uses once `without` records are gone: no record's props name them, and no op of a remaining
 * record does. What Empty Trash may delete with the records.
 */
async function unusedPictures(file: ProjectFile, without: readonly string[]): Promise<StoredPicture[]> {
  const rows = await file.query(
    `WITH gone(id) AS (SELECT value FROM json_each(?)),
      used(sha) AS (
        SELECT json_extract(props, '$.file') FROM records WHERE type = 'media' AND id NOT IN (SELECT id FROM gone)
        UNION SELECT json_extract(before, '$.props.file') FROM ops
          WHERE json_extract(before, '$.type') = 'media' AND record_id NOT IN (SELECT id FROM gone)
        UNION SELECT json_extract(after, '$.props.file') FROM ops
          WHERE json_extract(after, '$.type') = 'media' AND record_id NOT IN (SELECT id FROM gone)
      )
    SELECT f.sha256, ${PICTURE_SIZE} AS size
      FROM media_files f WHERE f.sha256 NOT IN (SELECT sha FROM used WHERE sha IS NOT NULL)`,
    [JSON.stringify(without)],
  );
  return rows.map((row) => ({ sha256: String(row.sha256), bytes: Number(row.size) }));
}

/**
 * Records that exist only in History (made and then undone, say) and could only ever come back under what Empty
 * Trash is deleting: every parent they had in any step is going, was deleted by an earlier Empty Trash (no step of it
 * holds data any more), or is one of these. A restore never brings a record back under a parent that's gone, so their
 * data in the log would stay in the file for good; Empty Trash clears it with the rest.
 */
async function onlyInHistoryUnder(file: ProjectFile, live: readonly SbdRecord[], deleting: readonly string[]): Promise<string[]> {
  const rows = await file.query(
    `SELECT record_id, before, after FROM ops WHERE record_id NOT IN (SELECT id FROM records)
      AND (before IS NOT NULL OR after IS NOT NULL) ORDER BY seq`,
  );
  const parents = new Map<string, Set<string | null>>();
  for (const row of rows) {
    const id = String(row.record_id);
    const seen = parents.get(id) ?? new Set<string | null>();
    for (const snap of [fromSnapshot(row.before), fromSnapshot(row.after)]) if (snap) seen.add(snap.parentId);
    parents.set(id, seen);
  }
  const exists = new Set(live.map((r) => r.id));
  const gone = new Set(deleting);
  const isGone = (id: string | null) => id !== null && (gone.has(id) || (!exists.has(id) && !parents.has(id)));
  const found: string[] = [];
  for (let more = true; more; ) {
    more = false;
    for (const [id, had] of parents) {
      if (gone.has(id) || had.size === 0 || ![...had].every(isGone)) continue;
      gone.add(id);
      found.push(id);
      more = true;
    }
  }
  return found;
}

function deletePictures(pictures: readonly StoredPicture[]): Statement[] {
  const list = JSON.stringify(pictures.map((p) => p.sha256));
  // Thumbnails first: they point at the file.
  return [
    { sql: 'DELETE FROM thumbnails WHERE sha256 IN (SELECT value FROM json_each(?))', params: [list] },
    { sql: 'DELETE FROM media_files WHERE sha256 IN (SELECT value FROM json_each(?))', params: [list] },
  ];
}

/**
 * A migration that changes records (schemas 9 and 12) writes them through here: the records, and one `edit` group
 * with an `update` op for each (and a `create` op for each record it makes, schema 12's characters), so History shows
 * what changed and Restore to here reads the records as they are now, never a snapshot from before. Its undo and redo stacks end there, as Empty Trash's do: ⌘Z after an upgrade never writes a
 * record back in the shape the older schema had. Read before the migration's transaction; run inside it.
 */
export async function loggedRewrite(
  file: ProjectFile,
  changes: readonly { before: SbdRecord; props: Props }[],
  asked: string,
  author = 'local',
  created: readonly SbdRecord[] = [],
): Promise<Statement[]> {
  if (changes.length === 0 && created.length === 0) return [];
  // A step like any other (6.24): later than every group in the file, the one before it in this same upgrade included.
  const at = await stepTime(file, () => new Date(asked));
  const [top] = await file.query(
    'SELECT (SELECT coalesce(max(seq), 0) FROM ops) AS op, (SELECT coalesce(max(seq), 0) FROM op_groups) AS grp',
  );
  const firstSeq = Number(top?.op ?? 0) + 1;
  const groupId = crypto.randomUUID();
  const ops: { kind: 'create' | 'update'; before: SbdRecord | null; after: SbdRecord }[] = [
    // Made in this step, so stamped with its time, like the records it changes.
    ...created.map((record) => ({ kind: 'create' as const, before: null, after: { ...record, createdAt: at, updatedAt: at } })),
    ...changes.map(({ before, props }) => ({ kind: 'update' as const, before, after: { ...before, props, updatedAt: at } })),
  ];
  return [
    ...ops.map(({ after }) => write(after.id, after)),
    {
      sql: `INSERT INTO op_groups (id, seq, kind, target_group_id, restore_to, stack_below, undo_top, redo_top, author,
        timestamp, created_at, updated_at) VALUES (?, ?, 'edit', NULL, NULL, NULL, NULL, NULL, ?, ?, ?, ?)`,
      params: [groupId, Number(top?.grp ?? 0) + 1, author, at, at, at],
    },
    ...ops.map((op, i) => ({
      sql: `INSERT INTO ops (id, seq, group_id, record_id, kind, before, after, author, timestamp, created_at,
        updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [crypto.randomUUID(), firstSeq + i, groupId, op.after.id, op.kind, snapshot(op.before), snapshot(op.after), author, at, at, at],
    })),
  ];
}

/**
 * Empty Trash (1.21, docs/SBD_FORMAT.md): deletes every trashed record and everything under it for good, in one
 * transaction. Their data goes from older ops too, so neither undo nor a History restore can bring back half of one;
 * the purge is recorded as an `empty_trash` group of `purge` ops, and the undo and redo stacks end there. Stored
 * pictures nothing left refers to are deleted with them. A picture a frame on the board still shows (or the project, as
 * its key image or company logo) comes out of the Trash first, as one restore step of its own, the same change opening such a project makes (`broughtOut` counts them;
 * picturesShownInTrash), and is never deleted. Null when the Trash is empty; the purge is written only when something
 * else is in it.
 */
export async function emptyTrash(
  file: ProjectFile,
  options: OpOptions & { only?: ReadonlySet<string>; alsoPurge?: AlsoPurge } = {},
): Promise<{ touched: Touched; removed: number; freed: number; pictures: string[]; broughtOut: number; broughtOutBy: PicturePointer[] } | null> {
  const { author = 'local', now = () => new Date(), only, alsoPurge } = options;
  const before = await loadRecords(file);
  // A picture a frame on the board still shows is never deleted, whatever put it in the Trash (Kevin, Dec 7): it would
  // empty the frame for good. Unless what it sits in goes anyway, so nothing is left hanging from a deleted record.
  const parentOf = new Map(before.map((r) => [r.id, r.parentId] as const));
  const shownBy = picturesShownInTrashBy(before);
  const shown = new Set(shownBy.map((named) => named.id));
  for (let purged = purgeIds(before, only, shown); ; purged = purgeIds(before, only, shown)) {
    const gone = new Set(purged);
    const hanging = [...shown].filter((id) => gone.has(parentOf.get(id) ?? ''));
    if (hanging.length === 0) break;
    for (const id of hanging) shown.delete(id);
  }
  // Brought out of the Trash first, in a step of its own (every picture a frame shows, `only` or not), so the frame draws
  // its picture again and the Trash no longer lists it. The step is an edit as `apply` makes one, written in the same
  // transaction as the purge when there is one (round 4): the two land together or not at all, so the store, which
  // merges only what a call returns, never misses a restore already on disk.
  const byId = new Map(before.map((r) => [r.id, r] as const));
  const restoreAt = shown.size === 0 ? null : await stepTime(file, now);
  const restoreOps: PendingOp[] = [];
  for (const id of shown) {
    const record = byId.get(id);
    if (!record || restoreAt === null) continue;
    restoreOps.push({ recordId: id, kind: 'restore', before: record, after: changed({ kind: 'restore', id }, record, restoreAt, author) });
  }
  const restored: Touched = touchedBy(restoreOps);
  /** The restore step's statements, its rows after `top`; none when no picture comes out. */
  const restoreStatements = async (top: { op: number; grp: number }): Promise<{ groupId: string | null; statements: Statement[] }> => {
    if (restoreOps.length === 0 || restoreAt === null) return { groupId: null, statements: [] };
    const group: GroupRow = { kind: 'edit', stackBelow: (await tops(file)).undoTop, undoTop: null, redoTop: null };
    return groupStatements(top, group, restoreOps, author, restoreAt);
  };
  const all = restored.size === 0 ? before : before.map((r) => restored.get(r.id) ?? r);
  const broughtOut = shown.size;
  // Which pointer each picture brought out is for, so the words name a key image or a logo as such (broughtOutLine).
  const broughtOutBy = shownBy.filter((named) => shown.has(named.id)).map((named) => named.pointer);
  // `keep` as a last guard: the pictures just brought out are no longer in the Trash, so it changes nothing.
  const purged = purgeIds(all, only, shown);
  // Records a feature names to go with what is deleted (a board's connectors joined to a deleted item), live or not, worked
  // out here from the records as they are now and the final set, so what was restored while a confirm was up stays. They go
  // only when something else does, only if they are there, and only if they have nothing under them: extras must be
  // childless records the caller has checked, since a child left behind would hang from nothing.
  const known = new Set(all.map((r) => r.id));
  const parents = new Set(all.flatMap((r) => (r.parentId ? [r.parentId] : [])));
  const extra = purged.length === 0 || !alsoPurge ? [] : [...alsoPurge(all, purged)].filter((id) => known.has(id) && !parents.has(id));
  const ids = [...new Set([...purged, ...extra])];
  if (ids.length === 0) {
    if (broughtOut === 0) return null;
    const restore = await restoreStatements(await logTop(file));
    // Tagged with the restore step's id, as any edit's write is (failedGroupId).
    if (restore.groupId !== null) await groupTx(file, restore.groupId, restore.statements);
    return { touched: restored, removed: 0, freed: 0, pictures: [], broughtOut, broughtOutBy };
  }
  // Read before the restore step is written: it only takes pictures that stay out of the Trash, so what goes, and what
  // History alone still holds, reads the same either way.
  const unreachable = await onlyInHistoryUnder(file, all, ids);
  const pictures = await unusedPictures(file, [...ids, ...unreachable]);
  const at = await stepTime(file, now);
  const groupId = crypto.randomUUID();
  const gone = JSON.stringify([...ids, ...unreachable]);
  const logged = await logTop(file);
  // The purge's rows follow the restore step's, which come first in the transaction.
  const top = { op: logged.op + restoreOps.length, grp: logged.grp + (restoreOps.length > 0 ? 1 : 0) };
  const firstSeq = top.op + 1;
  // Tagged with the purge's id: the restore step lands with it or not at all, so one lookup answers for both.
  await groupTx(file, groupId, [
    ...(await restoreStatements(logged)).statements,
    { sql: 'UPDATE ops SET before = NULL, after = NULL WHERE record_id IN (SELECT value FROM json_each(?))', params: [gone] },
    { sql: 'DELETE FROM records WHERE id IN (SELECT value FROM json_each(?))', params: [gone] },
    // A frame's Seen goes with it (schema 7); nothing else reads those rows.
    forgetSeenStatement(gone),
    // The address searches (3.4) hold addresses, which are private, and the hospital searches (4.5) are around a
    // location's place: once a location goes for good, the cache of both goes too (it can't say whose each was; it's
    // only a cache, asked again when pressed).
    ...(ids.some((id) => all.find((r) => r.id === id)?.type === 'location') ? [{ sql: "DELETE FROM lookups WHERE kind IN ('address_search', 'hospital_search')" }] : []),
    {
      sql: `INSERT INTO op_groups (id, seq, kind, target_group_id, restore_to, stack_below, undo_top, redo_top, author,
        timestamp, created_at, updated_at) VALUES (?, ?, 'empty_trash', NULL, NULL, NULL, NULL, NULL, ?, ?, ?, ?)`,
      params: [groupId, top.grp + 1, author, at, at, at],
    },
    ...ids.map((id, i) => ({
      sql: `INSERT INTO ops (id, seq, group_id, record_id, kind, before, after, author, timestamp, created_at,
        updated_at) VALUES (?, ?, ?, ?, 'purge', NULL, NULL, ?, ?, ?, ?)`,
      params: [crypto.randomUUID(), firstSeq + i, groupId, id, author, at, at, at],
    })),
    ...deletePictures(pictures),
  ]);
  return {
    touched: new Map([...restored, ...ids.map((id) => [id, null] as const)]),
    removed: ids.length,
    freed: pictures.reduce((sum, p) => sum + p.bytes, 0),
    pictures: pictures.map((p) => p.sha256),
    broughtOut,
    broughtOutBy,
  };
}

/**
 * Pictures only History still uses (1.21): no record in the project, live or in the Trash, shows them, but an older
 * step does (a picture added and undone, say). Clean up old pictures deletes them for good; those steps then show
 * "picture removed". A picture a named version's point shows isn't one of them (1.23): it stays until the version is
 * deleted (CLAUDE.md: Going back in time), so Clean up never takes a picture Open version would show. Nor is a kept
 * script's text (7.7): one any step names as a script's stays while the log names it. Nor anything stored that isn't a
 * picture by its own stored type (a PDF, a file kept byte for byte): this action deletes pictures only.
 *
 * Settings → Storage reads this after every edit, and on the desktop each query holds the file, so its cost must not
 * grow with versions times the log. It narrows in steps: the pictures no record shows (usually none, and then it's
 * done), the versions' points, the media records the log names with one of those pictures (mediaInLog), and for each
 * point and each such record the first op after the point, through the ops_by_record (record_id, seq) index.
 *
 * `fresh` reads the whole log again rather than trusting what an earlier call took in: for Clean up itself, which
 * deletes what this finds.
 */
export async function historyOnlyPictures(file: ProjectFile, options: { fresh?: boolean } = {}): Promise<StoredPicture[]> {
  // Pictures only (Kevin, Dec 13): what a row is, is its own stored type, never a record's word. Every picture the app
  // stores is redrawn as a JPEG or a PNG (store.ts, StoredFile); a PDF (an attachment, an issued sheet), a kept script's
  // text and a file kept byte for byte are stored under their own types, so their bytes stay while History names them,
  // and an orphan row of any of those stays too. Empty Trash frees them when it deletes their record; one whose record
  // was undone stays (docs/SBD_FORMAT.md, Clean up old pictures).
  let loose = (
    await file.query(
      `SELECT f.sha256, ${PICTURE_SIZE} AS size FROM media_files f
        WHERE f.mime IN ('image/jpeg', 'image/png') AND f.sha256 NOT IN (
          SELECT json_extract(props, '$.file') AS sha FROM records WHERE type = 'media' AND sha IS NOT NULL
        )`,
    )
  ).map((row): StoredPicture => ({ sha256: String(row.sha256), bytes: Number(row.size) }));
  if (loose.length === 0) return [];
  // Only a media record some op's `before` shows with a loose picture can keep one, through undo or a version.
  const { naming, scripts, files } = await mediaInLog(file, options.fresh ?? false);
  // A kept script's text (7.7) is never History's alone to lose: any text a script record names, in any step, stays
  // as long as the log names it (docs/SBD_FORMAT.md "The kept script"). Only Empty Trash, purging the record, frees it.
  if (scripts.size > 0) loose = loose.filter((p) => !scripts.has(p.sha256));
  // Nor a `file`'s bytes stored byte for byte that History names (D.7 review, L8): they stay as a script's do. A `file`
  // that is a picture redrawn is stored as one (a JPEG or PNG row) and goes as a picture does. The type test above
  // already keeps both, so these two tests change nothing now. A PDF's bytes stay by that test alone (purge.test.ts).
  if (files.size > 0) {
    const kept = new Set<string>();
    for (const p of loose.filter((x) => files.has(x.sha256))) {
      const [row] = await file.query('SELECT mime FROM media_files WHERE sha256 = ?', [p.sha256]);
      if (row && row.mime !== 'image/jpeg' && row.mime !== 'image/png') kept.add(p.sha256);
    }
    loose = loose.filter((p) => !kept.has(p.sha256));
  }
  if (loose.length === 0) return [];
  const media = [...new Set(loose.flatMap((p) => [...(naming.get(p.sha256) ?? [])]))];
  if (media.length === 0) return loose;
  // What one ⌘Z can still bring back stays (1.21): the pictures any step on the undo stack had before it ran (a frame
  // a History restore took away, say). Only the redo stack's are History's alone.
  const undoable = await file.query(
    `WITH RECURSIVE undoable(id) AS (
        SELECT undo_top FROM op_groups WHERE seq = (SELECT max(seq) FROM op_groups) AND undo_top IS NOT NULL
        UNION SELECT g.stack_below FROM op_groups g JOIN undoable u ON g.id = u.id WHERE g.stack_below IS NOT NULL
      )
      SELECT DISTINCT json_extract(o.before, '$.props.file') AS sha FROM json_each(?) m
        JOIN ops o ON o.record_id = m.value WHERE o.group_id IN (SELECT id FROM undoable)`,
    [JSON.stringify(media)],
  );
  const kept = new Set(undoable.map((row) => row.sha).filter((sha) => sha !== null && sha !== undefined).map(String));
  // Each version's point as restoreTo finds it: the last op of its group or any group before it. Ops and groups are
  // numbered together, each write appending both (commit, emptyTrash, the v2 backfill), so that's the last op of the
  // nearest group at or before it that has any: found by walking back from the group, not by reading every op before.
  const points = (
    await file.query(
      `SELECT DISTINCT coalesce((
          SELECT max(o.seq) FROM ops o WHERE o.group_id = (
            SELECT e.id FROM op_groups e WHERE e.seq <= g.seq AND EXISTS (SELECT 1 FROM ops x WHERE x.group_id = e.id)
              ORDER BY e.seq DESC LIMIT 1)
        ), 0) AS last
        FROM versions v JOIN op_groups g ON g.id = v.op_group_id`,
    )
  ).map((row) => Number(row.last));
  if (points.length === 0) return loose.filter((p) => !kept.has(p.sha256));
  // A record touched after a point was, at the point, the `before` of its first op after it; one untouched since is as
  // it is now, and so already counted above.
  const shown = await file.query(
    `SELECT DISTINCT json_extract(
        (SELECT o.before FROM ops o WHERE o.record_id = m.value AND o.seq > p.value ORDER BY o.seq LIMIT 1), '$.props.file'
      ) AS sha
      FROM json_each(?) p, json_each(?) m`,
    [JSON.stringify(points), JSON.stringify(media)],
  );
  for (const row of shown) if (row.sha !== null && row.sha !== undefined) kept.add(String(row.sha));
  return loose.filter((p) => !kept.has(p.sha256));
}

/**
 * Per open file, read up to op `through`: the media records each picture appears in as some op's `before`, and the
 * texts a kept script (7.7) has in any op's `before` or `after`.
 */
const mediaRead = new WeakMap<ProjectFile, { through: number; naming: Map<string, Set<string>>; scripts: Set<string>; files: Set<string> }>();

/**
 * Which media records the log shows with which picture, and which hashes are a kept script's text. The log has no index
 * by record type, so finding them reads every op; that's done once per open file, and each later call reads only the
 * ops written since. Ops are only ever appended, each above the last; Empty Trash empties old ones, which leaves a name
 * here whose op now shows nothing (a script's text so named is gone from the file with its record, so it's never
 * among the pictures this is asked about).
 */
async function mediaInLog(file: ProjectFile, fresh: boolean): Promise<{ naming: Map<string, Set<string>>; scripts: Set<string>; files: Set<string> }> {
  const known = fresh ? undefined : mediaRead.get(file);
  // One statement, so the newest seq and the ops read up to it are the same moment of the log.
  const rows = await file.query(
    `WITH top(seq) AS (SELECT coalesce(max(seq), 0) FROM ops)
      SELECT top.seq AS through, o.record_id,
          CASE WHEN json_extract(o.before, '$.type') = 'media' THEN json_extract(o.before, '$.props.file') END AS sha,
          CASE WHEN json_extract(o.before, '$.props.kind') = 'script' AND json_extract(o.before, '$.type') = 'media'
            THEN json_extract(o.before, '$.props.file') END AS script_before,
          CASE WHEN json_extract(o.after, '$.props.kind') = 'script' AND json_extract(o.after, '$.type') = 'media'
            THEN json_extract(o.after, '$.props.file') END AS script_after,
          CASE WHEN json_extract(o.before, '$.props.kind') = 'file' AND json_extract(o.before, '$.type') = 'media'
            THEN json_extract(o.before, '$.props.file') END AS file_before,
          CASE WHEN json_extract(o.after, '$.props.kind') = 'file' AND json_extract(o.after, '$.type') = 'media'
            THEN json_extract(o.after, '$.props.file') END AS file_after
        FROM top LEFT JOIN ops o ON o.seq > ? AND o.seq <= top.seq
          -- instr first: a plain text search skips the sketch and other writes that make up most of a log before the
          -- slower JSON read, which alone decides. A media record's JSON always holds the word; nothing escapes letters.
          -- A script's after is read too (7.7): the text an import made, then undone, is named there and in no before.
          AND ((instr(o.before, 'media') > 0 AND json_extract(o.before, '$.type') = 'media')
            OR ((instr(o.after, 'script') > 0 OR instr(o.after, 'file') > 0)
              AND json_extract(o.after, '$.type') = 'media'))`,
    [known?.through ?? 0],
  );
  const naming = known?.naming ?? new Map<string, Set<string>>();
  const scripts = known?.scripts ?? new Set<string>();
  const files = known?.files ?? new Set<string>();
  let through = known?.through ?? 0;
  for (const row of rows) {
    through = Math.max(through, Number(row.through));
    for (const sha of [row.script_before, row.script_after]) if (typeof sha === 'string') scripts.add(sha);
    for (const sha of [row.file_before, row.file_after]) if (typeof sha === 'string') files.add(sha);
    if (typeof row.sha !== 'string' || row.record_id === null || row.record_id === undefined) continue;
    const ids = naming.get(row.sha) ?? new Set<string>();
    ids.add(String(row.record_id));
    naming.set(row.sha, ids);
  }
  const now = mediaRead.get(file);
  // Calls can overlap; what each took in is true of the log, so it's all kept, as far as the furthest read went.
  if (now && now.naming !== naming) for (const [sha, ids] of now.naming) naming.set(sha, new Set([...(naming.get(sha) ?? []), ...ids]));
  if (now && now.scripts !== scripts) for (const sha of now.scripts) scripts.add(sha);
  if (now && now.files !== files) for (const sha of now.files) files.add(sha);
  mediaRead.set(file, { through: Math.max(through, now?.through ?? 0), naming, scripts, files });
  return { naming, scripts, files };
}

/**
 * Clean up old pictures: deletes the stored pictures only History uses, in one transaction. The log is unchanged.
 * With `only`, just those of them the person confirmed.
 */
export async function cleanUpPictures(
  file: ProjectFile,
  only?: ReadonlySet<string>,
): Promise<{ removed: number; freed: number; pictures: string[] }> {
  const pictures = (await historyOnlyPictures(file, { fresh: true })).filter((p) => !only || only.has(p.sha256));
  if (pictures.length > 0) await file.tx(deletePictures(pictures));
  return { removed: pictures.length, freed: pictures.reduce((sum, p) => sum + p.bytes, 0), pictures: pictures.map((p) => p.sha256) };
}

export async function history(file: ProjectFile): Promise<{ canUndo: boolean; canRedo: boolean }> {
  const { undoTop, redoTop } = await tops(file);
  return { canUndo: undoTop !== null, canRedo: redoTop !== null };
}

/**
 * When the newest op in the log was written (ISO), or null for a log with none: the status bar's "Saved" time (6.5.4)
 * before any change this session. One lookup on the log's unique `seq`, read once when a project opens.
 */
export async function lastOpTime(file: ProjectFile): Promise<string | null> {
  const [row] = await file.query('SELECT timestamp FROM ops WHERE seq = (SELECT max(seq) FROM ops)');
  return row?.timestamp === undefined || row.timestamp === null ? null : String(row.timestamp);
}

/** One write in the log, as the History tile reads it. */
export interface LoggedOp {
  /** The op's own id: what keeps a row of History the same row when newer steps arrive above it. */
  id: string;
  /** Its place in the log. */
  seq: number;
  groupId: string;
  /** The group's kind: an undo's ops keep the kind they reverse, so this is what tells an undone add from an add. */
  groupKind: GroupKind;
  recordId: string;
  kind: OpKind;
  before: SbdRecord | null;
  after: SbdRecord | null;
  author: string;
  timestamp: string;
}

const loggedOp = (row: Row): LoggedOp => ({
  id: String(row.id),
  seq: Number(row.seq),
  groupId: String(row.group_id),
  groupKind: String(row.group_kind) as GroupKind,
  recordId: String(row.record_id),
  kind: String(row.kind) as OpKind,
  before: fromSnapshot(row.before),
  after: fromSnapshot(row.after),
  author: String(row.author),
  timestamp: String(row.timestamp),
});

const LOGGED_COLUMNS = 'o.id, o.seq, o.group_id, g.kind AS group_kind, o.record_id, o.kind, o.before, o.after, o.author, o.timestamp';

/** The ops of some groups, in log order, for the History tile's page of steps. */
export async function opsOfGroups(file: ProjectFile, groupIds: readonly string[]): Promise<LoggedOp[]> {
  if (groupIds.length === 0) return [];
  const rows = await file.query(
    `SELECT ${LOGGED_COLUMNS} FROM ops o
      JOIN op_groups g ON g.id = o.group_id WHERE o.group_id IN (SELECT value FROM json_each(?)) ORDER BY o.seq`,
    [JSON.stringify(groupIds)],
  );
  return rows.map(loggedOp);
}

/**
 * Each record's first write in the log, one per record (ops_by_record): what it was before the log first touched it (its
 * `before`, null for one the log made) and what that write made of it. A department's copy reads who owned a record when
 * the copy was made from it (D.4c, src/core/model/copyChanges.ts). Empty Trash leaves a purged record's writes with
 * neither, as it leaves them everywhere.
 */
export async function firstOps(file: ProjectFile): Promise<LoggedOp[]> {
  const rows = await file.query(
    `SELECT ${LOGGED_COLUMNS} FROM ops o JOIN op_groups g ON g.id = o.group_id
      WHERE o.seq = (SELECT min(x.seq) FROM ops x WHERE x.record_id = o.record_id) ORDER BY o.seq`,
  );
  return rows.map(loggedOp);
}

/**
 * Each record's first write after the op group at `groupSeq` (D.6b: the copy's latest update taken), one per record: who
 * owned it when the copy took that update. With 0, every record's first write (firstOps).
 */
export async function firstOpsAfter(file: ProjectFile, groupSeq: number): Promise<LoggedOp[]> {
  if (groupSeq <= 0) return firstOps(file);
  const rows = await file.query(
    `SELECT ${LOGGED_COLUMNS} FROM ops o JOIN op_groups g ON g.id = o.group_id
      WHERE o.seq = (SELECT min(x.seq) FROM ops x JOIN op_groups y ON y.id = x.group_id WHERE x.record_id = o.record_id AND y.seq > ?) ORDER BY o.seq`,
    [groupSeq],
  );
  return rows.map(loggedOp);
}

/** Every write to one record, oldest first (ops_by_record): an item's own history. */
export function opsOfRecord(file: ProjectFile, recordId: string): Promise<LoggedOp[]> {
  return opsOfRecords(file, [recordId]);
}

/**
 * Every write to some records, oldest first: a frame's history with its sketch and picture. With `before`, only the
 * writes before that seq: History asks what records were like at its steps, never what came after the newest of them.
 */
export async function opsOfRecords(file: ProjectFile, recordIds: readonly string[], before?: number): Promise<LoggedOp[]> {
  if (recordIds.length === 0) return [];
  const ids = JSON.stringify(recordIds);
  const rows = await file.query(
    `SELECT ${LOGGED_COLUMNS} FROM ops o
      JOIN op_groups g ON g.id = o.group_id WHERE o.record_id IN (SELECT value FROM json_each(?))${before === undefined ? '' : ' AND o.seq < ?'} ORDER BY o.seq`,
    before === undefined ? [ids] : [ids, before],
  );
  return rows.map(loggedOp);
}

/**
 * Every record the log ever put under `parentId` (a frame's strokes and picture), from both sides of its writes: a
 * sketch that was undone, or taken away by Restore to here, has no record any more, but its steps are still the
 * frame's. Not those Empty Trash deleted for good, whose writes no longer say where they were.
 */
export async function childrenInLog(file: ProjectFile, parentId: string): Promise<string[]> {
  const rows = await file.query(
    `SELECT DISTINCT record_id FROM ops WHERE record_id <> ?
      AND (json_extract(before, '$.parent_id') = ? OR json_extract(after, '$.parent_id') = ?)`,
    [parentId, parentId, parentId],
  );
  return rows.map((row) => String(row.record_id));
}

/** The newest op's seq, 0 for an empty log: where a later read of one item's new writes starts (opsSince). */
export async function lastOpSeq(file: ProjectFile): Promise<number> {
  const rows = await file.query('SELECT coalesce(max(seq), 0) AS seq FROM ops');
  return Number(rows[0]?.seq ?? 0);
}

/**
 * The writes after `seq` to some records, or to what they put under `parentId`, oldest first: an item's new history
 * since it was last read. Only the ops after `seq` are looked at (seq is indexed), so it costs what the new steps
 * wrote, not the whole log, as childrenInLog does.
 */
export async function opsSince(file: ProjectFile, seq: number, recordIds: readonly string[], parentId: string | null): Promise<LoggedOp[]> {
  const rows = await file.query(
    `SELECT ${LOGGED_COLUMNS} FROM ops o
      JOIN op_groups g ON g.id = o.group_id WHERE o.seq > ?
      AND (o.record_id IN (SELECT value FROM json_each(?))
        OR json_extract(o.before, '$.parent_id') = ? OR json_extract(o.after, '$.parent_id') = ?)
      ORDER BY o.seq`,
    [seq, JSON.stringify(recordIds), parentId, parentId],
  );
  return rows.map(loggedOp);
}

/** The records a shoot day's history has found in the log so far (dayOpsSince), and when its frames were on it. */
export interface DayRecords {
  /** What the log puts under the day: its call sheets, and what's under them (an issued PDF): every write to each is the day's. */
  under: string[];
  /** Every record whose `shoot_day_id` is or was the day, in some write's before or after: its frames, then and now. */
  frames: string[];
  /** What the log puts under one of those frames (a stroke, a picture) with a write made while the frame was on the day. */
  kids: string[];
  /**
   * Each frame's arrivals on the day (`on`) and leavings, by the seq of the write that made them, oldest first: a frame
   * is on the day from an arrival to the next leaving, so a stretch is known only from a write that proves its start.
   */
  turns: { frameId: string; seq: number; on: boolean }[];
}

export const NO_DAY_RECORDS: DayRecords = { under: [], frames: [], kids: [], turns: [] };

/**
 * The writes after `seq`, up to `through`, that are a shoot day's (its own history, Kevin, Nov 18 and 21): what happened
 * to the day, never a frame's life before it arrived or after it left. A write is the day's when it writes:
 * 1. the day itself;
 * 2. one of its call sheets or what's under one (`under`): found where a write's before or after puts it under the day
 *    or under one of them, then every write to it, from the log's start, as before;
 * 3. a frame onto the day or off it (the day is its `shoot_day_id` on one side of the write only), and
 * 4. a frame while it's on the day (the day on both sides): together, every write with the day on either side;
 * 5. a frame's stroke or picture (a record whose parent is the frame) while the frame is on the day: from a write that
 *    brought it there to the next that took it off (`turns`), each stretch apart, none of the time between.
 * Read as the log still says: a write Empty Trash emptied no longer says where it was, so it proves nothing, and a
 * stroke written where no arrival before it is known (before the day existed, or its frame's writes emptied) is left
 * out. Capped at `through`, so a write landing during the read is the next read's, and every read sees each frame's
 * turns up to the same op as the writes it judges by them.
 *
 * The first pass puts a plain text search first (instr, as mediaInLog does): a write can only be the day's, under it,
 * carry its `shoot_day_id` or sit under one of its frames if its JSON holds that id, so the sketch writes that make up
 * most of a long log are passed over before any JSON is read. With `seq` 0 it looks through every op for the day's id
 * alone; later only the ops after `seq` (seq is indexed), for the day's id, its call sheets' and its frames'. A frame
 * new to the day has its strokes and picture read from its first write with the day, never before: only the parent_id
 * of each write is read there (instr costs a read of the text per id asked, so with 30 frames it took ten times as long
 * as the JSON read: 768 against 74 ms on 20,000 sketch writes). A call sheet new to the day is read from the log's
 * start, by its id and what the log puts under it, as a fresh read would, with the same text search first over the
 * call sheets' ids (a day has one or two), so it reads no JSON a write without one of them would cost.
 */
export async function dayOpsSince(
  file: ProjectFile,
  seq: number,
  through: number,
  dayId: string,
  known: DayRecords,
): Promise<DayRecords & { ops: LoggedOp[] }> {
  const found = new Map<string, LoggedOp>();
  const take = (rows: readonly Row[]): LoggedOp[] => {
    const ops = rows.map(loggedOp);
    for (const op of ops) found.set(op.id, op);
    return ops;
  };
  const under = new Set(known.under);
  const frames = new Set(known.frames);
  const kids = new Set(known.kids);
  const sides = (op: LoggedOp) => [op.before, op.after];
  const carriesDay = (op: LoggedOp) => sides(op).some((r) => r?.props.shoot_day_id === dayId);
  const parentIn = (op: LoggedOp, set: ReadonlySet<string>) => sides(op).some((r) => typeof r?.parentId === 'string' && set.has(r.parentId));
  // Call sheets, and what's under them, new to the day in these writes.
  const newUnder = (ops: readonly LoggedOp[]): string[] => {
    const fresh = new Set<string>();
    const parents = new Set([dayId, ...under]);
    for (const op of ops) {
      const id = op.recordId;
      if (id === dayId || under.has(id) || frames.has(id) || carriesDay(op)) continue;
      if (parentIn(op, parents)) fresh.add(id);
    }
    return [...fresh];
  };
  const asked = JSON.stringify([dayId, ...under, ...frames]);
  const first = take(
    await file.query(
      `SELECT ${LOGGED_COLUMNS} FROM ops o
        JOIN op_groups g ON g.id = o.group_id WHERE o.seq > ? AND o.seq <= ?
        AND (o.record_id IN (SELECT value FROM json_each(?))
          OR (EXISTS (SELECT 1 FROM json_each(?) k WHERE instr(o.before, k.value) > 0 OR instr(o.after, k.value) > 0)
            AND (json_extract(o.before, '$.parent_id') IN (SELECT value FROM json_each(?))
              OR json_extract(o.after, '$.parent_id') IN (SELECT value FROM json_each(?))
              OR json_extract(o.before, '$.props.shoot_day_id') = ? OR json_extract(o.after, '$.props.shoot_day_id') = ?)))
        ORDER BY o.seq`,
      [seq, through, JSON.stringify([dayId, ...under]), asked, asked, asked, dayId, dayId],
    ),
  );
  // A call sheet new to the day: every write to it and to what the log puts under it, from the log's start. The same
  // text search goes first, over the call sheets' ids (a day has one or two), so no JSON is read for a write that
  // can't name one.
  let fresh = newUnder(first);
  while (fresh.length > 0) {
    for (const id of fresh) under.add(id);
    const ids = JSON.stringify(fresh);
    const rows = take(
      await file.query(
        `SELECT ${LOGGED_COLUMNS} FROM ops o
          JOIN op_groups g ON g.id = o.group_id WHERE o.seq <= ?
          AND (o.record_id IN (SELECT value FROM json_each(?))
            OR (EXISTS (SELECT 1 FROM json_each(?) k WHERE instr(o.before, k.value) > 0 OR instr(o.after, k.value) > 0)
              AND (json_extract(o.before, '$.parent_id') IN (SELECT value FROM json_each(?))
                OR json_extract(o.after, '$.parent_id') IN (SELECT value FROM json_each(?)))))
          ORDER BY o.seq`,
        [through, ids, ids, ids, ids],
      ),
    );
    fresh = newUnder(rows);
  }
  // Each frame's turns: the known ones, then these writes' in order. A write with the day on one side only is an arrival
  // or a leaving; one with it on both changes nothing.
  const turns = new Map<string, { seq: number; on: boolean }[]>();
  const turnsOf = (frameId: string) => {
    let list = turns.get(frameId);
    if (!list) turns.set(frameId, (list = []));
    return list;
  };
  for (const turn of known.turns) turnsOf(turn.frameId).push({ seq: turn.seq, on: turn.on });
  const onAt = (frameId: string, at: number): boolean => {
    let on = false;
    for (const turn of turns.get(frameId) ?? []) {
      if (turn.seq >= at) break;
      on = turn.on;
    }
    return on;
  };
  const firstSeen = new Map<string, number>();
  for (const op of [...found.values()].sort((a, b) => a.seq - b.seq)) {
    if (!carriesDay(op)) continue;
    if (!frames.has(op.recordId) && !firstSeen.has(op.recordId)) firstSeen.set(op.recordId, op.seq);
    frames.add(op.recordId);
    const on = op.after?.props.shoot_day_id === dayId;
    const list = turnsOf(op.recordId);
    if ((list.at(-1)?.on ?? false) !== on) list.push({ seq: op.seq, on });
  }
  // A frame new to the day: its strokes and picture from its first write with the day on, never before.
  if (firstSeen.size > 0) {
    const ids = JSON.stringify([...firstSeen.keys()]);
    const from = Math.max(seq, [...firstSeen.values()].reduce((min, at) => Math.min(min, at), Number.MAX_SAFE_INTEGER) - 1);
    take(
      await file.query(
        `SELECT ${LOGGED_COLUMNS} FROM ops o
          JOIN op_groups g ON g.id = o.group_id WHERE o.seq > ? AND o.seq <= ?
          AND (json_extract(o.before, '$.parent_id') IN (SELECT value FROM json_each(?))
            OR json_extract(o.after, '$.parent_id') IN (SELECT value FROM json_each(?)))
          ORDER BY o.seq`,
        [from, through, ids, ids],
      ),
    );
  }
  const ops = [...found.values()]
    .sort((a, b) => a.seq - b.seq)
    .filter((op) => {
      const id = op.recordId;
      if (id === dayId || under.has(id) || carriesDay(op)) return true;
      if (frames.has(id)) return false;
      const kid = sides(op).some((r) => typeof r?.parentId === 'string' && frames.has(r.parentId) && onAt(r.parentId, op.seq));
      if (kid) kids.add(id);
      return kid;
    });
  return {
    ops,
    under: [...under],
    frames: [...frames],
    kids: [...kids],
    turns: [...turns].flatMap(([frameId, list]) => list.map((turn) => ({ frameId, ...turn }))).sort((a, b) => a.seq - b.seq),
  };
}

/** Whether Empty Trash ran after `seq`: it empties older writes, so what was read before may no longer be provable. */
export async function purgedSince(file: ProjectFile, seq: number): Promise<boolean> {
  const rows = await file.query("SELECT 1 AS hit FROM ops WHERE seq > ? AND kind = 'purge' LIMIT 1", [seq]);
  return rows.length > 0;
}

/**
 * Each record as its last write before `seq` left it, in the order asked; null where there's none (or Empty Trash
 * took its data). For naming a record a step touched without writing it, as it was then: a sketch's frame.
 */
export async function recordsBefore(file: ProjectFile, asks: readonly { id: string; seq: number }[]): Promise<(SbdRecord | null)[]> {
  if (asks.length === 0) return [];
  const rows = await file.query(
    `SELECT j.key AS i, (SELECT o.after FROM ops o WHERE o.record_id = json_extract(j.value, '$.id')
        AND o.seq < json_extract(j.value, '$.seq') ORDER BY o.seq DESC LIMIT 1) AS after
      FROM json_each(?) j ORDER BY j.key`,
    [JSON.stringify(asks)],
  );
  return rows.map((row) => fromSnapshot(row.after));
}

/**
 * A record Empty Trash deleted for good, as the log still shows it. Its writes keep their place and kind but not what
 * they wrote (1.21), so where it was is gone with it: only when it lived is known. `first` and `last` are its first and
 * last ops' seqs; `made` says whether its first op made it (a create in an edit or a redo, not an undo of a delete).
 */
export interface GoneRecord {
  id: string;
  first: number;
  last: number;
  made: boolean;
}

/**
 * The records under each asked parent as their last write before `seq` left them, by ask: where a step put a frame
 * ("after 3C"), named by the neighbours it had then. Read, never written. The ones there now (records_by_parent) and
 * the ones a later write took out of it, so a frame moved away since still counts.
 *
 * History asks this after every edit, once per move on its page, so the log after the oldest ask is read once for all
 * of them (by seq, each op's parent read once), not once per ask: that was the moves on the page times the ops after
 * them. A bound that doesn't grow with the log would need an index on the ops' parent, a schema change.
 *
 * `gone`: the records deleted for good that the log shows from the oldest ask on (their writes emptied, Empty Trash's
 * purge among them), read in the same pass, so History can tell a place it no longer fully knows (GoneRecord).
 */
export async function placesBefore(
  file: ProjectFile,
  asks: readonly { parentId: string; seq: number }[],
): Promise<{ children: SbdRecord[][]; gone: GoneRecord[] }> {
  if (asks.length === 0) return { children: [], gone: [] };
  const from = asks.reduce((min, ask) => Math.min(min, ask.seq), Number.MAX_SAFE_INTEGER);
  const parents = JSON.stringify([...new Set(asks.map((ask) => ask.parentId))]);
  const [now, later] = await Promise.all([
    file.query('SELECT id, parent_id FROM records WHERE parent_id IN (SELECT value FROM json_each(?))', [parents]),
    // Per record and parent, its newest write from `from` on that had it under an asked parent; and the records whose
    // writes were emptied, with no parent (a NULL `parent`).
    file.query(
      `SELECT record_id, parent, max(seq) AS last FROM (
          SELECT o.record_id, o.seq, json_extract(o.before, '$.parent_id') AS parent, o.before IS NULL AND o.after IS NULL AS emptied
            FROM ops o WHERE o.seq >= ?
        ) WHERE emptied OR parent IN (SELECT value FROM json_each(?)) GROUP BY record_id, parent`,
      [from, parents],
    ),
  ]);
  const underNow = new Map<string, string[]>();
  for (const row of now) {
    const parent = String(row.parent_id);
    underNow.set(parent, [...(underNow.get(parent) ?? []), String(row.id)]);
  }
  const leftLater = new Map<string, { id: string; last: number }[]>();
  const goneIds: string[] = [];
  for (const row of later) {
    if (row.parent === null || row.parent === undefined) {
      goneIds.push(String(row.record_id));
      continue;
    }
    const parent = String(row.parent);
    leftLater.set(parent, [...(leftLater.get(parent) ?? []), { id: String(row.record_id), last: Number(row.last) }]);
  }
  // Each ask's records, then each one's last write before the ask's seq, through ops_by_record.
  const pairs: { i: number; id: string; seq: number }[] = [];
  asks.forEach((ask, i) => {
    const ids = new Set(underNow.get(ask.parentId) ?? []);
    for (const moved of leftLater.get(ask.parentId) ?? []) if (moved.last >= ask.seq) ids.add(moved.id);
    for (const id of ids) pairs.push({ i, id, seq: ask.seq });
  });
  const [rows, goneRows] = await Promise.all([
    pairs.length === 0
      ? Promise.resolve([])
      : file.query(
          `SELECT j.key AS k, (SELECT o.after FROM ops o WHERE o.record_id = json_extract(j.value, '$.id')
              AND o.seq < json_extract(j.value, '$.seq') ORDER BY o.seq DESC LIMIT 1) AS after
            FROM json_each(?) j ORDER BY j.key`,
          [JSON.stringify(pairs)],
        ),
    goneIds.length === 0
      ? Promise.resolve([])
      : file.query(
          `SELECT m.id, m.first, m.last, o.kind, g.kind AS group_kind FROM (
              SELECT o.record_id AS id, min(o.seq) AS first, max(o.seq) AS last FROM ops o
                WHERE o.record_id IN (SELECT value FROM json_each(?)) GROUP BY o.record_id
            ) m JOIN ops o ON o.seq = m.first JOIN op_groups g ON g.id = o.group_id`,
          [JSON.stringify(goneIds)],
        ),
  ]);
  const children: SbdRecord[][] = asks.map(() => []);
  for (const row of rows) {
    const pair = pairs[Number(row.k)];
    const record = fromSnapshot(row.after);
    const ask = pair ? asks[pair.i] : undefined;
    if (pair && record && ask && record.parentId === ask.parentId) children[pair.i]?.push(record);
  }
  const gone = goneRows.map((row): GoneRecord => ({
    id: String(row.id),
    first: Number(row.first),
    last: Number(row.last),
    made: row.kind === 'create' && (EDIT_KINDS.has(String(row.group_kind)) || row.group_kind === 'redo' || row.group_kind === 'bring_back'),
  }));
  return { children, gone };
}

/**
 * The project record as it was at each `seq`: the `before` of its first write from `seq` on, else the row as it is now.
 * The project is never deleted, and its first write may come long after the file was made (ensureProjectRecord writes
 * its row straight into the file), so its state then is what the next write found, not the last write before.
 */
export async function projectAt(file: ProjectFile, seqs: readonly number[]): Promise<(SbdRecord | null)[]> {
  if (seqs.length === 0) return [];
  const [row] = await file.query(`SELECT ${RECORD_COLUMNS} FROM records WHERE type = 'project' AND parent_id IS NULL LIMIT 1`);
  if (!row) return seqs.map(() => null);
  const now = fromRow(row);
  const rows = await file.query(
    `SELECT j.key AS i, w.seq AS seq, w.before FROM json_each(?) j
      LEFT JOIN ops w ON w.seq = (SELECT o.seq FROM ops o WHERE o.record_id = ? AND o.seq >= j.value ORDER BY o.seq LIMIT 1)
      ORDER BY j.key`,
    [JSON.stringify(seqs), now.id],
  );
  // A first write that made it (no before) means it wasn't there yet: not known then.
  return rows.map((r) => (r.seq === null || r.seq === undefined ? now : fromSnapshot(r.before)));
}

/**
 * The records under each asked parent as they were just before `seq`: placesBefore without the records gone since, for a
 * caller asking about one place at a time (placesBefore.test.ts: the same records either way).
 */
export async function childrenBefore(file: ProjectFile, asks: readonly { parentId: string; seq: number }[]): Promise<SbdRecord[][]> {
  return (await placesBefore(file, asks)).children;
}

/**
 * The picture files still stored: a step whose picture isn't among them shows "picture removed" (1.21). Given `of`,
 * only those of them (none asked: no query), so a read of a few steps doesn't list every picture in the file.
 */
export async function storedPictures(file: ProjectFile, of?: readonly string[]): Promise<Set<string>> {
  if (of === undefined) return new Set((await file.query('SELECT sha256 FROM media_files')).map((row) => String(row.sha256)));
  if (of.length === 0) return new Set();
  const rows = await file.query('SELECT sha256 FROM media_files WHERE sha256 IN (SELECT value FROM json_each(?))', [JSON.stringify([...new Set(of)])]);
  return new Set(rows.map((row) => String(row.sha256)));
}

/**
 * The steps ⌘Z and ⌘⇧Z would take now, by group id (null: nothing to undo or redo): what the top bar's Undo and Redo
 * buttons name. Read, never written; the same lookup undo and redo themselves start from.
 */
export async function undoTops(file: ProjectFile): Promise<{ undoTop: string | null; redoTop: string | null }> {
  return tops(file);
}

/** Every op group, oldest first, undos, redos and restores included: what the History panel lists. */
export async function log(file: ProjectFile): Promise<OpGroup[]> {
  return groupRows(file, '');
}

/**
 * Only these op groups, oldest first, as `log` reads them: the top bar's names follow every edit, so they read the few
 * steps they name rather than the whole log.
 */
export async function logOf(file: ProjectFile, ids: readonly string[]): Promise<OpGroup[]> {
  if (ids.length === 0) return [];
  return groupRows(file, 'WHERE g.id IN (SELECT value FROM json_each(?))', [JSON.stringify(ids)]);
}

/**
 * The op group just before each of these places in the log (stepBefore's rule, in SQL), oldest first: the step before a
 * restore, which a bring_back of it names. Each through op_groups' unique `seq`.
 */
export async function logBefore(file: ProjectFile, seqs: readonly number[]): Promise<OpGroup[]> {
  if (seqs.length === 0) return [];
  return groupRows(file, 'WHERE g.seq IN (SELECT (SELECT max(e.seq) FROM op_groups e WHERE e.seq < j.value) FROM json_each(?) j)', [JSON.stringify(seqs)]);
}

async function groupRows(file: ProjectFile, where: string, params: readonly SqlValue[] = []): Promise<OpGroup[]> {
  const rows = await file.query(
    `SELECT g.id, g.seq, g.kind, g.target_group_id, g.restore_to, g.author, g.timestamp,
      (SELECT count(*) FROM ops o WHERE o.group_id = g.id) AS op_count FROM op_groups g ${where} ORDER BY g.seq`,
    params,
  );
  return rows.map((row) => ({
    id: String(row.id),
    seq: Number(row.seq),
    kind: String(row.kind) as GroupKind,
    targetGroupId: text(row.target_group_id),
    restoreTo: text(row.restore_to),
    author: String(row.author),
    timestamp: String(row.timestamp),
    opCount: Number(row.op_count),
  }));
}

/** The copy's latest `update_taken` group (D.6b), or null when it never took an update. */
export async function latestUpdateTaken(file: ProjectFile): Promise<{ id: string; seq: number } | null> {
  const [row] = await file.query('SELECT id, seq FROM op_groups WHERE kind = ? ORDER BY seq DESC LIMIT 1', [UPDATE_TAKEN]);
  return row ? { id: String(row.id), seq: Number(row.seq) } : null;
}

/**
 * The newest op written before the copy's latest update (D.6b), or 0: an old value from a write at or before it can't be
 * put back by hand, as Restore to a point before the update can't be made.
 */
export async function opsBeforeUpdate(file: ProjectFile): Promise<number> {
  const [row] = await file.query(
    `SELECT coalesce(max(o.seq), 0) AS last FROM ops o JOIN op_groups g ON g.id = o.group_id
      WHERE g.seq < (SELECT coalesce(max(seq), 0) FROM op_groups WHERE kind = ?)`,
    [UPDATE_TAKEN],
  );
  return Number(row?.last ?? 0);
}

/** One replayed change (D.6b): its own new group id, the original it is linked to, and the changes it writes. */
export interface ReplayGroup {
  id: string;
  /**
   * The copy's op group the replay is linked to (`target_group_id`, as a redo is): what a send names it by. Null for a
   * fresh step (M3: what D.4c never sent of a change the project already has), sent under its own id.
   */
  original: string | null;
  changes: readonly Change[];
}

/**
 * The statements of taking an update (D.6b), for one transaction: `rewrite` (the records rewritten to the update's,
 * outside the log, and anything else the take writes), then the `update_taken` group (no ops, off both stacks, so ⌘Z never
 * undoes it and the redo stack is cleared), then each replay as an edit of its own on the undo stack, linked to its
 * original. Each group's time comes from stepTime. `records` are the records as the rewrite leaves them: the replays'
 * `before` sides are read from them, so undoing a replay puts the update's value back. Resolves to the statements and the
 * `update_taken` group's id.
 */
export async function takeUpdateStatements(
  file: ProjectFile,
  input: { rewrite: readonly Statement[]; records: ReadonlyMap<string, SbdRecord>; replays: readonly ReplayGroup[]; author: string; now?: () => Date },
): Promise<{ statements: Statement[]; takenId: string }> {
  const now = input.now ?? (() => new Date());
  const top = await logTop(file);
  const takenId = crypto.randomUUID();
  const takenAt = await stepTime(file, now);
  const statements: Statement[] = [
    ...input.rewrite,
    {
      sql: `INSERT INTO op_groups (id, seq, kind, target_group_id, restore_to, stack_below, undo_top, redo_top, author,
        timestamp, created_at, updated_at) VALUES (?, ?, ?, NULL, NULL, NULL, NULL, NULL, ?, ?, ?, ?)`,
      params: [takenId, top.grp + 1, UPDATE_TAKEN, input.author, takenAt, takenAt, takenAt],
    },
  ];
  const state = new Map(input.records);
  let place = { op: top.op, grp: top.grp + 1 };
  let below: string | null = null;
  for (const replay of input.replays) {
    const at = await stepTime(file, now);
    const ops: PendingOp[] = [];
    for (const change of replay.changes) {
      const id = changeId(change);
      const before = id === undefined ? null : (state.get(id) ?? null);
      const after = changed(change, before, at, input.author);
      state.set(after.id, after);
      ops.push({ recordId: after.id, kind: change.kind, before, after });
    }
    const built = groupStatements(place, { kind: 'edit', targetGroupId: replay.original, stackBelow: below, undoTop: null, redoTop: null }, ops, input.author, at, [], replay.id);
    statements.push(...built.statements);
    place = { op: place.op + ops.length, grp: place.grp + 1 };
    below = replay.id;
  }
  return { statements, takenId };
}
