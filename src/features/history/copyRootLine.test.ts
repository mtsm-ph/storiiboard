import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { projectStore } from '../../app/projectStore';
import { setLocale } from '../../core/i18n';
import { departmentRoot } from '../../core/model/folder';
import { opsOfGroups } from '../../core/ops/ops';
import { nodeDriver } from '../../core/storage/nodeDriver';
import { createProject, type Project } from '../../core/storage/project';
import { makeTestFolder, type TestFolder } from '../../core/storage/testFolder';
import { makeCopyRoots } from '../export/copyRoots';
import { loadSteps, stepRecords, undoRedoLines } from './steps';
import { lineText } from './summary';

// A department's root made for a copy (docs/SBD_FORMAT.md, Sharing, "its History step"): its own group kind,
// `copy_root`, an edit on the stacks, worded "Made the Assets folder of Wardrobe for a copy" in History and on the top
// bar's Undo; Restore to a point and Bring back work across it. And a kind this version doesn't know (as an older
// version reads `copy_root`): "a step", which ⌘Z still takes back. Made-up names: Harbor Lights.

let folder: TestFolder;
let project: Project;

beforeEach(async () => {
  setLocale('en');
  folder = makeTestFolder();
  project = await createProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
  await projectStore.getState().open(project);
  await projectStore.getState().apply([{ kind: 'create', record: { id: 'sc4', type: 'scene', parentId: project.projectId, sortKey: 'V', props: { number: '4' } } }]);
});

afterEach(async () => {
  setLocale('en');
  await projectStore.getState().close();
  folder.remove();
});

const records = () => projectStore.getState().records;
const wardrobeRoot = () => departmentRoot(records(), project.projectId, 'wardrobe');
/** The newest op group, as stored. */
const newest = async () => {
  const [row] = await project.file.query('SELECT id, kind, undo_top FROM op_groups ORDER BY seq DESC LIMIT 1');
  return { id: String(row?.id), kind: String(row?.kind), undoTop: row?.undo_top === null ? null : String(row?.undo_top) };
};
/** History's lines, newest first. */
const lines = async () => (await loadSteps(project.file, Number.MAX_SAFE_INTEGER)).steps.map((s) => lineText(s.line));
const undoLine = async () => {
  const { undo } = await undoRedoLines(project.file);
  return undo && lineText(undo);
};

describe('a root made for a copy (copy_root)', () => {
  it('is a group of its own kind, worded with its department in History and on the Undo line; ⌘Z takes it, then the step before', async () => {
    expect(await makeCopyRoots(project.projectId, ['wardrobe'])).toEqual({ made: ['wardrobe'], restored: [] });
    const step = await newest();
    // An edit on the stacks: the top of the undo stack itself.
    expect(step).toEqual({ id: step.id, kind: 'copy_root', undoTop: step.id });
    expect((await lines())[0]).toBe('Made the Assets folder of Wardrobe for a copy');
    expect(await undoLine()).toBe('Made the Assets folder of Wardrobe for a copy');
    await projectStore.getState().undo();
    expect(wardrobeRoot()).toBeUndefined();
    expect(records().sc4).toBeDefined();
    expect((await lines())[0]).toBe('Undid: Made the Assets folder of Wardrobe for a copy');
    await projectStore.getState().undo();
    expect(records().sc4).toBeUndefined();
    await projectStore.getState().redo();
    await projectStore.getState().redo();
    expect(wardrobeRoot()).toBeDefined();
    expect((await lines())[0]).toBe('Redid: Made the Assets folder of Wardrobe for a copy');
    setLocale('es');
    expect((await lines())[0]).toBe('Se rehízo: Se creó la carpeta de Recursos de Vestuario para una copia');
  });

  it('empties ⌘⇧Z’s stack as an edit does', async () => {
    await projectStore.getState().apply([{ kind: 'update', id: 'sc4', set: { number: '5' } }]);
    await projectStore.getState().undo();
    expect((await undoRedoLines(project.file)).redo).not.toBeNull();
    await makeCopyRoots(project.projectId, ['wardrobe']);
    expect((await undoRedoLines(project.file)).redo).toBeNull();
  });

  it('says a root brought back from the Trash for a copy as restored, in English and Spanish', async () => {
    await makeCopyRoots(project.projectId, ['wardrobe']);
    await projectStore.getState().apply([{ kind: 'trash', id: wardrobeRoot()?.id ?? '' }]);
    expect(await makeCopyRoots(project.projectId, ['wardrobe'])).toEqual({ made: [], restored: ['wardrobe'] });
    expect((await newest()).kind).toBe('copy_root');
    expect((await lines())[0]).toBe('Restored the Assets folder of Wardrobe from the Trash for a copy');
    setLocale('es');
    expect((await lines())[0]).toBe('Se restauró de la Papelera la carpeta de Recursos de Vestuario para una copia');
    expect(await undoLine()).toBe('Se restauró de la Papelera la carpeta de Recursos de Vestuario para una copia');
  });

  it('lets Restore go to a point before it, and Bring back take that restore back', async () => {
    const before = await newest();
    await makeCopyRoots(project.projectId, ['wardrobe']);
    expect(await projectStore.getState().restoreTo(before.id)).toBe(true);
    expect(wardrobeRoot()).toBeUndefined();
    const restore = await newest();
    expect(restore.kind).toBe('restore');
    const [restored, made, first] = await lines();
    expect(made).toBe('Made the Assets folder of Wardrobe for a copy');
    expect(restored).toBe(`Restored the project to: ${first ?? ''}`);
    expect(await projectStore.getState().bringBack(restore.id)).not.toBeNull();
    expect(wardrobeRoot()).toBeDefined();
  });

  it('lets Bring back take back the undo of it', async () => {
    await makeCopyRoots(project.projectId, ['wardrobe']);
    await projectStore.getState().undo();
    const undone = await newest();
    expect(wardrobeRoot()).toBeUndefined();
    const brought = await projectStore.getState().bringBack(undone.id);
    expect(brought).not.toBeNull();
    expect(wardrobeRoot()).toBeDefined();
    expect((await lines())[0]).toBe('Brought back: Made the Assets folder of Wardrobe for a copy');
  });

  it('reads a restored root’s ops as an edit’s once the root is deleted for good: its own words, shown as done, never unsure', async () => {
    await makeCopyRoots(project.projectId, ['wardrobe']);
    const root = wardrobeRoot()?.id ?? '';
    await projectStore.getState().apply([{ kind: 'trash', id: root }]);
    await makeCopyRoots(project.projectId, ['wardrobe']);
    const step = await newest();
    // Empty Trash deletes no folder for good as built (TRASHED_BY_PEOPLE, src/core/ops/ops.ts): the root goes with a
    // trashed scene through the purge's own `alsoPurge`, so the reader meets a root's emptied writes as an older file can.
    await projectStore.getState().apply([{ kind: 'trash', id: root }, { kind: 'trash', id: 'sc4' }]);
    expect(await projectStore.getState().emptyTrash(undefined, () => [root])).not.toBeNull();
    expect(records()[root]).toBeUndefined();
    // The op Empty Trash emptied can't name the department any more.
    const shown = (await loadSteps(project.file, Number.MAX_SAFE_INTEGER)).steps.find((s) => s.group.id === step.id);
    expect(shown && lineText(shown.line)).toBe('Made an Assets folder for a copy');
    // Shown as done, never unsure: the step moves nothing whose place a purge could hide, and its restore counts as
    // bringing the root back (copy_root joins `edit` in steps.ts's lists), so the root isn't one it wrote in the Trash.
    const ops = await opsOfGroups(project.file, [step.id]);
    const { unsure, trashed } = await stepRecords(project.file, new Map([[step.id, ops]]));
    expect(unsure.has(step.id)).toBe(false);
    expect(trashed.get(step.id)).toBeUndefined();
  });

  it('stays an edit when the folder opens in Assets for the first time', async () => {
    const { openDepartmentFolder } = await import('../../core/ops/folderEdits');
    await projectStore.getState().apply(openDepartmentFolder(records(), project.projectId, 'wardrobe'));
    expect((await newest()).kind).toBe('edit');
    expect((await lines())[0]).not.toContain('for a copy');
  });
});

describe('a group of a kind this version doesn’t know (an older version reading copy_root)', () => {
  it('is worded “a step”, and ⌘Z takes back its ops from its stored undo_top', async () => {
    await projectStore.getState().apply([{ kind: 'create', record: { id: 'f1', type: 'folder', parentId: project.projectId, sortKey: 'f', props: { name: null, department: 'art' } } }]);
    const step = await newest();
    await project.file.tx([{ sql: 'UPDATE op_groups SET kind = ? WHERE id = ?', params: ['made_up_kind', step.id] }]);
    expect((await lines())[0]).toBe('a step');
    expect(await undoLine()).toBe('a step');
    await projectStore.getState().undo();
    expect((await project.file.query("SELECT id FROM records WHERE id = 'f1'")).length).toBe(0);
    expect((await lines())[0]).toBe('Undid: a step');
    setLocale('es');
    expect((await lines())[0]).toBe('Se deshizo: un paso');
  });
});
