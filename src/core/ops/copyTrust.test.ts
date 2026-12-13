import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createProjectStore } from '../../app/projectStore';
import { loadSteps, readItemLog, undoRedoLines } from '../../features/history/steps';
import { frameRows, lineText } from '../../features/history/summary';
import { setLocale } from '../i18n';
import { COPIES_META_KEY } from '../model/copyKeys';
import { COPY_TRUSTED, readsTrusted, trustLeft, trustRecordId } from '../model/copyTrust';
import type { SbdRecord } from '../model/record';
import { copyStillTrusted, isCopyTrustGuardFailure } from '../storage/copiesSql';
import { canTrustHere, copyTrustOf, trustedCopies } from '../storage/copyTrust';
import { COPY_META_KEY, copiesOf } from '../storage/departmentCopy';
import type { Statement } from '../storage/driver';
import { nodeDriver } from '../storage/nodeDriver';
import { fileIdOf } from '../storage/fileIdentity';
import { createProject, openProject, type Project } from '../storage/project';
import { makeTestFolder, type TestFolder } from '../storage/testFolder';
import { apply, bringBack, emptyTrash, getRecord, loadRecords, log, redo, restoreTo, setCopyTrust, undo, updateCopiesFromThisFile } from './ops';

// A trusted copy (D.5b; docs/SBD_FORMAT.md, "A trusted copy"): Trust this copy… and Stop trusting are one op group whose
// one op names no record (`copy-trust:<copy id>`, before and after null) and writes the copy's entry in the project's
// `copies` row in the same transaction; undo, redo, Restore and Bring back keep the two in step, and only ever take trust
// away by themselves. The reader holds every condition at once and fails closed. Made-up names: Harbor Lights, Robin Vale.

const KEY = Buffer.from(Array.from({ length: 32 }, (_, i) => (i * 5 + 1) % 256)).toString('base64url');
const WARDROBE = '6f1c0d2e-8a4b-4c3d-9e2f-1a0b9c8d7e6f';
const ART = '7a2d1e3f-9b5c-4d4e-8f30-2b1cad9e8f70';

let folder: TestFolder;
let project: Project;

const entry = (copyId: string, departments: string[], more: Record<string, unknown> = {}) => ({
  copy_id: copyId,
  departments,
  made_at: '2026-12-09T08:00:00.000Z',
  made_by: null,
  key: KEY,
  revoked_at: null,
  made: true,
  leave_out_contacts: true,
  leave_out_text: false,
  ...more,
});

async function setCopies(...entries: object[]): Promise<void> {
  await project.file.tx([
    {
      sql: `INSERT INTO meta (id, key, value, created_at, updated_at) VALUES ('m-copies', ?, ?, 't', 't')
        ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      params: [COPIES_META_KEY, JSON.stringify({ format: 1, copies: entries })],
    },
  ]);
}

const entryOf = async (copyId: string): Promise<Record<string, unknown> | undefined> => {
  const read = await copiesOf(project.file);
  return read.kind === 'list' ? read.copies.find((e) => e.copy_id === copyId) : undefined;
};
const entrySays = async (copyId = WARDROBE): Promise<boolean> => (await entryOf(copyId))?.trusted === true;
const trusted = async (copyId = WARDROBE): Promise<boolean> => (await copyTrustOf(project.file, copyId)).trusted;
const recordsNow = async (): Promise<string> => JSON.stringify((await loadRecords(project.file)).map((r) => ({ ...r, updatedAt: '' })));
const opCount = async (): Promise<number> => Number((await project.file.query('SELECT count(*) AS n FROM ops'))[0]?.n);

async function open(path: string): Promise<void> {
  project = await createProject(path, { driver: nodeDriver, backups: false });
  await apply(project.file, [{ kind: 'create', record: { id: 'sc4', type: 'scene', parentId: project.projectId, sortKey: 'V', props: { number: '4' } } }]);
  await setCopies(entry(WARDROBE, ['wardrobe']), entry(ART, ['art']));
}

beforeEach(async () => {
  setLocale('en');
  folder = makeTestFolder();
  await open(folder.path('Harbor Lights.sbd'));
});
afterEach(async () => {
  setLocale('en');
  await project.close();
  folder.remove();
});

/** An op group inserted as a raw row, as an older version or a hand-edited file could hold one. */
async function insertGroup(recordId: string, kind: string, before: string | null, after: string | null): Promise<void> {
  const [top] = await project.file.query(
    'SELECT undo_top, (SELECT max(seq) FROM op_groups) AS g, (SELECT coalesce(max(seq), 0) FROM ops) AS o FROM op_groups ORDER BY seq DESC LIMIT 1',
  );
  const id = crypto.randomUUID();
  const at = new Date(Date.now() + 1000).toISOString();
  await project.file.tx([
    {
      sql: `INSERT INTO op_groups (id, seq, kind, target_group_id, restore_to, stack_below, undo_top, redo_top, author, timestamp, created_at, updated_at)
        VALUES (?, ?, 'edit', NULL, NULL, ?, ?, NULL, 'local', ?, ?, ?)`,
      params: [id, Number(top?.g) + 1, top?.undo_top ?? null, id, at, at, at],
    },
    {
      sql: `INSERT INTO ops (id, seq, group_id, record_id, kind, before, after, author, timestamp, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'local', ?, ?, ?)`,
      params: [crypto.randomUUID(), Number(top?.o) + 1, id, recordId, kind, before, after, at, at, at],
    },
  ]);
}

describe('a trust step (D.5b)', () => {
  it('is one group with one op naming no record, and writes the entry in the same transaction', async () => {
    const before = await recordsNow();
    const touched = await setCopyTrust(project.file, WARDROBE, true, { author: 'Robin Vale' });
    expect([...touched.keys()]).toEqual([trustRecordId(WARDROBE)]);
    const [newest] = (await log(project.file)).slice(-1);
    expect(newest?.kind).toBe('edit');
    const ops = await project.file.query('SELECT record_id, kind, before, after FROM ops WHERE group_id = ?', [newest?.id ?? '']);
    expect(ops).toEqual([{ record_id: `copy-trust:${WARDROBE}`, kind: 'copy_trusted', before: null, after: null }]);
    expect(await entrySays()).toBe(true);
    expect(await trusted()).toBe(true);
    // The other copy, and every record, as they were.
    expect(await entrySays(ART)).toBe(false);
    expect(await recordsNow()).toBe(before);
    expect(await getRecord(project.file, trustRecordId(WARDROBE))).toBeNull();
  });

  it('undo, redo, Restore to before and after, and Bring back of its undo each set or clear the entry with their own op', async () => {
    await setCopyTrust(project.file, WARDROBE, true);
    const trustGroup = (await log(project.file)).at(-1)?.id ?? '';
    await undo(project.file);
    expect([await entrySays(), await trusted()]).toEqual([false, false]);
    await redo(project.file);
    expect([await entrySays(), await trusted()]).toEqual([true, true]);
    // Restore to before the trust step takes trust away, with an op of its own.
    const first = (await log(project.file))[0]?.id ?? null;
    const ops = await opCount();
    expect(await restoreTo(project.file, first)).not.toBeNull();
    expect(await opCount()).toBe(ops + 1);
    expect([await entrySays(), await trusted()]).toEqual([false, false]);
    // Its undo gives it back; Restore to after it, while it is trusted, writes nothing.
    await undo(project.file);
    expect([await entrySays(), await trusted()]).toEqual([true, true]);
    expect(await restoreTo(project.file, trustGroup)).toBeNull();
    // Restore never grants it: to the trust step's point while it is untrusted writes nothing for it.
    await setCopyTrust(project.file, WARDROBE, false);
    expect(await restoreTo(project.file, trustGroup)).toBeNull();
    expect([await entrySays(), await trusted()]).toEqual([false, false]);

    // Bring back of Stop trusting's undo takes trust away again, with an op; of Trust's undo, writes nothing.
    await setCopyTrust(project.file, WARDROBE, true);
    await setCopyTrust(project.file, WARDROBE, false);
    await undo(project.file);
    expect(await trusted()).toBe(true);
    const stopUndo = (await log(project.file)).at(-1)?.id ?? '';
    const back = await bringBack(project.file, stopUndo);
    expect(back?.written).toBe(1);
    expect(back?.deleted).toBe(0);
    expect([await entrySays(), await trusted()]).toEqual([false, false]);
    await setCopyTrust(project.file, WARDROBE, true);
    await undo(project.file);
    const trustUndo = (await log(project.file)).at(-1)?.id ?? '';
    expect((await bringBack(project.file, trustUndo))?.written).toBe(0);
    expect([await entrySays(), await trusted()]).toEqual([false, false]);
  });

  it('leaves neither its op nor the entry when a statement after the entry’s write fails', async () => {
    const failing: Statement = { sql: "INSERT INTO meta (id, key, value, created_at, updated_at) VALUES ('x', NULL, '', '', '')", params: [] };
    // The store's own write path with one more statement: setCopyTrust's group, through apply's transaction, fails whole.
    const ops = await opCount();
    const file = project.file;
    const tx = file.tx.bind(file);
    file.tx = (statements) => tx([...statements, failing]);
    await expect(setCopyTrust(file, WARDROBE, true)).rejects.toThrow();
    file.tx = tx;
    expect(await opCount()).toBe(ops);
    expect(await entrySays()).toBe(false);
  });

  it('is refused whole when the entry isn’t there as the window saw it: gone, not made, revoked', async () => {
    const ops = await opCount();
    await expect(setCopyTrust(project.file, '9c4f3051-bd7e-4f60-a152-4d3ecfb0a192', true)).rejects.toThrow('NOT NULL constraint failed: meta.key');
    await setCopies(entry(WARDROBE, ['wardrobe'], { made: false }), entry(ART, ['art'], { revoked_at: '2026-12-10T08:00:00.000Z' }));
    await expect(setCopyTrust(project.file, WARDROBE, true)).rejects.toThrow('NOT NULL constraint failed: meta.key');
    await expect(setCopyTrust(project.file, ART, true)).rejects.toThrow('NOT NULL constraint failed: meta.key');
    expect(await opCount()).toBe(ops);
  });

  it('Restore writes nothing for a copy revoked since it was trusted: it reads untrusted already (review 2)', async () => {
    const start = (await log(project.file)).at(-1)?.id ?? null;
    await setCopyTrust(project.file, WARDROBE, true);
    await setCopies({ ...(await entryOf(WARDROBE)), revoked_at: '2026-12-10T08:00:00.000Z' }, entry(ART, ['art']));
    expect(await trusted()).toBe(false);
    const ops = await opCount();
    expect(await restoreTo(project.file, start)).toBeNull();
    expect(await opCount()).toBe(ops);
    // Not made either: nothing.
    await setCopies(entry(WARDROBE, ['wardrobe'], { made: false, trusted: true }), entry(ART, ['art']));
    expect(await restoreTo(project.file, start)).toBeNull();
    expect(await opCount()).toBe(ops);
  });

  it('sits between edits of the project record: Restore to before both puts the title back and trust off', async () => {
    const start = (await log(project.file)).at(-1)?.id ?? null;
    const title = (await getRecord(project.file, project.projectId))?.props.title;
    await setCopyTrust(project.file, WARDROBE, true);
    await apply(project.file, [{ kind: 'update', id: project.projectId, set: { title: 'Harbor Lights at Night' } }]);
    expect(await trusted()).toBe(true);
    await restoreTo(project.file, start);
    expect((await getRecord(project.file, project.projectId))?.props.title).toBe(title);
    expect([await entrySays(), await trusted()]).toEqual([false, false]);
  });
});

describe('a trust op as an older version leaves it (the probe, kept)', () => {
  it('runs through undo, redo, Restore, Empty Trash, Bring back and History without throwing or changing a record', async () => {
    await insertGroup(trustRecordId(crypto.randomUUID()), COPY_TRUSTED, null, null);
    const was = await recordsNow();
    await undo(project.file);
    await redo(project.file);
    await undo(project.file);
    const undid = (await log(project.file)).at(-1)?.id ?? '';
    await bringBack(project.file, undid);
    await restoreTo(project.file, (await log(project.file))[0]?.id ?? null);
    await emptyTrash(project.file);
    expect(await recordsNow()).toBe(was);
    await loadSteps(project.file, 100);
    await undoRedoLines(project.file);
    expect(await recordsNow()).toBe(was);
  });
});

describe('a record whose id looks like a trust op’s (D.5b review)', () => {
  it('is written, undone, redone, restored and brought back as any record: only the two kinds make a trust op', async () => {
    const odd = trustRecordId(WARDROBE);
    const start = (await log(project.file)).at(-1)?.id ?? null;
    await apply(project.file, [{ kind: 'create', record: { id: odd, type: 'note', parentId: 'sc4', sortKey: 'b', props: { text: 'Bring a coat' } } }]);
    expect((await getRecord(project.file, odd))?.props.text).toBe('Bring a coat');
    await apply(project.file, [{ kind: 'update', id: odd, set: { text: 'Bring two coats' } }]);
    await undo(project.file);
    expect((await getRecord(project.file, odd))?.props.text).toBe('Bring a coat');
    await redo(project.file);
    expect((await getRecord(project.file, odd))?.props.text).toBe('Bring two coats');
    const touched = await restoreTo(project.file, start);
    expect([...(touched?.keys() ?? [])]).toEqual([odd]);
    expect(await getRecord(project.file, odd)).toBeNull();
    await undo(project.file);
    expect((await getRecord(project.file, odd))?.props.text).toBe('Bring two coats');
    // Bring back the restore's undo: the restore's write comes back, taking the record away again.
    const back = await bringBack(project.file, (await log(project.file)).at(-1)?.id ?? '');
    expect(back?.written).toBe(1);
    expect(back?.deleted).toBe(0);
    expect(await getRecord(project.file, odd)).toBeNull();
    // None of it reads as the copy's trust, and History words it as a note.
    expect(await trusted()).toBe(false);
    expect((await loadSteps(project.file, 100)).steps.some((step) => lineText(step.line).includes('trust'))).toBe(false);
  });
});

describe('reading trust fails closed', () => {
  it('needs the entry, the newest op, a live entry, the project itself: each alone reads as untrusted', async () => {
    await setCopyTrust(project.file, WARDROBE, true);
    expect(await trusted()).toBe(true);
    // The entry trusted, but the newest op untrusted (an older version undid the step without touching the row).
    await insertGroup(trustRecordId(WARDROBE), 'copy_untrusted', null, null);
    expect(await entrySays()).toBe(true);
    expect(await trusted()).toBe(false);
    // Trusted again, then revoked: untrusted at once.
    await setCopyTrust(project.file, WARDROBE, true);
    expect(await trusted()).toBe(true);
    const listed = await entryOf(WARDROBE);
    await setCopies({ ...listed, revoked_at: '2026-12-10T08:00:00.000Z' });
    expect(await trusted()).toBe(false);
    expect(await trustedCopies(project.file)).toEqual(new Set());
    // A file with a `copy` entry is a copy, never the project.
    await setCopies({ ...listed });
    expect(await trusted()).toBe(true);
    await project.file.tx([{ sql: "INSERT INTO meta (id, key, value, created_at, updated_at) VALUES ('m-copy', ?, '{}', 't', 't')", params: [COPY_META_KEY] }]);
    // An entry that doesn't read as one still marks the file as more than a project: unreadable, so it is checked as JSON.
    await project.file.tx([
      {
        sql: 'UPDATE meta SET value = ? WHERE key = ?',
        params: [
          JSON.stringify({ format: 1, kind: 'partial', departments: ['wardrobe'], made_by: null, made_at: '2026-12-09T08:00:00.000Z', copy_id: WARDROBE, project_id: project.projectId, made_from_step: null, leave_out_contacts: true, leave_out_text: false }),
          COPY_META_KEY,
        ],
      },
    ]);
    expect(await canTrustHere(project.file)).toBe(false);
    expect(await trusted()).toBe(false);
  });

  it('reads a twin of the project (a backup, with a file id of its own) as untrusted until the question is answered', async () => {
    await setCopyTrust(project.file, WARDROBE, true);
    // The project's entries name the project's own file (D.6b's additions).
    const projectFile = await fileIdOf(project.file);
    await setCopies(entry(WARDROBE, ['wardrobe'], { trusted: true, file_id: projectFile }), entry(ART, ['art'], { file_id: projectFile }));
    expect(await trusted()).toBe(true);
    await project.file.backup('scheduled', 'Harbor Lights 2026-12-09 10-00.sbd');
    await project.close();
    // The backup opened directly, as a person might from its folder: its own file id names another file.
    project = await openProject(folder.path('Backups', 'Harbor Lights 2026-12-09 10-00.sbd'), { driver: nodeDriver, backups: false });
    expect(await fileIdOf(project.file)).not.toBe(projectFile);
    expect(await entrySays()).toBe(true);
    expect(await canTrustHere(project.file)).toBe(false);
    expect(await trusted()).toBe(false);
    expect(await trustedCopies(project.file)).toEqual(new Set());
    // Yes to the one question: this file's id in every entry, and trust off every copy.
    expect(await updateCopiesFromThisFile(project.file)).toBe(true);
    expect(await entrySays()).toBe(false);
    expect(await canTrustHere(project.file)).toBe(true);
    expect(await trusted()).toBe(false);
  });

  it('the pure rule: every condition at once', () => {
    const live = { trusted: true, made: true, revoked_at: null };
    const newest = { kind: COPY_TRUSTED, groupKind: 'edit' };
    expect(readsTrusted({ entry: live, newest, twin: false, isCopy: false })).toBe(true);
    expect(readsTrusted({ entry: { ...live, trusted: 'true' }, newest, twin: false, isCopy: false })).toBe(false);
    expect(readsTrusted({ entry: { ...live, made: false }, newest, twin: false, isCopy: false })).toBe(false);
    expect(readsTrusted({ entry: live, newest: null, twin: false, isCopy: false })).toBe(false);
    expect(readsTrusted({ entry: live, newest: { kind: COPY_TRUSTED, groupKind: 'undo' }, twin: false, isCopy: false })).toBe(false);
    expect(readsTrusted({ entry: live, newest, twin: true, isCopy: false })).toBe(false);
    expect(readsTrusted({ entry: live, newest, twin: false, isCopy: true })).toBe(false);
    expect(readsTrusted({ entry: undefined, newest, twin: false, isCopy: false })).toBe(false);
    expect(trustLeft('copy_untrusted', 'undo')).toBe(true);
    expect(trustLeft('update', 'edit')).toBe(false);
  });
});

describe('a bring-in’s trust guard', () => {
  it('refuses the write while the copy no longer reads as trusted as read, and passes while it does', async () => {
    await setCopyTrust(project.file, WARDROBE, true);
    const read = await copyTrustOf(project.file, WARDROBE);
    expect(read.trusted).toBe(true);
    const write = (opId: string) => apply(project.file, [{ kind: 'update', id: 'sc4', set: { name: 'DOCK' } }], { alsoWrite: [copyStillTrusted(WARDROBE, opId)] });
    await write(read.opId ?? '');
    // Stopped and trusted again: a different newest op, so the write as read before is refused, whole.
    await setCopyTrust(project.file, WARDROBE, false);
    await setCopyTrust(project.file, WARDROBE, true);
    const error = await write(read.opId ?? '').catch((e: unknown) => e);
    expect(error instanceof Error && isCopyTrustGuardFailure(error.message)).toBe(true);
    await setCopyTrust(project.file, WARDROBE, false);
    const fresh = await copyTrustOf(project.file, WARDROBE);
    await expect(write(fresh.opId ?? '')).rejects.toThrow('NOT NULL constraint failed: meta.value');
  });
});

describe('History and the store', () => {
  it('words the step in History, the project’s own history, Notifications’ steps and the top bar, in English and Spanish', async () => {
    await setCopyTrust(project.file, WARDROBE, true);
    const lines = async () => (await loadSteps(project.file, 100)).steps.map((s) => lineText(s.line));
    expect((await lines())[0]).toBe('Trusted the Wardrobe copy');
    const steps = (await loadSteps(project.file, 100)).steps;
    expect(steps[0]?.recordIds).toEqual([trustRecordId(WARDROBE)]);
    const top = await undoRedoLines(project.file);
    expect(top.undo && lineText(top.undo)).toBe('Trusted the Wardrobe copy');
    await setCopyTrust(project.file, WARDROBE, false);
    expect((await lines())[0]).toBe('Stopped trusting the Wardrobe copy');
    await undo(project.file);
    expect((await lines())[0]).toBe('Undid: Stopped trusting the Wardrobe copy');
    const projectRecord = (await getRecord(project.file, project.projectId)) as SbdRecord;
    const own = frameRows((await readItemLog(project.file, projectRecord)).ops, project.projectId).map((row) => row.change);
    expect(own.slice(0, 3)).toEqual(['Undid: Stopped trusting a department’s copy', 'Stopped trusting a department’s copy', 'Trusted a department’s copy']);
    setLocale('es');
    expect((await lines())[1]).toBe('Se dejó de confiar en la copia de Vestuario');
    expect((await lines())[2]).toBe('Se confió en la copia de Vestuario');
  });

  it('Empty Trash with trust ops in the log leaves them and the entry as they are', async () => {
    await apply(project.file, [{ kind: 'trash', id: 'sc4' }]);
    await setCopyTrust(project.file, WARDROBE, true);
    const done = await emptyTrash(project.file);
    expect(done?.removed).toBe(1);
    expect(await trusted()).toBe(true);
    const rows = await project.file.query('SELECT kind, before, after FROM ops WHERE record_id = ?', [trustRecordId(WARDROBE)]);
    expect(rows).toEqual([{ kind: 'copy_trusted', before: null, after: null }]);
  });

  it('merging a trust group, its undo and redo leaves every record in memory as it was', async () => {
    const store = createProjectStore();
    await store.getState().open(project);
    const before = store.getState().records;
    expect(await store.getState().setCopyTrust(WARDROBE, true)).toBe(true);
    expect(store.getState().records).toEqual(before);
    expect(store.getState().records[project.projectId]).toBe(before[project.projectId]);
    expect(Object.keys(store.getState().records).some((id) => id.startsWith('copy-trust:'))).toBe(false);
    expect(store.getState().canUndo).toBe(true);
    await store.getState().undo();
    await store.getState().redo();
    expect(store.getState().records).toEqual(before);
    expect(await trusted()).toBe(true);
    // Refused (the copy isn't listed): nothing written, no error said, and the window is told.
    expect(await store.getState().setCopyTrust('9c4f3051-bd7e-4f60-a152-4d3ecfb0a192', true)).toBe(false);
    expect(store.getState().error).toBeNull();
    expect(store.getState().saveFailed).toBeNull();
    await store.getState().close();
    project = await createProject(folder.path('Second.sbd'), { driver: nodeDriver, backups: false });
  });
});
