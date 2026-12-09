import type { Locator, Page } from '@playwright/test';
import { nextSize, type Sample } from './wholePixelSearch';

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
 * A board fills its tile's whole pixels, so one step of a pixel is most often enough there, and its corner must be whole
 * as well. A plan sits in the Setup workspace beside other tiles, which the dock sizes by flex ratios, so its box falls on
 * sixty-fourths of a pixel and its centre moves by a share of each pixel of viewport: its corner can't be made whole, and
 * a walk of one pixel at a time could be long (since the tile accent's columns, 278, 776 and 354 of 1408, the centre is
 * whole only every 74 px across: 174 steps from the specs' 1440). So each axis that is off is searched on its own
 * (e2e/wholePixelSearch.ts): a step of one pixel, one far step, then the size where the line fitted to what was measured
 * crosses a whole pixel, each miss tightening the fit; a handful of steps. The canvas's box is the dock's flex layout,
 * there as soon as the viewport changes, so each step measures the box alone; only once its centre is whole does the
 * canvas get two frames to lay out and draw (it follows its box through a ResizeObserver), and the box is measured again.
 * The viewport only ever grows from where it started. A plan spec aims from the centre alone and the view the canvas
 * reports, so `corner: false` with a longer `tries`; the size found is remembered for the worker's next test that starts
 * from the same layout.
 */
export async function wholePixelCentre(page: Page, canvas: Locator, options: { corner?: boolean; tries?: number } = {}): Promise<void> {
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
  const first = await measure();
  const key = `${String(start.width)}x${String(start.height)} ${String(first.x)},${String(first.y)},${String(first.width)},${String(first.height)}`;
  const known = found.get(key);
  if (known) {
    await page.setViewportSize(known);
    await settle();
  }
  // Every measurement so far along each axis, the start's first (e2e/wholePixelSearch.ts fits a line to them).
  const across: Sample[] = [];
  const down: Sample[] = [];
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
        throw new Error(`wholePixelCentre: the canvas's corner is not on a whole pixel (${String(box.x)}, ${String(box.y)})`);
      }
      const size = page.viewportSize();
      if (size) found.set(key, size);
      return;
    }
    if (attempt === tries) break;
    const size = page.viewportSize() ?? start;
    if (offX) across.push({ size: size.width, centre: box.x + box.width / 2 });
    if (offY) down.push({ size: size.height, centre: box.y + box.height / 2 });
    // An axis that is whole stays where it is; one that is off goes to the size its fitted line predicts (or a step).
    const from = known ?? start;
    await page.setViewportSize({
      width: offX ? nextSize(across, from.width) : size.width,
      height: offY ? nextSize(down, from.height) : size.height,
    });
  }
  const box = await measure();
  throw new Error(`wholePixelCentre: the canvas's centre stayed off a whole pixel (box ${JSON.stringify(box)}, viewport ${JSON.stringify(page.viewportSize())})`);
}
