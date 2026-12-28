import { isCopyId } from './copyEntry';
import { isTrustOp } from './copyTrust';
import { DEPARTMENT_LABELS, isDepartment, type Department } from './department';
import { noteOf, noteReadable } from './departmentStatus';
import type { JsonValue, Props, SbdRecord } from './record';
import { sceneLabel } from './storyboard';
import { cleanText, SUGGESTION_BOUNDS } from './suggestion';
import { departmentRow, OWN_NOTE, OWN_TICKS, rowOwns, scopeField, scopeType, type OwnedRecord, type ScopeRow, type ScopeType } from './suggestionScope';

// What a department's copy sends back (D.4c, "Send my changes…"; docs/SBD_FORMAT.md, "Version 2: a department copy's
// changes", its last paragraph): the copy's op groups in effect since "Copy made", oldest first, each one change holding
// an op per record it touched, kept only to what the copy's departments' rows allow (D.3, suggestionScope.ts). Pure: the
// storage side (src/core/storage/sendChanges.ts) reads the log and the key, checks the bounds and signs.
//
// In effect is read by replaying the log rather than by walking the undo stack from its top: an Empty Trash ends the
// undo stack (its group has no undo_top), yet every edit made before it is still the copy's work. Replayed, an edit, a
// restore and a Bring back are in effect from their own group; an undo takes its target out, a redo puts it back (by its
// first id, with what the newest redo wrote, as undo reads it). An undo or a redo is never a change of its own.
//
// A record is the department's own only if it was when the copy was made (its state before the log first touched it, or
// as it is now when the log never did), or the copy made it with the department's own `department` (D.4c review, M2). A
// record moved into or out of the department since is never sent after the move: each change is also held to the record
// as it was before it and after it. Every record keeps the id it has in the copy, which is the project's: a create
// names it too (H2), so a later update, trash or gear line names the same record.
//
// Empty Trash leaves a purged record's earlier writes with neither a before nor an after (src/core/ops/ops.ts): what was
// done to it can't be sent any more, so those writes are counted as `emptied`, never left out in silence (H1).

type Records = Readonly<Record<string, SbdRecord>>;
type JsonObject = { [key: string]: JsonValue };

/** One op group as the log keeps it: the fields the replay reads. */
export interface LogGroup {
  id: string;
  seq: number;
  kind: string;
  /** For an undo or a redo: the group it undid or redid. */
  targetGroupId: string | null;
  author: string;
  timestamp: string;
  /**
   * The group's `undo_top` as stored, when read. An `edit` with none is a schema upgrade's rewrite (loggedRewrite in
   * src/core/ops/ops.ts, the one writer of such an edit: every other edit is the top of its own undo stack): never the
   * copy's work, so never sent nor counted (D.4c review 2, L1). Undefined (a log made by hand) reads as an ordinary group.
   */
  undoTop?: string | null;
}

/** One write in the log: the record before and after it (null where it didn't exist, or no longer does). */
export interface LogOp {
  groupId: string;
  seq: number;
  recordId: string;
  before: SbdRecord | null;
  after: SbdRecord | null;
  /** The op's kind, when read from the log: a trust op (D.5b) is told by it and its id. */
  kind?: string;
}

/** A group in effect: its first id, time and author, and the group whose ops it reads (its newest redo, or itself). */
export interface InEffect {
  id: string;
  at: string;
  author: string;
  applied: string;
}

/** A group in effect, with its first group's place in the log (D.6b: where `sent_through` sits). */
export interface InEffectAt extends InEffect {
  seq: number;
}

/** One op of a change, as the body carries it: `target` and `data` as a suggestion's of the same kind. */
export interface CopyOp {
  /** `reorder`: a folder's move within its department's folders, which only a version 3 file carries. */
  kind: 'create' | 'update' | 'trash' | 'reorder';
  target: JsonObject;
  data?: JsonObject;
}

/** One op group of the copy, as sent. */
export interface CopyChange {
  group: string;
  at: string;
  author: string;
  ops: CopyOp[];
}

export interface CopyChanges {
  changes: CopyChange[];
  /** Edits (a record's write in a group) with something outside the departments' rows, which stay in the copy only. */
  kept: number;
  /**
   * Edits whose record Empty Trash has deleted for good since: the log no longer holds what they did. A purged record's
   * writes keep neither its type nor its department, so whether one would have gone can't be read: each is counted.
   */
  emptied: number;
  /** The departments' own items taken out of the Trash here: the trash already sent stays the project's (L2). */
  untrashed: number;
  /**
   * The copy's groups since "Copy made" that are undone now (D.4c review 2, M1), always: the copy can't know which it
   * sent before, so the project withdraws any of them it took in, for a person to review (D.4d).
   */
  undone: string[];
  /**
   * Stored files (a PDF, a `file`) made in the copy in its departments' own folders, by name (D.7 part 2b): never sent,
   * since their bytes can't come back in a change file yet, so they stay in the copy, each listed. Absent when none.
   */
  storedFiles?: string[];
}

/** The copy's log, as copyChanges reads it. */
export interface CopyLog {
  groups: readonly LogGroup[];
  /** The ops of the groups in effect (groupsInEffect's `applied`). */
  ops: readonly LogOp[];
  /**
   * Each record's first write in the whole log (firstOps), undone ones included: who owned it when the copy was made.
   * Without it, the first of `ops` is read, which a test by hand can give.
   */
  firsts?: readonly LogOp[];
}

/** Group kinds that are in effect from their own group, with their own ops. */
const OWN_EFFECT: ReadonlySet<string> = new Set(['edit', 'restore', 'bring_back']);

/** The newest `copy_made` group's place in the log, or 0 when the log has none. */
function copyMadeAt(groups: readonly LogGroup[]): number {
  return groups.reduce((at, g) => (g.kind === 'copy_made' && g.seq > at ? g.seq : at), 0);
}

/**
 * Where the copy's work to send starts (D.6b): its latest `update_taken` group, a new starting point as "Copy made" is,
 * else "Copy made". What came before it is the update's now, or was replayed after it.
 */
export function startAt(groups: readonly LogGroup[]): number {
  return groups.reduce((at, g) => ((g.kind === 'copy_made' || g.kind === 'update_taken') && g.seq > at ? g.seq : at), 0);
}

/**
 * The id a change is sent by (D.6b): a replay (an `edit` linked to an earlier group of the copy, `target_group_id`) by its
 * original's, so the project, which may hold that original already, skips it; any other group by its own.
 */
export const sentName = (group: Pick<LogGroup, 'kind' | 'id' | 'targetGroupId'>): string => (group.kind === 'edit' && group.targetGroupId !== null ? group.targetGroupId : group.id);

/**
 * The copy's op groups in effect since "Copy made", oldest first (by each one's first place in the log): an undone group
 * is left out, a redone one comes once by its first id, an undo or a redo is never one of its own.
 */
export function groupsInEffect(groups: readonly LogGroup[]): InEffect[] {
  return replay(groups).inEffect.map(({ id, at, author, applied }) => ({ id, at, author, applied }));
}

/** groupsInEffect, each with its first group's place in the log. */
export function groupsInEffectAt(groups: readonly LogGroup[]): InEffectAt[] {
  return replay(groups).inEffect;
}

/**
 * The copy's groups since "Copy made" that are undone now, by the names they were sent under (sentName): a change the
 * project holds as waiting that the copy's own log holds as not in effect is never laid on its records (D.6b's additions).
 */
export function undoneNames(groups: readonly LogGroup[]): string[] {
  return replay(groups).undone;
}

/** A schema upgrade's rewrite: an `edit` whose `undo_top` is stored as none (LogGroup.undoTop). */
const isRewrite = (group: LogGroup): boolean => group.kind === 'edit' && group.undoTop === null;

/** The copy's groups since "Copy made" that are undone now, in the log's order, by their own ids (their writes' groups). */
export function undoneGroups(groups: readonly LogGroup[]): string[] {
  return replay(groups).undoneIds;
}

/**
 * The log replayed: the groups in effect since the latest starting point (startAt), each named as it is sent (sentName),
 * and the undone ones since "Copy made" (D.6b: a withdrawal made before an update is still one), by the names they were
 * sent under. `undoneIds` keeps their own ids, so their writes can be read.
 */
function replay(groups: readonly LogGroup[]): { inEffect: InEffectAt[]; undone: string[]; undoneIds: string[] } {
  const ordered = [...groups].sort((a, b) => a.seq - b.seq);
  const since = copyMadeAt(ordered);
  const start = startAt(ordered);
  const first = new Map<string, LogGroup>();
  const effect = new Map<string, string>();
  for (const group of ordered) {
    if (group.seq <= since || isRewrite(group)) continue;
    if (OWN_EFFECT.has(group.kind)) {
      first.set(group.id, group);
      effect.set(group.id, group.id);
    } else if (group.kind === 'undo' && group.targetGroupId !== null) {
      effect.delete(group.targetGroupId);
    } else if (group.kind === 'redo' && group.targetGroupId !== null && first.has(group.targetGroupId)) {
      effect.set(group.targetGroupId, group.id);
    }
  }
  const inEffect = [...effect]
    .map(([id, applied]) => ({ group: first.get(id), applied }))
    .filter((g): g is { group: LogGroup; applied: string } => g.group !== undefined && g.group.seq > start)
    .sort((a, b) => a.group.seq - b.group.seq)
    .map(({ group, applied }) => ({ id: sentName(group), at: group.timestamp, author: group.author, applied, seq: group.seq }));
  // A group whose name is in effect (its replay after an update) was never taken back, whatever its own id reads.
  const named = new Set(inEffect.map((g) => g.id));
  const undoneGroups = [...first.values()].filter((g) => !effect.has(g.id) && isCopyId(sentName(g)) && !named.has(sentName(g)));
  const seen = new Set<string>();
  const undone: string[] = [];
  const undoneIds: string[] = [];
  for (const group of undoneGroups) {
    undoneIds.push(group.id);
    if (seen.has(sentName(group))) continue;
    seen.add(sentName(group));
    undone.push(sentName(group));
  }
  return { inEffect, undone, undoneIds };
}

const isObject = (value: JsonValue | undefined): value is JsonObject => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Whether two stored values are the same, whatever order an object's keys are in. */
function same(a: JsonValue | undefined, b: JsonValue | undefined): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((value, i) => same(value, b[i]));
  }
  if (!isObject(a) || !isObject(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && same(a[key], b[key]));
}

/** A prop as stored, never one of Object's own keys. */
const propOf = (props: Props, key: string): JsonValue | undefined => (Object.hasOwn(props, key) ? props[key] : undefined);

/** Sets a key on an object built here, as data: a key named `__proto__` stays a key. */
function define(target: JsonObject, key: string, value: JsonValue): void {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}

/** A record of the copy by id, or null: never one of Object's own keys. */
const recordOf = (records: Records, id: string): SbdRecord | null => (Object.hasOwn(records, id) ? (records[id] ?? null) : null);

/**
 * Text cut to `max` UTF-16 units (the reader's own measure), never through a pair: cleanText counts characters, so a
 * name of emoji could still be past the reader's bound.
 */
export function bounded(text: string, max: number): string {
  let out = text;
  while (out.length > max) out = Array.from(out).slice(0, -1).join('');
  return out;
}

const owned = (record: SbdRecord): OwnedRecord => ({ id: record.id, parentId: record.parentId, props: record.props });

/** A record's name as the copy shows it, for the target's label (shown as text, never trusted). */
function labelOf(records: Records, record: SbdRecord): string {
  const text = (value: JsonValue | undefined) => (typeof value === 'string' ? value : '');
  switch (record.type) {
    case 'shot': {
      const scene = record.parentId === null ? null : recordOf(records, record.parentId);
      const sceneNumber = text(scene?.props.number);
      const number = text(record.props.number);
      return [sceneNumber === '' ? '' : sceneLabel(sceneNumber), number].filter((part) => part !== '').join(' · ');
    }
    case 'shoot_day':
      return text(record.props.date);
    case 'department': {
      const department = record.props.department;
      return isDepartment(department) ? DEPARTMENT_LABELS[department] : '';
    }
    default:
      return text(record.props.name);
  }
}

const label = (records: Records, record: SbdRecord): string => bounded(cleanText(labelOf(records, record), SUGGESTION_BOUNDS.label), SUGGESTION_BOUNDS.label);

/** The target of an update or a trash: the record, its type, its label and when it was last written before the change. */
const targetOf = (records: Records, before: SbdRecord, after: SbdRecord): JsonObject => ({
  id: before.id,
  type: before.type,
  label: label(records, after),
  updated_at: before.updatedAt,
});

/** A tick as the department's entry stores it: on only when true. */
const tickOf = (status: JsonValue | undefined, department: string, tick: string): boolean => {
  const entry = isObject(status) && Object.hasOwn(status, department) ? status[department] : undefined;
  return isObject(entry) && Object.hasOwn(entry, tick) && entry[tick] === true;
};

/** A department's note on a frame as stored, or undefined for none (D.3d). */
const noteIn = (status: JsonValue | undefined, department: string): JsonValue | undefined => {
  const entry = isObject(status) && Object.hasOwn(status, department) ? status[department] : undefined;
  return isObject(entry) && Object.hasOwn(entry, OWN_NOTE) ? entry[OWN_NOTE] : undefined;
};

/**
 * A frame's `department_status`, as the copy's departments may send it: for each of them, its own Working on it and
 * Done that changed, and its note (D.3d) when it changed (the text, or null taken off), after and before. Priority,
 * approvals and other departments' entries stay in the copy: `rest` says whether any of those changed, as does a note
 * this version can't read. An own entry rewritten with no tick really changed (a tick false where it was absent) is
 * neither sent nor counted (L5).
 */
function ownTicks(before: JsonValue | undefined, after: JsonValue | undefined, copyDepartments: readonly Department[]): { props: JsonObject; was: JsonObject; rest: boolean } {
  const props: JsonObject = {};
  const was: JsonObject = {};
  // Only the departments whose row holds frames (D.3c: Cast's and Client's hold availability alone): another's entry,
  // its ticks and its note, stays in the copy and is counted.
  const departments = copyDepartments.filter((department) => departmentRow(department).types.shot !== undefined);
  for (const department of departments) {
    const now: JsonObject = {};
    const then: JsonObject = {};
    for (const tick of OWN_TICKS) {
      const on = tickOf(after, department, tick);
      const had = tickOf(before, department, tick);
      if (on === had) continue;
      define(now, tick, on);
      define(then, tick, had);
    }
    const note = noteIn(after, department);
    const hadNote = noteIn(before, department);
    if (noteReadable(note) && noteReadable(hadNote) && noteOf(note) !== noteOf(hadNote)) {
      define(now, OWN_NOTE, noteOf(note) || null);
      define(then, OWN_NOTE, noteOf(hadNote) || null);
    }
    if (Object.keys(now).length === 0) continue;
    define(props, department, now);
    define(was, department, then);
  }
  // Everything but the copy's departments' own ticks, read as on or off: what changed there stays in the copy.
  const strip = (status: JsonValue | undefined): JsonObject => {
    const out: JsonObject = {};
    if (!isObject(status)) return out;
    for (const [department, entry] of Object.entries(status)) {
      if (!departments.some((d) => d === department) || !isObject(entry)) {
        define(out, department, entry);
        continue;
      }
      const other: JsonObject = {};
      for (const [key, value] of Object.entries(entry)) {
        if ((OWN_TICKS as readonly string[]).includes(key)) continue;
        // A note it reads is sent above, so only one it can't read stays here: changed, it's counted as kept.
        if (key === OWN_NOTE && noteReadable(value)) continue;
        // Priority is read as on or off too: false where it was absent is no change.
        if (value === false) continue;
        define(other, key, value);
      }
      if (Object.keys(other).length > 0) define(out, department, other);
    }
    return out;
  };
  return { props, was, rest: !same(strip(before), strip(after)) };
}

/** What a record's writes in one group came to. */
interface Touch {
  before: SbdRecord | null;
  after: SbdRecord | null;
  /** Every write of it in the group has neither a before nor an after: Empty Trash has purged it since. */
  emptied: boolean;
}

/** What one record's writes in one group send, if anything, and how what of them stays in the copy is counted. */
interface Read {
  op: CopyOp | null;
  /** A folder's move, sent before `op` in the same change (docs/SBD_FORMAT.md, "A move", "To build, sent"). */
  moved?: CopyOp;
  kept: boolean;
  /** A day's gear line naming gear Empty Trash has purged: counted as emptied. */
  emptied?: boolean;
  /** One of the departments' own items taken out of the Trash. */
  untrashed?: boolean;
}

const NONE_KEPT: Read = { op: null, kept: true };
const NOTHING: Read = { op: null, kept: false };

/** What one group came to. */
interface GroupRead {
  change: CopyChange | null;
  kept: number;
  emptied: number;
  untrashed: number;
}

class Sender {
  private readonly rows: readonly ScopeRow[];
  /** Each record's first write in the log, by id. */
  private readonly firsts = new Map<string, LogOp>();
  /** Each record as the groups replayed so far left it, by id (null: gone). */
  private readonly state = new Map<string, SbdRecord | null>();
  /**
   * A record the copy made, as it was after the first group that left it the departments' own (review 2, H1: the Gear
   * tile's "+ New" makes an item with no department, picked in a later step): that group is its create, and it is owned
   * from then on as this record says.
   */
  private readonly birth = new Map<string, SbdRecord>();
  /** The records the group being read made the departments' own (births), all found before any of its writes is read. */
  private bornNow = new Set<string>();
  /** Groups folded into a record the copy made before it became the departments' own; counted as kept if it never does. */
  private readonly folded = new Map<string, number>();
  /** The records the group being read touched, as it left them. */
  private touched = new Map<string, Touch>();
  /** Per group, built when first asked: every id the copy holds or the log names, and live own siblings by place. */
  private ids: Set<string> | null = null;
  private siblings = new Map<string, SbdRecord[]>();

  constructor(
    private readonly records: Records,
    private readonly departments: readonly Department[],
    firsts: readonly LogOp[],
  ) {
    this.rows = departments.map((d) => departmentRow(d));
    for (const op of [...firsts].sort((a, b) => a.seq - b.seq)) if (!this.firsts.has(op.recordId)) this.firsts.set(op.recordId, op);
  }

  /** Whether the copy made this record: its first write made it. */
  private madeHere(id: string): boolean {
    const first = this.firsts.get(id);
    return first !== undefined && first.before === null && first.after !== null;
  }

  /** Whether Empty Trash purged this record: gone, its first write with neither before nor after. */
  private purged(id: string): boolean {
    const first = this.firsts.get(id);
    return first !== undefined && first.before === null && first.after === null && recordOf(this.records, id) === null;
  }

  /**
   * The record as the copy was made, for ownership: before the log first touched it; for one the copy made, as it was
   * once it became the departments' own (null until then); as it is now, when the log never touched it. Null for one
   * Empty Trash has purged.
   */
  private atStart(id: string): SbdRecord | null {
    const first = this.firsts.get(id);
    if (!first) return recordOf(this.records, id);
    if (first.before !== null) return first.before;
    return this.birth.get(id) ?? null;
  }

  /** The record as the group being read left it, or as it was when that group began for one it didn't touch. */
  private atTime(id: string): SbdRecord | null {
    const touch = this.touched.get(id);
    if (touch) return touch.after;
    if (this.state.has(id)) return this.state.get(id) ?? null;
    const first = this.firsts.get(id);
    return first ? first.before : recordOf(this.records, id);
  }

  /** Whether the row takes this record: the department's own when the copy was made (or became it), and as `as` say. */
  private owns(row: ScopeRow, entry: ScopeType, id: string, ...as: (SbdRecord | null)[]): boolean {
    if (entry.owns) {
      const start = this.atStart(id);
      if (start === null || !rowOwns(row, entry, this.records, owned(start))) return false;
    }
    return as.every((record) => record === null || rowOwns(row, entry, this.records, owned(record)));
  }

  /**
   * A stored or beside file made in the copy, in the departments' own folders (D.7 part 2b): its bytes don't fit a change
   * file and a path names the sender's computer, so it is never sent, and stays in the copy. By id, its name.
   */
  private readonly stored = new Map<string, string>();

  /** Whether a record is a file of the departments' own folders that isn't a link: a PDF or a `file`. */
  private storedFile(record: SbdRecord): boolean {
    if (record.type !== 'media' || record.trashedAt !== null || (record.props.kind !== 'pdf' && record.props.kind !== 'file')) return false;
    return this.rows.some((row) => {
      const entry = scopeType(row, 'media');
      return entry !== null && rowOwns(row, entry, this.records, owned(record));
    });
  }

  /**
   * The stored files made here that stay in the copy, by id: in the departments' own folders now, live (L2: one since
   * moved out of them, trashed or gone isn't listed).
   */
  private listedStored(): string[] {
    return [...this.stored.keys()].filter((id) => {
      const now = recordOf(this.records, id);
      return now !== null && this.storedFile(now);
    });
  }

  /** Their names, in the order they were met ('' for one with no name). */
  storedFiles(): string[] {
    return this.listedStored().map((id) => this.stored.get(id) ?? '');
  }

  /** A row that takes this record as a create: its type made under its parent's type, and the departments' own. */
  private createRow(record: SbdRecord): { row: ScopeRow; entry: ScopeType } | null {
    if (record.trashedAt !== null) return null;
    // A file is made only as a link (D.7 part 2b): a stored file made here is listed, never sent.
    if (record.type === 'media' && record.props.kind !== 'link') {
      if (this.storedFile(record)) this.stored.set(record.id, bounded(cleanText(record.props.source_name, SUGGESTION_BOUNDS.label), SUGGESTION_BOUNDS.label));
      else this.stored.delete(record.id);
      return null;
    }
    const parent = record.parentId === null ? null : this.atTime(record.parentId);
    for (const row of this.rows) {
      const entry = scopeType(row, record.type);
      if (!entry || !entry.kinds.includes('create') || parent === null || !entry.parents.includes(parent.type)) continue;
      if (rowOwns(row, entry, this.records, owned(record))) return { row, entry };
    }
    return null;
  }

  /** A field a row allows to change on this record, as it was and as it is after. */
  private updates(before: SbdRecord, after: SbdRecord, key: string): boolean {
    return this.rows.some((row) => {
      const entry = scopeType(row, after.type);
      if (!entry || !entry.kinds.includes('update')) return false;
      const field = scopeField(entry, key);
      // A field given only on a create (or, D.3c, only on the create of a record made in the copy) never goes as an update.
      if (!field || field.createOnly || field.madeInCopyOnly) return false;
      return this.owns(row, entry, before.id, before, after);
    });
  }

  /** Whether a row lets this record go to the Trash. */
  private trashes(record: SbdRecord): boolean {
    return this.rows.some((row) => {
      const entry = scopeType(row, record.type);
      return entry !== null && entry.kinds.includes('trash') && this.owns(row, entry, record.id, record);
    });
  }

  /** A gear item the copy's departments owned when the copy was made, and own and live at this group's time (L5). */
  private ownGear(id: string): boolean {
    const start = this.atStart(id);
    const now = this.atTime(id);
    if (start?.type !== 'gear_item' || now?.type !== 'gear_item' || now.trashedAt !== null) return false;
    return this.departments.some((d) => start.props.department === d && now.props.department === d);
  }

  /**
   * The lines that differ between two gear lists: `own` when every one is the departments' own gear, `emptied` when the
   * rest name gear Empty Trash has purged since (what it was can't be read), else `no`.
   */
  private gearChange(before: JsonValue | undefined, after: JsonValue | undefined): 'own' | 'emptied' | 'no' {
    if ((before !== undefined && before !== null && !Array.isArray(before)) || (after !== undefined && after !== null && !Array.isArray(after))) return 'no';
    const was = Array.isArray(before) ? before : [];
    const now = Array.isArray(after) ? after : [];
    const nowSet = new Set(now);
    const wasSet = new Set(was);
    let emptied = false;
    for (const id of [...now.filter((v) => !wasSet.has(v)), ...was.filter((v) => !nowSet.has(v))]) {
      if (typeof id !== 'string') return 'no';
      if (this.ownGear(id)) continue;
      if (!this.purged(id)) return 'no';
      emptied = true;
    }
    return emptied ? 'emptied' : 'own';
  }

  /** Every id the copy holds or the log names, once a group. */
  private allIds(): Set<string> {
    this.ids ??= new Set([...Object.keys(this.records), ...this.firsts.keys(), ...this.state.keys(), ...this.touched.keys()]);
    return this.ids;
  }

  /**
   * Where a new record goes: the sibling of its type just before it, among those live at this group's time and owned under
   * the same row (L1); null for first, or when none is. Each row, type and parent's list is made once a group, in place
   * order, and searched by halves (M2).
   */
  private afterId(row: ScopeRow, entry: ScopeType, record: SbdRecord): string | null {
    const key = `${row.id}\u0000${record.type}\u0000${record.parentId ?? ''}`;
    let list = this.siblings.get(key);
    if (!list) {
      list = [];
      for (const id of this.allIds()) {
        const other = this.atTime(id);
        if (!other || other.type !== record.type || other.parentId !== record.parentId || other.trashedAt !== null) continue;
        if (this.owns(row, entry, id, other)) list.push(other);
      }
      list.sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0));
      this.siblings.set(key, list);
    }
    // The last place below the record's own.
    let low = 0;
    let high = list.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((list[middle]?.sortKey ?? '') < record.sortKey) low = middle + 1;
      else high = middle;
    }
    for (let i = low - 1; i >= 0; i -= 1) {
      const other = list[i];
      if (other && other.id !== record.id) return other.id;
    }
    return null;
  }

  /**
   * A record made in this group, made again (a Bring back of one a History restore took away), or become the
   * departments' own: a `create` naming the copy's own id, with the record as this group left it. D.4d reads a create of
   * an id the project holds in its Trash as that record brought back.
   */
  private create(after: SbdRecord): Read {
    const found = this.createRow(after);
    if (!found || !this.owns(found.row, found.entry, after.id, after)) return NONE_KEPT;
    const { row, entry } = found;
    const props: JsonObject = {};
    let kept = false;
    for (const [key, value] of Object.entries(after.props)) {
      if (scopeField(entry, key)) define(props, key, value);
      else kept = true;
    }
    return {
      op: {
        kind: 'create',
        target: { id: after.id, type: after.type, label: label(this.records, after) },
        data: { type: after.type, parent_id: after.parentId, after_id: this.afterId(row, entry, after), props },
      },
      kept,
    };
  }

  /**
   * A folder's move to another parent, sent as a `reorder` (version 3): only when the folder, its parent before and its
   * parent after are all one department's own folders as the copy's records read them, and the folder is no root. No
   * sort key goes: the project puts it at the end of its new folder. A move that keeps its parent is never sent (Assets
   * has no edit that changes a folder's place among its siblings alone).
   */
  private folderMove(before: SbdRecord, after: SbdRecord): CopyOp | null {
    if (before.type !== 'folder' || after.parentId === null || before.parentId === null || before.parentId === after.parentId) return null;
    const oldParent = this.atTime(before.parentId);
    const newParent = this.atTime(after.parentId);
    if (oldParent?.type !== 'folder' || newParent?.type !== 'folder' || oldParent.trashedAt !== null || newParent.trashedAt !== null) return null;
    const moves = this.rows.some((row) => {
      const entry = scopeType(row, 'folder');
      if (!entry || !entry.kinds.includes('reorder')) return false;
      return this.owns(row, entry, before.id, before, after) && this.owns(row, entry, oldParent.id, oldParent) && this.owns(row, entry, newParent.id, newParent);
    });
    if (!moves) return null;
    return { kind: 'reorder', target: targetOf(this.records, before, after), data: { parent_id: after.parentId, after_id: null } };
  }

  private update(before: SbdRecord, after: SbdRecord): Read {
    // A folder's move within one department's folders goes as a `reorder`; any other move (another parent, another
    // place) is outside every department's row.
    const moved = this.folderMove(before, after);
    let kept = moved === null && (before.parentId !== after.parentId || before.sortKey !== after.sortKey);
    let emptied = false;
    const props: JsonObject = {};
    const was: JsonObject = {};
    const keys = [...new Set([...Object.keys(before.props), ...Object.keys(after.props)])];
    for (const key of keys) {
      const from = propOf(before.props, key);
      const to = propOf(after.props, key);
      if (same(from, to)) continue;
      if (before.type === 'shot' && key === 'department_status') {
        const ticks = ownTicks(from, to, this.departments);
        if (ticks.rest) kept = true;
        if (Object.keys(ticks.props).length > 0) {
          define(props, key, ticks.props);
          define(was, key, ticks.was);
        }
        continue;
      }
      if (!this.updates(before, after, key)) {
        kept = true;
        continue;
      }
      // A day's gear list goes whole, with its before, only when every line that changed is the departments' own gear.
      const lines = before.type === 'shoot_day' && key === 'gear_ids' ? this.gearChange(from, to) : 'own';
      if (lines === 'own') {
        define(props, key, to ?? null);
        define(was, key, from ?? null);
      } else if (lines === 'emptied') emptied = true;
      else kept = true;
    }
    const also = moved === null ? {} : { moved };
    if (Object.keys(props).length === 0) return { op: null, kept, emptied, ...also };
    return { op: { kind: 'update', target: targetOf(this.records, before, after), data: { props, before: was } }, kept, emptied, ...also };
  }

  /** One record's writes in one group, kept to the rows. */
  private read(id: string, { before, after }: Touch): Read {
    // Made here and not yet the departments' own: this group is its create once it is, with what earlier ones did folded
    // in; until then nothing goes, and it is counted only if it never becomes theirs (finish).
    if (this.bornNow.has(id) && after !== null) return this.create(after);
    if (this.madeHere(id) && !this.birth.has(id)) {
      // Taken away again before it ever was theirs: nothing of it remains to send or to keep.
      if (after === null) {
        this.folded.delete(id);
        return NOTHING;
      }
      this.folded.set(id, (this.folded.get(id) ?? 0) + 1);
      return NOTHING;
    }
    if (before === null) {
      // Made and taken away again in one step: nothing ever stood to send.
      if (after === null) return NOTHING;
      // Made in this group, and in the Trash by its end: nothing a person would see sent.
      if (after.trashedAt !== null) return NONE_KEPT;
      return this.create(after);
    }
    if (after === null) {
      // Taken away whole (a History restore to before it was made): the department's own goes as a trash (M1). One already
      // in the Trash has gone there in an earlier change.
      if (before.trashedAt !== null) return NOTHING;
      return this.trashes(before) ? { op: { kind: 'trash', target: targetOf(this.records, before, before) }, kept: false } : NONE_KEPT;
    }
    // A changed type is never a department's change.
    if (before.type !== after.type) return NONE_KEPT;
    const wasTrashed = before.trashedAt !== null;
    const isTrashed = after.trashedAt !== null;
    // Out of the Trash (Restore, or History's): the trash already sent stays the project's to undo. Said as the
    // departments' own item taken out (L2) when it is one, else as outside their part.
    if (wasTrashed && !isTrashed) return this.trashes(after) ? { op: null, kept: false, untrashed: true } : NONE_KEPT;
    if (wasTrashed) return { op: null, kept: !same(before.props, after.props) };
    if (isTrashed) {
      // Edited and trashed in one step: the trash goes, the edit stays (L3).
      const edited = !same(before.props, after.props) || before.parentId !== after.parentId || before.sortKey !== after.sortKey;
      return this.trashes(before) ? { op: { kind: 'trash', target: targetOf(this.records, before, after) }, kept: edited } : NONE_KEPT;
    }
    return this.update(before, after);
  }

  /**
   * A group's change, or null when nothing of it goes, and its records' writes counted. `pictureStep`: the group Empty
   * Trash writes just before its purge, bringing out of the Trash the pictures frames still show (src/core/ops/ops.ts,
   * emptyTrash): not the person's work, so not counted when that is all it did (L2).
   */
  group(group: InEffect, ops: readonly LogOp[], pictureStep: boolean): GroupRead {
    const touched = new Map<string, Touch>();
    for (const op of ops) {
      const was = touched.get(op.recordId);
      const empty = op.before === null && op.after === null;
      touched.set(op.recordId, { before: was ? was.before : op.before, after: op.after, emptied: (was ? was.emptied : true) && empty });
    }
    // Built once a group (M2): what the group did to the other records counts as at its time (a new item's line on a day).
    this.touched = touched;
    this.ids = null;
    this.siblings = new Map();
    const counts: GroupRead = { change: null, kept: 0, emptied: 0, untrashed: 0 };
    const bringsOutPictures = [...touched.values()].every(
      ({ before, after }) => before?.type === 'media' && before.trashedAt !== null && after !== null && after.trashedAt === null,
    );
    if (!(pictureStep && bringsOutPictures)) {
      const out: CopyOp[] = [];
      // A group the reader wouldn't take (its id or time out of shape) stays in the copy, whole.
      const sendable = isCopyId(group.id) && group.at.length <= SUGGESTION_BOUNDS.time;
      // Every birth in the group first (review 3, M-a): whether a record is the departments' own, and where a new one goes,
      // never depends on the order the group's writes are read in. A list of own siblings is made only after this.
      this.bornNow = new Set();
      if (sendable) {
        for (const [id, touch] of touched) {
          if (touch.emptied || !this.madeHere(id) || this.birth.has(id) || touch.after === null || this.createRow(touch.after) === null) continue;
          this.birth.set(id, touch.after);
          this.folded.delete(id);
          this.bornNow.add(id);
        }
        this.siblings = new Map();
      }
      for (const [id, touch] of touched) {
        if (touch.emptied) {
          counts.emptied += 1;
          continue;
        }
        if (!sendable) {
          counts.kept += 1;
          continue;
        }
        const read = this.read(id, touch);
        // The move first, then the folder's other props (Version 3, "Read": a `reorder` comes before an `update` of it).
        if (read.moved) out.push(read.moved);
        if (read.op) out.push(read.op);
        if (read.kept) counts.kept += 1;
        if (read.emptied) counts.emptied += 1;
        if (read.untrashed) counts.untrashed += 1;
      }
      if (out.length > 0) counts.change = { group: group.id, at: group.at, author: bounded(cleanText(group.author, SUGGESTION_BOUNDS.name), SUGGESTION_BOUNDS.name), ops: out };
    }
    for (const [id, touch] of touched) this.state.set(id, touch.after);
    this.bornNow = new Set();
    this.touched = new Map();
    this.ids = null;
    this.siblings = new Map();
    return counts;
  }

  /** The groups folded into records the copy made that never became the departments' own: kept, each. */
  finish(): number {
    // A stored file listed by its name (L2) isn't counted again among the edits outside the rows.
    const listed = new Set(this.listedStored());
    let kept = 0;
    for (const [id, n] of this.folded) if (!listed.has(id)) kept += n;
    return kept;
  }
}

/**
 * Whether a write touched something a department's rows name: a gear item or a `department` record, a plan item (D.3b:
 * which layer and plan it was in is read by the rows, so every one counts), a stretch of unavailable dates (D.3c), a
 * frame's `department_status`, a day's gear list. A write Empty Trash erased can't say, so it counts as one.
 */
function touchesRows(op: LogOp): boolean {
  const { before, after } = op;
  if (before === null && after === null) return true;
  const type = (after ?? before)?.type;
  if (type === 'gear_item' || type === 'department' || type === 'plan_item' || type === 'availability') return true;
  // D.7 part 2b: a folder, and an Assets PDF, link or file (whose folder says whose it is).
  if (type === 'folder') return true;
  if (type === 'media' && [before, after].some((record) => record !== null && (record.props.kind === 'pdf' || record.props.kind === 'link' || record.props.kind === 'file'))) return true;
  const prop = type === 'shot' ? 'department_status' : type === 'shoot_day' ? 'gear_ids' : null;
  return prop !== null && !same(before ? propOf(before.props, prop) : undefined, after ? propOf(after.props, prop) : undefined);
}

/**
 * The changes a copy sends: the groups in effect since "Copy made" (groupsInEffect), each with an op per record it
 * touched (its first write's before, its last write's after), kept to the copy's departments' rows. A group with nothing
 * left is left out; `kept`, `emptied` and `untrashed` count the edits that stay in the copy; `undone` names the groups
 * undone now. `records` are the copy's records now (labels; a record the log never touched).
 */
export function copyChanges(records: Records, log: CopyLog, entry: { departments: readonly Department[] }): CopyChanges {
  const byGroup = new Map<string, LogOp[]>();
  // A trust op (D.5b) names no record, and a copy never trusts: one found in a log is no one's write, never sent or counted.
  const ordered = log.ops.filter((op) => !isTrustOp(op)).sort((a, b) => a.seq - b.seq);
  for (const op of ordered) {
    const list = byGroup.get(op.groupId) ?? [];
    list.push(op);
    byGroup.set(op.groupId, list);
  }
  // The groups written just before an Empty Trash's purge: its step bringing shown pictures out of the Trash.
  const sorted = [...log.groups].sort((a, b) => a.seq - b.seq);
  const beforePurge = new Set(sorted.flatMap((g, i) => (sorted[i + 1]?.kind === 'empty_trash' ? [g.id] : [])));
  const firsts = log.firsts?.filter((op) => !isTrustOp(op)) ?? ordered;
  const sender = new Sender(records, entry.departments, firsts);
  const { inEffect } = replay(log.groups);
  // Only the undone steps that touched what a department's rows name (review 3, L-a): the rest were never sent. Read by
  // their own ids, said by the names they were sent under (a replay by its original's, D.6b).
  const byId = new Map(log.groups.map((g) => [g.id, g]));
  // A replay of an update (D.6b) counts only when it carried something the departments' rows send (M4): undoing one that
  // wrote only what stays in the copy (a frame's Priority, a note card) withdraws nothing the project has of its original.
  // One Sender for every such check (N8), made only when a replay is among the undone.
  let alone: Sender | null = null;
  const carried = (id: string): boolean => {
    const group = byId.get(id);
    if (group?.kind !== 'edit' || group.targetGroupId === null) return true;
    alone ??= new Sender(records, entry.departments, firsts);
    return alone.group({ id: group.targetGroupId, at: group.timestamp, author: group.author, applied: id }, byGroup.get(id) ?? [], false).change !== null;
  };
  const undone = [
    ...new Set(
      undoneGroups(log.groups)
        .filter((id) => (byGroup.get(id) ?? []).some(touchesRows) && carried(id))
        .map((id) => {
          const group = byId.get(id);
          return group ? sentName(group) : id;
        }),
    ),
  ];
  const changes: CopyChange[] = [];
  let kept = 0;
  let emptied = 0;
  let untrashed = 0;
  for (const group of inEffect) {
    const read = sender.group(group, byGroup.get(group.applied) ?? [], beforePurge.has(group.applied));
    if (read.change) changes.push(read.change);
    kept += read.kept;
    emptied += read.emptied;
    untrashed += read.untrashed;
  }
  const storedFiles = sender.storedFiles();
  return { changes, kept: kept + sender.finish(), emptied, untrashed, undone, ...(storedFiles.length > 0 ? { storedFiles } : {}) };
}
