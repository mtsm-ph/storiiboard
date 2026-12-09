/**
 * Where to try next for a canvas's centre on a whole pixel, along one axis (e2e/wholePixels.ts). A canvas in the dock is
 * sized by flex ratios, so its centre is a line in the viewport's size (centre = a × size + b) rounded to the layout's
 * sixty-fourths of a pixel. A walk of one pixel at a time can take a long time to meet a whole centre: with the Setup
 * workspace's columns (278, 776 and 354 of 1408) the plan's centre moves by 333/704 of a pixel per pixel across, so it
 * is whole only every 74 px. Instead the line is fitted to what was measured and the nearest size at or above the start
 * where it crosses a whole pixel is tried; every miss is one more measurement, which tightens the fit.
 *
 * Pure, so Vitest checks it against made-up layouts (wholePixelSearch.test.ts): no browser.
 */

/** One measurement: the viewport's size along the axis and the canvas's centre along it, in CSS pixels. */
export interface Sample {
  size: number;
  centre: number;
}

/**
 * How far a fitted centre may be from a whole pixel and still be worth a try. The layout rounds to sixty-fourths, so a
 * size whose line is a sixty-fourth off is most often a near miss (Chromium, Setup at 1440 to 1900 across: every whole
 * centre had its line within 1/256 of a whole pixel). A hundred-and-twenty-eighth tries fewer near misses: in that sweep
 * it reached a whole centre in at most 7 tries across and 4 down, from every start.
 */
export const SLACK = 1 / 128;
/** The first far measurement, so the fitted slope is good to a few ten-thousandths of a pixel per pixel. */
export const FAR = 128;
/** How far above the start a prediction looks: a fitted line crosses whole pixels far more often than this needs. */
export const REACH = 1024;

/** The least-squares line through the samples, or null while they hold fewer than two sizes. */
export function fit(samples: readonly Sample[]): { slope: number; at: (size: number) => number } | null {
  const n = samples.length;
  if (new Set(samples.map((s) => s.size)).size < 2) return null;
  const meanSize = samples.reduce((sum, s) => sum + s.size, 0) / n;
  const meanCentre = samples.reduce((sum, s) => sum + s.centre, 0) / n;
  let across = 0;
  let spread = 0;
  for (const s of samples) {
    across += (s.size - meanSize) * (s.centre - meanCentre);
    spread += (s.size - meanSize) ** 2;
  }
  const slope = across / spread;
  return { slope, at: (size: number) => meanCentre + slope * (size - meanSize) };
}

const offWhole = (value: number) => Math.abs(value - Math.round(value));

/**
 * The next size to try along an axis whose centre is off a whole pixel, from every sample taken so far along it (the
 * start's first). First one pixel more, as a walk would: a board's centre moves by half a pixel per pixel, so that is
 * often all it needs. Then one far step, for a slope worth predicting from. Then the smallest size at or above the start,
 * not yet measured, where the fitted line is within `SLACK` of a whole pixel. With no such size (a centre that doesn't
 * move with the viewport), one pixel past the largest size measured, so the caller's limit on tries ends the search.
 */
export function nextSize(samples: readonly Sample[], start: number): number {
  const sizes = samples.map((s) => s.size);
  const largest = Math.max(start, ...sizes);
  if (samples.length < 2) return largest + 1;
  const span = Math.max(...sizes) - Math.min(...sizes);
  if (span < FAR) return start + FAR;
  const line = fit(samples);
  if (line && line.slope !== 0) {
    const measured = new Set(sizes);
    for (let size = start; size <= start + REACH; size += 1) {
      if (!measured.has(size) && offWhole(line.at(size)) <= SLACK) return size;
    }
  }
  return largest + 1;
}
