import type { PlanUnit } from '../../../core/model/length';
import type { SbdRecord } from '../../../core/model/record';
import { aspectRatioValue, projectStoryboard, shotFields } from '../../../core/model/storyboard';
import type { ProjectFile } from '../../../core/storage/driver';
import type { SheetCompany } from '../../callsheets/sheetCompany';
import { pictureView } from '../../storyboard/framePictures';
import { strokesOf } from '../../storyboard/sketch/strokes';
import type { PrintPage } from '../deckPdfWriter';
import type { Made, PaintedSmaller, PlanPagesArgs } from '../planExport';
import { frameEntries, legendEntries, type PlanPage, type PlanView } from '../planPages';
import { watermarkFor, type Watermark } from '../watermark';
import { encodePicture } from './markup';
import type { PlanViewPicture } from './plans';
import type { FramePicture } from './storyboard';

// What makes the web page's pictures (Export as a web page). Every picture in the page is one drawn and encoded here or
// by A's own (the map, composed on a canvas; the logo, redrawn on one): never a stored file's own bytes, which can hold a
// place, a name or a camera's serial number. Frames are drawn as the PDF draws them (renderFrame), the project's shape
// fitted in 720 by 720 pixels, JPEG at 0.8; plans are the plan PDF's pages (makePages), each painted (paintPage) as PNG,
// or JPEG at 0.85 when that is smaller. One at a time, a Stop checked before and after each; each picture is written as
// base64 as soon as it is made, so its bytes are let go. The drawing comes in through one interface (WebPagePictures),
// so the page can be made in Node with stand-ins; the real one loads its heavy parts only when a page is made.

type Records = Readonly<Record<string, SbdRecord>>;

/** A frame drawn: its JPEG (null when it couldn't be encoded), and whether its picture was missing from the file. */
export interface DrawnFrame {
  jpeg: Uint8Array | null;
  pictureMissing: boolean;
}

/** What draws the page's pictures. */
export interface WebPagePictures {
  /** A frame drawn as the board shows it and encoded as JPEG. */
  frame: (records: Records, file: ProjectFile, shot: SbdRecord, size: { width: number; height: number }, watermark: Watermark | null) => Promise<DrawnFrame>;
  /** The plans' pages laid out, and a way to draw each. */
  plans: (args: PlanPagesArgs, views: readonly PlanView[]) => Promise<Made>;
  /** A plan's page painted: PNG, or JPEG when smaller. */
  paint: (page: PrintPage, file: ProjectFile, watermark: Watermark | null) => Promise<PaintedSmaller>;
  /** The company's logo redrawn as PNG bytes (companyLogoBytes), or null. */
  logo: (file: ProjectFile | null, company: SheetCompany | null) => Promise<Uint8Array | null>;
}

/** The real ones: the app's own frame and plan drawing, loaded only when a page is made. */
export async function realPictures(): Promise<WebPagePictures> {
  const [{ renderFrame }, { canvasBlob }, plan, { companyLogoBytes }] = await Promise.all([
    import('../renderFrame'),
    import('../../../core/media/canvas'),
    import('../planExport'),
    import('../../callsheets/sheetCompany'),
  ]);
  return {
    frame: async (records, file, shot, size, watermark) => {
      const { canvas, pictureMissing } = await renderFrame(records, file, shot, size, watermark);
      const blob = await canvasBlob(canvas, 'image/jpeg', 0.8);
      return { jpeg: blob ? new Uint8Array(await blob.arrayBuffer()) : null, pictureMissing };
    },
    // No scale in words and no "Print at actual size": a picture fitted to a web page has neither (the bar stays).
    plans: (args, views) => plan.makePages(args, views, { noScaleWords: true }),
    paint: (page, file, watermark) => plan.paintPage(page, file, watermark, true),
    logo: companyLogoBytes,
  };
}

/** A frame's picture size: the project's shape fitted in 720 by 720 pixels. */
export function frameSize(aspect: number): { width: number; height: number } {
  const most = 720;
  return aspect >= 1 ? { width: most, height: Math.max(1, Math.round(most / aspect)) } : { width: Math.max(1, Math.round(most * aspect)), height: most };
}

/** Whether a frame has anything to draw: a stroke, or a picture (there or missing). */
export const frameDrawsSomething = (records: Records, shot: SbdRecord): boolean => strokesOf(records, shot.id).length > 0 || pictureView(records, shotFields(shot.props)) !== null;

export interface PictureRun {
  /** The page's own records (webPageRecords). */
  records: Records;
  projectId: string;
  file: ProjectFile;
  signal: AbortSignal;
  /** Called once after each frame and each plan page. */
  tick: () => void;
}

/**
 * Each frame drawn, in order: one with no stroke and no picture isn't drawn at all ('empty'); one that throws or can't
 * be encoded, or whose picture the file no longer holds and that has no stroke, is 'missing' and named; one whose picture
 * is missing but that has a stroke keeps its drawing and is named too; the rest go on; a Stop is thrown on.
 */
export async function drawFrames(pictures: WebPagePictures, run: PictureRun, shots: readonly SbdRecord[]): Promise<{ frames: Map<string, FramePicture>; missing: string[] }> {
  const { records, projectId, file, signal } = run;
  const props = records[projectId]?.props;
  const size = frameSize(aspectRatioValue(projectStoryboard(props).aspectRatio));
  // The watermark as the storyboard's PDF carries it.
  const watermark = watermarkFor(props, 'pdf');
  const frames = new Map<string, FramePicture>();
  const missing: string[] = [];
  for (const [index, shot] of shots.entries()) {
    signal.throwIfAborted();
    let drawn: FramePicture = 'empty';
    if (frameDrawsSomething(records, shot)) {
      let pictureMissing = false;
      try {
        const made = await pictures.frame(records, file, shot, size, watermark);
        pictureMissing = made.pictureMissing;
        // A sketch over a missing picture is kept as drawn ("PICTURE MISSING" under the strokes), as the PDF prints it;
        // with no stroke, the page's own box says it is missing.
        const keep = made.jpeg !== null && (!made.pictureMissing || strokesOf(records, shot.id).length > 0);
        const encoded = keep && made.jpeg ? encodePicture(made.jpeg, 'image/jpeg') : null;
        drawn = encoded ? { jpeg: encoded, ...size, ...(made.pictureMissing ? { pictureMissing: true } : {}) } : 'missing';
      } catch (error) {
        if (signal.aborted) throw error;
        drawn = 'missing';
      }
      if (drawn === 'missing' || pictureMissing) missing.push(shotFields(shot.props).number || String(index + 1));
    }
    frames.set(shot.id, drawn);
    run.tick();
    signal.throwIfAborted();
  }
  return { frames, missing };
}

/** The plans' pages painted, grouped by plan (a plan's page, then its legend's own pages), with their words. */
export async function paintPlans(
  pictures: WebPagePictures,
  run: PictureRun,
  views: readonly PlanView[],
  made: Made,
  unit: PlanUnit,
): Promise<{ views: PlanViewPicture[]; unprintable: number }> {
  const { records, projectId, file, signal } = run;
  // The watermark as the plan PDF carries it.
  const watermark = watermarkFor(records[projectId]?.props, 'pdf');
  const groups: PlanPage[][] = [];
  for (const page of made.pages) {
    if (page.plan !== null || groups.length === 0) groups.push([]);
    groups.at(-1)?.push(page);
  }
  let unprintable = made.unreadable;
  let index = 0;
  const out: PlanViewPicture[] = [];
  for (const [n, view] of views.entries()) {
    const pages = groups[n] ?? [];
    const first = pages[0];
    if (!first) continue;
    const painted: PlanViewPicture['pages'][number][] = [];
    for (let k = 0; k < pages.length; k += 1) {
      signal.throwIfAborted();
      const drawn = await pictures.paint(await made.draw(index), file, watermark);
      index += 1;
      const bytes = encodePicture(drawn.bytes, drawn.type);
      if (bytes) painted.push({ bytes, type: drawn.type, width: drawn.width, height: drawn.height });
      else unprintable += 1;
      unprintable += drawn.unprintable;
      run.tick();
      signal.throwIfAborted();
    }
    out.push({
      header: first.header,
      pages: painted,
      legend: legendEntries(records, view.sceneId, view.setupId, unit, view.department),
      frames: view.department === undefined || view.department === 'camera' ? frameEntries(records, projectId, view.setupId) : [],
    });
  }
  return { views: out, unprintable };
}
