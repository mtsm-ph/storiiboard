import { describe, expect, it } from 'vitest';
import { placePanel, type PanelPlaceInput } from './menuPlace';
import { swatchGridIndex } from './roving';

// Where a menu's panel sits (round 3 of the tile accent): inside the window whatever the button's place, and as wide as
// its button when asked.

const viewport = { width: 1280, height: 800 };
const button = (left: number, top: number, width = 24, height = 24) => ({ left, top, right: left + width, bottom: top + height, width });
const input = (over: Partial<PanelPlaceInput>): PanelPlaceInput => ({
  button: button(100, 50),
  panel: { width: 192, height: 120 },
  align: 'left',
  viewport,
  statusBar: 24,
  matchButton: false,
  ...over,
});

describe('placing a menu’s panel', () => {
  it('opens under its button, capped by the room above the status bar', () => {
    expect(placePanel(input({}))).toEqual({ top: 74, left: 100, maxHeight: 800 - 74 - 24 - 8 });
  });

  it('opens upward when it can’t fit below and the room above is larger', () => {
    const low = placePanel(input({ button: button(100, 700) }));
    expect(low).toEqual({ bottom: 100, left: 100, maxHeight: 692 });
    // A long list near the top stays below, scrolling in the room it has.
    expect(placePanel(input({ button: button(100, 50), panel: { width: 192, height: 2000 } })).top).toBe(74);
  });

  it('stays on screen at either edge, for both alignments', () => {
    // Right-aligned by a button near the window's left edge: moved right to the edge rather than past it.
    expect(placePanel(input({ align: 'right', button: button(40, 50) })).left).toBe(0);
    expect(placePanel(input({ align: 'right', button: button(600, 50) })).left).toBe(624 - 192);
    // Left-aligned near the right edge: moved left so its right edge is the window's.
    expect(placePanel(input({ align: 'left', button: button(1200, 50) })).left).toBe(1280 - 192);
  });

  it('takes its button’s width when asked', () => {
    const switcher = placePanel(input({ matchButton: true, button: button(0, 0, 247, 44), panel: { width: 1280, height: 200 } }));
    expect(switcher).toEqual({ top: 44, left: 0, width: 247, maxHeight: 800 - 44 - 24 - 8 });
  });
});

describe('moving among Automatic and the swatches', () => {
  // Automatic is 0; the nine swatches 1 to 9, in rows of five.
  const go = (key: string, at: number) => swatchGridIndex(key, at, 10, 5);

  it('moves one choice with Left and Right, wrapping', () => {
    expect(go('ArrowRight', 0)).toBe(1);
    expect(go('ArrowRight', 9)).toBe(0);
    expect(go('ArrowLeft', 1)).toBe(0);
    expect(go('ArrowLeft', 0)).toBe(9);
  });

  it('moves a row with Up and Down, staying put at the top and the bottom', () => {
    expect(go('ArrowDown', 0)).toBe(1);
    expect(go('ArrowDown', 3)).toBe(8);
    // Under the first row's last swatch the second row is shorter: its last swatch.
    expect(go('ArrowDown', 5)).toBe(9);
    expect(go('ArrowDown', 8)).toBe(8);
    expect(go('ArrowUp', 8)).toBe(3);
    expect(go('ArrowUp', 4)).toBe(0);
    expect(go('ArrowUp', 0)).toBe(0);
    expect(go('Home', 7)).toBe(0);
    expect(go('End', 2)).toBe(9);
    expect(go('a', 2)).toBeNull();
  });
});
