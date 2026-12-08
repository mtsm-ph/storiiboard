import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { projectStore } from '../../app/projectStore';
import { setLocale } from '../../core/i18n';
import { projectScript } from '../../core/model/keptScript';
import { sceneCharacters } from '../../core/model/person';
import type { SbdRecord } from '../../core/model/record';
import { sceneFields } from '../../core/model/storyboard';
import { readSuggestion, reviewSuggestion } from '../../core/model/suggestion';
import { log, opsOfGroups } from '../../core/ops/ops';
import { parseFountain } from '../../core/script/fountain';
import { nodeDriver } from '../../core/storage/nodeDriver';
import { createProject, type Project } from '../../core/storage/project';
import { makeTestFolder, type TestFolder } from '../../core/storage/testFolder';
import { lineText, describeEdit } from '../history/summary';
import { board, addSceneChanges, addShot, addNoteChanges } from '../storyboard/board';
import { applyOne } from '../suggestions/decide';
import { restoreChanges } from '../trash/trash';
import { writeImport, type ScriptToImport } from './keepScript';
import { planRevision, revisionCounts } from './revision';

// A revised script (7.11, Phase 7 decision 17): importing into a project that keeps a script compares the new script
// with the board and proposes its changed, new and dropped scenes as suggestions in one op group with the kept script,
// never edits. Made-up scripts only: Harbor Lights, Mara and Teo.

const DRAFT = `Title: Harbor Lights

INT. TICKET OFFICE - DAWN #1#

MARA
Last run tonight.

EXT. DECK - NIGHT #2#

MARA
Hold on.

INT. ENGINE ROOM - NIGHT #3#

Steam everywhere.
`;

/** Scene 2 gains Teo, scene 3 is dropped, scene 4 is new at the Harbor Diner. */
const REVISED = `Title: Harbor Lights

INT. TICKET OFFICE - DAWN #1#

MARA
Last run tonight.

EXT. DECK - NIGHT #2#

MARA
Hold on.

TEO
I've got her.

INT. HARBOR DINER - NIGHT #4#

MARA
Coffee, black.
`;

const fountain = (text: string, fileName = 'Harbor Lights.fountain'): ScriptToImport => ({ fileName, script: parseFountain(text), text, format: 'fountain' });

let folder: TestFolder;
let project: Project;
beforeEach(async () => {
  folder = makeTestFolder();
  project = await createProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
  await projectStore.getState().open(project);
});
afterEach(async () => {
  setLocale('en');
  await projectStore.getState().close();
  folder.remove();
});

const records = () => projectStore.getState().records;
const p = () => project.projectId;
const sceneNamed = (number: string): SbdRecord | undefined =>
  Object.values(records()).find((r) => r.type === 'scene' && sceneFields(r.props).number === number);
/** The project's suggestions in their group's order. */
const suggestions = () =>
  Object.values(records())
    .filter((r) => r.type === 'suggestion')
    .sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0))
    .map((r) => ({ ...readSuggestion(r), id: r.id }));
/** The board as a person sees it: each live scene's number, name, INT/EXT, time, place and characters, and its live frames. */
const boardNow = () =>
  board(records(), p()).map(({ record }) => ({
    ...sceneFields(record.props),
    characters: sceneCharacters(records(), record).map((c) => c.props.name),
    frames: Object.values(records())
      .filter((r) => r.parentId === record.id && r.trashedAt === null)
      .map((r) => r.id)
      .sort(),
  }));
/** What a revision to `text` would suggest, the draft being the previous kept script. */
const revise = (text: string) => planRevision(records(), p(), parseFountain(text), parseFountain(DRAFT).scenes);

describe('matching a revised script against the board', () => {
  beforeEach(async () => {
    await writeImport(projectStore, p(), fountain(DRAFT));
  });

  it('finds each changed field: INT/EXT, place, time of day, name and characters', () => {
    const plan = (text: string) => revise(text).changed.map((c) => Object.fromEntries(c.props));
    expect(plan(DRAFT.replace('EXT. DECK - NIGHT #2#', 'INT. DECK - NIGHT #2#'))).toEqual([{ int_ext: 'INT' }]);
    expect(plan(DRAFT.replace('EXT. DECK - NIGHT #2#', 'EXT. PIER - NIGHT #2#'))).toEqual([{ name: 'PIER', location_id: 'PIER' }]);
    expect(plan(DRAFT.replace('EXT. DECK - NIGHT #2#', 'EXT. DECK - DAY #2#'))).toEqual([{ day_night: 'DAY' }]);
    expect(plan(REVISED.replace(/INT\. HARBOR DINER[\s\S]*$/, ''))).toEqual([{ character_ids: ['MARA', 'TEO'] }]);
    // A name changed by hand on the board: the script's comes back as a suggestion.
    const sc2 = sceneNamed('2');
    if (!sc2) throw new Error('no scene 2');
    const renamed = { ...records(), [sc2.id]: { ...sc2, props: { ...sc2.props, name: 'DECK (STERN)' } } };
    expect(planRevision(renamed, p(), parseFountain(DRAFT), parseFountain(DRAFT).scenes).changed.map((c) => Object.fromEntries(c.props))).toEqual([{ name: 'DECK' }]);
  });

  it('finds a new scene by its printed number, and drops only what the previous kept script had', async () => {
    const plan = revise(REVISED);
    expect(revisionCounts(plan)).toEqual({ changed: 1, new: 1, dropped: 1 });
    expect(plan.created.map((c) => c.number)).toEqual(['4']);
    expect(plan.dropped.map((s) => sceneFields(s.props).number)).toEqual(['3']);
    expect(plan.newCharacters).toEqual(['TEO']);
    expect(plan.newPlaces).toEqual(['HARBOR DINER']);
    // A scene added by hand (7, never in a script) is never suggested for the Trash.
    await projectStore.getState().applyWith((now) => {
      const made = addSceneChanges(now, p(), null);
      return { changes: made.changes.map((c) => (c.kind === 'create' && c.record.id === made.id ? { ...c, record: { ...c.record, props: { ...c.record.props, number: '7' } } } : c)) };
    });
    expect(revise(REVISED).dropped.map((s) => sceneFields(s.props).number)).toEqual(['3']);
    // Without a previous script to read, nothing is dropped.
    expect(planRevision(records(), p(), parseFountain(REVISED), null).dropped).toEqual([]);
  });

  it('leaves a number in the Trash alone and names it', async () => {
    const sc2 = sceneNamed('2');
    await projectStore.getState().apply([{ kind: 'trash', id: sc2?.id ?? '' }]);
    const plan = revise(REVISED);
    expect(plan.inTrash).toEqual(['2']);
    expect(plan.changed).toEqual([]);
    expect(plan.rows.find((r) => r.number === '2')?.status).toBe('trashed');
  });

  it('names a place only in the Trash as it is, flagged until it is restored', async () => {
    const diner = '55555555-5555-4555-8555-555555555555';
    await projectStore.getState().apply([{ kind: 'create', record: { id: diner, type: 'location', parentId: p(), sortKey: 'z', props: { name: 'Harbor Diner' } } }]);
    await projectStore.getState().apply([{ kind: 'trash', id: diner }]);
    const plan = revise(REVISED);
    expect(plan.trashedPlaces).toEqual(['HARBOR DINER']);
    expect(plan.newPlaces).toEqual([]);
    const done = await writeImport(projectStore, p(), fountain(REVISED));
    const create = suggestions().find((s) => s.kind === 'create' && s.targetType === 'scene');
    expect(create?.data?.kind === 'create' && create.data.props.get('location_id')).toBe(diner);
    expect(reviewSuggestion(records(), p(), create?.id ?? '')?.flags).toContainEqual({ kind: 'invalid', field: 'location_id', problem: 'not_found' });
    await projectStore.getState().apply([{ kind: 'restore', id: diner }]);
    expect(reviewSuggestion(records(), p(), create?.id ?? '')?.flags.some((f) => f.kind === 'invalid' && f.field === 'location_id')).toBe(false);
    expect(done.revision?.groupId).not.toBeNull();
  });

  it('suggests nothing when nothing changed, and writes nothing for the same text', async () => {
    expect(revisionCounts(revise(DRAFT))).toEqual({ changed: 0, new: 0, dropped: 0 });
    const groups = (await log(project.file)).length;
    const again = await writeImport(projectStore, p(), fountain(DRAFT));
    expect(again).toMatchObject({ scriptKept: false, revision: { changed: 0, new: 0, dropped: 0, groupId: null } });
    expect((await log(project.file)).length).toBe(groups);
    expect(suggestions()).toEqual([]);
  });
});

describe('a revision, as one event', () => {
  let firstGroup = '';
  beforeEach(async () => {
    await writeImport(projectStore, p(), fountain(DRAFT));
    firstGroup = (await log(project.file)).at(-1)?.id ?? '';
    // Scene 3 has two frames and a note.
    const sc3 = sceneNamed('3')?.id ?? '';
    await projectStore.getState().applyWith((now) => ({ changes: addShot(now, p(), sc3, null, {}).changes }));
    await projectStore.getState().applyWith((now) => ({ changes: addShot(now, p(), sc3, null, {}).changes }));
    await projectStore.getState().applyWith((now) => ({ changes: addNoteChanges(now, sc3, null, 'Steam rig on the left.').changes }));
    firstGroup = (await log(project.file)).at(-1)?.id ?? '';
  });

  it('is one op group holding the kept script and every suggestion, with History’s line and the counts', async () => {
    const before = boardNow();
    const done = await writeImport(projectStore, p(), fountain(REVISED, 'Harbor Lights v2.fountain'));
    expect(done).toMatchObject({ written: true, made: [], revision: { changed: 1, new: 1, dropped: 1 } });
    // Nothing on the board changed.
    expect(boardNow()).toEqual(before);
    const group = (await log(project.file)).at(-1);
    const ops = await opsOfGroups(project.file, [group?.id ?? '']);
    const kept = projectScript(records(), p());
    expect(ops.filter((op) => op.recordId === kept?.id).map((op) => op.kind)).toEqual(['update']);
    const made = ops.filter((op) => op.after?.type === 'suggestion');
    expect(made).toHaveLength(ops.length - 1);
    expect(made.map((op) => [op.after?.props.kind, op.after?.props.target_type])).toEqual([
      ['create', 'character'],
      ['create', 'location'],
      ['update', 'scene'],
      ['create', 'scene'],
      ['trash', 'scene'],
    ]);
    for (const op of made) {
      expect(op.after?.props).toMatchObject({ status: 'pending', source: 'app', scope: 'script_revision', change_file_id: done.revision?.groupId });
    }
    expect(lineText(describeEdit(ops, new Set()))).toBe('Revised script imported: 1 changed, 1 new, 1 dropped');
    setLocale('es');
    expect(lineText(describeEdit(ops, new Set()))).toBe('Guion revisado importado. Con cambios: 1, nuevas: 1, quitadas: 1');
  });

  it('applies each: the dropped scene goes to the Trash with its frames and note, and comes back with them', async () => {
    await writeImport(projectStore, p(), fountain(REVISED));
    const sc3 = sceneNamed('3');
    const inside = Object.values(records()).filter((r) => r.parentId === sc3?.id).map((r) => r.id);
    expect(inside).toHaveLength(3);
    for (const s of suggestions()) expect(await applyOne(s.id), `${s.kindName} ${s.targetType}`).toBe(true);
    const now = records();
    expect(now[sc3?.id ?? '']?.trashedAt).not.toBeNull();
    for (const id of inside) expect(now[id]?.trashedAt, id).not.toBeNull();
    // Nothing was deleted.
    expect(inside.every((id) => now[id] !== undefined)).toBe(true);
    // Scene 2 has Teo, scene 4 is at the Harbor Diner.
    const scene = (n: string) => Object.values(now).find((r) => r.type === 'scene' && r.props.number === n && r.trashedAt === null);
    expect(sceneCharacters(now, scene('2') ?? ({} as SbdRecord)).map((c) => c.props.name)).toEqual(['MARA', 'TEO']);
    const diner = Object.values(now).find((r) => r.type === 'location' && r.props.name === 'HARBOR DINER');
    expect(scene('4')?.props).toMatchObject({ number: '4', name: 'HARBOR DINER', location_id: diner?.id });
    // The Trash's Restore brings the scene back with its frames and note.
    const restored = restoreChanges(now, p(), sc3?.id ?? '');
    expect(restored.flatMap((c) => (c.kind === 'restore' ? [c.id] : [])).sort()).toEqual([sc3?.id ?? '', ...inside].sort());
  });

  it('a dropped scene’s trash, undone, brings back the scene with every frame and note', async () => {
    await writeImport(projectStore, p(), fountain(REVISED));
    const sc3 = sceneNamed('3');
    const inside = Object.values(records()).filter((r) => r.parentId === sc3?.id).map((r) => r.id);
    const trash = suggestions().find((s) => s.kind === 'trash');
    expect(await applyOne(trash?.id ?? '')).toBe(true);
    for (const id of [sc3?.id ?? '', ...inside]) expect(records()[id]?.trashedAt, id).not.toBeNull();
    await projectStore.getState().undo();
    for (const id of [sc3?.id ?? '', ...inside]) expect(records()[id]?.trashedAt, id).toBeNull();
  });

  it('restores in one step to the board as it was, after some suggestions were applied', async () => {
    const before = boardNow();
    const scriptBefore = projectScript(records(), p())?.props.file;
    await writeImport(projectStore, p(), fountain(REVISED));
    for (const s of suggestions()) if (s.targetType !== 'scene' || s.kind !== 'update') expect(await applyOne(s.id), `${s.kindName} ${s.targetType}`).toBe(true);
    expect(boardNow()).not.toEqual(before);
    // History restores to just before the revision's step: the group before it.
    expect(await projectStore.getState().restoreTo(firstGroup)).toBe(true);
    expect(boardNow()).toEqual(before);
    expect(projectScript(records(), p())?.props.file).toBe(scriptBefore);
    expect(suggestions()).toEqual([]);
    expect(Object.values(records()).filter((r) => r.type === 'character' && r.trashedAt === null).map((r) => r.props.name)).toEqual(['MARA']);
    expect(Object.values(records()).filter((r) => r.type === 'location' && r.trashedAt === null).map((r) => r.props.name).sort()).toEqual(['DECK', 'ENGINE ROOM', 'TICKET OFFICE']);
  });
});
