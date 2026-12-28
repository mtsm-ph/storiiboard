import { afterEach, describe, expect, it, vi } from 'vitest';
import { setLocale, t } from '../../core/i18n';
import type { SbdRecord } from '../../core/model/record';
import type { ProjectFile } from '../../core/storage/driver';
import type { ExportContext } from './registry';
import { WEB_PAGE_LARGE, webPageFileName, webPageFormat, webPageResult } from './webPageFormat';

// Export as a web page in the registry (brief C): its name for the project and for a day, in both languages; its result's
// words and its warning when large; a Stop writes nothing; a refusal to write passes through. The page itself is made
// by a stand-in run, so only the format's own part is tested here.

const made = vi.hoisted(() => ({ size: 0, warnings: [] as string[], choices: [] as unknown[] }));
vi.mock('./webPage/run', () => ({
  makeWebPage: (run: { choice: unknown }) => {
    made.choices.push(run.choice);
    return Promise.resolve({ bytes: new Uint8Array(made.size), frames: 0, plans: 0, warnings: made.warnings });
  },
}));

const record = (id: string, type: SbdRecord['type'], parentId: string | null, props: SbdRecord['props']): SbdRecord => ({
  id,
  type,
  parentId,
  sortKey: id,
  props,
  trashedAt: null,
  trashedBy: null,
  createdAt: '2026-12-07T10:00:00.000Z',
  updatedAt: '',
});
const RECORDS: Record<string, SbdRecord> = {
  p: record('p', 'project', null, { title: 'Harbor Lights' }),
  d1: record('d1', 'shoot_day', 'p', { date: '2026-12-14' }),
  d2: record('d2', 'shoot_day', 'p', { date: '2026-12-15' }),
};

function context(more: Partial<ExportContext> = {}): ExportContext & { written: string[] } {
  const written: string[] = [];
  return {
    records: RECORDS,
    projectId: 'p',
    title: 'Harbor Lights',
    scope: { kind: 'project' },
    file: {} as ProjectFile,
    target: {
      label: 'Exports',
      write: (name: string) => {
        written.push(name);
        return Promise.resolve();
      },
    },
    progress: () => undefined,
    signal: new AbortController().signal,
    webPage: { sections: new Set(['schedule']), dayId: null, leaveOutContacts: true, leaveOutText: false },
    written,
    ...more,
  };
}

afterEach(() => {
  setLocale('en');
  made.size = 0;
  made.warnings = [];
  made.choices = [];
});

describe('the web page’s format', () => {
  it('names the file for the project and for one day, in English and in Spanish', () => {
    expect(webPageFormat.name('Harbor Lights', null)).toBe('Harbor Lights web page.html');
    expect(webPageFileName('Harbor Lights', RECORDS, null)).toBe('Harbor Lights web page.html');
    expect(webPageFileName('Harbor Lights', RECORDS, 'd2')).toBe('Harbor Lights Day 2 web page.html');
    setLocale('es');
    expect(webPageFileName('Harbor Lights', RECORDS, null)).toBe('página web de Harbor Lights.html');
    expect(webPageFileName('Harbor Lights', RECORDS, 'd2')).toBe('página web de Harbor Lights Día 2.html');
  });

  it('says the page’s size, and warns from 15 MB', () => {
    expect(webPageResult(3 * 1024 * 1024, [])).toEqual({ what: 'the web page, 3.0 MB,' });
    expect(t('export.done', { what: webPageResult(3 * 1024 * 1024, []).what, label: 'Exports' })).toBe('Exported the web page, 3.0 MB, to “Exports”.');
    expect(webPageResult(WEB_PAGE_LARGE - 1, [])).toEqual({ what: 'the web page, 15.0 MB,' });
    expect(webPageResult(WEB_PAGE_LARGE, ['1 has a missing picture: 1A.'])).toEqual({
      what: 'the web page, 15.0 MB,',
      warning: '1 has a missing picture: 1A. At 15.0 MB it’s large for a phone or an email. Leave out the storyboard or the plans, or pick one day, to make it smaller.',
    });
    setLocale('es');
    expect(t('export.done', { what: webPageResult(3 * 1024 * 1024, []).what, label: 'Exports' })).toBe('Exportación lista en “Exports”: la página web, 3.0 MB.');
  });

  it('writes the page under its name, with the window’s choice, and says what it wrote', async () => {
    made.size = 2048;
    const given = context({ webPage: { sections: new Set(['plans']), dayId: 'd1', leaveOutContacts: false, leaveOutText: true } });
    const result = await webPageFormat.run(given);
    expect(given.written).toEqual(['Harbor Lights Day 1 web page.html']);
    expect(made.choices).toEqual([given.webPage]);
    expect(result).toEqual({ what: 'the web page, 2 KB,' });
  });

  it('writes nothing after a Stop', async () => {
    made.size = 2048;
    const controller = new AbortController();
    const given = context({ signal: controller.signal, progress: () => undefined });
    controller.abort();
    await expect(webPageFormat.run(given)).rejects.toThrow();
    expect(given.written).toEqual([]);
  });

  it('passes a refusal to write through', async () => {
    made.size = 10;
    const refused = new Error('That isn’t a name an export can have.');
    const given = context({ target: { label: 'Exports', write: () => Promise.reject(refused) } });
    await expect(webPageFormat.run(given)).rejects.toBe(refused);
  });
});
