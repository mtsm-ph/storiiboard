import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SbdRecord } from '../model/record';
import { nodeDriver } from '../storage/nodeDriver';
import { createProject, type Project } from '../storage/project';
import { makeTestFolder, type TestFolder } from '../storage/testFolder';
import { frameNoteChange } from './departmentStatusEdits';
import { apply, loadRecords, log, undo } from './ops';

// A department's note on a frame as the Inspector commits it (D.3d): one op group per committed edit, written to the
// file, and one undo takes it back. Made-up project: Harbor Lights.

let folder: TestFolder;
let project: Project;

beforeEach(async () => {
  folder = makeTestFolder();
  project = await createProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
  await apply(project.file, [
    { kind: 'create', record: { id: 'sc1', type: 'scene', parentId: project.projectId, sortKey: 'a', props: { number: '1', name: 'DECK' } } },
    { kind: 'create', record: { id: 'f1', type: 'shot', parentId: 'sc1', sortKey: 'a', props: { number: '1A', department_status: { camera: { done: true } } } } },
  ]);
});

afterEach(async () => {
  await project.close().catch(() => undefined);
  folder.remove();
});

const records = async (): Promise<Record<string, SbdRecord>> => Object.fromEntries((await loadRecords(project.file)).map((r) => [r.id, r]));

describe('a department’s note typed in the Inspector', () => {
  it('is one op group per commit, and undo takes each back in turn', async () => {
    const groups = (await log(project.file)).length;
    await apply(project.file, frameNoteChange(await records(), 'f1', 'wardrobe', 'Rain coat'));
    await apply(project.file, frameNoteChange(await records(), 'f1', 'wardrobe', 'Rain coat over the dress'));
    expect((await log(project.file)).length).toBe(groups + 2);
    expect((await records()).f1?.props.department_status).toEqual({ camera: { done: true }, wardrobe: { note: 'Rain coat over the dress' } });
    await undo(project.file);
    expect((await records()).f1?.props.department_status).toEqual({ camera: { done: true }, wardrobe: { note: 'Rain coat' } });
    await undo(project.file);
    expect((await records()).f1?.props.department_status).toEqual({ camera: { done: true } });
  });

  it('writes nothing when the note reads the same', async () => {
    await apply(project.file, frameNoteChange(await records(), 'f1', 'wardrobe', 'Hem'));
    expect(frameNoteChange(await records(), 'f1', 'wardrobe', '  Hem ')).toEqual([]);
  });
});
