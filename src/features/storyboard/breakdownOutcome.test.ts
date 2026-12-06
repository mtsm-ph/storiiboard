import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { projectStore } from '../../app/projectStore';
import { setLocale } from '../../core/i18n';
import { breakdownLines } from '../../core/model/breakdown';
import { breakdownChange, type BreakdownEdit } from '../../core/ops/breakdownEdits';
import { nodeDriver } from '../../core/storage/nodeDriver';
import { createProject, type Project } from '../../core/storage/project';
import { makeTestFolder, type TestFolder } from '../../core/storage/testFolder';
import { editOutcome, listNote, outcomeWords, putsBack } from './breakdownOutcome';

// What the scene's details do once a breakdown edit settles (7.7 rounds 2 and 3): a write the store refuses is `failed`
// and puts back what was typed; a refused change puts back the stored line; a list a newer version made says so in
// words. Made-up project: "Harbor Lights".

let folder: TestFolder;
let project: Project;
const SCENE = '40000000-0000-4000-8000-000000000001';

beforeEach(async () => {
  folder = makeTestFolder();
  project = await createProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
  await projectStore.getState().open(project);
  await projectStore.getState().apply([{ kind: 'create', record: { id: SCENE, type: 'scene', parentId: project.projectId, sortKey: 'a', props: { number: '4', breakdown_props: ['Rope'] } } }]);
});

afterEach(async () => {
  await projectStore.getState().close();
  folder.remove();
  setLocale('en');
});

/** The details' edit as InspectorTile makes it: worked out as it lands, then how it settled. */
async function settle(edit: BreakdownEdit) {
  const found = { problem: null as ReturnType<typeof breakdownChange>['problem'], writes: false };
  const written = await projectStore.getState().applyWith((records) => {
    const result = breakdownChange(records, SCENE, 'props', edit);
    found.problem = result.problem;
    found.writes = result.changes.length > 0;
    return { changes: result.changes };
  });
  return editOutcome(found.problem, found.writes, written);
}

describe('a breakdown edit, settled', () => {
  it('is written (null), and the field keeps what it shows', async () => {
    const outcome = await settle({ kind: 'add', text: 'Oar' });
    expect(outcome).toBeNull();
    expect(putsBack(outcome)).toBe(false);
    expect(outcomeWords(outcome)).toBeNull();
  });

  it('is failed when there was something to write and the store didn’t write it: the typed text comes back', async () => {
    // The edit worked out against the scene, then the project closed before it could land.
    const scene = projectStore.getState().records[SCENE];
    expect(scene).toBeDefined();
    const records = projectStore.getState().records;
    expect(breakdownChange(records, SCENE, 'props', { kind: 'add', text: 'Net' }).changes.length).toBeGreaterThan(0);
    await projectStore.getState().close();
    const written = await projectStore.getState().applyWith(() => ({ changes: breakdownChange(records, SCENE, 'props', { kind: 'add', text: 'Net' }).changes }));
    expect(written).toBe(false);
    const outcome = editOutcome(null, true, written);
    expect(outcome).toBe('failed');
    // The new-line field gets "Net" back; no words, since the refusal has said why.
    expect(putsBack(outcome)).toBe(true);
    expect(outcomeWords(outcome)).toBeNull();
    // Nothing to write and nothing written isn't a failure.
    expect(editOutcome(null, false, false)).toBeNull();
  });

  it('puts the stored line back in a changed field when the change is refused', async () => {
    await settle({ kind: 'add', text: 'Oar' });
    // "Oar" changed to "rope", which the list holds already: refused as a duplicate, the field shows "Oar" again.
    const outcome = await settle({ kind: 'change', index: 1, line: 'Oar', text: 'rope' });
    expect(outcome).toBe('duplicate');
    expect(putsBack(outcome)).toBe(true);
    expect(outcomeWords(outcome)).toBe('That line is on the list already.');
    expect(breakdownLines(projectStore.getState().records[SCENE]?.props ?? {}, 'props').lines).toEqual(['Rope', 'Oar']);
  });
});

describe('a breakdown list’s note', () => {
  it('says a list a newer version made can’t be edited here, in English and Spanish, instead of "None yet"', () => {
    const unreadable = breakdownLines({ breakdown_props: ['Rope', { text: 'Oar', done: true }] }, 'props');
    const empty = breakdownLines({}, 'props');
    const notList = breakdownLines({ breakdown_props: 'Rope' }, 'props');
    setLocale('en');
    expect(listNote(unreadable)).toBe('Made by a newer version; it can’t be edited here.');
    expect(listNote(notList)).toBe('Made by a newer version; it can’t be edited here.');
    expect(listNote(empty)).toBe('None yet');
    expect(listNote(breakdownLines({ breakdown_props: ['Rope'] }, 'props'))).toBeNull();
    setLocale('es');
    expect(listNote(unreadable)).toBe('Hecha con una versión más nueva; no se puede editar aquí.');
  });
});
