import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { fileMime, signatureMime } from '../../core/media/fileMime';
import { ASSET_OVER_LIMIT } from '../../app/pictures';
import { MAX_PDF_BYTES } from '../../core/model/attachment';
import { MAX_PICTURE_BYTES } from './assetFiles';
import { ALSO_SAVED, FILE_COPY_EXTENSIONS, fileCopyName } from './fileCopyName';

// Save a copy of a file kept in Assets (D.7 part 3a): the name suggested is one the desktop app's Save dialog takes
// (src-tauri/src/export.rs), and the kind of a file by its bytes, else its name. Made-up names.

const ascii = (text: string) => Array.from(text, (c) => c.charCodeAt(0));

describe('the name a file’s copy is saved under', () => {
  it('is the list export.rs’s Save dialog takes for these files, word for word, with no macro or archive kind', () => {
    const rust = readFileSync(new URL('../../../src-tauri/src/export.rs', import.meta.url), 'utf8');
    const block = /const FILE_COPY_EXTENSIONS: &\[&str\] = &\[([^\]]*)\]/.exec(rust)?.[1] ?? '';
    expect([...block.matchAll(/"([a-z0-9]+)"/g)].map((m) => m[1])).toEqual([...FILE_COPY_EXTENSIONS]);
    for (const kind of ['doc', 'xls', 'ppt', 'docm', 'xlsm', 'pptm', 'zip', 'svg', 'exe', 'html', 'js']) expect(FILE_COPY_EXTENSIONS as readonly string[], kind).not.toContain(kind);
    // On since Kevin's word (Dec 13 and 18): every copy is marked as a download.
    for (const kind of ['rtf', 'eps', 'xml']) expect(FILE_COPY_EXTENSIONS as readonly string[], kind).toContain(kind);
  });

  it('reads the same caps, refusal and other saved kinds as Rust does (src-tauri/src/pictures.rs and export.rs)', () => {
    const pictures = readFileSync(new URL('../../../src-tauri/src/pictures.rs', import.meta.url), 'utf8');
    const exportRs = readFileSync(new URL('../../../src-tauri/src/export.rs', import.meta.url), 'utf8');
    /** A constant's value, written as one number (`52_428_800`) or a product of numbers (`200 * 1024 * 1024`). */
    const number = (source: string, name: string): number => {
      const written = new RegExp(`const ${name}: u64 =\\s*([0-9_* ]+);`).exec(source)?.[1] ?? '';
      return written.split('*').reduce((product, part) => product * Number(part.trim().replace(/_/g, '')), 1);
    };
    const text = (source: string, name: string) => new RegExp(`const ${name}: &str =\\s*"([^"]*)"`).exec(source)?.[1];
    const list = (source: string, name: string) => [...(new RegExp(`const ${name}: &\\[&str\\] = &\\[([^\\]]*)\\]`).exec(source)?.[1] ?? '').matchAll(/"([a-z0-9]+)"/g)].map((m) => m[1] ?? '');
    expect(text(pictures, 'ASSET_OVER_LIMIT')).toBe(ASSET_OVER_LIMIT);
    expect(number(pictures, 'MAX_FILE_BYTES')).toBe(MAX_PDF_BYTES);
    expect(number(pictures, 'MAX_BYTES')).toBe(MAX_PICTURE_BYTES);
    // What the Save dialog takes besides FILE_COPY_EXTENSIONS: the exports' kinds and a script copy's. Every one the page
    // counts on is there, and every other one is on FILE_COPY_EXTENSIONS too.
    const besides = [...list(exportRs, 'EXTENSIONS'), ...list(exportRs, 'COPY_EXTENSIONS')];
    expect(besides.length).toBeGreaterThan(5);
    expect([...ALSO_SAVED].sort()).toEqual(besides.filter((kind) => !(FILE_COPY_EXTENSIONS as readonly string[]).includes(kind)).sort());
  });

  it('keeps the file’s own name; a redrawn picture takes its stored bytes’ kind', () => {
    expect(fileCopyName('Wardrobe fittings.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')).toBe('Wardrobe fittings.docx');
    expect(fileCopyName('Mood.gif', 'image/gif')).toBe('Mood.gif');
    expect(fileCopyName('Release.pdf', 'application/pdf')).toBe('Release.pdf');
    expect(fileCopyName('Recce.heic', 'image/jpeg')).toBe('Recce.jpg');
    expect(fileCopyName('Logo.png', 'image/png')).toBe('Logo.png');
    for (const name of ['A001_C003.CR3', 'Pier.nef', 'Reel 1.fcpxml', 'Show.3dl', 'Crew.vcf', 'Shoot.ics', 'Plan.odg']) expect(fileCopyName(name, 'application/octet-stream'), name).toBe(name);
  });

  it('offers none for a kind the Save dialog won’t write, or a name no disk takes', () => {
    for (const name of ['setup.exe', 'run.bat', 'page.html', 'Harbor Lights.sbd', 'notes', '.hidden.docx', 'CON.docx', 'a?b.docx', 'Old script.doc', 'Budget.xls', 'Deck.ppt', 'Macro.docm', 'Budget.xlsm', 'Deck.pptm', 'Refs.zip', 'Map.svg']) {
      expect(fileCopyName(name, 'application/octet-stream'), name).toBeNull();
    }
  });

  it('offers a copy of an .rtf, an .eps and an .xml under its own name', () => {
    expect(fileCopyName('Call sheet.rtf', 'application/rtf')).toBe('Call sheet.rtf');
    expect(fileCopyName('Logo.eps', 'application/postscript')).toBe('Logo.eps');
    expect(fileCopyName('Shot list.xml', 'application/xml')).toBe('Shot list.xml');
    expect(fileCopyName('Reel 1.XML', 'application/octet-stream')).toBe('Reel 1.XML');
  });
});

describe('a file’s kind (D.7)', () => {
  it('reads the bytes’ signature first', () => {
    const cases: [number[], string][] = [
      [ascii('%PDF-1.7'), 'application/pdf'],
      [[0xff, 0xd8, 0xff, 0xe0], 'image/jpeg'],
      [[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'image/png'],
      [ascii('GIF87a'), 'image/gif'],
      [[...ascii('RIFF'), 0, 0, 0, 0, ...ascii('WEBP')], 'image/webp'],
      [[...ascii('RIFF'), 0, 0, 0, 0, ...ascii('WAVE')], 'audio/wav'],
      [[0x49, 0x49, 0x2a, 0x00], 'image/tiff'],
      [[0, 0, 0, 24, ...ascii('ftypheic'), 0, 0, 0, 0, ...ascii('mif1heic')], 'image/heic'],
      [[0, 0, 0, 20, ...ascii('ftypqt  '), 0, 0, 0, 0, ...ascii('qt  ')], 'video/quicktime'],
      [[0, 0, 0, 20, ...ascii('ftypisom'), 0, 0, 0, 0, ...ascii('isom')], 'video/mp4'],
      [[0x50, 0x4b, 0x03, 0x04], 'application/zip'],
      [ascii('ID3'), 'audio/mpeg'],
      // AVIF shares HEIF's container and its mif1 brand, but is never a HEIC.
      [[0, 0, 0, 28, ...ascii('ftypavif'), 0, 0, 0, 0, ...ascii('avifmif1miaf')], 'image/avif'],
      [[0, 0, 0, 28, ...ascii('ftypmif1'), 0, 0, 0, 0, ...ascii('mif1avifmiaf')], 'image/avif'],
    ];
    for (const [bytes, mime] of cases) expect(fileMime(new Uint8Array(bytes), 'file.bin'), mime).toBe(mime);
  });

  it('lets the name say which zip or compound file a document is, and nothing more', () => {
    const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04]);
    expect(fileMime(zip, 'Budget.xlsx')).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    expect(fileMime(zip, 'Budget.pdf')).toBe('application/zip');
    const compound = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    expect(fileMime(compound, 'Old script.doc')).toBe('application/msword');
    expect(fileMime(compound, 'Thumbs.db')).toBe('application/x-ole-storage');
  });

  it('falls back to the name, then to plain bytes', () => {
    expect(fileMime(new Uint8Array([1, 2]), 'Shot list.csv')).toBe('text/csv');
    expect(fileMime(new Uint8Array([1, 2]), 'Walkthrough.MOV')).toBe('video/quicktime');
    expect(fileMime(new Uint8Array([1, 2]), 'README')).toBe('application/octet-stream');
  });

  it('shows an EPS as PostScript by its bytes or its name, and an XML by its name', () => {
    expect(fileMime(new Uint8Array(ascii('%!PS-Adobe-3.0 EPSF-3.0')), 'logo.bin')).toBe('application/postscript');
    expect(fileMime(new Uint8Array([0xc5, 0xd0, 0xd3, 0xc6, 0x20, 0, 0, 0]), 'logo.bin')).toBe('application/postscript');
    expect(signatureMime(new Uint8Array([0xc5, 0xd0, 0xd3, 0xc6]), 'Logo.eps')).toBe('application/postscript');
    expect(fileMime(new Uint8Array([1, 2]), 'Logo.EPS')).toBe('application/postscript');
    expect(fileMime(new Uint8Array(ascii('<?xml version="1.0"?>')), 'Reel 1.xml')).toBe('application/xml');
    // PostScript that isn't Adobe's header is only what its name says.
    expect(fileMime(new Uint8Array(ascii('%!PS')), 'notes.txt')).toBe('text/plain');
  });
});
