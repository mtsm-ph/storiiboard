import { DEPARTMENTS, isDepartment, type Department } from './department';
import { cleanBrandColors, cleanBrandFonts } from './company';
import { isObject } from './departmentStatus';
import { isKeptScript } from './keptScript';
import { contactOnSheet } from './person';
import type { JsonValue, Props, RecordType, SbdRecord } from './record';
import { sheetFrames } from './callsheet';
import { dayPeople, locationsOfFrames } from './schedule';
import { projectShootDays } from './shootDay';

// A department's copy as a file (D.1, private/DEPARTMENTS_DECISIONS.md, decisions 1, 2 and 12): a new .sbd built from
// the records chosen, never the project with parts hidden. The rule everything here follows (Kevin): a file on someone's
// computer can't hide what it contains, so what a department must not read is left out of its copy, and what it must not
// change is refused when its changes come back (D.4, D.5). This file decides what goes in; src/core/storage/
// departmentCopy.ts builds the file from it.
//
// - Every record type is one of three (COPY_TYPES): `shared` (the basics every department works from: the project,
//   scenes, the storyboard's frames, notes and sketches, characters, the schedule, the days' call sheets, locations, the
//   plans, people and the settings presets, decision 16), `department` (a record that belongs to one department, by the
//   prop that says which: in a copy only for that department), or `never` (left out of every partial copy).
// - Every prop of every type is listed too (departmentCopy.test.ts holds the list to the assistant's table, which is held to
//   the code, so a new prop fails until it's decided here). A prop the table doesn't name (a later version's, an
//   import's) is left out: failing closed.
// - Always left out, whatever is picked: History, the Trash (a trashed record and everything under it), the lookups
//   cache, read marks, Seen, named versions, suggestions, and the bytes of every file no record in the copy names.

type Records = Readonly<Record<string, SbdRecord>>;

/** What a record type is in a department's copy. */
export type CopyClass = 'shared' | 'department' | 'never';

/** What a prop is in a department's copy. */
export type CopyProp =
  /** Goes as stored. */
  | 'keep'
  /** A person's contact: only by the call sheet's print rule (personContacts), never with "Leave out contact details". */
  | 'contact_print'
  /**
   * A location's contact as call sheets print it (name and phone): only for a location of a frame on one of the copy's
   * days (locationsOfFrames, as callSheet reads them), never with "Leave out contact details".
   */
  | 'contact_location'
  /** Text that may hold a contact (a frame's or a location's own fields): out with "Leave out contact details". */
  | 'contact_switch'
  /**
   * Public safety details every call sheet prints for everyone (the nearest hospital's phone and address): contact-shaped,
   * so listed with the contacts, but they always go, whatever the switch says.
   */
  | 'contact_public'
  /** The project's company: only the keys on COMPANY_KEYS, never its address, phone, email or website. */
  | 'company'
  /** A scout photo's place and time: out with "Leave out contact details". */
  | 'place_switch'
  /** A call sheet's or a shoot day's own notes: only on the copy's days. */
  | 'day_notes'
  /** A file's path: kept only when it is relative to the project (relativePath), never one naming a computer's folders. */
  | 'relative_path'
  /** Dialogue or action: out with "Leave out dialogue and action" (decision 12). */
  | 'script_text'
  /** An object by department id: only the copy's departments' entries. */
  | 'by_department'
  /** Never in a partial copy. */
  | 'left_out';

export interface CopyTypeRule {
  readonly class: CopyClass;
  /**
   * For a `department` record, how its department is read: its own `department` prop, or its parent's (a board's
   * items). A record whose department reads as none is `noDepartment`.
   */
  readonly departmentBy?: 'prop' | 'parent';
  readonly noDepartment?: 'shared' | 'never';
  /**
   * For a `department` record of a department not picked: left out (the default), or in as view only, its changes
   * refused when they come back (gear: plans read bodies and lenses, and frames and day lists name gear, so a body or
   * lens never falls back to another one in a copy).
   */
  readonly otherDepartments?: 'view_only' | 'left_out';
  /**
   * For a record in as view only: the props whose rule differs from `props` there (round 3, F3: another department's gear
   * goes without what it costs and its notes).
   */
  readonly viewOnlyProps?: Readonly<Record<string, CopyProp>>;
  readonly props: Readonly<Record<string, CopyProp>>;
}

const k = 'keep' as const;
/** Every prop of a type, kept. */
const kept = (props: readonly string[]): Readonly<Record<string, CopyProp>> => Object.fromEntries(props.map((p) => [p, k]));

/**
 * The company's keys that go in a copy (company.ts, `companyProp`): its name, which call sheets print, and its logo and
 * brand. Its address, phone, email and website never go, and a key not listed (a later version's) never goes either.
 */
export const COMPANY_KEYS = ['name', 'profile_id', 'logo_id', 'logo_source', 'brand_colors', 'brand_fonts'] as const;

/**
 * Every record type and every prop (docs/SBD_FORMAT.md describes each). D.1's choices where the decisions are silent:
 * free boards and decks are left out (only a department's own board goes, with that department); every gear item goes,
 * another department's as view only (round 2's ruling); Assets' PDFs and links, the kept script (7.7), availability and suggestions are left out; the
 * client's contact is left out (no call sheet prints it).
 */
export const COPY_TYPES: Readonly<Record<RecordType, CopyTypeRule>> = {
  project: {
    class: 'shared',
    props: {
      ...kept(['title', 'name', 'notes', 'state', 'stage', 'logline', 'format', 'runtime', 'deliverables', 'aspect_ratio']),
      ...kept(['shot_letters_allow_io', 'setup_minutes', 'hmu_minutes', 'currency', 'look', 'theme', 'watermark']),
      assistant_contact_details: k,
      company: 'company',
      client: 'left_out',
    },
  },
  scene: {
    class: 'shared',
    props: {
      ...kept(['number', 'name', 'heading', 'int_ext', 'day_night', 'location_id', 'page_eighths', 'character_ids']),
      ...kept(['characters', 'numbers_locked', 'room_id', 'palette']),
      ...kept(['breakdown_props', 'breakdown_wardrobe', 'breakdown_vehicles', 'breakdown_stunts', 'breakdown_vfx']),
      department_approvals: 'by_department',
    },
  },
  shot: {
    class: 'shared',
    props: {
      ...kept(['number', 'title', 'size', 'lens_mm', 'lens_id', 't_stop', 'support', 'height', 'move', 'status']),
      ...kept(['departments', 'media_id', 'shoot_day_id', 'setup_id', 'location_id', 'gear_ids', 'picture_ai', 'crop']),
      clip: k,
      action: 'script_text',
      dialogue: 'script_text',
      department_status: 'by_department',
      // A frame's own fields may hold a contact ("Owner's cell").
      custom: 'contact_switch',
    },
  },
  setup: { class: 'shared', props: kept(['name']) },
  note: { class: 'shared', props: kept(['text']) },
  character: { class: 'shared', props: kept(['name', 'cast_id']) },
  stroke: { class: 'shared', props: kept(['tool', 'points', 'width', 'pressures']) },
  // By allow-list (mediaGoes): pictures and videos follow what they sit in, and an issued call sheet's PDF goes on the
  // copy's days; nothing else (a kept script, Assets' PDFs and links, a kind a later version adds). A file's path on the
  // computer it came from names that computer's user folders, and a video's cloud link opens it for anyone: both left out.
  media: {
    class: 'shared',
    props: {
      ...kept(['kind', 'file', 'mime', 'width', 'height', 'color_space', 'source_name', 'source_size', 'byte_size', 'title']),
      ...kept(['role', 'duration_frames', 'fps', 'start_timecode', 'sar', 'rotation', 'codec', 'has_audio', 'hdr', 'bit_depth']),
      ...kept(['poster', 'lut', 'from_video', 'taken_offset', 'issue_version', 'issued_at', 'issued_by', 'issued_zone']),
      ...kept(['fingerprint', 'fingerprint_version', 'format', 'imported_at']),
      // Kept only relative to the project (a video beside it); an absolute path names that computer's folders.
      source_path: 'relative_path',
      url: 'left_out',
      taken_at: 'place_switch',
      gps_latitude: 'place_switch',
      gps_longitude: 'place_switch',
    },
  },
  location: {
    class: 'shared',
    props: {
      // Addresses and parking stay: every call sheet prints them for everyone.
      ...kept(['name', 'status', 'power', 'notes', 'time_zone', 'country_code', 'address', 'parking', 'latitude']),
      ...kept(['longitude', 'map_name', 'map_moved', 'light_photo_id']),
      ...kept(['hospital_name', 'hospital_emergency', 'hospital_source', 'hospital_latitude', 'hospital_longitude']),
      // Public and for safety: every call sheet's safety box prints them for everyone.
      hospital_address: 'contact_public',
      hospital_phone: 'contact_public',
      // Printed on the sheets of the days the location is used, so only for those of the copy's days.
      contact_name: 'contact_location',
      contact_phone: 'contact_location',
      // No call sheet prints it.
      contact_email: 'left_out',
      custom: 'contact_switch',
    },
  },
  person: {
    class: 'shared',
    props: {
      ...kept(['name', 'role', 'departments', 'title', 'full_view', 'contact_on_sheet', 'assistant_all_departments']),
      phone: 'contact_print',
      email: 'contact_print',
      // A person's notes and own fields may hold a contact: they follow the same rule as the phone and the email.
      notes: 'contact_print',
      custom: 'contact_print',
    },
  },
  department: { class: 'department', departmentBy: 'prop', noDepartment: 'never', props: kept(['name', 'department', 'assistant_may_read']) },
  gear_item: {
    class: 'department',
    departmentBy: 'prop',
    noDepartment: 'shared',
    otherDepartments: 'view_only',
    viewOnlyProps: { day_rate: 'left_out', notes: 'left_out', owner: 'left_out' },
    props: kept([
      'name',
      'department',
      'quantity',
      'source',
      'owner',
      'day_rate',
      'notes',
      'kind',
      'sensor_width_mm',
      'sensor_height_mm',
      'sensor_mode',
      'camera_letter',
      'focal_equivalent',
      'focal_min_mm',
      'focal_max_mm',
      'squeeze',
      'watts',
    ]),
  },
  shoot_day: { class: 'shared', props: { ...kept(['date', 'call_time', 'wrap_time', 'crew', 'people_ids', 'gear_ids']), notes: 'day_notes' } },
  callsheet: { class: 'shared', props: { ...kept(['department_calls', 'person_times']), notes: 'day_notes', safety_notes: 'day_notes' } },
  plan: { class: 'shared', props: kept(['kind', 'name', 'location_id', 'ceiling_height_m']) },
  plan_item: {
    class: 'shared',
    props: kept([
      'kind',
      'x',
      'y',
      'width',
      'height',
      'rotation',
      'locked',
      'name',
      'height_m',
      'icon',
      'points',
      'from',
      'to',
      'wall_id',
      'along_m',
      'width_m',
      'hinge',
      'swing',
      'sill_height_m',
      'top_height_m',
      'body_id',
      'shot_ids',
      'shown_shot_id',
      'lens_mm',
      'lens_id',
      'on_side',
      'stop_at_walls',
      'gear_id',
      'watts',
      'beam_deg',
      'time',
      'own_date',
      'at_photo',
      'character_id',
      'camera_id',
      'order',
      'media_id',
      'scaled',
      'scale_m',
      'own_latitude',
      'own_longitude',
      'copied_from',
    ]),
  },
  board: {
    class: 'department',
    departmentBy: 'prop',
    noDepartment: 'never',
    props: kept(['name', 'kind', 'department', 'page_format', 'page_orientation', 'scene_ids', 'location_ids', 'character_ids', 'background']),
  },
  board_item: {
    class: 'department',
    departmentBy: 'parent',
    noDepartment: 'never',
    // A picture's original path on the computer it came from names that computer's user folders: left out, as a
    // media record's is; the stored picture and its `source_name` go.
    props: {
      source_path: 'left_out',
      ...kept([
        'kind',
        'x',
        'y',
        'width',
        'height',
        'rotation',
        'text',
        'title',
        'label',
        'color',
        'fill',
        'stroke',
        'font_family',
        'font_size',
        'font_weight',
        'font_italic',
        'align',
        'media_id',
        'file',
        'source_name',
        'url',
        'shot_id',
        'scene_id',
        'field',
        'from',
        'to',
        'route',
        'start_head',
        'end_head',
        'orientation',
        'crop',
        'border',
        'border_color',
        'border_width',
        'poster',
      ]),
    },
  },
  design: { class: 'never', props: {} },
  comment: { class: 'never', props: {} },
  suggestion: {
    class: 'never',
    props: Object.fromEntries(
      [
        'kind',
        'target_id',
        'target_type',
        'target_label',
        'target_updated_at',
        'status',
        'source',
        'scope',
        'change_file_id',
        'author',
        'note',
        'data',
        'suggested_at',
        'decided_by',
        'decided_at',
        'created_id',
        'after_suggestion',
      ].map((p) => [p, 'left_out' as const]),
    ),
  },
  // A stretch's props as availability.ts stores them (D.3a: the list named props no stretch has).
  availability: { class: 'never', props: { from: 'left_out', to: 'left_out', state: 'left_out', note: 'left_out' } },
  // This computer's look and layout, carried in the project (decision 16: presets travel in every copy).
  settings_preset: { class: 'shared', props: kept(['name', 'settings']) },
};

/** The prop rules that are about contact details. */
const CONTACT_RULES: ReadonlySet<CopyProp> = new Set(['contact_print', 'contact_location', 'contact_switch', 'contact_public', 'company']);

/** Contact props a partial copy never holds (`left_out` in the table), listed here so the contact list is whole. */
const LEFT_OUT_CONTACTS = ['project.client', 'location.contact_email'] as const;

/**
 * Every prop that holds contact details, as `type.prop`, with the rule it follows. `contact_public` (the nearest
 * hospital's phone and address) is listed though it always goes: it is public, and every call sheet's safety box prints
 * it for everyone, so a crew member must always have it.
 */
export const CONTACT_PROPS: Readonly<Record<string, CopyProp>> = Object.fromEntries([
  ...Object.entries(COPY_TYPES).flatMap(([type, rule]) =>
    Object.entries(rule.props)
      .filter(([, how]) => CONTACT_RULES.has(how))
      .map(([prop, how]) => [`${type}.${prop}`, how] as const),
  ),
  ...LEFT_OUT_CONTACTS.map((name) => [name, 'left_out'] as const),
]);

/** Every prop that holds dialogue or action text, as `type.prop`. */
export const SCRIPT_TEXT_PROPS: readonly string[] = Object.entries(COPY_TYPES).flatMap(([type, rule]) =>
  Object.entries(rule.props)
    .filter(([, how]) => how === 'script_text')
    .map(([prop]) => `${type}.${prop}`),
);

/** What the person exporting picks. */
export interface CopyChoice {
  /** The copy's own departments; at least one. */
  readonly departments: readonly Department[];
  /** "Leave out contact details". */
  readonly leaveOutContacts: boolean;
  /** "Leave out dialogue and action". */
  readonly leaveOutText: boolean;
}

/** What goes in a copy: the records with only the props that go, and what the list before the file says. */
export interface CopyContents {
  /** The records that go, each with only its props that go, parents before children. */
  readonly records: readonly SbdRecord[];
  /** The department records among them that are the copy's own (gear items, boards and their items, department settings). */
  readonly own: ReadonlySet<string>;
  /** Other departments' records in it as view only (their gear). */
  readonly viewOnly: ReadonlySet<string>;
  /** People whose phone, email, notes or own fields go (the print rule), with at least one of them set. */
  readonly contacts: ReadonlySet<string>;
  /** Locations whose contact's name or phone goes (the copy's days' locations), with one of them set. */
  readonly locationContacts: ReadonlySet<string>;
  /** Shoot days with someone from the copy's departments on them. */
  readonly days: ReadonlySet<string>;
  /** Issued call sheets that go (their PDFs). */
  readonly issuedSheets: number;
  /** Frames and locations whose own fields (`contact_switch`) go, with one set. */
  readonly ownFields: ReadonlySet<string>;
  /** Scout photos whose place or time (`place_switch`) goes. */
  readonly places: ReadonlySet<string>;
  /** Videos that go without the path to their file (an absolute one, left out): relinked in the copy. */
  readonly videosWithoutPath: number;
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** A record's department by its rule's prop, or null. */
function ownDepartment(record: SbdRecord, records: Records): string | null {
  const rule = COPY_TYPES[record.type];
  if (rule.class !== 'department') return null;
  const from = rule.departmentBy === 'parent' ? (record.parentId ? records[record.parentId] : undefined) : record;
  const department = from?.props.department;
  return typeof department === 'string' && department !== '' ? department : null;
}

/**
 * The days a copy's contacts follow (decision 2): live shoot days with someone from one of the copy's departments on
 * them (the day's `people_ids`, or everyone while the day has no list, as the call sheet reads it).
 */
export function departmentDays(records: Records, projectId: string, departments: readonly Department[]): Set<string> {
  const wanted = new Set<string>(departments);
  const days = new Set<string>();
  for (const day of projectShootDays(records, projectId)) {
    if (dayPeople(records, projectId, day.record).some((p) => p.fields.departments.some((d) => wanted.has(d)))) days.add(day.record.id);
  }
  return days;
}

/**
 * Whose phone and email go in a copy (the call sheet's print rule, decision 2): people on one of `days`, and only where
 * their record lets them print on call sheets (`contact_on_sheet`, else on for crew and off for cast). None with "Leave
 * out contact details".
 */
export function personContacts(records: Records, projectId: string, days: ReadonlySet<string>, leaveOut: boolean): Set<string> {
  const people = new Set<string>();
  if (leaveOut) return people;
  for (const day of projectShootDays(records, projectId)) {
    if (!days.has(day.record.id)) continue;
    for (const person of dayPeople(records, projectId, day.record)) if (contactOnSheet(person.fields)) people.add(person.record.id);
  }
  return people;
}

/**
 * The locations whose contact goes (decision 2, the print rule): those of the frames on `days`' call sheets, read as
 * callSheet reads them (sheetFrames, then locationsOfFrames: a frame's own location, else its scene's). None with "Leave
 * out contact details".
 */
export function dayLocations(records: Records, projectId: string, days: ReadonlySet<string>, leaveOut: boolean): Set<string> {
  const locations = new Set<string>();
  if (leaveOut) return locations;
  for (const day of days) for (const { record } of locationsOfFrames(records, sheetFrames(records, projectId, day))) locations.add(record.id);
  return locations;
}

/** The kinds of media a partial copy can hold: pictures and videos (round 2, L4). An issued call sheet's PDF is mediaGoes's. */
const MEDIA_KINDS: ReadonlySet<string> = new Set(['image', 'video']);

/**
 * Whether a media record goes, given that what it sits in goes. By allow-list: a picture or a video, or an issued call
 * sheet's PDF (a `pdf` under a `callsheet`) for one of the copy's days and never with "Leave out contact details", since
 * it prints the phone numbers its day's sheet showed. Nothing else: never a kept script (7.7, decision 12: "the script
 * file itself is never in a department's copy unless chosen"; D.1 offers no choice), an Assets PDF or link, or a kind a
 * later version adds.
 */
function mediaGoes(record: SbdRecord, parent: SbdRecord, days: ReadonlySet<string>, choice: CopyChoice): boolean {
  const kind = record.props.kind;
  if (parent.type === 'callsheet') return kind === 'pdf' && !choice.leaveOutContacts && parent.parentId !== null && days.has(parent.parentId);
  return typeof kind === 'string' && MEDIA_KINDS.has(kind) && !isKeptScript(record);
}

/** What copyProps reads besides the choice. */
interface PropContext {
  choice: CopyChoice;
  contacts: ReadonlySet<string>;
  locations: ReadonlySet<string>;
  days: ReadonlySet<string>;
  viewOnly: ReadonlySet<string>;
}

/**
 * A path relative to the project (F5): not absolute, no drive (`C:`), no leading slash or backslash, no `..` segment and
 * no scheme. Only such a path, beside the project, can go in a copy without naming a computer's folders.
 */
export function relativePath(value: JsonValue | undefined): value is string {
  if (typeof value !== 'string' || value === '' || value !== value.trim()) return false;
  // Round 4: no control character, and no bidi control that could make a path read as another.
  // eslint-disable-next-line no-control-regex -- control characters are exactly what's refused here
  if (/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/.test(value)) return false;
  if (/^[\\/]/.test(value) || value.startsWith('~')) return false;
  // No segment holds a colon: a drive (`C:`), a scheme (`file:`) or an alternate stream (`a.mov:x`), anywhere in it.
  return !value.split(/[\\/]/).some((part) => part === '..' || part.includes(':'));
}

/**
 * The company as it goes (F4): rebuilt from the allow-list, each value read as its own reader reads it, never copied raw:
 * text where text is kept, brand colours and fonts through company.ts's cleaners.
 */
function companyCopy(value: { [key: string]: JsonValue }): { [key: string]: JsonValue } {
  const out: { [key: string]: JsonValue } = {};
  for (const key of ['name', 'profile_id', 'logo_id', 'logo_source'] as const) {
    const item = value[key];
    if (typeof item === 'string') out[key] = item;
  }
  if (value.brand_colors !== undefined) out.brand_colors = cleanBrandColors(value.brand_colors);
  if (value.brand_fonts !== undefined) out.brand_fonts = cleanBrandFonts(value.brand_fonts);
  return out;
}

/** A record's props as they go in the copy. */
function copyProps(record: SbdRecord, { choice, contacts, locations, days, viewOnly }: PropContext): Props {
  const rule = COPY_TYPES[record.type];
  const wanted = new Set<string>(choice.departments);
  const out: Props = {};
  const ruleFor = (prop: string): CopyProp | undefined => {
    if (viewOnly.has(record.id) && rule.viewOnlyProps && Object.hasOwn(rule.viewOnlyProps, prop)) return rule.viewOnlyProps[prop];
    return Object.hasOwn(rule.props, prop) ? rule.props[prop] : undefined;
  };
  for (const [prop, value] of Object.entries(record.props)) {
    const how = ruleFor(prop);
    switch (how) {
      case 'keep':
      case 'contact_public':
        out[prop] = value;
        break;
      case 'contact_print':
        if (contacts.has(record.id)) out[prop] = value;
        break;
      case 'contact_location':
        if (locations.has(record.id)) out[prop] = value;
        break;
      case 'contact_switch':
      case 'place_switch':
        if (!choice.leaveOutContacts) out[prop] = value;
        break;
      case 'company':
        if (isObject(value)) out[prop] = companyCopy(value);
        break;
      case 'day_notes': {
        // A shoot day is its own day; a call sheet's is its parent.
        const day = record.type === 'shoot_day' ? record.id : record.parentId;
        if (day !== null && days.has(day)) out[prop] = value;
        break;
      }
      case 'relative_path':
        if (relativePath(value)) out[prop] = value;
        break;
      case 'script_text':
        if (!choice.leaveOutText) out[prop] = value;
        break;
      case 'by_department':
        if (isObject(value)) {
          const entries = Object.entries(value).filter(([department]) => wanted.has(department));
          if (entries.length > 0) out[prop] = Object.fromEntries(entries);
        }
        break;
      default:
        // 'left_out', or a prop the table doesn't name: left out.
        break;
    }
  }
  return out;
}

/** Whether any of these props is set to something other than empty text. */
const holdsAny = (props: Props, names: readonly string[]): boolean => names.some((name) => isSet(props[name]));

/** A value that says something: not absent, null or empty text, and an object or a list only when one of its values does (round 4: `custom: {}`, `{ Owner: '' }`). */
function isSet(value: JsonValue | undefined): boolean {
  if (value === undefined || value === null || value === '') return false;
  if (Array.isArray(value)) return value.some((item) => isSet(item));
  if (typeof value === 'object') return Object.values(value).some((item) => isSet(item));
  return true;
}

/**
 * What a partial copy for `choice` holds: one function, so what the Export window lists is what the file gets. Only the
 * project's own tree: a record goes when it, and everything it sits in, goes; nothing in the Trash or under it.
 */
export function copyContents(records: Records, projectId: string, choice: CopyChoice): CopyContents {
  const wanted = new Set<string>(choice.departments.filter(isDepartment));
  const days = departmentDays(records, projectId, choice.departments);
  const eligible = personContacts(records, projectId, days, choice.leaveOutContacts);
  const locations = dayLocations(records, projectId, days, choice.leaveOutContacts);
  const decided = new Map<string, boolean>();
  const own = new Set<string>();
  const viewOnly = new Set<string>();
  let issuedSheets = 0;
  const goes = (record: SbdRecord, depth = 0): boolean => {
    const known = decided.get(record.id);
    if (known !== undefined) return known;
    let answer = false;
    if (record.trashedAt === null && depth < 256) {
      if (record.id === projectId) answer = record.type === 'project' && record.parentId === null;
      else {
        const parent = record.parentId ? records[record.parentId] : undefined;
        if (parent && goes(parent, depth + 1)) {
          const rule = COPY_TYPES[record.type];
          if (rule.class === 'shared') answer = record.type === 'media' ? mediaGoes(record, parent, days, choice) : true;
          else if (rule.class === 'department') {
            const department = ownDepartment(record, records);
            if (department === null) answer = rule.noDepartment === 'shared';
            else if (wanted.has(department)) {
              answer = true;
              own.add(record.id);
            } else if (rule.otherDepartments === 'view_only') {
              answer = true;
              viewOnly.add(record.id);
            }
          }
          if (answer && record.type === 'media' && parent.type === 'callsheet') issuedSheets += 1;
        }
      }
    }
    decided.set(record.id, answer);
    return answer;
  };
  const chosen = Object.values(records).filter((record) => goes(record));
  // Parents before children (by depth), then by sort key and id, so the file reads the same way every time.
  const depthOf = (record: SbdRecord): number => {
    let depth = 0;
    for (let at = record; at.parentId && depth < 256; depth += 1) {
      const parent = records[at.parentId];
      if (!parent) break;
      at = parent;
    }
    return depth;
  };
  chosen.sort((a, b) => depthOf(a) - depthOf(b) || byText(a.sortKey, b.sortKey) || byText(a.id, b.id));
  const context: PropContext = { choice, contacts: eligible, locations, days, viewOnly };
  const copied = chosen.map((record) => ({ ...record, props: copyProps(record, context) }));
  // What the list counts is what goes: a person or a location with a contact set, in the copy as written.
  const contacts = new Set(copied.filter((r) => r.type === 'person' && eligible.has(r.id) && holdsAny(r.props, ['phone', 'email', 'notes', 'custom'])).map((r) => r.id));
  const locationContacts = new Set(copied.filter((r) => r.type === 'location' && holdsAny(r.props, ['contact_name', 'contact_phone'])).map((r) => r.id));
  const ruled = (record: SbdRecord, how: CopyProp) => Object.entries(COPY_TYPES[record.type].props).filter(([, rule]) => rule === how).map(([prop]) => prop);
  const ownFields = new Set(copied.filter((r) => (r.type === 'shot' || r.type === 'location') && holdsAny(r.props, ruled(r, 'contact_switch'))).map((r) => r.id));
  const places = new Set(copied.filter((r) => holdsAny(r.props, ruled(r, 'place_switch'))).map((r) => r.id));
  const videosWithoutPath = copied.filter((r) => r.type === 'media' && r.props.kind === 'video' && r.props.source_path === undefined && typeof records[r.id]?.props.source_path === 'string' && records[r.id]?.props.source_path !== '').length;
  return { records: copied, own, viewOnly, contacts, locationContacts, days, issuedSheets, ownFields, places, videosWithoutPath };
}

/** The departments in the call sheet's order, as the window lists them. */
export const COPY_DEPARTMENTS: readonly Department[] = DEPARTMENTS;

/** How many records of each type a copy holds, for the window's list. */
export function countsByType(contents: CopyContents): ReadonlyMap<RecordType, { all: number; own: number }> {
  const counts = new Map<RecordType, { all: number; own: number }>();
  for (const record of contents.records) {
    const entry = counts.get(record.type) ?? { all: 0, own: 0 };
    entry.all += 1;
    if (contents.own.has(record.id)) entry.own += 1;
    counts.set(record.type, entry);
  }
  return counts;
}
