import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { takenElsewhere } from './useBoardDrops';

// Whose a drop is (D.7 review, M4): a file dropped on the Assets tile is the tile's own (data-assets-drops), never a
// frame's picture, as a board's canvas and a plan take their own.

/** An element inside the one carrying `attribute`, as `closest` finds it. */
const inside = (attribute: string | null) => ({ closest: (selector: string) => (attribute !== null && selector.includes(`[${attribute}]`) ? {} : null) }) as unknown as Element;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('a drop the storyboard leaves alone', () => {
  it('is one on the Assets tile, a board’s canvas or a plan, and never one on the storyboard', () => {
    vi.stubGlobal('document', { querySelector: () => null });
    expect(takenElsewhere(inside('data-assets-drops'))).toBe(true);
    expect(takenElsewhere(inside('data-moodboard-canvas'))).toBe(true);
    expect(takenElsewhere(inside('data-plan-drops'))).toBe(true);
    expect(takenElsewhere(inside(null))).toBe(false);
    expect(takenElsewhere(null)).toBe(false);
  });

  it('has the Assets tile’s root carry the mark', () => {
    const tile = readFileSync(new URL('../assets/AssetsTile.tsx', import.meta.url), 'utf8');
    expect(tile).toMatch(/<div ref=\{body\} data-assets-drops=""/);
  });
});
