import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { afterEach, describe, expect, it } from 'vitest';
import { ASSET_OVER_LIMIT, type PictureFile } from '../../app/pictures';
import { setLocale } from '../../core/i18n';
import { cleanPicture, refusedPicture } from '../../core/media/cleanPicture';
import { readOriginal, type PreparedImage } from '../../core/media/store';
import { isMissingFile, MAX_PDF_BYTES, projectAttachments, sizeLabel, storedFileSizes } from '../../core/model/attachment';
import { keptByteForByte } from '../../core/model/departmentCopy';
import { locationPhotos } from '../../core/model/location';
import type { SbdRecord } from '../../core/model/record';
import { unchangedToken } from '../../core/model/recordIndex';
import { apply, cleanUpPictures, loadRecords, undo, type LoggedOp } from '../../core/ops/ops';
import { PICTURE_NOT_CLEAN } from '../../core/storage/driver';
import { projectSizes, storedMimes } from '../../core/storage/fileSizes';
import { createMemoryDriver } from '../../core/storage/memoryDriver';
import { createProject, type Project } from '../../core/storage/project';
import { describeEdit, lineText } from '../history/summary';
import { trashItems } from '../trash/trash';
import { addFilesEdit, addRefusal, MAX_ADD_BYTES, MAX_PICTURE_BYTES, onlyInto, prepareAssetFile, probeAssetFile, type PreparedAssetFile, type PreparePicture } from './assetFiles';
import { fileLineText, sizeLineText } from './sizeLine';

// Files added in Assets (D.7 part 3a, docs/SBD_FORMAT.md, Files and The size line), written to a real project in the
// memory driver, whose door refuses a stored JPEG or PNG that carries EXIF as sbd.rs's does. Made-up project: Harbor
// Lights.

const wasm = createRequire(import.meta.url).resolve('sql.js/dist/sql-wasm.wasm');
const at = new Date('2026-12-13T10:00:00.000Z');
const hex = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const ascii = (text: string) => Array.from(text, (c) => c.charCodeAt(0));
const asFile = (name: string, bytes: Uint8Array | Blob, path?: string): PictureFile => {
  const blob = bytes instanceof Blob ? bytes : new Blob([bytes as Uint8Array<ArrayBuffer>]);
  return { name, ...(path ? { path } : {}), read: () => Promise.resolve(blob) };
};

function segment(marker: number, body: readonly number[]): number[] {
  const length = body.length + 2;
  return [0xff, marker, length >> 8, length & 0xff, ...body];
}

/** A small JPEG a camera might write: its picture data, and an Exif block holding where it was taken. */
function cameraJpeg(): Uint8Array {
  return new Uint8Array([
    0xff,
    0xd8,
    ...segment(0xe0, [...ascii('JFIF'), 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]),
    ...segment(0xe1, [...ascii('Exif'), 0, 0, ...ascii('MARKER-EXIF-GPS 41.9876 -87.1234')]),
    ...segment(0xdb, new Array<number>(65).fill(0)),
    ...segment(0xc0, [8, 0, 1, 0, 1, 1, 1, 0x11, 0]),
    ...segment(0xc4, new Array<number>(17).fill(0)),
    ...segment(0xda, [1, 1, 0, 0, 0x3f, 0]),
    0x12,
    0x34,
    0xff,
    0xd9,
  ]);
}

/**
 * Stands in for the canvas a test can't draw on: the picture "redrawn" is its own bytes through the clean every encoded
 * picture goes through (canvasBlob, cleanPicture.ts), so what is stored is what the clean keeps.
 */
const preparedByClean: PreparePicture = async (file) => {
  const raw = new Uint8Array(await file.arrayBuffer());
  const clean = cleanPicture(raw);
  if (!clean) throw new Error('not a picture');
  const bytes = new Uint8Array(clean);
  const original = { sha256: hex(bytes), bytes, mime: 'image/jpeg' as const, width: 1, height: 1, colorSpace: 'srgb' as const };
  const image: PreparedImage = { original, thumbnail: { bytes, mime: 'image/jpeg', width: 1, height: 1, longEdge: 640 } };
  return image;
};

/** A Word file's stand-in: a zip by its first bytes, holding its author's name. */
const DOCX = new Uint8Array([0x50, 0x4b, 0x03, 0x04, ...ascii('docProps/core.xml <dc:creator>Robin Vale</dc:creator> MARKER-DOCX')]);
const GIF = new Uint8Array([...ascii('GIF89a'), 1, 0, 1, 0, 0, 0, 0, ...ascii('MARKER-GIF-COMMENT'), 0x3b]);

let project: Project | null = null;

async function harbor(): Promise<Project> {
  const driver = await createMemoryDriver({ wasm });
  project = await createProject('/memory/Harbor Lights.sbd', { driver, backups: false });
  return project;
}

async function recordsOf(file: Project['file']): Promise<Record<string, SbdRecord>> {
  return Object.fromEntries((await loadRecords(file)).map((r) => [r.id, r]));
}

async function prepare(name: string, bytes: Uint8Array, path?: string): Promise<PreparedAssetFile> {
  return prepareAssetFile(await probeAssetFile(asFile(name, bytes, path)), preparedByClean);
}

async function add(p: Project, files: readonly PreparedAssetFile[], parentId = p.projectId, folderId: string | null = null) {
  const edit = addFilesEdit(await recordsOf(p.file), p.projectId, parentId, folderId, files, '/memory/Harbor Lights.sbd', at);
  await apply(p.file, edit.changes, { alsoWrite: edit.alsoWrite, now: () => at });
  return edit;
}

const mediaRows = async (p: Project) => (await p.file.query('SELECT sha256 FROM media_files')).map((r) => String(r.sha256));

afterEach(async () => {
  setLocale('en');
  await project?.close().catch(() => undefined);
  project = null;
});

describe('adding files in Assets (D.7 part 3a)', () => {
  it('keeps a Word-like file byte for byte, by its SHA-256, as a `file` with its name, size and type', async () => {
    const p = await harbor();
    await add(p, [await prepare('Wardrobe fittings.docx', DOCX)]);
    const records = await recordsOf(p.file);
    const [item] = projectAttachments(records, p.projectId);
    expect(item?.record.props).toEqual({
      kind: 'file',
      file: hex(DOCX),
      source_name: 'Wardrobe fittings.docx',
      byte_size: DOCX.length,
      mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
    const stored = await readOriginal(p.file, hex(DOCX));
    expect(stored && hex(stored.bytes)).toBe(hex(DOCX));
    expect([...(stored?.bytes ?? [])]).toEqual([...DOCX]);
  });

  it('adds nothing for a second copy of the same bytes: one stored file, the same size line', async () => {
    const p = await harbor();
    await add(p, [await prepare('Fittings.docx', DOCX)]);
    const before = await projectSizes(p.file, await recordsOf(p.file));
    // A second copy under another name, and the same bytes twice in one add.
    await add(p, [await prepare('Fittings copy.docx', DOCX), await prepare('Fittings again.docx', DOCX)]);
    expect(await mediaRows(p)).toEqual([hex(DOCX)]);
    const after = await projectSizes(p.file, await recordsOf(p.file));
    expect(after.files).toBe(before.files);
    expect(after.files).toBe(DOCX.length);
  });

  it('stores a camera’s JPEG cleaned, with no EXIF in what is stored, and points at the original', async () => {
    const p = await harbor();
    const jpeg = cameraJpeg();
    // The door refuses the photo as it came: it can't be kept byte for byte.
    expect(refusedPicture(jpeg)).toBe(true);
    await expect(p.file.tx([{ sql: 'INSERT OR IGNORE INTO media_files (id, sha256, bytes, mime, width, height, byte_size, color_space, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', params: ['x', hex(jpeg), jpeg, 'image/jpeg', 0, 0, jpeg.length, '', 'a', 'a'] }])).rejects.toThrow(PICTURE_NOT_CLEAN);
    const prepared = await prepare('IMG_4012.JPG', jpeg, '/memory/refs/IMG_4012.JPG');
    expect(prepared.kind).toBe('picture');
    await add(p, [prepared]);
    const [item] = projectAttachments(await recordsOf(p.file), p.projectId);
    const props = item?.record.props ?? {};
    expect(props).toMatchObject({ kind: 'file', source_name: 'IMG_4012.JPG', source_path: 'refs/IMG_4012.JPG', mime: 'image/jpeg', width: 1, height: 1 });
    expect(props.file).not.toBe(hex(jpeg));
    const stored = await readOriginal(p.file, typeof props.file === 'string' ? props.file : '');
    expect(stored).not.toBeNull();
    const text = Buffer.from(stored?.bytes ?? []).toString('latin1');
    expect(text).not.toContain('Exif');
    expect(text).not.toContain('MARKER-EXIF-GPS');
    expect(props.byte_size).toBe(stored?.bytes.length);
  });

  it('keeps a GIF byte for byte: only JPEG, PNG and HEIC are redrawn', async () => {
    const p = await harbor();
    const prepared = await prepare('Mood.gif', GIF);
    expect(prepared.kind).toBe('inside');
    await add(p, [prepared]);
    const stored = await readOriginal(p.file, hex(GIF));
    expect([...(stored?.bytes ?? [])]).toEqual([...GIF]);
    expect(stored?.mime).toBe('image/gif');
  });

  it('refuses a file over 50 MB by its size alone, before reading it, with its line, and writes nothing (M1)', async () => {
    const p = await harbor();
    let reads = 0;
    const counted = () => {
      reads += 1;
      return Promise.reject(new Error('read'));
    };
    // A desktop file as Rust hands it over: its size from metadata and its first bytes; nothing else is read.
    const movHead = new Uint8Array([0, 0, 0, 20, ...ascii('ftypqt  ')]);
    const big: PictureFile = { name: 'Walkthrough.mov', head: () => Promise.resolve({ size: MAX_PDF_BYTES + 1, head: movHead }), read: counted, readForAssets: counted };
    const probed = await probeAssetFile(big);
    expect(probed.refused).toBe('tooBig');
    expect(fileLineText({ kind: 'refused', why: 'tooBig' })).toBe('Over 50 MB: files this large come in a later version');
    await expect(prepareAssetFile(probed, preparedByClean)).rejects.toThrow('Over 50 MB');
    expect(reads).toBe(0);
    expect(await mediaRows(p)).toEqual([]);
    expect(projectAttachments(await recordsOf(p.file), p.projectId)).toEqual([]);
    // Exactly 50 MB is inside, whatever its name's own cap is elsewhere (a .txt script's is 10 MB).
    const exactly: PictureFile = { ...big, name: 'Notes.txt', head: () => Promise.resolve({ size: MAX_PDF_BYTES, head: new Uint8Array([1]) }) };
    expect((await probeAssetFile(exactly)).refused).toBeNull();
    // Grown past it after it was looked at: Rust refuses before reading, and the line is the same.
    const grown: PictureFile = { ...big, head: () => Promise.resolve({ size: 10, head: movHead }), readForAssets: () => Promise.reject(new Error(ASSET_OVER_LIMIT)) };
    await expect(prepareAssetFile(await probeAssetFile(grown), preparedByClean)).rejects.toThrow('Over 50 MB');
  });

  it('adds a camera raw still byte for byte, and refuses a .doc it couldn’t give back, unread (M2)', async () => {
    const p = await harbor();
    const raw = new Uint8Array([0x49, 0x49, 0x2a, 0x00, ...ascii('Canon EOS MARKER-RAW')]);
    const still = await prepare('A001_C003.CR2', raw);
    expect(still.kind).toBe('inside');
    await add(p, [still]);
    expect([...((await readOriginal(p.file, hex(raw)))?.bytes ?? [])]).toEqual([...raw]);
    let reads = 0;
    const doc: PictureFile = {
      name: 'Old script.doc',
      head: () => Promise.resolve({ size: 2048, head: new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]) }),
      read: () => {
        reads += 1;
        return Promise.resolve(new Blob([]));
      },
    };
    const probed = await probeAssetFile(doc);
    expect(probed.refused).toBe('kind');
    expect(fileLineText({ kind: 'refused', why: 'kind' })).toBe('Files of this kind can’t be added yet');
    await expect(prepareAssetFile(probed, preparedByClean)).rejects.toThrow('Files of this kind');
    expect(reads).toBe(0);
    for (const name of ['Budget.xlsm', 'Refs.zip', 'Deck.ppt', 'setup.exe']) expect((await probeAssetFile(asFile(name, new Uint8Array([1, 2])))).refused, name).toBe('kind');
    setLocale('es');
    expect(fileLineText({ kind: 'refused', why: 'kind' })).toBe('Todavía no se pueden agregar archivos de este tipo');
  });

  it('takes an .rtf, an .eps and a plain .xml, and refuses an .xml that is a web page, with the words (Kevin, Dec 18)', async () => {
    const p = await harbor();
    const rtf = new Uint8Array(ascii('{\\rtf1 Harbor Lights call sheet}'));
    const eps = new Uint8Array(ascii('%!PS-Adobe-3.0 EPSF-3.0 Harbor Lights logo'));
    const xml = new Uint8Array(ascii('<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE xmeml><xmeml version="5"><name>Harbor Lights reel 1</name></xmeml>'));
    const kept = [await prepare('Call sheet.rtf', rtf), await prepare('Logo.eps', eps), await prepare('Reel 1.xml', xml)];
    expect(kept.map((file) => (file.kind === 'inside' ? file.mime : file.kind))).toEqual(['application/rtf', 'application/postscript', 'application/xml']);
    await add(p, kept);
    expect(projectAttachments(await recordsOf(p.file), p.projectId).map((item) => item.record.props.source_name)).toEqual(['Call sheet.rtf', 'Logo.eps', 'Reel 1.xml']);

    const page = new Uint8Array(ascii('<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><script>alert(1)</script></html>'));
    const words = 'This XML file could open as a web page, a drawing or an Office document that runs code, so Assets doesn’t keep it.';
    await expect(prepare('Page.xml', page)).rejects.toThrow(words);
    await expect(prepare('Drawing.XML', new Uint8Array(ascii('<svg xmlns="http://www.w3.org/2000/svg"/>')))).rejects.toThrow(words);
    // The same bytes under another kept name are only text: the check is for `.xml` names.
    expect((await prepare('Page.md', page)).kind).toBe('inside');
    setLocale('es');
    await expect(prepare('Page.xml', page)).rejects.toThrow('Este archivo XML podría abrirse como una página web, un dibujo o un documento de Office que ejecute código, así que Recursos no lo guarda.');
  });

  it('checks an .xml by the name its copy would be saved under: a Mac name with a trailing space is checked too', async () => {
    const page = new Uint8Array(ascii('<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><script>alert(1)</script></html>'));
    const probed = await probeAssetFile(asFile('Reel.xml ', page));
    // canAddKind trims the name, so it is taken by its probe; the bytes are checked as the `.xml` it would be saved as.
    expect(probed.refused).toBeNull();
    await expect(prepareAssetFile(probed)).rejects.toThrow('This XML file could open as a web page, a drawing or an Office document that runs code, so Assets doesn’t keep it.');
    const plain = new Uint8Array(ascii('<?xml version="1.0"?><shots project="Harbor Lights"/>'));
    expect((await prepareAssetFile(await probeAssetFile(asFile('Reel.xml ', plain)))).kind).toBe('inside');
  });

  it('holds a picture to its own limits, not 50 MB: a 70 MB PNG is stored redrawn, at the stored picture’s size (M3)', async () => {
    const p = await harbor();
    const png = new Uint8Array(70 * 1024 * 1024);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const probed = await probeAssetFile(asFile('Plate.png', png));
    expect(probed).toMatchObject({ picture: true, refused: null, size: png.length });
    // The redraw is the picture's own path; here it hands back a small clean picture, as a 2560 px one would be.
    const small = cleanPicture(cameraJpeg());
    if (!small) throw new Error('no picture');
    const bytes = new Uint8Array(small);
    const redraw: PreparePicture = () =>
      Promise.resolve({
        original: { sha256: hex(bytes), bytes, mime: 'image/jpeg', width: 2560, height: 1440, colorSpace: 'srgb' },
        thumbnail: { bytes, mime: 'image/jpeg', width: 640, height: 360, longEdge: 640 },
      });
    await add(p, [await prepareAssetFile(probed, redraw)]);
    const [item] = projectAttachments(await recordsOf(p.file), p.projectId);
    expect(item?.record.props).toMatchObject({ kind: 'file', byte_size: bytes.length, width: 2560, height: 1440, mime: 'image/jpeg' });
    // Past the pictures' own cap it is refused, unread.
    const huge: PictureFile = { name: 'Huge.png', head: () => Promise.resolve({ size: MAX_PICTURE_BYTES + 1, head: png.subarray(0, 16) }), read: () => Promise.reject(new Error('read')) };
    expect((await probeAssetFile(huge)).refused).toBe('pictureTooBig');
  });

  it('reads at most 200 MB in one Add (L6)', () => {
    expect(addRefusal({ refused: null, size: 10 }, MAX_ADD_BYTES - 10)).toBeNull();
    expect(addRefusal({ refused: null, size: 11 }, MAX_ADD_BYTES - 10)).toBe('addFull');
    expect(addRefusal({ refused: 'kind', size: 1 }, 0)).toBe('kind');
    expect(fileLineText({ kind: 'refused', why: 'addFull' })).toBe('This add already holds 200 MB of files: add this one on its own');
  });

  it('writes only into the project the window opened in (L7)', () => {
    const opened = { name: 'Harbor Lights' };
    const edit = { changes: [{ kind: 'trash' as const, id: 'x' }], alsoWrite: [] };
    expect(onlyInto(opened, opened, () => edit)).toBe(edit);
    expect(onlyInto<{ name: string } | null, typeof edit>(opened, { name: 'Harbor Lights' }, () => edit)).toEqual({ changes: [], alsoWrite: [] });
    expect(onlyInto<{ name: string } | null, typeof edit>(opened, null, () => edit)).toEqual({ changes: [], alsoWrite: [] });
  });

  it('stores a file’s row under its bytes’ own type, never its name’s (L1, L2)', async () => {
    const p = await harbor();
    const notPdf = new Uint8Array([1, 2, 3, ...ascii('not a PDF at all')]);
    const pdf = new TextEncoder().encode('%PDF-1.7 sheet');
    await add(p, [await prepare('Call sheet.pdf', notPdf), await prepare('Real.pdf', pdf)]);
    const mimes = await storedMimes(p.file, [hex(notPdf), hex(pdf)]);
    // The record still shows the name's type; the row, which Open and copies decide by, the bytes'.
    expect([mimes.get(hex(notPdf)), mimes.get(hex(pdf))]).toEqual(['application/octet-stream', 'application/pdf']);
    expect(projectAttachments(await recordsOf(p.file), p.projectId).map((a) => a.record.props.mime)).toEqual(['application/pdf', 'application/pdf']);
  });

  it('leaves a file’s bytes History still names to Clean up old pictures, as a script’s; a picture redrawn goes (L8)', async () => {
    const p = await harbor();
    await add(p, [await prepare('Fittings.docx', DOCX), await prepare('Pier.jpg', cameraJpeg())]);
    const picture = (await mediaRows(p)).find((sha) => sha !== hex(DOCX));
    // Undone: both records are History's alone now (on the redo stack).
    await undo(p.file, { now: () => at });
    const done = await cleanUpPictures(p.file);
    expect(done.pictures).toEqual([picture]);
    expect(await mediaRows(p)).toEqual([hex(DOCX)]);
  });

  it('measures the size line again only when a media record changes (L9)', () => {
    const shot = { id: 's1', type: 'shot' as const, parentId: 'sc1', sortKey: 'a', props: { number: '1A' }, trashedAt: null, trashedBy: null, createdAt: at.toISOString(), updatedAt: at.toISOString() };
    const media = { ...shot, id: 'm1', type: 'media' as const, parentId: 'p', props: { kind: 'file', file: 'a'.repeat(64) } };
    const before = { s1: shot, m1: media };
    const token = unchangedToken(before, 'assets.sizeLine.test', ['media']);
    expect(unchangedToken({ ...before, s1: { ...shot, props: { number: '1B' } } }, 'assets.sizeLine.test', ['media'])).toBe(token);
    expect(unchangedToken({ ...before, m2: { ...media, id: 'm2' } }, 'assets.sizeLine.test', ['media'])).not.toBe(token);
  });

  it('takes the type from the bytes’ signature when the name says otherwise', async () => {
    const pdf = new TextEncoder().encode('%PDF-1.7 call sheet');
    expect((await probeAssetFile(asFile('notes.txt', pdf))).mime).toBe('application/pdf');
    const gifNamedJpeg = await probeAssetFile(asFile('still.jpg', GIF));
    expect(gifNamedJpeg.mime).toBe('image/gif');
    expect(gifNamedJpeg.picture).toBe(false);
    // A JPEG named as a document is still a picture, redrawn.
    const jpegNamedDocx = await probeAssetFile(asFile('Budget.docx', cameraJpeg()));
    expect(jpegNamedDocx.mime).toBe('image/jpeg');
    expect(jpegNamedDocx.picture).toBe(true);
    // Unknown bytes: by the name, else plain bytes.
    expect((await probeAssetFile(asFile('Schedule.xlsx', new Uint8Array([1, 2, 3])))).mime).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    expect((await probeAssetFile(asFile('notes', new Uint8Array([1, 2, 3])))).mime).toBe('application/octet-stream');
  });

  it('is one edit: undo takes the record away, and the bytes stay until Empty Trash', async () => {
    const p = await harbor();
    await add(p, [await prepare('Fittings.docx', DOCX), await prepare('Mood.gif', GIF)]);
    expect(projectAttachments(await recordsOf(p.file), p.projectId)).toHaveLength(2);
    await undo(p.file, { now: () => at });
    expect(projectAttachments(await recordsOf(p.file), p.projectId)).toEqual([]);
    expect((await mediaRows(p)).sort()).toEqual([hex(DOCX), hex(GIF)].sort());
  });

  it('files them in the folder chosen, or in none when that folder has gone', async () => {
    const p = await harbor();
    await apply(p.file, [{ kind: 'create', record: { id: 'wroot', type: 'folder', parentId: p.projectId, sortKey: 'a', props: { name: null, department: 'wardrobe' } } }], { now: () => at });
    await add(p, [await prepare('Fittings.docx', DOCX)], p.projectId, 'wroot');
    await add(p, [await prepare('Mood.gif', GIF)], p.projectId, 'gone');
    const props = projectAttachments(await recordsOf(p.file), p.projectId).map((a) => a.record.props.folder_id ?? null);
    expect(props).toEqual(['wroot', null]);
  });
});

describe('the size line (D.7)', () => {
  const record = (id: string, parentId: string, props: SbdRecord['props'], trashed = false): SbdRecord => ({
    id,
    type: 'media',
    parentId,
    sortKey: id,
    props,
    trashedAt: trashed ? '2026-12-13T10:00:00.000Z' : null,
    trashedBy: trashed ? 'local' : null,
    createdAt: '2026-12-13T10:00:00.000Z',
    updatedAt: '2026-12-13T10:00:00.000Z',
  });
  const day = { ...record('sheet', 'p', {}), type: 'callsheet' as const };

  it('counts each SHA-256 once and counts the Trash; pictures, links and issued sheets aren’t files', () => {
    const records = Object.fromEntries(
      [
        record('a', 'p', { kind: 'file', file: 'a'.repeat(64), byte_size: 100 }),
        record('a2', 'sc', { kind: 'file', file: 'a'.repeat(64), byte_size: 100 }),
        record('b', 'p', { kind: 'pdf', file: 'b'.repeat(64), byte_size: 30 }, true),
        record('s', 'p', { kind: 'script', file: 'c'.repeat(64), byte_size: 5 }),
        record('img', 's1', { kind: 'image', file: 'd'.repeat(64), byte_size: 999 }),
        record('l', 'p', { kind: 'link', url: 'https://example.com' }),
        day,
        record('issued', 'sheet', { kind: 'pdf', file: 'e'.repeat(64), byte_size: 999 }),
      ].map((r) => [r.id, r]),
    );
    expect([...storedFileSizes(records)].sort()).toEqual([
      ['a'.repeat(64), 100],
      ['b'.repeat(64), 30],
      ['c'.repeat(64), 5],
    ]);
  });

  it('counts only what the project still holds, and reads as one line', async () => {
    const p = await harbor();
    await add(p, [await prepare('Fittings.docx', DOCX)]);
    const records = await recordsOf(p.file);
    // A record naming bytes the file doesn't hold (deleted for good, or from a hand-edited file) adds nothing.
    const ghost = record('ghost', p.projectId, { kind: 'file', file: 'f'.repeat(64), byte_size: 1_000_000 });
    const sizes = await projectSizes(p.file, { ...records, ghost });
    expect(sizes.files).toBe(DOCX.length);
    expect(sizes.project).toBeGreaterThan(0);
    expect(sizeLineText({ project: 412 * 1024 * 1024, files: 380 * 1024 * 1024 })).toBe('This project: 412.0 MB, of which files 380.0 MB');
    setLocale('es');
    expect(sizeLineText({ project: 412 * 1024 * 1024, files: 380 * 1024 * 1024 })).toBe('Este proyecto: 412.0 MB, de los cuales 380.0 MB son archivos');
  });

  it('writes sizes with a GB form from 1,073,741,824 bytes', () => {
    expect(sizeLabel(1024 ** 3 - 1)).toBe('1024.0 MB');
    expect(sizeLabel(1024 ** 3)).toBe('1.0 GB');
    expect(sizeLabel(1.2 * 1024 ** 3)).toBe('1.2 GB');
    expect(sizeLabel(13_002_342)).toBe('12.4 MB');
  });

  it('says what each file adds', () => {
    expect(fileLineText({ kind: 'ready', size: 13_002_342, already: false })).toBe('Adds 12.4 MB');
    expect(fileLineText({ kind: 'ready', size: 13_002_342, already: true })).toBe('Already in this project: adds nothing');
    expect(fileLineText({ kind: 'preparing', size: 2.1 * 1024 * 1024 })).toBe('Adds about 2.1 MB');
    setLocale('es');
    expect(fileLineText({ kind: 'ready', size: 13_002_342, already: false })).toBe('Agrega 12.4 MB');
    expect(fileLineText({ kind: 'refused', why: 'tooBig' })).toBe('Más de 50 MB: los archivos de este tamaño llegan en una versión posterior');
  });
});

describe('a `file` that is missing, and the readers that see real files (D.7)', () => {
  it('reads as missing with neither its bytes nor a path', () => {
    expect(isMissingFile({ kind: 'file', source_name: 'Fittings.docx' })).toBe(true);
    expect(isMissingFile({ kind: 'file', file: '', source_path: '' })).toBe(true);
    expect(isMissingFile({ kind: 'file', file: 'a'.repeat(64) })).toBe(false);
    expect(isMissingFile({ kind: 'file', source_path: 'Walkthrough.mov' })).toBe(false);
    // Only a file: a PDF or a picture isn't read by this rule.
    expect(isMissingFile({ kind: 'pdf' })).toBe(false);
    expect(isMissingFile({ kind: 'image' })).toBe(false);
  });

  it('names for a copy’s contact-details list a file kept as it came, never a HEIC stored redrawn', () => {
    // A HEIC added in Assets is stored as a JPEG (or PNG) redrawn from its pixels: nothing of where it was taken stays.
    expect(keptByteForByte({ kind: 'file', mime: 'image/jpeg', source_name: 'Recce.heic' })).toBe(false);
    expect(keptByteForByte({ kind: 'file', mime: 'image/png', source_name: 'Logo.tiff' })).toBe(false);
    expect(keptByteForByte({ kind: 'file', mime: 'image/heic', source_name: 'Recce.heic' })).toBe(true);
    expect(keptByteForByte({ kind: 'file', mime: 'image/gif', source_name: 'Mood.gif' })).toBe(true);
    expect(keptByteForByte({ kind: 'file', mime: 'video/quicktime', source_name: 'Walkthrough.mov' })).toBe(true);
    expect(keptByteForByte({ kind: 'file', mime: 'application/zip', source_name: 'Fittings.docx' })).toBe(false);
  });

  it('decides a stored file by its bytes’ type, never its record’s: a forged image/jpeg over QuickTime is listed (L1)', () => {
    const forged = { kind: 'file', file: 'a'.repeat(64), mime: 'image/jpeg', source_name: 'Coat.jpg' };
    const stored = new Map([
      ['a'.repeat(64), 'video/quicktime'],
      ['b'.repeat(64), 'image/jpeg'],
      ['c'.repeat(64), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
      ['d'.repeat(64), 'application/octet-stream'],
    ]);
    expect(keptByteForByte(forged, stored)).toBe(true);
    // A picture redrawn is a JPEG row, whatever its record or name says.
    expect(keptByteForByte({ kind: 'file', file: 'b'.repeat(64), mime: 'video/quicktime', source_name: 'Recce.heic' }, stored)).toBe(false);
    expect(keptByteForByte({ kind: 'file', file: 'c'.repeat(64), mime: 'video/mp4', source_name: 'Walkthrough.mov' }, stored)).toBe(false);
    // Bytes of no kind the app knows may be a camera original: listed.
    expect(keptByteForByte({ kind: 'file', file: 'd'.repeat(64), mime: 'application/msword', source_name: 'Notes.doc' }, stored)).toBe(true);
    // Bytes the project doesn't hold: none go, so none are listed.
    expect(keptByteForByte({ kind: 'file', file: 'e'.repeat(64), mime: 'video/quicktime', source_name: 'Gone.mov' }, stored)).toBe(false);
  });

  it('never lists a real file attached to a location as a photo; the Trash and History name it as a file', async () => {
    const p = await harbor();
    await apply(p.file, [{ kind: 'create', record: { id: 'loc', type: 'location', parentId: p.projectId, sortKey: 'a', props: { name: 'Pier 9' } } }], { now: () => at });
    // A picture and a document, both added in Assets onto the location.
    const edit = await add(p, [await prepare('Recce.jpg', cameraJpeg()), await prepare('Permit.docx', DOCX)], 'loc');
    const ids = edit.changes.flatMap((c) => (c.kind === 'create' ? [c.record.id ?? ''] : []));
    let records = await recordsOf(p.file);
    expect(locationPhotos(records, 'loc')).toEqual([]);
    expect(projectAttachments(records, p.projectId).map((a) => a.record.id)).toEqual(ids);
    // History names a file added by its name, never as a picture.
    const created = (id: string): LoggedOp => ({ id: 'o', seq: 1, groupId: 'g', groupKind: 'edit', recordId: id, kind: 'create', before: null, after: records[id] ?? null, author: 'local', timestamp: at.toISOString() });
    expect(ids.map((id) => lineText(describeEdit([created(id)], new Set())))).toEqual(['Attached Recce.jpg', 'Attached Permit.docx']);
    await apply(p.file, ids.map((id) => ({ kind: 'trash' as const, id })), { now: () => at });
    records = await recordsOf(p.file);
    expect(trashItems(records, p.projectId).map((item) => [item.kind, item.name]).sort()).toEqual([
      ['attachment', 'Permit.docx (File)'],
      ['attachment', 'Recce.jpg (File)'],
    ]);
  });
});
