import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A department copy's change file brought in, as the app runs it (D.4d): Import changes… and a drop read either version,
// a copy's checked against the project's own list of its copies, its suggestions made in one op group in the store's
// queue, said on the status line and in History as "Brought in 2 changes from the Wardrobe copy". The project's
// suggestions folder stays the assistant's: its pass reads version 1 alone, so a copy's file there is never brought in.
// Rust's folder commands are played here, as changeFilesFolder.test.ts plays them. Made-up names: Harbor Lights, Robin Vale.

// Every other command (a region's week, read as modules load) is refused, as one Rust doesn't know would be.
const invoke = vi.hoisted(() =>
  vi.fn<(cmd: string, args?: Record<string, unknown>) => Promise<unknown>>((cmd) => Promise.reject(new Error(`not played here: ${cmd}`))),
);
vi.mock('@tauri-apps/api/core', () => ({ invoke, isTauri: () => false }));
vi.mock('./fileAccess', async (importOriginal) => ({ ...(await importOriginal<typeof import('./fileAccess')>()), isTauriApp: true }));
vi.mock('./ask', () => ({ ask: vi.fn() }));

import { setLocale } from '../core/i18n';
import { COPIES_META_KEY } from '../core/model/copyKeys';
import type { Props } from '../core/model/record';
import { apply, log, opsOfGroups } from '../core/ops/ops';
import { nodeDriver } from '../core/storage/nodeDriver';
import { createProject, type Project } from '../core/storage/project';
import { writeSignedChangeFile, type SignedBody } from '../core/storage/signedChangeFile';
import { makeTestFolder, type TestFolder } from '../core/storage/testFolder';
import { describeEdit, lineText } from '../features/history/summary';
import { bringInBytes, bringInFolder, outcomeWords } from './changeFiles';
import { noticeStore } from './notice';
import { projectStore } from './projectStore';

const KEY = Buffer.from(Array.from({ length: 32 }, (_, i) => i * 3)).toString('base64url');
const COPY_ID = '6f1c0d2e-8a4b-4c3d-9e2f-1a0b9c8d7e6f';
const group = (n: number) => `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`;
const at = '2026-12-09T08:00:00.000Z';

let folder: TestFolder;
let project: Project;
const folderFiles = new Map<string, Uint8Array>();

invoke.mockImplementation(async (cmd: string, args: Record<string, unknown> = {}) => {
  await Promise.resolve();
  if (Number(args.handle) !== 7) throw new Error('That project isn’t open.');
  if (cmd === 'changes_folder') {
    const files = [...folderFiles.entries()].map(([name, file]) => ({ name, bytes: file.byteLength, modified: 1 }));
    return { folder: 'Harbor Lights Suggestions', state: 'read', otherProjectName: null, files, tooLarge: [], capped: false, renameFrom: null };
  }
  if (cmd === 'changes_folder_read') return folderFiles.get(String(args.name))?.slice().buffer;
  throw new Error(`not played here: ${cmd}`);
});

async function signedFile(changes: SignedBody['changes'], more: Partial<SignedBody> = {}): Promise<Uint8Array> {
  const text = await writeSignedChangeFile(
    {
      id: '8d0f3c52-5a0e-4c47-9a7e-000000000001',
      projectId: project.projectId,
      projectName: 'Harbor Lights',
      copyId: COPY_ID,
      createdAt: at,
      sender: { name: 'Robin Vale' },
      changes,
      ...more,
    },
    KEY,
  );
  return new TextEncoder().encode(text);
}

const rename = (n: number, name: string, was: string) => ({
  group: group(n),
  at,
  author: 'Robin Vale',
  ops: [{ kind: 'update', target: { id: 'coat', type: 'gear_item', label: was, updated_at: at }, data: { props: { name }, before: { name: was } } }],
});

beforeEach(async () => {
  setLocale('en');
  folderFiles.clear();
  noticeStore.setState({ message: null, action: null });
  folder = makeTestFolder();
  project = await createProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
  const coat: Props = { name: 'Pea coat', department: 'wardrobe', quantity: 1, source: 'owned' };
  await apply(project.file, [{ kind: 'create', record: { id: 'coat', type: 'gear_item', parentId: project.projectId, sortKey: 'a', props: coat } }]);
  // Made at the coat's step, as listCopy lists one (copyListedAt): it was Wardrobe's then.
  const [made] = (await log(project.file)).slice(-1);
  const madeAt = new Date(Date.parse(made?.timestamp ?? '')).toISOString();
  const copies = { format: 1, copies: [{ copy_id: COPY_ID, departments: ['wardrobe'], made_at: madeAt, made_by: null, key: KEY, revoked_at: null, made: true }] };
  await project.file.tx([{ sql: "INSERT INTO meta (id, key, value, created_at, updated_at) VALUES ('m-copies', ?, ?, 't', 't')", params: [COPIES_META_KEY, JSON.stringify(copies)] }]);
});

afterEach(async () => {
  await projectStore.getState().close();
  folder.remove();
});

const suggestions = () => Object.values(projectStore.getState().records).filter((r) => r.type === 'suggestion');

describe('a copy’s change file, brought in by hand (D.4d)', () => {
  it('brings its changes in as one step, says so on the status line and in History, then says it is already in', async () => {
    await projectStore.getState().open(project);
    const file = await signedFile([rename(1, 'Wool coat', 'Pea coat'), rename(2, 'Navy coat', 'Wool coat')]);
    const first = await bringInBytes(project, file);
    expect(first.kind).toBe('copy');
    expect(outcomeWords(first)).toBe('Brought in 2 changes from the Wardrobe copy.');
    expect(suggestions()).toHaveLength(2);
    const [newest] = (await log(project.file)).slice(-1);
    const line = lineText(describeEdit(await opsOfGroups(project.file, [newest?.id ?? '']), new Set()));
    expect(line).toBe('Brought in 2 changes from the Wardrobe copy');

    const again = await bringInBytes(project, file);
    expect(outcomeWords(again)).toBe('Already brought in: every change in this file from the Wardrobe copy is in the project.');
    expect(suggestions()).toHaveLength(2);

    // The copy undid its second step: that one is withdrawn, in one more step.
    const undone = await bringInBytes(project, await signedFile([rename(1, 'Wool coat', 'Pea coat')], { id: '8d0f3c52-5a0e-4c47-9a7e-000000000002', undone: [group(2)] }));
    expect(outcomeWords(undone)).toBe('1 change the Wardrobe copy undid is marked withdrawn.');
    const [marked] = (await log(project.file)).slice(-1);
    expect(lineText(describeEdit(await opsOfGroups(project.file, [marked?.id ?? '']), new Set()))).toBe('Marked 1 change from the Wardrobe copy withdrawn or sent again');

    await projectStore.getState().undo();
    await projectStore.getState().undo();
    expect(suggestions()).toHaveLength(0);
    setLocale('es');
    expect(outcomeWords(first)).toBe('Se incorporaron 2 cambios de la copia de Vestuario.');
  });

  it('says a file holding only steps undone in the copy, none brought in here, adds nothing (review L3)', async () => {
    await projectStore.getState().open(project);
    const outcome = await bringInBytes(project, await signedFile([], { undone: [group(5)] }));
    expect(outcomeWords(outcome)).toBe('Nothing to bring in from the Wardrobe copy: the steps it undid were never brought in here.');
    expect(suggestions()).toHaveLength(0);
    setLocale('es');
    expect(outcomeWords(outcome)).toBe('No hay nada que incorporar de la copia de Vestuario: los pasos que deshizo nunca se incorporaron aquí.');
  });

  it('says "Already brought in" for the same undone-only file again, once its steps are marked (review 2, L3-a)', async () => {
    await projectStore.getState().open(project);
    await bringInBytes(project, await signedFile([rename(1, 'Wool coat', 'Pea coat')]));
    const undone = await signedFile([], { id: '8d0f3c52-5a0e-4c47-9a7e-000000000003', undone: [group(1)] });
    expect(outcomeWords(await bringInBytes(project, undone))).toBe('1 change the Wardrobe copy undid is marked withdrawn.');
    expect(outcomeWords(await bringInBytes(project, undone))).toBe('Already brought in: every change in this file from the Wardrobe copy is in the project.');
    // One that names a step never brought in here still says so.
    const never = await signedFile([], { id: '8d0f3c52-5a0e-4c47-9a7e-000000000004', undone: [group(7)] });
    expect(outcomeWords(await bringInBytes(project, never))).toBe('Nothing to bring in from the Wardrobe copy: the steps it undid were never brought in here.');
  });

  it('leaves another edit’s real failed save shown when the guard refuses a copy’s write (review 2, L1-a)', async () => {
    await projectStore.getState().open(project);
    const file = await signedFile([rename(1, 'Wool coat', 'Pea coat')]);
    const tx = project.file.tx.bind(project.file);
    const revoked = { format: 1, copies: [{ copy_id: COPY_ID, departments: ['wardrobe'], made_at: at, made_by: null, key: KEY, revoked_at: at, made: true }] };
    const other: { done: Promise<void> | null } = { done: null };
    const spy = vi.spyOn(project.file, 'tx').mockImplementation(async (statements, options) => {
      if (statements.some((statement) => statement.sql.includes('SELECT ?, NULL'))) {
        await tx([{ sql: "UPDATE meta SET value = ? WHERE key = 'copies'", params: [JSON.stringify(revoked)] }]);
        // Another edit, queued behind the bring-in, whose own save fails for real.
        other.done = projectStore.getState().apply([{ kind: 'update', id: 'coat', set: { name: 'Duffle coat' } }]);
        return tx(statements, options);
      }
      if (statements.some((statement) => statement.sql.startsWith('INSERT INTO records'))) throw new Error('disk I/O error');
      return tx(statements, options);
    });
    try {
      const outcome = await bringInBytes(project, file);
      expect(outcomeWords(outcome)).toMatch(/which was revoked\. Nothing was brought in\.$/);
      await other.done;
    } finally {
      spy.mockRestore();
    }
    expect(projectStore.getState().saveFailed).toBe('disk I/O error');
    expect(projectStore.getState().error).toBe('disk I/O error');
  });

  it('says nothing was brought in when the guard refused but the copy reads as holding again (review 3, low 2)', async () => {
    await projectStore.getState().open(project);
    const file = await signedFile([rename(1, 'Wool coat', 'Pea coat')]);
    const tx = project.file.tx.bind(project.file);
    const [row] = await project.file.query("SELECT value FROM meta WHERE key = 'copies'");
    const holding = String(row?.value);
    const revoked = JSON.stringify({ format: 1, copies: [{ copy_id: COPY_ID, departments: ['wardrobe'], made_at: at, made_by: null, key: KEY, revoked_at: at, made: true }] });
    // Revoked only for the bring-in's own transaction, then holding again before the second read.
    const spy = vi.spyOn(project.file, 'tx').mockImplementation(async (statements, options) => {
      if (!statements.some((statement) => statement.sql.includes('SELECT ?, NULL'))) return tx(statements, options);
      await tx([{ sql: "UPDATE meta SET value = ? WHERE key = 'copies'", params: [revoked] }]);
      try {
        await tx(statements, options);
      } finally {
        await tx([{ sql: "UPDATE meta SET value = ? WHERE key = 'copies'", params: [holding] }]);
      }
    });
    try {
      const outcome = await bringInBytes(project, file);
      expect(outcome).toEqual({ kind: 'copy_unwritten' });
      expect(outcomeWords(outcome)).toBe('Nothing was brought in from this file.');
      setLocale('es');
      expect(outcomeWords(outcome)).toBe('No se incorporó nada de este archivo.');
    } finally {
      spy.mockRestore();
    }
    expect(suggestions()).toHaveLength(0);
  });

  it('says a copy revoked after the check in the queue was revoked, and leaves the save as it was (review L1)', async () => {
    await projectStore.getState().open(project);
    const file = await signedFile([rename(1, 'Wool coat', 'Pea coat')]);
    const tx = project.file.tx.bind(project.file);
    const revoked = { format: 1, copies: [{ copy_id: COPY_ID, departments: ['wardrobe'], made_at: at, made_by: null, key: KEY, revoked_at: at, made: true }] };
    // The copy is revoked just before the bring-in's own transaction: only the guard in it can refuse it.
    const spy = vi.spyOn(project.file, 'tx').mockImplementation(async (statements, options) => {
      if (statements.some((statement) => statement.sql.includes('SELECT ?, NULL'))) {
        await tx([{ sql: "UPDATE meta SET value = ? WHERE key = 'copies'", params: [JSON.stringify(revoked)] }]);
      }
      return tx(statements, options);
    });
    try {
      const outcome = await bringInBytes(project, file);
      expect(outcomeWords(outcome)).toBe('This change file is from the Wardrobe copy made on Dec 9, 2026, which was revoked. Nothing was brought in.');
    } finally {
      spy.mockRestore();
    }
    expect(suggestions()).toHaveLength(0);
    expect(projectStore.getState().saveFailed).toBeNull();
    expect(projectStore.getState().error).toBeNull();
  });

  it('refuses a file signed under another key, with its words, and writes nothing', async () => {
    await projectStore.getState().open(project);
    const text = new TextDecoder().decode(await signedFile([rename(1, 'Wool coat', 'Pea coat')]));
    const changed = JSON.parse(text) as { mac: string };
    changed.mac = `${changed.mac.slice(0, -1)}${changed.mac.endsWith('0') ? '1' : '0'}`;
    const outcome = await bringInBytes(project, new TextEncoder().encode(JSON.stringify(changed)));
    expect(outcomeWords(outcome)).toBe('This change file was changed after it was made, so nothing was brought in.');
    expect(suggestions()).toHaveLength(0);
  });

  it('never brings a copy’s file in from the suggestions folder, which reads version 1 alone', async () => {
    folderFiles.set('Harbor Lights Wardrobe changes.sbdchanges', await signedFile([rename(1, 'Wool coat', 'Pea coat')]));
    Object.defineProperty(project.file, 'nativeHandle', { value: 7 });
    await projectStore.getState().open(project);
    await bringInFolder();
    expect(suggestions()).toHaveLength(0);
    expect(noticeStore.getState().message).toBe('Harbor Lights Wardrobe changes.sbdchanges: This change file was made by a newer Storiiboard. Update Storiiboard to bring it in.');
  });
});
