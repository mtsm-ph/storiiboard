import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setLocale } from '../i18n';
import { apply, loadRecords, type Change } from '../ops/ops';
import { applySuggestion, applySuggestionChanges, rejectSuggestion } from '../ops/suggestions';
import { nodeDriver } from '../storage/nodeDriver';
import { createProject, type Project } from '../storage/project';
import { makeTestFolder, type TestFolder } from '../storage/testFolder';
import { groupReviews, restToApply, suggestionGroups } from '../../features/suggestions/review';
import type { Props, SbdRecord } from './record';
import { NO_SLATE_NUMBERS } from './shotNumbers';
import { readSuggestion, reviewFlagWords, reviewSuggestion, scopeRowFor, type SuggestionFlag } from './suggestion';
import { ASSISTANT_SCOPE, SCRIPT_REVISION_SCOPE, scopeField, scopeType } from './suggestionScope';

// The script revision's row (7.11, docs/SBD_FORMAT.md "Suggestions from a revised script"): the assistant's row and
// exactly three things more (a scene's characters, a new scene's printed number, a new character or place by its name),
// read only for what this app made from a revised script (`source` `app`, `scope` `script_revision`); a new scene's
// links to the group's new characters and place; a number already taken. Made-up names only: Harbor Lights, Mara, Teo.

const at = '2026-12-07T10:00:00.000Z';
const earlier = '2026-12-06T09:00:00.000Z';
const record = (id: string, type: SbdRecord['type'], parentId: string | null, props: Props, sortKey = 'V', trashedAt: string | null = null): SbdRecord => ({
  id,
  type,
  parentId,
  sortKey,
  props,
  trashedAt,
  trashedBy: trashedAt === null ? null : 'local',
  createdAt: earlier,
  updatedAt: earlier,
});
const recordsOf = (...list: SbdRecord[]): Record<string, SbdRecord> => Object.fromEntries(list.map((r) => [r.id, r]));

/** Harbor Lights: scene 1 with Mara, scene 2, scene 9 in the Trash; Mara and Teo; a place. */
const harbor = (): Record<string, SbdRecord> =>
  recordsOf(
    record('p', 'project', null, { title: 'Harbor Lights' }),
    record('sc1', 'scene', 'p', { number: '1', name: 'TICKET OFFICE', int_ext: 'INT', character_ids: ['mara'] }, 'M'),
    record('sc2', 'scene', 'p', { number: '2', name: 'DECK', int_ext: 'EXT' }, 'V'),
    record('sc9', 'scene', 'p', { number: '9', name: 'GALLEY' }, 'h', earlier),
    record('mara', 'character', 'p', { name: 'MARA' }, 'M'),
    record('teo', 'character', 'p', { name: 'TEO' }, 'V'),
    record('pier', 'location', 'p', { name: 'Pier 9' }),
  );

/** A suggestion the app made from a revised script, unless `props` says otherwise. */
const revision = (id: string, props: Props): SbdRecord =>
  record(id, 'suggestion', 'p', {
    status: 'pending',
    source: 'app',
    scope: 'script_revision',
    change_file_id: 'g1',
    author: { name: '', role: '' },
    suggested_at: at,
    note: '',
    ...props,
  });
const on = (records: Record<string, SbdRecord>, ...more: SbdRecord[]) => ({ ...records, ...recordsOf(...more) });
const update = (target: string, props: Props, before: Props = {}): Props => ({ kind: 'update', target_id: target, target_type: 'scene', target_label: 'SC 2', target_updated_at: earlier, data: { props, before } });
const createScene = (props: Props, after = 'sc2'): Props => ({ kind: 'create', target_id: null, target_type: 'scene', target_label: 'SC 12', data: { type: 'scene', parent_id: 'p', after_id: after, props } });
const createNamed = (type: 'character' | 'location', props: Props): Props => ({ kind: 'create', target_id: null, target_type: type, target_label: 'x', data: { type, parent_id: 'p', after_id: null, props } });
const flagsOf = (records: Record<string, SbdRecord>, id = 's1'): SuggestionFlag[] => reviewSuggestion(records, 'p', id)?.flags ?? [];

afterEach(() => {
  setLocale('en');
});

describe('the script revision’s row', () => {
  it('is the assistant’s row and exactly three things more', () => {
    const fields = (row: typeof ASSISTANT_SCOPE) => Object.fromEntries(Object.entries(row.types).map(([type, entry]) => [type, { kinds: [...entry.kinds], fields: Object.keys(entry.fields) }]));
    const mine = fields(SCRIPT_REVISION_SCOPE);
    const theirs = fields(ASSISTANT_SCOPE);
    expect({ ...mine, scene: undefined, character: undefined, location: undefined }).toEqual({ ...theirs, scene: undefined });
    expect(mine.scene).toEqual({ kinds: theirs.scene?.kinds, fields: [...(theirs.scene?.fields ?? []), 'character_ids', 'number'] });
    expect(mine.character).toEqual({ kinds: ['create'], fields: ['name'] });
    expect(mine.location).toEqual({ kinds: ['create'], fields: ['name'] });
    const scene = scopeType(SCRIPT_REVISION_SCOPE, 'scene');
    expect(scene && scopeField(scene, 'number')?.createOnly).toBe(true);
    expect(scene && scopeField(scene, 'numbers_locked')).toBeNull();
  });

  it('is read only for what this app made from a revised script; any other scope or source reads no row', () => {
    expect(scopeRowFor()).toBe(ASSISTANT_SCOPE);
    expect(scopeRowFor({ scope: null, source: 'mcp' })).toBe(ASSISTANT_SCOPE);
    expect(scopeRowFor({ scope: null, source: 'app' })).toBe(ASSISTANT_SCOPE);
    expect(scopeRowFor({ scope: 'script_revision', source: 'app' })).toBe(SCRIPT_REVISION_SCOPE);
    for (const source of ['mcp', 'change_file', 'web', '']) expect(scopeRowFor({ scope: 'script_revision', source })).toBeNull();
    for (const scope of ['department_art', '?', 'assistant']) expect(scopeRowFor({ scope, source: 'app' })).toBeNull();
    // Read exactly: a lookalike of the value is never the row.
    expect(readSuggestion(revision('s1', { scope: ' script_revision' })).scope).toBe('?');
    expect(readSuggestion(revision('s1', { scope: 12 })).scope).toBe('?');
    expect(readSuggestion(revision('s1', {})).scope).toBe('script_revision');
  });

  it('applies a scene’s characters and a new scene’s number only with source app and scope script_revision', () => {
    const base = harbor();
    const characters = revision('s1', update('sc2', { character_ids: ['mara', 'teo'] }, {}));
    const review = reviewSuggestion(on(base, characters), 'p', 's1');
    expect(review?.flags).toEqual([]);
    expect(review?.canApply).toBe(true);
    expect(review?.writes).toEqual([{ kind: 'update', id: 'sc2', set: { character_ids: ['mara', 'teo'] } }]);

    const scene = revision('s1', createScene({ number: '12', name: 'HARBOR DINER', int_ext: 'INT', character_ids: ['teo'] }));
    const made = reviewSuggestion(on(base, scene), 'p', 's1');
    expect(made?.canApply).toBe(true);
    const create = made?.writes.find((change): change is Extract<Change, { kind: 'create' }> => change.kind === 'create');
    expect(create?.record).toMatchObject({ type: 'scene', parentId: 'p', props: { number: '12', name: 'HARBOR DINER', int_ext: 'INT', character_ids: ['teo'] } });

    // The same suggestions under the assistant's row (no scope), or from any other source: outside the scope, nothing applied.
    for (const props of [update('sc2', { character_ids: ['mara', 'teo'] }), createScene({ number: '12', name: 'HARBOR DINER' })]) {
      const assistant = revision('s1', { ...props, source: 'mcp' });
      delete assistant.props.scope;
      const asAssistant = reviewSuggestion(on(base, assistant), 'p', 's1');
      expect(asAssistant?.canApply).toBe(false);
      expect(asAssistant?.flags).toContainEqual({ kind: 'outside_scope', what: 'field', name: Object.keys((props.data as { props: Props }).props)[0] === 'character_ids' ? 'character_ids' : 'number' });
      for (const source of ['mcp', 'change_file']) {
        const other = reviewSuggestion(on(base, revision('s1', { ...props, source })), 'p', 's1');
        expect(other?.flags).toContainEqual({ kind: 'outside_scope', what: 'field', name: 'scope' });
        expect(other?.canApply).toBe(false);
        expect(other?.writes).toEqual([]);
        expect(applySuggestionChanges(on(base, revision('s1', { ...props, source })), 'p', 's1', { by: 'local' }).changes).toBeNull();
      }
    }
  });

  it('refuses a number on an update: a scene on the board never takes one from a revision', () => {
    const flags = flagsOf(on(harbor(), revision('s1', update('sc2', { number: '7' }))));
    expect(flags).toContainEqual({ kind: 'outside_scope', what: 'field', name: 'number' });
    expect(reviewSuggestion(on(harbor(), revision('s1', update('sc2', { number: '7' }))), 'p', 's1')?.canApply).toBe(false);
    // Nor a lock, on an update or a create.
    expect(flagsOf(on(harbor(), revision('s1', update('sc2', { numbers_locked: true }))))).toContainEqual({ kind: 'outside_scope', what: 'field', name: 'numbers_locked' });
    expect(flagsOf(on(harbor(), revision('s1', createScene({ number: '12', numbers_locked: true }))))).toContainEqual({ kind: 'outside_scope', what: 'field', name: 'numbers_locked' });
  });

  it('refuses a new character or place holding any field but its name, or an empty name', () => {
    for (const type of ['character', 'location'] as const) {
      for (const extra of ['address', 'phone', 'email', 'latitude', 'notes', 'contact_name']) {
        const flags = flagsOf(on(harbor(), revision('s1', createNamed(type, { name: 'Harbor Diner', [extra]: 'x' }))));
        expect(flags).toContainEqual({ kind: 'outside_scope', what: 'field', name: extra });
      }
      expect(flagsOf(on(harbor(), revision('s1', createNamed(type, { name: '  ' }))))).toContainEqual({ kind: 'invalid', field: 'name', problem: 'empty' });
      expect(flagsOf(on(harbor(), revision('s1', createNamed(type, { name: 'A\nB' }))))).toContainEqual({ kind: 'invalid', field: 'name', problem: 'type' });
      // Round 2 (L3): one with no name at all is flagged as empty too, and never applied.
      expect(flagsOf(on(harbor(), revision('s1', createNamed(type, {}))))).toContainEqual({ kind: 'invalid', field: 'name', problem: 'empty' });
      // No update and no trash of either: only a create.
      expect(flagsOf(on(harbor(), revision('s1', { kind: 'trash', target_id: 'pier', target_type: type, data: {} })))).toContainEqual({ kind: 'outside_scope', what: 'kind', name: 'trash' });
    }
    // The assistant's row has neither type.
    const assistant = revision('s1', { ...createNamed('location', { name: 'Harbor Diner' }), source: 'mcp' });
    delete assistant.props.scope;
    expect(flagsOf(on(harbor(), assistant))).toContainEqual({ kind: 'outside_scope', what: 'type', name: 'location' });
  });

  it('flags a new scene’s number any scene has, live or in the Trash, at every review, with words naming it', () => {
    const live = flagsOf(on(harbor(), revision('s1', createScene({ number: '2', name: 'DECK' }))));
    expect(live).toContainEqual({ kind: 'invalid', field: 'number', problem: 'taken', number: '2', inTrash: false });
    const trashed = flagsOf(on(harbor(), revision('s1', createScene({ number: '9', name: 'GALLEY' }))));
    expect(trashed).toContainEqual({ kind: 'invalid', field: 'number', problem: 'taken', number: '9', inTrash: true });
    expect(reviewFlagWords({ kind: 'invalid', field: 'number', problem: 'taken', number: '2', inTrash: false })).toBe('Can’t be applied: SC 02 is on the board already.');
    expect(reviewFlagWords({ kind: 'invalid', field: 'number', problem: 'taken', number: '9', inTrash: true })).toBe('Can’t be applied: SC 09 is in the Trash. Restore that one instead, and reject this.');
    setLocale('es');
    expect(reviewFlagWords({ kind: 'invalid', field: 'number', problem: 'taken', number: '2', inTrash: false })).toBe('No se puede aplicar: ESC 02 ya está en el storyboard.');
    expect(reviewFlagWords({ kind: 'invalid', field: 'number', problem: 'taken', number: '9', inTrash: true })).toBe('No se puede aplicar: ESC 09 está en la Papelera. Restaura esa en su lugar y rechaza esta.');
    setLocale('en');
    // Free when suggested, taken once a person adds a scene 12 by hand: caught at the next review.
    const free = on(harbor(), revision('s1', createScene({ number: '12', name: 'HARBOR DINER' })));
    expect(flagsOf(free)).toEqual([]);
    const handMade = on(free, record('sc12', 'scene', 'p', { number: '12', name: 'BY HAND' }, 'h'));
    expect(flagsOf(handMade)).toContainEqual({ kind: 'invalid', field: 'number', problem: 'taken', number: '12', inTrash: false });
    // A number that isn't a scene number is refused too.
    expect(flagsOf(on(harbor(), revision('s1', createScene({ number: '12-14', name: 'X' }))))).toContainEqual({ kind: 'invalid', field: 'number', problem: 'choice' });
  });

  it('flags an unknown scope value and never applies it; an older version flags the prop it doesn’t know as newer', () => {
    const unknown = on(harbor(), revision('s1', { ...update('sc2', { name: 'STERN' }), scope: 'department_art' }));
    const review = reviewSuggestion(unknown, 'p', 's1');
    expect(review?.flags).toContainEqual({ kind: 'outside_scope', what: 'field', name: 'scope' });
    expect(review?.canApply).toBe(false);
    expect(applySuggestionChanges(unknown, 'p', 's1', { by: 'local' }).changes).toBeNull();
    // To a version before 7.11, `scope` was a prop it didn't know, as `scope_rule` is to this one: needs a newer
    // Storiiboard, never applied, even for a field the assistant's row allows.
    const newer = on(harbor(), revision('s1', { ...update('sc2', { name: 'STERN' }), scope_rule: 'x' }));
    const read = reviewSuggestion(newer, 'p', 's1');
    expect(read?.flags).toContainEqual({ kind: 'newer', what: 'field', name: 'scope_rule' });
    expect(read?.canApply).toBe(false);
  });

  it('keeps every stored entry that isn’t a live character at the end of the list it writes', () => {
    const base = on(harbor(), record('sc2', 'scene', 'p', { number: '2', name: 'DECK', character_ids: ['gone', 'mara'] }, 'V'));
    const review = reviewSuggestion(on(base, revision('s1', update('sc2', { character_ids: ['teo'] }, { character_ids: ['mara'] }))), 'p', 's1');
    expect(review?.writes).toEqual([{ kind: 'update', id: 'sc2', set: { character_ids: ['teo', 'gone'] } }]);
  });
});

describe('a revised script’s new characters and places, linked within the group', () => {
  let folder: TestFolder;
  let project: Project;
  let p: string;
  beforeEach(async () => {
    folder = makeTestFolder();
    project = await createProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
    p = project.projectId;
  });
  afterEach(async () => {
    await project.close();
    folder.remove();
  });

  const records = async () => Object.fromEntries((await loadRecords(project.file)).map((r) => [r.id, r]));
  const make = (id: string, type: SbdRecord['type'], props: Props, sortKey: string): Change => ({ kind: 'create', record: { id, type, parentId: p, sortKey, props } });
  const suggest = (id: string, props: Props, sortKey: string, extra: Props = {}): Change =>
    make(id, 'suggestion', { status: 'pending', source: 'app', scope: 'script_revision', change_file_id: 'g1', author: { name: '', role: '' }, note: '', suggested_at: at, ...props, ...extra }, sortKey);
  const ids = { char: '11111111-1111-4111-8111-111111111111', place: '22222222-2222-4222-8222-222222222222', scene: '33333333-3333-4333-8333-333333333333', update: '44444444-4444-4444-8444-444444444444' };

  /** Scene 1 on the board; a group adding Teo and the Harbor Diner, a scene 2 naming both, and scene 1 given Teo. */
  async function group(extra: Props = {}): Promise<void> {
    await apply(project.file, [make('sc1', 'scene', { number: '1', name: 'TICKET OFFICE', character_ids: ['mara'] }, 'M'), make('mara', 'character', { name: 'MARA' }, 'M')]);
    await apply(project.file, [
      suggest(ids.char, { kind: 'create', target_id: null, target_type: 'character', target_label: 'TEO', data: { type: 'character', parent_id: p, after_id: null, props: { name: 'TEO' } } }, 'a', extra),
      suggest(ids.place, { kind: 'create', target_id: null, target_type: 'location', target_label: 'Harbor Diner', data: { type: 'location', parent_id: p, after_id: null, props: { name: 'Harbor Diner' } } }, 'b'),
      suggest(ids.scene, { kind: 'create', target_id: null, target_type: 'scene', target_label: 'SC 2', data: { type: 'scene', parent_id: p, after_id: 'sc1', props: { number: '2', name: 'HARBOR DINER', int_ext: 'INT', location_id: ids.place, character_ids: ['mara', ids.char] } } }, 'c'),
      suggest(ids.update, { kind: 'update', target_id: 'sc1', target_type: 'scene', target_label: 'SC 1', target_updated_at: '2999-01-01T00:00:00.000Z', data: { props: { character_ids: ['mara', ids.char] }, before: {} } }, 'd'),
    ]);
  }

  it('waits while they are pending, then reads them as what they made', async () => {
    await group();
    let now = await records();
    expect(reviewSuggestion(now, p, ids.scene)?.flags).toContainEqual({ kind: 'waiting_link', on: ids.char });
    expect(reviewSuggestion(now, p, ids.update)?.flags).toContainEqual({ kind: 'waiting_link', on: ids.char });
    expect(reviewSuggestion(now, p, ids.scene)?.canApply).toBe(false);
    expect((await applySuggestion(project.file, p, ids.char)).applied).toBe(true);
    now = await records();
    // Teo is made; the scene still waits for its place.
    expect(reviewSuggestion(now, p, ids.scene)?.flags).toContainEqual({ kind: 'waiting_link', on: ids.place });
    expect((await applySuggestion(project.file, p, ids.place)).applied).toBe(true);
    expect((await applySuggestion(project.file, p, ids.scene)).applied).toBe(true);
    expect((await applySuggestion(project.file, p, ids.update)).applied).toBe(true);
    now = await records();
    const teo = Object.values(now).find((r) => r.type === 'character' && r.props.name === 'TEO');
    const diner = Object.values(now).find((r) => r.type === 'location' && r.props.name === 'Harbor Diner');
    expect(teo?.props).toEqual({ name: 'TEO' });
    expect(diner?.props).toEqual({ name: 'Harbor Diner' });
    const scene2 = Object.values(now).find((r) => r.type === 'scene' && r.props.number === '2');
    expect(scene2?.props).toMatchObject({ number: '2', location_id: diner?.id, character_ids: ['mara', teo?.id] });
    expect(now.sc1?.props.character_ids).toEqual(['mara', teo?.id]);
    // The decisions name what they made.
    expect(now[ids.char]?.props.created_id).toBe(teo?.id);
  });

  it('leaves a rejected character out of the list, and a rejected place off the scene', async () => {
    await group();
    expect(await rejectSuggestion(project.file, ids.char)).toBe(true);
    expect(await rejectSuggestion(project.file, ids.place)).toBe(true);
    const now = await records();
    const review = reviewSuggestion(now, p, ids.scene);
    expect(review?.flags).toEqual([]);
    const create = review?.writes.find((change): change is Extract<Change, { kind: 'create' }> => change.kind === 'create' && change.record.type === 'scene');
    expect(create?.record.props).toMatchObject({ number: '2', character_ids: ['mara'] });
    expect(create?.record.props).not.toHaveProperty('location_id');
    expect(reviewSuggestion(now, p, ids.update)?.flags).toContainEqual({ kind: 'no_change' });
  });

  it('links a name the project has live by then to that record, never making it twice', async () => {
    await group();
    await apply(project.file, [make('teo', 'character', { name: 'teo ' }, 'V')]);
    const now = await records();
    const review = reviewSuggestion(now, p, ids.char);
    expect(review?.flags).toEqual([{ kind: 'existing', type: 'character', id: 'teo' }]);
    expect(review?.canApply).toBe(true);
    expect(review?.writes).toEqual([]);
    expect(reviewFlagWords({ kind: 'existing', type: 'character', id: 'teo' })).toContain('Apply links to it');
    expect((await applySuggestion(project.file, p, ids.char)).applied).toBe(true);
    const after = await records();
    expect(Object.values(after).filter((r) => r.type === 'character' && typeof r.props.name === 'string' && r.props.name.trim().toLowerCase() === 'teo')).toHaveLength(1);
    expect(after[ids.char]?.props.created_id).toBe('teo');
    await applySuggestion(project.file, p, ids.place);
    await applySuggestion(project.file, p, ids.scene);
    const scene2 = Object.values(await records()).find((r) => r.type === 'scene' && r.props.number === '2');
    expect(scene2?.props.character_ids).toEqual(['mara', 'teo']);
  });

  it('follows a link only to the app’s own revision create: a change file’s create can’t stand in', async () => {
    await group({ source: 'mcp' });
    const now = await records();
    const review = reviewSuggestion(now, p, ids.scene);
    expect(review?.flags).not.toContainEqual({ kind: 'waiting_link', on: ids.char });
    expect(review?.flags).toContainEqual({ kind: 'invalid', field: 'character_ids', problem: 'not_found' });
    expect(review?.canApply).toBe(false);
  });

  it('Apply the rest takes the new character and place before the scene that waits on them, never the update', async () => {
    await group();
    const now = await records();
    const [found] = suggestionGroups(now, p);
    expect(found?.id).toBe('g1');
    if (!found) return;
    const rest = restToApply(found, groupReviews(now, p, found, NO_SLATE_NUMBERS));
    expect(rest).toEqual([ids.char, ids.place, ids.scene]);
    for (const id of rest) expect((await applySuggestion(project.file, p, id)).applied).toBe(true);
    const after = await records();
    expect(Object.values(after).some((r) => r.type === 'scene' && r.props.number === '2' && r.trashedAt === null)).toBe(true);
    expect(after[ids.update]?.props.status).toBe('pending');
  });

  it('flags every pending link, so Apply the rest counts only what it applies: a clean character, a place flagged existing', async () => {
    await group();
    // A place of that name made by hand meanwhile: the place's create is flagged `existing`, which Apply the rest never takes.
    await apply(project.file, [make('diner', 'location', { name: 'harbor diner' }, 'z')]);
    let now = await records();
    expect(reviewSuggestion(now, p, ids.scene)?.flags).toEqual(
      expect.arrayContaining([
        { kind: 'waiting_link', on: ids.char },
        { kind: 'waiting_link', on: ids.place },
      ]),
    );
    expect(reviewSuggestion(now, p, ids.place)?.flags).toEqual([{ kind: 'existing', type: 'location', id: 'diner' }]);
    const [found] = suggestionGroups(now, p);
    if (!found) throw new Error('no group');
    const rest = restToApply(found, groupReviews(now, p, found, NO_SLATE_NUMBERS));
    // The scene waits on the place too, which the rest doesn't take: only the character, which is what it applies.
    expect(rest).toEqual([ids.char]);
    let applied = 0;
    for (const id of rest) if ((await applySuggestion(project.file, p, id)).applied) applied += 1;
    expect(applied).toBe(rest.length);
    now = await records();
    expect(now[ids.scene]?.props.status).toBe('pending');
    expect(reviewSuggestion(now, p, ids.scene)?.flags).toEqual([{ kind: 'waiting_link', on: ids.place }]);
  });

  it('flags a new character or place with no name, or an empty one, and never applies it', async () => {
    await group();
    for (const [type, nameless, blank] of [
      ['character', '55555555-5555-4555-8555-555555555555', '66666666-6666-4666-8666-666666666666'],
      ['location', '77777777-7777-4777-8777-777777777777', '88888888-8888-4888-8888-888888888888'],
    ] as const) {
      await apply(project.file, [
        suggest(nameless, { kind: 'create', target_id: null, target_type: type, target_label: '', data: { type, parent_id: p, after_id: null, props: {} } }, `e${type}`),
        suggest(blank, { kind: 'create', target_id: null, target_type: type, target_label: '', data: { type, parent_id: p, after_id: null, props: { name: '' } } }, `f${type}`),
      ]);
      const now = await records();
      for (const id of [nameless, blank]) {
        const review = reviewSuggestion(now, p, id);
        expect(review?.flags, `${type} ${id}`).toContainEqual({ kind: 'invalid', field: 'name', problem: 'empty' });
        expect(review?.canApply).toBe(false);
        expect(review?.writes).toEqual([]);
        expect((await applySuggestion(project.file, p, id)).applied).toBe(false);
      }
      const after = await records();
      expect(Object.values(after).filter((r) => r.type === type && (r.props.name === undefined || r.props.name === ''))).toEqual([]);
    }
  });
});
