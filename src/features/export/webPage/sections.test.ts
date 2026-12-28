import { afterEach, describe, expect, it } from 'vitest';
import { setLocale } from '../../../core/i18n';
import { NORTH_ICON, startRoomChanges, SUN_ICON } from '../../../core/model/plan';
import type { SbdRecord } from '../../../core/model/record';
import { SHOT_STATUS_LABELS } from '../../../core/model/shotStatus';
import { ASPECT_RATIOS, sceneLabel, shotFields, specLine } from '../../../core/model/storyboard';
import { sunReadingOf } from '../../../core/model/sunSources';
import { WEB_SECTIONS, webPageRecords, type WebPageChoice, type WebSection } from '../../../core/model/webPage';
import { applyToRecords, type Change } from '../../../core/ops/ops';
import type { ProjectFile } from '../../../core/storage/driver';
import { placeIconChanges } from '../../birdseye/plan/planItems';
import { headingOf } from '../../storyboard/ScenesView';
import { dayPlanViews, frameEntries, legendEntries, planPages, printableViews, projectPlanViews, type PlanPage } from '../planPages';
import { scenesIn } from '../scope';
import { encodePicture, markupText, type Markup } from './markup';
import { drawFrames, frameSize, paintPlans } from './pictures';
import { plansSection } from './plans';
import { webPlanViews } from './contents';
import { storyboardSection, type FramePicture } from './storyboard';
import { fakeJpeg, plainMeasure, standInPictures } from './webPageStandIns';
import { fixtureRecord, harborLights, IDS } from './webPageFixture';

// The storyboard and the plans on the web page (Export as a web page): the storyboard against what the PDF is
// given for the same project (the same scenes, frames, numbers, specs and statuses, in the same order), one day, an empty
// frame never drawn; the plans the plan PDF prints, their legends' words, a legend that runs on.

const p = IDS.project;
const choice = (sections: readonly WebSection[] = WEB_SECTIONS, more: Partial<WebPageChoice> = {}): WebPageChoice => ({ sections: new Set(sections), dayId: null, leaveOutContacts: false, leaveOutText: false, ...more });
const html = (markup: Markup | null): string => (markup === null ? '' : markupText(markup));
/** No stored file: the stand-ins read none. */
const NO_FILE = { query: () => Promise.resolve([]), readBlob: () => Promise.resolve(null) } as unknown as ProjectFile;

const drawn = (width = 720, height = 405): FramePicture => {
  const jpeg = encodePicture(fakeJpeg(1), 'image/jpeg');
  if (!jpeg) throw new Error('not a JPEG');
  return { jpeg, width, height };
};

/** Every frame drawn. */
const allDrawn = (records: Readonly<Record<string, SbdRecord>>): Map<string, FramePicture> => new Map(Object.values(records).filter((r) => r.type === 'shot').map((r) => [r.id, drawn()]));

/** What a storyboard's page says, in order: each scene's label and heading, then its frames' numbers, specs and statuses. */
function readBoard(page: string): string[] {
  const out: string[] = [];
  for (const block of page.split('<div class="board">').slice(1)) {
    const heading = /<h3><span class="mono">([^<]*)<\/span><span>([^<]*)<\/span>/.exec(block);
    out.push(`${heading?.[1] ?? ''} ${heading?.[2] ?? ''}`);
    for (const figure of block.split('<figure class="frame">').slice(1)) {
      const number = /<strong class="mono">([^<]*)<\/strong>/.exec(figure)?.[1] ?? '';
      const spec = /<p class="mono muted">([^<]*)<\/p>/.exec(figure)?.[1] ?? '';
      const status = /<span class="status"><span aria-hidden="true">[^<]*<\/span><span class="muted">([^<]*)<\/span>/.exec(figure)?.[1] ?? '';
      out.push(`  ${number} | ${spec} | ${status}`);
    }
  }
  return out;
}

/** The same, from what the storyboard PDF is given (scenesIn, the project's own records). */
function pdfBoard(records: Readonly<Record<string, SbdRecord>>): string[] {
  return scenesIn(records, p, { kind: 'project' }).flatMap((scene) => [
    `${sceneLabel(scene.fields.number)} ${headingOf(scene.fields)}`,
    ...scene.shots.map(({ fields }) => `  ${fields.number} | ${specLine(fields)} | ${SHOT_STATUS_LABELS[fields.status]}`),
  ]);
}

afterEach(() => {
  setLocale('en');
});

describe('the storyboard section', () => {
  it('has the PDF’s scenes, frames, numbers, specs and statuses, in the same order, a scene with no frame under its heading alone', () => {
    const records = harborLights([fixtureRecord('sc4', 'scene', p, { number: '4', name: 'Empty lot', int_ext: 'EXT', day_night: 'NIGHT' })]);
    const web = webPageRecords(records, p, choice());
    const page = html(storyboardSection(web, p, null, allDrawn(web)));
    expect(readBoard(page)).toEqual(pdfBoard(records));
    expect(readBoard(page)).toContain('SC 04 EXT. EMPTY LOT — NIGHT');
    expect(page).toContain('<span class="mono muted">1 4/8 pg</span>');
    // No notes, palettes or department status.
    expect(page).not.toContain('MARK:');
  });

  it('gives one day its frames, by scene, and two days sharing a scene each their own', () => {
    const records = harborLights([fixtureRecord('f6', 'shot', IDS.dock, { number: '1C', size: 'MCU', status: 'need', shoot_day_id: IDS.day2 })]);
    const day = (id: string) => {
      const picked = choice(['storyboard'], { dayId: id });
      const web = webPageRecords(records, p, picked);
      return readBoard(html(storyboardSection(web, p, id, allDrawn(web))));
    };
    expect(day(IDS.day1)).toEqual(['SC 01 EXT. DOCK — DAY', '  1A | WS · 35MM · T2.8 | Need to shoot', '  1B | CU | Have']);
    expect(day(IDS.day2)).toEqual(['SC 01 EXT. DOCK — DAY', '  1C | MCU | Need to shoot', 'SC 02 INT. DINER — NIGHT', '  2A | MS | Need to shoot']);
    // A day with no frame: nothing to show.
    const web = webPageRecords(records, p, choice(['storyboard'], { dayId: IDS.day3 }));
    expect(storyboardSection(web, p, IDS.day3, new Map())).toBeNull();
  });

  it('writes a frame’s picture with its size and alt, the AI mark, its action and dialogue whole', () => {
    const records = harborLights();
    const f1 = records.f1 as SbdRecord;
    const long = 'Ana walks the whole length of the pier, past the boats, the nets and the bait shop, and stops at the end. '.repeat(3);
    records.f1 = { ...f1, props: { ...f1.props, action: long } };
    const web = webPageRecords(records, p, choice());
    const page = html(storyboardSection(web, p, null, allDrawn(web)));
    expect(page).toMatch(/<img src="data:image\/jpeg;base64,[^"]+" alt="1A, WS · 35MM · T2.8" width="720" height="405" class="shot aspect-16-9">/);
    expect(page).toContain('<span class="ai" role="img" aria-label="AI-generated image">AI</span>');
    expect(page.match(/class="ai"/g)).toHaveLength(1);
    expect(page).toContain(`<p>${long}</p>`);
    expect(page).toContain('<p class="muted">“Where were you?”</p>');
    // Left out by the switch, nothing is said.
    const quiet = webPageRecords(records, p, choice(WEB_SECTIONS, { leaveOutText: true }));
    const without = html(storyboardSection(quiet, p, null, allDrawn(quiet)));
    expect(without).not.toContain('Ana walks');
    expect(without).not.toContain('“');
  });

  it('draws an empty frame as an empty box in the project’s shape, and a missing picture as the box saying so', () => {
    const records = harborLights([fixtureRecord('f7', 'shot', IDS.diner, { status: 'need', size: 'ECU' })]);
    for (const { id } of ASPECT_RATIOS) {
      const project = records[p] as SbdRecord;
      records[p] = { ...project, props: { ...project.props, aspect_ratio: id } };
      const web = webPageRecords(records, p, choice(['storyboard']));
      const page = html(storyboardSection(web, p, null, new Map<string, FramePicture>([['f2', 'empty'], ['f3', 'missing']])));
      const box = `aspect-${id.replace(/[.:]/g, '-')}`;
      expect(page, id).toContain(`<div class="blank ${box}" role="img" aria-label="1B, CU"></div>`);
      expect(page, id).toContain(`<div class="blank ${box}" role="img" aria-label="2A, MS">PICTURE MISSING</div>`);
      expect(page, id).not.toContain('style=');
    }
    // An unnumbered frame: no number, its specs its alt.
    const web = webPageRecords(records, p, choice(['storyboard']));
    expect(html(storyboardSection(web, p, null, new Map([['f7', 'empty']])))).toContain('aria-label="ECU"');
  });

  it('never draws a frame with no stroke and no picture, names one that throws, and goes on', async () => {
    const records = harborLights([fixtureRecord('f8', 'shot', IDS.diner, { number: '2B', status: 'need', media_id: 'nothing-here' })]);
    const web = webPageRecords(records, p, choice(['storyboard']));
    const { pictures, calls } = standInPictures({ throwFor: new Set(['f1']) });
    const shots = ['f1', 'f2', 'f3', 'f8'].map((id) => web[id] as SbdRecord);
    let ticks = 0;
    const { frames, missing } = await drawFrames(pictures, { records: web, projectId: p, file: NO_FILE, signal: new AbortController().signal, tick: () => (ticks += 1) }, shots);
    // 1A has a picture and a sketch, 2B names a picture that isn't there: both drawn; 1B and 2A have nothing to draw.
    expect(calls.frames).toEqual(['f1', 'f8']);
    expect(frames.get('f2')).toBe('empty');
    expect(frames.get('f3')).toBe('empty');
    expect(frames.get('f1')).toBe('missing');
    expect(typeof frames.get('f8')).toBe('object');
    expect(missing).toEqual(['1A']);
    expect(ticks).toBe(4);
    expect(frameSize(2.39)).toEqual({ width: 720, height: 301 });
    expect(frameSize(9 / 16)).toEqual({ width: 405, height: 720 });
  });
});

describe('the plans section', () => {
  it('prints the plan PDF’s views, for the project and for a day', () => {
    const records = harborLights();
    const web = webPageRecords(records, p, choice(['plans']));
    expect(webPlanViews(web, p, null).views).toEqual(projectPlanViews(records, p));
    expect(webPlanViews(web, p, null).views.length).toBeGreaterThan(0);
    const day = webPageRecords(records, p, choice(['plans'], { dayId: IDS.day1 }));
    expect(webPlanViews(day, p, IDS.day1).views).toEqual(printableViews(records, dayPlanViews(records, p, IDS.day1)).views);
    expect(webPlanViews(day, p, IDS.day2).views).toEqual([]);
  });

  it('gives each plan its header, its pages’ pictures and, closed, its legend’s and frames’ words', async () => {
    const web = webPageRecords(harborLights(), p, choice(['plans']));
    const { views } = webPlanViews(web, p, null);
    const { pictures, calls } = standInPictures();
    const made = await pictures.plans({ records: web, projectId: p, file: NO_FILE, title: 'Harbor Lights', planUnit: 'metres' }, views);
    const painted = await paintPlans(pictures, { records: web, projectId: p, file: NO_FILE, signal: new AbortController().signal, tick: () => undefined }, views, made, 'metres');
    expect(calls.paints).toBe(made.pages.length);
    const page = html(plansSection(painted.views));
    expect(page).toContain('<h3>SC 01 · EXT. DOCK — DAY</h3>');
    expect(page).toContain('<p class="mono">Setup 1 · Wide side</p>');
    expect(page).toMatch(/<img src="data:image\/png;base64,[^"]+" alt="SC 01 · EXT. DOCK — DAY · Setup 1 · Wide side · Day 1 · Mon, Dec 14" width="2200" height="1700" class="plan-page">/);
    expect(page).toContain('<details class="legend"><summary>Legend</summary>');
    expect(page).not.toContain('<details class="legend" open');
    for (const entry of [...legendEntries(web, IDS.dock, IDS.setup, 'metres'), ...frameEntries(web, p, IDS.setup)]) {
      const words = entry.parts.map((part) => part.text).join('');
      expect(page, words).toContain(entry.kind === 'heading' ? `<h4 class="label">${words}</h4>` : entry.kind === 'subheading' ? `<p><strong>${words}</strong></p>` : `<li>${words}</li>`);
    }
    expect(page).toContain('Sony FX3');
    expect(page).toContain('<li>Fresnel · 2.40 m · 650 W</li>');
    expect(plansSection([])).toBeNull();
  });

  it('puts a legend that runs on to pages of its own with its plan, one view', async () => {
    const web = webPageRecords(harborLights(), p, choice(['plans']));
    const { views } = webPlanViews(web, p, null);
    const pages = planPages(web, p, views, { paper: 'letter', unit: 'metres', underlay: true, grid: true, title: 'Harbor Lights', now: new Date(), zones: new Map(), measure: plainMeasure });
    const first = pages[0] as PlanPage;
    const runOn: PlanPage[] = [first, { ...first, plan: null, header: { ...first.header, continued: 'SC 01 · Setup 1 legend, continued' } }, ...pages.slice(1)];
    const { pictures } = standInPictures();
    const made = { pages: runOn, unreadable: 1, draw: (await pictures.plans({ records: web, projectId: p, file: NO_FILE, title: 'x' }, views)).draw };
    // The stand-in draws by index from its own pages; the second is drawn as the first, which is all this needs.
    const painted = await paintPlans(pictures, { records: web, projectId: p, file: NO_FILE, signal: new AbortController().signal, tick: () => undefined }, views, { ...made, draw: (i) => made.draw(Math.min(i, pages.length - 1)) }, 'metres');
    expect(painted.views).toHaveLength(views.length);
    expect(painted.views[0]?.pages).toHaveLength(2);
    expect(painted.unprintable).toBe(1);
  });
});

describe('a plan’s sun at a scout photo’s time', () => {
  it('is drawn by the setup’s own rule on the page: the photo’s date never goes, and with no day it says what’s missing', () => {
    let records: Record<string, SbdRecord> = harborLights([
      fixtureRecord('sc5', 'scene', p, { number: '5', name: 'Seawall', int_ext: 'EXT', day_night: 'DAY', location_id: IDS.pier }),
      fixtureRecord('su5', 'setup', 'sc5', { name: 'Low' }),
      fixtureRecord('f9', 'shot', 'sc5', { number: '5A', status: 'need', setup_id: 'su5' }),
      fixtureRecord('photo', 'media', IDS.pier, { kind: 'image', file: 'c'.repeat(64), width: 40, height: 30, taken_at: '2026-06-01T18:30:00', gps_latitude: 40.7, gps_longitude: -74.01 }),
    ]);
    const pier = records[IDS.pier] as SbdRecord;
    records[IDS.pier] = { ...pier, props: { ...pier.props, light_photo_id: 'photo' } };
    const apply = (changes: readonly Change[]) => {
      records = applyToRecords(records, changes, '2026-12-07T10:00:00.000Z', 'local').records;
    };
    apply(startRoomChanges(records, p, 'sc5', 'room5'));
    apply(placeIconChanges(records, { sceneId: 'sc5', setupId: null }, NORTH_ICON, { x: 0, y: 0 }, 'north5'));
    apply(placeIconChanges(records, { sceneId: 'sc5', setupId: 'su5' }, SUN_ICON, { x: 1, y: 1 }, 'sun5', 'plan5'));
    apply([{ kind: 'update', id: 'sun5', set: { at_photo: true } }]);
    const zones = new Map([[IDS.pier, 'America/New_York']]);
    // In the app: read at the photo's time (its own place's zone still to be looked up here).
    const own = sunReadingOf(records, 'sun5', zones);
    expect(own?.date?.source).toBe('photo');
    expect(own?.date?.date).toBe('2026-06-01');
    // On the page: no photo, no switch; the setup's rule, which finds no shoot day.
    const web = webPageRecords(records, p, choice(['plans']));
    expect(web.photo).toBeUndefined();
    expect(web.sun5?.props.at_photo).toBeUndefined();
    expect(web[IDS.pier]?.props.light_photo_id).toBeUndefined();
    const page = sunReadingOf(web, 'sun5', zones);
    expect(page && 'missing' in page ? page.missing : null).toBe('noDay');
    expect(JSON.stringify(web)).not.toContain('2026-06-01');
    expect(shotFields(web.f9?.props ?? {}).number).toBe('5A');
  });
});

describe('a plan’s picture on the page claims no scale', () => {
  it('leaves out the scale in words and "Print at actual size" with the option, keeps the bar, and is as it was without it', async () => {
    setLocale('en');
    const { planPageWords } = await import('../planExport');
    const { planPrintPage } = await import('../planRender');
    const { scaleWords } = await import('../planPages');
    const web = webPageRecords(harborLights(), p, choice(['plans']));
    const { views } = webPlanViews(web, p, null);
    const pages = planPages(web, p, views, { paper: 'letter', unit: 'metres', underlay: true, grid: true, title: 'Harbor Lights', now: new Date(), zones: new Map(), measure: plainMeasure });
    const first = pages[0] as PlanPage;
    const area = first.plan;
    if (!area) throw new Error('no plan on the page');
    const scale = scaleWords(area.scale);
    const actual = 'Print at actual size (100%)';
    // Without it, the ops are what the PDF's always were.
    expect(planPageWords(first).scale).toBe(scale);
    expect(planPageWords(first).actualSize).toBe(actual);
    const pdf = JSON.stringify(planPrintPage(first, null, planPageWords(first), plainMeasure).ops);
    expect(pdf).toContain(JSON.stringify(scale));
    expect(pdf).toContain(JSON.stringify(actual));
    expect(planPrintPage(first, null, planPageWords(first, {}), plainMeasure)).toEqual(planPrintPage(first, null, planPageWords(first), plainMeasure));
    // With it, neither, and the bar's length still written under it.
    const words = planPageWords(first, { noScaleWords: true });
    const fitted = JSON.stringify(planPrintPage(first, null, words, plainMeasure).ops);
    expect(fitted).not.toContain(JSON.stringify(scale));
    expect(fitted).not.toContain('actual size');
    expect(fitted).toContain(JSON.stringify(area.bar.label));
    expect(words.legend).toBe(planPageWords(first).legend);
  });
});
