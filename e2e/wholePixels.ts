import { appendFileSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, type Locator, type Page } from '@playwright/test';
import { MOST, nextTry, onOneLine, type Sample } from './wholePixelSearch';

/** Viewport sizes that put a canvas's centre on whole pixels, by the layout they started from (this worker's). */
const found = new Map<string, { width: number; height: number }>();

/**
 * Puts a canvas's centre on a whole CSS pixel (6.19b). The canvas specs aim at `box.x + box.width / 2 + x`; with an odd
 * width or height that is a half pixel. Chromium delivers the pointer there, Mac WebKit only on whole pixels (its
 * protocol takes integers), so its press lands up to a pixel off and the world position the app records is off by as
 * much. The app reads the pointer right either way: it is the arrangement that changes, never the assertions. Call it
 * once the canvas is on screen, before working out any position from its box (a reload keeps the viewport; a layout
 * change may not).
 *
 * A board fills its tile's whole pixels, so the old walk's steps of a pixel are most often enough there, and its corner
 * must be whole as well. A plan sits in the Setup workspace beside other tiles, which the dock sizes by flex ratios, so
 * its box falls on sixty-fourths of a pixel and its centre moves by a share of each pixel of viewport: its corner can't
 * be made whole, and a walk of one pixel at a time could be long (since the tile accent's columns, 278, 776 and 354 of
 * 1408, the centre is whole only every 74 px across: 174 steps from the specs' 1440). So each axis that is off is
 * searched on its own (e2e/wholePixelSearch.ts): steps of a pixel, a middle and a far step, then the size where the
 * line fitted to what was measured crosses a whole pixel, each miss tightening the fit; a handful of steps. The
 * canvas's box is the dock's flex layout, there as soon as the viewport changes, so each step measures the box alone;
 * only once its centre is whole does the canvas get two frames to lay out and draw (it follows its box through a
 * ResizeObserver), and the box is measured again. The viewport only ever grows from where it started, to at most 2560
 * by 1600. A plan spec aims from the centre alone and the view the canvas reports, so `corner: false` with a longer
 * `tries`; the size found is remembered for the worker's next test that starts from the same layout. With
 * `SB_WHOLE_PIXELS_LOG` set to a file inside test-results/, each call appends a line: the test, the tries it took, the
 * sizes it went between, how each size was chosen, how long it took, and whether the layout moved under the search.
 */
export async function wholePixelCentre(
  page: Page,
  canvas: Locator,
  options: { corner?: boolean; tries?: number } = {},
): Promise<void> {
  const corner = options.corner ?? true;
  const tries = options.tries ?? 4;
  const half = (value: number) => !Number.isInteger(value);
  const measure = async () => {
    const box = await canvas.boundingBox();
    if (!box) throw new Error('wholePixelCentre: the canvas is not on screen');
    return box;
  };
  const settle = () =>
    page.evaluate(
      () =>
        new Promise<void>((done) => {
          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              done();
            });
          });
        }),
    );
  const start = page.viewportSize();
  if (!start) throw new Error('wholePixelCentre: the page has no fixed viewport');
  const began = Date.now();
  const first = await measure();
  const key =
    `${String(start.width)}x${String(start.height)} ` +
    `${String(first.x)},${String(first.y)},${String(first.width)},${String(first.height)}`;
  const known = found.get(key);
  if (known) {
    await page.setViewportSize(known);
    await settle();
  }
  // Every measurement so far along each axis, the start's first (e2e/wholePixelSearch.ts fits a line to them), and how
  // each size tried was chosen, for the log.
  const across: Sample[] = [];
  const down: Sample[] = [];
  const ways: string[] = [];
  const report = (attempt: number, extra: Record<string, unknown> = {}) => {
    log({
      tries: attempt,
      known: Boolean(known),
      from: start,
      to: page.viewportSize(),
      ways,
      ms: Date.now() - began,
      moved: !onOneLine(across) || !onOneLine(down),
      ...extra,
    });
  };
  for (let attempt = 0; attempt <= tries; attempt += 1) {
    let box = attempt === 0 && !known ? first : await measure();
    let offX = half(box.x + box.width / 2);
    let offY = half(box.y + box.height / 2);
    if (!offX && !offY) {
      // Whole: let the canvas lay out and draw at this size, then look again, as anything it moves would show here.
      await settle();
      box = await measure();
      offX = half(box.x + box.width / 2);
      offY = half(box.y + box.height / 2);
    }
    if (!offX && !offY) {
      if (corner && (half(box.x) || half(box.y))) {
        throw new Error(
          `wholePixelCentre: the canvas's corner is not on a whole pixel (${String(box.x)}, ${String(box.y)})`,
        );
      }
      const size = page.viewportSize();
      if (size) found.set(key, size);
      report(attempt);
      return;
    }
    if (attempt === tries) break;
    const size = page.viewportSize() ?? start;
    if (offX) across.push({ size: size.width, centre: box.x + box.width / 2 });
    if (offY) down.push({ size: size.height, centre: box.y + box.height / 2 });
    // An axis that is whole stays where it is; one that is off goes to the size its fitted line predicts (or a step).
    const from = known ?? start;
    const x = offX ? nextTry(across, from.width, { tries, most: MOST.across }) : null;
    const y = offY ? nextTry(down, from.height, { tries, most: MOST.down }) : null;
    // No size left within the bounds on an axis that is off: the search can't go on.
    if ((offX && !x) || (offY && !y)) break;
    ways.push([x ? `x ${x.by}` : '', y ? `y ${y.by}` : ''].filter(Boolean).join(', '));
    await page.setViewportSize({ width: x?.size ?? size.width, height: y?.size ?? size.height });
  }
  const box = await measure();
  report(tries, { failed: true });
  throw new Error(
    `wholePixelCentre: the canvas's centre stayed off a whole pixel ` +
      `(box ${JSON.stringify(box)}, viewport ${JSON.stringify(page.viewportSize())})`,
  );
}

/** Where `SB_WHOLE_PIXELS_LOG` may write: the repo's test-results folder, never anywhere else. */
const RESULTS = resolve(fileURLToPath(new URL('../test-results/', import.meta.url)));

/**
 * One line per call into `SB_WHOLE_PIXELS_LOG`, when it is set: how the search went, for timing it across runs. A path
 * outside test-results/ is refused with an error, so a log never lands in the repo or anywhere else.
 */
function log(entry: Record<string, unknown>): void {
  const file = process.env.SB_WHOLE_PIXELS_LOG;
  if (!file) return;
  const target = resolve(file);
  const inside = relative(RESULTS, target);
  if (inside === '' || inside.startsWith('..') || isAbsolute(inside)) {
    throw new Error(`SB_WHOLE_PIXELS_LOG must name a file inside ${RESULTS}, not ${target}`);
  }
  const info = test.info();
  const line = { test: info.titlePath.slice(1).join(' > '), repeat: info.repeatEachIndex, ...entry };
  appendFileSync(target, `${JSON.stringify(line)}\n`);
}
