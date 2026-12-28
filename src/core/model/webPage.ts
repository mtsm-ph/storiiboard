import { callSheet } from './callsheet';
import { COMPANY_LOGO_ROLE } from './company';
import { dayLocations, personContacts } from './departmentCopy';
import type { JsonValue, Props, RecordType, SbdRecord } from './record';
import { frameDayId, projectShootDays, type ShootDay } from './shootDay';

// Export as a web page (Kevin, Dec 12): one self-contained .html file a person can send to people outside the
// production. A project can come from someone else, so this is a trust boundary, built the way a department's copy is
// (departmentCopy.ts): from a list of what goes, never by removing. One table (WEB_PAGE_PROPS) classifies every prop of
// every record type and names the sections that print it or read it to work out something they print; webPageRecords
// builds new records from it, and every section of the page is written from those records alone, by the app's own
// readers, so a reader can't reach a thing that was left out. A prop the table doesn't name (a later version's, an
// import's), a type it doesn't know, anything in the Trash or under it, and anything whose parents don't lead up to the
// project are left out: failing closed. Never in the page: meta rows (`copy_key`, `copies`), History, the Trash, the
// kept script, lookups, suggestions, read and Seen marks, originals' paths, the assistant's switches; none of those is
// a record prop this table could pass on.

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
    // The header's title, on every page.
    title: goes(...ALL),
    name: goes(...ALL),
    // Its name and logo in the header, rebuilt (webCompany).
    company: { how: 'company', for: ALL },
    // The page's colours (style.ts reads its tokens alone; webTheme rebuilds it).
    theme: goes(...ALL),
    watermark: goes(B, P),
    // The frames' shape, and a camera's field of view on a plan.
    aspect_ratio: goes(B, P),
    // A day's hours in the schedule's totals.
    setup_minutes: goes(S),
    hmu_minutes: goes(C),
    ...leftOut(['notes', 'state', 'stage', 'logline', 'format', 'runtime', 'deliverables', 'shot_letters_allow_io', 'currency', 'look']),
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
    // Its characters on the sheet (sceneCharacters reads the older names list when the ids aren't there).
    character_ids: goes(C),
    characters: goes(C),
    room_id: goes(P),
    ...leftOut(['numbers_locked', 'breakdown_props', 'breakdown_wardrobe', 'breakdown_vehicles', 'breakdown_stunts', 'breakdown_vfx']),
    ...leftOut(['department_approvals', 'palette']),
  },
  shot: {
    number: goes(B, P),
    size: goes(B, P),
    lens_mm: goes(B, P),
    lens_id: goes(B, P),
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
  // A setup's name on a plan; the schedule reads the setup itself (frameSetupId) to count shared setups once.
  setup: { name: goes(S, P) },
  // A note card on the board: left out whole.
  note: leftOut(['text']),
  character: { name: goes(C, P), cast_id: goes(C) },
  stroke: { tool: goes(B), points: goes(B), width: goes(B), pressures: goes(B) },
  // By allow-list (webMediaGoes): only a picture a frame or an underlay draws, or the company's logo. The `for` here is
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
    name: goes(S, C, P),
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
  // Only what the plans draw or list (webGearGoes): a camera's body and lens, a light's gear.
  gear_item: {
    name: goes(P),
    kind: goes(P),
    sensor_width_mm: goes(P),
    sensor_height_mm: goes(P),
    sensor_mode: goes(P),
    camera_letter: goes(P),
    focal_equivalent: goes(P),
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
  // Only under the page's days (webPageRecords).
  callsheet: { department_calls: goes(C), person_times: goes(C), notes: goes(C), safety_notes: goes(C) },
  plan: { kind: goes(P), name: goes(P), location_id: goes(P), ceiling_height_m: goes(P) },
  plan_item: {
    ...Object.fromEntries(
      [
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
        'character_id',
        'camera_id',
        'order',
        'media_id',
        'scaled',
        'scale_m',
        // A sun path's own place, drawn on the plan where the setup gives none.
        'own_latitude',
        'own_longitude',
      ].map((p) => [p, goes(P)]),
    ),
    // The sun at the light reference photo's time needs the photo's time and place, which never go; copied_from is History's.
    ...leftOut(['at_photo', 'copied_from']),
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

/** What the person exporting picks (brief C's window). */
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
  if (!isObject(value)) return undefined;
  const company = bare();
  // projectCompany reads a company only with a profile: the profile's id on this computer never goes.
  put(company, 'profile_id', '');
  if (typeof value.name === 'string') put(company, 'name', value.name);
  if (typeof value.logo_id === 'string') put(company, 'logo_id', value.logo_id);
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

/** A list of ids, text only. */
function webIds(value: JsonValue): JsonValue | undefined {
  return Array.isArray(value) ? value.filter((id) => typeof id === 'string') : undefined;
}

/** Props whose value is rebuilt by its reader's rule rather than copied, by `type.prop`. */
const CLEANED: Readonly<Record<string, (value: JsonValue) => JsonValue | undefined>> = {
  'project.theme': webTheme,
  'project.watermark': webWatermark,
  'callsheet.department_calls': webDepartmentCalls,
  'callsheet.person_times': webPersonTimes,
  'shoot_day.people_ids': webIds,
  'scene.character_ids': webIds,
};

/** What a day not on the page keeps: its date, which numbers the page's days. */
const DAY_ONLY: ReadonlySet<string> = new Set(['date']);

// -- The records ----------------------------------------------------------------------------------------------------------

/** Whether a record of this type has a prop for one of the chosen sections. */
function typeServes(type: string, sections: ReadonlySet<WebSection>): boolean {
  if (!Object.hasOwn(WEB_PAGE_PROPS, type)) return false;
  return Object.values(WEB_PAGE_PROPS[type as RecordType]).some((rule) => rule.how !== 'left_out' && rule.for.some((s) => sections.has(s)));
}

const text = (value: JsonValue | undefined): string => (typeof value === 'string' ? value : '');

/**
 * New records for the page, built from the table: a record goes when it and everything above it up to the project are
 * live, its type has a prop for a chosen section (and its own rule lets it: a picture, a gear item, a person, a call
 * sheet), and it holds only its props that go for a chosen section. Each is a new object: its id, type, parent, sort key
 * and creation time (days of one date are ordered by it), the Trash fields empty, nothing else of what was stored.
 */
export function webPageRecords(records: Records, projectId: string, choice: WebPageChoice): Readonly<Record<string, SbdRecord>> {
  const sections = choice.sections;
  const result: Record<string, SbdRecord> = {};
  const project = Object.hasOwn(records, projectId) ? records[projectId] : undefined;
  if (project?.type !== 'project' || project.parentId !== null || project.trashedAt !== null || project.id !== projectId) return result;

  const days = webPageDays(records, projectId, choice);
  const dayIds = new Set(days.map((day) => day.record.id));
  const sheets = sections.has(C);
  const contacts = sheets ? personContacts(records, projectId, dayIds, choice.leaveOutContacts) : new Set<string>();
  const locationContacts = sheets ? dayLocations(records, projectId, dayIds, choice.leaveOutContacts) : new Set<string>();
  // The people the page's sheets name: those on each day, and whoever plays a character in its scenes.
  const people = new Set<string>();
  if (sheets) {
    for (const day of days) {
      const sheet = callSheet(records, projectId, day.record.id);
      for (const person of sheet?.people ?? []) people.add(person.record.id);
      for (const scene of sheet?.scenes ?? []) for (const character of scene.characters) if (character.cast) people.add(character.cast.record.id);
    }
  }

  // Live up to the project, by its own parents: a circle, a missing parent or one in the Trash is not.
  const liveCache = new Map<string, boolean>();
  const live = (record: SbdRecord): boolean => {
    const seen: SbdRecord[] = [];
    let at: SbdRecord | undefined = record;
    let answer = false;
    for (let depth = 0; at && depth < 256; depth += 1) {
      const known = liveCache.get(at.id);
      if (known !== undefined) {
        answer = known;
        break;
      }
      if (seen.includes(at) || at.trashedAt !== null) break;
      seen.push(at);
      if (at.id === projectId) {
        answer = at === project;
        break;
      }
      const parentId: string | null = at.parentId;
      at = parentId !== null && Object.hasOwn(records, parentId) ? records[parentId] : undefined;
    }
    for (const each of seen) liveCache.set(each.id, answer);
    return answer;
  };

  const all = Object.values(records);
  const byId = (id: JsonValue | undefined): SbdRecord | undefined => (typeof id === 'string' && Object.hasOwn(records, id) ? records[id] : undefined);

  // "This day only" holds that day's frames alone, in every section (brief C, fix 1): a frame goes only when it is in that
  // day, and a scene only when one of the day's live frames is in it; what sits under them follows by the parent rule.
  // Every live day keeps its date (DAY_ONLY), all of a going scene's setups stay (their numbers come from their order),
  // and rooms stay (they sit under the project). So a setup shot on two days lists on its plan only this day's frames, and
  // its sun is drawn for this day. The plan PDF's packet for a day differs on purpose: it lists the setup's every frame
  // and draws the sun for the earliest of its days, since it is printed from the whole project.
  const dayScenes = new Set<string>();
  if (choice.dayId !== null) {
    for (const record of all) {
      if (record.type === 'shot' && record.parentId !== null && live(record) && frameDayId(records, record) === choice.dayId) dayScenes.add(record.parentId);
    }
  }
  const inDay = (record: SbdRecord): boolean => {
    if (choice.dayId === null) return true;
    if (record.type === 'shot') return frameDayId(records, record) === choice.dayId;
    if (record.type === 'scene') return dayScenes.has(record.id);
    return true;
  };
  const goesByType = (record: SbdRecord): boolean => record.id === projectId || (live(record) && typeServes(record.type, sections) && inDay(record));

  // A picture goes only where something on the page draws it: a picture a frame on the page names (storyboard), one an
  // underlay on the page names (plans), the company's logo (every page). By name, not by place: the app keeps a frame's
  // picture under that frame, but an imported file can name one that sits elsewhere, and the board draws it all the same
  // (pictureView asks only that it is live), so it goes whatever it sits under, as long as it is live up to the project;
  // its record then stands in the map without its parent, which no reader asks for. Never a video, a PDF, a link, a
  // file, the kept script, or a picture nothing on the page names (a scout photo, the theme's image).
  const logoId = isObject(project.props.company) ? text(project.props.company.logo_id) : '';
  let named: Set<string> | null = null;
  const namedPictures = (): Set<string> => {
    if (named) return named;
    named = new Set<string>();
    for (const record of all) {
      // A frame on the page (with one day, goesRecord holds only that day's).
      if (record.type === 'shot' && sections.has(B) && goesRecord(record)) named.add(text(record.props.media_id));
      if (record.type === 'plan_item' && sections.has(P) && record.props.kind === 'underlay' && goesRecord(record)) named.add(text(record.props.media_id));
    }
    named.delete('');
    return named;
  };
  const mediaGoes = (media: SbdRecord): boolean => {
    if (media.props.kind !== 'image' || !live(media)) return false;
    if (media.parentId === projectId && media.id === logoId && media.props.role === COMPANY_LOGO_ROLE) return true;
    return namedPictures().has(media.id);
  };

  // Gear only as the plans draw or list it: a camera's body or lens, a light's or a flag's gear, a frame's lens; named only
  // by frames and plan items that go (with one day, not another day's frame).
  let gear: Set<string> | null = null;
  const namedGear = (): Set<string> => {
    if (gear) return gear;
    gear = new Set<string>();
    if (sections.has(P)) {
      for (const record of all) {
        if ((record.type !== 'plan_item' && record.type !== 'shot') || !goesRecord(record)) continue;
        if (record.type === 'plan_item') for (const key of ['body_id', 'gear_id', 'lens_id'] as const) gear.add(text(record.props[key]));
        if (record.type === 'shot') gear.add(text(record.props.lens_id));
      }
    }
    gear.delete('');
    return gear;
  };

  const decided = new Map<string, boolean>();
  const goesRecord = (record: SbdRecord): boolean => {
    const known = decided.get(record.id);
    if (known !== undefined) return known;
    let answer = goesByType(record);
    // A picture goes by what names it (mediaGoes), whatever it sits under; everything else only under what goes.
    if (answer && record.id !== projectId && record.type !== 'media') {
      const parent = record.parentId === null ? undefined : byId(record.parentId);
      answer = parent !== undefined && (parent.id === projectId || goesRecord(parent));
    }
    if (answer) {
      if (record.type === 'media') answer = mediaGoes(record);
      else if (record.type === 'gear_item') answer = namedGear().has(record.id);
      else if (record.type === 'person') answer = people.has(record.id);
      else if (record.type === 'callsheet') answer = record.parentId !== null && dayIds.has(record.parentId);
    }
    decided.set(record.id, answer);
    return answer;
  };

  for (const record of all) {
    if (!goesRecord(record)) continue;
    const rules = WEB_PAGE_PROPS[record.type];
    const props: Props = {};
    const dayOnly = record.type === 'shoot_day' && !dayIds.has(record.id);
    for (const [prop, value] of Object.entries(record.props)) {
      if (!Object.hasOwn(rules, prop)) continue;
      const rule = rules[prop];
      if (!rule || !rule.for.some((s) => sections.has(s))) continue;
      if (dayOnly && !DAY_ONLY.has(prop)) continue;
      let kept: JsonValue | undefined;
      switch (rule.how) {
        case 'goes': {
          const clean = CLEANED[`${record.type}.${prop}`];
          kept = clean ? clean(value) : value;
          break;
        }
        case 'contact_print':
          kept = contacts.has(record.id) ? value : undefined;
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
      // A frame naming a picture that is there but doesn't go (in the Trash, under something in it, not a picture) shows
      // as empty, as the board shows it; one naming nothing at all keeps the name, so the page says it's missing, as the
      // board does.
      if (record.type === 'shot' && prop === 'media_id') {
        const named = byId(kept);
        if (named && !goesRecord(named)) kept = undefined;
      }
      if (kept !== undefined) put(props, prop, kept);
    }
    const made: SbdRecord = {
      id: record.id,
      type: record.type,
      parentId: record.parentId,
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
