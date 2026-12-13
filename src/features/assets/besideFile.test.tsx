import { createRequire } from 'node:module';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import type { PictureFile } from '../../app/pictures';
import { projectStore } from '../../app/projectStore';
import { localizeError, setLocale } from '../../core/i18n';
import { isMissingFile, MAX_PDF_BYTES, projectAttachments } from '../../core/model/attachment';
import { besideState, isBesideFile, relinkBesideChange } from '../../core/model/besideFile';
import type { Props, SbdRecord } from '../../core/model/record';
import { apply, loadRecords, log, undo } from '../../core/ops/ops';
import { createMemoryDriver } from '../../core/storage/memoryDriver';
import { nodeDriver } from '../../core/storage/nodeDriver';
import { createProject, type Project } from '../../core/storage/project';
import { makeTestFolder, type TestFolder } from '../../core/storage/testFolder';
import { besideTickState, DepartmentCopyWindow } from '../export/DepartmentCopyDialog';
import { addFilesEdit, addRefusal, besideAssetFile, MAX_ADD_BYTES, MAX_PICTURE_BYTES, prepareAssetFile, probeAssetFile } from './assetFiles';
import { besideRelinkable, BesideFileParts } from './BesideFile';
import { fileLineText } from './sizeLine';

// Files kept beside the project in Assets (D.7 part 3b, docs/SBD_FORMAT.md, Files kept beside the project): added
// without a byte read or written, pointed at by a relative path inside the project's folder (absolute elsewhere); the
// row's "Not checked: Relink…", "Not found: name (size)" and "Not in this copy", never Open or a reveal; Relink in one
// op; and the Department copy… window's ticks, each off. Made-up project: Harbor Lights; made-up paths only.

const wasm = createRequire(import.meta.url).resolve('sql.js/dist/sql-wasm.wasm');
const at = new Date('2026-12-13T10:00:00.000Z');
const PROJECT_PATH = 'C:/Users/robin/Films/Harbor Lights/Harbor Lights.sbd';
const GB = 1024 * 1024 * 1024;
/** A QuickTime file's first bytes. */
const MOV_HEAD = new Uint8Array([0, 0, 0, 20, ...Array.from('ftypqt  ', (c) => c.charCodeAt(0))]);

let project: Project | null = null;
let folder: TestFolder | null = null;

afterEach(async () => {
  setLocale('en');
  await projectStore.getState().close();
  await project?.close().catch(() => undefined);
  project = null;
  folder?.remove();
  folder = null;
});

async function harbor(): Promise<Project> {
  const driver = await createMemoryDriver({ wasm });
  project = await createProject('/memory/Harbor Lights.sbd', { driver, backups: false });
  return project;
}

const recordsOf = async (p: Project): Promise<Record<string, SbdRecord>> => Object.fromEntries((await loadRecords(p.file)).map((r) => [r.id, r]));

/** A desktop file as Rust hands it over: its path, its size from metadata, its first bytes; reading it fails the test. */
function desktopFile(name: string, path: string | undefined, size: number, head = MOV_HEAD): PictureFile & { reads: () => number } {
  let reads = 0;
  const read = () => {
    reads += 1;
    return Promise.reject(new Error('read'));
  };
  return { name, ...(path ? { path } : {}), head: () => Promise.resolve({ size, head }), read, readForAssets: read, reads: () => reads };
}

describe('adding a file over 50 MB (D.7 part 3b)', () => {
  it('keeps it beside the project: no byte read or written, a relative path inside the project’s folder, its line', async () => {
    const p = await harbor();
    const file = desktopFile('Wardrobe fittings.mov', 'C:/Users/robin/Films/Harbor Lights/Wardrobe/Wardrobe fittings.mov', Math.round(1.2 * GB));
    const probed = await probeAssetFile(file);
    expect(probed.refused).toBeNull();
    expect(probed.beside).toBe(true);
    // Never counted against one Add's 200 MB: it is never read.
    expect(addRefusal(probed, MAX_ADD_BYTES)).toBeNull();
    const beside = besideAssetFile(probed);
    expect(beside).not.toBeNull();
    // Never prepared: preparing reads.
    await expect(prepareAssetFile(probed)).rejects.toThrow('Over 50 MB: kept beside the project, adds nothing to it');
    expect(fileLineText({ kind: 'beside' })).toBe('Over 50 MB: kept beside the project, adds nothing to it');
    const edit = addFilesEdit(await recordsOf(p), p.projectId, p.projectId, null, beside ? [beside] : [], PROJECT_PATH, at);
    expect(edit.alsoWrite).toEqual([]);
    await apply(p.file, edit.changes, { alsoWrite: edit.alsoWrite, now: () => at });
    expect(file.reads()).toBe(0);
    expect(await p.file.query('SELECT sha256 FROM media_files')).toEqual([]);
    const [item] = projectAttachments(await recordsOf(p), p.projectId);
    expect(item?.record.props).toEqual({
      kind: 'file',
      source_name: 'Wardrobe fittings.mov',
      source_path: 'Wardrobe/Wardrobe fittings.mov',
      byte_size: Math.round(1.2 * GB),
      mime: 'video/quicktime',
    });
    expect(isBesideFile(item?.record.props ?? {})).toBe(true);
    expect(isMissingFile(item?.record.props ?? {})).toBe(false);
    setLocale('es');
    expect(fileLineText({ kind: 'beside' })).toBe('Más de 50 MB: se guarda junto al proyecto, no le agrega nada');
  });

  it('points at a file outside the project’s folder by its absolute path', async () => {
    const p = await harbor();
    const beside = besideAssetFile(await probeAssetFile(desktopFile('Rushes.mov', 'D:/Card 01/Rushes.mov', MAX_PDF_BYTES + 1)));
    const edit = addFilesEdit(await recordsOf(p), p.projectId, p.projectId, null, beside ? [beside] : [], PROJECT_PATH, at);
    await apply(p.file, edit.changes, { now: () => at });
    expect(projectAttachments(await recordsOf(p), p.projectId)[0]?.record.props.source_path).toBe('D:/Card 01/Rushes.mov');
  });

  it('still refuses a file over 50 MB with no path (a browser build’s), a kind Save a copy can’t give back, and a picture over 200 MB', async () => {
    expect((await probeAssetFile(desktopFile('Rushes.mov', undefined, MAX_PDF_BYTES + 1))).refused).toBe('tooBig');
    const exe = await probeAssetFile(desktopFile('Setup.exe', 'C:/Users/robin/Downloads/Setup.exe', MAX_PDF_BYTES + 1, new Uint8Array([0x4d, 0x5a])));
    expect(exe.refused).toBe('kind');
    expect(exe.beside).toBe(false);
    // A picture over 50 MB is still redrawn and stored inside; over its own cap it is refused, never kept beside.
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
    const big = await probeAssetFile(desktopFile('Pier.jpg', 'C:/Users/robin/Pier.jpg', MAX_PDF_BYTES + 1, jpeg));
    expect(big).toMatchObject({ picture: true, beside: false, refused: null });
    const huge = await probeAssetFile(desktopFile('Pier.jpg', 'C:/Users/robin/Pier.jpg', MAX_PICTURE_BYTES + 1, jpeg));
    expect(huge).toMatchObject({ beside: false, refused: 'pictureTooBig' });
  });
});

const beside = (props: Props = {}): SbdRecord => ({
  id: 'fit',
  type: 'media',
  parentId: 'p',
  sortKey: 'a',
  props: { kind: 'file', source_name: 'Wardrobe fittings.mov', source_path: 'Wardrobe/Wardrobe fittings.mov', byte_size: Math.round(1.2 * GB), mime: 'video/quicktime', ...props },
  createdAt: '',
  updatedAt: '',
  trashedAt: null,
  trashedBy: null,
});

const parts = (record: SbdRecord, status: { exists: boolean } | null | undefined, inCopy = false) =>
  renderToString(
    <BesideFileParts record={record} name="Wardrobe fittings.mov" state={besideState(record.props, status, inCopy)} named={(shown) => `${shown}, Wardrobe fittings.mov`} />,
  );

describe('a beside file’s row (D.7 part 3b)', () => {
  it('reads "Not checked: Relink…" for a path Rust won’t reach, and "Not found: name (size)" with Relink… for one gone', () => {
    const notChecked = parts(beside({ source_path: 'C:/Users/robin/Elsewhere/Wardrobe fittings.mov' }), null);
    expect(notChecked).toContain('Not checked:');
    expect(notChecked).toContain('Relink…');
    const notFound = parts(beside(), { exists: false });
    expect(notFound).toContain('Not found: Wardrobe fittings.mov (1.2 GB)');
    expect(notFound).toContain('Relink…');
    // Found: its size, no Relink.
    const found = parts(beside(), { exists: true });
    expect(found).toContain('1.2 GB');
    expect(found).not.toContain('Relink');
  });

  it('never offers Open or a reveal, whatever its state', () => {
    for (const status of [null, { exists: false }, { exists: true }, undefined]) {
      const html = parts(beside(), status);
      expect(html).not.toMatch(/>Open</);
      expect(html).not.toMatch(/Show in (Finder|Explorer)/);
    }
  });

  it('reads "Not in this copy" in a department’s copy for one not ticked to go (no path), "Not found" in the project', () => {
    const unticked = beside({ source_path: undefined as unknown as string });
    delete (unticked.props as Record<string, unknown>).source_path;
    expect(besideState(unticked.props, undefined, true)).toBe('notInCopy');
    expect(parts(unticked, undefined, true)).toContain('Not in this copy');
    expect(besideState(unticked.props, undefined, false)).toBe('notFound');
    setLocale('es');
    expect(parts(unticked, undefined, true)).toContain('No está en esta copia');
    expect(parts(beside(), { exists: false })).toContain('No se encontró: Wardrobe fittings.mov (1.2 GB)');
  });
});

describe('Relink (D.7 part 3b)', () => {
  it('sets source_path, source_name and byte_size from the new file in one op, and ⌘Z puts the old back', async () => {
    const p = await harbor();
    const record = beside();
    await apply(p.file, [{ kind: 'create', record: { id: 'fit', type: 'media', parentId: p.projectId, sortKey: 'a', props: record.props } }], { now: () => at });
    const steps = (await log(p.file)).length;
    await apply(p.file, [relinkBesideChange('fit', { name: 'Fittings day 2.mov', path: 'E:/Shuttle/Fittings day 2.mov', size: 2 * GB }, PROJECT_PATH)], { now: () => at });
    const groups = await log(p.file);
    expect(groups.length).toBe(steps + 1);
    expect(groups.at(-1)?.opCount).toBe(1);
    expect((await recordsOf(p)).fit?.props).toMatchObject({ source_path: 'E:/Shuttle/Fittings day 2.mov', source_name: 'Fittings day 2.mov', byte_size: 2 * GB, kind: 'file' });
    await undo(p.file, { now: () => at });
    expect((await recordsOf(p)).fit?.props).toEqual(record.props);
  });
});

describe('Relink’s file and the words of a copy that failed (review M4, L10)', () => {
  it('takes only a file Add would keep beside the project: over 50 MB, and never a picture redrawn', () => {
    expect(besideRelinkable(MAX_PDF_BYTES + 1, 'video/quicktime')).toBe(true);
    expect(besideRelinkable(MAX_PDF_BYTES, 'video/quicktime')).toBe(false);
    expect(besideRelinkable(60_000_000, 'image/jpeg')).toBe(false);
    expect(besideRelinkable(60_000_000, 'image/heic')).toBe(false);
    expect(besideRelinkable(60_000_000, 'image/tiff')).toBe(true);
  });

  it('says a failed copy and its reason in the language in use, by the file’s name alone', () => {
    const said = 'Copying Wardrobe fittings.mov failed, so no copy was made: Its name is too long for this drive.';
    expect(localizeError(said)).toBe(said);
    setLocale('es');
    expect(localizeError(said)).toBe('No se pudo copiar Wardrobe fittings.mov, así que no se hizo la copia: Su nombre es demasiado largo para esta unidad.');
    expect(localizeError('Copying Setup.exe failed, so no copy was made: Files of this kind are never copied beside a copy.')).toBe(
      'No se pudo copiar Setup.exe, así que no se hizo la copia: Los archivos de este tipo nunca se copian junto a una copia.',
    );
    expect(localizeError("Copying Fittings.mov failed, so no copy was made: The copy was stopped. Files that couldn't be removed were left in Harbor Lights Wardrobe copy Files.")).toBe(
      'No se pudo copiar Fittings.mov, así que no se hizo la copia: Se detuvo la copia. Los archivos que no se pudieron borrar quedaron en Harbor Lights Wardrobe copy Files.',
    );
  });
});

describe('the Department copy… window’s beside files (D.7 part 3b)', () => {
  it('lists each beside file that goes, off by default, with its size; none that doesn’t go', async () => {
    folder = makeTestFolder();
    project = await createProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
    await projectStore.getState().open(project);
    const id = project.projectId;
    await projectStore.getState().apply([
      { kind: 'create', record: { id: 'fit', type: 'media', parentId: id, sortKey: 'a', props: { ...beside().props, sharing: 'everybody' } } },
      { kind: 'create', record: { id: 'cam', type: 'media', parentId: id, sortKey: 'b', props: { ...beside().props, source_name: 'Lens tests.mov', sharing: 'sensitive', sharing_departments: ['camera'] } } },
    ]);
    const { project: open, records } = projectStore.getState();
    const html = renderToString(<DepartmentCopyWindow project={open} records={records} initialDepartments={['wardrobe']} />);
    expect(html).toContain('Files kept beside the project');
    expect(html).toContain('Wardrobe fittings.mov, 1.2 GB');
    expect(html).not.toContain('Lens tests.mov');
    // Its switch is off.
    expect(html).toMatch(/Wardrobe fittings\.mov, 1\.2 GB<\/span><button type="button" role="switch" aria-checked="false"/);
    // Where each stands, read with its switch: still being checked as the window opens; then found, not checked or not
    // found as Rust says.
    expect(html).toContain('Checking…');
    expect([undefined, null, { exists: true }, { exists: false }].map(besideTickState)).toEqual(['Checking…', 'Not checked', 'Found', 'Not found']);
    // No department picked: no list.
    expect(renderToString(<DepartmentCopyWindow project={open} records={records} />)).not.toContain('Files kept beside the project');
  });
});
