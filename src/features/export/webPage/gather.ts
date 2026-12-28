import { invoke } from '@tauri-apps/api/core';
import { tileProviderNow, tilesOnline } from '../../../app/mapTiles';
import { timeZoneAt } from '../../../app/timeZone';
import { callSheet, type CallSheet } from '../../../core/model/callsheet';
import { withoutContactsDropped } from '../../../core/model/assistantView';
import { mapPlace } from '../../../core/model/location';
import type { SbdRecord } from '../../../core/model/record';
import { webPageDays, webPageRecords, type WebPageChoice } from '../../../core/model/webPage';
import type { WeatherUnits } from '../../../core/net/weather';
import type { ProjectFile } from '../../../core/storage/driver';
import type { DirectionsApp } from '../../../core/storage/settings';
import type { PdfForecast } from '../../callsheets/callSheetPdf';
import { composeMap } from '../../callsheets/composeMap';
import { heldForecasts } from '../../callsheets/exportCallSheet';
import { companyLogoBytes, sheetCompany, type SheetCompany } from '../../callsheets/sheetCompany';
import { mapTilesFor, tileKey } from '../../callsheets/sheetMap';
import { fontBytes } from '../pdfStoryboardFormat';
import { mapCredit } from '../../locations/mapView';
import { issueState, type HeldMap, type IssueState } from './callSheets';
import type { WebPageInput } from './page';

// What the web page gathers before it is written (Export as a web page): the page itself (page.ts) is pure, so this is
// the part that reads the world, and it asks nothing of the network. Zones come from tzf-rs offline; forecasts are the
// ones this computer already holds (never fetched again); maps are composed from the tiles Rust's cache already holds,
// fresh or stale, through `map_tile_held`, which never takes the request gate, never asks the service switch and never
// calls the network. Never tileBytes, tileImage or wantTiles, which may ask. A browser build holds no tiles.

type Records = Readonly<Record<string, SbdRecord>>;

/** One tile as this computer's cache holds it for the provider in use, or null for none. */
async function heldTile(z: number, x: number, y: number): Promise<Uint8Array | null> {
  const answer = await invoke<ArrayBuffer>('map_tile_held', { z, x, y }).catch(() => null);
  const bytes = answer ? new Uint8Array(answer) : null;
  return bytes && bytes.length > 0 ? bytes : null;
}

/**
 * Each of a sheet's locations' maps, from the tiles this computer already holds; none held, no entry. A location in
 * `skip` (its map already composed for another day) isn't composed again. A Stop (`signal`) is heard before each location.
 */
export async function heldSheetMaps(sheet: CallSheet, skip: ReadonlySet<string> = new Set(), signal?: AbortSignal): Promise<Map<string, HeldMap>> {
  const maps = new Map<string, HeldMap>();
  if (!tilesOnline) return maps;
  const places = sheet.locations.flatMap((l) => (l.place && !skip.has(l.record.id) ? [{ id: l.record.id, place: { latitude: l.place.latitude, longitude: l.place.longitude } }] : []));
  if (places.length === 0) return maps;
  // Which server's tiles these are, read from this computer's settings file: when it can't be read, nothing is claimed.
  const provider = await tileProviderNow().catch(() => undefined);
  if (provider === undefined) return maps;
  const credit = mapCredit(provider).text;
  for (const { id, place } of places) {
    signal?.throwIfAborted();
    const have = new Map<string, Uint8Array>();
    for (const tile of mapTilesFor(place)) {
      const bytes = await heldTile(tile.z, tile.x, tile.y);
      if (bytes) have.set(tileKey(tile), bytes);
    }
    // A canvas that fails is no map: the sheet says it wasn't loaded here.
    const jpeg = have.size > 0 ? await composeMap(place, have).catch(() => null) : null;
    if (jpeg) maps.set(id, { jpeg, credit });
  }
  return maps;
}

/** Each live location's zone from its place, offline, as the call sheet reads them. A Stop is heard before each lookup. */
async function zonesOf(records: Records, zoneAt: GatherParts['zoneAt'], signal?: AbortSignal): Promise<Map<string, string | null>> {
  const zones = new Map<string, string | null>();
  for (const record of Object.values(records)) {
    if (record.type !== 'location') continue;
    const place = mapPlace(record.props);
    if (!place) continue;
    signal?.throwIfAborted();
    zones.set(record.id, await zoneAt(place.latitude, place.longitude));
  }
  return zones;
}

const fileText = async (load: () => Promise<{ default: string }>): Promise<string> => (await load()).default;

/** The app's own fonts, their licences and its 32 px icon: only what is bundled, never a font from this computer. */
export async function bundled(): Promise<Pick<WebPageInput, 'fonts' | 'licences' | 'icon'>> {
  const [sans, mono, icon, interTight, jetBrainsMono] = await Promise.all([
    fontBytes(() => import('../../../ui/fonts/intertight/InterTight[wght].ttf?url')),
    fontBytes(() => import('../../../ui/fonts/jetbrainsmono/JetBrainsMono[wght].ttf?url')),
    fontBytes(() => import('../../../../src-tauri/icons/32x32.png?url&no-inline')),
    fileText(() => import('../../../ui/fonts/intertight/OFL.txt?raw')),
    fileText(() => import('../../../ui/fonts/jetbrainsmono/OFL.txt?raw')),
  ]);
  return { fonts: { sans, mono }, licences: { interTight, jetBrainsMono }, icon };
}

/** What reads this computer, one function each, so a test can give stand-ins: none of them asks the network. */
export interface GatherParts {
  /** A place's time zone, offline. */
  zoneAt: (latitude: number, longitude: number) => Promise<string | null>;
  /** The forecasts this computer holds for a sheet's locations. */
  forecasts: (sheet: CallSheet) => Promise<ReadonlyMap<string, PdfForecast>>;
  /** A sheet's locations' maps from the tiles this computer holds, but those in `skip`; a Stop heard before each. */
  maps: (sheet: CallSheet, skip: ReadonlySet<string>, signal?: AbortSignal) => Promise<ReadonlyMap<string, HeldMap>>;
  /** The bundled fonts, their licences and the app's icon. */
  fonts: () => Promise<Pick<WebPageInput, 'fonts' | 'licences' | 'icon'>>;
  /** The company's logo redrawn as PNG bytes, or null. */
  logo: (file: ProjectFile | null, company: SheetCompany | null) => Promise<Uint8Array | null>;
}

/** The real ones. */
export const GATHER_PARTS: GatherParts = { zoneAt: timeZoneAt, forecasts: heldForecasts, maps: heldSheetMaps, fonts: bundled, logo: companyLogoBytes };

export interface GatherOptions {
  projectName: string;
  app: DirectionsApp;
  units: WeatherUnits;
  /** The open project's file, for the company's logo. */
  file: ProjectFile | null;
  now?: Date;
  /** The run's Stop: heard before each zone lookup and each day, after each wait in a day, before the logo and fonts. */
  signal?: AbortSignal;
}

/**
 * Everything the page is written from: its own records (webPageRecords), and what this computer already holds for them.
 * The issue states are read from the project's own records, before anything is left out (contacts are in a sheet's
 * fingerprint).
 */
export async function gatherWebPage(records: Records, projectId: string, choice: WebPageChoice, options: GatherOptions, parts: GatherParts = GATHER_PARTS): Promise<WebPageInput> {
  const pageRecords = webPageRecords(records, projectId, choice);
  const signal = options.signal;
  const zones = await zonesOf(pageRecords, parts.zoneAt, signal);
  const forecasts = new Map<string, ReadonlyMap<string, PdfForecast>>();
  const issues = new Map<string, IssueState>();
  const maps = new Map<string, HeldMap>();
  const asked = new Set<string>();
  // A map's credit is the words typed for one's own tile server in Settings: with every phone and email left out, a
  // phone or an email in them goes and the rest stays (OpenStreetMap's own credit holds none, and comes back as it is).
  const credited = (map: HeldMap): HeldMap => (choice.leaveOutContacts ? { jpeg: map.jpeg, credit: withoutContactsDropped(map.credit) } : map);
  if (choice.sections.has('callSheets')) {
    for (const day of webPageDays(pageRecords, projectId, choice)) {
      signal?.throwIfAborted();
      const sheet = callSheet(pageRecords, projectId, day.record.id, undefined, zones);
      if (!sheet) continue;
      forecasts.set(day.record.id, await parts.forecasts(sheet));
      signal?.throwIfAborted();
      issues.set(day.record.id, await issueState(records, projectId, day.record.id, zones, options.app, options.projectName));
      signal?.throwIfAborted();
      // Each location's map composed once (or found not held once), however many of the page's days it is on.
      for (const [id, map] of await parts.maps(sheet, asked, signal)) if (!maps.has(id)) maps.set(id, credited(map));
      signal?.throwIfAborted();
      for (const location of sheet.locations) asked.add(location.record.id);
    }
  }
  // With no call sheet chosen, a Stop during the last zone lookup is heard here, before the logo is redrawn and the
  // fonts are read.
  signal?.throwIfAborted();
  const [logo, assets] = await Promise.all([parts.logo(options.file, sheetCompany(pageRecords, projectId)), parts.fonts()]);
  return {
    records: pageRecords,
    projectId,
    choice,
    projectName: options.projectName,
    app: options.app,
    units: options.units,
    zones,
    forecasts,
    issues,
    maps,
    logo,
    now: options.now ?? new Date(),
    ...assets,
  };
}
