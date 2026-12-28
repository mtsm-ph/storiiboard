import { directionsApp } from '../../../app/directionsApp';
import { paperNow } from '../../../app/paper';
import { planUnitNow } from '../../../app/planUnits';
import { weatherUnitsNow } from '../../../app/weatherUnits';
import { t, tn } from '../../../core/i18n';
import type { SbdRecord } from '../../../core/model/record';
import type { WebPageChoice } from '../../../core/model/webPage';
import type { ProjectFile } from '../../../core/storage/driver';
import type { GatherParts } from './gather';
import { drawFrames, paintPlans, realPictures, type PictureRun, type WebPagePictures } from './pictures';
import { plansSection } from './plans';
import { storyboardSection } from './storyboard';
import { webPageParts, webPageShowsSomething } from './contents';

// Export as a web page, the run (the Export window calls it): the one place that makes the page's own records, gathers
// what this computer holds for them, draws the pictures and puts the page together as bytes. It writes no file and asks
// nothing of the network. Its heavy parts (the frame and plan drawing, the gathering) load only when a page is made, so
// nothing here comes with the app as it starts.

type Records = Readonly<Record<string, SbdRecord>>;

export interface WebPageRun {
  /** The open project's own records. */
  records: Records;
  projectId: string;
  /**
   * The run's title, the window's (exportTitle: the project's title when it isn't blank, else the file's name): the
   * page's `<title>` and `<h1>`, its plans' headers and its file's name.
   */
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

/**
 * The page, made from the open project. A section with nothing to show is left out of it; with no section at all, no
 * page: the run throws a sentence the window can show. A Stop pressed while it is made throws, and no page is made.
 */
export async function makeWebPage(run: WebPageRun, parts: Partial<WebPageParts> = {}): Promise<WebPageMade> {
  const { choice, projectId, signal } = run;
  signal.throwIfAborted();
  const [gather, { missingWarning }, pictures] = await Promise.all([import('./gather'), import('../pngFrames'), parts.pictures ?? realPictures()]);
  // The page's own status while it is put together, never the PDF's.
  const writingStatus = () => t('webPage.writing');

  // The project's own records are used for exactly two things, both inside gatherWebPage: making the page's own records
  // (webPageRecords), and reading how each sheet stands against its issue (issueState: contacts are in its fingerprint).
  // Everything below reads the page's own records alone.
  const input = await gather.gatherWebPage(
    run.records,
    projectId,
    choice,
    { projectName: run.title, app: directionsApp(), units: weatherUnitsNow(), file: run.file, now: run.now, signal },
    {
      zoneAt: parts.zones ?? gather.GATHER_PARTS.zoneAt,
      forecasts: parts.forecasts ?? gather.GATHER_PARTS.forecasts,
      maps: parts.maps ?? gather.GATHER_PARTS.maps,
      fonts: parts.fonts ?? gather.GATHER_PARTS.fonts,
      logo: pictures.logo,
    },
  );
  const records = input.records;
  // What the window lists is decided by the same parts and the same rule (contents.ts).
  const pageParts = webPageParts(records, projectId, choice);
  const shots = pageParts.scenes.flatMap((scene) => scene.shots);
  const plans = pageParts.plans;
  if (!webPageShowsSomething(choice, pageParts)) throw new Error(t('webPage.nothing'));

  const unit = planUnitNow();
  signal.throwIfAborted();
  const made =
    plans.views.length > 0
      ? await pictures.plans({ records, projectId, file: run.file, title: run.title, paper: paperNow(), planUnit: unit, planUnderlay: true, planGrid: true }, plans.views)
      : null;
  signal.throwIfAborted();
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
  // Not the plan PDF's "scene with no setup left out": after a web page it reads as if the scene weren't in the page,
  // and most scenes have no plan. The window's list counts the plans before.
  if (made) {
    const { planPageWarnings } = await import('../planExport');
    warnings.push(...planPageWarnings(made.pages));
  }
  if (painted.unprintable > 0) warnings.push(tn('export.deck.unprintable', painted.unprintable));
  return { bytes, frames: shots.length, plans: painted.views.length, warnings };
}
