import { showNotice } from '../../app/notice';
import { projectStore } from '../../app/projectStore';
import { chooseScript } from '../../app/scripts';
import type { ScriptFormat } from '../../core/model/keptScript';
import { parseScreenplayPdf, pdfLayoutText } from '../../core/script/pdfLayout';
import { isFdxText, parseScript } from '../../core/script/parse';
import type { Script } from '../../core/script/script';
import { showImport } from './importStore';
import { t } from '../../core/i18n';

/** A script read: its scenes, and its text as the project keeps it (7.7) with its format. */
export interface ReadScript {
  script: Script;
  text: string;
  format: ScriptFormat;
}

/** A PDF by its layout (pdf.js loads only for one); Fountain and Final Draft by their text. */
export async function readScript(name: string, bytes: ArrayBuffer): Promise<ReadScript> {
  const head = new Uint8Array(bytes.slice(0, 5));
  if (name.toLowerCase().endsWith('.pdf') || String.fromCharCode(...head) === '%PDF-') {
    const { readPdfText } = await import('./readPdf');
    const items = await readPdfText(bytes, name);
    return { script: parseScreenplayPdf(items), text: pdfLayoutText(items), format: 'pdf' };
  }
  const text = new TextDecoder('utf-8').decode(bytes);
  return { script: parseScript(text), text, format: isFdxText(text) ? 'fdx' : 'fountain' };
}

/** Import script…: the Open dialog, then the file read and parsed into the preview. A file with no scenes says so. */
export async function chooseScriptToImport(): Promise<void> {
  const opened = projectStore.getState().project;
  if (!opened) return;
  try {
    const file = await chooseScript();
    if (!file) return;
    const { script, text, format } = await readScript(file.name, await file.bytes());
    if (script.scenes.length === 0) {
      showNotice(
        file.name.toLowerCase().endsWith('.pdf')
          ? t('script.noHeadingsPdf', { name: file.name })
          : t('script.noHeadings', { name: file.name }),
      );
      return;
    }
    showImport({ fileName: file.name, script, text, format, projectId: opened.projectId, path: opened.file.path });
  } catch (error) {
    showNotice(error);
  }
}
