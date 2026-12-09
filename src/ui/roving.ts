import type { KeyboardEvent } from 'react';

/** Arrow, Home and End keys inside a tab list or radio group, wrapping at the ends. */
export function rovingIndex(key: string, current: number, count: number): number | null {
  switch (key) {
    case 'ArrowRight':
    case 'ArrowDown':
      return (current + 1) % count;
    case 'ArrowLeft':
    case 'ArrowUp':
      return (current - 1 + count) % count;
    case 'Home':
      return 0;
    case 'End':
      return count - 1;
    default:
      return null;
  }
}

/**
 * Where an arrow goes in a choice above a grid of swatches (a tile's colours: Automatic, then rows of `columns`): the
 * choice above is 0, the swatches 1 on. Left and Right one choice, wrapping as a row of choices does; Up and Down a row,
 * from the first row up to the choice above and from it down to the first swatch, staying put at the top and the bottom.
 * Home and End as anywhere.
 */
export function swatchGridIndex(key: string, at: number, count: number, columns: number): number | null {
  const row = Math.floor((at - 1) / columns);
  const lastRow = Math.floor((count - 2) / columns);
  if (key === 'ArrowDown') {
    if (at === 0) return Math.min(1, count - 1);
    return row < lastRow ? Math.min(at + columns, count - 1) : at;
  }
  if (key === 'ArrowUp') {
    if (at === 0) return 0;
    return row === 0 ? 0 : at - columns;
  }
  return rovingIndex(key, at, count);
}

/**
 * Moves focus and selection together, the way native radio buttons behave, so one Tab stop covers the group.
 * Returns the new index, or null when the key isn't a navigation key.
 */
export function roveFocus(
  event: KeyboardEvent<HTMLElement>,
  current: number,
  count: number,
  itemSelector: string,
): number | null {
  const next = rovingIndex(event.key, current, count);
  if (next === null) return null;
  event.preventDefault();
  const group = event.currentTarget.parentElement;
  group?.querySelectorAll<HTMLElement>(itemSelector)[next]?.focus();
  return next;
}
