import { list, t, type MessageKey } from '../i18n';
import { ATTACHED_TO, linkUrl } from './attachment';
import { lineWithinRule, MAX_LINE, MAX_LINES, unreadableLines } from './breakdown';
import { folderDepartment, folderName, MAX_FOLDER_NAME } from './folder';
import { isPlainFileName } from './keptScript';
import { SHARING_VALUES } from './sharing';
import { CAMERA_LETTERS, frameLens, freeLetters, gearKind, isFocal, isSensorSize, isSqueeze } from './cameraGear';
import { wallNeeds } from './openings';
import { DEPARTMENT_LABELS, DEPARTMENTS, isDepartment, type Department } from './department';
import { departmentRecord } from './departmentSettings';
import { NOTE_MAX, noteReadable } from './departmentStatus';
import { isOwnPerson, MAX_STRETCH_NOTE } from './availability';
import { GEAR_SOURCES, MAX_QUANTITY, MAX_WATTS } from './gear';
import { cameraFields, iconGroup, iconIdOf, openingsInView, PLAN_ITEM_KINDS, PLAN_MAX_SIZE, PLAN_REACH, planItemFields as wallFields } from './plan';
import { itemLayer } from './planBlocking';
import { itemSetupId } from './planCamera';
import { LAYER_DEPARTMENT } from './planLayers';
import type { JsonValue, Props, RecordType, SbdRecord } from './record';
import { recordsOfType } from './recordIndex';
import { dayPeopleIds } from './schedule';
import { isClockTime, isDayDate } from './shootDay';
import { SHOT_STATUSES } from './shotStatus';
import { DAY_NIGHT, HEIGHTS, INT_EXT, isSceneNumber, MOVES, SHOT_SIZES, SUPPORTS, T_STOPS, sceneFields } from './storyboard';

// What a suggestion may touch (7.0, Kevin, Nov 16: Phase 7 decision 4, departments decision 5): ONE table, rows of
// record type → kinds → fields, each field with the check its values pass. Phase 7 fills the assistant's row; the
// departments' "changes" body adds rows of its own later, read by the same engine (src/core/ops/suggestions.ts). The
// words a person reads about a row ("What the assistant can suggest", Settings in 7.6) are made from the table itself
// (scopeWords), so they can't drift from the rule.
//
// Left out of the assistant's row on purpose: shot and scene numbers and their locks (the project's own rule gives them, and
// slates hold them), approvals, department status and Seen, pictures, sketches and other media, `trashed_*`, custom
// fields, a frame's setup and lens pick (Phase 6's plans, with `suggest_room` in 7.6), a scene's characters (no hand
// edit sets them: 7.7's breakdown brings them back with one, 7.0 round 3), project settings, and anything that holds a
// person's contact details. A field not in a row is refused, never applied "for review".
//
// The script revision's row (7.11) adds exactly three things, only for what the app makes from a script a person
// imported: a scene's characters, a new scene's printed number (on a create only), and a new character or place by its
// name (SCRIPT_REVISION_SCOPE).

/** The kinds format version 1 knows (docs/SBD_FORMAT.md, Change files). */
export const SUGGESTION_KINDS = ['trash', 'update', 'create', 'reorder'] as const;
export type SuggestionKind = (typeof SUGGESTION_KINDS)[number];
export const isSuggestionKind = (value: unknown): value is SuggestionKind => typeof value === 'string' && (SUGGESTION_KINDS as readonly string[]).includes(value);

type Records = Readonly<Record<string, SbdRecord>>;

/** Why a value can't be written: the suggestion is kept, flagged "can't be applied", naming the field. */
export type ValueProblem =
  /** Not the kind of value the field holds (text, a number, a list, an object). */
  | 'type'
  /** Text past the field's length. */
  | 'too_long'
  /** A number outside the field's own range, or not a finite number. */
  | 'range'
  /** Not one of the field's choices. */
  | 'choice'
  /** An id that names no live record of the field's type. */
  | 'not_found'
  /** A list or a map past the field's size. */
  | 'too_many'
  /** The same id twice in a list. */
  | 'repeated'
  /** Taken off, where the field can't be empty. */
  | 'empty'
  /** The project holds something there this version can't read (a newer one's): never written over. */
  | 'unreadable'
  /** A frame's focal length outside the range of the lens picked for it, or taken off while one is picked. */
  | 'lens_range'
  /** A call sheet's times for someone who isn't on its day: the sheet shows only the day's people (4.2). */
  | 'not_on_day'
  /** A create placed after, or under, a chain of creates that comes back to it: it would wait on itself (7.0 round 4). */
  | 'loop'
  /** A new scene's number that a scene of the project already has, live or in the Trash (7.11): never two of one number. */
  | 'taken'
  /** Another department's: its entry on a frame, its gear on a day's list, or a record made for it (D.3). */
  | 'not_own';

/**
 * What a check reads besides the value: the project's records, the record the value would go on (null for one being
 * made, or a call sheet not made yet), and for a call sheet, its day.
 */
export interface FieldContext {
  records: Records;
  record: SbdRecord | null;
  day?: SbdRecord | null;
  /**
   * For an update, what the suggester saw of the field (its `before`), when it gave one: a department's gear lines (D.3)
   * are what it added and took off since then. Undefined otherwise.
   */
  before?: JsonValue;
  /** For a create (D.3b): the record it would be made under, so a plan item's links are read in its own plan. */
  parentId?: string | null;
}

/**
 * The largest value a field holds as stored, for a writer that counts a `before` it may not show (7.6 round 5): text of
 * at most `max` characters, or null; a short value (null, true or false, a number, text of at most SHORT_VALUE
 * characters: a choice, a time); a list of at most `most` ids (each at most ID_CHARS letters, digits and dashes: a
 * UUID); or a map a call sheet edits key by key, whose `before` holds only the keys named, as the sheet reads them.
 * Round 6: what a person can store, which can be more than what a suggestion sends (a title typed past 200 characters
 * in the Inspector, a gear list that keeps every deleted item's id).
 * 7.7: a scene's breakdown list (`lines`), at most `most` lines of at most `max` characters, each one line with no
 * control character or lone surrogate, as the scene's details keep them (src/core/model/breakdown.ts).
 */
export type StoredBound = { kind: 'text'; max: number } | { kind: 'short' } | { kind: 'ids'; most: number } | { kind: 'by_key' } | { kind: 'lines'; most: number; max: number };

/** Longest text a short stored value is (a choice, a time, a number this version writes). */
export const SHORT_VALUE = 20;
/** Longest id a stored list of ids holds, in letters, digits and dashes: a UUID. */
export const ID_CHARS = 36;

export interface ScopeField {
  /** Its name in the words (History's names for fields). */
  label: MessageKey;
  /** Null when the value can be written; else why not. */
  check: (value: JsonValue, context: FieldContext) => ValueProblem | null;
  /**
   * The part of `check` that reads nothing but the value (7.6 round 5: its lengths, choices, ranges and shape), so a
   * writer can run it before it reads the project. Whatever it refuses, `check` refuses too, in any project.
   */
  shape: (value: JsonValue) => ValueProblem | null;
  /** The largest value the field holds as stored (7.6 round 5). */
  stored: StoredBound;
  /** Whether this (checked) value takes the prop off rather than being written: null, and what the field's edit reads as empty. */
  takesOff: (value: JsonValue) => boolean;
  /**
   * For a list of ids: the type its ids name. What the stored list holds that isn't a live record of it (one in the
   * Trash, one gone, something that isn't an id) is what a person can't see: Apply keeps it where it is, and changed
   * since leaves it out (7.0 round 2).
   */
  listOf?: RecordType;
  /** For a map a call sheet edits key by key (its calls and times): only the keys named are set or taken off. */
  byKey?: true;
  /** Given on a `create` only (7.11: a new scene's printed number): an `update` naming it is outside the scope. */
  createOnly?: true;
  /**
   * Given only on the `create` of a record made in the copy (D.3c: a stretch's `note`), which the copy held because it
   * made it: on an update, or on a create naming a record the project holds (live or in the Trash), it is outside the
   * scope. The one kind of field a department's row may name that D.1's table never sends (departmentRowsCopyPin.test.ts).
   */
  madeInCopyOnly?: true;
}

export interface ScopeType {
  /** The type's name in the words: "Frames". */
  label: MessageKey;
  kinds: readonly SuggestionKind[];
  /** The fields an `update` may change and a `create` may give. */
  fields: Readonly<Record<string, ScopeField>>;
  /** The types a `create` or a `reorder` may place it under. */
  parents: readonly RecordType[];
  /**
   * For a department's row (D.3): whether the record is the department's own. Checked on the record as it is and, for a
   * create or an update, as it would be after it, so a change can't move a record into or out of the department.
   * Absent: every record of the type (the department's own part of it is its fields' check).
   */
  owns?: (records: Records, record: OwnedRecord, department: Department) => boolean;
  /** For a department's row: what its line says the type is limited to ("only its own gear"), with `{department}`. */
  limit?: MessageKey;
  /**
   * Kinds the row reads but its line doesn't offer, so the words never say a suggestion can make one. None now: D.7 part
   * 2b's folder move, unsaid while version 2 of the change file carried no `reorder`, is sent in version 3.
   */
  unsaid?: readonly SuggestionKind[];
  /** A kind's own word for this type where the row's line says it otherwise: a folder's `reorder` is a move. */
  kindWords?: Readonly<Partial<Record<SuggestionKind, MessageKey>>>;
}

/** What `owns` reads of a record: its id (null for one a create would make), its parent and its props. */
export interface OwnedRecord {
  id: string | null;
  parentId: string | null;
  props: Readonly<Record<string, JsonValue>>;
}

export interface ScopeRow {
  id: string;
  /** The words' heading: "What the assistant can suggest", or for a department's row "What {department} can change". */
  label: MessageKey;
  /** A department's row (D.3): its department, which `owns` and the words read. */
  department?: Department;
  /** By the target's record type. A call sheet (`callsheet`) is named by its day's id: a day has none until its first note. */
  types: Readonly<Partial<Record<RecordType, ScopeType>>>;
}

/** Longest text a field takes: a title or a name, and an action, a dialogue, a note or a call sheet's notes. */
export const SHORT_TEXT = 200;
export const LONG_TEXT = 10_000;
/** Longest title or scene name a `before` holds as stored (7.6 round 6): the Inspector takes more than SHORT_TEXT. */
export const STORED_TEXT = 1000;
/** Longest id a check reads: a UUID is 36. */
const MAX_ID = 100;
/** Longest list of ids, and most people one call sheet times. */
const MAX_IDS = 500;
/** Most entries a stored list of ids holds (7.6 round 6): the app keeps a deleted item's id on a list for good. */
const STORED_IDS = 2000;

const isObject = (value: JsonValue | undefined): value is { [key: string]: JsonValue } => typeof value === 'object' && value !== null && !Array.isArray(value);

/** A live record of `type` by id; never a key of Object's own (`__proto__`, `constructor`). */
const liveOf = (records: Records, id: string, type: RecordType): boolean => {
  if (id.length > MAX_ID || !Object.hasOwn(records, id)) return false;
  const record = records[id];
  return record?.type === type && record.trashedAt === null;
};

const isNull = (value: JsonValue): boolean => value === null;

/**
 * Text up to `max`; with `emptyOff`, '' and null take it off (a title), else null is refused (an action is '' when empty).
 * As stored, up to `storedMax` (round 6), which can be more than a suggestion sends.
 */
function text(label: MessageKey, max: number, emptyOff = false, storedMax = max): ScopeField {
  const shape = (value: JsonValue): ValueProblem | null => (value === null ? (emptyOff ? null : 'empty') : typeof value !== 'string' ? 'type' : value.length > max ? 'too_long' : null);
  return { label, check: shape, shape, stored: { kind: 'text', max: storedMax }, takesOff: (value) => value === null || (emptyOff && value === '') };
}

/** One of `choices`; with `nullable`, null takes it off. */
function choice(label: MessageKey, choices: readonly (string | number)[], nullable: boolean): ScopeField {
  const shape = (value: JsonValue): ValueProblem | null =>
    value === null ? (nullable ? null : 'empty') : typeof value !== 'string' && typeof value !== 'number' ? 'type' : choices.includes(value) ? null : 'choice';
  return { label, check: shape, shape, stored: { kind: 'short' }, takesOff: isNull };
}

/** A live record's id; with `nullable`, null takes it off. */
function idOf(label: MessageKey, type: RecordType, nullable: boolean): ScopeField {
  const shape = (value: JsonValue): ValueProblem | null => (value === null ? (nullable ? null : 'empty') : typeof value !== 'string' ? 'type' : value.length > MAX_ID ? 'not_found' : null);
  return {
    label,
    check: (value, { records }) => shape(value) ?? (typeof value === 'string' && !liveOf(records, value, type) ? 'not_found' : null),
    shape,
    stored: { kind: 'text', max: MAX_ID },
    takesOff: isNull,
  };
}

/**
 * A list of live records' ids, each once, in order. Something other than a list where the record keeps it (a newer
 * version's) is never written over, as the edits that keep these lists refuse it. With `emptyOff`, [] takes it off.
 */
function idsOf(label: MessageKey, type: RecordType, prop: string, emptyOff: boolean): ScopeField {
  const shape = (value: JsonValue): ValueProblem | null => {
    if (value === null) return emptyOff ? null : 'empty';
    if (!Array.isArray(value)) return 'type';
    if (value.length > MAX_IDS) return 'too_many';
    if (value.some((id) => typeof id !== 'string')) return 'type';
    if (new Set(value).size !== value.length) return 'repeated';
    return null;
  };
  return {
    label,
    check: (value, { records, record }) => {
      const stored = record?.props[prop];
      if (stored !== undefined && !Array.isArray(stored)) return 'unreadable';
      const problem = shape(value);
      if (problem || !Array.isArray(value)) return problem;
      return value.every((id) => typeof id === 'string' && liveOf(records, id, type)) ? null : 'not_found';
    },
    shape,
    stored: { kind: 'ids', most: STORED_IDS },
    takesOff: (value) => value === null || (emptyOff && Array.isArray(value) && value.length === 0),
    listOf: type,
  };
}

/**
 * A scene's breakdown list (7.7, Phase 7 decision 9): lines of text, each within the rule (breakdown.ts: at most
 * MAX_LINE characters, trimmed, one line, no control or format character), at most MAX_LINES of them; null or [] takes
 * it off. Something other than a list of text where the scene keeps it (a newer version's) is never written over. A line repeated isn't refused:
 * Apply adds a line only once (the details' own edit), so no check here compares one line with another.
 */
function lines(label: MessageKey, prop: string): ScopeField {
  const shape = (value: JsonValue): ValueProblem | null => {
    if (value === null) return null;
    if (!Array.isArray(value)) return 'type';
    if (value.length > MAX_LINES) return 'too_many';
    for (const line of value) {
      if (typeof line !== 'string') return 'type';
      if (line.length > MAX_LINE) return 'too_long';
      if (!lineWithinRule(line)) return 'type';
    }
    return null;
  };
  return {
    label,
    check: (value, { record }) => {
      // Something other than a list of text (a newer version's entries beside the lines) is never written over.
      if (unreadableLines(record?.props[prop])) return 'unreadable';
      return shape(value);
    },
    shape,
    stored: { kind: 'lines', most: MAX_LINES, max: MAX_LINE },
    takesOff: (value) => value === null || (Array.isArray(value) && value.length === 0),
  };
}

/** A whole number from `min` to `max`, or null to take it off. */
function wholeNumber(label: MessageKey, min: number, max: number): ScopeField {
  const shape = (value: JsonValue): ValueProblem | null => (value === null ? null : typeof value !== 'number' ? 'type' : Number.isInteger(value) && value >= min && value <= max ? null : 'range');
  return { label, check: shape, shape, stored: { kind: 'short' }, takesOff: isNull };
}

/** A focal length's own bounds, whatever lens is picked: a number above 0 to 2000 mm. */
const lensShape = (value: JsonValue): ValueProblem | null =>
  value === null ? null : typeof value !== 'number' ? 'type' : !Number.isFinite(value) || value <= 0 || value > 2000 ? 'range' : null;

/** A frame's focal length, as the Inspector takes one: above 0 to 2000 mm, inside a picked lens's range; null takes it off, unless a lens is picked. */
const lensMm: ScopeField = {
  label: 'history.field.lensMm',
  check: (value, { records, record }) => {
    const range = record ? (frameLens(records, record)?.fields.range ?? null) : null;
    if (value === null) return range ? 'lens_range' : null;
    const problem = lensShape(value);
    if (problem || typeof value !== 'number') return problem;
    return range && (value < range.min || value > range.max) ? 'lens_range' : null;
  },
  shape: lensShape,
  stored: { kind: 'short' },
  takesOff: isNull,
};

/** A map whose stored value isn't an object is never written over (the call sheet's own edits refuse it too). */
const storedMap = (record: SbdRecord | null, prop: string): 'unreadable' | null => {
  const stored = record?.props[prop];
  return stored !== undefined && !isObject(stored) ? 'unreadable' : null;
};

/** A time on the sheet's or the day's own field: `HH:MM`, or '' and null to take it off, as the field's edit takes ''. */
const clockOrOff = (time: JsonValue | undefined): boolean => time === null || time === '' || (typeof time === 'string' && isClockTime(time));

/**
 * A call sheet's department calls, key by key as the sheet's own edit writes them (departmentCallChange):
 * `{ department id: "HH:MM" }`, where '' or null takes that department's call off. Departments not named stay as they are,
 * one this version can't read included, so the field itself is never taken off whole.
 */
const departmentCallsShape = (value: JsonValue): ValueProblem | null => {
  if (!isObject(value)) return 'type';
  const entries = Object.entries(value);
  if (entries.length > 50) return 'too_many';
  for (const [department, time] of entries) {
    if (!isDepartment(department)) return 'not_found';
    if (!clockOrOff(time)) return 'type';
  }
  return null;
};

const departmentCalls: ScopeField = {
  label: 'history.field.departmentCalls',
  check: (value, { record }) => storedMap(record, 'department_calls') ?? departmentCallsShape(value),
  shape: departmentCallsShape,
  stored: { kind: 'by_key' },
  takesOff: () => false,
  byKey: true,
};

export const PERSON_TIME_KEYS = ['call', 'hmu_ready', 'on_set'] as const;
export type PersonTimeKey = (typeof PERSON_TIME_KEYS)[number];
export const isPersonTimeKey = (key: string): key is PersonTimeKey => (PERSON_TIME_KEYS as readonly string[]).includes(key);

/**
 * A call sheet's person times, key by key as the sheet's own edit writes them (personTimeChange):
 * `{ person id: { call?, hmu_ready?, on_set? } }`, each "HH:MM", or '' and null to take that one off; a person given
 * null has all three taken off. People and keys not named stay as they are, those this version can't read included.
 * Only the day's people (7.0 round 3): when the day has a list (`people_ids`), someone not on it is refused, since the
 * sheet shows only them (4.2); a day without the list (everyone) takes any live person.
 */
const personTimes: ScopeField = {
  label: 'history.field.personTimes',
  check: (value, { records, record, day }) => {
    const stored = storedMap(record, 'person_times');
    if (stored) return stored;
    if (!isObject(value)) return 'type';
    const entries = Object.entries(value);
    if (entries.length > MAX_IDS) return 'too_many';
    const was = record?.props.person_times;
    const onDay = day ? dayPeopleIds(day.props) : null;
    for (const [personId, times] of entries) {
      if (!liveOf(records, personId, 'person')) return 'not_found';
      if (onDay && !onDay.includes(personId)) return 'not_on_day';
      // A person's entry that isn't an object (a newer version's) is never written over, as the sheet's edit refuses it.
      if (isObject(was) && Object.hasOwn(was, personId) && !isObject(was[personId])) return 'unreadable';
      if (times === null) continue;
      if (!isObject(times) || Object.keys(times).length === 0) return 'type';
      for (const [key, time] of Object.entries(times)) if (!isPersonTimeKey(key) || !clockOrOff(time)) return 'type';
    }
    return null;
  },
  shape: (value) => {
    if (!isObject(value)) return 'type';
    const entries = Object.entries(value);
    if (entries.length > MAX_IDS) return 'too_many';
    for (const [, times] of entries) {
      if (times === null) continue;
      if (!isObject(times) || Object.keys(times).length === 0) return 'type';
      for (const [key, time] of Object.entries(times)) if (!isPersonTimeKey(key) || !clockOrOff(time)) return 'type';
    }
    return null;
  },
  stored: { kind: 'by_key' },
  takesOff: () => false,
  byKey: true,
};

/** A day's crew call or wrap (3.7), as the Days tile edits one (dayChange): `HH:MM`, or '' and null to take it off. */
function dayTime(label: MessageKey): ScopeField {
  const shape = (value: JsonValue): ValueProblem | null => (clockOrOff(value) ? null : 'type');
  return { label, check: shape, shape, stored: { kind: 'short' }, takesOff: (value) => value === null || value === '' };
}

/** The assistant's scenes: the script revision's row (7.11) adds to these. */
const ASSISTANT_SCENE: ScopeType = {
  label: 'suggestionScope.type.scene',
  // No reorder: a person can't move a scene on the board today, so neither can a suggestion (7.0 round 2).
  kinds: ['trash', 'update', 'create'],
  parents: ['project'],
  fields: {
    name: text('history.field.name', SHORT_TEXT, false, STORED_TEXT),
    int_ext: choice('history.field.intExt', INT_EXT, false),
    // The Inspector's Time can be set back to none; INT/EXT can't.
    day_night: choice('history.field.dayNight', DAY_NIGHT, true),
    location_id: idOf('history.field.locationId', 'location', false),
    page_eighths: wholeNumber('history.field.pageEighths', 1, 8 * 999),
    // 7.7: the five breakdown lists (decision 9), each written by the details' own edit (breakdownEdits.ts).
    breakdown_props: lines('history.field.breakdownProps', 'breakdown_props'),
    breakdown_wardrobe: lines('history.field.breakdownWardrobe', 'breakdown_wardrobe'),
    breakdown_vehicles: lines('history.field.breakdownVehicles', 'breakdown_vehicles'),
    breakdown_stunts: lines('history.field.breakdownStunts', 'breakdown_stunts'),
    breakdown_vfx: lines('history.field.breakdownVfx', 'breakdown_vfx'),
  },
};

/**
 * The assistant's row (Phase 7 decision 4): frames, scenes and notes; a day's frames (a frame's `shoot_day_id`), the
 * board's order of frames and notes and a day's gear list; a call sheet's notes and calls, the day's crew call and wrap
 * among them. Plan items join it in 7.6 with `suggest_room`. Each field can be emptied by a suggestion only where a
 * person can empty it by hand (the Inspector, the Days tile, the call sheet).
 */
export const ASSISTANT_SCOPE: ScopeRow = {
  id: 'assistant',
  label: 'suggestionScope.assistant',
  types: {
    shot: {
      label: 'suggestionScope.type.shot',
      kinds: ['trash', 'update', 'create', 'reorder'],
      parents: ['scene'],
      fields: {
        title: text('history.field.title', SHORT_TEXT, true, STORED_TEXT),
        size: choice('history.field.size', SHOT_SIZES, false),
        lens_mm: lensMm,
        t_stop: choice('history.field.tStop', T_STOPS, true),
        support: choice('history.field.support', SUPPORTS, true),
        height: choice('history.field.height', HEIGHTS, true),
        move: choice('history.field.move', MOVES, true),
        status: choice('history.field.status', SHOT_STATUSES, false),
        action: text('history.field.action', LONG_TEXT),
        dialogue: text('history.field.dialogue', LONG_TEXT),
        location_id: idOf('history.field.locationId', 'location', true),
        shoot_day_id: idOf('history.field.shootDay', 'shoot_day', true),
        gear_ids: idsOf('history.field.gearIds', 'gear_item', 'gear_ids', true),
      },
    },
    scene: ASSISTANT_SCENE,
    note: {
      label: 'suggestionScope.type.note',
      kinds: ['trash', 'update', 'create', 'reorder'],
      parents: ['scene'],
      fields: { text: text('history.field.text', LONG_TEXT) },
    },
    shoot_day: {
      label: 'suggestionScope.type.shootDay',
      kinds: ['update'],
      parents: [],
      // The day's gear list, and its crew call and wrap: the call sheet's calls (4.2).
      fields: {
        gear_ids: idsOf('history.field.gearIds', 'gear_item', 'gear_ids', true),
        call_time: dayTime('history.field.callTime'),
        wrap_time: dayTime('history.field.wrapTime'),
      },
    },
    callsheet: {
      label: 'suggestionScope.type.callsheet',
      kinds: ['update'],
      parents: [],
      fields: {
        notes: text('history.field.callsheetNotes', LONG_TEXT, true),
        safety_notes: text('history.field.callsheetSafety', LONG_TEXT, true),
        department_calls: departmentCalls,
        person_times: personTimes,
      },
    },
  },
};

/** The `scope` value of a suggestion the app made from a revised script a person imported (7.11). */
export const SCRIPT_REVISION = 'script_revision';

/** The scene of the project holding this number, live or in the Trash, whatever its case; null when none does. */
export function sceneWithNumber(records: Records, number: string): SbdRecord | null {
  const wanted = number.toUpperCase();
  for (const record of Object.values(records)) if (record.type === 'scene' && sceneFields(record.props).number.toUpperCase() === wanted) return record;
  return null;
}

/**
 * A new scene's printed number (7.11), the slate's spelling (importNumbers.ts's slateNumber), on a `create` only: a
 * number any scene of the project has, live or in the Trash, is `taken`, as the first import leaves such a scene out.
 */
const sceneNumberShape = (value: JsonValue): ValueProblem | null =>
  value === null ? 'empty' : typeof value !== 'string' ? 'type' : value.length > SHORT_VALUE || !isSceneNumber(value) ? 'choice' : null;
const sceneNumber: ScopeField = {
  label: 'history.field.number',
  check: (value, { records }) => sceneNumberShape(value) ?? (typeof value === 'string' && sceneWithNumber(records, value) ? 'taken' : null),
  shape: sceneNumberShape,
  stored: { kind: 'short' },
  takesOff: () => false,
  createOnly: true,
};

/** A new character's or place's name (7.11), and nothing else: one line, not empty once trimmed, at most SHORT_TEXT. */
function nameOnly(label: MessageKey): ScopeField {
  const shape = (value: JsonValue): ValueProblem | null => {
    if (value === null) return 'empty';
    if (typeof value !== 'string') return 'type';
    if (value.trim() === '') return 'empty';
    if (value.length > SHORT_TEXT) return 'too_long';
    return /[\p{Cc}\u2028\u2029]/u.test(value) ? 'type' : null;
  };
  return { label, check: shape, shape, stored: { kind: 'text', max: STORED_TEXT }, takesOff: () => false };
}

/**
 * The script revision's row (7.11, Kevin, Dec 7): the assistant's row and exactly three things more, only for
 * suggestions the app itself makes from a script a person imported (`source` `app`, `scope` `script_revision`;
 * src/core/model/suggestion.ts's scopeRowFor): a scene's characters (and a new character by its name), a new scene's
 * printed number, and a new place by its name. A change file never gets it (docs/SBD_FORMAT.md).
 */
export const SCRIPT_REVISION_SCOPE: ScopeRow = {
  id: SCRIPT_REVISION,
  label: 'suggestionScope.scriptRevision',
  types: {
    ...ASSISTANT_SCOPE.types,
    scene: {
      ...ASSISTANT_SCENE,
      fields: { ...ASSISTANT_SCENE.fields, character_ids: idsOf('history.field.characters', 'character', 'character_ids', true), number: sceneNumber },
    },
    character: { label: 'suggestionScope.type.character', kinds: ['create'], parents: ['project'], fields: { name: nameOnly('history.field.name') } },
    location: { label: 'suggestionScope.type.location', kinds: ['create'], parents: ['project'], fields: { name: nameOnly('history.field.name') } },
  },
};

// A department's row (D.3, departments decision 5, docs/SBD_FORMAT.md "What a department may change"): what a change
// coming back from that department may touch, one row per department, built the same way for each. Its own Working on
// it and Done on each frame; its `department` record's "The assistant may read this department's files"; its gear; and
// its gear's lines on a day's gear list. Never the project record (the contact switch) and never people (a person's
// "May let the assistant read every department"). Each record is checked as it is and as it would be (`owns`).
//
// Later rows join this builder, each with Kevin's answer first where it changes the format: its board and the board's
// items, and the files in its folder (D.7). D.3b added plan items of the department's layers, D.3c its people's
// availability (and Cast's and Client's rows hold that alone), D.3d its own note on a frame. A copy's signed change file (D.4) is the one way a change reaches a row: since D.4d a
// suggestion brought in from one (`source` `copy`) is read under its department's row (suggestion.ts's scopeRowFor), and
// Apply writes it through the edits a person makes by hand.

/** A row's id for a department: `department:wardrobe`. */
export const DEPARTMENT_ROW_PREFIX = 'department:';

/** The ticks a department may set in its own entry of a frame's `department_status`: Working on it and Done (D.3). */
export const OWN_TICKS = ['working', 'done'] as const;
/** Its own note there (D.3d), text within NOTE_MAX. */
export const OWN_NOTE = 'note';

/**
 * A frame's `department_status`, key by key: `{ <the department>: { working?, done?, note? } }`, each tick true or false,
 * the note text of at most NOTE_MAX characters (D.3d), or null to take one off; the department given null has both ticks
 * taken off. Any other department's entry is `not_own`; Priority, approvals or any other key in its own entry is `choice`.
 * What the entry keeps besides (Priority, a newer version's keys) stays as it is. A stored value this version can't read
 * (not a map, an entry that isn't one, or a note that isn't text within the bound) is never written over.
 */
function ownTicks(department: Department): ScopeField {
  const shape = (value: JsonValue): ValueProblem | null => {
    if (!isObject(value)) return 'type';
    const entries = Object.entries(value);
    if (entries.length === 0) return 'empty';
    for (const [key, ticks] of entries) {
      if (key !== department) return 'not_own';
      if (ticks === null) continue;
      if (!isObject(ticks) || Object.keys(ticks).length === 0) return 'type';
      for (const [tick, on] of Object.entries(ticks)) {
        if (tick === OWN_NOTE) {
          if (on === null) continue;
          if (typeof on !== 'string') return 'type';
          // Bounded as stored: trimmed first, as the Inspector's edit trims it.
          if (on.trim().length > NOTE_MAX) return 'too_long';
          continue;
        }
        if (!(OWN_TICKS as readonly string[]).includes(tick)) return 'choice';
        if (on !== null && typeof on !== 'boolean') return 'type';
      }
    }
    return null;
  };
  return {
    label: 'suggestionScope.field.ownTicks',
    check: (value, { record }) => {
      const stored = storedMap(record, 'department_status');
      if (stored) return stored;
      const was = record?.props.department_status;
      if (isObject(was) && Object.hasOwn(was, department) && !isObject(was[department])) return 'unreadable';
      // A note this version can't read is kept as stored: a change naming the note never replaces it.
      const entry = isObject(was) && Object.hasOwn(was, department) ? was[department] : undefined;
      const asked = isObject(value) && Object.hasOwn(value, department) ? value[department] : undefined;
      if (isObject(entry) && isObject(asked) && Object.hasOwn(asked, OWN_NOTE) && !noteReadable(entry[OWN_NOTE])) return 'unreadable';
      return shape(value);
    },
    shape,
    stored: { kind: 'by_key' },
    takesOff: () => false,
    byKey: true,
  };
}

/** A live gear item of the department's own. */
const ownGear = (records: Records, id: JsonValue, department: Department): boolean =>
  typeof id === 'string' && liveOf(records, id, 'gear_item') && records[id]?.props.department === department;

/**
 * A day's gear list as the department's lines on it: what it adds and takes off since what the suggester saw (`before`;
 * the list as stored when none was given), each a live gear item of its own, or `not_own` for another department's
 * (`not_found` for something that isn't live gear). Applying would add and take off only those, as the Gear picker
 * does. A list where something else is stored is never written over.
 *
 * Failing closed too (D.3a review): `before` is the suggester's word, so the list it sends is also held to the list as
 * stored now. Every entry that isn't its own live gear (another department's, gear with none, an id in the Trash or
 * gone, which the stored list keeps for good) must stand in both or in neither; one that differs is refused, `not_own`
 * for another department's live gear and `not_found` for the rest. So a copy made before Camera added its body, whose
 * list lacks it, can't take Camera's line off, whatever `before` says; and a list that leaves out an id in the Trash
 * that the stored list keeps is refused rather than read.
 */
function ownGearLines(department: Department): ScopeField {
  const shape = (value: JsonValue): ValueProblem | null => {
    if (value === null) return null;
    if (!Array.isArray(value)) return 'type';
    if (value.length > MAX_IDS) return 'too_many';
    if (value.some((id) => typeof id !== 'string')) return 'type';
    if (new Set(value).size !== value.length) return 'repeated';
    return null;
  };
  return {
    label: 'suggestionScope.field.ownGearLines',
    check: (value, { records, record, before }) => {
      const stored = record?.props.gear_ids;
      if (stored !== undefined && !Array.isArray(stored)) return 'unreadable';
      const problem = shape(value);
      if (problem) return problem;
      const wanted = Array.isArray(value) ? value : [];
      const saw = Array.isArray(before) ? before : Array.isArray(stored) ? stored : [];
      const changed = [...wanted.filter((id) => !saw.includes(id)), ...saw.filter((id) => !wanted.includes(id))];
      for (const id of changed) {
        if (!(typeof id === 'string' && liveOf(records, id, 'gear_item'))) return 'not_found';
        if (!ownGear(records, id, department)) return 'not_own';
      }
      const now: readonly JsonValue[] = Array.isArray(stored) ? stored : [];
      for (const id of [...wanted.filter((v) => !now.includes(v)), ...now.filter((v) => !wanted.includes(v))]) {
        if (ownGear(records, id, department)) continue;
        return typeof id === 'string' && liveOf(records, id, 'gear_item') ? 'not_own' : 'not_found';
      }
      return null;
    },
    shape,
    stored: { kind: 'ids', most: STORED_IDS },
    takesOff: (value) => value === null || (Array.isArray(value) && value.length === 0),
    listOf: 'gear_item',
  };
}

/** A record's department, given on a create only: this department, never another. */
function ownDepartmentField(department: Department): ScopeField {
  const shape = (value: JsonValue): ValueProblem | null =>
    value === null ? 'empty' : typeof value !== 'string' ? 'type' : !isDepartment(value) ? 'choice' : value !== department ? 'not_own' : null;
  return { label: 'history.field.department', check: shape, shape, stored: { kind: 'short' }, takesOff: () => false, createOnly: true };
}

/** A number in (`min`, `max`] or [`min`, `max`] by `ok`; with `nullable`, null takes it off. */
function numberIn(label: MessageKey, ok: (value: number) => boolean, nullable: boolean): ScopeField {
  const shape = (value: JsonValue): ValueProblem | null =>
    value === null ? (nullable ? null : 'empty') : typeof value !== 'number' ? 'type' : Number.isFinite(value) && ok(value) ? null : 'range';
  return { label, check: shape, shape, stored: { kind: 'short' }, takesOff: isNull };
}

/** The most a day rate can be, in the project's currency: past any rental (the Gear tile itself sets none). */
const MAX_DAY_RATE = 1_000_000_000;

/** The project record's id, for a check on a record not made yet. */
const projectOf = (records: Records): string | null => recordsOfType(records, 'project').find((r) => r.parentId === null)?.id ?? null;

/**
 * A camera body's letter: one no other live body of the project has, as the Gear tile offers them (cameraLetterChange);
 * one taken is not among its choices.
 */
const cameraLetterShape = (value: JsonValue): ValueProblem | null =>
  value === null ? 'empty' : typeof value !== 'string' ? 'type' : CAMERA_LETTERS.includes(value) ? null : 'choice';
const cameraLetter: ScopeField = {
  label: 'history.field.cameraLetter',
  check: (value, { records, record }) => {
    const problem = cameraLetterShape(value);
    if (problem || typeof value !== 'string') return problem;
    const projectId = record?.parentId ?? projectOf(records);
    return projectId !== null && !freeLetters(records, projectId, record?.id ?? null).includes(value) ? 'choice' : null;
  },
  shape: cameraLetterShape,
  stored: { kind: 'short' },
  takesOff: isNull,
};

/** Full-frame equivalents (a phone's mode): true, or null to take it off, as the mode pick sets it. */
const focalEquivalentShape = (value: JsonValue): ValueProblem | null => (value === null || value === true ? null : 'type');
const focalEquivalent: ScopeField = { label: 'history.field.focalEquivalent', check: focalEquivalentShape, shape: focalEquivalentShape, stored: { kind: 'short' }, takesOff: isNull };

/** "The assistant may read this department's files": stored only as false; null takes it off (it may). */
const assistantMayReadShape = (value: JsonValue): ValueProblem | null => (value === null || value === false ? null : 'type');
const assistantMayRead: ScopeField = { label: 'history.field.assistantMayRead', check: assistantMayReadShape, shape: assistantMayReadShape, stored: { kind: 'short' }, takesOff: isNull };

/**
 * A gear item's fields, as the Gear tile edits them (src/core/ops/gearEdits.ts), its department given on a create only.
 * What makes an item a camera body or a lens (its `kind`) and a body's or a lens's own fields only in the camera
 * department's row (D.3a review): bodies and lenses are listed across departments (plans read them, frames pick them).
 */
function gearItemFields(department: Department): Readonly<Record<string, ScopeField>> {
  const fields = {
    department: ownDepartmentField(department),
    name: text('history.field.name', SHORT_TEXT, false, STORED_TEXT),
    quantity: numberIn('history.field.quantity', (n) => Number.isInteger(n) && n >= 1 && n <= MAX_QUANTITY, false),
    source: choice('history.field.source', GEAR_SOURCES, false),
    owner: text('history.field.owner', SHORT_TEXT, false, STORED_TEXT),
    day_rate: numberIn('history.field.dayRate', (n) => n >= 0 && n <= MAX_DAY_RATE, true),
    notes: text('history.field.notes', LONG_TEXT),
    // Gear is the kind's absence: null takes it off.
    kind: choice('history.field.kind', ['camera_body', 'lens'], true),
    sensor_width_mm: numberIn('history.field.sensorWidth', isSensorSize, true),
    sensor_height_mm: numberIn('history.field.sensorHeight', isSensorSize, true),
    sensor_mode: text('history.field.sensorMode', SHORT_TEXT, true, STORED_TEXT),
    camera_letter: cameraLetter,
    focal_equivalent: focalEquivalent,
    focal_min_mm: numberIn('history.field.focalMin', isFocal, true),
    focal_max_mm: numberIn('history.field.focalMax', isFocal, true),
    squeeze: numberIn('history.field.squeeze', isSqueeze, true),
    watts: numberIn('history.field.watts', (n) => n > 0 && n <= MAX_WATTS, true),
  };
  if (department === 'camera') return fields;
  const cameraOnly: ReadonlySet<string> = new Set(CAMERA_GEAR_FIELDS);
  return Object.fromEntries(Object.entries(fields).filter(([name]) => !cameraOnly.has(name)));
}

/** A gear item's fields only the camera department's row has (D.3a review). */
export const CAMERA_GEAR_FIELDS = [
  'kind',
  'sensor_width_mm',
  'sensor_height_mm',
  'sensor_mode',
  'camera_letter',
  'focal_equivalent',
  'focal_min_mm',
  'focal_max_mm',
  'squeeze',
] as const;

/** A record whose `department` is this one; a gear item with none is no department's. */
const ofDepartment = (_records: Records, record: OwnedRecord, department: Department): boolean => record.props.department === department;

/**
 * A department's own `department` record: one whose `department` is this one, and a new one only while the department
 * has no live record (as the department's screen makes one, the first time a setting changes).
 */
const ownDepartmentRecord = (records: Records, record: OwnedRecord, department: Department): boolean =>
  record.props.department === department && (record.id !== null || record.parentId === null || departmentRecord(records, record.parentId, department) === null);

// The plan layer row (D.3b, Kevin's answers of Dec 8): a department's plan items, those of its own layers
// (LAYER_DEPARTMENT: camera; lighting and grip, both grip and electric's; set and art, art's; sound; production) in a
// setup's plan. Never the room (a `room` plan: walls, doors, windows, set pieces, underlay and north, no department's),
// blocking (a `blocking` plan: cast marks and moves; cast's and client's rows hold no plan item), the plans themselves,
// or an item with no layer (an underlay, an icon outside every group). Checked as the item is and as it would be, so a
// change never moves an item into or out of a layer (an icon changed into another group) or into another plan.

/** The highest a height reads, metres: a plan's largest size (plan.ts's storedHeight). */
const MOST_HEIGHT = 1000;
/** Most points a stored path holds (none is written yet: 6.7's paths are worked out). */
const MOST_POINTS = 500;

/** Not taken off: a finite number `ok` takes; null refused. */
const planNumber = (label: MessageKey, ok: (value: number) => boolean, nullable = false): ScopeField => numberIn(label, ok, nullable);

/** true or false, or null to take it off; with `only`, the one value the host stores (the other reads as absent). */
function flag(label: MessageKey, only?: boolean): ScopeField {
  const shape = (value: JsonValue): ValueProblem | null => (value === null ? null : typeof value !== 'boolean' ? 'type' : only !== undefined && value !== only ? 'choice' : null);
  return { label, check: shape, shape, stored: { kind: 'short' }, takesOff: isNull };
}

/** Text matching a rule, at most `max` characters; null takes it off. */
function shaped(label: MessageKey, max: number, ok: (value: string) => boolean): ScopeField {
  const shape = (value: JsonValue): ValueProblem | null => (value === null ? null : typeof value !== 'string' ? 'type' : value.length > max ? 'too_long' : ok(value) ? null : 'choice');
  return { label, check: shape, shape, stored: { kind: 'text', max }, takesOff: isNull };
}

/** A path's points (6.2), each `{ x, y }` in metres within the plan's reach; null takes them off. */
const pointsShape = (value: JsonValue): ValueProblem | null => {
  if (value === null) return null;
  if (!Array.isArray(value)) return 'type';
  if (value.length > MOST_POINTS) return 'too_many';
  for (const point of value) {
    if (!isObject(point) || Object.keys(point).some((key) => key !== 'x' && key !== 'y')) return 'type';
    for (const v of [point.x, point.y]) if (typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) > PLAN_REACH) return 'range';
  }
  return null;
};
const planPoints: ScopeField = { label: 'suggestionScope.field.points', check: pointsShape, shape: pointsShape, stored: { kind: 'short' }, takesOff: isNull };

/** A mark's `order`: a key as order.ts makes them (plan.ts's ORDER_KEY), base-62 digits never ending in "0". */
const ORDER_KEY = /^[0-9A-Za-z]*[1-9A-Za-z]$/;
/** An id as a record's: letters, digits, `-` and `_`. */
const ID_TEXT = /^[A-Za-z0-9_-]+$/;
/** An icon's id as the kit names one: its folder and file name (`set-art/sofa`); one the library lacks still reads. */
const ICON_ID = /^[a-z0-9-]+\/[a-z0-9-]+$/;

/** The kinds a plan row makes or reads (review M2, M3): every kind but a path (none is written) and north (the room's). */
const PLAN_ROW_KINDS: readonly string[] = PLAN_ITEM_KINDS.filter((kind) => kind !== 'path' && kind !== 'north');

/** The plan an item is in, or would be made in: the stored record's parent, or a create's. */
const planOf = ({ record, parentId }: FieldContext): string | null => record?.parentId ?? parentId ?? null;

/** A live plan item of the same plan as the item, that `is` reads (review M2: a door's wall, a mark's camera); null takes it off. */
function inPlan(label: MessageKey, is: (props: Readonly<Record<string, JsonValue>>) => boolean): ScopeField {
  const shape = (value: JsonValue): ValueProblem | null => (value === null ? null : typeof value !== 'string' ? 'type' : value.length > MAX_ID ? 'not_found' : null);
  return {
    label,
    check: (value, context) => {
      const problem = shape(value);
      if (problem || typeof value !== 'string') return problem;
      const other = Object.hasOwn(context.records, value) ? context.records[value] : undefined;
      const plan = planOf(context);
      return other?.type === 'plan_item' && other.trashedAt === null && plan !== null && other.parentId === plan && is(other.props) ? null : 'not_found';
    },
    shape,
    stored: { kind: 'text', max: MAX_ID },
    takesOff: isNull,
  };
}

/** A live gear item of one kind (review L2, as the host's pickers: a camera's body only a body, its lens only a lens); null takes it off. */
function gearOfKind(label: MessageKey, kind: 'camera_body' | 'lens'): ScopeField {
  const base = idOf(label, 'gear_item', true);
  return {
    ...base,
    check: (value, context) => {
      const problem = base.check(value, context);
      if (problem || typeof value !== 'string') return problem;
      const gear = context.records[value];
      return gear && gearKind(gear.props) === kind ? null : 'not_found';
    },
  };
}

/** A live gear item of the department's own (D.3b round 2), or null to take it off; another department's is `not_own`. */
function ownGearId(department: Department): ScopeField {
  const base = idOf('history.field.planGear', 'gear_item', true);
  return {
    ...base,
    check: (value, context) => {
      const problem = base.check(value, context);
      if (problem || typeof value !== 'string') return problem;
      return context.records[value]?.props.department === department ? null : 'not_own';
    },
  };
}

/** An icon id; on an update only within its own group (review H3), as the Library swaps an icon for another of its kind. */
const planIconShape = (value: JsonValue): ValueProblem | null =>
  value === null ? null : typeof value !== 'string' ? 'type' : value.length > MAX_ID ? 'too_long' : ICON_ID.test(value) ? null : 'choice';
const planIcon: ScopeField = {
  label: 'suggestionScope.field.icon',
  check: (value, { record }) => {
    const problem = planIconShape(value);
    if (problem || record === null) return problem;
    const was = iconIdOf(record.props);
    const now = typeof value === 'string' ? value : '';
    // A camera, light or frame with no icon of its own reads as its kind's: compared by group only where it has one.
    return was !== '' && iconGroup(was) !== iconGroup(now) ? 'choice' : null;
  },
  shape: planIconShape,
  stored: { kind: 'text', max: MAX_ID },
  takesOff: isNull,
};

/** A box's width; a wall's never shorter than its doors and windows need (review L3, as 6.2b's second review holds it). */
const widthShape = (value: JsonValue): ValueProblem | null =>
  value === null ? 'empty' : typeof value !== 'number' ? 'type' : Number.isFinite(value) && value > 0 && value <= PLAN_MAX_SIZE ? null : 'range';
const wallWidth: ScopeField = {
  label: 'history.field.openingWidth',
  check: (value, { records, record }) => {
    const problem = widthShape(value);
    if (problem || record === null || typeof value !== 'number' || wallFields(record.props) === null) return problem;
    return value < wallNeeds(openingsInView(records, record.id).map((o) => o.fields)) - 1e-4 ? 'range' : null;
  },
  shape: widthShape,
  stored: { kind: 'short' },
  takesOff: isNull,
};

/**
 * A plan item's fields (D.3b): every prop D.1's table sends with a plan item, each checked as the plan host's own edits
 * keep it (src/core/model/plan.ts's readers and bounds: PLAN_REACH, PLAN_MAX_SIZE, heights to 1 000 m, a beam to 360°,
 * watts as gear's), an id by the live record of the type it names. Apply also refuses what would leave the item
 * unreadable, as every write of the host does (unreadableAfter, src/core/ops/planEdits.ts).
 */
function planItemFields(department: Department): Readonly<Record<string, ScopeField>> {
  const reach = (n: number) => Math.abs(n) <= PLAN_REACH;
  const size = (n: number) => n > 0 && n <= PLAN_MAX_SIZE;
  const height = (n: number) => n > 0 && n <= MOST_HEIGHT;
  return {
    // Given on a create only (review H3), as gear's department: a change of kind is a change of layer. Never a path (none
    // is written) nor north (the room's, review M2 and M3).
    kind: { ...choice('history.field.kind', PLAN_ROW_KINDS, false), createOnly: true },
    x: planNumber('history.field.position', reach),
    y: planNumber('history.field.position', reach),
    width: wallWidth,
    height: planNumber('history.field.depth', size),
    rotation: planNumber('history.field.rotation', (n) => n >= 0 && n < 360, true),
    locked: flag('suggestionScope.field.locked'),
    name: text('history.field.name', SHORT_TEXT, true, STORED_TEXT),
    height_m: planNumber('history.field.wallHeight', height, true),
    icon: planIcon,
    points: planPoints,
    // A path's ends (round 2): live items of its own plan, as a door's wall is.
    from: inPlan('history.field.connectorStart', () => true),
    to: inPlan('history.field.connectorEnd', () => true),
    wall_id: inPlan('history.field.wall', (props) => wallFields(props) !== null),
    along_m: planNumber('history.field.alongWall', (n) => n >= 0 && n <= PLAN_REACH, true),
    width_m: planNumber('history.field.openingWidth', size, true),
    hinge: choice('history.field.hinge', ['start', 'end'], true),
    swing: choice('history.field.swing', ['left', 'right'], true),
    sill_height_m: planNumber('history.field.sillHeight', height, true),
    top_height_m: planNumber('history.field.topHeight', height, true),
    body_id: gearOfKind('history.field.cameraBody', 'camera_body'),
    shot_ids: idsOf('history.field.cameraFrames', 'shot', 'shot_ids', true),
    shown_shot_id: idOf('history.field.shownFrame', 'shot', true),
    lens_mm: { label: 'history.field.lensMm', check: lensShape, shape: lensShape, stored: { kind: 'short' }, takesOff: isNull },
    lens_id: gearOfKind('history.field.lensId', 'lens'),
    on_side: flag('history.field.onSide', true),
    stop_at_walls: flag('history.field.stopAtWalls', false),
    // Only the department's own gear (round 2): stricter than the host's picker on purpose, as a scope rule.
    gear_id: ownGearId(department),
    watts: planNumber('history.field.watts', (n) => n > 0 && n <= MAX_WATTS, true),
    beam_deg: planNumber('history.field.beam', (n) => n > 0 && n <= 360, true),
    time: shaped('history.field.sunTime', SHORT_VALUE, isClockTime),
    own_date: shaped('history.field.ownDate', SHORT_VALUE, isDayDate),
    at_photo: flag('history.field.atPhoto'),
    character_id: idOf('history.field.markCharacter', 'character', true),
    camera_id: inPlan('history.field.markCamera', (props) => cameraFields(props) !== null),
    order: shaped('suggestionScope.field.order', MAX_ID, (v) => ORDER_KEY.test(v)),
    media_id: idOf('history.field.mediaId', 'media', true),
    scaled: flag('suggestionScope.field.scaled'),
    scale_m: planNumber('suggestionScope.field.scaleM', (n) => n > 0 && n <= PLAN_REACH, true),
    own_latitude: planNumber('history.field.ownLatitude', (n) => Math.abs(n) <= 90, true),
    own_longitude: planNumber('history.field.ownLongitude', (n) => Math.abs(n) <= 180, true),
    // Read only by History: an id in shape, whatever it names now (the item copied may be in the Trash or gone).
    copied_from: shaped('suggestionScope.field.copiedFrom', MAX_ID, (v) => ID_TEXT.test(v)),
  };
}

/**
 * The department whose plan item this is (D.3b): its layer's (LAYER_DEPARTMENT; a mark's by its camera link, as the plan
 * reads it), only in a setup's plan and only for a department with a plan layer row (never cast's or client's). Null
 * for an item in the room or the blocking, one with no layer, or one under anything but a setup's plan. As stored, or
 * as a change would leave it.
 */
export function planItemDepartment(records: Records, record: OwnedRecord): Department | null {
  const props: Props = record.props;
  // Never north (the room's) nor a path (review M2, M3), whatever plan holds one.
  if (props.kind === 'north' || props.kind === 'path') return null;
  const item: SbdRecord = { id: record.id ?? '', type: 'plan_item', parentId: record.parentId, sortKey: '', props, trashedAt: null, trashedBy: null, createdAt: '', updatedAt: '' };
  // Only in its setup's own plan, the one the plan view reads, the setup and the plan live (itemSetupId, review M2).
  if (itemSetupId(records, item) === null) return null;
  const layer = itemLayer(records, item);
  const department = layer === null ? null : LAYER_DEPARTMENT[layer];
  return department === null || department === 'cast' || department === 'client' ? null : department;
}

/** A plan item of the department's own layers in a setup's plan (D.3b). */
const ownPlanItem = (records: Records, record: OwnedRecord, department: Department): boolean => planItemDepartment(records, record) === department;

/** Whether a department has a plan layer of its own that its row reaches (D.3b): never cast or client. */
const hasPlanLayer = (department: Department): boolean => department !== 'cast' && department !== 'client' && Object.values(LAYER_DEPARTMENT).includes(department);

// The availability row (D.3c, Kevin's answers of Dec 8): the `availability` stretches of the department's own people
// (isOwnPerson: their departments, or for Cast and Client their role), create, update and trash, each checked as it is
// and as it would be, so a stretch never moves to another person. Dates and state as Cast and crew takes them; a note
// only on the create of a stretch made in the copy (madeInCopyOnly), since a copy never holds a stretch's note. Whether
// the person was the department's own when the copy was made is the bring-in's (heldSince, src/core/ops/copyBringIn.ts).

/** A stretch's date, as Cast and crew's date fields give one: a real `YYYY-MM-DD`. Never taken off. */
function stretchDate(label: MessageKey): ScopeField {
  const shape = (value: JsonValue): ValueProblem | null =>
    value === null ? 'empty' : typeof value !== 'string' ? 'type' : value.length > SHORT_VALUE ? 'too_long' : isDayDate(value) ? null : 'choice';
  return { label, check: shape, shape, stored: { kind: 'short' }, takesOff: () => false };
}

/** The availability row's fields: the dates and the one state written; the note made in the copy, as Cast and crew takes it. */
const AVAILABILITY_FIELDS: Readonly<Record<string, ScopeField>> = {
  from: stretchDate('suggestionScope.field.unavailableFrom'),
  to: stretchDate('suggestionScope.field.unavailableTo'),
  state: choice('suggestionScope.field.availabilityState', ['unavailable'], false),
  note: { ...text('suggestionScope.field.availabilityNote', MAX_STRETCH_NOTE), madeInCopyOnly: true },
};

/** A stretch of the department's own people: its person (its parent) live and the department's own as stored. */
const ownStretch = (records: Records, record: OwnedRecord, department: Department): boolean => {
  const person = record.parentId !== null && Object.hasOwn(records, record.parentId) ? records[record.parentId] : undefined;
  return person?.type === 'person' && person.trashedAt === null && isOwnPerson(person.props, department);
};

const AVAILABILITY_ENTRY: ScopeType = {
  label: 'suggestionScope.type.availability',
  kinds: ['create', 'update', 'trash'],
  parents: ['person'],
  owns: ownStretch,
  limit: 'suggestionScope.limit.ownPeople',
  fields: AVAILABILITY_FIELDS,
};

// Its folder (D.7 part 2b, docs/SBD_FORMAT.md "What a department may change in its folder"): the folders below its root
// and the files in its tree, each checked as it is and as it would be after the change (`owns`), so nothing moves into
// or out of the department by the change itself. Its root takes its sharing only, and a copy never makes a root: a
// folder is made under a folder of its tree, never under the project. A file is made only as a link. What else a change
// can't do (a root renamed, moved or trashed; a stored file made in the copy; sharing more widely; a folder's trash
// while it holds what the copy never saw; a move into itself or past 32 deep) is the engine's (suggestion.ts,
// folderFlags), since it reads more than one record. Never the kept script, the project's own folders, another
// department's tree, a `source_path`, a `file`, a `byte_size` or a `mime`: none is a field here, and `owns` keeps the rest out.

/** The kinds of file a department's folder holds as files (an Assets PDF, link or `file`): never the kept script. */
export const FOLDER_FILE_KINDS: readonly string[] = ['pdf', 'link', 'file'];

/** Longest file name a change gives, and longest address: as Open takes one. */
const MAX_FILE_NAME = 255;
const MAX_URL = 2048;

/** A folder's department as a record says it is, or would be: a root's own, else its parent folder's. */
export function folderOwner(records: Records, record: OwnedRecord): Department | null {
  const projectId = projectOf(records);
  if (projectId === null || record.parentId === null) return null;
  if (record.parentId === projectId) return isDepartment(record.props.department) ? record.props.department : null;
  return folderDepartment(records, projectId, record.parentId);
}

/**
 * A file's department as a record says it is, or would be: an Assets PDF, link or `file` (never the kept script, never an
 * issued call sheet's PDF) in a folder of a department's tree, by its `folder_id`. None in no folder.
 */
export function fileOwner(records: Records, record: OwnedRecord): Department | null {
  const projectId = projectOf(records);
  const kind = record.props.kind;
  if (projectId === null || typeof kind !== 'string' || !FOLDER_FILE_KINDS.includes(kind)) return null;
  const parent = record.parentId !== null && Object.hasOwn(records, record.parentId) ? records[record.parentId] : undefined;
  if (parent?.type === 'callsheet') return null;
  const folderId = record.props.folder_id;
  return typeof folderId === 'string' && folderId.length <= MAX_ID ? folderDepartment(records, projectId, folderId) : null;
}

/** A folder's name, as the Assets tile keeps one: trimmed, 1 to 200 characters. */
const folderNameShape = (value: JsonValue): ValueProblem | null => {
  if (value === null) return 'empty';
  if (typeof value !== 'string') return 'type';
  if (value.trim() === '') return 'empty';
  if (Array.from(value).length > MAX_FOLDER_NAME) return 'too_long';
  return folderName(value) === value ? null : 'choice';
};
const folderNameField: ScopeField = {
  label: 'history.field.name',
  check: folderNameShape,
  shape: folderNameShape,
  stored: { kind: 'text', max: MAX_FOLDER_NAME * 2 },
  takesOff: () => false,
};

/** A file's or a folder's own sharing: one of the three, or null to take it off, so it inherits again. */
const sharingField = choice('history.field.sharing', SHARING_VALUES, true);

/** Who a Sensitive file or folder is for: departments this version knows, each once; null or [] takes it off. */
const sharingDepartmentsShape = (value: JsonValue): ValueProblem | null => {
  if (value === null) return null;
  if (!Array.isArray(value)) return 'type';
  if (value.length > DEPARTMENTS.length) return 'too_many';
  if (value.some((d) => typeof d !== 'string')) return 'type';
  if (new Set(value).size !== value.length) return 'repeated';
  return value.every((d) => isDepartment(d)) ? null : 'choice';
};
const sharingDepartmentsField: ScopeField = {
  label: 'history.field.sharingDepartments',
  check: sharingDepartmentsShape,
  shape: sharingDepartmentsShape,
  stored: { kind: 'ids', most: STORED_IDS },
  takesOff: (value) => value === null || (Array.isArray(value) && value.length === 0),
};

/** A PDF's or a file's name: one a file can have on every computer; a PDF's ends `.pdf`. Never on a link. */
const sourceNameShape = (value: JsonValue): ValueProblem | null => {
  if (value === null) return 'empty';
  if (typeof value !== 'string') return 'type';
  if (value.length > MAX_FILE_NAME) return 'too_long';
  return value.trim() === value && isPlainFileName(value) ? null : 'choice';
};
const sourceNameField: ScopeField = {
  label: 'suggestionScope.field.fileName',
  check: (value, { record }) => {
    const problem = sourceNameShape(value);
    if (problem || typeof value !== 'string') return problem;
    const kind = record?.props.kind;
    if (kind === 'link') return 'choice';
    return kind === 'pdf' && !/\.pdf$/i.test(value) ? 'choice' : null;
  },
  shape: sourceNameShape,
  stored: { kind: 'text', max: MAX_FILE_NAME },
  takesOff: () => false,
};

/** A link's address, as the Assets tile keeps one (linkUrl's own form); only on a link. */
const urlShape = (value: JsonValue): ValueProblem | null => {
  if (value === null) return 'empty';
  if (typeof value !== 'string') return 'type';
  if (value.length > MAX_URL) return 'too_long';
  return linkUrl(value) === value ? null : 'choice';
};
const urlField: ScopeField = {
  label: 'history.field.url',
  check: (value, { record }) => urlShape(value) ?? (record !== null && record.props.kind !== 'link' ? 'choice' : null),
  shape: urlShape,
  stored: { kind: 'text', max: MAX_URL },
  takesOff: () => false,
};

/** A link's title ('' for none); only on a link. */
const linkTitleBase = text('history.field.title', SHORT_TEXT, false, STORED_TEXT);
const linkTitleField: ScopeField = {
  ...linkTitleBase,
  check: (value, context) => linkTitleBase.check(value, context) ?? (context.record !== null && context.record.props.kind !== 'link' ? 'choice' : null),
};

const ownFolder = (records: Records, record: OwnedRecord, department: Department): boolean => folderOwner(records, record) === department;
const ownFile = (records: Records, record: OwnedRecord, department: Department): boolean => fileOwner(records, record) === department;

/** The folders of a department's tree (D.7 part 2b). */
const FOLDER_ENTRY: ScopeType = {
  label: 'suggestionScope.type.folder',
  kinds: ['create', 'update', 'trash', 'reorder'],
  parents: ['folder'],
  owns: ownFolder,
  limit: 'suggestionScope.limit.ownFolders',
  // A copy moves its folders within its folders (version 3), as the Assets tile's Move does.
  kindWords: { reorder: 'suggestionScope.kind.moveFolder' },
  fields: { name: folderNameField, sharing: sharingField, sharing_departments: sharingDepartmentsField },
};

/** The files of a department's tree (D.7 part 2b): made only as a link. */
const FILE_ENTRY: ScopeType = {
  label: 'suggestionScope.type.file',
  kinds: ['create', 'update', 'trash'],
  parents: ATTACHED_TO,
  owns: ownFile,
  limit: 'suggestionScope.limit.ownFiles',
  fields: {
    // Given on a create only: the engine takes a link alone, and says a stored file can't come back yet (folderFlags).
    kind: { ...choice('history.field.kind', FOLDER_FILE_KINDS, false), createOnly: true },
    source_name: sourceNameField,
    folder_id: idOf('history.field.folder', 'folder', true),
    sharing: sharingField,
    sharing_departments: sharingDepartmentsField,
    url: urlField,
    title: linkTitleField,
  },
};

/** The departments whose rows hold availability only (Kevin, Dec 8): none of D.3a's ticks, settings, gear or day lines. */
const AVAILABILITY_ONLY: ReadonlySet<Department> = new Set(['cast', 'client']);

/** A department's row (D.3): the same for every department, read by `department`. */
export function departmentRow(department: Department): ScopeRow {
  if (AVAILABILITY_ONLY.has(department)) {
    return { id: `${DEPARTMENT_ROW_PREFIX}${department}`, label: 'suggestionScope.department', department, types: { availability: AVAILABILITY_ENTRY } };
  }
  return {
    id: `${DEPARTMENT_ROW_PREFIX}${department}`,
    label: 'suggestionScope.department',
    department,
    types: {
      shot: {
        label: 'suggestionScope.type.shot',
        kinds: ['update'],
        parents: [],
        limit: 'suggestionScope.limit.ownEntry',
        fields: { department_status: ownTicks(department) },
      },
      department: {
        label: 'suggestionScope.type.department',
        kinds: ['create', 'update'],
        parents: ['project'],
        owns: ownDepartmentRecord,
        limit: 'suggestionScope.limit.ownRecord',
        fields: { department: ownDepartmentField(department), assistant_may_read: assistantMayRead },
      },
      gear_item: {
        label: 'suggestionScope.type.gearItem',
        kinds: ['create', 'update', 'trash'],
        parents: ['project'],
        owns: ofDepartment,
        limit: 'suggestionScope.limit.ownGear',
        fields: gearItemFields(department),
      },
      shoot_day: {
        label: 'suggestionScope.type.shootDay',
        kinds: ['update'],
        parents: [],
        limit: 'suggestionScope.limit.ownGearLines',
        fields: { gear_ids: ownGearLines(department) },
      },
      // D.3c: its own people's unavailable dates.
      availability: AVAILABILITY_ENTRY,
      // D.7 part 2b: the folders and files of its tree.
      folder: FOLDER_ENTRY,
      media: FILE_ENTRY,
      // D.3b: its plan items, for a department with a layer of its own.
      ...(hasPlanLayer(department)
        ? {
            plan_item: {
              label: 'suggestionScope.type.planItem',
              kinds: ['create', 'update', 'trash'],
              parents: ['plan'],
              owns: ownPlanItem,
              limit: 'suggestionScope.limit.ownLayers',
              fields: planItemFields(department),
            } satisfies ScopeType,
          }
        : {}),
    },
  };
}

/** Every department's row by its id, in the call sheet's order. Apart from SCOPE_ROWS: only a copy's suggestion is read under one (D.4d). */
export const DEPARTMENT_ROWS: Readonly<Record<string, ScopeRow>> = Object.fromEntries(DEPARTMENTS.map((d) => [`${DEPARTMENT_ROW_PREFIX}${d}`, departmentRow(d)]));

/**
 * Whether a row takes this record of a type: always, but for a department's row whose type says which are its own.
 * `record` is the record as it is, or as a create or an update would leave it.
 */
export function rowOwns(row: ScopeRow, entry: ScopeType, records: Records, record: OwnedRecord): boolean {
  if (!entry.owns) return true;
  return row.department !== undefined && entry.owns(records, record, row.department);
}

/**
 * Every row by id. One table: the departments' rows are DEPARTMENT_ROWS, beside it, read only for a copy's suggestion (D.4d).
 * The script revision's row (7.11) is chosen by where a suggestion was made, never by a name a record carries, so it
 * isn't listed here.
 */
export const SCOPE_ROWS: Readonly<Record<string, ScopeRow>> = { assistant: ASSISTANT_SCOPE };

/** The row's entry for a type, or null: never one of Object's own keys. */
export const scopeType = (row: ScopeRow, type: string): ScopeType | null => (Object.hasOwn(row.types, type) ? (row.types[type as RecordType] ?? null) : null);

/** A field of a type's entry, or null: never one of Object's own keys (`__proto__`, `constructor`). */
export const scopeField = (entry: ScopeType, field: string): ScopeField | null => (Object.hasOwn(entry.fields, field) ? (entry.fields[field] ?? null) : null);

const KIND_WORD: Readonly<Record<SuggestionKind, MessageKey>> = {
  trash: 'suggestionScope.kind.trash',
  update: 'suggestionScope.kind.update',
  create: 'suggestionScope.kind.create',
  reorder: 'suggestionScope.kind.reorder',
};

/**
 * A row in words, made from the table so it says exactly what the rule allows: its heading, then a line a type,
 * "Frames: move to the Trash, change, add and move. Fields: title, size, lens…". For Settings (7.6).
 */
export function scopeWords(row: ScopeRow): { title: string; lines: string[] } {
  // A department's row (D.3) names its department in the heading and in each line's limit.
  const vars = row.department === undefined ? undefined : { department: DEPARTMENT_LABELS[row.department] };
  const lines = Object.values(row.types).map((entry) => {
    const parts = {
      type: t(entry.label),
      kinds: list(entry.kinds.filter((kind) => !(entry.unsaid ?? []).includes(kind)).map((kind) => t(entry.kindWords?.[kind] ?? KIND_WORD[kind]))),
      // Each name once (D.3b review, L4): a plan item's x and y are both its position, a wall's and an opening's width both width.
      fields: list([...new Set(Object.values(entry.fields).map((field) => t(field.label)))]),
    };
    return entry.limit === undefined ? t('suggestionScope.line', parts) : t('suggestionScope.lineLimited', { ...parts, limit: t(entry.limit, vars) });
  });
  return { title: t(row.label, vars), lines };
}
