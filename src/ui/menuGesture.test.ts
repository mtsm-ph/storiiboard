import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GESTURE_SAFETY_MS, GESTURE_TAIL_MS, swallowRestOfGesture } from './menuPlace';

// The rest of a gesture whose press closed a menu does nothing (round 4 of the tile accent): it lasts the whole gesture,
// and each way it ends takes every listener away. The unit tests run without a DOM, so a window of our own stands in:
// an EventTarget that counts its capture listeners, with the fake timers.

class CountingWindow extends EventTarget {
  listeners = new Set<string>();
  setTimeout = (fn: () => void, ms: number) => globalThis.setTimeout(fn, ms) as unknown as number;
  clearTimeout = (id: number) => {
    globalThis.clearTimeout(id);
  };
  override addEventListener(type: string, listener: EventListener, options?: boolean | AddEventListenerOptions): void {
    this.listeners.add(type);
    super.addEventListener(type, listener, options);
  }
  override removeEventListener(type: string, listener: EventListener, options?: boolean | EventListenerOptions): void {
    this.listeners.delete(type);
    // Node's EventTarget removes a capture listener only when given the options object, where a browser takes `true`.
    super.removeEventListener(type, listener, typeof options === 'boolean' ? { capture: options } : options);
  }
}

let win: CountingWindow;

beforeEach(() => {
  vi.useFakeTimers();
  win = new CountingWindow();
  vi.stubGlobal('window', win);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const ID = 7;
const fire = (type: string, props: Record<string, unknown> = {}) => {
  const event = Object.assign(new Event(type, { cancelable: true }), props);
  win.dispatchEvent(event);
  return event;
};
const active = () => win.listeners.size > 0;

describe('swallowing the rest of a gesture', () => {
  it('swallows every click, context menu and dblclick of the gesture, not just the first', () => {
    swallowRestOfGesture(ID);
    expect(active()).toBe(true);
    expect(fire('click').defaultPrevented).toBe(true);
    expect(fire('contextmenu').defaultPrevented).toBe(true);
    expect(fire('click').defaultPrevented).toBe(true);
    expect(fire('dblclick').defaultPrevented).toBe(true);
    expect(active()).toBe(true);
  });

  it('ends a moment after its own pointer comes up, and removes its listeners', () => {
    swallowRestOfGesture(ID);
    fire('pointerup', { pointerId: ID + 1 });
    vi.advanceTimersByTime(GESTURE_TAIL_MS);
    expect(active()).toBe(true);
    fire('pointerup', { pointerId: ID });
    vi.advanceTimersByTime(GESTURE_TAIL_MS - 1);
    expect(fire('click').defaultPrevented).toBe(true);
    vi.advanceTimersByTime(1);
    expect(active()).toBe(false);
    expect(fire('click').defaultPrevented).toBe(false);
  });

  it('ends at the next press', () => {
    swallowRestOfGesture(ID);
    fire('pointerdown', { pointerId: ID });
    expect(active()).toBe(false);
  });

  it('ends at a real key, not at a modifier alone or a key’s repeat', () => {
    swallowRestOfGesture(ID);
    fire('keydown', { key: 'Shift' });
    fire('keydown', { key: 'Control' });
    fire('keydown', { key: 'Shift', repeat: true });
    fire('keydown', { key: 'a', repeat: true });
    expect(active()).toBe(true);
    fire('keydown', { key: 'a' });
    expect(active()).toBe(false);
  });

  it('lasts through a long press, ending by the safety time only when the pointer never comes up', () => {
    swallowRestOfGesture(ID);
    vi.advanceTimersByTime(3100);
    expect(active()).toBe(true);
    vi.advanceTimersByTime(GESTURE_SAFETY_MS - 3100 - 1);
    expect(active()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(active()).toBe(false);
  });

  it('a held press that then comes up ends by the release, not the safety time', () => {
    swallowRestOfGesture(ID);
    vi.advanceTimersByTime(GESTURE_SAFETY_MS - 100);
    fire('pointerup', { pointerId: ID });
    vi.advanceTimersByTime(100);
    // The safety time has passed, but the release's moment hasn't.
    expect(active()).toBe(true);
    vi.advanceTimersByTime(GESTURE_TAIL_MS);
    expect(active()).toBe(false);
  });
});
