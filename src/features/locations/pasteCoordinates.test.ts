import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SbdRecord } from '../../core/model/record';
import type { Change } from '../../core/ops/ops';

// A location's place by pasted coordinates (6.5.5): one edit with the place as read, `map_moved` set as a moved pin's,
// the address as typed; and no request of any kind: no address search, no Rust command, no fetch.

const tauri = vi.hoisted(() => ({ invoke: vi.fn(), isTauri: () => true }));
vi.mock('@tauri-apps/api/core', () => tauri);
const search = vi.hoisted(() => ({ searchOnline: vi.fn() }));
vi.mock('../../app/addressSearch', () => search);

const { putPastedCoordinates } = await import('./pasteCoordinates');
const { pasteCoordinatesChanges } = await import('./locationEdits');
const { projectStore } = await import('../../app/projectStore');

const location = (props: SbdRecord['props'], trashedAt: string | null = null): SbdRecord => ({
  id: 'l1',
  type: 'location',
  parentId: 'p',
  sortKey: 'a',
  props,
  trashedAt,
  trashedBy: null,
  createdAt: '2026-11-16T12:00:00.000Z',
  updatedAt: '2026-11-16T12:00:00.000Z',
});
const typed = { name: 'Millennium Park', address: '201 E Randolph St, Chicago', status: 'tbd' };
const placed = { ...typed, latitude: -13.51677, longitude: -71.97875, map_name: 'Plaza de Armas, Cusco, Peru' };

let groups: Change[][];
const fetchSpy = vi.fn();

beforeEach(() => {
  groups = [];
  tauri.invoke.mockReset();
  search.searchOnline.mockReset();
  fetchSpy.mockReset();
  vi.stubGlobal('fetch', fetchSpy);
  const records = { l1: location(typed) };
  projectStore.setState({
    records,
    applyWith: (build: (now: typeof records) => { changes: Change[] }) => {
      const { changes } = build(records);
      if (changes.length > 0) groups.push(changes);
      return Promise.resolve(changes.length > 0);
    },
  } as never);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('pasting coordinates on a location', () => {
  it('is one op setting the place as read, placed by hand, the address kept, and requests nothing', async () => {
    const outcome = await putPastedCoordinates('l1', '41.882612, -87.622634');
    expect(outcome).toEqual({ ok: true, place: { latitude: 41.882612, longitude: -87.622634 }, written: true });
    expect(groups).toEqual([[{ kind: 'update', id: 'l1', set: { latitude: 41.882612, longitude: -87.622634, map_moved: true, map_name: '41.88261, -87.62263' } }]]);
    // Nothing touches the address.
    expect(JSON.stringify(groups)).not.toContain('address');
    expect(search.searchOnline).not.toHaveBeenCalled();
    expect(tauri.invoke).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('reads Google Maps’ degrees, minutes and seconds too', async () => {
    const outcome = await putPastedCoordinates('l1', `41°52'57.4"N 87°37'21.4"W`);
    expect(outcome.ok).toBe(true);
    expect(groups).toHaveLength(1);
  });

  it('refuses what isn’t coordinates, saying why, writing and requesting nothing', async () => {
    expect(await putPastedCoordinates('l1', '41,8826, -87,6226')).toEqual({ ok: false, reason: 'decimalComma' });
    expect(await putPastedCoordinates('l1', 'Millennium Park')).toEqual({ ok: false, reason: 'unreadable' });
    expect(await putPastedCoordinates('l1', '91, 0')).toEqual({ ok: false, reason: 'latitude' });
    expect(groups).toEqual([]);
    expect(search.searchOnline).not.toHaveBeenCalled();
    expect(tauri.invoke).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('names a searched place’s pin by its new coordinates, leaves its hospital, and is nothing where the pin already is', () => {
    const records = { l1: location({ ...placed, hospital_name: 'Hospital Regional', hospital_latitude: -13.52, hospital_longitude: -71.97 }) };
    const changes = pasteCoordinatesChanges(records, 'l1', 41.8826, -87.6226);
    expect(changes).toEqual([{ kind: 'update', id: 'l1', set: { latitude: 41.8826, longitude: -87.6226, map_moved: true, map_name: '41.88260, -87.62260' } }]);
    // A dragged pin (movePin) touches no hospital prop, and nor does this.
    expect(JSON.stringify(changes)).not.toContain('hospital');
    expect(pasteCoordinatesChanges(records, 'l1', placed.latitude, placed.longitude)).toEqual([]);
    expect(pasteCoordinatesChanges({ l1: location(typed, '2026-11-16T12:00:00.000Z') }, 'l1', 1, 2)).toEqual([]);
    expect(pasteCoordinatesChanges(records, 'l1', 91, 0)).toEqual([]);
  });
});
