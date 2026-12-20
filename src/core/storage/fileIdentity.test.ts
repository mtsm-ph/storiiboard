import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLocale } from '../i18n';
import { ASSISTANT_PROPS } from '../model/assistantView';
import { COPIES_META_KEY, MAX_COPIES_LENGTH, type CopyListed } from '../model/copyKeys';
import type { CopyChoice } from '../model/departmentCopy';
import type { SbdRecord } from '../model/record';
import { apply, restoreTo, redo, setCopyTrust, undo } from '../ops/ops';
import { readHeld, restoreApplyUpdate } from '../../features/suggestions/restoreApply';
import { copyTrustOf } from './copyTrust';
import { REVOKE_ROOM } from './copiesSql';
import { COPY_UPDATE_TWIN, copiesOf, listCopy, revokeCopy, writeCopyUpdate, writeDepartmentCopy } from './departmentCopy';
import type { ProjectFile } from './driver';
import { copiesNameAnotherFile, copiesNamingAnotherFile, fileIdOf, markTwin } from './fileIdentity';
import { updateCopiesFromThisFile } from '../ops/ops';
import { nodeDriver, setSyncForTests } from './nodeDriver';
import { COPY_DRAFT_MARKER, COPY_PATH_TOO_LONG, copyBackup, copyBeside, draftBeside, versionCopyPaths } from './openBackup';
import { createProject, openProject, type Project } from './project';
import { importProjectJson, projectJsonBytes, readProjectJson } from './projectJson';
import { rememberTwin } from './settings';
import { makeTestFolder, type TestFolder } from './testFolder';
import { freshFileId, nameVersion } from './versions';

// What reaches the disk is this file's subject, so the Node driver syncs every commit here, as it does outside the
// unit suite (src/core/storage/testNoSync.ts turns it off for the rest).
beforeAll(() => {
  setSyncForTests(true);
});
afterAll(() => {
  setSyncForTests(false);
});

// The project's identity for its department copies (D.6b's additions; docs/SBD_FORMAT.md, "The project's identity"): a
// copies entry names the file that may update the copy; every twin the app makes and every backup has an id of its own;
// a legacy entry is stamped only on listing and reservation; the one question's Yes; no export carries the id. Made-up
// names only: Harbor Lights, Robin Vale.

const at = () => new Date('2026-12-12T10:00:00.000Z');
const WARDROBE: CopyChoice = { departments: ['wardrobe'], leaveOutContacts: false, leaveOutText: false };
const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

let folder: TestFolder;
let project: Project;
let own: string;

async function entries(file: ProjectFile): Promise<Record<string, unknown>[]> {
  const read = await copiesOf(file);
  return read.kind === 'list' ? [...read.copies] : [];
}

/** Every entry of the project's row without `file_id`, as a project from before the additions holds them. */
async function asLegacy(file: ProjectFile): Promise<void> {
  const list = await entries(file);
  const value = JSON.stringify({ format: 1, copies: list.map((entry) => Object.fromEntries(Object.entries(entry).filter(([field]) => field !== 'file_id'))) });
  await file.tx([{ sql: 'UPDATE meta SET value = ? WHERE key = ?', params: [value, COPIES_META_KEY] }]);
}

const copyNow = (name: string) => writeDepartmentCopy(nodeDriver, folder.path(name), project.file, { choice: WARDROBE, madeBy: null, author: 'Robin Vale', now: at });

beforeEach(async () => {
  setLocale('en');
  folder = makeTestFolder();
  project = await createProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
  await apply(project.file, [
    { kind: 'create', record: { id: 'sc1', type: 'scene', parentId: project.projectId, sortKey: 'a', props: { number: '1', name: 'DECK' } } },
    { kind: 'create', record: { id: 'coat', type: 'gear_item', parentId: project.projectId, sortKey: 'b', props: { name: 'Pea coat', department: 'wardrobe', quantity: 2 } } },
  ]);
  own = String(await fileIdOf(project.file));
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await project.close().catch(() => undefined);
  folder.remove();
});

describe('every twin the app makes', () => {
  it('a new entry names the project’s own file', async () => {
    expect(own).toMatch(V4);
    const { meta } = await copyNow('W.sbd');
    expect((await entries(project.file)).find((e) => e.copy_id === meta.copy_id)?.file_id).toBe(own);
    expect(await copiesNameAnotherFile(project.file)).toBe(false);
  });

  it('Open backup and Open a copy: a fresh id and null in each entry lacking one, written in a hidden draft before the copy is named', async () => {
    await copyNow('W.sbd');
    await asLegacy(project.file);
    const { meta } = await copyNow('A.sbd');
    // The listing stamped the legacy entry with the project's id: taken off again, so one is legacy and one names the project.
    await project.file.tx([{ sql: "UPDATE meta SET value = json_remove(value, '$.copies[0].file_id') WHERE key = ?", params: [COPIES_META_KEY] }]);
    for (const made of [await copyBeside(project.file.path, 'copy', nodeDriver), await copyBackup(project.file.path, nodeDriver)]) {
      const twin = await openProject(made, { driver: nodeDriver, backups: false });
      try {
        const id = await fileIdOf(twin.file);
        expect(id).toMatch(V4);
        expect(id).not.toBe(own);
        const list = await entries(twin.file);
        expect(list.map((e) => e.file_id)).toEqual([null, own]);
        expect(list[1]?.copy_id).toBe(meta.copy_id);
        expect(await copiesNameAnotherFile(twin.file)).toBe(true);
      } finally {
        await twin.close();
      }
    }
    // No draft is left beside the copies.
    expect(readdirSync(folder.dir).filter((name) => name.startsWith('.') && name.endsWith('.sbd'))).toEqual([]);
  });

  it('Open version: the fresh id and the nulls before the restore, so its trust steps never stamp the twin', async () => {
    await copyNow('W.sbd');
    await asLegacy(project.file);
    const [first] = await project.file.query('SELECT id FROM op_groups ORDER BY seq LIMIT 1');
    const draft = folder.path('.Harbor Lights (v1) 0a1b2c3d.sbd');
    await project.file.saveCopy(draft);
    const twin = await nodeDriver.open(draft);
    try {
      await freshFileId(twin);
      await restoreTo(twin, String(first?.id));
      expect(await fileIdOf(twin)).not.toBe(own);
      expect((await entries(twin)).map((e) => e.file_id)).toEqual([null]);
    } finally {
      await twin.close();
      await nodeDriver.dropCopy(draft);
    }
  });

  it('writes the twin without its copies row when the nulls wouldn’t fit its bound', async () => {
    // Two legacy entries and padding that leaves room for neither null.
    const entry = (id: string) => ({ copy_id: id, departments: ['wardrobe'], made_at: at().toISOString(), made_by: null, key: 'k', revoked_at: null, made: true });
    const base = JSON.stringify({ format: 1, copies: [entry('a1'), entry('a2')], pad: '' });
    const room = MAX_COPIES_LENGTH - REVOKE_ROOM * 2 - base.length - 10;
    const value = JSON.stringify({ format: 1, copies: [entry('a1'), entry('a2')], pad: 'x'.repeat(room) });
    await project.file.tx([{ sql: "INSERT INTO meta (id, key, value, created_at, updated_at) VALUES ('m-c', ?, ?, 't', 't')", params: [COPIES_META_KEY, value] }]);
    await markTwin(project.file, at());
    expect((await copiesOf(project.file)).kind).toBe('none');
    expect(await fileIdOf(project.file)).not.toBe(own);
  });

  it('a Full archive imported: a fresh id, null in every entry, trust kept as written but read as untrusted', async () => {
    const { meta } = await copyNow('W.sbd');
    await setCopyTrust(project.file, meta.copy_id, true);
    expect((await copyTrustOf(project.file, meta.copy_id)).trusted).toBe(true);
    const archive = await projectJsonBytes(project.file, at());
    const target = folder.path('Archived.sbd');
    await importProjectJson(nodeDriver, target, readProjectJson(new TextDecoder().decode(archive)), at());
    const back = await openProject(target, { driver: nodeDriver, backups: false });
    try {
      expect(await fileIdOf(back.file)).not.toBe(own);
      const list = await entries(back.file);
      expect(list.map((e) => [e.file_id, e.trusted])).toEqual([[null, true]]);
      expect((await copyTrustOf(back.file, meta.copy_id)).trusted).toBe(false);
    } finally {
      await back.close();
    }
  });
});

describe('a legacy entry is stamped only on listing and reservation', () => {
  it('never by Revoke, undo, redo or a restore; on listing; on an update’s reservation', async () => {
    const a = await copyNow('A.sbd');
    const b = await copyNow('B.sbd');
    await asLegacy(project.file);
    const ids = async () => (await entries(project.file)).map((e) => (Object.hasOwn(e, 'file_id') ? e.file_id : 'absent'));
    await revokeCopy(project.file, a.meta.copy_id, at());
    await setCopyTrust(project.file, b.meta.copy_id, true);
    await undo(project.file);
    await redo(project.file);
    const [first] = await project.file.query('SELECT id FROM op_groups ORDER BY seq LIMIT 1');
    await restoreTo(project.file, String(first?.id));
    expect(await ids()).toEqual(['absent', 'absent']);
    // An update's reservation stamps every legacy entry.
    await writeCopyUpdate(nodeDriver, folder.path('B update 1.sbd'), project.file, { copyId: b.meta.copy_id, madeBy: null, author: 'Robin Vale', now: at });
    expect(await ids()).toEqual([own, own]);
    // And listing does too.
    await asLegacy(project.file);
    await copyNow('C.sbd');
    expect(await ids()).toEqual([own, own, own]);
  });

  it('never in a file this computer remembers as a twin', async () => {
    await copyNow('A.sbd');
    await asLegacy(project.file);
    const kept = new Map<string, string>();
    const storage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) };
    rememberTwin(project.file.path, storage);
    vi.stubGlobal('localStorage', storage);
    await copyNow('B.sbd');
    const list = await entries(project.file);
    expect(Object.hasOwn(list[0] ?? {}, 'file_id')).toBe(false);
    expect(list[1]?.file_id).toBe(own);
  });

  it('never past the bound: the copy is listed and the legacy entries are left as they are', async () => {
    const legacy = (id: string) => ({ copy_id: id, departments: ['art'], made_at: at().toISOString(), made_by: null, key: 'k', revoked_at: '2026-12-01T00:00:00.000Z', made: true });
    const listed: CopyListed = { copy_id: 'new-copy', departments: ['wardrobe'], made_at: at().toISOString(), made_by: null, key: 'k2', revoked_at: null, made: false };
    const json = JSON.stringify({ ...listed, file_id: own });
    const base = JSON.stringify({ format: 1, copies: [legacy('l1'), legacy('l2')], pad: '' });
    // Plain listing fits with 20 characters to spare; each stamp would add 48.
    const room = MAX_COPIES_LENGTH - REVOKE_ROOM * 1 - (base.length + 1 + json.length) - 20;
    const value = JSON.stringify({ format: 1, copies: [legacy('l1'), legacy('l2')], pad: 'x'.repeat(room) });
    await project.file.tx([{ sql: "INSERT INTO meta (id, key, value, created_at, updated_at) VALUES ('m-c', ?, ?, 't', 't')", params: [COPIES_META_KEY, value] }]);
    await listCopy(project.file, listed, at());
    const list = await entries(project.file);
    expect(list.map((e) => (Object.hasOwn(e, 'file_id') ? e.file_id : 'absent'))).toEqual(['absent', 'absent', own]);
  });
});

describe('a backup, and the one question', () => {
  it('a backup opened directly asks the question, reads untrusted, and after Yes updates with trust off every copy', async () => {
    const { meta } = await copyNow('W.sbd');
    await setCopyTrust(project.file, meta.copy_id, true);
    await project.file.backup('scheduled', 'Harbor Lights 2026-12-12 10-00.sbd');
    const backup = await openProject(folder.path('Backups', 'Harbor Lights 2026-12-12 10-00.sbd'), { driver: nodeDriver, backups: false });
    try {
      expect(await fileIdOf(backup.file)).toMatch(V4);
      expect(await fileIdOf(backup.file)).not.toBe(own);
      expect(await copiesNameAnotherFile(backup.file)).toBe(true);
      expect((await copyTrustOf(backup.file, meta.copy_id)).trusted).toBe(false);
      await expect(writeCopyUpdate(nodeDriver, folder.path('U.sbd'), backup.file, { copyId: meta.copy_id, madeBy: null, author: 'Robin Vale', now: at })).rejects.toThrow(COPY_UPDATE_TWIN);
      expect(await updateCopiesFromThisFile(backup.file, at())).toBe(true);
      const list = await entries(backup.file);
      expect(list.map((e) => [e.file_id, Object.hasOwn(e, 'trusted')])).toEqual([[await fileIdOf(backup.file), false]]);
      expect(await copiesNameAnotherFile(backup.file)).toBe(false);
    } finally {
      await backup.close();
    }
    // The project's own id never changed.
    expect(await fileIdOf(project.file)).toBe(own);
  });

  it('Yes is bounded: when this file’s id in every entry wouldn’t fit, nothing is written', async () => {
    const entry = (id: string) => ({ copy_id: id, departments: ['wardrobe'], made_at: at().toISOString(), made_by: null, key: 'k', revoked_at: null, made: true, file_id: null });
    const base = JSON.stringify({ format: 1, copies: [entry('a1'), entry('a2')], pad: '' });
    const room = MAX_COPIES_LENGTH - REVOKE_ROOM * 2 - base.length - 10;
    const value = JSON.stringify({ format: 1, copies: [entry('a1'), entry('a2')], pad: 'x'.repeat(room) });
    await project.file.tx([{ sql: "INSERT INTO meta (id, key, value, created_at, updated_at) VALUES ('m-c', ?, ?, 't', 't')", params: [COPIES_META_KEY, value] }]);
    expect(await updateCopiesFromThisFile(project.file, at())).toBe(false);
    const [row] = await project.file.query('SELECT value FROM meta WHERE key = ?', [COPIES_META_KEY]);
    expect(row?.value).toBe(value);
  });

  it('Open a copy: two files can’t write one update number, the copy is refused and the project goes on', async () => {
    const { meta } = await copyNow('W.sbd');
    const twinPath = await copyBeside(project.file.path, 'copy', nodeDriver);
    const twin = await openProject(twinPath, { driver: nodeDriver, backups: false });
    try {
      await expect(writeCopyUpdate(nodeDriver, folder.path('Twin U.sbd'), twin.file, { copyId: meta.copy_id, madeBy: null, author: 'Robin Vale', now: at })).rejects.toThrow(COPY_UPDATE_TWIN);
      // Nothing reserved in the twin.
      expect((await entries(twin.file))[0]?.updates).toBeUndefined();
    } finally {
      await twin.close();
    }
    const done = await writeCopyUpdate(nodeDriver, folder.path('U 1.sbd'), project.file, { copyId: meta.copy_id, madeBy: null, author: 'Robin Vale', now: at });
    expect(done.meta.update).toBe(1);
  });
});

describe('no export carries the id, and the assistant never reads it', () => {
  it('Project data and Full archive hold neither the meta row nor the project’s id', async () => {
    await copyNow('W.sbd');
    for (const contents of ['project_data', 'full_archive'] as const) {
      const bytes = Buffer.from(await projectJsonBytes(project.file, at(), undefined, undefined, contents));
      expect(bytes.includes(Buffer.from(own, 'utf8')), contents).toBe(false);
      const data = readProjectJson(bytes.toString('utf8'));
      const meta = data.tables.meta;
      const key = meta?.columns.indexOf('key') ?? -1;
      expect(meta?.rows.some((row) => row[key] === 'file_id'), contents).toBe(false);
    }
  });

  it('the assistant’s table gives no `file_id` and no `copy_update`, and the MCP server reads meta only for its schema', () => {
    expect(JSON.stringify(ASSISTANT_PROPS)).not.toContain('"file_id"');
    expect(Object.hasOwn(ASSISTANT_PROPS.suggestion.given, 'copy_update')).toBe(false);
    const mcp = join(process.cwd(), 'mcp', 'src');
    for (const name of readdirSync(mcp).filter((n) => n.endsWith('.ts') && !n.endsWith('.test.ts'))) {
      const text = readFileSync(join(mcp, name), 'utf8').replaceAll('change_file_id', '');
      expect(text.includes('file_id'), name).toBe(false);
    }
  });
});

describe('a copy’s suggestion and the update it came from (`copy_update`)', () => {
  const suggestion = (props: Record<string, unknown>): Record<string, SbdRecord> => ({
    s: { id: 's', type: 'suggestion', parentId: 'p', sortKey: 'a', props: props as SbdRecord['props'], trashedAt: null, trashedBy: null, createdAt: '', updatedAt: '' },
  });

  it('reads 0 without it, the number with one, and -1 for anything else', () => {
    expect(restoreApplyUpdate(suggestion({}), 's')).toBe(0);
    expect(restoreApplyUpdate(suggestion({ copy_update: 3 }), 's')).toBe(3);
    expect(restoreApplyUpdate(suggestion({ copy_update: '3' }), 's')).toBe(-1);
    expect(restoreApplyUpdate(suggestion({ copy_update: 0 }), 's')).toBe(-1);
  });

  it('fails closed: a number the project doesn’t list, or one out of shape, holds nothing', async () => {
    const { meta } = await copyNow('W.sbd');
    expect((await readHeld(project.file, meta.copy_id, 0)).since.unknown).toBe(false);
    expect((await readHeld(project.file, meta.copy_id, 7)).since.unknown).toBe(true);
    expect((await readHeld(project.file, meta.copy_id, -1)).since.unknown).toBe(true);
    // Listed once the project writes update 1: judged from its own time.
    await writeCopyUpdate(nodeDriver, folder.path('U 1.sbd'), project.file, { copyId: meta.copy_id, madeBy: null, author: 'Robin Vale', now: at });
    expect((await readHeld(project.file, meta.copy_id, 1)).since.unknown).toBe(false);
  });
});

describe('break-it review (H1, trust after Yes)', () => {
  it('H1: a backup whose entries lacked `file_id` names another file: the question is asked, it reads untrusted, and an update is refused', async () => {
    const { meta } = await copyNow('W.sbd');
    await setCopyTrust(project.file, meta.copy_id, true);
    await asLegacy(project.file);
    await project.file.backup('scheduled', 'Harbor Lights 2026-12-12 11-00.sbd');
    const backup = await openProject(folder.path('Backups', 'Harbor Lights 2026-12-12 11-00.sbd'), { driver: nodeDriver, backups: false });
    try {
      expect((await entries(backup.file)).map((e) => e.file_id)).toEqual([null]);
      expect(await copiesNameAnotherFile(backup.file)).toBe(true);
      expect((await copyTrustOf(backup.file, meta.copy_id)).trusted).toBe(false);
      await expect(writeCopyUpdate(nodeDriver, folder.path('U.sbd'), backup.file, { copyId: meta.copy_id, madeBy: null, author: 'Robin Vale', now: at })).rejects.toThrow(COPY_UPDATE_TWIN);
    } finally {
      await backup.close();
    }
  });

  it('H1: the project stamps its own legacy entries at open, when they fit', async () => {
    await copyNow('W.sbd');
    await asLegacy(project.file);
    await project.close();
    project = await openProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
    expect((await entries(project.file)).map((e) => e.file_id)).toEqual([own]);
  });

  it('after Yes, no step from before it makes a copy read as trusted: ⌘Z, ⌘⇧Z and Restore', async () => {
    const a = await copyNow('A.sbd');
    const b = await copyNow('B.sbd');
    await setCopyTrust(project.file, a.meta.copy_id, true);
    await setCopyTrust(project.file, b.meta.copy_id, true);
    await setCopyTrust(project.file, b.meta.copy_id, false);
    // An earlier "Trusted" step undone, so ⌘⇧Z would bring it back.
    await setCopyTrust(project.file, b.meta.copy_id, true);
    await undo(project.file);
    const [beforeYes] = await project.file.query('SELECT id FROM op_groups ORDER BY seq DESC LIMIT 1');
    // An edit after the point, so a restore to it has something to do.
    await apply(project.file, [{ kind: 'update', id: 'sc1', set: { name: 'PIER' } }]);
    // A twin: the list names another file, then Yes.
    await markTwin(project.file, at());
    expect(await updateCopiesFromThisFile(project.file, at())).toBe(true);
    const [adopted] = await project.file.query("SELECT kind, stack_below, undo_top, redo_top FROM op_groups ORDER BY seq DESC LIMIT 1");
    expect(adopted).toEqual({ kind: 'file_adopted', stack_below: null, undo_top: null, redo_top: null });
    const trustedNow = async () => [(await copyTrustOf(project.file, a.meta.copy_id)).trusted, (await copyTrustOf(project.file, b.meta.copy_id)).trusted];
    expect(await trustedNow()).toEqual([false, false]);
    expect(await undo(project.file)).toBeNull();
    expect(await redo(project.file)).toBeNull();
    expect(await trustedNow()).toEqual([false, false]);
    // Yes is a stack reset, not a starting point (round 2, M1): Restore to before it works, and only ever takes trust away.
    expect(await restoreTo(project.file, String(beforeYes?.id))).not.toBeNull();
    expect(await trustedNow()).toEqual([false, false]);
    expect(await undo(project.file)).not.toBeNull();
    expect(await trustedNow()).toEqual([false, false]);
  });

  it('round 2, M1: a named version from before Yes opens in its own twin, restores, keeps its new id and reads untrusted', async () => {
    const { meta } = await copyNow('W.sbd');
    await setCopyTrust(project.file, meta.copy_id, true);
    const [beforeYes] = await project.file.query('SELECT id FROM op_groups ORDER BY seq DESC LIMIT 1');
    await nameVersion(project.file, { name: 'Before Yes', opGroupId: String(beforeYes?.id) });
    await apply(project.file, [{ kind: 'update', id: 'sc1', set: { name: 'PIER' } }]);
    await markTwin(project.file, at());
    expect(await updateCopiesFromThisFile(project.file, at())).toBe(true);
    const adoptedId = String(await fileIdOf(project.file));
    // Open version, as openVersionCopy does: a draft, its own id and nulls, then the restore to the version's step.
    const draft = folder.path('.Harbor Lights (Before Yes) 0a1b2c3d.sbd');
    await project.file.saveCopy(draft);
    const twin = await nodeDriver.open(draft);
    try {
      await freshFileId(twin);
      const twinId = await fileIdOf(twin);
      expect(twinId).not.toBe(adoptedId);
      expect(await restoreTo(twin, String(beforeYes?.id))).not.toBeNull();
      expect(await fileIdOf(twin)).toBe(twinId);
      expect((await copyTrustOf(twin, meta.copy_id)).trusted).toBe(false);
    } finally {
      await twin.close();
      await nodeDriver.dropCopy(draft);
    }
  });
});

describe('break-it review (lows)', () => {
  it('a twin leaves a copies row it can’t read as it is', async () => {
    await project.file.tx([{ sql: "INSERT INTO meta (id, key, value, created_at, updated_at) VALUES ('m-c', ?, 'not json', 't', 't')", params: [COPIES_META_KEY] }]);
    await markTwin(project.file, at());
    const [row] = await project.file.query('SELECT value FROM meta WHERE key = ?', [COPIES_META_KEY]);
    expect(row?.value).toBe('not json');
  });

  it('Update copy… is decided per row: an entry that names this file stays updatable in a twin', async () => {
    const a = await copyNow('A.sbd');
    const b = await copyNow('B.sbd');
    // One entry names this file; the other another file.
    await project.file.tx([{ sql: "UPDATE meta SET value = json_set(value, '$.copies[0].file_id', json('null')) WHERE key = ?", params: [COPIES_META_KEY] }]);
    expect(await copiesNamingAnotherFile(project.file)).toEqual(new Set([a.meta.copy_id]));
    await expect(writeCopyUpdate(nodeDriver, folder.path('A U.sbd'), project.file, { copyId: a.meta.copy_id, madeBy: null, author: 'Robin Vale', now: at })).rejects.toThrow(COPY_UPDATE_TWIN);
    await expect(writeCopyUpdate(nodeDriver, folder.path('B U.sbd'), project.file, { copyId: b.meta.copy_id, madeBy: null, author: 'Robin Vale', now: at })).resolves.toMatchObject({ meta: { update: 1 } });
  });

  it('Open backup of a SQLite file that isn’t a project is refused in the app’s words, and leaves no draft', async () => {
    mkdirSync(folder.path('Backups'), { recursive: true });
    const other = folder.path('Backups', 'Harbor Lights 2026-12-12 12-00.sbd');
    const made = await nodeDriver.create(other);
    await made.tx([{ sql: 'CREATE TABLE notes (id TEXT)', params: [] }]);
    await made.close();
    await expect(copyBackup(other, nodeDriver, folder.dir)).rejects.toThrow("This file isn't a Storiiboard project.");
    expect(readdirSync(folder.dir).filter((name) => name.startsWith('.') && name.endsWith('.sbd'))).toEqual([]);
  });

  it('Open a copy refuses a path too long for Windows, in words, writing nothing', async () => {
    const long = `C:/Users/robin/${'Harbor Lights '.repeat(17)}/Harbor Lights.sbd`;
    await expect(copyBeside(long, 'copy', nodeDriver)).rejects.toThrow(COPY_PATH_TOO_LONG);
  });
});

describe('break-it round 2 (L1, L4, L5)', () => {
  it('L1: a version’s draft never carries the marker Open backup’s and Open a copy’s drafts begin with', () => {
    for (const name of ['copy', 'from backup', '~sbd-draft-0a1b2c3d']) {
      const { draft } = versionCopyPaths('C:/Users/robin/Films/Harbor Lights.sbd', name, '0a1b2c3d');
      expect(draft.split('/').at(-1)?.startsWith(COPY_DRAFT_MARKER), name).toBe(false);
    }
    expect(draftBeside('C:/Users/robin/Films/Harbor Lights (copy).sbd')).toMatch(/\/\.~sbd-draft-[0-9a-f]{8} Harbor Lights \(copy\)\.sbd$/);
  });

  it('L4: opening again leaves the row’s bytes as they are when every entry names a file', async () => {
    await copyNow('W.sbd');
    // The row as another writer may have spaced it: a write that changed nothing would still rewrite it compactly.
    const spaced = JSON.stringify(JSON.parse(String((await project.file.query('SELECT value FROM meta WHERE key = ?', [COPIES_META_KEY]))[0]?.value)), null, 2);
    await project.file.tx([{ sql: 'UPDATE meta SET value = ? WHERE key = ?', params: [spaced, COPIES_META_KEY] }]);
    await project.close();
    project = await openProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
    const [row] = await project.file.query('SELECT value FROM meta WHERE key = ?', [COPIES_META_KEY]);
    expect(row?.value).toBe(spaced);
  });

  it('L5: a stored id of any length is kept whole and used whole; an empty one gets a fresh id', async () => {
    await copyNow('W.sbd');
    await asLegacy(project.file);
    const long = `kept-${'x'.repeat(200)}`;
    await project.file.tx([{ sql: "UPDATE meta SET value = ? WHERE key = 'file_id'", params: [long] }]);
    await project.close();
    project = await openProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
    expect(await fileIdOf(project.file)).toBe(long);
    expect((await entries(project.file)).map((e) => e.file_id)).toEqual([long]);
    // A non-text value can't be stored: meta is STRICT, so `value` is always text. An empty one is the case left.
    for (const value of ['']) {
      await project.file.tx([{ sql: "UPDATE meta SET value = ? WHERE key = 'file_id'", params: [value] }]);
      await project.close();
      project = await openProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
      expect(await fileIdOf(project.file), `empty: ${JSON.stringify(value)}`).toMatch(V4);
    }
  });
});
