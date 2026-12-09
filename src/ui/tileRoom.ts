import { useLayoutEffect, useState, type RefObject } from 'react';

// Which of a tile's title bar buttons fit (Tile.tsx). In a narrow tile they give way one by one, so the title keeps room
// for its number and a letter or two (48 px, about "01 / S…"): the palette first, then maximize; close never.
//
// Decided by the tile's own outer width, border included, never by a container query on the title bar: the bar's
// content box is inside the tile's border, which is 1 px at device scale 1 but 1.5 px at scale 2 (a Mac), so a query on
// it gave way a pixel earlier on a Mac than on Windows (a WebKit run caught it at 162 px).

/** What each width is made of, at the kit's 1 px border: the border and the bar's padding (2 + 8 + 4), the grip and
 * the gap after it (12 + 8), the minimum title and the gap after it (48 + 8), and 24 per button shown. */
const FRAME = 2 + 8 + 4 + 12 + 8 + 48 + 8;
const BUTTON = 24;

/** The narrowest tile that shows all three buttons: 162 px. */
export const ALL_BUTTONS_FROM = FRAME + 3 * BUTTON;
/** The narrowest tile that shows maximize and close: 138 px. */
export const TWO_BUTTONS_FROM = FRAME + 2 * BUTTON;

export type TileRoom = 'all' | 'two' | 'one';

/** The buttons a tile `width` px wide shows. A width of 0 or less is a tile not laid out yet: everything shows. */
export function tileRoom(width: number): TileRoom {
  if (!(width > 0)) return 'all';
  // A hair under, from a fractional layout, still counts as the width.
  if (width + 0.01 >= ALL_BUTTONS_FROM) return 'all';
  if (width + 0.01 >= TWO_BUTTONS_FROM) return 'two';
  return 'one';
}

/** The room in the tile `ref` holds, followed as it resizes; a re-render only when the room changes. */
export function useTileRoom(ref: RefObject<HTMLElement | null>): TileRoom {
  const [room, setRoom] = useState<TileRoom>('all');
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    setRoom(tileRoom(element.getBoundingClientRect().width));
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1];
      const width = entry?.borderBoxSize[0]?.inlineSize ?? element.getBoundingClientRect().width;
      setRoom(tileRoom(width));
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, [ref]);
  return room;
}
