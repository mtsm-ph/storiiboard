import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { imagePrompt, projectLook } from '../../core/model/imagePrompt';
import type { Props } from '../../core/model/record';
import { nodeDriver } from '../../core/storage/nodeDriver';
import { createProject, type Project } from '../../core/storage/project';
import { makeTestFolder, type TestFolder } from '../../core/storage/testFolder';
import { changeLabel, fieldChanges } from '../../features/history/summary';
import { addShot } from '../../features/storyboard/board';
import { createProjectStore } from '../projectStore';
import { detailsEdit } from './ProjectHome';

// The look line (7.9, Phase 7 decision 12): typed once in Project details, an op with History, and the end of every
// frame's image prompt.

let folder: TestFolder;
let project: Project;
const store = createProjectStore();
beforeEach(async () => {
  folder = makeTestFolder();
  project = await createProject(folder.path('Bey County.sbd'), { driver: nodeDriver, backups: false });
  await store.getState().open(project);
});
afterEach(async () => {
  await store.getState().close();
  folder.remove();
});

describe('the project’s look line', () => {
  it('is one op, undone with ⌘Z, named in History, and ends every frame’s prompt', async () => {
    const id = project.projectId;
    await store.getState().apply([{ kind: 'create', record: { id: 'sc1', type: 'scene', parentId: id, sortKey: 'V', props: { number: '1' } } }]);
    const added = addShot(store.getState().records, id, 'sc1');
    await store.getState().apply(added.changes);
    // As Project details applies it (ProjectDetailsFields through ProjectHome).
    const change = (build: (props: Props) => Props) => store.getState().applyWith((now) => ({ changes: detailsEdit(now, id, build) }));
    const before = store.getState().records[id];
    await change(() => ({ look: 'Kodak Vision3 500T, soft halation; avoid lens flares.' }));
    const after = store.getState().records[id];
    expect(projectLook(after?.props)).toBe('Kodak Vision3 500T, soft halation; avoid lens flares.');
    expect(imagePrompt(store.getState().records, id, added.shotId)).toBe('16:9 frame. Look: Kodak Vision3 500T, soft halation; avoid lens flares.');
    if (!before || !after) throw new Error('no project');
    expect(fieldChanges(before, after).map((c) => changeLabel(c))).toEqual(['look line']);
    // The same text again writes no step.
    const steps = (await project.file.query('SELECT count(*) AS n FROM op_groups'))[0]?.n;
    await change(() => ({ look: 'Kodak Vision3 500T, soft halation; avoid lens flares.' }));
    expect((await project.file.query('SELECT count(*) AS n FROM op_groups'))[0]?.n).toBe(steps);
    await store.getState().undo();
    expect(projectLook(store.getState().records[id]?.props)).toBe('');
    expect(imagePrompt(store.getState().records, id, added.shotId)).toBe('16:9 frame.');
  });
});
