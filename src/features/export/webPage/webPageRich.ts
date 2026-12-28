import { DIFFUSION_ICON, FLAG_ICON, NORTH_ICON, startRoomChanges, SUN_ICON } from '../../../core/model/plan';
import { nextPositionChanges, placeMarkChanges } from '../../../core/model/planBlocking';
import { assignFrameChanges, cameraBodyChanges } from '../../../core/model/planCamera';
import type { Props, SbdRecord } from '../../../core/model/record';
import { applyToRecords, type Change } from '../../../core/ops/ops';
import { drawMeasuresChanges, openingSpot, placeIconChanges, placeOpeningChanges, shownItemsKeeper } from '../../birdseye/plan/planItems';
import { fixtureRecord, harborLights, IDS } from './webPageFixture';

// Harbor Lights made rich for the web page's tests (Export as a web page): every field each section reads, on a record
// that section prints, so a test can hold the page's records to the project's own reading in every mix of sections. Made
// by the app's own edits where there is one. Tests only: nothing in the app imports it.

type Records = Readonly<Record<string, SbdRecord>>;

const AT = '2026-12-07T10:00:00.000Z';
const p = IDS.project;

/** Each location's zone looked up from its place, as the call sheet and the sun are given them: the pier's is typed. */
export const RICH_ZONES: ReadonlyMap<string, string | null> = new Map([[IDS.shed, 'America/New_York']]);

/** The rich sample's records. */
export function webPageRich(): Records {
  let records: Records = harborLights([
    // An older scene that names its characters in words (before 3.13), with a room and a setup of its own.
    fixtureRecord('old', 'scene', p, { number: '7', name: 'Attic', int_ext: 'INT', day_night: 'NIGHT', characters: ['Ana', 'Ben'], location_id: IDS.shed }),
    fixtureRecord('suOld', 'setup', 'old', { name: 'High' }),
    // Shot at the pier though its scene is set in the boat shed: its plan's sun is the pier's.
    fixtureRecord('fOld', 'shot', 'old', { number: '7A', status: 'need', shoot_day_id: IDS.day2, setup_id: 'suOld', lens_mm: 50, location_id: IDS.pier }),
    fixtureRecord('body2', 'gear_item', p, { name: 'Arri Alexa', kind: 'camera_body', camera_letter: 'B', sensor_mode: 'Open gate', sensor_width_mm: 28.25, sensor_height_mm: 18.17 }),
    // A phone's sensor, its focal lengths full-frame equivalents; its letter an earlier body holds.
    fixtureRecord('body3', 'gear_item', p, { name: 'Pocket phone', kind: 'camera_body', camera_letter: 'A', sensor_width_mm: 36, sensor_height_mm: 24, focal_equivalent: true }),
    fixtureRecord('ana2x', 'gear_item', p, { name: 'Anamorphic 50', kind: 'lens', focal_min_mm: 50, focal_max_mm: 50, squeeze: 2 }),
    // A lens only the dock's camera names, which shows a frame whose lens is read instead: this one is read nowhere.
    fixtureRecord('own35', 'gear_item', p, { name: 'Spare 35', kind: 'lens', focal_min_mm: 35, focal_max_mm: 35, squeeze: 1.5 }),
    fixtureRecord('same', 'scene', p, { number: '8', name: 'Dock later', int_ext: 'EXT', day_night: 'DAY', location_id: IDS.pier, character_ids: ['ana'] }),
    fixtureRecord('suSame', 'setup', 'same', { name: 'Same room' }),
    fixtureRecord('fSame', 'shot', 'same', { number: '8A', status: 'need', shoot_day_id: IDS.day2, setup_id: 'suSame', lens_mm: 50, lens_id: 'ana2x' }),
    fixtureRecord('plate', 'media', IDS.pier, { kind: 'image', file: 'd'.repeat(64), width: 400, height: 300, source_name: 'plan.png' }),
    // A scene from before 1.6, its name kept as its heading, with a frame of day 1 in no setup, shot in a yard: the only
    // frame anywhere there.
    fixtureRecord('yard', 'location', p, { name: 'Yard', parking: 'By the gate' }),
    fixtureRecord('olden', 'scene', p, { number: '10', heading: 'Cellar', int_ext: 'INT', day_night: 'NIGHT', location_id: IDS.pier, page_eighths: 2 }),
    fixtureRecord('fOlden', 'shot', 'olden', { number: '10A', size: 'MCU', status: 'need', shoot_day_id: IDS.day1, lens_mm: 85, location_id: 'yard' }),
  ]);
  // A cast member whose contact prints on the sheet.
  const mara = records[IDS.mara] as SbdRecord;
  records = { ...records, [IDS.mara]: { ...mara, props: { ...mara.props, contact_on_sheet: true } } };
  const apply = (changes: readonly Change[], must = true) => {
    if (must && changes.length === 0) throw new Error('An edit the sample needs made no change');
    records = applyToRecords(records, changes, AT, 'local').records;
  };
  const set = (id: string, props: Props) => {
    if (!records[id]) throw new Error(`No ${id} in the sample`);
    apply([{ kind: 'update', id, set: props }]);
  };
  const view = { sceneId: IDS.dock, setupId: IDS.setup };
  const size = { width: 0.5, depth: 0.5 };
  apply(placeMarkChanges(records, view, { x: 0, y: -1 }, size, 'ana', 'markAna', 'blockDock'));
  apply(nextPositionChanges(records, view, 'markAna', size, { x: 1, y: -1 }, 'markAna2'));
  apply(placeMarkChanges(records, view, { x: -1, y: -1 }, size, 'ben', 'markBen'));
  apply(placeMarkChanges(records, view, { x: -1, y: 0 }, size, null, 'markPlain'));
  apply(nextPositionChanges(records, view, IDS.camera, size, { x: 1.5, y: 1.5 }, 'camMark'));
  apply(placeIconChanges(records, view, NORTH_ICON, { x: 2, y: 2 }, 'north1'));
  apply(placeIconChanges(records, view, SUN_ICON, { x: -2, y: 2 }, 'sun1'));
  apply(placeIconChanges(records, view, FLAG_ICON, { x: 1, y: 0 }, 'flag1'));
  apply(drawMeasuresChanges(records, IDS.dock, [{ x: -300, y: -200 }, { x: 0, y: -200 }]).changes);
  const spot = openingSpot(shownItemsKeeper()(records, IDS.dock, IDS.setup), { x: 0, y: -200 }, 'window', 1);
  if (spot) apply(placeOpeningChanges(records, spot, 'window', 'win1', view));
  const oldView = { sceneId: 'old', setupId: 'suOld' };
  apply(startRoomChanges(records, p, 'old', 'roomOld'));
  apply(placeMarkChanges(records, oldView, { x: 0, y: 0 }, size, 'ben', 'markOldBen', 'blockOld'));
  apply(placeIconChanges(records, oldView, 'camera/camera', { x: 0, y: 1 }, 'camOld', 'planOld'));
  // The frame on it, so the cone has a lens; its body is the project's default. A sun path for the frame's own place.
  apply(assignFrameChanges(records, 'fOld', 'camOld'));
  apply(placeIconChanges(records, oldView, SUN_ICON, { x: -1, y: 1 }, 'sunOld'));
  // A second setup whose one frame of day 1 is already shot: on no plan of that day.
  apply([
    { kind: 'create', record: { id: 'suOld2', type: 'setup', parentId: 'old', sortKey: 'zz', props: { name: 'Low' } } },
    { kind: 'create', record: { id: 'fOld2', type: 'shot', parentId: 'old', sortKey: 'zz', props: { number: '7B', status: 'have', shoot_day_id: IDS.day1, setup_id: 'suOld2' } } },
  ]);
  // A second scene in scene 1's room, its camera on the second body, one on the third, whose letter an earlier body holds.
  apply([{ kind: 'update', id: 'same', set: { room_id: 'room1' } }]);
  const sameView = { sceneId: 'same', setupId: 'suSame' };
  apply(placeIconChanges(records, sameView, 'camera/camera', { x: 1, y: 1 }, 'camSame', 'planSame'));
  apply(cameraBodyChanges(records, 'camSame', 'body2'));
  apply(assignFrameChanges(records, 'fSame', 'camSame'));
  apply(placeIconChanges(records, sameView, 'camera/camera', { x: 2, y: 1 }, 'camThird'));
  apply(cameraBodyChanges(records, 'camThird', 'body3'));
  apply(placeIconChanges(records, sameView, 'camera/camera', { x: 2, y: 2 }, 'camDefault'));
  // The phone on its side, with a focal length of its own; the default body's camera with an anamorphic lens, upright.
  set('camThird', { lens_mm: 26, on_side: true });
  set('camDefault', { lens_mm: 35 });
  apply(placeIconChanges(records, sameView, DIFFUSION_ICON, { x: 0.5, y: 0 }, 'diff1'));
  apply(placeMarkChanges(records, { sceneId: 'same', setupId: null }, { x: 0, y: -1 }, size, 'ana', 'markSame', 'blockSame'));
  apply([{ kind: 'create', record: { id: 'under1', type: 'plan_item', parentId: 'room1', sortKey: 'Zz', props: { kind: 'underlay', x: -4, y: -3, width: 8, height: 6, rotation: 0, media_id: 'plate', scaled: true, scale_m: 8 } } }]);
  const doorSpot = openingSpot(shownItemsKeeper()(records, IDS.dock, IDS.setup), { x: 200, y: -200 }, 'door', 1);
  if (doorSpot) apply(placeOpeningChanges(records, doorSpot, 'door', 'door1', view));

  // Every field a plan item can hold, on something that reads it.
  const wall = Object.values(records).find((r) => r.type === 'plan_item' && r.props.kind === 'wall');
  if (!wall) throw new Error('No wall in the sample');
  set(wall.id, { name: 'North wall', height_m: 3 });
  set('win1', { sill_height_m: 0.9, top_height_m: 2.1, name: 'Bay window', width_m: 1.6 });
  // Ana's two positions, numbered by their own order, not by the order they were drawn in.
  set('markAna', { order: 'b' });
  set('markAna2', { order: 'a' });
  // The shown frame's height is the camera's.
  set('f2', { height: 'Hip' });
  set('door1', { hinge: 'end', swing: 'right', height_m: 2.1, name: 'Front door' });
  set('room1', { ceiling_height_m: 3.2, name: 'The dock' });
  set(IDS.camera, { shown_shot_id: 'f2', height_m: 1.4, name: 'Main', lens_id: 'own35' });
  set('camDefault', { lens_id: 'ana2x', stop_at_walls: false, height_m: 1.8, name: 'Crane' });
  set('flag1', { name: 'Floppy', height_m: 2 });
  set('sun1', { time: '16:30' });
  set('north1', { name: 'True north' });
  const measure = Object.values(records).find((r) => r.type === 'plan_item' && r.props.kind === 'measure');
  if (!measure) throw new Error('No measure in the sample');
  set(measure.id, { name: 'Dock width' });
  apply(placeIconChanges(records, view, 'lighting/fresnel', { x: -2, y: 1 }, 'light2'));
  set('light2', { watts: 800, beam_deg: 30, stop_at_walls: false, name: 'Key', locked: true });
  // A set piece with a name and a height, a zone and a note, and an icon this version doesn't know.
  for (const [icon, id, name] of [
    ['set-art/table', 'pTable', 'Long table'],
    ['production/zone', 'pZone', 'Video village'],
    ['production/note', 'pNote', 'Wet floor'],
  ] as const) {
    apply(placeIconChanges(records, view, icon, { x: 1, y: 3 }, id));
    set(id, { name });
  }
  set('pTable', { height_m: 0.8 });
  const table = records.pTable as SbdRecord;
  apply([{ kind: 'create', record: { ...table, id: 'pNew', sortKey: 'zzNew', props: { ...table.props, icon: 'camera/hoverboard', name: 'Hoverboard' } } }]);
  // A turned item of each kind that turns.
  for (const id of [IDS.camera, IDS.light, 'flag1', 'diff1', 'pTable', 'pZone', 'markPlain', 'under1', 'north1', 'win1', wall.id]) set(id, { rotation: 30 });
  set(p, { aspect_ratio: '2.39:1' });
  // A sketch drawn with a pen's pressure, one for each point.
  set('st1', { pressures: [0.4, 0.9] });

  // A setup with no frame and a sun path of its own place and date, in a scene from before 1.6 (its name its heading).
  apply([
    { kind: 'create', record: { id: 'late', type: 'scene', parentId: p, sortKey: 'zz', props: { number: '9', heading: 'Roof', int_ext: 'EXT', day_night: 'DAY' } } },
    { kind: 'create', record: { id: 'suLate', type: 'setup', parentId: 'late', sortKey: 'a', props: { name: 'Roof side' } } },
  ]);
  apply(startRoomChanges(records, p, 'late', 'roomLate'));
  const lateView = { sceneId: 'late', setupId: 'suLate' };
  apply(placeIconChanges(records, lateView, NORTH_ICON, { x: 2, y: 2 }, 'northLate', 'planLate'));
  apply(placeIconChanges(records, lateView, SUN_ICON, { x: 0, y: 0 }, 'sunLate', 'planLate'));
  set('sunLate', { own_latitude: 40.7, own_longitude: -74, own_date: '2026-12-20', time: '09:15' });
  // Two frames of one day in one setup, the second shot elsewhere than its scene.
  apply([{ kind: 'create', record: { id: 'fSame2', type: 'shot', parentId: 'same', sortKey: 'b', props: { number: '8B', status: 'need', shoot_day_id: IDS.day2, setup_id: 'suSame', location_id: IDS.shed } } }]);

  // A scene with no setup, with a room, a mark and (where the app places one there) a sun path.
  apply([{ kind: 'create', record: { id: 'nosetup', type: 'scene', parentId: p, sortKey: 'zzz', props: { number: '11', name: 'Yard', int_ext: 'EXT', day_night: 'DAY', character_ids: ['ben'] } } }]);
  apply(startRoomChanges(records, p, 'nosetup', 'roomNoSetup'));
  const bareView = { sceneId: 'nosetup', setupId: null };
  apply(placeMarkChanges(records, bareView, { x: 0, y: 0 }, size, 'ben', 'markBare', 'blockBare'));
  apply(placeIconChanges(records, bareView, SUN_ICON, { x: 1, y: 1 }, 'sunBare'), false);
  return records;
}
