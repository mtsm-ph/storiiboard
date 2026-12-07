import { describe, expect, it } from 'vitest';
import { coordinatesLabel } from '../net/places';
import { formatCoordinates, parseCoordinates } from './coordinates';

// Coordinates typed or pasted (6.5.5): every form Google Maps and people write, the bounds, the refusals with their
// reason, and the round trip through the form shown.

const place = (text: string) => {
  const read = parseCoordinates(text);
  if (!read.ok) throw new Error(`refused ${text}: ${read.reason}`);
  return { latitude: read.latitude, longitude: read.longitude };
};
const close = (text: string, latitude: number, longitude: number) => {
  const read = place(text);
  expect(read.latitude, text).toBeCloseTo(latitude, 4);
  expect(read.longitude, text).toBeCloseTo(longitude, 4);
};
const refusal = (text: string) => {
  const read = parseCoordinates(text);
  return read.ok ? null : read.reason;
};

describe('coordinates as text (6.5.5)', () => {
  it('reads decimal degrees as Google Maps copies them, with or without the space, or a space for the comma', () => {
    expect(place('41.8826, -87.6226')).toEqual({ latitude: 41.8826, longitude: -87.6226 });
    expect(place('41.8826,-87.6226')).toEqual({ latitude: 41.8826, longitude: -87.6226 });
    expect(place('41.8826 -87.6226')).toEqual({ latitude: 41.8826, longitude: -87.6226 });
    expect(place('  41.8826 ,  -87.6226  ')).toEqual({ latitude: 41.8826, longitude: -87.6226 });
    expect(place('-13.51677,-71.97878')).toEqual({ latitude: -13.51677, longitude: -71.97878 });
    expect(place('41.8826,87.6226')).toEqual({ latitude: 41.8826, longitude: 87.6226 });
    expect(place('+41.8826, +87.6226')).toEqual({ latitude: 41.8826, longitude: 87.6226 });
    // Every decimal pasted is kept.
    expect(place('41.882612345, -87.622634567')).toEqual({ latitude: 41.882612345, longitude: -87.622634567 });
    // The true minus sign some sites write.
    expect(place('41.8826, −87.6226')).toEqual({ latitude: 41.8826, longitude: -87.6226 });
  });

  it('reads the hemisphere’s letter after or before, and puts latitude and longitude where the letters say', () => {
    expect(place('41.8826° N, 87.6226° W')).toEqual({ latitude: 41.8826, longitude: -87.6226 });
    expect(place('41.8826°N 87.6226°W')).toEqual({ latitude: 41.8826, longitude: -87.6226 });
    expect(place('N 41.8826 W 87.6226')).toEqual({ latitude: 41.8826, longitude: -87.6226 });
    expect(place('N41.8826, W87.6226')).toEqual({ latitude: 41.8826, longitude: -87.6226 });
    expect(place('33.8688 S, 151.2093 E')).toEqual({ latitude: -33.8688, longitude: 151.2093 });
    expect(place('s 33.8688 e 151.2093')).toEqual({ latitude: -33.8688, longitude: 151.2093 });
    // Longitude first, said by its letter.
    expect(place('87.6226 W, 41.8826 N')).toEqual({ latitude: 41.8826, longitude: -87.6226 });
  });

  it('reads O as west, as the Spanish help says, and the ring-above sign ˚ for degrees', () => {
    expect(place('41.8826 N, 87.6226 O')).toEqual({ latitude: 41.8826, longitude: -87.6226 });
    expect(place('N 41.8826 O 87.6226')).toEqual({ latitude: 41.8826, longitude: -87.6226 });
    expect(place('41.8826 n, 87.6226 o')).toEqual({ latitude: 41.8826, longitude: -87.6226 });
    expect(place('87.6226 O, 41.8826 N')).toEqual({ latitude: 41.8826, longitude: -87.6226 });
    close(`41°52'57.4"N 87°37'21.4"O`, 41.88261, -87.62261);
    expect(place('41.8826˚ N, 87.6226˚ W')).toEqual({ latitude: 41.8826, longitude: -87.6226 });
    close(`41˚52'57.4"N 87˚37'21.4"W`, 41.88261, -87.62261);
    // O is a longitude's letter: with W or E it makes two longitudes.
    expect(refusal('41 O, 87 W')).toBe('unreadable');
    expect(refusal('41 O, 87 E')).toBe('unreadable');
  });

  it('reads degrees, minutes and seconds as Google Maps shows them', () => {
    close(`41°52'57.4"N 87°37'21.4"W`, 41 + 52 / 60 + 57.4 / 3600, -(87 + 37 / 60 + 21.4 / 3600));
    // With the typographic prime and double prime, and a space between the parts.
    close('41° 52′ 57.4″ N, 87° 37′ 21.4″ W', 41.88261, -87.62261);
    // Degrees and minutes only.
    close(`41°52'N 87°37'W`, 41 + 52 / 60, -(87 + 37 / 60));
    close(`N 41°52'57.4" W 87°37'21.4"`, 41.88261, -87.62261);
    close(`33°52'07.7"S 151°12'33.5"E`, -(33 + 52 / 60 + 7.7 / 3600), 151 + 12 / 60 + 33.5 / 3600);
  });

  it('keeps latitude within −90 to 90 and longitude within −180 to 180, the ends included', () => {
    expect(place('90, 180')).toEqual({ latitude: 90, longitude: 180 });
    expect(place('-90, -180')).toEqual({ latitude: -90, longitude: -180 });
    expect(place('0, 0')).toEqual({ latitude: 0, longitude: 0 });
    expect(refusal('90.0001, 0')).toBe('latitude');
    expect(refusal('-91, 0')).toBe('latitude');
    expect(refusal('95° N, 10° E')).toBe('latitude');
    expect(refusal('0, 180.5')).toBe('longitude');
    expect(refusal('0, -181')).toBe('longitude');
  });

  it('refuses what it can’t read, saying why: empty, a decimal comma, letters or parts that disagree', () => {
    expect(refusal('')).toBe('empty');
    expect(refusal('   ')).toBe('empty');
    expect(refusal('41,8826, -87,6226')).toBe('decimalComma');
    expect(refusal('41,8826 -87,6226')).toBe('decimalComma');
    expect(refusal('41,8826')).toBe('decimalComma');
    expect(refusal('Millennium Park')).toBe('unreadable');
    expect(refusal('41.8826')).toBe('unreadable');
    expect(refusal('41.8826, -87.6226, 12')).toBe('unreadable');
    // Two latitudes, two longitudes, a letter that disagrees with itself or with a sign.
    expect(refusal('41 N, 87 S')).toBe('unreadable');
    expect(refusal('41 E, 87 W')).toBe('unreadable');
    expect(refusal('N 41 S, 87 W')).toBe('unreadable');
    expect(refusal('-41 N, 87 W')).toBe('unreadable');
    // Minutes or seconds of 60 or more, and minutes on decimal degrees.
    expect(refusal(`41°60'N 87°37'W`)).toBe('unreadable');
    expect(refusal(`41°52'60"N 87°37'W`)).toBe('unreadable');
    expect(refusal(`41.5°52'N 87°37'W`)).toBe('unreadable');
  });

  it('writes a place back as “41.88261, -87.62263”, five places', () => {
    expect(formatCoordinates({ latitude: 41.882612, longitude: -87.622634 })).toBe('41.88261, -87.62263');
    expect(formatCoordinates({ latitude: -0.00001, longitude: 0.00004 })).toBe('-0.00001, 0.00004');
    expect(formatCoordinates({ latitude: 90, longitude: -180 })).toBe('90.00000, -180.00000');
  });

  it('shows five places, as the Locations tile does, and never “-0.00000” (6.25)', () => {
    expect(formatCoordinates({ latitude: -13.516772, longitude: -71.978781 })).toBe('-13.51677, -71.97878');
    // Under half of the fifth place rounds to nothing: no sign is left on it.
    expect(formatCoordinates({ latitude: -0.000001, longitude: 0.000004 })).toBe('0.00000, 0.00000');
    expect(formatCoordinates({ latitude: -0, longitude: -0.000004 })).toBe('0.00000, 0.00000');
    // One formatter: the map's and the address search's label is the same text.
    expect(coordinatesLabel({ latitude: -13.516772, longitude: -71.978781 })).toBe(formatCoordinates({ latitude: -13.516772, longitude: -71.978781 }));
    expect(coordinatesLabel({ latitude: -0.000001, longitude: 40.7128 })).toBe('0.00000, 40.71280');
  });

  it('round-trips: what it writes reads back as the same place, to the places shown', () => {
    for (const p of [
      { latitude: 41.8826, longitude: -87.6226 },
      { latitude: -33.86882, longitude: 151.20929 },
      { latitude: 0, longitude: 0 },
      { latitude: 89.99994, longitude: -179.99996 },
      { latitude: -13.516772, longitude: -71.978781 },
    ]) {
      const back = place(formatCoordinates(p));
      expect(Math.abs(back.latitude - p.latitude)).toBeLessThanOrEqual(0.00005);
      expect(Math.abs(back.longitude - p.longitude)).toBeLessThanOrEqual(0.00005);
      expect(formatCoordinates(back)).toBe(formatCoordinates(p));
    }
  });
});
