import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { setLocale } from '../../../core/i18n';
import { WEB_SECTIONS, webPageRecords } from '../../../core/model/webPage';
import { webPageText } from './page';
import { harborLights, IDS } from './webPageFixture';

// Rust's check of a web page (src-tauri/src/export.rs, `is_own_page`) held to the page itself: the
// constants Rust compares the head with, read from export.rs as text, are the page's own first bytes up to the icon's
// data, so a change on one side alone fails here; and no element the page's writer makes (markup.ts's TAGS, its links,
// pictures and line breaks, the head's title and style) starts with a name Rust refuses after the icon.

const rust = readFileSync(new URL('../../../../src-tauri/src/export.rs', import.meta.url), 'utf8');
const markup = readFileSync(new URL('./markup.ts', import.meta.url), 'utf8');

/** A Rust byte string constant's value, its escapes read. */
function rustBytes(name: string): string {
  const found = new RegExp(`const ${name}: &\\[u8\\] =\\s*b"((?:[^"\\\\]|\\\\.)*)";`).exec(rust);
  if (!found) throw new Error(`No ${name} in export.rs`);
  return (found[1] ?? '').replace(/\\(.)/g, (_, c: string) => (c === 'n' ? '\n' : c));
}

describe('Rust’s check of a page, in step with the page', () => {
  it('compares the page’s own head, up to the icon’s data, byte for byte', async () => {
    setLocale('en');
    const choice = { sections: new Set(WEB_SECTIONS), dayId: null, leaveOutContacts: true, leaveOutText: false };
    const html = await webPageText({
      records: webPageRecords(harborLights(), IDS.project, choice),
      projectId: IDS.project,
      choice,
      projectName: 'Harbor Lights',
      app: 'google',
      units: 'metric',
      zones: new Map(),
      forecasts: new Map(),
      issues: new Map(),
      maps: new Map(),
      logo: null,
      fonts: { sans: new Uint8Array([1]), mono: new Uint8Array([2]) },
      licences: { interTight: 'x', jetBrainsMono: 'y' },
      icon: new Uint8Array(readFileSync(new URL('../../../../src-tauri/icons/32x32.png', import.meta.url))),
      now: new Date('2026-12-12T15:30:00Z'),
    });
    const hash = /style-src 'sha256-([A-Za-z0-9+/]{43}=)'/.exec(html)?.[1] ?? '';
    expect(hash).toHaveLength(44);
    const expected = rustBytes('PAGE_START') + 'en' + rustBytes('PAGE_BEFORE_POLICY') + rustBytes('PAGE_POLICY_BEFORE') + hash + rustBytes('PAGE_POLICY_AFTER') + rustBytes('PAGE_AFTER_POLICY');
    expect(expected.endsWith('href="data:image/png;base64,')).toBe(true);
    expect(html.slice(0, expected.length)).toBe(expected);
  });

  it('refuses no element the page’s writer makes', () => {
    const list = /const PAGE_REFUSED_ELEMENTS: \[&\[u8\]; 9\] = \[([^\]]*)\]/.exec(rust)?.[1] ?? '';
    const refused = [...list.matchAll(/b"([a-z]+)"/g)].map((m) => m[1] ?? '');
    expect(refused).toEqual(['meta', 'link', 'script', 'base', 'iframe', 'frame', 'object', 'embed', 'form']);
    const tags = /const TAGS: ReadonlySet<string> = new Set\(\[([^\]]*)\]\)/.exec(markup)?.[1] ?? '';
    const made = [...[...tags.matchAll(/'([a-z0-9]+)'/g)].map((m) => m[1] ?? ''), 'a', 'img', 'br', 'title', 'style'];
    expect(made).toContain('footer');
    expect(made.length).toBeGreaterThan(30);
    for (const name of made) for (const no of refused) expect(name.startsWith(no), `${name} starts as ${no}`).toBe(false);
  });
});
