import type { CopyChange } from './copyChanges';
import { COPY_TYPES } from './departmentCopy';
import type { Department } from './department';
import type { JsonValue, Props, RecordType, SbdRecord } from './record';
import { departmentRow, rowOwns, scopeType, type OwnedRecord, type ScopeRow } from './suggestionScope';
import type { UpdateLookOp, UpdateLookWhy, UpdateMark } from './updateMarks';
import type { Change } from '../ops/ops';

// Taking an update, worked out (D.6b; docs/SBD_FORMAT.md, "Taking an update: the copy's side"). Pure: the storage side
// (src/core/storage/takeUpdate.ts) reads both files and writes what this works out in one transaction.
//
// Departments decision 9: the copy replaces everything outside its own work with the update's version, then replays its
// unsent work on top, never dropping any of it unseen. So:
// - every record becomes the update's (written outside the log, so no value the update withholds lands in History), but
//   for a record the copy made itself, a prop D.1's table never sends (a stretch's note) keeps the copy's value;
// - each change the project hasn't taken in yet (after `sent_through`), and the part of an earlier one D.4c never sends (a
//   note card, a frame's action), is replayed as a new op group linked to its original, field by field: a field the
//   update left as the change found it is written; one the update changed is written with the copy's value too and
//   marked "The director also changed this", keeping the update's value; a frame's own entry is compared sub-field by
//   sub-field, and a gear list takes the copy's adds and removes laid on the update's list;
// - a change whose record is gone in the update, in its Trash, no longer the department's, under a parent that's gone or
//   not the department's, or a create of an id the update already holds, is written nowhere and listed to look at.

type Records = Readonly<Record<string, SbdRecord>>;

/** One record's writes in one group: its first write's before and its last write's after. */
export interface Touch {
  before: SbdRecord | null;
  after: SbdRecord | null;
}

/** A group in effect since the copy's latest start, as the log left it: its sent name and what it touched. */
export interface TouchedGroup {
  /** The id it is sent by (a replay by its original's). */
  name: string;
  /** Its first place in the log, when read (L2: `sent_through` is placed by it). */
  seq?: number;
  touches: ReadonlyMap<string, Touch>;
}

export interface TakePlanInput {
  /** The copy's records now. */
  copy: Records;
  /** The update's records. */
  update: Records;
  departments: readonly Department[];
  /** The copy's groups in effect since its latest start, oldest first. */
  groups: readonly TouchedGroup[];
  /** The update's `taken_through`: the newest change the project has. */
  sentThrough: string | null;
  /**
   * Where `sentThrough` sits in the log (L2), read by the storage side among every group since the copy's latest start,
   * undone ones too: a group at or before it is taken. Null: the log doesn't hold it. Absent: placed among `groups` by name.
   */
  sentSeq?: number | null;
  /** What D.4c sends now, by change name (only the changes up to `sentThrough` are read). */
  sent: ReadonlyMap<string, CopyChange>;
  /** Every record the copy made itself (its first write in the whole log made it). */
  madeHere: ReadonlySet<string>;
  /** A new op group id, for each replay (tests pass their own). */
  newId?: () => string;
}

export interface TakePlan {
  /** The records as the rewrite leaves them, before any replay. */
  records: Map<string, SbdRecord>;
  /**
   * Each replay: its group id, and the original it is linked to (sent under), or null for one replaying what D.4c never
   * sent of a change the project already has (M3): a fresh step, sent under its own id, so its parts can still arrive.
   */
  replays: { id: string; original: string | null; changes: Change[] }[];
  marks: UpdateMark[];
  looks: UpdateMark[];
  /** Each part a replay wrote, by replay, its original's name and record (H2: a mark carried to the next take). */
  written: { replay: string; name: string; record: string; part: string }[];
  /** Whether `sentThrough` named a change this copy's log holds. */
  sentFound: boolean;
}

const isObject = (value: JsonValue | undefined): value is { [key: string]: JsonValue } => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Whether two stored values are the same, whatever order an object's keys are in. */
export function same(a: JsonValue | undefined, b: JsonValue | undefined): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => same(v, b[i]));
  if (!isObject(a) || !isObject(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && same(a[key], b[key]));
}

const propOf = (props: Props, key: string): JsonValue | undefined => (Object.hasOwn(props, key) ? props[key] : undefined);

/** A part of a record one change wrote: a whole prop, a frame's own entry's sub-field, a day's gear list, a place, the Trash. */
export const PLACE = '@place';
export const TRASH = '@trash';
export const GEAR = 'gear_ids';
export const STATUS = 'department_status';
/** A record's type changed (L1): a look's part, never written but by Write mine anyway. */
export const TYPE = '@type';
const statusPart = (department: string, key: string): string => `${STATUS}:${department}.${key}`;

/** A department_status part's department and key, or null for another part. */
export function statusPartOf(part: string): { department: string; key: string } | null {
  if (!part.startsWith(`${STATUS}:`)) return null;
  const rest = part.slice(STATUS.length + 1);
  const dot = rest.lastIndexOf('.');
  return dot <= 0 ? null : { department: rest.slice(0, dot), key: rest.slice(dot + 1) };
}

const entryOf = (record: SbdRecord | null | undefined, department: string): { [key: string]: JsonValue } | null => {
  const status = record ? propOf(record.props, STATUS) : undefined;
  const entry = isObject(status) && Object.hasOwn(status, department) ? status[department] : undefined;
  return isObject(entry) ? entry : null;
};

/** A frame's sub-field as read: a tick off where it isn't on, a note empty where it is none. */
function subValue(record: SbdRecord | null | undefined, department: string, key: string): JsonValue | undefined {
  const entry = entryOf(record, department);
  const value = entry && Object.hasOwn(entry, key) ? entry[key] : undefined;
  if (key === 'note') return typeof value === 'string' && value !== '' ? value : undefined;
  return value === false || value === null ? undefined : value;
}

/** The parts a change of a record from `before` to `after` wrote (both live records of one type). */
export function partsOf(before: SbdRecord, after: SbdRecord): string[] {
  const parts: string[] = [];
  if ((before.trashedAt === null) !== (after.trashedAt === null)) parts.push(TRASH);
  if (before.parentId !== after.parentId || before.sortKey !== after.sortKey) parts.push(PLACE);
  for (const key of [...new Set([...Object.keys(before.props), ...Object.keys(after.props)])]) {
    const from = propOf(before.props, key);
    const to = propOf(after.props, key);
    if (same(from, to)) continue;
    if (after.type === 'shot' && key === STATUS && (isObject(from) || from === undefined) && (isObject(to) || to === undefined)) {
      const departments = new Set([...Object.keys(isObject(from) ? from : {}), ...Object.keys(isObject(to) ? to : {})]);
      for (const department of departments) {
        const keys = new Set([...Object.keys(entryOf(before, department) ?? {}), ...Object.keys(entryOf(after, department) ?? {})]);
        for (const sub of keys) if (!same(subValue(before, department, sub), subValue(after, department, sub))) parts.push(statusPart(department, sub));
      }
      continue;
    }
    parts.push(key);
  }
  return parts;
}

/** The parts of a record a sent op carried: an update's props (a frame's entry by sub-field), a trash, or a folder's move. */
function sentParts(change: CopyChange | undefined, recordId: string): { created: Set<string> | null; parts: Set<string> } {
  const parts = new Set<string>();
  let created: Set<string> | null = null;
  for (const op of change?.ops ?? []) {
    if (op.target.id !== recordId) continue;
    if (op.kind === 'trash') parts.add(TRASH);
    // A folder's move sent (version 3) carried its place: the project's to decide, so never replayed (docs/SBD_FORMAT.md,
    // the copy-update section).
    if (op.kind === 'reorder') parts.add(PLACE);
    const props = isObject(op.data?.props) ? op.data.props : {};
    if (op.kind === 'create') created = new Set(Object.keys(props));
    if (op.kind !== 'update') continue;
    for (const [key, value] of Object.entries(props)) {
      if (key === STATUS && isObject(value)) {
        for (const [department, entry] of Object.entries(value)) if (isObject(entry)) for (const sub of Object.keys(entry)) parts.add(statusPart(department, sub));
      } else parts.add(key);
    }
  }
  return { created, parts };
}

/** What the part reads on a record, for the before-check. */
function partValue(record: SbdRecord | null | undefined, part: string): JsonValue | undefined {
  if (!record) return undefined;
  if (part === PLACE) return { parent_id: record.parentId, sort_key: record.sortKey };
  if (part === TRASH) return record.trashedAt !== null;
  const status = statusPartOf(part);
  if (status) return subValue(record, status.department, status.key);
  return propOf(record.props, part);
}

/** A prop D.1's table never sends for this type: a record the copy made keeps its own value of it through an update. */
function neverSent(type: RecordType, prop: string): boolean {
  const rule = COPY_TYPES[type];
  return rule.class === 'never' || !Object.hasOwn(rule.props, prop) || rule.props[prop] === 'left_out';
}

const owned = (record: SbdRecord): OwnedRecord => ({ id: record.id, parentId: record.parentId, props: record.props });

/** A record shaped as the store writes it: its props a plain object of its own. */
const withProps = (record: SbdRecord, props: Props): SbdRecord => ({ ...record, props });

/** An object with one key set to a value, or taken off for undefined; a key named `__proto__` stays a key. */
export function setKey<T extends JsonValue>(target: Readonly<Record<string, T>>, key: string, value: T | undefined): Record<string, T> {
  const out = Object.fromEntries(Object.entries(target).filter(([k]) => k !== key));
  if (value !== undefined) Object.defineProperty(out, key, { value, enumerable: true, writable: true, configurable: true });
  return out;
}

function setProp(target: Props, key: string, value: JsonValue | undefined): Props {
  return setKey(target, key, value);
}

/** The copy's planner, over a working copy of the records as the update (and each replay so far) leaves them. */
class Planner {
  private readonly rows: ScopeRow[];
  /** The records as the rewrite and the replays so far leave them. */
  readonly w: Record<string, SbdRecord> = Object.create(null) as Record<string, SbdRecord>;

  constructor(private readonly input: TakePlanInput) {
    this.rows = input.departments.map((d) => departmentRow(d));
  }

  live(id: string | null): SbdRecord | null {
    if (id === null) return null;
    const record = this.w[id];
    return record && record.trashedAt === null ? record : null;
  }

  /** Whether some department row of the copy owns records of this type (gear, plan items, stretches, its department record). */
  private ownedType(type: string): boolean {
    return this.rows.some((row) => scopeType(row, type)?.owns !== undefined);
  }

  /** Whether a row owns the record as `records` read it. */
  private owns(record: SbdRecord, records: Records): boolean {
    return this.rows.some((row) => {
      const entry = scopeType(row, record.type);
      return entry !== null && entry.owns !== undefined && rowOwns(row, entry, records, owned(record));
    });
  }

  /** Why a change to this record needs a look, or null when it can be written over the update. */
  why(kind: 'create' | 'update', id: string, copyBefore: SbdRecord | null, after: SbdRecord, parts: readonly string[]): UpdateLookWhy | null {
    const now = this.w[id];
    if (kind === 'create') {
      if (now !== undefined) return 'exists';
      if (after.parentId !== null && this.live(after.parentId) === null) return 'parent';
      if (this.ownedType(after.type) && !this.owns(after, this.w)) return 'parent';
      return this.doorWall(after);
    }
    if (now === undefined) return 'gone';
    // In the update's Trash: only a change that takes it out of the Trash goes on.
    if (now.trashedAt !== null && !(parts.includes(TRASH) && after.trashedAt === null)) return 'trashed';
    if (now.parentId !== null && this.live(now.parentId) === null) return 'parent';
    if (parts.includes(PLACE) && after.parentId !== null && this.live(after.parentId) === null) return 'parent';
    if (this.ownedType(now.type) && copyBefore !== null && this.owns(copyBefore, this.input.copy) && !this.owns(now, this.w)) return 'not_own';
    if (this.ownedType(now.type) && !this.owns(withProps(now, this.merged(now, after, parts)), this.w)) return 'parent';
    return this.doorWall(after);
  }

  /** A door or a window sits in a wall: the wall must be there, live. */
  private doorWall(record: SbdRecord): UpdateLookWhy | null {
    const wall = propOf(record.props, 'wall_id');
    return record.type === 'plan_item' && typeof wall === 'string' && this.live(wall) === null ? 'parent' : null;
  }

  /** The record's props with the copy's value of each prop part laid on the update's. */
  merged(now: SbdRecord, after: SbdRecord, parts: readonly string[], before?: SbdRecord | null): Props {
    let props: Props = { ...now.props };
    for (const part of parts) {
      if (part === PLACE || part === TRASH) continue;
      if (part === TYPE) continue;
      const status = statusPartOf(part);
      if (status) {
        const all = isObject(propOf(props, STATUS)) ? { ...(propOf(props, STATUS) as { [key: string]: JsonValue }) } : {};
        const mine = entryOf(after, status.department);
        const value = mine && Object.hasOwn(mine, status.key) ? mine[status.key] : undefined;
        const entry = setKey(isObject(all[status.department]) ? (all[status.department] as { [key: string]: JsonValue }) : {}, status.key, value);
        Object.defineProperty(all, status.department, { value: entry, enumerable: true, writable: true, configurable: true });
        props = setProp(props, STATUS, all);
        continue;
      }
      if (part === GEAR && (now.type === 'shoot_day' || now.type === 'shot')) {
        // The copy's own adds and removes, laid on the update's list, a day's or a frame's (M2): never the whole field.
        const list = (v: JsonValue | undefined): JsonValue[] => (Array.isArray(v) ? v : []);
        const was = list(before ? propOf(before.props, GEAR) : undefined);
        const mine = list(propOf(after.props, GEAR));
        const removes = new Set(was.filter((id) => !mine.includes(id)));
        const adds = mine.filter((id) => !was.includes(id));
        const theirs = list(propOf(props, GEAR)).filter((id) => !removes.has(id));
        props = setProp(props, GEAR, [...theirs, ...adds.filter((id) => !theirs.includes(id))]);
        continue;
      }
      props = setProp(props, part, propOf(after.props, part));
    }
    return props;
  }

  apply(change: Change): void {
    if (change.kind === 'create') {
      const { id = '', type, parentId, sortKey, props = {} } = change.record;
      this.w[id] = { id, type, parentId, sortKey, props, trashedAt: null, trashedBy: null, createdAt: '', updatedAt: '' };
      return;
    }
    const now = this.w[change.id];
    if (!now) return;
    if (change.kind === 'update') {
      let props: Props = { ...now.props, ...(change.set ?? {}) };
      for (const key of change.unset ?? []) props = setProp(props, key, undefined);
      this.w[change.id] = withProps(now, props);
    } else if (change.kind === 'move') this.w[change.id] = { ...now, parentId: change.parentId, sortKey: change.sortKey };
    else if (change.kind === 'trash') this.w[change.id] = { ...now, trashedAt: 'trashed', trashedBy: null };
    else if (change.kind === 'restore') this.w[change.id] = { ...now, trashedAt: null, trashedBy: null };
  }
}

/** The changes that write the copy's value of each part (`props`, worked out by the planner) over the record as it is now. */
export function writeParts(now: SbdRecord, after: SbdRecord, parts: readonly string[], props: Props): Change[] {
  const changes: Change[] = [];
  const set: Props = {};
  const unset: string[] = [];
  for (const key of new Set([...Object.keys(now.props), ...Object.keys(props)])) {
    const from = propOf(now.props, key);
    const to = propOf(props, key);
    if (same(from, to)) continue;
    if (to === undefined) unset.push(key);
    else Object.defineProperty(set, key, { value: to, enumerable: true, writable: true, configurable: true });
  }
  if (Object.keys(set).length > 0 || unset.length > 0) changes.push({ kind: 'update', id: now.id, ...(Object.keys(set).length > 0 ? { set } : {}), ...(unset.length > 0 ? { unset } : {}) });
  if (parts.includes(PLACE) && (now.parentId !== after.parentId || now.sortKey !== after.sortKey)) changes.push({ kind: 'move', id: now.id, parentId: after.parentId, sortKey: after.sortKey });
  if (parts.includes(TRASH)) {
    if (after.trashedAt !== null && now.trashedAt === null) changes.push({ kind: 'trash', id: now.id });
    if (after.trashedAt === null && now.trashedAt !== null) changes.push({ kind: 'restore', id: now.id });
  }
  return changes;
}

/** A look's op: what the copy did to the record, kept whole for the person to write anyway or drop. */
function lookOf(kind: UpdateLookOp['kind'], before: SbdRecord | null, after: SbdRecord, parts: readonly string[]): UpdateLookOp {
  const pick = (record: SbdRecord | null): { [key: string]: JsonValue } => {
    const out: { [key: string]: JsonValue } = {};
    if (!record) return out;
    const keys = kind === 'create' ? Object.keys(record.props) : [...new Set(parts.map((part) => (statusPartOf(part) ? STATUS : part)))].filter((p) => p !== PLACE && p !== TRASH && p !== TYPE);
    for (const key of keys) {
      const value = propOf(record.props, key);
      if (value !== undefined) Object.defineProperty(out, key, { value, enumerable: true, writable: true, configurable: true });
    }
    return out;
  };
  return { kind, type: after.type, parent_id: after.parentId, sort_key: after.sortKey, parts: [...parts], after: pick(after), before: pick(before) };
}

/** Works out a take: the records the rewrite leaves, the replays, the marks and the changes to look at. */
export function planTake(input: TakePlanInput): TakePlan {
  const newId = input.newId ?? (() => crypto.randomUUID());
  const planner = new Planner(input);
  // The rewrite: every record the update's, but a prop D.1 never sends of a record the copy made keeps the copy's value.
  for (const [id, record] of Object.entries(input.update)) {
    const mine = Object.hasOwn(input.copy, id) ? input.copy[id] : undefined;
    if (mine && input.madeHere.has(id) && mine.type === record.type) {
      let props: Props = { ...record.props };
      for (const key of Object.keys(mine.props)) if (neverSent(record.type, key)) props = setProp(props, key, propOf(mine.props, key));
      planner.w[id] = withProps(record, props);
    } else planner.w[id] = record;
  }
  const records = new Map(Object.entries(planner.w));
  const sentAt = input.sentThrough === null ? -1 : input.groups.findIndex((g) => g.name === input.sentThrough);
  // At or before `sent_through`: by its place in the log when the storage side read it (L2), else by its name here.
  const isTaken = (index: number, group: TouchedGroup): boolean =>
    input.sentSeq === undefined ? index <= sentAt : input.sentSeq !== null && group.seq !== undefined && group.seq <= input.sentSeq;
  const replays: TakePlan['replays'] = [];
  const marks: UpdateMark[] = [];
  const looks: UpdateMark[] = [];
  const written: TakePlan['written'] = [];
  // This take's marks by record and part (H1): a later replay writing a marked part takes the mark over.
  const marked = new Map<string, UpdateMark>();
  for (const [index, group] of input.groups.entries()) {
    const taken = isTaken(index, group);
    const sentGroup = taken ? input.sent.get(group.name) : undefined;
    const id = newId();
    const changes: Change[] = [];
    const groupMarks: UpdateMark[] = [];
    const look = (recordId: string, why: UpdateLookWhy, op: UpdateLookOp) => {
      looks.push({ record_id: recordId, field: null, part: why, theirs: op as unknown as JsonValue, group: group.name });
    };
    /** Writes the copy's value of these parts over the record as the update has it, or lists the change to look at. */
    const writeInto = (recordId: string, before: SbdRecord | null, after: SbdRecord, asked: readonly string[]): void => {
      const why = planner.why('update', recordId, before, after, asked);
      if (why !== null) {
        look(recordId, why, lookOf('update', before, after, asked));
        return;
      }
      const now = planner.w[recordId];
      if (!now) return;
      let parts = asked;
      // A move both sides made (M1): listed to look at, never written, and never a mark (a place isn't a prop).
      if (parts.includes(PLACE) && !same(partValue(now, PLACE), partValue(before, PLACE)) && !same(partValue(now, PLACE), partValue(after, PLACE))) {
        look(recordId, 'moved', lookOf('update', before, after, [PLACE]));
        parts = parts.filter((part) => part !== PLACE);
      }
      for (const part of parts) {
        // A day's gear list is the copy's adds and removes on the update's, never a clash; a frame's is marked (M2).
        if (part === TRASH || part === PLACE || (part === GEAR && now.type === 'shoot_day')) continue;
        const key = `${recordId}\u0000${part}`;
        written.push({ replay: id, name: group.name, record: recordId, part });
        const already = marked.get(key);
        if (already) {
          // A later replay writes a marked part (H1): the mark is checked against what this one writes.
          already.group = id;
          continue;
        }
        const theirs = partValue(now, part);
        // A field the update changed from what the change found: written with the copy's value, and marked.
        if (!same(theirs, partValue(before, part)) && !same(theirs, partValue(after, part))) {
          const status = statusPartOf(part);
          const field = status ? STATUS : part;
          // Absent stays absent (L6): only a value the update holds, null included, is `theirs`.
          const mark: UpdateMark = {
            record_id: recordId,
            field,
            part: status ? `${status.department}.${status.key}` : null,
            ...(theirs === undefined ? {} : { theirs }),
            group: id,
            // A fresh replay isn't linked to its change (M3): the change is named here, for the value before the update (N2).
            ...(taken ? { original: group.name } : {}),
          };
          marked.set(key, mark);
          groupMarks.push(mark);
        }
      }
      if (parts.length === 0) return;
      const writes = writeParts(now, after, parts, planner.merged(now, after, parts, before));
      for (const change of writes) planner.apply(change);
      changes.push(...writes);
    };
    for (const [recordId, { before, after }] of group.touches) {
      if (after === null) {
        // Taken away whole (a History restore to before it was made): sent as its trash, so replayed as one.
        if (before === null || before.trashedAt !== null || (taken && sentParts(sentGroup, recordId).parts.has(TRASH))) continue;
        const why = planner.why('update', recordId, before, { ...before, trashedAt: 'trashed' }, [TRASH]);
        if (why !== null) look(recordId, why, lookOf('trash', before, before, [TRASH]));
        else if (planner.live(recordId)) {
          const change: Change = { kind: 'trash', id: recordId };
          changes.push(change);
          planner.apply(change);
        }
        continue;
      }
      if (before === null) {
        const sent = taken ? sentParts(sentGroup, recordId) : null;
        // Made and put in the Trash in one step (L1): listed to look at, never dropped unseen.
        if (after.trashedAt !== null) {
          if (!sent?.created) look(recordId, 'made_trashed', lookOf('create', null, after, [TRASH]));
          continue;
        }
        if (sent?.created) {
          // Its create went; what of it the create didn't carry stays the copy's, laid on the update's record.
          const rest = Object.keys(after.props).filter((key) => !sent.created?.has(key));
          if (rest.length === 0) continue;
          const now = planner.w[recordId];
          if (!now) {
            look(recordId, 'gone', lookOf('update', null, after, rest));
            continue;
          }
          writeInto(recordId, null, after, rest);
          continue;
        }
        const why = planner.why('create', recordId, null, after, []);
        if (why !== null) {
          look(recordId, why, lookOf('create', null, after, []));
          continue;
        }
        const change: Change = { kind: 'create', record: { id: recordId, type: after.type, parentId: after.parentId, sortKey: after.sortKey, props: { ...after.props } } };
        changes.push(change);
        planner.apply(change);
        continue;
      }
      if (before.type !== after.type) {
        // A type changed (L1): no department's change, never written over the update, listed to look at.
        look(recordId, 'retyped', lookOf('update', before, after, [TYPE, ...partsOf({ ...before, type: after.type }, after)]));
        continue;
      }
      const all = partsOf(before, after);
      const sent = taken ? sentParts(sentGroup, recordId).parts : new Set<string>();
      // A gear list sent whole went line by line: every line of it is the project's to decide.
      const parts = all.filter((part) => !sent.has(part));
      if (parts.length === 0) continue;
      writeInto(recordId, before, after, parts);
    }

    if (changes.length > 0) {
      // Linked to its original only when the project doesn't have it yet (M3).
      replays.push({ id, original: taken ? null : group.name, changes });
      marks.push(...groupMarks);
    }
  }
  const sentFound = input.sentSeq === undefined ? sentAt >= 0 : input.sentSeq !== null;
  return { records, replays, marks, looks, written, sentFound };
}

/** The changes that write a look's op anyway, over the record as it is now, or null when it can't be written. */
export function lookChanges(records: Records, recordId: string, op: UpdateLookOp): Change[] | null {
  const now = Object.hasOwn(records, recordId) ? records[recordId] : undefined;
  const liveParent = op.parent_id === null || (Object.hasOwn(records, op.parent_id) && records[op.parent_id]?.trashedAt === null);
  const after: SbdRecord = { id: recordId, type: op.type as RecordType, parentId: op.parent_id, sortKey: op.sort_key, props: op.after, trashedAt: null, trashedBy: null, createdAt: '', updatedAt: '' };
  if (op.kind === 'create') {
    if (!liveParent) return null;
    // An id the project holds already: the copy's fields laid on it, as an edit.
    if (now) return now.type === op.type && !op.parts.includes(TRASH) ? writeParts(now, after, Object.keys(op.after), { ...now.props, ...op.after }) : null;
    const made: Change = { kind: 'create', record: { id: recordId, type: after.type, parentId: after.parentId, sortKey: after.sortKey, props: { ...op.after } } };
    // Made and put in the Trash in one step: both again.
    return op.parts.includes(TRASH) ? [made, { kind: 'trash', id: recordId }] : [made];
  }
  if (!now) return null;
  if (op.parts.includes(TYPE)) {
    // A type changed: the type, then the copy's fields over the record as it is now.
    const retyped: SbdRecord = { ...now, type: op.type as RecordType };
    const parts = op.parts.filter((part) => part !== TYPE && part !== PLACE && part !== TRASH);
    const planner = new Planner({ copy: records, update: records, departments: [], groups: [], sentThrough: null, sent: new Map(), madeHere: new Set() });
    return [{ kind: 'retype', id: recordId, type: op.type as RecordType }, ...writeParts(retyped, after, parts, planner.merged(retyped, after, parts, { ...after, props: op.before }))];
  }
  if (now.type !== op.type) return null;
  if (op.kind === 'trash') return now.trashedAt === null && now.type !== 'project' ? [{ kind: 'trash', id: recordId }] : null;
  if (op.parts.includes(PLACE) && !liveParent) return null;
  const before: SbdRecord = { ...after, props: op.before };
  const planner = new Planner({ copy: records, update: records, departments: [], groups: [], sentThrough: null, sent: new Map(), madeHere: new Set() });
  const changes = writeParts(now, after, op.parts, planner.merged(now, after, op.parts, before));
  return changes.length > 0 ? changes : null;
}
