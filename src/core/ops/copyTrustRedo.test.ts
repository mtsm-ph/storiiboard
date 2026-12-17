import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createProjectStore } from '../../app/projectStore';
import { noticeStore } from '../../app/notice';
import { broughtBackNotice, loadSteps, trustEnded, trustEndedNotice, undoRedoLines } from '../../features/history/steps';
import { lineText } from '../../features/history/summary';
import { setLocale } from '../i18n';
import { COPIES_META_KEY } from '../model/copyKeys';
import type { Props, SbdRecord } from '../model/record';
import type { ProjectFile, SqlValue } from '../storage/driver';
import { nodeDriver } from '../storage/nodeDriver';
import { createProject, type Project } from '../storage/project';
import { revokeCopy } from '../storage/departmentCopy';
import { writeSignedChangeFile, type SignedBody } from '../storage/signedChangeFile';
import { makeTestFolder, type TestFolder } from '../storage/testFolder';
import { bringInAnyChangeFile } from './copyBringIn';
import { apply, bringBack, log, redo, setCopyTrust, undo } from './ops';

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

/** A signed file from the Camera copy: two renames of Camera's own gear, both clean. */
async function cameraFile(): Promise<Uint8Array> {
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
    expect(trustEnded(state({ at: null }, [trusted]), null)).toBe('revoked');
    expect(trustEnded(undefined, step)).toBeNull();
  });
});
