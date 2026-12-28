import { callSheet, dayCallsheet, sheetFrames } from './callsheet';
import { COMPANY_LOGO_ROLE, projectCompany } from './company';
import { dayLocations, personContacts } from './departmentCopy';
import { frameLens, gearKind, projectBodies } from './cameraGear';
import { frameLocationId } from './location';
import { blockingPlansOf, itemsOfPlan, sceneRoomId, setupPlanOf, shownItems } from './plan';
import { markOwner } from './planBlocking';
import { sceneCharacters } from './person';
import { cameraBody, cameraFrames, projectOf } from './planCamera';
import { lightWatts } from './planLight';
import type { JsonValue, Props, RecordType, SbdRecord } from './record';
import { childrenOf } from './recordIndex';
import { frameSetupId, sceneSetups } from './setup';
import { frameDayId, projectShootDays, type ShootDay } from './shootDay';

// Export as a web page (Kevin, Dec 12): one self-contained .html file a person can send to people outside the
// production. A project can come from someone else, so this is a trust boundary, built the way a department's copy is
// (departmentCopy.ts): from a list of what goes, never by removing. One table (WEB_PAGE_PROPS) classifies every prop of
// every record type and names the sections that print it or read it to work out something they print; webPageRecords
// builds new records from it, and every section of the page is written from those records alone, by the app's own
// readers, so a reader can't reach a thing that was left out. What goes by name goes as the app's own readers take it;
// anything in the Trash itself, a prop the table doesn't name (a later version's, an import's), a type it doesn't know
// and anything no reader of a chosen section comes to are left out: failing closed. Never in the page: meta rows
// (`copy_key`, `copies`), History, the Trash, the kept script, lookups, suggestions, read and Seen marks, originals'
// paths, the assistant's switches; none of those is a record prop this table could pass on.

type Records = Readonly<Record<string, SbdRecord>>;

/** The page's sections, in the order the page prints them. */
export const WEB_SECTIONS = ['schedule', 'callSheets', 'storyboard', 'plans'] as const;
export type WebSection = (typeof WEB_SECTIONS)[number];

/** How a prop goes in the page. */
export type WebHow =
  /** As stored (or rebuilt by its own reader's rule, CLEANED below), for the sections `for` names. */
  | 'goes'
  /** A person's phone or email: only by the call sheet's print rule over the page's days, never with the switch. */
  | 'contact_print'
  /** A location's contact name or phone: only for the page's days' locations, never with the switch. */
  | 'contact_location'
  /** Dialogue or action: not with "Leave out dialogue and action". */
  | 'script_text'
  /** The project's company: its name and logo only, rebuilt. */
  | 'company'
  /** Never in the page. */
  | 'left_out';

export interface WebProp {
  readonly how: WebHow;
  /** The sections that print the prop or read it to work out what they print; empty when left out. */
  readonly for: readonly WebSection[];
}

const S = 'schedule' as const;
const C = 'callSheets' as const;
const B = 'storyboard' as const;
const P = 'plans' as const;
const ALL: readonly WebSection[] = WEB_SECTIONS;

const goes = (...sections: WebSection[]): WebProp => ({ how: 'goes', for: sections });
const out: WebProp = { how: 'left_out', for: [] };
/** Every prop listed, left out. */
const leftOut = (props: readonly string[]): Readonly<Record<string, WebProp>> => Object.fromEntries(props.map((p) => [p, out]));

/**
 * Every prop of every record type (the same props as the assistant's table, assistantView.ts, which is held to the code).
 * What each section reads: the schedule (projectShootDays, dayFrames, dayTotals, locationsOfFrames), the call sheets
 * (callSheet, the PDF's blocks), the storyboard (board, the storyboard PDF, renderFrame) and the plans (planPages and
 * what it calls: the legend, cameras and their bodies and lenses, lights, blocking, the sun, underlays).
 */
export const WEB_PAGE_PROPS: Readonly<Record<RecordType, Readonly<Record<string, WebProp>>>> = {
  project: {
    // Read for the typed-contacts list: the page's header prints the run's title (the window's: this, when it isn't
    // blank, else the file's name), so the list and the file agree.
    title: goes(...ALL),
    // Its name and logo in the header, rebuilt (webCompany).
    company: { how: 'company', for: ALL },
    // The page's colours (style.ts reads its tokens alone; webTheme rebuilds it).
    theme: goes(...ALL),
    watermark: goes(B, P),
    // The frames' shape, and a camera's field of view on a plan.
    aspect_ratio: goes(B, P),
    // A day's hours in the schedule's totals.
    setup_minutes: goes(S),
    // The page never prints it: the run's title is the file's name when the project has no title. HMU's least time is
    // read only by the call sheet's checks, which the page doesn't print.
    ...leftOut(['name', 'hmu_minutes', 'notes', 'state', 'stage', 'logline', 'format', 'runtime', 'deliverables', 'shot_letters_allow_io', 'currency', 'look']),
    ...leftOut(['client', 'assistant_contact_details']),
  },
  scene: {
    number: goes(...ALL),
    name: goes(...ALL),
    // A scene from before 1.6 kept its name here (sceneFields).
    heading: goes(...ALL),
    int_ext: goes(...ALL),
    day_night: goes(...ALL),
    // Where its frames are shot (frameLocationId): the schedule's and the sheet's locations, a plan's sun.
    location_id: goes(S, C, P),
    page_eighths: goes(C, B),
    // Its characters on the sheet, and on a plan: a mark is a character's only while that character is one of the
    // scene's (markOwner). Rebuilt as the ids sceneCharacters finds, whichever list the scene holds (webPageRecords).
    character_ids: goes(C, P),
    room_id: goes(P),
    // The older list of names goes as the ids it finds: matched by name again on the page, where fewer characters are,
    // "Ben" could find the other of two characters of that name.
    ...leftOut(['characters', 'numbers_locked', 'breakdown_props', 'breakdown_wardrobe', 'breakdown_vehicles', 'breakdown_stunts', 'breakdown_vfx']),
    ...leftOut(['department_approvals', 'palette']),
  },
  shot: {
    number: goes(B, P),
    size: goes(B, P),
    lens_mm: goes(B, P),
    // A camera's cone reads the frame's lens; the storyboard prints the focal length alone.
    lens_id: goes(P),
    t_stop: goes(B),
    // Need to shoot or not: the schedule's totals, the sheet's frames, a day's plans.
    status: goes(...ALL),
    action: { how: 'script_text', for: [B] },
    dialogue: { how: 'script_text', for: [B] },
    media_id: goes(B),
    crop: goes(B),
    picture_ai: goes(B),
    // "This day only" is that day in every section: the storyboard of one day is its frames.
    shoot_day_id: goes(...ALL),
    // Setups shared count once in a day's totals; a plan's frames.
    setup_id: goes(S, P),
    location_id: goes(S, C, P),
    // A plan's camera reads its height from its frame (planCamera.ts).
    height: goes(P),
    // The storyboard PDF prints none of them: a card's title, how the camera is held and moves, its tags and ticks.
    ...leftOut(['title', 'support', 'move', 'departments', 'department_status', 'gear_ids', 'custom', 'clip']),
  },
  // A setup's name on a plan; the schedule reads only that the setup is there (frameSetupId) to count shared setups once.
  setup: { name: goes(P) },
  // A note card on the board: left out whole.
  note: leftOut(['text']),
  character: { name: goes(C, P), cast_id: goes(C) },
  stroke: { tool: goes(B), points: goes(B), width: goes(B), pressures: goes(B) },
  // Only a picture a frame or an underlay on the page draws, or the company's logo (webPageRecords' walk). The `for` here is
  // the widest any of them needs (the logo is in the header of every page).
  media: {
    kind: goes(...ALL),
    file: goes(...ALL),
    width: goes(...ALL),
    height: goes(...ALL),
    // The company's logo is told apart by it (companyLogo).
    role: goes(...ALL),
    ...leftOut(['mime', 'color_space', 'source_name', 'source_path', 'source_size', 'byte_size', 'url', 'title', 'duration_frames', 'fps']),
    ...leftOut(['start_timecode', 'sar', 'rotation', 'codec', 'has_audio', 'hdr', 'bit_depth', 'poster', 'lut', 'from_video', 'taken_at']),
    ...leftOut(['taken_offset', 'gps_latitude', 'gps_longitude', 'issue_version', 'issued_at', 'issued_by', 'issued_zone', 'fingerprint']),
    ...leftOut(['fingerprint_version', 'format', 'imported_at', 'folder_id', 'sharing', 'sharing_departments']),
  },
  location: {
    // The schedule's and the sheet's places; a plan reads a location's place for its sun, never its name.
    name: goes(S, C),
    status: goes(C),
    address: goes(C),
    parking: goes(C),
    power: goes(C),
    // Its place (mapPlace needs the map's name of it): the sheet's coordinates, map, sun and weather; a plan's sun.
    latitude: goes(C, P),
    longitude: goes(C, P),
    map_name: goes(C, P),
    time_zone: goes(C, P),
    country_code: goes(C),
    // The safety box: every call sheet prints it for everyone.
    hospital_name: goes(C),
    hospital_address: goes(C),
    hospital_phone: goes(C),
    hospital_emergency: goes(C),
    hospital_source: goes(C),
    hospital_latitude: goes(C),
    hospital_longitude: goes(C),
    contact_name: { how: 'contact_location', for: [C] },
    contact_phone: { how: 'contact_location', for: [C] },
    // No call sheet prints them; the light reference photo is drawn from its place and time, which never go.
    ...leftOut(['contact_email', 'notes', 'custom', 'map_moved', 'light_photo_id']),
  },
  person: {
    name: goes(C),
    role: goes(C),
    departments: goes(C),
    title: goes(C),
    // The print rule itself (contactOnSheet).
    contact_on_sheet: goes(C),
    phone: { how: 'contact_print', for: [C] },
    email: { how: 'contact_print', for: [C] },
    ...leftOut(['notes', 'custom', 'full_view', 'assistant_all_departments']),
  },
  department: leftOut(['name', 'department', 'assistant_may_read']),
  // Only what the plans draw or list: a camera's body and lens, a light's gear.
  gear_item: {
    // Only a camera body's (NAMED_GEAR below): the legend and the frames' list name the body; a lens's and a light's
    // name is printed nowhere.
    name: goes(P),
    kind: goes(P),
    sensor_width_mm: goes(P),
    sensor_height_mm: goes(P),
    sensor_mode: goes(P),
    camera_letter: goes(P),
    // A phone's focal lengths are full-frame equivalents: said in the gear tile, never on a plan.
    focal_equivalent: out,
    focal_min_mm: goes(P),
    focal_max_mm: goes(P),
    squeeze: goes(P),
    watts: goes(P),
    ...leftOut(['department', 'quantity', 'source', 'owner', 'day_rate', 'notes']),
  },
  shoot_day: {
    // Every live day's date numbers the days ("Day 2"), and the header names the one day in every section; a day not on
    // the page keeps its date alone (DAY_ONLY).
    date: goes(...ALL),
    call_time: goes(S, C),
    wrap_time: goes(S, C),
    people_ids: goes(C),
    // Nothing on who confirmed; the day's own notes and gear list print nowhere on the page.
    ...leftOut(['notes', 'crew', 'gear_ids']),
  },
  // Only the sheet the app reads for each of the page's days (dayCallsheet).
  callsheet: { department_calls: goes(C), person_times: goes(C), notes: goes(C), safety_notes: goes(C) },
  // A plan's own name, place and ceiling print nowhere: the page's plans are titled by scene and setup, the sun by the
  // frames' location.
  plan: { kind: goes(P), ...leftOut(['name', 'location_id', 'ceiling_height_m']) },
  plan_item: {
    ...Object.fromEntries(
      [
        'kind',
        'x',
        'y',
        'width',
        'height',
        'rotation',
        // Only for the kinds that print one (NAMED_ITEMS below).
        'name',
        'height_m',
        'icon',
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
        'character_id',
        'camera_id',
        'order',
        'media_id',
        // A sun path's own place, drawn on the plan where the setup gives none.
        'own_latitude',
        'own_longitude',
      ].map((p) => [p, goes(P)]),
    ),
    // The sun at the light reference photo's time needs the photo's time and place, which never go; copied_from is History's.
    // A path's points and a measure's ends are drawn from its box; whether an item is locked and an underlay's scale are
    // the editor's, never printed.
    ...leftOut(['at_photo', 'copied_from', 'points', 'from', 'to', 'locked', 'scaled', 'scale_m']),
  },
  board: leftOut(['name', 'kind', 'department', 'page_format', 'page_orientation', 'scene_ids', 'location_ids', 'character_ids', 'background']),
  board_item: leftOut([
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
    'credit',
    'poster',
    'name',
    'format',
    'background',
  ]),
  design: {},
  comment: {},
  suggestion: leftOut([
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
    'copy_id',
    'copy_group',
    'withdrawn_at',
    'copy_update',
  ]),
  availability: leftOut(['from', 'to', 'state', 'note']),
  settings_preset: leftOut(['name', 'settings']),
  folder: leftOut(['name', 'department', 'sharing', 'sharing_departments']),
};

/** Every prop no section needs, as `type.prop`. */
export const WEB_LEFT_OUT: readonly string[] = Object.entries(WEB_PAGE_PROPS).flatMap(([type, props]) =>
  Object.entries(props)
    .filter(([, rule]) => rule.how === 'left_out')
    .map(([prop]) => `${type}.${prop}`),
);

/** What the person exporting picks in the Export window. */
export interface WebPageChoice {
  readonly sections: ReadonlySet<WebSection>;
  /** "This day only"; null for every day. */
  readonly dayId: string | null;
  /** "Leave out every phone and email". */
  readonly leaveOutContacts: boolean;
  /** "Leave out dialogue and action". */
  readonly leaveOutText: boolean;
}

/** The days the page is for, in their order: the project's live days, or the one day chosen (none when it isn't one). */
export function webPageDays(records: Records, projectId: string, choice: WebPageChoice): ShootDay[] {
  const days = projectShootDays(records, projectId);
  return choice.dayId === null ? days : days.filter((day) => day.record.id === choice.dayId);
}

// -- Values rebuilt by their reader's rule ------------------------------------------------------------------------------

const isObject = (value: JsonValue | undefined): value is { [key: string]: JsonValue } => typeof value === 'object' && value !== null && !Array.isArray(value);
const HEX = /^#[0-9a-f]{6}$/i;
const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;

/** A JSON object with no prototype, so a key such as `__proto__` is only ever a key. */
function bare(): { [key: string]: JsonValue } {
  return Object.create(null) as { [key: string]: JsonValue };
}

function put<T>(target: { [key: string]: T }, key: string, value: T): void {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}

/** The company as the header reads it (projectCompany, companyLogo): its name and its logo's id, nothing else. */
function webCompany(value: JsonValue): JsonValue | undefined {
  const own = projectCompany({ company: value });
  if (!own) return undefined;
  const company = bare();
  // projectCompany reads a company only with a profile: the profile's id on this computer never goes.
  put(company, 'profile_id', '');
  put(company, 'name', own.name);
  if (own.logoId !== null) put(company, 'logo_id', own.logoId);
  return company;
}

/** The theme as readProjectTheme reads it: its mode, whether it is the kit's, and its hex tokens; never its image. */
function webTheme(value: JsonValue): JsonValue | undefined {
  if (!isObject(value)) return undefined;
  const theme = bare();
  if (value.mode === 'light' || value.mode === 'dark') put(theme, 'mode', value.mode);
  if (value.source === 'default' || value.source === 'image' || value.source === 'manual') put(theme, 'source', value.source);
  if (isObject(value.tokens)) {
    const tokens = bare();
    for (const mode of ['light', 'dark'] as const) {
      const stored = value.tokens[mode];
      if (!isObject(stored)) continue;
      const kept = bare();
      for (const [name, colour] of Object.entries(stored)) if (/^[a-z_]{1,32}$/.test(name) && typeof colour === 'string' && HEX.test(colour)) put(kept, name, colour);
      put(tokens, mode, kept);
    }
    put(theme, 'tokens', tokens);
  }
  return theme;
}

/** The watermark by its own keys (readWatermark): its words, where, how strong and on what. */
function webWatermark(value: JsonValue): JsonValue | undefined {
  if (!isObject(value)) return undefined;
  const mark = bare();
  if (typeof value.text === 'string') put(mark, 'text', value.text);
  if (typeof value.position === 'string') put(mark, 'position', value.position);
  if (typeof value.opacity === 'number') put(mark, 'opacity', value.opacity);
  if (Array.isArray(value.applies_to)) put(mark, 'applies_to', value.applies_to.filter((use) => typeof use === 'string'));
  return mark;
}

/**
 * Whether the watermark is one the PDFs carry, as watermarkFor(…, 'pdf') reads it (features/export/watermark.ts): words
 * that aren't blank, and `pdf` among what it applies to (a list that isn't one reads as the default, which holds it).
 */
function watermarkOnPdf(value: JsonValue): boolean {
  if (!isObject(value) || typeof value.text !== 'string' || value.text.trim() === '') return false;
  return !Array.isArray(value.applies_to) || value.applies_to.includes('pdf');
}

/** Department calls as departmentCalls reads them: a clock time by department. */
function webDepartmentCalls(value: JsonValue): JsonValue | undefined {
  if (!isObject(value)) return undefined;
  const calls = bare();
  for (const [department, time] of Object.entries(value)) if (typeof time === 'string' && CLOCK.test(time)) put(calls, department, time);
  return calls;
}

/** A person's times as personTimesOf reads them: call, HMU ready and on set, clock times only. */
function webPersonTimes(value: JsonValue): JsonValue | undefined {
  if (!isObject(value)) return undefined;
  const times = bare();
  for (const [person, entry] of Object.entries(value)) {
    if (!isObject(entry)) continue;
    const kept = bare();
    for (const key of ['call', 'hmu_ready', 'on_set'] as const) {
      const time = entry[key];
      if (typeof time === 'string' && CLOCK.test(time)) put(kept, key, time);
    }
    put(times, person, kept);
  }
  return times;
}

/**
 * Who is on a day, as dayPeopleIds reads it: the list when every entry is text; else nothing, which reads as nobody
 * having chosen (everyone), as the app reads a list holding anything else. Dropping the odd entries instead would list
 * fewer people on the page than the sheet does.
 */
function webPeopleIds(value: JsonValue): JsonValue | undefined {
  return Array.isArray(value) && value.every((id) => typeof id === 'string') ? value : undefined;
}

/** Props whose value is rebuilt by its reader's rule rather than copied, by `type.prop`. */
const CLEANED: Readonly<Record<string, (value: JsonValue) => JsonValue | undefined>> = {
  'project.theme': webTheme,
  'project.watermark': webWatermark,
  'callsheet.department_calls': webDepartmentCalls,
  'callsheet.person_times': webPersonTimes,
  'shoot_day.people_ids': webPeopleIds,
};

/** What a day not on the page keeps: its date, which numbers the page's days. */
const DAY_ONLY: ReadonlySet<string> = new Set(['date']);

// -- The records ----------------------------------------------------------------------------------------------------------

/**
 * The kinds of plan item whose name prints, measured on the plan and its legend: an icon's, a camera's, a light's, a
 * flag's and diffusion's in the legend and beside it; a mark's beside it, even when the mark is a character's; north's
 * and a measure's on the plan, though the legend lists neither. A wall's, a door's, a window's, a sun path's and an
 * underlay's name is printed nowhere.
 */
const NAMED_ITEMS: ReadonlySet<string> = new Set(['icon', 'camera', 'light', 'flag', 'diffusion', 'mark', 'north', 'measure']);

const text = (value: JsonValue | undefined): string => (typeof value === 'string' ? value : '');

/**
 * New records for the page: each record goes for the sections that print it, and carries only what those sections read.
 *
 * What goes is found by one walk down from the project, each kind only where the app's own readers look for it (live
 * children by `childrenOf`, a day's one sheet by `dayCallsheet`, a frame's day, setup and location by their one readers):
 * the project and its logo, every live day, each page day's call sheet with what its sheet prints, then each live scene
 * with its frames, for the schedule, the call sheets, the storyboard and the plans in turn. A record another one names (a
 * location, a room, a character, a person, a lens or body, a picture) goes when the app's own reader of that link would
 * take it, and those readers ask only that it is of the right type (and kind) and not itself in the Trash, wherever it
 * sits: what it sits under is never asked. Gear goes by what is read of it, never by the link alone. It then stands in the
 * map with its own parent, which no reader asks for (a room aside, below). The walk never asks whether something else
 * goes, so the order the records happen to be in changes nothing, and a file whose records name one another in a circle
 * can't make it loop.
 *
 * The records are then built in one pass: a record the walk didn't reach doesn't go; one it did holds the props whose
 * rule names one of its own sections, by that rule's `how`. Each is a new object: its id, type, parent, sort key and
 * creation time (days of one date are ordered by it), the Trash fields empty, nothing else of what was stored. What goes
 * by name goes as the app's own readers take it; anything in the Trash itself, a prop the table doesn't name, a type it
 * doesn't know and anything no reader of a chosen section comes to are left out: failing closed.
 */
export function webPageRecords(records: Records, projectId: string, choice: WebPageChoice): Readonly<Record<string, SbdRecord>> {
  const sections = choice.sections;
  const result: Record<string, SbdRecord> = {};
  const project = Object.hasOwn(records, projectId) ? records[projectId] : undefined;
  if (project?.type !== 'project' || project.parentId !== null || project.trashedAt !== null || project.id !== projectId) return result;

  const days = webPageDays(records, projectId, choice);
  const dayIds = new Set(days.map((day) => day.record.id));
  const chosen = WEB_SECTIONS.filter((s) => sections.has(s));

  const byId = (id: JsonValue | undefined): SbdRecord | undefined => (typeof id === 'string' && Object.hasOwn(records, id) ? records[id] : undefined);
  const liveChildren = (parentId: string, type: RecordType): SbdRecord[] => childrenOf(records, parentId, type).filter((r) => r.trashedAt === null);

  // What goes, and for which sections: a record with no section is there only to be found (a reader asks that it is).
  const uses = new Map<string, Set<WebSection>>();
  // Rooms filed elsewhere, each standing under the project on the page. A camera finds its project by climbing its parents
  // (projectOf), for its default body and the frame's shape; what the room was filed under isn't on the page, so without
  // this the camera would find no project there.
  const roomsUnderProject = new Set<string>();
  const use = (record: SbdRecord, ...wanted: WebSection[]): void => {
    let by = uses.get(record.id);
    if (!by) {
      by = new Set();
      uses.set(record.id, by);
    }
    for (const section of wanted) if (sections.has(section)) by.add(section);
  };
  /** A record another names, as the app's readers take it: of that type and not itself in the Trash, wherever it sits. */
  const useNamed = (id: JsonValue | undefined, type: RecordType, ...wanted: WebSection[]): SbdRecord | undefined => {
    const record = byId(id);
    if (record?.type !== type || record.trashedAt !== null) return undefined;
    use(record, ...wanted);
    return record;
  };
  /** Of a kind too, as a picture's or a lens's reader asks. */
  const useNamedKind = (id: JsonValue | undefined, type: RecordType, kind: string, ...wanted: WebSection[]): void => {
    if (byId(id)?.props.kind === kind) useNamed(id, type, ...wanted);
  };
  /** A picture another names: an image not in the Trash. */
  const usePicture = (id: JsonValue | undefined, ...wanted: WebSection[]): void => {
    useNamedKind(id, 'media', 'image', ...wanted);
  };

  // 1. The project, and its company's logo (an image under the project, named by the company, with the logo's role).
  use(project, ...chosen);
  const logo = byId(projectCompany(project.props)?.logoId);
  if (logo?.type === 'media' && logo.parentId === projectId && logo.props.kind === 'image' && logo.props.role === COMPANY_LOGO_ROLE) useNamed(logo.id, 'media', ...chosen);

  // 2. Every live day: its date numbers the page's days (one not on the page keeps its date alone, DAY_ONLY).
  for (const day of projectShootDays(records, projectId)) use(day.record, ...chosen);

  // 3. The call sheets: each page day's sheet record, and what its sheet prints: its scenes, their characters, the people
  // (those on the day and whoever plays a character in its scenes), its locations. Of the people, those whose phone and
  // email a sheet prints (its own cast or crew entry carries the contact): a cast member on the day with none of their
  // scenes in it is on no sheet, so their contact never goes, though personContacts (shared with the department's copy)
  // holds everyone on the day whose contact may print.
  const sheets = sections.has(C);
  const contacts = sheets ? personContacts(records, projectId, dayIds, choice.leaveOutContacts) : new Set<string>();
  const locationContacts = sheets ? dayLocations(records, projectId, dayIds, choice.leaveOutContacts) : new Set<string>();
  const printedContacts = new Set<string>();
  if (sheets) {
    for (const day of days) {
      const record = dayCallsheet(records, day.record.id);
      if (record) use(record, C);
      const sheet = callSheet(records, projectId, day.record.id);
      if (!sheet) continue;
      for (const person of sheet.people) useNamed(person.record.id, 'person', C);
      for (const scene of sheet.scenes) {
        use(scene.record, C);
        for (const character of scene.characters) {
          useNamed(character.record.id, 'character', C);
          if (character.cast) useNamed(character.cast.record.id, 'person', C);
        }
      }
      for (const location of sheet.locations) useNamed(location.record.id, 'location', C);
      for (const entry of sheet.cast) if (entry.contact) printedContacts.add(entry.person.record.id);
      for (const group of sheet.crew) for (const person of group.people) if (person.contact) printedContacts.add(person.record.id);
    }
  }

  // 4. Each live scene of the project, with its live frames. "This day only" holds that day's frames alone, in every
  // section: `onDays` are the frames on one of the page's days, `inPage` the frames the storyboard and the plans show.
  const daySheet = choice.dayId === null ? null : new Set(sheetFrames(records, projectId, choice.dayId).map(({ shot }) => shot.id));
  for (const scene of liveChildren(projectId, 'scene')) {
    const frames = liveChildren(scene.id, 'shot');
    const onDays = frames.filter((shot) => dayIds.has(frameDayId(records, shot) ?? ''));
    const inPage = choice.dayId === null ? frames : onDays;

    // The schedule: the scene, its frames on the page's days and where each is shot; each one's setup only to be found
    // (the totals count a setup shared by frames once).
    if (sections.has(S) && onDays.length > 0) {
      use(scene, S);
      for (const shot of onDays) {
        use(shot, S);
        useNamed(frameLocationId(records, shot), 'location', S);
        const setup = byId(frameSetupId(records, shot));
        if (setup) use(setup);
      }
    }

    // The call sheets: the frames on the page's days. The scene only to be found: a sheet's scenes came with its sheet,
    // and "nothing left to shoot" reads a day's frames already shot, which are found through their scene.
    if (sections.has(C) && onDays.length > 0) {
      use(scene);
      for (const shot of onDays) use(shot, C);
    }

    // The storyboard: every scene with every day (a scene with no frame prints under its heading alone), else a scene
    // with one of the day's frames; the frames, their sketches and pictures.
    if (sections.has(B) && (choice.dayId === null || inPage.length > 0)) {
      use(scene, B);
      for (const shot of inPage) {
        use(shot, B);
        for (const stroke of liveChildren(shot.id, 'stroke')) use(stroke, B);
        usePicture(shot.props.media_id, B);
      }
    }

    // The plans: the setups that print, by viewHasPage's rule (or, with one day, dayPlanViews': a setup with one of the
    // day's frames still to shoot), then what they show.
    if (sections.has(P)) {
      const roomId = sceneRoomId(records, scene);
      const room = roomId === null ? null : (byId(roomId) ?? null);
      if (room && projectOf(records, room) === projectId) roomsUnderProject.add(room.id);
      const hasRoom = room !== null;
      const setups = sceneSetups(records, scene.id);
      const setupOf = new Map(frames.map((shot) => [shot.id, frameSetupId(records, shot)]));
      const prints = (setupId: string): boolean => {
        if (daySheet !== null) return frames.some((shot) => daySheet.has(shot.id) && setupOf.get(shot.id) === setupId);
        return hasRoom || shownItems(records, scene.id, setupId).length > 0 || frames.some((shot) => setupOf.get(shot.id) === setupId);
      };
      const printing = new Set(setups.filter((setup) => prints(setup.record.id)).map((setup) => setup.record.id));
      const bare = setups.length === 0 && choice.dayId === null && (hasRoom || shownItems(records, scene.id, null).length > 0);
      if (printing.size > 0 || bare) {
        use(scene, P);
        // Every live setup: one that doesn't print only to be found, since its place in the order numbers the others.
        for (const setup of setups) {
          if (printing.has(setup.record.id)) use(setup.record, P);
          else use(setup.record);
        }
        const onPlans = new Set<string>();
        for (const shot of inPage) {
          const setupId = setupOf.get(shot.id);
          if (setupId === null || setupId === undefined || !printing.has(setupId)) continue;
          onPlans.add(shot.id);
          use(shot, P);
          useNamed(frameLens(records, shot)?.record.id, 'gear_item', P);
          useNamed(frameLocationId(records, shot), 'location', P);
        }
        // The scene's room (sceneRoomId's, wherever it sits), the scene's blocking, each printing setup's plan; of each,
        // the items this version reads (one it can't read is drawn nowhere).
        const plans: SbdRecord[] = [...(room ? [room] : []), ...blockingPlansOf(records, scene.id)];
        for (const setupId of printing) {
          const plan = setupPlanOf(records, setupId);
          if (plan) plans.push(plan);
        }
        for (const plan of plans) {
          use(plan, P);
          for (const item of itemsOfPlan(records, plan.id)) {
            use(item, P);
            // A light's gear only when its watts are read from it; a flag's and a diffusion frame's print nowhere.
            const watts = lightWatts(records, item.id);
            if (watts?.from === 'gear') use(watts.gear, P);
            // A camera's own lens is read only while it shows no frame on the page (cameraLens); its frames are this scene's.
            if (item.props.kind === 'camera' && !cameraFrames(records, item.id).some((shot) => onPlans.has(shot.id))) {
              useNamedKind(item.props.lens_id, 'gear_item', 'lens', P);
            }
            // A camera that names no body is the project's default one: without it the page would draw the camera with
            // none, or, when another body goes, with that one's sensor and a cone the app never shows.
            if (item.props.kind === 'camera') useNamed(cameraBody(records, item)?.record.id, 'gear_item', P);
            if (item.props.kind === 'underlay') usePicture(item.props.media_id, P);
            if (item.props.kind === 'mark') {
              const owner = markOwner(records, item);
              if (owner?.kind === 'character') useNamed(owner.id, 'character', P);
            }
          }
        }
      }
    }
  }
  // 5. Nothing else: notes, departments, boards and the rest are never asked for.

  // A body's letter goes only when the app shows it: of two bodies with one letter the first keeps it (projectBodies), and
  // the page may hold the second alone.
  const lettered = new Set(sections.has(P) ? projectBodies(records, projectId).flatMap((body) => (body.fields.letter === null ? [] : [body.record.id])) : []);

  for (const record of Object.values(records)) {
    const by = uses.get(record.id);
    if (!by || !Object.hasOwn(WEB_PAGE_PROPS, record.type)) continue;
    const rules = WEB_PAGE_PROPS[record.type];
    const props: Props = {};
    const dayOnly = record.type === 'shoot_day' && !dayIds.has(record.id);
    for (const [prop, value] of Object.entries(record.props)) {
      if (!Object.hasOwn(rules, prop)) continue;
      const rule = rules[prop];
      if (!rule || !rule.for.some((s) => by.has(s))) continue;
      if (dayOnly && !DAY_ONLY.has(prop)) continue;
      if (record.type === 'gear_item' && prop === 'camera_letter' && !lettered.has(record.id)) continue;
      if (record.type === 'gear_item' && prop === 'name' && gearKind(record.props) !== 'camera_body') continue;
      if (record.type === 'plan_item' && prop === 'name' && !NAMED_ITEMS.has(text(record.props.kind))) continue;
      // The watermark only when the page draws it: on the PDFs, as the page's pictures carry it.
      if (record.type === 'project' && prop === 'watermark' && !watermarkOnPdf(value)) continue;
      // Rebuilt below from what sceneCharacters finds.
      if (record.type === 'scene' && prop === 'character_ids') continue;
      let kept: JsonValue | undefined;
      switch (rule.how) {
        case 'goes': {
          const clean = CLEANED[`${record.type}.${prop}`];
          kept = clean ? clean(value) : value;
          break;
        }
        case 'contact_print':
          // By the print rule over the page's days, and only for someone a sheet prints the contact of.
          kept = contacts.has(record.id) && printedContacts.has(record.id) ? value : undefined;
          break;
        case 'contact_location':
          kept = locationContacts.has(record.id) ? value : undefined;
          break;
        case 'script_text':
          kept = choice.leaveOutText ? undefined : value;
          break;
        case 'company':
          kept = webCompany(value);
          break;
        default:
          kept = undefined;
      }
      // A frame naming a record that is there but doesn't go (itself in the Trash, not a picture) shows as empty, as the
      // board shows it; one naming nothing at all keeps the name, so the page says it's missing, as the board does.
      if (record.type === 'shot' && prop === 'media_id') {
        const named = byId(kept);
        if (named && !uses.has(named.id)) kept = undefined;
      }
      if (kept !== undefined) put(props, prop, kept);
    }
    // A scene's characters as the ids its reader finds, whichever list it holds: matched by name again on the page, where
    // fewer characters are, "Ben" could find the other of two of that name, and a tape mark would print as that one's.
    if (record.type === 'scene' && (by.has(C) || by.has(P))) {
      const ids = sceneCharacters(records, record).map((character) => character.id);
      if (ids.length > 0) put(props, 'character_ids', ids);
    }
    const made: SbdRecord = {
      id: record.id,
      type: record.type,
      parentId: roomsUnderProject.has(record.id) ? projectId : record.parentId,
      sortKey: record.sortKey,
      props,
      trashedAt: null,
      trashedBy: null,
      createdAt: record.createdAt,
      updatedAt: '',
    };
    put(result, record.id, made);
  }
  return result;
}
