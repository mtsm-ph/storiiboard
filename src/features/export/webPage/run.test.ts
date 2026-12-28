import { afterEach, describe, expect, it } from 'vitest';
import { setLocale } from '../../../core/i18n';
import type { SbdRecord } from '../../../core/model/record';
import { WEB_SECTIONS, type WebPageChoice, type WebSection } from '../../../core/model/webPage';
import type { ProjectFile } from '../../../core/storage/driver';
import { exportTitle } from '../names';
import { HOSTILE, shape, tokenize, typedEverywhere, words } from './pageTokens';
import { makeWebPage, type WebPageRun } from './run';
import { standInParts, standInPictures, type StandInOptions } from './webPageStandIns';
import { fixtureRecord, harborLights, IDS } from './webPageFixture';

// The web page's run (Export as a web page): progress one step at a time to the total, a Stop between two
// frames that makes no page, a frame that throws named while the page is made, no page with nothing in it, a hostile
// project through the whole run read by the strict tokenizer, each location's map composed once, and a long board made
// quickly at about its pictures' own size.

const p = IDS.project;
const NOW = new Date('2026-12-12T15:30:00Z');
/** No stored file: the stand-ins read none. */
const NO_FILE = { query: () => Promise.resolve([]), readBlob: () => Promise.resolve(null) } as unknown as ProjectFile;
const choice = (sections: readonly WebSection[] = WEB_SECTIONS, more: Partial<WebPageChoice> = {}): WebPageChoice => ({ sections: new Set(sections), dayId: null, leaveOutContacts: false, leaveOutText: false, ...more });

interface Steps {
  steps: [number, number, string | undefined][];
}

function run(records: Readonly<Record<string, SbdRecord>>, picked: WebPageChoice = choice(), more: Partial<WebPageRun> = {}): WebPageRun & Steps {
  const steps: Steps['steps'] = [];
  return {
    records,
    projectId: p,
    // The run's title, as the window gives it.
    title: exportTitle(records[p]?.props, 'harbor-lights'),
    file: NO_FILE,
    choice: picked,
    now: NOW,
    signal: new AbortController().signal,
    progress: (done, total, doing) => steps.push([done, total, doing]),
    steps,
    ...more,
  };
}

function make(records: Readonly<Record<string, SbdRecord>>, picked?: WebPageChoice, options: StandInOptions = {}, more: Partial<WebPageRun> = {}) {
  const { pictures, calls } = standInPictures(options);
  const { parts, mapsAsked } = standInParts(pictures);
  const given = run(records, picked, more);
  return { given, calls, mapsAsked, made: makeWebPage(given, parts) };
}

const text = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

afterEach(() => {
  setLocale('en');
});

describe('making the web page', () => {
  it('goes up by one to the total over frames and plan pages, then says it is writing', async () => {
    const { given, calls, made } = make(harborLights());
    const page = await made;
    const total = given.steps[0]?.[1] ?? 0;
    // Every frame counted (1A drawn; 1B and 2A have nothing to draw), then the plan's pages.
    expect(total).toBe(3 + calls.paints);
    expect(given.steps.map(([done]) => done)).toEqual(Array.from({ length: total + 1 }, (_, i) => i));
    expect(given.steps.every(([, all]) => all === total)).toBe(true);
    expect(given.steps.at(-1)?.[2]).toBe('Writing the page…');
    expect(given.steps.slice(0, -1).every(([, , doing]) => doing === undefined)).toBe(true);
    expect(page.frames).toBe(3);
    expect(page.plans).toBe(1);
    const html = text(page.bytes);
    expect(html.startsWith('<!doctype html>\n<html lang="en">\n')).toBe(true);
    for (const heading of ['Schedule', 'Call sheets', 'Storyboard', 'Plans']) expect(html).toContain(`<a href="#section-${String(['Schedule', 'Call sheets', 'Storyboard', 'Plans'].indexOf(heading) + 1)}">${heading}</a>`);
    // The diner has no room, no setup and no frames to list: the plan PDF's words for it aren't said after a web page,
    // where most scenes have no plan.
    expect(page.warnings).toEqual([]);
  });

  it('stops between two frames: the run rejects and no page is made', async () => {
    const controller = new AbortController();
    const afterFrame = () => {
      controller.abort();
    };
    const { given, calls, made } = make(harborLights(), choice(['storyboard']), { afterFrame }, { signal: controller.signal });
    await expect(made).rejects.toThrow();
    expect(calls.frames).toEqual(['f1']);
    expect(given.steps.map(([done]) => done)).toEqual([0, 1]);
  });

  it('hears a Stop before the plans are laid out: they never are, and no page is made', async () => {
    const controller = new AbortController();
    const { pictures } = standInPictures();
    const { parts } = standInParts(pictures);
    let laidOut = 0;
    const plans = pictures.plans;
    pictures.plans = (args, views) => {
      laidOut += 1;
      return plans(args, views);
    };
    // Stopped while the fonts are read, the last thing gathered before the plans.
    const fonts = parts.fonts;
    parts.fonts = () => {
      controller.abort();
      return fonts();
    };
    const given = run(harborLights(), choice(['plans']), { signal: controller.signal });
    const thrown: unknown = await makeWebPage(given, parts).then(
      () => null,
      (error: unknown) => error,
    );
    expect(thrown).toBe(controller.signal.reason);
    expect(laidOut).toBe(0);
  });

  it('hears a Stop after the plans are laid out: nothing drawn, no progress, no page', async () => {
    const controller = new AbortController();
    const { pictures, calls } = standInPictures();
    const { parts } = standInParts(pictures);
    const plans = pictures.plans;
    pictures.plans = async (args, views) => {
      const made = await plans(args, views);
      controller.abort();
      return made;
    };
    const given = run(harborLights(), choice(['storyboard', 'plans']), { signal: controller.signal });
    const thrown: unknown = await makeWebPage(given, parts).then(
      () => null,
      (error: unknown) => error,
    );
    expect(thrown).toBe(controller.signal.reason);
    expect(given.steps).toEqual([]);
    expect(calls.frames).toEqual([]);
    expect(calls.paints).toBe(0);
  });

  it('names a frame that throws, and makes the page with the rest', async () => {
    const { made } = make(harborLights(), choice(['storyboard']), { throwFor: new Set(['f1']) });
    const page = await made;
    expect(page.warnings).toEqual(['1 has a missing picture: 1A.']);
    expect(text(page.bytes)).toContain('PICTURE MISSING');
  });

  it('makes no page with nothing in it, and says so', async () => {
    await expect(make(harborLights(), choice(['storyboard'], { dayId: IDS.day3 })).made).rejects.toThrow('Nothing to put in the page. Pick another section or day.');
    await expect(make(harborLights(), choice(['plans'], { dayId: IDS.day2 })).made).rejects.toThrow('Nothing to put in the page.');
    await expect(make(harborLights(), choice([])).made).rejects.toThrow('Nothing to put in the page.');
    // A section with nothing is left out of the page and its contents, the rest made.
    const page = text((await make(harborLights(), choice(['storyboard', 'plans'], { dayId: IDS.day2 })).made).bytes);
    expect(page).toContain('>Storyboard</a>');
    expect(page).not.toContain('>Plans</a>');
  });

  it('composes each location’s map once, however many days it is on', async () => {
    const { mapsAsked, made } = make(harborLights(), choice(['callSheets']));
    const html = text((await made).bytes);
    expect(mapsAsked).toEqual([IDS.pier]);
    // Pier 9's map on day 1's sheet and on day 2's.
    expect(html.match(/class="map"/g)).toHaveLength(2);
  });

  it('reads a hostile project as it reads a plain one: the same elements and attributes, the words as typed', async () => {
    const plain = tokenize(text((await make(typedEverywhere('Plain words'), choice(WEB_SECTIONS, { leaveOutContacts: true })).made).bytes));
    expect(words(plain)).toContain('Plain words');
    for (const hostile of HOSTILE) {
      const tokens = tokenize(text((await make(typedEverywhere(hostile), choice(WEB_SECTIONS, { leaveOutContacts: true })).made).bytes));
      expect(shape(tokens), hostile).toEqual(shape(plain));
    }
  });

  it('makes 1,500 frames’ page quickly, at about its pictures’ own size', async () => {
    const PICTURE = 60_000;
    const extra = Array.from({ length: 1500 }, (_, i) => [
      fixtureRecord(`long${String(i)}`, 'shot', IDS.dock, { number: `L${String(i)}`, size: 'WS', status: 'need', action: 'Ana walks the pier.' }),
      fixtureRecord(`longStroke${String(i)}`, 'stroke', `long${String(i)}`, { tool: 'pen', points: [0.1, 0.1, 0.5, 0.5], width: 2 }),
    ]).flat();
    const records = harborLights(extra);
    const started = performance.now();
    const page = await make(records, choice(['storyboard']), { frameBytes: PICTURE }).made;
    const seconds = (performance.now() - started) / 1000;
    const pictures = page.frames * PICTURE;
    const ratio = page.bytes.length / pictures;
    console.log(`1,500 frames: ${seconds.toFixed(2)} s, ${String(page.bytes.length)} bytes, ${ratio.toFixed(3)} × the pictures' own`);
    expect(page.frames).toBe(1503);
    expect(seconds).toBeLessThan(30);
    expect(ratio).toBeLessThan(1.4);
    // A generous bound: about 3.4 s alone on the PC it was written on, slower beside the rest of the suite.
  }, 60_000);

  it('makes a 100-frame board’s page (the size in the report)', async () => {
    const extra = Array.from({ length: 97 }, (_, i) => [
      fixtureRecord(`short${String(i)}`, 'shot', IDS.dock, { number: `S${String(i)}`, size: 'MS', status: 'need', action: 'Ana waits.' }),
      fixtureRecord(`shortStroke${String(i)}`, 'stroke', `short${String(i)}`, { tool: 'pen', points: [0.1, 0.1, 0.5, 0.5], width: 2 }),
    ]).flat();
    const page = await make(harborLights(extra), choice(), { frameBytes: 60_000 }).made;
    console.log(`100 frames, every section: ${String(page.bytes.length)} bytes`);
    expect(page.frames).toBe(100);
  });
});
