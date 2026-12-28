import { t } from '../../core/i18n';
import { sizeLabel } from '../../core/model/attachment';
import type { SbdRecord } from '../../core/model/record';
import { projectShootDays } from '../../core/model/shootDay';
import { scriptSensitiveFor } from '../../core/model/sharing';
import { WEB_SECTIONS, type WebPageChoice } from '../../core/model/webPage';
import { exportName } from './names';
import type { ExportFormat } from './registry';

// Export as a web page in the registry (brief C): one self-contained .html file. The page is made by the run
// (webPage/run.ts), loaded only when a page is exported, so nothing heavy comes with the app as it starts; the window's
// choices (WebPageOptions.tsx) come in as `webPage`. Rust takes the file only as a page (`page: true` in
// exportFiles.ts), never by its extension.

type Records = Readonly<Record<string, SbdRecord>>;

/** From this size the result warns that the page is large for a phone or an email. */
export const WEB_PAGE_LARGE = 15 * 1024 * 1024;

/**
 * The page's file name: "Harbor Lights web page.html"; for one day "Harbor Lights Day 2 web page.html", as the plan
 * packet of a day is named. The window and the run name it by this one function.
 */
export function webPageFileName(title: string, records: Records, dayId: string | null): string {
  if (dayId === null) return exportName(title, null, t('webPage.fileWord'), 'html');
  const projectId = Object.hasOwn(records, dayId) ? (records[dayId]?.parentId ?? '') : '';
  const day = projectShootDays(records, projectId).find((d) => d.record.id === dayId);
  return exportName(day ? `${title} ${t('shootDay.label', { number: day.number })}` : title, null, t('webPage.fileWord'), 'html');
}

/** What the run is given when no window chose: every section and day, no contacts, the text by the script's rule. */
function standingChoice(records: Records, projectId: string): WebPageChoice {
  return { sections: new Set(WEB_SECTIONS), dayId: null, leaveOutContacts: true, leaveOutText: scriptSensitiveFor(records, projectId, []) };
}

/** The result's words: the page and its size, its own warnings, then one when it is large. */
export function webPageResult(bytes: number, warnings: readonly string[]): { what: string; warning?: string } {
  const size = sizeLabel(bytes);
  const all = [...warnings, ...(bytes >= WEB_PAGE_LARGE ? [t('webPage.large', { size })] : [])];
  const what = t('webPage.what', { size });
  return all.length === 0 ? { what } : { what, warning: all.join(' ') };
}

export const webPageFormat: ExportFormat = {
  id: 'web-page',
  get label() {
    return t('webPage.label');
  },
  get description() {
    return t('webPage.description');
  },
  output: 'file',
  // The page's pictures carry the watermark as the PDFs do.
  watermark: 'pdf',
  options: { webPage: true },
  name: (title) => webPageFileName(title, {}, null),
  run: async ({ records, projectId, title, file, target, progress, signal, webPage }) => {
    const { makeWebPage } = await import('./webPage/run');
    const choice = webPage ?? standingChoice(records, projectId);
    const made = await makeWebPage({ records, projectId, title, file, choice, now: new Date(), signal, progress });
    // A Stop pressed while the page was put together: nothing goes to disk.
    signal.throwIfAborted();
    await target.write(webPageFileName(title, records, choice.dayId), made.bytes);
    return webPageResult(made.bytes.length, made.warnings);
  },
};
