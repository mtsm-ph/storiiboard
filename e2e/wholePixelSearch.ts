/**
 * Where to try next for a canvas's centre on a whole pixel, along one axis (e2e/wholePixels.ts). A canvas in the dock
 * is sized by flex ratios, so its centre is a line in the viewport's size (centre = a × size + b) rounded to the
 * layout's sixty-fourths of a pixel. A walk of one pixel at a time can take a long time to meet a whole centre: with
 * the Setup workspace's columns (278, 776 and 354 of 1408) the plan's centre moves by 333/704 of a pixel per pixel
 * across, so it is whole only every 74 px. Instead the line is fitted to what was measured and the nearest size at or
 * above the start where it crosses a whole pixel is tried; every miss is one more measurement, which tightens the fit.
 *
 * Pure, so Vitest checks it against made-up layouts (wholePixelSearch.test.ts): no browser.
 */

/** One measurement: the viewport's size along the axis and the canvas's centre along it, in CSS pixels. */
export interface Sample {
  size: number;
  centre: number;
}

/**
 * How far a fitted centre may be from a whole pixel and still be worth a try, slack by slack. The layout rounds to
 * sixty-fourths, so a size whose line is a sixty-fourth off is most often a near miss (Chromium, Setup at 1440 to 1900
 * across: every whole centre had its line within 1/256 of a whole pixel). But several roundings can put a whole centre
 * further off its line, so the search moves to the next slack after `LEVEL` misses at one, or as soon as every size
 * within it has been tried.
 */
export const SLACKS = [1 / 512, 1 / 256, 1 / 128, 3 / 256, 1 / 64, 1 / 32, 1 / 16, 1 / 8, 1 / 4, 1 / 2];
/** The misses spent at one slack before the next. */
export const LEVEL = 5;
/** The old walk's steps of one pixel that come first, as many as the tries allow while leaving one to predict with. */
export const SMALL = 3;
/**
 * The middle step: a line through steps of a pixel is good enough to tell which half pixel a centre 32 px on is in,
 * and a line through those is good enough for the far step's.
 */
export const MID = 32;
/** The far step, so the fitted slope is good to a few ten-thousandths of a pixel per pixel. */
export const FAR = 128;
/** How far above the start the search may go: a fitted line crosses whole pixels far more often than this needs. */
export const REACH = 1024;
/** The largest viewport the search sets, across and down: a large desktop screen, no more. */
export const MOST = { across: 2560, down: 1600 } as const;
/**
 * The layout's rounding, as the line through what was measured sees it: every measured Setup centre is within 1/128 of
 * one straight line. A sample further from it than its `drift` (twice this as near as the samples are, more past them)
 * means the layout itself changed under the search: a notice above the canvas, or the other axis's resize moving this
 * one.
 */
export const DRIFT = 1 / 64;

/** A line through the samples: centre at a size. */
export interface Line {
  slope: number;
  at: (size: number) => number;
}

const sizesOf = (samples: readonly Sample[]) => samples.map((s) => s.size);
const spanOf = (samples: readonly Sample[]) => {
  const sizes = sizesOf(samples);
  return sizes.length === 0 ? 0 : Math.max(...sizes) - Math.min(...sizes);
};

/** The least-squares line through the samples, or null while they hold fewer than two sizes. */
export function fit(samples: readonly Sample[]): Line | null {
  const n = samples.length;
  if (new Set(sizesOf(samples)).size < 2) return null;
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

/**
 * The samples since the layout last moved under the search: where they begin, their centres moved by whole steps of
 * `step` onto one line, and that step.
 */
export interface Stretch {
  from: number;
  samples: Sample[];
  step: number;
  /** How many steps each sample was moved by, in the samples' order. */
  moves: number[];
}

/**
 * How far a sample at `size` may sit from the line through `samples` (by whole steps of `step`) while the layout holds:
 * the layout's rounding (`DRIFT`) as near as the samples are, growing with the distance past them as the slope's own
 * error does, and never a quarter of a step, past which a line would fit anything.
 */
function drift(samples: readonly Sample[], size: number, step: number): number {
  const sizes = sizesOf(samples);
  const middle = (Math.max(...sizes) + Math.min(...sizes)) / 2;
  const half = Math.max(1, spanOf(samples) / 2);
  return Math.min(step / 4, DRIFT * (2 + Math.abs(size - middle) / half));
}

/** How far a value is from the nearest whole multiple of `step`. */
const offStep = (value: number, step: number) => Math.abs(value - Math.round(value / step) * step);

/**
 * The samples' last stretch on one line, give or take whole steps of `step` (a pixel; or half a pixel where the
 * canvas's width is whole pixels, so its centre jumps by halves). Each sample is moved by the whole steps that bring it
 * nearest the line through the stretch so far: a notice 40 px above the canvas changes nothing this search asks, and a
 * centre that jumps by halves becomes a line its fine part follows. Once the stretch spans the far step (`far`: `FAR`,
 * or less where the bounds cut it short), a sample still further than its `drift` from it (or a centre that isn't a
 * number) means the layout moved under the search by a fraction of a step: a new stretch begins there.
 */
export function lastStretch(samples: readonly Sample[], far = FAR, step = 1): Stretch {
  let stretch: Stretch = { from: 0, samples: [], step, moves: [] };
  for (let i = 0; i < samples.length; i += 1) {
    const sample = samples[i];
    if (!sample) continue;
    if (!Number.isFinite(sample.centre) || !Number.isFinite(sample.size)) {
      stretch = { from: i + 1, samples: [], step, moves: [] };
      continue;
    }
    const line = fit(stretch.samples);
    if (!line) {
      stretch.samples.push(sample);
      stretch.moves.push(0);
      continue;
    }
    const off = sample.centre - line.at(sample.size);
    const moves = Math.round(off / step);
    if (spanOf(stretch.samples) >= far && Math.abs(off - moves * step) > drift(stretch.samples, sample.size, step)) {
      stretch = { from: i, samples: [sample], step, moves: [0] };
    } else {
      stretch.samples.push({ size: sample.size, centre: sample.centre - moves * step });
      stretch.moves.push(moves);
    }
  }
  return stretch;
}

/**
 * The stretch the search predicts from: whole pixels when the samples lie on one line by them (every dock), else half
 * pixels when that holds longer (a canvas of whole pixels beside a fractional one), else whole pixels from the last
 * move.
 */
export function stretchOf(samples: readonly Sample[], far = FAR): Stretch {
  const whole = lastStretch(samples, far, 1);
  if (whole.from === 0) return whole;
  const halves = lastStretch(samples, far, 1 / 2);
  return halves.from < whole.from ? halves : whole;
}

/** Whether every sample lies on one line, give or take whole pixels or halves: no stretch began after the first. */
export function onOneLine(samples: readonly Sample[], far = FAR): boolean {
  return stretchOf(samples, far).from === 0;
}

/** How the search along one axis is bounded: the tries it has and the largest size it may set. */
export interface Bounds {
  tries: number;
  most: number;
}

/** How a size to try was chosen, for the tests and the helper's log. */
export interface Try {
  size: number;
  /**
   * `pixel`: one of the old walk's steps, or the step after a move; `middle` and `far`: the steps a slope is fitted
   * from; `line`: where the fitted line is within `slack` of a whole pixel; `walk`: one pixel on, when no line helps.
   */
  by: 'pixel' | 'middle' | 'far' | 'line' | 'walk';
  slack?: number;
  /** The steps the line moved samples by: 1, or 1/2 when the centre jumps by halves. */
  step?: number;
}

/**
 * The next size to try along an axis whose centre is off a whole pixel, from every sample taken so far along it (the
 * start's first), or null when no size is left within bounds. Never a size already measured, never below the start, and
 * never past `start + REACH` or `bounds.most`.
 *
 * First the old walk's steps of one pixel, `min(SMALL, tries − 1)` of them: a board's centre moves by half a pixel per
 * pixel, or by a whole one every other pixel, so they are most often all it needs. Then a middle and a far step, for a
 * slope worth predicting from. Then the smallest size where the fitted line is within the slack of a whole pixel (of a
 * half, when the centre jumps by halves), moving to the next slack after `LEVEL` misses or when no size is left within
 * it. When the layout moves under the search by a fraction of a pixel (`lastStretch`), the search starts again from the
 * first sample that showed it: a step of a pixel, a middle and a far step, then the line fitted to the samples since. A
 * centre that doesn't move with the viewport gets the walk, so the caller's tries end the search.
 */
export function nextTry(samples: readonly Sample[], start: number, bounds: Bounds): Try | null {
  const limit = Math.min(start + REACH, bounds.most);
  const measured = new Set(sizesOf(samples));
  const free = (size: number) => size >= start && size <= limit && !measured.has(size);
  const last = samples[samples.length - 1]?.size ?? start;
  const walk = (): Try | null => {
    for (let size = last + 1; size <= limit; size += 1) if (free(size)) return { size, by: 'walk' };
    for (let size = start; size <= limit; size += 1) if (free(size)) return { size, by: 'walk' };
    return null;
  };
  const small = Math.max(0, Math.min(SMALL, bounds.tries - 1));
  if (samples.length <= small) {
    const size = start + samples.length;
    return free(size) ? { size, by: 'pixel' } : walk();
  }
  // The far step, cut short where the bounds are nearer: a stretch is judged once it spans it.
  const far = Math.max(1, Math.min(FAR, limit - start));
  const stretch = stretchOf(samples, far);
  const anchor = stretch.samples[0]?.size ?? last;
  // The steps out from where the stretch began, each taken while the stretch spans less: the first stretch has had its
  // steps of a pixel; one begun by a move takes one.
  const steps: [number, Try['by']][] = [
    ...(stretch.from === 0 ? [] : [[1, 'pixel'] as [number, Try['by']]]),
    [Math.min(MID, far), 'middle'],
    [far, 'far'],
  ];
  const span = spanOf(stretch.samples);
  for (const [out, by] of steps) {
    if (out <= span) continue;
    if (free(anchor + out)) return { size: anchor + out, by };
    if (free(anchor - out)) return { size: anchor - out, by };
  }
  const taken = 1 + (stretch.from === 0 ? small : 0) + steps.length;
  const misses = Math.max(0, stretch.samples.length - taken);
  const line = fit(stretch.samples);
  if (!line || line.slope === 0 || !Number.isFinite(line.slope)) return walk();
  const step = stretch.step;
  // By halves, the fine line says where the centre is on a half pixel, and the halves each sample was moved by (the
  // width's whole pixels, a line of their own) say which: a whole one, or a half.
  const halves =
    step === 1 ? null : fit(stretch.samples.map((s, i) => ({ size: s.size, centre: stretch.moves[i] ?? 0 })));
  // Whether the centre at a size can be whole: by halves, with the halves the line says, or either of the two nearest
  // where it is between them.
  const canBeWhole = (size: number, slack: number) => {
    const fine = line.at(size);
    if (step === 1) return offStep(fine, 1) <= slack;
    const moved = halves ? halves.at(size) : (stretch.moves[0] ?? 0);
    const near =
      Math.abs(moved - Math.round(moved)) < 1 / 4 ? [Math.round(moved)] : [Math.floor(moved), Math.ceil(moved)];
    return offStep(fine, step) <= slack && near.some((n) => offStep(fine + n * step, 1) <= slack);
  };
  for (const slack of SLACKS.slice(Math.min(SLACKS.length - 1, Math.floor(misses / LEVEL)))) {
    for (let size = start; size <= limit; size += 1) {
      if (free(size) && canBeWhole(size, slack)) return { size, by: 'line', slack, step };
    }
  }
  // When the halves' line is wrong about which, any size on a half pixel.
  for (const slack of SLACKS) {
    for (let size = start; size <= limit; size += 1) {
      if (free(size) && offStep(line.at(size), step) <= slack) return { size, by: 'line', slack, step };
    }
  }
  return walk();
}

/** The size `nextTry` chooses, or null when none is left within bounds. */
export function nextSize(samples: readonly Sample[], start: number, bounds: Bounds): number | null {
  return nextTry(samples, start, bounds)?.size ?? null;
}
