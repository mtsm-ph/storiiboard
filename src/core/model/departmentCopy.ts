import { holdsPhoneOrEmail, withoutContactsDropped } from './assistantView';
import { isOwnPerson } from './availability';
import { DEPARTMENT_LABELS, DEPARTMENTS, isDepartment, type Department } from './department';
import { cleanBrandColors, cleanBrandFonts } from './company';
import { isObject } from './departmentStatus';
import { fileFolderId, folderChain, folderSubtree, folderTree, isFolderFile, isLiveFolder } from './folder';
import { isKeptScript } from './keptScript';
import { contactOnSheet } from './person';
import type { JsonValue, Props, RecordType, SbdRecord } from './record';
import { sheetFrames } from './callsheet';
import { dayPeople, locationsOfFrames } from './schedule';
import { keptFor, recordsOfType } from './recordIndex';
import { projectShootDays } from './shootDay';
import { fileSharing, folderSharing, sharedWith } from './sharing';
import { sceneLabel } from './storyboard';
import { list, t, tn } from '../i18n';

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
  /** A folder's name (D.7): left out when the folder goes only as the path to something that goes, read there as "Folder". */
  | 'folder_name'
  /** A media record's address (D.7): only on `kind: link`; a video's cloud link opens it for anyone, so it stays out. */
  | 'link_url'
  /** An object by department id: only the copy's departments' entries. */
  | 'by_department'
  /** Never in a partial copy. */
  | 'left_out';

export interface CopyTypeRule {
  readonly class: CopyClass;
  /**
   * For a `department` record, how its department is read: its own `department` prop, or its parent's (a board's
   * items). A record whose department reads as none is `noDepartment`: in as shared, in as view only (as another
   * department's, `viewOnlyProps` and all), or left out.
   */
  readonly departmentBy?: 'prop' | 'parent';
  readonly noDepartment?: 'shared' | 'view_only' | 'never';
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
 * the copy's own departments' as their own, every other one as view only, without its day rate, owner and notes: another
 * department's (round 2's ruling) and gear with no department (Kevin, Dec 8, overruling D.1's "shared"); Assets' PDFs,
 * links and files go by their sharing, and their folders with them (D.7); the kept script (7.7) and suggestions are left out, and availability but the copy's own people's dates (D.3c,
 * ownStretch); the client's contact is left out (no call
 * sheet prints it); "Let the assistant read contact details" never travels (Kevin, Dec 8): a copy starts with it off.
 */
export const COPY_TYPES: Readonly<Record<RecordType, CopyTypeRule>> = {
  project: {
    class: 'shared',
    props: {
      ...kept(['title', 'name', 'notes', 'state', 'stage', 'logline', 'format', 'runtime', 'deliverables', 'aspect_ratio']),
      ...kept(['shot_letters_allow_io', 'setup_minutes', 'hmu_minutes', 'currency', 'look', 'theme', 'watermark']),
      // Never travels (Kevin, Dec 8): whoever opens the copy turns it on themselves, and is asked as anyone is.
      assistant_contact_details: 'left_out',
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
  // copy's days, and Assets' PDFs, links and files by their sharing (D.7); nothing else (a kept script, a kind a later
  // version adds). A file's path on the
  // computer it came from names that computer's user folders, and a video's cloud link opens it for anyone: both left out.
  media: {
    class: 'shared',
    props: {
      ...kept(['kind', 'file', 'mime', 'width', 'height', 'color_space', 'source_name', 'source_size', 'byte_size', 'title']),
      ...kept(['role', 'duration_frames', 'fps', 'start_timecode', 'sar', 'rotation', 'codec', 'has_audio', 'hdr', 'bit_depth']),
      ...kept(['poster', 'lut', 'from_video', 'taken_offset', 'issue_version', 'issued_at', 'issued_by', 'issued_zone']),
      ...kept(['fingerprint', 'fingerprint_version', 'format', 'imported_at']),
      // D.7: a file's folder and sharing, on a file only (copyProps): a file goes only with its folder's path (part 2a).
      folder_id: 'keep',
      sharing: 'keep',
      sharing_departments: 'keep',
      // Kept only relative to the project (a video beside it); an absolute path names that computer's folders. Never on a
      // file (D.7, copyProps): the only path a copy's file holds is one its writer sets.
      source_path: 'relative_path',
      url: 'link_url',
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
    // Gear with no department goes as another department's does (Kevin, Dec 8): the day rate, owner and notes only
    // for the copy's own departments' gear.
    noDepartment: 'view_only',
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
        // A picture's credit (Kevin, Dec 12): typed text, read as any other (TYPED_TEXT_PROPS).
        'credit',
        'poster',
        // A section's or a page's name, and a page's format and background (items.ts): a page keeps its size and colour.
        'name',
        'format',
        'background',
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
        // D.4d: a copy's own marks on the suggestions it sent back; no suggestion goes in a copy.
        'copy_id',
        'copy_group',
        'withdrawn_at',
        // D.6b's additions: the update a copy's suggestion was sent from.
        'copy_update',
      ].map((p) => [p, 'left_out' as const]),
    ),
  },
  // A stretch's props as availability.ts stores them (D.3a: the list named props no stretch has). D.3c (Kevin, Dec 8): only
  // the copy's own people's stretches go (copyContents, ownStretch), with their dates; the note never goes, since it can
  // be private ("surgery").
  availability: { class: 'shared', props: { from: k, to: k, state: k, note: 'left_out' } },
  // This computer's look and layout, carried in the project (decision 16: presets travel in every copy).
  settings_preset: { class: 'shared', props: kept(['name', 'settings']) },
  // Folders in Assets (D.7 part 2a): by their sharing alone (copyContents, goingFolders), never by D.1's shared rule.
  folder: { class: 'shared', props: { name: 'folder_name', department: 'keep', sharing: 'keep', sharing_departments: 'keep' } },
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

/** A copy's two switches, as the project records them for it (D.3b): what its changes are held to when they come back. */
export type CopySwitches = Pick<CopyChoice, 'leaveOutContacts' | 'leaveOutText'>;

/** Both switches on: how a copy listed before D.3b reads, and the most a change can be held to (D.3b). */
export const BOTH_SWITCHES_ON: CopySwitches = { leaveOutContacts: true, leaveOutText: true };

/**
 * Whether D.1's table (COPY_TYPES) sends this prop of a record of this type to a copy made under these switches (D.3b),
 * for the gate a change from the copy is held to: a prop it never sent is one the copy never held, so a change to it is
 * outside the scope. Read from the rule alone, failing closed: a prop that goes as stored, or (a frame's ticks) as the
 * copy's own departments' entries, is sent; one the switches take out is sent only with them off; one whose going
 * depends on more than the switches (a person's contacts by the call sheet's print rule, a location's on the copy's days,
 * a day's notes, a path by its value, the company by its keys) or that never goes is not, since the project can't tell
 * now what the copy held of it then.
 */
export function copySendsProp(type: string, prop: string, switches: CopySwitches): boolean {
  if (!Object.hasOwn(COPY_TYPES, type)) return false;
  const rule = COPY_TYPES[type as RecordType];
  if (rule.class === 'never' || !Object.hasOwn(rule.props, prop)) return false;
  switch (rule.props[prop]) {
    case 'keep':
    case 'contact_public':
    case 'by_department':
      return true;
    // D.7 part 2b: a folder's name goes but on a folder that goes only as the path to something (another department's,
    // or the project's own), and a link's address goes on a link: the department's own folders and links, all its row
    // reaches, always go with them, whatever the switches.
    case 'folder_name':
    case 'link_url':
      return true;
    case 'contact_switch':
    case 'place_switch':
      return !switches.leaveOutContacts;
    case 'script_text':
      return !switches.leaveOutText;
    default:
      return false;
  }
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
  /** Folders that go only as the path to something that goes (D.7): unnamed in the copy. */
  readonly pathFolders: ReadonlySet<string>;
  /**
   * Files that go kept byte for byte and may hold where and when they were made (D.7): a picture other than a JPEG or a
   * PNG, a video, a PDF; by name, in the copy's order.
   */
  readonly keptAsCame: readonly string[];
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

/** The kinds of file Assets holds that go by their sharing (D.7): never the kept script. */
const FILE_KINDS: ReadonlySet<string> = new Set(['pdf', 'link', 'file']);

/**
 * Whether a media record goes, given that what it sits in goes. By allow-list: a picture or a video; an issued call
 * sheet's PDF (a `pdf` under a `callsheet`) for one of the copy's days and never with "Leave out contact details", since
 * it prints the phone numbers its day's sheet showed; and (D.7) an Assets PDF, link or file whose sharing lets the copy
 * have it (`shared`: sharedWith, no Sensitive folder above it holding it back). Nothing else: never a kept script (7.7,
 * decision 12: the script file itself is never in a department's copy), or a kind a later version adds.
 */
function mediaGoes(record: SbdRecord, parent: SbdRecord, days: ReadonlySet<string>, choice: CopyChoice, shared: (file: SbdRecord) => boolean): boolean {
  const kind = record.props.kind;
  if (parent.type === 'callsheet') return kind === 'pdf' && !choice.leaveOutContacts && parent.parentId !== null && days.has(parent.parentId);
  if (typeof kind !== 'string' || isKeptScript(record)) return false;
  if (MEDIA_KINDS.has(kind)) return true;
  return FILE_KINDS.has(kind) && shared(record);
}

/**
 * Whether a stretch goes (D.3c): it sits under one of the copy's own people (isOwnPerson: their departments, or for a
 * Cast or Client copy their role), who goes, so is live. Nobody else's dates go, so a copy never says when another
 * department's people are away.
 */
function ownStretch(parent: SbdRecord, choice: CopyChoice): boolean {
  return parent.type === 'person' && choice.departments.some((department) => isOwnPerson(parent.props, department));
}

/** What copyProps reads besides the choice. */
interface PropContext {
  choice: CopyChoice;
  contacts: ReadonlySet<string>;
  locations: ReadonlySet<string>;
  days: ReadonlySet<string>;
  viewOnly: ReadonlySet<string>;
  /** Assets files that go (D.7): only they keep their folder and sharing, and never a path. */
  files: ReadonlySet<string>;
  /** Folders that go only as the path to something that goes: their name left out. */
  pathFolders: ReadonlySet<string>;
}

/** A file's props kept on files alone (D.7): on any other media record they are never read, so they never go. */
const FILE_ONLY_PROPS: ReadonlySet<string> = new Set(['folder_id', 'sharing', 'sharing_departments']);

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
function copyProps(record: SbdRecord, { choice, contacts, locations, days, viewOnly, files, pathFolders }: PropContext): Props {
  const rule = COPY_TYPES[record.type];
  const wanted = new Set<string>(choice.departments);
  const out: Props = {};
  const file = record.type === 'media' && files.has(record.id);
  const ruleFor = (prop: string): CopyProp | undefined => {
    if (record.type === 'media') {
      // D.7: a file's folder and sharing only on a file; a file's path never from the project (relative or not).
      if (FILE_ONLY_PROPS.has(prop) && !file) return 'left_out';
      if (prop === 'source_path' && file) return 'left_out';
    }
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
      case 'folder_name':
        if (!pathFolders.has(record.id)) out[prop] = value;
        break;
      case 'link_url':
        if (record.props.kind === 'link') out[prop] = value;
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
let contentsMade = 0;

/** How many times a copy's contents have been worked out: for tests, which check a review makes none (D.7 part 2b). */
export const copyContentsMade = (): number => contentsMade;

/**
 * `stored`: each stored file's type in `media_files` (storedMimes), which `keptAsCame` decides by when given; the
 * writer doesn't need it.
 */
export function copyContents(records: Records, projectId: string, choice: CopyChoice, stored?: ReadonlyMap<string, string>): CopyContents {
  contentsMade += 1;
  const wanted = new Set<string>(choice.departments.filter(isDepartment));
  const days = departmentDays(records, projectId, choice.departments);
  const eligible = personContacts(records, projectId, days, choice.leaveOutContacts);
  const locations = dayLocations(records, projectId, days, choice.leaveOutContacts);
  const decided = new Map<string, boolean>();
  const own = new Set<string>();
  const viewOnly = new Set<string>();
  let issuedSheets = 0;
  // D.7: a file goes only by its sharing, and no Sensitive folder above it names none of the copy's departments.
  const shared = (file: SbdRecord): boolean => isFolderFile(records, file) && sharedWith(fileSharing(records, projectId, file), wanted);
  let folders: { going: Set<string>; path: Set<string> } | null = null;
  // Review L1: while the folders are being worked out, a file whose record parent is a folder (only a hand-edited file
  // holds one) asks about that folder; it reads as not going then, never as a loop.
  let workingOutFolders = false;
  // Worked out once, on the first folder asked about: the folders whose own sharing lets the copy have them, then every
  // folder above them or above a file that goes (the path to it), unnamed unless its own sharing lets the copy have it.
  const goingFolders = (): { going: Set<string>; path: Set<string> } => {
    if (folders) return folders;
    workingOutFolders = true;
    const named = new Set<string>();
    const going = new Set<string>();
    const path = new Set<string>();
    const up = (folderId: string) => {
      for (const folder of folderChain(records, projectId, folderId) ?? []) {
        if (going.has(folder.id)) break;
        going.add(folder.id);
        if (!named.has(folder.id)) path.add(folder.id);
      }
    };
    const tree = folderTree(records, projectId);
    for (const { folder } of tree) if (sharedWith(folderSharing(records, projectId, folder.id), wanted)) named.add(folder.id);
    for (const { folder } of tree) if (named.has(folder.id)) up(folder.id);
    for (const media of recordsOfType(records, 'media')) {
      const folderId = fileFolderId(records, projectId, media);
      if (folderId !== null && isFolderFile(records, media) && goes(media)) up(folderId);
    }
    folders = { going, path };
    workingOutFolders = false;
    return folders;
  };
  const goes = (record: SbdRecord, depth = 0): boolean => {
    if (record.type === 'folder' && workingOutFolders) return false;
    const known = decided.get(record.id);
    if (known !== undefined) return known;
    let answer = false;
    if (record.trashedAt === null && depth < 256) {
      if (record.id === projectId) answer = record.type === 'project' && record.parentId === null;
      else {
        const parent = record.parentId ? records[record.parentId] : undefined;
        if (parent && goes(parent, depth + 1)) {
          const rule = COPY_TYPES[record.type];
          if (rule.class === 'shared') {
            answer =
              record.type === 'media'
                ? mediaGoes(record, parent, days, choice, shared)
                : record.type === 'availability'
                  ? ownStretch(parent, choice)
                  : record.type === 'folder'
                    ? goingFolders().going.has(record.id)
                    : true;
          }
          else if (rule.class === 'department') {
            const department = ownDepartment(record, records);
            if (department === null) {
              answer = rule.noDepartment === 'shared' || rule.noDepartment === 'view_only';
              if (rule.noDepartment === 'view_only') viewOnly.add(record.id);
            } else if (wanted.has(department)) {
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
  // The folders first, so every file is decided against them once (review L1).
  goingFolders();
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
  const files = new Set(chosen.filter((r) => r.type === 'media' && r.parentId !== null && records[r.parentId]?.type !== 'callsheet' && isFolderFile(records, r)).map((r) => r.id));
  const pathFolders = goingFolders().path;
  const context: PropContext = { choice, contacts: eligible, locations, days, viewOnly, files, pathFolders };
  const copied = chosen.map((record) => ({ ...record, props: copyProps(record, context) }));
  const keptAsCame = copied.filter((r) => files.has(r.id) && keptByteForByte(records[r.id]?.props ?? r.props, stored)).map((r) => (typeof r.props.source_name === 'string' ? r.props.source_name : ''));
  // What the list counts is what goes: a person or a location with a contact set, in the copy as written.
  const contacts = new Set(copied.filter((r) => r.type === 'person' && eligible.has(r.id) && holdsAny(r.props, ['phone', 'email', 'notes', 'custom'])).map((r) => r.id));
  const locationContacts = new Set(copied.filter((r) => r.type === 'location' && holdsAny(r.props, ['contact_name', 'contact_phone'])).map((r) => r.id));
  const ruled = (record: SbdRecord, how: CopyProp) => Object.entries(COPY_TYPES[record.type].props).filter(([, rule]) => rule === how).map(([prop]) => prop);
  const ownFields = new Set(copied.filter((r) => (r.type === 'shot' || r.type === 'location') && holdsAny(r.props, ruled(r, 'contact_switch'))).map((r) => r.id));
  const places = new Set(copied.filter((r) => holdsAny(r.props, ruled(r, 'place_switch'))).map((r) => r.id));
  const videosWithoutPath = copied.filter((r) => r.type === 'media' && r.props.kind === 'video' && r.props.source_path === undefined && typeof records[r.id]?.props.source_path === 'string' && records[r.id]?.props.source_path !== '').length;
  return { records: copied, own, viewOnly, contacts, locationContacts, days, issuedSheets, ownFields, places, videosWithoutPath, pathFolders, keptAsCame };
}

/** The departments' copies' carried files and folders, kept per records object and departments (review L2). */
function carried(records: Records, projectId: string, departments: readonly string[]): ReadonlySet<string> {
  const picked = DEPARTMENTS.filter((d) => departments.includes(d));
  return keptFor(records, `copy.carried:${projectId}:${picked.join(',')}`, () => {
    const contents = copyContents(records, projectId, { departments: picked, leaveOutContacts: false, leaveOutText: false });
    return new Set(contents.records.filter((r) => r.type === 'folder' || (r.type === 'media' && isFolderFile(records, r))).map((r) => r.id));
  });
}

/**
 * The ids of a file, or of a folder and everything below it, that a copy for these departments carries: read from
 * copyContents itself, so who gets it and what a copy holds never disagree (review L2).
 */
export function reachedIds(records: Records, projectId: string, record: SbdRecord, departments: ReadonlySet<string>): Set<string> {
  const ids = carried(records, projectId, [...departments]);
  if (record.type !== 'folder') return new Set(record.type === 'media' && ids.has(record.id) ? [record.id] : []);
  if (!isLiveFolder(records, projectId, record.id)) return new Set();
  const tree = new Set(folderSubtree(records, projectId, record.id).map((f) => f.id));
  const out = new Set([...tree].filter((id) => ids.has(id)));
  for (const media of recordsOfType(records, 'media')) {
    const folderId = fileFolderId(records, projectId, media);
    if (folderId !== null && tree.has(folderId) && ids.has(media.id)) out.add(media.id);
  }
  return out;
}

/**
 * Who gets it (Sharing, D.7): the departments whose copies (one department each) carry the file, or the folder or
 * something below it. Kept per records object.
 */
export function whoGets(records: Records, projectId: string, record: SbdRecord): Department[] {
  return keptFor(records, `copy.whoGets:${projectId}:${record.id}`, () => DEPARTMENTS.filter((d) => reachedIds(records, projectId, record, new Set([d])).size > 0));
}

/**
 * The props that name a stored file by its SHA-256 (review L3): the writer takes `media_files` and `thumbnails` from these
 * alone, never from a 64-digit run in free text (a link's address, a note).
 */
export const FILE_HASH_PROPS: Readonly<Partial<Record<RecordType, readonly string[]>>> = { media: ['file', 'poster'], board_item: ['file', 'poster'] };

/** The stored files a record in a copy names, by FILE_HASH_PROPS. */
export function fileHashesOf(record: Pick<SbdRecord, 'type' | 'props'>): string[] {
  return (FILE_HASH_PROPS[record.type] ?? []).flatMap((prop) => {
    const value = record.props[prop];
    return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value) ? [value] : [];
  });
}

/** Pictures a copy keeps redrawn and cleaned, never byte for byte (What a stored picture carries). */
const REDRAWN = new Set(['image/jpeg', 'image/png']);

/**
 * By name: the kinds that may hold where and when they were made, camera originals and raw stills among them (a type a
 * computer stores for them, application/octet-stream, says nothing).
 */
const PLACE_TIME_EXTENSIONS = /\.(pdf|heic|heif|gif|webp|tiff?|mov|mp4|m4v|avi|mkv|mts|mxf|braw|r3d|ari|crm|dng|cr2|cr3|arw|nef|raf)$/i;

/** By a stored type: a PDF, a video, a picture other than a JPEG or a PNG, or bytes of no kind the app knows. */
function storedMayHoldPlace(stored: string): boolean {
  const mime = stored.toLowerCase();
  if (REDRAWN.has(mime)) return false;
  return mime === 'application/pdf' || mime === 'application/mxf' || mime === 'application/octet-stream' || mime.startsWith('video/') || mime.startsWith('image/');
}

/**
 * Whether a file kept byte for byte may hold where and when it was made (D.7): a PDF, a video, or a picture other than
 * a JPEG or a PNG (those are redrawn from their pixels). A link holds no bytes. With `stored` (each stored file's type
 * in `media_files`, written from its bytes' signature: storedMimes, src/core/storage/fileSizes.ts), a stored file is
 * decided by its bytes alone, never its record's `mime` or name (D.7 review, L1); one whose bytes the project doesn't
 * hold carries none. Without it, or for a file with no stored bytes, by its record.
 */
export function keptByteForByte(props: Props, stored?: ReadonlyMap<string, string>): boolean {
  if (props.kind === 'pdf') return true;
  if (props.kind !== 'file') return false;
  const sha = typeof props.file === 'string' && /^[0-9a-f]{64}$/.test(props.file) ? props.file : null;
  if (stored && sha !== null) {
    const kind = stored.get(sha);
    return kind !== undefined && storedMayHoldPlace(kind);
  }
  // Either says so: the type it was stored with, or its name.
  const mime = typeof props.mime === 'string' ? props.mime.toLowerCase() : '';
  // A JPEG or PNG is a picture redrawn from its pixels (D.7 part 3a: a HEIC added in Assets is stored as one), whatever
  // its name still says.
  if (REDRAWN.has(mime)) return false;
  const byType = mime === 'application/pdf' || mime === 'application/mxf' || mime.startsWith('video/') || (mime.startsWith('image/') && !REDRAWN.has(mime));
  return byType || (typeof props.source_name === 'string' && PLACE_TIME_EXTENSIONS.test(props.source_name));
}

/**
 * The window's line on unavailable dates (D.3c review, L5): how many of its own people's stretches go, and that their
 * notes and other people's dates are left out, said even when none go.
 */
export function copyAvailabilityLine(contents: CopyContents): string {
  const n = contents.records.filter((record) => record.type === 'availability').length;
  return n === 0 ? t('departmentCopy.availabilityNone') : tn('departmentCopy.availability', n);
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

// ---- Contacts typed in text that goes as typed (D.1's follow-up, Kevin, Dec 8) ----------------------------------------
//
// A text people type that a copy keeps whatever "Leave out contact details" says (a location's notes, its parking, a
// frame's title) goes as typed: a copy never disagrees with the project on what a note says. So the window can't say
// "No phone numbers or emails" while one of those texts holds one by the shared free-text rule (assistantView.ts): it
// counts those texts and names where each is, by the record's name, and never the number or the email. Nor while a
// location's nearest hospital's phone goes, which it always does (every call sheet prints it): that is said too.

/** Copy rules under which a prop goes whatever the contact switch says (as stored, or the part of it that goes). */
export const KEPT_EITHER_WAY: ReadonlySet<CopyProp> = new Set(['keep', 'company', 'day_notes', 'script_text', 'by_department', 'relative_path', 'contact_public', 'folder_name', 'link_url']);

/** Why a prop a copy keeps either way holds no text people type (NOT_TYPED). */
export type NotTypedReason = 'id' | 'choice' | 'number' | 'slate' | 'look' | 'time' | 'hash' | 'hospital';

/**
 * Which strings of a checked prop are text people type: every string in it, however deep (`all`); or every string but
 * those under some keys at any depth, which are read by a reason's shape instead (SHAPES: an approval's fingerprint, the
 * company's ids and brand colours). A top-level number where text is expected is read as its decimal text.
 */
export type TypedPick = 'all' | { readonly shaped: Readonly<Record<string, NotTypedReason>> };

const BY_DEPARTMENT_SHAPED: TypedPick = { shaped: { basis: 'hash', roles: 'choice', at: 'time' } };

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HASH_SHAPE = /^(?:\d{1,3}:)?[0-9a-f]+$/i;
const DATE_TIME_SHAPE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const CLOCK_SHAPE = /^\d{1,2}:\d{2}(?::\d{2}(?:[:;.]\d{2,3})?)?$/;
const OFFSET_SHAPE = /^[+\-\u2212]\d{2}:?\d{2}$/;
const LOOK_SHAPE = /^(?:#[0-9a-f]{3,8}|[a-z][a-z_-]{0,31})$/i;

/**
 * Round 4 (fail closed): the shape each reason's strings have when the app wrote them. A string that has it is never
 * read as text, so an id, a hash, a date or a time is never taken for a phone; one that doesn't (a hand-edited, imported
 * or newer file's) is read as typed text. `null`: no cheap shape, so every string is read as text anyway (a word of the
 * app's, a number, a slate number: none holds a phone or an email, so reading them costs nothing). The nearest
 * hospital's address and phone are said on their own line (hospitalPhones).
 */
export const SHAPES: Readonly<Record<Exclude<NotTypedReason, 'hospital'>, ((text: string) => boolean) | null>> = {
  id: (text) => text === '' || UUID_SHAPE.test(text),
  hash: (text) => text === '' || HASH_SHAPE.test(text),
  time: (text) => text === '' || DATE_TIME_SHAPE.test(text) || CLOCK_SHAPE.test(text) || OFFSET_SHAPE.test(text),
  look: (text) => text === '' || LOOK_SHAPE.test(text),
  choice: null,
  number: null,
  slate: null,
};

/** The key alphabet order.ts writes sort keys in: a key in it is never read as text. */
const SORT_KEY_SHAPE = /^[0-9A-Za-z]*$/;

/**
 * Every prop a copy keeps either way that holds text people type, as `type.prop`, with which of its strings are typed.
 * Each such prop is on this list or on NOT_TYPED (departmentCopy.test.ts walks COPY_TYPES), and one on neither would be
 * checked whole anyway, so a new prop is never missed.
 */
export const TYPED_TEXT_PROPS: Readonly<Record<string, TypedPick>> = {
  ...Object.fromEntries(
    [
      ...['project.title', 'project.name', 'project.notes', 'project.logline', 'project.format', 'project.runtime', 'project.deliverables', 'project.look'],
      ...['scene.name', 'scene.heading', 'scene.characters', 'scene.breakdown_props', 'scene.breakdown_wardrobe', 'scene.breakdown_vehicles'],
      ...['scene.breakdown_stunts', 'scene.breakdown_vfx', 'shot.title', 'shot.support', 'shot.height', 'shot.move', 'shot.action', 'shot.dialogue'],
      ...['setup.name', 'note.text', 'character.name', 'media.source_name', 'media.title', 'media.source_path', 'media.issued_by'],
      ...['location.name', 'location.power', 'location.notes', 'location.address', 'location.parking', 'location.map_name', 'location.hospital_name'],
      ...['person.name', 'person.title', 'department.name', 'gear_item.name', 'gear_item.owner', 'gear_item.notes', 'gear_item.sensor_mode'],
      ...['shoot_day.notes', 'callsheet.notes', 'callsheet.safety_notes', 'plan.name', 'plan_item.name', 'board.name'],
      ...['board_item.text', 'board_item.title', 'board_item.label', 'board_item.source_name', 'board_item.url', 'board_item.name'],
      // A picture's credit (Kevin, Dec 12).
      ...['board_item.credit'],
      ...['settings_preset.name'],
      // D.7: a folder's name and a link's address, typed.
      ...['folder.name', 'media.url'],
    ].map((name) => [name, 'all' as const]),
  ),
  // Every string key but the ones read by shape (round 4): an extra key, or brand fonts typed by hand, are read.
  'project.company': { shaped: { profile_id: 'id', logo_id: 'id', brand_colors: 'look' } },
  'project.watermark': { shaped: { position: 'choice', applies_to: 'choice' } },
  'scene.department_approvals': BY_DEPARTMENT_SHAPED,
  'shot.department_status': BY_DEPARTMENT_SHAPED,
  // Every string anywhere in it (round 4): workspaces' names, and whatever a newer version or a hand-edited file holds.
  'settings_preset.settings': 'all',
};

/**
 * Every prop a copy keeps either way that holds no text people type, as `type.prop`, by why. Its strings are read by
 * their reason's shape (SHAPES): one without it is read as typed text.
 */
export const NOT_TYPED: Readonly<Record<string, NotTypedReason>> = Object.fromEntries(
  Object.entries({
    // Ids of other records.
    id: [
      'scene.location_id', 'scene.room_id', 'scene.character_ids', 'shot.lens_id', 'shot.media_id', 'shot.shoot_day_id', 'shot.setup_id',
      'shot.location_id', 'shot.gear_ids', 'character.cast_id', 'location.light_photo_id', 'shoot_day.people_ids', 'shoot_day.gear_ids',
      'plan.location_id', 'plan_item.wall_id', 'plan_item.body_id', 'plan_item.shot_ids', 'plan_item.shown_shot_id', 'plan_item.lens_id',
      'plan_item.gear_id', 'plan_item.character_id', 'plan_item.camera_id', 'plan_item.media_id', 'plan_item.copied_from', 'board.scene_ids',
      'board.location_ids', 'board.character_ids', 'board_item.media_id', 'board_item.shot_id', 'board_item.scene_id', 'media.from_video',
      'media.folder_id',
    ],
    // A word of the app's own: a kind, a state, a department, a unit, a zone, a code.
    choice: [
      'project.state', 'project.stage', 'project.currency', 'scene.int_ext', 'scene.day_night', 'shot.size', 'shot.status', 'shot.departments',
      'stroke.tool', 'media.kind', 'media.mime', 'media.color_space', 'media.role', 'media.codec', 'media.issued_zone', 'media.format',
      'location.status', 'location.time_zone', 'location.country_code', 'location.hospital_source', 'person.role', 'person.departments',
      'department.department', 'gear_item.department', 'gear_item.source', 'gear_item.kind', 'gear_item.camera_letter', 'plan.kind',
      'plan_item.kind', 'plan_item.icon', 'plan_item.hinge', 'plan_item.swing', 'board.kind', 'board.department', 'board.page_format',
      'board.page_orientation', 'board_item.kind', 'board_item.font_family', 'board_item.align', 'board_item.field', 'board_item.orientation',
      'board_item.start_head', 'board_item.end_head', 'board_item.route', 'board_item.format', 'availability.state',
      // D.7: a file's and a folder's sharing, and a root's department.
      'media.sharing', 'media.sharing_departments', 'folder.department', 'folder.sharing', 'folder.sharing_departments',
    ],
    // A number, a switch, a size or a place on a canvas or a map.
    number: [
      'project.aspect_ratio', 'project.shot_letters_allow_io', 'project.setup_minutes', 'project.hmu_minutes', 'scene.page_eighths',
      'scene.numbers_locked', 'shot.lens_mm', 'shot.t_stop', 'shot.picture_ai', 'shot.crop', 'shot.clip', 'stroke.points', 'stroke.width',
      'stroke.pressures', 'media.width', 'media.height', 'media.source_size', 'media.byte_size', 'media.duration_frames', 'media.fps',
      'media.sar', 'media.rotation', 'media.has_audio', 'media.hdr', 'media.bit_depth', 'media.issue_version', 'media.fingerprint_version',
      'location.latitude', 'location.longitude', 'location.map_moved', 'location.hospital_emergency', 'location.hospital_latitude',
      'location.hospital_longitude', 'person.full_view', 'person.contact_on_sheet', 'person.assistant_all_departments',
      'department.assistant_may_read', 'gear_item.quantity', 'gear_item.day_rate', 'gear_item.sensor_width_mm', 'gear_item.sensor_height_mm',
      'gear_item.focal_equivalent', 'gear_item.focal_min_mm', 'gear_item.focal_max_mm', 'gear_item.squeeze', 'gear_item.watts',
      'plan.ceiling_height_m', 'plan_item.x', 'plan_item.y', 'plan_item.width', 'plan_item.height', 'plan_item.rotation', 'plan_item.locked',
      'plan_item.height_m', 'plan_item.points', 'plan_item.from', 'plan_item.to', 'plan_item.along_m', 'plan_item.width_m',
      'plan_item.sill_height_m', 'plan_item.top_height_m', 'plan_item.lens_mm', 'plan_item.on_side', 'plan_item.stop_at_walls',
      'plan_item.watts', 'plan_item.beam_deg', 'plan_item.at_photo', 'plan_item.order', 'plan_item.scaled', 'plan_item.scale_m',
      'plan_item.own_latitude', 'plan_item.own_longitude', 'board_item.x', 'board_item.y', 'board_item.width', 'board_item.height',
      'board_item.rotation', 'board_item.font_size', 'board_item.font_weight', 'board_item.font_italic', 'board_item.from', 'board_item.to',
      'board_item.crop', 'board_item.border', 'board_item.border_width',
    ],
    // A number as people read it on a slate: never a phone, and checked by its own rules.
    slate: ['scene.number', 'shot.number'],
    // A colour or a look.
    look: ['project.theme', 'scene.palette', 'board.background', 'board_item.color', 'board_item.fill', 'board_item.stroke', 'board_item.border_color', 'board_item.background'],
    // A date, a time or a timecode.
    time: [
      'media.start_timecode', 'media.taken_offset', 'media.issued_at', 'media.imported_at', 'shoot_day.date', 'shoot_day.call_time',
      'shoot_day.wrap_time', 'shoot_day.crew', 'callsheet.department_calls', 'callsheet.person_times', 'plan_item.time', 'plan_item.own_date',
      'availability.from', 'availability.to',
    ],
    // A stored file's hash or a fingerprint.
    hash: ['media.file', 'media.poster', 'media.lut', 'media.fingerprint', 'board_item.file', 'board_item.poster'],
    // The nearest hospital's address and phone: they always go, and the window says so on their own (hospitalPhones).
    hospital: ['location.hospital_address', 'location.hospital_phone'],
  } satisfies Record<NotTypedReason, string[]>).flatMap(([why, names]) => names.map((name) => [name, why as NotTypedReason] as const)),
);

/** A text that goes as typed and holds a phone number or an email: where it is, never what. */
export interface TypedContact {
  readonly type: RecordType;
  readonly id: string;
  /** The prop that holds it. */
  readonly prop: string;
  /** Where it is as a person finds it ("Pier 9", "Frame 1A", "SC 04", "Watermark"), or '' when it has no name. */
  readonly name: string;
  /**
   * For a frame's `department_status`: the department whose entry holds it (its note, D.3d), so the window names it
   * "Frame 1A, Wardrobe note". Absent for every other text, and for a status that isn't a map of entries.
   */
  readonly department?: string;
}

/** Every string in a value, however deep (a breakdown's list, an object's values). */
function textsOf(value: JsonValue | undefined, depth = 0): string[] {
  if (depth > 16 || value === undefined || value === null) return [];
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap((inner) => textsOf(inner, depth + 1));
  if (typeof value === 'object') return Object.values(value).flatMap((inner) => textsOf(inner, depth + 1));
  return [];
}

/** A not-typed value's strings that lack their reason's shape, so are read as typed text (round 4: fail closed). */
function offShape(reason: NotTypedReason, value: JsonValue | undefined): string[] {
  if (reason === 'hospital') return [];
  const shape = SHAPES[reason];
  return textsOf(value).filter((text) => shape === null || !shape(text));
}

/** Every string in a value but those under `shaped` keys, at any depth, which are read by shape instead. */
function shapedTexts(value: JsonValue | undefined, shaped: Readonly<Record<string, NotTypedReason>>, depth = 0): string[] {
  if (depth > 16 || value === undefined || value === null) return [];
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap((inner) => shapedTexts(inner, shaped, depth + 1));
  if (typeof value === 'object') {
    return Object.entries(value).flatMap(([key, inner]) => {
      const reason = Object.hasOwn(shaped, key) ? shaped[key] : undefined;
      return reason === undefined ? shapedTexts(inner, shaped, depth + 1) : offShape(reason, inner);
    });
  }
  return [];
}

/** The strings of a kept prop that are read as typed text, by its place on TYPED_TEXT_PROPS or NOT_TYPED. */
function typedStrings(key: string, value: JsonValue | undefined): string[] {
  const reason = Object.hasOwn(NOT_TYPED, key) ? NOT_TYPED[key] : undefined;
  if (reason !== undefined) return offShape(reason, value);
  // A number where text is expected (round 4): read as its decimal text.
  if (typeof value === 'number') return [String(value)];
  const pick = Object.hasOwn(TYPED_TEXT_PROPS, key) ? (TYPED_TEXT_PROPS[key] ?? 'all') : 'all';
  return pick === 'all' ? textsOf(value) : shapedTexts(value, pick.shaped);
}

const textProp = (record: SbdRecord, prop: string): string => {
  const value = record.props[prop];
  return typeof value === 'string' ? value.trim() : '';
};

/**
 * A record's name as a person finds it: its own name, a frame's or a scene's number, a day's date; a note, a board's
 * item or a call sheet by what it sits in. Read from the project's records, so it is the name the person knows.
 */
function recordName(records: Records, record: SbdRecord, depth = 0): string {
  switch (record.type) {
    case 'project':
      return textProp(record, 'title') || textProp(record, 'name');
    case 'scene': {
      const number = textProp(record, 'number');
      return number ? sceneLabel(number) : textProp(record, 'name');
    }
    case 'shot': {
      const number = textProp(record, 'number');
      return number ? t('assets.onFrame', { frame: number }) : '';
    }
    case 'shoot_day':
      return textProp(record, 'date');
    case 'board': {
      const department = record.props.department;
      return textProp(record, 'name') || (isDepartment(department) ? DEPARTMENT_LABELS[department] : '');
    }
    default: {
      const own = textProp(record, 'name');
      if (own || depth > 16) return own;
      const parent = record.parentId ? records[record.parentId] : undefined;
      return parent && parent.type !== 'project' ? recordName(records, parent, depth + 1) : '';
    }
  }
}

/**
 * A name without any phone or email a reader sees in it (`seen`): exactly as stored when there is none; else as stored but
 * for that, its accents and vowel signs kept; and as it is read, without them, only where the stored text hides one.
 */
export function nameWithoutContacts(name: string, seen: (text: string) => string): string {
  const read = seen(name);
  const clean = withoutContactsDropped(read);
  if (clean === read) return name;
  const without = withoutContactsDropped(name);
  const left = seen(without);
  return withoutContactsDropped(left) === left ? without : clean;
}

/** The `prop` a record's sort key is found under (round 4): it goes as stored, so a key out of shape is read too. */
export const SORT_KEY_PROP = 'sortKey';

/**
 * The texts of a copy that go as typed and hold a phone number or an email by the shared free-text rule
 * (holdsPhoneOrEmail), one entry per text (a record's prop), in the copy's order. Every string the copy keeps either way
 * (KEPT_EITHER_WAY) is read, but a NOT_TYPED prop's only where it lacks its reason's shape; and a record's sort key
 * where it isn't in order.ts's alphabet. `records` are the project's, for the names. A name that itself holds a contact
 * is given without it, so no value found is ever in the answer. Only the records are read, so a web page's own records
 * (webPageRecords) are read by the same table; the page passes `seen`, which gives a text as the page shows it (`key`:
 * the `type.prop` it is printed from; none for a name).
 */
export function typedContactsIn(contents: Pick<CopyContents, 'records'>, records: Records, seen: (text: string, key?: string) => string = (text) => text): TypedContact[] {
  const found: TypedContact[] = [];
  for (const record of contents.records) {
    const rules = COPY_TYPES[record.type].props;
    let name: string | null = null;
    const nameOf = () => (name ??= nameWithoutContacts(recordName(records, records[record.id] ?? record), seen));
    for (const [prop, value] of Object.entries(record.props)) {
      const key = `${record.type}.${prop}`;
      const how = Object.hasOwn(rules, prop) ? rules[prop] : undefined;
      if (how === undefined || !KEPT_EITHER_WAY.has(how)) continue;
      const holds = (text: string): boolean => holdsPhoneOrEmail(seen(text, key));
      // A frame's department entries one by one (D.3d): a department's note is its own text, named apart ("Frame 1A,
      // Wardrobe note"); a hit anywhere else in an entry (a newer version's key, a hand-edited value) names the frame alone.
      if (key === 'shot.department_status' && isObject(value)) {
        let elsewhere = false;
        for (const [department, entry] of Object.entries(value)) {
          const note = isObject(entry) && Object.hasOwn(entry, 'note') ? entry.note : undefined;
          const rest = isObject(entry) ? Object.fromEntries(Object.entries(entry).filter(([inner]) => inner !== 'note')) : entry;
          if (textsOf(note).some(holds)) found.push({ type: record.type, id: record.id, prop, name: nameOf(), department });
          if (typedStrings(key, { [department]: rest ?? null }).some(holds)) elsewhere = true;
        }
        if (elsewhere) found.push({ type: record.type, id: record.id, prop, name: nameOf() });
        continue;
      }
      if (!typedStrings(key, value).some(holds)) continue;
      // The watermark is the project's, but a person finds it as the watermark.
      found.push({ type: record.type, id: record.id, prop, name: key === 'project.watermark' ? t('departmentCopy.watermarkPlace') : nameOf() });
    }
    if (!SORT_KEY_SHAPE.test(record.sortKey) && holdsPhoneOrEmail(seen(record.sortKey))) found.push({ type: record.type, id: record.id, prop: SORT_KEY_PROP, name: nameOf() });
  }
  return found;
}

/** The same for a choice: what the window lists before the copy is written (copyContents, then typedContactsIn). */
export function typedContacts(records: Records, projectId: string, choice: CopyChoice): TypedContact[] {
  return typedContactsIn(copyContents(records, projectId, choice), records);
}

/**
 * Each place of these texts once, in their order: a record, the project's watermark apart from the project, and each
 * department's note on a frame apart from the frame (D.3d).
 */
export function typedPlaces(found: readonly TypedContact[]): TypedContact[] {
  const seen = new Set<string>();
  return found.filter((text) => {
    const place = `${text.id}|${text.prop === 'watermark' && text.type === 'project' ? 'watermark' : ''}|${text.department ?? ''}`;
    if (seen.has(place)) return false;
    seen.add(place);
    return true;
  });
}

/**
 * A place as the window names it: its name ("Frame 1A"), a department's note on a frame by the frame and the department
 * ("Frame 1A, Wardrobe note"), never the text itself; '' when it has no name.
 */
export function typedPlaceName(place: TypedContact): string {
  if (place.department === undefined) return place.name;
  const department = isDepartment(place.department) ? DEPARTMENT_LABELS[place.department] : withoutContactsDropped(place.department);
  const note = t('departmentStatus.noteLabel', { department });
  return place.name ? t('departmentCopy.notePlace', { place: place.name, note }) : note;
}

/** How many places of texts holding a contact the window names before "and N more". */
const NAMES_SHOWN = 5;

/**
 * The window's words for texts that go as typed and hold a phone or an email: "as typed in 2 texts: Pier 9, Frame 1A",
 * each place named once (several untitled ones, two locations of one name, with how many), five at most; null for none.
 * One function for the Department copy window and the web page's.
 */
export function typedContactsLine(typed: readonly TypedContact[]): string | null {
  if (typed.length === 0) return null;
  const times = new Map<string, number>();
  for (const place of typedPlaces(typed)) {
    const shown = typedPlaceName(place) || t('departmentCopy.unnamed');
    times.set(shown, (times.get(shown) ?? 0) + 1);
  }
  const places = [...times].map(([name, n]) => tn('departmentCopy.nameTimes', n, { name }));
  const named = places.length > NAMES_SHOWN ? [...places.slice(0, NAMES_SHOWN), tn('departmentCopy.moreNames', places.length - NAMES_SHOWN)] : places;
  return tn('departmentCopy.exceptTyped', typed.length, { names: list(named) });
}

/**
 * The locations in a copy whose nearest hospital's phone goes (always, as every call sheet prints it): one with a phone
 * set, or whose hospital address, typed by hand, holds a phone or an email (round 4).
 */
export function hospitalPhones(contents: CopyContents): number {
  return contents.records.filter(
    (r) => r.type === 'location' && (textsOf(r.props.hospital_phone).some((text) => text.trim() !== '') || textsOf(r.props.hospital_address).some(holdsPhoneOrEmail)),
  ).length;
}
