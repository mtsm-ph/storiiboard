import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { projectStore } from '../../app/projectStore';
import { setLocale, t, tn } from '../../core/i18n';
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
import { applyOne, rejectOne } from '../suggestions/decide';
import { keptText } from '../suggestions/suggestCoverage';
import { scriptScenesOf } from '../../core/model/coverage';
import { restoreChanges } from '../trash/trash';
import { readWordScript } from './chooseAndRead';
import { writeImport, type ScriptToImport } from './keepScript';
import { planRevision, revisionCounts, revisionNotice } from './revision';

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
    // A name changed by hand on the board stays (round 2, M3): only what the script changed is suggested, and this script
    // didn't rename the scene. (Renamed, the scene no longer matches the kept script's heading, so it reads as the
    // board's own, as the first import would have read it: nothing is suggested for it, M1.)
    const sc2 = sceneNamed('2');
    if (!sc2) throw new Error('no scene 2');
    const renamed = { ...records(), [sc2.id]: { ...sc2, props: { ...sc2.props, name: 'DECK (STERN)' } } };
    expect(planRevision(renamed, p(), parseFountain(DRAFT), parseFountain(DRAFT).scenes).changed.map((c) => Object.fromEntries(c.props))).toEqual([]);
    // A scene the script renamed is suggested.
    expect(plan(DRAFT.replace('INT. TICKET OFFICE - DAWN #1#', 'INT. BOX OFFICE - DAWN #1#'))).toEqual([{ name: 'BOX OFFICE', location_id: 'BOX OFFICE' }]);
  });

  it('suggests only what the script changed: a hand-relinked place and a hand-added character stay', async () => {
    const sc2 = sceneNamed('2');
    if (!sc2) throw new Error('no scene 2');
    const pier = '66666666-6666-4666-8666-666666666666';
    const rosa = '77777777-7777-4777-8777-777777777777';
    const mara = Object.values(records()).find((r) => r.type === 'character' && r.props.name === 'MARA')?.id ?? '';
    await projectStore.getState().apply([
      { kind: 'create', record: { id: pier, type: 'location', parentId: p(), sortKey: 'z', props: { name: 'Pier 9' } } },
      { kind: 'create', record: { id: rosa, type: 'character', parentId: p(), sortKey: 'z', props: { name: 'ROSA' } } },
    ]);
    await projectStore.getState().apply([{ kind: 'update', id: sc2.id, set: { location_id: pier, character_ids: [mara, rosa] } }]);
    const plan = (text: string) => revise(text).changed.map((c) => Object.fromEntries(c.props));
    // The script gave scene 2 Teo and didn't move it: the place stays Pier 9, and Rosa stays.
    expect(plan(REVISED)).toEqual([{ character_ids: ['MARA', 'ROSA', 'TEO'] }]);
    // The script moved scene 2: the new place is suggested.
    expect(plan(DRAFT.replace('EXT. DECK - NIGHT #2#', 'EXT. PIER - NIGHT #2#'))).toEqual([{ name: 'PIER', location_id: 'PIER' }]);
    // The script took Mara out of scene 2 and gave it Teo: Mara is suggested off, Rosa stays.
    const noMara = DRAFT.replace('EXT. DECK - NIGHT #2#\n\nMARA\nHold on.', "EXT. DECK - NIGHT #2#\n\nTEO\nI've got her.");
    expect(plan(noMara)).toEqual([{ character_ids: ['ROSA', 'TEO'] }]);
    // Written, the list keeps Rosa by her own record and names Teo by the group's new character.
    await writeImport(projectStore, p(), fountain(noMara));
    const update = suggestions().find((s) => s.kind === 'update');
    const ids = update?.data?.kind === 'update' ? update.data.props.get('character_ids') : null;
    const teo = suggestions().find((s) => s.kind === 'create' && s.targetType === 'character')?.id;
    expect(ids).toEqual([rosa, teo]);
  });

  it('never takes a scene the script didn’t make as its own: a number taken on the board', async () => {
    await projectStore.getState().close();
    folder.remove();
    folder = makeTestFolder();
    project = await createProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
    await projectStore.getState().open(project);
    // A scene 5 made by hand (INT. OFFICE) with two frames, before the script.
    await projectStore.getState().applyWith((now) => {
      const made = addSceneChanges(now, p(), null);
      return {
        changes: made.changes.map((c) =>
          c.kind === 'create' && c.record.id === made.id ? { ...c, record: { ...c.record, props: { ...c.record.props, number: '5', name: 'OFFICE', int_ext: 'INT' } } } : c,
        ),
      };
    });
    const office = sceneNamed('5');
    for (let i = 0; i < 2; i += 1) await projectStore.getState().applyWith((now) => ({ changes: addShot(now, p(), office?.id ?? '', null, {}).changes }));
    // The draft prints #5# as EXT. PARK: the first import leaves it out (Number taken on the board).
    const draft = `${DRAFT}\nEXT. PARK - DAY #5#\n\nMARA\nOver here.\n`;
    await writeImport(projectStore, p(), fountain(draft));
    expect(sceneFields(sceneNamed('5')?.props ?? {}).name).toBe('OFFICE');
    const previous = parseFountain(draft).scenes;
    // A revision that keeps #5# (and changes it): nothing for scene 5, and its row says the number is taken.
    const kept = planRevision(records(), p(), parseFountain(draft.replace('EXT. PARK - DAY #5#', 'EXT. PARK - NIGHT #5#')), previous);
    expect(kept.changed).toEqual([]);
    expect(kept.rows.find((r) => r.number === '5')?.status).toBe('taken');
    // A revision that cuts #5#: no trash.
    const cut = planRevision(records(), p(), parseFountain(DRAFT), previous);
    expect(cut.dropped).toEqual([]);
    expect(revisionCounts(cut)).toEqual({ changed: 0, new: 0, dropped: 0 });
  });

  it('numbers a previous script without printed numbers against the board, claiming only what the first import matched', async () => {
    await projectStore.getState().close();
    folder.remove();
    folder = makeTestFolder();
    project = await createProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
    await projectStore.getState().open(project);
    // A scene 1 made by hand (INT. OFFICE), before the script.
    await projectStore.getState().applyWith((now) => {
      const made = addSceneChanges(now, p(), null);
      return {
        changes: made.changes.map((c) =>
          c.kind === 'create' && c.record.id === made.id ? { ...c, record: { ...c.record, props: { ...c.record.props, number: '1', name: 'OFFICE', int_ext: 'INT' } } } : c,
        ),
      };
    });
    // This guards a regression; it can't fail on the round-1 rule: without printed numbers numberScriptScenes never
    // returns `taken`, so the old and the new rule claim the same scenes here (round 3, L-a).
    const unnumbered = DRAFT.replace(/ #\d#/g, '');
    await writeImport(projectStore, p(), fountain(unnumbered));
    const office = sceneNamed('1');
    expect(sceneFields(office?.props ?? {}).name).toBe('OFFICE');
    const engine = board(records(), p()).find(({ record }) => sceneFields(record.props).name === 'ENGINE ROOM')?.record;
    const previous = parseFountain(unnumbered).scenes;
    // The revision cuts the engine room: that scene is dropped, never the hand-made scene 1.
    const cut = planRevision(records(), p(), parseFountain(unnumbered.replace(/INT\. ENGINE ROOM[\s\S]*$/, '')), previous);
    expect(cut.dropped.map((s) => s.id)).toEqual([engine?.id]);
    // The revision moves the ticket office to night: that scene changes, never scene 1.
    const night = planRevision(records(), p(), parseFountain(unnumbered.replace('INT. TICKET OFFICE - DAWN', 'INT. TICKET OFFICE - NIGHT')), previous);
    const ticket = board(records(), p()).find(({ record }) => sceneFields(record.props).name === 'TICKET OFFICE')?.record;
    expect(night.changed.map((c) => [c.sceneId, Object.fromEntries(c.props)])).toEqual([[ticket?.id, { day_night: 'NIGHT' }]]);
    expect(night.dropped).toEqual([]);
  });

  it('keeps a scene the script claimed when its heading change wasn’t applied: pending or rejected', async () => {
    // v2 moves scene 2 to the pier: the kept script is v2, the board still reads DECK.
    const v2 = DRAFT.replace('EXT. DECK - NIGHT #2#', 'EXT. PIER - NIGHT #2#');
    const cut2 = DRAFT.replace(/EXT\. DECK - NIGHT #2#[\s\S]*?(?=INT\. ENGINE ROOM)/, '');
    const kept = async () => {
      const state = projectStore.getState();
      const text = state.project ? await keptText(state.project.file, state.records, p()) : null;
      return text ? scriptScenesOf(text) : null;
    };
    await writeImport(projectStore, p(), fountain(v2));
    const update = suggestions().find((s) => s.kind === 'update' && s.targetType === 'scene');
    expect(update?.status).toBe('pending');
    expect(sceneFields(sceneNamed('2')?.props ?? {}).name).toBe('DECK');
    // Pending: v3 cutting #2# drops scene 2.
    expect(parseFountain(cut2).scenes.map((sc) => sc.number)).toEqual(['1', '3']);
    expect(planRevision(records(), p(), parseFountain(cut2), await kept()).dropped.map((sc) => sceneFields(sc.props).number)).toEqual(['2']);
    // v3 changing #2#'s time of day: that change is suggested, never "Number taken".
    const day = planRevision(records(), p(), parseFountain(v2.replace('EXT. PIER - NIGHT #2#', 'EXT. PIER - DAY #2#')), await kept());
    expect(day.changed.map((c) => [sceneFields(records()[c.sceneId]?.props ?? {}).number, Object.fromEntries(c.props)])).toEqual([['2', { day_night: 'DAY' }]]);
    expect(day.rows.find((r) => r.number === '2')?.status).toBe('changed');
    // Rejected: still the script's.
    expect(await rejectOne(update?.id ?? '')).toBe(true);
    expect(planRevision(records(), p(), parseFountain(cut2), await kept()).dropped.map((sc) => sceneFields(sc.props).number)).toEqual(['2']);
  });

  it('keeps a scene the script renamed from a revision too large to keep, once that rename is applied', async () => {
    const v2 = `${DRAFT.replace('EXT. DECK - NIGHT #2#', 'EXT. PIER - NIGHT #2#')}\n${'Waves against the hull. '.repeat(240_000)}\n`;
    const done = await writeImport(projectStore, p(), fountain(v2));
    expect(done.tooBig).not.toBeNull();
    for (const s of suggestions()) expect(await applyOne(s.id), `${s.kindName} ${s.targetType}`).toBe(true);
    expect(sceneFields(sceneNamed('2')?.props ?? {}).name).toBe('PIER');
    // The kept script is still the draft (DECK), which the board no longer matches: the applied rename claims it.
    const cut2 = DRAFT.replace(/EXT\. DECK - NIGHT #2#[\s\S]*?(?=INT\. ENGINE ROOM)/, '');
    expect(revise(cut2).dropped.map((sc) => sceneFields(sc.props).number)).toEqual(['2']);
  });

  it('never claims a scene a revision touched that later took another scene’s number by hand: the numbers swapped', async () => {
    const renumber = async (id: string, number: string) => projectStore.getState().apply([{ kind: 'update', id, set: { number } }]);
    const cut2 = (text: string) => text.replace(/EXT\. DECK - [A-Z]+ #2#[\s\S]*?(?=INT\. (ENGINE ROOM|HARBOR DINER))/, '');
    // The reviewer's probe: the draft, then REVISED (an update of scene 2), then scenes 2 and 3 swap numbers by hand.
    await writeImport(projectStore, p(), fountain(REVISED));
    const deck = sceneNamed('2');
    const engine = sceneNamed('3');
    if (!deck || !engine) throw new Error('no scenes');
    await renumber(deck.id, '9');
    await renumber(engine.id, '2');
    await renumber(deck.id, '3');
    expect(sceneFields(records()[engine.id]?.props ?? {}).number).toBe('2');
    expect(cut2(REVISED)).not.toContain('#2#');
    expect(planRevision(records(), p(), parseFountain(cut2(REVISED)), parseFountain(REVISED).scenes).dropped).toEqual([]);
    // Each scene with an update of its own (a time of day, no heading field), kept as v2: neither is claimed under the
    // other's number, so cutting #2# trashes nothing and nothing lands on either scene.
    const v2 = DRAFT.replace('EXT. DECK - NIGHT #2#', 'EXT. DECK - DAY #2#').replace('INT. ENGINE ROOM - NIGHT #3#', 'INT. ENGINE ROOM - DAY #3#');
    await renumber(engine.id, '9');
    await renumber(deck.id, '2');
    await renumber(engine.id, '3');
    await writeImport(projectStore, p(), fountain(v2));
    expect(new Set(suggestions().filter((x) => x.kind === 'update' && x.status === 'pending').map((x) => x.targetId))).toEqual(new Set([deck.id, engine.id]));
    await renumber(deck.id, '9');
    await renumber(engine.id, '2');
    await renumber(deck.id, '3');
    const plan = planRevision(records(), p(), parseFountain(cut2(v2)), parseFountain(v2).scenes);
    expect(plan.dropped).toEqual([]);
    expect(plan.changed).toEqual([]);
    expect(plan.rows.find((r) => r.number === '3')?.status).toBe('taken');
  });

  it('never claims a scene a revision touched once it takes another number by hand: a single renumber', async () => {
    await projectStore.getState().close();
    folder.remove();
    folder = makeTestFolder();
    project = await createProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
    await projectStore.getState().open(project);
    // The script's SC 05 GALLEY, first import; v2 gives DECK (SC 02) a new time of day.
    const draft = `${DRAFT}\nINT. GALLEY - NIGHT #5#\n\nTEO\nSoup's on.\n`;
    await writeImport(projectStore, p(), fountain(draft));
    const v2 = draft.replace('EXT. DECK - NIGHT #2#', 'EXT. DECK - DAY #2#');
    await writeImport(projectStore, p(), fountain(v2));
    const deck = sceneNamed('2');
    const galley = sceneNamed('5');
    if (!deck || !galley) throw new Error('no scenes');
    expect(suggestions().some((x) => x.kind === 'update' && x.targetId === deck.id)).toBe(true);
    // By hand: GALLEY becomes 9, DECK becomes 5.
    await projectStore.getState().apply([{ kind: 'update', id: galley.id, set: { number: '9' } }]);
    await projectStore.getState().apply([{ kind: 'update', id: deck.id, set: { number: '5' } }]);
    const on = (plan: ReturnType<typeof planRevision>) => [...plan.changed.map((c) => c.sceneId), ...plan.dropped.map((x) => x.id)];
    // The same script again, a change to #5#, and a cut of #5#: nothing lands on DECK.
    const previous = parseFountain(v2).scenes;
    expect(on(planRevision(records(), p(), parseFountain(v2), previous))).not.toContain(deck.id);
    expect(on(planRevision(records(), p(), parseFountain(v2.replace('INT. GALLEY - NIGHT #5#', 'INT. GALLEY - DAY #5#')), previous))).not.toContain(deck.id);
    expect(on(planRevision(records(), p(), parseFountain(v2.replace(/INT\. GALLEY[\s\S]*$/, '')), previous))).not.toContain(deck.id);
    expect(planRevision(records(), p(), parseFountain(v2), previous).rows.find((r) => r.number === '5')?.status).toBe('taken');
  });

  // Kevin, Dec 8: a revision's claim holds only while the scene has the number the revision saw (`data.at`).
  it('records the number the revision saw in its update, and that claim holds while the scene keeps it', async () => {
    const v2 = DRAFT.replace('EXT. DECK - NIGHT #2#', 'EXT. PIER - NIGHT #2#');
    await writeImport(projectStore, p(), fountain(v2));
    const update = Object.values(records()).find((r) => r.type === 'suggestion' && r.props.kind === 'update');
    expect(update?.props.data).toMatchObject({ at: '2', props: { name: 'PIER' } });
    // Read as the app's own key: nothing unknown, no "needs a newer Storiiboard".
    expect(readSuggestion(update ?? ({} as SbdRecord)).unknown).toEqual([]);
    expect(reviewSuggestion(records(), p(), update?.id ?? '')?.flags.some((f) => f.kind === 'newer')).toBe(false);
    // Still scene 2: kept v2's PIER claims the board's DECK, so cutting #2# drops it.
    const cut2 = v2.replace(/EXT\. PIER - NIGHT #2#[\s\S]*?(?=INT\. ENGINE ROOM)/, '');
    expect(planRevision(records(), p(), parseFountain(cut2), parseFountain(v2).scenes).dropped.map((sc) => sceneFields(sc.props).number)).toEqual(['2']);
  });

  it('never claims a scene a revision touched that was renumbered by hand since: it reads as Number taken', async () => {
    // v2 moves #2# to the pier (pending: the board still reads DECK) and adds an outside PIER scene as #8#, not applied.
    const v2 = `${DRAFT.replace('EXT. DECK - NIGHT #2#', 'EXT. PIER - NIGHT #2#')}\nEXT. PIER - DAY #8#\n\nTEO\nRopes!\n`;
    await writeImport(projectStore, p(), fountain(v2));
    const deck = sceneNamed('2');
    if (!deck) throw new Error('no scene 2');
    expect(suggestions().some((s) => s.kind === 'update' && s.targetId === deck.id)).toBe(true);
    // By hand, DECK becomes 8: kept #8# is PIER, the heading the update proposed, but the update saw the scene as 2.
    await projectStore.getState().apply([{ kind: 'update', id: deck.id, set: { number: '8' } }]);
    const previous = parseFountain(v2).scenes;
    const on = (plan: ReturnType<typeof planRevision>) => [...plan.changed.map((c) => c.sceneId), ...plan.dropped.map((x) => x.id)];
    // The same script again: #8# reads as Number taken, and nothing is suggested for DECK.
    const same = planRevision(records(), p(), parseFountain(v2), previous);
    expect(same.rows.find((r) => r.number === '8')?.status).toBe('taken');
    expect(on(same)).not.toContain(deck.id);
    // A change to #8# (Mara joins it) and a cut of #8#: nothing lands on DECK either.
    const joined = planRevision(records(), p(), parseFountain(v2.replace('TEO\nRopes!', 'TEO\nRopes!\n\nMARA\nGot them.')), previous);
    expect(joined.rows.find((r) => r.number === '8')?.status).toBe('taken');
    expect(on(joined)).not.toContain(deck.id);
    expect(on(planRevision(records(), p(), parseFountain(v2.replace(/EXT\. PIER - DAY #8#[\s\S]*$/, '')), previous))).not.toContain(deck.id);
  });

  it('claims nothing by an update without the number it saw, or with one that isn’t text', async () => {
    const v2 = DRAFT.replace('EXT. DECK - NIGHT #2#', 'EXT. PIER - NIGHT #2#');
    await writeImport(projectStore, p(), fountain(v2));
    const update = Object.values(records()).find((r) => r.type === 'suggestion' && r.props.kind === 'update');
    if (!update || typeof update.props.data !== 'object' || update.props.data === null || Array.isArray(update.props.data)) throw new Error('no update');
    const { at, ...rest } = update.props.data;
    expect(at).toBe('2');
    const cut2 = v2.replace(/EXT\. PIER - NIGHT #2#[\s\S]*?(?=INT\. ENGINE ROOM)/, '');
    const plan = () => planRevision(records(), p(), parseFountain(cut2), parseFountain(v2).scenes);
    // One written before Dec 8 (no `at`): the board's DECK under kept PIER reads as Number taken, and is never dropped.
    await projectStore.getState().apply([{ kind: 'update', id: update.id, set: { data: rest } }]);
    expect(plan().dropped).toEqual([]);
    expect(planRevision(records(), p(), parseFountain(v2), parseFountain(v2).scenes).rows.find((r) => r.number === '2')?.status).toBe('taken');
    // A number that isn't text: nothing either.
    await projectStore.getState().apply([{ kind: 'update', id: update.id, set: { data: { ...rest, at: 2 } } }]);
    expect(plan().dropped).toEqual([]);
    // The right number from anything but the app (a change file's source): nothing.
    await projectStore.getState().apply([{ kind: 'update', id: update.id, set: { data: { ...rest, at: '2' }, source: 'change_file' } }]);
    expect(plan().dropped).toEqual([]);
    // Control: the same record back as the app's claims again.
    await projectStore.getState().apply([{ kind: 'update', id: update.id, set: { source: 'app' } }]);
    expect(plan().dropped.map((sc) => sceneFields(sc.props).number)).toEqual(['2']);
  });

  it('applies an update that records the number it saw without writing that number to the scene', async () => {
    const v2 = DRAFT.replace('EXT. DECK - NIGHT #2#', 'EXT. DECK - DAY #2#');
    await writeImport(projectStore, p(), fountain(v2));
    const deck = sceneNamed('2');
    const update = suggestions().find((s) => s.kind === 'update' && s.targetId === deck?.id);
    expect(records()[update?.id ?? '']?.props.data).toMatchObject({ at: '2' });
    const before = records()[deck?.id ?? '']?.props ?? {};
    expect(await applyOne(update?.id ?? '')).toBe(true);
    const after = records()[deck?.id ?? '']?.props ?? {};
    expect(Object.hasOwn(after, 'at')).toBe(false);
    // Only the field the update named changed.
    expect(after).toEqual({ ...before, day_night: 'DAY' });
  });

  it('reads `at` as an unknown key on any update but a revision’s by the app: a change file’s can’t claim', () => {
    const at = (props: Record<string, string>) =>
      readSuggestion({
        id: '88888888-8888-4888-8888-888888888888',
        type: 'suggestion',
        parentId: p(),
        sortKey: 'a',
        props: { kind: 'update', target_id: sceneNamed('2')?.id ?? '', target_type: 'scene', status: 'pending', data: { props: { name: 'PIER' }, at: '2' }, ...props },
        trashedAt: null,
        trashedBy: null,
        createdAt: '2026-12-08T10:00:00.000Z',
        updatedAt: '2026-12-08T10:00:00.000Z',
      }).unknown;
    expect(at({ source: 'app', scope: 'script_revision' })).toEqual([]);
    expect(at({ source: 'change_file' })).toEqual(['data.at']);
    expect(at({ source: 'mcp' })).toEqual(['data.at']);
    expect(at({ source: 'app' })).toEqual(['data.at']);
    expect(at({ source: 'change_file', scope: 'script_revision' })).toEqual(['data.at']);
  });

  it('only adds characters with no previous scene to compare with: one added by hand is never taken off', async () => {
    const rosa = '77777777-7777-4777-8777-777777777777';
    await projectStore.getState().apply([{ kind: 'create', record: { id: rosa, type: 'character', parentId: p(), sortKey: 'z', props: { name: 'ROSA' } } }]);
    // A scene 7 made by hand (EXT. ROOF) with Rosa; v2 adds #7# with only Mara: the previous script never had it.
    await projectStore.getState().applyWith((now) => {
      const made = addSceneChanges(now, p(), null);
      return {
        changes: made.changes.map((c) =>
          c.kind === 'create' && c.record.id === made.id ? { ...c, record: { ...c.record, props: { ...c.record.props, number: '7', name: 'ROOF', int_ext: 'EXT', character_ids: [rosa] } } } : c,
        ),
      };
    });
    const v2 = `${DRAFT}\nEXT. ROOF - NIGHT #7#\n\nMARA\nUp here.\n`;
    const roof = revise(v2).changed.find((c) => c.number === '7');
    expect(roof && Object.fromEntries(roof.props).character_ids).toEqual(['ROSA', 'MARA']);
    // The kept script unread: scene 2 given Rosa by hand, and a script that names only Teo there, keeps Mara and Rosa.
    const sc2 = sceneNamed('2');
    const mara = Object.values(records()).find((r) => r.type === 'character' && r.props.name === 'MARA')?.id ?? '';
    await projectStore.getState().apply([{ kind: 'update', id: sc2?.id ?? '', set: { character_ids: [mara, rosa] } }]);
    const onlyTeo = DRAFT.replace('EXT. DECK - NIGHT #2#\n\nMARA\nHold on.', "EXT. DECK - NIGHT #2#\n\nTEO\nI've got her.");
    const unread = planRevision(records(), p(), parseFountain(onlyTeo), null).changed.find((c) => c.number === '2');
    expect(unread && Object.fromEntries(unread.props).character_ids).toEqual(['MARA', 'ROSA', 'TEO']);
  });

  it('keeps a character in the Trash on the scene’s list, at its end, and back on the scene once restored', async () => {
    const rosa = '77777777-7777-4777-8777-777777777777';
    const sc2 = sceneNamed('2');
    const mara = Object.values(records()).find((r) => r.type === 'character' && r.props.name === 'MARA')?.id ?? '';
    await projectStore.getState().apply([{ kind: 'create', record: { id: rosa, type: 'character', parentId: p(), sortKey: 'z', props: { name: 'ROSA' } } }]);
    await projectStore.getState().apply([{ kind: 'update', id: sc2?.id ?? '', set: { character_ids: [mara, rosa] } }]);
    await projectStore.getState().apply([{ kind: 'trash', id: rosa }]);
    await writeImport(projectStore, p(), fountain(REVISED));
    const teoMade = suggestions().find((s) => s.kind === 'create' && s.targetType === 'character');
    const update = suggestions().find((s) => s.kind === 'update' && s.targetType === 'scene');
    expect(await applyOne(teoMade?.id ?? '')).toBe(true);
    expect(await applyOne(update?.id ?? '')).toBe(true);
    const teo = Object.values(records()).find((r) => r.type === 'character' && r.props.name === 'TEO')?.id;
    expect(records()[sc2?.id ?? '']?.props.character_ids).toEqual([mara, teo, rosa]);
    await projectStore.getState().apply([{ kind: 'restore', id: rosa }]);
    expect(sceneCharacters(records(), records()[sc2?.id ?? ''] ?? ({} as SbdRecord)).map((c) => c.props.name)).toEqual(['MARA', 'TEO', 'ROSA']);
  });

  it('says when the earlier script can’t be read: it compares with the board and drops nothing', () => {
    const plan = planRevision(records(), p(), parseFountain(REVISED), null);
    expect(plan.previousRead).toBe(false);
    expect(plan.dropped).toEqual([]);
    expect(plan.changed.map((c) => Object.fromEntries(c.props))).toEqual([{ character_ids: ['MARA', 'TEO'] }]);
    expect(revise(REVISED).previousRead).toBe(true);
    expect(t('script.revisionNoPrevious')).toBe('The earlier script can’t be read, so this compares with the board, and nothing is suggested for the Trash.');
    setLocale('es');
    expect(t('script.revisionNoPrevious')).toBe('El guion anterior no se puede leer, así que esto se compara con el storyboard, y no se sugiere nada para la Papelera.');
  });

  it('asks to restore one scene in the Trash, or several, in its own words', () => {
    expect(tn('script.revisionInTrash', 1, { scenes: 'SC 02' })).toBe('In the Trash, left alone: SC 02. Restore it yourself.');
    expect(tn('script.revisionInTrash', 2, { scenes: 'SC 02 and SC 03' })).toBe('2 scenes in the Trash, left alone: SC 02 and SC 03. Restore them yourself.');
    setLocale('es');
    expect(tn('script.revisionInTrash', 1, { scenes: 'ESC 02' })).toBe('En la Papelera, sin tocar: ESC 02. Restáurala tú.');
    expect(tn('script.revisionInTrash', 2, { scenes: 'ESC 02 y ESC 03' })).toBe('2 escenas en la Papelera, sin tocar: ESC 02 y ESC 03. Restáuralas tú.');
    expect(t('script.revisionTrashedPlace', { places: 'HARBOR DINER' })).toBe(
      'Solo en la Papelera: HARBOR DINER. Una escena que nombre una se puede aplicar cuando restaures esa locación.',
    );
  });

  it('says a revision over 5 MB isn’t kept, and the script kept before stays', () => {
    const sent = { changed: 1, new: 1, dropped: 1, groupId: 'g1' };
    const words = { scriptKept: false, name: 'Harbor Lights v2.fountain', undo: 'Ctrl+Z' };
    expect(revisionNotice(sent, { ...words, tooBig: null })).toBe('Revised script imported: 1 changed, 1 new, 1 dropped. Review them in Suggestions.');
    expect(revisionNotice(sent, { ...words, tooBig: 6 * 1024 * 1024 })).toMatch(
      /^Revised script imported: 1 changed, 1 new, 1 dropped\. Review them in Suggestions\. Its text is .+, over the 5 MB a project keeps, so it isn’t kept in the project; the script kept before stays kept\.$/,
    );
    expect(revisionNotice({ ...sent, groupId: null }, { ...words, tooBig: null })).toBeNull();
    setLocale('es');
    expect(revisionNotice(sent, { ...words, tooBig: 6 * 1024 * 1024 })).toMatch(/el guion guardado antes se conserva\.$/);
  });

  it('a revision over 5 MB writes its suggestions, keeps the earlier script and says so', async () => {
    const keptBefore = projectScript(records(), p())?.props.file;
    const big = `${REVISED}\n${'Waves against the hull. '.repeat(240_000)}\n`;
    const done = await writeImport(projectStore, p(), fountain(big));
    expect(done.tooBig).not.toBeNull();
    expect(done.revision).toMatchObject({ changed: 1, new: 1, dropped: 1 });
    expect(projectScript(records(), p())?.props.file).toBe(keptBefore);
    expect(revisionNotice(done.revision ?? { changed: 0, new: 0, dropped: 0, groupId: null }, { scriptKept: done.scriptKept, tooBig: done.tooBig, name: 'v2', undo: 'Ctrl+Z' })).toContain(
      'the script kept before stays kept.',
    );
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

// More script formats (Kevin, Dec 12): a Word document is kept as a text Fountain's rules read, so a revision from or to
// one counts what its Fountain twin counts.
describe('a revision by a Word document', () => {
  /** The draft and the revision as Word writes them: a paragraph each, spacing for blank lines. */
  const paragraphs = (text: string): string[] => text.replace(/^Title: Harbor Lights\n\n/, '').split('\n').filter((line) => line !== '');
  const word = (text: string, fileName: string): ScriptToImport => ({ ...readWordScript(paragraphs(text)), fileName });
  const countsOf = async (first: ScriptToImport, second: ScriptToImport, name: string) => {
    await projectStore.getState().close();
    project = await createProject(folder.path(name), { driver: nodeDriver, backups: false });
    await projectStore.getState().open(project);
    await writeImport(projectStore, p(), first);
    const done = await writeImport(projectStore, p(), second);
    return { changed: done.revision?.changed, new: done.revision?.new, dropped: done.revision?.dropped };
  };

  it('reads the Word draft as its Fountain twin', () => {
    expect(word(DRAFT, 'Harbor Lights.docx').format).toBe('docx');
    expect(word(DRAFT, 'Harbor Lights.docx').script.scenes).toEqual(parseFountain(DRAFT).scenes);
    expect(word(REVISED, 'Harbor Lights.docx').script.scenes).toEqual(parseFountain(REVISED).scenes);
  });

  it('counts a Fountain draft revised by a .docx as by its Fountain twin', async () => {
    const twin = await countsOf(fountain(DRAFT), fountain(REVISED, 'v2.fountain'), 'Twin.sbd');
    expect(twin).toEqual({ changed: 1, new: 1, dropped: 1 });
    expect(await countsOf(fountain(DRAFT), word(REVISED, 'v2.docx'), 'Word.sbd')).toEqual(twin);
  });

  it('counts a .docx revised by a .docx as their Fountain twins', async () => {
    const twin = await countsOf(fountain(DRAFT), fountain(REVISED, 'v2.fountain'), 'Twin.sbd');
    expect(await countsOf(word(DRAFT, 'Harbor Lights.docx'), word(REVISED, 'v2.docx'), 'Word.sbd')).toEqual(twin);
  });
});
