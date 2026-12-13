import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  departmentRoot,
  fileFolderId,
  folderChain,
  folderFileCount,
  folderIndexesMade,
  folderPlaces,
  folderDepartment,
  folderDepth,
  folderParentId,
  folderTitle,
  folderTree,
  MAX_FOLDER_DEPTH,
} from '../model/folder';
import type { Props, SbdRecord } from '../model/record';
import { nodeDriver } from '../storage/nodeDriver';
import { createProject, type Project } from '../storage/project';
import { makeTestFolder, type TestFolder } from '../storage/testFolder';
import { emptyTrashMessage, folderTooDeep, northClash, restoreChanges, trashItems } from '../../features/trash/trash';
import { recordsTypeIndexed } from '../model/recordIndex';
import { apply, loadRecords, log, undo, type Change } from './ops';
import { canMoveFolder, fileToFolder, moveFolder, newFolder, newFolderRefusal, openDepartmentFolder, renameFolder, restoreFolder, restoresTooDeep, trashFolder } from './folderEdits';

// Folders (D.7 part 1, docs/SBD_FORMAT.md, Folders): a department's root made the first time it's opened, never twice;
// two roots read by the tie-break; a folder made, renamed and moved within the tree (never into itself, never deeper
// than 32 over the whole moved subtree); sent to the Trash with the folders below it and their files in one op group,
// which undo and Restore bring back whole; a file whose folder is in the Trash brings its folders back; a broken chain
// reads as no department. Made-up project: Harbor Lights.

const at = '2026-12-12T10:00:00.000Z';
const record = (id: string, type: SbdRecord['type'], parentId: string | null, props: Props = {}, extra: Partial<SbdRecord> = {}): SbdRecord => ({
  id,
  type,
  parentId,
  sortKey: id,
  props,
  trashedAt: null,
  trashedBy: null,
  createdAt: at,
  updatedAt: at,
  ...extra,
});
const recordsOf = (...list: SbdRecord[]) => Object.fromEntries(list.map((r) => [r.id, r]));
const project = record('p', 'project', null, { name: 'Harbor Lights' });

/** A chain of `n` folders under the project, f1 at the top, f<n> deepest. */
function chain(n: number): SbdRecord[] {
  return Array.from({ length: n }, (_, i) => record(`f${String(i + 1)}`, 'folder', i === 0 ? 'p' : `f${String(i)}`, { name: `Level ${String(i + 1)}` }));
}

describe('folders, read from the records', () => {
  it('picks a department’s root of two by created_at, then id; the other reads as a folder under it', () => {
    const early = record('zz', 'folder', 'p', { name: null, department: 'camera' }, { createdAt: '2026-12-01T00:00:00.000Z' });
    const late = record('aa', 'folder', 'p', { name: null, department: 'camera' }, { createdAt: '2026-12-02T00:00:00.000Z' });
    const records = recordsOf(project, early, late);
    expect(departmentRoot(records, 'p', 'camera')?.id).toBe('zz');
    expect(folderParentId(records, 'p', late)).toBe('zz');
    expect(folderParentId(records, 'p', early)).toBe('p');
    expect(folderTree(records, 'p').map(({ folder, depth }) => [folder.id, depth])).toEqual([
      ['zz', 1],
      ['aa', 2],
    ]);
    // Same time: by id.
    const twin = record('ab', 'folder', 'p', { name: null, department: 'camera' }, { createdAt: '2026-12-01T00:00:00.000Z' });
    expect(departmentRoot(recordsOf(project, early, twin), 'p', 'camera')?.id).toBe('ab');
    // A root reads as its department; a root of a department this version doesn't know is one of the project's own.
    expect(folderTitle('p', early)).toBe('Camera');
    const unknown = record('u', 'folder', 'p', { name: 'Drones', department: 'drones' });
    expect(folderDepartment(recordsOf(project, unknown), 'p', 'u')).toBeNull();
    expect(folderTitle('p', unknown)).toBe('Drones');
  });

  it('reads a broken chain as no department and a file in it as in no folder: a parent that isn’t a folder, a loop, past 32', () => {
    const scene = record('sc1', 'scene', 'p', { number: '1' });
    const underScene = record('x', 'folder', 'sc1', { name: 'Odd' });
    const loopA = record('la', 'folder', 'lb', { name: 'A' });
    const loopB = record('lb', 'folder', 'la', { name: 'B' });
    const deep = chain(MAX_FOLDER_DEPTH + 1);
    const file = (id: string, folderId: string) => record(id, 'media', 'p', { kind: 'pdf', source_name: `${id}.pdf`, folder_id: folderId });
    const records = recordsOf(project, scene, underScene, loopA, loopB, ...deep, file('m1', 'x'), file('m2', 'la'), file('m3', `f${String(MAX_FOLDER_DEPTH + 1)}`), file('m4', 'f32'));
    for (const id of ['x', 'la', `f${String(MAX_FOLDER_DEPTH + 1)}`]) {
      expect(folderChain(records, 'p', id), id).toBeNull();
      expect(folderDepartment(records, 'p', id), id).toBeNull();
    }
    for (const id of ['m1', 'm2', 'm3']) expect(fileFolderId(records, 'p', records[id] as SbdRecord), id).toBeNull();
    expect(fileFolderId(records, 'p', records.m4 as SbdRecord)).toBe('f32');
    expect(folderDepth(records, 'p', 'f32')).toBe(32);
    // A folder in the Trash, or a record that isn't a folder, holds no file either.
    const gone = record('g', 'folder', 'p', { name: 'Gone' }, { trashedAt: at, trashedBy: 'local' });
    const withGone = recordsOf(project, gone, scene, file('m5', 'g'), file('m6', 'sc1'), file('m7', 'nowhere'));
    for (const id of ['m5', 'm6', 'm7']) expect(fileFolderId(withGone, 'p', withGone[id] as SbdRecord), id).toBeNull();
  });
});

describe('folder edits', () => {
  it('makes a department’s root the first time it’s opened, never twice, and brings one back from the Trash', () => {
    const made = openDepartmentFolder(recordsOf(project), 'p', 'wardrobe', { id: 'w1' });
    expect(made).toEqual([{ kind: 'create', record: { id: 'w1', type: 'folder', parentId: 'p', sortKey: expect.any(String) as string, props: { name: null, department: 'wardrobe' } } }]);
    const root = record('w1', 'folder', 'p', { name: null, department: 'wardrobe' });
    expect(openDepartmentFolder(recordsOf(project, root), 'p', 'wardrobe')).toEqual([]);
    // Another department's folder is its own.
    expect(openDepartmentFolder(recordsOf(project, root), 'p', 'camera', { id: 'c1' })).toHaveLength(1);
    const trashed = { ...root, trashedAt: at, trashedBy: 'local' };
    expect(openDepartmentFolder(recordsOf(project, trashed), 'p', 'wardrobe')).toEqual([{ kind: 'restore', id: 'w1' }]);
  });

  it('makes a folder with a name of 1 to 200 characters, under the project or a folder, within 32 deep', () => {
    const records = recordsOf(project, ...chain(MAX_FOLDER_DEPTH));
    expect(newFolder(records, 'p', 'p', '  Permits  ', 'n1')).toMatchObject([{ kind: 'create', record: { id: 'n1', type: 'folder', parentId: 'p', props: { name: 'Permits' } } }]);
    expect(newFolder(records, 'p', 'f31', 'Deepest', 'n2')).toHaveLength(1);
    expect(newFolder(records, 'p', 'f32', 'Too deep')).toEqual([]);
    expect(newFolder(records, 'p', 'p', '   ')).toEqual([]);
    expect(newFolder(records, 'p', 'p', 'x'.repeat(201))).toEqual([]);
    expect(newFolder(records, 'p', 'p', 'é'.repeat(200))).toHaveLength(1);
    // Never under something that isn't a live folder.
    expect(newFolder(recordsOf(project, record('sc1', 'scene', 'p')), 'p', 'sc1', 'Odd')).toEqual([]);
  });

  it('renames a folder by an update of its name, never a root', () => {
    const root = record('c1', 'folder', 'p', { name: null, department: 'camera' });
    const lenses = record('l1', 'folder', 'c1', { name: 'Lenses' });
    const records = recordsOf(project, root, lenses);
    expect(renameFolder(records, 'p', 'l1', ' Lens tests ')).toEqual([{ kind: 'update', id: 'l1', set: { name: 'Lens tests' } }]);
    expect(renameFolder(records, 'p', 'l1', 'Lenses')).toEqual([]);
    expect(renameFolder(records, 'p', 'l1', '')).toEqual([]);
    expect(renameFolder(records, 'p', 'c1', 'Mine')).toEqual([]);
  });

  it('moves a folder within the tree, never a root, into itself or below it, nor past 32 deep over the whole subtree', () => {
    const root = record('c1', 'folder', 'p', { name: null, department: 'camera' });
    const a = record('a', 'folder', 'p', { name: 'A' });
    const b = record('b', 'folder', 'a', { name: 'B' });
    const c = record('c', 'folder', 'b', { name: 'C' });
    const records = recordsOf(project, root, a, b, c);
    expect(moveFolder(records, 'p', 'a', 'c1')).toEqual([{ kind: 'move', id: 'a', parentId: 'c1', sortKey: expect.any(String) as string }]);
    expect(moveFolder(records, 'p', 'a', 'a')).toEqual([]);
    expect(moveFolder(records, 'p', 'a', 'c')).toEqual([]);
    expect(moveFolder(records, 'p', 'c1', 'a')).toEqual([]);
    expect(moveFolder(records, 'p', 'c', 'p')).toHaveLength(1);
    // Where it is already: nothing.
    expect(moveFolder(records, 'p', 'b', 'a')).toEqual([]);
    // A folder 30 deep can't take a subtree 3 deep (30 + 3 > 32); 29 deep can.
    const deep = chain(30);
    const tall = recordsOf(project, ...deep, a, b, c);
    expect(canMoveFolder(tall, 'p', 'a', 'f30')).toBe(false);
    expect(moveFolder(tall, 'p', 'a', 'f30')).toEqual([]);
    expect(canMoveFolder(tall, 'p', 'a', 'f29')).toBe(true);
    // The subtree alone, 2 deep from b, fits under f30.
    expect(canMoveFolder(tall, 'p', 'b', 'f30')).toBe(true);
  });

  it('puts a file in a folder, or takes it out, by its folder_id', () => {
    const f = record('f', 'folder', 'p', { name: 'Permits' });
    const pdf = record('m', 'media', 'p', { kind: 'pdf', source_name: 'Pier permit.pdf' });
    const picture = record('pic', 'media', 'p', { kind: 'image' });
    const records = recordsOf(project, f, pdf, picture);
    expect(fileToFolder(records, 'p', 'm', 'f')).toEqual([{ kind: 'update', id: 'm', set: { folder_id: 'f' } }]);
    expect(fileToFolder(records, 'p', 'pic', 'f')).toEqual([]);
    expect(fileToFolder(records, 'p', 'm', 'nowhere')).toEqual([]);
    const filed = recordsOf(project, f, { ...pdf, props: { ...pdf.props, folder_id: 'f' } });
    expect(fileToFolder(filed, 'p', 'm', null)).toEqual([{ kind: 'update', id: 'm', unset: ['folder_id'] }]);
    expect(fileToFolder(filed, 'p', 'm', 'f')).toEqual([]);
  });
});

describe('folders in the Trash, through ops', () => {
  let dir: TestFolder;
  let harbor: Project;
  beforeEach(async () => {
    dir = makeTestFolder();
    harbor = await createProject(dir.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
  });
  afterEach(async () => {
    await harbor.close();
    dir.remove();
  });

  const records = async () => Object.fromEntries((await loadRecords(harbor.file)).map((r) => [r.id, r]));
  const create = (id: string, type: SbdRecord['type'], parentId: string, props: Props): Change => ({ kind: 'create', record: { id, type, parentId, sortKey: id, props } });

  /** Wardrobe's root, a folder in it with a subfolder, a PDF and a link in them, and a PDF filed nowhere. */
  async function fill(): Promise<string> {
    const p = harbor.projectId;
    await apply(harbor.file, openDepartmentFolder(await records(), p, 'wardrobe', { id: 'w' }), { now: () => new Date(at) });
    await apply(
      harbor.file,
      [
        create('fit', 'folder', 'w', { name: 'Fittings' }),
        create('day1', 'folder', 'fit', { name: 'Day 1' }),
        create('m1', 'media', p, { kind: 'pdf', file: 'a'.repeat(64), source_name: 'Sizes.pdf', byte_size: 10, folder_id: 'fit' }),
        create('m2', 'media', p, { kind: 'link', url: 'https://example.com/coat', title: 'Coat', folder_id: 'day1' }),
        create('m3', 'media', p, { kind: 'pdf', file: 'b'.repeat(64), source_name: 'Loose.pdf', byte_size: 10 }),
      ],
      { now: () => new Date('2026-12-12T10:01:00.000Z') },
    );
    return p;
  }

  it('sends a folder, its subfolders and their files to the Trash in one op group; undo brings it all back', async () => {
    const p = await fill();
    const before = (await log(harbor.file)).length;
    const changes = trashFolder(await records(), p, 'fit');
    expect(changes.map((c) => (c.kind === 'trash' ? c.id : '')).sort()).toEqual(['day1', 'fit', 'm1', 'm2']);
    await apply(harbor.file, changes, { author: 'Robin Vale', now: () => new Date('2026-12-12T10:02:00.000Z') });
    expect((await log(harbor.file)).length).toBe(before + 1);
    const gone = await records();
    const stamps = ['fit', 'day1', 'm1', 'm2'].map((id) => [gone[id]?.trashedAt, gone[id]?.trashedBy]);
    expect(new Set(stamps.map((s) => JSON.stringify(s))).size).toBe(1);
    expect(stamps[0]?.[0]).not.toBeNull();
    expect(gone.m3?.trashedAt).toBeNull();
    expect(gone.w?.trashedAt).toBeNull();
    // The Trash lists the folder alone: what went with it comes back with it.
    expect(trashItems(gone, p).map((item) => [item.kind, item.name])).toEqual([['folder', 'Fittings (with 3 files and folders)']]);
    await undo(harbor.file, { now: () => new Date('2026-12-12T10:03:00.000Z') });
    const back = await records();
    for (const id of ['fit', 'day1', 'm1', 'm2']) expect(back[id]?.trashedAt, id).toBeNull();
  });

  it('restores a folder with what went with it, not what was deleted before', async () => {
    const p = await fill();
    await apply(harbor.file, [{ kind: 'trash', id: 'm2' }], { now: () => new Date('2026-12-12T10:02:00.000Z') });
    await apply(harbor.file, trashFolder(await records(), p, 'fit'), { now: () => new Date('2026-12-12T10:03:00.000Z') });
    const restore = restoreChanges(await records(), p, 'fit');
    expect(restore.map((c) => (c.kind === 'restore' ? c.id : '')).sort()).toEqual(['day1', 'fit', 'm1']);
    await apply(harbor.file, restore, { now: () => new Date('2026-12-12T10:04:00.000Z') });
    const back = await records();
    for (const id of ['fit', 'day1', 'm1']) expect(back[id]?.trashedAt, id).toBeNull();
    expect(back.m2?.trashedAt).not.toBeNull();
  });

  it('brings back the folders above a file, or a folder, whose folder is in the Trash, each with its whole step', async () => {
    const p = await fill();
    // The link went on its own first, then its folder's parent with the rest.
    await apply(harbor.file, [{ kind: 'trash', id: 'm2' }], { now: () => new Date('2026-12-12T10:02:00.000Z') });
    await apply(harbor.file, trashFolder(await records(), p, 'fit'), { now: () => new Date('2026-12-12T10:03:00.000Z') });
    const gone = await records();
    // Listed on its own: it didn't go with its folder.
    expect(trashItems(gone, p).map((item) => item.kind).sort()).toEqual(['attachment', 'folder']);
    expect(fileFolderId(gone, p, gone.m2 as SbdRecord)).toBeNull();
    const restore = restoreChanges(gone, p, 'm2');
    expect(restore).toEqual([
      { kind: 'restore', id: 'fit' },
      { kind: 'restore', id: 'day1' },
      { kind: 'restore', id: 'm1' },
      { kind: 'restore', id: 'm2' },
    ]);
    await apply(harbor.file, restore, { now: () => new Date('2026-12-12T10:04:00.000Z') });
    const back = await records();
    expect(fileFolderId(back, p, back.m2 as SbdRecord)).toBe('day1');
    // m1 went with fit: the whole step comes back, as a frame brings its scene back whole.
    expect(back.m1?.trashedAt).toBeNull();
    // A folder whose parent is in the Trash brings the parent back too.
    await apply(harbor.file, trashFolder(await records(), p, 'fit'), { now: () => new Date('2026-12-12T10:05:00.000Z') });
    const again = await records();
    expect(restoreFolder(again, p, 'day1').slice(0, 1)).toEqual([{ kind: 'restore', id: 'fit' }]);
  });
});

describe('the break-it review’s probes (D.7 part 1)', () => {
  const gone = (r: SbdRecord, stamp = at): SbdRecord => ({ ...r, trashedAt: stamp, trashedBy: 'Robin Vale' });

  it('M2: a move counts the folders in the Trash below the moved one, and a restore never brings one back past 32', () => {
    // P › D › E with D (and E with it) in the Trash; P moved under a chain 30 deep would put E at 33 once restored.
    const deep = chain(30);
    const p = record('P', 'folder', 'p', { name: 'P' });
    const d = gone(record('D', 'folder', 'P', { name: 'D' }));
    const e = gone(record('E', 'folder', 'D', { name: 'E' }));
    const records = recordsOf(project, ...deep, p, d, e);
    expect(canMoveFolder(records, 'p', 'P', 'f30')).toBe(false);
    expect(moveFolder(records, 'p', 'P', 'f30')).toEqual([]);
    expect(canMoveFolder(records, 'p', 'P', 'f29')).toBe(true);
    // A file made before that check, or by hand: P already 31 deep with D and E in the Trash. Restoring D is refused.
    const moved = recordsOf(project, ...deep, { ...p, parentId: 'f30' }, d, e);
    expect(restoreFolder(moved, 'p', 'D').map((c) => (c.kind === 'restore' ? c.id : ''))).toEqual(['D', 'E']);
    expect(restoresTooDeep(moved, 'p', restoreFolder(moved, 'p', 'D'))).toBe(true);
    expect(restoreChanges(moved, 'p', 'D')).toEqual([]);
    expect(folderTooDeep(moved, 'p', 'D')).toBe(true);
    // One level higher, it comes back.
    const fits = recordsOf(project, ...deep, { ...p, parentId: 'f29' }, d, e);
    expect(folderTooDeep(fits, 'p', 'D')).toBe(false);
    expect(restoreChanges(fits, 'p', 'D')).toHaveLength(2);
  });

  it('M3: never makes a department’s root in a department’s copy', () => {
    expect(openDepartmentFolder(recordsOf(project), 'p', 'wardrobe', { inCopy: true })).toEqual([]);
    const trashed = gone(record('w1', 'folder', 'p', { name: null, department: 'wardrobe' }));
    expect(openDepartmentFolder(recordsOf(project, trashed), 'p', 'wardrobe', { inCopy: true })).toEqual([]);
    expect(openDepartmentFolder(recordsOf(project), 'p', 'wardrobe', { inCopy: false, id: 'w2' })).toHaveLength(1);
  });

  it('M4: reads every folder through one index made once per records object, however many rows ask', () => {
    const folders = Array.from({ length: 300 }, (_, i) => record(`x${String(i)}`, 'folder', i < 30 ? 'p' : `x${String(i % 30)}`, { name: `Folder ${String(i)}` }));
    const files = Array.from({ length: 300 }, (_, i) => record(`m${String(i)}`, 'media', 'p', { kind: 'pdf', source_name: `${String(i)}.pdf`, folder_id: `x${String(i)}` }));
    const records = recordsOf(project, ...folders, ...files);
    const made = folderIndexesMade();
    const typed = recordsTypeIndexed();
    // What the Assets tile reads on one render: the tree, the places, each row's count and moves, each file's folder.
    const places = folderPlaces(records, 'p');
    for (const { folder } of folderTree(records, 'p')) {
      folderFileCount(records, 'p', folder.id);
      for (const place of places) canMoveFolder(records, 'p', folder.id, place.id);
    }
    for (const file of files) fileFolderId(records, 'p', file);
    expect(folderIndexesMade() - made).toBe(1);
    expect(recordsTypeIndexed() - typed).toBe(1);
    expect(places).toHaveLength(301);
    expect(folderFileCount(records, 'p', 'x0')).toBe(1);
    // An edit: a new records object, one index more, never one per row.
    const edited = { ...records, x0: { ...records.x0, props: { name: 'Renamed' } } as SbdRecord };
    folderTree(edited, 'p');
    folderPlaces(edited, 'p');
    for (const file of files) fileFolderId(edited, 'p', file);
    expect(folderIndexesMade() - made).toBe(2);
  });

  it('L1: restores a second root that went with the first, read as the tree reads it', () => {
    const first = gone(record('r1', 'folder', 'p', { name: null, department: 'art' }, { createdAt: '2026-12-01T00:00:00.000Z' }));
    const second = gone(record('r2', 'folder', 'p', { name: null, department: 'art' }, { createdAt: '2026-12-02T00:00:00.000Z' }));
    const inside = gone(record('in', 'folder', 'r1', { name: 'Swatches' }));
    const records = recordsOf(project, first, second, inside);
    expect(restoreFolder(records, 'p', 'in').map((c) => (c.kind === 'restore' ? c.id : ''))).toEqual(['r1', 'in', 'r2']);
    expect(restoreFolder(records, 'p', 'r1').map((c) => (c.kind === 'restore' ? c.id : ''))).toEqual(['r1', 'in', 'r2']);
    // The second root, live, sits under the first: restoring the first's step from below it brings the first back.
    const live = recordsOf(project, first, { ...second, trashedAt: null, trashedBy: null }, inside);
    expect(restoreFolder(live, 'p', 'in').map((c) => (c.kind === 'restore' ? c.id : ''))).toEqual(['r1', 'in']);
  });

  it('L5: lists the Trash and answers a restore in a file whose parents loop', () => {
    const a = gone(record('la', 'folder', 'lb', { name: 'A' }));
    const b = gone(record('lb', 'folder', 'la', { name: 'B' }));
    const pdf = gone(record('lm', 'media', 'la', { kind: 'pdf', source_name: 'Loop.pdf', folder_id: 'la' }));
    const records = recordsOf(project, a, b, pdf);
    expect(trashItems(records, 'p')).toEqual([]);
    expect(northClash(records, 'la')).toBe(false);
    expect(folderTooDeep(records, 'p', 'la')).toBe(false);
    expect(restoreChanges(records, 'p', 'lm').length).toBeGreaterThan(0);
  });

  it('L6: says why a folder can’t be made: its name, or 32 deep', () => {
    const records = recordsOf(project, ...chain(MAX_FOLDER_DEPTH));
    expect(newFolderRefusal(records, 'p', 'f32', 'Too deep')).toBe('depth');
    expect(newFolderRefusal(records, 'p', 'p', ' ')).toBe('name');
    expect(newFolderRefusal(records, 'p', 'nowhere', 'Odd')).toBe('place');
    expect(newFolderRefusal(records, 'p', 'f31', 'Fits')).toBeNull();
  });

  it('L11: counts a folder’s files the tile lists, and brings a filed PDF back by its own rule', () => {
    const f = record('f', 'folder', 'p', { name: 'Permits' });
    const pier = record('loc', 'location', 'p', { name: 'Pier 9' });
    const onPier = record('m1', 'media', 'loc', { kind: 'pdf', source_name: 'Pier permit.pdf', folder_id: 'f' });
    const onProject = record('m2', 'media', 'p', { kind: 'pdf', source_name: 'Insurance.pdf', folder_id: 'f' });
    expect(folderFileCount(recordsOf(project, f, pier, onPier, onProject), 'p', 'f')).toBe(2);
    // The pier in the Trash: its PDF isn't listed, so it isn't counted.
    const pierGone = gone(pier, '2026-12-12T09:00:00.000Z');
    expect(folderFileCount(recordsOf(project, f, pierGone, onPier, onProject), 'p', 'f')).toBe(1);
    // The folder to the Trash with both, then restored: the pier's PDF comes back with its location, as a location's
    // file does on its own.
    const records = recordsOf(project, gone(f), pierGone, gone(onPier), gone(onProject));
    expect(restoreChanges(records, 'p', 'f')).toEqual([
      { kind: 'restore', id: 'f' },
      { kind: 'restore', id: 'loc' },
      { kind: 'restore', id: 'm1' },
      { kind: 'restore', id: 'm2' },
    ]);
  });

  it('L3: the Empty Trash confirm and a folder’s row count what a folder holds', () => {
    const f = gone(record('f', 'folder', 'p', { name: 'Permits' }));
    const sub = gone(record('s', 'folder', 'f', { name: 'Old' }));
    const pdf = gone(record('m', 'media', 'p', { kind: 'pdf', source_name: 'Permit.pdf', folder_id: 's' }));
    const records = recordsOf(project, f, sub, pdf);
    const rows = trashItems(records, 'p');
    expect(rows.map((row) => row.name)).toEqual(['Permits (with 2 files and folders)']);
    expect(emptyTrashMessage(records, rows.length)).toContain('The folders among them hold 2 more files and folders, deleted with them.');
    expect(emptyTrashMessage(recordsOf(project, gone(record('g', 'folder', 'p', { name: 'Empty' }))), 1)).not.toContain('folders among them');
  });
});
