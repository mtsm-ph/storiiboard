import { DEPARTMENTS, isDepartment, type Department } from './department';
import { isObject } from './departmentStatus';
import { isKeptScript } from './keptScript';
import { contactOnSheet } from './person';
import type { JsonValue, Props, RecordType, SbdRecord } from './record';
import { dayPeople } from './schedule';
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
// - Every prop of every type is listed too (copyTable.test.ts holds the list to the assistant's table, which is held to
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
  /** A person's contact: only by the call sheet's print rule (personContacts), never with "Leave out all contact details". */
  | 'contact_print'
  /** A contact the call sheet prints for everyone (a location's contact): out only with "Leave out all contact details". */
  | 'contact_switch'
  /** An object holding a business's contact by key (the company): those keys out with "Leave out all contact details". */
  | 'contact_keys'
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
  readonly props: Readonly<Record<string, CopyProp>>;
}

const k = 'keep' as const;
/** Every prop of a type, kept. */
const kept = (props: readonly string[]): Readonly<Record<string, CopyProp>> => Object.fromEntries(props.map((p) => [p, k]));

/** The keys of a business's contact (the project's company) that "Leave out all contact details" takes off. */
export const CONTACT_KEYS = ['address', 'phone', 'email', 'website'] as const;

/**
 * Every record type and every prop (docs/SBD_FORMAT.md describes each). D.1's choices where the decisions are silent:
 * free boards and decks are left out (only a department's own board goes, with that department); a gear item with no
 * department is shared; Assets' PDFs and links, the kept script (7.7), availability and suggestions are left out; the
 * client's contact is left out (no call sheet prints it).
 */
export const COPY_TYPES: Readonly<Record<RecordType, CopyTypeRule>> = {
  project: {
    class: 'shared',
    props: {
      ...kept(['title', 'name', 'notes', 'state', 'stage', 'logline', 'format', 'runtime', 'deliverables', 'aspect_ratio']),
      ...kept(['shot_letters_allow_io', 'setup_minutes', 'hmu_minutes', 'currency', 'look', 'theme', 'watermark']),
      assistant_contact_details: k,
      company: 'contact_keys',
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
  // Pictures, videos, scout photos and issued call sheets follow what they sit in; a kept script and Assets' PDFs and
  // links never go (mediaGoes).
  media: {
    class: 'shared',
    props: kept([
      'kind',
      'file',
      'mime',
      'width',
      'height',
      'color_space',
      'source_name',
      'source_path',
      'source_size',
      'byte_size',
      'url',
      'title',
      'role',
      'duration_frames',
      'fps',
      'start_timecode',
      'sar',
      'rotation',
      'codec',
      'has_audio',
      'hdr',
      'bit_depth',
      'poster',
      'lut',
      'from_video',
      'taken_at',
      'taken_offset',
      'gps_latitude',
      'gps_longitude',
      'issue_version',
      'issued_at',
      'issued_by',
      'issued_zone',
      'fingerprint',
      'fingerprint_version',
      'format',
      'imported_at',
    ]),
  },
  location: {
    class: 'shared',
    props: {
      // Addresses and parking stay: every call sheet prints them for everyone.
      ...kept(['name', 'status', 'power', 'notes', 'time_zone', 'country_code', 'address', 'parking', 'latitude']),
      ...kept(['longitude', 'map_name', 'map_moved', 'light_photo_id']),
      ...kept(['hospital_name', 'hospital_emergency', 'hospital_source', 'hospital_address', 'hospital_phone']),
      ...kept(['hospital_latitude', 'hospital_longitude']),
      contact_name: 'contact_switch',
      contact_phone: 'contact_switch',
      contact_email: 'contact_switch',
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
  shoot_day: { class: 'shared', props: kept(['date', 'call_time', 'wrap_time', 'notes', 'crew', 'people_ids', 'gear_ids']) },
  callsheet: { class: 'shared', props: kept(['notes', 'safety_notes', 'department_calls', 'person_times']) },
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
    props: kept([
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
      'source_path',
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
  availability: { class: 'never', props: { person_id: 'left_out', date: 'left_out', dates: 'left_out' } },
  // This computer's look and layout, carried in the project (decision 16: presets travel in every copy).
  settings_preset: { class: 'shared', props: kept(['name', 'settings']) },
};

/** Every prop that holds contact details, as `type.prop`, with the rule it follows. */
export const CONTACT_PROPS: readonly string[] = Object.entries(COPY_TYPES).flatMap(([type, rule]) =>
  Object.entries(rule.props)
    .filter(([, how]) => how === 'contact_print' || how === 'contact_switch' || how === 'contact_keys')
    .map(([prop]) => `${type}.${prop}`),
);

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
  /** "Leave out all contact details". */
  readonly leaveOutContacts: boolean;
  /** "Leave out dialogue and action". */
  readonly leaveOutText: boolean;
}

/** What goes in a copy: the records with only the props that go, and what the list before the file says. */
export interface CopyContents {
  /** The records that go, each with only its props that go, parents before children. */
  readonly records: readonly SbdRecord[];
  /** The department records among them (gear items, boards and their items, department settings), the copy's own. */
  readonly own: ReadonlySet<string>;
  /** People whose phone and email go (the print rule). */
  readonly contacts: ReadonlySet<string>;
  /** Shoot days with someone from the copy's departments on them. */
  readonly days: ReadonlySet<string>;
  /** Issued call sheets that go (their PDFs). */
  readonly issuedSheets: number;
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
 * out all contact details".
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
 * Whether a media record goes, given that what it sits in goes: never a kept script (7.7, decision 12: "the script file
 * itself is never in a department's copy unless chosen"; D.1 offers no choice), nor an Assets PDF or link. An issued call
 * sheet's PDF goes as issued, but only for a day the copy's contacts follow and never with "Leave out all contact
 * details", since it prints the phone numbers its day's sheet showed.
 */
function mediaGoes(record: SbdRecord, parent: SbdRecord, days: ReadonlySet<string>, choice: CopyChoice): boolean {
  if (isKeptScript(record)) return false;
  if (parent.type === 'callsheet') return !choice.leaveOutContacts && parent.parentId !== null && days.has(parent.parentId);
  const kind = record.props.kind;
  return kind !== 'pdf' && kind !== 'link' && kind !== 'script';
}

/** A record's props as they go in the copy. */
function copyProps(record: SbdRecord, choice: CopyChoice, contacts: ReadonlySet<string>): Props {
  const rule = COPY_TYPES[record.type];
  const wanted = new Set<string>(choice.departments);
  const out: Props = {};
  for (const [prop, value] of Object.entries(record.props)) {
    const how = Object.hasOwn(rule.props, prop) ? rule.props[prop] : undefined;
    switch (how) {
      case 'keep':
        out[prop] = value;
        break;
      case 'contact_print':
        if (contacts.has(record.id)) out[prop] = value;
        break;
      case 'contact_switch':
        if (!choice.leaveOutContacts) out[prop] = value;
        break;
      case 'contact_keys':
        out[prop] = choice.leaveOutContacts && isObject(value) ? withoutKeys(value, CONTACT_KEYS) : value;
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

function withoutKeys(value: { [key: string]: JsonValue }, keys: readonly string[]): { [key: string]: JsonValue } {
  return Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));
}

/**
 * What a partial copy for `choice` holds: one function, so what the Export window lists is what the file gets. Only the
 * project's own tree: a record goes when it, and everything it sits in, goes; nothing in the Trash or under it.
 */
export function copyContents(records: Records, projectId: string, choice: CopyChoice): CopyContents {
  const wanted = new Set<string>(choice.departments.filter(isDepartment));
  const days = departmentDays(records, projectId, choice.departments);
  const contacts = personContacts(records, projectId, days, choice.leaveOutContacts);
  const decided = new Map<string, boolean>();
  const own = new Set<string>();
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
            answer = department === null ? rule.noDepartment === 'shared' : wanted.has(department);
            if (answer && department !== null) own.add(record.id);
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
  return {
    records: chosen.map((record) => ({ ...record, props: copyProps(record, choice, contacts) })),
    own,
    contacts,
    days,
    issuedSheets,
  };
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
