import { afterEach, describe, expect, it } from 'vitest';
import { setLocale } from '../../core/i18n';
import { momentWords, partsText } from './momentWords';

// The sheet's "fetched at" and "up to date until" lines: a fetch today says only the time, one from another day says
// the day too, and neither reads "at Mon" or "a las lun" (Kevin's list, Dec 19).

const zone = 'America/New_York';
const now = new Date('2026-11-17T20:00:00Z');
const today = '2026-11-17T19:05:00Z';
const yesterday = '2026-11-16T19:05:00Z';

const fetched = (iso: string) => partsText(momentWords('callSheet.weatherFetched', 'callSheet.weatherFetchedOn', iso, zone, now));
const upTo = (iso: string) => partsText(momentWords('callSheet.weatherUpToDate', 'callSheet.weatherUpToDateOn', iso, zone, now));

afterEach(() => {
  setLocale('en');
});

describe('momentWords', () => {
  it('in English, says the time alone today and the day with it otherwise', () => {
    setLocale('en');
    expect(fetched(today)).toBe('Forecast fetched 14:05 · Data from MET Norway');
    expect(fetched(yesterday)).toBe('Forecast fetched on Mon, Nov 16 at 14:05 · Data from MET Norway');
    expect(upTo(today)).toBe('Up to date until 14:05');
    expect(upTo(yesterday)).toBe('Up to date until Mon, Nov 16 at 14:05');
    for (const text of [fetched(yesterday), upTo(yesterday)]) expect(text).not.toContain('at Mon');
  });

  it('in Spanish, never puts a day after "a las"', () => {
    setLocale('es');
    expect(fetched(today)).toBe('Pronóstico obtenido a las 14:05 · Datos de MET Norway');
    expect(fetched(yesterday)).toMatch(/^Pronóstico obtenido el lun, 16 nov\.? a las 14:05 · Datos de MET Norway$/);
    expect(upTo(today)).toBe('Al día hasta las 14:05');
    expect(upTo(yesterday)).toMatch(/^Al día hasta el lun, 16 nov\.? a las 14:05$/);
    for (const text of [fetched(yesterday), upTo(yesterday)]) expect(text).not.toContain('a las lun');
  });

  it('marks the date and the time as mono, the words around them not', () => {
    setLocale('en');
    const parts = momentWords('callSheet.weatherFetched', 'callSheet.weatherFetchedOn', yesterday, zone, now);
    expect(parts.filter((p) => p.mono).map((p) => p.text)).toEqual(['Mon, Nov 16', '14:05']);
    expect(momentWords('callSheet.weatherFetched', 'callSheet.weatherFetchedOn', today, zone, now).filter((p) => p.mono).map((p) => p.text)).toEqual(['14:05']);
  });
});
