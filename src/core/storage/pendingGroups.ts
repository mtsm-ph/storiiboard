import { isCopyId } from '../model/copyEntry';
import { copySendsProp, type CopySwitches } from '../model/departmentCopy';
import { isDepartment, type Department } from '../model/department';
import type { JsonValue, SbdRecord } from '../model/record';
import { DEPARTMENT_ROW_PREFIX, DEPARTMENT_ROWS, rowOwns, scopeField, scopeType, type ScopeRow, type ScopeType } from '../model/suggestionScope';
import { same, STATUS } from '../model/takeUpdate';
import { MAX_CHANGE_FILE_BYTES, MAX_KEY, MAX_TEXT, nestsDeeper } from './changeFile';
import type { ProjectFile, Statement } from './driver';
import { setMeta } from './migrate';
import { MAX_BODY_DEPTH, MAX_CHANGES, MAX_OP_BYTES, MAX_OPS } from './signedChangeFile';

// An update carries the changes the project took in from that copy but hasn't decided (D.6b's additions; docs/
// SBD_FORMAT.md, "An update carries the changes the project hasn't decided"). The project writes them into the update as
// a meta row, `pending_groups`, rebuilt field by field so nothing the copy wasn't sent rides along, within the bounds a
// signed change file has. The copy reads the row as untrusted, bounded and rebuilt clean, and lays on its records only a
// plain field update whose `before` is present and still matches the update; everything else is listed as waiting in the
// project, never written. Never an op on either side.

type Records = Readonly<Record<string, SbdRecord>>;
type JsonObject = { [key: string]: JsonValue };

/** The meta row, in an update and (as read) in the copy. */
export const PENDING_GROUPS_META_KEY = 'pending_groups';
export const PENDING_GROUPS_FORMAT = 1;

const OP_KINDS: ReadonlySet<string> = new Set(['create', 'update', 'trash']);
const MAX_AT = 40;

export interface PendingOp {
  kind: 'create' | 'update' | 'trash';
  target: { id: string; type: string };
  data: JsonObject;
}

export interface PendingGroup {
  /** The copy's own op group (`copy_group`). */
  group: string;
  /** The change's time, as brought in. */
  at: string;
  ops: PendingOp[];
}

/** The row as written: the groups that go, and the copy's own group ids of those that couldn't. */
export interface PendingGroups {
  format: typeof PENDING_GROUPS_FORMAT;
  groups: PendingGroup[];
  left_out: string[];
}

const isObject = (value: unknown): value is JsonObject => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Whether any string or key in `value` is past a change file's bounds. */
function overlong(value: JsonValue): boolean {
  if (typeof value === 'string') return value.length > MAX_TEXT;
  if (Array.isArray(value)) return value.some((inner) => overlong(inner));
  if (isObject(value)) return Object.entries(value).some(([key, inner]) => key.length > MAX_KEY || overlong(inner));
  return false;
}

const bytes = (value: JsonValue): number => new TextEncoder().encode(JSON.stringify(value)).byteLength;

/** The department rows of the copy's departments. */
const rowsOf = (departments: readonly Department[]): ScopeRow[] => departments.flatMap((d) => (DEPARTMENT_ROWS[`${DEPARTMENT_ROW_PREFIX}${d}`] ? [DEPARTMENT_ROWS[`${DEPARTMENT_ROW_PREFIX}${d}`] as ScopeRow] : []));

/**
 * The props of a change's values that may ride: those the department's row lets it change on that type, and (on the
 * project's side) that D.1's table sends with that record to this copy. A frame's `department_status` keeps only the
 * copy's own departments' entries.
 */
function keptProps(values: JsonValue | undefined, entry: ScopeType, type: string, departments: readonly Department[], switches: CopySwitches | null): JsonObject | null {
  if (!isObject(values)) return null;
  const out: JsonObject = {};
  for (const [key, value] of Object.entries(values)) {
    if (scopeField(entry, key) === null) continue;
    if (switches !== null && !copySendsProp(type, key, switches)) continue;
    if (key === STATUS) {
      if (!isObject(value)) continue;
      const own: JsonObject = {};
      for (const [department, part] of Object.entries(value)) if (isDepartment(department) && departments.includes(department)) own[department] = part;
      if (Object.keys(own).length > 0) out[key] = own;
      continue;
    }
    out[key] = value;
  }
  return out;
}

/** Whether the record, as the update holds it, is the row's department's own (a type whose own records the row names). */
function heldAsOwn(row: ScopeRow, entry: ScopeType, update: Records, record: SbdRecord | undefined): boolean {
  if (record === undefined || record.trashedAt !== null) return false;
  return rowOwns(row, entry, update, { id: record.id, parentId: record.parentId, props: record.props });
}

/**
 * One op rebuilt for one department's row, field by field: kind, target, and only the data that may ride. Null when
 * it can't go: a kind the copy never sends, a target (or a create's parent) the update doesn't hold as the department's
 * own, or nothing left to carry. `switches` null on the copy's side, which holds only what it was sent.
 */
function rebuiltOp(
  kind: unknown,
  target: { id: unknown; type: unknown },
  data: JsonValue | undefined,
  row: ScopeRow,
  update: Records,
  departments: readonly Department[],
  switches: CopySwitches | null,
): PendingOp | null {
  if (typeof kind !== 'string' || !OP_KINDS.has(kind)) return null;
  const opKind = kind as PendingOp['kind'];
  if (typeof target.id !== 'string' || !isCopyId(target.id) || typeof target.type !== 'string') return null;
  const type = target.type;
  const entry = scopeType(row, type);
  if (entry === null || !(entry.kinds as readonly string[]).includes(kind)) return null;
  const record = Object.hasOwn(update, target.id) ? update[target.id] : undefined;
  if (kind === 'trash') {
    if (record?.type !== type || !heldAsOwn(row, entry, update, record)) return null;
    return { kind: opKind, target: { id: target.id, type }, data: {} };
  }
  if (!isObject(data)) return null;
  if (kind === 'update') {
    if (record?.type !== type || !heldAsOwn(row, entry, update, record)) return null;
    const props = keptProps(data.props, entry, type, departments, switches);
    if (props === null || Object.keys(props).length === 0) return null;
    const before = data.before === undefined ? null : keptProps(data.before, entry, type, departments, switches);
    return { kind: opKind, target: { id: target.id, type }, data: before === null ? { props } : { props, before } };
  }
  // A create: the update doesn't hold its record (else it was applied), and holds its parent.
  const parentId = data.parent_id;
  if (record !== undefined || typeof parentId !== 'string' || !Object.hasOwn(update, parentId) || update[parentId]?.trashedAt !== null) return null;
  const props = keptProps(data.props, entry, type, departments, switches) ?? {};
  if (!rowOwns(row, entry, update, { id: null, parentId, props })) return null;
  const out: JsonObject = { type, parent_id: parentId, props };
  if (typeof data.after_id === 'string' || data.after_id === null) out.after_id = data.after_id;
  return { kind: opKind, target: { id: target.id, type }, data: out };
}

/** One of the project's suggestions from the copy, as the writer reads it: its props, in the copy's own order. */
export interface PendingSource {
  props: Readonly<Record<string, JsonValue>>;
}

/** Whether a group, added to what is kept, stays within every bound. */
interface Tally {
  groups: number;
  ops: number;
  bytes: number;
}

function fits(group: PendingGroup, tally: Tally): boolean {
  if (tally.groups + 1 > MAX_CHANGES || tally.ops + group.ops.length > MAX_OPS) return false;
  if (group.ops.some((op) => overlong(op as unknown as JsonValue) || bytes(op as unknown as JsonValue) > MAX_OP_BYTES)) return false;
  // The row wraps each group two deep (`{"groups": [ … ]}`), and the reader checks the whole row's depth.
  const text = JSON.stringify(group);
  if (nestsDeeper(text, MAX_BODY_DEPTH - 2)) return false;
  // Room is kept for the row's own wrapping and its `left_out` list (each id at most 64 characters and its quotes).
  return tally.bytes + bytes(group as unknown as JsonValue) + MAX_CHANGES * 70 + 100 <= MAX_CHANGE_FILE_BYTES;
}

/**
 * The project's side: what an update carries for its copy. `sources` are the project's suggestions from that copy in
 * the copy's own order (taken_through's); `update` the update's records as written; `departments` and `switches` the
 * project's record of the copy. Only pending ones, not withdrawn, under one of the copy's departments; a group none of
 * whose ops may ride, and one outside the scope, goes into `left_out`. Groups are taken whole, oldest first: the first
 * that would pass a bound, and every group after it, is left out, so what goes is always the oldest without a gap.
 */
export function pendingGroupsFor(sources: readonly PendingSource[], update: Records, departments: readonly Department[], switches: CopySwitches): PendingGroups {
  const order: string[] = [];
  const byGroup = new Map<string, { at: string; ops: PendingOp[]; outside: boolean }>();
  for (const { props } of sources) {
    if (props.status !== 'pending' || props.source !== 'copy') continue;
    if (props.withdrawn_at !== undefined && props.withdrawn_at !== null) continue;
    const group = props.copy_group;
    if (typeof group !== 'string' || !isCopyId(group)) continue;
    let held = byGroup.get(group);
    if (held === undefined) {
      held = { at: typeof props.suggested_at === 'string' && props.suggested_at.length <= MAX_AT ? props.suggested_at : '', ops: [], outside: false };
      byGroup.set(group, held);
      order.push(group);
    }
    const scope = typeof props.scope === 'string' && props.scope.startsWith(DEPARTMENT_ROW_PREFIX) ? props.scope.slice(DEPARTMENT_ROW_PREFIX.length) : null;
    const department = scope !== null && isDepartment(scope) && departments.includes(scope) ? scope : null;
    const row = department === null ? undefined : DEPARTMENT_ROWS[`${DEPARTMENT_ROW_PREFIX}${department}`];
    if (row === undefined) {
      held.outside = true;
      continue;
    }
    const op = rebuiltOp(props.kind, { id: props.target_id, type: props.target_type }, props.data, row, update, departments, switches);
    if (op !== null) held.ops.push(op);
  }
  const out: PendingGroups = { format: PENDING_GROUPS_FORMAT, groups: [], left_out: [] };
  const tally: Tally = { groups: 0, ops: 0, bytes: 0 };
  let full = false;
  for (const group of order) {
    const held = byGroup.get(group);
    if (held === undefined) continue;
    const built: PendingGroup = { group, at: held.at, ops: held.ops };
    if (held.ops.length === 0 || held.outside || full || !fits(built, tally)) {
      // Past a bound, this group and every later one stay out.
      if (!full && held.ops.length > 0 && !held.outside) full = true;
      // At most 2,000 ids, as the reader takes; any past them are simply not listed.
      if (out.left_out.length < MAX_CHANGES) out.left_out.push(group);
      continue;
    }
    out.groups.push(built);
    tally.groups += 1;
    tally.ops += built.ops.length;
    tally.bytes += bytes(built as unknown as JsonValue);
  }
  return out;
}

/**
 * How many of the copy's folder moves waiting here (version 3) stay behind in a group that goes with the update by its
 * other ops (docs/SBD_FORMAT.md, the copy-update section, "a step that both moved and edited a folder"): a move's op never
 * rides, so Update copy… counts it in words of its own. A group with nothing else left is in `left_out`, counted there.
 */
export function folderMovesStaying(sources: readonly PendingSource[], written: PendingGroups): number {
  const going = new Set(written.groups.map((group) => group.group));
  return sources.filter(({ props }) => {
    if (props.status !== 'pending' || props.source !== 'copy' || props.kind !== 'reorder' || props.target_type !== 'folder') return false;
    if (props.withdrawn_at !== undefined && props.withdrawn_at !== null) return false;
    return typeof props.copy_group === 'string' && going.has(props.copy_group);
  }).length;
}

/** The project's suggestions from a copy, in the copy's own order (as taken_through reads them): each by its first op. */
export async function pendingSources(file: ProjectFile, projectId: string, copyId: string): Promise<PendingSource[]> {
  const rows = await file.query(
    `SELECT records.props AS props, records.sort_key AS sort_key, (SELECT min(ops.seq) FROM ops WHERE ops.record_id = records.id) AS first
    FROM records WHERE records.type = 'suggestion' AND records.parent_id = ? AND records.trashed_at IS NULL
      AND json_extract(records.props, '$.source') = 'copy' AND json_extract(records.props, '$.copy_id') = ?
      AND json_extract(records.props, '$.status') = 'pending'`,
    [projectId, copyId],
  );
  const first = (row: (typeof rows)[number]): number => (row.first === null || row.first === undefined ? -1 : Number(row.first));
  return [...rows]
    .sort((a, b) => first(a) - first(b) || (String(a.sort_key) < String(b.sort_key) ? -1 : String(a.sort_key) > String(b.sort_key) ? 1 : 0))
    .flatMap((row) => {
      try {
        const props = JSON.parse(String(row.props)) as JsonValue;
        return isObject(props) ? [{ props }] : [];
      } catch {
        return [];
      }
    });
}

/** The copy's side, as read: the groups that read cleanly, the copy's group ids left out, and how many couldn't be read at all. */
export interface PendingRead {
  /** False for an update without the row (written before these additions): it carries none. */
  present: boolean;
  groups: PendingGroup[];
  leftOut: string[];
  /** Groups (or a whole row) that couldn't be read, not even their id. */
  unreadable: number;
}

export const NO_PENDING: PendingRead = { present: false, groups: [], leftOut: [], unreadable: 0 };

/**
 * Reads the row as untrusted (the copy's side): within a change file's bounds, rebuilt clean, each op held again to the
 * copy's own departments' rows against the update's records. A row that can't be read counts as one left out; a group
 * out of shape goes to `leftOut` by its id when that reads, else is counted.
 */
export function readPendingGroups(raw: string | null, departments: readonly Department[], update: Records): PendingRead {
  if (raw === null) return NO_PENDING;
  const unreadable: PendingRead = { present: true, groups: [], leftOut: [], unreadable: 1 };
  if (raw.length > MAX_CHANGE_FILE_BYTES || nestsDeeper(raw, MAX_BODY_DEPTH)) return unreadable;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return unreadable;
  }
  if (!isObject(parsed) || parsed.format !== PENDING_GROUPS_FORMAT || !Array.isArray(parsed.groups)) return unreadable;
  const out: PendingRead = { present: true, groups: [], leftOut: [], unreadable: 0 };
  const seen = new Set<string>();
  // At most 2,000 ids listed; any past them, or out of shape, are counted.
  const leave = (id: JsonValue | undefined) => {
    if (typeof id === 'string' && isCopyId(id) && !seen.has(id) && out.leftOut.length < MAX_CHANGES) {
      seen.add(id);
      out.leftOut.push(id);
    } else out.unreadable += 1;
  };
  const rows = rowsOf(departments);
  let ops = 0;
  for (const [index, group] of parsed.groups.entries()) {
    if (!isObject(group)) {
      out.unreadable += 1;
      continue;
    }
    const id = group.group;
    if (index >= MAX_CHANGES || typeof id !== 'string' || !isCopyId(id) || seen.has(id) || typeof group.at !== 'string' || group.at.length > MAX_AT || !Array.isArray(group.ops) || group.ops.length === 0 || ops + group.ops.length > MAX_OPS) {
      leave(id);
      continue;
    }
    const clean: PendingOp[] = [];
    let bad = false;
    for (const op of group.ops) {
      const target = isObject(op) ? op.target : undefined;
      if (!isObject(op) || !isObject(target) || overlong(op) || bytes(op) > MAX_OP_BYTES) {
        bad = true;
        break;
      }
      // Held to any of the copy's own departments' rows: the first that takes it.
      const rebuilt = rows.map((row) => rebuiltOp(op.kind, { id: target.id, type: target.type }, op.data, row, update, departments, null)).find((built) => built !== null) ?? null;
      if (rebuilt === null) {
        bad = true;
        break;
      }
      clean.push(rebuilt);
    }
    if (bad) {
      leave(id);
      continue;
    }
    seen.add(id);
    ops += clean.length;
    out.groups.push({ group: id, at: group.at, ops: clean });
  }
  if (Array.isArray(parsed.left_out)) for (const id of parsed.left_out.slice(0, MAX_CHANGES)) leave(id);
  else if (parsed.left_out !== undefined) out.unreadable += 1;
  return out;
}

/**
 * Lays the waiting changes that may be written on the update's records (the copy's side): only a plain field update,
 * with its `before` present, each of whose fields the update still holds as that `before`. A frame's
 * `department_status` is sent as a part of the field (the ticks and the note that changed), never the field whole, so
 * an op touching it is no plain field update. Every other waiting change is only listed. Resolves to the records with
 * them laid and how many ops were laid.
 */
export function layPending(update: Records, read: PendingRead, notInEffect: ReadonlySet<string> = new Set()): { records: Records; laid: number; laidGroups: Set<string> } {
  const next: Record<string, SbdRecord> = { ...update };
  let laid = 0;
  const laidGroups = new Set<string>();
  for (const group of read.groups) {
    // A change the copy's own log holds as not in effect (undone there) is only listed (D.6b's additions, M1).
    if (notInEffect.has(group.group)) continue;
    for (const op of group.ops) {
      if (op.kind !== 'update' || !isObject(op.data.before) || !isObject(op.data.props)) continue;
      const record = Object.hasOwn(next, op.target.id) ? next[op.target.id] : undefined;
      if (record === undefined || record.trashedAt !== null) continue;
      const before = op.data.before;
      const after = op.data.props;
      const keys = Object.keys(after);
      const plain = keys.length > 0 && keys.every((key) => key !== STATUS && Object.hasOwn(before, key));
      if (!plain || !keys.every((key) => same(Object.hasOwn(record.props, key) ? record.props[key] : undefined, before[key]))) continue;
      const props = { ...record.props };
      for (const key of keys) props[key] = after[key] as JsonValue;
      Object.defineProperty(next, record.id, { value: { ...record, props }, enumerable: true, writable: true, configurable: true });
      laid += 1;
      laidGroups.add(group.group);
    }
  }
  return { records: next, laid, laidGroups };
}

/** The copy's own row after a take: the groups read, and every group id left out or counted. */
export function pendingStatement(read: PendingRead, now: Date): Statement {
  return setMeta(PENDING_GROUPS_META_KEY, JSON.stringify({ format: PENDING_GROUPS_FORMAT, groups: read.groups, left_out: read.leftOut, unreadable: read.unreadable }), now);
}

/**
 * A meta row's text at most one character past a change file's bound, or null when there is no row. A row that isn't
 * text reads as `''`, which no reader takes: counted as unreadable, never as absent.
 */
export async function pendingRowOf(file: ProjectFile): Promise<string | null> {
  const [row] = await file.query(`SELECT CASE WHEN typeof(value) = 'text' THEN substr(value, 1, ${String(MAX_CHANGE_FILE_BYTES + 1)}) ELSE '' END AS value FROM meta WHERE key = ?`, [PENDING_GROUPS_META_KEY]);
  if (row === undefined) return null;
  return typeof row.value === 'string' ? row.value : '';
}

/** The copy's own group ids its row keeps as waiting in the project, in order, each once (none before these additions). */
export function waitingGroupIds(raw: string | null): string[] {
  if (raw === null || raw.length > MAX_CHANGE_FILE_BYTES || nestsDeeper(raw, MAX_BODY_DEPTH)) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!isObject(parsed) || !Array.isArray(parsed.groups)) return [];
    const ids = parsed.groups.slice(0, MAX_CHANGES).flatMap((group) => (isObject(group) && typeof group.group === 'string' && isCopyId(group.group) ? [group.group] : []));
    return [...new Set(ids)];
  } catch {
    return [];
  }
}

/** How many changes the copy keeps as waiting in the project (its own row; none before these additions). */
export async function waitingCount(file: ProjectFile): Promise<number> {
  return waitingGroupIds(await pendingRowOf(file)).length;
}
