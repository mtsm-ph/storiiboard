import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { fileMime } from '../../core/media/fileMime';
import { FILE_COPY_EXTENSIONS, fileCopyName } from './fileCopyName';

// Save a copy of a file kept in Assets (D.7 part 3a): the name suggested is one the desktop app's Save dialog takes
// (src-tauri/src/export.rs), and the kind of a file by its bytes, else its name. Made-up names.

const ascii = (text: string) => Array.from(text, (c) => c.charCodeAt(0));

describe('the name a file’s copy is saved under', () => {
  it('is the list export.rs’s Save dialog takes for these files, word for word, with no macro or archive kind', () => {
    const rust = readFileSync(new URL('../../../src-tauri/src/export.rs', import.meta.url), 'utf8');
    const block = /const FILE_COPY_EXTENSIONS: &\[&str\] = &\[([^\]]*)\]/.exec(rust)?.[1] ?? '';
    expect([...block.matchAll(/"([a-z0-9]+)"/g)].map((m) => m[1])).toEqual([...FILE_COPY_EXTENSIONS]);
    for (const kind of ['doc', 'xls', 'ppt', 'docm', 'xlsm', 'pptm', 'zip', 'exe', 'html', 'js']) expect(FILE_COPY_EXTENSIONS as readonly string[], kind).not.toContain(kind);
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
    for (const name of ['setup.exe', 'run.bat', 'page.html', 'Harbor Lights.sbd', 'notes', '.hidden.docx', 'CON.docx', 'a?b.docx', 'Old script.doc', 'Budget.xls', 'Deck.ppt', 'Macro.docm', 'Budget.xlsm', 'Deck.pptm', 'Refs.zip']) {
      expect(fileCopyName(name, 'application/octet-stream'), name).toBeNull();
    }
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
});
