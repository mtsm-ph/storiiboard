import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setLocale } from '../i18n';
import { personStretches, removeStretch } from '../model/availability';
import { COPIES_META_KEY } from '../model/copyKeys';
import type { Props, SbdRecord } from '../model/record';
import { proposedChange, reviewSuggestion } from '../model/suggestion';
import { departmentRow } from '../model/suggestionScope';
import { nodeDriver } from '../storage/nodeDriver';
import { createProject, type Project } from '../storage/project';
import { writeSignedChangeFile, type SignedBody } from '../storage/signedChangeFile';
import { makeTestFolder, type TestFolder } from '../storage/testFolder';
import { bringInAnyChangeFile } from './copyBringIn';
import { apply, loadRecords, log } from './ops';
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
const NEW_ONE = '0b1c0000-0000-4000-8000-0000000000f1';
const NEW_TWO = '0b1c0000-0000-4000-8000-0000000000f2';

const at = '2026-12-09T08:00:00.000Z';
const group = (n: number) => `${String(n).padStart(8, '0')}-3333-4333-8333-333333333333`;

type Op = SignedBody['changes'][number]['ops'][number];

let folder: TestFolder;
let project: Project;
let projectId: string;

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
  ]);
  await apply(project.file, removeStretch(Object.fromEntries((await loadRecords(project.file)).map((r) => [r.id, r])), HELD_TRASHED));
  const [last] = (await log(project.file)).slice(-1);
  const madeAt = new Date(Date.parse(last?.timestamp ?? '')).toISOString();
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
