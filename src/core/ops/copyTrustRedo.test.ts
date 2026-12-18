import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createProjectStore } from '../../app/projectStore';
import { noticeStore } from '../../app/notice';
import { broughtBackNotice, loadSteps, undoRedoLines } from '../../features/history/steps';
import { appliedByCopy, copyStates, trustEnded, trustEndedNotice } from '../../features/history/trustEnded';
import { lineText } from '../../features/history/summary';
import { setLocale } from '../i18n';
import { COPIES_META_KEY } from '../model/copyKeys';
import type { Props, SbdRecord } from '../model/record';
import type { ProjectFile, SqlValue } from '../storage/driver';
import { nodeDriver } from '../storage/nodeDriver';
import { createProject, openProject, type Project } from '../storage/project';
import { listedCopies, revokeCopy } from '../storage/departmentCopy';
import { writeSignedChangeFile, type SignedBody } from '../storage/signedChangeFile';
import { makeTestFolder, type TestFolder } from '../storage/testFolder';
import { bringInAnyChangeFile } from './copyBringIn';
import { apply, bringBack, log, opsOfGroups, redo, restoreTo, setCopyTrust, undo } from './ops';

// A redo or bring back of a trusted copy's bring-in (D.5b, Kevin Dec 13) applies it again whatever the copy's trust is
// now: the step, the Redo button's line and the notice say when the copy is revoked or no longer trusted. Words only,
// read and never stored. Real signed files, as copyTrustBringIn.test.ts writes them. Made-up names: Harbor Lights,
// Robin Vale.

const bytes = (text: string) => new TextEncoder().encode(text);
const KEY = Buffer.from(Array.from({ length: 32 }, (_, i) => (i * 7 + 1) % 256)).toString('base64url');
const CAMERA_COPY = '6f1c0d2e-8a4b-4c3d-9e2f-1a0b9c8d7e6f';
const at = '2026-12-09T08:00:00.000Z';
const group = (n: number) => `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`;

let folder: TestFolder;
let project: Project;
let projectId: string;
let madeAt = '';

const entry = (more: Props = {}) => ({ copy_id: CAMERA_COPY, departments: ['camera'], made_at: madeAt, made_by: null, key: KEY, revoked_at: null, made: true, ...more });

async function setCopies(value: string): Promise<void> {
  await project.file.tx([{ sql: 'UPDATE meta SET value = ? WHERE key = ?', params: [value, COPIES_META_KEY] }]);
}

/**
 * A signed file from the Camera copy: two renames of Camera's own gear, both clean. `more` gives a later file its own id,
 * and what it sends or marks undone.
 */
async function cameraFile(more: Partial<Pick<SignedBody, 'id' | 'changes' | 'undone'>> = {}): Promise<Uint8Array> {
  const rename = (id: string, name: string, was: string): SignedBody['changes'][number]['ops'][number] => ({
    kind: 'update',
    target: { id, type: 'gear_item', label: was, updated_at: at },
    data: { props: { name }, before: { name: was } },
  });
  const body: SignedBody = {
    id: '8d0f3c52-5a0e-4c47-9a7e-000000000001',
    projectId,
    projectName: 'Harbor Lights',
    copyId: CAMERA_COPY,
    createdAt: '2026-12-09T09:00:00.000Z',
    sender: { name: 'Robin Vale' },
    changes: [
      { group: group(1), at, author: 'Robin Vale', ops: [rename('cam', 'Alexa 35', 'Alexa Mini')] },
      { group: group(2), at, author: 'Robin Vale', ops: [rename('lens', 'Prime 35', 'Prime 50')] },
    ],
    ...more,
  };
  return bytes(await writeSignedChangeFile(body, KEY));
}

/** Trusts the Camera copy, brings its file in (applied) and undoes it: the bring-in's group id. */
async function broughtInAndUndone(): Promise<string> {
  await setCopyTrust(project.file, CAMERA_COPY, true);
  const done = await bringInAnyChangeFile(project.file, projectId, await cameraFile(), { author: 'Robin Vale' });
  expect(done).toMatchObject({ ok: true, broughtIn: { added: 2, applied: 2 } });
  const id = (await log(project.file)).at(-1)?.id ?? '';
  await undo(project.file);
  return id;
}

const newestUndo = async () => [...(await log(project.file))].reverse().find((g) => g.kind === 'undo')?.id ?? '';
const newestLine = async () => lineText((await loadSteps(project.file, 1)).steps[0]?.line ?? []);
const BROUGHT = 'Brought in 2 changes from the Camera copy: 2 applied';
const later = (ms: number) => new Date(Date.now() + ms);

beforeEach(async () => {
  setLocale('en');
  folder = makeTestFolder();
  project = await createProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
  projectId = project.projectId;
  const gear = (id: string, name: string, sortKey: string) => ({
    kind: 'create' as const,
    record: { id, type: 'gear_item' as SbdRecord['type'], parentId: projectId, sortKey, props: { name, department: 'camera', quantity: 1, source: 'owned' } },
  });
  await apply(project.file, [gear('cam', 'Alexa Mini', 'a'), gear('lens', 'Prime 50', 'b')]);
  madeAt = new Date(Date.parse((await log(project.file)).at(-1)?.timestamp ?? '')).toISOString();
  await project.file.tx([
    { sql: "INSERT INTO meta (id, key, value, created_at, updated_at) VALUES ('m-copies', ?, ?, 't', 't')", params: [COPIES_META_KEY, JSON.stringify({ format: 1, copies: [entry()] })] },
  ]);
});

afterEach(async () => {
  setLocale('en');
  await project.close().catch(() => undefined);
  folder.remove();
});

describe('a redo of a trusted copy’s bring-in (D.5b)', () => {
  it('says nothing new while the copy is still trusted', async () => {
    await broughtInAndUndone();
    expect(lineText((await undoRedoLines(project.file)).redo ?? [])).toBe(BROUGHT);
    await redo(project.file);
    expect(await newestLine()).toBe(`Redid: ${BROUGHT}`);
  });

  it('after Revoke: the Redo button says the copy is revoked, and the step says it was', async () => {
    await broughtInAndUndone();
    await revokeCopy(project.file, CAMERA_COPY, later(60_000));
    expect(lineText((await undoRedoLines(project.file)).redo ?? [])).toBe(`${BROUGHT} (this copy is revoked)`);
    await redo(project.file, { now: () => later(120_000) });
    expect(await newestLine()).toBe(`Redid: ${BROUGHT} (this copy was revoked)`);
    // The undo of that redo says nothing new.
    await undo(project.file, { now: () => later(180_000) });
    expect(await newestLine()).toBe(`Undid: ${BROUGHT}`);
  });

  it('keeps an old redo’s words when the copy is revoked later', async () => {
    await broughtInAndUndone();
    await redo(project.file);
    const redid = (await log(project.file)).at(-1)?.id;
    await revokeCopy(project.file, CAMERA_COPY, later(60_000));
    const steps = (await loadSteps(project.file, 10)).steps;
    expect(lineText(steps.find((s) => s.group.id === redid)?.line ?? [])).toBe(`Redid: ${BROUGHT}`);
  });

  it('after Stop trusting, ⌘⇧Z has nothing to redo: a trust step is an edit, which clears the redo stack', async () => {
    await broughtInAndUndone();
    await setCopyTrust(project.file, CAMERA_COPY, false);
    expect(await redo(project.file)).toBeNull();
  });

  it('says nothing for a copy the list no longer holds, or a list that can’t be read', async () => {
    await broughtInAndUndone();
    await revokeCopy(project.file, CAMERA_COPY, later(60_000));
    await redo(project.file, { now: () => later(120_000) });
    await setCopies(JSON.stringify({ format: 1, copies: [] }));
    expect(await newestLine()).toBe(`Redid: ${BROUGHT}`);
    await setCopies('{"format": 1, "copies": [7');
    expect(await newestLine()).toBe(`Redid: ${BROUGHT}`);
    await setCopies(JSON.stringify({ format: 1, copies: [entry({ revoked_at: 'not a time' })] }));
    expect(await newestLine()).toBe(`Redid: ${BROUGHT}`);
    await setCopies(JSON.stringify({ format: 1, copies: [{ copy_id: CAMERA_COPY, departments: 'camera', revoked_at: { at: 1 } }] }));
    expect(await newestLine()).toBe(`Redid: ${BROUGHT}`);
  });

  it('shows a notice after the redo only in this case, through the store', async () => {
    await broughtInAndUndone();
    await revokeCopy(project.file, CAMERA_COPY, later(60_000));
    const store = createProjectStore();
    await store.getState().open(project);
    noticeStore.setState({ message: null });
    await store.getState().redo();
    expect(noticeStore.getState().message).toBe('The Camera copy is revoked.');
    await store.getState().undo();
    noticeStore.setState({ message: null });
    await store.getState().apply([{ kind: 'update', id: 'cam', set: { name: 'Venice' } }]);
    await store.getState().undo();
    await store.getState().redo();
    expect(noticeStore.getState().message).toBeNull();
    await store.getState().close();
  });

  it('says it in Spanish', async () => {
    await broughtInAndUndone();
    await revokeCopy(project.file, CAMERA_COPY, later(60_000));
    setLocale('es');
    expect(lineText((await undoRedoLines(project.file)).redo ?? [])).toMatch(/ \(esta copia está revocada\)$/);
    await redo(project.file, { now: () => later(120_000) });
    expect(await newestLine()).toMatch(/^Se rehízo: .* \(esta copia estaba revocada\)$/);
  });
});

describe('a bring back of a trusted copy’s bring-in (D.5b)', () => {
  it('after Stop trusting: the step says the copy was no longer trusted, and the notice says it is', async () => {
    await broughtInAndUndone();
    const undoId = await newestUndo();
    await setCopyTrust(project.file, CAMERA_COPY, false);
    const done = await bringBack(project.file, undoId);
    expect(done?.written).toBeGreaterThan(0);
    expect(await newestLine()).toBe(`Brought back: ${BROUGHT} (this copy was no longer trusted)`);
    const sentence = await trustEndedNotice(project.file, done?.touched ?? null);
    expect(sentence).toBe('The Camera copy is no longer trusted.');
    expect(broughtBackNotice({ written: 2, kept: [], trustEnded: sentence })).toBe('Brought back 2 changes. The Camera copy is no longer trusted.');
    setLocale('es');
    expect(await newestLine()).toMatch(/ \(esta copia ya no era de confianza\)$/);
    expect(await trustEndedNotice(project.file, done?.touched ?? null)).toBe('La copia de Cámara ya no es de confianza.');
  });

  it('after both Stop trusting and Revoke: the revoked words only', async () => {
    await broughtInAndUndone();
    const undoId = await newestUndo();
    await setCopyTrust(project.file, CAMERA_COPY, false);
    await revokeCopy(project.file, CAMERA_COPY, later(60_000));
    const done = await bringBack(project.file, undoId, { now: () => later(120_000) });
    expect(await newestLine()).toBe(`Brought back: ${BROUGHT} (this copy was revoked)`);
    expect(await trustEndedNotice(project.file, done?.touched ?? null)).toBe('The Camera copy is revoked.');
  });

  it('names a department’s copy when the entry names no department this version knows', async () => {
    await broughtInAndUndone();
    const undoId = await newestUndo();
    await setCopyTrust(project.file, CAMERA_COPY, false);
    const done = await bringBack(project.file, undoId);
    const read = await project.file.query('SELECT value FROM meta WHERE key = ?', [COPIES_META_KEY]);
    const copies = JSON.parse(String(read[0]?.value)) as { copies: Props[] };
    await setCopies(JSON.stringify({ ...copies, copies: copies.copies.map((c) => ({ ...c, departments: ['catering'] })) }));
    expect(await trustEndedNotice(project.file, done?.touched ?? null)).toBe('A department’s copy is no longer trusted.');
  });
});

describe('what it costs', () => {
  /** The file with every query it's asked kept. */
  function spied(file: ProjectFile) {
    const asked: { sql: string; params: readonly SqlValue[] }[] = [];
    const wrapped: ProjectFile = Object.assign(Object.create(file) as ProjectFile, {
      query: (sql: string, params: readonly SqlValue[] = []) => {
        asked.push({ sql, params });
        return file.query(sql, params);
      },
    });
    return { wrapped, asked };
  }
  const readsTrust = (asked: { sql: string; params: readonly SqlValue[] }[]) =>
    asked.some((q) => q.params.includes(COPIES_META_KEY) || /copy_trusted/.test(q.sql));

  it('an ordinary edit’s redo reads neither the copies list nor the trust ops, and its notice reads nothing', async () => {
    await apply(project.file, [{ kind: 'update', id: 'cam', set: { name: 'Venice' } }]);
    await undo(project.file);
    let { wrapped, asked } = spied(project.file);
    await undoRedoLines(wrapped);
    expect(readsTrust(asked)).toBe(false);
    const touched = await redo(project.file);
    ({ wrapped, asked } = spied(project.file));
    expect(await trustEndedNotice(wrapped, touched)).toBeNull();
    expect(asked).toEqual([]);
    ({ wrapped, asked } = spied(project.file));
    expect(await newestLine()).toBe('Redid: Venice: name Alexa Mini → Venice');
    await loadSteps(wrapped, 10);
    expect(readsTrust(asked)).toBe(false);
  });

  it('reads the list and the trust ops once for a page of such steps', async () => {
    await broughtInAndUndone();
    await redo(project.file);
    await undo(project.file);
    await redo(project.file);
    const { wrapped, asked } = spied(project.file);
    await loadSteps(wrapped, 50);
    expect(asked.filter((q) => q.params.includes(COPIES_META_KEY)).length).toBe(1);
    expect(asked.filter((q) => /copy_trusted/.test(q.sql) && /json_each/.test(q.sql)).length).toBe(1);
  });
});

describe('trustEnded', () => {
  const state = (revoked: { at: string | null } | null, trust: { groupSeq: number; kind: string; groupKind: string }[]) => ({ name: 'Camera', revoked, trust });
  const step = { seq: 10, timestamp: '2026-12-10T10:00:00.000Z' };
  const trusted = { groupSeq: 3, kind: 'copy_trusted', groupKind: 'edit' };
  const untrusted = { groupSeq: 5, kind: 'copy_untrusted', groupKind: 'edit' };

  it('reads trust from the newest trust op before the step, and revoked from the entry’s time', () => {
    expect(trustEnded(state(null, [trusted]), step)).toBeNull();
    expect(trustEnded(state(null, [trusted, untrusted]), step)).toBe('untrusted');
    expect(trustEnded(state(null, [trusted, { ...untrusted, groupSeq: 12 }]), step)).toBeNull();
    expect(trustEnded(state(null, [trusted, { ...untrusted, groupSeq: 12 }]), null)).toBe('untrusted');
    expect(trustEnded(state(null, [trusted, { ...trusted, groupSeq: 4, groupKind: 'undo' }]), step)).toBe('untrusted');
    expect(trustEnded(state({ at: '2026-12-10T09:00:00.000Z' }, [trusted]), step)).toBe('revoked');
    expect(trustEnded(state({ at: '2026-12-10T10:00:00.000Z' }, [trusted, untrusted]), step)).toBe('revoked');
    expect(trustEnded(state({ at: '2026-12-10T11:00:00.000Z' }, [trusted]), step)).toBeNull();
    expect(trustEnded(state({ at: null }, [trusted]), step)).toBeNull();
    // A time that can't be read is passed over: the trust ops still speak.
    expect(trustEnded(state({ at: null }, [trusted, untrusted]), step)).toBe('untrusted');
    expect(trustEnded(state({ at: null }, [trusted]), null)).toBe('revoked');
    expect(trustEnded(undefined, step)).toBeNull();
  });
});

describe('steps that apply a trusted bring-in again through another step (D.5b review)', () => {
  // An edit the Camera file doesn't touch, so both its changes still apply after it.
  const venice = () =>
    apply(project.file, [{ kind: 'create', record: { id: 'dolly', type: 'gear_item', parentId: projectId, sortKey: 'c', props: { name: 'Dolly', department: 'grip-electric', quantity: 1, source: 'owned' } } }]);
  const bringIn = async () => {
    const done = await bringInAnyChangeFile(project.file, projectId, await cameraFile(), { author: 'Robin Vale' });
    expect(done).toMatchObject({ ok: true, broughtIn: { added: 2, applied: 2 } });
  };
  const notice = async (touched: Awaited<ReturnType<typeof bringBack>>) => trustEndedNotice(project.file, touched?.touched ?? null);

  it('(a) a run that undid Trust and the bring-in: named, as the line is about the trust step', async () => {
    await setCopyTrust(project.file, CAMERA_COPY, true);
    await bringIn();
    await undo(project.file);
    await undo(project.file);
    const done = await bringBack(project.file, await newestUndo());
    expect(await newestLine()).toBe('Brought back: Trusted the Camera copy (the Camera copy was no longer trusted)');
    // The trust step's op names no record, so bringing it back leaves the copy untrusted, as the undo left it.
    expect(await notice(done)).toBe('The Camera copy is no longer trusted.');
  });

  it('(b) a run that undid an edit and the bring-in, then Stop trusting: the line about the edit names the copy', async () => {
    await setCopyTrust(project.file, CAMERA_COPY, true);
    await venice();
    await bringIn();
    await undo(project.file);
    await undo(project.file);
    const undoId = await newestUndo();
    await setCopyTrust(project.file, CAMERA_COPY, false);
    const done = await bringBack(project.file, undoId);
    expect(await newestLine()).toMatch(/^Brought back: .*Dolly.* \(the Camera copy was no longer trusted\)$/);
    expect(await notice(done)).toBe('The Camera copy is no longer trusted.');
    setLocale('es');
    expect(await newestLine()).toMatch(/ \(la copia de Cámara ya no era de confianza\)$/);
  });

  it('(c) a redo of a bring back says it too', async () => {
    await broughtInAndUndone();
    const undoId = await newestUndo();
    await setCopyTrust(project.file, CAMERA_COPY, false);
    await bringBack(project.file, undoId);
    await undo(project.file);
    const touched = await redo(project.file);
    expect(await newestLine()).toBe(`Redid: Brought back: ${BROUGHT} (this copy was no longer trusted)`);
    expect(await trustEndedNotice(project.file, touched)).toBe('The Camera copy is no longer trusted.');
  });

  it('(d) a bring back of a restore that had undone the bring-in, with a later edit before it: named', async () => {
    await setCopyTrust(project.file, CAMERA_COPY, true);
    const trustStep = (await log(project.file)).at(-1)?.id ?? null;
    await bringIn();
    await apply(project.file, [{ kind: 'update', id: 'lens', set: { name: 'Prime 85' } }]);
    await restoreTo(project.file, trustStep);
    const restore = (await log(project.file)).at(-1)?.id ?? '';
    await setCopyTrust(project.file, CAMERA_COPY, false);
    const done = await bringBack(project.file, restore);
    expect(await newestLine()).toMatch(/^Brought back: .*Prime 85 \(the Camera copy was no longer trusted\)$/);
    expect(await notice(done)).toBe('The Camera copy is no longer trusted.');
  });

  it('says nothing for a run with the bring-in and an edit while the copy is still trusted', async () => {
    await setCopyTrust(project.file, CAMERA_COPY, true);
    await venice();
    await bringIn();
    await undo(project.file);
    await undo(project.file);
    const done = await bringBack(project.file, await newestUndo());
    expect(await newestLine()).toMatch(/^Brought back: .*Dolly/);
    expect(await newestLine()).not.toMatch(/trusted|revoked/);
    expect(await notice(done)).toBeNull();
  });

  it('says nothing for a copy’s suggestion applied by hand', async () => {
    await bringIn().catch(() => undefined);
    const made = (await log(project.file)).at(-1)?.id ?? '';
    const [suggestion] = (await opsOfGroups(project.file, [made])).filter((op) => op.after?.type === 'suggestion');
    expect(suggestion?.after?.props.status).toBe('pending');
    await apply(project.file, [{ kind: 'update', id: suggestion?.recordId ?? '', set: { status: 'approved' } }]);
    await undo(project.file);
    const touched = await redo(project.file);
    expect(await newestLine()).toMatch(/^Redid: /);
    expect(await newestLine()).not.toMatch(/trusted|revoked/);
    expect(await trustEndedNotice(project.file, touched)).toBeNull();
  });

  it('after Stop trusting, a revoked_at that can’t be read still says no longer trusted', async () => {
    await broughtInAndUndone();
    const undoId = await newestUndo();
    await setCopyTrust(project.file, CAMERA_COPY, false);
    await bringBack(project.file, undoId);
    await setCopies(JSON.stringify({ format: 1, copies: [entry({ revoked_at: 'not a time' })] }));
    expect(await newestLine()).toBe(`Brought back: ${BROUGHT} (this copy was no longer trusted)`);
  });

  it('keeps the merge’s error: no trust sentence goes over it', async () => {
    await broughtInAndUndone();
    await revokeCopy(project.file, CAMERA_COPY, later(60_000));
    const store = createProjectStore();
    await store.getState().open(project);
    noticeStore.setState({ message: null });
    // The merge's read of the stacks fails, after the redo is written: the redo's own read of them is the first.
    const file = project.file;
    const real = file.query.bind(file);
    let tops = 0;
    file.query = (sql: string, params?: readonly SqlValue[]) => {
      if (/SELECT undo_top, redo_top FROM op_groups/.test(sql) && ++tops === 2) return Promise.reject(new Error('Harbor Lights couldn’t be read.'));
      return real(sql, params);
    };
    await store.getState().redo();
    file.query = real;
    expect(noticeStore.getState()).toMatchObject({ kind: 'warning', message: 'Harbor Lights couldn’t be read.' });
    await store.getState().close();
  });

  it('gives a bring back no trust sentence when its merge fails', async () => {
    // Open first: an undo already in the file when a project opens is settled, and never brought back.
    const store = createProjectStore();
    await store.getState().open(project);
    await broughtInAndUndone();
    const undoId = await newestUndo();
    await setCopyTrust(project.file, CAMERA_COPY, false);
    const file = project.file;
    const real = file.query.bind(file);
    // The merge's read of the stacks fails, once the bring back is written.
    file.query = async (sql: string, params?: readonly SqlValue[]) => {
      if (/SELECT undo_top, redo_top FROM op_groups/.test(sql)) {
        const [newest] = await real('SELECT kind FROM op_groups ORDER BY seq DESC LIMIT 1');
        if (newest?.kind === 'bring_back') throw new Error('Harbor Lights couldn’t be read.');
      }
      return real(sql, params);
    };
    const done = await store.getState().bringBack(undoId);
    file.query = real;
    expect(done?.written).toBeGreaterThan(0);
    expect(done?.trustEnded).toBeNull();
    expect(noticeStore.getState()).toMatchObject({ kind: 'warning', message: 'Harbor Lights couldn’t be read.' });
    await store.getState().close();
  });
});

describe('what a redo applied, read from its ops (D.5b round 3)', () => {
  /** Brings the Camera file in, undoes it, revokes the copy and redoes: the redo's group id. */
  async function redoneAfterRevoke(): Promise<string> {
    await broughtInAndUndone();
    await revokeCopy(project.file, CAMERA_COPY, later(60_000));
    await redo(project.file, { now: () => later(120_000) });
    return (await log(project.file)).at(-1)?.id ?? '';
  }
  const lineOf = async (id: string) => lineText((await loadSteps(project.file, 50)).steps.find((s) => s.group.id === id)?.line ?? []);

  it('keeps the redo’s words once an undo has deleted what it wrote', async () => {
    const redid = await redoneAfterRevoke();
    await undo(project.file, { now: () => later(180_000) });
    expect(await lineOf(redid)).toBe(`Redid: ${BROUGHT} (this copy was revoked)`);
  });

  it('keeps them after a Restore to a point before the bring-in', async () => {
    const before = (await log(project.file)).at(-1)?.id ?? null;
    const redid = await redoneAfterRevoke();
    await restoreTo(project.file, before, { now: () => later(180_000) });
    expect(await project.file.query("SELECT id FROM records WHERE type = 'suggestion'")).toEqual([]);
    expect(await lineOf(redid)).toBe(`Redid: ${BROUGHT} (this copy was revoked)`);
  });

  /** Trusts and brings the Camera file in, then a later file from the copy that marks its first change undone there. */
  async function withdrawn(): Promise<void> {
    await setCopyTrust(project.file, CAMERA_COPY, true);
    expect(await bringInAnyChangeFile(project.file, projectId, await cameraFile(), { author: 'Robin Vale' })).toMatchObject({ ok: true });
    const marked = await bringInAnyChangeFile(project.file, projectId, await cameraFile({ id: '8d0f3c52-5a0e-4c47-9a7e-000000000002', changes: [], undone: [group(1)] }), {
      author: 'Robin Vale',
    });
    expect(marked).toMatchObject({ ok: true, broughtIn: { withdrawn: 1 } });
  }

  /** Undoes the newest step, revokes the copy and redoes it: the redo's group id and what it wrote. */
  async function undoRevokeRedo() {
    await undo(project.file);
    await revokeCopy(project.file, CAMERA_COPY, later(60_000));
    const touched = await redo(project.file, { now: () => later(120_000) });
    expect(touched).not.toBeNull();
    return { id: (await log(project.file)).at(-1)?.id ?? '', touched };
  }

  it('says nothing for a redone bring-in that only marked an applied change withdrawn', async () => {
    await withdrawn();
    const { id, touched } = await undoRevokeRedo();
    expect(await lineOf(id)).toMatch(/^Redid: /);
    expect(await lineOf(id)).not.toMatch(/trusted|revoked/);
    expect(await trustEndedNotice(project.file, touched)).toBeNull();
  });

  it('says nothing for one that took the mark off (sent again)', async () => {
    await withdrawn();
    const again = await bringInAnyChangeFile(project.file, projectId, await cameraFile({ id: '8d0f3c52-5a0e-4c47-9a7e-000000000003' }), { author: 'Robin Vale' });
    expect(again).toMatchObject({ ok: true, broughtIn: { sentAgain: 1 } });
    const { id, touched } = await undoRevokeRedo();
    expect(await lineOf(id)).toMatch(/^Redid: /);
    expect(await lineOf(id)).not.toMatch(/trusted|revoked/);
    expect(await trustEndedNotice(project.file, touched)).toBeNull();
  });

  it('reads a malformed op as nothing applied, and never throws', async () => {
    const redid = await redoneAfterRevoke();
    const touched = new Map([...((await opsOfGroups(project.file, [redid])).map((op) => [op.recordId, op.after] as const))]);
    // A hand-edited file: the log's own check on its JSON passed over.
    await project.file.tx([
      { sql: 'PRAGMA ignore_check_constraints = ON', params: [] },
      { sql: "UPDATE ops SET after = '{\"type\": \"suggestion\", [7' WHERE group_id = ?", params: [redid] },
      { sql: 'PRAGMA ignore_check_constraints = OFF', params: [] },
    ]);
    expect(await appliedByCopy(project.file, [redid])).toEqual(new Map());
    expect(await trustEndedNotice(project.file, touched)).toBeNull();
  });
});

describe('a revoke’s time comes from History’s clock (C4)', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const revokedAt = async (copyId = CAMERA_COPY) => {
    const rows = await listedCopies(project.file);
    return (rows === 'unreadable' ? [] : rows).find((r) => r.copyId === copyId)?.revokedAt;
  };
  const newestTime = async () => Date.parse((await log(project.file)).at(-1)?.timestamp ?? '');
  const stepOf = async (id: string) => (await log(project.file)).find((g) => g.id === id) ?? null;
  const lineOf = async (id: string) =>
    lineText((await loadSteps(project.file, 50)).steps.find((s) => s.group.id === id)?.line ?? []);
  // Closed and opened again, as the app does (or another computer, or an opened backup): History's clock is read afresh.
  const reopen = async () => {
    await project.close();
    project = await openProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
  };

  it('the file’s last step a day ahead of this computer’s clock: a millisecond after it, and the next step later still', async () => {
    await broughtInAndUndone();
    // A redo stamped a day ahead, as a computer whose clock ran ahead would have; then an undo on this computer's clock.
    await redo(project.file, { now: () => later(DAY) });
    const before = (await log(project.file)).at(-1)?.id ?? '';
    await undo(project.file, { now: () => new Date() });
    const last = await newestTime();
    expect(last).toBeGreaterThan(Date.now() + DAY / 2);

    expect(await revokeCopy(project.file, CAMERA_COPY, new Date())).toBe(true);
    const at = await revokedAt();
    expect(at).toBe(new Date(last + 1).toISOString());

    await redo(project.file, { now: () => new Date() });
    const after = (await log(project.file)).at(-1)?.id ?? '';
    expect(await newestTime()).toBeGreaterThan(Date.parse(at ?? ''));

    // History's words: the redo before the revoke says nothing of it, the one after it says the copy was revoked.
    expect(await lineOf(before)).toBe(`Redid: ${BROUGHT}`);
    expect(await lineOf(after)).toBe(`Redid: ${BROUGHT} (this copy was revoked)`);
    const state = (await copyStates(project.file, [CAMERA_COPY], await listedCopies(project.file))).get(CAMERA_COPY);
    expect(trustEnded(state, await stepOf(before))).toBeNull();
    expect(trustEnded(state, await stepOf(after))).toBe('revoked');
  });

  it('the file’s last step behind this computer’s clock: the computer’s time, as before', async () => {
    const asked = later(60_000);
    expect(await newestTime()).toBeLessThan(asked.getTime());
    expect(await revokeCopy(project.file, CAMERA_COPY, asked)).toBe(true);
    expect(await revokedAt()).toBe(asked.toISOString());
  });

  it('two copies revoked one after the other, the clock ahead: two times, in order', async () => {
    const ART_COPY = '7a2d1e3f-9b5c-4d4e-8f3a-2b1c0d9e8f7a';
    await setCopies(JSON.stringify({ format: 1, copies: [entry(), entry({ copy_id: ART_COPY, departments: ['art'] })] }));
    await apply(project.file, [{ kind: 'update', id: 'cam', set: { name: 'Alexa 35' } }], { now: () => later(DAY) });
    const last = await newestTime();
    const now = new Date();
    expect(await revokeCopy(project.file, CAMERA_COPY, now)).toBe(true);
    expect(await revokeCopy(project.file, ART_COPY, now)).toBe(true);
    expect(await revokedAt(CAMERA_COPY)).toBe(new Date(last + 1).toISOString());
    expect(await revokedAt(ART_COPY)).toBe(new Date(last + 2).toISOString());
  });

  it('after a reopen, a redo on a clock behind the revoke still comes after it, and says the copy was revoked', async () => {
    await broughtInAndUndone();
    expect(await revokeCopy(project.file, CAMERA_COPY, later(60_000))).toBe(true);
    const at = Date.parse((await revokedAt()) ?? '');
    expect(at).toBeGreaterThan(Date.now());
    await reopen();
    await redo(project.file, { now: () => new Date() });
    expect(await newestLine()).toBe(`Redid: ${BROUGHT} (this copy was revoked)`);
    expect(await newestTime()).toBeGreaterThan(at);
  });

  it('after a reopen, the next step never shares the time of a revoke made a millisecond after the last step', async () => {
    await apply(project.file, [{ kind: 'update', id: 'cam', set: { name: 'Alexa 35' } }], { now: () => later(DAY) });
    const last = await newestTime();
    expect(await revokeCopy(project.file, CAMERA_COPY, new Date())).toBe(true);
    const at = Date.parse((await revokedAt()) ?? '');
    expect(at).toBe(last + 1);
    await reopen();
    await apply(project.file, [{ kind: 'update', id: 'lens', set: { name: 'Prime 35' } }], { now: () => new Date() });
    expect(await newestTime()).toBeGreaterThan(at);
  });

  it('reads a revoked_at at open as it reads a made_at: a time up to a year ahead is taken, anything else adds nothing', async () => {
    const YEAR = 366 * DAY;
    const asked = later(60_000);
    const stepAfterReopenWith = async (revoked: string | number) => {
      await setCopies(JSON.stringify({ format: 1, copies: [entry({ revoked_at: revoked })] }));
      await reopen();
      await apply(project.file, [{ kind: 'update', id: 'cam', set: { name: `Alexa ${String(revoked)}` } }], { now: () => asked });
      return (await log(project.file)).at(-1)?.timestamp;
    };
    // Each case reopens, so each reads the clock afresh; `asked` rises a millisecond a step only past the steps before.
    for (const revoked of ['later', 42, '+275760-09-13T00:00:00.000Z', new Date(Date.now() + 2 * YEAR).toISOString()]) {
      const before = await newestTime();
      expect(await stepAfterReopenWith(revoked)).toBe(new Date(Math.max(asked.getTime(), before + 1)).toISOString());
    }
    const ahead = new Date(Date.now() + DAY).toISOString();
    expect(await stepAfterReopenWith(ahead)).toBe(new Date(Date.parse(ahead) + 1).toISOString());
  });

  it('after a reopen on a clock more than a year behind the file, the next step still comes after every revoke', async () => {
    const ART_COPY = '7a2d1e3f-9b5c-4d4e-8f3a-2b1c0d9e8f7a';
    await setCopies(JSON.stringify({ format: 1, copies: [entry(), entry({ copy_id: ART_COPY, departments: ['art'] })] }));
    // A step stamped two years ahead, as a computer whose clock ran far ahead would have; this computer is behind it.
    await apply(project.file, [{ kind: 'update', id: 'cam', set: { name: 'Alexa 35' } }], { now: () => later(2 * 366 * DAY) });
    expect(await revokeCopy(project.file, CAMERA_COPY, new Date())).toBe(true);
    expect(await revokeCopy(project.file, ART_COPY, new Date())).toBe(true);
    await reopen();
    await apply(project.file, [{ kind: 'update', id: 'lens', set: { name: 'Prime 35' } }], { now: () => new Date() });
    expect(await newestTime()).toBeGreaterThan(Date.parse((await revokedAt(ART_COPY)) ?? ''));
  });
});
