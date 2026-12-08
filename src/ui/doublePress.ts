// The second press of a double click (polish D.2 round 3 and 4): a double click on what opens a question can land its
// second press on a choice that has just appeared under the pointer. That press is swallowed, and only while the window
// is new, so a deliberate click later (even a fast double click on purpose) always answers.

/** How long after a window opens a second press is taken for the tail of the double click that opened it. */
export const SWALLOW_MS = 500;

/** The parts of a mouse event the rule reads: a click's or a mousedown's press count, and when it happened. */
export interface PressEvent {
  /** 1 for a single press, 2 for the second of a double; 0 for a click from the keyboard. */
  detail: number;
  /** When the event happened, on the clock `performance.now()` reads (the page's time origin). */
  timeStamp: number;
}

/**
 * Whether a press on a window's choice is the tail of the double click that opened it: a second (or later) press within
 * SWALLOW_MS of `openedAt` (a `performance.now()` reading taken as the window opened). A keyboard click (detail 0) and a
 * single press never are.
 */
export function swallowedPress(event: PressEvent, openedAt: number): boolean {
  return event.detail > 1 && event.timeStamp - openedAt < swallowWindow();
}

/**
 * The window, in ms: SWALLOW_MS, always, in the installed app. An end-to-end test holds the clock instead (a loaded runner
 * can take longer than 500 ms between a question opening and the press it sends), by setting `__sbSwallowMs` on the page:
 * read only in a dev build, as the memory build's other test hooks are (`__sbdDevPhotoExif`, src/app/photoExif.ts).
 * import.meta.env.DEV is false in a production build, so the bundler drops the read and the name with it.
 */
function swallowWindow(): number {
  if (import.meta.env.DEV) {
    const held = (globalThis as unknown as { __sbSwallowMs?: unknown }).__sbSwallowMs;
    if (typeof held === 'number' && Number.isFinite(held)) return held;
  }
  return SWALLOW_MS;
}

/** What had focus when a swallowed press began, to hand it back at that press's click. */
let held: HTMLElement | null = null;

/**
 * A choice's mousedown: a swallowed press keeps focus where it is (the engine's own move is stopped), and what has focus
 * is remembered for its click.
 */
export function swallowDown(event: PressEvent & { preventDefault: () => void }, openedAt: number): void {
  if (!swallowedPress(event, openedAt)) return;
  event.preventDefault();
  held = document.activeElement instanceof HTMLElement ? document.activeElement : null;
}

/**
 * A choice's click: true when it's a swallowed press, which then does nothing. The app's click focus
 * (src/ui/clickFocus.ts) has already put focus on the button, in the capture phase before this handler, since it reads
 * the pointerdown, which can't tell a second press (its detail is 0); focus goes back to what had it at the press, so a
 * reflex Enter answers what had focus (Cancel), never the choice the press landed on.
 */
export function swallowClick(event: PressEvent, openedAt: number): boolean {
  if (!swallowedPress(event, openedAt)) return false;
  if (held?.isConnected && document.activeElement !== held) held.focus({ preventScroll: true });
  held = null;
  return true;
}
