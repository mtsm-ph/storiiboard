import { t } from '../../core/i18n';

/**
 * A Save a copy's notice: the usual words, then, when the drive couldn't mark the file as coming from another project
 * (src-tauri/src/mark.rs: exFAT, some shares), one sentence that says it will open without a warning. Never a failure:
 * the file is saved.
 */
export function savedCopyWords(name: string, notMarked: boolean): string {
  const saved = t('assets.pdfSaved', { name });
  return notMarked ? `${saved} ${t('assets.notMarked')}` : saved;
}
