import { startRoomChanges } from '../../../core/model/plan';
import { assignFrameChanges, cameraBodyChanges } from '../../../core/model/planCamera';
import type { JsonValue, Props, RecordType, SbdRecord } from '../../../core/model/record';
import { applyToRecords, type Change } from '../../../core/ops/ops';
import { drawWallsChanges, placeIconChanges } from '../../birdseye/plan/planItems';

// Harbor Lights, a made-up project for the web page's tests (Export as a web page): every kind of record the page reads,
// and every kind it must leave out, each left-out prop holding a marker (`MARK:<type>.<prop>:<id>`) a test looks for in
// what the page is built from. Robin Vale (camera) and Teo (grip) are crew, Mara is cast; day 1 and day 2 are dated,
// day 3 isn't. Tests only: nothing in the app imports it.

/** The marker a left-out prop of a record holds. */
export const mark = (type: string, prop: string, id: string): string => `MARK:${type}.${prop}:${id}`;

const AT = '2026-12-07T10:00:00.000Z';

export function fixtureRecord(id: string, type: RecordType, parentId: string | null, props: Props = {}, trashedAt: string | null = null): SbdRecord {
  return { id, type, parentId, sortKey: id, props, trashedAt, trashedBy: trashedAt === null ? null : 'MARK:trashedBy', createdAt: AT, updatedAt: '2026-12-08T10:00:00.000Z' };
}

/** Each prop listed, holding its marker. */
const marked = (type: string, id: string, props: readonly string[]): Props => Object.fromEntries(props.map((p) => [p, mark(type, p, id)]));

const SHA = (n: number): string => n.toString(16).padStart(2, '0').repeat(32);

const PAPER_LIGHT = { bg: '#EEE9DF', surface: '#EEE9DF', surface_raised: '#C9C1B1', border: '#16150F', border_top: '#16150F', text: '#16150F', text_muted: '#5E5A52', text_inverse: '#EEE9DF', accent: '#DF5E27', accent_contrast: '#16150F' };
const NAVY_DARK = { bg: '#1B2331', surface: '#283244', surface_raised: '#344055', border: '#0B121D', border_top: '#E5EAF2', text: '#E5EAF2', text_muted: '#AAB1BE', text_inverse: '#1B2331', accent: '#6E8BD9', accent_contrast: '#16150F' };

export const IDS = {
  project: 'p',
  robin: 'robin',
  mara: 'mara',
  teo: 'teo',
  ida: 'ida',
  day1: 'd1',
  day2: 'd2',
  day3: 'd3',
  pier: 'pier',
  shed: 'shed',
  dock: 'sc1',
  diner: 'sc2',
  setup: 'su1',
  camera: 'cam1',
  light: 'light1',
} as const;

/** Harbor Lights' records, the plan made by the app's own edits. */
export function harborLights(extra: readonly SbdRecord[] = []): Record<string, SbdRecord> {
  const p = IDS.project;
  const list: SbdRecord[] = [
    fixtureRecord(p, 'project', null, {
      title: 'Harbor Lights',
      name: 'harbor-lights',
      company: { profile_id: mark('company', 'profile_id', p), name: 'Harbor Films', logo_id: 'logo', logo_source: mark('company', 'logo_source', p), phone: mark('company', 'phone', p), email: mark('company', 'email', p), address: mark('company', 'address', p), website: mark('company', 'website', p), brand_colors: [mark('company', 'brand_colors', p)] },
      theme: { version: 1, source: 'image', image_id: mark('theme', 'image_id', p), mode: 'light', candidates: [mark('theme', 'candidates', p)], family: 'navy', accent_picked: mark('theme', 'accent_picked', p), generator: 1, tokens: { light: PAPER_LIGHT, dark: { ...NAVY_DARK, secret: mark('theme', 'secret', p) } } },
      watermark: { text: 'HARBOR LIGHTS', position: 'center', opacity: 0.3, applies_to: ['pdf'], secret: mark('watermark', 'secret', p) },
      aspect_ratio: '2.39',
      setup_minutes: 20,
      hmu_minutes: 40,
      client: { name: mark('project', 'client', p) },
      assistant_contact_details: mark('project', 'assistant_contact_details', p),
      ...marked('project', p, ['notes', 'state', 'stage', 'logline', 'format', 'runtime', 'deliverables', 'shot_letters_allow_io', 'currency', 'look']),
    }),
    fixtureRecord('logo', 'media', p, { kind: 'image', file: SHA(1), width: 200, height: 80, role: 'company_logo', ...marked('media', 'logo', ['source_path', 'source_name', 'mime', 'taken_at', 'fingerprint', 'url', 'title']) }),
    // The theme's key image: a picture under the project, never the logo.
    fixtureRecord('themeimg', 'media', p, { kind: 'image', file: SHA(2), width: 10, height: 10, role: mark('media', 'role', 'themeimg'), source_name: mark('media', 'source_name', 'themeimg') }),
    // The kept script and an Assets file: never.
    fixtureRecord('script', 'media', p, { kind: 'script', file: SHA(3), source_name: mark('media', 'source_name', 'script'), format: 'fountain' }),
    fixtureRecord('assetfile', 'media', p, { kind: 'file', file: SHA(4), source_name: mark('media', 'source_name', 'assetfile') }),
    fixtureRecord(IDS.robin, 'person', p, { name: 'Robin Vale', role: 'dp', departments: ['camera'], title: 'DP', phone: '+1 (555) 010-0101', email: 'robin@harbor.example', ...marked('person', IDS.robin, ['notes', 'full_view', 'assistant_all_departments']), custom: { Agent: mark('person', 'custom', IDS.robin) } }),
    fixtureRecord(IDS.mara, 'person', p, { name: 'Mara', departments: ['cast'], phone: '555-0103', email: 'mara@harbor.example', notes: mark('person', 'notes', IDS.mara) }),
    fixtureRecord(IDS.teo, 'person', p, { name: 'Teo', role: 'key-grip', departments: ['grip-electric'], phone: '555-0102', contact_on_sheet: true }),
    // On no day: never on the page.
    fixtureRecord(IDS.ida, 'person', p, { name: mark('person', 'name', IDS.ida), departments: ['art'], phone: mark('person', 'phone', IDS.ida) }),
    fixtureRecord('away', 'availability', IDS.robin, { from: '2026-12-20', to: '2026-12-22', state: 'away', note: mark('availability', 'note', 'away') }),
    fixtureRecord(IDS.day1, 'shoot_day', p, { date: '2026-12-14', call_time: '07:00', wrap_time: '19:00', people_ids: [IDS.robin, IDS.mara, IDS.teo], notes: mark('shoot_day', 'notes', IDS.day1), crew: { [mark('shoot_day', 'crew', IDS.day1)]: 'confirmed' }, gear_ids: [mark('shoot_day', 'gear_ids', IDS.day1)] }),
    fixtureRecord(IDS.day2, 'shoot_day', p, { date: '2026-12-15', call_time: '06:30', wrap_time: '18:00', people_ids: [IDS.robin, IDS.teo], notes: mark('shoot_day', 'notes', IDS.day2) }),
    fixtureRecord(IDS.day3, 'shoot_day', p, { call_time: '08:00', people_ids: [] }),
    fixtureRecord('cs1', 'callsheet', IDS.day1, {
      notes: 'Bring layers.',
      safety_notes: 'Watch the pier edge.',
      department_calls: { camera: '06:30', [mark('callsheet', 'department_calls', 'cs1')]: 'soon' },
      person_times: { [IDS.mara]: { call: '08:00', hmu_ready: '08:45', on_set: '09:30', note: mark('callsheet', 'person_times', 'cs1') } },
    }),
    fixtureRecord('issued1', 'media', 'cs1', { kind: 'pdf', issue_version: 1, issued_at: '2026-12-10T18:04:00.000Z', issued_by: mark('media', 'issued_by', 'issued1'), fingerprint: mark('media', 'fingerprint', 'issued1'), fingerprint_version: 1, file: SHA(5), source_name: mark('media', 'source_name', 'issued1') }),
    fixtureRecord('cs2', 'callsheet', IDS.day2, { notes: 'Day two.' }),
    fixtureRecord(IDS.pier, 'location', p, {
      name: 'Pier 9',
      status: 'confirmed',
      address: '9 Harbor Walk\nNew York',
      parking: 'Lot B',
      power: '2 × 20 A',
      latitude: 40.7003,
      longitude: -74.0121,
      map_name: 'Pier 9, Harbor Walk',
      time_zone: 'America/New_York',
      country_code: 'US',
      hospital_name: 'Bay General',
      hospital_address: '3 Bay Road',
      hospital_phone: '555-0111',
      hospital_emergency: true,
      hospital_source: 'osm',
      hospital_latitude: 40.71,
      hospital_longitude: -74.01,
      contact_name: 'Lou',
      contact_phone: '555-0104',
      map_moved: true,
      ...marked('location', IDS.pier, ['contact_email', 'notes', 'light_photo_id']),
      custom: { Gate: mark('location', 'custom', IDS.pier) },
    }),
    // A scout photo: never, nor its place and time.
    fixtureRecord('scout', 'media', IDS.pier, { kind: 'image', file: SHA(6), width: 40, height: 30, taken_at: mark('media', 'taken_at', 'scout'), source_name: mark('media', 'source_name', 'scout') }),
    fixtureRecord(IDS.shed, 'location', p, { name: 'Boat shed', address: '2 Slip Lane', contact_name: 'Ida', contact_phone: '555-0105', contact_email: mark('location', 'contact_email', IDS.shed) }),
    fixtureRecord('ana', 'character', p, { name: 'Ana', cast_id: IDS.mara }),
    fixtureRecord('ben', 'character', p, { name: 'Ben' }),
    fixtureRecord(IDS.dock, 'scene', p, {
      number: '1',
      name: 'Dock',
      int_ext: 'EXT',
      day_night: 'DAY',
      location_id: IDS.pier,
      page_eighths: 12,
      character_ids: ['ana', 'ben'],
      ...marked('scene', IDS.dock, ['breakdown_props', 'breakdown_wardrobe', 'breakdown_vehicles', 'breakdown_stunts', 'breakdown_vfx']),
      palette: { name: mark('scene', 'palette', IDS.dock) },
      department_approvals: { camera: { note: mark('scene', 'department_approvals', IDS.dock) } },
      secret: mark('scene', 'secret', IDS.dock),
    }),
    fixtureRecord(IDS.diner, 'scene', p, { number: '2', name: 'Diner', int_ext: 'INT', day_night: 'NIGHT', location_id: IDS.shed, page_eighths: 3 }),
    fixtureRecord(IDS.setup, 'setup', IDS.dock, { name: 'Wide side' }),
    fixtureRecord('f1', 'shot', IDS.dock, {
      number: '1A',
      size: 'WS',
      lens_mm: 35,
      lens_id: 'lens1',
      t_stop: 2.8,
      status: 'need',
      action: 'Ana walks the pier.',
      dialogue: 'Where were you?',
      media_id: 'pic1',
      crop: { x: 0.4, y: 0.5, zoom: 1.2 },
      picture_ai: true,
      shoot_day_id: IDS.day1,
      setup_id: IDS.setup,
      height: 'Shoulder',
      ...marked('shot', 'f1', ['title', 'support', 'move', 'clip']),
      departments: [mark('shot', 'departments', 'f1')],
      department_status: { camera: { note: mark('shot', 'department_status', 'f1') } },
      gear_ids: [mark('shot', 'gear_ids', 'f1')],
      custom: { Owner: mark('shot', 'custom', 'f1') },
    }),
    fixtureRecord('pic1', 'media', 'f1', { kind: 'image', file: SHA(7), width: 1600, height: 900, ...marked('media', 'pic1', ['mime', 'source_path', 'source_name', 'taken_at', 'url']) }),
    fixtureRecord('st1', 'stroke', 'f1', { tool: 'pen', points: [0.1, 0.1, 0.5, 0.5], width: 2 }),
    fixtureRecord('n1', 'note', IDS.dock, { text: mark('note', 'text', 'n1') }),
    fixtureRecord('f2', 'shot', IDS.dock, { number: '1B', size: 'CU', status: 'have', shoot_day_id: IDS.day1, setup_id: IDS.setup }),
    fixtureRecord('f3', 'shot', IDS.diner, { number: '2A', size: 'MS', status: 'need', shoot_day_id: IDS.day2, location_id: IDS.pier, action: 'Ben waits.' }),
    fixtureRecord('body1', 'gear_item', p, { name: 'Sony FX3', kind: 'camera_body', camera_letter: 'A', sensor_mode: 'Full frame 16:9', sensor_width_mm: 35.6, sensor_height_mm: 20, department: 'camera', ...marked('gear_item', 'body1', ['owner', 'day_rate', 'notes', 'source', 'quantity']) }),
    fixtureRecord('lens1', 'gear_item', p, { name: 'Zoom 24–70', kind: 'lens', focal_min_mm: 24, focal_max_mm: 70, squeeze: 1, owner: mark('gear_item', 'owner', 'lens1') }),
    fixtureRecord('fresnel', 'gear_item', p, { name: '650 W fresnel', kind: 'gear', watts: 650, day_rate: mark('gear_item', 'day_rate', 'fresnel') }),
    // Named by nothing the plans draw: never.
    fixtureRecord('spare', 'gear_item', p, { name: mark('gear_item', 'name', 'spare'), kind: 'gear' }),
    fixtureRecord('dept', 'department', p, { ...marked('department', 'dept', ['name', 'department', 'assistant_may_read']) }),
    fixtureRecord('board1', 'board', p, { ...marked('board', 'board1', ['name', 'kind', 'department']) }),
    fixtureRecord('item1', 'board_item', 'board1', { ...marked('board_item', 'item1', ['kind', 'text', 'source_path', 'credit']) }),
    fixtureRecord('sugg1', 'suggestion', p, { ...marked('suggestion', 'sugg1', ['kind', 'note', 'author', 'target_label']) }),
    fixtureRecord('preset1', 'settings_preset', p, { ...marked('settings_preset', 'preset1', ['name', 'settings']) }),
    fixtureRecord('folder1', 'folder', p, { ...marked('folder', 'folder1', ['name', 'sharing']) }),
    fixtureRecord('design1', 'design', p, { ...marked('design', 'design1', ['name']) }),
    fixtureRecord('comment1', 'comment', p, { ...marked('comment', 'comment1', ['text']) }),
    // In the Trash, and under something in it.
    fixtureRecord('gone', 'scene', p, { number: mark('scene', 'number', 'gone'), name: mark('scene', 'name', 'gone') }, '2026-12-09T10:00:00.000Z'),
    fixtureRecord('under', 'shot', 'gone', { number: mark('shot', 'number', 'under'), status: 'need', shoot_day_id: IDS.day1 }),
    fixtureRecord('gonePerson', 'person', p, { name: mark('person', 'name', 'gonePerson'), phone: mark('person', 'phone', 'gonePerson') }, '2026-12-09T10:00:00.000Z'),
    // A type this version doesn't know, and parents that run in a circle.
    fixtureRecord('reel', 'reel' as RecordType, p, { name: mark('reel', 'name', 'reel') }),
    fixtureRecord('loopA', 'scene', 'loopB', { number: mark('scene', 'number', 'loopA'), name: mark('scene', 'name', 'loopA') }),
    fixtureRecord('loopB', 'scene', 'loopA', { number: mark('scene', 'number', 'loopB'), name: mark('scene', 'name', 'loopB') }),
    // Outside the project.
    fixtureRecord('other', 'project', null, { title: mark('project', 'title', 'other') }),
    fixtureRecord('otherScene', 'scene', 'other', { number: '9', name: mark('scene', 'name', 'otherScene') }),
    ...extra,
  ];
  // A stored key `__proto__` (a file can hold one): only ever a key.
  const dock = list.find((r) => r.id === IDS.dock);
  const odd = JSON.parse(`{"__proto__": {"polluted": "${mark('scene', '__proto__', IDS.dock)}"}, "constructor": "${mark('scene', 'constructor', IDS.dock)}"}`) as Props;
  for (const [key, value] of Object.entries(odd)) if (dock) Object.defineProperty(dock.props, key, { value, enumerable: true, writable: true, configurable: true });
  let records: Record<string, SbdRecord> = Object.fromEntries(list.map((r) => [r.id, r]));

  // The room, its walls, a camera on the FX3 shooting 1A and 1B, and a light on the fresnel, by the app's own edits.
  const apply = (changes: readonly Change[]) => {
    records = applyToRecords(records, changes, AT, 'local').records;
  };
  apply(startRoomChanges(records, p, IDS.dock, 'room1'));
  apply(drawWallsChanges(records, IDS.dock, [{ x: -300, y: -200 }, { x: 300, y: -200 }]).changes);
  const view = { sceneId: IDS.dock, setupId: IDS.setup };
  apply(placeIconChanges(records, view, 'camera/camera', { x: 0, y: 1 }, IDS.camera, 'setupPlan'));
  apply(placeIconChanges(records, view, 'lighting/fresnel', { x: 2, y: -1 }, IDS.light));
  apply(cameraBodyChanges(records, IDS.camera, 'body1'));
  apply(assignFrameChanges(records, 'f1', IDS.camera));
  apply(assignFrameChanges(records, 'f2', IDS.camera));
  apply([{ kind: 'update', id: IDS.light, set: { gear_id: 'fresnel', height_m: 2.4, copied_from: mark('plan_item', 'copied_from', IDS.light) } }]);
  return records;
}

/** The text of every value in a record, deep, for a test that looks for markers. */
export function textsIn(value: JsonValue | undefined): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(textsIn);
  if (typeof value === 'object' && value !== null) return Object.entries(value).flatMap(([key, item]) => [key, ...textsIn(item)]);
  return [];
}
