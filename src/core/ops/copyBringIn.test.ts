import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLocale } from '../i18n';
import { COPIES_META_KEY } from '../model/copyKeys';
import type { Props, SbdRecord } from '../model/record';
import { reviewFlagWords, reviewSuggestion, type SuggestionFlag } from '../model/suggestion';
import { readChangeFile } from '../storage/changeFile';
import { copiesOf, copyStillHolds } from '../storage/departmentCopy';
import type { ProjectFile } from '../storage/driver';
import { nodeDriver } from '../storage/nodeDriver';
import { createProject, type Project } from '../storage/project';
import { readSignedChangeFile, writeSignedChangeFile, type SignedBody } from '../storage/signedChangeFile';
import { makeTestFolder, type TestFolder } from '../storage/testFolder';
import { bringInAnyChangeFile, bringInCopyFile, copyBringInChanges, copyHolds, MAX_COPY_SUGGESTIONS } from './copyBringIn';
import { apply, loadRecords, log, undo } from './ops';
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
const CREW_COPY = 'ad5f4162-ce8f-4071-b263-5e4fd0c1b2a3';

const entry = (copyId: string, key: string, departments: string[], more: Record<string, unknown> = {}) => ({
  copy_id: copyId,
  departments,
  made_at: '2026-12-08T10:00:00.000Z',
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
    make('f1', 'shot', 'sc1', { number: '1A', status: 'need', department_status: { wardrobe: { priority: true } } }),
    make('coat', 'gear_item', projectId, { name: 'Pea coat', department: 'wardrobe', quantity: 2, source: 'owned' }, 'b'),
    make('boots', 'gear_item', projectId, { name: 'Boots', department: 'wardrobe', quantity: 1, source: 'owned' }, 'c'),
    make('cam', 'gear_item', projectId, { name: 'Alexa Mini', department: 'camera', kind: 'camera_body', camera_letter: 'A', quantity: 1, source: 'owned' }, 'd'),
    make('lamp', 'gear_item', projectId, { name: 'Lamp', department: 'art', quantity: 1, source: 'owned' }, 'e'),
    make('lens2', 'gear_item', projectId, { name: 'Prime 50', department: 'camera', quantity: 1, source: 'owned' }, 'f'),
    make('stand', 'gear_item', projectId, { name: 'C-stand', department: 'grip-electric', quantity: 4, source: 'owned' }, 'g'),
    make('day1', 'shoot_day', projectId, { date: '2026-12-10', gear_ids: ['cam', 'coat'] }),
    make('dp', 'person', projectId, { name: 'Mara Reed', role: 'dp', departments: ['camera'] }),
  ]);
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
  return bringInAnyChangeFile(project.file, projectId, file, { author: 'Kevin' });
}

const review = async (id: string) => reviewSuggestion(await records(), projectId, id);
const flagsOf = async (id: string): Promise<SuggestionFlag[]> => (await review(id))?.flags ?? [];

describe('a copy’s file brought in', () => {
  it('makes one pending suggestion an op, every prop as the format says, in one op group that one undo takes back', async () => {
    const file = await signed(WARDROBE_COPY, WARDROBE_KEY, [
      change(1, [status('f1', { wardrobe: { working: true } }, { wardrobe: { working: false } })]),
      change(2, [gearCreate('scarf', 'Scarf'), gearRename('coat', 'Wool coat', 'Pea coat')]),
      change(3, [{ kind: 'trash', target: { id: 'boots', type: 'gear_item', label: 'Boots', updated_at: at } }]),
    ]);
    const groupsBefore = (await log(project.file)).length;
    const done = await bring(file);
    expect(done).toMatchObject({ version: 2, ok: true, broughtIn: { added: 4, already: 0, withdrawn: 0, departments: ['wardrobe'] } });
    expect((await log(project.file)).length).toBe(groupsBefore + 1);
    const made = await suggestions();
    expect(made.map((s) => [s.props.kind, s.props.target_id])).toEqual([
      ['update', 'f1'],
      ['create', 'scarf'],
      ['update', 'coat'],
      ['trash', 'boots'],
    ]);
    expect(made[0]?.parentId).toBe(projectId);
    expect(made[0]?.props).toEqual({
      kind: 'update',
      target_id: 'f1',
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
    const file = await signed(WARDROBE_COPY, WARDROBE_KEY, [change(1, [gearRename('coat', 'Wool coat', 'Pea coat')])]);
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
    await bring(await signed(WARDROBE_COPY, WARDROBE_KEY, [change(1, [status('f1', { wardrobe: { done: true } }, { wardrobe: { done: false } }), gearCreate('scarf', 'Scarf')])]));
    for (const s of await suggestions()) expect((await applySuggestion(project.file, projectId, s.id)).applied).toBe(true);
    const now = await records();
    // Priority stays, as a tick in the Inspector leaves it.
    expect(now.f1?.props.department_status).toEqual({ wardrobe: { priority: true, done: true } });
    expect(now.scarf).toMatchObject({ type: 'gear_item', parentId: projectId, trashedAt: null, props: { name: 'Scarf', department: 'wardrobe', quantity: 1, source: 'owned' } });
    const create = (await suggestions())[1];
    expect(create?.props).toMatchObject({ status: 'approved', created_id: 'scarf' });
  });
});

describe('what a copy’s change may touch: the project’s own list of copies, never the file', () => {
  it('reads a change named as the DP’s under the copy’s departments’ rows alone', async () => {
    const file = await signed(WARDROBE_COPY, WARDROBE_KEY, [change(1, [gearRename('cam', 'Alexa', 'Alexa Mini')], 'Mara Reed')], { sender: { name: 'Mara Reed', personId: 'dp' } });
    await bring(file);
    const [only] = await suggestions();
    expect(only?.props).toMatchObject({ scope: 'department:wardrobe', author: { name: 'Mara Reed', role: '' } });
    expect(only?.props.author).not.toHaveProperty('person_id');
    expect(await flagsOf(only?.id ?? '')).toContainEqual({ kind: 'outside_scope', what: 'record', name: 'gear_item' });
    expect((await review(only?.id ?? ''))?.canApply).toBe(false);
  });

  it('refuses a copy revoked between the file’s check and the write, writing nothing', async () => {
    const file = await signed(WARDROBE_COPY, WARDROBE_KEY, [change(1, [gearRename('coat', 'Wool coat', 'Pea coat')])]);
    const read = await readSignedChangeFile(file, projectId, await copiesOf(project.file));
    if (!read.ok) throw new Error('The file was refused.');
    await setCopies(entry(WARDROBE_COPY, WARDROBE_KEY, ['wardrobe'], { revoked_at: '2026-12-09T10:00:00.000Z' }));
    const before = await everything();
    expect(await bringInCopyFile(project.file, projectId, read.file)).toEqual({
      ok: false,
      refusal: { kind: 'revoked', departments: ['wardrobe'], madeAt: '2026-12-08T10:00:00.000Z' },
    });
    expect(await everything()).toBe(before);
  });

  it('refuses the write in its own transaction when the copy is revoked after the last read (copyStillHolds)', async () => {
    const file = await signed(WARDROBE_COPY, WARDROBE_KEY, [change(1, [gearRename('coat', 'Wool coat', 'Pea coat')])]);
    const read = await readSignedChangeFile(file, projectId, await copiesOf(project.file));
    if (!read.ok) throw new Error('The file was refused.');
    const held = copyHolds(await copiesOf(project.file), WARDROBE_COPY);
    if (!held.ok) throw new Error('The copy should hold.');
    const built = copyBringInChanges(await records(), projectId, read.file, held.departments);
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
      const file = await signed(copyId, OTHER_KEY, [change(1, [gearRename('coat', 'Wool coat', 'Pea coat')])]);
      expect(await bring(file), copyId).toEqual({ version: 2, ok: false, refusal: { kind: 'other_copy' } });
    }
    expect(await everything()).toBe(before);
  });
});

describe('an op two of the copy’s departments own in parts', () => {
  it('splits a frame’s entries one suggestion a department, each with only its part', async () => {
    await bring(await signed(PAIR_COPY, PAIR_KEY, [change(1, [status('f1', { wardrobe: { done: true }, art: { working: true } }, { wardrobe: { done: false }, art: { working: false } })])]));
    const made = await suggestions();
    expect(made.map((s) => [s.props.scope, s.props.data])).toEqual([
      ['department:art', { props: { department_status: { art: { working: true } } }, before: { department_status: { art: { working: false } } } }],
      ['department:wardrobe', { props: { department_status: { wardrobe: { done: true } } }, before: { department_status: { wardrobe: { done: false } } } }],
    ]);
    for (const s of made) expect((await applySuggestion(project.file, projectId, s.id)).applied).toBe(true);
    expect((await records()).f1?.props.department_status).toEqual({ wardrobe: { priority: true, done: true }, art: { working: true } });
  });

  it('splits a day’s gear list by whose lines changed', async () => {
    const day: Op = {
      kind: 'update',
      target: { id: 'day1', type: 'shoot_day', label: '2026-12-10', updated_at: at },
      data: { props: { gear_ids: ['cam', 'coat', 'boots', 'lamp'] }, before: { gear_ids: ['cam', 'coat'] } },
    };
    await bring(await signed(PAIR_COPY, PAIR_KEY, [change(1, [day])]));
    const made = await suggestions();
    expect(made.map((s) => [s.props.scope, s.props.data])).toEqual([
      ['department:art', { props: { gear_ids: ['cam', 'coat', 'lamp'] }, before: { gear_ids: ['cam', 'coat'] } }],
      ['department:wardrobe', { props: { gear_ids: ['cam', 'coat', 'boots'] }, before: { gear_ids: ['cam', 'coat'] } }],
    ]);
    const [art] = made;
    expect((await applySuggestion(project.file, projectId, art?.id ?? '')).applied).toBe(true);
    expect((await records()).day1?.props.gear_ids).toEqual(['cam', 'coat', 'lamp']);
  });

  it('keeps an op none of them owns under the copy’s first department, flagged outside the scope', async () => {
    const day: Op = {
      kind: 'update',
      target: { id: 'day1', type: 'shoot_day', label: '2026-12-10', updated_at: at },
      data: { props: { call_time: '06:00' }, before: { call_time: null } },
    };
    await bring(await signed(PAIR_COPY, PAIR_KEY, [change(1, [gearRename('cam', 'Alexa', 'Alexa Mini'), day])]));
    const made = await suggestions();
    expect(made.map((s) => s.props.scope)).toEqual(['department:art', 'department:art']);
    expect(await flagsOf(made[0]?.id ?? '')).toEqual([{ kind: 'outside_scope', what: 'record', name: 'gear_item' }]);
    expect(await flagsOf(made[1]?.id ?? '')).toEqual([{ kind: 'outside_scope', what: 'field', name: 'call_time' }]);
    for (const s of made) expect((await applySuggestion(project.file, projectId, s.id)).applied).toBe(false);
  });
});

describe('a day’s gear list split between Camera and Grip', () => {
  // One step of a Camera and Grip copy: Camera takes its body off and puts its prime on, Grip puts its stand on. The
  // day also holds Wardrobe's coat, which neither touches.
  const day: Op = {
    kind: 'update',
    target: { id: 'day1', type: 'shoot_day', label: '2026-12-10', updated_at: at },
    data: { props: { gear_ids: ['coat', 'lens2', 'stand'] }, before: { gear_ids: ['cam', 'coat'] } },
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
      expect(Array.isArray(lines) ? [...lines].sort() : lines).toEqual(['coat', 'lens2', 'stand']);
    });
  }

  it('reads a part already in the list as changed since, writing only its decision', async () => {
    await bring(await signed(CREW_COPY, CREW_KEY, [change(1, [day])]));
    const [camera] = await suggestions();
    await apply(project.file, [{ kind: 'update', id: 'day1', set: { gear_ids: ['coat', 'lens2'] } }]);
    const read = await review(camera?.id ?? '');
    expect(read?.flags.map((flag) => flag.kind)).toEqual(['changed_since', 'no_change']);
    expect(read?.writes).toEqual([]);
  });
});

describe('withdrawn in the copy', () => {
  it('marks a pending suggestion withdrawn: Apply closed, Reject open; another copy’s same group untouched', async () => {
    await bring(await signed(WARDROBE_COPY, WARDROBE_KEY, [change(1, [gearRename('coat', 'Wool coat', 'Pea coat')])]));
    await bring(await signed(OTHER_COPY, OTHER_KEY, [change(1, [gearRename('boots', 'Tall boots', 'Boots')])], { id: fileId(2) }));
    const [mine, other] = await suggestions();
    const done = await bring(await signed(WARDROBE_COPY, WARDROBE_KEY, [], { id: fileId(3), undone: [group(1)] }));
    expect(done).toMatchObject({ ok: true, broughtIn: { added: 0, withdrawn: 1 } });
    const now = await records();
    expect(typeof now[mine?.id ?? '']?.props.withdrawn_at).toBe('string');
    expect(now[other?.id ?? '']?.props).not.toHaveProperty('withdrawn_at');
    expect(await flagsOf(mine?.id ?? '')).toContainEqual({ kind: 'withdrawn', applied: false });
    expect((await review(mine?.id ?? ''))?.canApply).toBe(false);
    expect(await applySuggestion(project.file, projectId, mine?.id ?? '')).toMatchObject({ applied: false });
    expect(rejectSuggestionChanges(await records(), mine?.id ?? '', { by: 'Kevin' })).not.toBeNull();
    expect((await review(other?.id ?? ''))?.canApply).toBe(true);
    expect(reviewFlagWords({ kind: 'withdrawn', applied: false })).toBe('Withdrawn in the copy: the copy took this change back. Reject it.');
  });

  it('says an applied one was taken back in the copy, and undoes nothing', async () => {
    await bring(await signed(WARDROBE_COPY, WARDROBE_KEY, [change(1, [gearRename('coat', 'Wool coat', 'Pea coat')])]));
    const [mine] = await suggestions();
    expect((await applySuggestion(project.file, projectId, mine?.id ?? '')).applied).toBe(true);
    await bring(await signed(WARDROBE_COPY, WARDROBE_KEY, [], { id: fileId(2), undone: [group(1)] }));
    expect((await records()).coat?.props.name).toBe('Wool coat');
    expect(await flagsOf(mine?.id ?? '')).toContainEqual({ kind: 'withdrawn', applied: true });
    expect(reviewFlagWords({ kind: 'withdrawn', applied: true })).toBe(
      'Withdrawn in the copy after it was applied: the project keeps it. To take it back, use History or the Trash.',
    );
    setLocale('es');
    expect(reviewFlagWords({ kind: 'withdrawn', applied: true })).toContain('Historial');
  });

  it('takes the mark off a group sent again (a redo in the copy), in the bring-in’s own group', async () => {
    const sent = change(1, [gearRename('coat', 'Wool coat', 'Pea coat')]);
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
    await bring(await signed(WARDROBE_COPY, WARDROBE_KEY, [change(1, [gearCreate('coat', 'Coat again'), gearCreate('f1', 'Not a frame')])]));
    const [live, other] = await suggestions();
    expect(await flagsOf(live?.id ?? '')).toEqual([{ kind: 'cant_apply', why: 'already_there' }]);
    expect(reviewFlagWords({ kind: 'cant_apply', why: 'already_there' })).toBe('Can’t be applied: the project already has it; its later changes come as their own suggestions.');
    expect(await flagsOf(other?.id ?? '')).toEqual([{ kind: 'cant_apply', why: 'id_taken' }]);
    expect((await applySuggestion(project.file, projectId, live?.id ?? '')).applied).toBe(false);
  });

  it('restores one of the same kind from the Trash and writes the create’s fields, in one op group', async () => {
    await apply(project.file, [{ kind: 'trash', id: 'boots' }]);
    await bring(await signed(WARDROBE_COPY, WARDROBE_KEY, [change(1, [gearCreate('boots', 'Rain boots')])]));
    const [made] = await suggestions();
    const groups = (await log(project.file)).length;
    expect((await applySuggestion(project.file, projectId, made?.id ?? '')).applied).toBe(true);
    expect((await log(project.file)).length).toBe(groups + 1);
    expect((await records()).boots).toMatchObject({ trashedAt: null, props: { name: 'Rain boots', department: 'wardrobe' } });
    // Another department's item in the Trash is never taken out as this one's.
    await apply(project.file, [{ kind: 'trash', id: 'lamp' }]);
    await bring(await signed(WARDROBE_COPY, WARDROBE_KEY, [change(2, [gearCreate('lamp', 'Lamp')])], { id: fileId(2) }));
    const lamp = (await suggestions()).at(-1);
    expect(await flagsOf(lamp?.id ?? '')).toEqual([{ kind: 'outside_scope', what: 'record', name: 'gear_item' }]);
  });

  it('makes a later change to the record it makes wait for it', async () => {
    await bring(await signed(WARDROBE_COPY, WARDROBE_KEY, [change(1, [gearCreate('scarf', 'Scarf')]), change(2, [gearRename('scarf', 'Wool scarf', 'Scarf')])]));
    const [create, rename] = await suggestions();
    expect(rename?.props.after_suggestion).toBe(create?.id);
    expect(await flagsOf(rename?.id ?? '')).toEqual([{ kind: 'waiting_create', on: create?.id }]);
    expect(reviewFlagWords({ kind: 'waiting_create', on: 'x' })).toBe('Waiting: the item comes from another change of this copy. Apply that one first.');
    expect((await applySuggestion(project.file, projectId, rename?.id ?? '')).applied).toBe(false);
    expect((await applySuggestion(project.file, projectId, create?.id ?? '')).applied).toBe(true);
    expect((await applySuggestion(project.file, projectId, rename?.id ?? '')).applied).toBe(true);
    expect((await records()).scarf?.props.name).toBe('Wool scarf');
  });

  it('says an item in the Trash is restored from the Trash first', async () => {
    await bring(await signed(WARDROBE_COPY, WARDROBE_KEY, [change(1, [gearRename('coat', 'Wool coat', 'Pea coat')])]));
    await apply(project.file, [{ kind: 'trash', id: 'coat' }]);
    const [mine] = await suggestions();
    const flags = await flagsOf(mine?.id ?? '');
    expect(flags).toContainEqual({ kind: 'trashed', what: 'target', restoreFirst: true });
    expect(flags.map((flag) => reviewFlagWords(flag, 'gear_item'))).toContain('In the Trash: restore the item from the Trash first, then apply this.');
  });
});

describe('bounds', () => {
  it('refuses a file whose new changes would make more than 2,000 suggestions, whole', async () => {
    // 1,001 changes of one op each, every op split in two: 2,002 suggestions.
    const many = Array.from({ length: 1001 }, (_, i) => change(i + 1, [status('f1', { wardrobe: { done: i % 2 === 0 }, art: { working: i % 2 === 0 } })]));
    expect(MAX_COPY_SUGGESTIONS).toBe(2000);
    const before = await everything();
    expect(await bring(await signed(PAIR_COPY, PAIR_KEY, many))).toEqual({ version: 2, ok: false, refusal: { kind: 'too_many_copy' } });
    expect(await everything()).toBe(before);
  });

  it('refuses a file Web Crypto fails to check (a rejected promise), never throwing, and writes nothing', async () => {
    const file = await signed(WARDROBE_COPY, WARDROBE_KEY, [change(1, [gearRename('coat', 'Wool coat', 'Pea coat')])]);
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
        suggestions: [{ id, kind: 'trash', target: { id: 'coat', type: 'gear_item', label: 'Pea coat' }, author: 'r1', data: {} }],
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
    const file = await signed(WARDROBE_COPY, WARDROBE_KEY, [change(1, [gearRename('coat', 'Wool coat', 'Pea coat')])]);
    expect(readChangeFile(file, projectId)).toEqual({ ok: false, refusal: { kind: 'newer_version' } });
  });
});
