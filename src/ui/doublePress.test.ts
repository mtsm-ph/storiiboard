import { describe, expect, it } from 'vitest';
import { SWALLOW_MS, swallowedPress } from './doublePress';

// The tail of a double click on a window's choice (D.2 round 4): swallowed only while the window is new.

describe('a second press on a window’s choice', () => {
  const openedAt = 10_000;

  it('is swallowed within 500 ms of the window opening', () => {
    expect(SWALLOW_MS).toBe(500);
    expect(swallowedPress({ detail: 2, timeStamp: openedAt + 1 }, openedAt)).toBe(true);
    expect(swallowedPress({ detail: 2, timeStamp: openedAt + 499 }, openedAt)).toBe(true);
    expect(swallowedPress({ detail: 3, timeStamp: openedAt + 120 }, openedAt)).toBe(true);
  });

  it('answers from 500 ms on: a deliberate double click later always counts', () => {
    expect(swallowedPress({ detail: 2, timeStamp: openedAt + 500 }, openedAt)).toBe(false);
    expect(swallowedPress({ detail: 2, timeStamp: openedAt + 5_000 }, openedAt)).toBe(false);
  });

  it('never swallows a single press or a click from the keyboard, however soon', () => {
    expect(swallowedPress({ detail: 1, timeStamp: openedAt + 1 }, openedAt)).toBe(false);
    expect(swallowedPress({ detail: 0, timeStamp: openedAt + 1 }, openedAt)).toBe(false);
  });
});
