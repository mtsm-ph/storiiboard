import { t, type MessageKey } from '../i18n';
import { breakdownChange } from '../ops/breakdownEdits';
import { callsheetNoteChange, departmentCallChange, personTimeChange } from '../ops/callsheetEdits';
import { dayChange, scheduleFrames } from '../ops/dayEdits';
import { frameNoteChange, frameTickChange } from '../ops/departmentStatusEdits';
import { gearListChange, newGearItem } from '../ops/gearEdits';
import type { Change } from '../ops/ops';
import { keyAfterKeys } from '../ops/order';
import { placePlanItemChange, trashPlanItemsChanges, unreadableAfter } from '../ops/planEdits';
import { iconGroup, iconIdOf, trashedWithWall } from './plan';
import { markOwner, ownerMarks, planScene, trashedWithCamera } from './planBlocking';
import { cameraSetupFrames, itemSetupId, linkFrameChanges, showFrameChanges, unlinkFrameChanges } from './planCamera';
import { liveNamed, namedRecordCreate, sceneCharactersChange } from '../ops/revisionEdits';
import {
  addNoteChanges,
  addSceneChanges,
  addShot,
  beforeIdAfter,
  boardScene,
  leavesLockedScene,
  moveItem,
  START_OF_SCENE,
  trashScene,
  trashShot,
} from '../ops/storyboardEdits';
import type { FolderHistory } from '../ops/copyHistory';
import { canMoveFolder, moveFolder, newFolder, trashFolder } from '../ops/folderEdits';
import { addStretch, isStretch, removeStretch, stretchOf } from './availability';
import { DEPARTMENTS, type Department } from './department';
import { folderDepartment, folderDepth, isInSubtree, isRootFolder, MAX_FOLDER_DEPTH, movedSubtree } from './folder';
import { keptFor, recordsOfType } from './recordIndex';
import { subtreeReachRead } from './sharing';
import { breakdownListOf, sameLine, withLines } from './breakdown';
import { noteOf } from './departmentStatus';
import { dayCallsheet } from './callsheet';
import type { JsonValue, SbdRecord } from './record';
import { isClockTime } from './shootDay';
import { NO_SLATE_NUMBERS, type SlateNumbers } from './shotNumbers';
import { sceneLabel, shotFields } from './storyboard';
import {
  ASSISTANT_SCOPE,
  DEPARTMENT_ROW_PREFIX,
  DEPARTMENT_ROWS,
  isPersonTimeKey,
  isSuggestionKind,
  OWN_NOTE,
  OWN_TICKS,
  PERSON_TIME_KEYS,
  rowOwns,
  SCRIPT_REVISION,
  SCRIPT_REVISION_SCOPE,
  sceneWithNumber,
  scopeField,
  scopeType,
  type OwnedRecord,
  type PersonTimeKey,
  type ScopeField,
  type ScopeRow,
  type ScopeType,
  type SuggestionKind,
  type ValueProblem,
} from './suggestionScope';

// A suggestion (7.0, docs/SBD_FORMAT.md "Change files"): what one would do to the project and whether it still can.
// A `suggestion` record comes from a change file or the assistant, so everything in it is untrusted: it is read here
// bounded and rebuilt clean, as a settings preset is, before anything is shown or written. Pure (no page, no storage),
// so 7.5's server reads suggestions with the same code.
//
// Apply only does what a person could do by hand, with the same edit the UI makes (src/core/ops: storyboardEdits,
// dayEdits, gearEdits, callsheetEdits), never a copy of one: a frame added by a suggestion is numbered, placed and keyed
// exactly as one added on the board; a gear list changes by the Gear picker's adds and removes; a call sheet by its own
// per-key edits. Where a suggestion names several fields, the edits a person would make one after another are folded
// into one op on the record (foldEdits). A placement the app can't make by hand (a scene before the board's first) is
// flagged "can't be applied", never made by an edit of its own. The engine (src/core/ops/suggestions.ts) adds the
// suggestion's own update and writes the group.
//
// The engine's core, proposedChange, takes a proposal (kind, target, data) and a scope row: the departments' changes
// (D.4d) are read under their own rows by the same engine.

type Records = Readonly<Record<string, SbdRecord>>;

export const SUGGESTION_STATUSES = ['pending', 'approved', 'rejected'] as const;
export type SuggestionStatus = (typeof SUGGESTION_STATUSES)[number];

/** The source of a suggestion made in this app (7.8, Suggest coverage), beside a change file's `change_file` and the assistant's `mcp`. */
export const APP_SOURCE = 'app';

/**
 * The source of a department copy's change, brought in from its signed change file (D.4d). Only the copy's bring-in
 * (src/core/ops/copyBringIn.ts) writes it: a version 1 file can never set `source` (its reader writes it).
 */
export const COPY_SOURCE = 'copy';

/** Who made it, copied from the change file's `people`: never contact details. */
export interface SuggestionAuthor {
  name: string;
  role: string;
  personId: string | null;
}

/** A suggestion's `data`, read for its kind. Field maps are Maps, so no key (`__proto__`) can reach an object's prototype. */
export type SuggestionData =
  | { kind: 'trash' }
  | { kind: 'update'; props: ReadonlyMap<string, JsonValue>; before: ReadonlyMap<string, JsonValue> }
  | { kind: 'create'; type: string; parentId: string | null; afterId: string | null; props: ReadonlyMap<string, JsonValue> }
  | { kind: 'reorder'; parentId: string | null; afterId: string | null };

export interface Suggestion {
  id: string;
  /** Null for a kind this version doesn't know: `kindName` says which. */
  kind: SuggestionKind | null;
  kindName: string;
  /** Null for a status this version doesn't know. */
  status: SuggestionStatus | null;
  /** The record it acts on; for a call sheet, its day; null for a `create`. */
  targetId: string | null;
  targetType: string;
  /** As the suggester saw it: "SC 04 · 4B". Text to show as text. */
  targetLabel: string;
  targetUpdatedAt: string | null;
  source: string;
  /**
   * The row it names (7.11): null when the record has no `scope` (the assistant's row), `script_revision` for a
   * revised script's, any other value as text ('?' for one that isn't text), flagged outside the scope.
   */
  scope: string | null;
  changeFileId: string | null;
  author: SuggestionAuthor;
  note: string;
  suggestedAt: string | null;
  decidedBy: string;
  decidedAt: string | null;
  /** For an applied `create`: the record it made. */
  createdId: string | null;
  /**
   * For a `create` whose parent is another `create` of the same file: that suggestion's id. For a copy's update or trash
   * whose target a pending `create` of the same copy makes (D.4d): that create's id.
   */
  afterSuggestion: string | null;
  /** A copy's (D.4d): the copy it came from, and the copy's op group it was part of. Null otherwise. */
  copyId: string | null;
  copyGroup: string | null;
  /** A copy's (D.4d): when the copy said it undid that group; null otherwise. */
  withdrawnAt: string | null;
  /** Null when `data` can't be read for its kind (`dataProblem` names the field). */
  data: SuggestionData | null;
  dataProblem: string | null;
  /** Props of the record, or keys of its data, this version doesn't know: kept as they are, never applied. */
  unknown: string[];
}

/** Every flag a suggestion can carry. Only `changed_since`, `no_change` and an `after` that's gone leave Apply open. */
export type SuggestionFlag =
  /** Applied or rejected already. */
  | { kind: 'decided'; status: SuggestionStatus }
  /** A kind or a field this version doesn't know: kept as it is, never applied or dropped. */
  | { kind: 'newer'; what: 'kind' | 'field'; name: string }
  /**
   * A kind, type or field the scope row doesn't allow, or (D.3, a department's row) a record that isn't the
   * department's own, as it is or as the change would leave it: kept, listed as refused, never applied.
   */
  | { kind: 'outside_scope'; what: 'kind' | 'type' | 'field' | 'record' | FolderRefusal; name: string }
  /**
   * A value that fails its field's check, or data that can't be read: "can't be applied", naming the field. A scene
   * number already taken (7.11) names the number and whether the scene holding it is in the Trash.
   */
  | { kind: 'invalid'; field: string; problem: ValueProblem; number?: string; inTrash?: boolean }
  /** The target or the parent is no longer in the project; for `after` alone, it goes at the end instead. */
  | { kind: 'gone'; what: 'target' | 'parent' | 'after' }
  /**
   * The target or the parent is in the Trash. `restoreFirst` (D.4d): a copy's change, whose words say to restore it from
   * the Trash first (taking an item out of the Trash in a copy is never sent).
   */
  | { kind: 'trashed'; what: 'target' | 'parent'; restoreFirst?: true }
  /** A `create` under another suggestion's new scene, which hasn't been applied yet. */
  | { kind: 'waiting'; on: string }
  /** A copy's update or trash of what a pending `create` of the same copy makes (D.4d): that create, not applied yet. */
  | { kind: 'waiting_create'; on: string }
  /**
   * A copy's change the copy has since undone (D.4d): pending, Apply stays closed and Reject open; `applied`, it was
   * applied before the copy took it back, and the project's History or Trash takes it back by hand.
   */
  | { kind: 'withdrawn'; applied: boolean }
  /** A `create` or `reorder` placed after what another suggestion of the same file adds, not applied yet (7.0 round 2). */
  | { kind: 'waiting_after'; on: string }
  /** A revised script's scene naming a new character or place another suggestion of its group adds, not applied yet (7.11). */
  | { kind: 'waiting_link'; on: string }
  /** A new character or place whose name the project has live already (7.11): Apply makes nothing and links to that one. */
  | { kind: 'existing'; type: 'character' | 'location'; id: string }
  /** Something the app can't do by hand (7.0 round 2), with its own words (flagWords). */
  | { kind: 'cant_apply'; why: CantApply }
  /** A frame can't leave a scene whose shot numbers are locked (unlocking it first frees it). */
  | { kind: 'locked' }
  /** Changed since it was suggested: for an update, field by field with the three values; else the target's time. */
  | { kind: 'changed_since'; fields: readonly ChangedField[] }
  /** The project already reads as suggested: Apply writes only the decision. */
  | { kind: 'no_change' };

/**
 * Why the app can't apply it by hand: a scene before the first live scene on the board (a person adds one after a
 * scene or at the end), a frame on no day onto one while it isn't Need to shoot (the Days tile offers only those, 4.11).
 * `no_edit` was D.3's (a department's change checked only, until D.4d applied them): no review raises it now, and its
 * words stay for a record or a reader that still names it. A copy's create (D.4d) whose id the project holds already:
 * live (`already_there`), or as another kind of item (`id_taken`).
 */
export type CantApply =
  | 'scene_first'
  | 'not_need'
  | 'no_edit'
  | 'already_there'
  | 'id_taken'
  | 'other_setup'
  | 'order_taken'
  | 'trashed_with'
  | 'into_itself'
  | 'too_deep'
  /** A copy's folder move whose folder, or either parent, is in the Trash: never applied, never Restore and apply. */
  | 'move_trashed'
  /** A copy's folder move after which a later move of the same folder from the same copy has been applied. */
  | 'superseded';

/**
 * Why a change to a department's folder is outside the scope beyond its row's own reach (D.7 part 2b, docs/SBD_FORMAT.md
 * "What a department may change in its folder"): a stored or beside file made in the copy (`file`: its bytes can't come
 * back in a change file yet), a change that shares more widely (`wider`), and a folder's trash while it holds what the
 * copy never held (`unseen`). A copy's folder move (docs/SBD_FORMAT.md, "A move"): something in the Trash in the moved
 * subtree (`trash_below`), and the folder, its subtree or either parent written since the move came in (`moved_since`).
 * Each is listed as refused, never applied, trusted or not.
 */
export type FolderRefusal = 'file' | 'wider' | 'unseen' | 'trash_below' | 'moved_since';

export interface ChangedField {
  field: string;
  /** What the suggester saw. */
  then: JsonValue;
  suggested: JsonValue;
  now: JsonValue;
}

const OPEN_FLAGS: ReadonlySet<SuggestionFlag['kind']> = new Set(['changed_since', 'no_change', 'existing']);

/** Whether a flag leaves Apply open: changed since (a person may still apply it), nothing to change, an `after` gone. */
export const flagAllowsApply = (flag: SuggestionFlag): boolean => OPEN_FLAGS.has(flag.kind) || (flag.kind === 'gone' && flag.what === 'after');

// Bounds on what a record's text can be once read: what's shown is cut to these, never the stored value.
const MAX_ID = 100;
const MAX_NAME = 100;
const MAX_LABEL = 200;
const MAX_NOTE = 2000;
const MAX_WORD = 40;
const MAX_TIME = 40;
/** At most this many unknown names are listed, each cut to MAX_WORD. */
const MAX_UNKNOWN = 20;
/** Most fields one update or create may name. */
export const MAX_FIELDS = 50;
/** The bounds above, for the change file's reader (7.1, src/core/storage/changeFile.ts), which refuses a file past them. */
export const SUGGESTION_BOUNDS = { id: MAX_ID, name: MAX_NAME, label: MAX_LABEL, note: MAX_NOTE, word: MAX_WORD, time: MAX_TIME } as const;

const isObject = (value: JsonValue | undefined): value is { [key: string]: JsonValue } => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Text to show: control characters out (line breaks kept with `lines`), and every format character (`\p{Cf}`: bidi
 * overrides and marks, zero-width ones, U+FEFF, tag characters) and the line and paragraph separators U+2028 and U+2029
 * (7.1 round 2), so "Robin\u200BVale" shows as "RobinVale", never as a lookalike of it; trimmed, at most `max` characters.
 */
export function cleanText(value: JsonValue | undefined, max: number, lines = false): string {
  if (typeof value !== 'string') return '';
  // Cut first, so a 10 MB text is never walked whole: room for every character as a surrogate pair, and some to strip.
  const head = value.length > max * 4 ? value.slice(0, max * 4) : value;
  const kept = lines ? head.replace(/[^\P{Cc}\n\t]|[\p{Cf}\u2028\u2029]/gu, '') : head.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, '');
  return Array.from(kept.trim()).slice(0, max).join('').trim();
}

/** An id as stored, or null: text of an id's length, nothing else. */
const idText = (value: JsonValue | undefined): string | null => (typeof value === 'string' && value !== '' && value.length <= MAX_ID ? value : null);
const timeText = (value: JsonValue | undefined): string | null => (typeof value === 'string' && value.length <= MAX_TIME && !Number.isNaN(Date.parse(value)) ? value : null);

/** A suggestion record's props, every one this version reads; the change file's reader (7.1) maps a file onto them. */
export const KNOWN_PROPS: ReadonlySet<string> = new Set([
  'kind',
  'target_id',
  'target_type',
  'target_label',
  'target_updated_at',
  'status',
  'source',
  'change_file_id',
  'author',
  'note',
  'data',
  'suggested_at',
  'decided_by',
  'decided_at',
  'created_id',
  'after_suggestion',
  // 7.11: the row a suggestion is read under; only the app sets it, so a change file naming it is refused whole.
  'scope',
  // D.4d: a department copy's own, set only by its bring-in, so a version 1 file naming one is refused whole as well.
  'copy_id',
  'copy_group',
  'withdrawn_at',
  // D.6b's additions: the update the copy was on when it sent, set only by its bring-in.
  'copy_update',
]);

const DATA_KEYS: Readonly<Record<SuggestionKind, readonly string[]>> = {
  trash: [],
  update: ['props', 'before'],
  create: ['type', 'parent_id', 'after_id', 'props'],
  reorder: ['parent_id', 'after_id'],
};

/** A map of fields, or null past MAX_FIELDS or when it isn't an object. */
function fieldMap(value: JsonValue | undefined): Map<string, JsonValue> | null {
  if (!isObject(value)) return null;
  const entries = Object.entries(value);
  return entries.length > MAX_FIELDS ? null : new Map(entries);
}

/** `null`, or an id: what `parent_id` and `after_id` hold. Undefined when it's something else. */
const placeId = (value: JsonValue | undefined): string | null | undefined => (value === null ? null : (idText(value) ?? undefined));

/**
 * A revised script's update of a scene records the scene's number as it saw it, in `data.at` (Kevin, Dec 8): known only on
 * a `script_revision` update by the app, which reads it to claim the scene (src/features/script/revision.ts); anywhere
 * else it is an unknown key, as before. It is never part of `data` as read, so Apply never writes it.
 */
export const REVISION_AT = 'at';

function readData(
  kind: SuggestionKind,
  value: JsonValue | undefined,
  unknown: string[],
  revision: boolean,
): { data: SuggestionData | null; problem: string | null } {
  if (!isObject(value)) return { data: null, problem: 'data' };
  for (const key of Object.keys(value)) {
    if (DATA_KEYS[kind].includes(key) || (revision && kind === 'update' && key === REVISION_AT)) continue;
    unknown.push(`data.${key}`);
  }
  switch (kind) {
    case 'trash':
      return { data: { kind }, problem: null };
    case 'update': {
      const props = fieldMap(value.props);
      const before = value.before === undefined ? new Map<string, JsonValue>() : fieldMap(value.before);
      if (!props || props.size === 0) return { data: null, problem: 'props' };
      if (!before) return { data: null, problem: 'before' };
      return { data: { kind, props, before }, problem: null };
    }
    case 'create': {
      const props = value.props === undefined ? new Map<string, JsonValue>() : fieldMap(value.props);
      const parentId = placeId(value.parent_id);
      const afterId = value.after_id === undefined ? null : placeId(value.after_id);
      if (typeof value.type !== 'string' || value.type.length > MAX_WORD) return { data: null, problem: 'type' };
      if (parentId === undefined || parentId === null) return { data: null, problem: 'parent_id' };
      if (afterId === undefined) return { data: null, problem: 'after_id' };
      if (!props) return { data: null, problem: 'props' };
      return { data: { kind, type: value.type, parentId, afterId, props }, problem: null };
    }
    case 'reorder': {
      const parentId = placeId(value.parent_id);
      const afterId = value.after_id === undefined ? null : placeId(value.after_id);
      if (parentId === undefined || parentId === null) return { data: null, problem: 'parent_id' };
      if (afterId === undefined) return { data: null, problem: 'after_id' };
      return { data: { kind, parentId, afterId }, problem: null };
    }
  }
}

/**
 * A record's `scope` as read: null when absent, `script_revision` and a department's row (D.4d, `department:wardrobe`)
 * only when stored exactly so, else as text or '?': a value that reads as one only once cleaned is never one.
 */
function scopeOf(value: JsonValue | undefined): string | null {
  if (value === undefined) return null;
  if (value === SCRIPT_REVISION) return SCRIPT_REVISION;
  if (typeof value === 'string' && Object.hasOwn(DEPARTMENT_ROWS, value)) return value;
  const text = cleanText(value, MAX_WORD);
  return text === '' || text === SCRIPT_REVISION || Object.hasOwn(DEPARTMENT_ROWS, text) ? '?' : text;
}

/** A `suggestion` record as this version reads it: bounded and rebuilt clean. Nothing in the record is changed. */
export function readSuggestion(record: SbdRecord): Suggestion {
  const { props } = record;
  const unknown: string[] = Object.keys(props).filter((key) => !KNOWN_PROPS.has(key));
  const kind = isSuggestionKind(props.kind) ? props.kind : null;
  const author = isObject(props.author) ? props.author : {};
  const revision = props.source === APP_SOURCE && props.scope === SCRIPT_REVISION;
  const read = kind ? readData(kind, props.data, unknown, revision) : { data: null, problem: null };
  const status = SUGGESTION_STATUSES.find((s) => s === props.status) ?? null;
  return {
    id: record.id,
    kind,
    kindName: cleanText(props.kind, MAX_WORD),
    status,
    targetId: idText(props.target_id),
    targetType: cleanText(props.target_type, MAX_WORD),
    targetLabel: cleanText(props.target_label, MAX_LABEL),
    targetUpdatedAt: timeText(props.target_updated_at),
    source: cleanText(props.source, MAX_WORD),
    scope: scopeOf(props.scope),
    changeFileId: idText(props.change_file_id),
    author: { name: cleanText(author.name, MAX_NAME), role: cleanText(author.role, MAX_WORD), personId: idText(author.person_id) },
    note: cleanText(props.note, MAX_NOTE, true),
    suggestedAt: timeText(props.suggested_at),
    decidedBy: cleanText(props.decided_by, MAX_NAME),
    decidedAt: timeText(props.decided_at),
    createdId: idText(props.created_id),
    afterSuggestion: idText(props.after_suggestion),
    copyId: idText(props.copy_id),
    copyGroup: idText(props.copy_group),
    withdrawnAt: timeText(props.withdrawn_at),
    data: read.data,
    dataProblem: read.problem,
    unknown: [...new Set(unknown)].slice(0, MAX_UNKNOWN).map((name) => cleanText(name, MAX_WORD) || '?'),
  };
}

// A record read once per record object (7.2): records are never changed in place (each edit makes new ones), so a read
// is good for as long as its record lives. Reviewing a chain of N creates reads each link again for every create after
// it (loopsBack, about N²/2 reads); kept, a read after the first is a lookup. What it hands out is shared: its readers
// never change it.
const kept = new WeakMap<SbdRecord, Suggestion>();

const refuseChange = (): never => {
  throw new TypeError('A kept suggestion is shared: it is never changed');
};

/** A field map no reader can change: a Map's own methods ignore Object.freeze, so they refuse here. */
function frozenMap(map: ReadonlyMap<string, JsonValue>): ReadonlyMap<string, JsonValue> {
  Object.defineProperties(map, { set: { value: refuseChange }, delete: { value: refuseChange }, clear: { value: refuseChange } });
  return Object.freeze(map);
}

/** What keptSuggestion hands out, frozen down to its data's field maps (the values in them are the record's own). */
function frozen(read: Suggestion): Suggestion {
  Object.freeze(read.author);
  Object.freeze(read.unknown);
  const { data } = read;
  if (data?.kind === 'update') {
    frozenMap(data.props);
    frozenMap(data.before);
  } else if (data?.kind === 'create') frozenMap(data.props);
  if (data) Object.freeze(data);
  return Object.freeze(read);
}

/** readSuggestion, kept per record object: the same Suggestion for the same record. Shared, so frozen. */
export function keptSuggestion(record: SbdRecord): Suggestion {
  let read = kept.get(record);
  if (!read) {
    read = frozen(readSuggestion(record));
    kept.set(record, read);
  }
  return read;
}

/**
 * The authors' name when every suggestion shares one (read clean, as text), else null: what a change file brought in is
 * named by (7.1: the status line and History).
 */
export function sharedAuthor(records: readonly SbdRecord[]): string | null {
  const names = new Set(records.map((record) => readSuggestion(record).author.name));
  const [name] = names;
  return names.size === 1 && name !== undefined && name !== '' ? name : null;
}

/** A record by an id from a suggestion: never one of Object's own keys. */
const recordOf = (records: Records, id: string | null): SbdRecord | null => (id !== null && Object.hasOwn(records, id) ? (records[id] ?? null) : null);

/** A live record of `type`. */
const liveOf = (records: Records, id: JsonValue | undefined, type: string): boolean => {
  const record = typeof id === 'string' ? recordOf(records, id) : null;
  return record?.type === type && record.trashedAt === null;
};

/**
 * A value as it reads, for comparing (7.0 round 2): what reads as empty ('', [], {}, null, a missing prop) is null,
 * and a map's keys are sorted, so two values that read the same are the same whatever their key order.
 */
function normal(value: JsonValue | undefined): JsonValue {
  if (value === undefined || value === null || value === '') return null;
  if (Array.isArray(value)) return value.length === 0 ? null : value.map((v) => normal(v));
  if (isObject(value)) {
    const keys = Object.keys(value).sort();
    return keys.length === 0 ? null : Object.fromEntries(keys.map((key) => [key, normal(value[key])]));
  }
  return value;
}

/** Whether two values read the same (normal). */
const same = (a: JsonValue | undefined, b: JsonValue | undefined): boolean => JSON.stringify(normal(a)) === JSON.stringify(normal(b));

/** A value with its maps' keys sorted and nothing else changed: two stored values the same but for key order are one. */
function sorted(value: JsonValue | undefined): JsonValue | undefined {
  if (Array.isArray(value)) return value.map((v) => sorted(v) ?? null);
  if (isObject(value)) return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key]) ?? null]));
  return value;
}
const sameStored = (a: JsonValue | undefined, b: JsonValue | undefined): boolean => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));

/** Whether the target was written after the suggester saw it; a time that can't be read counts as changed. */
const newerThan = (updatedAt: string, seen: string | null): boolean => {
  const at = seen === null ? Number.NaN : Date.parse(seen);
  return Number.isNaN(at) || Date.parse(updatedAt) > at;
};

/**
 * When a target was last written, as a `trash` or `reorder` compares it (7.0 round 2): a scene's is the newest of its
 * own and of what trashing it takes with it (its live frames, notes and setups), so a frame added since counts.
 */
export function lastWritten(records: Records, target: SbdRecord): string {
  if (target.type !== 'scene') return target.updatedAt;
  let newest = target.updatedAt;
  for (const record of Object.values(records)) {
    if (record.parentId !== target.id || record.trashedAt !== null || (record.type !== 'shot' && record.type !== 'note' && record.type !== 'setup')) continue;
    if (Date.parse(record.updatedAt) > Date.parse(newest)) newest = record.updatedAt;
  }
  return newest;
}

/** What a suggestion asks, as the engine takes it: from a suggestion, or (later) a department's change. */
export interface Proposal {
  kind: SuggestionKind;
  targetId: string | null;
  targetType: string;
  targetUpdatedAt: string | null;
  data: SuggestionData;
  /**
   * A department copy's `create` (D.4d): the id the copy gave the record (`target.id`), which Apply makes it with; null
   * when the copy named none. Undefined for any other proposal, whose record gets a new id.
   */
  createId?: string | null;
  /**
   * For a copy's create (D.3c review, H1): whether its record was made in the copy, as the caller read it from more than
   * the records (reviewSuggestion: this copy's own applied create, or the bring-in's verdict). Absent: not, failing closed,
   * so a field the row allows only on such a create (a stretch's note) is outside the scope. D.7 part 2b: a copy's update
   * or move of a folder or a file doesn't read it; it reads `copyMade` instead.
   */
  madeInCopy?: boolean;
  /**
   * D.7 part 2b: for a copy's update or reorder of a folder or a file, the ids this copy made itself and the project hasn't
   * re-shared since (copyMadeIds): only they may go further than they go now. Absent: none.
   */
  copyMade?: ReadonlySet<string>;
  /**
   * A copy's folder trash (D.7 part 2b review round 3, M-a): the folders and files a step other than this copy's own
   * applied changes wrote since it came in, read from the project's History (copyHistory.ts, foreignWritesSince). Absent:
   * not read, and anything written since counts as unseen.
   */
  folderHistory?: FolderHistory;
  /**
   * A copy's (D.3b review, H1): when its suggestion was brought in. What a plan item's Trash takes with it must be as it
   * was then, when the bring-in held it to the copy: anything changed or made since is outside.
   */
  heldUntil?: string;
}

/** What a proposal would write, its flags, and for a `create` the id of the record it would make. */
export interface ProposedChange {
  flags: SuggestionFlag[];
  /** What Apply writes to the project; [] while a flag blocks it. */
  writes: Change[];
  createdId: string | null;
}

/** Each field's check, as flags: outside the row, or a value that fails. */
function checkFields(
  entry: ScopeType,
  props: ReadonlyMap<string, JsonValue>,
  records: Records,
  record: SbdRecord | null,
  flags: SuggestionFlag[],
  day: SbdRecord | null = null,
  creating = false,
  before: ReadonlyMap<string, JsonValue> | null = null,
  parentId: string | null = null,
  madeInCopy = false,
): void {
  for (const [field, value] of props) {
    const rule = scopeField(entry, field);
    // A field given on a create only (7.11: a new scene's number) is outside the scope on an update; one given only on
    // the create of a record made in the copy (D.3c: a stretch's note) is outside it on any other change.
    if (!rule || (rule.createOnly && !creating) || (rule.madeInCopyOnly && !(creating && madeInCopy))) {
      flags.push({ kind: 'outside_scope', what: 'field', name: cleanText(field, MAX_WORD) || '?' });
      continue;
    }
    const saw = before?.get(field);
    const problem = rule.check(value, { records, record, day, ...(saw === undefined ? {} : { before: saw }), ...(creating ? { parentId } : {}) });
    if (problem === 'taken' && typeof value === 'string') {
      flags.push({ kind: 'invalid', field, problem, number: value, inTrash: (sceneWithNumber(records, value)?.trashedAt ?? null) !== null });
    } else if (problem) flags.push({ kind: 'invalid', field, problem });
  }
}

/**
 * Whether an update only adds lines to a scene's breakdown lists (7.7, Phase 7 decision 5: "Apply the rest" only for
 * kinds that add): every field one of the five lists, and every line the suggester saw still in what it suggests.
 */
export function onlyAddsLines(suggestion: Suggestion): boolean {
  const { data } = suggestion;
  if (suggestion.kind !== 'update' || data?.kind !== 'update' || suggestion.targetType !== 'scene' || data.props.size === 0) return false;
  for (const [field, value] of data.props) {
    if (breakdownListOf(field) === null || !Array.isArray(value)) return false;
    const saw = data.before.get(field);
    const sawLines = Array.isArray(saw) ? saw : [];
    if (sawLines.some((line) => typeof line !== 'string' || !value.some((kept) => typeof kept === 'string' && sameLine(kept, line)))) return false;
  }
  return true;
}

/** A time as a call sheet reads it: "HH:MM", else none. */
const sheetTime = (value: JsonValue | undefined): JsonValue => (typeof value === 'string' && isClockTime(value) ? value : null);

/**
 * What a person sees of a field, for changed since (7.0 round 2): a list's live records of its type, in order (what it
 * keeps that isn't one is left out); a call sheet's map, only the keys the suggestion names, each read as the sheet
 * reads it; any other field as stored. `named` is the suggested value. Exported for 7.6's server, whose `before` for a
 * call sheet's map is this (round 5).
 */
export function seen(records: Records, field: string, rule: ScopeField, value: JsonValue | undefined, named: JsonValue): JsonValue {
  const type = rule.listOf;
  if (type !== undefined) return Array.isArray(value) ? value.filter((id) => liveOf(records, id, type)) : [];
  if (rule.byKey && isObject(named)) {
    const map = isObject(value) ? value : {};
    return Object.fromEntries(
      Object.entries(named).map(([key, asked]): [string, JsonValue] => {
        const stored = Object.hasOwn(map, key) ? map[key] : undefined;
        // A department's own ticks on a frame (D.3): the ones named (both for null), each on or off; its note (D.3d)
        // when named, as the Inspector shows it, null for none.
        if (field === 'department_status') {
          const entry = isObject(stored) ? stored : {};
          const own: readonly string[] = OWN_TICKS;
          const ticks = isObject(asked) ? Object.keys(asked).filter((tick) => own.includes(tick)) : own;
          const shown: [string, JsonValue][] = ticks.map((tick) => [tick, Object.hasOwn(entry, tick) && entry[tick] === true]);
          if (isObject(asked) && Object.hasOwn(asked, OWN_NOTE)) shown.push([OWN_NOTE, noteOf(entry[OWN_NOTE]) || null]);
          return [key, Object.fromEntries(shown)];
        }
        // A department's call is a time; a person's entry is their times, the ones named (all three for null).
        if (field !== 'person_times') return [key, sheetTime(stored)];
        const entry = isObject(stored) ? stored : {};
        const keys: readonly string[] = isObject(asked) ? Object.keys(asked) : PERSON_TIME_KEYS;
        return [key, Object.fromEntries(keys.map((k) => [k, sheetTime(Object.hasOwn(entry, k) ? entry[k] : undefined)]))];
      }),
    );
  }
  return value ?? null;
}

/** One edit, worked out from the records as the edits before it in the same Apply left them. */
export type Step = (now: Records) => Change[];

/** A record into the working copy as data, never assigned: an id can't reach the object's prototype, however it is spelled. */
const put = (records: Record<string, SbdRecord>, id: string, record: SbdRecord): void => {
  Object.defineProperty(records, id, { value: record, enumerable: true, writable: true, configurable: true });
};

/**
 * The edits a person would make one by one, folded into one op per record they write (7.0 round 2): each is the app's
 * own edit (the Inspector's set, the Days tile's, the Gear picker's, the call sheet's per key), run on the records the
 * edits before it left, so what they write together is exactly what they'd write in turn; then each record gets one
 * op, its create or its update. Nothing is written for a record that reads as it was but for key order. A change of
 * any other kind (a move, a trash) throws (7.0 round 3): folding it would lose it, so a step that makes one can't be
 * added here without folding it first. So does a create with no id, a stamped update and an update to a record that
 * isn't there (7.0 round 4): nothing a step writes is lost without a word.
 */
export function foldEdits(records: Records, steps: readonly Step[]): Change[] {
  // Each step reads a records object of its own (7.4 round 2): readers keep what they read per records object
  // (recordIndex), so one changed in place after a step read it would hand the next step a stale index. The changes a
  // step makes wait beside the records it read, and go into a fresh copy only when another step is to read them (D.5b
  // review: a copy of every record per edit was the whole cost of an Apply on a large project, and the last step's
  // changes are never read by a step).
  let now: Records = records;
  let waiting = new Map<string, SbdRecord>();
  const read = (id: string): SbdRecord | null => waiting.get(id) ?? recordOf(now, id);
  const order: string[] = [];
  const made = new Map<string, Extract<Change, { kind: 'create' }>>();
  for (const step of steps) {
    if (waiting.size > 0) {
      const next: Record<string, SbdRecord> = { ...now };
      for (const [id, record] of waiting) put(next, id, record);
      now = next;
      waiting = new Map();
    }
    const changes = step(now);
    if (changes.length === 0) continue;
    for (const change of changes) {
      if (change.kind === 'create') {
        const id = change.record.id;
        // Every edit names the record it makes; one that doesn't would be folded away unseen (7.0 round 4).
        if (id === undefined) throw new Error('foldEdits can’t fold a create with no id.');
        made.set(id, change);
        const { type, parentId, sortKey, props = {} } = change.record;
        waiting.set(id, { id, type, parentId, sortKey, props, trashedAt: null, trashedBy: null, createdAt: '', updatedAt: '' });
        if (!order.includes(id)) order.push(id);
      } else if (change.kind === 'update') {
        // A stamp is the step's own time, which the folded op would drop; an update to a record that isn't there would
        // be dropped too. Neither is an edit a step makes, so either throws rather than lose a write (7.0 round 4).
        if (change.stamp !== undefined) throw new Error(`foldEdits can’t fold a stamped update to ${change.id}.`);
        const record = read(change.id);
        if (!record) throw new Error(`foldEdits can’t fold an update to ${change.id}: no such record.`);
        const gone = new Set(change.unset);
        const props = Object.fromEntries(Object.entries({ ...record.props, ...change.set }).filter(([key]) => !gone.has(key)));
        waiting.set(change.id, { ...record, props });
        if (!order.includes(change.id)) order.push(change.id);
      } else {
        throw new Error(`foldEdits can't fold a ${change.kind} change.`);
      }
    }
  }
  return order.flatMap((id): Change[] => {
    const final = read(id);
    if (!final) return [];
    const create = made.get(id);
    if (create) return [{ ...create, record: { ...create.record, props: final.props } }];
    const was = recordOf(records, id)?.props ?? {};
    const set = Object.fromEntries(Object.entries(final.props).filter(([key, value]) => !Object.hasOwn(was, key) || !sameStored(value, was[key])));
    const unset = Object.keys(was).filter((key) => !Object.hasOwn(final.props, key));
    if (Object.keys(set).length === 0 && unset.length === 0) return [];
    return [{ kind: 'update', id, ...(Object.keys(set).length > 0 ? { set } : {}), ...(unset.length > 0 ? { unset } : {}) }];
  });
}

/** A field set as data, never assigned: a field named __proto__ can't reach here (no row has one), and this keeps it so. */
const define = (props: Record<string, JsonValue>, field: string, value: JsonValue): void => {
  Object.defineProperty(props, field, { value, enumerable: true, writable: true, configurable: true });
};

/**
 * The edits an `update` makes on a frame, scene, note or day, each the app's own: a frame's day as the Days tile
 * schedules it (scheduleFrames), a gear list as the Gear picker adds and removes (gearListChange, the suggested list
 * diffed into what a person would tick on and off), a day's crew call and wrap as the Days tile sets them (dayChange),
 * and every other field as the Inspector sets it, in one update. Fields already as suggested are left out.
 */
function updateSteps(entry: ScopeType, props: ReadonlyMap<string, JsonValue>, records: Records, target: SbdRecord, before: ReadonlyMap<string, JsonValue>): Step[] {
  const steps: Step[] = [];
  // A camera's frame links, then the frame it shows (D.3b review, M1): after every other edit, whatever order the fields came in.
  const late: Step[] = [];
  const shown: Step[] = [];
  const set: Record<string, JsonValue> = {};
  const unset: string[] = [];
  for (const [field, value] of props) {
    const rule = scopeField(entry, field);
    if (!rule) continue;
    const stored = target.props[field];
    const off = rule.takesOff(value);
    const list = target.type === 'scene' && rule.stored.kind === 'lines' ? breakdownListOf(field) : null;
    if (list !== null) {
      // A breakdown list (7.7) by the details' own edit: the lines the suggestion takes off (in what the suggester saw,
      // not in what it suggests) come off, then its new lines go on at the end, each once. A line a person added since
      // stays, so applying over "changed since" never drops their work.
      const suggested = off || !Array.isArray(value) ? [] : value.filter((line): line is string => typeof line === 'string');
      const sawValue = before.get(field);
      const saw = Array.isArray(sawValue) ? sawValue.filter((line): line is string => typeof line === 'string') : [];
      const add = suggested.filter((line) => !saw.some((was) => sameLine(was, line)));
      const remove = saw.filter((line) => !suggested.some((kept) => sameLine(kept, line)));
      if (add.length > 0 || remove.length > 0) steps.push((now) => breakdownChange(now, target.id, list, { kind: 'lines', add, remove }).changes);
    } else if (field === 'shoot_day_id' && target.type === 'shot') {
      const day = off || typeof value !== 'string' ? null : value;
      steps.push((now) => scheduleFrames(now, [target.id], day));
    } else if (field === 'department_status' && target.type === 'shot' && isObject(value)) {
      // A department's own Working on it and Done (D.4d), each tick named as the Inspector ticks it (frameTickChange):
      // every other entry, Priority and what this version can't read stay as they are. Null for a department ticks both off.
      for (const [department, ticks] of Object.entries(value)) {
        const own: readonly (typeof OWN_TICKS)[number][] = OWN_TICKS;
        const named = isObject(ticks) ? own.filter((tick) => Object.hasOwn(ticks, tick)).map((tick) => [tick, ticks[tick] === true] as const) : own.map((tick) => [tick, false] as const);
        for (const [tick, on] of named) steps.push((now) => frameTickChange(now, target.id, department, tick, on));
        // Its note (D.3d), as typed in the Inspector: null or '' takes it off.
        if (isObject(ticks) && Object.hasOwn(ticks, OWN_NOTE)) {
          const note = ticks[OWN_NOTE];
          steps.push((now) => frameNoteChange(now, target.id, department, typeof note === 'string' ? note : ''));
        }
      }
    } else if (field === 'gear_ids') {
      const wanted = off || !Array.isArray(value) ? [] : value.filter((id): id is string => typeof id === 'string');
      const storedIds = Array.isArray(stored) ? stored : [];
      const removes = storedIds.filter((id): id is string => liveOf(records, id, 'gear_item') && typeof id === 'string' && !wanted.includes(id));
      const adds = wanted.filter((id) => !storedIds.includes(id));
      if (removes.length > 0) steps.push((now) => gearListChange(now, target.id, removes, false));
      if (adds.length > 0) steps.push((now) => gearListChange(now, target.id, adds, true));
    } else if ((field === 'call_time' || field === 'wrap_time') && target.type === 'shoot_day') {
      const prop = field;
      const time = off || typeof value !== 'string' ? '' : value;
      steps.push((now) => dayChange(now, target.id, prop, time));
    } else if (field === 'character_ids' && target.type === 'scene') {
      // A scene's characters (7.11, the script revision's row): written whole in the script's order by the one edit made
      // for them, which keeps at the end what a person can't see (a character in the Trash, one gone).
      const wanted = off || !Array.isArray(value) ? [] : value.filter((id): id is string => typeof id === 'string');
      steps.push((now) => sceneCharactersChange(now, target.id, wanted));
    } else if (field === 'shot_ids' && target.type === 'plan_item') {
      // A camera's frames (D.3b review, M1) by the Frames tile's own edits, a frame at a time: each linked one off every
      // other camera that lists it (linkFrameChanges), each let go off every camera (unlinkFrameChanges). What the list
      // keeps that a person can't see (a frame in the Trash, one gone) stays, as the tile leaves it.
      const wanted = off || !Array.isArray(value) ? [] : value.filter((id): id is string => typeof id === 'string');
      const storedIds = Array.isArray(stored) ? stored : [];
      for (const id of wanted) if (!storedIds.includes(id)) late.push((now) => linkFrameChanges(now, target.id, id));
      for (const id of storedIds) if (typeof id === 'string' && liveOf(records, id, 'shot') && !wanted.includes(id)) late.push((now) => unlinkFrameChanges(now, target.id, id));
    } else if (field === 'shown_shot_id' && target.type === 'plan_item') {
      // The frame its cone draws, as the Selection tile picks one (showFrameChanges), once its frames are linked.
      if (typeof value === 'string' && !off) shown.push((now) => showFrameChanges(now, target.id, value));
      else if (stored !== undefined) shown.push((now) => (now[target.id]?.props.shown_shot_id === undefined ? [] : [{ kind: 'update', id: target.id, unset: ['shown_shot_id'] }]));
    } else if (rule.listOf !== undefined) {
      // Every other list in the rows is a gear list (7.0 round 3): a new one needs the edit a person makes for it, which
      // keeps what they can't see, never a whole list written over.
      throw new Error(`No edit for the list ${field}.`);
    } else if (!same(value, stored)) {
      if (!off) define(set, field, value);
      else if (stored !== undefined) unset.push(field);
    }
  }
  if (Object.keys(set).length > 0 || unset.length > 0) {
    steps.unshift(() => [{ kind: 'update', id: target.id, ...(Object.keys(set).length > 0 ? { set } : {}), ...(unset.length > 0 ? { unset } : {}) }]);
  }
  return [...steps, ...late, ...shown];
}

/**
 * The edits an `update` makes on a call sheet, each the sheet's own, key by key (7.0 round 2): its notes
 * (callsheetNoteChange), each department's call named (departmentCallChange) and each person's time named
 * (personTimeChange). What isn't named stays, keys this version can't read included. The sheet is made by the first,
 * as the first note typed makes it.
 */
function sheetSteps(props: ReadonlyMap<string, JsonValue>, dayId: string): Step[] {
  // One id for the sheet, as each of the sheet's edits makes one: used only if the day has none yet.
  const id = crypto.randomUUID();
  const steps: Step[] = [];
  for (const [field, value] of props) {
    if (field === 'notes' || field === 'safety_notes') {
      const note = field;
      const text = typeof value === 'string' ? value : '';
      steps.push((now) => callsheetNoteChange(now, dayId, note, text, id));
    } else if (field === 'department_calls' && isObject(value)) {
      for (const [department, time] of Object.entries(value)) {
        steps.push((now) => departmentCallChange(now, dayId, department, typeof time === 'string' ? time : '', id));
      }
    } else if (field === 'person_times' && isObject(value)) {
      for (const [personId, times] of Object.entries(value)) {
        const named: [PersonTimeKey, JsonValue][] = isObject(times)
          ? Object.entries(times).flatMap(([key, time]): [PersonTimeKey, JsonValue][] => (isPersonTimeKey(key) ? [[key, time]] : []))
          : PERSON_TIME_KEYS.map((key): [PersonTimeKey, JsonValue] => [key, null]);
        for (const [key, time] of named) steps.push((now) => personTimeChange(now, dayId, personId, key, typeof time === 'string' ? time : '', id));
      }
    }
  }
  return steps;
}

/**
 * The fields a `create` gives the new record: those it names, but none taken off or empty (the record has none yet). A
 * breakdown list (7.7 round 2) goes through the details' own rule (withLines): each line cleaned, once ignoring case.
 */
function createdProps(entry: ScopeType, props: ReadonlyMap<string, JsonValue>): Record<string, JsonValue> {
  const set: Record<string, JsonValue> = {};
  for (const [field, value] of props) {
    const rule = scopeField(entry, field);
    if (!rule || rule.takesOff(value) || same(value, undefined)) continue;
    if (rule.stored.kind === 'lines') {
      const lines = withLines([], Array.isArray(value) ? value.filter((line): line is string => typeof line === 'string') : []);
      if (lines.length > 0) define(set, field, lines);
      continue;
    }
    define(set, field, value);
  }
  return set;
}

/**
 * A frame goes onto a day only while it is Need to shoot, as the Days tile offers it (4.11): the status it would have
 * once the suggestion is applied, so one that sets Need to shoot too may. A frame already on a live day moves to
 * another whatever its status, as the Days tile's Move to does (MoveFrame, 7.0 round 3), so only a frame on no day is held.
 */
function offDayStatus(records: Records, wasDay: JsonValue | undefined, day: JsonValue | undefined, status: JsonValue | undefined): boolean {
  return typeof day === 'string' && !liveOf(records, wasDay, 'shoot_day') && (status ?? 'need') !== 'need';
}

/** Whether the project has a live scene: with none, a scene added first is where + Add Scene puts one (7.0 round 3). */
const hasLiveScene = (records: Records, projectId: string): boolean =>
  Object.values(records).some((record) => record.type === 'scene' && record.parentId === projectId && record.trashedAt === null);

/**
 * A record's props as an update would leave them, for a department's `owns` (D.3): each field the row has set, or taken
 * off. A map edited key by key is left as stored: no `owns` reads one.
 */
function updatedProps(entry: ScopeType, target: SbdRecord, props: ReadonlyMap<string, JsonValue>): Record<string, JsonValue> {
  const off = new Set<string>();
  const set: Record<string, JsonValue> = {};
  for (const [field, value] of props) {
    const rule = scopeField(entry, field);
    // A field given on a create only is outside the row on an update, and never written by one.
    if (!rule || rule.byKey || rule.createOnly || rule.madeInCopyOnly) continue;
    if (rule.takesOff(value)) off.add(field);
    else define(set, field, value);
  }
  const next: Record<string, JsonValue> = {};
  for (const [field, value] of Object.entries(target.props)) if (!off.has(field)) define(next, field, value);
  for (const [field, value] of Object.entries(set)) define(next, field, value);
  return next;
}

/** Whether these flags leave Apply open. */
const open = (flags: readonly SuggestionFlag[]): boolean => flags.every(flagAllowsApply);

/** A live child of `parentId` that a frame, note or scene can be placed after: the scene's frames and notes, the project's scenes. */
function liveSibling(records: Records, parentId: string, id: string | null, except: string | null): boolean {
  const record = recordOf(records, id);
  if (!record || record.id === except || record.parentId !== parentId || record.trashedAt !== null) return false;
  return records[parentId]?.type === 'project' ? record.type === 'scene' : record.type === 'shot' || record.type === 'note';
}

/** A record's id as the app makes one: a lowercase UUID. */
const RECORD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * What the project holds under a copy's create's id (D.4d), as flags: nothing (null, the record is made), a live record
 * (`already_there`: its later changes come as their own suggestions), another kind of item (`id_taken`), or the same
 * kind in the Trash, returned so Apply restores it and writes the create's fields: then it must be the row's own as it
 * is, so a create can't take another department's item out of the Trash and make it its own.
 */
function idHeld(records: Records, proposal: Proposal, row: ScopeRow, entry: ScopeType, flags: SuggestionFlag[]): SbdRecord | null {
  // Only an id shaped as every record's is (a lowercase UUID): never `__proto__`, never words (D.4d review, M1).
  if (proposal.createId === null || proposal.createId === undefined || !RECORD_ID.test(proposal.createId)) {
    flags.push({ kind: 'invalid', field: 'target_id', problem: 'type' });
    return null;
  }
  const held = recordOf(records, proposal.createId);
  if (!held) return null;
  if (held.type !== proposal.targetType) flags.push({ kind: 'cant_apply', why: 'id_taken' });
  else if (held.trashedAt === null) flags.push({ kind: 'cant_apply', why: 'already_there' });
  else if (!rowOwns(row, entry, records, held)) flags.push({ kind: 'outside_scope', what: 'record', name: cleanText(proposal.targetType, MAX_WORD) || '?' });
  else return held;
  return null;
}

/** A new or restored camera's frames, each linked by the Frames tile's edit, then the one it shows (D.3b review, M1). */
function frameSteps(id: string, set: Readonly<Record<string, JsonValue>>): Step[] {
  const frames = Array.isArray(set.shot_ids) ? set.shot_ids.filter((frame): frame is string => typeof frame === 'string') : [];
  const shownId = set.shown_shot_id;
  const steps: Step[] = frames.map((frame): Step => (now) => linkFrameChanges(now, id, frame));
  if (typeof shownId === 'string') steps.push((now) => showFrameChanges(now, id, shownId));
  return steps;
}

/**
 * A stretch's dates as a change would leave them (D.3c), as Cast and crew takes them: both given, real dates, `to` on or
 * after `from`, at most 366 days on. Each date's own shape is its field's check; this is the pair.
 */
function stretchFlags(props: Readonly<Record<string, JsonValue>>, flags: SuggestionFlag[]): void {
  const { from, to } = props;
  if (typeof from !== 'string') flags.push({ kind: 'invalid', field: 'from', problem: 'empty' });
  else if (typeof to !== 'string') flags.push({ kind: 'invalid', field: 'to', problem: 'empty' });
  else if (!isStretch(from, to)) flags.push({ kind: 'invalid', field: 'to', problem: 'range' });
}

/** A record not in the project yet, for readers that take one: its id, type and place, and no props. */
const blankRecord = (id: string, type: SbdRecord['type'], parentId: string | null): SbdRecord => ({
  id,
  type,
  parentId,
  sortKey: '',
  props: {},
  trashedAt: null,
  trashedBy: null,
  createdAt: '',
  updatedAt: '',
});

/**
 * What the plan host refuses of a plan item beyond each field's own check (D.3b review): a frame linked to a camera only
 * from its own setup, as the Frames tile offers them (M1); a mark's `order` never one another position of its owner in the
 * scene has, Trash included (L3, 6.7's rule). `was` is the item as stored (null for a new one), `after` as it would be.
 */
function planItemFlags(records: Records, was: SbdRecord | null, after: SbdRecord, props: ReadonlyMap<string, JsonValue>, flags: SuggestionFlag[]): void {
  const frames = props.get('shot_ids');
  if (Array.isArray(frames)) {
    const stored = was !== null && Array.isArray(was.props.shot_ids) ? was.props.shot_ids : [];
    const setupId = itemSetupId(records, after);
    const own = setupId === null ? [] : cameraSetupFrames(records, setupId).map((frame) => frame.id);
    if (frames.some((frame) => !stored.includes(frame) && !(typeof frame === 'string' && own.includes(frame)))) flags.push({ kind: 'cant_apply', why: 'other_setup' });
  }
  // Its place, whenever the change names it or its owner (round 2), read against the owner as the change leaves it.
  const order = after.props.order;
  const named = props.has('order') || props.has('camera_id') || props.has('character_id');
  if (named && typeof order === 'string' && after.props.kind === 'mark') {
    const owner = markOwner(records, after);
    const scene = planScene(records, after.parentId);
    if (owner && scene && ownerMarks(records, scene.id, owner).some((mark) => mark.id !== after.id && mark.props.order === order)) flags.push({ kind: 'cant_apply', why: 'order_taken' });
  }
}

// A department's folder (D.7 part 2b, docs/SBD_FORMAT.md "What a department may change in its folder"): what its row
// can't say alone, since it reads more than one record. Who gets a file, or a folder and everything below it, is read
// before and after a change from its sharing alone (subtreeReach, sharing.ts: the copies' own answers, without making a
// copy's contents), so a change that would put anything in a copy it isn't in now, or name a folder a copy held only as a
// path, is refused, but for what the copy made itself and the project hasn't re-shared since (copyMadeIds).

/** Every id a file names as its folder, or a folder as its parent, the Trash's included (round 3): kept per records object. */
function namedAsFolder(records: Records): ReadonlySet<string> {
  return keptFor(records, 'suggestion.namedAsFolder', () => {
    const out = new Set<string>();
    for (const r of recordsOfType(records, 'media')) if (typeof r.props.folder_id === 'string') out.add(r.props.folder_id);
    for (const r of recordsOfType(records, 'folder')) if (r.parentId !== null) out.add(r.parentId);
    return out;
  });
}

/** No folder or file is the copy's own make. */
const NONE_MADE: ReadonlySet<string> = new Set();

const outsideRecord = (type: string): SuggestionFlag => ({ kind: 'outside_scope', what: 'record', name: cleanText(type, MAX_WORD) || '?' });

/**
 * Whether a record as a change would leave it reaches a copy further than now: for any department, anything that copy
 * doesn't carry now, or a folder it carries only as a path (unnamed) that it would carry by its name. What `exempt` names
 * (what the copy made itself) may go further.
 */
export function sharesWider(records: Records, projectId: string, before: SbdRecord, after: SbdRecord, exempt: ReadonlySet<string> = new Set()): boolean {
  const wasRead = subtreeReachRead(records, projectId, before);
  const nowRead = subtreeReachRead(records, projectId, after);
  // A file on a holder chain the reading can't tell: never let past (fails closed).
  if (wasRead.odd || nowRead.odd) return true;
  const was = wasRead.reach;
  const now = nowRead.reach;
  for (const department of DEPARTMENTS) {
    const old = was.get(department);
    for (const [id, reach] of now.get(department) ?? []) {
      if (exempt.has(id)) continue;
      const had = old?.get(id);
      if (had === undefined || (had === 'path' && reach === 'named')) return true;
    }
  }
  return false;
}

/** Whether a department's copy carries this file now (L3: a file's change applies only while it does). */
/** Whether a department's copy carries this file or folder now (L3 of round 1; for a folder, L1 of round 2). */
const receives = (records: Records, projectId: string, item: SbdRecord, department: Department): boolean => {
  const read = subtreeReachRead(records, projectId, item);
  return !read.odd && read.reach.get(department)?.has(item.id) === true;
};

/**
 * Whether a department's copy carries this folder itself now, by name or as a path. A copy's move reads its parents so
 * (version 3): what else hangs below a parent, an odd holder chain included, is no part of the move; the moved subtree
 * is read whole, odd chains refused.
 */
const goesItself = (records: Records, projectId: string, folder: SbdRecord, department: Department): boolean => subtreeReachRead(records, projectId, folder).reach.get(department)?.has(folder.id) === true;

/** Whether a file or a folder, or anything below it, hangs from a holder chain the reading can't tell (holderGoes). */
const oddBelow = (records: Records, projectId: string, ...items: SbdRecord[]): boolean => items.some((item) => subtreeReachRead(records, projectId, item).odd);

/**
 * Whether a folder's trash sweeps something its department's copy didn't hold, as Apply reads it (folderTrash): something
 * below it that copy doesn't carry, or written since `heldUntil` (when the change came in). With the project's History
 * (`foreignSince`, review round 3, M-a): written since by a step other than this copy's own applied changes; without it,
 * written since at all (the copy's own applied changes too: failing closed). `department` is the folder's own.
 */
function sweepsUnseen(records: Records, projectId: string, target: SbdRecord, department: Department, heldUntil: string | undefined, history: FolderHistory | undefined): boolean {
  const writes = trashFolder(records, projectId, target.id);
  const seen = (id: string): boolean => {
    const swept = recordOf(records, id);
    if (swept === null) return false;
    const read = subtreeReachRead(records, projectId, swept);
    if (read.odd || read.reach.get(department)?.has(id) !== true) return false;
    // Never one written after History was read: what the read can't tell about is unseen.
    if (history !== undefined) return !history.foreignSince.has(id) && (history.through === undefined || Date.parse(swept.updatedAt) <= Date.parse(history.through));
    return heldUntil === undefined || Date.parse(swept.updatedAt) < Date.parse(heldUntil);
  };
  return !writes.every((change) => change.kind !== 'trash' || change.id === target.id || seen(change.id));
}

/**
 * A copy's folder trash the bring-in kept outside the scope (D.7 part 2b), when the records alone show why: the folder is
 * a department's, and its trash would take something that department's copy didn't hold (sweepsUnseen). Its words are
 * then the folder trash's own. What only the project's History shows (made, moved or re-shared after the copy and before
 * it came in) can't be told from the records: such a change keeps the words for outside the scope.
 */
function heldBackTrash(records: Records, projectId: string, suggestion: Suggestion, heldUntil: string, history: FolderHistory | undefined): boolean {
  if (suggestion.scope !== 'outside' || suggestion.kind !== 'trash' || suggestion.targetType !== 'folder') return false;
  const target = recordOf(records, suggestion.targetId);
  if (target?.type !== 'folder' || target.trashedAt !== null) return false;
  const department = folderDepartment(records, projectId, target.id);
  // Only a folder of one of the copy's departments (review round 2, L4), as the records tell them: a department this
  // copy's changes came in under. The project's list of its copies isn't in the records; one never named reads as not.
  if (department === null || !copyDepartments(records, suggestion.copyId).has(department)) return false;
  return sweepsUnseen(records, projectId, target, department, heldUntil, history);
}

/**
 * Whether anything in a copy's folder move's set is in the Trash (docs/SBD_FORMAT.md, "A move", "The Trash"): a folder
 * or a media record of the moved subtree trashed itself, or a file whose holder is in the Trash.
 */
function trashBelow(records: Records, projectId: string, folderId: string): boolean {
  const { folders, media } = movedSubtree(records, folderId);
  return folders.some((f) => f.trashedAt !== null) || media.some((m) => m.trashedAt !== null || holderTrashed(records, projectId, m));
}

/** Whether a record above a file, up to the project, is in the Trash (or gone): Assets doesn't list such a file either. */
function holderTrashed(records: Records, projectId: string, file: SbdRecord): boolean {
  let at = file.parentId;
  for (let depth = 0; at !== null && at !== projectId && depth < 256; depth += 1) {
    const holder = recordOf(records, at);
    if (holder === null || holder.trashedAt !== null) return true;
    at = holder.parentId;
  }
  return false;
}

/**
 * A copy's folder move the bring-in kept outside the scope, read again from the records, as heldBackTrash reads a folder
 * trash: its folder or its new parent in the Trash says the Trash words of a move ("At Apply"), and something in the Trash
 * in its moved subtree (trashBelow) says its own; each wins over every other outside words. Once that thing is restored
 * the records no longer show it, and the move says the general words. Null for none of these.
 */
function heldBackMove(records: Records, projectId: string, suggestion: Suggestion): SuggestionFlag | null {
  if (suggestion.scope !== 'outside' || suggestion.kind !== 'reorder' || suggestion.targetType !== 'folder') return null;
  const target = recordOf(records, suggestion.targetId);
  if (target?.type !== 'folder') return null;
  const parentId = suggestion.data?.kind === 'reorder' ? suggestion.data.parentId : null;
  const parent = parentId === null ? null : recordOf(records, parentId);
  const trashed = target.trashedAt !== null || (parent?.type === 'folder' && parent.trashedAt !== null);
  // A folder in the Trash has no department of its own as the tree reads it: read from the nearest live folder above it.
  const department = trashed ? departmentAbove(records, projectId, target) : folderDepartment(records, projectId, target.id);
  if (department === null || !copyDepartments(records, suggestion.copyId).has(department)) return null;
  if (trashed) return MOVE_TRASHED;
  return trashBelow(records, projectId, target.id) ? { kind: 'outside_scope', what: 'trash_below', name: 'folder' } : null;
}

/** The department of the nearest live folder at or above a folder, walking up through folders in the Trash. */
function departmentAbove(records: Records, projectId: string, folder: SbdRecord): Department | null {
  let at: SbdRecord | null = folder;
  for (let depth = 0; at !== null && at.type === 'folder' && depth <= MAX_FOLDER_DEPTH + 1; depth += 1) {
    if (at.trashedAt === null) return folderDepartment(records, projectId, at.id);
    at = at.parentId === null ? null : recordOf(records, at.parentId);
  }
  return null;
}

/**
 * Whether a suggestion is a copy's folder trash (D.7 part 2b review round 3, M-a) or folder move (version 3), which is
 * read with the project's History since it came in (FolderHistory): its copy and that time. Null for any other.
 */
export function folderHistoryAsk(records: Records, suggestionId: string): { copyId: string; since: string } | null {
  const record = recordOf(records, suggestionId);
  if (record?.type !== 'suggestion') return null;
  const suggestion = keptSuggestion(record);
  if (suggestion.source !== COPY_SOURCE || (suggestion.kind !== 'trash' && suggestion.kind !== 'reorder') || suggestion.targetType !== 'folder' || suggestion.copyId === null) return null;
  return { copyId: suggestion.copyId, since: record.createdAt };
}

/** The departments a copy's changes came in under (`scope` `department:<id>`), as the records keep them. */
function copyDepartments(records: Records, copyId: string | null): ReadonlySet<string> {
  if (copyId === null) return new Set();
  return keptFor(records, `suggestion.copyDepartments:${copyId}`, () => {
    const out = new Set<string>();
    for (const r of recordsOfType(records, 'suggestion')) {
      const scope = r.props.scope;
      if (r.props.source === COPY_SOURCE && r.props.copy_id === copyId && typeof scope === 'string' && Object.hasOwn(DEPARTMENT_ROWS, scope)) out.add(scope.slice(DEPARTMENT_ROW_PREFIX.length));
    }
    return out;
  });
}

/**
 * The folders and files this copy made itself, as the project holds them (D.7 part 2b): each made new by a create of this
 * copy applied here, and still shared as this copy's own applied changes left it. One the project has re-shared since is
 * not among them. Kept per records object.
 */
export function copyMadeIds(records: Records, copyId: string | null): ReadonlySet<string> {
  if (copyId === null) return new Set();
  return keptFor(records, `suggestion.copyMade:${copyId}`, () => {
    const decided = recordsOfType(records, 'suggestion')
      .filter((r) => r.props.source === COPY_SOURCE && r.props.copy_id === copyId && r.props.status === 'approved')
      .map((r) => ({ record: r, read: keptSuggestion(r), at: typeof r.props.decided_at === 'string' ? Date.parse(r.props.decided_at) : Number.NaN }))
      .sort((a, b) => (a.at !== b.at ? a.at - b.at : a.record.sortKey < b.record.sortKey ? -1 : a.record.sortKey > b.record.sortKey ? 1 : 0));
    const view = new Map<string, { sharing: JsonValue; departments: JsonValue }>();
    const sharingOf = (props: ReadonlyMap<string, JsonValue>, was: { sharing: JsonValue; departments: JsonValue }) => ({
      sharing: props.has('sharing') ? (props.get('sharing') ?? null) : was.sharing,
      departments: props.has('sharing_departments') ? (props.get('sharing_departments') ?? null) : was.departments,
    });
    for (const { record, read, at } of decided) {
      const { data } = read;
      if (read.kind === 'create' && data?.kind === 'create' && typeof record.props.created_id === 'string') {
        const made = recordOf(records, record.props.created_id);
        // Made new by it (a Bring back keeps its older created_at), as copyMadeIt reads it.
        if (made && Number.isFinite(at) && Date.parse(made.createdAt) >= at) view.set(made.id, sharingOf(data.props, { sharing: null, departments: null }));
      } else if (read.kind === 'update' && data?.kind === 'update' && read.targetId !== null) {
        const was = view.get(read.targetId);
        if (was) view.set(read.targetId, sharingOf(data.props, was));
      }
    }
    const out = new Set<string>();
    for (const [id, mine] of view) {
      const now = recordOf(records, id);
      if (now && same(now.props.sharing, mine.sharing) && same(now.props.sharing_departments, mine.departments)) out.add(id);
    }
    return out;
  });
}

/**
 * A create in a department's folder: a folder made under a live folder of its tree within 32 deep and with a name; a file
 * made only as a link with its address. A stored or beside file made in the copy is outside the scope, with its words.
 */
function folderCreateFlags(records: Records, projectId: string, type: string, data: Extract<SuggestionData, { kind: 'create' }>, restore: SbdRecord | null, flags: SuggestionFlag[], createId?: string | null): void {
  if (type === 'media') {
    const kind = data.props.get('kind') ?? restore?.props.kind;
    if (kind === 'pdf' || kind === 'file') flags.push({ kind: 'outside_scope', what: 'file', name: cleanText(data.props.get('source_name'), MAX_WORD) });
    else if (kind !== 'link') flags.push({ kind: 'invalid', field: 'kind', problem: 'empty' });
    else if (restore === null && !data.props.has('url')) flags.push({ kind: 'invalid', field: 'url', problem: 'empty' });
    return;
  }
  // Never a root: a copy never makes one, under the project or with a department.
  if (data.parentId === projectId) flags.push(outsideRecord(type));
  if (restore !== null) return;
  if (!data.props.has('name')) flags.push({ kind: 'invalid', field: 'name', problem: 'empty' });
  // An id a file's folder or a folder's parent already names, in the Trash too (rounds 2 and 3, L2): made, it would take
  // them in, or a restore would.
  if (typeof createId === 'string' && namedAsFolder(records).has(createId)) flags.push(outsideRecord(type));
  const depth = folderDepth(records, projectId, data.parentId ?? '');
  if (depth !== null && depth + 1 > MAX_FOLDER_DEPTH) flags.push({ kind: 'cant_apply', why: 'too_deep' });
}

/**
 * An update in a department's folder: its root takes its sharing alone, never its name; and nothing shares more widely,
 * but what the copy made itself.
 */
function folderUpdateFlags(records: Records, projectId: string, target: SbdRecord, after: SbdRecord, props: ReadonlyMap<string, JsonValue>, copyMade: ReadonlySet<string>, flags: SuggestionFlag[]): void {
  if (target.type === 'folder' && isRootFolder(target, projectId)) {
    for (const [field] of props) if (field !== 'sharing' && field !== 'sharing_departments') flags.push({ kind: 'outside_scope', what: 'field', name: cleanText(field, MAX_WORD) || '?' });
  }
  // A file on a holder chain the reading can't tell, here or below: outside the scope whatever the change (fails closed).
  if (oddBelow(records, projectId, target, after)) flags.push(outsideRecord(target.type));
  else if (open(flags) && sharesWider(records, projectId, target, after, copyMade)) flags.push({ kind: 'outside_scope', what: 'wider', name: target.type });
}

/**
 * A folder's trash from a department's copy (D.7 part 2b): never its root; and while anything below it is something the
 * copy didn't hold (another department or the project put it there, or it doesn't go to the department's copy, or it was
 * written since the change came in), outside the scope. Else the Assets tile's own Delete: it and everything below it.
 */
function folderTrash(records: Records, projectId: string, target: SbdRecord, department: Department, heldUntil: string | undefined, history: FolderHistory | undefined, flags: SuggestionFlag[], mode: ReviewMode): ProposedChange {
  const none = (): ProposedChange => ({ flags, writes: [], createdId: null });
  if (isRootFolder(target, projectId)) {
    flags.push(outsideRecord('folder'));
    return none();
  }
  const writes = trashFolder(records, projectId, target.id);
  if (writes.length === 0) {
    flags.push({ kind: 'invalid', field: 'data', problem: 'unreadable' });
    return none();
  }
  // Only while the department's copy carries it (review round 2, L1), and nothing below it on a chain that can't be read.
  if (oddBelow(records, projectId, target) || !receives(records, projectId, target, department)) {
    flags.push(outsideRecord('folder'));
    return none();
  }
  if (sweepsUnseen(records, projectId, target, department, heldUntil, history)) {
    flags.push({ kind: 'outside_scope', what: 'unseen', name: 'folder' });
    return none();
  }
  return mode === 'flags' ? none() : { flags, writes, createdId: null };
}

/**
 * A folder's move from a department's copy (D.7 part 2b; version 3, docs/SBD_FORMAT.md "A move", "To build, at Apply"),
 * checked again against the project as it is now: never a root; the folder, its parent now and its new parent out of the
 * Trash (else *in the Trash*, never Restore and apply), and nothing in the Trash in the moved subtree; under a live folder
 * of its own tree; the folder, both parents and every record of the moved subtree still going to the department's copy
 * (`receives`); never into itself or below itself, the whole subtree within 32 deep, and sharing no more widely (but what
 * the copy made itself); and nothing of it written since the move came in but by this copy's own applied changes
 * (`history`, else `heldUntil`). Made as the Assets tile's Move makes it: to the end of that folder, its key only by the
 * guarded helpers (moveFolder's keyAfterKeys), never from the file.
 */
function folderMove(
  records: Records,
  projectId: string,
  row: ScopeRow,
  entry: ScopeType,
  target: SbdRecord,
  data: Extract<SuggestionData, { kind: 'reorder' }>,
  proposal: Pick<Proposal, 'copyMade' | 'heldUntil' | 'folderHistory'>,
  flags: SuggestionFlag[],
  mode: ReviewMode,
): ProposedChange {
  const none = (): ProposedChange => ({ flags, writes: [], createdId: null });
  const copyMade = proposal.copyMade ?? NONE_MADE;
  if (isRootFolder(target, projectId)) {
    flags.push(outsideRecord('folder'));
    return none();
  }
  const parent = recordOf(records, data.parentId);
  const oldParent = recordOf(records, target.parentId);
  if (!parent) flags.push({ kind: 'gone', what: 'parent' });
  else if (parent.type !== 'folder') flags.push({ kind: 'invalid', field: 'parent_id', problem: 'type' });
  else if (parent.trashedAt !== null || (oldParent !== null && oldParent.trashedAt !== null)) flags.push(MOVE_TRASHED);
  if (!parent || !open(flags)) return none();
  if (trashBelow(records, projectId, target.id)) {
    flags.push({ kind: 'outside_scope', what: 'trash_below', name: 'folder' });
    return none();
  }
  const department = row.department;
  const after: SbdRecord = { ...target, parentId: parent.id };
  const { folders, media } = movedSubtree(records, target.id);
  const reach = department === undefined ? undefined : subtreeReachRead(records, projectId, target);
  const goes =
    department !== undefined &&
    reach !== undefined &&
    !reach.odd &&
    [target, ...folders, ...media].every((r) => reach.reach.get(department)?.has(r.id) === true) &&
    oldParent !== null &&
    goesItself(records, projectId, oldParent, department) &&
    goesItself(records, projectId, parent, department);
  if (!rowOwns(row, entry, records, after) || !goes) flags.push(outsideRecord('folder'));
  else if (parent.id === target.id || isInSubtree(records, projectId, target.id, parent.id)) flags.push({ kind: 'cant_apply', why: 'into_itself' });
  else if (parent.id !== target.parentId && !canMoveFolder(records, projectId, target.id, parent.id)) flags.push({ kind: 'cant_apply', why: 'too_deep' });
  if (open(flags) && oddBelow(records, projectId, target, after)) flags.push(outsideRecord('folder'));
  else if (open(flags) && parent.id !== target.parentId && sharesWider(records, projectId, target, after, copyMade)) flags.push({ kind: 'outside_scope', what: 'wider', name: 'folder' });
  if (open(flags) && writtenSince([target, ...folders, ...media, ...(oldParent ? [oldParent] : []), parent], proposal.heldUntil, proposal.folderHistory)) {
    flags.push({ kind: 'outside_scope', what: 'moved_since', name: 'folder' });
  }
  if (!open(flags) || mode === 'flags') return none();
  if (parent.id === target.parentId) {
    flags.push({ kind: 'no_change' });
    return none();
  }
  const writes = moveFolder(records, projectId, target.id, parent.id);
  if (writes.length === 0) flags.push({ kind: 'cant_apply', why: 'too_deep' });
  return { flags, writes, createdId: null };
}

/** A copy's folder move whose folder or either parent is in the Trash. */
const MOVE_TRASHED: SuggestionFlag = { kind: 'cant_apply', why: 'move_trashed' };

/**
 * Whether any of these records was written since the change came in, as a folder's trash reads what it sweeps
 * (sweepsUnseen): with the project's History, by a step other than this copy's own applied changes, or after the newest
 * step the read saw; without it, written since at all (failing closed).
 */
function writtenSince(read: readonly SbdRecord[], heldUntil: string | undefined, history: FolderHistory | undefined): boolean {
  return read.some((record) => {
    if (history !== undefined) return history.foreignSince.has(record.id) || (history.through !== undefined && Date.parse(record.updatedAt) > Date.parse(history.through));
    return heldUntil !== undefined && !(Date.parse(record.updatedAt) < Date.parse(heldUntil));
  });
}

/**
 * A department's record made as a person makes it (D.4d): gear as the Gear tile's + New makes an item (newGearItem) with
 * the create's fields set on it, a `department` record after the project's others as its screen makes one; under `id`.
 * One in the Trash (`restore`) is taken out of it, and the create's fields written on it, in the same group.
 */
function departmentCreate(
  records: Records,
  projectId: string,
  type: string,
  set: Record<string, JsonValue>,
  id: string,
  restore: SbdRecord | null,
  parentId: string | null,
): Omit<ProposedChange, 'flags'> {
  // idHeld flags any other id first; this keeps a record from ever being made under one.
  if (!RECORD_ID.test(id)) throw new Error('A department’s record is made only under a record’s id.');
  if (restore && type === 'plan_item') {
    // A plan item brought back (round 2) takes the same steps as a new one: out of the Trash, its fields, then its frames
    // by the Frames tile's edits and the one it shows by the Selection tile's, folded over the record as restored.
    const restored: Record<string, SbdRecord> = { ...records };
    restored[restore.id] = { ...restore, trashedAt: null, trashedBy: null };
    const own: Record<string, JsonValue> = {};
    for (const [field, value] of Object.entries(set)) if (field !== 'shot_ids' && field !== 'shown_shot_id') define(own, field, value);
    const steps: Step[] = [...(Object.keys(own).length > 0 ? [(): Change[] => [{ kind: 'update', id: restore.id, set: own }]] : []), ...frameSteps(restore.id, set)];
    return { writes: [{ kind: 'restore', id: restore.id }, ...foldEdits(restored, steps)], createdId: restore.id };
  }
  if (restore) {
    const update: Change[] = Object.keys(set).length > 0 ? [{ kind: 'update', id: restore.id, set }] : [];
    return { writes: [{ kind: 'restore', id: restore.id }, ...update], createdId: restore.id };
  }
  // A stretch (D.3c) as Cast and crew's Add dates makes one (addStretch): under its person, its note trimmed.
  if (type === 'availability' && parentId !== null) {
    const { from, to, note } = set;
    const made = typeof from === 'string' && typeof to === 'string' ? addStretch(records, parentId, from, to, typeof note === 'string' ? note : '', id) : [];
    if (made.length === 0) throw new Error('A stretch is made only with real dates under a live person.');
    return { writes: made, createdId: id };
  }
  if (type === 'gear_item') {
    const made = newGearItem(records, projectId, id);
    return { writes: [{ ...made, record: { ...made.record, props: { ...made.record.props, ...set } } }], createdId: id };
  }
  // A folder (D.7 part 2b) as the Assets tile's Add folder makes one, at the end of its folder, with its sharing on it.
  if (type === 'folder' && parentId !== null) {
    const made = newFolder(records, projectId, parentId, typeof set.name === 'string' ? set.name : '', id);
    return { writes: made.map((change): Change => (change.kind === 'create' ? { ...change, record: { ...change.record, props: { ...change.record.props, ...set } } } : change)), createdId: id };
  }
  // A link (D.7 part 2b) as the Assets tile's Add link makes one, after what its holder holds, with its folder and sharing.
  if (type === 'media' && parentId !== null) {
    const sortKey = keyAfterKeys(
      Object.values(records)
        .filter((r) => r.parentId === parentId)
        .map((r) => r.sortKey),
    );
    return { writes: [{ kind: 'create', record: { id, type: 'media', parentId, sortKey, props: { title: '', ...set, kind: 'link' } } }], createdId: id };
  }
  // A plan item (D.3b) placed in its setup's plan as the Library places one, at the front.
  if (type === 'plan_item' && parentId !== null) {
    // Its frames linked, and the one it shows picked, by the Frames tile's and the Selection tile's edits (review M1).
    const own: Record<string, JsonValue> = {};
    for (const [field, value] of Object.entries(set)) if (field !== 'shot_ids' && field !== 'shown_shot_id') define(own, field, value);
    return { writes: foldEdits(records, [() => [placePlanItemChange(records, parentId, id, own)], ...frameSteps(id, set)]), createdId: id };
  }
  // No department's row makes any other type; one that would needs its own edit here first.
  if (type !== 'department') throw new Error(`No edit makes a ${type} for a department.`);
  // Past an odd imported key, after the last readable one (6.23), in the Trash too, as departmentAssistantChange keys one.
  const sortKey = keyAfterKeys(
    Object.values(records)
      .filter((r) => r.type === type && r.parentId === projectId)
      .map((r) => r.sortKey),
  );
  return { writes: [{ kind: 'create', record: { id, type, parentId: projectId, sortKey, props: set } }], createdId: id };
}

/**
 * How much a review works out (7.6 round 5): `full`, what Apply would write and every flag; `flags`, the flags alone,
 * without the edits (no step per changed field, no copy of the records) and so without `no_change`, which only the
 * edits can tell. A reader that never shows `no_change` (the assistant's own) takes `flags`, so its work never depends
 * on whether a value equals the stored one.
 */
export type ReviewMode = 'full' | 'flags';

/**
 * What a proposal would write under a scope row, and every flag on it, from the records as they are now. The writes
 * are the UI's own edits; nothing here writes. `slate` is the project's slate numbers (1.26), as the board passes them.
 * In `flags` mode the writes are always [] (ReviewMode).
 */
export function proposedChange(
  records: Records,
  projectId: string,
  proposal: Proposal,
  row: ScopeRow,
  slate: SlateNumbers = NO_SLATE_NUMBERS,
  mode: ReviewMode = 'full',
): ProposedChange {
  // A department's row (D.3) writes since D.4d, through the edits a person makes by hand: a frame's own ticks
  // (frameTickChange), its `department` record, its gear (the Gear tile's) and its lines on a day's list (the Gear picker's).
  const flags: SuggestionFlag[] = [];
  const flagsOnly = (): ProposedChange => ({ flags, writes: [], createdId: null });
  const none = (): ProposedChange => ({ flags, writes: [], createdId: null });
  const entry = scopeType(row, proposal.targetType);
  if (!entry) {
    flags.push({ kind: 'outside_scope', what: 'type', name: cleanText(proposal.targetType, MAX_WORD) || '?' });
    return none();
  }
  if (!entry.kinds.includes(proposal.kind)) {
    flags.push({ kind: 'outside_scope', what: 'kind', name: proposal.kind });
    return none();
  }
  const { data } = proposal;
  if (data.kind !== proposal.kind) {
    flags.push({ kind: 'invalid', field: 'data', problem: 'type' });
    return none();
  }

  if (data.kind === 'create') {
    if (data.type !== proposal.targetType) flags.push({ kind: 'invalid', field: 'type', problem: 'type' });
    const parent = recordOf(records, data.parentId);
    if (!parent) flags.push({ kind: 'gone', what: 'parent' });
    else if (!entry.parents.includes(parent.type) || (parent.type === 'project' && parent.id !== projectId)) flags.push({ kind: 'invalid', field: 'parent_id', problem: 'type' });
    else if (parent.trashedAt !== null) flags.push({ kind: 'trashed', what: 'parent' });
    // A copy's create is made in the copy only as its caller read it (H1): never from "not in the records" alone, since a
    // record the project held, made or erased is gone from them too. Any other create makes a new record of its own.
    const madeInCopy = proposal.createId === undefined || proposal.madeInCopy === true;
    checkFields(entry, data.props, records, null, flags, null, true, null, data.parentId, madeInCopy);
    if (!rowOwns(row, entry, records, { id: null, parentId: data.parentId, props: Object.fromEntries(data.props) })) {
      flags.push({ kind: 'outside_scope', what: 'record', name: cleanText(proposal.targetType, MAX_WORD) || '?' });
    }
    if (proposal.targetType === 'shot' && offDayStatus(records, undefined, data.props.get('shoot_day_id'), data.props.get('status'))) flags.push({ kind: 'cant_apply', why: 'not_need' });
    // A person adds a scene at the end of the board or after a scene ("/" menu), never before the first: neither does
    // Apply. On a board with no live scene, first and last are one place, where + Add Scene puts it (7.0 round 3).
    if (proposal.targetType === 'scene' && data.afterId === null && hasLiveScene(records, projectId)) flags.push({ kind: 'cant_apply', why: 'scene_first' });
    // A new character or place (7.11) is its name: one with none is never made nameless (round 2). An empty one is
    // flagged by its field's own check.
    if ((proposal.targetType === 'character' || proposal.targetType === 'location') && !data.props.has('name')) flags.push({ kind: 'invalid', field: 'name', problem: 'empty' });
    // A copy's create (D.4d) names its record by the copy's id: one the project holds already is never made twice.
    const restore = proposal.createId === undefined ? null : idHeld(records, proposal, row, entry, flags);
    // A record brought back from the Trash (D.3b review, H2) stays where it was, and is the department's own as the create
    // would leave it, not only as it was.
    if (restore !== null && row.department !== undefined) {
      const after: OwnedRecord = { id: restore.id, parentId: restore.parentId, props: { ...restore.props, ...createdProps(entry, data.props) } };
      // Nor does a plan item come back as another kind, or with an icon of another group (round 2, as H3 holds an update).
      const kindChanged = proposal.targetType === 'plan_item' && after.props.kind !== restore.props.kind;
      const wasIcon = iconIdOf(restore.props);
      const iconChanged = proposal.targetType === 'plan_item' && wasIcon !== '' && iconGroup(wasIcon) !== iconGroup(iconIdOf(after.props));
      if (data.parentId !== restore.parentId || kindChanged || iconChanged || !rowOwns(row, entry, records, after)) {
        flags.push({ kind: 'outside_scope', what: 'record', name: cleanText(proposal.targetType, MAX_WORD) || '?' });
      }
    }
    // A plan item that went to the Trash with others (a camera with its marks, a wall with its doors and windows) comes
    // back with them from the project's Trash, never alone (D.3b round 3).
    if (restore !== null && proposal.targetType === 'plan_item' && (trashedWithCamera(records, restore).length > 0 || trashedWithWall(records, restore).length > 0)) {
      flags.push({ kind: 'cant_apply', why: 'trashed_with' });
    }
    if (proposal.targetType === 'plan_item' && row.department !== undefined) {
      const made: SbdRecord = { ...(restore ?? blankRecord(proposal.createId ?? '', 'plan_item', data.parentId)), props: { ...(restore?.props ?? {}), ...Object.fromEntries(data.props) } };
      planItemFlags(records, restore, made, data.props, flags);
    }
    // A stretch (D.3c) is made, or brought back, only as one Cast and crew reads: real dates in order, at most 366 days.
    if (proposal.targetType === 'availability') {
      if (restore !== null && stretchOf(restore) === null) flags.push({ kind: 'invalid', field: 'data', problem: 'unreadable' });
      stretchFlags({ state: 'unavailable', ...(restore?.props ?? {}), ...createdProps(entry, data.props) }, flags);
    }
    // A department's row offers a folder's or a file's trash, never its restore (M1): a create naming one in the Trash.
    if (restore !== null && row.department !== undefined && (proposal.targetType === 'folder' || proposal.targetType === 'media')) flags.push(outsideRecord(proposal.targetType));
    // A department's folder or file (D.7 part 2b): a folder within its tree and 32 deep, a file only as a link.
    if (row.department !== undefined && (proposal.targetType === 'folder' || proposal.targetType === 'media')) folderCreateFlags(records, projectId, proposal.targetType, data, restore, flags, proposal.createId);
    if (!parent || !open(flags)) return none();
    if (row.department !== undefined || proposal.createId !== undefined) {
      if (mode === 'flags') return flagsOnly();
      const made = departmentCreate(records, projectId, proposal.targetType, createdProps(entry, data.props), proposal.createId ?? crypto.randomUUID(), restore, parent.id);
      // A plan item is never written unreadable (D.3b), as no write of the plan host is (unreadableAfter).
      if (proposal.targetType === 'plan_item' && unreadableAfter(records, made.writes)) {
        flags.push({ kind: 'invalid', field: 'data', problem: 'range' });
        return none();
      }
      return { flags, ...made };
    }
    const afterGone = data.afterId !== null && !liveSibling(records, parent.id, data.afterId, null);
    if (afterGone) flags.push({ kind: 'gone', what: 'after' });
    if (mode === 'flags') return flagsOnly();
    const set = createdProps(entry, data.props);
    if (proposal.targetType === 'shot') {
      // Its number comes from the scene's own rule: no row lets a suggestion give one.
      const at = afterGone ? null : (data.afterId ?? START_OF_SCENE);
      const made = addShot(records, projectId, parent.id, at, set, slate);
      return { flags, writes: made.changes, createdId: made.shotId };
    }
    if (proposal.targetType === 'note') {
      const at = afterGone ? null : (data.afterId ?? START_OF_SCENE);
      const made = addNoteChanges(records, parent.id, at, typeof set.text === 'string' ? set.text : '');
      return { flags, writes: made.changes, createdId: made.id };
    }
    if (proposal.targetType === 'character' || proposal.targetType === 'location') {
      // A revised script's new character or place (7.11), made as the import makes one; a name the project has live by
      // now is linked to, never made twice.
      const name = typeof set.name === 'string' ? set.name : '';
      const existing = liveNamed(records, projectId, proposal.targetType, name);
      if (existing !== null) {
        flags.push({ kind: 'existing', type: proposal.targetType, id: existing });
        return { flags, writes: [], createdId: existing };
      }
      const made = namedRecordCreate(records, projectId, proposal.targetType, name);
      return { flags, writes: [made], createdId: made.record.id };
    }
    // After a live scene, or (its after_id gone) at the end, as + Add Scene puts one.
    const made = addSceneChanges(records, projectId, afterGone ? null : data.afterId);
    // The scene's number is the board's (addSceneChanges's), or a revised script's printed one (7.11, checked free above);
    // its other fields join the create, so it's made whole.
    const writes = made.changes.map((change): Change =>
      change.kind === 'create' && change.record.id === made.id ? { ...change, record: { ...change.record, props: { ...change.record.props, ...set } } } : change,
    );
    return { flags, writes, createdId: made.id };
  }

  // Every other kind acts on a record that's there: a call sheet through its day.
  const isSheet = proposal.targetType === 'callsheet';
  const target = recordOf(records, proposal.targetId);
  if (!target) flags.push({ kind: 'gone', what: 'target' });
  else if (target.type !== (isSheet ? 'shoot_day' : proposal.targetType)) flags.push({ kind: 'invalid', field: 'target_type', problem: 'type' });
  // A copy's folder move whose folder, or the folder it is in now, is in the Trash: its own words, which win, never
  // Restore and apply (version 3, "At Apply").
  else if (target.type === 'folder' && data.kind === 'reorder' && row.department !== undefined && (target.trashedAt !== null || recordOf(records, target.parentId)?.trashedAt != null)) {
    flags.push(MOVE_TRASHED);
    return none();
  }
  // A stretch the project has removed already (D.3c review, M2): removing it again changes nothing, said as no change.
  else if (target.trashedAt !== null && !(target.type === 'availability' && data.kind === 'trash')) flags.push({ kind: 'trashed', what: 'target' });
  // A department's own record (D.3), as it is and as an update would leave it.
  if (target && !isSheet && !(rowOwns(row, entry, records, target) && (data.kind !== 'update' || rowOwns(row, entry, records, { ...target, props: updatedProps(entry, target, data.props) })))) {
    flags.push({ kind: 'outside_scope', what: 'record', name: cleanText(proposal.targetType, MAX_WORD) || '?' });
  }
  if (!target || !open(flags)) return none();

  if (data.kind === 'update') {
    const record = isSheet ? dayCallsheet(records, target.id) : target;
    checkFields(entry, data.props, records, record, flags, isSheet ? target : null, false, data.before);
    if (target.type === 'plan_item' && row.department !== undefined) planItemFlags(records, target, { ...target, props: updatedProps(entry, target, data.props) }, data.props, flags);
    // A department's folder or file (D.7 part 2b): a root's sharing only, and never shared more widely.
    if ((target.type === 'folder' || target.type === 'media') && row.department !== undefined) {
      folderUpdateFlags(records, projectId, target, { ...target, props: updatedProps(entry, target, data.props) }, data.props, proposal.copyMade ?? NONE_MADE, flags);
      // A file's or a folder's change applies only while the department's copy still carries it (L3; round 2, L1).
      if (!receives(records, projectId, target, row.department)) flags.push(outsideRecord(target.type));
    }
    // A stretch (D.3c) as it is and as it would be: one Cast and crew can't read is never written over.
    if (target.type === 'availability') {
      if (stretchOf(target) === null) flags.push({ kind: 'invalid', field: 'data', problem: 'unreadable' });
      else stretchFlags(updatedProps(entry, target, data.props), flags);
    }
    if (target.type === 'shot' && data.props.has('shoot_day_id') && !same(data.props.get('shoot_day_id'), target.props.shoot_day_id)) {
      const status = data.props.has('status') ? data.props.get('status') : shotFields(target.props).status;
      if (offDayStatus(records, target.props.shoot_day_id, data.props.get('shoot_day_id'), status)) flags.push({ kind: 'cant_apply', why: 'not_need' });
    }
    const changed: ChangedField[] = [];
    for (const [field, value] of data.props) {
      const rule = scopeField(entry, field);
      if (!rule) continue;
      const now = seen(records, field, rule, record?.props[field], value);
      const then = seen(records, field, rule, data.before.get(field), value);
      if (!same(now, then)) changed.push({ field, then, suggested: value, now });
    }
    if (changed.length > 0) flags.push({ kind: 'changed_since', fields: changed });
    if (!open(flags) || mode === 'flags') return none();
    const writes = foldEdits(records, isSheet ? sheetSteps(data.props, target.id) : updateSteps(entry, data.props, records, target, data.before));
    // A plan item is never written unreadable (D.3b), as no write of the plan host is (unreadableAfter).
    if (target.type === 'plan_item' && unreadableAfter(records, writes)) {
      flags.push({ kind: 'invalid', field: 'data', problem: 'range' });
      return none();
    }
    if (writes.length === 0) flags.push({ kind: 'no_change' });
    return { flags, writes, createdId: null };
  }

  if (newerThan(lastWritten(records, target), proposal.targetUpdatedAt)) flags.push({ kind: 'changed_since', fields: [] });

  if (data.kind === 'trash') {
    // A file's trash, only while the department's copy still carries it (L3).
    if (target.type === 'media' && row.department !== undefined && !receives(records, projectId, target, row.department)) {
      flags.push(outsideRecord('media'));
      return none();
    }
    if (target.type === 'folder' && row.department !== undefined) return folderTrash(records, projectId, target, row.department, proposal.heldUntil, proposal.folderHistory, flags, mode);
    if (mode === 'flags') return flagsOnly();
    if (target.type === 'plan_item') {
      // As the plan's Delete (D.3b): a wall with its doors and windows, a camera with its later positions. One the plan
      // can't read can't be picked there, so it isn't trashed here either.
      const writes = trashPlanItemsChanges(records, [target.id]);
      if (writes.length === 0) {
        flags.push({ kind: 'invalid', field: 'data', problem: 'unreadable' });
        return none();
      }
      // What it takes with it (D.3b review, H1): each the department's own, and as it was when the copy's change came in,
      // when the bring-in held it to the copy; else nothing is trashed.
      if (row.department !== undefined) {
        const sweeps = writes.flatMap((change) => (change.kind === 'trash' && change.id !== target.id ? [change.id] : []));
        const held = (id: string): boolean => {
          const swept = recordOf(records, id);
          return swept !== null && rowOwns(row, entry, records, swept) && (proposal.heldUntil === undefined || Date.parse(swept.updatedAt) < Date.parse(proposal.heldUntil));
        };
        if (!sweeps.every(held)) {
          flags.push({ kind: 'outside_scope', what: 'record', name: cleanText(proposal.targetType, MAX_WORD) || '?' });
          return none();
        }
      }
      return { flags, writes, createdId: null };
    }
    if (target.type === 'availability') {
      if (target.trashedAt !== null) {
        flags.push({ kind: 'no_change' });
        return { flags, writes: [], createdId: null };
      }
      // As Cast and crew's Remove (removeStretch): a trash op, for a stretch it shows; one it can't read it can't remove.
      const writes = stretchOf(target) === null ? [] : removeStretch(records, target.id);
      if (writes.length === 0) {
        flags.push({ kind: 'invalid', field: 'data', problem: 'unreadable' });
        return none();
      }
      return { flags, writes, createdId: null };
    }
    const writes = target.type === 'shot' ? trashShot(records, projectId, target.id, slate) : target.type === 'scene' ? trashScene(records, target.id) : [{ kind: 'trash' as const, id: target.id }];
    return { flags, writes, createdId: null };
  }

  // A department's folder moved (D.7 part 2b), as the Assets tile's Move makes it.
  if (target.type === 'folder' && row.department !== undefined) return folderMove(records, projectId, row, entry, target, data, proposal, flags, mode);
  // reorder: a frame or a note, as a drag on the board moves it (scenes don't move by hand, so the row has no reorder for them).
  const parent = recordOf(records, data.parentId);
  if (!parent) flags.push({ kind: 'gone', what: 'parent' });
  else if (!entry.parents.includes(parent.type)) flags.push({ kind: 'invalid', field: 'parent_id', problem: 'type' });
  // A note moves within its own scene only.
  else if (target.type === 'note' && parent.id !== target.parentId) flags.push({ kind: 'invalid', field: 'parent_id', problem: 'not_found' });
  else if (parent.trashedAt !== null) flags.push({ kind: 'trashed', what: 'parent' });
  if (data.afterId === target.id) flags.push({ kind: 'invalid', field: 'after_id', problem: 'not_found' });
  if (parent && target.type === 'shot' && leavesLockedScene(records, target.id, parent.id)) flags.push({ kind: 'locked' });
  if (!parent || !open(flags)) return none();
  const afterGone = data.afterId !== null && !liveSibling(records, parent.id, data.afterId, target.id);
  if (afterGone) flags.push({ kind: 'gone', what: 'after' });
  if (mode === 'flags') return flagsOnly();
  // Already right after it among the scene's live frames and notes (or first, or last for an after_id gone): no move.
  if (target.parentId === parent.id) {
    const items = boardScene(records, parent).items.map((item) => (item.kind === 'shot' ? item.shot.record.id : item.note.record.id));
    const others = items.filter((id) => id !== target.id);
    const wanted = afterGone ? (others.at(-1) ?? null) : data.afterId;
    if ((items[items.indexOf(target.id) - 1] ?? null) === wanted) {
      flags.push({ kind: 'no_change' });
      return { flags, writes: [], createdId: null };
    }
  }
  const beforeId = afterGone ? null : beforeIdAfter(records, parent.id, data.afterId, target.id);
  const writes = beforeId === undefined ? [] : moveItem(records, projectId, target.id, parent.id, beforeId, slate);
  if (writes.length === 0) flags.push({ kind: 'no_change' });
  return { flags, writes, createdId: null };
}

/**
 * The scope row a suggestion is read under (7.11): with no `scope`, the assistant's, for every source, until the
 * departments add rows of their own (a web reviewer's row comes with Phase 9); `script_revision` made by this app
 * (`source` `app`), the script revision's; any other `scope`, or `script_revision` from anywhere else, none (null):
 * flagged outside the scope and never applied. `source` is the one prop a change file can never set (its reader writes
 * it), so no file can reach the revision's row. With no suggestion, the assistant's (7.6's server).
 *
 * D.4d: a department copy's (`source` `copy`, which only the copy's bring-in writes) is read under the row of the
 * department its `scope` names (`department:wardrobe`), one this version knows; any other scope with that source, none
 * included, is outside the scope. A department's scope from any other source is outside the scope, as before.
 */
export function scopeRowFor(): ScopeRow;
export function scopeRowFor(suggestion: Pick<Suggestion, 'scope' | 'source'>): ScopeRow | null;
export function scopeRowFor(suggestion?: Pick<Suggestion, 'scope' | 'source'>): ScopeRow | null {
  if (suggestion?.source === COPY_SOURCE) {
    const { scope } = suggestion;
    return scope !== null && Object.hasOwn(DEPARTMENT_ROWS, scope) ? (DEPARTMENT_ROWS[scope] ?? null) : null;
  }
  if (!suggestion || suggestion.scope === null) return ASSISTANT_SCOPE;
  return suggestion.scope === SCRIPT_REVISION && suggestion.source === APP_SOURCE ? SCRIPT_REVISION_SCOPE : null;
}

export interface SuggestionReview {
  suggestion: Suggestion;
  flags: SuggestionFlag[];
  /** Whether Apply may write it: pending, readable, in scope, and every flag one a person may apply over. */
  canApply: boolean;
  /** What Apply writes to the project, the suggestion's own update aside; [] when it can't be applied. */
  writes: Change[];
  /** For a `create`: the id of the record Apply would make. */
  createdId: string | null;
}

/**
 * A create's parent or after_id, or a reorder's after_id, may name another create suggestion of the same change file:
 * once that one is applied, it reads as the record it made. Undefined when it names no such suggestion.
 */
function madeBy(records: Records, id: string, changeFileId: string | null, revision?: 'character' | 'location'): { suggestion: Suggestion } | undefined {
  const record = recordOf(records, id);
  if (record?.type !== 'suggestion') return undefined;
  const other = keptSuggestion(record);
  if (other.kind !== 'create' || other.changeFileId === null || other.changeFileId !== changeFileId) return undefined;
  // A revised script's value link (7.11) is followed only to a create of that type the app made from a revision, so no
  // change file's create can stand in for a revision's character or place.
  if (revision !== undefined && (other.source !== APP_SOURCE || other.scope !== SCRIPT_REVISION || other.data?.kind !== 'create' || other.data.type !== revision)) return undefined;
  return { suggestion: other };
}

/**
 * A copy's update of a day's gear list (D.4d), read as the lines it adds and takes off since what the sender saw (its
 * `before`), laid onto the list as stored now: every other line stays as stored, so two departments' parts of one step
 * (split at bring-in) each apply, in either order, and one applied first never makes the other refuse. The `before`
 * read is the stored list with those lines as the sender saw them, so changed since still says when they moved since.
 * The row's own check then holds every line it touches to the department's own gear, against both. With no `before`, or
 * a stored list this version can't read, the data is read as it is (the check refuses what it must).
 */
function ownLinesNow(records: Records, dayId: string | null, data: Extract<SuggestionData, { kind: 'update' }>): Extract<SuggestionData, { kind: 'update' }> {
  const wanted = data.props.get('gear_ids');
  const saw = data.before.get('gear_ids');
  const day = recordOf(records, dayId);
  const stored = day?.type === 'shoot_day' ? day.props.gear_ids : undefined;
  if (!Array.isArray(wanted) || !Array.isArray(saw) || (stored !== undefined && !Array.isArray(stored))) return data;
  const now: readonly JsonValue[] = Array.isArray(stored) ? stored : [];
  const added = wanted.filter((id) => !saw.includes(id));
  const removed = saw.filter((id) => !wanted.includes(id));
  const touched = [...added, ...removed];
  const after = [...now.filter((id) => !removed.includes(id)), ...added.filter((id) => !now.includes(id))];
  const before = [...now.filter((id) => !touched.includes(id) || saw.includes(id)), ...saw.filter((id) => touched.includes(id) && !now.includes(id))];
  return { ...data, props: new Map<string, JsonValue>([...data.props, ['gear_ids', after]]), before: new Map<string, JsonValue>([...data.before, ['gear_ids', before]]) };
}

/** A copy's create (D.4d) by its suggestion's id, only from the same copy; undefined for anything else. */
function copyCreate(records: Records, id: string, copyId: string | null): Suggestion | undefined {
  const record = recordOf(records, id);
  if (record?.type !== 'suggestion' || copyId === null) return undefined;
  const other = keptSuggestion(record);
  return other.source === COPY_SOURCE && other.copyId === copyId && other.kind === 'create' ? other : undefined;
}

/** A pending create of this copy (D.4d) that makes `id`, by its suggestion's id; null for none. */
function pendingCopyCreate(records: Records, id: string | null, copyId: string | null): string | null {
  if (id === null || copyId === null) return null;
  for (const r of recordsOfType(records, 'suggestion')) {
    const { props } = r;
    if (props.source === COPY_SOURCE && props.copy_id === copyId && props.kind === 'create' && props.status === 'pending' && props.target_id === id) return r.id;
  }
  return null;
}

/**
 * Whether a move of the same folder from the same copy that comes later in the copy's order (the order the bring-in
 * placed them: later sort key) has been applied: the later one wins, so this one is refused as superseded.
 */
function laterMoveApplied(records: Records, record: SbdRecord, suggestion: Suggestion): boolean {
  if (suggestion.copyId === null || suggestion.targetId === null) return false;
  return recordsOfType(records, 'suggestion').some((r) => {
    const { props } = r;
    return (
      r.id !== record.id &&
      r.parentId === record.parentId &&
      props.source === COPY_SOURCE &&
      props.copy_id === suggestion.copyId &&
      props.kind === 'reorder' &&
      props.target_id === suggestion.targetId &&
      props.status === 'approved' &&
      r.sortKey > record.sortKey
    );
  });
}

/**
 * A revised script's scene (7.11) as its links read now: each `character_ids` entry and its `location_id` naming a
 * create of a character or place in the same group reads as the record it made once applied, is left out once rejected
 * (it made nothing), and makes the scene wait while pending. `own`: the fields with the pending links left out, for
 * checking what can be checked while it waits.
 */
function revisionLinks(
  records: Records,
  suggestion: Suggestion,
  props: ReadonlyMap<string, JsonValue>,
): { props: Map<string, JsonValue>; own: Map<string, JsonValue>; shown: Map<string, JsonValue>; waitingOn: string[] } {
  const out = new Map(props);
  const own = new Map(props);
  const shown = new Map(props);
  // Every pending link, each once (round 2): Apply the rest takes the scene only when it takes each of them before it.
  const waitingOn: string[] = [];
  const follow = (id: string, type: 'character' | 'location'): { to: string | null; pending: boolean } | undefined => {
    const by = madeBy(records, id, suggestion.changeFileId, type);
    if (!by) return undefined;
    if (by.suggestion.status === 'approved' && by.suggestion.createdId !== null) return { to: by.suggestion.createdId, pending: false };
    if (by.suggestion.status === 'pending') {
      if (!waitingOn.includes(id)) waitingOn.push(id);
      return { to: null, pending: true };
    }
    return { to: null, pending: false };
  };
  const ids = props.get('character_ids');
  if (Array.isArray(ids)) {
    const now: JsonValue[] = [];
    const checked: JsonValue[] = [];
    const seen: JsonValue[] = [];
    for (const id of ids) {
      const link = typeof id === 'string' ? follow(id, 'character') : undefined;
      if (!link) {
        now.push(id);
        checked.push(id);
        seen.push(id);
      } else if (link.to !== null) {
        now.push(link.to);
        checked.push(link.to);
        seen.push(link.to);
      } else if (link.pending) seen.push(id);
    }
    // Two entries can come to name one character (a new one linked to a name the project had): once each.
    out.set('character_ids', [...new Set(now)]);
    own.set('character_ids', [...new Set(checked)]);
    shown.set('character_ids', [...new Set(seen)]);
  }
  const place = props.get('location_id');
  const link = typeof place === 'string' ? follow(place, 'location') : undefined;
  if (link) {
    if (link.to !== null) {
      out.set('location_id', link.to);
      own.set('location_id', link.to);
      shown.set('location_id', link.to);
    } else {
      out.delete('location_id');
      own.delete('location_id');
      if (!link.pending) shown.delete('location_id');
    }
  }
  return { props: out, own, shown, waitingOn };
}

/**
 * A revised script's scene (7.11) as the review screen shows it (round 2): its links read as Apply reads them (an
 * applied character or place as the record it made, a rejected one left out), but a pending one kept as its create's
 * id, which the screen names "to add". Null for any other suggestion: its own data is what is shown.
 */
export function revisionShownProps(records: Records, suggestion: Suggestion): Map<string, JsonValue> | null {
  const { data } = suggestion;
  if (scopeRowFor(suggestion) !== SCRIPT_REVISION_SCOPE || suggestion.targetType !== 'scene' || (data?.kind !== 'create' && data?.kind !== 'update')) return null;
  return revisionLinks(records, suggestion, data.props).shown;
}

/** Most links a chain of places is followed through; a longer one is left to wait, as one that doesn't loop. */
const MAX_CHAIN = 500;

/** The two links a create waits on: the parent its after_suggestion names, and its after_id. */
const waitLinks = (suggestion: Suggestion): string[] => {
  const links: string[] = [];
  if (suggestion.afterSuggestion !== null) links.push(suggestion.afterSuggestion);
  if (suggestion.data?.kind === 'create' && suggestion.data.afterId !== null) links.push(suggestion.data.afterId);
  return links;
};

/**
 * Whether the link `first` (one of the start's two) leads back to the start through pending creates of the same file
 * (7.0 rounds 3 and 4): naming itself, or a chain that comes back round, each create followed by both of its links
 * (its after_id and its after_suggestion), so a loop that mixes them is found too. Such a create would wait on itself
 * for ever, so it is flagged invalid instead. One visited set, at most MAX_CHAIN creates passed: a longer chain reads
 * as waiting. Each review walks the chain from scratch, so reviewing N chained creates costs about N²/2 reads; fine
 * for a change file's size, and 7.2's screen, which reviews them all, can keep it so.
 */
function loopsBack(records: Records, start: Suggestion, first: string): boolean {
  const passed = new Set<string>();
  const ahead = [first];
  while (passed.size < MAX_CHAIN) {
    const id = ahead.pop();
    if (id === undefined) return false;
    if (id === start.id) return true;
    if (passed.has(id)) continue;
    passed.add(id);
    const other = madeBy(records, id, start.changeFileId);
    if (other?.suggestion.status !== 'pending') continue;
    ahead.push(...waitLinks(other.suggestion));
  }
  return false;
}

/**
 * A waiting create's own fields (7.2): what proposedChange checks of the create itself, never of its place, so a field it
 * can never be applied with (a size the board doesn't know) is flagged while its place still waits, and the review
 * screen keeps it out of Apply the rest from the start rather than at its turn. Under a department's row (D.3), whether
 * the record would be its own. Exported for tests.
 */
export function ownFieldFlags(records: Records, targetType: string, data: Extract<SuggestionData, { kind: 'create' }>, row: ScopeRow, madeInCopy = false): SuggestionFlag[] {
  const flags: SuggestionFlag[] = [];
  const entry = scopeType(row, targetType);
  if (!entry) return [{ kind: 'outside_scope', what: 'type', name: cleanText(targetType, MAX_WORD) || '?' }];
  if (!entry.kinds.includes('create')) return [{ kind: 'outside_scope', what: 'kind', name: 'create' }];
  if (data.type !== targetType) flags.push({ kind: 'invalid', field: 'type', problem: 'type' });
  checkFields(entry, data.props, records, null, flags, null, true, null, data.parentId, madeInCopy);
  // A department's own record (D.3), as the create would make it.
  if (!rowOwns(row, entry, records, { id: null, parentId: data.parentId, props: Object.fromEntries(data.props) })) {
    flags.push({ kind: 'outside_scope', what: 'record', name: cleanText(targetType, MAX_WORD) || '?' });
  }
  if (targetType === 'shot' && offDayStatus(records, undefined, data.props.get('shoot_day_id'), data.props.get('status'))) flags.push({ kind: 'cant_apply', why: 'not_need' });
  return flags;
}

/**
 * Whether a copy's create makes a record made in the copy (D.3c review, H1 and L3): one this copy's own create made here
 * (an applied create of the same copy whose `created_id` it is, and which made it new: its `created_at` no earlier than
 * the decision), whatever the project holds of it now; else one the
 * project doesn't hold, read under a department's row, which the bring-in gives such a create only when the project's
 * History shows it never held, made or erased it (copyBringIn.ts, madeInCopy). Never "not in the records" alone.
 */
function copyMadeIt(records: Records, suggestion: Suggestion): boolean {
  const id = suggestion.targetId;
  if (id === null || suggestion.copyId === null) return false;
  // Only a create that made a new record (review 2): a Bring back of a held stretch is applied as a restore and names the
  // held id too, but the record keeps its old created_at, from before the decision. Times that can't be read count as none.
  const stored = recordOf(records, id);
  const createdAt = stored === null ? Number.NaN : Date.parse(stored.createdAt);
  const made = recordsOfType(records, 'suggestion').some((record) => {
    const { props } = record;
    if (props.source !== COPY_SOURCE || props.copy_id !== suggestion.copyId || props.kind !== 'create' || props.status !== 'approved' || props.created_id !== id) return false;
    const decidedAt = typeof props.decided_at === 'string' ? Date.parse(props.decided_at) : Number.NaN;
    return Number.isFinite(createdAt) && Number.isFinite(decidedAt) && createdAt >= decidedAt;
  });
  if (made) return true;
  return recordOf(records, id) === null && scopeRowFor(suggestion) !== null;
}

/**
 * One suggestion against the project as it is now: what Apply would write, and every flag. Null for a record that isn't
 * one. In `flags` mode (ReviewMode), the flags alone: no `no_change`, no writes, and `canApply` is whether it is pending
 * with every flag one a person may apply over.
 */
export function reviewSuggestion(
  records: Records,
  projectId: string,
  suggestionId: string,
  slate: SlateNumbers = NO_SLATE_NUMBERS,
  mode: ReviewMode = 'full',
  history?: FolderHistory,
): SuggestionReview | null {
  const record = recordOf(records, suggestionId);
  if (record?.type !== 'suggestion') return null;
  const suggestion = keptSuggestion(record);
  const flags: SuggestionFlag[] = [];
  if (suggestion.status === null) flags.push({ kind: 'newer', what: 'field', name: 'status' });
  else if (suggestion.status !== 'pending') flags.push({ kind: 'decided', status: suggestion.status });
  if (suggestion.kind === null) flags.push({ kind: 'newer', what: 'kind', name: suggestion.kindName || '?' });
  for (const name of suggestion.unknown) flags.push({ kind: 'newer', what: 'field', name });
  if (suggestion.kind !== null && suggestion.data === null) flags.push({ kind: 'invalid', field: suggestion.dataProblem ?? 'data', problem: 'type' });
  const fromCopy = suggestion.source === COPY_SOURCE;
  // Undone in the copy since (D.4d): a pending one is never applied; an applied one says the project keeps it.
  if (fromCopy && suggestion.withdrawnAt !== null && suggestion.status !== 'rejected') flags.push({ kind: 'withdrawn', applied: suggestion.status === 'approved' });

  let proposed: ProposedChange = { flags: [], writes: [], createdId: null };
  let { data } = suggestion;
  const row = scopeRowFor(suggestion);
  if (row === null) {
    const heldMove = fromCopy ? heldBackMove(records, projectId, suggestion) : null;
    flags.push(
      heldMove !== null
        ? heldMove
        : fromCopy && heldBackTrash(records, projectId, suggestion, record.createdAt, history)
          ? { kind: 'outside_scope', what: 'unseen', name: 'folder' }
          : { kind: 'outside_scope', what: 'field', name: 'scope' },
    );
  }
  if (row !== null && fromCopy && suggestion.afterSuggestion !== null && (data?.kind === 'update' || data?.kind === 'trash' || data?.kind === 'reorder')) {
    // Its target is made by a create of the same copy (D.4d): it waits while that one is pending. A folder move (S7) may
    // name the create of its new parent instead.
    const by = copyCreate(records, suggestion.afterSuggestion, suggestion.copyId);
    if (by?.status === 'pending') flags.push({ kind: 'waiting_create', on: by.id });
  }
  if (row !== null && fromCopy && data?.kind === 'reorder' && suggestion.targetType === 'folder') {
    // Both the moved folder and its new parent made by pending creates of this copy (S7): once the folder's applies, the
    // move still waits for the new parent's, read from the copy's pending suggestions, nothing stored.
    const parentBy = pendingCopyCreate(records, data.parentId, suggestion.copyId);
    if (parentBy !== null && parentBy !== suggestion.afterSuggestion) flags.push({ kind: 'waiting_create', on: parentBy });
    // A later move of the same folder from the same copy applied already: this earlier one is superseded.
    if (laterMoveApplied(records, record, suggestion)) flags.push({ kind: 'cant_apply', why: 'superseded' });
  }
  if (row !== null && suggestion.kind !== null && data !== null) {
    if (data.kind === 'create') {
      const parentBy = suggestion.afterSuggestion;
      // A parent chain that comes back round would wait for ever: it can't be applied (7.0 round 3).
      if (parentBy !== null && loopsBack(records, suggestion, parentBy)) flags.push({ kind: 'invalid', field: 'after_suggestion', problem: 'loop' });
      else if (parentBy !== null) {
        const parent = data.parentId === parentBy ? madeBy(records, parentBy, suggestion.changeFileId) : undefined;
        if (!parent) flags.push({ kind: 'invalid', field: 'after_suggestion', problem: 'not_found' });
        else if (parent.suggestion.status === 'approved' && parent.suggestion.createdId !== null) data = { ...data, parentId: parent.suggestion.createdId };
        else if (parent.suggestion.status === 'rejected') flags.push({ kind: 'gone', what: 'parent' });
        else flags.push({ kind: 'waiting', on: parentBy });
      }
    }
    if (data.kind === 'create' || data.kind === 'reorder') {
      // A sibling made by another suggestion of the same file reads as the record it made, once applied; until then it
      // waits for it (a rejected one made nothing, so the place reads as gone: at the end).
      const afterId = data.afterId;
      const after = afterId === null ? undefined : madeBy(records, afterId, suggestion.changeFileId);
      // After itself, or after a chain of creates that comes back to it: it would wait for ever (7.0 round 3).
      if (data.kind === 'create' && afterId !== null && loopsBack(records, suggestion, afterId)) {
        flags.push({ kind: 'invalid', field: 'after_id', problem: 'loop' });
      } else if (after?.suggestion.status === 'approved' && after.suggestion.createdId !== null) data = { ...data, afterId: after.suggestion.createdId };
      else if (afterId !== null && after?.suggestion.status === 'pending') flags.push({ kind: 'waiting_after', on: afterId });
    }
    // A copy's lines on a day's gear list (D.4d) are its own adds and removes, read onto the list as stored now.
    if (fromCopy && data.kind === 'update' && suggestion.targetType === 'shoot_day') data = ownLinesNow(records, suggestion.targetId, data);
    // A revised script's scene (7.11) names its new characters and place by the creates of its group: read as they are now.
    let own = data;
    if (row === SCRIPT_REVISION_SCOPE && suggestion.targetType === 'scene' && (data.kind === 'create' || data.kind === 'update')) {
      const links = revisionLinks(records, suggestion, data.props);
      for (const on of links.waitingOn) flags.push({ kind: 'waiting_link', on });
      if (data.kind === 'create') own = { ...data, props: links.own };
      data = { ...data, props: links.props };
    }
    const waiting = flags.some(
      (f) => f.kind === 'waiting' || f.kind === 'waiting_after' || f.kind === 'waiting_link' || f.kind === 'waiting_create' || (f.kind === 'gone' && f.what === 'parent') || f.kind === 'invalid',
    );
    if (!waiting) {
      proposed = proposedChange(
        records,
        projectId,
        {
          kind: suggestion.kind,
          targetId: suggestion.targetId,
          targetType: suggestion.targetType,
          targetUpdatedAt: suggestion.targetUpdatedAt,
          data,
          // A copy's create makes its record under the copy's own id (D.4d), made in the copy as copyMadeIt reads it (D.3c).
          ...(fromCopy && data.kind === 'create' ? { createId: suggestion.targetId, madeInCopy: copyMadeIt(records, suggestion) } : {}),
          // D.7 part 2b: what this copy made itself, and the project hasn't re-shared since, may share more widely.
          ...(fromCopy && data.kind !== 'create' && (suggestion.targetType === 'folder' || suggestion.targetType === 'media') ? { copyMade: copyMadeIds(records, suggestion.copyId) } : {}),
          ...(fromCopy && history !== undefined ? { folderHistory: history } : {}),
          ...(fromCopy ? { heldUntil: record.createdAt } : {}),
        },
        row,
        slate,
        mode,
      );
    } else if (own.kind === 'create') flags.push(...ownFieldFlags(records, suggestion.targetType, own, row, fromCopy && copyMadeIt(records, suggestion)));
  }
  // A copy's item in the Trash is restored from the Trash first (D.4d): the copy never sends taking one out.
  const all = [...flags, ...proposed.flags].map((f): SuggestionFlag => (fromCopy && f.kind === 'trashed' && f.what === 'target' ? { ...f, restoreFirst: true } : f));
  // A new character or place linked to one the project has (7.11) writes nothing but its decision, as no change does.
  const canApply =
    suggestion.status === 'pending' && open(all) && (mode === 'flags' || proposed.writes.length > 0 || all.some((f) => f.kind === 'no_change' || f.kind === 'existing'));
  return { suggestion, flags: all, canApply, writes: canApply ? proposed.writes : [], createdId: canApply ? proposed.createdId : null };
}

const CANT_APPLY_WORDS: Readonly<Record<CantApply, MessageKey>> = {
  scene_first: 'suggestion.flag.sceneFirst',
  not_need: 'suggestion.flag.notNeed',
  no_edit: 'suggestion.flag.noEdit',
  already_there: 'suggestion.flag.alreadyThere',
  id_taken: 'suggestion.flag.idTaken',
  other_setup: 'suggestion.flag.otherSetup',
  order_taken: 'suggestion.flag.orderTaken',
  trashed_with: 'suggestion.flag.trashedWith',
  into_itself: 'suggestion.flag.intoItself',
  too_deep: 'suggestion.flag.tooDeep',
  move_trashed: 'suggestion.flag.moveTrashed',
  superseded: 'suggestion.flag.superseded',
};

/** The words of a department's folder's refusals (D.7 part 2b), the draft's own. */
const FOLDER_REFUSAL_WORDS: Readonly<Record<FolderRefusal, MessageKey>> = {
  file: 'suggestion.flag.storedFile',
  wider: 'suggestion.flag.wider',
  unseen: 'suggestion.flag.unseen',
  trash_below: 'suggestion.flag.trashBelow',
  moved_since: 'suggestion.flag.movedSince',
};

/**
 * The words for the flags round 2 added (7.0): a placement or a day the app can't make by hand, and a place that waits
 * for another suggestion; and round 4's loop, a create that would wait on itself. The other flags get their words with
 * the review screen (7.2). Null for those.
 */
export function flagWords(flag: SuggestionFlag): string | null {
  if (flag.kind === 'cant_apply') return t(CANT_APPLY_WORDS[flag.why]);
  if (flag.kind === 'waiting_after') return t('suggestion.flag.waitingAfter');
  if (flag.kind === 'invalid' && flag.problem === 'loop') return t('suggestion.flag.loop');
  return null;
}

const PROBLEM_WORDS: Readonly<Record<Exclude<ValueProblem, 'loop' | 'taken'>, MessageKey>> = {
  type: 'suggestion.problem.type',
  too_long: 'suggestion.problem.tooLong',
  range: 'suggestion.problem.range',
  choice: 'suggestion.problem.choice',
  not_found: 'suggestion.problem.notFound',
  too_many: 'suggestion.problem.tooMany',
  repeated: 'suggestion.problem.repeated',
  empty: 'suggestion.problem.empty',
  unreadable: 'suggestion.problem.unreadable',
  lens_range: 'suggestion.problem.lensRange',
  not_on_day: 'suggestion.problem.notOnDay',
  not_own: 'suggestion.problem.notOwn',
};

/** Fields of the suggestion itself, not of the record it acts on: named as what they are, never by their key. */
const PLACE_FIELDS: ReadonlySet<string> = new Set(['parent_id', 'after_id', 'after_suggestion']);

/** A field's name in the words: its name in the scope row for the target's type, its place, or else the suggestion's data. */
function fieldName(field: string, targetType: string): string {
  if (PLACE_FIELDS.has(field)) return t('suggestion.field.place');
  // The script revision's row holds every field of the assistant's, under the same names (7.11); then the departments'
  // rows (D.3), whose fields a field of the same name names alike.
  for (const row of [SCRIPT_REVISION_SCOPE, ...Object.values(DEPARTMENT_ROWS)]) {
    const entry = scopeType(row, targetType);
    const rule = entry ? scopeField(entry, field) : null;
    if (rule) return t(rule.label);
  }
  return t('suggestion.field.data');
}

/**
 * Every flag in words (7.2's review screen; 7.5's server can say the same): flagWords's own, and the words of every
 * other flag, which flagWords leaves null. `targetType` names an invalid value's field as the scope row names it.
 */
export function reviewFlagWords(flag: SuggestionFlag, targetType = ''): string {
  const own = flagWords(flag);
  if (own !== null) return own;
  switch (flag.kind) {
    case 'decided':
      return t(flag.status === 'rejected' ? 'suggestion.flag.rejected' : 'suggestion.flag.applied');
    case 'newer':
      return t(flag.what === 'kind' ? 'suggestion.flag.newerKind' : 'suggestion.flag.newerField', { name: flag.name });
    case 'outside_scope':
      if (flag.what === 'file' || flag.what === 'wider' || flag.what === 'unseen' || flag.what === 'trash_below' || flag.what === 'moved_since') return t(FOLDER_REFUSAL_WORDS[flag.what]);
      return t(
        flag.what === 'kind'
          ? 'suggestion.flag.outsideKind'
          : flag.what === 'type'
            ? 'suggestion.flag.outsideType'
            : flag.what === 'record'
              ? 'suggestion.flag.outsideRecord'
              : 'suggestion.flag.outsideField',
        { name: flag.name },
      );
    case 'invalid':
      if (flag.problem === 'loop') return t('suggestion.flag.loop');
      // Another department's entry on a frame (D.3d review): said as what it is, not by the row's field words.
      if (flag.problem === 'not_own' && flag.field === 'department_status') return t('suggestion.problem.notOwnEntry');
      if (flag.problem === 'taken') return t(flag.inTrash ? 'suggestion.problem.takenTrash' : 'suggestion.problem.takenBoard', { scene: sceneLabel(flag.number ?? '') });
      return t(PROBLEM_WORDS[flag.problem], { field: fieldName(flag.field, targetType) });
    case 'gone':
      return t(flag.what === 'target' ? 'suggestion.flag.goneTarget' : flag.what === 'parent' ? 'suggestion.flag.goneParent' : 'suggestion.flag.goneAfter');
    case 'trashed':
      // A stretch isn't listed in the Trash (D.3c review, M2): its removal is undone in History.
      if (flag.what === 'target' && targetType === 'availability') return t('suggestion.flag.stretchRemoved');
      if (flag.restoreFirst) return t('suggestion.flag.trashedRestoreFirst');
      return t(flag.what === 'target' ? 'suggestion.flag.trashedTarget' : 'suggestion.flag.trashedParent');
    case 'waiting':
      return t('suggestion.flag.waiting');
    case 'waiting_create':
      return t('suggestion.flag.waitingCreate');
    case 'withdrawn':
      return t(flag.applied ? 'suggestion.flag.withdrawnApplied' : 'suggestion.flag.withdrawn');
    case 'waiting_link':
      return t('suggestion.flag.waitingLink');
    case 'existing':
      return t(flag.type === 'character' ? 'suggestion.flag.existingCharacter' : 'suggestion.flag.existingLocation');
    case 'locked':
      return t('suggestion.flag.locked');
    case 'changed_since':
      return t('suggestion.flag.changedSince');
    case 'no_change':
      return t('suggestion.flag.noChange');
    // flagWords has words for these; kept here so a new flag is a type error until it has its own.
    case 'cant_apply':
    case 'waiting_after':
      return '';
  }
}
