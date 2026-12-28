import { directionsApp } from '../../../app/directionsApp';
import { paperNow } from '../../../app/paper';
import { planUnitNow } from '../../../app/planUnits';
import { weatherUnitsNow } from '../../../app/weatherUnits';
import { t, tn } from '../../../core/i18n';
import type { SbdRecord } from '../../../core/model/record';
import { webPageDays, type WebPageChoice } from '../../../core/model/webPage';
import type { ProjectFile } from '../../../core/storage/driver';
import { dayPlanViews, printableViews, projectCandidates, type LeftOut, type PlanView } from '../planPages';
import type { GatherParts } from './gather';
import { drawFrames, paintPlans, realPictures, type PictureRun, type WebPagePictures } from './pictures';
import { plansSection } from './plans';
import { storyboardScenes, storyboardSection } from './storyboard';

// Export as a web page, the run (brief C's window calls it): the one place that makes the page's own records, gathers
// what this computer holds for them, draws the pictures and puts the page together as bytes. It writes no file and asks
// nothing of the network. Its heavy parts (the frame and plan drawing, the gathering) load only when a page is made, so
// nothing here comes with the app as it starts.

type Records = Readonly<Record<string, SbdRecord>>;

export interface WebPageRun {
  /** The open project's own records. */
  records: Records;
  projectId: string;
  /** The project's name, the page's title when the project has none. */
  title: string;
  file: ProjectFile;
  choice: WebPageChoice;
  now: Date;
  signal: AbortSignal;
  progress: (done: number, total: number, doing?: string) => void;
}

export interface WebPageMade {
  bytes: Uint8Array;
  /** Frames on the page. */
  frames: number;
  /** Plans on the page. */
  plans: number;
  /** What the page went out short of, in words. */
  warnings: string[];
}

/** What reads this computer and draws, the real ones unless a test gives others. */
export interface WebPageParts {
  pictures: WebPagePictures;
  zones: GatherParts['zoneAt'];
  forecasts: GatherParts['forecasts'];
  maps: GatherParts['maps'];
  fonts: GatherParts['fonts'];
}

/** The plans the page prints, as the plan PDF's: every scene's, or one day's packet; and what was left out. */
export function webPlanViews(records: Records, projectId: string, dayId: string | null): { views: PlanView[]; leftOut: LeftOut } {
  return printableViews(records, dayId === null ? projectCandidates(records, projectId) : dayPlanViews(records, projectId, dayId));
}

/**
 * The page, made from the open project. A section with nothing to show is left out of it; with no section at all, no
 * page: the run throws a sentence the window can show. A Stop pressed while it is made throws, and no page is made.
 */
export async function makeWebPage(run: WebPageRun, parts: Partial<WebPageParts> = {}): Promise<WebPageMade> {
  const { choice, projectId, signal } = run;
  signal.throwIfAborted();
  const [gather, { missingWarning }, { writingStatus }, pictures] = await Promise.all([
    import('./gather'),
    import('../pngFrames'),
    import('../pdfStoryboardFormat'),
    parts.pictures ?? realPictures(),
  ]);

  // The project's own records are used for exactly two things, both inside gatherWebPage: making the page's own records
  // (webPageRecords), and reading how each sheet stands against its issue (issueState: contacts are in its fingerprint).
  // Everything below reads the page's own records alone.
  const input = await gather.gatherWebPage(
    run.records,
    projectId,
    choice,
    { projectName: run.title, app: directionsApp(), units: weatherUnitsNow(), file: run.file, now: run.now },
    {
      zoneAt: parts.zones ?? gather.GATHER_PARTS.zoneAt,
      forecasts: parts.forecasts ?? gather.GATHER_PARTS.forecasts,
      maps: parts.maps ?? gather.GATHER_PARTS.maps,
      fonts: parts.fonts ?? gather.GATHER_PARTS.fonts,
      logo: pictures.logo,
    },
  );
  const records = input.records;
  const days = webPageDays(records, projectId, choice);
  const scenes = choice.sections.has('storyboard') ? storyboardScenes(records, projectId, choice.dayId) : [];
  const shots = scenes.flatMap((scene) => scene.shots);
  const plans = choice.sections.has('plans') ? webPlanViews(records, projectId, choice.dayId) : { views: [], leftOut: { setups: 0, scenes: 0 } };
  const somethingToShow = ((choice.sections.has('schedule') || choice.sections.has('callSheets')) && days.length > 0) || scenes.length > 0 || plans.views.length > 0;
  if (!somethingToShow) throw new Error(t('webPage.nothing'));

  const unit = planUnitNow();
  const made =
    plans.views.length > 0
      ? await pictures.plans({ records, projectId, file: run.file, title: run.title, paper: paperNow(), planUnit: unit, planUnderlay: true, planGrid: true }, plans.views)
      : null;
  const total = shots.length + (made?.pages.length ?? 0);
  let done = 0;
  run.progress(done, total);
  const pictureRun: PictureRun = {
    records,
    projectId,
    file: run.file,
    signal,
    tick: () => {
      done += 1;
      run.progress(done, total, done === total ? writingStatus() : undefined);
    },
  };
  const { frames, missing } = await drawFrames(pictures, pictureRun, shots);
  const painted = made ? await paintPlans(pictures, pictureRun, plans.views, made, unit) : { views: [], unprintable: 0 };
  if (total === 0) run.progress(0, 0, writingStatus());

  const storyboard = storyboardSection(records, projectId, choice.dayId, frames);
  const planMarkup = plansSection(painted.views);
  const bytes = await (
    await import('./page')
  ).webPageBytes({
    ...input,
    storyboard: storyboard ? { heading: t('webPage.section.storyboard'), body: storyboard } : null,
    plans: planMarkup ? { heading: t('webPage.section.plans'), body: planMarkup } : null,
  });
  signal.throwIfAborted();

  const warnings: string[] = [];
  if (missing.length > 0) warnings.push(missingWarning(missing));
  if (choice.sections.has('plans')) {
    const { leftOutWords, planPageWarnings } = await import('../planExport');
    warnings.push(...leftOutWords(plans.leftOut), ...(made ? planPageWarnings(made.pages) : []));
  }
  if (painted.unprintable > 0) warnings.push(tn('export.deck.unprintable', painted.unprintable));
  return { bytes, frames: shots.length, plans: painted.views.length, warnings };
}
