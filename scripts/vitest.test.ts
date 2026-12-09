import { describe, expect, it } from 'vitest';
import { upperDrive } from './vitest.mjs';

// The Vitest wrapper (Dec 8): a lower-case drive made the worker load Vitest's runner twice, under c: and C:.
describe('the drive letter the Vitest wrapper starts from', () => {
  it('upper-cases a lower-case drive, with either slash', () => {
    expect(upperDrive('c:\\Users\\robin\\storiiboard')).toBe('C:\\Users\\robin\\storiiboard');
    expect(upperDrive('c:/Users/robin/storiiboard/node_modules/vitest/vitest.mjs')).toBe(
      'C:/Users/robin/storiiboard/node_modules/vitest/vitest.mjs',
    );
    expect(upperDrive('d:')).toBe('D:');
  });

  it('leaves an upper-case drive and the rest of the path as they are', () => {
    expect(upperDrive('C:\\Users\\robin\\storiiboard')).toBe('C:\\Users\\robin\\storiiboard');
    expect(upperDrive('C:/users/robin/c:/x')).toBe('C:/users/robin/c:/x');
  });

  it('leaves a path with no drive as it is', () => {
    expect(upperDrive('/home/robin/storiiboard')).toBe('/home/robin/storiiboard');
    expect(upperDrive('scripts/vitest.mjs')).toBe('scripts/vitest.mjs');
    expect(upperDrive('\\\\server\\share\\c:\\x')).toBe('\\\\server\\share\\c:\\x');
    expect(upperDrive('ab:/x')).toBe('ab:/x');
    expect(upperDrive('')).toBe('');
  });
});
