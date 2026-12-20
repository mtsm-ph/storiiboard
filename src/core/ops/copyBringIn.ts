import { copySwitchesOf, type CopiesRead } from '../model/copyKeys';
import { updatesOf, updateTimesOf } from '../model/copyUpdate';
import { DEPARTMENTS, isDepartment, type Department } from '../model/department';
import { BOTH_SWITCHES_ON, copySendsProp, type CopySwitches } from '../model/departmentCopy';
import type { JsonValue, Props, SbdRecord } from '../model/record';
import { COPY_SOURCE, KNOWN_PROPS } from '../model/suggestion';
import { isOwnPerson } from '../model/availability';
import { DEPARTMENT_ROW_PREFIX, DEPARTMENT_ROWS, fileOwner, folderOwner, planItemDepartment, scopeField, scopeType } from '../model/suggestionScope';
import { folderChain, isRootFolder, movedSubtree } from '../model/folder';
import { subtreeReachRead } from '../model/sharing';
import { ownApplyGroups, type FolderHistory } from './copyHistory';
import { trashFolder } from './folderEdits';
import type { ChangeFileRefusal } from '../storage/changeFile';
import { copiesOf, copyStillHolds } from '../storage/departmentCopy';
import type { ProjectFile } from '../storage/driver';
import { readAnyChangeFile, type AnyChangeFileRead, type SignedChangeFile, type SignedOp } from '../storage/signedChangeFile';
import { apply, applyToRecords, loadRecords, recordsAfter, type Change, type OpOptions } from './ops';
import { recordsOfType, writeInPlace } from '../model/recordIndex';
import type { SlateNumbers } from '../model/shotNumbers';
import { reviewSuggestion } from '../model/suggestion';
import { copyStillTrusted } from '../storage/copiesSql';
import { copyTrustOf } from '../storage/copyTrust';
import { loadSlateNumbers } from '../storage/slateNumbers';
import { keyAfter, keyAfterKeys } from './order';
import { trashPlanItemsChanges } from './planEdits';
import { applySuggestionChanges, bringInChanges, appGroupsEver, type BroughtIn } from './suggestions';

// A department copy's changes brought in (D.4d; docs/SBD_FORMAT.md, "Bringing one in (D.4d)"): a version 2 change file,
// read and verified by signedChangeFile.ts, becomes pending `suggestion` records under the project, one an op, in one op
// group, so one undo takes the whole file back. What each may touch is the row of the department that owns it among the
// copy's departments, and those come only from the project's own `copies` entry, read again in the write itself (the
// guard statement copyStillHolds): never from the file, its sender or its authors, which are the copy's claim.
//
// An op two of the copy's departments own in parts (a frame's entries for Wardrobe and Art, a day's gear lines of Camera
// and Grip) is split, one suggestion a department, each with only its part; what none of them owns is kept with the scope
// `outside` (OUTSIDE_SCOPE), which no row reads, so it is flagged and never applied, whatever the project's records say
// later (a record moved into one of the copy's departments since can't make it applicable). A change already in the project (its copy
// and group) is skipped, whatever its status; one the copy has undone since is marked withdrawn, and one sent again is
// unmarked, in the same group. Nothing from the file keys a plain object: groups and ids go in Maps, and every object
// built here is built key by key as data.
//
// D.3b: a part is also held to the copy's switches as the project's own `copies` entry records them (copyHolds), never as
// the copy's file says: a field D.1's table wouldn't have sent under them (copySendsProp) puts its part outside. And a
// plan item of a setup's plan is the department's whose layer it is on (LAYER_DEPARTMENT), as the copy held it: in that
// layer and that plan when the copy was made, read from History as gear is (heldSince).
//
// D.3c: a stretch (`availability`) is the department's whose own person it sits under (isOwnPerson), as the copy held
// them: the person in the project when the copy was made, with no step since that changed their `departments` or `role`,
// trashed or removed them; and a stretch the project held then, never moved since, or one this copy made. A stretch's
// note, which no copy holds, comes only on the create of one made in the copy (the row's `madeInCopyOnly`).

type Records = Readonly<Record<string, SbdRecord>>;

/** A trusted bring-in's History since it came in: its own group alone (D.7 part 2b review round 3, M-a). */
const NOTHING_FOREIGN: FolderHistory = { foreignSince: new Set() };
type JsonObject = { [key: string]: JsonValue };

/**
 * The scope of an op none of the copy's departments owned when it came in (D.4d review, H1): any scope but a department's
 * row is outside the scope for a copy's suggestion (scopeRowFor), so it is never applied, now or later.
 */
export const OUTSIDE_SCOPE = 'outside';

/** A record id a copy's create may name: a lowercase UUID, as the reader checks a file's id and as every record has. */
export const RECORD_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** At most this many suggestions come in from one file: past it the copy has sent too much at once (D.6 sends less). */
export const MAX_COPY_SUGGESTIONS = 2000;

/** What bringing a copy's file in would write, and what it found. */
export interface CopyBroughtIn {
  /** The group's changes; [] when the file adds and marks nothing, so no op is written. */
  changes: Change[];
  /** Suggestions it makes. */
  added: number;
  /** Changes of the file already in the project (brought in before, whatever became of them): skipped. */
  already: number;
  /** Suggestions the copy has undone since, marked withdrawn now. */
  withdrawn: number;
  /** Suggestions marked withdrawn that the copy sent again (a redo there), unmarked now. */
  sentAgain: number;
  /** Undone groups whose suggestions are all marked withdrawn already (the same file brought in again): nothing to mark. */
  alreadyWithdrawn: number;
  /** The departments its suggestions are under, in the call sheet's order: the copy's own when it makes none. */
  departments: Department[];
  /** Whether the file holds neither changes nor undone groups. */
  empty: boolean;
  /**
   * A trusted copy's file (D.5b): how many of the suggestions it makes are made applied, with what they write beside them
   * in the same group. 0 for any other.
   */
  applied: number;
  /** Of those, each trash's target type, in the file's order: the notice counts those the Trash lists. */
  appliedTrashes: string[];
  /** Set when the file is refused whole: nothing of it is written. */
  refusal?: ChangeFileRefusal;
}

const isObject = (value: JsonValue | undefined): value is JsonObject => typeof value === 'object' && value !== null && !Array.isArray(value);

/** A key set as data, never assigned: `__proto__` and `constructor` are plain keys here, reaching no prototype. */
const define = (target: JsonObject, key: string, value: JsonValue): void => {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
};

/** A record by id, never one of Object's own keys. */
const recordOf = (records: Records, id: JsonValue | undefined): SbdRecord | null =>
  typeof id === 'string' && Object.hasOwn(records, id) ? (records[id] ?? null) : null;

/** A target's fields as a version 1 file maps them onto the record's props; any other is kept as `target_<name>`. */
const TARGET_MAPPED = new Map([
  ['id', 'target_id'],
  ['type', 'target_type'],
  ['label', 'target_label'],
  ['updated_at', 'target_updated_at'],
]);

/**
 * Whether the copy's own entry in the project's list holds: listed, made, not revoked, with departments this version
 * knows. Its departments, from the project's list only, or why the file is refused (as signedChangeFile.ts refuses).
 */
export function copyHolds(
  copies: CopiesRead,
  copyId: string,
  update = 0,
): { ok: true; departments: Department[]; madeAt: string | null; switches: CopySwitches } | { ok: false; refusal: ChangeFileRefusal } {
  if (copies.kind === 'unreadable') return { ok: false, refusal: { kind: 'copies_unreadable' } };
  if (copies.kind !== 'list') return { ok: false, refusal: { kind: 'other_copy' } };
  const entry = copies.copies.find((listed) => listed.copy_id === copyId);
  if (entry === undefined || entry.made !== true) return { ok: false, refusal: { kind: 'other_copy' } };
  const departments = Array.isArray(entry.departments) ? entry.departments.filter((d): d is Department => isDepartment(d)) : [];
  if (departments.length === 0) return { ok: false, refusal: { kind: 'copies_unreadable' } };
  const madeAt = typeof entry.made_at === 'string' ? entry.made_at : null;
  if (entry.revoked_at !== null && entry.revoked_at !== undefined) {
    return { ok: false, refusal: { kind: 'revoked', departments, madeAt } };
  }
  // Sent from an update (D.6b): what the sender held is judged from that update's time (`update_times[update-1]`), and an
  // update the project has no record of (past its count, or with no time) is refused whole.
  if (update > 0) {
    const times = updateTimesOf(entry.update_times);
    const at = times?.[update - 1];
    if (update > updatesOf(entry.updates) || at === undefined || Number.isNaN(Date.parse(at))) return { ok: false, refusal: { kind: 'unknown_update', update } };
    return { ok: true, departments, madeAt: at, switches: copySwitchesOf(entry) };
  }
  // The switches from the project's own entry (D.3b): one listed before them reads as both on.
  return { ok: true, departments, madeAt, switches: copySwitchesOf(entry) };
}

/**
 * The project's department-owned records since a copy was made (D.4d review 2, H1; plan items D.3b; people and their
 * stretches D.3c), from its History, which is append-only: those made since (`made`), and those moved since (`moved`),
 * undo, redo and restore steps included: a gear item whose department changed; a plan item whose plan, kind, icon or
 * camera link changed (what its layer is read from); a person whose `departments` or `role` changed, or who went into
 * or out of the Trash; a stretch whose person changed; or any of them taken away whole. `unknown` when the copy was made
 * can't be read: then none reads as any department's own. A copy held another department's gear as view only, another
 * layer's plan items as no row's, and other people's stretches not at all, so one moved into its department since is
 * never its own: a change to it would set props the copy never held. `logged` (D.3c review, H1) names every stretch the
 * log has ever written, and every record Empty Trash erased: a create naming one of them is never a stretch made in the
 * copy, even once the project no longer holds it.
 */
export interface HeldSince {
  made: ReadonlySet<string>;
  /** Moved since; and (D.3b review, M4) any that was in the Trash when the copy was made: the copy never held it. */
  moved: ReadonlySet<string>;
  /** Every one any step since touched: one none did is as it was then, so one in the Trash now was in it then (M4). */
  touched: ReadonlySet<string>;
  /**
   * Plan items whose state a mark's layer reads changed since (D.3b review, L1): made, moved, taken away, or in or out of
   * the Trash. A mark naming one as its camera may have changed layer with it, so it isn't held.
   */
  cameras: ReadonlySet<string>;
  /**
   * Plans and setups some step since shows in the Trash before it (D.3b round 2), or takes into or out of the Trash
   * (round 3): which of a setup's plans its view reads may have changed, so no item of any plan of that setup is held.
   */
  holders: ReadonlySet<string>;
  /** Every stretch any step ever wrote, and every record whose writes Empty Trash erased (its type unknown), by id. */
  logged: ReadonlySet<string>;
  /**
   * Of `createIds`, those some step at or before the copy was made wrote (D.3c review 3, L1): in the project before the
   * copy, so never made in it, even if a History restore makes the record again since.
   */
  before: ReadonlySet<string>;
  unknown: boolean;
}

/** The name D.4d gave it, when it read gear alone. */
export type GearSince = HeldSince;

/** What heldSince reads when the copy's time can't be read: nothing is anyone's own. */
export const HELD_UNKNOWN: HeldSince = { made: new Set(), moved: new Set(), touched: new Set(), cameras: new Set(), holders: new Set(), logged: new Set(), before: new Set(), unknown: true };
export const GEAR_UNKNOWN = HELD_UNKNOWN;

/** How many ids one read of `logged` asks about at most. */
const LOGGED_SLICE = 500;

/** The ids a copy's file's creates name (D.3c review 2): the only ids heldSince reads `logged` for. */
export const createIdsOf = (file: SignedChangeFile): string[] =>
  file.changes.flatMap((change) => change.ops.flatMap((op) => (op.kind === 'create' && typeof op.target.id === 'string' ? [op.target.id] : [])));

/**
 * The record types whose being a department's own is read as the copy held it (D.3c: people and their stretches; D.7
 * part 2b: folders, and the Assets files among media).
 */
const HELD_TYPES: ReadonlySet<string> = new Set(['gear_item', 'plan_item', 'person', 'availability', 'folder', 'media']);
/**
 * Frames and their scenes (D.3d review): whether the copy held one is read from the first step since alone, so no other
 * row of theirs is read (frames are edited far more than anything else).
 */
const FIRST_STEP_TYPES: readonly string[] = ['shot', 'scene'];

/**
 * Reads the project's History since `madeAt` (the copies entry's `made_at`): every op of a gear item or a plan item in a
 * step later than it. A copy is listed no earlier than the newest step before it, and every step after it is stamped
 * strictly later (copyListedAt and stepAfter in src/core/ops/ops.ts, D.4d review 4), so a step at that very time was
 * before the copy. `logged` is read only for `createIds`, the ids a change file's creates name (D.3c review 2): what a
 * create asks is all it is read for, so a bring-in never scans the whole log for it.
 */
export async function heldSince(file: ProjectFile, madeAt: string | null, createIds: readonly string[], copyId?: string): Promise<HeldSince> {
  if (madeAt === null || Number.isNaN(Date.parse(madeAt))) return HELD_UNKNOWN;
  // The groups that applied this copy's own changes here (D.7 part 2b review round 2, M-b): the one that made a suggestion
  // of this copy approved, by a person or by a trusted bring-in. A folder's or a file's write in one of them is the copy's
  // own, never a move: the copy holds it as it changed it.
  const own = copyId === undefined ? new Set<string>() : await ownApplyGroups(file, copyId, madeAt);
  const changed = (path: string) => `json_extract(o.before, '${path}') IS NOT json_extract(o.after, '${path}')`;
  const rows = await file.query(
    `SELECT o.record_id AS id, o.group_id AS g, o.before IS NULL AS fresh, o.after IS NULL AS gone,
        CASE json_extract(coalesce(o.after, o.before), '$.type')
          WHEN 'gear_item' THEN ${changed('$.props.department')}
          WHEN 'person' THEN (${changed('$.props.departments')} OR ${changed('$.props.role')} OR ${changed('$.trashed_at')})
          WHEN 'availability' THEN ${changed('$.parent_id')}
          WHEN 'folder' THEN (${changed('$.parent_id')} OR ${changed('$.props.department')} OR ${changed('$.props.sharing')} OR ${changed('$.props.sharing_departments')})
          WHEN 'media' THEN (${changed('$.props.folder_id')} OR ${changed('$.props.kind')} OR ${changed('$.parent_id')} OR ${changed('$.props.sharing')} OR ${changed('$.props.sharing_departments')})
          ELSE (${changed('$.parent_id')} OR ${changed('$.props.kind')} OR ${changed('$.props.icon')} OR ${changed('$.props.camera_id')})
        END AS moved,
        json_extract(coalesce(o.after, o.before), '$.type') AS type,
        ${changed('$.trashed_at')} AS live,
        json_extract(o.before, '$.trashed_at') IS NOT NULL AS was_trashed
      FROM ops o JOIN op_groups g ON g.id = o.group_id
      WHERE g.timestamp > ? AND json_extract(coalesce(o.after, o.before), '$.type') IN (${[...HELD_TYPES].map((type) => `'${type}'`).join(', ')})
        AND (json_extract(coalesce(o.after, o.before), '$.type') <> 'media' OR json_extract(coalesce(o.after, o.before), '$.props.kind') IN ('pdf', 'link', 'file'))
      ORDER BY o.seq`,
    [new Date(madeAt).toISOString()],
  );
  const made = new Set<string>();
  const moved = new Set<string>();
  const touched = new Set<string>();
  const cameras = new Set<string>();
  for (const row of rows) {
    const id = String(row.id);
    // The first step since says how it was when the copy was made: its `before`. In the Trash then, it was never held.
    if (!touched.has(id) && Number(row.fresh) !== 1 && Number(row.was_trashed) === 1) moved.add(id);
    touched.add(id);
    if (Number(row.fresh) === 1) made.add(id);
    else if ((row.type === 'folder' || row.type === 'media') && own.has(String(row.g))) {
      // This copy's own change, applied here: not a move.
    } else if (Number(row.gone) === 1 || Number(row.moved) === 1) moved.add(id);
    if (row.type === 'plan_item' && (Number(row.fresh) === 1 || Number(row.gone) === 1 || Number(row.moved) === 1 || Number(row.live) === 1)) cameras.add(id);
  }
  // A frame or a scene: made since, or in the Trash when the copy was made, by its first step since (SQLite gives a bare
  // column the row MIN picked). Moved, trashed and restored since, it was still the copy's.
  for (const row of await file.query(
    `SELECT o.record_id AS id, o.before IS NULL AS fresh, json_extract(o.before, '$.trashed_at') IS NOT NULL AS was_trashed, MIN(o.seq) AS first
      FROM ops o JOIN op_groups g ON g.id = o.group_id
      WHERE g.timestamp > ? AND json_extract(coalesce(o.after, o.before), '$.type') IN (${FIRST_STEP_TYPES.map((type) => `'${type}'`).join(', ')})
      GROUP BY o.record_id`,
    [new Date(madeAt).toISOString()],
  )) {
    const id = String(row.id);
    touched.add(id);
    if (Number(row.fresh) === 1) made.add(id);
    else if (Number(row.was_trashed) === 1) moved.add(id);
  }
  const holders = new Set<string>();
  for (const row of await file.query(
    `SELECT DISTINCT o.record_id AS id FROM ops o JOIN op_groups g ON g.id = o.group_id
      WHERE g.timestamp > ? AND json_extract(coalesce(o.after, o.before), '$.type') IN ('plan', 'setup')
        AND (json_extract(o.before, '$.trashed_at') IS NOT NULL OR json_extract(o.before, '$.trashed_at') IS NOT json_extract(o.after, '$.trashed_at'))`,
    [new Date(madeAt).toISOString()],
  )) {
    holders.add(String(row.id));
  }
  // Every stretch the log ever wrote, before the copy or since, and every record Empty Trash erased (D.3c review, H1).
  const logged = new Set<string>();
  const before = new Set<string>();
  const asked = [...new Set(createIds)];
  // In slices, so no statement holds more values than any SQLite build takes.
  for (let at = 0; at < asked.length; at += LOGGED_SLICE) {
    const slice = asked.slice(at, at + LOGGED_SLICE);
    for (const row of await file.query(
      `SELECT DISTINCT record_id AS id FROM ops
        WHERE record_id IN (${slice.map(() => '?').join(', ')})
          AND coalesce(json_extract(coalesce(after, before), '$.type'), 'availability') = 'availability'`,
      slice,
    )) {
      logged.add(String(row.id));
    }
    for (const row of await file.query(
      `SELECT DISTINCT o.record_id AS id FROM ops o JOIN op_groups g ON g.id = o.group_id
        WHERE o.record_id IN (${slice.map(() => '?').join(', ')}) AND g.timestamp <= ?`,
      [...slice, new Date(madeAt).toISOString()],
    )) {
      before.add(String(row.id));
    }
  }
  return { made, moved, touched, cameras, holders, logged, before, unknown: false };
}

/**
 * The name D.4d gave it, when it read gear alone: the same read, plan items included. It asks about no create's id: a
 * gear item's or a plan item's create never reads `logged` or `before` (only a stretch's does), so none is needed.
 */
export const gearSince = (file: ProjectFile, madeAt: string | null, copyId?: string): Promise<HeldSince> => heldSince(file, madeAt, [], copyId);

/**
 * A create of this copy still pending in the project, or made earlier in this bring-in: by the id it makes. Its
 * department: a gear item's or a `department` record's `department` prop, or (D.3b) the department a plan item would be
 * the own of, as made.
 */
interface PendingCreate {
  suggestionId: string;
  department: JsonValue | undefined;
}

/** A pending create's department as its suggestion's data gives it: the prop, or for a plan item its layer's (D.3b). */
function createdDepartment(records: Records, type: JsonValue | undefined, data: JsonValue | undefined, id: string | null): JsonValue | undefined {
  if (!isObject(data) || !isObject(data.props)) return undefined;
  // D.7 part 2b: a folder's or a file's, the folder it would be made in (a create naming none reads as no department's).
  if (type === 'folder' || type === 'media') {
    const parentId = typeof data.parent_id === 'string' ? data.parent_id : null;
    const owner = type === 'folder' ? folderOwner(records, { id, parentId, props: data.props }) : fileOwner(records, { id, parentId, props: data.props });
    return owner ?? undefined;
  }
  if (type !== 'plan_item') return data.props.department;
  const parentId = typeof data.parent_id === 'string' ? data.parent_id : null;
  return planItemDepartment(records, { id, parentId, props: data.props }) ?? undefined;
}

/** One suggestion's part of an op: the department whose row it is read under (null: none of the copy's), and its data. */
interface Part {
  department: Department | null;
  data: JsonValue;
}

/** The department a record's own `department` prop names, when it is one of the copy's. */
const ownedBy = (value: JsonValue | undefined, departments: readonly Department[]): Department | null =>
  typeof value === 'string' && isDepartment(value) && departments.includes(value) ? value : null;

class Splitter {
  constructor(
    private readonly records: Records,
    private readonly departments: readonly Department[],
    private readonly creates: ReadonlyMap<string, PendingCreate>,
    private readonly since: HeldSince,
    private readonly copyMade: ReadonlySet<string>,
    private readonly switches: CopySwitches,
  ) {}

  /**
   * The department a gear item's, a plan item's or a `department` record's id belongs to: in the project, else a pending
   * create's. A gear item or a plan item in the project is a department's own only when it was that department's when
   * the copy was made and hasn't moved since (its department; a plan item's plan, kind, icon or camera link), or this
   * copy made it, through a create applied here: as the copy held it.
   */
  /** The project these records are, for the folder readers (D.7 part 2b). */
  private projectId(): string | null {
    return recordsOfType(this.records, 'project').find((r) => r.parentId === null)?.id ?? null;
  }

  /** Whether a folder or a file is as the copy held it: in the project then, not moved since, or made by this copy. */
  private heldAsWas(record: SbdRecord): boolean {
    if (this.since.unknown || this.since.moved.has(record.id)) return false;
    if (this.since.made.has(record.id) && !this.copyMade.has(record.id)) return false;
    // In the Trash now and untouched since: in it when the copy was made, so never held.
    return record.trashedAt === null || this.since.touched.has(record.id);
  }

  /**
   * A folder's or a file's department as the copy held it (D.7 part 2b): its own, and every folder above it, as it was
   * when the copy was made or as this copy made it, so a folder moved into the department's tree since, or a file filed
   * in one, is never the department's own here. Null otherwise, or for one in no department.
   */
  private folderDepartmentOf(record: SbdRecord): Department | null {
    const projectId = this.projectId();
    if (projectId === null || !this.heldAsWas(record)) return null;
    const folderId = record.type === 'folder' ? (record.parentId === projectId ? null : record.parentId) : record.props.folder_id;
    if (folderId !== null) {
      if (typeof folderId !== 'string') return null;
      const chain = folderChain(this.records, projectId, folderId);
      if (chain === null || !chain.every((folder) => this.heldAsWas(folder))) return null;
    }
    const owner = record.type === 'folder' ? folderOwner(this.records, record) : fileOwner(this.records, record);
    return ownedBy(owner, this.departments);
  }

  /**
   * A create's department in a folder (D.7 part 2b): the folder it would be made in (a folder's parent, a file's
   * `folder_id`), as the copy held it, or a pending create of this copy's. A folder made under the project (a root) is
   * none: a copy never makes one.
   */
  private createdInFolder(type: string, data: JsonValue): Department | null {
    if (!isObject(data)) return null;
    const at = type === 'folder' ? data.parent_id : isObject(data.props) ? data.props.folder_id : undefined;
    if (typeof at !== 'string') return null;
    const folder = recordOf(this.records, at);
    if (folder !== null) return folder.type === 'folder' && folder.trashedAt === null ? this.folderDepartmentOf(folder) : null;
    const made = this.creates.get(at);
    return made ? ownedBy(made.department, this.departments) : null;
  }

  private departmentOf(id: JsonValue | undefined): Department | null {
    const record = recordOf(this.records, id);
    if (record?.type === 'folder' || record?.type === 'media') return this.folderDepartmentOf(record);
    if (record?.type === 'gear_item' || record?.type === 'plan_item') {
      if (this.since.unknown || this.since.moved.has(record.id)) return null;
      if (this.since.made.has(record.id) && !this.copyMade.has(record.id)) return null;
      // In the Trash now and untouched since: in it when the copy was made, so never held (review M4).
      if (record.trashedAt !== null && !this.since.touched.has(record.id)) return null;
      // A mark whose camera changed since may have changed layer with it (review L1).
      const camera = record.props.camera_id;
      if (record.type === 'plan_item' && typeof camera === 'string' && this.since.cameras.has(camera)) return null;
      // Its setup, or any plan of its setup, in or out of the Trash at some step since (rounds 2 and 3): not held.
      if (record.type === 'plan_item' && record.parentId !== null) {
        const setupId = recordOf(this.records, record.parentId)?.parentId ?? null;
        const ofSetup = (id: string) => id === record.parentId || (setupId !== null && (id === setupId || (recordOf(this.records, id)?.type === 'plan' && recordOf(this.records, id)?.parentId === setupId)));
        if ([...this.since.holders].some(ofSetup)) return null;
      }
    }
    if (record?.type === 'plan_item') return ownedBy(planItemDepartment(this.records, record), this.departments);
    if (record) return ownedBy(record.props.department, this.departments);
    const made = typeof id === 'string' ? this.creates.get(id) : undefined;
    return made ? ownedBy(made.department, this.departments) : null;
  }

  /**
   * Whether a create's id names a record made in the copy (D.3c review, H1 and L3): a new record this copy's own create
   * made here (applied, `copyMade`, and made since the copy was listed, `made`: review 2, since a Bring back of a held
   * stretch is applied as a restore and names the held id too), whatever the project holds of it now; else one the
   * project never held: not in it now, and no step ever wrote it as a stretch or erased it (`logged`), so it can't be one
   * the project held then or made since.
   */
  private madeInCopy(id: JsonValue | undefined): boolean {
    if (typeof id !== 'string') return false;
    // Never one any step wrote at or before the copy was made (review 3): a History restore can make a held one again.
    if (this.since.before.has(id)) return false;
    if (this.copyMade.has(id) && this.since.made.has(id)) return true;
    return !this.since.unknown && recordOf(this.records, id) === null && !this.since.logged.has(id) && !this.since.touched.has(id) && !this.since.made.has(id);
  }

  /**
   * The first of the copy's departments whose own person this is, as the copy held them (D.3c): live, in the project when
   * the copy was made, and no step since changed their departments or role, trashed or removed them. Else null.
   */
  private personDepartment(id: JsonValue | undefined): Department | null {
    const person = recordOf(this.records, id);
    if (person?.type !== 'person' || person.trashedAt !== null) return null;
    if (this.since.unknown || this.since.moved.has(person.id) || this.since.made.has(person.id)) return null;
    return this.departments.find((department) => isOwnPerson(person.props, department)) ?? null;
  }

  /**
   * A stretch's department (D.3c): its person's, as the copy held them, for a stretch the copy held (in the project and
   * out of the Trash when the copy was made, under the same person since) or this copy made; a pending create's, as it
   * came in. Else null.
   */
  private stretchDepartment(id: JsonValue | undefined): Department | null {
    const stretch = recordOf(this.records, id);
    if (stretch === null) {
      const made = typeof id === 'string' ? this.creates.get(id) : undefined;
      return made ? ownedBy(made.department, this.departments) : null;
    }
    if (stretch.type !== 'availability' || this.since.unknown || this.since.moved.has(stretch.id)) return null;
    if (this.since.made.has(stretch.id) && !this.copyMade.has(stretch.id)) return null;
    if (stretch.trashedAt !== null && !this.since.touched.has(stretch.id)) return null;
    return this.personDepartment(stretch.parentId);
  }

  /**
   * An op's parts: one per department that owns some of it, then what none of them owns. A part that sets a field the
   * copy never held under its switches, as the project recorded them (D.3b, copySendsProp), is outside, whole.
   */
  parts(op: SignedOp): Part[] {
    return this.ownedParts(op).map((part) =>
      part.department !== null && (!this.rowHolds(op, part.department) || !this.held(op, part.department, part.data)) ? { department: null, data: part.data } : part,
    );
  }

  /**
   * Whether the department's row holds this type and kind at all (D.3c review, L1): a part it doesn't (Cast's or Client's
   * frame ticks, gear or day lines, rows that hold availability alone) is outside, never counted under the copy.
   */
  private rowHolds(op: SignedOp, department: Department): boolean {
    const row = DEPARTMENT_ROWS[`${DEPARTMENT_ROW_PREFIX}${department}`];
    const type = op.target.type;
    const entry = row && typeof type === 'string' ? scopeType(row, type) : null;
    return entry !== null && (entry.kinds as readonly string[]).includes(op.kind);
  }

  /**
   * Whether every field a part's data sets is one D.1's table sent, under the copy's switches as recorded (D.3b), or
   * (D.3c) one its row allows only on the create of a record made in the copy, on such a create: a stretch's note, which
   * the copy held because it made the stretch.
   */
  private held(op: SignedOp, department: Department, data: JsonValue): boolean {
    if (!isObject(data) || !isObject(data.props)) return true;
    const type = op.target.type;
    if (typeof type !== 'string') return false;
    const madeInCopy = op.kind === 'create' && this.madeInCopy(op.target.id);
    const row = DEPARTMENT_ROWS[`${DEPARTMENT_ROW_PREFIX}${department}`];
    const entry = row ? scopeType(row, type) : null;
    return Object.keys(data.props).every((field) => copySendsProp(type, field, this.switches) || (madeInCopy && entry !== null && scopeField(entry, field)?.madeInCopyOnly === true));
  }

  private ownedParts(op: SignedOp): Part[] {
    const data = op.data ?? {};
    const type = op.target.type;
    if (isObject(data) && Object.keys(data).every((key) => key === 'props' || key === 'before') && op.kind === 'update' && isObject(data.props)) {
      if (type === 'shot' && isObject(data.props.department_status)) return this.statusParts(data.props, isObject(data.before) ? data.before : null, this.frameHeld(op.target.id));
      if (type === 'shoot_day' && Array.isArray(data.props.gear_ids)) return this.lineParts(op.target.id, data.props, isObject(data.before) ? data.before : null);
    }
    if (type === 'availability') {
      // A new stretch is its person's; one naming a stretch the project holds (a Bring back, an update, a trash) is read as
      // that stretch, and comes back only under the person it was under (never moved to another).
      const stored = recordOf(this.records, op.target.id);
      if (op.kind === 'create' && stored === null) {
        // Gone from the project: a new stretch only when the copy made it (H1); one the project held, made itself or
        // erased is outside, so it can't come back under another person with a note the copy never held.
        if (!this.madeInCopy(op.target.id)) return [{ department: null, data }];
        return [{ department: isObject(data) ? this.personDepartment(data.parent_id) : null, data }];
      }
      if (op.kind === 'create' && (stored?.type !== 'availability' || !isObject(data) || data.parent_id !== stored.parentId)) return [{ department: null, data }];
      return [{ department: this.stretchDepartment(op.target.id), data }];
    }
    // A copy's folder move (version 3): judged from the project's records, never the file's word.
    if (type === 'folder' && op.kind === 'reorder') return [{ department: this.moveDepartment(op), data }];
    if (type === 'folder' || type === 'media') {
      // D.7 part 2b: a new folder or link is the department's whose folder it is made in; one naming a record the project
      // holds is read as that record, as the copy held it.
      const stored = recordOf(this.records, op.target.id);
      const pending = typeof op.target.id === 'string' ? this.creates.get(op.target.id) : undefined;
      const department =
        stored === null
          ? op.kind === 'create'
            ? this.createdInFolder(type, data)
            : // A change to what a create of this copy makes, still pending: that create's department.
              ownedBy(pending?.department, this.departments)
          : stored.type === type
            ? this.departmentOf(op.target.id)
            : null;
      // A folder's Trash takes everything below it: each must be the department's own as the copy held it, or the whole
      // trash is outside.
      const projectId = this.projectId();
      if (type === 'folder' && op.kind === 'trash' && department !== null && projectId !== null && typeof op.target.id === 'string') {
        const swept = trashFolder(this.records, projectId, op.target.id).flatMap((change) => (change.kind === 'trash' && change.id !== op.target.id ? [change.id] : []));
        if (swept.some((id) => this.departmentOf(id) !== department)) return [{ department: null, data }];
      }
      return [{ department, data }];
    }
    if (type === 'gear_item' || type === 'department' || type === 'plan_item') {
      // A create of a new id is the department its fields give (a plan item's: the layer and plan it would be made in);
      // one naming a record the project holds (a Bring back of an item in the Trash) is read as that record, since the
      // copy was made.
      const held = recordOf(this.records, op.target.id)?.type === type;
      const made = op.kind === 'create' && !held ? createdDepartment(this.records, type, data, typeof op.target.id === 'string' ? op.target.id : null) : undefined;
      const department = op.kind === 'create' && !held ? ownedBy(made, this.departments) : this.departmentOf(op.target.id);
      // A plan item's Trash takes others with it (a wall's doors and windows, a camera's later positions): each must be
      // this department's own as the copy held it too, or the whole trash is outside (review H1).
      if (type === 'plan_item' && op.kind === 'trash' && department !== null && typeof op.target.id === 'string') {
        const swept = trashPlanItemsChanges(this.records, [op.target.id]).flatMap((change) => (change.kind === 'trash' && change.id !== op.target.id ? [change.id] : []));
        if (swept.some((id) => this.departmentOf(id) !== department)) return [{ department: null, data }];
      }
      return [{ department, data }];
    }
    return [{ department: null, data }];
  }

  /**
   * The department a copy's folder move is under (docs/SBD_FORMAT.md, "A move", "To build, brought in"), else null
   * (outside the scope): the folder (no root), its parent as the project holds it and the folder `parent_id` names must
   * each be ONE department's own as the copy held it, and so must the whole moved subtree (movedSubtree). A folder this
   * copy made whose create is still pending is that create's department (its parent judged held as the create was); a
   * new parent a pending create of this copy makes, likewise.
   */
  private moveDepartment(op: SignedOp): Department | null {
    const projectId = this.projectId();
    const id = op.target.id;
    const newParentId = isObject(op.data) ? op.data.parent_id : undefined;
    if (projectId === null || typeof id !== 'string' || typeof newParentId !== 'string') return null;
    const stored = recordOf(this.records, id);
    let department: Department | null;
    if (stored === null) department = ownedBy(this.creates.get(id)?.department, this.departments);
    else {
      if (stored.type !== 'folder' || stored.trashedAt !== null || isRootFolder(stored, projectId)) return null;
      department = this.departmentOf(id);
      if (department === null) return null;
      const oldParent = recordOf(this.records, stored.parentId);
      if (oldParent === null || !this.heldFolder(oldParent, department, projectId)) return null;
      if (!this.subtreeHeld(stored, department, projectId)) return null;
    }
    if (department === null) return null;
    const newParent = recordOf(this.records, newParentId);
    if (newParent === null) return ownedBy(this.creates.get(newParentId)?.department, this.departments) === department ? department : null;
    return this.heldFolder(newParent, department, projectId) ? department : null;
  }

  /**
   * A live folder the department's copy held as its own, and still carries itself (Sensitive for another department:
   * never). What else hangs below a parent is no part of the move, so an odd chain elsewhere in it doesn't count here.
   */
  private heldFolder(folder: SbdRecord, department: Department, projectId: string): boolean {
    if (folder.type !== 'folder' || folder.trashedAt !== null || this.departmentOf(folder.id) !== department) return false;
    return subtreeReachRead(this.records, projectId, folder).reach.get(department)?.has(folder.id) === true;
  }

  /**
   * Whether the moved folder and its whole subtree are the department's own as the copy held them: nothing in the Trash
   * (a file whose holder is, too), no script, picture, video or issued call sheet's PDF (a copy never receives one as a
   * file of its folders), nothing on an odd holder chain, nothing Sensitive for another department, and nothing put there
   * or moved since the copy was made (departmentOf, from History).
   */
  private subtreeHeld(folder: SbdRecord, department: Department, projectId: string): boolean {
    const read = subtreeReachRead(this.records, projectId, folder);
    const reach = read.reach.get(department);
    if (read.odd || reach?.has(folder.id) !== true) return false;
    const { folders, media } = movedSubtree(this.records, folder.id);
    return [...folders, ...media].every((record) => record.trashedAt === null && reach.has(record.id) && this.departmentOf(record.id) === department);
  }

  /**
   * Whether a frame is one the copy held (D.3d review): in the project when the copy was made, out of the Trash then and
   * under a scene out of it then (by each one's first step since: `moved` names one in the Trash then, `made` one made
   * since), and live now. Moved to another scene, or trashed and restored since, it is still the one the copy held. Its
   * ticks and notes come back only to such a frame, so a forged change can't reach one the copy never had.
   */
  private frameHeld(id: JsonValue | undefined): boolean {
    const frame = recordOf(this.records, id);
    if (frame?.type !== 'shot' || frame.trashedAt !== null || this.since.unknown) return false;
    if (this.since.moved.has(frame.id) || this.since.made.has(frame.id)) return false;
    const scene = recordOf(this.records, frame.parentId);
    if (scene === null) return false;
    if (this.since.moved.has(scene.id)) return false;
    // A scene in the Trash now that no step since touched was in it when the copy was made.
    return scene.trashedAt === null || this.since.touched.has(scene.id);
  }

  /**
   * A frame's status: each of the copy's departments' entries a part of its own, on a frame the copy held (`held`); every
   * other field and entry the rest, and the whole of it on a frame the copy never held.
   */
  private statusParts(props: JsonObject, before: JsonObject | null, held: boolean): Part[] {
    const own = new Map<Department, { status: JsonObject; was: JsonObject }>();
    const rest: { props: JsonObject; before: JsonObject } = { props: {}, before: {} };
    const restStatus: JsonObject = {};
    const restWas: JsonObject = {};
    const status = isObject(props.department_status) ? props.department_status : {};
    const was = before !== null && isObject(before.department_status) ? before.department_status : null;
    for (const [key, entry] of Object.entries(status)) {
      const department = held ? ownedBy(key, this.departments) : null;
      if (department === null) {
        define(restStatus, key, entry);
        if (was !== null && Object.hasOwn(was, key)) define(restWas, key, was[key] ?? null);
        continue;
      }
      const part = own.get(department) ?? { status: {}, was: {} };
      define(part.status, key, entry);
      if (was !== null && Object.hasOwn(was, key)) define(part.was, key, was[key] ?? null);
      own.set(department, part);
    }
    if (Object.keys(restStatus).length > 0) {
      define(rest.props, 'department_status', restStatus);
      if (was !== null) define(rest.before, 'department_status', restWas);
    }
    for (const [field, value] of Object.entries(props)) {
      if (field === 'department_status') continue;
      define(rest.props, field, value);
      if (before !== null && Object.hasOwn(before, field)) define(rest.before, field, before[field] ?? null);
    }
    const parts: Part[] = this.inOrder(own).map(([department, part]) => ({
      department,
      data: dataOf({ department_status: part.status }, was === null ? null : { department_status: part.was }, before !== null),
    }));
    if (Object.keys(rest.props).length > 0) parts.push({ department: null, data: dataOf(rest.props, rest.before, before !== null) });
    return parts;
  }

  /**
   * A day's gear list: each of the copy's departments' added and removed lines a part of its own, read against what the
   * sender saw (its `before`, else the list as stored now), each part the list as seen with only its own lines changed;
   * lines of no department of the copy, and every other field, the rest.
   */
  private lineParts(dayId: JsonValue | undefined, props: JsonObject, before: JsonObject | null): Part[] {
    const wanted = Array.isArray(props.gear_ids) ? props.gear_ids : [];
    const stored = recordOf(this.records, dayId)?.props.gear_ids;
    const sawValue = before !== null && Array.isArray(before.gear_ids) ? before.gear_ids : Array.isArray(stored) ? stored : [];
    const saw: readonly JsonValue[] = sawValue;
    const changed = new Map<Department | null, { added: JsonValue[]; removed: JsonValue[] }>();
    const lines = (department: Department | null) => {
      const found = changed.get(department) ?? { added: [], removed: [] };
      changed.set(department, found);
      return found;
    };
    for (const id of wanted) if (!saw.includes(id)) lines(this.departmentOf(id)).added.push(id);
    for (const id of saw) if (!wanted.includes(id)) lines(this.departmentOf(id)).removed.push(id);
    const listFor = (department: Department | null): JsonValue[] => {
      const own = changed.get(department);
      return own ? [...saw.filter((id) => !own.removed.includes(id)), ...own.added] : [...saw];
    };
    const beforeOf = (): JsonObject | null => {
      if (before === null || !Object.hasOwn(before, 'gear_ids')) return null;
      const out: JsonObject = {};
      define(out, 'gear_ids', before.gear_ids ?? null);
      return out;
    };
    const own = new Map([...changed.keys()].filter((d): d is Department => d !== null).map((d) => [d, d]));
    const parts: Part[] = this.inOrder(own).map(([department]) => ({ department, data: dataOf({ gear_ids: listFor(department) }, beforeOf(), before !== null) }));
    const rest: JsonObject = {};
    const restBefore: JsonObject = {};
    if (changed.has(null) || parts.length === 0) {
      define(rest, 'gear_ids', listFor(null));
      const was = beforeOf();
      if (was !== null) define(restBefore, 'gear_ids', was.gear_ids ?? null);
    }
    for (const [field, value] of Object.entries(props)) {
      if (field === 'gear_ids') continue;
      define(rest, field, value);
      if (before !== null && Object.hasOwn(before, field)) define(restBefore, field, before[field] ?? null);
    }
    if (Object.keys(rest).length > 0) parts.push({ department: null, data: dataOf(rest, restBefore, before !== null) });
    return parts;
  }

  /** A map's entries in the copy's departments' order. */
  private inOrder<T>(map: ReadonlyMap<Department, T>): [Department, T][] {
    return this.departments.flatMap((d): [Department, T][] => {
      const found = map.get(d);
      return found === undefined ? [] : [[d, found]];
    });
  }
}

/** An update's data built as data: its props, and its before when the sender gave one. */
function dataOf(props: JsonObject, before: JsonObject | null, hasBefore: boolean): JsonObject {
  const data: JsonObject = {};
  define(data, 'props', props);
  if (hasBefore) define(data, 'before', before ?? {});
  return data;
}

/**
 * A suggestion's props for one part of an op: its kind, target and data as a version 1 suggestion's of the same kind, and
 * what only the bring-in sets. Null when the op's target names a field of the suggestion's own (a file can't set one).
 */
function suggestionProps(
  op: SignedOp,
  data: JsonValue,
  department: Department | null,
  change: { group: string; at: string; author: string },
  file: SignedChangeFile,
  afterSuggestion: string | null,
): Props | null {
  const props: JsonObject = {};
  define(props, 'kind', op.kind);
  for (const [key, value] of Object.entries(op.target)) {
    const mapped = TARGET_MAPPED.get(key);
    const prop = mapped ?? `target_${key}`;
    if (mapped === undefined && KNOWN_PROPS.has(prop)) return null;
    define(props, prop, value);
  }
  define(props, 'author', { name: change.author, role: '' });
  define(props, 'suggested_at', change.at);
  // A trash carries no data in the copy's file; a suggestion's trash reads an empty one.
  define(props, 'data', data);
  define(props, 'status', 'pending');
  define(props, 'source', COPY_SOURCE);
  define(props, 'scope', department === null ? OUTSIDE_SCOPE : `${DEPARTMENT_ROW_PREFIX}${department}`);
  define(props, 'copy_id', file.copyId);
  define(props, 'copy_group', change.group);
  define(props, 'change_file_id', file.id);
  // The update the copy was on when it sent (D.6b's additions): kept only because the project's entry lists it (copyHolds
  // refuses the whole file otherwise), so Restore and apply judges from the project's own time for it, never the file's.
  if (typeof file.update === 'number' && file.update > 0) define(props, 'copy_update', file.update);
  if (afterSuggestion !== null) define(props, 'after_suggestion', afterSuggestion);
  return props;
}

/** The project's suggestions from this copy, by the copy's group: brought in before, whatever their status. */
function copySuggestions(
  records: Records,
  projectId: string,
  copyId: string,
): { byGroup: Map<string, SbdRecord[]>; creates: Map<string, PendingCreate>; copyMade: Set<string> } {
  const byGroup = new Map<string, SbdRecord[]>();
  const creates = new Map<string, PendingCreate>();
  // What this copy's creates made here, applied: made since the copy was, yet the copy's own.
  const copyMade = new Set<string>();
  for (const record of Object.values(records)) {
    if (record.type !== 'suggestion' || record.parentId !== projectId) continue;
    const { props } = record;
    // Only the bring-in writes `source` `copy`: a version 1 file naming this copy's id can never stand in for its changes.
    if (props.source !== COPY_SOURCE || props.copy_id !== copyId || typeof props.copy_group !== 'string') continue;
    const list = byGroup.get(props.copy_group) ?? [];
    list.push(record);
    byGroup.set(props.copy_group, list);
    if (props.kind === 'create' && props.status === 'pending' && typeof props.target_id === 'string') {
      // A stretch's (D.3c) is its scope's: its person's department, as held when it came in.
      const scoped = typeof props.scope === 'string' && props.scope.startsWith(DEPARTMENT_ROW_PREFIX) ? props.scope.slice(DEPARTMENT_ROW_PREFIX.length) : undefined;
      const department =
        props.target_type === 'availability' || props.target_type === 'folder' || props.target_type === 'media' ? scoped : createdDepartment(records, props.target_type, props.data, props.target_id);
      creates.set(props.target_id, { suggestionId: record.id, department });
    }
    if (props.kind === 'create' && props.status === 'approved' && typeof props.created_id === 'string') copyMade.add(props.created_id);
  }
  return { byGroup, creates, copyMade };
}

/**
 * A folder move whose folder is no pending create's but whose new parent is (S7): it waits on that create. When both are
 * pending the moved folder's create is named, and Apply reads the new parent's from the copy's pending suggestions.
 */
function moveWaitsOn(op: SignedOp, creates: ReadonlyMap<string, PendingCreate>): string | null {
  if (op.kind !== 'reorder' || !isObject(op.data) || typeof op.data.parent_id !== 'string') return null;
  return creates.get(op.data.parent_id)?.suggestionId ?? null;
}

const hasMark = (record: SbdRecord): boolean => record.props.withdrawn_at !== undefined && record.props.withdrawn_at !== null;

/**
 * Bring-in's change list for a copy's file already read and verified (readSignedChangeFile), under the departments the
 * project's own `copies` entry lists for it (copyHolds): a create a suggestion, placed after the project's suggestions,
 * and the withdrawn marks set or taken off. Pure: the caller writes it as one op group, with copyStillHolds beside it.
 */
export function copyBringInChanges(
  records: Records,
  projectId: string,
  file: SignedChangeFile,
  departments: readonly Department[],
  since: HeldSince,
  switches: CopySwitches = BOTH_SWITCHES_ON,
): CopyBroughtIn {
  const ordered = DEPARTMENTS.filter((d) => departments.includes(d));
  const empty = file.changes.length === 0 && (file.undone ?? []).length === 0;
  const none = (refusal?: ChangeFileRefusal): CopyBroughtIn => ({
    changes: [],
    added: 0,
    already: 0,
    withdrawn: 0,
    sentAgain: 0,
    alreadyWithdrawn: 0,
    departments: [...ordered],
    empty,
    applied: 0,
    appliedTrashes: [],
    ...(refusal ? { refusal } : {}),
  });
  // A copy listed with no department this version knows can't be read under any row.
  if (ordered.length === 0) return none({ kind: 'copies_unreadable' });
  const { byGroup, creates, copyMade } = copySuggestions(records, projectId, file.copyId);
  const splitter = new Splitter(records, ordered, creates, since, copyMade, switches);
  const keys = Object.values(records)
    .filter((record) => record.parentId === projectId && record.type === 'suggestion')
    .map((record) => record.sortKey);
  let key: string | null = null;
  const made: Change[] = [];
  const marks: Change[] = [];
  const under = new Set<Department>();
  let already = 0;
  let sentAgain = 0;
  for (const [position, change] of file.changes.entries()) {
    const known = byGroup.get(change.group);
    if (known !== undefined) {
      already += 1;
      // Sent again (a redo in the copy): its withdrawn mark comes off.
      for (const record of known) {
        if (!hasMark(record)) continue;
        marks.push({ kind: 'update', id: record.id, unset: ['withdrawn_at'] });
        sentAgain += 1;
      }
      continue;
    }
    for (const op of change.ops) {
      const targetId = op.target.id;
      // A create makes a record under the copy's id: only one shaped as every record's id is (M1), else the file is refused.
      if (op.kind === 'create' && !(typeof targetId === 'string' && RECORD_UUID.test(targetId))) return none({ kind: 'bad_field', at: { in: 'change', position: position + 1 } });
      const waitsOn = op.kind !== 'create' && typeof targetId === 'string' ? (creates.get(targetId)?.suggestionId ?? moveWaitsOn(op, creates)) : null;
      for (const part of splitter.parts(op)) {
        const { department } = part;
        const props = suggestionProps(op, part.data, department, change, file, waitsOn);
        if (props === null) return none({ kind: 'bad_field', at: { in: 'change', position: position + 1 } });
        if (made.length >= MAX_COPY_SUGGESTIONS) return none({ kind: 'too_many_copy' });
        const id = crypto.randomUUID();
        key = (key === null ? null : keyAfter(key)) ?? keyAfterKeys(key === null ? keys : [...keys, key]);
        made.push({ kind: 'create', record: { id, type: 'suggestion', parentId: projectId, sortKey: key, props } });
        if (department !== null) under.add(department);
        // A later change to what this one makes waits for it.
        if (op.kind === 'create' && typeof targetId === 'string') {
          creates.set(targetId, { suggestionId: id, department: part.department ?? undefined });
        }
      }
    }
  }
  // Undone in the copy since: every suggestion of that group from this copy is marked, once.
  let withdrawn = 0;
  let alreadyWithdrawn = 0;
  for (const group of file.undone ?? []) {
    const known = byGroup.get(group) ?? [];
    if (known.length > 0 && known.every(hasMark)) alreadyWithdrawn += 1;
    for (const record of known) {
      if (hasMark(record)) continue;
      marks.push({ kind: 'update', id: record.id, stamp: ['withdrawn_at'] });
      withdrawn += 1;
    }
  }
  return {
    changes: [...made, ...marks],
    added: made.length,
    already,
    withdrawn,
    sentAgain,
    alreadyWithdrawn,
    departments: under.size > 0 ? ordered.filter((d) => under.has(d)) : [...ordered],
    empty,
    applied: 0,
    appliedTrashes: [],
  };
}

/**
 * A trusted copy's file brought in (D.5b): the bring-in's changes, and in the same group each change new in this file
 * applied, in the file's order, against the records as the earlier changes of this file leave them, when it passes the
 * strict rule Apply the rest uses (no flag at all). The suggestions it makes go into a working copy of the records first,
 * pending; each is reviewed there in turn, and what an applied one writes is folded back in (applyToRecords, the write's
 * own function), so a create, then an update of what it made, both apply. An applied one's suggestion is made applied in
 * its one op: approved, decided by `by`, `created_id` for a create, `decided_at` the group's own time (its stamp). What
 * doesn't pass stays pending, for a person: outside the scope, a target in the Trash, a change since (a trash of a record
 * this same file changed first, whose "since" is this bring-in's own write), and the rest. Changes brought in before, and
 * the withdrawn marks, are as the untrusted bring-in has them. Pure.
 */
export function trustedBringIn(
  records: Records,
  projectId: string,
  broughtIn: CopyBroughtIn,
  decision: { by: string; slate: SlateNumbers },
  { incremental = true }: { incremental?: boolean } = {},
): CopyBroughtIn {
  const made = broughtIn.changes.filter((change): change is Extract<Change, { kind: 'create' }> => change.kind === 'create' && change.record.type === 'suggestion');
  if (broughtIn.refusal || made.length === 0) return broughtIn;
  const rest = broughtIn.changes.filter((change) => !made.includes(change as Extract<Change, { kind: 'create' }>));
  // Later than every write in the project, so a record this file's own changes write reads as written after what any of
  // its later changes saw, as the group's own time will.
  let newest = Date.now();
  for (const record of Object.values(records)) newest = Math.max(newest, Date.parse(record.updatedAt) || 0, Date.parse(record.createdAt) || 0);
  const at = new Date(newest + 1).toISOString();
  // One working copy, written in place change by change (writeInPlace keeps its indexes true): a new object per change
  // took seconds on a large project. `incremental: false` makes a new one each time, for the test that pins them equal.
  let working = applyToRecords(records, made, at, decision.by).records;
  const writes: Change[] = [];
  const decided = new Map<string, Props>();
  const appliedTrashes: string[] = [];
  // What this file's applied changes wrote, by id, and the parents of what they wrote (review 1): a trash or a reorder of
  // one of them, or of what holds one, stays pending, whatever times the file gives.
  const written = new Set<string>();
  const holders = new Set<string>();
  /** The folders files this file's applied changes wrote are filed in (`folder_id`). */
  const filed = new Set<string>();
  const atTime = Date.parse(at);
  for (const create of made) {
    const id = create.record.id;
    if (id === undefined) continue;
    const props = create.record.props ?? {};
    // A copy's folder move (version 3) applies on import with its other changes when it has no flag at all; a move of a
    // folder this same file wrote first, or of a folder holding one, stays pending, as a trash does (docs/SBD_FORMAT.md,
    // "A move", "trusted or reviewed").
    if (props.kind === 'reorder' || props.kind === 'trash') {
      const target = typeof props.target_id === 'string' ? props.target_id : '';
      if (written.has(target) || holders.has(target)) continue;
      if (props.kind === 'reorder' && filed.has(target)) continue;
    }
    if (props.kind === 'trash') {
      // A "since" time later than this bring-in (a copy's clock ahead, or a time made up) reads as changed since.
      const since = typeof props.target_updated_at === 'string' ? Date.parse(props.target_updated_at) : Number.NaN;
      if (Number.isNaN(since) || since > atTime) continue;
    }
    // Since it came in, only this group has written, which is this copy's own (D.7 part 2b review round 3, M-a).
    const review = reviewSuggestion(working, projectId, id, decision.slate, 'full', NOTHING_FOREIGN);
    if (!review?.canApply || review.flags.length > 0) continue;
    const { changes } = applySuggestionChanges(working, projectId, id, decision, NOTHING_FOREIGN);
    if (changes === null) continue;
    const own = changes.filter((change) => change.kind !== 'update' || change.id !== id);
    // A move reads its subtree by `folder_id` too (docs/SBD_FORMAT.md, "A move"): a file this file changed, filed in a
    // folder before the change or after it, makes a move of that folder wait. A trash keeps its own rule, by parent.
    const filedIn = (target: string | undefined) => {
      const folderId = target === undefined ? undefined : working[target]?.props.folder_id;
      if (typeof folderId === 'string') filed.add(folderId);
    };
    for (const change of own) filedIn(change.kind === 'create' ? change.record.id : change.id);
    if (incremental) {
      const after = recordsAfter(working, changes, at, decision.by);
      writeInPlace(working, after.written);
    } else working = applyToRecords(working, changes, at, decision.by).records;
    for (const change of own) {
      const target = change.kind === 'create' ? change.record.id : change.id;
      if (target === undefined) continue;
      filedIn(target);
      written.add(target);
      const parent = working[target]?.parentId;
      if (typeof parent === 'string') holders.add(parent);
    }
    const set: Props = { status: 'approved', decided_by: decision.by };
    if (review.createdId !== null) set.created_id = review.createdId;
    decided.set(id, set);
    writes.push(...own);
    if (props.kind === 'trash' && typeof props.target_type === 'string') appliedTrashes.push(props.target_type);
  }
  if (decided.size === 0) return broughtIn;
  const creates = made.map((create): Change => {
    const set = create.record.id === undefined ? undefined : decided.get(create.record.id);
    return set === undefined ? create : { ...create, record: { ...create.record, props: { ...create.record.props, ...set } }, stamp: ['decided_at'] };
  });
  return { ...broughtIn, changes: [...creates, ...writes, ...rest], applied: decided.size, appliedTrashes };
}

/** Bringing a copy's file into an open file: what it did, or why it was refused (nothing written). */
export type CopyBringInResult = { ok: true; broughtIn: CopyBroughtIn } | { ok: false; refusal: ChangeFileRefusal };

/**
 * Brings a copy's file, read and verified already, into an open project file as one op group: `copies` read again, the
 * copy checked again, and the guard written in the same transaction, so a copy revoked meanwhile refuses it whole. For
 * tests and a reader of an open file; the app runs copyBringInChanges inside the store's queue.
 */
export async function bringInCopyFile(file: ProjectFile, projectId: string, read: SignedChangeFile, options: OpOptions & { untrusted?: boolean } = {}): Promise<CopyBringInResult> {
  const held = copyHolds(await copiesOf(file), read.copyId, read.update);
  if (!held.ok) return held;
  const records = Object.fromEntries((await loadRecords(file)).map((record) => [record.id, record]));
  const untrusted = copyBringInChanges(records, projectId, read, held.departments, await heldSince(file, held.madeAt, createIdsOf(read), read.copyId), held.switches);
  if (untrusted.refusal) return { ok: false, refusal: untrusted.refusal };
  // A trusted copy's changes that pass the strict rule are applied in the same group (D.5b), held to the trust as read.
  const trust = options.untrusted ? { trusted: false, opId: null } : await copyTrustOf(file, read.copyId);
  const broughtIn = trust.trusted ? trustedBringIn(records, projectId, untrusted, { by: options.author ?? 'local', slate: await loadSlateNumbers(file) }) : untrusted;
  const guards = [copyStillHolds(read.copyId), ...(trust.trusted && trust.opId !== null ? [copyStillTrusted(read.copyId, trust.opId)] : [])];
  if (broughtIn.changes.length > 0) await apply(file, broughtIn.changes, { ...options, alsoWrite: [...(options.alsoWrite ?? []), ...guards] });
  return { ok: true, broughtIn };
}

/** A file of either version brought in by hand: version 1 as bringInChangeFile does, version 2 a copy's. */
export type AnyBringInResult = { version: 1; ok: true; broughtIn: BroughtIn } | { version: 2; ok: true; broughtIn: CopyBroughtIn } | { version: 1 | 2; ok: false; refusal: ChangeFileRefusal };

/**
 * Reads a change file of either version and brings it into an open project file, as Import changes… does: version 1
 * exactly as before, version 2 a copy's. Web Crypto failing (a rejected promise) is a refusal, never a throw.
 */
export async function bringInAnyChangeFile(file: ProjectFile, projectId: string, bytes: Uint8Array, options: OpOptions = {}): Promise<AnyBringInResult> {
  const read = await readAny(bytes, projectId, () => copiesOf(file));
  if (read.version === 2) {
    if (!read.read.ok) return { version: 2, ok: false, refusal: read.read.refusal };
    const done = await bringInCopyFile(file, projectId, read.read.file, options);
    return done.ok ? { version: 2, ok: true, broughtIn: done.broughtIn } : { version: 2, ok: false, refusal: done.refusal };
  }
  if (!read.read.ok) return { version: 1, ok: false, refusal: read.read.refusal };
  const records = Object.fromEntries((await loadRecords(file)).map((record) => [record.id, record]));
  const broughtIn = bringInChanges(records, projectId, read.read.file, await appGroupsEver(file));
  if (broughtIn.refusal) return { version: 1, ok: false, refusal: broughtIn.refusal };
  if (broughtIn.changes.length > 0) await apply(file, broughtIn.changes, options);
  return { version: 1, ok: true, broughtIn };
}

/**
 * readAnyChangeFile, with a failure inside Web Crypto (a rejected promise) read as a file that can't be verified, so it
 * is refused as changed after it was made. A failure to read the project's own list of copies is the project's, and
 * goes on as it is.
 */
export async function readAny(bytes: Uint8Array, projectId: string, copies: () => Promise<CopiesRead>): Promise<AnyChangeFileRead> {
  const list = { failed: false };
  const read = async (): Promise<CopiesRead> => {
    try {
      return await copies();
    } catch (error) {
      list.failed = true;
      throw error;
    }
  };
  try {
    return await readAnyChangeFile(bytes, projectId, read);
  } catch (error) {
    if (list.failed) throw error;
    return { version: 2, read: { ok: false, refusal: { kind: 'tampered' } } };
  }
}
