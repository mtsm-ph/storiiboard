import { beforeEach, describe, expect, it, vi } from 'vitest';
import { callSheet } from '../../../core/model/callsheet';
import { heldSheetMaps } from './gather';
import { fixtureRecord, harborLights, IDS } from './webPageFixture';

// A Stop heard before each location's map is composed from the tiles this computer holds (Export as a web page). The
// tile cache, the provider's settings and the composing canvas are stand-ins.

const composed: string[] = [];
let onCompose: () => void = () => undefined;

vi.mock('../../../app/mapTiles', () => ({ tilesOnline: true, tileProviderNow: () => Promise.resolve(null) }));
vi.mock('@tauri-apps/api/core', async (importOriginal) => ({ ...(await importOriginal<object>()), invoke: () => Promise.resolve(new Uint8Array([1, 2, 3]).buffer) }));
vi.mock('../../callsheets/composeMap', () => ({
  composeMap: (place: { latitude: number }) => {
    composed.push(String(place.latitude));
    onCompose();
    return Promise.resolve(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]));
  },
}));

const p = IDS.project;

/** Day 1's sheet, with two places: the pier and a yard. */
function sheet() {
  const records = harborLights([
    fixtureRecord('yard', 'location', p, { name: 'Yard', latitude: 40.71, longitude: -74.0, map_name: 'Yard, Harbor Walk' }),
    fixtureRecord('fYard', 'shot', IDS.dock, { number: '1C', status: 'need', shoot_day_id: IDS.day1, location_id: 'yard' }),
  ]);
  const made = callSheet(records, p, IDS.day1);
  if (!made) throw new Error('no sheet');
  return made;
}

beforeEach(() => {
  composed.length = 0;
  onCompose = () => undefined;
});

describe('the maps held on this computer', () => {
  it('hears a Stop before each location: no further map composed, and the abort thrown', async () => {
    const controller = new AbortController();
    onCompose = () => {
      controller.abort();
    };
    const thrown: unknown = await heldSheetMaps(sheet(), new Set(), controller.signal).then(
      () => null,
      (error: unknown) => error,
    );
    expect(thrown).toBe(controller.signal.reason);
    expect(composed).toHaveLength(1);
  });

  it('composes each location’s map when nobody stops it', async () => {
    const maps = await heldSheetMaps(sheet(), new Set(), new AbortController().signal);
    expect(composed).toHaveLength(2);
    expect([...maps.keys()].sort()).toEqual([IDS.pier, 'yard']);
  });
});
