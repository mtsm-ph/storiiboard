import { afterEach, describe, expect, it } from 'vitest';
import { setLocale } from '../../../core/i18n';
import { NORTH_ICON, SUN_ICON } from '../../../core/model/plan';
import { assignFrameChanges, shownFrame } from '../../../core/model/planCamera';
import type { SbdRecord } from '../../../core/model/record';
import { sunReadingOf } from '../../../core/model/sunSources';
import { WEB_SECTIONS, webPageRecords, type WebPageChoice, type WebSection } from '../../../core/model/webPage';
import { applyToRecords, type Change } from '../../../core/ops/ops';
import type { ProjectFile } from '../../../core/storage/driver';
import { placeIconChanges } from '../../birdseye/plan/planItems';
import { dayPlanViews, frameEntries, printableViews } from '../planPages';
import { markupText } from './markup';
import { drawFrames } from './pictures';
import { webPlanViews } from './contents';
import { storyboardSection } from './storyboard';
import { standInPictures } from './webPageStandIns';
import { fixtureRecord, harborLights, IDS } from './webPageFixture';

// One day and the frames' pictures on the web page: "This day only" holds that day's frames alone (a setup shot on two
// days lists only the day's frames on its plan, and its sun is drawn for that day); a sketch over a missing picture is
// kept, as the PDF keeps it; a frame with no number and no specs still has a name.

const p = IDS.project;
const NO_FILE = { query: () => Promise.resolve([]), readBlob: () => Promise.resolve(null) } as unknown as ProjectFile;
const choice = (sections: readonly WebSection[] = WEB_SECTIONS, more: Partial<WebPageChoice> = {}): WebPageChoice => ({ sections: new Set(sections), dayId: null, leaveOutContacts: false, leaveOutText: false, ...more });
const AT = '2026-12-07T10:00:00.000Z';

afterEach(() => {
  setLocale('en');
});

/** Harbor Lights with 1C on day 2 in the dock's setup, shot by the same camera; a north on the room, a sun path on the setup's plan. */
function twoDays(): Record<string, SbdRecord> {
  let records: Record<string, SbdRecord> = harborLights([fixtureRecord('f6', 'shot', IDS.dock, { number: '1C', size: 'MCU', lens_mm: 50, status: 'need', shoot_day_id: IDS.day2, setup_id: IDS.setup })]);
  const apply = (changes: readonly Change[]) => {
    records = applyToRecords(records, changes, AT, 'local').records;
  };
  apply(assignFrameChanges(records, 'f6', IDS.camera));
  apply(placeIconChanges(records, { sceneId: IDS.dock, setupId: null }, NORTH_ICON, { x: 0, y: 0 }, 'north1'));
  apply(placeIconChanges(records, { sceneId: IDS.dock, setupId: IDS.setup }, SUN_ICON, { x: 1, y: 1 }, 'sun1'));
  return records;
}

const lineWords = (records: Readonly<Record<string, SbdRecord>>) => frameEntries(records, p, IDS.setup).map((entry) => entry.parts.map((part) => part.text).join(''));

describe('one day holds one day’s frames', () => {
  it('lists, shows and draws the sun of the shared setup for the day alone, the packet’s views unchanged', () => {
    const records = twoDays();
    const zones = new Map([[IDS.pier, 'America/New_York']]);
    expect(sunReadingOf(records, 'sun1', zones)?.date?.date).toBe('2026-12-14');
    const day = (dayId: string) => webPageRecords(records, p, choice(WEB_SECTIONS, { dayId }));
    const one = day(IDS.day1);
    const two = day(IDS.day2);

    expect(['f1', 'f2'].every((id) => one[id] !== undefined)).toBe(true);
    expect(one.f6).toBeUndefined();
    expect(one.f3).toBeUndefined();
    expect(two.f1).toBeUndefined();
    expect(two.f2).toBeUndefined();
    expect(two.f6?.props.number).toBe('1C');
    expect(two.f3?.props.number).toBe('2A');

    expect(lineWords(one).some((line) => line.startsWith('1A'))).toBe(true);
    expect(lineWords(one).some((line) => line.startsWith('1C'))).toBe(false);
    expect(lineWords(two).some((line) => line.startsWith('1C'))).toBe(true);
    expect(lineWords(two).some((line) => line.startsWith('1A') || line.startsWith('1B'))).toBe(false);

    expect(shownFrame(one, IDS.camera)?.id).toBe('f1');
    expect(shownFrame(two, IDS.camera)?.id).toBe('f6');

    expect(sunReadingOf(one, 'sun1', zones)?.date?.date).toBe('2026-12-14');
    expect(sunReadingOf(two, 'sun1', zones)?.date?.date).toBe('2026-12-15');

    // The views are still the plan PDF's packet for the day, and every live day keeps its date.
    for (const [dayId, page] of [[IDS.day1, one], [IDS.day2, two]] as const) {
      expect(webPlanViews(page, p, dayId).views).toEqual(printableViews(records, dayPlanViews(records, p, dayId)).views);
      expect(page[IDS.day1]?.props.date).toBe('2026-12-14');
      expect(page[IDS.day2]?.props.date).toBe('2026-12-15');
    }
    // The setup and the room stay; the scene stays where a frame of the day is in it.
    expect(two[IDS.setup]?.props.name).toBe('Wide side');
    expect(two.room1).toBeDefined();
  });

  it('leaves out a scene with no frame on the day, and gear only named by another day’s frame', () => {
    const records = harborLights();
    const two = webPageRecords(records, p, choice(WEB_SECTIONS, { dayId: IDS.day2 }));
    expect(two[IDS.dock]).toBeUndefined();
    expect(two[IDS.diner]?.props.name).toBe('Diner');
    // The zoom is named only by 1A (day 1), the FX3 and the fresnel by the dock's plan, which isn't on day 2's page.
    for (const id of ['lens1', 'body1', 'fresnel']) expect(two[id], id).toBeUndefined();
    const one = webPageRecords(records, p, choice(WEB_SECTIONS, { dayId: IDS.day1 }));
    for (const id of ['lens1', 'body1', 'fresnel']) expect(one[id], id).toBeDefined();
  });
});

describe('a frame’s picture on the page', () => {
  it('keeps a sketch over a missing picture, says so in its alt and names it; one with no stroke is the box', async () => {
    const records = harborLights([fixtureRecord('f8', 'shot', IDS.diner, { number: '2B', status: 'need', media_id: 'gone-picture' })]);
    const web = webPageRecords(records, p, choice(['storyboard']));
    const { pictures } = standInPictures({ missingFor: new Set(['f1', 'f8']) });
    const shots = ['f1', 'f8'].map((id) => web[id] as SbdRecord);
    const { frames, missing } = await drawFrames(pictures, { records: web, projectId: p, file: NO_FILE, signal: new AbortController().signal, tick: () => undefined }, shots);
    expect(typeof frames.get('f1')).toBe('object');
    expect(frames.get('f8')).toBe('missing');
    expect(missing).toEqual(['1A', '2B']);
    const section = storyboardSection(web, p, null, frames);
    const page = section ? markupText(section) : '';
    expect(page).toMatch(/<img src="data:image\/jpeg;base64,[^"]+" alt="1A, WS · 35MM · T2.8, PICTURE MISSING"/);
    expect(page).toContain('aria-label="2B">PICTURE MISSING</div>');
  });

  it('names a frame with no number and no specs', () => {
    const records = harborLights([fixtureRecord('f9', 'shot', IDS.diner, { status: 'need' })]);
    const web = webPageRecords(records, p, choice(['storyboard']));
    const section = storyboardSection(web, p, null, new Map([['f9', 'empty']]));
    expect(section && markupText(section)).toContain('role="img" aria-label="Unnumbered frame"></div>');
    expect(section && markupText(section)).not.toContain('aria-label=""');
  });
});
