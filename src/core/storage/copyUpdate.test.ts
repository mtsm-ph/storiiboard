import { existsSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setLocale } from '../i18n';
import { copyEntry } from '../model/copyEntry';
import { MAX_COPIES_LENGTH } from '../model/copyKeys';
import { copyRows, newestTaken, type CopyRow } from '../model/copyUpdate';
import type { JsonValue, Props, SbdRecord } from '../model/record';
import { bringInAnyChangeFile } from '../ops/copyBringIn';
import { apply, loadRecords, undo } from '../ops/ops';
import { rejectSuggestion } from '../ops/suggestions';
import {
  COPIES_FULL,
  COPIES_FULL_NO_REVOKE,
  COPIES_FULL_NO_UPDATE,
  copiesOf,
  COPY_NOT_UPDATABLE,
  COPY_REVOKED_NO_UPDATE,
  listedCopies,
  readCopyMeta,
  revokeCopy,
  takenThrough,
  writeCopyUpdate,
  writeDepartmentCopy,
} from './departmentCopy';
import type { SqlDriver } from './driver';
import { nodeDriver, setSyncForTests } from './nodeDriver';
import { createProject, openProject, type Project } from './project';
import { readSignedChangeFile, writeSignedChangeFile, type SignedBody } from './signedChangeFile';
import { makeTestFolder, type TestFolder } from './testFolder';

// What reaches the disk is this file's subject, so the Node driver syncs every commit here, as it does outside the
// unit suite (src/core/storage/testNoSync.ts turns it off for the rest).
beforeAll(() => {
  setSyncForTests(true);
});
afterAll(() => {
  setSyncForTests(false);
});

// Updates out, the project's side (D.6a; docs/SBD_FORMAT.md, "Updates out: the project's side"). Harbor Lights makes a
// Wardrobe copy for Robin Vale; the Department copy… window's list reads the project's own `copies` row; Revoke marks an
// entry outside History; Update copy… writes a new file through D.1's writer with the copy's own id and key, the
// departments and switches the project recorded, its number and the newest change taken in from the copy. Made-up
// project and people only.

const at = () => new Date('2026-12-09T10:00:00.000Z');
const F1 = '0f1a0000-0000-4000-8000-000000000001';
// Groups whose ids sort backwards against the order they come in, so the order read can't be the ids'.
const GROUP_A = 'ffff0000-1111-4111-8111-111111111111';
const GROUP_B = 'eeee0000-1111-4111-8111-111111111111';
const GROUP_C = 'dddd0000-1111-4111-8111-111111111111';
const GROUP_ART = '00000000-1111-4111-8111-111111111111';

let folder: TestFolder;
let project: Project;
let projectId: string;
let fileCount = 0;

beforeEach(async () => {
  setLocale('en');
  folder = makeTestFolder();
  project = await createProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
  projectId = project.projectId;
  const make = (id: string, type: SbdRecord['type'], parentId: string, props: Props, sortKey = 'a') => ({ kind: 'create' as const, record: { id, type, parentId, sortKey, props } });
  await apply(project.file, [
    { kind: 'update', id: projectId, set: { title: 'Harbor Lights' } },
    make('sc1', 'scene', projectId, { number: '1', heading: 'EXT. PIER – NIGHT' }),
    make(F1, 'shot', 'sc1', { number: '1A', status: 'need', dialogue: 'MARKER-UPDATE-DIALOGUE' }),
    make('robin', 'person', projectId, { name: 'Robin Vale', departments: ['wardrobe'] }),
    make('coat', 'gear_item', projectId, { name: 'Rain coat', department: 'wardrobe', quantity: 1 }),
  ]);
});

afterEach(async () => {
  await project.close().catch(() => undefined);
  folder.remove();
});

/** The Wardrobe copy, by Robin, with "Leave out contact details" on and the dialogue kept: switches a picker wouldn't start with. */
async function wardrobeCopy(): Promise<string> {
  const written = await writeDepartmentCopy(nodeDriver, folder.path('Harbor Lights Wardrobe copy.sbd'), project.file, {
    choice: { departments: ['wardrobe'], leaveOutContacts: true, leaveOutText: false },
    madeBy: 'robin',
    author: 'Robin Vale',
    now: at,
  });
  return written.meta.copy_id;
}

async function artCopy(): Promise<string> {
  const written = await writeDepartmentCopy(nodeDriver, folder.path('Harbor Lights Art copy.sbd'), project.file, {
    choice: { departments: ['art'], leaveOutContacts: false, leaveOutText: true },
    madeBy: null,
    author: 'Robin Vale',
    now: at,
  });
  return written.meta.copy_id;
}

/** The project's `copies` row as stored. */
async function copiesRow(): Promise<{ copies: Record<string, JsonValue>[] }> {
  const [row] = await project.file.query("SELECT value FROM meta WHERE key = 'copies'");
  return JSON.parse(String(row?.value)) as { copies: Record<string, JsonValue>[] };
}

/** The window's list, read as a list. */
async function rows(): Promise<CopyRow[]> {
  const read = await listedCopies(project.file);
  if (read === 'unreadable') throw new Error('The list should read.');
  return read;
}

/** Sets the `copies` row as given. */
async function setCopiesRow(value: string): Promise<void> {
  await project.file.tx([{ sql: "UPDATE meta SET value = ? WHERE key = 'copies'", params: [value] }]);
}

/** The row as stored, with a filler entry padded so that the whole row is `length` characters. */
async function padRowTo(length: number): Promise<void> {
  const row = await copiesRow();
  const filler = { copy_id: 'filler-entry', pad: '' };
  const without = JSON.stringify({ ...row, copies: [...row.copies, filler] }).length;
  filler.pad = 'x'.repeat(length - without);
  const value = JSON.stringify({ ...row, copies: [...row.copies, filler] });
  expect(value.length).toBe(length);
  await setCopiesRow(value);
}

const entryOf = async (copyId: string) => (await copiesRow()).copies.find((c) => c.copy_id === copyId);

/** The key the project lists for a copy. */
async function keyOf(copyId: string): Promise<string> {
  const key = (await entryOf(copyId))?.key;
  return typeof key === 'string' ? key : '';
}

/** A Working on it tick from the copy for `department`, as one change of group `group`. */
const tick = (group: string, department: string) => ({
  group,
  at: '2026-12-09T11:00:00.000Z',
  author: 'Robin Vale',
  ops: [
    {
      kind: 'update',
      target: { id: F1, type: 'shot', label: 'SC 01 · 1A', updated_at: '2026-12-09T10:00:00.000Z' },
      data: { props: { department_status: { [department]: { working: true } } }, before: { department_status: { [department]: { working: false } } } },
    },
  ],
});

/** A signed file from a listed copy, under the key the project lists for it. */
async function signedFrom(copyId: string, changes: SignedBody['changes']): Promise<Uint8Array> {
  const key = await keyOf(copyId);
  fileCount += 1;
  const body: SignedBody = {
    id: `8d0f3c52-5a0e-4c47-9a7e-${String(fileCount).padStart(12, '0')}`,
    projectId,
    projectName: 'Harbor Lights',
    copyId,
    createdAt: '2026-12-09T12:00:00.000Z',
    sender: { name: 'Robin Vale' },
    changes,
    undone: [],
  };
  return new TextEncoder().encode(await writeSignedChangeFile(body, key));
}

async function bringIn(copyId: string, changes: SignedBody['changes']): Promise<void> {
  const done = await bringInAnyChangeFile(project.file, projectId, await signedFrom(copyId, changes), { author: 'Robin Vale' });
  expect(done.ok).toBe(true);
}

/** An update file's meta rows as stored, read straight from its database. */
function metaOf(path: string): { copy: Record<string, JsonValue>; key: string } {
  const db = new DatabaseSync(path);
  try {
    const rows = db.prepare("SELECT key, value FROM meta WHERE key IN ('copy', 'copy_key')").all() as { key: string; value: string }[];
    const value = (key: string) => rows.find((r) => r.key === key)?.value ?? '';
    return { copy: JSON.parse(value('copy')) as Record<string, JsonValue>, key: value('copy_key') };
  } finally {
    db.close();
  }
}

describe('the project’s copies, listed (D.6a)', () => {
  it('lists each copy with its departments, when and by whom, made or not, and revoked marked; never a key', async () => {
    const wardrobe = await wardrobeCopy();
    const art = await artCopy();
    // After the file's last step: before it, History's clock answers with that step plus a millisecond (C4, tested in
    // src/core/ops/copyTrustRedo.test.ts).
    const revokedAt = new Date(Date.now() + 60_000);
    await revokeCopy(project.file, art, revokedAt);
    const listed = await rows();
    expect(listed.map((r) => ({ id: r.copyId, departments: r.departments, by: r.madeBy, made: r.made, revoked: r.revoked, revokedAt: r.revokedAt }))).toEqual([
      { id: wardrobe, departments: ['wardrobe'], by: 'robin', made: true, revoked: false, revokedAt: null },
      { id: art, departments: ['art'], by: null, made: true, revoked: true, revokedAt: revokedAt.toISOString() },
    ]);
    expect(listed[0]?.madeAt).not.toBeNull();
    expect(await keyOf(wardrobe)).toHaveLength(43);
    expect(JSON.stringify(listed)).not.toContain(await keyOf(wardrobe));
  });

  it('says a row it can’t read (a later format) is unreadable, never an empty list (D.6a review, M2)', async () => {
    await wardrobeCopy();
    const row = await copiesRow();
    await setCopiesRow(JSON.stringify({ ...row, format: 2 }));
    expect(await listedCopies(project.file)).toBe('unreadable');
  });

  it('reads a row it can’t read as no copies, and an entry out of shape without throwing', () => {
    expect(copyRows({ kind: 'unreadable' })).toEqual([]);
    expect(copyRows({ kind: 'none' })).toEqual([]);
    const rows = copyRows({ kind: 'list', row: {}, copies: [{ copy_id: 'a b' }, { copy_id: 'c1', departments: ['wardrobe', 'nope'], revoked_at: 7, updates: -2, made: 'yes' }] });
    expect(rows).toEqual([
      { copyId: 'c1', departments: ['wardrobe'], madeAt: null, madeBy: null, made: false, revokedAt: null, revoked: true, updates: 0, leaveOutContacts: true, leaveOutText: true },
    ]);
  });
});

describe('Revoke (D.6a)', () => {
  it('sets revoked_at outside History: ⌘Z doesn’t take it back, and the copy’s files are refused from then on', async () => {
    const copyId = await wardrobeCopy();
    const file = await signedFrom(copyId, [tick(GROUP_A, 'wardrobe')]);
    expect((await readSignedChangeFile(file, projectId, await copiesOf(project.file))).ok).toBe(true);

    await apply(project.file, [{ kind: 'update', id: 'sc1', set: { name: 'DOCK' } }], { author: 'Robin Vale' });
    const groupsBefore = (await project.file.query('SELECT count(*) AS n FROM op_groups'))[0]?.n;
    // After the file's last step: before it, History's clock answers with that step plus a millisecond (C4, tested in
    // src/core/ops/copyTrustRedo.test.ts).
    const revokedAt = new Date(Date.now() + 60_000);
    expect(await revokeCopy(project.file, copyId, revokedAt)).toBe(true);
    // Not an op: no step in History for it.
    expect((await project.file.query('SELECT count(*) AS n FROM op_groups'))[0]?.n).toBe(groupsBefore);
    expect((await entryOf(copyId))?.revoked_at).toBe(revokedAt.toISOString());

    // ⌘Z takes back the last edit, never the revoke.
    await undo(project.file, { author: 'Robin Vale' });
    expect((await loadRecords(project.file)).find((r) => r.id === 'sc1')?.props.name).toBeUndefined();
    expect((await entryOf(copyId))?.revoked_at).toBe(revokedAt.toISOString());

    const read = await readSignedChangeFile(file, projectId, await copiesOf(project.file));
    expect(read.ok ? null : read.refusal.kind).toBe('revoked');
    const brought = await bringInAnyChangeFile(project.file, projectId, file);
    expect(brought.ok).toBe(false);

    // Revoked again: the first time stays.
    await revokeCopy(project.file, copyId, new Date(revokedAt.getTime() + 60_000));
    expect((await entryOf(copyId))?.revoked_at).toBe(revokedAt.toISOString());
  });

  it('a revoked copy gets no update, and nothing is written', async () => {
    const copyId = await wardrobeCopy();
    await revokeCopy(project.file, copyId, at());
    const path = folder.path('Harbor Lights Wardrobe update 1.sbd');
    await expect(writeCopyUpdate(nodeDriver, path, project.file, { copyId, madeBy: null, author: 'Robin Vale', now: at })).rejects.toThrow(COPY_REVOKED_NO_UPDATE);
    await expect(openProject(path, { driver: nodeDriver, backups: false })).rejects.toThrow();
    expect((await entryOf(copyId))?.updates).toBeUndefined();
  });

  it('a copy the project doesn’t list as made gets no update', async () => {
    const copyId = await wardrobeCopy();
    await project.file.tx([{ sql: "UPDATE meta SET value = json_set(value, '$.copies[0].made', json('false')) WHERE key = 'copies'" }]);
    await expect(writeCopyUpdate(nodeDriver, folder.path('U.sbd'), project.file, { copyId, madeBy: null, author: 'Robin Vale', now: at })).rejects.toThrow(COPY_NOT_UPDATABLE);
    await expect(writeCopyUpdate(nodeDriver, folder.path('U.sbd'), project.file, { copyId: 'not-listed', madeBy: null, author: 'Robin Vale', now: at })).rejects.toThrow(COPY_NOT_UPDATABLE);
  });
});

describe('Update copy… (D.6a)', () => {
  it('writes the same copy id and key, the departments and switches the project recorded, and counts 1, then 2', async () => {
    const copyId = await wardrobeCopy();
    const listed = await entryOf(copyId);
    const first = folder.path('Harbor Lights Wardrobe update 1.sbd');
    const written = await writeCopyUpdate(nodeDriver, first, project.file, { copyId, madeBy: 'robin', author: 'Robin Vale', now: at });
    expect(written.meta).toMatchObject({ copy_id: copyId, project_id: projectId, departments: ['wardrobe'], leave_out_contacts: true, leave_out_text: false, update: 1, taken_through: null });
    const one = metaOf(first);
    expect(one.copy).toMatchObject({ format: 1, kind: 'partial', copy_id: copyId, project_id: projectId, departments: ['wardrobe'], leave_out_contacts: true, leave_out_text: false, update: 1, taken_through: null });
    expect(one.key).toBe(listed?.key);
    // The switch as the project recorded it: the dialogue stays in.
    expect(written.contents.records.find((r) => r.id === F1)?.props.dialogue).toBe('MARKER-UPDATE-DIALOGUE');
    expect((await entryOf(copyId))?.updates).toBe(1);

    const second = folder.path('Harbor Lights Wardrobe update 2.sbd');
    await writeCopyUpdate(nodeDriver, second, project.file, { copyId, madeBy: null, author: 'Robin Vale', now: at });
    expect(metaOf(second).copy).toMatchObject({ copy_id: copyId, update: 2 });
    expect(metaOf(second).key).toBe(listed?.key);
    // The project's entry keeps the count, and nothing else of it changed; the list still holds one copy.
    const after = await entryOf(copyId);
    expect(after).toEqual({ ...listed, updates: 2, update_times: [one.copy.made_at, metaOf(second).copy.made_at] });
    expect((await copiesRow()).copies).toHaveLength(1);
    expect((await rows())[0]?.updates).toBe(2);
  });

  it('opens as a copy of the project, its reader leaving out the fields it doesn’t know (a version before D.6 reads it so)', async () => {
    const copyId = await wardrobeCopy();
    const path = folder.path('Harbor Lights Wardrobe update 1.sbd');
    await writeCopyUpdate(nodeDriver, path, project.file, { copyId, madeBy: 'robin', author: 'Robin Vale', now: at });
    const update = await openProject(path, { driver: nodeDriver, backups: false, now: at });
    try {
      const entry = await readCopyMeta(update.file);
      expect(entry).toMatchObject({ copy_id: copyId, project_id: projectId, departments: ['wardrobe'] });
      expect(entry).not.toHaveProperty('update');
      expect(entry).not.toHaveProperty('taken_through');
      expect(update.projectId).toBe(projectId);
    } finally {
      await update.close();
    }
    const stored = metaOf(path).copy;
    const { update: n, taken_through: through, ...rest } = stored;
    expect(n).toBe(1);
    expect(through).toBeNull();
    expect(copyEntry(stored)).toEqual(copyEntry(rest));
    expect(copyEntry({ ...rest, update: 'later', taken_through: { anything: true }, some_later_field: [1] })).toEqual(copyEntry(rest));
  });

  it('reserves its number first: a failed save leaves a gap, never a number used twice; its time is kept with the count (D.6a review, L2, M4)', async () => {
    const copyId = await wardrobeCopy();
    const failing = (driver: SqlDriver): SqlDriver => ({
      ...driver,
      createWhole: (path, fill) =>
        driver.createWhole(path, (file) => fill({ ...file, tx: (statements, options) => (options?.imported ? Promise.reject(new Error('database or disk is full')) : file.tx(statements, options)) })),
    });
    const path = folder.path('Harbor Lights Wardrobe update 1.sbd');
    await expect(writeCopyUpdate(failing(nodeDriver), path, project.file, { copyId, madeBy: null, author: 'Robin Vale', now: at })).rejects.toThrow('database or disk is full');
    expect(existsSync(path)).toBe(false);
    // The reserved time: never before the newest step (M5), so read back rather than assumed.
    const reserved = await entryOf(copyId);
    expect(reserved?.updates).toBe(1);
    const [firstTime] = (reserved?.update_times ?? []) as string[];
    expect(reserved?.update_times).toHaveLength(1);
    expect(Date.parse(String(firstTime))).toBeGreaterThanOrEqual(at().getTime());
    // Cancelled before it starts: nothing reserved.
    const stopped = new AbortController();
    stopped.abort();
    await expect(writeCopyUpdate(nodeDriver, path, project.file, { copyId, madeBy: null, author: 'Robin Vale', now: at, signal: stopped.signal })).rejects.toThrow();
    expect((await entryOf(copyId))?.updates).toBe(1);
    const later = () => new Date(Date.parse(String(firstTime)) + 60_000);
    const written = await writeCopyUpdate(nodeDriver, path, project.file, { copyId, madeBy: null, author: 'Robin Vale', now: later });
    expect(written.meta.update).toBe(2);
    expect(written.meta.made_at).toBe(later().toISOString());
    expect(await entryOf(copyId)).toMatchObject({ updates: 2, update_times: [firstTime, later().toISOString()] });
  });

  it('gives two updates at once two numbers', async () => {
    const copyId = await wardrobeCopy();
    const [a, b] = await Promise.all([
      writeCopyUpdate(nodeDriver, folder.path('A.sbd'), project.file, { copyId, madeBy: null, author: 'Robin Vale', now: at }),
      writeCopyUpdate(nodeDriver, folder.path('B.sbd'), project.file, { copyId, madeBy: null, author: 'Robin Vale', now: at }),
    ]);
    expect([a.meta.update, b.meta.update].sort()).toEqual([1, 2]);
    expect(metaOf(folder.path('A.sbd')).copy.update).toBe(a.meta.update);
    expect(metaOf(folder.path('B.sbd')).copy.update).toBe(b.meta.update);
    expect((await entryOf(copyId))?.updates).toBe(2);
  });

  it('a copy revoked while its update is written gets none: the file is removed before it takes its name (D.6a review, L3)', async () => {
    const copyId = await wardrobeCopy();
    const before = readdirSync(folder.dir).sort();
    const revoking: SqlDriver = {
      ...nodeDriver,
      createWhole: (path, fill) =>
        nodeDriver.createWhole(path, (file) =>
          fill({
            ...file,
            tx: async (statements, options) => {
              if (options?.imported) await revokeCopy(project.file, copyId, at());
              return file.tx(statements, options);
            },
          }),
        ),
    };
    const path = folder.path('Harbor Lights Wardrobe update 1.sbd');
    await expect(writeCopyUpdate(revoking, path, project.file, { copyId, madeBy: null, author: 'Robin Vale', now: at })).rejects.toThrow(COPY_REVOKED_NO_UPDATE);
    expect(existsSync(path)).toBe(false);
    expect(readdirSync(folder.dir).sort()).toEqual(before);
  });

  it('refuses a copy whose entry names a department this version doesn’t know, or a field it doesn’t write (D.6a review, M3)', async () => {
    const copyId = await wardrobeCopy();
    const listed = await entryOf(copyId);
    const path = folder.path('U.sbd');
    await setCopiesRow(JSON.stringify({ format: 1, copies: [{ ...listed, departments: ['wardrobe', 'puppetry'] }] }));
    await expect(writeCopyUpdate(nodeDriver, path, project.file, { copyId, madeBy: null, author: 'Robin Vale', now: at })).rejects.toThrow(COPY_NOT_UPDATABLE);
    await setCopiesRow(JSON.stringify({ format: 1, copies: [{ ...listed, later_field: true }] }));
    await expect(writeCopyUpdate(nodeDriver, path, project.file, { copyId, madeBy: null, author: 'Robin Vale', now: at })).rejects.toThrow(COPY_NOT_UPDATABLE);
    expect(existsSync(path)).toBe(false);
    expect((await entryOf(copyId))?.updates).toBeUndefined();
  });

  it('refuses a count whose next number isn’t a safe integer (D.6a review, L4)', async () => {
    const copyId = await wardrobeCopy();
    const listed = await entryOf(copyId);
    await setCopiesRow(JSON.stringify({ format: 1, copies: [{ ...listed, updates: Number.MAX_SAFE_INTEGER }] }));
    await expect(writeCopyUpdate(nodeDriver, folder.path('U.sbd'), project.file, { copyId, madeBy: null, author: 'Robin Vale', now: at })).rejects.toThrow(COPY_NOT_UPDATABLE);
    expect((await entryOf(copyId))?.updates).toBe(Number.MAX_SAFE_INTEGER);
  });
});

describe('an update’s time and its checks (D.6a review, round 2)', () => {
  /** A driver that runs `meanwhile` as the update's rows go in, before the file takes its name. */
  const during = (meanwhile: () => Promise<void>): SqlDriver => ({
    ...nodeDriver,
    createWhole: (path, fill) =>
      nodeDriver.createWhole(path, (file) =>
        fill({
          ...file,
          tx: async (statements, options) => {
            if (options?.imported) await meanwhile();
            return file.tx(statements, options);
          },
        }),
      ),
  });

  it('is never before the newest step, and every later step is stamped after it (M5)', async () => {
    const copyId = await wardrobeCopy();
    // A step stamped ahead of this computer's clock: the update asked at 10:00 is at or after it.
    const ahead = new Date('2026-12-09T11:00:00.000Z');
    await apply(project.file, [{ kind: 'update', id: 'sc1', set: { name: 'DOCK' } }], { author: 'Robin Vale', now: () => ahead });
    await writeCopyUpdate(nodeDriver, folder.path('U1.sbd'), project.file, { copyId, madeBy: null, author: 'Robin Vale', now: at });
    const first = String(((await entryOf(copyId))?.update_times as string[] | undefined)?.[0]);
    expect(Date.parse(first)).toBeGreaterThanOrEqual(ahead.getTime());
    // An update asked ahead of every step: the next step, asked at 10:00, is strictly later than it.
    const later = new Date('2026-12-09T12:00:00.000Z');
    await writeCopyUpdate(nodeDriver, folder.path('U2.sbd'), project.file, { copyId, madeBy: null, author: 'Robin Vale', now: () => later });
    await apply(project.file, [{ kind: 'update', id: 'sc1', set: { name: 'QUAY' } }], { author: 'Robin Vale', now: at });
    const [newest] = await project.file.query('SELECT timestamp FROM op_groups ORDER BY seq DESC LIMIT 1');
    expect(Date.parse(String(newest?.timestamp))).toBeGreaterThan(later.getTime());
  });

  it('is read back when the project opens: a step after reopening is later than every update (M5)', async () => {
    const copyId = await wardrobeCopy();
    const ahead = new Date(Date.now() + 2 * 24 * 60 * 60_000);
    await writeCopyUpdate(nodeDriver, folder.path('U1.sbd'), project.file, { copyId, madeBy: null, author: 'Robin Vale', now: () => ahead });
    await project.close();
    project = await openProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
    await apply(project.file, [{ kind: 'update', id: 'sc1', set: { name: 'DOCK' } }], { author: 'Robin Vale' });
    const [newest] = await project.file.query('SELECT timestamp FROM op_groups ORDER BY seq DESC LIMIT 1');
    expect(Date.parse(String(newest?.timestamp))).toBeGreaterThan(ahead.getTime());
  });

  it('refuses a count stored as anything but a JSON integer, in words (L11)', async () => {
    const copyId = await wardrobeCopy();
    const listed = await entryOf(copyId);
    const text = JSON.stringify({ format: 1, copies: [{ ...listed, updates: 1, update_times: [at().toISOString()] }] }).replace('"updates":1', '"updates":1.0');
    expect(text).toContain('"updates":1.0');
    await setCopiesRow(text);
    await expect(writeCopyUpdate(nodeDriver, folder.path('U.sbd'), project.file, { copyId, madeBy: null, author: 'Robin Vale', now: at })).rejects.toThrow(COPY_NOT_UPDATABLE);
  });

  it('takes its name only while the list still holds it: a list made unreadable, or the copy gone, meanwhile leaves no file (L13)', async () => {
    const copyId = await wardrobeCopy();
    const listed = await entryOf(copyId);
    const path = folder.path('Harbor Lights Wardrobe update 1.sbd');
    const unreadable = during(() => setCopiesRow(JSON.stringify({ format: 2, copies: [listed] })));
    await expect(writeCopyUpdate(unreadable, path, project.file, { copyId, madeBy: null, author: 'Robin Vale', now: at })).rejects.toThrow(COPY_NOT_UPDATABLE);
    expect(existsSync(path)).toBe(false);
    await setCopiesRow(JSON.stringify({ format: 1, copies: [listed] }));
    const gone = during(() => setCopiesRow(JSON.stringify({ format: 1, copies: [] })));
    await expect(writeCopyUpdate(gone, path, project.file, { copyId, madeBy: null, author: 'Robin Vale', now: at })).rejects.toThrow(COPY_NOT_UPDATABLE);
    expect(existsSync(path)).toBe(false);
  });
});

describe('the `copies` row keeps room to grow (D.6a review, M1)', () => {
  it('keeps a revoke’s room: once updates have filled what they may, the revoke still fits (L12)', async () => {
    const copyId = await wardrobeCopy();
    // The copy and the filler, both unrevoked: room for two revokes, then a little for updates.
    await padRowTo(MAX_COPIES_LENGTH - 2 * 32 - 60);
    let made = 0;
    let refused: unknown = null;
    for (let n = 1; n <= 10 && refused === null; n += 1) {
      try {
        await writeCopyUpdate(nodeDriver, folder.path(`Fill ${String(n)}.sbd`), project.file, { copyId, madeBy: null, author: 'Robin Vale', now: at });
        made += 1;
      } catch (error) {
        refused = error;
      }
    }
    expect(made).toBeGreaterThan(0);
    expect(refused).toEqual(new Error(COPIES_FULL_NO_UPDATE));
    expect(await revokeCopy(project.file, copyId, at())).toBe(true);
    expect((await copiesOf(project.file)).kind).toBe('list');
  });

  it('lists a new copy only while every entry keeps its room', async () => {
    await wardrobeCopy();
    const entryLength = JSON.stringify((await copiesRow()).copies[0]).length;
    // Room for the next entry as it is, but not for three unrevoked entries' revokes on top (3 × 32 > 50).
    await padRowTo(MAX_COPIES_LENGTH - entryLength - 50);
    await expect(artCopy()).rejects.toThrow(COPIES_FULL);
    expect((await copiesOf(project.file)).kind).toBe('list');
  });

  it('a revoke that would take the row past its bound writes nothing and says so', async () => {
    const copyId = await wardrobeCopy();
    await padRowTo(MAX_COPIES_LENGTH - 10);
    await expect(revokeCopy(project.file, copyId, at())).rejects.toThrow(COPIES_FULL_NO_REVOKE);
    expect((await copiesOf(project.file)).kind).toBe('list');
    expect((await entryOf(copyId))?.revoked_at).toBeNull();
  });

  it('an update whose count would take the row past its bound writes nothing and says so', async () => {
    const copyId = await wardrobeCopy();
    await padRowTo(MAX_COPIES_LENGTH - 10);
    const path = folder.path('U.sbd');
    await expect(writeCopyUpdate(nodeDriver, path, project.file, { copyId, madeBy: null, author: 'Robin Vale', now: at })).rejects.toThrow(COPIES_FULL_NO_UPDATE);
    expect((await copiesOf(project.file)).kind).toBe('list');
    expect((await entryOf(copyId))?.updates).toBeUndefined();
    expect(existsSync(path)).toBe(false);
  });
});

describe('taken_through, the "sent through" marker (D.6a)', () => {
  it('is null before anything is brought in, then the newest change in the copy’s order, whatever its status, from this copy alone', async () => {
    const wardrobe = await wardrobeCopy();
    const art = await artCopy();
    expect(await takenThrough(project.file, projectId, wardrobe)).toBeNull();

    // One file: its last change.
    await bringIn(wardrobe, [tick(GROUP_A, 'wardrobe')]);
    expect(await takenThrough(project.file, projectId, wardrobe)).toBe(GROUP_A);

    // A second file repeats the first change and adds two: the newest is the second file's last, though its id sorts first.
    await bringIn(wardrobe, [tick(GROUP_A, 'wardrobe'), tick(GROUP_B, 'wardrobe'), tick(GROUP_C, 'wardrobe')]);
    expect(await takenThrough(project.file, projectId, wardrobe)).toBe(GROUP_C);

    // Rejected since: still taken in.
    const newest = (await loadRecords(project.file)).find((r) => r.type === 'suggestion' && r.props.copy_group === GROUP_C);
    expect(await rejectSuggestion(project.file, String(newest?.id), { author: 'Robin Vale' })).toBe(true);
    expect(await takenThrough(project.file, projectId, wardrobe)).toBe(GROUP_C);

    // Another copy's changes, brought in later, are never this copy's.
    await bringIn(art, [tick(GROUP_ART, 'art')]);
    expect(await takenThrough(project.file, projectId, wardrobe)).toBe(GROUP_C);
    expect(await takenThrough(project.file, projectId, art)).toBe(GROUP_ART);

    // And an update carries it.
    const path = folder.path('Harbor Lights Wardrobe update 1.sbd');
    await writeCopyUpdate(nodeDriver, path, project.file, { copyId: wardrobe, madeBy: null, author: 'Robin Vale', now: at });
    expect(metaOf(path).copy.taken_through).toBe(GROUP_C);
  });

  it('a bring-in undone takes its changes back out of the marker', async () => {
    const wardrobe = await wardrobeCopy();
    await bringIn(wardrobe, [tick(GROUP_A, 'wardrobe')]);
    await bringIn(wardrobe, [tick(GROUP_B, 'wardrobe')]);
    expect(await takenThrough(project.file, projectId, wardrobe)).toBe(GROUP_B);
    await undo(project.file, { author: 'Robin Vale' });
    expect(await takenThrough(project.file, projectId, wardrobe)).toBe(GROUP_A);
  });

  it('orders by the first op that wrote each change, then by its place; one without an op comes first; a group out of shape never counts', () => {
    expect(newestTaken([])).toBeNull();
    expect(
      newestTaken([
        { group: 'b', first: 3, sortKey: 'a' },
        { group: 'a', first: 9, sortKey: 'a' },
        { group: 'c', first: null, sortKey: 'z' },
      ]),
    ).toBe('a');
    expect(
      newestTaken([
        { group: 'x', first: null, sortKey: 'b' },
        { group: 'y', first: null, sortKey: 'a' },
      ]),
    ).toBe('x');
    expect(newestTaken([{ group: 'a', first: 1, sortKey: 'a' }, { group: 'not an id', first: 2, sortKey: 'a' }, { group: 7, first: 3, sortKey: 'a' }])).toBe('a');
  });
});
