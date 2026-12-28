import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { setLocale } from '../../core/i18n';
import { DAY_PLAN_FORMATS, DECK_FORMATS, FORMATS, PLAN_FORMATS, SWATCH_FORMATS } from './registry';
import { webPageFileName, webPageFormat } from './webPageFormat';

// The desktop app saves only the extensions src-tauri/src/export.rs lists (EXTENSIONS); a format whose file isn't on the list
// is refused there with "That isn't a name an export can have", which the browser build never shows. Read from the source text.

const source = readFileSync(new URL('../../../src-tauri/src/export.rs', import.meta.url), 'utf8');
const pageExtension = /const PAGE_EXTENSION: &str = "([^"]*)";/.exec(source)?.[1];
const listed = new Set((/const EXTENSIONS: &\[&str\] = &\[([^\]]*)\]/.exec(source)?.[1] ?? '').split(',').map((e) => e.trim().replace(/"/g, '')).filter(Boolean));

afterEach(() => {
  setLocale('en');
});

describe('the extensions the desktop app can save', () => {
  it('include the one of every file format in the registry', () => {
    expect(listed.size).toBeGreaterThan(0);
    // The web page is left out on purpose: Rust takes a page only when asked for one (`page: true`, `plain_page_name`,
    // `is_page_head`), never by its extension, so `.html` is not on EXTENSIONS (the next test).
    for (const format of [...FORMATS, ...DECK_FORMATS, ...SWATCH_FORMATS].filter((f) => f.output === 'file' && f.id !== webPageFormat.id)) {
      const extension = format.name('Bey County', null).split('.').pop()?.toLowerCase() ?? '';
      expect(listed.has(extension), `${format.id}: .${extension}`).toBe(true);
    }
  });

  it('include the plans’ PDF and PNG (6.10)', () => {
    for (const format of [...PLAN_FORMATS, ...DAY_PLAN_FORMATS]) {
      const extension = format.name('Bey County', null).split('.').pop()?.toLowerCase() ?? '';
      expect(listed.has(extension), `${format.id}: .${extension}`).toBe(true);
    }
  });

  it('leave out the web page’s .html, which Rust takes only as a page', () => {
    const records = {
      p: { id: 'p', type: 'project', parentId: null, sortKey: 'a', props: { title: 'Harbor Lights' }, trashedAt: null, trashedBy: null, createdAt: '', updatedAt: '' },
      d1: { id: 'd1', type: 'shoot_day', parentId: 'p', sortKey: 'a', props: { date: '2026-12-14' }, trashedAt: null, trashedBy: null, createdAt: '', updatedAt: '' },
      d2: { id: 'd2', type: 'shoot_day', parentId: 'p', sortKey: 'b', props: { date: '2026-12-15' }, trashedAt: null, trashedBy: null, createdAt: '', updatedAt: '' },
    } as const;
    for (const locale of ['en', 'es'] as const) {
      setLocale(locale);
      for (const name of [webPageFormat.name('Harbor Lights', null), webPageFileName('Harbor Lights', records, null), webPageFileName('Harbor Lights', records, 'd2')]) {
        expect(name.endsWith('.html'), name).toBe(true);
      }
    }
    expect(listed.has('html')).toBe(false);
    expect(pageExtension).toBe('html');
  });

  it('include the call sheet’s and an attachment’s PDF', () => {
    expect(listed.has('pdf')).toBe(true);
  });
});
