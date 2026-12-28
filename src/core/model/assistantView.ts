import { t } from '../i18n';
import { isDepartment, type Department } from './department';
import { departmentRecords } from './departmentSettings';
import { noteOf } from './departmentStatus';
import { isFolderFile, MAX_FOLDER_DEPTH } from './folder';
import { isRecordType, type JsonValue, type Props, type RecordType, type SbdRecord } from './record';

// What an AI assistant may read of a project (7.5, Phase 7 decisions 14 and 16, questions 20 and departments 14). Whatever
// the MCP server returns goes to the assistant's maker, so this is the one place that decides it: every tool reads the
// project through `assistantView`, never the records themselves.
//
// - Every prop of every record type is in ASSISTANT_PROPS, given or left out with why (assistantView.test.ts lists them
//   all, and fails on a prop the code reads that isn't there, so a new prop is decided before an assistant can read it).
//   A prop the table doesn't name (a later version's, an import's) is left out.
// - Contact details are never given unless the project says so: a person's phone, email and whether they print, a
//   location's address, contacts and parking, its place on the map, a hospital's address, phone and place, a scout
//   photo's place and time, a sun path's own coordinates, the client and the company's contact. The project's switch
//   "Let the assistant read contact details" (`assistant_contact_details: true` on the project, Kevin, Dec 6; decision
//   14) gives the ones CONTACT_SWITCH_GIVES lists, and only those; absent, nothing here gives them.
// - Free text that is given (notes, action, names) goes as typed, with anything that reads as an email address, a phone
//   number, a pair of coordinates or a map link taken out where it can be recognised, since a person may have typed one
//   there (`withoutContacts`). Round 4: in both states of the switch. The switch opens the contact props themselves
//   (CONTACT_SWITCH_GIVES, given as stored); it never opens typed text, since a scrub that stood down let any retyped
//   shape of a left-out value through (a number run together, an email spelt out, a map link, DMS coordinates). The
//   server's last check backs the scrub up, built with the switch on from the props that stay left out
//   (`contactGuard` with `opened`), less an opened value only where it matches exactly.
// - Trashed records only when the caller asks (`includeTrashed`), as every MCP read (CLAUDE.md).
// - A department's "no" (Kevin, Nov 21: each department says whether the assistant may read its files; what's marked
//   no, the assistant can't touch, except for the director and people given permission): `DepartmentAccess`. The flag
//   is stored (`assistant_may_read: false` on a `department` record, Kevin, Dec 6), `departmentFlagsOf` reads it and
//   the server passes it to every tool. A hidden department hides its files and folders only (Kevin, Dec 6: "files and
//   folders only"), what sits under them, and a suggestion whose target is one (`departmentFileOf`). From D.7 those are
//   a department's folders in Assets and the files in them; a gear item, a frame or a suggestion that carries or names a
//   department is given as before (docs/MCP.md, "Department flags"), less the hidden department's own notes on a frame
//   (Kevin, Dec 12; `withoutHiddenNotesIn`).
//
// Two readings come out. `given` holds the visible records with only the props given: what tools return fields from.
// `scoped` holds the same visible records with all their props: only for the app's own readers that work a value out
// from props the assistant never sees (the sun from a location's place, a window's hours, a camera's lens), whose
// results a tool returns, never the props themselves.

type Records = Readonly<Record<string, SbdRecord>>;

/** Why a prop is left out. */
export type LeftOut =
  /** A person's or a place's contact details (decision 14): phone, email, address, contacts, parking. */
  | 'contact'
  /** Where a place is: coordinates, the map's name of the place, a photo's place and time (question 20). */
  | 'place'
  /** A stored file, its path or how it is shown: no tool returns a file in 7.5. */
  | 'file'
  /** The look of a screen or a board, not production data. */
  | 'look'
  /** Kept for the app's own bookkeeping (fingerprints, approvals' bases, copies' origins). */
  | 'bookkeeping'
  /** A record type no 7.5 tool reads. */
  | 'not_read'
  /** What the assistant may read and who may let it (Kevin, Dec 6): settings about the assistant, not production data. */
  | 'access';

/**
 * How a given prop is given: as stored; as free text (emails and phone numbers taken out); only some of its keys; or a
 * map of entries (by department) given as stored but for the keys `typed` names in each entry, which are free text.
 */
export type Given = 'value' | 'text' | { readonly keys: readonly string[] } | { readonly typed: readonly string[] };

export interface TypeRule {
  readonly given: Readonly<Record<string, Given>>;
  readonly leftOut: Readonly<Record<string, LeftOut>>;
}

const v = 'value' as const;
const tx = 'text' as const;
/** A client's or a company's contact, by key: what the contact switch gives of them (round 3), never the whole object. */
const CONTACT_KEYS = ['name', 'company', 'address', 'phone', 'email', 'website'] as const;

/** A whole record type no tool reads: every prop it has, left out for the same reason. */
const all = (why: LeftOut, props: readonly string[]): TypeRule => ({ given: {}, leftOut: Object.fromEntries(props.map((p) => [p, why])) });

/**
 * Every prop of every record type, given or left out (docs/SBD_FORMAT.md describes each). A suggestion's `data` holds
 * props of the record it acts on: those are given or left out by that record's type (suggestionData).
 */
export const ASSISTANT_PROPS: Readonly<Record<RecordType, TypeRule>> = {
  project: {
    given: {
      title: tx,
      name: tx,
      notes: tx,
      state: v,
      stage: v,
      logline: tx,
      format: tx,
      runtime: tx,
      deliverables: tx,
      aspect_ratio: v,
      shot_letters_allow_io: v,
      setup_minutes: v,
      hmu_minutes: v,
      currency: v,
      // The production company's name only: its address, phone, email and website are its contact.
      company: { keys: ['name'] },
      // 7.9: the look line for image prompts (film stock, references, what to avoid), typed by a person: free text.
      look: tx,
    },
    leftOut: { client: 'contact', theme: 'look', watermark: 'look', assistant_contact_details: 'access' },
  },
  scene: {
    given: {
      number: v,
      name: tx,
      heading: tx,
      int_ext: v,
      day_night: v,
      location_id: v,
      page_eighths: v,
      character_ids: v,
      characters: tx,
      numbers_locked: v,
      room_id: v,
      // 7.7: the breakdown lists (decision 9), lines people type: as free text, contacts taken out.
      breakdown_props: tx,
      breakdown_wardrobe: tx,
      breakdown_vehicles: tx,
      breakdown_stunts: tx,
      breakdown_vfx: tx,
    },
    leftOut: { department_approvals: 'bookkeeping', palette: 'look' },
  },
  shot: {
    given: {
      number: v,
      title: tx,
      size: v,
      lens_mm: v,
      lens_id: v,
      t_stop: v,
      support: tx,
      height: tx,
      move: tx,
      status: v,
      action: tx,
      dialogue: tx,
      // Each department's ticks as stored; its note (D.3d) is typed text, scrubbed as an action is.
      department_status: { typed: ['note'] },
      departments: v,
      media_id: v,
      shoot_day_id: v,
      setup_id: v,
      location_id: v,
      gear_ids: v,
      // 7.9: whether the frame's picture is marked AI-generated (true or absent); the picture itself is never given.
      picture_ai: v,
    },
    // A frame's own fields are left out as a person's and a location's are (round 2, failing closed): a custom field
    // may hold a contact ("Owner's cell"). Kevin can loosen it.
    leftOut: { crop: 'look', clip: 'file', custom: 'contact' },
  },
  setup: { given: { name: tx }, leftOut: {} },
  note: { given: { text: tx }, leftOut: {} },
  character: { given: { name: tx, cast_id: v }, leftOut: {} },
  stroke: all('not_read', ['tool', 'points', 'width', 'pressures']),
  // Pictures, videos, PDFs, links and scout photos: no tool returns a file in 7.5, and a photo's place and time are
  // contact details (question 20). The readers that need them (a light reference's sun, an issued sheet's version) read
  // `scoped`, and tools return only what they work out. The kept script (7.7) has its own rule (MEDIA_KIND_GIVEN).
  media: {
    given: {},
    leftOut: {
      kind: 'file',
      file: 'file',
      mime: 'file',
      width: 'file',
      height: 'file',
      color_space: 'file',
      source_name: 'file',
      source_path: 'file',
      source_size: 'file',
      byte_size: 'file',
      url: 'file',
      title: 'file',
      role: 'file',
      duration_frames: 'file',
      fps: 'file',
      start_timecode: 'file',
      sar: 'file',
      rotation: 'file',
      codec: 'file',
      has_audio: 'file',
      hdr: 'file',
      bit_depth: 'file',
      poster: 'file',
      lut: 'file',
      from_video: 'file',
      taken_at: 'place',
      taken_offset: 'place',
      gps_latitude: 'place',
      gps_longitude: 'place',
      issue_version: 'file',
      issued_at: 'file',
      issued_by: 'file',
      issued_zone: 'file',
      fingerprint: 'bookkeeping',
      fingerprint_version: 'bookkeeping',
      // The kept script's (7.7): given for that kind only (MEDIA_KIND_GIVEN).
      format: 'file',
      imported_at: 'file',
      // D.7 part 1: the folder a file is in. No tool returns a folder.
      folder_id: 'file',
      // D.7 part 2a: who a file is shared with in department copies.
      sharing: 'file',
      sharing_departments: 'file',
    },
  },
  location: {
    given: {
      name: tx,
      status: v,
      power: tx,
      notes: tx,
      time_zone: v,
      country_code: v,
      hospital_name: tx,
      hospital_emergency: v,
      hospital_source: v,
      map_moved: v,
      light_photo_id: v,
    },
    leftOut: {
      address: 'contact',
      contact_name: 'contact',
      contact_phone: 'contact',
      contact_email: 'contact',
      // The brief's rule: parking text often holds an address.
      parking: 'contact',
      hospital_address: 'contact',
      hospital_phone: 'contact',
      // A location's own fields may hold a contact ("Owner's cell").
      custom: 'contact',
      latitude: 'place',
      longitude: 'place',
      map_name: 'place',
      hospital_latitude: 'place',
      hospital_longitude: 'place',
    },
  },
  person: {
    given: { name: tx, role: v, departments: v, title: tx, full_view: v },
    leftOut: { phone: 'contact', email: 'contact', contact_on_sheet: 'contact', notes: 'contact', custom: 'contact', assistant_all_departments: 'access' },
  },
  // A department's own settings (Kevin, Dec 6): no tool reads the record; its flag decides what the view hides.
  department: { given: {}, leftOut: { name: 'not_read', department: 'not_read', assistant_may_read: 'access' } },
  gear_item: {
    given: {
      name: tx,
      department: v,
      quantity: v,
      source: v,
      owner: tx,
      day_rate: v,
      notes: tx,
      kind: v,
      sensor_width_mm: v,
      sensor_height_mm: v,
      sensor_mode: tx,
      camera_letter: v,
      focal_equivalent: v,
      focal_min_mm: v,
      focal_max_mm: v,
      squeeze: v,
      watts: v,
    },
    leftOut: {},
  },
  shoot_day: {
    given: { date: v, call_time: v, wrap_time: v, notes: tx, crew: v, people_ids: v, gear_ids: v },
    leftOut: {},
  },
  callsheet: { given: { notes: tx, safety_notes: tx, department_calls: v, person_times: v }, leftOut: {} },
  plan: { given: { kind: v, name: tx, location_id: v, ceiling_height_m: v }, leftOut: {} },
  plan_item: {
    given: {
      kind: v,
      x: v,
      y: v,
      width: v,
      height: v,
      rotation: v,
      locked: v,
      name: tx,
      height_m: v,
      icon: v,
      points: v,
      from: v,
      to: v,
      wall_id: v,
      along_m: v,
      width_m: v,
      hinge: v,
      swing: v,
      sill_height_m: v,
      top_height_m: v,
      body_id: v,
      shot_ids: v,
      shown_shot_id: v,
      lens_mm: v,
      lens_id: v,
      on_side: v,
      stop_at_walls: v,
      gear_id: v,
      watts: v,
      beam_deg: v,
      time: v,
      own_date: v,
      at_photo: v,
      character_id: v,
      camera_id: v,
      order: v,
      media_id: v,
      scaled: v,
      scale_m: v,
    },
    leftOut: { own_latitude: 'place', own_longitude: 'place', copied_from: 'bookkeeping' },
  },
  board: all('not_read', ['name', 'kind', 'department', 'page_format', 'page_orientation', 'scene_ids', 'location_ids', 'character_ids', 'background']),
  board_item: all('not_read', [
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
    // A picture's credit (Kevin, Dec 12): not read, as the rest of a board's items.
    'credit',
    'poster',
    // A section's or a page's name, and a page's format and background (D.1's follow-up, Dec 8): not read, as the rest.
    'name',
    'format',
    'background',
  ]),
  design: all('not_read', []),
  comment: all('not_read', []),
  suggestion: {
    given: {
      kind: v,
      target_id: v,
      target_type: v,
      target_label: tx,
      target_updated_at: v,
      status: v,
      source: v,
      change_file_id: v,
      // Who made it: a name and a role, never contact details (the change file's reader keeps none).
      author: { keys: ['name', 'role', 'person_id'] },
      note: tx,
      // Read field by field, by the type of the record it acts on (suggestionData).
      data: v,
      suggested_at: v,
      decided_by: tx,
      decided_at: v,
      created_id: v,
      after_suggestion: v,
      // 7.11: the row it is read under (`script_revision` for a revised script's); a word of the app's, never personal.
      scope: v,
    },
    // D.4d: a department copy's own marks (its copy, its op group there, when the copy undid it). Left out until a
    // brief decides the assistant reads them: no tool needs them, and leaving them out changes nothing it reads today.
    leftOut: { copy_id: 'not_read', copy_group: 'not_read', withdrawn_at: 'not_read', copy_update: 'not_read' },
  },
  // Unavailable dates (Phase 7 decision 6) arrive with 7.6's check; no 7.5 tool reads them.
  // A stretch's props as availability.ts stores them (D.3a: the list named props no stretch has).
  availability: all('not_read', ['from', 'to', 'state', 'note']),
  // This computer's look and layout (6.5.8): never production data.
  settings_preset: all('look', ['name', 'settings']),
  // A folder in Assets (D.7): no tool returns folders.
  folder: all('not_read', ['name', 'department', 'sharing', 'sharing_departments']),
};

/**
 * What the project's "Let the assistant read contact details" switch gives (Kevin, Dec 6). Decision 14: "phone numbers,
 * emails and street addresses are left out of every read tool unless the project's switch … is on"; the switch's own
 * line names parking and coordinates too. So: a person's phone and email; a location's address, its contact's name,
 * phone and email, its parking and its coordinates; the nearest hospital's address, phone and coordinates; the client's
 * and the company's contact, by key (round 3: never a whole object, which also holds a profile's id, a logo, brand
 * colours and whatever a later version adds). Decision 14 names nothing else, so these stay left out with the switch
 * on: a person's notes and own fields and whether their contact prints, a location's and a frame's own fields, the
 * map's name of a place, a scout photo's place and time, a sun path's own coordinates (LEFT_OUT_WITH_CONTACTS_ON).
 */
export const CONTACT_SWITCH_GIVES: Readonly<Partial<Record<RecordType, Readonly<Record<string, Given>>>>> = {
  project: { client: { keys: CONTACT_KEYS }, company: { keys: CONTACT_KEYS } },
  location: {
    address: v,
    contact_name: v,
    contact_phone: v,
    contact_email: v,
    parking: v,
    latitude: v,
    longitude: v,
    hospital_address: v,
    hospital_phone: v,
    hospital_latitude: v,
    hospital_longitude: v,
  },
  person: { phone: v, email: v },
};

/**
 * What stays left out with the contact switch on (round 3): every prop the table leaves out as a contact or a place that
 * CONTACT_SWITCH_GIVES doesn't open, as `type.prop`. The one list the words follow: Settings → AI assistant's
 * `assistant.privacyOn` (en, es), the MCP server's `LEFT_OUT_WORDS_CONTACTS_ON` and docs/MCP.md each name all of it, and
 * assistantView.test.ts pins it, so a change here is a change to those words.
 */
export const LEFT_OUT_WITH_CONTACTS_ON: readonly string[] = Object.entries(ASSISTANT_PROPS).flatMap(([type, rule]) =>
  Object.entries(rule.leftOut)
    .filter(([prop, why]) => (why === 'contact' || why === 'place') && !Object.hasOwn(CONTACT_SWITCH_GIVES[type as RecordType] ?? {}, prop))
    .map(([prop]) => `${type}.${prop}`),
);

/**
 * Whether the project lets the assistant read its contact details: `assistant_contact_details: true` on the project
 * record, and only that (Kevin, Dec 6: absent = off). The MCP server reads it from the file it opened.
 *
 * Round 3: one project record decides, the one the app and the server both open (`projectId`; when not given, the file's
 * first root project record, as the server's readProject picks it), and only while it is live. Another root project
 * record a file might hold says nothing.
 */
export function contactDetailsAllowed(records: Records, projectId: string | null = rootProjectId(records)): boolean {
  if (projectId === null || !Object.hasOwn(records, projectId)) return false;
  const project = records[projectId];
  return project !== undefined && project.type === 'project' && project.parentId === null && project.trashedAt === null && project.props.assistant_contact_details === true;
}

/** The file's project as the MCP server picks it (mcp/src/project.ts, readProject): its first root project record. */
export function rootProjectId(records: Records): string | null {
  return Object.values(records).find((r) => r.type === 'project' && r.parentId === null)?.id ?? null;
}

/**
 * A department's "no" (Kevin, Nov 21). What it covers (Kevin, Dec 6): "files and folders only", the records
 * `departmentFileOf` names. A frame's per-department statuses (`department_status`), a call sheet's department calls
 * (`department_calls`), a plan's layers, a gear item's `department` aren't files: they are given whatever the flag. One
 * exception (Kevin, Dec 12): a department's own note on a frame (D.3d) is its words, so its "no" hides that note, and
 * everything but its ticks in its entry (`withoutHiddenNotesIn`), on the frame and in a suggestion's data, in both
 * readings.
 */
export interface DepartmentAccess {
  /** Departments whose files and folders, and notes on frames (D.8), the assistant may not read. */
  readonly hidden: ReadonlySet<Department>;
  /**
   * The departments whose "no" doesn't hold for this reader: every department for the director, and each department
   * that gave this person permission.
   */
  readonly exempt: ReadonlySet<Department>;
  /**
   * Which department's file or folder a record is: `departmentFileOf` when not given. Only tests give another, standing
   * in for the record types departments by file will add.
   */
  readonly fileOf?: (record: SbdRecord) => string | null;
}

/**
 * The department whose file or folder a record is, or null: the one test of "a department's files and folders" (Kevin,
 * Dec 6). From D.7: a folder is its department's (its root's), a file in Assets its folder's department's; one in no
 * department's folder, and every other record, none. Read against `records` and the project they were opened as; with
 * no records, nothing is a department's.
 */
export function departmentFileOf(record: SbdRecord, records?: Records, projectId: string | null = records ? rootProjectId(records) : null): string | null {
  if (!records || projectId === null) return null;
  if (record.type === 'folder') return rawFolderDepartment(records, projectId, record.id);
  if (record.type !== 'media' || !isFolderFile(records, record)) return null;
  const folderId = record.props.folder_id;
  return typeof folderId === 'string' ? rawFolderDepartment(records, projectId, folderId) : null;
}

/**
 * A folder's department by its raw parents, folders in the Trash included (review L4), so a hidden department's folder
 * or file in the Trash stays hidden: walk up to the folder under the project, and read its `department`. A walk that
 * meets anything but a folder, passes 32 folders or loops names none.
 */
function rawFolderDepartment(records: Records, projectId: string, folderId: string): string | null {
  const seen = new Set<string>();
  let at = Object.hasOwn(records, folderId) ? records[folderId] : undefined;
  while (at && at.type === 'folder' && !seen.has(at.id) && seen.size <= MAX_FOLDER_DEPTH) {
    seen.add(at.id);
    if (at.parentId === projectId) return isDepartment(at.props.department) ? at.props.department : null;
    at = at.parentId !== null && Object.hasOwn(records, at.parentId) ? records[at.parentId] : undefined;
  }
  return null;
}

export const NO_DEPARTMENT_FLAGS: DepartmentAccess = { hidden: new Set(), exempt: new Set() };

/**
 * The department flags as a reader that can't tell who is asking builds them (Kevin, Dec 6): `hidden` is every
 * department whose live `department` record says `assistant_may_read: false`, and `exempt` is empty, so flagged files
 * and notes stay unread. The MCP server is such a reader: it opens the file read-only, and who is at the assistant (This is me)
 * is this computer's setting, not the file's, so a person's `assistant_all_departments` can't count there. The server
 * passes them to every tool; they hide a department's folders and the files in them (`departmentFileOf`, D.7), and its
 * notes on frames (`withoutHiddenNotesIn`, D.8).
 */
export function departmentFlagsOf(records: Records, projectId: string | null = rootProjectId(records)): DepartmentAccess {
  const hidden = new Set<Department>();
  // The department's screen's own rule (departmentSettings.ts, round 3): its first live record under the project decides.
  for (const [department, record] of departmentRecords(records, projectId)) {
    if (record.props.assistant_may_read === false && isDepartment(department)) hidden.add(department);
  }
  return { hidden, exempt: new Set() };
}

/** The departments still hidden from this reader: marked no, and not one they are exempt from. */
function hiddenFor(access: DepartmentAccess): ReadonlySet<string> {
  return new Set([...access.hidden].filter((department) => !access.exempt.has(department)));
}

/** The departments still hidden from this reader, and how a record is told to be one's file or folder. */
interface HiddenFiles {
  readonly hidden: ReadonlySet<string>;
  readonly fileOf: (record: SbdRecord) => string | null;
}

/** Whether a record is, or sits under, a file or folder of a department the assistant may not read. */
function hiddenByDepartment(records: Records, record: SbdRecord, { hidden, fileOf }: HiddenFiles): boolean {
  if (hidden.size === 0) return false;
  let at: SbdRecord | undefined = record;
  for (let depth = 0; at && depth < 64; depth += 1) {
    const department = fileOf(at);
    if (department !== null && hidden.has(department)) return true;
    at = at.parentId ? records[at.parentId] : undefined;
  }
  return false;
}

/** What a hidden department's entry in a frame's `department_status` keeps (L2: a keep list): its ticks and approvals. */
const HIDDEN_ENTRY_KEEPS: ReadonlySet<string> = new Set(['priority', 'working', 'done', 'approvals']);

/**
 * A frame's `department_status` (or a suggestion's for one) less what every department still hidden from this reader
 * wrote there (Kevin, Dec 12: a department's "the assistant may not read" covers its notes on frames too, with the same
 * exemptions): its entry keeps only its ticks and approvals, which aren't its words (HIDDEN_ENTRY_KEEPS). An entry left
 * empty goes, and so does the prop when nothing is left, so a suggestion whose only field was a hidden department's
 * note reads as one without that field. An entry that isn't a map (a hand-edited file's) goes whole for a hidden
 * department, and the prop goes whole when it isn't a map at all and any department is hidden: a note can't be told
 * apart in it, so it fails closed. Returns the props unchanged (the same object) when nothing is hidden.
 */
function withoutHiddenNotes(props: Props, hidden: ReadonlySet<string>): Props {
  if (hidden.size === 0 || !Object.hasOwn(props, 'department_status')) return props;
  const { department_status: value, ...rest } = props;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return rest;
  const kept: Record<string, JsonValue> = {};
  for (const [department, entry] of Object.entries(value)) {
    if (!hidden.has(department)) {
      kept[department] = entry;
      continue;
    }
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) continue;
    const ticks = Object.entries(entry).filter(([key]) => HIDDEN_ENTRY_KEEPS.has(key));
    if (ticks.length > 0) kept[department] = Object.fromEntries(ticks);
  }
  return Object.keys(kept).length === 0 ? rest : { ...rest, department_status: kept };
}

/**
 * A frame's record, or a suggestion's on a frame (its `data.props` and `data.before`), less the hidden departments'
 * notes (withoutHiddenNotes): what both readings hold, so a review of a suggestion (list_suggestions' flags) never reads
 * a hidden note either, and judges it as if those fields weren't there. Any other record as it is.
 */
function withoutHiddenNotesIn(records: Records, record: SbdRecord, hidden: ReadonlySet<string>): SbdRecord {
  if (hidden.size === 0) return record;
  if (record.type === 'shot') {
    const props = withoutHiddenNotes(record.props, hidden);
    return props === record.props ? record : { ...record, props };
  }
  const data = record.props.data;
  if (record.type !== 'suggestion' || suggestionType(records, record) !== 'shot' || typeof data !== 'object' || data === null || Array.isArray(data)) return record;
  const part = (value: JsonValue | undefined) => (typeof value === 'object' && value !== null && !Array.isArray(value) ? withoutHiddenNotes(value, hidden) : value);
  const props = part(data.props);
  const before = part(data.before);
  if (props === data.props && before === data.before) return record;
  return { ...record, props: { ...record.props, data: { ...data, ...(props === undefined ? {} : { props }), ...(before === undefined ? {} : { before }) } } };
}

/**
 * A suggestion's department notes on a frame as given (L5): each within the app's bound (`noteOf`: text of at most
 * NOTE_MAX characters; null, taking one off, as it is), and none at all in its `before` while the frame is in the Trash
 * (or its scene is), as list_shots gives no notes of a frame there.
 */
function boundedNotes(props: Props, keepNotes: boolean): Props {
  const value = props.department_status;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return props;
  const entries = Object.entries(value).map(([department, entry]): [string, JsonValue] => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry) || !Object.hasOwn(entry, 'note')) return [department, entry];
    const note = entry.note;
    const keep = keepNotes && (note === null || noteOf(note) !== '');
    return [department, keep ? entry : Object.fromEntries(Object.entries(entry).filter(([key]) => key !== 'note'))];
  });
  return { ...props, department_status: Object.fromEntries(entries) };
}

/** Whether a frame is in the Trash, or sits in a scene that is. */
function frameInTrash(records: Records, id: JsonValue | undefined): boolean {
  const frame = typeof id === 'string' && Object.hasOwn(records, id) ? records[id] : undefined;
  if (!frame) return false;
  const scene = frame.parentId !== null && Object.hasOwn(records, frame.parentId) ? records[frame.parentId] : undefined;
  return frame.trashedAt !== null || (scene?.type === 'scene' && scene.trashedAt !== null);
}

// ---- Free text ---------------------------------------------------------------------------------------------------
//
// Unicode-aware (round 2). Format characters (`\p{Cf}`: zero-width spaces and joiners, soft hyphens, direction marks)
// are dropped first and the text normalised (NFKC), so a full-width digit, a "＠" or a non-breaking space reads as its
// plain form. Then, in order: map links (and what3words, plus codes), emails (an "@" or a lookalike: "(at)", "[at]",
// " at ", "@" with a space on both sides, " dot " for a dot), coordinate pairs and degrees-minutes-seconds, and phone
// numbers by the rule in `isPhone`. Ids and dates are never taken for a phone.
//
// Round 3: text in which nothing is taken out comes back exactly as stored (no normalising), and every pattern's start
// is anchored (a map link after a space, a quote or a bracket; an email's name not after a character a name can hold;
// a number not after a digit), so no text, however long one word of it is, makes a pattern try every start: 100 KB of
// one word is read in well under 100 ms (assistantView.test.ts).

/** The words put where a contact detail was taken out of free text. */
export const TAKEN_OUT = '[contact left out]';

/**
 * Text without format characters, normalised (NFKC), with U+0345 (the combining ypogegrammeni) as the iota it case-folds
 * to: what every rule here reads. Round 4: v2's `i` flag folded U+0345 into "ι", so a letter class matched it; the
 * patterns read without `i` now, so it is mapped here instead.
 */
export function normalText(text: string): string {
  return text.replace(/\p{Cf}/gu, '').normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/ͅ/gu, 'ι');
}

// What may sit right before a link: nothing, a space, a quote or a bracket.
const LINK_START = String.raw`(?<![^\s"'<>()[\]{}])`;
const LINK_CHAR = String.raw`[^\s"'<>()[\]{}]`;
const MAP_HOST = [
  String.raw`maps\.google\.`,
  String.raw`google\.[a-z]{2,3}(?:\.[a-z]{2})?\/maps`,
  String.raw`goo\.gl\/maps`,
  String.raw`maps\.app\.goo\.gl`,
  // maps.apple.com, and Apple's short links (maps.apple/p/…), round 4.
  String.raw`maps\.apple[./]`,
  String.raw`openstreetmap\.org`,
  String.raw`osm\.org`,
  String.raw`share\.google`,
  String.raw`waze\.com\/ul`,
  String.raw`bing\.com\/maps`,
  String.raw`w3w\.co`,
].join('|');
// A link that holds a map host anywhere, with everything after it to the next whitespace (round 4: a place's name in
// it can hold an apostrophe or brackets, "St+Mary's+Church", "Pier+9+(North)"; and a Google link's `!3d…!4d…`).
const MAP_LINK = new RegExp(String.raw`${LINK_START}${LINK_CHAR}*?(?:${MAP_HOST})\S*`, 'giu');
/** A map link without one closing bracket it didn't open: the sentence's, "(see https://maps…)". */
const mapLinkOut = (match: string): string | null => {
  const opened = match.split('(').length;
  const closed = match.split(')').length;
  return match.endsWith(')') && closed > opened ? `${TAKEN_OUT})` : null;
};
// what3words: ///filled.count.soap.
const WHAT3WORDS = new RegExp(String.raw`${LINK_START}\/\/\/\p{L}+\.\p{L}+\.\p{L}+`, 'gu');
// A plus code (849VCWC8+R9, CWC8+R9): capitals only, as Google writes them (round 4: "85mm+2x" is a lens), and only
// with a letter in it, so a sum ("2345+67") stays.
const PLUS_CODE = /(?<![\p{L}\p{N}+])[23456789CFGHJMPQRVWX]{4,8}\+[23456789CFGHJMPQRVWX]{2,3}(?![\p{L}\p{N}])/gu;

const LOCAL_CHAR = String.raw`[\p{L}\p{N}._%+-]`;
// An email's name, never begun inside another one: the anchor that keeps a long word from being tried at every start.
const LOCAL = String.raw`(?<!${LOCAL_CHAR})${LOCAL_CHAR}+`;
const LABEL = String.raw`[\p{L}\p{N}-]+`;
// A dot between a domain's parts: ".", " dot ", "(dot)".
const DOT = String.raw`(?:\.|\s+dot\s+|\s*[([{]\s*dot\s*[)\]}]\s*)`;
/**
 * Common top-level domains: the only ends a domain written with a spelled-out dot (" dot ", "(dot)") or after a spaced
 * "@" can have (round 4), so "Eyeline at the dot on the C-stand" and "Crew call @ 0630. Shooting call @ 0730." stay.
 * Never one that is an English word: in, by, on, to, it, me, at, be, is, us, no, so, do, go, as.
 */
export const COMMON_TLDS = [
  'com', 'net', 'org', 'edu', 'gov', 'mil', 'info', 'biz', 'io', 'co', 'uk', 'es', 'fr', 'de', 'mx', 'ar', 'cl', 'pe',
  'ca', 'au', 'nz', 'ie', 'pt', 'br', 'nl', 'ch', 'se', 'dk', 'fi', 'pl', 'jp', 'cn', 'kr', 'ru', 'eu', 'za', 'uy', 'ec',
  'bo', 'py', 'cr', 'gt', 'sv', 'hn', 'cu', 'pr', 've', 'cat', 'dev', 'tv',
];
// The domain's end, not run on into a word. The spelled " at " form also never runs on into a possessive, an
// apostrophe with a letter after it ("Meet at St.Mary's" is a place); the "@" forms may
// ("'robin@example.com'", "robin@example.com's"), round 4. An apostrophe followed by anything else is a closing quote,
// and a closing quote is not a possessive, so "'robin at gmail.com'" goes (Kevin, Dec 7); a digit after it opens no
// possessive either ("'robin at gmail.com'2", round 2). A lookahead only: linear.
const NOT_ON = String.raw`(?![\p{L}\p{N}])`;
const NOT_ON_OR_APOSTROPHE = String.raw`(?![\p{L}\p{N}]|['’]\p{L})`;
const COMMON_TLD = String.raw`(?:${COMMON_TLDS.join('|')})`;
// A domain: plain dots end in any two or more letters ("harbor.example"); one with a spelled-out dot ends in a common
// top-level domain.
const domain = (end: string, dot = DOT, tld = COMMON_TLD) =>
  String.raw`(?:${LABEL}(?:\.${LABEL})*\.\p{L}{2,}${end}|${LABEL}(?:${dot}${LABEL})*${dot}${tld}${end})`;
/**
 * A word in either case without the `i` flag, which would fold `\p{Lu}` and `\p{Ll}` into each other. The same as `i`
 * for these words: the text is NFKC first, which turns the other forms `i` would match ("ſ", the Kelvin sign) into "s"
 * and "k", and normalText maps U+0345, which `i` folded into "ι", to "ι" itself.
 */
const anyCase = (word: string) => Array.from(word, (char) => `[${char.toLowerCase()}${char.toUpperCase()}]`).join('');
const SPELLED_DOT_ANY_CASE = String.raw`(?:\s+${anyCase('dot')}\s+|\s*[([{]\s*${anyCase('dot')}\s*[)\]}]\s*)`;
const DOT_ANY_CASE = String.raw`(?:\.|${SPELLED_DOT_ANY_CASE})`;
const COMMON_TLD_ANY_CASE = String.raw`(?:${COMMON_TLDS.map(anyCase).join('|')})`;
/** Endings that are never a sentence's next word after " at " (Dec 7, round 3): "robin at gmail.Com" is an email. */
// Round 4: the country and other codes in COMMON_TLDS that never open an English or Spanish sentence joined it (not es,
// de, se, cat, dev, tv, ve, bo, ca, au, pe, ie, pr, cr: each can).
const NEVER_A_SENTENCE_WORD = [
  'com', 'org', 'net', 'edu', 'gov', 'io', 'uk', 'biz', 'info', 'co', 'mil', 'mx', 'fr', 'ar', 'cl', 'nz', 'pt', 'br',
  'nl', 'ch', 'dk', 'fi', 'pl', 'jp', 'cn', 'kr', 'ru', 'eu', 'za', 'uy', 'ec', 'py', 'gt', 'sv', 'hn', 'cu',
];
// The one thing after " at " that isn't an email although it reads as one (Dec 7, round 3): a sentence begun with no
// space after its full stop, "looks at camera.Then turns". The whole would-be domain is one label of lower-case letters
// only, a plain ".", then a capitalised word not on NEVER_A_SENTENCE_WORD, with no letter, digit, dot, hyphenated part
// before a dot, or spelled-out dot after it. Everything else after " at " goes as before ("robin at Harbor.Studio",
// "gmail.Com", "St.Mary", "MARA LOOKS AT CAMERA.Then", "Shoot at 85mm.Next"). A known leak, accepted: an all-lower-case
// one-label domain with a capitalised ending not on the list ("robin at harbor.Studio") stays. A lookahead tried only
// right after " at ", with no nested quantifier, so the cost stays linear. Matched without the `i` flag, so the test
// sees the case; the rest of the pattern takes "at", "dot" and the top-level domains in any case, as `i` did.
const SENTENCE_AFTER_AT = String.raw`\p{Ll}+\.(?!(?:${NEVER_A_SENTENCE_WORD.map(anyCase).join('|')})(?![\p{L}\p{N}]))\p{Lu}\p{Ll}*(?![\p{L}\p{N}.]|-[\p{L}\p{N}-]*(?:\.|${SPELLED_DOT_ANY_CASE})|${SPELLED_DOT_ANY_CASE})`;
// After a spaced "@", a dot is "." or " . " with a space each side, never ". " alone (a sentence's end), round 4.
const SPACED_DOT = String.raw`(?:\.|\s+\.\s+)`;
const EMAILS = [
  // name@example.com, name@example dot com
  new RegExp(String.raw`${LOCAL}@${domain(NOT_ON)}`, 'giu'),
  // name @ example . com: a space on both sides of the @ (a handle, "DM @harbor.lights", has none before its name).
  new RegExp(String.raw`${LOCAL}\s+@\s+${LABEL}(?:${SPACED_DOT}${LABEL})*${SPACED_DOT}${COMMON_TLD}${NOT_ON}`, 'giu'),
  // name (at) example.com, name [at] example (dot) com
  new RegExp(String.raw`${LOCAL}\s*[([{]\s*at\s*[)\]}]\s*${domain(NOT_ON)}`, 'giu'),
  // name at example.com, name at example dot com, never "looks at camera.Then" (no `i`: see SENTENCE_AFTER_AT)
  new RegExp(String.raw`${LOCAL}\s+${anyCase('at')}\s+(?!${SENTENCE_AFTER_AT})${domain(NOT_ON_OR_APOSTROPHE, DOT_ANY_CASE, COMMON_TLD_ANY_CASE)}`, 'gu'),
];

// A coordinate: up to three digits, a point and four or more places, with a degree sign and a hemisphere if written.
const DECIMAL = String.raw`([-+−]?)(\p{Nd}{1,3}\.\p{Nd}{4,})(?:\s?°)?(?:\s?[NSEWnsew](?!\p{L}))?`;
// The second number is read ahead, not taken (round 4): a pair that isn't on Earth leaves its second number to start
// the next pair ("190.1234, 41.8826 -87.6226"). Groups: the first's sign and number, then the rest, then the second's.
const COORDINATE_PAIR = new RegExp(String.raw`(?<![\p{L}\p{N}.])${DECIMAL}(?=((?:\s*[,;/]\s*|\s+)${DECIMAL}(?!\p{N})))`, 'gu');
// 41°52'57.5"N, 41° 52′ 57″ N (NFKC writes ″ as ′′), 41°52'N.
const DMS = /(?<!\p{N})\p{Nd}{1,3}\s?°\s?\p{Nd}{1,2}(?:\.\p{Nd}+)?\s?['′](?:\s?\p{Nd}{1,2}(?:\.\p{Nd}+)?\s?(?:["″]|′′|'')?)?(?:\s?[NSEWnsew](?![\p{L}]))?/gu;

const UUID = String.raw`(?<![\p{L}\p{N}-])[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![\p{L}\p{N}-])`;
// A date, year first or last, with a time after it if there is one (06:30, 06.30, 06h30, T10:00:00.000).
const TIME = String.raw`(?:[T ]\p{Nd}{1,2}[:.h]\p{Nd}{2}(?:[:.]\p{Nd}{2}(?:\.\p{Nd}+)?)?)?`;
const DATE = String.raw`(?<!\p{N})(?:\p{Nd}{4}[-./]\p{Nd}{1,2}[-./]\p{Nd}{1,2}|\p{Nd}{1,2}[-./]\p{Nd}{1,2}[-./]\p{Nd}{4})(?!\p{N})${TIME}`;
// What joins a phone's groups: one space (any `\p{Zs}`), two spaces, a dash of any kind (and −), a dot, a slash, a
// middle dot, a dash with a space on each side, or a bracketed group.
const JOIN = String.raw`(?:\p{Zs}\p{Pd}\p{Zs}|\p{Zs}{2}|[\p{Zs}\p{Pd}./−·]|\)\p{Zs}?\p{Pd}?|\p{Zs}?\()`;
// Digits in groups, with a leading + or (. A letter right before or after doesn't stop it (Robin555-0123); a digit does.
const NUMBER = String.raw`(?<!\p{N})[+(]?\p{Nd}+(?:${JOIN}\p{Nd}+)*\)?(?!\p{N})`;
const ID_DATE_OR_NUMBER = new RegExp(`(${UUID})|(${DATE})|(${NUMBER})`, 'giu');

/** A digit's value, in any script's digits (`\p{Nd}` runs of ten). */
function digitValue(char: string): number {
  const code = char.codePointAt(0) ?? 0;
  // ASCII digits, nearly every digit there is, need no search (round 3).
  if (code >= 48 && code <= 57) return code - 48;
  let back = 0;
  while (back < 60 && /\p{Nd}/u.test(String.fromCodePoint(code - back - 1))) back += 1;
  return back % 10;
}

/** A text's digits, as plain 0 to 9. */
export function digitsOf(text: string): string {
  // No digit but 0 to 9: none needs converting (round 3).
  if (!/(?![0-9])\p{Nd}/u.test(text)) return text.replace(/[^0-9]/g, '');
  return (text.match(/\p{Nd}/gu) ?? []).map((char) => String(digitValue(char))).join('');
}

/** Whether a date-shaped match is a real date: a month from 1 to 12 and a day from 1 to 31, either way round. */
function isDate(match: string): boolean {
  const [a = '', b = '', c = ''] = (match.match(/\p{Nd}+/gu) ?? []).slice(0, 3).map(digitsOf);
  const [first, second] = a.length === 4 ? [Number(b), Number(c)] : [Number(a), Number(b)];
  const month = (n: number) => n >= 1 && n <= 12;
  const day = (n: number) => n >= 1 && n <= 31;
  return (month(first) && day(second)) || (day(first) && month(second));
}

/**
 * Whether a run of digit groups is a phone number: 7 or more digits (`\p{Nd}`), and one of
 * - a leading + or (;
 * - one run of 10 or more digits, or of 9 starting with 6, 7, 8 or 9 (612345678);
 * - two groups: the first of 3 digits or fewer, or starting with 0, and the last of 4 or more (555-0123). Never two
 *   groups whose first has 4 or more digits and doesn't start with 0 (night hours 1830-0630, 2234-5678, a reference
 *   2026-004512), nor a range: two groups joined by a dash, the second 0 to 999 above the first (1001-1096, 993-1104);
 * - three or more groups: the last of 4 or more digits (4111 1111 1111 1111); or 9 or more digits with the first group
 *   starting with 0 (06 12 34 56 78, 079 123 45 67, 0475 12 34 56); or 9 digits starting with 5 to 9 in groups of 2 or
 *   3, however grouped (round 4: Spain's and Poland's 612 34 56 78, 91 123 45 67, 512 345 678). Never other groups
 *   whose last has under 4 digits (101 102 103, 1 250 000, 18 25 35 50 85, 555.0123.88).
 * Never a decimal of 5 or more places (1.777778, an aspect ratio), round 4.
 * Over 15 digits ending in a group of 4 or more is taken out too: a card number, or a phone run on from other numbers,
 * is never what an assistant needs.
 */
function isPhone(match: string): boolean {
  const groups = (match.match(/\p{Nd}+/gu) ?? []).map(digitsOf);
  const digits = groups.join('');
  if (digits.length < 7) return false;
  if (/^[+(]/u.test(match)) return true;
  const [first = '', second = ''] = groups;
  const last = groups[groups.length - 1] ?? '';
  if (groups.length === 1) return digits.length >= 10 || (digits.length === 9 && /^[6-9]/.test(digits));
  if (groups.length === 2 && /^\p{Nd}+\.\p{Nd}{5,}$/u.test(match)) return false;
  if (groups.length === 2) {
    if (/^\p{Nd}+\p{Zs}?[\p{Pd}−]\p{Zs}?\p{Nd}+$/u.test(match)) {
      const rise = Number(second) - Number(first);
      if (rise >= 0 && rise <= 999) return false;
    }
    if (first.length >= 4 && !first.startsWith('0')) return false;
    return second.length >= 4;
  }
  if (last.length >= 4) return true;
  if (first.startsWith('0') && digits.length >= 9) return true;
  return digits.length === 9 && /^[5-9]/.test(digits) && groups.every((g) => g.length >= 2 && g.length <= 3);
}

/** Film text that runs numbers in groups and is never a phone: a camera's ISO steps ("ISO 800 1600 3200"), round 4. */
const ISO_BEFORE = /\bISO\p{Zs}*$/iu;

/** The phone numbers in a text, each as its plain digits, by the free-text rule (for the server's last check). */
export function phonesIn(text: string): string[] {
  return [...normalText(text).matchAll(new RegExp(NUMBER, 'gu'))].filter((m) => isPhone(m[0])).map((m) => digitsOf(m[0]));
}

/** A text's replacements, counting each, so a text with none comes back as it was stored. */
class Scrub {
  replaced = 0;
  text: string;
  constructor(text: string) {
    this.text = text;
  }
  /** Each match replaced unless `keep` gives it back; `keep` may give other words instead. No pattern here has named groups. */
  replace(pattern: RegExp, keep: (match: string, groups: (string | undefined)[], before: () => string) => string | null = () => null): this {
    this.text = this.text.replace(pattern, (match: string, ...rest: unknown[]) => {
      const groups = rest.slice(0, -2).map((g) => (typeof g === 'string' ? g : undefined));
      const offset = rest[rest.length - 2];
      const whole = rest[rest.length - 1];
      // The few characters before the match, read only when asked.
      const before = () => (typeof offset === 'number' && typeof whole === 'string' ? whole.slice(Math.max(0, offset - 16), offset) : '');
      const kept = keep(match, groups, before);
      if (kept === match) return match;
      this.replaced += 1;
      return kept ?? TAKEN_OUT;
    });
    return this;
  }

  /**
   * Each match, with the rest its pattern read ahead (its group `tail`), replaced when `take` says so; a match not taken
   * uses up only itself, so what it read ahead can start the next match.
   */
  replaceReadingAhead(pattern: RegExp, tail: number, take: (groups: (string | undefined)[]) => boolean): this {
    let out = '';
    let at = 0;
    pattern.lastIndex = 0;
    for (let match = pattern.exec(this.text); match !== null; match = pattern.exec(this.text)) {
      if (!take(match.slice(1))) continue;
      out += this.text.slice(at, match.index) + TAKEN_OUT;
      at = match.index + match[0].length + (match[tail] ?? '').length;
      pattern.lastIndex = at;
      this.replaced += 1;
    }
    this.text = out + this.text.slice(at);
    return this;
  }
}

/** Whether a coordinate pair's two numbers are a latitude (to 90) and a longitude (to 180), either way round (round 4). */
const onEarth = (groups: (string | undefined)[]): boolean => {
  const a = Math.abs(normalNumber(groups[1] ?? ''));
  const b = Math.abs(normalNumber(groups[4] ?? ''));
  return (a <= 90 && b <= 180) || (a <= 180 && b <= 90);
};

/** A decimal written in any script's digits, as a number. */
function normalNumber(text: string): number {
  const [whole = '', places = ''] = text.split('.');
  return Number(`${digitsOf(whole)}.${digitsOf(places)}`);
}

/** The free-text rule run over a text: the scrubbed text, and how many emails and phone numbers it took out. */
function scrubContacts(text: string): { scrub: Scrub; emails: number; phones: number } {
  const scrub = new Scrub(normalText(text))
    .replace(MAP_LINK, mapLinkOut)
    .replace(WHAT3WORDS)
    .replace(PLUS_CODE, (match) => (/[A-Z]/u.test(match) ? null : match));
  const beforeEmails = scrub.replaced;
  for (const email of EMAILS) scrub.replace(email);
  const emails = scrub.replaced - beforeEmails;
  scrub.replaceReadingAhead(COORDINATE_PAIR, 3, onEarth).replace(DMS);
  const beforePhones = scrub.replaced;
  scrub.replace(ID_DATE_OR_NUMBER, (match, [id, date], before) => {
    if (id !== undefined) return match;
    if (date !== undefined && isDate(match)) return match;
    // A closing bracket with no opening one is the sentence's, not the number's: "(call +1 555 0166)".
    const own = match.endsWith(')') && !match.includes('(') ? match.slice(0, -1) : match;
    if (!isPhone(own) || ISO_BEFORE.test(before())) return match;
    return TAKEN_OUT + match.slice(own.length);
  });
  return { scrub, emails, phones: scrub.replaced - beforePhones };
}

/** Free text with anything that reads as an email address, a phone number, coordinates or a map link taken out. */
export function withoutContacts(text: string): string {
  const { scrub } = scrubContacts(text);
  // Nothing taken out: the text exactly as stored (round 3), its format characters and all.
  return scrub.replaced === 0 ? text : scrub.text;
}

/**
 * Whether the free-text rule finds a phone number or an email address in a text (D.1's follow-up, Kevin, Dec 8: the
 * department copy's window names a text that goes as typed holding one). By the very rule `withoutContacts` takes them
 * out with; only yes or no, so no caller ever holds the value found.
 */
export function holdsPhoneOrEmail(text: string): boolean {
  const { emails, phones } = scrubContacts(text);
  return emails + phones > 0;
}

/**
 * Free text with the same contacts taken out by the same rule, but dropped, with no words in their place: for text
 * that leaves the app for another tool (the image prompt, 7.9 round 3), where "[contact left out]" would be read as
 * part of the picture. The spaces and punctuation round a removed part are tidied (no double space, no space before a
 * full stop, comma or closing bracket); text in which nothing is taken out comes back exactly as stored.
 *
 * Round 5: the scrub runs exactly as the assistant's, placeholders and all, and only then are they dropped. Dropping
 * while scrubbing joined the numbers either side of a removed part before the later patterns ran, so a phone or half a
 * coordinate pair read as one run with them and escaped, and ordinary numbers were lost.
 */
export function withoutContactsDropped(text: string): string {
  const scrubbed = withoutContacts(text);
  // Nothing taken out: what comes back is the text itself (a placeholder always changes it).
  if (scrubbed === text) return text;
  return dropTakenOut(scrubbed);
}

/** A scrubbed text with each `TAKEN_OUT` removed and the spaces and punctuation round it tidied. */
function dropTakenOut(scrubbed: string): string {
  return scrubbed
    .split(TAKEN_OUT)
    .join('')
    .replace(/\p{Zs}{2,}/gu, ' ')
    .replace(/\p{Zs}+(?=[.,;:!?)\]}])/gu, '')
    .replace(/([([{])\p{Zs}+/gu, '$1')
    .trim();
}

/** A value given as free text: every string in it, however deep, without contacts. Keys are kept as they are. */
export function viewText(value: JsonValue): JsonValue {
  if (typeof value === 'string') return withoutContacts(value);
  if (Array.isArray(value)) return value.map(viewText);
  if (typeof value === 'object' && value !== null) return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, viewText(inner)]));
  return value;
}

/**
 * A `media` kind whose own rule replaces the type's (7.7): the kept script (keptScript.ts) gives its name, format, size
 * and when it was imported; its text (`file`) only through `read_script`, scrubbed; nothing else of it.
 */
export const MEDIA_KIND_GIVEN: Readonly<Record<string, Readonly<Record<string, Given>>>> = {
  script: { kind: v, source_name: tx, format: v, byte_size: v, imported_at: v },
};

/**
 * The rule a record's props are given by: its type's, or for a media kind with a rule of its own, that kind's; with the
 * project's contact switch on (`contacts`), the props CONTACT_SWITCH_GIVES lists for the type too.
 */
function givenRule(type: string, props: Props, contacts: boolean): Readonly<Record<string, Given>> | undefined {
  if (type === 'media' && typeof props.kind === 'string' && Object.hasOwn(MEDIA_KIND_GIVEN, props.kind)) return MEDIA_KIND_GIVEN[props.kind];
  if (!isRecordType(type)) return undefined;
  const opened = contacts ? CONTACT_SWITCH_GIVES[type] : undefined;
  return opened ? { ...ASSISTANT_PROPS[type].given, ...opened } : ASSISTANT_PROPS[type].given;
}

/** A prop's value as given by its rule, or undefined when it is left out; free text scrubbed unless `scrub` is false. */
function givenValue(rule: Given | undefined, value: JsonValue, scrub: boolean): JsonValue | undefined {
  if (rule === undefined) return undefined;
  if (rule === 'value') return value;
  const text = (inner: JsonValue) => (scrub ? viewText(inner) : inner);
  if (rule === 'text') return text(value);
  if ('typed' in rule) {
    // Anything not shaped as the map of entries the app writes (a hand-edited or newer file's) is read whole as text.
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return text(value);
    return Object.fromEntries(
      Object.entries(value).map(([id, entry]): [string, JsonValue] => {
        if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return [id, text(entry)];
        return [id, Object.fromEntries(Object.entries(entry).map(([key, inner]) => [key, rule.typed.includes(key) ? text(inner) : inner]))];
      }),
    );
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const kept = Object.entries(value).filter(([key]) => rule.keys.includes(key));
  return text(Object.fromEntries(kept));
}

/**
 * The props of a record of this type that the assistant is given. A type this version doesn't know gives none. With
 * `contacts` (the project's switch on), the contact props the switch opens are given too, as stored; every other free
 * text is scrubbed in both states (round 4).
 */
export function givenProps(type: string, props: Props, contacts = false): Props {
  const rule = givenRule(type, props, contacts);
  if (!rule) return {};
  const opened = contacts && isRecordType(type) ? (CONTACT_SWITCH_GIVES[type] ?? {}) : {};
  const out: Props = {};
  for (const [key, value] of Object.entries(props)) {
    if (!Object.hasOwn(rule, key)) continue;
    const given = givenValue(rule[key], value, !Object.hasOwn(opened, key));
    if (given !== undefined) out[key] = given;
  }
  return out;
}

/**
 * A tool's answer as free text (round 4): every string scrubbed of contacts, except under the keys named (`opened`),
 * where a tool puts the values the project's contact switch opens, as stored. A tool names them only with the switch on.
 */
export function viewTextExcept(value: JsonValue, opened: ReadonlySet<string>): JsonValue {
  if (typeof value === 'string') return withoutContacts(value);
  if (Array.isArray(value)) return value.map((inner) => viewTextExcept(inner, opened));
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, opened.has(key) ? inner : viewTextExcept(inner, opened)]));
  }
  return value;
}

// ---- Suggestions -------------------------------------------------------------------------------------------------

/** Whether a value is a canonical UUID, as every record's id is. */
export const isUuid = (value: string): boolean => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

/**
 * What a suggestion on a folder or a file in Assets is called to the assistant (R2.1, list_suggestions): only what it
 * is, in the language in use, never the label it came with, since a folder's or a file's name can name a person. A
 * copy's suggestion on an item the project doesn't hold, of a type with no label of its own, is only "an item" (F1).
 */
export const folderOrFileWord = (what: 'folder' | 'file' | 'item'): string =>
  t(what === 'folder' ? 'assistant.suggestionFolder' : what === 'file' ? 'assistant.suggestionFile' : 'assistant.suggestionItem');

/**
 * A flag's words on such a suggestion when the app's own would name what the copy typed (R2.1, round 3 F1): the kind
 * or field is left out of the words, never shown as "?".
 */
export const folderOrFileFlagWord = (what: 'newerKind' | 'newerField' | 'outsideKind' | 'outsideField'): string =>
  t(
    what === 'newerKind'
      ? 'assistant.suggestionFlag.newerKind'
      : what === 'newerField'
        ? 'assistant.suggestionFlag.newerField'
        : what === 'outsideKind'
          ? 'assistant.suggestionFlag.outsideKind'
          : 'assistant.suggestionFlag.outsideField',
  );

/**
 * The type a suggestion's data is read by: its target's own type when the target is in the project (a call sheet's
 * suggestion targets its shoot day and carries the sheet's props), else the type it says.
 */
export function suggestionType(records: Records, record: SbdRecord): string {
  const claimed = typeof record.props.target_type === 'string' ? record.props.target_type : '';
  const targetId = record.props.target_id;
  const target = typeof targetId === 'string' ? records[targetId] : undefined;
  if (!target) return claimed;
  return claimed === 'callsheet' && target.type === 'shoot_day' ? 'callsheet' : target.type;
}

/**
 * The fields of a suggestion's `data` (`props`, `before`) as given by the type of the record it acts on, every value
 * through the free-text rule whatever its own rule (a suggestion's value is typed by whoever sent it).
 */
function suggestionData(type: string, data: JsonValue, targetInTrash = false): JsonValue {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return {};
  const out: Record<string, JsonValue> = {};
  for (const [key, value] of Object.entries(data)) {
    if (key === 'props' || key === 'before') {
      const props = typeof value === 'object' && value !== null && !Array.isArray(value) ? givenProps(type, value) : {};
      // A frame's department notes (D.8): a hidden department's are gone already (withoutHiddenNotesIn); the rest are
      // bounded, and a frame in the Trash keeps its own (the `before`) in.
      out[key] = viewText(type === 'shot' ? boundedNotes(props, !(key === 'before' && targetInTrash)) : props);
    }
    // A type, only as text of at most 100 characters, or null (round 3); two ids, only as ids (round 4: a canonical
    // UUID, or null). Anything else is left out.
    else if (key === 'type') {
      if (value === null) out[key] = null;
      else if (typeof value === 'string' && value.length <= 100) out[key] = withoutContacts(value);
    } else if (key === 'parent_id' || key === 'after_id') {
      if (value === null || (typeof value === 'string' && isUuid(value))) out[key] = value;
    }
  }
  return out;
}

/** A field name a record of this type has, given or left out: only those are named back. */
export function knownProp(type: string, name: string): boolean {
  const rule = isRecordType(type) ? ASSISTANT_PROPS[type] : undefined;
  return rule !== undefined && (Object.hasOwn(rule.given, name) || Object.hasOwn(rule.leftOut, name));
}

/**
 * The names of a suggestion's fields left out by its target's type, so a tool can say they were: a known prop by its
 * name, the rest only counted ("2 unknown fields"), since a name nobody decided could itself hold anything.
 */
export function suggestionFieldsLeftOut(records: Records, record: SbdRecord): string[] {
  const data = record.props.data;
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return [];
  const type = suggestionType(records, record);
  const names = new Set<string>();
  const unknown = new Set<string>();
  for (const key of ['props', 'before']) {
    const fields = data[key];
    if (typeof fields !== 'object' || fields === null || Array.isArray(fields)) continue;
    const kept = givenProps(type, fields);
    for (const name of Object.keys(fields)) {
      if (Object.hasOwn(kept, name)) continue;
      if (knownProp(type, name)) names.add(name);
      else unknown.add(name);
    }
  }
  return [...names, ...(unknown.size === 0 ? [] : [`${String(unknown.size)} unknown field${unknown.size === 1 ? '' : 's'}`])];
}

// ---- The view ----------------------------------------------------------------------------------------------------

export interface AssistantView {
  /** The records the assistant may see, with only the props it is given. */
  given: Records;
  /** The same records with every prop: only for the app's readers whose results a tool returns (see above). */
  scoped: Records;
  /** Whether the project's contact switch is on: contact props given, as stored (free text is scrubbed either way). */
  contacts: boolean;
}

export interface AssistantViewOptions {
  includeTrashed?: boolean;
  departments?: DepartmentAccess;
  /** The project the reader opened (round 3: its record alone holds the contact switch); the file's first when not given. */
  projectId?: string;
}

/** What the assistant may read of the project's records. */
export function assistantView(records: Records, options: AssistantViewOptions = {}): AssistantView {
  const { includeTrashed = false, departments = NO_DEPARTMENT_FLAGS } = options;
  const projectId = options.projectId ?? rootProjectId(records);
  const contacts = contactDetailsAllowed(records, projectId);
  const hidden: HiddenFiles = { hidden: hiddenFor(departments), fileOf: departments.fileOf ?? ((record) => departmentFileOf(record, records, projectId)) };
  const scoped: Record<string, SbdRecord> = {};
  const given: Record<string, SbdRecord> = {};
  for (const record of Object.values(records)) {
    if (!includeTrashed && record.trashedAt !== null) continue;
    if (hiddenByDepartment(records, record, hidden)) continue;
    if (record.type === 'suggestion' && hiddenSuggestion(records, record, hidden)) continue;
    // A hidden department's notes on frames (D.8) are out of both readings: no reader, nor any review, reads them.
    const visible = withoutHiddenNotesIn(records, record, hidden.hidden);
    scoped[record.id] = visible;
    // A suggestion is read without the switch, its data and its words: it came from a change file anyone could have
    // written, and a suggestion never touches contact details (decision 4). Round 4: of the project records, only the
    // one opened has its client and company opened; round 5: only its own people and locations theirs.
    const opens = contacts && record.type !== 'suggestion' && inOpenedProject(record, projectId);
    const props = givenProps(visible.type, visible.props, opens);
    if (visible.type === 'suggestion' && visible.props.data !== undefined) {
      props.data = suggestionData(suggestionType(records, visible), visible.props.data, frameInTrash(records, visible.props.target_id));
    }
    // Who trashed it is a name the op log keeps, as an author is; given with the time.
    given[record.id] = { ...visible, props };
  }
  return { given, scoped, contacts };
}

/**
 * A suggestion about a hidden department's file or folder: its target is one, or sits under one. A suggestion that only
 * names a department in its data is given (Kevin, Dec 6: files and folders only). A target not in the file (a new
 * folder or link a hidden department's copy sends, or an edit to a file Empty Trash has since erased) can't be walked,
 * so its data's folder decides, and failing that the copy's own scope for a folder or a file (Kevin's item 11, Dec 19):
 * otherwise its author, note and folder ids would be listed while an edit to an existing folder is hidden whole.
 */
function hiddenSuggestion(records: Records, record: SbdRecord, hidden: HiddenFiles): boolean {
  if (hidden.hidden.size === 0) return false;
  const targetId = record.props.target_id;
  const target = typeof targetId === 'string' && Object.hasOwn(records, targetId) ? records[targetId] : undefined;
  if (target !== undefined && hiddenByDepartment(records, target, hidden)) return true;
  const under = folderIdsIn(record.props.data).flatMap((id) => (Object.hasOwn(records, id) && records[id] ? [records[id]] : []));
  if (under.some((folder) => hiddenByDepartment(records, folder, hidden))) return true;
  if (target !== undefined) return false;
  const type = record.props.target_type;
  const scope = record.props.scope;
  if (type !== 'folder' && type !== 'media') return false;
  if (typeof scope !== 'string' || !scope.startsWith('department:')) return false;
  return hidden.hidden.has(scope.slice('department:'.length));
}

/** The folders a suggestion's data puts its record under: `parent_id`, `props.folder_id` and `before.folder_id`. */
function folderIdsIn(data: JsonValue | undefined): string[] {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return [];
  const ids: string[] = [];
  if (typeof data.parent_id === 'string') ids.push(data.parent_id);
  for (const key of ['props', 'before']) {
    const fields = data[key];
    if (typeof fields !== 'object' || fields === null || Array.isArray(fields)) continue;
    if (typeof fields.folder_id === 'string') ids.push(fields.folder_id);
  }
  return ids;
}

// ---- The server's last check -------------------------------------------------------------------------------------

/**
 * The contact-shaped values a project holds, for the server's last check (mcp/src/guard.ts), from every record, trashed
 * or not. Round 3: the check replaces what it finds with `TAKEN_OUT`, as the free-text rule does, and never refuses an
 * answer; it reads only typed text (mcp/src/guard.ts says which strings), never a number. Only values shaped as
 * contacts are kept: every phone-shaped run of a stored phone field ("555-0123 / 555-0199" is two, an "x 45" tail left
 * out) by its last 7 digits, and the phone numbers typed in left-out text (a person's notes, a location's, own fields'
 * values); a stored email; a stored address, whole; a stored coordinate. A contact's name, a client's name and parking
 * text aren't: they would match ordinary words (a crew member who shares a name), and their props stay left out.
 */
export interface ContactGuard {
  /** Each stored phone's last 7 digits. */
  readonly phones: readonly string[];
  /** Emails and whole addresses, each as `guardText` writes it. */
  readonly texts: readonly string[];
  /** The emails among them (round 4: under a name the guard looks for phones and emails only). */
  readonly emails: readonly string[];
  /** Coordinates, as stored. */
  readonly coordinates: readonly number[];
}

/** Text as the guard compares it: no format characters, NFKC, case-folded, whitespace collapsed. */
export function guardText(text: string): string {
  return normalText(text).toLowerCase().replace(/\s+/gu, ' ').trim();
}

/** Every string in a value, however deep. */
function stringsOf(value: JsonValue | undefined, depth = 0): string[] {
  if (depth > 16 || value === undefined || value === null) return [];
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap((inner) => stringsOf(inner, depth + 1));
  if (typeof value === 'object') return Object.values(value).flatMap((inner) => stringsOf(inner, depth + 1));
  return [];
}

/**
 * A stored phone field's digit runs, each as its groups of plain digits: "555-0107 / 555-0199" is two runs, and
 * "555-0107/555-0199" or "555 0107 555 0199" one run of two numbers (round 4).
 */
function digitGroupsIn(text: string): string[][] {
  return [...normalText(text).matchAll(new RegExp(NUMBER, 'gu'))].map((m) => (m[0].match(/\p{Nd}+/gu) ?? []).map(digitsOf));
}

export interface ContactGuardOptions {
  /**
   * The project's contact switch is on (round 3). The guard is then built only from the props the switch leaves out
   * (not in CONTACT_SWITCH_GIVES), less each value an opened prop holds exactly (round 4: the same full digit string,
   * the same number, the same email or address; never by a phone's last 7 digits or a coordinate's 4 places): what the
   * assistant is given anyway isn't looked for. The emails and coordinates typed in that left-out text are collected
   * too, not only its phone numbers, as a second line behind the free-text scrub.
   */
  readonly opened?: boolean;
  /** The project the server opened (round 4): only its record's client and company are opened. The file's first root project's when not given. */
  readonly projectId?: string | null;
}

/**
 * A stored phone field's numbers, each as its full digit string of 7 or more digits: each digit run, and in a run of 14
 * or more digits (two numbers or more, written with nothing between them but a slash or a space) each number too, its
 * groups taken in order until 7 or more digits are gathered (round 4).
 */
function phoneNumbersIn(text: string): string[] {
  const found: string[] = [];
  for (const groups of digitGroupsIn(text)) {
    const digits = groups.join('');
    if (digits.length >= 7) found.push(digits);
    if (digits.length < 14) continue;
    let gathered = '';
    for (const group of groups) {
      gathered += group;
      if (gathered.length < 7) continue;
      found.push(gathered);
      gathered = '';
    }
  }
  return found;
}

export function contactGuard(records: Records, options: ContactGuardOptions = {}): ContactGuard {
  const opened = options.opened === true;
  const projectId = options.projectId === undefined ? rootProjectId(records) : options.projectId;
  // Every phone number found, as its full digit string: the guard keeps each one's last 7 digits.
  const numbers = new Set<string>();
  const texts = new Set<string>();
  const emails = new Set<string>();
  const coordinates = new Set<number>();
  const tail = (digits: string) => {
    if (digits.length >= 7) numbers.add(digits);
  };
  const phone = (value: JsonValue | undefined) => {
    for (const text of stringsOf(value)) for (const digits of phoneNumbersIn(text)) tail(digits);
  };
  const textOf = (value: JsonValue | undefined, email = false) => {
    if (typeof value !== 'string') return;
    const written = guardText(value);
    if (written.length < 5) return;
    texts.add(written);
    if (email) emails.add(written);
  };
  const coordinate = (value: JsonValue | undefined) => {
    if (typeof value === 'number' && Number.isFinite(value)) coordinates.add(value);
  };
  // Left-out text: the phone numbers typed in it, by the free-text rule; with the switch on, its emails and coordinates
  // too, behind the scrub.
  const typed = (value: JsonValue | undefined) => {
    for (const text of stringsOf(value)) {
      for (const run of phonesIn(text)) tail(run);
      if (!opened) continue;
      for (const email of emailsIn(text)) textOf(email, true);
      for (const n of coordinatesIn(text)) coordinate(n);
    }
  };
  // A client's or a company's contact; with the switch on (and only the opened project's), only its keys the switch
  // doesn't give.
  const contactPart = (owner: JsonValue | undefined, open: boolean) => {
    if (typeof owner !== 'object' || owner === null || Array.isArray(owner)) return;
    const shut = open ? Object.fromEntries(Object.entries(owner).filter(([key]) => !(CONTACT_KEYS as readonly string[]).includes(key))) : owner;
    phone(shut.phone);
    textOf(shut.email, true);
    textOf(shut.address);
    typed(shut);
  };
  for (const record of Object.values(records)) {
    if (!isRecordType(record.type)) continue;
    const rule = ASSISTANT_PROPS[record.type];
    // Of the project records, only the one opened has its client and company opened (round 4); of the people and
    // locations, only the opened project's own (round 5).
    const open = opened && inOpenedProject(record, projectId);
    const opens = open ? (CONTACT_SWITCH_GIVES[record.type] ?? {}) : {};
    for (const [key, why] of Object.entries(rule.leftOut)) {
      // Given with the switch on: the assistant reads it anyway.
      if (Object.hasOwn(opens, key)) continue;
      const value = record.props[key];
      if (why === 'contact') {
        if (/phone/.test(key)) phone(value);
        else if (/email/.test(key)) textOf(value, true);
        else if (/address/.test(key)) textOf(value);
        else typed(value);
      } else if (why === 'place' && /latitude|longitude/.test(key)) coordinate(value);
    }
    // A location's notes are given, scrubbed; a number typed there is matched elsewhere too (a frame's action).
    if (record.type === 'location') typed(record.props.notes);
    // The parts of a project's props that are contact: the client's and the company's.
    if (record.type === 'project') {
      contactPart(record.props.client, open);
      contactPart(record.props.company, open);
    }
  }
  const tails = (list: Iterable<string>) => [...new Set([...list].map((digits) => digits.slice(-7)))];
  if (!opened) return { phones: tails(numbers), texts: [...texts], emails: [...emails], coordinates: [...coordinates] };
  // Less every value an opened prop holds exactly (a person's note repeating the location's phone as stored): given
  // anyway. Round 4: never by a phone's last 7 digits or a coordinate's 4 places, which let a different number through.
  const given = openedValues(records, projectId);
  return {
    phones: tails([...numbers].filter((digits) => !given.phones.has(digits))),
    texts: [...texts].filter((text) => !given.texts.has(text)),
    emails: [...emails].filter((text) => !given.texts.has(text)),
    coordinates: [...coordinates].filter((n) => !given.coordinates.has(n)),
  };
}

/** The emails typed in a text, by the free-text rule. */
function emailsIn(text: string): string[] {
  const plain = normalText(text);
  return EMAILS.flatMap((pattern) => [...plain.matchAll(new RegExp(pattern.source, pattern.flags))].map((m) => m[0]));
}

/** The coordinates typed in a text (four or more places), as numbers. */
function coordinatesIn(text: string): number[] {
  return [...normalText(text).matchAll(new RegExp(TYPED_COORDINATE.source, TYPED_COORDINATE.flags))].map((m) => normalNumber(m[0].replace(/^[-+−]/u, '')));
}

/**
 * Whether a record's contact props are the opened project's: its own record (round 4), and the people and locations
 * directly under it, the only ones the tools list (round 5). Other types have none the switch opens.
 */
function inOpenedProject(record: SbdRecord, projectId: string | null): boolean {
  if (record.type === 'project') return record.id === projectId;
  if (record.type === 'person' || record.type === 'location') return projectId !== null && record.parentId === projectId;
  return true;
}

/**
 * Every contact value the switch gives (CONTACT_SWITCH_GIVES), exactly (round 4): phones as their full digit strings
 * (each number of a field, and each phone the free-text rule finds in it), texts and the emails in them as `guardText`
 * writes them, coordinates as stored, and each value as stored (`strings`). Only the opened project's own records
 * (round 5), and only what the tools give (round 5): a string, or a finite number for a coordinate; an array or an
 * object a hand-edited file put there counts for nothing, nor does a client's or company's key holding one.
 */
function openedValues(
  records: Records,
  projectId: string | null,
): { phones: ReadonlySet<string>; texts: ReadonlySet<string>; coordinates: ReadonlySet<number>; strings: ReadonlySet<string> } {
  const phones = new Set<string>();
  const texts = new Set<string>();
  const coordinates = new Set<number>();
  const strings = new Set<string>();
  const add = (text: string) => {
    strings.add(text);
    for (const digits of phoneNumbersIn(text)) phones.add(digits);
    for (const run of phonesIn(text)) if (run.length >= 7) phones.add(run);
    texts.add(guardText(text));
    for (const email of emailsIn(text)) texts.add(guardText(email));
  };
  for (const record of Object.values(records)) {
    if (!isRecordType(record.type)) continue;
    if (!inOpenedProject(record, projectId)) continue;
    const opens = CONTACT_SWITCH_GIVES[record.type];
    if (!opens) continue;
    for (const [key, rule] of Object.entries(opens)) {
      const stored = record.props[key];
      if (typeof rule === 'object' && 'keys' in rule) {
        if (typeof stored !== 'object' || stored === null || Array.isArray(stored)) continue;
        for (const inner of rule.keys) {
          const value = Object.hasOwn(stored, inner) ? stored[inner] : undefined;
          if (typeof value === 'string') add(value);
        }
      } else if (typeof stored === 'string') add(stored);
      else if (/latitude|longitude/.test(key) && typeof stored === 'number' && Number.isFinite(stored)) coordinates.add(stored);
    }
  }
  return { phones, texts, coordinates, strings };
}

/**
 * The values the switch gives, each exactly as stored (round 5): the server's last check lets a string under a key where
 * a tool puts them (mcp/src/guard.ts) through unchecked when it is one of these, as the tool gave it. Only with the
 * opened project's switch on; empty otherwise.
 */
export function openedContactValues(records: Records, projectId: string | null = rootProjectId(records)): ReadonlySet<string> {
  return contactDetailsAllowed(records, projectId) ? openedValues(records, projectId).strings : new Set();
}

/** A digit group run in text as the guard reads it: digits joined by spaces, dashes, dots, slashes, brackets or a plus. */
const DIGIT_RUN = /[+(]?\p{Nd}+(?:[\s\p{Pd}./()+−·]+\p{Nd}+)*\)?/gu;
/** Canonical UUIDs and ISO dates and date-times: blanked before a phone is looked for, so their digits never match. */
const ID_OR_ISO_DATE = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\p{Nd}{4}-\p{Nd}{2}-\p{Nd}{2}(?:T\p{Nd}{2}:\p{Nd}{2}(?::\p{Nd}{2}(?:\.\p{Nd}+)?)?(?:Z|[+-]\p{Nd}{2}:?\p{Nd}{2})?)?)/iu;
/** A coordinate as typed: four or more places. */
const TYPED_COORDINATE = /(?<![\p{N}.])[-+−]?(\p{Nd}{1,3})\.(\p{Nd}{4,})(?!\p{N})/gu;

interface GuardPatterns {
  phones: ReadonlySet<string>;
  /** Stored addresses, as whole-word patterns. */
  addresses: readonly RegExp[];
  /** Stored emails, as whole-word patterns. */
  emails: readonly RegExp[];
  /** Each stored coordinate at 4 places, cut and rounded, in ten-thousandths. */
  coordinates: ReadonlySet<number>;
}

const patterns = new WeakMap<ContactGuard, GuardPatterns>();

/**
 * A stored value as a pattern: case-folded, any run of spaces for a space, and only as a whole word (round 4: a stored
 * "1 Main St" isn't inside "21 Main Street").
 */
const asPattern = (value: string) =>
  new RegExp(
    String.raw`(?<![\p{L}\p{N}])` +
      value
        .split(' ')
        .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
        .join(String.raw`\s+`) +
      String.raw`(?![\p{L}\p{N}])`,
    'giu',
  );

function patternsOf(guard: ContactGuard): GuardPatterns {
  const known = patterns.get(guard);
  if (known) return known;
  const emails = new Set(guard.emails);
  const made: GuardPatterns = {
    phones: new Set(guard.phones),
    addresses: guard.texts.filter((text) => !emails.has(text)).map(asPattern),
    emails: [...emails].map(asPattern),
    coordinates: new Set(guard.coordinates.flatMap((n) => [Math.trunc(Math.abs(n) * 10000), Math.round(Math.abs(n) * 10000)])),
  };
  patterns.set(guard, made);
  return made;
}

/** Whether a digit run holds a stored phone's last 7 digits. */
function holdsPhone(phones: ReadonlySet<string>, run: string): boolean {
  const digits = digitsOf(run);
  for (let at = 0; at + 7 <= digits.length; at += 1) if (phones.has(digits.slice(at, at + 7))) return true;
  return false;
}

export interface StoredContactsOptions {
  /**
   * A name the view gives (a person's, a location's, a label): only stored phones and emails are looked for in it, never
   * addresses or coordinates, so a place named as its address begins, or as its street, stays (round 4).
   */
  name?: boolean;
}

/**
 * A typed text with every stored contact value the guard holds replaced with `TAKEN_OUT`: an email or a whole address
 * however it is written (case, spaces, full-width), as a whole word; a coordinate of 4 or more places that is a stored
 * one to 4 places; and a digit run holding a stored phone's last 7 digits (ids and ISO dates blanked first). A text
 * with none comes back exactly as stored.
 */
export function withoutStoredContacts(guard: ContactGuard, text: string, options: StoredContactsOptions = {}): string {
  const all = patternsOf(guard);
  const phones = all.phones;
  const texts = options.name === true ? all.emails : [...all.emails, ...all.addresses];
  const coordinates = options.name === true ? new Set<number>() : all.coordinates;
  if (phones.size === 0 && texts.length === 0 && coordinates.size === 0) return text;
  let replaced = 0;
  const out = () => {
    replaced += 1;
    return TAKEN_OUT;
  };
  let written = normalText(text);
  for (const pattern of texts) written = written.replace(pattern, out);
  if (coordinates.size > 0) {
    written = written.replace(TYPED_COORDINATE, (match: string, whole: string, places: string) => {
      const cut = Number(digitsOf(whole) + digitsOf(places).slice(0, 4));
      const rounded = Math.round(Number(`${digitsOf(whole)}.${digitsOf(places)}`) * 10000);
      return coordinates.has(cut) || coordinates.has(rounded) ? out() : match;
    });
  }
  if (phones.size > 0) {
    // Split on ids and ISO dates (the split keeps them, at odd places) and look for phones between them only.
    written = written
      .split(ID_OR_ISO_DATE)
      .map((part, index) => (index % 2 === 1 ? part : part.replace(DIGIT_RUN, (run) => (holdsPhone(phones, run) ? out() : run))))
      .join('');
  }
  return replaced === 0 ? text : written;
}
