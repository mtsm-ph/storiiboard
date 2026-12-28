import { invoke } from '@tauri-apps/api/core';
import { tileProviderNow, tilesOnline } from '../../../app/mapTiles';
import { timeZoneAt } from '../../../app/timeZone';
import { callSheet, type CallSheet } from '../../../core/model/callsheet';
import { mapPlace } from '../../../core/model/location';
import type { SbdRecord } from '../../../core/model/record';
import { webPageDays, webPageRecords, type WebPageChoice } from '../../../core/model/webPage';
import type { WeatherUnits } from '../../../core/net/weather';
import type { ProjectFile } from '../../../core/storage/driver';
import type { DirectionsApp } from '../../../core/storage/settings';
import type { PdfForecast } from '../../callsheets/callSheetPdf';
import { composeMap } from '../../callsheets/composeMap';
import { heldForecasts } from '../../callsheets/exportCallSheet';
import { companyLogoBytes, sheetCompany } from '../../callsheets/sheetCompany';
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

/** Each of a sheet's locations' maps, from the tiles this computer already holds; none held, no entry. */
export async function heldSheetMaps(sheet: CallSheet): Promise<Map<string, HeldMap>> {
  const maps = new Map<string, HeldMap>();
  if (!tilesOnline) return maps;
  const places = sheet.locations.flatMap((l) => (l.place ? [{ id: l.record.id, place: { latitude: l.place.latitude, longitude: l.place.longitude } }] : []));
  if (places.length === 0) return maps;
  // Which server's tiles these are, read from this computer's settings file: when it can't be read, nothing is claimed.
  const provider = await tileProviderNow().catch(() => undefined);
  if (provider === undefined) return maps;
  const credit = mapCredit(provider).text;
  for (const { id, place } of places) {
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

/** Each live location's zone from its place, offline, as the call sheet reads them. */
async function zonesOf(records: Records): Promise<Map<string, string | null>> {
  const zones = new Map<string, string | null>();
  for (const record of Object.values(records)) {
    if (record.type !== 'location') continue;
    const place = mapPlace(record.props);
    if (place) zones.set(record.id, await timeZoneAt(place.latitude, place.longitude));
  }
  return zones;
}

const fileText = async (load: () => Promise<{ default: string }>): Promise<string> => (await load()).default;

/** The app's own fonts, their licences and its 32 px icon: only what is bundled, never a font from this computer. */
async function bundled(): Promise<Pick<WebPageInput, 'fonts' | 'licences' | 'icon'>> {
  const [sans, mono, icon, interTight, jetBrainsMono] = await Promise.all([
    fontBytes(() => import('../../../ui/fonts/intertight/InterTight[wght].ttf?url')),
    fontBytes(() => import('../../../ui/fonts/jetbrainsmono/JetBrainsMono[wght].ttf?url')),
    fontBytes(() => import('../../../../src-tauri/icons/32x32.png?url')),
    fileText(() => import('../../../ui/fonts/intertight/OFL.txt?raw')),
    fileText(() => import('../../../ui/fonts/jetbrainsmono/OFL.txt?raw')),
  ]);
  return { fonts: { sans, mono }, licences: { interTight, jetBrainsMono }, icon };
}

export interface GatherOptions {
  projectName: string;
  app: DirectionsApp;
  units: WeatherUnits;
  /** The open project's file, for the company's logo. */
  file: ProjectFile | null;
  now?: Date;
}

/**
 * Everything the page is written from: its own records (webPageRecords), and what this computer already holds for them.
 * The issue states are read from the project's own records, before anything is left out (contacts are in a sheet's
 * fingerprint).
 */
export async function gatherWebPage(records: Records, projectId: string, choice: WebPageChoice, options: GatherOptions): Promise<WebPageInput> {
  const pageRecords = webPageRecords(records, projectId, choice);
  const zones = await zonesOf(pageRecords);
  const forecasts = new Map<string, ReadonlyMap<string, PdfForecast>>();
  const issues = new Map<string, IssueState>();
  const maps = new Map<string, HeldMap>();
  if (choice.sections.has('callSheets')) {
    for (const day of webPageDays(pageRecords, projectId, choice)) {
      const sheet = callSheet(pageRecords, projectId, day.record.id, undefined, zones);
      if (!sheet) continue;
      forecasts.set(day.record.id, await heldForecasts(sheet));
      issues.set(day.record.id, await issueState(records, projectId, day.record.id, zones, options.app, options.projectName));
      for (const [id, map] of await heldSheetMaps(sheet)) if (!maps.has(id)) maps.set(id, map);
    }
  }
  const [logo, assets] = await Promise.all([companyLogoBytes(options.file, sheetCompany(pageRecords, projectId)), bundled()]);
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
