import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FAR, fit, nextSize, type Sample } from './wholePixelSearch';

// The search e2e/wholePixels.ts runs along each axis, on made-up dock layouts: no browser. A layout here is what the
// dock does to a canvas: its start and its size are shares of the room left by the fixed parts, each rounded to the
// sixty-fourths of a pixel Chromium lays out on.

const q64 = (value: number) => Math.round(value * 64) / 64;

/** A canvas whose start takes `before` of the free room and whose size `share` of it, past `fixed` pixels of chrome. */
const layout =
  (before: number, share: number, fixed: number, offset: number) =>
  (size: number): number => {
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
const measured = JSON.parse(readFileSync(new URL('./fixtures/wholePixels/setupCentres.json', import.meta.url), 'utf8')) as Record<'across' | 'down', Measured>;
/** A measured axis as a layout; NaN past what was measured, which the search can't take for whole. */
const kept =
  ({ from, centres }: Measured) =>
  (size: number): number =>
    (centres[size - from] ?? Number.NaN) / 128;

/** The loop wholePixelCentre runs along one axis: how many viewport changes it took, and the size it ended at. */
function search(centreAt: (size: number) => number, start: number, tries: number): { steps: number; size: number } | null {
  const samples: Sample[] = [];
  let size = start;
  for (let steps = 0; steps <= tries; steps += 1) {
    const centre = centreAt(size);
    if (Number.isInteger(centre)) return { steps, size };
    samples.push({ size, centre });
    size = nextSize(samples, start);
  }
  return null;
}

/** The first size at or above `start` with a whole centre, by walking: what the old helper found, one pixel at a time. */
function walk(centreAt: (size: number) => number, start: number): number {
  let size = start;
  while (!Number.isInteger(centreAt(size))) size += 1;
  return size;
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

  it('steps one pixel first, then one far step, then predicts', () => {
    expect(nextSize([{ size: 1440, centre: 812.7 }], 1440)).toBe(1441);
    expect(
      nextSize(
        [
          { size: 1440, centre: setup(1440) },
          { size: 1441, centre: setup(1441) },
        ],
        1440,
      ),
    ).toBe(1440 + FAR);
  });

  it('finds a whole centre on the Setup columns (333/704) from 1440 in a few steps, where a walk takes 100', () => {
    expect(walk(setup, 1440) - 1440).toBe(100);
    const found = search(setup, 1440, 10);
    expect(found).not.toBeNull();
    expect(found?.steps).toBeLessThanOrEqual(8);
    expect(found?.size).toBeGreaterThanOrEqual(1440);
    expect(Number.isInteger(setup(found?.size ?? 0))).toBe(true);
  });

  it('finds a whole centre on a 15/32 share from 1600', () => {
    const found = search(other, 1600, 10);
    expect(found).not.toBeNull();
    expect(found?.steps).toBeLessThanOrEqual(8);
    expect(found?.size).toBeGreaterThanOrEqual(1600);
    expect(Number.isInteger(other(found?.size ?? 0))).toBe(true);
  });

  it('stays within a handful of steps from every start, on both layouts', () => {
    for (const centreAt of [setup, other]) {
      for (let start = 1280; start <= 1920; start += 1) {
        const found = search(centreAt, start, 12);
        expect(found, `from ${String(start)}`).not.toBeNull();
        expect(found?.size ?? 0).toBeGreaterThanOrEqual(start);
      }
    }
  });

  it('finds a whole centre in at most 7 steps across and 4 down from every start, on the measured plan canvas', () => {
    const across = kept(measured.across);
    const down = kept(measured.down);
    // Where the walk took up to 174 steps across (from 1440 to 1614).
    expect(walk(across, 1440)).toBe(1614);
    for (let start = 1440; start <= 1600; start += 1) {
      const found = search(across, start, 7);
      expect(found, `across from ${String(start)}`).not.toBeNull();
      expect(found?.size ?? 0).toBeGreaterThanOrEqual(start);
    }
    for (let start = 900; start <= 1100; start += 1) {
      const found = search(down, start, 4);
      expect(found, `down from ${String(start)}`).not.toBeNull();
      expect(found?.size ?? 0).toBeGreaterThanOrEqual(start);
    }
  });

  it('takes one step on a board, whose centre moves by half a pixel per pixel', () => {
    const board = (size: number) => 300 + (size - 600) / 2;
    expect(search(board, 1441, 4)).toEqual({ steps: 1, size: 1442 });
    expect(search(board, 1440, 4)).toEqual({ steps: 0, size: 1440 });
  });

  it('walks a pixel at a time past what it measured when the centre never moves, so the tries end it', () => {
    const fixed = () => 640.5;
    const samples = [1440, 1441, 1568].map((size) => ({ size, centre: fixed() }));
    expect(nextSize(samples, 1440)).toBe(1569);
    expect(search(fixed, 1440, 6)).toBeNull();
  });
});
