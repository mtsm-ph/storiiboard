// "Find on Unsplash" (Kevin, Dec 12): the board's bar opens unsplash.com's search in the person's browser with the words
// they typed, and nothing else. Storiiboard makes no request of its own: the address is handed to the browser, so no host,
// service or policy changes.

const SEARCH = 'https://unsplash.com/s/photos/';
/** The words are cut at this many characters (code points). */
export const UNSPLASH_WORDS_MAX = 100;

/**
 * The search address for what a person typed, or null when it gives none: lone surrogates and control characters out,
 * spaces and slashes (runs of them) to one `-`, none at the ends, at most 100 code points; null when nothing but dots,
 * dashes or spaces is left (`..` would climb out of the search). Always one path part under /s/photos/: encoded, so a
 * `?`, `#` or `%` is a character searched for, never a query or a fragment.
 */
export function unsplashSearch(words: string): string | null {
  const points = Array.from(words.replace(/[\s/]+/g, '-'))
    // A lone surrogate is one code point of its own here, half of a pair that isn't there.
    .filter((point) => !(point.length === 1 && point.charCodeAt(0) >= 0xd800 && point.charCodeAt(0) <= 0xdfff))
    .join('')
    .replace(/\p{Cc}/gu, '')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '');
  const kept = Array.from(points).slice(0, UNSPLASH_WORDS_MAX).join('').replace(/-+$/, '');
  if (/^[.\-\s]*$/.test(kept)) return null;
  return `${SEARCH}${encodeURIComponent(kept)}`;
}
