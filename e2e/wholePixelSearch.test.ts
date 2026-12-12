import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  FAR,
  MID,
  MOST,
  REACH,
  SLACKS,
  fit,
  lastStretch,
  nextSize,
  nextTry,
  onOneLine,
  type Bounds,
  type Sample,
} from './wholePixelSearch';

// The search e2e/wholePixels.ts runs along each axis, on made-up dock layouts: no browser. A layout here is what the
// dock does to a canvas: its start and its size are shares of the room left by the fixed parts, rounded as a browser
// might: to the sixty-fourths of a pixel Chromium lays out on, down to whole pixels, or a mix of parts each rounded on
// its own.

type Layout = (size: number) => number;
const q64 = (value: number) => Math.round(value * 64) / 64;
const f64 = (value: number) => Math.floor(value * 64) / 64;

/** A canvas whose start takes `before` of the free room and whose size `share` of it, past `fixed` pixels of chrome. */
const layout =
  (before: number, share: number, fixed: number, offset: number): Layout =>
  (size: number) => {
    const room = size - fixed;
    return offset + q64(before * room) + q64(share * room) / 2;
  };

/** The Setup workspace across since the tile accent: 278, 776 and 354 of 1408, so 333/704 of a pixel per pixel. */
const setup = layout(278 / 1408, 776 / 1408, 280, 256);
/** Another dock: a quarter before, seven sixteenths for the canvas, so 15/32 of a pixel per pixel. */
const other = layout(1 / 4, 7 / 16, 300, 120);

/** The plan canvas's centre in Chromium, measured at every size from 1440 to 1900 across and 900 to 1300 down. */
interface Measured {
  from: number;
  centres: number[];
}
const measured = JSON.parse(
  readFileSync(new URL('./fixtures/wholePixels/setupCentres.json', import.meta.url), 'utf8'),
) as Record<'across' | 'down', Measured>;
/** A measured axis as a layout; NaN past what was measured, which the search can't take for whole. */
const kept =
  ({ from, centres }: Measured): Layout =>
  (size: number) =>
    (centres[size - from] ?? Number.NaN) / 128;

const across = (tries: number): Bounds => ({ tries, most: MOST.across });

/**
 * The loop wholePixelCentre runs along one axis: how many viewport changes it took, and the size it ended at; null when
 * the tries ran out or no size was left. Every size it sets is checked against the search's bounds: never below the
 * start, never past `start + REACH` or the axis's most, never one already measured.
 */
function search(centreAt: Layout, start: number, bounds: Bounds): { steps: number; size: number } | null {
  const samples: Sample[] = [];
  const seen = new Set<number>();
  let size: number | null = start;
  for (let steps = 0; steps <= bounds.tries && size !== null; steps += 1) {
    if (size < start || size > Math.min(start + REACH, bounds.most) || seen.has(size)) {
      throw new Error(`size ${String(size)} out of bounds or measured twice, from ${String(start)}`);
    }
    seen.add(size);
    const centre = centreAt(size);
    if (Number.isInteger(centre)) return { steps, size };
    samples.push({ size, centre });
    size = nextSize(samples, start, bounds);
  }
  return null;
}

/** The first size at or above `start`, up to `end`, with a whole centre, by walking; null when there is none. */
function walk(centreAt: Layout, start: number, end = Number.POSITIVE_INFINITY): number | null {
  for (let size = start; size <= end; size += 1) if (Number.isInteger(centreAt(size))) return size;
  return null;
}

/** The tries `nextTry` picks one by one on a layout, as "size by slack", until a whole centre. */
function tries(centreAt: Layout, start: number, bounds: Bounds): string[] {
  const samples: Sample[] = [];
  const out: string[] = [];
  let size: number | null = start;
  while (size !== null && !Number.isInteger(centreAt(size)) && out.length <= bounds.tries) {
    samples.push({ size, centre: centreAt(size) });
    const next = nextTry(samples, start, bounds);
    out.push(next ? `${String(next.size)} ${next.by}${next.slack ? ` 1/${String(1 / next.slack)}` : ''}` : 'none');
    size = next?.size ?? null;
  }
  return out;
}

/** The made-up docks: before and share of the room, offsets, and four ways of rounding. */
function docks(): { name: string; centreAt: Layout }[] {
  const out: { name: string; centreAt: Layout }[] = [];
  for (const before of [0, 1 / 8, 1 / 5, 278 / 1408, 1 / 4, 1 / 3, 3 / 7]) {
    for (const share of [1 / 3, 7 / 16, 776 / 1408, 5 / 9, 0.6, 0.73, 1]) {
      if (before + share > 1) continue;
      for (const offset of [0, 37.5, 120, 256.25]) {
        const name = `${before.toFixed(3)}/${share.toFixed(3)}/${String(offset)}`;
        // Sixty-fourths: the start and the width each rounded, as Chromium's flex layout.
        out.push({ name: `sixty-fourths ${name}`, centreAt: layout(before, share, 280, offset) });
        // Whole pixels: both rounded down.
        out.push({
          name: `floor ${name}`,
          centreAt: (size) => offset + Math.floor(before * (size - 280)) + Math.floor(share * (size - 280)) / 2,
        });
        // Mixed: left = round64(a × size), width = floor(b × room), centre = left + width / 2.
        out.push({
          name: `mixed ${name}`,
          centreAt: (size) => offset + q64(before * size) + Math.floor(share * (size - 280)) / 2,
        });
        // Several parts: two columns before, one rounded to the nearest sixty-fourth and one down, then the width.
        out.push({
          name: `parts ${name}`,
          centreAt: (size) => {
            const room = size - 248;
            return offset + q64((before / 2) * room) + f64((before / 2) * room) + 8 + q64(share * room) / 2;
          },
        });
      }
    }
  }
  return out;
}

describe('the whole-pixel search', () => {
  it('fits the line through the samples, and none from one size', () => {
    expect(fit([{ size: 1440, centre: 812.5 }])).toBeNull();
    expect(fit([{ size: 1440, centre: 812.5 }, { size: 1440, centre: 812.5 }])).toBeNull();
    const line = fit([
      { size: 1440, centre: 700 },
      { size: 1600, centre: 775 },
    ]);
    expect(line?.slope).toBeCloseTo(75 / 160, 12);
    expect(line?.at(1760)).toBeCloseTo(850, 9);
  });

  it('steps a pixel at a time three times, as the old walk did, then a middle and a far step, then predicts', () => {
    expect(tries(setup, 1440, across(24))).toEqual([
      '1441 pixel',
      '1442 pixel',
      '1443 pixel',
      `${String(1440 + MID)} middle`,
      `${String(1440 + FAR)} far`,
      '1707 line 1/512',
      '1688 line 1/512',
    ]);
    expect(setup(1688)).toBe(Math.round(setup(1688)));
  });

  it("keeps a board's small steps: with 4 tries, +1, +2 and +3 first; with fewer, one fewer than the tries", () => {
    const fixed = () => 640.5;
    expect(tries(fixed, 1440, across(4)).slice(0, 4)).toEqual([
      '1441 pixel',
      '1442 pixel',
      '1443 pixel',
      '1472 middle',
    ]);
    expect(tries(fixed, 1440, across(2)).slice(0, 2)).toEqual(['1441 pixel', '1472 middle']);
  });

  it('solves every stepped board (floor(width) / 2) the old walk solved at +2 or +3 within its 4 tries', () => {
    let solvedLate = 0;
    for (const share of [0.2, 1 / 3, 0.4, 0.45, 0.6, 0.71]) {
      for (const left of [0, 248, 301]) {
        const board: Layout = (size) => left + Math.floor(share * (size - 280)) / 2;
        for (let start = 1000; start <= 2000; start += 1) {
          const walked = walk(board, start, start + 3);
          if (walked === null) continue;
          if (walked - start >= 2) solvedLate += 1;
          expect(search(board, start, across(4))?.size, `${String(share)} from ${String(start)}`).toBe(walked);
        }
      }
    }
    expect(solvedLate).toBeGreaterThan(1000);
  });

  it('takes one step on a board whose centre moves by half a pixel per pixel', () => {
    const board = (size: number) => 300 + (size - 600) / 2;
    expect(search(board, 1441, across(4))).toEqual({ steps: 1, size: 1442 });
    expect(search(board, 1440, across(4))).toEqual({ steps: 0, size: 1440 });
  });

  it('finds a whole centre on the Setup columns (333/704) from 1440 in a few steps, where a walk takes 100', () => {
    expect(walk(setup, 1440)).toBe(1540);
    const found = search(setup, 1440, across(24));
    expect(found?.steps).toBeLessThanOrEqual(8);
    expect(Number.isInteger(setup(found?.size ?? 0))).toBe(true);
  });

  it('finds a whole centre on a 15/32 share from 1600', () => {
    const found = search(other, 1600, across(24));
    expect(found?.steps).toBeLessThanOrEqual(8);
    expect(Number.isInteger(other(found?.size ?? 0))).toBe(true);
  });

  it('finds a whole centre in at most 10 steps across and 7 down from every start, on the measured plan canvas', () => {
    // Where the walk took up to 174 steps across (from 1440 to 1614).
    expect(walk(kept(measured.across), 1440)).toBe(1614);
    for (const [name, { from, centres }, most] of [
      ['across', measured.across, 10],
      ['down', measured.down, 7],
    ] as const) {
      const centreAt = kept({ from, centres });
      const end = from + centres.length - 1;
      let starts = 0;
      let worst = 0;
      // Every start with a whole centre measured at or above it, but not the fixture's last FAR (128) starts: their far
      // step lands past the fixture's end, where there is no data. The fixture's end is the search's most here.
      for (let start = from; start + FAR <= end; start += 1) {
        if (walk(centreAt, start, end) === null) continue;
        starts += 1;
        const found = search(centreAt, start, { tries: 24, most: end });
        expect(found, `${name} from ${String(start)}`).not.toBeNull();
        worst = Math.max(worst, found?.steps ?? 0);
      }
      expect(starts, name).toBeGreaterThan(200);
      expect(worst, name).toBeLessThanOrEqual(most);
    }
  });

  it(
    'stays within the 24 tries planUnderlay.spec.ts gives it on made-up docks, from every start 800 to 2000',
    () => {
      // Three starts on one dock (a fifth-ish before, 0.73 of the room, sixty-fourths, 37.5 px on) need more: its whole
      // centres are 700 px and more away and the line's near misses repeat every 16 px. Named, so any other fails.
      const known = new Set([
        'sixty-fourths 0.197/0.730/37.5 from 1607 across',
        'sixty-fourths 0.197/0.730/37.5 from 1618 across',
        'parts 0.197/0.730/37.5 from 1393 across',
      ]);
      const over: string[] = [];
      let searched = 0;
      for (const { name, centreAt } of docks()) {
        for (const [axis, most, last] of [
          ['across', MOST.across, 2000],
          ['down', MOST.down, MOST.down],
        ] as const) {
          for (let start = 800; start <= last; start += 1) {
            // Only where a whole centre is within the search's bounds: some docks have none for a thousand pixels.
            if (walk(centreAt, start, Math.min(start + REACH, most)) === null) continue;
            searched += 1;
            const found = search(centreAt, start, { tries: 24, most });
            if (!found) over.push(`${name} from ${String(start)} ${axis}`);
          }
        }
      }
      expect(over).toEqual([...known]);
      expect(searched).toBeGreaterThan(900_000);
    },
    120_000,
  );

  it('moves to a wider slack after its misses at one, and when no size is left within it', () => {
    expect(tries(setup, 1842, across(24))).toEqual([
      '1843 pixel',
      '1844 pixel',
      '1845 pixel',
      '1874 middle',
      '1970 far',
      '2058 line 1/512',
      '1855 line 1/128',
      '1910 line 1/128',
      '1929 line 1/128',
      '1984 line 1/128',
      '2003 line 1/128',
      '2077 line 1/128',
      '2151 line 1/256',
      '2392 line 1/256',
    ]);
    expect(setup(2392)).toBe(Math.round(setup(2392)));
    expect(SLACKS[0]).toBe(1 / 512);
  });

  it('takes a move of whole pixels in its stride, and starts a new stretch at a move of a fraction', () => {
    const steady = [1440, 1441, 1442, 1443, 1472, 1568, 1514].map((size) => ({ size, centre: setup(size) }));
    expect(onOneLine(steady)).toBe(true);
    // A notice above the canvas pushes it down 40 px after the far step: the same line, whole pixels on.
    const whole = [...steady.slice(0, 6), { size: 1514, centre: setup(1514) + 40 }];
    expect(onOneLine(whole)).toBe(true);
    // 40.25 px: a new stretch from there.
    const moved = [...steady.slice(0, 6), { size: 1514, centre: setup(1514) + 40.25 }];
    expect(lastStretch(moved).from).toBe(6);
    expect(onOneLine(moved)).toBe(false);
    expect(onOneLine([{ size: 1440, centre: Number.NaN }, { size: 1441, centre: 700 }])).toBe(false);
  });

  it('after a move, refits from the samples since it: a step of a pixel, a middle and a far step, the line', () => {
    // The layout moves by 0.375 px just before the first prediction (1707) is measured.
    const samples = [1440, 1441, 1442, 1443, 1472, 1568].map((size) => ({ size, centre: setup(size) }));
    samples.push({ size: 1707, centre: setup(1707) + 0.375 });
    expect(nextTry(samples, 1440, across(24))).toEqual({ size: 1708, by: 'pixel' });
    samples.push({ size: 1708, centre: setup(1708) + 0.375 });
    expect(nextTry(samples, 1440, across(24))).toEqual({ size: 1707 + MID, by: 'middle' });
    samples.push({ size: 1707 + MID, centre: setup(1707 + MID) + 0.375 });
    expect(nextTry(samples, 1440, across(24))).toEqual({ size: 1707 + FAR, by: 'far' });
    samples.push({ size: 1707 + FAR, centre: setup(1707 + FAR) + 0.375 });
    expect(nextTry(samples, 1440, across(24))?.by).toBe('line');
  });

  it('ends whole within 24 tries on the Setup slope when the layout moves by whole pixels or a fraction', () => {
    for (const shift of [7, -9, 40.25, 0.375]) {
      for (let after = 1; after <= 12; after += 1) {
        for (let start = 1300; start <= 1800; start += 1) {
          // The canvas moves by `shift` from the measurement numbered `after` on, as a notice that shows mid-search.
          const samples: Sample[] = [];
          let size: number | null = start;
          let steps = 0;
          while (size !== null && steps <= 24) {
            const centre: number = setup(size) + (steps >= after ? shift : 0);
            if (Number.isInteger(centre)) break;
            samples.push({ size, centre });
            size = nextSize(samples, start, across(24));
            steps += 1;
          }
          expect(steps, `${String(shift)} after ${String(after)} from ${String(start)}`).toBeLessThanOrEqual(24);
          expect(size).not.toBeNull();
        }
      }
    }
  }, 60_000);

  it('never sets a size past start + REACH, 2560 across or 1600 down, and gives none when no size is left', () => {
    for (const start of [1500, 2400, 2550]) {
      const sizes: number[] = [];
      const samples: Sample[] = [];
      let size: number | null = start;
      for (let i = 0; i < 40 && size !== null; i += 1) {
        sizes.push(size);
        samples.push({ size, centre: 640.5 + (size - start) * 0.25 + 0.0001 });
        size = nextSize(samples, start, across(40));
      }
      expect(Math.max(...sizes)).toBeLessThanOrEqual(Math.min(start + REACH, MOST.across));
      expect(new Set(sizes).size).toBe(sizes.length);
    }
    const down = { tries: 24, most: MOST.down };
    expect(nextSize([{ size: 1600, centre: 400.5 }], 1600, down)).toBeNull();
    expect(nextSize([{ size: 1598, centre: 400.5 }], 1598, down)).toBe(1599);
    expect(nextSize([{ size: 1598, centre: 400.5 }, { size: 1599, centre: 401 }], 1598, down)).toBe(1600);
    expect(nextSize([1598, 1599, 1600].map((size) => ({ size, centre: 400.5 })), 1598, down)).toBeNull();
  });

  it('walks a pixel at a time past what it measured when the centre never moves, so the tries end it', () => {
    const fixed = () => 640.5;
    expect(search(fixed, 1440, across(8))).toBeNull();
    expect(tries(fixed, 1440, across(8)).slice(5)).toEqual(['1569 walk', '1570 walk', '1571 walk', '1572 walk']);
  });
});
