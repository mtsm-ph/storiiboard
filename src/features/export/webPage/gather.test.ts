import { describe, expect, it } from 'vitest';
import { setLocale, t } from '../../../core/i18n';
import { WEB_SECTIONS, type WebPageChoice } from '../../../core/model/webPage';
import { gatherWebPage, type GatherParts } from './gather';
import { fakeJpeg, fakePng } from './webPageStandIns';
import { fixtureRecord, harborLights, IDS } from './webPageFixture';

// What the web page gathers before it is written: the map's credit by the contacts switch, and a Stop heard while the
// zones are looked up and while the days are gathered.

const p = IDS.project;
const choice = (more: Partial<WebPageChoice> = {}): WebPageChoice => ({ sections: new Set(WEB_SECTIONS), dayId: null, leaveOutContacts: false, leaveOutText: false, ...more });

interface Asked {
  zones: number;
  forecasts: number;
  maps: number;
  logos: number;
  fonts: number;
}

function partsWith(credit: string, asked: Asked, onForecast: () => void = () => undefined): GatherParts {
  return {
    zoneAt: () => {
      asked.zones += 1;
      return Promise.resolve('America/New_York');
    },
    forecasts: () => {
      asked.forecasts += 1;
      onForecast();
      return Promise.resolve(new Map());
    },
    maps: (sheet, skip) => {
      asked.maps += 1;
      const maps = new Map<string, { jpeg: Uint8Array; credit: string }>();
      for (const location of sheet.locations) if (location.place && !skip.has(location.record.id)) maps.set(location.record.id, { jpeg: fakeJpeg(1), credit });
      return Promise.resolve(maps);
    },
    fonts: () => {
      asked.fonts += 1;
      return Promise.resolve({ fonts: { sans: new Uint8Array([1]), mono: new Uint8Array([2]) }, licences: { interTight: 'x', jetBrainsMono: 'y' }, icon: fakePng(1) });
    },
    logo: () => {
      asked.logos += 1;
      return Promise.resolve(null);
    },
  };
}

const options = { projectName: 'harbor-lights', app: 'google' as const, units: 'metric' as const, file: null };

describe('gathering the web page', () => {
  it('takes a phone or an email out of the map’s credit with every one left out, and only then', async () => {
    setLocale('en');
    const own = 'Tiles: Robin, robin@studio.example';
    const fresh = (): Asked => ({ zones: 0, forecasts: 0, maps: 0, logos: 0, fonts: 0 });
    const off = await gatherWebPage(harborLights(), p, choice({ leaveOutContacts: true }), options, partsWith(own, fresh()));
    const offCredit = off.maps.get(IDS.pier)?.credit ?? '';
    expect(offCredit).toContain('Robin');
    expect(offCredit).not.toContain('robin@studio.example');
    expect(offCredit).not.toContain('@');
    const on = await gatherWebPage(harborLights(), p, choice(), options, partsWith(own, fresh()));
    expect(on.maps.get(IDS.pier)?.credit).toBe(own);
    // OpenStreetMap's own credit, as it is, either way.
    const osm = t('map.credit');
    const osmOff = await gatherWebPage(harborLights(), p, choice({ leaveOutContacts: true }), options, partsWith(osm, fresh()));
    expect(osmOff.maps.get(IDS.pier)?.credit).toBe(osm);
  });

  it('hears a Stop during the first day’s forecasts: no further zone, forecast or map call, and the abort thrown', async () => {
    const controller = new AbortController();
    const asked: Asked = { zones: 0, forecasts: 0, maps: 0, logos: 0, fonts: 0 };
    let zonesAtStop = -1;
    const parts = partsWith('© OpenStreetMap contributors', asked, () => {
      zonesAtStop = asked.zones;
      controller.abort();
    });
    const gathered = gatherWebPage(harborLights(), p, choice(), { ...options, signal: controller.signal }, parts);
    const thrown: unknown = await gathered.then(
      () => null,
      (error: unknown) => error,
    );
    expect(controller.signal.aborted).toBe(true);
    expect(thrown).toBe(controller.signal.reason);
    expect(asked.forecasts).toBe(1);
    expect(asked.maps).toBe(0);
    expect(asked.zones).toBe(zonesAtStop);
  });

  it('hears a Stop before each zone lookup: no further lookup, no day gathered, and the abort thrown', async () => {
    // Two places on the page: the pier, and a yard a frame of day 1 is shot at.
    const records = harborLights([
      fixtureRecord('yard', 'location', p, { name: 'Yard', latitude: 40.71, longitude: -74.0, map_name: 'Yard, Harbor Walk' }),
      fixtureRecord('fYard', 'shot', IDS.dock, { number: '1C', status: 'need', shoot_day_id: IDS.day1, location_id: 'yard' }),
    ]);
    const controller = new AbortController();
    const asked: Asked = { zones: 0, forecasts: 0, maps: 0, logos: 0, fonts: 0 };
    const parts = partsWith('x', asked);
    const zoneAt = parts.zoneAt;
    parts.zoneAt = (latitude, longitude) => {
      controller.abort();
      return zoneAt(latitude, longitude);
    };
    const thrown: unknown = await gatherWebPage(records, p, choice(), { ...options, signal: controller.signal }, parts).then(
      () => null,
      (error: unknown) => error,
    );
    expect(thrown).toBe(controller.signal.reason);
    expect(asked.zones).toBe(1);
    expect(asked.forecasts).toBe(0);
    // Not passing by having one place: both are asked when nobody stops it.
    const all: Asked = { zones: 0, forecasts: 0, maps: 0, logos: 0, fonts: 0 };
    await gatherWebPage(records, p, choice(), options, partsWith('x', all));
    expect(all.zones).toBe(2);
  });

  it('hears a Stop during the last zone lookup with no call sheet chosen: neither the logo nor the fonts are asked for', async () => {
    const plans = choice({ sections: new Set(['plans'] as const) });
    // How many lookups there are, and that the logo and fonts are asked for when nobody stops it.
    const all: Asked = { zones: 0, forecasts: 0, maps: 0, logos: 0, fonts: 0 };
    await gatherWebPage(harborLights(), p, plans, options, partsWith('x', all));
    expect(all.zones).toBeGreaterThan(0);
    expect([all.logos, all.fonts]).toEqual([1, 1]);
    const controller = new AbortController();
    const asked: Asked = { zones: 0, forecasts: 0, maps: 0, logos: 0, fonts: 0 };
    const parts = partsWith('x', asked);
    const zoneAt = parts.zoneAt;
    parts.zoneAt = (latitude, longitude) => {
      const zone = zoneAt(latitude, longitude);
      if (asked.zones === all.zones) controller.abort();
      return zone;
    };
    const thrown: unknown = await gatherWebPage(harborLights(), p, plans, { ...options, signal: controller.signal }, parts).then(
      () => null,
      (error: unknown) => error,
    );
    expect(thrown).toBe(controller.signal.reason);
    expect(asked.zones).toBe(all.zones);
    expect(asked.logos).toBe(0);
    expect(asked.fonts).toBe(0);
  });

  it('gathers every day when nobody stops it', async () => {
    const asked: Asked = { zones: 0, forecasts: 0, maps: 0, logos: 0, fonts: 0 };
    const controller = new AbortController();
    const gathered = await gatherWebPage(harborLights(), p, choice(), { ...options, signal: controller.signal }, partsWith('x', asked));
    expect(asked.forecasts).toBe(3);
    expect(asked.maps).toBe(3);
    expect(gathered.maps.size).toBe(1);
  });
});
