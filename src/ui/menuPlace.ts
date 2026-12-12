// Where a menu's panel sits (src/ui/Menu.tsx), worked out in window coordinates from its button and the panel's own
// size, so every panel stays inside the window: under its button while it fits there, above it when it doesn't and the
// space above is larger, with a height cap from the space it has (scrolling past it), and moved sideways no further than
// the window's edges allow, for both alignments.

/** Room kept between a panel and the window's edge or the status bar. */
export const PANEL_GAP = 8;

export interface PanelPlaceInput {
  /** The button's box, as getBoundingClientRect gives it. */
  button: { top: number; bottom: number; left: number; right: number; width: number };
  /** The panel's own size, uncapped: its whole content's height. */
  panel: { width: number; height: number };
  align: 'left' | 'right';
  viewport: { width: number; height: number };
  /** The status bar's height: a panel never covers it, as it would its controls. */
  statusBar: number;
  /** The panel takes its button's width (the project switcher). */
  matchButton: boolean;
}

export interface PanelPlace {
  top?: number;
  bottom?: number;
  left: number;
  width?: number;
  maxHeight: number;
}

export function placePanel({ button, panel, align, viewport, statusBar, matchButton }: PanelPlaceInput): PanelPlace {
  const width = matchButton ? button.width : panel.width;
  const below = viewport.height - button.bottom - statusBar - PANEL_GAP;
  const above = button.top - PANEL_GAP;
  // Upward only when the panel can't fit below and has more room above: a short list stays where menus open.
  const upward = panel.height > below && above > below;
  const wanted = align === 'right' ? button.right - width : button.left;
  // The right edge first, then the left, so a panel wider than the window starts at its left edge.
  const left = Math.max(0, Math.min(wanted, viewport.width - width));
  const sizes = matchButton ? { width } : {};
  return upward
    ? { bottom: viewport.height - button.top, left, maxHeight: Math.max(0, above), ...sizes }
    : { top: button.bottom, left, maxHeight: Math.max(0, below), ...sizes };
}

/** How long the rest of a gesture is swallowed after its pointer comes up: the click and Windows' contextmenu follow at once. */
export const GESTURE_TAIL_MS = 300;
/** Only if the pointer never comes up (a press held, a lost pointerup): long, so a slow press still does nothing. */
export const GESTURE_SAFETY_MS = 10_000;

/** Keys that alone are no new action: held through a press (Shift, a modifier) they don't end the gesture. */
const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'OS', 'CapsLock', 'Fn']);

/**
 * After a press on an open menu's layer has closed it, the rest of that gesture does nothing either: the layer is gone
 * by the time the press ends, so the click (and a right button's contextmenu, at the press on a Mac and after it on
 * Windows), or a dblclick, would land on what was beneath it. All of them are swallowed, however many, until the
 * gesture is over: the next press, a real key (not a modifier alone, not a key's repeat), a moment after the pointer is
 * up, or a long safety time if it never comes up.
 */
export function swallowRestOfGesture(pointerId: number): void {
  let timer = 0;
  const swallow = (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
  };
  const onUp = (event: PointerEvent) => {
    if (event.pointerId !== pointerId) return;
    window.clearTimeout(timer);
    timer = window.setTimeout(done, GESTURE_TAIL_MS);
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.repeat || MODIFIER_KEYS.has(event.key)) return;
    done();
  };
  const listeners: [string, EventListener][] = [
    ['click', swallow],
    ['contextmenu', swallow],
    ['dblclick', swallow],
    ['pointerup', onUp as EventListener],
    // A cancelled pointer is a gesture over too, as a release is.
    ['pointercancel', onUp as EventListener],
    ['pointerdown', done],
    ['keydown', onKey as EventListener],
  ];
  function done() {
    window.clearTimeout(timer);
    for (const [type, listener] of listeners) window.removeEventListener(type, listener, true);
  }
  // Added while this gesture's pointerdown is already past the window, so its own capture never sees them.
  for (const [type, listener] of listeners) window.addEventListener(type, listener, true);
  timer = window.setTimeout(done, GESTURE_SAFETY_MS);
}
