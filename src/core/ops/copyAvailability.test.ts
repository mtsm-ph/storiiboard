import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setLocale } from '../i18n';
import { addStretch, personStretches, removeStretch } from '../model/availability';
import { COPIES_META_KEY } from '../model/copyKeys';
import type { Props, SbdRecord } from '../model/record';
import { proposedChange, reviewFlagWords, reviewSuggestion } from '../model/suggestion';
import { departmentRow } from '../model/suggestionScope';
import { nodeDriver } from '../storage/nodeDriver';
import { createProject, type Project } from '../storage/project';
import { writeSignedChangeFile, type SignedBody, type SignedChangeFile } from '../storage/signedChangeFile';
import { makeTestFolder, type TestFolder } from '../storage/testFolder';
import { bringInAnyChangeFile, copyBringInChanges, createIdsOf, heldSince } from './copyBringIn';
import { apply, emptyTrash, loadRecords, log, restoreTo, undo } from './ops';
import { applySuggestion } from './suggestions';

// The availability row (D.3c; docs/SBD_FORMAT.md, "What a department may change (D.3)"): a copy's changes to its own
// people's unavailable dates, brought in from its signed file and applied through Cast and crew's own edits. Its person
// must be the department's own as the copy held them; dates and state as Cast and crew takes them; a note only on a
// stretch made in the copy; never moved to another person. Cast's and Client's rows hold availability alone. Made-up
// project and people: Harbor Lights, Robin Vale.

const keyOf = (seed: number) => Buffer.from(Array.from({ length: 32 }, (_, i) => (i * 13 + seed) % 256)).toString('base64url');
const WARDROBE_COPY = '2b3c4d5e-0000-4000-8000-00000000d001';
const CAST_COPY = '2b3c4d5e-0000-4000-8000-00000000d002';
const CLIENT_COPY = '2b3c4d5e-0000-4000-8000-00000000d003';
const WARDROBE_KEY = keyOf(1);
const CAST_KEY = keyOf(2);
const CLIENT_KEY = keyOf(3);

// Stretches the project holds when the copies are made, and ids a copy's create may name (lowercase UUIDs).
const HELD = '0b1c0000-0000-4000-8000-0000000000e1';
const HELD_SAM = '0b1c0000-0000-4000-8000-0000000000e2';
const HELD_TRASHED = '0b1c0000-0000-4000-8000-0000000000e3';
const HELD_GUS = '0b1c0000-0000-4000-8000-0000000000e4';
const HELD_UNDONE = '0b1c0000-0000-4000-8000-0000000000e5';
const NEW_ONE = '0b1c0000-0000-4000-8000-0000000000f1';
const NEW_THREE = '0b1c0000-0000-4000-8000-0000000000f3';
const NEW_TWO = '0b1c0000-0000-4000-8000-0000000000f2';

const at = '2026-12-09T08:00:00.000Z';
const group = (n: number) => `${String(n).padStart(8, '0')}-3333-4333-8333-333333333333`;

type Op = SignedBody['changes'][number]['ops'][number];

let folder: TestFolder;
let project: Project;
let projectId: string;
let madeAt = '';

beforeEach(async () => {
  setLocale('en');
  folder = makeTestFolder();
  project = await createProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
  projectId = project.projectId;
  const make = (id: string, type: SbdRecord['type'], parentId: string, props: Props, sortKey = 'a') => ({ kind: 'create' as const, record: { id, type, parentId, sortKey, props } });
  const away = (from: string, to: string) => ({ from, to, state: 'unavailable', note: '' });
  await apply(project.file, [
    make('sc1', 'scene', projectId, { number: '1', name: 'PIER' }),
    make('f1', 'shot', 'sc1', { number: '1A', status: 'need' }),
    make('robin', 'person', projectId, { name: 'Robin Vale', departments: ['wardrobe'] }),
    make('sam', 'person', projectId, { name: 'Sam Ortiz', departments: ['wardrobe'] }, 'b'),
    make('teo', 'person', projectId, { name: 'Teo Park', departments: ['camera'] }, 'c'),
    make('mara', 'person', projectId, { name: 'Mara Quinn', departments: ['wardrobe'] }, 'd'),
    make('rosa', 'person', projectId, { name: 'Rosa Diaz', role: 'cast' }, 'e'),
    make('cleo', 'person', projectId, { name: 'Cleo Hart', role: 'client' }, 'f'),
    make(HELD, 'availability', 'robin', { ...away('2026-12-20', '2026-12-22'), note: 'Dentist' }),
    make(HELD_SAM, 'availability', 'sam', away('2026-12-23', '2026-12-23')),
    make(HELD_TRASHED, 'availability', 'robin', away('2026-11-01', '2026-11-01'), 'b'),
    // D.3c review: Gus (wardrobe) and his stretch, to be emptied from the Trash; Kit (wardrobe), whose stretch is undone.
    make('gus', 'person', projectId, { name: 'Gus Lane', departments: ['wardrobe'] }, 'g'),
    make(HELD_GUS, 'availability', 'gus', away('2026-12-29', '2026-12-29')),
    make('kit', 'person', projectId, { name: 'Kit Moss', departments: ['wardrobe'] }, 'h'),
  ]);
  await apply(project.file, [make(HELD_UNDONE, 'availability', 'kit', away('2026-12-30', '2026-12-30'))]);
  await apply(project.file, removeStretch(Object.fromEntries((await loadRecords(project.file)).map((r) => [r.id, r])), HELD_TRASHED));
  const [last] = (await log(project.file)).slice(-1);
  madeAt = new Date(Date.parse(last?.timestamp ?? '')).toISOString();
  const entry = (copyId: string, key: string, departments: string[]) => ({ copy_id: copyId, departments, made_at: madeAt, made_by: null, key, revoked_at: null, made: true });
  const copies = { format: 1, copies: [entry(WARDROBE_COPY, WARDROBE_KEY, ['wardrobe']), entry(CAST_COPY, CAST_KEY, ['cast']), entry(CLIENT_COPY, CLIENT_KEY, ['client'])] };
  await project.file.tx([{ sql: "INSERT INTO meta (id, key, value, created_at, updated_at) VALUES ('m-copies', ?, ?, 't', 't')", params: [COPIES_META_KEY, JSON.stringify(copies)] }]);
  // After the copies were made: Mara moves to camera.
  await apply(project.file, [{ kind: 'update', id: 'mara', set: { departments: ['camera'] } }]);
});

afterEach(async () => {
  await project.close().catch(() => undefined);
  folder.remove();
});

const records = async (): Promise<Record<string, SbdRecord>> => Object.fromEntries((await loadRecords(project.file)).map((r) => [r.id, r]));

let sent = 0;

/** A copy's file of one change, signed as Send my changes… signs one, brought into Harbor Lights: its suggestions. */
async function bring(copyId: string, key: string, ops: Op[]): Promise<SbdRecord[]> {
  sent += 1;
  const id = `8e0f3c52-5a0e-4c47-9a7e-${String(sent).padStart(12, '0')}`;
  const body: SignedBody = { id, projectId, projectName: 'Harbor Lights', copyId, createdAt: at, sender: { name: 'Robin Vale' }, changes: [{ group: group(200 + sent), at, author: 'Robin Vale', ops }] };
  const done = await bringInAnyChangeFile(project.file, projectId, new TextEncoder().encode(await writeSignedChangeFile(body, key)), { author: 'Kevin' });
  expect(done.ok).toBe(true);
  return (await loadRecords(project.file)).filter((r) => r.type === 'suggestion' && r.props.change_file_id === id);
}

const add = (id: string, personId: string, props: Props): Op => ({
  kind: 'create',
  target: { id, type: 'availability', label: '' },
  data: { type: 'availability', parent_id: personId, after_id: null, props },
});
const change = (id: string, props: Props, before: Props): Op => ({ kind: 'update', target: { id, type: 'availability', label: '', updated_at: at }, data: { props, before } });
const away = (from: string, to: string, note?: string): Props => ({ from, to, state: 'unavailable', ...(note === undefined ? {} : { note }) });

const review = async (suggestion: SbdRecord | undefined) => reviewSuggestion(await records(), projectId, suggestion?.id ?? '');

/** Brought in outside the scope: flagged, never applied. */
const outside = async (copyId: string, key: string, op: Op) => {
  const [made] = await bring(copyId, key, [op]);
  expect(made?.props.scope, JSON.stringify(op.target)).toBe('outside');
  expect((await review(made))?.canApply).toBe(false);
};

describe('a department’s own people’s dates, brought in', () => {
  it('applies a stretch made in the copy whole, its note included, as Cast and crew’s Add dates makes one', async () => {
    const [made] = await bring(WARDROBE_COPY, WARDROBE_KEY, [add(NEW_ONE, 'robin', away('2027-01-05', '2027-01-06', '  Fitting in town '))]);
    expect(made?.props.scope).toBe('department:wardrobe');
    expect((await applySuggestion(project.file, projectId, made?.id ?? '')).applied).toBe(true);
    const now = await records();
    expect(now[NEW_ONE]).toMatchObject({ type: 'availability', parentId: 'robin', trashedAt: null, props: { from: '2027-01-05', to: '2027-01-06', state: 'unavailable', note: 'Fitting in town' } });
    expect(personStretches(now, 'robin').map((s) => s.record.id)).toEqual([HELD, NEW_ONE]);
  });

  it('applies a held stretch’s new dates, but never a note for it: that is outside the scope', async () => {
    const [moved] = await bring(WARDROBE_COPY, WARDROBE_KEY, [change(HELD, { to: '2026-12-24' }, { to: '2026-12-22' })]);
    expect(moved?.props.scope).toBe('department:wardrobe');
    expect((await applySuggestion(project.file, projectId, moved?.id ?? '')).applied).toBe(true);
    // The note the project keeps stays as it is: the copy never held it.
    expect((await records())[HELD]?.props).toMatchObject({ from: '2026-12-20', to: '2026-12-24', note: 'Dentist' });

    const [noted] = await bring(WARDROBE_COPY, WARDROBE_KEY, [change(HELD, { note: 'Changed' }, {})]);
    expect(noted?.props.scope).toBe('outside');
    expect((await review(noted))?.canApply).toBe(false);
    // Read under the row itself, a note on an update is outside the scope by field.
    const flags = proposedChange(
      await records(),
      projectId,
      { kind: 'update', targetId: HELD, targetType: 'availability', targetUpdatedAt: null, data: { kind: 'update', props: new Map([['note', 'Changed']]), before: new Map() } },
      departmentRow('wardrobe'),
    ).flags;
    expect(flags).toContainEqual({ kind: 'outside_scope', what: 'field', name: 'note' });
  });

  it('brings back a held stretch from the Trash, but never with a note; never one in the Trash when the copy was made', async () => {
    // In the Trash before the copy was made: the copy never held it.
    await outside(WARDROBE_COPY, WARDROBE_KEY, add(HELD_TRASHED, 'robin', away('2026-11-01', '2026-11-01')));
    // Removed since (the copy's own trash, applied): it brings it back.
    await apply(project.file, removeStretch(await records(), HELD));
    const [noted] = await bring(WARDROBE_COPY, WARDROBE_KEY, [add(HELD, 'robin', away('2026-12-20', '2026-12-22', 'Sick'))]);
    // The bring-in holds a held stretch's note to what the copy held: outside.
    expect(noted?.props.scope).toBe('outside');
    const flags = proposedChange(
      await records(),
      projectId,
      {
        kind: 'create',
        targetId: null,
        targetType: 'availability',
        targetUpdatedAt: null,
        createId: HELD,
        data: { kind: 'create', type: 'availability', parentId: 'robin', afterId: null, props: new Map(Object.entries(away('2026-12-20', '2026-12-22', 'Sick'))) },
      },
      departmentRow('wardrobe'),
    ).flags;
    expect(flags).toContainEqual({ kind: 'outside_scope', what: 'field', name: 'note' });
    const [back] = await bring(WARDROBE_COPY, WARDROBE_KEY, [add(HELD, 'robin', away('2026-12-20', '2026-12-22'))]);
    expect(back?.props.scope).toBe('department:wardrobe');
    expect((await applySuggestion(project.file, projectId, back?.id ?? '')).applied).toBe(true);
    // Back, with the note the project kept.
    expect((await records())[HELD]).toMatchObject({ trashedAt: null, props: { note: 'Dentist' } });

    // Review 2: that Bring back was a restore, not a stretch made in the copy, so removed and brought back again with a
    // note, it is still outside, and the project's note stays.
    await apply(project.file, removeStretch(await records(), HELD));
    const [again] = await bring(WARDROBE_COPY, WARDROBE_KEY, [add(HELD, 'robin', away('2026-12-20', '2026-12-22', 'Overwritten'))]);
    expect(again?.props.scope).toBe('outside');
    expect((await review(again))?.canApply).toBe(false);
    // Read under Wardrobe's row as if the bring-in had put it there, the review itself refuses the note too.
    await apply(project.file, [{ kind: 'update', id: again?.id ?? '', set: { scope: 'department:wardrobe' } }]);
    expect((await review(again))?.flags).toContainEqual({ kind: 'outside_scope', what: 'field', name: 'note' });
    expect((await records())[HELD]?.props.note).toBe('Dentist');
  });

  it('removes a stretch as Cast and crew’s Remove does: a trash op', async () => {
    const [removed] = await bring(WARDROBE_COPY, WARDROBE_KEY, [{ kind: 'trash', target: { id: HELD_SAM, type: 'availability', label: '', updated_at: at } }]);
    expect(removed?.props.scope).toBe('department:wardrobe');
    expect((await applySuggestion(project.file, projectId, removed?.id ?? '')).applied).toBe(true);
    const now = await records();
    expect(now[HELD_SAM]?.trashedAt).not.toBeNull();
    expect(personStretches(now, 'sam')).toEqual([]);
    const [last] = (await log(project.file)).slice(-1);
    expect(last?.kind).toBe('edit');
  });
});

describe('what the availability row refuses', () => {
  it('refuses another department’s person, and a person whose departments changed since the copy was made', async () => {
    await outside(WARDROBE_COPY, WARDROBE_KEY, add(NEW_ONE, 'teo', away('2027-01-05', '2027-01-05')));
    await outside(WARDROBE_COPY, WARDROBE_KEY, add(NEW_TWO, 'mara', away('2027-01-05', '2027-01-05')));
  });

  it('refuses a person whose role changed since, and one put in the Trash since', async () => {
    await apply(project.file, [
      { kind: 'update', id: 'rosa', set: { role: 'other' } },
      { kind: 'update', id: 'rosa', set: { role: 'cast' } },
      { kind: 'trash', id: 'sam' },
    ]);
    await apply(project.file, [{ kind: 'restore', id: 'sam' }]);
    // Rosa is cast again and Sam is back, but neither is as the copy held them.
    await outside(CAST_COPY, CAST_KEY, add(NEW_ONE, 'rosa', away('2027-01-05', '2027-01-05')));
    await outside(WARDROBE_COPY, WARDROBE_KEY, change(HELD_SAM, { to: '2026-12-24' }, { to: '2026-12-23' }));
  });

  it('refuses a stretch moved to another person', async () => {
    await apply(project.file, removeStretch(await records(), HELD_SAM));
    // Sam's stretch brought back under Robin, both wardrobe's own.
    await outside(WARDROBE_COPY, WARDROBE_KEY, add(HELD_SAM, 'robin', away('2026-12-23', '2026-12-23')));
    const flags = proposedChange(
      await records(),
      projectId,
      {
        kind: 'create',
        targetId: null,
        targetType: 'availability',
        targetUpdatedAt: null,
        createId: HELD_SAM,
        data: { kind: 'create', type: 'availability', parentId: 'robin', afterId: null, props: new Map(Object.entries(away('2026-12-23', '2026-12-23'))) },
      },
      departmentRow('wardrobe'),
    ).flags;
    expect(flags).toContainEqual({ kind: 'outside_scope', what: 'record', name: 'availability' });
  });

  it('refuses dates Cast and crew wouldn’t take, and a state other than unavailable', async () => {
    const flagsOf = async (op: Op) => {
      const [made] = await bring(WARDROBE_COPY, WARDROBE_KEY, [op]);
      expect(made?.props.scope).toBe('department:wardrobe');
      const read = await review(made);
      expect(read?.canApply).toBe(false);
      return read?.flags ?? [];
    };
    expect(await flagsOf(add(NEW_ONE, 'robin', away('2027-02-30', '2027-03-01')))).toContainEqual({ kind: 'invalid', field: 'from', problem: 'choice' });
    expect(await flagsOf(add(NEW_ONE, 'robin', away('2027-03-02', '2027-03-01')))).toContainEqual({ kind: 'invalid', field: 'to', problem: 'range' });
    expect(await flagsOf(add(NEW_ONE, 'robin', away('2027-01-01', '2028-01-03')))).toContainEqual({ kind: 'invalid', field: 'to', problem: 'range' });
    expect(await flagsOf(add(NEW_ONE, 'robin', { from: '2027-01-01' }))).toContainEqual({ kind: 'invalid', field: 'to', problem: 'empty' });
    expect(await flagsOf(change(HELD, { to: '2026-12-01' }, { to: '2026-12-22' }))).toContainEqual({ kind: 'invalid', field: 'to', problem: 'range' });
    expect(await flagsOf(add(NEW_ONE, 'robin', { ...away('2027-01-01', '2027-01-01'), state: 'available' }))).toContainEqual({ kind: 'invalid', field: 'state', problem: 'choice' });
    expect((await records())[NEW_ONE]).toBeUndefined();
  });
});

describe('cast’s and client’s rows', () => {
  it('take their own people’s dates, by role', async () => {
    const [rosa] = await bring(CAST_COPY, CAST_KEY, [add(NEW_ONE, 'rosa', away('2027-01-05', '2027-01-05'))]);
    expect(rosa?.props.scope).toBe('department:cast');
    expect((await applySuggestion(project.file, projectId, rosa?.id ?? '')).applied).toBe(true);
    const [cleo] = await bring(CLIENT_COPY, CLIENT_KEY, [add(NEW_TWO, 'cleo', away('2027-01-06', '2027-01-06'))]);
    expect(cleo?.props.scope).toBe('department:client');
    expect((await applySuggestion(project.file, projectId, cleo?.id ?? '')).applied).toBe(true);
    const now = await records();
    expect(now[NEW_ONE]?.parentId).toBe('rosa');
    expect(now[NEW_TWO]?.parentId).toBe('cleo');
  });

  it('hold availability only: never a frame’s ticks, and never someone else’s dates', async () => {
    const [ticks] = await bring(CAST_COPY, CAST_KEY, [{ kind: 'update', target: { id: 'f1', type: 'shot', label: '', updated_at: at }, data: { props: { department_status: { cast: { working: true } } }, before: {} } }]);
    expect(proposedChange(await records(), projectId, { kind: 'update', targetId: 'f1', targetType: 'shot', targetUpdatedAt: null, data: { kind: 'update', props: new Map([['department_status', { cast: { working: true } }]]), before: new Map() } }, departmentRow('cast')).flags).toEqual([
      { kind: 'outside_scope', what: 'type', name: 'shot' },
    ]);
    expect((await review(ticks))?.canApply).toBe(false);
    await outside(CAST_COPY, CAST_KEY, add(NEW_ONE, 'robin', away('2027-01-05', '2027-01-05')));
    await outside(CLIENT_COPY, CLIENT_KEY, add(NEW_TWO, 'rosa', away('2027-01-05', '2027-01-05')));
  });
});

// D.3c review: what a create naming a stretch the project no longer holds may bring (H1), a stretch the copy made and
// brought back (L3), a removal the project made first (M2), and parts a row doesn't hold (L1).
describe('a create naming a stretch the project no longer holds', () => {
  it('is outside when the project’s History undid the stretch since the copy was made, note or none', async () => {
    // Undo Mara's move, the Trash of the old stretch, then Kit's stretch itself: a hard removal.
    await undo(project.file);
    await undo(project.file);
    await undo(project.file);
    expect((await records())[HELD_UNDONE]).toBeUndefined();
    await outside(WARDROBE_COPY, WARDROBE_KEY, add(HELD_UNDONE, 'kit', away('2026-12-30', '2026-12-30', 'Private')));
    await outside(WARDROBE_COPY, WARDROBE_KEY, add(HELD_UNDONE, 'robin', away('2026-12-30', '2026-12-30')));
    // Read under the row as a copy's create with no verdict that it was made there, the note is outside too.
    const flags = proposedChange(
      await records(),
      projectId,
      {
        kind: 'create',
        targetId: null,
        targetType: 'availability',
        targetUpdatedAt: null,
        createId: HELD_UNDONE,
        data: { kind: 'create', type: 'availability', parentId: 'robin', afterId: null, props: new Map(Object.entries(away('2026-12-30', '2026-12-30', 'Private'))) },
      },
      departmentRow('wardrobe'),
    ).flags;
    expect(flags).toContainEqual({ kind: 'outside_scope', what: 'field', name: 'note' });
  });

  it('reads the log only for the ids it is asked about, and still finds an undone and an erased stretch (review 2)', async () => {
    await undo(project.file);
    await undo(project.file);
    await undo(project.file);
    await apply(project.file, [{ kind: 'trash', id: 'gus' }]);
    expect(await emptyTrash(project.file)).not.toBeNull();
    const asked = await heldSince(project.file, madeAt, [HELD_UNDONE, HELD_GUS, NEW_ONE]);
    expect([...asked.logged].sort()).toEqual([HELD_UNDONE, HELD_GUS].sort());
    expect((await heldSince(project.file, madeAt, [HELD_UNDONE])).logged).toEqual(new Set([HELD_UNDONE]));
    // Nothing asked, nothing read: the held stretch's own id isn't in it.
    expect((await heldSince(project.file, madeAt, [])).logged.size).toBe(0);
    // Review 3: of those asked, the ones a step wrote at or before the copy was made.
    expect([...asked.before].sort()).toEqual([HELD_UNDONE, HELD_GUS].sort());
  });

  it('is outside after a History restore to before a held stretch and back, though the copy brought it back (review 3)', async () => {
    const [first] = await log(project.file);
    // Removed in the project, then brought back by the copy (a restore: this copy's applied create names it).
    await apply(project.file, removeStretch(await records(), HELD_UNDONE));
    const [back] = await bring(WARDROBE_COPY, WARDROBE_KEY, [add(HELD_UNDONE, 'kit', away('2026-12-30', '2026-12-30'))]);
    expect(back?.props.scope).toBe('department:wardrobe');
    expect((await applySuggestion(project.file, projectId, back?.id ?? '')).applied).toBe(true);
    const [newest] = (await log(project.file)).slice(-1);
    // Restore to before the stretch was made, then to after: History makes it again, a new write since the copy.
    await restoreTo(project.file, first?.id ?? null);
    expect((await records())[HELD_UNDONE]).toBeUndefined();
    await restoreTo(project.file, newest?.id ?? null);
    expect((await records())[HELD_UNDONE]?.trashedAt).toBeNull();
    const since = await heldSince(project.file, madeAt, [HELD_UNDONE]);
    expect(since.made.has(HELD_UNDONE)).toBe(true);
    expect(since.before.has(HELD_UNDONE)).toBe(true);
    // Removed, then brought back with a note: outside, and the project keeps its own.
    await apply(project.file, removeStretch(await records(), HELD_UNDONE));
    await outside(WARDROBE_COPY, WARDROBE_KEY, add(HELD_UNDONE, 'kit', away('2026-12-30', '2026-12-30', 'Overwritten')));
    expect((await records())[HELD_UNDONE]?.props.note).toBe('');
    // And the splitter itself, with the stretch read as gone (where only madeInCopy decides): made again since the copy
    // and named by this copy's applied create, yet written before the copy was made, so never made in it.
    const gone = Object.fromEntries(Object.entries(await records()).filter(([id]) => id !== HELD_UNDONE));
    const op = add(HELD_UNDONE, 'kit', away('2026-12-30', '2026-12-30', 'Overwritten'));
    const body: SignedChangeFile = {
      id: '8e0f3c52-5a0e-4c47-9a7e-0000000000ff',
      projectId,
      copyId: WARDROBE_COPY,
      departments: ['wardrobe'],
      createdAt: at,
      sender: { name: 'Robin Vale', personId: null },
      changes: [{ group: group(999), at, author: 'Robin Vale', ops: [{ ...op, data: op.data ?? null }] }],
    };
    const built = copyBringInChanges(gone, projectId, body, ['wardrobe'], await heldSince(project.file, madeAt, createIdsOf(body)));
    const made = built.changes.flatMap((c) => (c.kind === 'create' ? [c.record.props] : []));
    expect(made.map((props) => props?.scope)).toEqual(['outside']);
  });

  it('is outside when the project made the stretch since and took it away again', async () => {
    await apply(project.file, addStretch(await records(), 'robin', '2027-02-01', '2027-02-01', '', NEW_THREE));
    await undo(project.file);
    expect((await records())[NEW_THREE]).toBeUndefined();
    await outside(WARDROBE_COPY, WARDROBE_KEY, add(NEW_THREE, 'robin', away('2027-02-01', '2027-02-01', 'Mine now')));
  });

  it('is outside when Empty Trash erased the stretch with its person, and never lands under another person', async () => {
    await apply(project.file, [{ kind: 'trash', id: 'gus' }]);
    expect(await emptyTrash(project.file)).not.toBeNull();
    const now = await records();
    expect(now.gus).toBeUndefined();
    expect(now[HELD_GUS]).toBeUndefined();
    await outside(WARDROBE_COPY, WARDROBE_KEY, add(HELD_GUS, 'robin', away('2026-12-29', '2026-12-29', 'Private')));
    expect((await records())[HELD_GUS]).toBeUndefined();
  });

  it('counts as made in the copy when this copy made it, even once the project holds it in the Trash (L3)', async () => {
    const [made] = await bring(WARDROBE_COPY, WARDROBE_KEY, [add(NEW_ONE, 'robin', away('2027-01-05', '2027-01-06', 'Fitting'))]);
    expect((await applySuggestion(project.file, projectId, made?.id ?? '')).applied).toBe(true);
    const [removed] = await bring(WARDROBE_COPY, WARDROBE_KEY, [{ kind: 'trash', target: { id: NEW_ONE, type: 'availability', label: '', updated_at: at } }]);
    expect((await applySuggestion(project.file, projectId, removed?.id ?? '')).applied).toBe(true);
    expect((await records())[NEW_ONE]?.trashedAt).not.toBeNull();
    // Restored in the copy, with its note changed there: it comes back whole, under Wardrobe's row.
    const [back] = await bring(WARDROBE_COPY, WARDROBE_KEY, [add(NEW_ONE, 'robin', away('2027-01-05', '2027-01-06', 'Fitting moved'))]);
    expect(back?.props.scope).toBe('department:wardrobe');
    expect((await applySuggestion(project.file, projectId, back?.id ?? '')).applied).toBe(true);
    expect((await records())[NEW_ONE]).toMatchObject({ trashedAt: null, props: { note: 'Fitting moved' } });
  });
});

describe('a stretch the project removed first (M2)', () => {
  it('reads a copy’s removal of it as no change, and a change to it in its own words', async () => {
    await apply(project.file, removeStretch(await records(), HELD_SAM));
    const [removed] = await bring(WARDROBE_COPY, WARDROBE_KEY, [{ kind: 'trash', target: { id: HELD_SAM, type: 'availability', label: '', updated_at: at } }]);
    const read = await review(removed);
    expect(read?.flags.map((f) => f.kind)).toContain('no_change');
    expect(read?.flags.some((f) => f.kind === 'trashed')).toBe(false);
    expect(read?.writes).toEqual([]);

    const [changed] = await bring(WARDROBE_COPY, WARDROBE_KEY, [change(HELD_SAM, { to: '2026-12-24' }, { to: '2026-12-23' })]);
    const flag = (await review(changed))?.flags.find((f) => f.kind === 'trashed');
    expect(flag).toBeDefined();
    if (!flag) return;
    expect(reviewFlagWords(flag, 'availability')).toBe('Removed in the project since: undo it in History, or reject.');
    setLocale('es');
    expect(reviewFlagWords(flag, 'availability')).toBe('Quitadas en el proyecto desde entonces: deshazlo en el Historial, o rechaza esto.');
  });
});

describe('a part its department’s row doesn’t hold (L1)', () => {
  it('comes in outside for a Cast copy: its ticks, its gear and its settings record', async () => {
    await outside(CAST_COPY, CAST_KEY, { kind: 'update', target: { id: 'f1', type: 'shot', label: '', updated_at: at }, data: { props: { department_status: { cast: { working: true } } }, before: {} } });
    await outside(CAST_COPY, CAST_KEY, {
      kind: 'create',
      target: { id: NEW_THREE, type: 'gear_item', label: 'Robe' },
      data: { type: 'gear_item', parent_id: projectId, after_id: null, props: { name: 'Robe', department: 'cast', quantity: 1, source: 'owned' } },
    });
    await outside(CLIENT_COPY, CLIENT_KEY, {
      kind: 'create',
      target: { id: NEW_ONE, type: 'department', label: '' },
      data: { type: 'department', parent_id: projectId, after_id: null, props: { department: 'client', assistant_may_read: false } },
    });
  });
});
