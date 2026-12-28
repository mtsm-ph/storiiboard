import { mediaFields } from '../../core/media/store';
import { departmentName, statusText } from '../../core/model/departmentStatus';
import { sceneApprovalText } from '../../core/model/sceneApprovals';
import { dayDateLabel, shootDayFields } from '../../core/model/shootDay';
import { DEPARTMENT_LABELS, DEPARTMENTS, isDepartment } from '../../core/model/department';
import { GEAR_SOURCE_LABEL, gearIdsOf } from '../../core/model/gear';
import { focalLabel, GEAR_KIND_LABEL, gearKind, lensFields } from '../../core/model/cameraGear';
import { modeLabel } from '../../core/model/sensorModes';
import { attachmentFields } from '../../core/model/attachment';
import { isKeptScript } from '../../core/model/keptScript';
import { sharingValueLabel } from '../../core/model/sharing';
import { localDateTime } from '../../app/format';
import { stretchLabel, stretchOf } from '../../core/model/availability';
import { countryName } from '../../core/model/countries';
import { LOCATION_STATUS_LABEL } from '../../core/model/location';
import { PROJECT_STAGE_LABEL } from '../../core/model/projectDetails';
import { boardTitle } from '../moodboards/boards';
import { connectorFields, isConnector } from '../moodboards/connectorFields';
import { arrangedAs, coveredRows } from '../moodboards/arrangeNames';
import { itemFields, type ItemKind } from '../moodboards/items';
import { DECK_FIELD_LABEL } from '../moodboards/pageFormats';
import { ROLE_LABELS } from '../../core/model/role';
import { formatLength, type PlanUnit } from '../../core/model/length';
import { planUnitNow } from '../../app/planUnits';
import { CAMERA_ICON, DIFFUSION_ICON, FLAG_ICON, gripFields, iconIdOf, LIGHT_ICON, NEXT_POSITION_ICON, NORTH_ICON, planFields, SUN_ICON } from '../../core/model/plan';
import { aFrame, anIcon } from '../birdseye/plan/iconWords';
import type { JsonValue, Props, SbdRecord } from '../../core/model/record';
import { SHOT_STATUS_LABELS } from '../../core/model/shotStatus';
import { APP_SOURCE, COPY_SOURCE, readSuggestion, sharedAuthor } from '../../core/model/suggestion';
import { DEPARTMENT_ROW_PREFIX, SCRIPT_REVISION, type SuggestionKind } from '../../core/model/suggestionScope';
import { HEIGHT_LABEL, MOVE_LABEL, pageLabel, projectStoryboard, sceneFields, sceneLabel, SHOT_SIZE_LABEL, shotFields, SUPPORT_LABEL } from '../../core/model/storyboard';
import { letterIndex, lettersOf } from '../../core/model/shotNumbers';
import { picturesNamed, type GroupKind, type KeptEdit, type LoggedOp, type OpGroup } from '../../core/ops/ops';
import { COPY_TRUSTED, isTrustOp, trustCopyId } from '../../core/model/copyTrust';
import { isTrashListedType } from '../trash/listedTypes';
import { trustedDetails } from '../suggestions/trustedWords';
import { POSITION_LABEL, POSITIONS } from '../export/watermark';
import { formatNumber, getLocale, labels, list, pluralKey, t, tn, type MessageKey, type Params, type PluralBase } from '../../core/i18n';

// What each step in History says (1.22): one line for an op group, in the board's words ("Added frame 4C", "4A: lens
// 35 → 50"), worked out from its ops' before and after. A drag that renumbers a scene is one step, "Moved 4B to after
// 4C"; the renumbering it carried isn't listed apart. Undo, redo and restore name the step they went back to.

/**
 * A piece of a line: words, or a technical value (a shot or scene number, a lens, a T-stop) that the tile sets in
 * JetBrains Mono, as every technical value is (CLAUDE.md, Design). Kept apart in the line rather than found again
 * in its text, so a count ("3 frames") or a typed value never turns mono by looking like a number.
 */
export type Part = string | { mono: string };
export type Line = readonly Part[];

/** A line as plain text: for labels, notices and tests. */
export const lineText = (line: Line): string => line.map((part) => (typeof part === 'string' ? part : part.mono)).join('');

/**
 * A translated line whose placeholders can be parts: `{name}` takes parts.name, a frame's number in mono or words.
 * The message stays one sentence, so a language can put the name where its grammar wants it.
 */
export function line(key: MessageKey, parts: Readonly<Record<string, Part>> = {}, params?: Params): Part[] {
  // The markers can't come from people's text: a NUL in a field's name is dropped, not taken for a part.
  const marked: Record<string, string | number> = {};
  for (const [name, value] of Object.entries(params ?? {})) marked[name] = typeof value === 'string' ? value.split('\u0000').join('') : value;
  for (const name of Object.keys(parts)) marked[name] = `\u0000${name}\u0000`;
  return t(key, marked)
    .split('\u0000')
    .flatMap((piece, i): Part[] => (i % 2 === 1 ? [parts[piece] ?? ''] : piece === '' ? [] : [piece]));
}

/** What a relink changes on a video record: where its file is and what was read from it (src/core/media/video.ts). */
const VIDEO_FILE_PROPS = ['source_path', 'source_name', 'source_size', 'duration_frames', 'fps', 'start_timecode', 'width', 'height', 'codec'] as const;

/** Props by the names the inspector and the board give them. */
const FIELD: Readonly<Record<string, string>> = labels({
  number: 'history.field.number',
  size: 'history.field.size',
  lens_mm: 'history.field.lensMm',
  t_stop: 'history.field.tStop',
  support: 'history.field.support',
  height: 'history.field.height',
  move: 'history.field.move',
  status: 'history.field.status',
  action: 'history.field.action',
  dialogue: 'history.field.dialogue',
  departments: 'history.field.departments',
  department_status: 'history.field.departments',
  department_approvals: 'history.field.approvals',
  media_id: 'history.field.mediaId',
  crop: 'history.field.crop',
  clip: 'history.field.clip',
  lut: 'history.field.lut',
  custom: 'history.field.custom',
  name: 'history.field.name',
  int_ext: 'history.field.intExt',
  day_night: 'history.field.dayNight',
  location_id: 'history.field.locationId',
  cast_id: 'history.field.castId',
  page_eighths: 'history.field.pageEighths',
  // A scene's breakdown lists (7.7): each line as typed, the list joined.
  breakdown_props: 'history.field.breakdownProps',
  breakdown_wardrobe: 'history.field.breakdownWardrobe',
  breakdown_vehicles: 'history.field.breakdownVehicles',
  breakdown_stunts: 'history.field.breakdownStunts',
  breakdown_vfx: 'history.field.breakdownVfx',
  // A kept script's (7.7): the file it was imported from, and when. Its hash and size are never shown (fieldChanges).
  source_name: 'history.field.sourceName',
  imported_at: 'history.field.importedAt',
  numbers_locked: 'history.field.numbersLocked',
  shoot_day_id: 'history.field.shootDay',
  setup_id: 'history.field.setup',
  // The folder a file is in (D.7).
  folder_id: 'history.field.folder',
  // Who a file or a folder is shared with in department copies (D.7 part 2a).
  sharing: 'history.field.sharing',
  sharing_departments: 'history.field.sharingDepartments',
  date: 'history.field.date',
  call_time: 'history.field.callTime',
  wrap_time: 'history.field.wrapTime',
  // A location's place on the map (3.4): three props, one thing to a person.
  latitude: 'history.field.mapPlace',
  longitude: 'history.field.mapPlace',
  map_name: 'history.field.mapPlace',
  map_moved: 'history.field.mapPlace',
  // Scout photos (6.27): what a location's photo's EXIF said, and the location's light reference.
  taken_at: 'history.field.takenAt',
  taken_offset: 'history.field.takenOffset',
  gps_latitude: 'history.field.gpsLatitude',
  gps_longitude: 'history.field.gpsLongitude',
  light_photo_id: 'history.field.lightPhoto',
  setup_minutes: 'history.field.setupMinutes',
  hmu_minutes: 'history.field.hmuMinutes',
  crew: 'history.field.crew',
  quantity: 'history.field.quantity',
  source: 'history.field.source',
  owner: 'history.field.owner',
  day_rate: 'history.field.dayRate',
  department: 'history.field.department',
  currency: 'history.field.currency',
  gear_ids: 'history.field.gearIds',
  full_view: 'history.field.fullView',
  // What the AI assistant may read (Kevin, Dec 6).
  assistant_contact_details: 'history.field.assistantContactDetails',
  assistant_may_read: 'history.field.assistantMayRead',
  assistant_all_departments: 'history.field.assistantAllDepartments',
  contact_on_sheet: 'history.field.contactOnSheet',
  people_ids: 'history.field.peopleIds',
  department_calls: 'history.field.departmentCalls',
  person_times: 'history.field.personTimes',
  characters: 'history.field.characters',
  character_ids: 'history.field.characters',
  // A board's links (5.4).
  scene_ids: 'history.field.sceneIds',
  location_ids: 'history.field.locationIds',
  text: 'history.field.text',
  theme: 'history.field.theme',
  title: 'history.field.title',
  notes: 'history.field.notes',
  aspect_ratio: 'history.field.aspectRatio',
  state: 'history.field.state',
  palette: 'history.field.palette',
  shot_letters_allow_io: 'history.field.lettersAllowIO',
  stage: 'history.field.stage',
  logline: 'history.field.logline',
  format: 'history.field.format',
  runtime: 'history.field.runtime',
  client: 'history.field.client',
  deliverables: 'history.field.deliverables',
  company: 'history.field.company',
  address: 'history.field.address',
  contact_name: 'history.field.contactName',
  contact_phone: 'history.field.contactPhone',
  contact_email: 'history.field.contactEmail',
  parking: 'history.field.parking',
  time_zone: 'history.field.timeZone',
  country_code: 'history.field.countryCode',
  hospital_name: 'history.field.hospitalName',
  hospital_address: 'history.field.hospitalAddress',
  hospital_phone: 'history.field.hospitalPhone',
  hospital_latitude: 'history.field.hospitalLatitude',
  hospital_longitude: 'history.field.hospitalLongitude',
  hospital_emergency: 'history.field.hospitalEmergency',
  hospital_source: 'history.field.hospitalSource',
  phone: 'history.field.phone',
  email: 'history.field.email',
  role: 'history.field.role',
  power: 'history.field.power',
  rotation: 'history.field.rotation',
  // Camera bodies and lenses (6.1).
  kind: 'history.field.kind',
  sensor_mode: 'history.field.sensorMode',
  sensor_width_mm: 'history.field.sensorWidth',
  sensor_height_mm: 'history.field.sensorHeight',
  camera_letter: 'history.field.cameraLetter',
  focal_equivalent: 'history.field.focalEquivalent',
  focal_min_mm: 'history.field.focalMin',
  focal_max_mm: 'history.field.focalMax',
  squeeze: 'history.field.squeeze',
  lens_id: 'history.field.lensId',
  // A scene's room (6.2a).
  room_id: 'history.field.room',
  // A gear item's power (6.5).
  watts: 'history.field.watts',
  // 7.9: the project's look line for image prompts, and a frame's picture marked AI-generated.
  look: 'history.field.look',
  picture_ai: 'history.field.pictureAi',
});

/** A kept script's props History never shows (7.7): its text's hash and its size in bytes. */
const SCRIPT_HIDDEN = new Set(['file', 'byte_size']);

/** Values that are slate and camera data, set in mono wherever a line shows them. */
const MONO = new Set(['number', 'lens_mm', 't_stop', 'sensor_width_mm', 'sensor_height_mm', 'camera_letter', 'focal_min_mm', 'focal_max_mm', 'squeeze']);

export const fieldLabel = (prop: string): string => FIELD[prop] ?? prop.replace(/_/g, ' ');

type JsonObject = { [key: string]: JsonValue };
const isObject = (value: JsonValue | undefined): value is JsonObject => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The parts of a watermark (Watermark Settings, 1.24), by the names the dialog gives them. */
const WATERMARK_PART: Readonly<Record<string, string>> = labels({
  text: 'history.watermark.text',
  position: 'history.watermark.position',
  opacity: 'history.watermark.strength',
  applies_to: 'history.watermark.on',
});

function watermarkPart(part: string, value: JsonValue | undefined): string {
  if (part === 'text') return typeof value === 'string' ? `“${value.length > 30 ? `${value.slice(0, 29)}…` : value}”` : '—';
  if (part === 'opacity') return typeof value === 'number' ? `${String(Math.round(value * 100))}%` : '—';
  if (part === 'position') {
    if (typeof value !== 'string') return '—';
    return (POSITIONS as readonly string[]).includes(value) ? POSITION_LABEL[value as (typeof POSITIONS)[number]].toLowerCase() : value.replace(/-/g, ' ');
  }
  return Array.isArray(value) && value.length > 0 ? value.map((v) => (typeof v === 'string' ? v.toUpperCase() : JSON.stringify(v))).join(', ') : '—';
}

/**
 * A watermark step in words. The prop is one object, so the plain line read "watermark changed → changed" and
 * someone looking for the strength they had before couldn't tell one step from the next.
 */
function describeWatermark(before: JsonValue | undefined, after: JsonValue | undefined): string {
  const text = (value: JsonObject) => watermarkPart('text', value.text);
  if (!isObject(after)) return isObject(before) ? t('history.watermark.removedText', { text: text(before) }) : t('history.watermark.removed');
  if (!isObject(before)) return t('history.watermark.set', { text: text(after) });
  const parts = Object.keys(WATERMARK_PART).filter((part) => JSON.stringify(before[part]) !== JSON.stringify(after[part]));
  const [only] = parts;
  if (parts.length === 1 && only) {
    const change = { part: WATERMARK_PART[only] ?? only, before: watermarkPart(only, before[only]), after: watermarkPart(only, after[only]) };
    return only === 'text' ? t('history.watermark.textChange', change) : t('history.watermark.partChange', { ...change, text: text(after) });
  }
  return t('history.watermark.changed', { text: text(after), parts: parts.map((part) => WATERMARK_PART[part] ?? part).join(', ') });
}

/** A palette in a step: "#A35139 (locked), #1F2F4D (count 8)", or "no colours (count 8)". */
function paletteText(value: JsonObject): string {
  const colors = Array.isArray(value.colors) ? value.colors.filter(isObject) : [];
  const named = colors.flatMap((c) => (typeof c.hex === 'string' ? [c.locked === true ? t('history.paletteLocked', { hex: c.hex }) : c.hex] : []));
  const list = named.length > 0 ? named.join(', ') : t('history.paletteEmpty');
  // The count too, so a step that only changed it reads apart from its neighbours.
  return typeof value.size === 'number' ? t('history.paletteWithCount', { colours: list, count: value.size }) : list;
}

/** One deliverable as a step names it: its text, marked once delivered; `—` where there was none. */
function deliverableText(item: JsonValue | undefined, full: boolean): string {
  if (!isObject(item) || typeof item.text !== 'string') return '—';
  const text = full ? item.text : valueLabel('', item.text);
  return item.done === true ? t('history.deliverableDone', { text }) : text;
}

/** A project's deliverables by id: each one added, removed or changed is a change of its own (3.1). */
const deliverablesById = (props: Props): Readonly<Record<string, JsonValue>> => {
  const items = Array.isArray(props.deliverables) ? props.deliverables : [];
  return Object.fromEntries(items.flatMap((item) => (isObject(item) && typeof item.id === 'string' ? [[item.id, item] as const] : [])));
};

/** Whether a field's values are technical ones, shown in mono. */
export const isMono = (prop: string): boolean => MONO.has(prop);

/** A stored code by the word the board and the inspector show for it ("hmu" → "HMU", "need" → "Need to shoot"). */
const CHOICE: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  departments: DEPARTMENT_LABELS,
  status: SHOT_STATUS_LABELS,
  size: SHOT_SIZE_LABEL,
  support: SUPPORT_LABEL,
  height: HEIGHT_LABEL,
  move: MOVE_LABEL,
  stage: PROJECT_STAGE_LABEL,
  role: ROLE_LABELS,
  // A connector's route and arrowheads (5.2).
  route: labels({ straight: 'history.route.straight', elbow: 'history.route.elbow', curved: 'history.route.curved' }),
  start_head: labels({ none: 'history.head.none', arrow: 'history.head.arrow' }),
  end_head: labels({ none: 'history.head.none', arrow: 'history.head.arrow' }),
};
/** Support, height and move read in lower case; the inspector's menus start them with a capital. */
const CAPITALISED = new Set(['support', 'height', 'move']);
const choiceLabel = (prop: string, value: string): string => {
  // A location's status (TBD, confirmed, cancelled, 3.3) shares the prop with a frame's (have, need, source): the codes
  // never overlap. Each table read as it is, so the words follow the language now, never the one at load.
  const table: Readonly<Record<string, string>> | undefined =
    prop === 'status' && Object.hasOwn(LOCATION_STATUS_LABEL, value) ? LOCATION_STATUS_LABEL : CHOICE[prop];
  const label = table && Object.hasOwn(table, value) ? (table[value] ?? value) : value;
  return CAPITALISED.has(prop) ? label.charAt(0).toUpperCase() + label.slice(1) : label;
};

/** A value as a step's line shows it: in the board's words, `—` for nothing, and a long text cut to one short line. */
export function valueLabel(prop: string, value: JsonValue | undefined): string {
  const text = valueText(prop, value);
  if (typeof value !== 'string' && typeof value !== 'number') return text;
  const line = text.replace(/\s+/g, ' ');
  return line.length > 40 ? `${line.slice(0, 39)}…` : line;
}

/** The assistant's switches (docs/SBD_FORMAT.md), each by what its absence means. */
const ASSISTANT_DEFAULTS: Readonly<Record<string, boolean>> = { assistant_contact_details: false, assistant_may_read: true, assistant_all_departments: false };

/**
 * A value in full, line breaks and all: what an item's own history shows, since that's where a person reads an old
 * action or dialogue before putting it back over the one there now.
 */
export function valueText(prop: string, value: JsonValue | undefined): string {
  // What the AI assistant may read (Kevin, Dec 6): each switch is stored only when it differs from its default, so a
  // value taken off reads as that default ("on → off"), never as nothing.
  if (value === undefined && Object.hasOwn(ASSISTANT_DEFAULTS, prop)) return t(ASSISTANT_DEFAULTS[prop] === true ? 'history.on' : 'history.off');
  if (value === undefined || value === null || value === '') return '—';
  // Its text, where and how strong, so an old watermark can be told apart before it's put back.
  if (prop === 'watermark' && isObject(value)) {
    return `${watermarkPart('text', value.text)}, ${watermarkPart('position', value.position)}, ${watermarkPart('opacity', value.opacity)}`;
  }
  // Kept by id, which means nothing to a person: a step names the location as it was then (describeEdit), and a
  // picture change reads as set, removed or replaced (pictureChange).
  if (prop === 'location_id') return t('history.aLocation');
  if (prop === 'cast_id') return t('history.aPerson');
  if (prop === 'shoot_day_id') return t('history.aShootDay');
  if (prop === 'setup_id') return t('history.aSetup');
  if (prop === 'folder_id') return t('history.aFolder');
  // Sharing (D.7 part 2a): its value and its departments in words, never their stored ids.
  if (prop === 'sharing' && typeof value === 'string') return sharingValueLabel(value);
  if (prop === 'sharing_departments' && Array.isArray(value)) {
    return value.map((d) => (isDepartment(d) ? DEPARTMENT_LABELS[d] : typeof d === 'string' ? d : '')).filter((d) => d !== '').join(', ') || '—';
  }
  if (prop === 'lens_id') return t('history.aLens');
  if (prop === 'room_id') return t('history.aRoom');
  if (prop === 'wall_id') return t('history.aWall');
  if (prop === 'body_id') return t('history.aCameraBody');
  if (prop === 'shown_shot_id') return t('history.aFrame');
  // A light's, flag's or diffusion frame's gear item (6.5), kept by id; a wattage and a beam angle in their units.
  if (prop === 'gear_id') return t('history.aGearItem');
  if (prop === 'watts' && typeof value === 'number') return wattsValue(value);
  if (prop === 'beam_deg' && typeof value === 'number') return beamValue(value);
  // A camera's frames (6.4), kept by id: said as how many.
  if (prop === 'shot_ids' && Array.isArray(value)) return tn('count.frames', value.filter((id) => typeof id === 'string').length);
  if (prop === 'on_side' && typeof value === 'boolean') return t(value ? 'history.onSideValue' : 'history.uprightValue');
  // A camera's or a light's Stop at walls (6.18): stored only as false.
  if (prop === 'stop_at_walls' && typeof value === 'boolean') return t(value ? 'history.stopsAtWallsValue' : 'history.throughWallsValue');
  // What a gear item is (6.1): gear, a camera body or a lens, in words. The values never meet another record's kinds.
  if (prop === 'kind' && (value === 'camera_body' || value === 'lens')) return GEAR_KIND_LABEL[value];
  // A body's sensor and a lens's range, in mm; its squeeze as a factor; the phones entry's mode in the language in use.
  if ((prop === 'sensor_width_mm' || prop === 'sensor_height_mm' || prop === 'focal_min_mm' || prop === 'focal_max_mm') && typeof value === 'number') {
    return t('history.mmValue', { mm: value });
  }
  if (prop === 'squeeze' && typeof value === 'number') return t('history.squeezeValue', { squeeze: value });
  if (prop === 'sensor_mode' && typeof value === 'string') return modeLabel(value);
  // Who's confirmed for a shoot day (3.8), kept by person id: said as how many.
  if (prop === 'crew' && isObject(value)) return tn('history.crewConfirmed', Object.values(value).filter((v) => v === 'confirmed').length);
  // The people on a shoot day (4.2), kept by id (some may since be in the Trash): a step names who, this just says it changed.
  if (prop === 'people_ids' && Array.isArray(value)) return value.length === 0 ? '—' : t('history.changed');
  // A board's linked scenes and locations (5.4), kept by id: said as how many (its characters are counted below).
  if (prop === 'scene_ids' && Array.isArray(value)) return tn('count.scenes', value.filter((id) => typeof id === 'string').length);
  if (prop === 'location_ids' && Array.isArray(value)) return tn('count.locations', value.filter((id) => typeof id === 'string').length);
  // A scene's characters (3.13), kept by id: said as how many.
  if (prop === 'character_ids' && Array.isArray(value)) return tn('count.characters', value.filter((id) => typeof id === 'string').length);
  // A frame's gear or a day's list (3.9b), kept by item id: said as how many.
  if (prop === 'gear_ids' && Array.isArray(value)) return tn('count.gearItems', gearIdsOf({ gear_ids: value }).length);
  // A gear item's department and whose it is (3.9a), in words rather than their stored ids.
  if (prop === 'department' && isDepartment(value)) return DEPARTMENT_LABELS[value];
  if (prop === 'source' && (value === 'owned' || value === 'rental')) return GEAR_SOURCE_LABEL[value];
  // A shoot day's date (3.7), as the Days tile writes it.
  if (prop === 'date' && typeof value === 'string') return dayDateLabel(value) || value;
  // A location's hospital (4.5): where it came from and whether it has an emergency room, in words; its country by name.
  if (prop === 'hospital_source' && value === 'osm') return t('history.searchSource');
  if (prop === 'hospital_emergency' && typeof value === 'boolean') return value ? t('hospital.emergencyRoom') : t('history.emergencyUnknown');
  if (prop === 'country_code' && typeof value === 'string' && /^[A-Z]{2}$/.test(value)) return countryName(value, getLocale());
  // A connector's ends (5.2): an item, or a point; the id means nothing to a person.
  if ((prop === 'from' || prop === 'to') && isObject(value) && (typeof value.item === 'string' || (typeof value.x === 'number' && typeof value.y === 'number'))) {
    return typeof value.item === 'string' ? t('history.anItem') : t('moodboard.connector.point');
  }
  if (prop === 'media_id') return t('history.aPicture');
  // When a kept script was imported (7.7): its local date and time, as Recent reads times.
  if (prop === 'imported_at' && typeof value === 'string') return localDateTime(new Date(value)) || value;
  // A location's light reference (6.27), kept by its photo's id; a sun path shown at its time, in words.
  if (prop === 'light_photo_id') return t('history.aPhoto');
  if (prop === 'at_photo' && typeof value === 'boolean') return t(value ? 'history.atPhotoOn' : 'history.atPhotoOff');
  if (prop === 'clip') return t('history.aClip');
  // A video's LUT (2.5), kept by the id of its row.
  if (prop === 'lut') return t('history.aLut');
  // The production company (3.2) by its name as copied, never its ids or contact details.
  if (prop === 'company' && isObject(value)) return typeof value.name === 'string' && value.name !== '' ? value.name : t('history.aCompany');
  if (prop === 'lens_mm' && typeof value === 'number') return t('history.lens', { mm: value });
  if (prop === 't_stop' && typeof value === 'number') return t('history.tStop', { stop: value });
  // A scene's length, as a breakdown sheet reads it ("1 3/8 pg"), never its stored count of eighths.
  if (prop === 'page_eighths' && typeof value === 'number') return pageLabel(value);
  if (Array.isArray(value)) return value.length === 0 ? '—' : value.map((v) => (typeof v === 'string' ? choiceLabel(prop, v) : JSON.stringify(v))).join(', ');
  // A scene's palette (polish PP): its colours in order, a locked one marked, so steps can be told apart.
  if (prop === 'palette' && isObject(value)) return paletteText(value);
  if (typeof value === 'object') return prop === 'custom' ? Object.keys(value).join(', ') || '—' : t('history.changed');
  if (typeof value === 'boolean') return value ? t('history.on') : t('history.off');
  return typeof value === 'string' ? choiceLabel(prop, value) : String(value);
}

const valuePart = (prop: string, value: JsonValue | undefined): Part => {
  const label = valueLabel(prop, value);
  return isMono(prop) && label !== '—' ? { mono: label } : label;
};

const isBlank = (value: JsonValue | undefined) => value === undefined || value === null || value === '';

/** What a change of a frame's picture did, since its value is only an id. */
export const pictureChange = (change: FieldChange): string =>
  isBlank(change.before) ? t('history.pictureSet') : isBlank(change.after) ? t('history.pictureRemoved') : t('history.pictureReplaced');

/** The props an update changed, by name. */
export function changedProps(before: SbdRecord, after: SbdRecord): string[] {
  const keys = new Set([...Object.keys(before.props), ...Object.keys(after.props)]);
  return [...keys].filter((key) => JSON.stringify(before.props[key]) !== JSON.stringify(after.props[key]));
}

/**
 * One field's change. A custom field is one entry of the frame's `custom` prop (1.19), so it's a change of its own,
 * named by the field's name: putting back "Drone" must leave "VFX" as it is now. A department's status (polish 6) is
 * one entry of `department_status` in the same way, named by the department.
 */
export interface FieldChange {
  prop: string;
  /** A custom field's name in `custom`; a department's id; a client contact's field (3.1); a deliverable's id (3.1). */
  key?: string;
  before: JsonValue | undefined;
  after: JsonValue | undefined;
  /** Said only as set, changed or removed, never as itself: a person's notes and own fields (3.5), which may hold
   * anything from an agent's phone to an allergy. */
  private?: true;
  /** A call sheet's note (4.1): `notes` there is the General notes, not the plain "notes" other records have. */
  sheet?: true;
  /** A board item's (5.0): its x and y are one position and its width and height one size, which a video's width isn't. */
  item?: true;
  /** A plan item's prop (6.2a), named as the Selection tile names it. */
  planItem?: true;
  /** A library icon's (6.3): its width is across and its height its depth, not a wall's length and thickness. */
  planIcon?: true;
  /** A connector's (5.2): its width is a line's, not a size, and its route and heads have words of their own. */
  connector?: true;
}

const entriesOf = (props: Props, prop: string): Readonly<Record<string, JsonValue>> => {
  const value = props[prop];
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : {};
};

/** Props kept as one object whose entries History lists one by one: the project's client contact (3.1) too. */
const BY_ENTRY = new Set(['custom', 'department_status', 'department_approvals', 'client']);

/** A client contact's fields by name; only its name and company are shown in History (3.1). */
const CLIENT_FIELD: Readonly<Record<string, string>> = labels({
  name: 'history.client.name',
  company: 'history.client.company',
  email: 'history.client.email',
  phone: 'history.client.phone',
});
/** Shown in History; any other client field (an email, a phone, one a later version adds) never is: History feeds notifications. */
const SHOWN_CLIENT_FIELDS = new Set(['name', 'company']);
const isClient = (change: FieldChange): change is FieldChange & { key: string } => change.prop === 'client' && change.key !== undefined;
const isDeliverable = (change: FieldChange): change is FieldChange & { key: string } => change.prop === 'deliverables' && change.key !== undefined;
/** A client field's value: a private one said only as set, changed or removed, never as itself. */
function clientValue(change: FieldChange & { key: string }, value: JsonValue | undefined, full: boolean): string {
  if (SHOWN_CLIENT_FIELDS.has(change.key)) return full ? valueText('', value) : valueLabel('', value);
  if (isBlank(value)) return '—';
  // Both sides set: it changed; one side: set or removed reads from the other side's `—`.
  return !isBlank(change.before) && !isBlank(change.after) ? t('history.changed') : t('history.notShown');
}

/** Every field an op changed, each custom field and each department's status on its own. */
export function fieldChanges(before: SbdRecord, after: SbdRecord): FieldChange[] {
  const changes = changedProps(before, after).flatMap((prop): FieldChange[] => {
    const byId = prop === 'deliverables';
    if (after.type === 'callsheet' && SHEET_TIMES.has(prop)) return sheetTimeChanges(prop, before.props[prop], after.props[prop]);
    if (!BY_ENTRY.has(prop) && !byId) return [{ prop, before: before.props[prop], after: after.props[prop] }];
    const was = byId ? deliverablesById(before.props) : entriesOf(before.props, prop);
    const now = byId ? deliverablesById(after.props) : entriesOf(after.props, prop);
    const entries = [...new Set([...Object.keys(was), ...Object.keys(now)])]
      .filter((key) => JSON.stringify(was[key]) !== JSON.stringify(now[key]))
      .map((key) => ({ prop, key, before: was[key], after: now[key] }));
    // A checklist that changed with no item changed (reordered, or an entry without an id): the list as a whole.
    return byId && entries.length === 0 ? [{ prop, before: before.props[prop], after: after.props[prop] }] : entries;
  });
  // The notes' text is never shown (they may hold a gate code or an allergy); call times are, before and after.
  if (after.type === 'callsheet') {
    return changes.map((change) => (SHEET_NOTES.has(change.prop) ? { ...change, sheet: true as const, private: true as const } : { ...change, sheet: true as const }));
  }
  if (after.type === 'plan_item') {
    // A camera's box (6.4), a light's, a flag's and a diffusion frame's (6.5), an underlay's (6.9) read as an icon's:
    // across and deep, its place its middle.
    const boxed = BOXED_KINDS.has(after.props.kind) || after.props.kind === 'underlay';
    const marked = changes.map((change) => ({ ...change, planItem: true as const, ...(boxed ? { planIcon: true as const } : {}) }));
    return boxed ? iconMiddles(before, after, marked) : marked;
  }
  // A room's ceiling height (6.5.6 round 2): named and shown as a plan's length is, in the plan's unit.
  if (after.type === 'plan') return changes.map((change) => (change.prop === 'ceiling_height_m' ? { ...change, planItem: true as const } : change));
  if (after.type === 'board_item') {
    return changes.map((change) => ({ ...change, item: true as const, ...(isConnector(after) ? { connector: true as const } : {}) }));
  }
  // A kept script's text (7.7) is named by its hash and counted in bytes: neither means anything to a person.
  if (isKeptScript(after)) return changes.filter((change) => !SCRIPT_HIDDEN.has(change.prop));
  return after.type === 'person' ? changes.map((change) => (PERSON_PRIVATE.has(change.prop) ? { ...change, private: true } : change)) : changes;
}

/**
 * A library icon's place as the Selection tile shows it (6.3 review): its middle, not its corner. Its x and y entries
 * read the middle before and after, there whenever the middle moved (a resize from a corner too), gone when it didn't
 * (a size typed about the middle).
 */
function iconMiddles(before: SbdRecord, after: SbdRecord, changes: FieldChange[]): FieldChange[] {
  const middle = (props: Props, at: string, size: string): number | null => {
    const a = props[at];
    const b = props[size];
    return typeof a === 'number' && typeof b === 'number' ? Math.round((a + b / 2) * 10000) / 10000 : null;
  };
  const axes = [
    { at: 'x', size: 'width' },
    { at: 'y', size: 'height' },
  ] as const;
  const out = changes.filter((change) => change.prop !== 'x' && change.prop !== 'y');
  for (const { at, size } of axes) {
    const was = middle(before.props, at, size);
    const now = middle(after.props, at, size);
    const touched = changes.some((change) => change.prop === at || change.prop === size);
    if (!touched) continue;
    // Not both numbers (an import's): the corner as it was stored.
    if (was === null || now === null) {
      out.push(...changes.filter((change) => change.prop === at));
      continue;
    }
    if (was !== now) out.push({ prop: at, before: was, after: now, planItem: true, planIcon: true });
  }
  return out;
}

/** A call sheet's two notes: private, said only as set, changed or removed. */
const SHEET_NOTES: ReadonlySet<string> = new Set(['notes', 'safety_notes']);
/** The props holding a call sheet's times (4.2): department calls, and people's call, HMU ready and on set. */
const SHEET_TIMES: ReadonlySet<string> = new Set(['department_calls', 'person_times']);
const SHEET_PERSON_TIMES = ['call', 'hmu_ready', 'on_set'] as const;
const timeText = (value: JsonValue | undefined): string => (typeof value === 'string' ? value : '');

/**
 * A call sheet's times one by one: a department's call is the entry named by the department; a person's times are
 * three entries named `<person id>:call`, `:hmu_ready` and `:on_set`. A time not set reads as '' (shown `—`).
 */
function sheetTimeChanges(prop: string, was: JsonValue | undefined, now: JsonValue | undefined): FieldChange[] {
  const before = isObject(was) ? was : {};
  const after = isObject(now) ? now : {};
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])];
  if (prop === 'department_calls') {
    return keys.filter((key) => timeText(before[key]) !== timeText(after[key])).map((key) => ({ prop, key, before: timeText(before[key]), after: timeText(after[key]) }));
  }
  return keys.flatMap((id) => {
    const a = isObject(before[id]) ? before[id] : {};
    const b = isObject(after[id]) ? after[id] : {};
    return SHEET_PERSON_TIMES.filter((field) => timeText(a[field]) !== timeText(b[field])).map((field) => ({ prop, key: `${id}:${field}`, before: timeText(a[field]), after: timeText(b[field]) }));
  });
}

/** The name of a person a step names, from the records it carries (`around`); "a person" when it can't say. */
function personNameIn(around: ReadonlyMap<string, SbdRecord> | undefined, id: string): string {
  const name = around?.get(id)?.props.name;
  return typeof name === 'string' && name !== '' ? name : t('history.aPerson');
}

const SHEET_TIME_LINE = { call: 'history.callOfPerson', hmu_ready: 'history.hmuReadyOfPerson', on_set: 'history.onSetOfPerson' } as const;

/** A call sheet's time as a field name: "Camera’s call", "Ana Ruiz’s call", "Ana Ruiz’s HMU ready". */
function sheetTimeLabel(change: FieldChange & { key: string }, around?: ReadonlyMap<string, SbdRecord>): string {
  if (change.prop === 'department_calls') return t('history.callOfDepartment', { department: departmentName(change.key) });
  const [id = '', field = 'call'] = change.key.split(':');
  const key = Object.hasOwn(SHEET_TIME_LINE, field) ? SHEET_TIME_LINE[field as keyof typeof SHEET_TIME_LINE] : SHEET_TIME_LINE.call;
  return t(key, { name: personNameIn(around, id) });
}

/** A call sheet's names for its two notes (4.1). */
const CALLSHEET_FIELD: Readonly<Record<string, string>> = labels({
  notes: 'history.field.callsheetNotes',
  safety_notes: 'history.field.callsheetSafety',
});

/** A person's props said only as set, changed or removed (3.5): their notes and own fields, besides PRIVATE_PROPS. */
const PERSON_PRIVATE: ReadonlySet<string> = new Set(['notes', 'custom']);

const isStatus = (change: FieldChange): change is FieldChange & { key: string } => change.prop === 'department_status' && change.key !== undefined;
/** A department's approvals of a scene (3.6b), one entry of `department_approvals`, named by the department too. */
const isSceneApproval = (change: FieldChange): change is FieldChange & { key: string } =>
  change.prop === 'department_approvals' && change.key !== undefined;

/** A board item's props by the words a person uses (5.0). */
const BOARD_ITEM_FIELD: Readonly<Record<string, string>> = labels({
  x: 'history.field.position',
  y: 'history.field.position',
  width: 'history.field.boardSize',
  height: 'history.field.boardSize',
  text: 'history.field.boardText',
  fill: 'history.field.fill',
  stroke: 'history.field.stroke',
  color: 'history.field.colour',
  font_family: 'history.field.font',
  font_weight: 'history.field.fontStyle',
  font_italic: 'history.field.fontStyle',
  font_size: 'history.field.fontSize',
  align: 'history.field.alignment',
  name: 'history.field.sectionName',
  // A picture's crop and border (6.5.7b).
  crop: 'history.field.pictureCrop',
  border: 'history.field.border',
  border_color: 'history.field.borderColour',
  border_width: 'history.field.borderWidth',
  // A picture's credit (Kevin, Dec 12).
  credit: 'history.field.credit',
});

/** The plan items with a box of their own, which History reads as an icon's (6.3, 6.4, 6.5). */
const BOXED_KINDS: ReadonlySet<unknown> = new Set(['icon', 'camera', 'light', 'flag', 'diffusion', 'north', 'sun', 'mark']);

/** What a boxed plan item is, as a step names it: "a sofa", "a camera", "a Fresnel" (its kind's own icon when it names none). */
function aBoxed(props: Props, unit: PlanUnit): string {
  const icon = iconIdOf(props);
  if (props.kind === 'icon') return icon !== '' ? anIcon(icon) : t('history.aPlanItem');
  // A mark (6.7) where its owner isn't known here: a tape mark.
  if (props.kind === 'mark') return t('history.aTapeMark');
  // A flag or diffusion frame by its kind and size, never the icon it was placed as (6.5 review): "a diffusion · 8×8".
  const frame = props.kind === 'flag' || props.kind === 'diffusion' ? gripFields(props) : null;
  if (frame) return aFrame(frame, unit);
  const fallback =
    props.kind === 'camera' ? CAMERA_ICON : props.kind === 'light' ? LIGHT_ICON : props.kind === 'flag' ? FLAG_ICON : props.kind === 'north' ? NORTH_ICON : props.kind === 'sun' ? SUN_ICON : DIFFUSION_ICON;
  return anIcon(icon || fallback);
}

/** A plan item's props by the Selection tile's words (6.2a). */
const PLAN_ITEM_FIELD: Readonly<Record<string, string>> = labels({
  x: 'history.field.position',
  y: 'history.field.position',
  width: 'history.field.wallLength',
  height: 'history.field.wallThickness',
  height_m: 'history.field.wallHeight',
  rotation: 'history.field.rotation',
  name: 'history.field.planName',
  // A door's or window's (6.2b).
  along_m: 'history.field.alongWall',
  width_m: 'history.field.openingWidth',
  hinge: 'history.field.hinge',
  swing: 'history.field.swing',
  wall_id: 'history.field.wall',
  // A camera's (6.4).
  body_id: 'history.field.cameraBody',
  shot_ids: 'history.field.cameraFrames',
  shown_shot_id: 'history.field.shownFrame',
  lens_mm: 'history.field.lensMm',
  lens_id: 'history.field.lensId',
  on_side: 'history.field.onSide',
  stop_at_walls: 'history.field.stopAtWalls',
  // A light's, flag's or diffusion frame's (6.5).
  gear_id: 'history.field.planGear',
  watts: 'history.field.watts',
  beam_deg: 'history.field.beam',
  // A sun path's (6.6), and its own place and date (6.5.5).
  time: 'history.field.sunTime',
  own_latitude: 'history.field.ownLatitude',
  own_longitude: 'history.field.ownLongitude',
  own_date: 'history.field.ownDate',
  // A sun path shown at the location's light reference photo's time (6.27).
  at_photo: 'history.field.atPhoto',
  // A window's sill and top (6.5.6).
  sill_height_m: 'history.field.sillHeight',
  top_height_m: 'history.field.topHeight',
  // A room's ceiling (6.5.6), its plan record's.
  ceiling_height_m: 'history.field.ceilingHeight',
  // A mark's (6.7).
  character_id: 'history.field.markCharacter',
  camera_id: 'history.field.markCamera',
  // Its place among its owner's positions (6.7 review): a key, never shown as one.
  order: 'history.field.markOrder',
  // An underlay's (6.9).
  scaled: 'history.field.underlayScaled',
  scale_m: 'history.field.underlayScaleM',
});

/** "650 W" (6.5). */
const wattsValue = (watts: number): string => t('plan.light.watts', { watts: formatNumber(watts) });
/** "40°", or "all round" for 360 (6.5). */
const beamValue = (degrees: number): string => (degrees >= 360 ? t('history.allRoundValue') : t('plan.degrees', { value: String(Math.round(degrees * 10) / 10) }));

/** A library icon's own props by the Selection tile's words (6.3); the rest are a wall's. */
const PLAN_ICON_FIELD: Readonly<Record<string, string>> = labels({
  width: 'history.field.openingWidth',
  height: 'history.field.depth',
});

/** A connector's props by the words a person uses (5.2). */
const CONNECTOR_FIELD: Readonly<Record<string, string>> = labels({
  route: 'history.field.route',
  start_head: 'history.field.startHead',
  end_head: 'history.field.endHead',
  label: 'history.field.label',
  width: 'history.field.lineWidth',
  color: 'history.field.colour',
  from: 'history.field.connectorStart',
  to: 'history.field.connectorEnd',
});

/** Tidy up's steps by what they made (5.3). */
const TIDIED = { row: 'history.boardItemsTidiedRow', column: 'history.boardItemsTidiedColumn', grid: 'history.boardItemsTidiedGrid' } as const;

/** What a board item is called in a line: "a rectangle", "a text box" (5.1a). */
const A_BOARD_ITEM: Readonly<Record<ItemKind, MessageKey>> = {
  rect: 'history.aRectangle',
  ellipse: 'history.aEllipse',
  triangle: 'history.aTriangle',
  diamond: 'history.aDiamond',
  text: 'history.aTextBox',
  sticky: 'history.aSticky',
  picture: 'history.aPicture',
  video: 'history.aVideoCard',
  link: 'history.aLinkCard',
  section: 'history.aSection',
  shot_card: 'history.aShotCard',
  scene_card: 'history.aSceneCard',
  palette_card: 'history.aPaletteCard',
  brand_card: 'history.aBrandCard',
  page: 'history.aPage',
  field_card: 'history.aFieldCard',
};

/** A field's name in a line: a custom field by its own name, a department's status by the department's. */
export const changeLabel = (change: FieldChange, around?: ReadonlyMap<string, SbdRecord>): string =>
  change.connector === true && Object.hasOwn(CONNECTOR_FIELD, change.prop)
    ? (CONNECTOR_FIELD[change.prop] ?? change.prop)
    : change.planIcon === true && Object.hasOwn(PLAN_ICON_FIELD, change.prop)
    ? (PLAN_ICON_FIELD[change.prop] ?? change.prop)
    : change.planItem === true && Object.hasOwn(PLAN_ITEM_FIELD, change.prop)
    ? (PLAN_ITEM_FIELD[change.prop] ?? change.prop)
    : change.item === true && Object.hasOwn(BOARD_ITEM_FIELD, change.prop)
    ? (BOARD_ITEM_FIELD[change.prop] ?? change.prop)
    : change.sheet === true && change.key !== undefined && SHEET_TIMES.has(change.prop)
    ? sheetTimeLabel({ ...change, key: change.key }, around)
    : change.sheet === true && change.key === undefined && Object.hasOwn(CALLSHEET_FIELD, change.prop)
    ? (CALLSHEET_FIELD[change.prop] ?? change.prop)
    : isStatus(change) || isSceneApproval(change)
    ? departmentName(change.key)
    : isClient(change)
      ? (CLIENT_FIELD[change.key] ?? t('history.client.unknownField', { field: change.key }))
      : isDeliverable(change)
        ? t('history.deliverable')
        : (change.key ?? fieldLabel(change.prop));
/**
 * A change's value. A custom field that isn't on the frame at all reads "no field", apart from an empty one (`—`):
 * putting back one takes the field off, the other keeps it.
 */
/**
 * Contact details and addresses (a location's, 3.3; call sheets treat them as private): History names the field and
 * says it was set, changed or removed, never the value, since History feeds notifications.
 */
// A location's place on the map (3.4) says where its address is, so it's kept as the address is.
// A sun path's own place (6.5.5) says where a shoot is, so it's kept as a location's place is.
// Where a scout photo was taken (6.27, its EXIF's GPS) is the same kind of place: never shown.
const PRIVATE_PROPS: ReadonlySet<string> = new Set([
  'gps_latitude',
  'gps_longitude',
  'address',
  'latitude',
  'longitude',
  'map_name',
  'contact_phone',
  'contact_email',
  'phone',
  'email',
  'hospital_address',
  'hospital_phone',
  'hospital_latitude',
  'hospital_longitude',
  'own_latitude',
  'own_longitude',
]);
const isPrivate = (change: FieldChange): boolean => change.private === true || (change.key === undefined && PRIVATE_PROPS.has(change.prop));
const privateValue = (change: FieldChange, value: JsonValue | undefined): string =>
  isBlank(value) ? '—' : !isBlank(change.before) && !isBlank(change.after) ? t('history.changed') : t('history.notShown');

/** A plan item's lengths in the unit this computer shows (3.50 m, 12' 6"), its rotation in degrees (6.2a); null for its other props. */
const PLAN_LENGTHS: ReadonlySet<string> = new Set(['x', 'y', 'width', 'height', 'height_m', 'along_m', 'width_m', 'scale_m', 'sill_height_m', 'top_height_m', 'ceiling_height_m']);
/** A door's hinge and swing (6.2b) in the Selection tile's words. */
const OPENING_WORDS: Readonly<Record<string, string>> = labels({
  'hinge:start': 'selection.hinge.start',
  'hinge:end': 'selection.hinge.end',
  'swing:left': 'selection.swing.left',
  'swing:right': 'selection.swing.right',
});
function planItemValue(change: FieldChange, value: JsonValue | undefined, unit: PlanUnit): string | null {
  if (change.planItem !== true || change.key !== undefined) return null;
  if (typeof value === 'string' && (change.prop === 'hinge' || change.prop === 'swing')) return OPENING_WORDS[`${change.prop}:${value}`] ?? null;
  // A mark's `order` (6.7 review) is a key that means nothing read aloud: only whether it has one.
  if (change.prop === 'order') return isBlank(value) ? '—' : t('history.notShown');
  if (typeof value !== 'number') return null;
  if (PLAN_LENGTHS.has(change.prop)) return formatLength(value, unit);
  if (change.prop === 'lens_mm') return t('history.mmValue', { mm: value });
  if (change.prop === 'watts') return wattsValue(value);
  if (change.prop === 'beam_deg') return beamValue(value);
  if (change.prop === 'rotation') return t('plan.degrees', { value: String(Math.round(value * 100) / 100) });
  return null;
}

/** `unit`: the plan's unit, which the History tile reads with usePlanUnit so its words follow a change of the setting. */
export const changeValue = (change: FieldChange, value: JsonValue | undefined, unit: PlanUnit = planUnitNow()): string =>
  planItemValue(change, value, unit) ??
  (isPrivate(change)
    ? privateValue(change, value)
    : isStatus(change)
    ? statusText(value, true)
    : isSceneApproval(change)
    ? sceneApprovalText(value)
    : isClient(change)
      ? clientValue(change, value, false)
      : isDeliverable(change)
        ? deliverableText(value, false)
        : change.key === undefined ? valueLabel(change.prop, value) : value === undefined ? t('history.noField') : valueLabel('', value));
/** A change's value in full, for an item's own history and its Put back: never cut short. */
export const changeText = (change: FieldChange, value: JsonValue | undefined, unit: PlanUnit = planUnitNow()): string =>
  planItemValue(change, value, unit) ??
  (isPrivate(change)
    ? privateValue(change, value)
    : isStatus(change)
    ? statusText(value)
    : isSceneApproval(change)
    ? sceneApprovalText(value)
    : isClient(change)
      ? clientValue(change, value, true)
      : isDeliverable(change)
        ? deliverableText(value, true)
        : change.key === undefined ? valueText(change.prop, value) : value === undefined ? t('history.noField') : valueText('', value));
const changeValuePart = (change: FieldChange, value: JsonValue | undefined, unit: PlanUnit): Part => {
  // A wall's length is a technical value: mono.
  const planned = planItemValue(change, value, unit);
  if (planned !== null) return { mono: planned };
  return change.key === undefined && !isPrivate(change) ? valuePart(change.prop, value) : changeValue(change, value, unit);
};

/** Props that keep another record by id, and what a step calls it when that record can't be named. */
const KEPT_BY_ID: ReadonlyMap<string, MessageKey> = new Map<string, MessageKey>([
  ['location_id', 'history.aLocation'],
  ['cast_id', 'history.aPerson'],
  ['shoot_day_id', 'history.aShootDay'],
  ['setup_id', 'history.aSetup'],
  ['lens_id', 'history.aLens'],
  ['room_id', 'history.aRoom'],
  // A door's or window's wall (6.2b): never shown by its id.
  ['wall_id', 'history.aWall'],
  // A camera's body and the frame its cone draws (6.4).
  ['body_id', 'history.aCameraBody'],
  ['shown_shot_id', 'history.aFrame'],
  // A light's, flag's or diffusion frame's gear item (6.5).
  ['gear_id', 'history.aGearItem'],
  // A file's folder (D.7).
  ['folder_id', 'history.aFolder'],
]);

/** A setup as History names one (6.0), by its name: its number is its place among the scene's setups now, not then. */
export function setupName(record: SbdRecord): string {
  const name = typeof record.props.name === 'string' ? record.props.name.trim() : '';
  return name === '' ? t('history.aSetup') : t('history.setupCalled', { name });
}

/**
 * What an item's own history calls a record a frame or a scene keeps by id (`location_id`, `shoot_day_id`,
 * `setup_id`), as the board has it now; null when it has no name to give.
 */
export function namedById(record: SbdRecord | undefined): string | null {
  // A shoot day (3.7) by its date, as History names one.
  if (record?.type === 'shoot_day') return dayDateLabel(shootDayFields(record.props).date) || t('history.undatedDay');
  if (record?.type === 'setup') return setupName(record);
  // A room (6.2a) by its name, as a location is.
  if (record?.type === 'plan') return typeof record.props.name === 'string' && record.props.name.trim() !== '' ? record.props.name.trim() : null;
  return record?.type === 'location' && typeof record.props.name === 'string' && record.props.name !== '' ? record.props.name : null;
}

const SENSOR_PICK = new Set(['sensor_mode', 'sensor_width_mm', 'sensor_height_mm', 'focal_equivalent']);

/**
 * The steps of 6.1's bodies and lenses that change more than one prop at once, each in one line: a frame's lens
 * picked (its focal length with it), an item made a body (its letter with it), a recording mode picked from the table,
 * a lens's range. Null for any other step.
 */
function cameraGearLine(op: LoggedOp, around: ReadonlyMap<string, SbdRecord>): Part[] | null {
  const { before, after } = op;
  if (!before || !after) return null;
  const changed = changedProps(before, after);
  if (changed.length === 0) return null;
  const who = capitalise(nameOf(after, around));
  if (after.type === 'shot' && changed.includes('lens_id') && changed.every((prop) => prop === 'lens_id' || prop === 'lens_mm')) {
    const id = after.props.lens_id;
    if (typeof id !== 'string' || id === '') return line('history.lensCleared', { who });
    const lens = around.get(id);
    const name = lens ? nameOf(lens) : t('history.aLens');
    // The focal length too when the pick changed it (a prime's own, a zoom's nearer end).
    const mm = after.props.lens_mm;
    if (changed.includes('lens_mm') && typeof mm === 'number') return line('history.lensPickedAt', { who, lens: name, mm: { mono: t('history.mmValue', { mm }) } });
    return line('history.lensPicked', { who, lens: name });
  }
  if (after.type !== 'gear_item') return null;
  if (changed.includes('kind') && changed.every((prop) => prop === 'kind' || prop === 'camera_letter')) {
    return line('history.gearKindChange', { who }, { kind: GEAR_KIND_LABEL[gearKind(after.props)] });
  }
  if (changed.length > 1 && changed.every((prop) => SENSOR_PICK.has(prop))) {
    const mode = typeof after.props.sensor_mode === 'string' ? modeLabel(after.props.sensor_mode) : '—';
    const [width, height] = [after.props.sensor_width_mm, after.props.sensor_height_mm];
    const size = typeof width === 'number' && typeof height === 'number' ? t('history.sensorSize', { width, height }) : '—';
    return line('history.sensorModePicked', { who, size: { mono: size } }, { mode });
  }
  if (changed.length > 1 && changed.every((prop) => prop === 'focal_min_mm' || prop === 'focal_max_mm')) {
    return line('history.lensRange', { who, range: { mono: focalLabel(lensFields(after.props).range) || '—' } });
  }
  return null;
}

/**
 * The one lens update of a step that changed a lens's range and, beside it, only plan cameras' `lens_mm` (the cameras
 * lensRangeChange brings inside the new range); null for any other step.
 */
function rangeBesideCameras(updates: readonly LoggedOp[]): LoggedOp | null {
  const lenses = updates.filter((op) => op.after?.type === 'gear_item');
  const lens = lenses.length === 1 ? lenses[0] : undefined;
  if (!lens?.before || !lens.after || lenses.length === updates.length) return null;
  if (!changedProps(lens.before, lens.after).every((prop) => prop === 'focal_min_mm' || prop === 'focal_max_mm')) return null;
  const clamped = updates.every(
    (op) => op === lens || (op.before?.type === 'plan_item' && op.after?.props.kind === 'camera' && changedProps(op.before, op.after).every((prop) => prop === 'lens_mm')),
  );
  return clamped ? lens : null;
}

/** A room as History names one (6.2a): by its name as the step left it. */
function roomName(record: SbdRecord | null | undefined): string {
  const name = typeof record?.props.name === 'string' ? record.props.name.trim() : '';
  return name === '' ? t('history.aRoom') : t('history.roomCalled', { name });
}

/**
 * One line for a plan's step (6.2a), or null when the step isn't only a plan's: a room started (with its scene's
 * `room_id`) or renamed; walls drawn, moved, turned, resized, changed, reordered, deleted or restored, counted.
 */
function planLine(opsIn: readonly LoggedOp[], around: ReadonlyMap<string, SbdRecord>, unit: PlanUnit): Line | null {
  // An underlay's picture (6.9) is written with its underlay, which is the news: a room copied with its underlays reads
  // as a room copied.
  const pictures = underlayPictureOps(opsIn, around);
  const ops = pictures.size > 0 && pictures.size < opsIn.length ? opsIn.filter((op) => !pictures.has(op)) : opsIn;
  const record = (op: LoggedOp) => op.after ?? op.before;
  const isPlan = (op: LoggedOp) => record(op)?.type === 'plan' || record(op)?.type === 'plan_item';
  const roomLink = (op: LoggedOp) =>
    op.kind === 'update' && op.before?.type === 'scene' && op.after !== null && changedProps(op.before, op.after).every((prop) => prop === 'room_id');
  const isOpeningOp = (op: LoggedOp) => record(op)?.type === 'plan_item' && (record(op)?.props.kind === 'door' || record(op)?.props.kind === 'window');
  // The doors and windows a scene had in its old room's walls at its own level, gone to the Trash as it left the room
  // (6.2b review): said after the step's own line.
  const strandedIn = (roomId: string | null) => ops.filter((op) => op.kind === 'trash' && isOpeningOp(op) && record(op)?.parentId !== roomId).length;
  const withStranded = (said: Line, count: number): Line => (count === 0 ? said : [...said, tn('history.strandedTrashed', count)]);
  // A scene set in a room already drawn (6.2b): its `room_id` alone, with any of its own openings in the old room trashed.
  const link = ops.find(roomLink);
  if (link && ops.every((op) => op === link || (op.kind === 'trash' && isOpeningOp(op)))) {
    const scene = record(link);
    const roomId = scene?.props.room_id;
    const room = typeof roomId === 'string' ? (around.get(roomId) ?? null) : null;
    return withStranded(line('history.roomChosen', { scene: nameOf(scene, around) }, { name: roomName(room) }), strandedIn(null));
  }
  if (!ops.some(isPlan)) return null;
  if (!ops.every((op) => isPlan(op) || roomLink(op))) return null;
  const items = withoutRenumbering(ops.filter((op) => record(op)?.type === 'plan_item'));
  // Items made by a copy (a setup's or a room's) say what they were copied from; ones put in by hand don't (6.2b review).
  const created = items.filter((op) => op.kind === 'create');
  const copies = created.length > 0 && created.every((op) => typeof op.after?.props.copied_from === 'string');
  const started = ops.find((op) => op.kind === 'create' && op.after?.type === 'plan' && op.after.props.kind === 'room');
  if (started) {
    const scene = link ? record(link) : null;
    // A room made with copied items in it is a separate copy of another (6.2b).
    if (copies) return line('history.roomCopied', { scene: nameOf(scene, around) }, { name: roomName(started.after) });
    return withStranded(line('history.roomStarted', { scene: nameOf(scene, around) }, { name: roomName(started.after) }), strandedIn(started.recordId));
  }
  // A room's ceiling height (6.5.6), its only change: said as that, never as a rename.
  const ceiling = ops.find((op) => op.kind === 'update' && op.before?.type === 'plan' && op.after !== null && changedProps(op.before, op.after).every((prop) => prop === 'ceiling_height_m'));
  if (ceiling?.before && ops.length === 1) return [t('history.roomCeilingChanged', { name: roomName(ceiling.before) })];
  const renamed = ops.find((op) => op.kind === 'update' && op.before?.type === 'plan' && op.after !== null);
  if (renamed?.before && renamed.after) {
    const name = typeof renamed.after.props.name === 'string' ? renamed.after.props.name.trim() : '';
    return [t('history.roomRenamed', { from: roomName(renamed.before), name })];
  }
  // A room deleted or restored with its items (6.2b: Delete room).
  const roomGone = ops.find((op) => (op.kind === 'trash' || op.kind === 'restore') && record(op)?.type === 'plan');
  if (roomGone) {
    const said = [t(roomGone.kind === 'trash' ? 'history.roomDeleted' : 'history.roomRestored', { name: roomName(record(roomGone)) })];
    return roomGone.kind === 'trash' ? withStranded(said, strandedIn(roomGone.recordId)) : said;
  }
  const n = new Set(items.map((op) => op.recordId)).size;
  if (n === 0) return null;
  const all = (kind: LoggedOp['kind']) => items.every((op) => op.kind === kind);
  const planKindOf = (id: string | null | undefined): unknown => {
    if (!id) return undefined;
    const made = ops.find((op) => op.recordId === id && op.after?.type === 'plan');
    return (made?.after ?? around.get(id))?.props.kind;
  };
  // Marks (6.7): placed, given to someone, moved earlier or later, a next position; a camera with its later positions.
  const marked = markLine(items, around, unit);
  if (marked) return marked;
  // Moved to another plan (6.2b): into one setup's own, or back to every setup.
  const moves = items.filter((op) => op.kind === 'move' && op.before && op.after && op.before.parentId !== op.after.parentId);
  const rewalled = items.some((op) => op.kind === 'update' && op.before && op.after && changedProps(op.before, op.after).includes('wall_id'));
  if (moves.length > 0 && !rewalled && items.every((op) => op.kind === 'move' || op.kind === 'update')) {
    const intoSetup = moves.every((op) => planKindOf(op.after?.parentId) === 'setup');
    return [tn(intoSetup ? 'history.toSetupOnly' : 'history.backToEverySetup', moves.length)];
  }
  // Copied from another setup (6.2b): items made in a setup's own plan, each from the item it was copied from.
  if (all('create') && copies && items.every((op) => planKindOf(op.after?.parentId) === 'setup')) return [tn('history.setupCopied', n)];
  // Doors and windows (6.2b), named as what they are; a wall's openings that go and come back with it aren't counted.
  const kinds = new Set(items.map((op) => record(op)?.props.kind));
  const openingOnly = [...kinds].every((kind) => kind === 'door' || kind === 'window');
  if (openingOnly) {
    const mixed = kinds.size > 1;
    const one = mixed ? 'history.anOpening' : kinds.has('door') ? 'history.aDoor' : 'history.aWindow';
    const many = mixed ? 'history.openingsNoun' : kinds.has('door') ? 'history.doorsNoun' : 'history.windowsNoun';
    const say = (base: Parameters<typeof tn>[0]) => [tn(base, n, { what: t(n === 1 ? one : many) })];
    if (all('create')) return say('history.openingsPlaced');
    if (all('trash')) return say('history.openingsDeleted');
    if (all('restore')) return say('history.openingsRestored');
    if (!items.every((op) => op.kind === 'update' || op.kind === 'move')) return null;
    const props = new Set(items.flatMap((op) => (op.before && op.after ? changedProps(op.before, op.after) : [])));
    const only = (allowed: readonly string[]) => props.size > 0 && [...props].every((prop) => allowed.includes(prop));
    if (only(['along_m', 'wall_id'])) return say('history.openingsMoved');
    if (only(['width_m', 'along_m'])) return say('history.openingsResized');
    if (only(['hinge', 'swing'])) return say('history.openingsFlipped');
    return say('history.openingsChanged');
  }
  // Library icons (6.3), named as what they are: "Placed a sofa in Diner"; several, or mixed with walls, counted.
  if ([...kinds].some((kind) => BOXED_KINDS.has(kind))) return northSunLine(items, around) ?? cameraLine(items, around) ?? lightLine(items, unit) ?? iconLine(items, n, around, unit);
  // Underlays and measures with other kinds (6.9; on their own, underlayMeasureLine says them): counted as plan items.
  if (kinds.has('underlay') || kinds.has('measure')) return iconLine(items, Math.max(2, n), around, unit);
  const walls = items.filter((op) => record(op)?.props.kind === 'wall');
  const w = new Set(walls.map((op) => op.recordId)).size;
  if (all('create')) return [tn('history.wallsDrawn', w > 0 ? w : n)];
  if (all('trash')) return [tn('history.wallsDeleted', w > 0 ? w : n)];
  if (all('restore')) return [tn('history.wallsRestored', w > 0 ? w : n)];
  if (all('move')) return [tn('history.planItemsReordered', n)];
  if (!all('update')) return null;
  // A wall resized from its start keeps its doors and windows where they were (their `along_m` in the same step): the
  // step is the wall's.
  const keptOpenings = w > 0 && items.every((op) => record(op)?.props.kind === 'wall' || (isOpeningOp(op) && op.before && op.after && changedProps(op.before, op.after).every((prop) => prop === 'along_m')));
  const counted = keptOpenings ? walls : items;
  const m = keptOpenings ? w : n;
  const props = new Set(counted.flatMap((op) => (op.before && op.after ? changedProps(op.before, op.after) : [])));
  const only = (allowed: readonly string[]) => props.size > 0 && [...props].every((prop) => allowed.includes(prop));
  if (only(['x', 'y'])) return [tn('history.wallsMoved', m)];
  if (props.has('rotation') && only(['x', 'y', 'rotation'])) return [tn('history.wallsRotated', m)];
  if (only(['x', 'y', 'width', 'height', 'rotation'])) return [tn('history.wallsResized', m)];
  return [tn('history.wallsChanged', m)];
}

/** The ops of a step that are underlays' pictures (6.9): `media` records whose parent is an underlay, in the step or known then. */
function underlayPictureOps(ops: readonly LoggedOp[], around: ReadonlyMap<string, SbdRecord>): Set<LoggedOp> {
  const record = (op: LoggedOp) => op.after ?? op.before;
  const underlays = new Set(ops.flatMap((op) => (record(op)?.type === 'plan_item' && record(op)?.props.kind === 'underlay' ? [op.recordId] : [])));
  return new Set(
    ops.filter((op) => {
      const r = record(op);
      if (r?.type !== 'media' || r.parentId === null) return false;
      return underlays.has(r.parentId) || around.get(r.parentId)?.props.kind === 'underlay';
    }),
  );
}

/**
 * A step of the room's underlays alone, or its measures alone (6.9), or null: an underlay added (in the room named),
 * set to scale ("Set the underlay's scale: 3.50 m between the points"), moved, turned, resized, deleted or restored;
 * measures drawn, changed, deleted or restored, counted. Its picture's record is written with an underlay, never news.
 */
function underlayMeasureLine(ops: readonly LoggedOp[], around: ReadonlyMap<string, SbdRecord>, unit: PlanUnit): Line | null {
  const record = (op: LoggedOp) => op.after ?? op.before;
  const pictures = underlayPictureOps(ops, around);
  const items = ops.filter((op) => !pictures.has(op));
  if (items.length === 0 || !items.every((op) => record(op)?.type === 'plan_item')) return null;
  const kinds = new Set(items.map((op) => record(op)?.props.kind));
  if (kinds.size !== 1) return null;
  // A copy (items carrying `copied_from`: a setup's copied from another) or a move into another plan ("This setup only",
  // back to every setup) is the plan's line, whatever the items are (6.9 review, L9).
  const copied = items.some((op) => op.kind === 'create' && typeof op.after?.props.copied_from === 'string');
  const moved = items.some((op) => op.kind === 'move' && !!op.before && !!op.after && op.before.parentId !== op.after.parentId);
  if (copied || moved) return null;
  const all = (kind: LoggedOp['kind']) => items.every((op) => op.kind === kind);
  const n = new Set(items.map((op) => op.recordId)).size;
  if (kinds.has('measure')) {
    if (all('create')) return [tn('history.measuresDrawn', n)];
    if (all('trash')) return [tn('history.measuresDeleted', n)];
    if (all('restore')) return [tn('history.measuresRestored', n)];
    return [tn('history.measuresChanged', n)];
  }
  if (!kinds.has('underlay')) return null;
  if (n > 1) {
    if (all('create')) return [tn('history.underlaysAdded', n)];
    if (all('trash')) return [tn('history.underlaysDeleted', n)];
    if (all('restore')) return [tn('history.underlaysRestored', n)];
    return [tn('history.underlaysChanged', n)];
  }
  const [first] = items;
  if (!first) return null;
  if (all('create')) {
    const plan = first.after?.parentId ? around.get(first.after.parentId) : undefined;
    const fields = plan?.type === 'plan' ? planFields(plan.props) : null;
    return fields?.kind === 'room' && fields.name !== '' ? [t('history.underlayAddedIn', { room: fields.name })] : [t('history.underlayAdded')];
  }
  if (all('trash')) return [t('history.underlayDeleted')];
  if (all('restore')) return [t('history.underlayRestored')];
  if (all('move')) return [tn('history.planItemsReordered', 1)];
  if (!all('update')) return [t('history.underlayChanged')];
  const props = new Set(items.flatMap((op) => (op.before && op.after ? changedProps(op.before, op.after) : [])));
  const only = (allowed: readonly string[]) => props.size > 0 && [...props].every((prop) => allowed.includes(prop));
  const distance = items.at(-1)?.after?.props.scale_m;
  if ((props.has('scaled') || props.has('scale_m')) && typeof distance === 'number') return line('history.underlayScaled', { distance: { mono: formatLength(distance, unit) } });
  if (only(['x', 'y'])) return [t('history.underlayMoved')];
  if (props.has('rotation') && only(['x', 'y', 'rotation'])) return [t('history.underlayTurned')];
  if (only(['x', 'y', 'width', 'height', 'rotation'])) return [t('history.underlayResized')];
  return [t('history.underlayChanged')];
}

/** Whether an op only changed a mark's `order`. */
const orderOnlyOp = (op: LoggedOp): boolean =>
  op.kind === 'update' && !!op.before && !!op.after && op.after.props.kind === 'mark' && changedProps(op.before, op.after).every((prop) => prop === 'order');

/**
 * A step's plan ops without the marks given a sound `order` along the way (6.7 second review, L5: soundOrders gives an
 * owner's marks without one, or sharing one, theirs in the same group as the edit that needs them). The step reads as
 * that edit: "Added a next position for ANA", never "Reordered 3 plan items". A mark renumbered so is an `order`-only
 * update with no other op in the step; when the whole step is such updates (Earlier or Later), the mark moved is the
 * last op's, written after the others.
 */
function withoutRenumbering(items: readonly LoggedOp[]): LoggedOp[] {
  if (!items.some(orderOnlyOp)) return [...items];
  if (items.every(orderOnlyOp)) {
    const moved = items.at(-1)?.recordId;
    return items.filter((op) => op.recordId === moved);
  }
  const ops = new Map<string, number>();
  for (const op of items) ops.set(op.recordId, (ops.get(op.recordId) ?? 0) + 1);
  return items.filter((op) => !orderOnlyOp(op) || (ops.get(op.recordId) ?? 0) > 1);
}

/** Who a mark is for in a step (6.7), as it was then: a character by name, a camera as what it is; null for neither. */
function markWho(props: Props, around: ReadonlyMap<string, SbdRecord>, unit: PlanUnit): Part | null {
  const camera = typeof props.camera_id === 'string' ? around.get(props.camera_id) : undefined;
  if (camera) return aBoxed(camera.props, unit);
  const character = typeof props.character_id === 'string' ? around.get(props.character_id) : undefined;
  if (character) return nameOf(character, around);
  return null;
}

/** What a mark is called in a step (6.7): "ANA's mark", "a position of a dolly track", "a tape mark". */
function aMark(props: Props, around: ReadonlyMap<string, SbdRecord>, unit: PlanUnit): string {
  const camera = typeof props.camera_id === 'string' ? around.get(props.camera_id) : undefined;
  if (camera) return t('history.aCameraPosition', { camera: aBoxed(camera.props, unit) });
  const character = typeof props.character_id === 'string' ? around.get(props.character_id) : undefined;
  const name = typeof character?.props.name === 'string' ? character.props.name.trim() : '';
  return character && name !== '' ? t('history.aMarkOf', { name }) : t('history.aTapeMark');
}

/**
 * A step of marks (6.7), or null for one the plan's other lines say: one mark placed (a character's, a next position
 * for a character or a camera, a tape mark), given to someone or made plain, moved earlier or later among its owner's
 * positions, deleted or restored; a camera deleted or restored with its later positions, as the camera's step. A move
 * into one setup's plan or back, alone, is "This setup only"'s line.
 */
function markLine(items: readonly LoggedOp[], around: ReadonlyMap<string, SbdRecord>, unit: PlanUnit): Line | null {
  const record = (op: LoggedOp) => op.after ?? op.before;
  const marks = items.filter((op) => record(op)?.props.kind === 'mark');
  if (marks.length === 0) return null;
  const others = items.filter((op) => !marks.includes(op));
  if (others.length > 0) {
    // Cameras to the Trash, or back, with their later positions: the cameras' step, the marks that went or came with
    // them not counted as items of their own (6.7 review, L7: "Deleted 2 cameras", never "Deleted 5 plan items").
    const kind = others[0]?.kind;
    if ((kind !== 'trash' && kind !== 'restore') || !items.every((op) => op.kind === kind)) return null;
    const cameras = new Set(others.flatMap((op) => (record(op)?.props.kind === 'camera' ? [op.recordId] : [])));
    const withCamera = (op: LoggedOp) => {
      const id = record(op)?.props.camera_id;
      return typeof id === 'string' && cameras.has(id);
    };
    if (cameras.size === 0 || !marks.some(withCamera)) return null;
    const counted = new Set(items.filter((op) => !marks.includes(op) || !withCamera(op)).map((op) => op.recordId));
    if (counted.size === 1 && cameras.size === 1) {
      const camera = others.find((op) => cameras.has(op.recordId));
      return [t(kind === 'trash' ? 'history.iconDeleted' : 'history.iconRestored', { what: aBoxed((camera && record(camera)?.props) ?? {}, unit) })];
    }
    const onlyCameras = [...counted].every((id) => cameras.has(id));
    if (onlyCameras) return [tn(kind === 'trash' ? 'history.camerasDeleted' : 'history.camerasRestored', counted.size)];
    return [tn(kind === 'trash' ? 'history.planItemsDeleted' : 'history.planItemsRestored', counted.size)];
  }
  // Earlier or Later (6.7 review): only the mark's `order` changed (the others renumbered along the way are left out
  // by withoutRenumbering).
  const orderOnly = marks.every((op) => op.kind === 'update' && op.before && op.after && changedProps(op.before, op.after).every((prop) => prop === 'order'));
  const ids = new Set(marks.map((op) => op.recordId));
  if (ids.size !== 1) return null;
  const first = marks[0];
  const last = marks.at(-1);
  const after = last?.after ?? null;
  const before = first?.before ?? null;
  const now = after ?? before;
  if (!first || !now) return null;
  const who = (props: Props) => markWho(props, around, unit) ?? t('history.aTapeMark');
  if (marks.every((op) => op.kind === 'create') && after) {
    if (after.props.icon === NEXT_POSITION_ICON && markWho(after.props, around, unit) !== null) return line('history.nextPositionFor', { who: who(after.props) });
    const named = markWho(after.props, around, unit);
    if (named !== null) return line('history.markPlacedFor', { name: named });
    return [t('history.iconPlaced', { what: t('history.aTapeMark') })];
  }
  if (marks.every((op) => op.kind === 'trash')) return [t('history.iconDeleted', { what: aMark(now.props, around, unit) })];
  if (marks.every((op) => op.kind === 'restore')) return [t('history.iconRestored', { what: aMark(now.props, around, unit) })];
  // Earlier or later among its owner's positions: a move within its own plan, its sort key alone changed.
  if (marks.every((op) => op.kind === 'move') && before && after) {
    if (before.parentId !== after.parentId) return null;
    return line(after.sortKey < before.sortKey ? 'history.positionEarlier' : 'history.positionLater', { who: who(after.props) });
  }
  if (!before || !after) return null;
  const changed = marks.flatMap((op) => (op.before && op.after ? changedProps(op.before, op.after) : []));
  if (changed.includes('character_id') || changed.includes('camera_id')) {
    const to = markWho(after.props, around, unit);
    return to === null ? [t('history.markMadePlain')] : line('history.markGiven', { who: to });
  }
  if (orderOnly && changed.length > 0) {
    // The last op's before: a mark given a sound `order` first, then moved, moved from that one.
    const from = last?.before ?? before;
    const was = typeof from.props.order === 'string' ? from.props.order : null;
    const now = typeof after.props.order === 'string' ? after.props.order : null;
    return line(was !== null && now !== null && now < was ? 'history.positionEarlier' : 'history.positionLater', { who: who(after.props) });
  }
  if (!marks.every((op) => op.kind === 'update')) return null;
  return iconLine(marks, 1, around, unit, aMark(after.props, around, unit));
}

/**
 * A step of library icons (6.3), or of icons with walls, doors and windows: one icon by what it is ("Placed a sofa in
 * Diner", the room named when it went into one), several counted as plan items. `named` says what one item is in place
 * of its icon's words (a mark, 6.7).
 */
function iconLine(items: readonly LoggedOp[], n: number, around: ReadonlyMap<string, SbdRecord>, unit: PlanUnit, named?: string): Line {
  const record = (op: LoggedOp) => op.after ?? op.before;
  const all = (kind: LoggedOp['kind']) => items.every((op) => op.kind === kind);
  const props = new Set(items.flatMap((op) => (op.before && op.after ? changedProps(op.before, op.after) : [])));
  const only = (allowed: readonly string[]) => props.size > 0 && [...props].every((prop) => allowed.includes(prop));
  const first = items[0] ? record(items[0]) : null;
  if (n > 1 || !first || !BOXED_KINDS.has(first.props.kind)) {
    if (all('create')) return [tn('history.planItemsPlaced', n)];
    if (all('trash')) return [tn('history.planItemsDeleted', n)];
    if (all('restore')) return [tn('history.planItemsRestored', n)];
    if (all('move')) return [tn('history.planItemsReordered', n)];
    if (!all('update')) return [tn('history.planItemsChanged', n)];
    if (only(['x', 'y', 'along_m', 'wall_id'])) return [tn('history.planItemsMoved', n)];
    if (props.has('rotation') && only(['x', 'y', 'rotation', 'along_m'])) return [tn('history.planItemsTurned', n)];
    if (only(['x', 'y', 'width', 'height', 'rotation', 'along_m', 'width_m'])) return [tn('history.planItemsResized', n)];
    return [tn('history.planItemsChanged', n)];
  }
  const what = named ?? aBoxed(first.props, unit);
  if (all('create')) {
    const plan = first.parentId ? around.get(first.parentId) : undefined;
    const fields = plan?.type === 'plan' ? planFields(plan.props) : null;
    return fields?.kind === 'room' && fields.name !== '' ? [t('history.iconPlacedIn', { what, room: fields.name })] : [t('history.iconPlaced', { what })];
  }
  if (all('trash')) return [t('history.iconDeleted', { what })];
  if (all('restore')) return [t('history.iconRestored', { what })];
  if (all('move')) return [tn('history.planItemsReordered', 1)];
  if (!all('update')) return [t('history.iconChanged', { what })];
  if (only(['name'])) {
    const name = typeof first.props.name === 'string' ? first.props.name.trim() : '';
    return [name === '' ? t('history.iconUnnamed', { what }) : t('history.iconNamed', { what, name })];
  }
  if (only(['x', 'y'])) return [t('history.iconMoved', { what })];
  if (props.has('rotation') && only(['x', 'y', 'rotation'])) return [t('history.iconTurned', { what })];
  if (only(['x', 'y', 'width', 'height', 'rotation'])) return [t('history.iconResized', { what })];
  return [t('history.iconChanged', { what })];
}

/**
 * A light's, flag's or diffusion frame's own step (6.5), or null for one iconLine says: its gear item picked or taken
 * off, its watts typed or taken off, its beam changed. One item, one prop.
 */
function lightLine(items: readonly LoggedOp[], unit: PlanUnit): Line | null {
  const [op] = items;
  if (items.length !== 1 || op?.kind !== 'update' || !op.before || !op.after) return null;
  const kind = op.after.props.kind;
  if (kind !== 'light' && kind !== 'flag' && kind !== 'diffusion') return null;
  const props = changedProps(op.before, op.after);
  if (props.length !== 1) return null;
  const what = aBoxed(op.after.props, unit);
  const value = op.after.props[props[0] ?? ''];
  if (props[0] === 'gear_id') return line(typeof value === 'string' ? 'history.planGearPicked' : 'history.planGearRemoved', { what });
  if (props[0] === 'watts') return typeof value === 'number' ? line('history.lightWattsTyped', { what, watts: { mono: wattsValue(value) } }) : line('history.lightWattsRemoved', { what });
  if (props[0] === 'beam_deg' && typeof value === 'number') return line('history.lightBeamChanged', { what, beam: { mono: beamValue(value) } });
  if (props[0] === 'stop_at_walls' && kind === 'light') return line(value === false ? 'history.noLongerStopsAtWalls' : 'history.stopsAtWalls', { what });
  return null;
}

/**
 * The room's north's or a sun path's own step (6.6), or null for one iconLine says: north placed (in the room named) or
 * turned, "Turned the room's north to 35°"; a sun path placed, or its time set. One item.
 */
function northSunLine(items: readonly LoggedOp[], around: ReadonlyMap<string, SbdRecord>): Line | null {
  const [op] = items;
  if (items.length !== 1 || !op) return null;
  const record = op.after ?? op.before;
  const kind = record?.props.kind;
  if (kind !== 'north' && kind !== 'sun') return null;
  if (op.kind === 'create' && op.after) {
    if (kind === 'sun') return [t('history.sunPlaced')];
    const plan = op.after.parentId ? around.get(op.after.parentId) : undefined;
    const fields = plan?.type === 'plan' ? planFields(plan.props) : null;
    return fields?.kind === 'room' && fields.name !== '' ? [t('history.northPlacedIn', { room: fields.name })] : [t('history.northPlaced')];
  }
  if (op.kind !== 'update' || !op.before || !op.after) return null;
  const props = changedProps(op.before, op.after);
  const value = (prop: string) => op.after?.props[prop];
  const rotation = value('rotation');
  // A turn about its middle (handles or keys) may write its place too; only its rotation is the room's north.
  if (kind === 'north' && props.includes('rotation') && props.every((prop) => prop === 'rotation' || prop === 'x' || prop === 'y') && typeof rotation === 'number') {
    return line('history.northTurned', { degrees: { mono: t('plan.degrees', { value: String(Math.round(rotation * 100) / 100) }) } });
  }
  const time = value('time');
  if (kind === 'sun' && props.length === 1 && props[0] === 'time' && typeof time === 'string') return line('history.sunTimeSet', { time: { mono: time } });
  return null;
}

/** The ids a camera's step put in its `shot_ids` and took out (6.4). */
function linkedIds(op: LoggedOp): { added: string[]; removed: string[] } {
  const ids = (r: SbdRecord | null) => (r && Array.isArray(r.props.shot_ids) ? r.props.shot_ids.filter((id): id is string => typeof id === 'string') : []);
  const was = ids(op.before);
  const now = ids(op.after);
  return { added: now.filter((id) => !was.includes(id)), removed: was.filter((id) => !now.includes(id)) };
}

/**
 * A camera's own step (6.4), or null for one iconLine says: a frame linked (taken from another camera in the same step
 * when it had one), unlinked or shown; its body changed; set on its side or upright; a lens typed on it, or taken off
 * so it uses its frame's.
 */
function cameraLine(items: readonly LoggedOp[], around: ReadonlyMap<string, SbdRecord>): Line | null {
  if (items.length === 0 || !items.every((op) => op.kind === 'update' && op.before && op.after && op.after.props.kind === 'camera')) return null;
  const props = new Set(items.flatMap((op) => (op.before && op.after ? changedProps(op.before, op.after) : [])));
  const only = (allowed: readonly string[]) => props.size > 0 && [...props].every((prop) => allowed.includes(prop));
  const frame = (id: string | undefined): Part => {
    const shot = id ? around.get(id) : undefined;
    return shot ? nameOf(shot) : t('history.aFrame');
  };
  const cameraOf = (op: LoggedOp): Part => anIcon(iconIdOf(op.after?.props ?? {}) || CAMERA_ICON);
  if (only(['shot_ids', 'shown_shot_id'])) {
    const linked = items.find((op) => linkedIds(op).added.length > 0);
    if (linked) return line('history.cameraFrameLinked', { frame: frame(linkedIds(linked).added[0]), camera: cameraOf(linked) });
    const unlinked = items.find((op) => linkedIds(op).removed.length > 0);
    if (unlinked) return line('history.cameraFrameUnlinked', { frame: frame(linkedIds(unlinked).removed[0]), camera: cameraOf(unlinked) });
    const shown = items[0];
    const id = shown?.after?.props.shown_shot_id;
    if (shown && typeof id === 'string') return line('history.cameraFrameShown', { frame: frame(id), camera: cameraOf(shown) });
    return null;
  }
  const [op] = items;
  if (items.length !== 1 || !op?.after) return null;
  const camera = cameraOf(op);
  if (only(['body_id'])) return line('history.cameraBodyChanged', { camera });
  if (only(['on_side'])) return line(op.after.props.on_side === true ? 'history.cameraOnSide' : 'history.cameraUpright', { camera });
  if (only(['stop_at_walls'])) return line(op.after.props.stop_at_walls === false ? 'history.noLongerStopsAtWalls' : 'history.stopsAtWalls', { what: camera });
  if (only(['lens_mm', 'lens_id'])) {
    const mm = op.after.props.lens_mm;
    if (typeof mm === 'number') return line('history.cameraLensTyped', { camera, lens: { mono: t('lens.prime', { mm }) } });
    const frames = Array.isArray(op.after.props.shot_ids) && op.after.props.shot_ids.length > 0;
    return line(frames ? 'history.cameraUsesFrameLens' : 'history.cameraLensRemoved', { camera });
  }
  return null;
}

/** How a record is named in a step: a frame by its number, a scene by its slate label. */
function nameOf(record: SbdRecord | null, around: ReadonlyMap<string, SbdRecord> = new Map(), unit: PlanUnit = planUnitNow()): Part {
  if (!record) return t('history.anItem');
  switch (record.type) {
    case 'shot': {
      const number = shotFields(record.props).number;
      return number ? { mono: number } : t('history.aFrame');
    }
    case 'scene':
      return { mono: sceneLabel(sceneFields(record.props).number) };
    case 'note':
      return t('history.aNote');
    case 'location':
      return typeof record.props.name === 'string' ? record.props.name : t('history.aLocation');
    case 'character':
      return typeof record.props.name === 'string' ? record.props.name : t('history.aCharacter');
    case 'person':
      return typeof record.props.name === 'string' && record.props.name !== '' ? record.props.name : t('history.aPerson');
    case 'gear_item':
      return typeof record.props.name === 'string' && record.props.name !== '' ? record.props.name : t('history.aGearItem');
    case 'setup':
      return setupName(record);
    case 'shoot_day': {
      // By its date (3.7); its number belongs to the order the days are in now.
      const date = dayDateLabel(shootDayFields(record.props).date);
      return date || t('history.undatedDay');
    }
    case 'callsheet': {
      // By its day, as the step left it (`around`): "Call sheet · Mon, Nov 16".
      const day = record.parentId ? around.get(record.parentId) : undefined;
      return day ? t('history.callsheetOf', { day: dayDateLabel(shootDayFields(day.props).date) || t('history.undatedDay') }) : t('history.aCallsheet');
    }
    case 'plan':
      return roomName(record);
    case 'plan_item':
      // A library icon (6.3) by what it is: "a sofa".
      if (record.props.kind === 'icon') return iconIdOf(record.props) !== '' ? anIcon(iconIdOf(record.props)) : t('history.aPlanItem');
      if (BOXED_KINDS.has(record.props.kind)) return aBoxed(record.props, unit);
      return t(record.props.kind === 'door' ? 'history.aDoor' : record.props.kind === 'window' ? 'history.aWindow' : 'history.aWall');
    case 'board':
      return boardTitle(record);
    case 'board_item': {
      const fields = itemFields(record.props);
      const kind = fields?.kind;
      if (!kind && isConnector(record)) return t('history.aConnector');
      // A live card (5.4) is named by the frame or scene it shows, as it was then (`around`): "shot card 4A".
      if (fields?.kind === 'shot_card') {
        const shot = around.get(fields.shotId);
        const number = shot ? shotFields(shot.props).number : '';
        if (number !== '') return t('history.shotCardNumbered', { number });
      }
      if (fields?.kind === 'scene_card' || fields?.kind === 'palette_card') {
        const scene = around.get(fields.sceneId);
        if (scene) return t(fields.kind === 'scene_card' ? 'history.sceneCardNamed' : 'history.paletteCardNamed', { name: sceneLabel(sceneFields(scene.props).number) });
      }
      // A deck's page is named by its name (5.5) and a field card by its field.
      if (fields?.kind === 'page' && fields.name.trim() !== '') return t('history.pageNamed', { name: fields.name.trim() });
      if (fields?.kind === 'field_card' && fields.field !== '') return t('history.fieldCardNamed', { field: DECK_FIELD_LABEL[fields.field] });
      return t(kind ? A_BOARD_ITEM[kind] : 'history.aRectangle');
    }
    case 'availability':
      return t('history.someUnavailableDates');
    case 'department':
      // A department's own settings (Kevin, Dec 6), by the department's name.
      return isDepartment(record.props.department) ? DEPARTMENT_LABELS[record.props.department] : t('history.aDepartment');
    case 'project':
      return t('history.theProject');
    case 'settings_preset':
      // By its name (6.5.8), never what it holds.
      return presetName(record) ?? t('history.aPreset');
    case 'media': {
      // A PDF or a link (3.11), by its name.
      const attachment = attachmentFields(record.props);
      if (attachment) return attachment.name || (attachment.kind === 'link' ? attachment.url : attachment.kind === 'file' ? t('assets.unnamedFile') : t('assets.unnamedPdf'));
      return t('history.aPicture');
    }
    case 'folder':
      return folderName(record);
    default:
      // Never the record type itself: it's an English word in the file ("gear_item"), wrong in any language. The
      // types a step can show today are named above; later phases add their own words (P7's low).
      return t('history.anItem');
  }
}

const capitalise = (part: Part): Part => (typeof part === 'string' ? part.charAt(0).toUpperCase() + part.slice(1) : part);

/** A count of a kind of record: "3 frames". */
const COUNT: Readonly<Partial<Record<SbdRecord['type'], PluralBase>>> = {
  shot: 'count.frames',
  scene: 'count.scenes',
  note: 'count.notes',
  location: 'count.locations',
  character: 'count.characters',
  person: 'count.people',
  shoot_day: 'count.shootDays',
  setup: 'count.setups',
  gear_item: 'count.gearItems',
  board: 'count.boards',
  board_item: 'count.rectangles',
  plan_item: 'count.planItems',
  stroke: 'count.strokes',
  media: 'count.pictures',
};
const count = (type: SbdRecord['type'], n: number): string => {
  const base = COUNT[type];
  return base ? tn(base, n) : tn('count.items', n);
};
/** Board items counted by what they are: rectangles while all are (5.0), items once other kinds are among them. */
const itemsCount = (records: readonly (SbdRecord | null | undefined)[], n: number): string =>
  records.every((r) => r && itemFields(r.props)?.kind === 'rect') ? tn('count.rectangles', n) : tn('count.boardItems', n);

/** What a step did to one record of a kind, each sentence whole so a language can agree its words with the noun. */
const ONE: Readonly<Record<'create' | 'trash' | 'restore', Readonly<Record<'scene' | 'shot' | 'location' | 'character' | 'person' | 'shoot_day' | 'gear_item' | 'board' | 'board_item', MessageKey>>>> = {
  create: { scene: 'history.added.scene', shot: 'history.added.shot', location: 'history.added.location', character: 'history.added.character', person: 'history.added.person', shoot_day: 'history.added.shootDay', gear_item: 'history.added.gearItem', board: 'history.added.board', board_item: 'history.added.boardItem' },
  trash: { scene: 'history.deleted.scene', shot: 'history.deleted.shot', location: 'history.deleted.location', character: 'history.deleted.character', person: 'history.deleted.person', shoot_day: 'history.deleted.shootDay', gear_item: 'history.deleted.gearItem', board: 'history.deleted.board', board_item: 'history.deleted.boardItem' },
  restore: { scene: 'history.restored.scene', shot: 'history.restored.shot', location: 'history.restored.location', character: 'history.restored.character', person: 'history.restored.person', shoot_day: 'history.restored.shootDay', gear_item: 'history.restored.gearItem', board: 'history.restored.board', board_item: 'history.restored.boardItem' },
};
const MANY: Readonly<Record<'create' | 'trash' | 'restore', MessageKey>> = {
  create: 'history.addedCount',
  trash: 'history.deletedCount',
  restore: 'history.restoredCount',
};
const A_NOTE: Readonly<Record<'create' | 'trash' | 'restore', MessageKey>> = {
  create: 'history.added.note',
  trash: 'history.deleted.note',
  restore: 'history.restored.note',
};
const LOST: Readonly<Record<'create' | 'trash' | 'restore', MessageKey>> = {
  create: 'history.lostAdded',
  trash: 'history.lostDeleted',
  restore: 'history.lostRestored',
};

/**
 * An op whose record Empty Trash deleted for good: it keeps its kind, but not the record before and after (1.21), so
 * neither its type nor its name is known any more.
 */
const purged = (op: LoggedOp) => op.kind !== 'purge' && op.before === null && op.after === null;

const idsOf = (value: JsonValue | undefined): string[] | null => (Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : null);

/** The ids a change to a day's `people_ids` added and took off; `before` is null for a day that had no list. */
export function peopleDiff(before: JsonValue | undefined, after: JsonValue | undefined): { before: string[] | null; added: string[]; removed: string[] } {
  const was = idsOf(before);
  const now = idsOf(after) ?? [];
  return { before: was, added: now.filter((id) => !(was ?? []).includes(id)), removed: (was ?? []).filter((id) => !now.includes(id)) };
}

/** A step that changed who is on a day: "Added Ana Ruiz to Mon, Nov 16", "Took Ana Ruiz off …", "Added everyone to …". */
function peopleLine(change: FieldChange, day: Part, around: ReadonlyMap<string, SbdRecord>): Part[] {
  const { before, added, removed } = peopleDiff(change.before, change.after);
  const person = added.length === 1 && removed.length === 0 ? added[0] : removed.length === 1 && added.length === 0 ? removed[0] : undefined;
  // A day with no list (before 4.2) gets everyone at once; so does an add of several.
  if (before === null || (added.length > 1 && removed.length === 0)) return line('history.addedEveryoneToDay', { day });
  if (person !== undefined) return line(added.length === 1 ? 'history.addedToDay' : 'history.tookOffDay', { day }, { name: personNameIn(around, person) });
  return line('history.peopleChangedDay', { day });
}

/**
 * A folder's name as the step left it (D.7): a department's root by its department, as it has no name of its own,
 * else its name, else "a folder".
 */
function folderName(record: SbdRecord): string {
  const name = record.props.name;
  if ((name === null || name === undefined) && isDepartment(record.props.department)) return DEPARTMENT_LABELS[record.props.department];
  return typeof name === 'string' && name.trim() !== '' ? name.trim() : t('history.aFolder');
}

/**
 * A step on folders in Assets (D.7): a folder made, renamed or moved; a folder sent to the Trash with what it held, or
 * brought back, named by the highest folder in the step; a file put in a folder or taken out. Null for any other step.
 */
function folderLine(ops: readonly LoggedOp[], around: ReadonlyMap<string, SbdRecord>): Line | null {
  const record = (op: LoggedOp) => op.after ?? op.before;
  const folders = ops.filter((op) => record(op)?.type === 'folder');
  for (const kind of ['create', 'trash', 'restore'] as const) {
    const these = folders.filter((op) => op.kind === kind);
    const ids = new Set(these.map((op) => op.recordId));
    // The highest folder of the step: the one whose parent isn't among them.
    const top = these.find((op) => !ids.has(record(op)?.parentId ?? ''));
    const topRecord = top ? record(top) : null;
    if (topRecord) {
      const key = kind === 'create' ? 'history.added.folder' : kind === 'trash' ? 'history.deleted.folder' : 'history.restored.folder';
      return line(key, {}, { name: folderName(topRecord) });
    }
  }
  const [op] = ops;
  if (!op || ops.length !== 1 || !op.before || !op.after) return null;
  if (op.after.type === 'folder' && op.kind === 'move') {
    const to = op.after.parentId ? (around.get(op.after.parentId) ?? null) : null;
    return to?.type === 'folder' ? line('history.movedFolder', {}, { name: folderName(op.after), to: folderName(to) }) : line('history.movedFolderTop', {}, { name: folderName(op.after) });
  }
  if (op.after.type === 'folder' && op.kind === 'update' && op.before.props.name !== op.after.props.name) {
    return line('history.renamedFolder', {}, { before: folderName(op.before), after: folderName(op.after) });
  }
  // A file put in a folder or taken out of one: only its folder changed.
  const attachment = op.after.type === 'media' ? attachmentFields(op.after.props) : null;
  if (op.kind === 'update' && attachment && op.before.props.folder_id !== op.after.props.folder_id && changedProps(op.before, op.after).every((prop) => prop === 'folder_id')) {
    const name = attachment.name || (attachment.kind === 'link' ? attachment.url : attachment.kind === 'file' ? t('assets.unnamedFile') : t('assets.unnamedPdf'));
    const folderId = op.after.props.folder_id;
    const folder = typeof folderId === 'string' ? around.get(folderId) : undefined;
    if (folder?.type === 'folder') return line('history.fileToFolder', {}, { name, folder: folderName(folder) });
    return line('history.fileOutOfFolder', {}, { name });
  }
  return null;
}

/** A settings preset's name as kept, or null for one without. */
function presetName(record: SbdRecord | null | undefined): string | null {
  const name = record?.props.name;
  return typeof name === 'string' && name.trim() !== '' ? name.trim() : null;
}

/**
 * A step on a settings preset (6.5.8): saved (a new one, or the "Before [name]" applying keeps), replaced, renamed,
 * deleted or restored, named by its name, never by the settings it holds. Null for any other step.
 */
function presetLine(ops: readonly LoggedOp[]): Line | null {
  const [op] = ops;
  if (!op || ops.length !== 1) return null;
  const record = op.after ?? op.before;
  if (record?.type !== 'settings_preset') return null;
  const name = presetName(record) ?? t('history.aPreset');
  if (op.kind === 'create') return line('history.presetSaved', {}, { name });
  if (op.kind === 'trash') return line('history.presetDeleted', {}, { name });
  if (op.kind === 'restore') return line('history.presetRestored', {}, { name });
  const was = presetName(op.before);
  if (op.kind === 'update' && was !== null && was !== presetName(op.after) && JSON.stringify(op.before?.props.settings) === JSON.stringify(op.after?.props.settings)) {
    return line('history.presetRenamed', {}, { before: was, after: name });
  }
  return line('history.presetReplaced', {}, { name });
}

/**
 * A step on someone's unavailable dates (7.3): a stretch marked, taken off or put back, named by the person as the
 * step left them (`around`) and the dates. Never its note, which can be private. Null for any other step.
 */
function availabilityLine(ops: readonly LoggedOp[], around: ReadonlyMap<string, SbdRecord>): Line | null {
  const [op] = ops;
  if (!op || ops.length !== 1) return null;
  const record = op.after ?? op.before;
  if (record?.type !== 'availability') return null;
  const key = op.kind === 'create' ? 'history.markedUnavailable' : op.kind === 'trash' ? 'history.tookOffUnavailable' : op.kind === 'restore' ? 'history.putBackUnavailable' : null;
  const stretch = stretchOf({ ...record, trashedAt: null });
  const name = record.parentId ? personNameIn(around, record.parentId) : t('history.aPerson');
  // Anything else (a change this version doesn't make, dates it can't read, from another version or a hand edit).
  if (key === null || !stretch) return line('history.changedUnavailable', {}, { name });
  return line(key, {}, { name, dates: stretchLabel(stretch.from, stretch.to) });
}

const recordOf = (op: LoggedOp): SbdRecord | null => op.after ?? op.before;
const byKey = (a: SbdRecord, b: SbdRecord): number => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** What a move's neighbours are, by the kind of record moved: frames for a frame or a note, scenes, a deck's pages. */
type MovedKind = 'frame' | 'scene' | 'page';
function movedKind(record: SbdRecord | null | undefined): MovedKind | null {
  if (record?.type === 'shot' || record?.type === 'note') return 'frame';
  if (record?.type === 'scene') return 'scene';
  return record?.type === 'board_item' && itemFields(record.props)?.kind === 'page' ? 'page' : null;
}

/**
 * A deck's items written afresh with a page in the same step, other kinds among them: a page dragged in a deck whose
 * keys couldn't be read (6.23, movePageChanges writes every item of the deck), its pages' neighbours the pages.
 */
const deckRekey = (moves: readonly LoggedOp[]): boolean =>
  moves.some((op) => movedKind(op.after) === 'page') && moves.some((op) => movedKind(op.after) !== 'page') && moves.every((op) => op.after?.type === 'board_item');

/** The kind of a step's moves (movedKind), a deck's items written afresh with a page as pages; null when mixed. */
function movesKind(moves: readonly LoggedOp[]): MovedKind | null {
  if (deckRekey(moves)) return 'page';
  const kind = movedKind(moves[0]?.after);
  return kind !== null && moves.every((op) => movedKind(op.after) !== null) ? kind : null;
}

/**
 * Where a step's moves went, when they all went under one parent and are frames, notes, scenes or pages (or a deck's
 * items written afresh with a page): the parent's id, for the History reader (steps.ts) to read that parent's records as
 * they were before the step. Null otherwise.
 */
export function moveTarget(ops: readonly LoggedOp[]): string | null {
  const moves = ops.filter((op) => op.kind === 'move' && op.after);
  const target = moves[0]?.after?.parentId ?? null;
  if (target === null || !moves.every((op) => op.after?.parentId === target) || movesKind(moves) === null) return null;
  return target;
}

/**
 * The one scene every record a step wrote sits in (a frame's or a note's scene, or the scene itself), when the step
 * wrote more than one record; null otherwise. Its records then name it: "Changed 3 items in SC 12".
 */
export function stepScene(ops: readonly LoggedOp[], around?: ReadonlyMap<string, SbdRecord>): string | null {
  let scene: string | null = null;
  const ids = new Set<string>();
  for (const op of ops) {
    const record = op.after ?? op.before;
    const id = record?.type === 'scene' ? record.id : record?.type === 'shot' || record?.type === 'note' ? record.parentId : null;
    if (id === null || (scene !== null && id !== scene)) return null;
    scene = id;
    ids.add(op.recordId);
  }
  if (scene === null || ids.size < 2) return null;
  if (!around) return scene;
  const written = ops.find((op) => op.recordId === scene);
  const record = (written ? (written.after ?? written.before) : null) ?? around.get(scene);
  return record?.type === 'scene' ? scene : null;
}

/** A step that only put frames of one scene into a shoot day or out of it: that scene's id, else null. */
export function scheduledScene(ops: readonly LoggedOp[]): string | null {
  const only = ops.every((op) => op.kind === 'update' && op.before?.type === 'shot' && op.after && changedProps(op.before, op.after).every((prop) => prop === 'shoot_day_id'));
  return only ? stepScene(ops) : null;
}

/** The scene a step's records sit in, by name as the step left it, or null when they aren't all in one. */
function sceneOfStep(ops: readonly LoggedOp[], around: ReadonlyMap<string, SbdRecord>): Part | null {
  const id = stepScene(ops, around);
  if (id === null) return null;
  const written = ops.find((op) => op.recordId === id);
  const scene = (written ? (written.after ?? written.before) : null) ?? around.get(id) ?? null;
  return nameOf(scene);
}

/** The start of the project (a scene moved first): its own words, "al principio del proyecto" in Spanish. */
type MovedWhere = { after: Part } | { start: Part } | { projectStart: true } | { to: Part };

/** Whether a record is a neighbour of this kind of move: frames for a frame or a note, scenes, a deck's pages. */
const neighbourOf = (kind: MovedKind) => (r: SbdRecord): boolean =>
  kind === 'frame' ? r.type === 'shot' : kind === 'scene' ? r.type === 'scene' : r.type === 'board_item' && itemFields(r.props)?.kind === 'page';

/** Each record as the step left it: its last op's after, else as it was (`around`). */
function asLeft(ops: readonly LoggedOp[]): (record: SbdRecord) => SbdRecord {
  const last = new Map<string, SbdRecord>();
  for (const op of ops) if (op.after) last.set(op.recordId, op.after);
  return (record) => last.get(record.id) ?? record;
}

/**
 * Whether a step's moves wrote a whole place afresh (6.23): several, all readable, under one parent, and every record
 * the place held then among them (the Trash's too); else the person moved them all. A deck's items written afresh
 * with a page are all its items, not only its pages.
 */
function rekeyedPlace(moves: readonly LoggedOp[], around: ReadonlyMap<string, SbdRecord>): boolean {
  const target = moveTarget(moves);
  const kind = movesKind(moves);
  if (moves.length < 2 || target === null || kind === null || moves.some(purged)) return false;
  const ids = new Set(moves.map((op) => op.recordId));
  const rekeyed = deckRekey(moves);
  const held = [...around.values()].filter(
    (r) => r.parentId === target && (kind === 'frame' ? r.type === 'shot' || r.type === 'note' : rekeyed ? r.type === 'board_item' : neighbourOf(kind)(r)),
  );
  return held.every((r) => ids.has(r.id));
}

/**
 * A step's moves without those of records then in the Trash and since deleted for good (`trashed`, steps.ts), when the
 * rest wrote their whole place afresh: a re-key (6.23) writes the Trash's records too, and a record in the Trash can't
 * be what the person dragged. Otherwise all of them, the emptied ones kept, so the line neither counts nor places them
 * as known (movedLine).
 */
function withoutTrashed(moves: readonly LoggedOp[], around: ReadonlyMap<string, SbdRecord>, trashed: ReadonlySet<string>): readonly LoggedOp[] {
  if (trashed.size === 0) return moves;
  const rest = moves.filter((op) => !(purged(op) && trashed.has(op.recordId)));
  return rest.length < moves.length && rekeyedPlace(rest, around) ? rest : moves;
}

/**
 * What the person moved, of a step's moves. A drag in a file whose sort keys couldn't be read (6.23) writes every
 * record of its scene afresh in the same step (board.ts, `rekeys`), so the moves are all of them: then the re-keyed
 * ones keep their order among themselves, and what moved is what changed place among them (the first written when
 * either of two could have; a longest run kept in order when several moved). Any other step: all its moves.
 */
function personMoves(moves: readonly LoggedOp[], around: ReadonlyMap<string, SbdRecord>): readonly LoggedOp[] {
  const target = moveTarget(moves);
  if (target === null || !rekeyedPlace(moves, around)) return moves;
  const stayed = moves.flatMap((op) => (op.before?.parentId === target && op.after ? [{ op, before: op.before, after: op.after }] : []));
  const others = moves.filter((op) => op.before?.parentId !== target);
  const was = [...stayed].sort((a, b) => byKey(a.before, b.before)).map((s) => s.op.recordId);
  const now = [...stayed].sort((a, b) => byKey(a.after, b.after)).map((s) => s.op.recordId);
  const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((id, i) => id === b[i]);
  // Their order unchanged: only what came from elsewhere moved; nothing did, and it's the step's moves as they are.
  if (same(was, now)) return others.length > 0 ? others : moves;
  for (const { op } of stayed) {
    const without = (list: readonly string[]) => list.filter((id) => id !== op.recordId);
    if (same(without(was), without(now))) return [op, ...others];
  }
  // Several moved: the longest run still in its old order stayed (a longest increasing run of old places, in new order).
  const place = new Map(was.map((id, i) => [id, i]));
  const seq = now.map((id) => place.get(id) ?? 0);
  const tails: number[] = [];
  const tailAt: number[] = [];
  const prev: number[] = seq.map(() => -1);
  seq.forEach((value, i) => {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((tails[mid] ?? 0) < value) lo = mid + 1;
      else hi = mid;
    }
    tails[lo] = value;
    tailAt[lo] = i;
    prev[i] = lo > 0 ? (tailAt[lo - 1] ?? -1) : -1;
  });
  const kept = new Set<string>();
  for (let i = tailAt[tails.length - 1] ?? -1; i !== -1; i = prev[i] ?? -1) kept.add(now[i] ?? '');
  return [...stayed.flatMap(({ op }) => (kept.has(op.recordId) ? [] : [op])), ...others];
}

/**
 * Whether a frame's place is proven by its number, with records of its scene since deleted for good: in a scene whose
 * numbers follow the board, the step left every live frame lettered by its place, so the first moved frame's letter
 * counts the live frames before it. Its count of the known ones before it the same: none is missing there. And the
 * known live frames after it carry the next letters in order, so the step did re-letter the scene: a move that didn't
 * (an older version's file, a step not made by moveItem) keeps its old letter, which proves nothing. So the step must
 * have written the moved frame's letter itself, or every frame after its new place may be gone and prove nothing.
 */
function placeProven(first: SbdRecord, before: readonly SbdRecord[], target: string, ops: readonly LoggedOp[], around: ReadonlyMap<string, SbdRecord>): boolean {
  if (first.type !== 'shot') return false;
  const left = asLeft(ops);
  const known = around.get(target);
  const scene = known ? left(known) : ops.find((op) => op.recordId === target)?.after;
  if (scene?.type !== 'scene' || sceneFields(scene.props).numbersLocked) return false;
  const sceneNumber = sceneFields(scene.props).number;
  const letters = lettersOf(shotFields(left(first).props).number, sceneNumber);
  if (letters === null) return false;
  // The step wrote the moved frame's letter: one it kept from before says where it was, not where it went.
  const lettered = ops.some((op) => op.recordId === first.id && op.before?.type === 'shot' && op.after?.type === 'shot' && shotFields(op.before.props).number !== shotFields(op.after.props).number);
  if (!lettered) return false;
  // The frames after it as the step left them: the step's own (the other frames it moved) and the known ones.
  const records = new Map<string, SbdRecord>();
  for (const r of around.values()) records.set(r.id, left(r));
  for (const op of ops) if (op.after) records.set(op.recordId, op.after);
  const after = [...records.values()]
    .filter((r) => r.parentId === target && r.type === 'shot' && r.trashedAt === null && r.id !== first.id && byKey(r, left(first)) > 0)
    .sort(byKey)
    .map((r) => lettersOf(shotFields(r.props).number, sceneNumber));
  if (after.some((l) => l === null)) return false;
  // The project's I and O setting when the step knows the project (as it left it); else only letters both settings read
  // alike.
  const written = ops.find((op) => op.after?.type === 'project');
  const project = written?.after ?? [...around.values()].find((r) => r.type === 'project');
  const options = project ? [{ skipIO: projectStoryboard(project.props).skipIO }] : [{ skipIO: true }, { skipIO: false }];
  return options.every(
    (option) => letterIndex(letters, option) === before.length && after.every((l, i) => l !== null && letterIndex(l, option) === before.length + 1 + i),
  );
}

/**
 * Where a step's moves put them (Kevin, Nov 18: every line says where), from the records the step's target held just
 * before it (`around`, steps.ts): after the frame, scene or page before the first one moved, as numbered when it was
 * dragged; at the start of the scene, the deck or the project when nothing was before it; in the scene when the one
 * before has no number. Each neighbour's place is where the step left it, which a re-keyed one's (6.23) isn't before.
 * Null when the target isn't known (the step's records since deleted for good), or when a record of the project then
 * has since been deleted for good (`unsure`, steps.ts) and the place can't be proven without it: the line says what moved.
 */
function moveWhere(
  moves: readonly LoggedOp[],
  ops: readonly LoggedOp[],
  around: ReadonlyMap<string, SbdRecord>,
  unsure: boolean,
): MovedWhere | null {
  const target = moveTarget(moves);
  const kind = movedKind(moves[0]?.after);
  // A move among them since emptied (Empty Trash) is a record whose place then can't be read: no place is said.
  if (target === null || kind === null || moves.some(purged)) return null;
  const written = ops.find((op) => op.recordId === target);
  // A scene's place is the project, whose words are fixed: its record isn't needed (nor in the log, ensureProjectRecord).
  const parent = (written ? (written.after ?? written.before) : null) ?? around.get(target);
  if (!parent && kind !== 'scene') return null;
  const ids = new Set(moves.map((op) => op.recordId));
  const placed = moves.flatMap((op) => (op.after ? [op.after] : [])).sort(byKey);
  const first = placed[0];
  if (!first) return null;
  const left = asLeft(ops);
  const neighbour = neighbourOf(kind);
  const earlier = [...around.values()]
    .filter((r) => r.parentId === target && !ids.has(r.id) && r.trashedAt === null && neighbour(r) && byKey(left(r), first) < 0)
    .sort((a, b) => byKey(left(a), left(b)));
  if (unsure && !placeProven(first, earlier, target, ops, around)) return null;
  const before = earlier.at(-1);
  if (kind === 'scene' || !parent) return before ? { after: nameOf(before) } : { projectStart: true };
  if (kind === 'page') return before ? { after: pageName(before, moves, target, around, unsure) } : { start: t('history.deckNamed', { name: lineText([nameOf(parent)]) }) };
  const place = nameOf(parent);
  if (!before) return { start: place };
  if (before.type === 'shot' && shotFields(before.props).number === '') return { to: place };
  return { after: nameOf(before) };
}

/**
 * A deck's page in a move's line: by its name, as the deck lines say it, or by its number among the deck's pages as
 * they were before the step (as Trash numbers one), never "a page" when it can be told. Not by its number when a record
 * of the project then has since been deleted for good (`unsure`): a purged page isn't counted, so the number could be
 * wrong; then "a page".
 */
function pageName(page: SbdRecord, moves: readonly LoggedOp[], target: string, around: ReadonlyMap<string, SbdRecord>, unsure: boolean): Part {
  const fields = itemFields(page.props);
  if (unsure || (fields?.kind === 'page' && fields.name.trim() !== '')) return nameOf(page);
  const ids = new Set(moves.map((op) => op.recordId));
  const pages = [
    ...[...around.values()].filter((r) => !ids.has(r.id)),
    ...moves.flatMap((op) => (op.before ? [op.before] : [])),
  ].filter((r) => r.parentId === target && r.trashedAt === null && neighbourOf('page')(r));
  const at = pages.sort(byKey).findIndex((r) => r.id === page.id);
  return at === -1 ? nameOf(page) : t('history.pageNumbered', { number: at + 1 });
}

/** What several records moved together are: "3 frames", "2 scenes", "2 pages"; "3 items" when they're of mixed kinds. */
function movedThings(moves: readonly LoggedOp[], n: number): string {
  const records = moves.map((op) => op.after ?? op.before);
  const types = new Set(records.map((r) => r?.type));
  const [type] = [...types];
  if (types.size !== 1 || type === undefined) return tn('count.items', n);
  if (type === 'board_item') return records.every((r) => movedKind(r) === 'page') ? tn('count.pages', n) : itemsCount(records, n);
  return count(type, n);
}

/** A move's line, with where it went when that's known; only what the person moved is counted and placed (personMoves). */
function movedLine(all: readonly LoggedOp[], ops: readonly LoggedOp[], around: ReadonlyMap<string, SbdRecord>, tag: string, unsure: boolean): Line {
  const moves = personMoves(all, around);
  const where = moveWhere(moves, ops, around, unsure);
  const n = new Set(moves.map((op) => op.recordId)).size;
  const moved = moves[0];
  if (n > 1 || !moved) {
    // Some of them since deleted for good and not known to be the Trash's: how many the person moved isn't known.
    if (moves.some(purged)) return [t('history.movedSomeLost')];
    const things = movedThings(moves, n);
    // This branch only ever has several items (or none), so it reads the plural line (Spanish "Se movieron"); one
    // moved item reads below, by its name. {things} already shows the number.
    if (!where) return [t(n === 1 ? 'history.movedCount' : 'history.movedCountPlural', { things })];
    if ('after' in where) return line('history.movedCountAfter', { after: where.after }, { things });
    if ('start' in where) return line('history.movedCountToStart', { place: where.start }, { things });
    if ('projectStart' in where) return [t('history.movedCountToProjectStart', { things })];
    return line('history.movedCountTo', { place: where.to }, { things });
  }
  if (purged(moved)) return [t('history.movedLost')];
  const record = recordOf(moved);
  // A deck's page by its name or its number then, as the deck lines name one.
  const target = moveTarget(moves);
  const name = record && movedKind(record) === 'page' && target !== null ? pageName(moved.before ?? record, moves, target, around, unsure) : nameOf(record);
  const said = !where
    ? line('history.moved', { name })
    : 'after' in where
      ? line('history.movedAfter', { name, after: where.after })
      : 'start' in where
        ? line('history.movedToStart', { name, place: where.start })
        : 'projectStart' in where
          ? line('history.movedToProjectStart', { name })
          : line('history.movedTo', { name, place: where.to });
  return tag === '' ? said : [...said, tag];
}

/**
 * Several records changed in one step, when they're a scene's shot numbers: renumbered with the scene's own number or
 * on their own, or locked or unlocked with the scene's lock. Null for any other step.
 */
function numbersLine(updates: readonly LoggedOp[], around: ReadonlyMap<string, SbdRecord>, tag: string): Line | null {
  const sceneOps = updates.filter((op) => op.after?.type === 'scene');
  const shots = updates.filter((op) => op.after?.type === 'shot');
  if (shots.length === 0 || sceneOps.length + shots.length !== updates.length || sceneOps.length > 1) return null;
  if (!shots.every((op) => op.before && op.after && changedProps(op.before, op.after).every((prop) => prop === 'number'))) return null;
  const sceneOp = sceneOps[0];
  const sceneId = sceneOp?.recordId ?? shots[0]?.after?.parentId ?? null;
  if (sceneId === null || !shots.every((op) => op.after?.parentId === sceneId)) return null;
  const scene = sceneOp?.after ?? around.get(sceneId) ?? null;
  if (scene?.type !== 'scene') return null;
  const name = nameOf(scene);
  if (!sceneOp?.before || !sceneOp.after) return line('history.shotsRenumbered', { scene: name }, { tag });
  const changed = changedProps(sceneOp.before, sceneOp.after);
  if (changed.length === 1 && changed[0] === 'numbers_locked') {
    return line(sceneOp.after.props.numbers_locked === true ? 'history.numbersLocked' : 'history.numbersUnlocked', { scene: name }, { tag });
  }
  if (changed.length === 1 && changed[0] === 'number') return line('history.sceneRenumbered', { from: nameOf(sceneOp.before), scene: name }, { tag });
  return null;
}

/**
 * Several records of one kind with the same one field changed ("Changed the lens of 3 frames in SC 12"), or null.
 */
function oneFieldLine(updates: readonly LoggedOp[], ops: readonly LoggedOp[], around: ReadonlyMap<string, SbdRecord>, tag: string): Line | null {
  const types = new Set(updates.map((op) => op.after?.type));
  const [type] = [...types];
  if (types.size !== 1 || type === undefined) return null;
  const labels = new Set<string>();
  for (const op of updates) {
    if (!op.before || !op.after) return null;
    const changes = fieldChanges(op.before, op.after);
    const [only] = changes;
    if (changes.length !== 1 || !only) return null;
    labels.add(changeLabel(only, around));
  }
  const [field] = [...labels];
  if (labels.size !== 1 || field === undefined) return null;
  const things = type === 'board_item' ? itemsCount(updates.map(recordOf), new Set(updates.map((op) => op.recordId)).size) : count(type, new Set(updates.map((op) => op.recordId)).size);
  const scene = sceneOfStep(ops, around);
  return scene ? line('history.fieldOfManyIn', { scene }, { field, things, tag }) : line('history.fieldOfMany', {}, { field, things, tag });
}

/**
 * One frame's shoot day changed: put on a day, moved to another, or taken off one, the day named as the step left it
 * (`around`), or "a shoot day" once deleted for good. Null when neither side names a day.
 */
function frameDayLine(change: FieldChange, frame: Part, around: ReadonlyMap<string, SbdRecord>): Part[] | null {
  const id = (v: JsonValue | undefined): string | null => (typeof v === 'string' && v !== '' ? v : null);
  const from = id(change.before);
  const to = id(change.after);
  // A day gone for good has no name: its line reads "on a shoot day", never "on shoot day a shoot day".
  const said = (key: MessageKey, gone: MessageKey, dayId: string): Part[] => {
    const named = around.get(dayId);
    return named ? line(key, { frame, day: nameOf(named) }) : line(gone, { frame }, { day: t('history.aShootDay') });
  };
  if (to !== null && from === null) return said('history.frameScheduled', 'history.frameScheduledGone', to);
  if (to !== null) return said('history.frameRescheduled', 'history.frameRescheduledGone', to);
  if (from !== null) return said('history.frameUnscheduled', 'history.frameUnscheduledGone', from);
  return null;
}

/**
 * Whether a step's frames into a day are the whole of their scene: every live Need-to-shoot frame of it on that day as
 * the step left it (`around` holds the scene's frames then, steps.ts, the step's own among them).
 */
function wholeSceneOnDay(updates: readonly LoggedOp[], day: string, around: ReadonlyMap<string, SbdRecord>): SbdRecord | null {
  const sceneId = updates[0]?.after?.parentId ?? null;
  if (sceneId === null || !updates.every((op) => op.after?.parentId === sceneId && around.get(op.recordId)?.parentId === sceneId)) return null;
  const scene = around.get(sceneId);
  if (scene?.type !== 'scene') return null;
  const frames = [...around.values()].filter((r) => r.type === 'shot' && r.parentId === sceneId && r.trashedAt === null);
  const on = (r: SbdRecord) => r.props.shoot_day_id === day || shotFields(r.props).status !== 'need';
  return frames.every(on) ? scene : null;
}

/**
 * The picture files an edit's ops name, by hash: what its line asks of `stored` to say "(picture removed)" (1.21). The
 * one rule, so the files steps.ts looks up are always the ones describeEdit checks: a picture still in the file can
 * never read as removed because the two drifted apart.
 */
export function stepPictures(ops: readonly LoggedOp[]): string[] {
  return ops.flatMap((op) => {
    const media = op.after ?? op.before;
    const sha = media?.type === 'media' ? mediaFields(media.props)?.sha256 : undefined;
    return sha === undefined ? [] : [sha];
  });
}

/** The op that decided a suggestion in a step (its status turned approved or rejected), or null. */
function suggestionDecision(ops: readonly LoggedOp[]): { op: LoggedOp; record: SbdRecord; status: 'approved' | 'rejected' } | null {
  for (const op of ops) {
    if (op.kind !== 'update' || op.after?.type !== 'suggestion') continue;
    const status = op.after.props.status;
    if ((status === 'approved' || status === 'rejected') && op.before?.props.status !== status) return { op, record: op.after, status };
  }
  return null;
}

const SUGGESTION_WHAT: Readonly<Record<SuggestionKind, MessageKey>> = {
  trash: 'history.suggestion.trash',
  update: 'history.suggestion.update',
  create: 'history.suggestion.create',
  reorder: 'history.suggestion.reorder',
};

/**
 * What a suggestion would have done, by its kind and its target: by the target's own name as the step left it (steps.ts
 * asks for it in `around`), as every other line names a record; by the label the suggester saw (read clean, as text)
 * only when the record is gone, or for a `create`, which has none.
 */
function suggestionWhat(record: SbdRecord, around: ReadonlyMap<string, SbdRecord>): Part[] {
  const { kind, targetId, targetType, targetLabel } = readSuggestion(record);
  if (kind === null) return [t('history.suggestion.unknown')];
  const isSheet = targetType === 'callsheet';
  const target = targetId === null ? undefined : around.get(targetId);
  if (target && target.type === (isSheet ? 'shoot_day' : targetType)) {
    // A call sheet is named by its day (4.1).
    const name: Part = isSheet ? t('history.callsheetOf', { day: dayDateLabel(shootDayFields(target.props).date) || t('history.undatedDay') }) : nameOf(target, around);
    return line(SUGGESTION_WHAT[kind], { label: name });
  }
  return line(SUGGESTION_WHAT[kind], {}, { label: targetLabel || t('history.suggestion.anItem') });
}

/**
 * A copy's folder move decided (version 3; docs/SBD_FORMAT.md, "A move", words): the folder and the folder it went into,
 * or would have, each by its own record's name as the step left it (a root by its department): the folder as the step's
 * own write left it, else as it was then; where it went, from that write's parent, else the suggestion's `parent_id`.
 * Null for any other suggestion.
 */
function suggestionFolderMove(record: SbdRecord, applied: readonly LoggedOp[], around: ReadonlyMap<string, SbdRecord>): Part[] | null {
  const read = readSuggestion(record);
  if (read.kind !== 'reorder' || read.targetType !== 'folder') return null;
  const written = applied.find((op) => op.recordId === read.targetId && op.after?.type === 'folder')?.after ?? null;
  const target = written ?? (read.targetId === null ? undefined : around.get(read.targetId));
  const toId = written?.parentId ?? (read.data?.kind === 'reorder' ? read.data.parentId : null);
  const to = toId === null ? undefined : around.get(toId);
  const name = target?.type === 'folder' ? folderName(target) : read.targetLabel || t('history.aFolder');
  return line('history.suggestion.moveFolder', {}, { name, to: to?.type === 'folder' ? folderName(to) : t('history.aFolder') });
}

/**
 * A revised script imported (7.11): only pending suggestions this app made from it (`scope` `script_revision`), and the
 * kept script's own op beside them. Counted as the preview counted them: a scene changed, added or dropped. Null for
 * any other step.
 */
function revisionLine(ops: readonly LoggedOp[]): Line | null {
  let changed = 0;
  let added = 0;
  let dropped = 0;
  let suggestions = 0;
  for (const op of ops) {
    const record = op.after ?? op.before;
    if (record && op.kind === 'create' && record.type === 'suggestion' && record.props.source === APP_SOURCE && record.props.scope === SCRIPT_REVISION && record.props.status === 'pending') {
      suggestions += 1;
      const data = record.props.data;
      if (record.props.kind === 'trash') dropped += 1;
      else if (record.props.kind === 'update' && record.props.target_type === 'scene') changed += 1;
      else if (record.props.kind === 'create' && typeof data === 'object' && data !== null && !Array.isArray(data) && data.type === 'scene') added += 1;
      continue;
    }
    if (record && isKeptScript(record) && (op.kind === 'create' || op.kind === 'update')) continue;
    return null;
  }
  return suggestions === 0 ? null : line('history.scriptRevised', {}, { changed, new: added, dropped });
}

/** The project's copies by id, each named by its departments ("Wardrobe", "Wardrobe and Art"). */
export type CopyNames = ReadonlyMap<string, string>;

/**
 * Trust this copy… or Stop trusting (D.5b): a step whose every op is a trust op of one copy. "Trusted the Wardrobe copy",
 * "Stopped trusting the Wardrobe copy"; "a department's copy" when the project no longer lists it. Null for any other step.
 */
function trustLine(ops: readonly LoggedOp[], copies: CopyNames): Line | null {
  const first = ops[0];
  if (first === undefined || !ops.every((op) => isTrustOp(op) && op.recordId === first.recordId)) return null;
  const last = ops.at(-1) ?? first;
  const trusted = last.kind === COPY_TRUSTED;
  const copy = copies.get(trustCopyId(first.recordId) ?? '');
  if (copy === undefined || copy === '') return [t(trusted ? 'history.trustedCopyAny' : 'history.stoppedTrustingCopyAny')];
  return [t(trusted ? 'history.trustedCopy' : 'history.stoppedTrustingCopy', { copy })];
}

/**
 * A department copy's file brought in (D.4d): only pending suggestions made with `source` `copy`, and updates of a copy's
 * suggestions that set or take off `withdrawn_at` alone. Named by the departments its suggestions are under, in the call
 * sheet's order: "Brought in 12 changes from the Wardrobe copy". A trusted copy's (D.5b) also makes suggestions applied,
 * with what they wrote beside them: "Brought in 12 changes from the Wardrobe copy: 9 applied (2 to the Trash), 3 to
 * review". Null for any other step.
 */
function copyLine(ops: readonly LoggedOp[]): Line | null {
  let made = 0;
  let marked = 0;
  let applied = 0;
  let toTrash = 0;
  let written = 0;
  const under = new Set<string>();
  for (const op of ops) {
    const record = op.after ?? op.before;
    if (record?.type !== 'suggestion' || record.props.source !== COPY_SOURCE) {
      // What an applied change wrote (D.5b): only beside a suggestion made applied, checked below.
      written += 1;
      continue;
    }
    if (op.kind === 'create' && op.after?.props.status === 'pending') made += 1;
    else if (op.kind === 'create' && op.after?.props.status === 'approved') {
      made += 1;
      applied += 1;
      if (op.after.props.kind === 'trash' && isTrashListedType(op.after.props.target_type)) toTrash += 1;
    } else if (op.kind === 'update' && op.before && op.after && onlyWithdrawnMark(op.before.props, op.after.props)) marked += 1;
    else return null;
    const scope = record.props.scope;
    if (typeof scope === 'string' && scope.startsWith(DEPARTMENT_ROW_PREFIX)) under.add(scope.slice(DEPARTMENT_ROW_PREFIX.length));
  }
  if ((made === 0 && marked === 0) || (written > 0 && applied === 0)) return null;
  const copy = list(DEPARTMENTS.filter((d) => under.has(d)).map((d) => DEPARTMENT_LABELS[d]));
  if (applied > 0) {
    const details = trustedDetails({ applied, toTrash, review: made - applied });
    return copy === ''
      ? line(pluralKey('history.copyBroughtInTrustedAny', made), {}, { count: made, details })
      : line(pluralKey('history.copyBroughtInTrusted', made), {}, { count: made, copy, details });
  }
  // Only changes outside every department's row (scope `outside`): named as a department's copy.
  if (copy === '') {
    return made > 0 ? line(pluralKey('history.copyBroughtInAny', made), {}, { count: made }) : line(pluralKey('history.copyWithdrawnAny', marked), {}, { count: marked });
  }
  return made > 0 ? line(pluralKey('history.copyBroughtIn', made), {}, { count: made, copy }) : line(pluralKey('history.copyWithdrawn', marked), {}, { count: marked, copy });
}

/**
 * The copy a trusted copy's bring-in (D.5b) came from: the step reads "Brought in … from the … copy: N applied …", and
 * every suggestion it made names one copy (`copy_id`). Null for any other step, or one whose suggestions name more than
 * one copy or none.
 */
export function trustedBringInCopy(ops: readonly LoggedOp[]): string | null {
  // Most steps make no applied copy suggestion: the line readers below run only for one that does.
  if (!ops.some((op) => op.kind === 'create' && op.after?.type === 'suggestion' && op.after.props.source === COPY_SOURCE && op.after.props.status === 'approved')) return null;
  if (trustLine(ops, new Map()) !== null || revisionLine(ops) !== null || copyLine(ops) === null) return null;
  let copyId: string | null = null;
  let applied = false;
  for (const op of ops) {
    const made = op.after;
    if (op.kind !== 'create' || made?.type !== 'suggestion' || made.props.source !== COPY_SOURCE) continue;
    if (made.props.status === 'approved') applied = true;
    const id = made.props.copy_id;
    if (typeof id !== 'string' || id === '' || (copyId !== null && copyId !== id)) return null;
    copyId = id;
  }
  return applied ? copyId : null;
}

/** Whether two props differ in `withdrawn_at` alone. */
function onlyWithdrawnMark(before: Props, after: Props): boolean {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  keys.delete('withdrawn_at');
  return [...keys].every((key) => JSON.stringify(before[key]) === JSON.stringify(after[key]));
}

/**
 * One line for an edit group, from its ops. `stored` holds the pictures still in the file; `around`, records the step
 * names without writing them (a sketch's frame, a scene's location), as they were then. `unsure`: a record of the
 * project then has since been deleted for good (steps.ts), so a place read from `around` says only what it can prove.
 * `trashed`: the records the step wrote while they were in the Trash, since deleted for good (steps.ts).
 */
export function describeEdit(
  opsIn: readonly LoggedOp[],
  stored: ReadonlySet<string>,
  around: ReadonlyMap<string, SbdRecord> = new Map(),
  unit: PlanUnit = planUnitNow(),
  unsure = false,
  trashed: ReadonlySet<string> = new Set(),
  copies: CopyNames = new Map(),
): Line {
  if (opsIn.length === 0) return [t('history.noChange')];
  // Trust this copy… or Stop trusting (D.5b): the step's one op names the copy, never a record.
  const trust = trustLine(opsIn, copies);
  if (trust) return trust;
  // A revised script imported (7.11): its suggestions, made by this app, beside the kept script's own op.
  const revised = revisionLine(opsIn);
  if (revised) return revised;
  // A department copy's changes brought in (D.4d): its suggestions made, and its withdrawn marks set or taken off.
  const fromCopy = copyLine(opsIn);
  if (fromCopy) return fromCopy;
  // A change file brought in (7.1): only suggestions made, each pending. Named by its authors' name when they share one,
  // as text, from the records it made.
  if (opsIn.every((op) => op.kind === 'create' && op.after?.type === 'suggestion' && op.after.props.status === 'pending')) {
    const made = opsIn.flatMap((op) => (op.after ? [op.after] : []));
    // Made in this app by Suggest coverage (7.8), not brought in from anyone: named by its scene (steps.ts asks for it).
    if (made.every((record) => record.props.source === APP_SOURCE)) {
      const data = made[0]?.props.data;
      const sceneId = typeof data === 'object' && data !== null && !Array.isArray(data) ? data.parent_id : undefined;
      const scene = typeof sceneId === 'string' ? around.get(sceneId) : undefined;
      if (scene?.type !== 'scene') return line(pluralKey('history.suggestedCoverage', made.length), {}, { count: made.length });
      return line(pluralKey('history.suggestedCoverageFor', made.length), { scene: nameOf(scene) }, { count: made.length });
    }
    const name = sharedAuthor(made);
    return name === null ? line(pluralKey('history.broughtIn', made.length), {}, { count: made.length }) : line(pluralKey('history.broughtInFrom', made.length), {}, { count: made.length, name });
  }
  // A suggestion applied or rejected (7.0): its own update says which. Applied, the step reads as the change it wrote;
  // rejected, as what it would have done, named as the suggester saw it.
  const decided = suggestionDecision(opsIn);
  if (decided) {
    const applied = opsIn.filter((op) => op !== decided.op);
    // A copy's folder move (version 3): "move folder Fittings into Swatches", applied or rejected.
    const moved = decided.status === 'rejected' || applied.length > 0 ? suggestionFolderMove(decided.record, applied, around) : null;
    if (decided.status === 'rejected') return [t('history.suggestion.rejected'), ...(moved ?? suggestionWhat(decided.record, around))];
    // The project read as suggested already: the step wrote only the decision.
    if (applied.length === 0) return [t('history.suggestion.appliedNothing')];
    if (moved) return [t('history.suggestion.applied'), ...moved];
    return [t('history.suggestion.applied'), ...describeEdit(applied, stored, around, unit, unsure, trashed, copies)];
  }
  // A call sheet made with its first note reads as that note being set, not as a call sheet added (4.1): its create
  // is read as an update from a record with no props.
  // A department's record, made the first time one of its settings changes (Kevin, Dec 6), likewise reads as that setting
  // changed on the department, named by it: "Sound: assistant may read its files on → off".
  const ops = opsIn.map((op): LoggedOp =>
    op.kind === 'create' && op.after?.type === 'callsheet'
      ? { ...op, kind: 'update', before: { ...op.after, props: {} } }
      : op.kind === 'create' && op.after?.type === 'department'
        ? { ...op, kind: 'update', before: { ...op.after, props: op.after.props.department === undefined ? {} : { department: op.after.props.department } } }
        : op,
  );
  const record = (op: LoggedOp) => op.after ?? op.before;
  // A settings preset's step (6.5.8).
  const preset = presetLine(ops);
  if (preset) return preset;
  // A folder's step in Assets (D.7): made, renamed, moved, deleted with what it held, restored; a file put in one.
  const filed = folderLine(ops, around);
  if (filed) return filed;
  // Someone's unavailable dates (7.3).
  const away = availabilityLine(ops, around);
  if (away) return away;
  // A room's underlays and measures (6.9), each step its own line.
  const underlaid = underlayMeasureLine(ops, around, unit);
  if (underlaid) return underlaid;
  // A plan's steps (6.2a): a room started or renamed, walls drawn, moved, turned, resized, deleted or restored.
  const planned = planLine(ops, around, unit);
  if (planned) return planned;
  // An issued call sheet (4.7): one line for the group (the PDF, the call sheet made with it, the scenes it locked),
  // named by its day and version, never by what the PDF holds.
  const issued = ops.find((op) => op.kind === 'create' && op.after?.type === 'media' && typeof op.after.props.issue_version === 'number');
  if (issued?.after) {
    const sheetId = issued.after.parentId;
    const sheet = ops.find((op) => op.recordId === sheetId);
    const sheetRecord = (sheet ? record(sheet) : null) ?? (sheetId ? (around.get(sheetId) ?? null) : null);
    const day = sheetRecord?.parentId ? around.get(sheetRecord.parentId) : undefined;
    return line('history.issuedCallsheet', {}, { day: day ? dayDateLabel(shootDayFields(day.props).date) || t('history.undatedDay') : t('history.aShootDay'), version: Number(issued.after.props.issue_version) });
  }
  const of = (kind: LoggedOp['kind'], type?: SbdRecord['type']) => ops.filter((op) => op.kind === kind && (!type || record(op)?.type === type));
  const items = (n: number) => tn('history.items', n);
  const removed = stepPictures(ops).some((sha) => !stored.has(sha));
  const tag = removed ? t('history.pictureRemovedTag') : '';
  // A change of look: the theme, with or without a new logo.
  if (ops.some((op) => op.after?.type === 'project' && op.before && JSON.stringify(op.before.props.theme) !== JSON.stringify(op.after.props.theme))) {
    return [t('history.changedTheme', { tag })];
  }
  // The production company (3.2), with or without its logo: by its name, never its details.
  const company = ops.find((op) => record(op)?.type === 'project' && op.before && op.after && JSON.stringify(op.before.props.company) !== JSON.stringify(op.after.props.company));
  if (company) {
    const name = (value: JsonValue | undefined) => (isObject(value) && typeof value.name === 'string' && value.name !== '' ? value.name : t('history.aCompany'));
    const before = company.before?.props.company;
    const after = company.after?.props.company;
    if (before === undefined) return [...line('history.companyAttached', { name: name(after) }), tag];
    if (after === undefined) return [...line('history.companyDetached', { name: name(before) }), tag];
    const same = isObject(before) && isObject(after) && before.profile_id === after.profile_id;
    return [...line(same ? 'history.companyUpdated' : 'history.companyAttached', { name: name(after) }), tag];
  }
  const watermark = ops.find((op) => record(op)?.type === 'project' && op.before && op.after && JSON.stringify(op.before.props.watermark) !== JSON.stringify(op.after.props.watermark));
  if (watermark) return [`${describeWatermark(watermark.before?.props.watermark, watermark.after?.props.watermark)}${tag}`];

  // A video linked to a frame (2.2b), found by the still it put there, so a video the project had already reads the
  // same; or a video pointed at its file again.
  const grabs = ops.filter((op) => op.kind === 'create' && op.after?.type === 'media' && isObject(op.after.props.from_video));
  const linkedVideos = new Set(grabs.map((op) => {
    const from = op.after?.props.from_video;
    return isObject(from) && typeof from.video_id === 'string' ? from.video_id : op.recordId;
  }));
  if (linkedVideos.size > 1) return [t('history.videosLinked', { count: linkedVideos.size }), tag];
  const [grabbed] = grabs;
  if (grabbed) {
    const from = grabbed.after?.props.from_video;
    const name = isObject(from) && typeof from.source_name === 'string' ? from.source_name : '';
    const shot = ops.find((op) => record(op)?.type === 'shot');
    return [...line('history.videoLinked', { name: { mono: name }, frame: nameOf(shot ? record(shot) : null) }), tag];
  }
  const relinked = ops.find(
    (op) =>
      op.kind === 'update' &&
      op.after?.type === 'media' &&
      op.after.props.kind === 'video' &&
      VIDEO_FILE_PROPS.some((prop) => JSON.stringify(op.before?.props[prop]) !== JSON.stringify(op.after?.props[prop])),
  );
  if (relinked) {
    const name = relinked.after?.props.source_name;
    return line('history.videoRelinked', { name: { mono: typeof name === 'string' ? name : '' } });
  }

  // Most telling first: what was made, deleted, brought back or moved; then what changed.
  for (const kind of ['create', 'trash', 'restore'] as const) {
    for (const type of ['scene', 'shot', 'setup', 'note', 'media', 'stroke', 'location', 'character', 'person', 'shoot_day', 'gear_item', 'board', 'board_item'] as const) {
      const found = of(kind, type);
      if (found.length === 0) continue;
      // A picture or video card's media is written with its item (5.1b): the item is the news, named by its kind.
      if (type === 'media' && of(kind, 'board_item').length > 0) continue;
      if (type === 'media') {
        // A PDF or a link attached (3.11): named by its own name, wherever it's attached.
        const first = found[0];
        const attached = first ? record(first) : null;
        if (attached && attachmentFields(attached.props)) {
          if (found.length > 1) return [t(MANY[kind], { things: tn('count.attachments', found.length) })];
          const what = kind === 'create' ? 'history.added.attachment' : kind === 'trash' ? 'history.deleted.attachment' : 'history.restored.attachment';
          return line(what, { name: nameOf(attached) });
        }
        // A location's photos (3.3): named by their location, as the step left it or as it was then (`around`).
        const parentId = found[0]?.after?.parentId ?? found[0]?.before?.parentId ?? null;
        const written = ops.find((op) => op.recordId === parentId);
        const parent = written ? record(written) : parentId === null ? null : (around.get(parentId) ?? null);
        if (parent?.type === 'location') {
          // Restored with its location: the location coming back is the news.
          if (kind === 'restore' && written?.kind === 'restore') return line(ONE.restore.location, { name: nameOf(parent) });
          const what = kind === 'create' ? 'history.locationPhotos.added' : kind === 'trash' ? 'history.locationPhotos.removed' : 'history.locationPhotos.restored';
          return [...line(what, { name: nameOf(parent) }, { photos: tn('count.photos', found.length) }), tag];
        }
        const shot = ops.find((op) => op.kind === 'update' && record(op)?.type === 'shot');
        const what = kind === 'create' ? 'history.pictureOf.set' : kind === 'trash' ? 'history.pictureOf.removed' : 'history.pictureOf.restored';
        return [...line(what, { name: nameOf(shot ? record(shot) : null) }), tag];
      }
      if (type === 'stroke') {
        // A stroke is all a sketch writes, so its frame is named from the frame as it was then (`around`).
        const shotId = found[0]?.after?.parentId ?? found[0]?.before?.parentId ?? null;
        const written = ops.find((op) => op.recordId === shotId);
        const shot = written ? record(written) : shotId === null ? null : (around.get(shotId) ?? null);
        const frame = shot ? nameOf(shot) : t('history.aFrame');
        if (kind === 'create') return line('history.sketchedOn', { frame });
        return line(kind === 'trash' ? 'history.erasedOn' : 'history.restoredStrokesOn', { frame }, { strokes: tn('count.strokes', found.length) });
      }
      if (type === 'board_item') {
        // Connectors (5.2): one drawn between two items is "Connected 2 items"; made with a copy of an item (quick-create)
        // it is named with the item; trashed or restored with their items, they are not counted again.
        const joins = found.filter((op) => isConnector(record(op)));
        const others = found.filter((op) => !isConnector(record(op)));
        const only = joins[0];
        if (kind === 'create' && joins.length === 1 && only && others.length === 0) {
          const ends = connectorFields(record(only)?.props ?? {});
          return ends && 'item' in ends.from && 'item' in ends.to ? [t('history.connected')] : [...line('history.added.boardItem', { name: nameOf(record(only)) }), tag];
        }
        const copy = others[0];
        if (kind === 'create' && joins.length === 1 && copy && others.length === 1) return [...line('history.addedWithConnector', { name: nameOf(record(copy)) }), tag];
        if (joins.length > 0 && others.length > 0) found.splice(0, found.length, ...others);
        // A page and what it held, made together (Duplicate page, 5.5): named after the page.
        const madePages = others.filter((op) => itemFields(record(op)?.props ?? {})?.kind === 'page');
        const madePage = madePages[0];
        if (kind === 'create' && madePages.length === 1 && madePage && others.length > 1) return [...line('history.pageDuplicated', { name: nameOf(record(madePage)) }), tag];
      }
      if (type === 'setup') return setupStep(kind, found, ops, around);
      const first = found[0];
      // A deck (5.5) says so: the pages and cards made with it are not the news.
      if (type === 'board' && first && record(first)?.props.kind === 'deck') {
        return line(kind === 'create' ? 'history.added.deck' : kind === 'trash' ? 'history.deleted.deck' : 'history.restored.deck', { name: nameOf(record(first)) });
      }
      if (found.length > 1 || !first) return [t(MANY[kind], { things: type === 'board_item' ? itemsCount(found.map((op) => record(op)), found.length) : count(type, found.length) })];
      if (type === 'board_item') return [...line(ONE[kind][type], { name: nameOf(record(first), around) }), tag];
      return type === 'note' ? [t(A_NOTE[kind])] : line(ONE[kind][type], { name: nameOf(record(first)) });
    }
    // Checked before the moves and updates below: a delete renumbers the frames after it in the same step, and once
    // the deleted frame is gone for good those renumbers are all that's left to read, so it would pass for an edit.
    const lost = ops.filter((op) => op.kind === kind && purged(op));
    if (lost.length > 0) return [t(LOST[kind], { items: items(lost.length), tag })];
  }
  const moves = withoutTrashed(of('move'), around, trashed);
  const moved = moves[0];
  if (moved) {
    // One page moved to another place in the deck (5.5), after the page before it.
    if (moves.length === 1 && itemFields(record(moved)?.props ?? {})?.kind === 'page') return movedLine(moves, ops, around, tag, unsure);
    // The same in a deck whose keys couldn't be read (6.23): its items written afresh with the page, the page the one
    // whose place among them changed (personMoves).
    if (moves.length > 1 && moves.every((op) => record(op)?.type === 'board_item') && moveTarget(moves) !== null) {
      const person = personMoves(moves, around);
      if (person.length === 1 && movedKind(person[0]?.after) === 'page') return movedLine(moves, ops, around, tag, unsure);
    }
    // A scene's setups put in another order (6.0): their numbers follow.
    if (moves.every((op) => record(op)?.type === 'setup')) return line('history.setupsReordered', { scene: setupScene(record(moved), ops, around) });
    // A board's items sent forward or back (5.0): their stacking order, not a move across the board.
    if (moves.every((op) => record(op)?.type === 'board_item')) return [t('history.boardItemsReordered', { things: itemsCount(moves.map((op) => record(op)), new Set(moves.map((op) => op.recordId)).size) })];
    // Frames, notes and scenes, by where they went: "Moved 4A to after 3C".
    return movedLine(moves, ops, around, '', unsure);
  }
  const updates = ops.filter((op) => op.kind === 'update' && op.before && op.after);
  const lostUpdates = ops.filter((op) => op.kind === 'update' && purged(op));
  // A connector's label typed, its ends moved, or its look changed (5.2).
  if (updates.length > 0 && updates.every((op) => isConnector(op.after ?? undefined))) {
    const props = new Set(updates.flatMap((op) => (op.before && op.after ? changedProps(op.before, op.after) : [])));
    const only = (allowed: readonly string[]) => [...props].every((prop) => allowed.includes(prop));
    if (props.size > 0 && only(['label'])) return [t('history.connectorLabelChanged')];
    if (props.size > 0 && only(['from', 'to'])) return [t('history.connectorReconnected')];
    if (props.size > 0) return [t('history.connectorChanged')];
  }
  // A board's items moved, resized or turned by one gesture (5.0): one line for the group, named by what it did.
  if (updates.length > 0 && updates.every((op) => op.before?.type === 'board_item' && op.after)) {
    // The connectors that went with a moved section (their free ends) are not the news: the items are.
    const moved = updates.filter((op) => !isConnector(op.after ?? undefined));
    const mine = moved.length > 0 ? moved : updates;
    const props = new Set(mine.flatMap((op) => (op.before && op.after ? changedProps(op.before, op.after) : [])));
    const only = (allowed: readonly string[]) => [...props].every((prop) => allowed.includes(prop));
    const things = itemsCount(mine.map((op) => record(op)), new Set(mine.map((op) => op.recordId)).size);
    // Align, distribute and Tidy up (5.3): the group covers every item the command did, so the step can be told from a drag.
    const rows = mine.flatMap((op) => (op.before && op.after ? [{ id: op.recordId, before: op.before.props, after: op.after.props, op }] : []));
    const covered = coveredRows(rows);
    const arranged = arrangedAs(covered);
    if (arranged) {
      // Counted by the items the command covered, not those a moved section carried.
      const named = itemsCount(covered.map((row) => record(row.op)), new Set(covered.map((row) => row.id)).size);
      if (arranged === 'align') return [t('history.boardItemsAligned', { things: named })];
      if (arranged === 'distribute') return [t('history.boardItemsDistributed', { things: named })];
      return [t(TIDIED[arranged], { things: named })];
    }
    // The verb agrees with the count (Spanish "Se movió", "Se movieron"); {things} already shows the number.
    if (props.size > 0 && only(['x', 'y'])) return [t(new Set(mine.map((op) => op.recordId)).size === 1 ? 'history.boardItemsMoved' : 'history.boardItemsMovedPlural', { things })];
    if (props.has('rotation') && only(['x', 'y', 'rotation'])) return [t('history.boardItemsRotated', { things })];
    if ((props.has('width') || props.has('height')) && only(['x', 'y', 'width', 'height'])) return [t('history.boardItemsResized', { things })];
    // A picture cropped, or its crop reset (6.5.7b): its box and its kept part together.
    if (props.has('crop') && only(['x', 'y', 'width', 'height', 'crop'])) {
      // Reset crop takes `crop` off every item it touched: a reset, not a crop.
      const reset = mine.every((op) => op.after?.props.crop === undefined);
      return [t(reset ? 'history.boardItemsCropReset' : 'history.boardItemsCropped', { things })];
    }
    // Text typed into a box (its height follows it), or a style set on several items at once (5.1a).
    if (props.has('text') && only(['text', 'height', 'x', 'y'])) return [t('history.boardTextEdited', { things })];
    if (mine.length > 1 && !props.has('text')) return [t('history.boardItemsChanged', { things })];
  }
  if (updates.length === 0 && lostUpdates.length > 0) return [t('history.lostChanged', { items: items(new Set(lostUpdates.map((op) => op.recordId)).size), tag })];
  // A setup named, renamed or its name taken off (6.0).
  const renamed = updates.length === 1 ? updates[0] : undefined;
  if (renamed?.before?.type === 'setup' && renamed.after && changedProps(renamed.before, renamed.after).every((prop) => prop === 'name')) {
    const scene = setupScene(renamed.after, ops, around);
    const name = typeof renamed.after.props.name === 'string' ? renamed.after.props.name.trim() : '';
    if (name === '') return line('history.setupNameRemoved', { setup: nameOf(renamed.before), scene });
    return line('history.setupRenamed', { setup: nameOf(renamed.before), scene }, { name });
  }
  // Frames put into a setup, or taken out of theirs (6.0), together.
  const joining = framesSetupLine(updates, around);
  if (joining) return [...joining, tag];
  // A lens's range that also brought plan cameras' typed focal lengths inside it (6.4 review): read as the range change.
  const ranged = rangeBesideCameras(updates);
  const lead = ranged ? [ranged] : updates;
  if (lead.length === 1 || new Set(lead.map((op) => op.recordId)).size === 1) {
    const op = lead[0];
    const camera = lead.length === 1 && op ? cameraGearLine(op, around) : null;
    if (camera) return [...camera, tag];
    if (op?.before && op.after) {
      const changes = fieldChanges(op.before, op.after);
      const who = capitalise(nameOf(op.after, around, unit));
      const [only] = changes;
      // A custom field put on or taken off; a department's status reads as a change ("Camera: — → Priority") below.
      if (changes.length === 1 && only?.prop === 'custom' && only.key !== undefined && (only.before === undefined || only.after === undefined)) {
        return line(only.before === undefined ? 'history.fieldAdded' : 'history.fieldRemoved', { who }, { field: only.key, tag });
      }
      if (changes.length === 1 && only?.prop === 'media_id') return line('history.whoDid', { who }, { what: pictureChange(only), tag });
      // Who's on a shoot day (4.2): the person added or taken off, by name as the step left it (`around`).
      if (changes.length === 1 && only?.prop === 'people_ids' && op.after.type === 'shoot_day') return [...peopleLine(only, nameOf(op.after), around), tag];
      // One frame put on a shoot day, moved to another or taken off one (Kevin, Nov 21): read as the scene's line reads.
      const onDay = changes.length === 1 && only?.prop === 'shoot_day_id' && op.after.type === 'shot' ? frameDayLine(only, nameOf(op.after, around, unit), around) : null;
      if (onDay) return [...onDay, tag];
      if (changes.length === 1 && only) {
        const value = (v: JsonValue | undefined): Part => {
          // Kept by id: named as the step left it (`around`), a location or the person cast (3.5b).
          const fallback = KEPT_BY_ID.get(only.prop);
          if (fallback === undefined || typeof v !== 'string' || v === '') return changeValuePart(only, v, unit);
          const named = around.get(v);
          return named ? nameOf(named) : t(fallback);
        };
        return [...line('history.fieldChange', { who, before: value(only.before), after: value(only.after) }, { field: changeLabel(only, around) }), tag];
      }
      return line('history.whoDid', { who }, { what: [...new Set(changes.map((c) => changeLabel(c, around)))].join(', '), tag });
    }
  }
  // Frames moved into one shoot day, or out of every day, together (3.7: a scene's frames added at once).
  const scheduled = updates.every(
    (op) => op.before?.type === 'shot' && op.after && changedProps(op.before, op.after).every((prop) => prop === 'shoot_day_id'),
  );
  const to = updates[0]?.after?.props.shoot_day_id;
  if (updates.length > 1 && scheduled && updates.every((op) => op.after?.props.shoot_day_id === to)) {
    const frames = tn('count.frames', updates.length);
    if (typeof to !== 'string') return [t('history.framesUnscheduled', { frames, tag })];
    const day = around.get(to);
    // A day gone for good has no name: "to a shoot day", never "to shoot day a shoot day" (the Gone lines).
    const dayName = day ? nameOf(day) : t('history.aShootDay');
    // A whole scene at once (3.7: a scene at a time): named as the scene.
    const scene = unsure ? null : wholeSceneOnDay(updates, to, around);
    if (scene) return line(day ? 'history.sceneScheduled' : 'history.sceneScheduledGone', { scene: nameOf(scene), day: dayName }, { tag });
    return [...line(day ? 'history.framesScheduled' : 'history.framesScheduledGone', { day: dayName }, { frames, tag })];
  }
  if (updates.length > 0) {
    // A renumber or a lock touches many frames: said as that, named by the scene they share.
    const numbered = numbersLine(updates, around, tag);
    if (numbered) return numbered;
    const field = oneFieldLine(updates, ops, around, tag);
    if (field) return field;
    const things = tn('count.items', new Set(updates.map((op) => op.recordId)).size);
    const scene = sceneOfStep(ops, around);
    return scene ? line('history.changedCountIn', { scene }, { things, tag }) : [t('history.changedCount', { things, tag })];
  }
  // The last fallback: how many changes, to what kind of record and in which scene, as far as the step can say.
  const things = tn('count.changes', ops.length);
  const scene = sceneOfStep(ops, around);
  const types = new Set(ops.map((op) => record(op)?.type));
  const [type] = [...types];
  const n = new Set(ops.map((op) => op.recordId)).size;
  // Board items and attachments by the nouns the other lines give them, not the table's rectangles and pictures.
  const all = ops.map(record);
  const counted =
    types.size !== 1 || type === undefined || COUNT[type] === undefined
      ? null
      : type === 'board_item'
        ? itemsCount(all, n)
        : type === 'media' && all.every((r) => r && attachmentFields(r.props))
          ? tn('count.attachments', n)
          : count(type, n);
  if (counted !== null) return scene ? line('history.changesOfIn', { scene }, { things, records: counted, tag }) : [t('history.changesOf', { things, records: counted, tag })];
  return scene ? line('history.changesIn', { scene }, { things, tag }) : [t('history.changes', { things, tag })];
}

/** The scene a setup sits in, as the step left it or as it was then (`around`): `SC 04`, or "a scene". */
function setupScene(setup: SbdRecord | null, ops: readonly LoggedOp[], around: ReadonlyMap<string, SbdRecord>): Part {
  const sceneId = setup?.parentId ?? null;
  if (sceneId === null) return t('history.aScene');
  const written = ops.find((op) => op.recordId === sceneId);
  const scene = (written ? (written.after ?? written.before) : null) ?? around.get(sceneId) ?? null;
  return scene?.type === 'scene' ? nameOf(scene) : t('history.aScene');
}

/**
 * A setup made, deleted or restored (6.0): "Added a setup to SC 04", "Made a setup in SC 04 from 3 frames" (New setup
 * from the board's selected frames), "Deleted setup “Window side” from SC 04".
 */
function setupStep(kind: 'create' | 'trash' | 'restore', found: readonly LoggedOp[], ops: readonly LoggedOp[], around: ReadonlyMap<string, SbdRecord>): Line {
  const first = found[0];
  if (!first || found.length > 1) return [t(MANY[kind], { things: tn('count.setups', found.length) })];
  const setup = first.after ?? first.before;
  const parts = { setup: nameOf(setup), scene: setupScene(setup, ops, around) };
  if (kind === 'trash') return line('history.setupDeleted', parts);
  if (kind === 'restore') return line('history.setupRestored', parts);
  const joined = ops.filter((op) => op.kind === 'update' && op.after?.type === 'shot' && op.after.props.setup_id === first.recordId).length;
  return joined > 0 ? line('history.setupMadeFrom', parts, { frames: tn('count.frames', joined) }) : line('history.setupAdded', parts);
}

/**
 * Frames into one setup, or out of theirs, and nothing else changed: "Added 4A to setup “Window side” in SC 04",
 * "Took 2 frames out of a setup in SC 04". Null for any other step.
 */
function framesSetupLine(all: readonly LoggedOp[], around: ReadonlyMap<string, SbdRecord>): Part[] | null {
  // The cameras that let the frames go in the same step (6.4 review) are not the news: the frames are.
  const linksOnly = (op: LoggedOp) =>
    op.before?.type === 'plan_item' && op.after?.props.kind === 'camera' && changedProps(op.before, op.after).every((prop) => prop === 'shot_ids' || prop === 'shown_shot_id');
  const updates = all.filter((op) => !linksOnly(op));
  if (updates.length === 0) return null;
  const only = updates.every((op) => op.before?.type === 'shot' && op.after && changedProps(op.before, op.after).every((prop) => prop === 'setup_id'));
  if (!only) return null;
  const ids = new Set(updates.map((op) => op.after?.props.setup_id));
  const [to] = [...ids];
  if (ids.size !== 1) return null;
  const firstShot = updates[0]?.after ?? null;
  const frames: Part = updates.length === 1 && firstShot ? nameOf(firstShot) : tn('count.frames', updates.length);
  const sceneId = firstShot?.parentId ?? null;
  const sceneRecord = sceneId ? around.get(sceneId) : undefined;
  const scene: Part = sceneRecord?.type === 'scene' ? nameOf(sceneRecord) : t('history.aScene');
  if (typeof to === 'string') {
    const setup = around.get(to);
    return line('history.framesJoinedSetup', { frames, setup: setup ? nameOf(setup) : t('history.aSetup'), scene });
  }
  // Out: named by the setup they left, when they all left the same one.
  const left = new Set(updates.map((op) => op.before?.props.setup_id));
  const [from] = [...left];
  const setup = left.size === 1 && typeof from === 'string' ? around.get(from) : undefined;
  return line('history.framesLeftSetup', { frames, setup: setup ? nameOf(setup) : t('history.aSetup'), scene });
}

/**
 * A department's root folder the project made, or brought back from the Trash, for a copy or an update (`copy_root`;
 * docs/SBD_FORMAT.md, Sharing, "its History step"): named by the department its own op gives, in the language in use.
 * An op Empty Trash has purged since names none: "Made an Assets folder for a copy".
 */
function describeCopyRoot(ops: readonly LoggedOp[]): Line {
  for (const op of ops) {
    if (op.kind !== 'create' && op.kind !== 'restore') continue;
    const record = op.after ?? op.before;
    const department = record?.type === 'folder' ? record.props.department : undefined;
    if (!isDepartment(department)) continue;
    const key = op.kind === 'create' ? 'history.copyRootMade' : 'history.copyRootRestored';
    return [t(key, { department: DEPARTMENT_LABELS[department] })];
  }
  return [t('history.copyRootUnknown')];
}

/**
 * A step's line. Undo and redo say what they took back or did again; a restore, the point it went back to; Empty
 * Trash, how many items it deleted for good.
 */
export function describeGroup(
  group: OpGroup,
  ops: readonly LoggedOp[],
  titles: ReadonlyMap<string, Line>,
  stored: ReadonlySet<string>,
  around: ReadonlyMap<string, SbdRecord> = new Map(),
  unit: PlanUnit = planUnitNow(),
  unsure = false,
  trashed: ReadonlySet<string> = new Set(),
  brought: string | null = null,
  /** For an `update_taken` group (D.6b): the update's number, when known (the copy's latest, from its entry). */
  update: number | null = null,
  /** The project's copies by id, named by their departments (D.5b): a trust step names its copy. */
  copies: CopyNames = new Map(),
): Line {
  switch (group.kind) {
    case 'bring_back':
      // Named by what it brought back (`brought`, describeSteps): the step the run's newest undo undid, or the step
      // that was current just before the restore.
      return [t('history.broughtBack'), ...(titles.get(brought ?? '') ?? [t('history.aStep')])];
    case 'edit':
      return describeEdit(ops, stored, around, unit, unsure, trashed, copies);
    case 'undo':
      return [t('history.undid'), ...(titles.get(group.targetGroupId ?? '') ?? [t('history.aStep')])];
    case 'redo':
      return [t('history.redid'), ...(titles.get(group.targetGroupId ?? '') ?? [t('history.aStep')])];
    case 'restore':
      return group.restoreTo === null
        ? [t('history.restoredToStart')]
        : [t('history.restoredTo'), ...(titles.get(group.restoreTo) ?? [t('history.anEarlierStep')])];
    case 'empty_trash':
      // The log's own count of the group's ops (the same rows), so a reader that names it needn't read them all.
      return [t('history.emptiedTrash', { items: tn('count.items', group.opCount) })];
    case 'copy_made':
      // A department's copy's first step (D.1): what the copy holds was written with the file.
      return [t('history.copyMade')];
    case 'update_taken':
      // A copy taking an update (D.6b): only the latest one's number is kept (the copy's `on_update`).
      return update === null ? [t('history.tookAnUpdate')] : [t('history.tookUpdate', { n: update })];
    case 'file_adopted':
      // The one question's Yes (D.6b's additions): this file updates the project's copies, and no copy is trusted.
      return [t('history.fileAdopted')];
    case 'copy_root':
      return describeCopyRoot(ops);
    default:
      // A kind a later version adds, read from its file: this version can't word it, but undo and redo still work on it.
      return [t('history.aStep')];
  }
}

/**
 * A field's label with the article its language puts before it ("la lente"), and whether it's plural there: from the
 * translation's own table (`history.fieldArticles`, "article=label|label;…", and `history.fieldArticle`, the article for
 * any other label). English has none, so its labels read as they are.
 */
function withArticle(label: string): { field: string; plural: boolean } {
  let article = t('history.fieldArticle');
  for (const entry of t('history.fieldArticles').split(';')) {
    const [own, labels = ''] = entry.split('=');
    if (own !== undefined && labels.split('|').map((l) => l.trim()).includes(label)) article = own.trim();
  }
  const plural = article !== '' && t('history.pluralArticles').split('|').includes(article);
  return { field: article === '' ? label : `${article} ${label}`, plural };
}

/** One thing a bring_back left as it is now, and why, as a sentence. */
function keptLine({ record, prop, why, other }: KeptEdit, name: (record: SbdRecord) => string): string {
  const item = name(record);
  switch (why) {
    case 'later': {
      if (prop === null) return t('history.keptItem', { item });
      // The noun form ("el cambio posterior de lente"): the label stands bare; its article says only whether the
      // field is plural there, so the plural line reads for one ("los cambios posteriores de notas").
      const field = changeLabel({ prop, before: undefined, after: undefined });
      return t(withArticle(field).plural ? 'history.keptFieldPlural' : 'history.keptField', { item, field });
    }
    case 'removed':
      return t('history.notBack.removed', { item });
    case 'gone':
      // A frame's, a note's or a setup's parent is its scene.
      return t(record.type === 'shot' || record.type === 'note' || record.type === 'setup' ? 'history.notBack.gone' : 'history.notBack.goneOther', { item });
    case 'trashed':
      return t('history.notBack.trashed', { item, parent: other ? name(other) : t('history.anItem') });
    case 'number':
      return t('history.notBack.number', { item });
    case 'slated':
      return t('history.notBack.slated', { item, number: typeof other?.props.number === 'string' ? other.props.number : '' });
    case 'named':
      return t('history.notBack.named', { item, other: other ? name(other) : t('history.anItem') });
    case 'holds':
      return t('history.notBack.holds', { item, other: other ? name(other) : t('history.anItem') });
    case 'picture':
      // The project's theme (kept whole: its colours come from its key image) and company logo are named as such, never
      // by the project's title.
      if (record.type === 'project' && prop === 'theme') return t('history.notBack.themeField');
      if (record.type === 'project' && prop === 'company') return t('history.notBack.companyLogoField');
      return t(prop === null ? 'history.notBack.picture' : 'history.notBack.pictureField', { item });
    case 'shown': {
      // Named by the frame that shows it, or as the project's key image or company logo; the picture as it is now says
      // whether it was in the Trash before this step.
      const out = record.trashedAt !== null;
      const pointer = other?.type === 'project' ? picturesNamed(other).find((n) => n.id === record.id)?.pointer : undefined;
      if (pointer === 'key_image') return t(out ? 'history.notBack.keyImageOut' : 'history.notBack.keyImage');
      if (pointer === 'company_logo') return t(out ? 'history.notBack.companyLogoOut' : 'history.notBack.companyLogo');
      return t(out ? 'history.notBack.shownOut' : 'history.notBack.shown', { item: other ? name(other) : t('history.anItem') });
    }
  }
}

/**
 * "4A’s lens kept its later edit.", "4A couldn’t come back: SC 05 is in the Trash.": what a bring_back left as it is
 * now and why, a sentence each; then how many it couldn't bring back because Empty Trash deleted them for good.
 */
export function keptText(kept: readonly KeptEdit[], unit: PlanUnit = planUnitNow(), deleted = 0): string {
  const SHOWN = 3;
  const name = (record: SbdRecord) => lineText([nameOf(record, new Map(), unit)]);
  // A picture brought out of the Trash (or kept out of it) for a frame always has its line, in its place: it's a change
  // the step made, never something that "stayed as it is" (Kevin, Dec 7). The rest are said up to SHOWN, then counted.
  const others = kept.filter((k) => k.why !== 'shown');
  const first = new Set(others.slice(0, SHOWN));
  const said = kept.filter((k) => k.why === 'shown' || first.has(k)).map((k) => keptLine(k, name));
  const rest = others.slice(SHOWN);
  if (rest.length > 0) said.push(tn(rest.every((k) => k.why === 'later') ? 'history.keptMore' : 'history.stayedMore', rest.length));
  if (deleted > 0) said.push(tn('history.notBack.deleted', deleted));
  return said.join(' ');
}

/** Who a step is by: the name the edit carried, or nothing for one without (every edit before names were kept). */
export const who = (author: string): string => (author === 'local' ? '' : author);

/** One line of an item's own history: a field's change, or a whole step (added, moved, deleted). */
export interface FrameRow {
  key: string;
  op: LoggedOp;
  /** What happened, as the Change column says it. */
  change: string;
  /** The field it changed; null for a whole step. */
  field: FieldChange | null;
}

/** What a write did to a record as a whole, by the kind of edit it reversed or repeated. */
const KIND_LINE: Readonly<Record<LoggedOp['kind'], string>> = labels({
  create: 'history.kind.create',
  update: 'history.kind.update',
  move: 'history.kind.move',
  retype: 'history.kind.retype',
  trash: 'history.kind.trash',
  restore: 'history.kind.restore',
  revert: 'history.kind.revert',
  purge: 'history.kind.purge',
  copy_trusted: 'history.kind.copy_trusted',
  copy_untrusted: 'history.kind.copy_untrusted',
});

/** A field changed by going back and forth through History says so beside its name. */
const FIELD_HOW: Readonly<Record<GroupKind, MessageKey>> = {
  edit: 'history.how.edit',
  undo: 'history.how.undo',
  redo: 'history.how.redo',
  restore: 'history.how.restore',
  empty_trash: 'history.how.edit',
  bring_back: 'history.how.broughtBack',
  copy_made: 'history.how.edit',
  update_taken: 'history.how.edit',
  file_adopted: 'history.how.edit',
  copy_root: 'history.how.edit',
};

/** A step's own wording of a whole-record change, by the way it went through History; a kind a later version adds reads as an edit's. */
function byWay(groupKind: GroupKind, base: string): string {
  if (groupKind === 'undo') return t('history.undidStep', { step: base });
  if (groupKind === 'redo') return t('history.redidStep', { step: base });
  if (groupKind === 'bring_back') return t('history.broughtBackStep', { step: base });
  return base;
}

/** What Restore to here did to a record as a whole: its op is a `revert` whatever it changed. */
function revertLine(before: SbdRecord | null, after: SbdRecord | null): string | null {
  if (!before) return t('history.revert.added');
  if (!after) return t('history.revert.taken');
  if (before.trashedAt === null && after.trashedAt !== null) return t('history.revert.toTrash');
  if (before.trashedAt !== null && after.trashedAt === null) return t('history.revert.fromTrash');
  if (before.parentId !== after.parentId || before.sortKey !== after.sortKey) return t('history.revert.moved');
  return null;
}

/** The whole-step line for an op, or null when its field rows say it all. */
function stepLine(op: LoggedOp): string | null {
  if (op.kind === 'revert') {
    const line = revertLine(op.before, op.after);
    // An undone restore's ops are reverts too: worded as the restore they take back, not what it did.
    if (op.groupKind === 'restore' || line === null) return line;
    // A bring_back of a restore writes reverts too: "Brought back: Restore to here".
    if (op.groupKind === 'bring_back') return t('history.broughtBackStep', { step: KIND_LINE.revert });
    return t(op.groupKind === 'undo' ? 'history.undidStep' : 'history.redidStep', { step: KIND_LINE.revert });
  }
  if (op.kind === 'update') return null;
  // Undo and redo ops keep the kind they reverse (src/core/ops/ops.ts), so the group says which way it went.
  return byWay(op.groupKind, KIND_LINE[op.kind]);
}

/** What a step did to a frame's sketch or picture, which are records of their own under it. */
function childLine(type: SbdRecord['type'] | undefined, kind: LoggedOp['kind'], n: number): string {
  if (type === 'media') {
    const what: Partial<Record<LoggedOp['kind'], MessageKey>> = { create: 'history.picture.set', trash: 'history.picture.removed', restore: 'history.picture.restored' };
    const key = what[kind];
    return key ? t(key) : kind === 'revert' ? t('history.revert.picture') : t('history.picture.changed');
  }
  switch (kind) {
    case 'create':
      return n === 1 ? t('history.sketched') : t('history.sketchedStrokes', { strokes: tn('count.strokes', n) });
    case 'trash':
      return t('history.erasedStrokes', { strokes: tn('count.strokes', n) });
    case 'restore':
      return t('history.restoredStrokes', { strokes: tn('count.strokes', n) });
    case 'revert':
      return t('history.revert.sketch');
    default:
      return t('history.sketchChanged');
  }
}

/**
 * A step on one of a person's stretches, in their own history (7.3), where the person is the history's own title: the
 * dates, never the note. A step that wrote several, or a change this version doesn't make, says only that they changed.
 */
function stretchRow(op: LoggedOp, n: number): string {
  const record = op.after ?? op.before;
  const stretch = record ? stretchOf({ ...record, trashedAt: null }) : null;
  const key = n !== 1 || !stretch ? null : op.kind === 'create' ? 'history.markedUnavailableHere' : op.kind === 'trash' ? 'history.tookOffUnavailableHere' : op.kind === 'restore' ? 'history.putBackUnavailableHere' : null;
  return key === null || !stretch ? t('history.changedUnavailableHere') : t(key, { dates: stretchLabel(stretch.from, stretch.to) });
}

/**
 * Ops by the step they're in, each step's in the order given. Pushed onto, never copied: one step can be tens of
 * thousands of ops (a Restore to here, an Empty Trash, a big erase), and copying a step's list for every op in it takes
 * seconds there, on the UI thread, every time History is read again.
 */
export function byStep(ops: readonly LoggedOp[]): Map<string, LoggedOp[]> {
  const steps = new Map<string, LoggedOp[]>();
  for (const op of ops) {
    const list = steps.get(op.groupId);
    if (list) list.push(op);
    else steps.set(op.groupId, [op]);
  }
  return steps;
}

/**
 * Every change to one item, newest first, field by field. Its number is listed too, though the board keeps it in
 * step and it isn't put back on its own, so an editor matching a slate can see when a frame was renumbered.
 *
 * `ops` may hold its children's ops too (a frame's strokes and picture): each step's are one whole-step row,
 * "Sketched" or "Erased 2 strokes", since sketching writes only the stroke and would otherwise never show here. A
 * picture's own ops are left out where the frame's `picture` row already says it. Rows are keyed by op, so a new
 * step above them never makes them other rows.
 */
export function frameRows(ops: readonly LoggedOp[], itemId: string): FrameRow[] {
  const ownGroups = new Set(ops.filter((op) => op.recordId === itemId).map((op) => op.groupId));
  const children = byStep(
    ops.filter((op) => op.recordId !== itemId && !((op.after ?? op.before)?.type === 'media' && ownGroups.has(op.groupId))),
  );
  const listed = new Set<string>();
  return [...ops].reverse().flatMap((op): FrameRow[] => {
    // A copy's trust step (D.5b), in the project's own history: no record, no field, a line of its own.
    if (isTrustOp(op)) return [{ key: op.id, op, change: byWay(op.groupKind, KIND_LINE[op.kind]), field: null }];
    if (op.recordId !== itemId) {
      const group = children.get(op.groupId);
      if (!group || listed.has(op.groupId)) return [];
      listed.add(op.groupId);
      const first = group[0] ?? op;
      const type = (first.after ?? first.before)?.type;
      const same = group.filter((o) => o.kind === first.kind && (o.after ?? o.before)?.type === type).length;
      const base = type === 'availability' ? stretchRow(first, same) : childLine(type, first.kind, same);
      const change = byWay(op.groupKind, base);
      return [{ key: `${op.groupId}:children`, op, change, field: null }];
    }
    const rows: FrameRow[] = [];
    const line = stepLine(op);
    if (line !== null) rows.push({ key: op.id, op, change: line, field: null });
    if (op.before && op.after) {
      // Props one thing is kept in (a place on the map's three) read as one row, as the step's summary reads them.
      const named = new Set<string>();
      for (const field of fieldChanges(op.before, op.after)) {
        const name = field.prop === 'media_id' ? pictureChange(field) : changeLabel(field);
        if (field.key === undefined && named.has(name)) continue;
        named.add(name);
        // A kind a later version adds (read from its file) has no wording here: its fields read as an edit's.
        rows.push({ key: `${op.id}:${field.prop}:${field.key ?? ''}`, op, change: t((FIELD_HOW as Partial<Record<string, MessageKey>>)[op.groupKind] ?? 'history.how.edit', { field: name }), field });
      }
    }
    // An update that changed nothing a person sees still happened: say so rather than drop it.
    if (rows.length === 0) rows.push({ key: op.id, op, change: KIND_LINE[op.kind], field: null });
    return rows;
  });
}
