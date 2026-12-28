import { showInfo, showNotice } from '../../app/notice';
import { projectStore } from '../../app/projectStore';
import { chooseScript } from '../../app/scripts';
import type { ScriptFormat } from '../../core/model/keptScript';
import { decodeText } from '../../core/script/decodeText';
import { docxText } from '../../core/script/docxText';
import { parseFountain } from '../../core/script/fountain';
import { markdownText } from '../../core/script/markdownText';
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
  /** Its text wasn't UTF-8 and was read as Windows-1252 (a .txt or .md only): the import says so. */
  windows1252: boolean;
}

/**
 * A PDF by its layout (pdf.js loads only for one); Fountain and Final Draft by their text. A .txt or .md is decoded as
 * UTF-8, UTF-16 by its mark or else Windows-1252 (decodeText); a Markdown file's marks come off (markdownText), and
 * either holding Final Draft's XML is Final Draft.
 */
export async function readScript(name: string, bytes: ArrayBuffer): Promise<ReadScript> {
  const head = new Uint8Array(bytes.slice(0, 5));
  if (name.toLowerCase().endsWith('.pdf') || String.fromCharCode(...head) === '%PDF-') {
    const { readPdfText } = await import('./readPdf');
    const items = await readPdfText(bytes, name);
    return { script: parseScreenplayPdf(items), text: pdfLayoutText(items), format: 'pdf', windows1252: false };
  }
  const lower = name.toLowerCase();
  if (lower.endsWith('.txt') || lower.endsWith('.md')) {
    const { text: decoded, windows1252 } = decodeText(bytes);
    if (isFdxText(decoded)) return { script: parseScript(decoded), text: decoded, format: 'fdx', windows1252 };
    const text = lower.endsWith('.md') ? markdownText(decoded) : decoded;
    return { script: parseFountain(text), text, format: lower.endsWith('.md') ? 'md' : 'txt', windows1252 };
  }
  const text = new TextDecoder('utf-8').decode(bytes);
  return { script: parseScript(text), text, format: isFdxText(text) ? 'fdx' : 'fountain', windows1252: false };
}

/** A Word document's paragraphs (read in Rust, src-tauri/src/docx.rs) as a text Fountain's rules read (docxText). */
export function readWordScript(paragraphs: readonly string[]): ReadScript {
  const text = docxText(paragraphs);
  return { script: parseFountain(text), text, format: 'docx', windows1252: false };
}

/** Import script…: the Open dialog, then the file read and parsed into the preview. A file with no scenes says so. */
export async function chooseScriptToImport(): Promise<void> {
  const opened = projectStore.getState().project;
  if (!opened) return;
  try {
    const file = await chooseScript();
    if (!file) return;
    let read: ReadScript;
    if (file.name.toLowerCase().endsWith('.docx')) {
      // Only the desktop app reads a Word document (in Rust); the browser build has nothing to read one with.
      if (!file.paragraphs) {
        showNotice(t('script.wordDesktopOnly'));
        return;
      }
      read = readWordScript(await file.paragraphs());
    } else {
      read = await readScript(file.name, await file.bytes());
    }
    const { script, text, format, windows1252 } = read;
    if (script.scenes.length === 0) {
      showNotice(t(noHeadingsKey(file.name, format), { name: file.name }));
      return;
    }
    showImport({ fileName: file.name, script, text, format, windows1252, projectId: opened.projectId, path: opened.file.path });
    if (windows1252) showInfo(t('script.windows1252Notice', { name: file.name }));
  } catch (error) {
    showNotice(error);
  }
}

/**
 * What a file with no scene headings is told. A plain text or Markdown file full of `INT.` lines that lack their blank
 * lines learns what else a heading needs; every other format keeps its words.
 */
export function noHeadingsKey(name: string, format: ScriptFormat): 'script.noHeadingsPdf' | 'script.noHeadingsText' | 'script.noHeadings' {
  if (name.toLowerCase().endsWith('.pdf')) return 'script.noHeadingsPdf';
  return format === 'txt' || format === 'md' ? 'script.noHeadingsText' : 'script.noHeadings';
}
