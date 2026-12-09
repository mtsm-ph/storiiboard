import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLocale } from '../i18n';
import { COPIES_META_KEY } from '../model/copyKeys';
import type { JsonValue, Props, SbdRecord } from '../model/record';
import { reviewFlagWords, reviewSuggestion, type SuggestionFlag } from '../model/suggestion';
import { readChangeFile } from '../storage/changeFile';
import { copiesOf, copyStillHolds, listCopy, markCopyMade } from '../storage/departmentCopy';
import type { ProjectFile } from '../storage/driver';
import { nodeDriver } from '../storage/nodeDriver';
import { createProject, type Project } from '../storage/project';
import { readSignedChangeFile, writeSignedChangeFile, type SignedBody } from '../storage/signedChangeFile';
import { makeTestFolder, type TestFolder } from '../storage/testFolder';
import { bringInAnyChangeFile, bringInCopyFile, copyBringInChanges, copyHolds, gearSince, MAX_COPY_SUGGESTIONS } from './copyBringIn';
import { apply, loadRecords, log, undo } from './ops';
import { trashScene } from './storyboardEdits';
import { applySuggestion, bringInChangeFile, rejectSuggestion, rejectSuggestionChanges } from './suggestions';

// A department copy's changes brought in (D.4d; docs/SBD_FORMAT.md, "Bringing one in (D.4d)"): real signed files, written
// by the writer the copy uses, read against Harbor Lights' own list of its copies. One suggestion an op, all in one op
// group that one undo takes back; the same file again adds nothing; what a change may touch comes from the project's
// list alone; an op two departments own is split; an undone group is withdrawn and a group sent again is not; a copy's
// create makes its record under the copy's id. Made-up projects and people only: Harbor Lights, Robin Vale, Mara Reed.

const bytes = (text: string) => new TextEncoder().encode(text);

/** Made-up keys in the form the app writes: 32 bytes as base64url. */
const keyOf = (seed: number) => Buffer.from(Array.from({ length: 32 }, (_, i) => (i * 7 + seed) % 256)).toString('base64url');
const WARDROBE_KEY = keyOf(1);
const PAIR_KEY = keyOf(2);
const OTHER_KEY = keyOf(3);
const WARDROBE_COPY = '6f1c0d2e-8a4b-4c3d-9e2f-1a0b9c8d7e6f';
const PAIR_COPY = '7a2d1e3f-9b5c-4d4e-8f30-2b1cad9e8f70';
const OTHER_COPY = '8b3e2f40-ac6d-4e5f-9041-3c2dbeaf9081';
const UNMADE_COPY = '9c4f3051-bd7e-4f60-a152-4d3ecfb0a192';
const CREW_KEY = keyOf(4);
// Records' ids as the app makes them: a copy's create may name only such an id (D.4d review, M1).
const F1 = '0f1a0000-0000-4000-8000-000000000001';
const COAT = '0c0a7000-0000-4000-8000-000000000002';
const BOOTS = '0b007500-0000-4000-8000-000000000003';
const LAMP = '01a30000-0000-4000-8000-000000000004';
const SCARF = '05ca7f00-0000-4000-8000-000000000005';
const CREW_COPY = 'ad5f4162-ce8f-4071-b263-5e4fd0c1b2a3';

/** When the copies were made: at the setup step, as listCopy would list one (copyListedAt), so its gear was theirs. */
let madeAt = '';

const entry = (copyId: string, key: string, departments: string[], more: Record<string, unknown> = {}) => ({
  copy_id: copyId,
  departments,
  made_at: madeAt,
  made_by: null,
  key,
  revoked_at: null,
  made: true,
  ...more,
});

const group = (n: number) => `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`;
const fileId = (n: number) => `8d0f3c52-5a0e-4c47-9a7e-${String(n).padStart(12, '0')}`;
const at = '2026-12-09T08:00:00.000Z';

type Op = SignedBody['changes'][number]['ops'][number];
type Change = SignedBody['changes'][number];

const change = (n: number, ops: Op[], author = 'Robin Vale'): Change => ({ group: group(n), at, author, ops });

let folder: TestFolder;
let project: Project;
let projectId: string;

const status = (frame: string, props: Props, before: Props = {}): Op => ({
  kind: 'update',
  target: { id: frame, type: 'shot', label: 'SC 01 · 1A', updated_at: at },
  data: { props: { department_status: props }, before: { department_status: before } },
});
const gearRename = (id: string, name: string, was: string): Op => ({ kind: 'update', target: { id, type: 'gear_item', label: was, updated_at: at }, data: { props: { name }, before: { name: was } } });
const gearCreate = (id: string, name: string, department = 'wardrobe'): Op => ({
  kind: 'create',
  target: { id, type: 'gear_item', label: name },
  data: { type: 'gear_item', parent_id: projectId, after_id: null, props: { name, department, quantity: 1, source: 'owned' } },
});

/** A signed file from a copy, as the copy's Send my changes… writes one. */
async function signed(copyId: string, key: string, changes: Change[], more: Partial<SignedBody> = {}): Promise<Uint8Array> {
  const body: SignedBody = {
    id: fileId(1),
    projectId,
    projectName: 'Harbor Lights',
    copyId,
    createdAt: '2026-12-09T09:00:00.000Z',
    sender: { name: 'Robin Vale' },
    changes,
    ...more,
  };
  return bytes(await writeSignedChangeFile(body, key));
}

const records = async (file: ProjectFile = project.file): Promise<Record<string, SbdRecord>> =>
  Object.fromEntries((await loadRecords(file)).map((record) => [record.id, record]));
const suggestions = async (): Promise<SbdRecord[]> =>
  (await loadRecords(project.file)).filter((record) => record.type === 'suggestion').sort((a, b) => (a.sortKey < b.sortKey ? -1 : 1));

async function setCopies(...entries: object[]) {
  await project.file.tx([{ sql: 'UPDATE meta SET value = ? WHERE key = ?', params: [JSON.stringify({ format: 1, copies: entries }), COPIES_META_KEY] }]);
}

const LISTED = () => [
  entry(WARDROBE_COPY, WARDROBE_KEY, ['wardrobe']),
  // Listed in the order a person picked them; the copy's first department is the call sheet's first of them (art).
  entry(PAIR_COPY, PAIR_KEY, ['wardrobe', 'art']),
  entry(OTHER_COPY, OTHER_KEY, ['wardrobe']),
  entry(UNMADE_COPY, OTHER_KEY, ['wardrobe'], { made: false }),
  entry(CREW_COPY, CREW_KEY, ['grip-electric', 'camera']),
];

beforeEach(async () => {
  setLocale('en');
  folder = makeTestFolder();
  project = await createProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
  projectId = project.projectId;
  const make = (id: string, type: SbdRecord['type'], parentId: string, props: Props, sortKey = 'a') => ({ kind: 'create' as const, record: { id, type, parentId, sortKey, props } });
  await apply(project.file, [
    make('sc1', 'scene', projectId, { number: '1', name: 'DECK' }),
    make(F1, 'shot', 'sc1', { number: '1A', status: 'need', department_status: { wardrobe: { priority: true } } }),
    make(COAT, 'gear_item', projectId, { name: 'Pea coat', department: 'wardrobe', quantity: 2, source: 'owned' }, 'b'),
    make(BOOTS, 'gear_item', projectId, { name: 'Boots', department: 'wardrobe', quantity: 1, source: 'owned' }, 'c'),
    make('cam', 'gear_item', projectId, { name: 'Alexa Mini', department: 'camera', kind: 'camera_body', camera_letter: 'A', quantity: 1, source: 'owned' }, 'd'),
    make(LAMP, 'gear_item', projectId, { name: 'Lamp', department: 'art', quantity: 1, source: 'owned' }, 'e'),
    make('lens2', 'gear_item', projectId, { name: 'Prime 50', department: 'camera', quantity: 1, source: 'owned' }, 'f'),
    make('stand', 'gear_item', projectId, { name: 'C-stand', department: 'grip-electric', quantity: 4, source: 'owned' }, 'g'),
    make('tape', 'gear_item', projectId, { name: 'Gaffer tape', quantity: 1, source: 'owned' }, 'h'),
    make('day1', 'shoot_day', projectId, { date: '2026-12-10', gear_ids: ['cam', COAT] }),
    make('dp', 'person', projectId, { name: 'Mara Reed', role: 'dp', departments: ['camera'] }),
  ]);
  const [setup] = (await log(project.file)).slice(-1);
  madeAt = new Date(Date.parse(setup?.timestamp ?? '')).toISOString();
  await project.file.tx([{ sql: "INSERT INTO meta (id, key, value, created_at, updated_at) VALUES ('m-copies', ?, '{}', 't', 't')", params: [COPIES_META_KEY] }]);
  await setCopies(...LISTED());
});

afterEach(async () => {
  await project.close().catch(() => undefined);
  folder.remove();
});

/** Every row of every table, as one text: the same before and after means nothing was written. */
async function everything(): Promise<string> {
  const tables = (await project.file.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")).map((r) => String(r.name));
  const out: string[] = [];
  for (const table of tables) out.push(table, JSON.stringify(await project.file.query(`SELECT * FROM ${table} ORDER BY rowid`)));
  return out.join('\n');
}

async function bring(file: Uint8Array) {
  return bringInAnyChangeFile(project.file, projectId, file, { author: 'Robin Vale' });
}

const review = async (id: string) => reviewSuggestion(await records(), projectId, id);
const flagsOf = async (id: string): Promise<SuggestionFlag[]> => (await review(id))?.flags ?? [];

describe('a copy’s file brought in', () => {
  it('makes one pending suggestion an op, every prop as the format says, in one op group that one undo takes back', async () => {
    const file = await signed(WARDROBE_COPY, WARDROBE_KEY, [
      change(1, [status(F1, { wardrobe: { working: true } }, { wardrobe: { working: false } })]),
      change(2, [gearCreate(SCARF, 'Scarf'), gearRename(COAT, 'Wool coat', 'Pea coat')]),
      change(3, [{ kind: 'trash', target: { id: BOOTS, type: 'gear_item', label: 'Boots', updated_at: at } }]),
    ]);
    const groupsBefore = (await log(project.file)).length;
    const done = await bring(file);
    expect(done).toMatchObject({ version: 2, ok: true, broughtIn: { added: 4, already: 0, withdrawn: 0, departments: ['wardrobe'] } });
    expect((await log(project.file)).length).toBe(groupsBefore + 1);
    const made = await suggestions();
    expect(made.map((s) => [s.props.kind, s.props.target_id])).toEqual([
      ['update', F1],
      ['create', SCARF],
      ['update', COAT],
      ['trash', BOOTS],
    ]);
    expect(made[0]?.parentId).toBe(projectId);
    expect(made[0]?.props).toEqual({
      kind: 'update',
      target_id: F1,
      target_type: 'shot',
      target_label: 'SC 01 · 1A',
      target_updated_at: at,
      author: { name: 'Robin Vale', role: '' },
      suggested_at: at,
      data: { props: { department_status: { wardrobe: { working: true } } }, before: { department_status: { wardrobe: { working: false } } } },
      status: 'pending',
      source: 'copy',
      scope: 'department:wardrobe',
      copy_id: WARDROBE_COPY,
      copy_group: group(1),
      change_file_id: fileId(1),
    });
    // A trash reads an empty data, as a version 1 trash does.
    expect(made[3]?.props.data).toEqual({});
    for (const s of made) expect((await review(s.id))?.canApply, s.id).toBe(true);

    await undo(project.file);
    expect(await suggestions()).toEqual([]);
  });

  it('adds nothing for the same file again ("Already brought in"); after an undo it comes in again', async () => {
    const file = await signed(WARDROBE_COPY, WARDROBE_KEY, [change(1, [gearRename(COAT, 'Wool coat', 'Pea coat')])]);
    await bring(file);
    const before = await everything();
    expect(await bring(file)).toMatchObject({ ok: true, broughtIn: { added: 0, already: 1, changes: [] } });
    expect(await everything()).toBe(before);
    // Decided already counts as in, too.
    const [first] = await suggestions();
    expect(await rejectSuggestion(project.file, first?.id ?? '')).toBe(true);
    expect(await bring(file)).toMatchObject({ ok: true, broughtIn: { added: 0, already: 1 } });
    await undo(project.file);
    await undo(project.file);
    expect(await suggestions()).toEqual([]);
    expect(await bring(file)).toMatchObject({ ok: true, broughtIn: { added: 1 } });
  });

  it('applies through the edits a person makes: the frame’s own tick, and the gear made under the copy’s id', async () => {
    await bring(await signed(WARDROBE_COPY, WARDROBE_KEY, [change(1, [status(F1, { wardrobe: { done: true } }, { wardrobe: { done: false } }), gearCreate(SCARF, 'Scarf')])]));
    for (const s of await suggestions()) expect((await applySuggestion(project.file, projectId, s.id)).applied).toBe(true);
    const now = await records();
    // Priority stays, as a tick in the Inspector leaves it.
    expect(now[F1]?.props.department_status).toEqual({ wardrobe: { priority: true, done: true } });
    expect(now[SCARF]).toMatchObject({ type: 'gear_item', parentId: projectId, trashedAt: null, props: { name: 'Scarf', department: 'wardrobe', quantity: 1, source: 'owned' } });
    const create = (await suggestions())[1];
    expect(create?.props).toMatchObject({ status: 'approved', created_id: SCARF });
  });
});

describe('a department’s note brought in (D.3d)', () => {
  it('applies its own note through the Inspector’s edit, and one undo takes it back', async () => {
    await bring(await signed(WARDROBE_COPY, WARDROBE_KEY, [change(1, [status(F1, { wardrobe: { note: 'Rain coat over the dress' } }, { wardrobe: { note: null } })])]));
    const [made] = await suggestions();
    expect(made?.props).toMatchObject({ scope: 'department:wardrobe', data: { props: { department_status: { wardrobe: { note: 'Rain coat over the dress' } } } } });
    expect(await flagsOf(made?.id ?? '')).toEqual([]);
    expect((await applySuggestion(project.file, projectId, made?.id ?? '')).applied).toBe(true);
    expect((await records())[F1]?.props.department_status).toEqual({ wardrobe: { priority: true, note: 'Rain coat over the dress' } });
    await undo(project.file);
    expect((await records())[F1]?.props.department_status).toEqual({ wardrobe: { priority: true } });
  });

  it('holds a frame’s note to a frame the copy held: one in the Trash when the copy was made and restored since is outside', async () => {
    const F2 = '0f1a0000-0000-4000-8000-000000000002';
    await apply(project.file, [{ kind: 'create', record: { id: F2, type: 'shot', parentId: 'sc1', sortKey: 'b', props: { number: '1B', status: 'need' } } }]);
    await apply(project.file, [{ kind: 'trash', id: F2 }]);
    // The copies are made now, with 1B in the Trash; it is restored after.
    const [last] = (await log(project.file)).slice(-1);
    madeAt = new Date(Date.parse(last?.timestamp ?? '')).toISOString();
    await setCopies(...LISTED());
    await apply(project.file, [{ kind: 'restore', id: F2 }]);
    await bring(
      await signed(WARDROBE_COPY, WARDROBE_KEY, [
        change(1, [status(F2, { wardrobe: { note: 'Forged' } }, { wardrobe: { note: null } })]),
        change(2, [status(F1, { wardrobe: { note: 'Rain coat' } }, { wardrobe: { note: null } })]),
      ]),
    );
    const [forged, held] = await suggestions();
    expect(forged?.props).toMatchObject({ target_id: F2, scope: 'outside' });
    expect((await review(forged?.id ?? ''))?.canApply).toBe(false);
    // The frame the copy held still takes its own note.
    expect(held?.props).toMatchObject({ target_id: F1, scope: 'department:wardrobe' });
    expect((await review(held?.id ?? ''))?.canApply).toBe(true);
  });

  /** The copies listed as made now, after every step so far. */
  const copiesMadeNow = async () => {
    const [last] = (await log(project.file)).slice(-1);
    madeAt = new Date(Date.parse(last?.timestamp ?? '')).toISOString();
    await setCopies(...LISTED());
  };
  const tickAndNote = (frame: string) =>
    signed(WARDROBE_COPY, WARDROBE_KEY, [change(1, [status(frame, { wardrobe: { working: true, note: 'Rain coat' } }, { wardrobe: { working: false, note: null } })])]);

  it('holds a frame the copy held after it moved to another scene (round 2, M1)', async () => {
    await apply(project.file, [{ kind: 'create', record: { id: 'sc2', type: 'scene', parentId: projectId, sortKey: 'b', props: { number: '2', name: 'DOCK' } } }]);
    await copiesMadeNow();
    await apply(project.file, [{ kind: 'move', id: F1, parentId: 'sc2', sortKey: 'a' }]);
    await bring(await tickAndNote(F1));
    const [made] = await suggestions();
    expect(made?.props).toMatchObject({ target_id: F1, scope: 'department:wardrobe' });
    expect((await review(made?.id ?? ''))?.canApply).toBe(true);
  });

  it('holds a frame the copy held after its scene was trashed and the trash undone (round 2, M1)', async () => {
    await apply(project.file, trashScene(await records(), 'sc1'));
    expect((await records())[F1]?.trashedAt).not.toBeNull();
    await undo(project.file);
    expect((await records())[F1]?.trashedAt).toBeNull();
    await bring(await tickAndNote(F1));
    const [made] = await suggestions();
    expect(made?.props).toMatchObject({ target_id: F1, scope: 'department:wardrobe' });
    expect((await review(made?.id ?? ''))?.canApply).toBe(true);
  });

  it('never holds a frame under a scene that was in the Trash when the copy was made, restored since (round 2, L3)', async () => {
    const F3 = '0f1a0000-0000-4000-8000-000000000003';
    await apply(project.file, [
      { kind: 'create', record: { id: 'sc3', type: 'scene', parentId: projectId, sortKey: 'c', props: { number: '3', name: 'HOLD' } } },
      { kind: 'create', record: { id: F3, type: 'shot', parentId: 'sc3', sortKey: 'a', props: { number: '3A', status: 'need' } } },
    ]);
    await apply(project.file, [{ kind: 'trash', id: 'sc3' }]);
    await copiesMadeNow();
    await apply(project.file, [{ kind: 'restore', id: 'sc3' }]);
    await bring(await tickAndNote(F3));
    const [made] = await suggestions();
    expect(made?.props).toMatchObject({ target_id: F3, scope: 'outside' });
    expect((await review(made?.id ?? ''))?.canApply).toBe(false);
  });

  it('refuses a note for a department the copy isn’t, and one past the bound', async () => {
    await bring(
      await signed(WARDROBE_COPY, WARDROBE_KEY, [
        change(1, [status(F1, { camera: { note: 'Use the B body' } }, { camera: { note: null } })]),
        change(2, [status(F1, { wardrobe: { note: 'a'.repeat(2001) } }, { wardrobe: { note: null } })]),
      ]),
    );
    const made = await suggestions();
    expect(made).toHaveLength(2);
    for (const s of made) expect((await review(s.id))?.canApply, s.id).toBe(false);
    expect((await records())[F1]?.props.department_status).toEqual({ wardrobe: { priority: true } });
  });
});

describe('what a copy’s change may touch: the project’s own list of copies, never the file', () => {
  it('reads a change named as the DP’s under the copy’s departments’ rows alone', async () => {
    const file = await signed(WARDROBE_COPY, WARDROBE_KEY, [change(1, [gearRename(COAT, 'Wool coat', 'Pea coat'), gearRename('cam', 'Alexa', 'Alexa Mini')], 'Mara Reed')], {
      sender: { name: 'Mara Reed', personId: 'dp' },
    });
    await bring(file);
    const [own, camera] = await suggestions();
    expect(own?.props).toMatchObject({ scope: 'department:wardrobe', author: { name: 'Mara Reed', role: '' } });
    expect(own?.props.author).not.toHaveProperty('person_id');
    // Camera's body is no department of the copy's: outside, whoever it was sent as.
    expect(camera?.props.scope).toBe('outside');
    expect(await flagsOf(camera?.id ?? '')).toContainEqual({ kind: 'outside_scope', what: 'field', name: 'scope' });
    expect((await review(camera?.id ?? ''))?.canApply).toBe(false);
  });

  it('refuses a copy revoked between the file’s check and the write, writing nothing', async () => {
    const file = await signed(WARDROBE_COPY, WARDROBE_KEY, [change(1, [gearRename(COAT, 'Wool coat', 'Pea coat')])]);
    const read = await readSignedChangeFile(file, projectId, await copiesOf(project.file));
    if (!read.ok) throw new Error('The file was refused.');
    await setCopies(entry(WARDROBE_COPY, WARDROBE_KEY, ['wardrobe'], { revoked_at: '2026-12-09T10:00:00.000Z' }));
    const before = await everything();
    expect(await bringInCopyFile(project.file, projectId, read.file)).toEqual({
      ok: false,
      refusal: { kind: 'revoked', departments: ['wardrobe'], madeAt },
    });
    expect(await everything()).toBe(before);
  });

  it('refuses the write in its own transaction when the copy is revoked after the last read (copyStillHolds)', async () => {
    const file = await signed(WARDROBE_COPY, WARDROBE_KEY, [change(1, [gearRename(COAT, 'Wool coat', 'Pea coat')])]);
    const read = await readSignedChangeFile(file, projectId, await copiesOf(project.file));
    if (!read.ok) throw new Error('The file was refused.');
    const held = copyHolds(await copiesOf(project.file), WARDROBE_COPY);
    if (!held.ok) throw new Error('The copy should hold.');
    const built = copyBringInChanges(await records(), projectId, read.file, held.departments, await gearSince(project.file, held.madeAt));
    for (const revoked of [
      [entry(WARDROBE_COPY, WARDROBE_KEY, ['wardrobe'], { revoked_at: '2026-12-09T10:00:00.000Z' })],
      [entry(WARDROBE_COPY, WARDROBE_KEY, ['wardrobe'], { made: false })],
      [entry(OTHER_COPY, OTHER_KEY, ['wardrobe'])],
    ]) {
      await setCopies(...revoked);
      const before = await everything();
      await expect(apply(project.file, built.changes, { alsoWrite: [copyStillHolds(WARDROBE_COPY)] })).rejects.toThrow();
      expect(await everything()).toBe(before);
    }
    // Listed and made, it writes.
    await setCopies(...LISTED());
    await apply(project.file, built.changes, { alsoWrite: [copyStillHolds(WARDROBE_COPY)] });
    expect(await suggestions()).toHaveLength(1);
  });

  it('refuses a copy this project doesn’t list, or one never made', async () => {
    const before = await everything();
    for (const copyId of [UNMADE_COPY, '0a1b2c3d-0000-4000-8000-000000000000']) {
      const file = await signed(copyId, OTHER_KEY, [change(1, [gearRename(COAT, 'Wool coat', 'Pea coat')])]);
      expect(await bring(file), copyId).toEqual({ version: 2, ok: false, refusal: { kind: 'other_copy' } });
    }
    expect(await everything()).toBe(before);
  });
});

describe('an op two of the copy’s departments own in parts', () => {
  it('splits a frame’s entries one suggestion a department, each with only its part', async () => {
    await bring(await signed(PAIR_COPY, PAIR_KEY, [change(1, [status(F1, { wardrobe: { done: true }, art: { working: true } }, { wardrobe: { done: false }, art: { working: false } })])]));
    const made = await suggestions();
    expect(made.map((s) => [s.props.scope, s.props.data])).toEqual([
      ['department:art', { props: { department_status: { art: { working: true } } }, before: { department_status: { art: { working: false } } } }],
      ['department:wardrobe', { props: { department_status: { wardrobe: { done: true } } }, before: { department_status: { wardrobe: { done: false } } } }],
    ]);
    for (const s of made) expect((await applySuggestion(project.file, projectId, s.id)).applied).toBe(true);
    expect((await records())[F1]?.props.department_status).toEqual({ wardrobe: { priority: true, done: true }, art: { working: true } });
  });

  it('splits a day’s gear list by whose lines changed', async () => {
    const day: Op = {
      kind: 'update',
      target: { id: 'day1', type: 'shoot_day', label: '2026-12-10', updated_at: at },
      data: { props: { gear_ids: ['cam', COAT, BOOTS, LAMP] }, before: { gear_ids: ['cam', COAT] } },
    };
    await bring(await signed(PAIR_COPY, PAIR_KEY, [change(1, [day])]));
    const made = await suggestions();
    expect(made.map((s) => [s.props.scope, s.props.data])).toEqual([
      ['department:art', { props: { gear_ids: ['cam', COAT, LAMP] }, before: { gear_ids: ['cam', COAT] } }],
      ['department:wardrobe', { props: { gear_ids: ['cam', COAT, BOOTS] }, before: { gear_ids: ['cam', COAT] } }],
    ]);
    const [art] = made;
    expect((await applySuggestion(project.file, projectId, art?.id ?? '')).applied).toBe(true);
    expect((await records()).day1?.props.gear_ids).toEqual(['cam', COAT, LAMP]);
  });

  it('keeps an op none of them owns with the scope `outside`, flagged outside the scope', async () => {
    const day: Op = {
      kind: 'update',
      target: { id: 'day1', type: 'shoot_day', label: '2026-12-10', updated_at: at },
      data: { props: { call_time: '06:00' }, before: { call_time: null } },
    };
    await bring(await signed(PAIR_COPY, PAIR_KEY, [change(1, [gearRename('cam', 'Alexa', 'Alexa Mini'), day])]));
    const made = await suggestions();
    expect(made.map((s) => s.props.scope)).toEqual(['outside', 'outside']);
    for (const s of made) {
      expect(await flagsOf(s.id)).toEqual([{ kind: 'outside_scope', what: 'field', name: 'scope' }]);
      expect((await applySuggestion(project.file, projectId, s.id)).applied).toBe(false);
    }
  });
});

describe('an op outside the copy’s departments stays outside, whatever its record becomes (review H1)', () => {
  /** Camera's body moved into Wardrobe after the bring-in, by the producer. */
  const moveCamToWardrobe = () => apply(project.file, [{ kind: 'update', id: 'cam', set: { department: 'wardrobe' } }], { author: 'Robin Vale' });

  const neverApplies = async (id: string) => {
    expect((await review(id))?.canApply).toBe(false);
    expect(await flagsOf(id)).toContainEqual({ kind: 'outside_scope', what: 'field', name: 'scope' });
    expect((await applySuggestion(project.file, projectId, id)).applied).toBe(false);
  };

  it('never applies a Wardrobe copy’s trash of Camera’s body', async () => {
    await bring(await signed(WARDROBE_COPY, WARDROBE_KEY, [change(1, [{ kind: 'trash', target: { id: 'cam', type: 'gear_item', label: 'Alexa Mini', updated_at: at } }])]));
    const [trash] = await suggestions();
    expect(trash?.props.scope).toBe('outside');
    await moveCamToWardrobe();
    await neverApplies(trash?.id ?? '');
    expect((await records()).cam?.trashedAt).toBeNull();
  });

  it('never applies a Wardrobe copy’s update of Camera’s body’s notes, owner and day rate', async () => {
    const op: Op = {
      kind: 'update',
      target: { id: 'cam', type: 'gear_item', label: 'Alexa Mini', updated_at: at },
      data: { props: { notes: 'Ours now', owner: 'Robin Vale', day_rate: 1 }, before: {} },
    };
    await bring(await signed(WARDROBE_COPY, WARDROBE_KEY, [change(1, [op])]));
    const [update] = await suggestions();
    await moveCamToWardrobe();
    await neverApplies(update?.id ?? '');
    expect((await records()).cam?.props).not.toHaveProperty('notes');
  });

  it('never applies the rest of a split day list: the lines of no department of the copy', async () => {
    const day: Op = {
      kind: 'update',
      target: { id: 'day1', type: 'shoot_day', label: '2026-12-10', updated_at: at },
      data: { props: { gear_ids: [COAT, BOOTS] }, before: { gear_ids: ['cam', COAT] } },
    };
    await bring(await signed(WARDROBE_COPY, WARDROBE_KEY, [change(1, [day])]));
    const made = await suggestions();
    expect(made.map((s) => [s.props.scope, s.props.data])).toEqual([
      ['department:wardrobe', { props: { gear_ids: ['cam', COAT, BOOTS] }, before: { gear_ids: ['cam', COAT] } }],
      ['outside', { props: { gear_ids: [COAT] }, before: { gear_ids: ['cam', COAT] } }],
    ]);
    await moveCamToWardrobe();
    await neverApplies(made[1]?.id ?? '');
    expect((await records()).day1?.props.gear_ids).toEqual(['cam', COAT]);
  });
});

describe('gear the department’s own only as the copy held it (review 2, H1)', () => {
  const give = (id: string, department: string | null) =>
    apply(project.file, [department === null ? { kind: 'update', id, unset: ['department'] } : { kind: 'update', id, set: { department } }], { author: 'Robin Vale' });
  const notes = (id: string): Op => ({ kind: 'update', target: { id, type: 'gear_item', label: 'Item', updated_at: at }, data: { props: { notes: 'Ours now', owner: 'Robin Vale', day_rate: 1 }, before: {} } });
  const trash = (id: string): Op => ({ kind: 'trash', target: { id, type: 'gear_item', label: 'Item', updated_at: at } });

  /** Brings in a Wardrobe copy's ops; resolves to each suggestion's scope and whether it can be applied. */
  async function broughtIn(ops: Op[]): Promise<[JsonValue | undefined, boolean | undefined][]> {
    await bring(await signed(WARDROBE_COPY, WARDROBE_KEY, ops.map((op, i) => change(i + 1, [op]))));
    const out: [JsonValue | undefined, boolean | undefined][] = [];
    for (const s of await suggestions()) out.push([s.props.scope, (await review(s.id))?.canApply]);
    return out;
  }

  it('keeps Camera’s body, moved to Wardrobe after the copy was made, outside: its notes and its trash', async () => {
    await give('cam', 'wardrobe');
    expect(await broughtIn([notes('cam'), trash('cam')])).toEqual([
      ['outside', false],
      ['outside', false],
    ]);
  });

  it('keeps gear with no department, given to Wardrobe after the copy was made, outside: its notes, its trash, its line on a day', async () => {
    await give('tape', 'wardrobe');
    const line: Op = {
      kind: 'update',
      target: { id: 'day1', type: 'shoot_day', label: '2026-12-10', updated_at: at },
      data: { props: { gear_ids: ['cam', COAT, 'tape'] }, before: { gear_ids: ['cam', COAT] } },
    };
    expect(await broughtIn([notes('tape'), trash('tape'), line])).toEqual([
      ['outside', false],
      ['outside', false],
      ['outside', false],
    ]);
  });

  it('applies a change to an item that was Wardrobe’s all along', async () => {
    expect(await broughtIn([notes(COAT)])).toEqual([['department:wardrobe', true]]);
    const [only] = await suggestions();
    expect((await applySuggestion(project.file, projectId, only?.id ?? '')).applied).toBe(true);
    expect((await records())[COAT]?.props).toMatchObject({ notes: 'Ours now', owner: 'Robin Vale', day_rate: 1 });
  });

  it('reads an item this copy made, through a create applied here, as its own in a later file', async () => {
    await bring(await signed(WARDROBE_COPY, WARDROBE_KEY, [change(1, [gearCreate(SCARF, 'Scarf')])]));
    const [create] = await suggestions();
    expect((await applySuggestion(project.file, projectId, create?.id ?? '')).applied).toBe(true);
    await bring(await signed(WARDROBE_COPY, WARDROBE_KEY, [change(2, [gearRename(SCARF, 'Wool scarf', 'Scarf')])], { id: fileId(2) }));
    const rename = (await suggestions()).at(-1);
    expect(rename?.props.scope).toBe('department:wardrobe');
    expect((await applySuggestion(project.file, projectId, rename?.id ?? '')).applied).toBe(true);
  });

  it('keeps an item moved away from Wardrobe and back since the copy was made outside', async () => {
    await give(COAT, 'art');
    await give(COAT, 'wardrobe');
    expect(await broughtIn([notes(COAT)])).toEqual([['outside', false]]);
  });

  it('keeps an item outside when its move was undone since the copy was made', async () => {
    await give(COAT, 'art');
    await undo(project.file);
    expect((await records())[COAT]?.props.department).toBe('wardrobe');
    expect(await broughtIn([notes(COAT)])).toEqual([['outside', false]]);
  });
});

describe('a step after a copy, on a clock that runs slow (review 3)', () => {
  it('stamps a step made after the copy was listed after its made_at, so a forged change to gear moved since stays outside', async () => {
    const CLOCK_COPY = 'be6a5273-df90-4182-8374-6f50e1d2c3b4';
    const CLOCK_KEY = keyOf(5);
    // The copy is listed by a computer whose clock is ten minutes ahead of the project's last step.
    const made = new Date(Date.parse(madeAt) + 10 * 60_000);
    await listCopy(project.file, { copy_id: CLOCK_COPY, departments: ['wardrobe'], made_at: made.toISOString(), made_by: null, key: CLOCK_KEY, revoked_at: null, made: false }, made);
    await markCopyMade(project.file, CLOCK_COPY, made);
    // Then cam goes to Wardrobe, on a clock five minutes behind the copy's made_at.
    await apply(project.file, [{ kind: 'update', id: 'cam', set: { department: 'wardrobe' } }], { author: 'Robin Vale', now: () => new Date(made.getTime() - 5 * 60_000) });
    const [moved] = (await log(project.file)).slice(-1);
    expect(Date.parse(moved?.timestamp ?? '')).toBeGreaterThan(made.getTime());
    const op: Op = { kind: 'update', target: { id: 'cam', type: 'gear_item', label: 'Alexa Mini', updated_at: at }, data: { props: { notes: 'Ours now' }, before: {} } };
    await bring(await signed(CLOCK_COPY, CLOCK_KEY, [change(1, [op])]));
    const [forged] = await suggestions();
    expect(forged?.props.scope).toBe('outside');
    expect((await review(forged?.id ?? ''))?.canApply).toBe(false);
  });
});

describe('a copy listed after steps stamped ahead of its clock (review 4)', () => {
  it('lists it no earlier than those steps, so a coat made just before the copy is Wardrobe’s own and the copy’s update applies', async () => {
    const DUFFLE = '0d0ff1e0-0000-4000-8000-000000000006';
    const LATE_COPY = 'cf7b6384-e0a1-4293-9485-7061f2e3d4c5';
    const LATE_KEY = keyOf(6);
    // Steps stamped an hour ahead (another computer's clock): the coat is made, then the copy is listed on this clock.
    await apply(project.file, [{ kind: 'create', record: { id: DUFFLE, type: 'gear_item', parentId: projectId, sortKey: 'i', props: { name: 'Duffle coat', department: 'wardrobe', quantity: 1, source: 'owned' } } }], {
      author: 'Robin Vale',
      now: () => new Date(Date.now() + 60 * 60_000),
    });
    const [coatStep] = (await log(project.file)).slice(-1);
    const now = new Date();
    await listCopy(project.file, { copy_id: LATE_COPY, departments: ['wardrobe'], made_at: now.toISOString(), made_by: null, key: LATE_KEY, revoked_at: null, made: false }, now);
    await markCopyMade(project.file, LATE_COPY, now);
    const listed = await copiesOf(project.file);
    const entryNow = listed.kind === 'list' ? listed.copies.find((c) => c.copy_id === LATE_COPY) : undefined;
    expect(Date.parse(String(entryNow?.made_at))).toBeGreaterThanOrEqual(Date.parse(coatStep?.timestamp ?? ''));
    await bring(await signed(LATE_COPY, LATE_KEY, [change(1, [gearRename(DUFFLE, 'Wool duffle coat', 'Duffle coat')])]));
    const [update] = await suggestions();
    expect(update?.props.scope).toBe('department:wardrobe');
    expect((await applySuggestion(project.file, projectId, update?.id ?? '')).applied).toBe(true);
    expect((await records())[DUFFLE]?.props.name).toBe('Wool duffle coat');
  });
});

describe('a stored copy’s create of another department’s item in the Trash (review 3, low 1)', () => {
  it('flags it as not the department’s own and never applies it', async () => {
    await apply(project.file, [{ kind: 'trash', id: LAMP }]);
    const suggestionId = '5a990000-0000-4000-8000-00000000000a';
    const props: Props = {
      kind: 'create',
      target_id: LAMP,
      target_type: 'gear_item',
      target_label: 'Lamp',
      status: 'pending',
      source: 'copy',
      scope: 'department:wardrobe',
      copy_id: WARDROBE_COPY,
      copy_group: group(9),
      change_file_id: fileId(9),
      author: { name: 'Robin Vale', role: '' },
      data: { type: 'gear_item', parent_id: projectId, after_id: null, props: { name: 'Lamp', department: 'wardrobe' } },
    };
    await apply(project.file, [{ kind: 'create', record: { id: suggestionId, type: 'suggestion', parentId: projectId, sortKey: 'z', props } }]);
    expect(await flagsOf(suggestionId)).toEqual([{ kind: 'outside_scope', what: 'record', name: 'gear_item' }]);
    expect((await applySuggestion(project.file, projectId, suggestionId)).applied).toBe(false);
    expect((await records())[LAMP]?.trashedAt).not.toBeNull();
  });
});

describe('a create’s id (review M1)', () => {
  for (const id of ['__proto__', 'constructor', 'hello world']) {
    it(`refuses a file whose create names ${JSON.stringify(id)}, whole, writing nothing`, async () => {
      const before = await everything();
      expect(await bring(await signed(WARDROBE_COPY, WARDROBE_KEY, [change(1, [gearRename(COAT, 'Wool coat', 'Pea coat')]), change(2, [gearCreate(id, 'Scarf')])]))).toEqual({
        version: 2,
        ok: false,
        refusal: { kind: 'bad_field', at: { in: 'change', position: 2 } },
      });
      expect(await everything()).toBe(before);
    });
  }

  it('never makes a record under such an id from a suggestion already stored, however it got there', async () => {
    for (const [n, id] of ['__proto__', 'hello world'].entries()) {
      const suggestionId = `5a990000-0000-4000-8000-00000000000${String(n)}`;
      const props: Props = {
        kind: 'create',
        target_id: id,
        target_type: 'gear_item',
        target_label: 'Scarf',
        status: 'pending',
        source: 'copy',
        scope: 'department:wardrobe',
        copy_id: WARDROBE_COPY,
        copy_group: group(9),
        change_file_id: fileId(9),
        author: { name: 'Robin Vale', role: '' },
        data: { type: 'gear_item', parent_id: projectId, after_id: null, props: { name: 'Scarf', department: 'wardrobe' } },
      };
      await apply(project.file, [{ kind: 'create', record: { id: suggestionId, type: 'suggestion', parentId: projectId, sortKey: 'z', props } }]);
      expect(await flagsOf(suggestionId), id).toContainEqual({ kind: 'invalid', field: 'target_id', problem: 'type' });
      expect((await applySuggestion(project.file, projectId, suggestionId)).applied, id).toBe(false);
    }
  });
});

describe('a day’s gear list split between Camera and Grip', () => {
  // One step of a Camera and Grip copy: Camera takes its body off and puts its prime on, Grip puts its stand on. The
  // day also holds Wardrobe's coat, which neither touches.
  const day: Op = {
    kind: 'update',
    target: { id: 'day1', type: 'shoot_day', label: '2026-12-10', updated_at: at },
    data: { props: { gear_ids: [COAT, 'lens2', 'stand'] }, before: { gear_ids: ['cam', COAT] } },
  };

  for (const order of [
    ['department:camera', 'department:grip-electric'],
    ['department:grip-electric', 'department:camera'],
  ]) {
    it(`applies both parts, ${order.join(' then ')}, each only its own lines`, async () => {
      await bring(await signed(CREW_COPY, CREW_KEY, [change(1, [day])]));
      const made = await suggestions();
      expect(made.map((s) => s.props.scope)).toEqual(['department:camera', 'department:grip-electric']);
      for (const scope of order) {
        const part = made.find((s) => s.props.scope === scope);
        expect(await flagsOf(part?.id ?? ''), scope).toEqual([]);
        expect((await applySuggestion(project.file, projectId, part?.id ?? '')).applied, scope).toBe(true);
      }
      const lines = (await records()).day1?.props.gear_ids;
      expect(Array.isArray(lines) ? [...lines].sort() : lines).toEqual([COAT, 'lens2', 'stand']);
    });
  }

  it('reads a part already in the list as changed since, writing only its decision', async () => {
    await bring(await signed(CREW_COPY, CREW_KEY, [change(1, [day])]));
    const [camera] = await suggestions();
    await apply(project.file, [{ kind: 'update', id: 'day1', set: { gear_ids: [COAT, 'lens2'] } }]);
    const read = await review(camera?.id ?? '');
    expect(read?.flags.map((flag) => flag.kind)).toEqual(['changed_since', 'no_change']);
    expect(read?.writes).toEqual([]);
  });
});

describe('withdrawn in the copy', () => {
  it('marks a pending suggestion withdrawn: Apply closed, Reject open; another copy’s same group untouched', async () => {
    await bring(await signed(WARDROBE_COPY, WARDROBE_KEY, [change(1, [gearRename(COAT, 'Wool coat', 'Pea coat')])]));
    await bring(await signed(OTHER_COPY, OTHER_KEY, [change(1, [gearRename(BOOTS, 'Tall boots', 'Boots')])], { id: fileId(2) }));
    const [mine, other] = await suggestions();
    const done = await bring(await signed(WARDROBE_COPY, WARDROBE_KEY, [], { id: fileId(3), undone: [group(1)] }));
    expect(done).toMatchObject({ ok: true, broughtIn: { added: 0, withdrawn: 1 } });
    const now = await records();
    expect(typeof now[mine?.id ?? '']?.props.withdrawn_at).toBe('string');
    expect(now[other?.id ?? '']?.props).not.toHaveProperty('withdrawn_at');
    expect(await flagsOf(mine?.id ?? '')).toContainEqual({ kind: 'withdrawn', applied: false });
    expect((await review(mine?.id ?? ''))?.canApply).toBe(false);
    expect(await applySuggestion(project.file, projectId, mine?.id ?? '')).toMatchObject({ applied: false });
    expect(rejectSuggestionChanges(await records(), mine?.id ?? '', { by: 'Robin Vale' })).not.toBeNull();
    expect((await review(other?.id ?? ''))?.canApply).toBe(true);
    expect(reviewFlagWords({ kind: 'withdrawn', applied: false })).toBe('Withdrawn in the copy: the copy took this change back. Reject it.');
  });

  it('says an applied one was taken back in the copy, and undoes nothing', async () => {
    await bring(await signed(WARDROBE_COPY, WARDROBE_KEY, [change(1, [gearRename(COAT, 'Wool coat', 'Pea coat')])]));
    const [mine] = await suggestions();
    expect((await applySuggestion(project.file, projectId, mine?.id ?? '')).applied).toBe(true);
    await bring(await signed(WARDROBE_COPY, WARDROBE_KEY, [], { id: fileId(2), undone: [group(1)] }));
    expect((await records())[COAT]?.props.name).toBe('Wool coat');
    expect(await flagsOf(mine?.id ?? '')).toContainEqual({ kind: 'withdrawn', applied: true });
    expect(reviewFlagWords({ kind: 'withdrawn', applied: true })).toBe(
      'Withdrawn in the copy after it was applied: the project keeps it. To take it back, use History or the Trash.',
    );
    setLocale('es');
    expect(reviewFlagWords({ kind: 'withdrawn', applied: true })).toContain('Historial');
  });

  it('takes the mark off a group sent again (a redo in the copy), in the bring-in’s own group', async () => {
    const sent = change(1, [gearRename(COAT, 'Wool coat', 'Pea coat')]);
    await bring(await signed(WARDROBE_COPY, WARDROBE_KEY, [sent]));
    await bring(await signed(WARDROBE_COPY, WARDROBE_KEY, [], { id: fileId(2), undone: [group(1)] }));
    const groups = (await log(project.file)).length;
    expect(await bring(await signed(WARDROBE_COPY, WARDROBE_KEY, [sent], { id: fileId(3) }))).toMatchObject({ ok: true, broughtIn: { added: 0, already: 1, sentAgain: 1 } });
    expect((await log(project.file)).length).toBe(groups + 1);
    const [mine] = await suggestions();
    expect(mine?.props).not.toHaveProperty('withdrawn_at');
    expect((await review(mine?.id ?? ''))?.canApply).toBe(true);
  });
});

describe('a create under the copy’s id', () => {
  it('can’t be applied when the project already has that id live, nor when another kind of item has it', async () => {
    await bring(await signed(WARDROBE_COPY, WARDROBE_KEY, [change(1, [gearCreate(COAT, 'Coat again'), gearCreate(F1, 'Not a frame')])]));
    const [live, other] = await suggestions();
    expect(await flagsOf(live?.id ?? '')).toEqual([{ kind: 'cant_apply', why: 'already_there' }]);
    expect(reviewFlagWords({ kind: 'cant_apply', why: 'already_there' })).toBe('Can’t be applied: the project already has it; its later changes come as their own suggestions.');
    expect(await flagsOf(other?.id ?? '')).toEqual([{ kind: 'cant_apply', why: 'id_taken' }]);
    expect((await applySuggestion(project.file, projectId, live?.id ?? '')).applied).toBe(false);
  });

  it('restores one of the same kind from the Trash and writes the create’s fields, in one op group', async () => {
    await apply(project.file, [{ kind: 'trash', id: BOOTS }]);
    await bring(await signed(WARDROBE_COPY, WARDROBE_KEY, [change(1, [gearCreate(BOOTS, 'Rain boots')])]));
    const [made] = await suggestions();
    const groups = (await log(project.file)).length;
    expect((await applySuggestion(project.file, projectId, made?.id ?? '')).applied).toBe(true);
    expect((await log(project.file)).length).toBe(groups + 1);
    expect((await records())[BOOTS]).toMatchObject({ trashedAt: null, props: { name: 'Rain boots', department: 'wardrobe' } });
    // Another department's item in the Trash is never taken out as this one's.
    await apply(project.file, [{ kind: 'trash', id: LAMP }]);
    await bring(await signed(WARDROBE_COPY, WARDROBE_KEY, [change(2, [gearCreate(LAMP, 'Lamp')])], { id: fileId(2) }));
    const lamp = (await suggestions()).at(-1);
    // Art's lamp is no department of this copy's: its Bring back is outside the scope.
    expect(lamp?.props.scope).toBe('outside');
    expect(await flagsOf(lamp?.id ?? '')).toEqual([{ kind: 'outside_scope', what: 'field', name: 'scope' }]);
  });

  it('makes a later change to the record it makes wait for it', async () => {
    await bring(await signed(WARDROBE_COPY, WARDROBE_KEY, [change(1, [gearCreate(SCARF, 'Scarf')]), change(2, [gearRename(SCARF, 'Wool scarf', 'Scarf')])]));
    const [create, rename] = await suggestions();
    expect(rename?.props.after_suggestion).toBe(create?.id);
    expect(await flagsOf(rename?.id ?? '')).toEqual([{ kind: 'waiting_create', on: create?.id }]);
    expect(reviewFlagWords({ kind: 'waiting_create', on: 'x' })).toBe('Waiting: the item comes from another change of this copy. Apply that one first.');
    expect((await applySuggestion(project.file, projectId, rename?.id ?? '')).applied).toBe(false);
    expect((await applySuggestion(project.file, projectId, create?.id ?? '')).applied).toBe(true);
    expect((await applySuggestion(project.file, projectId, rename?.id ?? '')).applied).toBe(true);
    expect((await records())[SCARF]?.props.name).toBe('Wool scarf');
  });

  it('says an item in the Trash is restored from the Trash first', async () => {
    await bring(await signed(WARDROBE_COPY, WARDROBE_KEY, [change(1, [gearRename(COAT, 'Wool coat', 'Pea coat')])]));
    await apply(project.file, [{ kind: 'trash', id: COAT }]);
    const [mine] = await suggestions();
    const flags = await flagsOf(mine?.id ?? '');
    expect(flags).toContainEqual({ kind: 'trashed', what: 'target', restoreFirst: true });
    expect(flags.map((flag) => reviewFlagWords(flag, 'gear_item'))).toContain('In the Trash: restore the item from the Trash first, then apply this.');
  });
});

describe('bounds', () => {
  it('refuses a file whose new changes would make more than 2,000 suggestions, whole', async () => {
    // 1,001 changes of one op each, every op split in two: 2,002 suggestions.
    const many = Array.from({ length: 1001 }, (_, i) => change(i + 1, [status(F1, { wardrobe: { done: i % 2 === 0 }, art: { working: i % 2 === 0 } })]));
    expect(MAX_COPY_SUGGESTIONS).toBe(2000);
    const before = await everything();
    expect(await bring(await signed(PAIR_COPY, PAIR_KEY, many))).toEqual({ version: 2, ok: false, refusal: { kind: 'too_many_copy' } });
    expect(await everything()).toBe(before);
  });

  it('refuses a file Web Crypto fails to check (a rejected promise), never throwing, and writes nothing', async () => {
    const file = await signed(WARDROBE_COPY, WARDROBE_KEY, [change(1, [gearRename(COAT, 'Wool coat', 'Pea coat')])]);
    const verify = vi.spyOn(crypto.subtle, 'verify').mockRejectedValue(new Error('No HMAC here.'));
    try {
      const before = await everything();
      expect(await bring(file)).toEqual({ version: 2, ok: false, refusal: { kind: 'tampered' } });
      expect(await everything()).toBe(before);
    } finally {
      verify.mockRestore();
    }
  });
});

describe('version 1, as before', () => {
  const v1 = (id: string) =>
    bytes(
      JSON.stringify({
        format: 'storiiboard.changes',
        version: 1,
        id: fileId(9),
        project_id: projectId,
        created_by: 'mcp',
        people: [{ id: 'r1', name: 'Robin Vale', role: 'dp' }],
        suggestions: [{ id, kind: 'trash', target: { id: COAT, type: 'gear_item', label: 'Pea coat' }, author: 'r1', data: {} }],
      }),
    );

  it('brings a version 1 file in exactly as bringInChangeFile does', async () => {
    const id = 'f2b7a1c0-0001-4c47-9a7e-000000000001';
    const done = await bring(v1(id));
    expect(done).toMatchObject({ version: 1, ok: true, broughtIn: { added: 1 } });
    const [made] = await suggestions();
    expect(made?.props).toMatchObject({ source: 'mcp', change_file_id: fileId(9), kind: 'trash' });
    expect(made?.props).not.toHaveProperty('scope');
    await undo(project.file);
    expect(await bringInChangeFile(project.file, projectId, v1(id))).toMatchObject({ ok: true, broughtIn: { added: 1 } });
  });

  it('never lets a version 1 file set what only a copy’s bring-in sets', () => {
    for (const field of ['copy_id', 'copy_group', 'withdrawn_at', 'source', 'scope']) {
      const file = JSON.parse(new TextDecoder().decode(v1('f2b7a1c0-0002-4c47-9a7e-000000000001'))) as { suggestions: Record<string, unknown>[] };
      const first = file.suggestions[0];
      if (first) first[field] = field === 'source' ? 'copy' : 'department:wardrobe';
      const read = readChangeFile(bytes(JSON.stringify(file)), projectId);
      expect(read.ok, field).toBe(false);
    }
  });

  it('is refused by the folder’s reader, which reads version 1 alone', async () => {
    const file = await signed(WARDROBE_COPY, WARDROBE_KEY, [change(1, [gearRename(COAT, 'Wool coat', 'Pea coat')])]);
    expect(readChangeFile(file, projectId)).toEqual({ ok: false, refusal: { kind: 'newer_version' } });
  });
});
