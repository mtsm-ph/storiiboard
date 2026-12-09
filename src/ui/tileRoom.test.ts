import { describe, expect, it } from 'vitest';
import { ALL_BUTTONS_FROM, tileRoom, TWO_BUTTONS_FROM } from './tileRoom';

describe('a tile’s title bar buttons by its outer width', () => {
  it('are all three from 162 px, maximize and close from 138 px, close alone below', () => {
    expect(ALL_BUTTONS_FROM).toBe(162);
    expect(TWO_BUTTONS_FROM).toBe(138);
    expect(tileRoom(400)).toBe('all');
    expect(tileRoom(162)).toBe('all');
    expect(tileRoom(161)).toBe('two');
    expect(tileRoom(138)).toBe('two');
    expect(tileRoom(137)).toBe('one');
    expect(tileRoom(80)).toBe('one');
  });

  it('count a fractional layout a hair under the width as the width', () => {
    expect(tileRoom(161.995)).toBe('all');
    expect(tileRoom(161.9)).toBe('two');
    expect(tileRoom(137.995)).toBe('two');
  });

  it('show everything for a tile not laid out yet', () => {
    expect(tileRoom(0)).toBe('all');
    expect(tileRoom(Number.NaN)).toBe('all');
  });
});
