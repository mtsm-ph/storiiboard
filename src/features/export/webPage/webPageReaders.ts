import { callSheet } from '../../../core/model/callsheet';
import { pictureIsAi, shotFields } from '../../../core/model/storyboard';
import type { SbdRecord } from '../../../core/model/record';
import { dayLabel, frameDayId, projectShootDays } from '../../../core/model/shootDay';
import { WEB_SECTIONS, type WebPageChoice, type WebSection } from '../../../core/model/webPage';
import { printedJson } from '../../callsheets/fingerprint';
import { sheetCompany } from '../../callsheets/sheetCompany';
import { pictureView } from '../../storyboard/framePictures';
import { strokesOf } from '../../storyboard/sketch/strokes';
import { displayOps } from '../deckDisplay';
import { exportTitle } from '../names';
import { planPageWords } from '../planExport';
import { frameEntries, legendEntries, planPages, type PlanView } from '../planPages';
import { planPrintPage, printWeights } from '../planRender';
import { stageOf } from '../planStageStandIn';
import { watermarkFor } from '../watermark';
import { callSheetsMarkup, type SheetDay } from './callSheets';
import { webPlanViews } from './contents';
import { noCredits, sheetId } from './context';
import { markupText } from './markup';
import { frameDrawsSomething } from './pictures';
import { scheduleMarkup } from './schedule';
import { storyboardScenes, storyboardSection } from './storyboard';
import { styleSheet } from './style';
import { plainMeasure } from './webPageStandIns';
import { IDS } from './webPageFixture';
import { RICH_ZONES } from './webPageRich';

// What each section of the web page reads (Export as a web page), as the tests hold the page's records to the project's
// own: the same readers the page is written with, for the whole project or one day. Shared by everyMix.test.ts and
// damaged.test.ts. Tests only: nothing in the app imports it.

type Records = Readonly<Record<string, SbdRecord>>;

export const p = IDS.project;
export const NOW = new Date('2026-12-12T15:30:00Z');
export const FONTS = { sans: new Uint8Array([1, 2, 3]), mono: new Uint8Array([4, 5, 6]) };
/** The whole project, then each of the sample's days. */
export const DAYS: readonly (string | null)[] = [null, IDS.day1, IDS.day2, IDS.day3];

export const choice = (sections: readonly WebSection[], more: Partial<WebPageChoice> = {}): WebPageChoice => ({ sections: new Set(sections), dayId: null, leaveOutContacts: false, leaveOutText: false, ...more });

/** Every mix of sections that holds `section`, in a fixed order: 8 of them. */
export const mixesWith = (section: WebSection): WebSection[][] => {
  const others = WEB_SECTIONS.filter((s) => s !== section);
  return Array.from({ length: 2 ** others.length }, (_, bits) => WEB_SECTIONS.filter((s) => s === section || (others.includes(s) && ((bits >> others.indexOf(s)) & 1) === 1)));
};

/** The page's days: every live day, or the one. */
export const daysOf = (records: Records, dayId: string | null) => projectShootDays(records, p).filter((day) => dayId === null || day.record.id === dayId);

/** The plans as the page prints them: their views, each page's drawing (through the stand-in stage) and words, legend and frames. */
export function plansRead(records: Records, dayId: string | null): unknown {
  const views: PlanView[] = webPlanViews(records, p, dayId).views;
  const pages = planPages(records, p, views, { paper: 'letter', unit: 'metres', underlay: true, grid: true, title: 'Harbor Lights', now: NOW, zones: RICH_ZONES, measure: plainMeasure });
  return {
    views,
    ops: pages.map((page) => planPrintPage(page, page.plan ? printWeights(displayOps(stageOf(page.plan))) : null, planPageWords(page, { noScaleWords: true }), plainMeasure).ops),
    words: views.map((v) => [legendEntries(records, v.sceneId, v.setupId, 'metres'), frameEntries(records, p, v.setupId)]),
    // The watermark each page is painted with, as the plan PDF carries it.
    watermark: watermarkFor(records[p]?.props, 'pdf'),
  };
}

/** What each section reads, for the whole project (null) or one day. */
export const READERS: Readonly<Record<WebSection, (records: Records, dayId: string | null) => unknown>> = {
  schedule: (records, dayId) => markupText(scheduleMarkup({ records, projectId: p, days: daysOf(records, dayId), sheetIds: null })),
  callSheets: (records, dayId) => {
    const days: SheetDay[] = daysOf(records, dayId).flatMap((day, i) => {
      const sheet = callSheet(records, p, day.record.id, undefined, RICH_ZONES);
      return sheet ? [{ sheet, id: sheetId(i), forecasts: new Map(), issue: { kind: 'never' as const } }] : [];
    });
    const markup = markupText(callSheetsMarkup({ days, projectName: 'Harbor Lights', app: 'google', units: 'metric', maps: new Map(), contacts: true, now: NOW, credits: noCredits() }));
    return [markup, days.map((day) => printedJson(day.sheet, 'google', 'Harbor Lights'))];
  },
  storyboard: (records, dayId) => {
    const shots = storyboardScenes(records, p, dayId).flatMap((scene) => scene.shots);
    const drawn = shots.map((shot) => [shot.id, frameDrawsSomething(records, shot), pictureIsAi(records, shot.props), pictureView(records, shotFields(shot.props)), strokesOf(records, shot.id)]);
    const section = storyboardSection(records, p, dayId, new Map());
    // The watermark each frame is drawn with, as the storyboard PDF carries it.
    return [drawn, section ? markupText(section) : null, watermarkFor(records[p]?.props, 'pdf')];
  },
  plans: plansRead,
};

/**
 * What every page prints whatever is chosen: the run's title (the window's, exportTitle: the project's, else the file's
 * name), the company in the header, the page's colours, and the one day named.
 */
export const header = (records: Records, dayId: string | null): unknown => [exportTitle(records[p]?.props, 'harbor-lights'), sheetCompany(records, p), styleSheet(records[p]?.props.theme, FONTS), daysOf(records, dayId).map((day) => dayLabel(day))];

/**
 * The project less every frame not on the day: what a one-day page is compared with. A one-day page holds that day's
 * frames alone, so it does three things otherwise than the plan PDF's day packet, which is printed from the whole
 * project: it lists that day's frames alone, draws the sun for that day (the packet, the earliest day's), and draws a
 * camera shared by two days, its cone and its height, from that day's frame.
 */
export function onlyTheDay(records: Records, dayId: string): Records {
  return Object.fromEntries(Object.entries(records).filter(([, r]) => r.type !== 'shot' || frameDayId(records, r) === dayId));
}
