import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A trusted copy's change file brought in by hand, as the app runs it (D.5b): applied in the bring-in's one step where it
// passes the strict rule, said as "Brought in 2 changes from the Wardrobe copy: 1 applied, 1 to review."; and when trust
// stops, or the copy is revoked, between the queue's read and the write, nothing is applied: the file comes in again as
// an untrusted copy's, or is refused. Made-up names: Harbor Lights, Robin Vale.

const invoke = vi.hoisted(() =>
  vi.fn<(cmd: string, args?: Record<string, unknown>) => Promise<unknown>>((cmd) => Promise.reject(new Error(`not played here: ${cmd}`))),
);
vi.mock('@tauri-apps/api/core', () => ({ invoke, isTauri: () => false }));
vi.mock('./ask', () => ({ ask: vi.fn() }));

import { setLocale } from '../core/i18n';
import { COPIES_META_KEY } from '../core/model/copyKeys';
import type { Props } from '../core/model/record';
import { apply, log, setCopyTrust } from '../core/ops/ops';
import type { Statement } from '../core/storage/driver';
import { nodeDriver } from '../core/storage/nodeDriver';
import { createProject, type Project } from '../core/storage/project';
import { writeSignedChangeFile, type SignedBody } from '../core/storage/signedChangeFile';
import { makeTestFolder, type TestFolder } from '../core/storage/testFolder';
import { bringInBytes, outcomeWords } from './changeFiles';
import { projectStore } from './projectStore';

const KEY = Buffer.from(Array.from({ length: 32 }, (_, i) => i * 3)).toString('base64url');
const COPY_ID = '6f1c0d2e-8a4b-4c3d-9e2f-1a0b9c8d7e6f';
const group = (n: number) => `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`;
const at = '2026-12-09T08:00:00.000Z';

let folder: TestFolder;
let project: Project;

const rename = (n: number, id: string, name: string, was: string) => ({
  group: group(n),
  at,
  author: 'Robin Vale',
  ops: [{ kind: 'update', target: { id, type: 'gear_item', label: was, updated_at: at }, data: { props: { name }, before: { name: was } } }],
});

async function signedFile(changes: SignedBody['changes']): Promise<Uint8Array> {
  const text = await writeSignedChangeFile(
    { id: '8d0f3c52-5a0e-4c47-9a7e-000000000001', projectId: project.projectId, projectName: 'Harbor Lights', copyId: COPY_ID, createdAt: at, sender: { name: 'Robin Vale' }, changes },
    KEY,
  );
  return new TextEncoder().encode(text);
}

const file = () => signedFile([rename(1, 'coat', 'Wool coat', 'Pea coat'), rename(2, 'cam', 'Alexa', 'Alexa Mini')]);

beforeEach(async () => {
  setLocale('en');
  folder = makeTestFolder();
  project = await createProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
  const coat: Props = { name: 'Pea coat', department: 'wardrobe', quantity: 1, source: 'owned' };
  const cam: Props = { name: 'Alexa Mini', department: 'camera', quantity: 1, source: 'owned' };
  await apply(project.file, [
    { kind: 'create', record: { id: 'coat', type: 'gear_item', parentId: project.projectId, sortKey: 'a', props: coat } },
    { kind: 'create', record: { id: 'cam', type: 'gear_item', parentId: project.projectId, sortKey: 'b', props: cam } },
  ]);
  const [made] = (await log(project.file)).slice(-1);
  const madeAt = new Date(Date.parse(made?.timestamp ?? '')).toISOString();
  const copies = { format: 1, copies: [{ copy_id: COPY_ID, departments: ['wardrobe'], made_at: madeAt, made_by: null, key: KEY, revoked_at: null, made: true }] };
  await project.file.tx([{ sql: "INSERT INTO meta (id, key, value, created_at, updated_at) VALUES ('m-copies', ?, ?, 't', 't')", params: [COPIES_META_KEY, JSON.stringify(copies)] }]);
  await setCopyTrust(project.file, COPY_ID, true);
});

afterEach(async () => {
  setLocale('en');
  await projectStore.getState().close();
  folder.remove();
});

const statuses = () =>
  Object.values(projectStore.getState().records)
    .filter((r) => r.type === 'suggestion')
    .sort((a, b) => (a.sortKey < b.sortKey ? -1 : 1))
    .map((r) => r.props.status);

/** Runs `before` once, just before the bring-in's own transaction (the one holding the trust guard). */
function justBeforeTheWrite(before: () => Promise<void>): () => void {
  const target = project.file;
  const tx = target.tx.bind(target);
  let done = false;
  target.tx = async (statements: readonly Statement[]) => {
    if (!done && statements.some((s) => s.params?.some((p) => typeof p === 'string' && p.startsWith('trust-guard-')))) {
      done = true;
      await before();
    }
    return tx(statements);
  };
  return () => {
    target.tx = tx;
  };
}

describe('a trusted copy’s file, brought in by hand (D.5b)', () => {
  it('applies the clean change in the step, leaves the one outside the scope to review, and says so', async () => {
    await projectStore.getState().open(project);
    const outcome = await bringInBytes(project, await file());
    expect(outcomeWords(outcome)).toBe('Brought in 2 changes from the Wardrobe copy: 1 applied, 1 to review.');
    expect(statuses()).toEqual(['approved', 'pending']);
    expect(projectStore.getState().records.coat?.props.name).toBe('Wool coat');
    setLocale('es');
    expect(outcomeWords(outcome)).toBe('Se incorporaron 2 cambios de la copia de Vestuario: 1 aplicado, 1 para revisar.');
    // One ⌘Z takes the whole file back.
    await projectStore.getState().undo();
    expect(statuses()).toEqual([]);
    expect(projectStore.getState().records.coat?.props.name).toBe('Pea coat');
  });

  it('brings the file in untrusted, nothing applied, when trust stops between the read and the write', async () => {
    await projectStore.getState().open(project);
    const restore = justBeforeTheWrite(() => setCopyTrust(project.file, COPY_ID, false).then(() => undefined));
    const outcome = await bringInBytes(project, await file());
    restore();
    expect(outcomeWords(outcome)).toBe('Brought in 2 changes from the Wardrobe copy.');
    expect(statuses()).toEqual(['pending', 'pending']);
    expect(projectStore.getState().records.coat?.props.name).toBe('Pea coat');
    expect(projectStore.getState().saveFailed).toBeNull();
  });

  it('refuses the file, nothing written, when the copy is revoked between the read and the write', async () => {
    await projectStore.getState().open(project);
    const restore = justBeforeTheWrite(async () => {
      await project.file.tx([{ sql: "UPDATE meta SET value = json_set(value, '$.copies[0].revoked_at', ?) WHERE key = ?", params: ['2026-12-10T08:00:00.000Z', COPIES_META_KEY] }]);
    });
    const outcome = await bringInBytes(project, await file());
    restore();
    expect(outcome.kind).toBe('refused');
    expect(statuses()).toEqual([]);
    expect(projectStore.getState().records.coat?.props.name).toBe('Pea coat');
  });
});
