import { startAt, undoneGroups, type LogGroup } from '../model/copyChanges';
import { MAX_COPY_ENTRY_LENGTH } from '../model/copyEntry';
import type { JsonValue, SbdRecord } from '../model/record';
import { same, statusPartOf, STATUS } from '../model/takeUpdate';
import { isLook, MAX_UPDATE_MARKS_LENGTH, readUpdateMarks, UPDATE_MARKS_META_KEY, type UpdateMark } from '../model/updateMarks';
import { latestUpdateTaken, opsOfGroups, UPDATE_TAKEN } from '../ops/ops';
import type { ProjectFile, Statement } from './driver';
import { setMeta } from './migrate';

// What a department's copy knows of its updates (D.6b; docs/SBD_FORMAT.md, "Taking an update: the copy's side"): the
// fields D.6 adds to the `copy` entry, read in their own shape (copyEntry, D.2's one reader, leaves them out, as a version
// before D.6 does), and the marks taking an update leaves in `update_marks`, read live: a mark goes when its replay is
// undone or its field no longer holds the copy's value.

/** The `copy` meta key (as departmentCopy.ts names it), read here without importing the writer. */
const COPY_META_KEY = 'copy';

/** D.6's fields of a `copy` entry: an update's own (`update`, `taken_through`), a copy's that took one (`on_update`, `sent_through`). */
export interface UpdateFields {
  update: number | null;
  takenThrough: string | null;
  onUpdate: number;
  sentThrough: string | null;
}

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const idOrNull = (value: unknown): string | null => (typeof value === 'string' && ID.test(value) ? value : null);

/** D.6's fields from a stored entry's text; each out of shape reads as absent. Never throws. */
export function updateFieldsOf(raw: unknown): UpdateFields {
  let value: unknown = null;
  if (typeof raw === 'string' && raw.length <= MAX_COPY_ENTRY_LENGTH) {
    try {
      value = JSON.parse(raw);
    } catch {
      value = null;
    }
  }
  const entry = typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  return {
    update: isNumber(entry.update) ? entry.update : null,
    takenThrough: idOrNull(entry.taken_through),
    onUpdate: isNumber(entry.on_update) ? entry.on_update : 0,
    sentThrough: idOrNull(entry.sent_through),
  };
}

/** The open file's `copy` entry as stored (at most one character past its bound), or null. */
export async function storedCopyEntry(file: ProjectFile): Promise<string | null> {
  const [row] = await file.query(`SELECT substr(value, 1, ${String(MAX_COPY_ENTRY_LENGTH + 1)}) AS value FROM meta WHERE key = ?`, [COPY_META_KEY]);
  return row && typeof row.value === 'string' ? row.value : null;
}

/** D.6's fields of the open file's `copy` entry. */
export async function updateFields(file: ProjectFile): Promise<UpdateFields> {
  return updateFieldsOf(await storedCopyEntry(file));
}

/** The copy's latest update taken (D.6b): its group and the update's number (`on_update`); null when it took none. */
export async function latestTaken(file: ProjectFile): Promise<{ id: string; update: number | null } | null> {
  const group = await latestUpdateTaken(file);
  if (group === null) return null;
  const { onUpdate } = await updateFields(file);
  return { id: group.id, update: onUpdate > 0 ? onUpdate : null };
}

/**
 * An update not yet taken, opened by itself (D.6b): its entry has `update` and its log no `update_taken` group. Resolves
 * to its number, or null for any other file (a read that fails reads as null: the project opens as it would have).
 */
export async function untakenUpdate(file: ProjectFile): Promise<number | null> {
  try {
    const { update } = await updateFields(file);
    if (update === null) return null;
    const [taken] = await file.query('SELECT 1 AS taken FROM op_groups WHERE kind = ? LIMIT 1', [UPDATE_TAKEN]);
    return taken === undefined ? update : null;
  } catch {
    return null;
  }
}

/** The marks row as stored, read bounded and rebuilt clean. */
export async function storedMarks(file: ProjectFile): Promise<UpdateMark[]> {
  const [row] = await file.query(
    `SELECT CASE WHEN typeof(value) = 'text' THEN substr(value, 1, ${String(MAX_UPDATE_MARKS_LENGTH + 1)}) END AS value FROM meta WHERE key = ?`,
    [UPDATE_MARKS_META_KEY],
  );
  return readUpdateMarks(row?.value);
}

/** The statement that keeps these marks (none: the row goes). */
export function marksStatement(marks: readonly UpdateMark[], now: Date): Statement {
  if (marks.length === 0) return { sql: 'DELETE FROM meta WHERE key = ?', params: [UPDATE_MARKS_META_KEY] };
  return setMeta(UPDATE_MARKS_META_KEY, JSON.stringify(marks), now);
}

/** The log's groups, as the replay reads them. */
export async function logGroups(file: ProjectFile): Promise<LogGroup[]> {
  const rows = await file.query('SELECT id, seq, kind, target_group_id, undo_top, author, timestamp FROM op_groups ORDER BY seq');
  return rows.map((row) => ({
    id: String(row.id),
    seq: Number(row.seq),
    kind: String(row.kind),
    targetGroupId: row.target_group_id === null || row.target_group_id === undefined ? null : String(row.target_group_id),
    author: String(row.author),
    timestamp: String(row.timestamp),
    undoTop: row.undo_top === null || row.undo_top === undefined ? null : String(row.undo_top),
  }));
}

/** What a mark's part reads on a record: a frame's sub-field as `department_status:<department>.<key>`, else the prop. */
export function markPart(mark: Pick<UpdateMark, 'field' | 'part'>): string {
  return mark.field === STATUS && mark.part !== null ? `${STATUS}:${mark.part}` : (mark.field ?? '');
}

/** A part's value on a record as the marks compare it: a tick off where it isn't on, a note empty where it is none. */
export function partOn(record: SbdRecord | null | undefined, part: string): JsonValue | undefined {
  if (!record) return undefined;
  const status = statusPartOf(part);
  if (!status) return Object.hasOwn(record.props, part) ? record.props[part] : undefined;
  const all = record.props[STATUS];
  const entry = typeof all === 'object' && all !== null && !Array.isArray(all) && Object.hasOwn(all, status.department) ? all[status.department] : undefined;
  const value = typeof entry === 'object' && entry !== null && !Array.isArray(entry) && Object.hasOwn(entry, status.key) ? entry[status.key] : undefined;
  if (status.key === 'note') return typeof value === 'string' && value !== '' ? value : undefined;
  return value === false || value === null ? undefined : value;
}

/**
 * The marks and the changes to look at as they stand now (D.6b): a mark whose replay is undone (or from before the latest
 * update taken) is gone, as is one whose field no longer holds the value the replay wrote; a change to look at stays until
 * the person decides it. Resolves to the live ones, and whether any stored one has gone.
 */
export async function liveMarks(file: ProjectFile, records: Readonly<Record<string, SbdRecord>>): Promise<{ marks: UpdateMark[]; stale: boolean }> {
  const stored = await storedMarks(file);
  if (stored.length === 0) return { marks: [], stale: false };
  const groups = await logGroups(file);
  const start = startAt(groups);
  const after = new Set(groups.filter((g) => g.seq > start).map((g) => g.id));
  const undone = new Set(undoneGroups(groups));
  // What each replay group last wrote: its newest redo's ops, when it was redone.
  const redoOf = new Map<string, string>();
  for (const g of groups) if (g.kind === 'redo' && g.targetGroupId !== null) redoOf.set(g.targetGroupId, g.id);
  const markGroups = [...new Set(stored.filter((m) => !isLook(m) && after.has(m.group)).map((m) => redoOf.get(m.group) ?? m.group))];
  const written = new Map<string, SbdRecord | null>();
  for (const op of await opsOfGroups(file, markGroups)) written.set(`${op.groupId}\u0000${op.recordId}`, op.after);
  const holds = (mark: UpdateMark, mine: SbdRecord | null | undefined): boolean => {
    const part = markPart(mark);
    return mine !== undefined && same(partOn(records[mark.record_id], part), partOn(mine, part));
  };
  // A mark whose replay is undone goes back to the replay before it that wrote the part, if any (N6): read only when needed.
  const undoneMarks = stored.filter((m) => !isLook(m) && after.has(m.group) && undone.has(m.group));
  const seqOf = new Map(groups.map((g) => [g.id, g.seq]));
  const earlier =
    undoneMarks.length === 0
      ? []
      : (await opsOfGroups(file, groups.filter((g) => g.seq > start && g.kind === 'edit' && !undone.has(g.id)).map((g) => redoOf.get(g.id) ?? g.id))).map((op) => ({
          ...op,
          // The group the write stands for: the redone one, by its first id.
          group: groups.find((g) => redoOf.get(g.id) === op.groupId)?.id ?? op.groupId,
        }));
  const marks: UpdateMark[] = [];
  for (const mark of stored) {
    if (isLook(mark)) {
      marks.push(mark);
      continue;
    }
    if (!after.has(mark.group)) continue;
    if (!undone.has(mark.group)) {
      if (holds(mark, written.get(`${redoOf.get(mark.group) ?? mark.group}\u0000${mark.record_id}`))) marks.push(mark);
      continue;
    }
    const part = markPart(mark);
    const at = seqOf.get(mark.group) ?? 0;
    const before = earlier
      .filter((op) => op.recordId === mark.record_id && (seqOf.get(op.group) ?? 0) < at && !same(partOn(op.before, part), partOn(op.after, part)))
      .at(-1);
    // Still the copy's value that replay wrote, and still not the director's: the clash stands, against that replay.
    if (before && holds(mark, before.after) && !same(partOn(before.after, part), mark.theirs)) marks.push({ ...mark, group: before.group });
  }
  return { marks, stale: marks.length !== stored.length || marks.some((m, i) => m !== stored[i]) };
}
