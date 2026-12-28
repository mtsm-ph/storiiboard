import { describe, expect, it } from 'vitest';
import { unsplashSearch, UNSPLASH_WORDS_MAX } from './unsplash';

// Find on Unsplash (Kevin, Dec 12): what a person types becomes one path part under /s/photos/, never a query, a
// fragment or a step out of the search; nothing that gives no words gives no address.

const SEARCH = 'https://unsplash.com/s/photos/';

describe('unsplashSearch', () => {
  it.each([
    ['plain words', 'harbor at dawn', `${SEARCH}harbor-at-dawn`],
    ['runs of spaces and spaces at the ends', '  harbor   lights  ', `${SEARCH}harbor-lights`],
    ['tabs and line ends', 'harbor\tlights\nnight', `${SEARCH}harbor-lights-night`],
    ['accents', 'café olé', `${SEARCH}caf%C3%A9-ol%C3%A9`],
    ['an ampersand', 'salt & pepper', `${SEARCH}salt-%26-pepper`],
    ['a question mark', 'what?x=1', `${SEARCH}what%3Fx%3D1`],
    ['a hash', 'pier #9', `${SEARCH}pier-%239`],
    ['slashes', 'a/b//c', `${SEARCH}a-b-c`],
    ['dots between words', 'a..b', `${SEARCH}a..b`],
    ['quotes', `"neon" 'rain'`, `${SEARCH}%22neon%22-'rain'`],
    ['a percent sign', '100% fog', `${SEARCH}100%25-fog`],
    ['an emoji', 'sun \u{1F305}', `${SEARCH}sun-%F0%9F%8C%85`],
    ['a lone surrogate', 'sun\uD83D rise', `${SEARCH}sun-rise`],
    ['a zero byte', 'sun\u0000rise', `${SEARCH}sunrise`],
  ])('takes %s', (_name, words, expected) => {
    expect(unsplashSearch(words)).toBe(expected);
  });

  it.each([
    ['empty', ''],
    ['spaces', '   '],
    ['two dots', '..'],
    ['dots, dashes and slashes', ' . / - .. '],
    ['a lone surrogate alone', '\uDC00'],
  ])('gives no address for %s', (_name, words) => {
    expect(unsplashSearch(words)).toBeNull();
  });

  it('keeps at most 100 characters of 300, counted in code points', () => {
    const address = unsplashSearch('x'.repeat(300));
    expect(address).toBe(`${SEARCH}${'x'.repeat(UNSPLASH_WORDS_MAX)}`);
    const emoji = unsplashSearch('\u{1F305}'.repeat(150));
    expect(emoji).toBe(`${SEARCH}${encodeURIComponent('\u{1F305}'.repeat(UNSPLASH_WORDS_MAX))}`);
  });

  it('is always one path part under /s/photos/, never a query or a fragment', () => {
    for (const words of ['harbor at dawn', 'a/../../b', '?q=1#top', 'x\\y', '%2F..%2F', '\u{1F305}', 'naïve / café ? # &', '..a..', 'x'.repeat(300)]) {
      const address = unsplashSearch(words);
      if (address === null) continue;
      const url = new URL(address);
      expect(url.origin).toBe('https://unsplash.com');
      expect(url.search).toBe('');
      expect(url.hash).toBe('');
      const parts = url.pathname.split('/');
      expect(parts.slice(0, 3)).toEqual(['', 's', 'photos']);
      expect(parts).toHaveLength(4);
      expect(['', '.', '..']).not.toContain(parts[3]);
    }
  });
});
