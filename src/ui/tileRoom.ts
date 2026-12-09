import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';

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

const hidden = (element: Element) => element.closest('[hidden]') !== null;

/**
 * When the room shrinks and hides the button holding focus (the palette, a swatch in its open list, maximize), focus
 * goes to the next button still shown in `actions` (maximize, or close), never to the page. Focus that left the buttons
 * for somewhere else is left there.
 */
export function useFocusKeptOnHide(actions: RefObject<HTMLElement | null>, room: TileRoom): void {
  // The element in the buttons that last held focus, while it is the one that holds it.
  const last = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const element = actions.current;
    if (!element) return;
    const onIn = (event: FocusEvent) => {
      if (event.target instanceof HTMLElement) last.current = event.target;
    };
    const onOut = (event: FocusEvent) => {
      // A focus lost because its button was hidden goes nowhere and is put right below; any other move forgets it.
      const to = event.relatedTarget;
      const target = event.target;
      if ((to instanceof Node && !element.contains(to)) || (!to && target instanceof Element && !hidden(target))) last.current = null;
    };
    element.addEventListener('focusin', onIn);
    element.addEventListener('focusout', onOut);
    return () => {
      element.removeEventListener('focusin', onIn);
      element.removeEventListener('focusout', onOut);
    };
  }, [actions]);
  useLayoutEffect(() => {
    const element = actions.current;
    const was = last.current;
    if (!element || !was || !element.contains(was) || !hidden(was)) return;
    const active = document.activeElement;
    if (active !== was && active !== document.body && active !== null && !(element.contains(active) && hidden(active))) return;
    const shown = [...element.querySelectorAll<HTMLButtonElement>('button')].filter((button) => !hidden(button));
    const next = shown.find((button) => (was.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0) ?? shown.at(-1);
    next?.focus();
  }, [actions, room]);
}
