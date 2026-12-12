import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { COPIES_META_KEY } from '../model/copyKeys';
import type { Props, SbdRecord } from '../model/record';
import { NO_SLATE_NUMBERS } from '../model/shotNumbers';
import { copiesOf } from '../storage/departmentCopy';
import { nodeDriver } from '../storage/nodeDriver';
import { createProject, type Project } from '../storage/project';
import { readSignedChangeFile, writeSignedChangeFile, type SignedBody } from '../storage/signedChangeFile';
import { makeTestFolder, type TestFolder } from '../storage/testFolder';
import { bringInAnyChangeFile, copyBringInChanges, createIdsOf, heldSince, trustedBringIn } from './copyBringIn';
import { apply, loadRecords, log, setCopyTrust } from './ops';

// A trusted Camera copy's plan changes (D.5b review): the dry run written in place must read what the earlier changes of
// the file left, in every reader the review reaches (the plan's camera and blocking readings keep their own per-records
// maps). A camera given a frame, then shown on it; a mark renumbered, then another given its old place. Each pinned equal
// to a dry run with a new records object per change, and written. Made-up names: Harbor Lights, Robin Vale.

const KEY = Buffer.from(Array.from({ length: 32 }, (_, i) => (i * 13 + 5) % 256)).toString('base64url');
const CAMERA_COPY = '1a2b3c4d-0000-4000-8000-00000000c001';
const at = '2026-12-09T08:00:00.000Z';
const group = (n: number) => `${String(n).padStart(8, '0')}-3333-4333-8333-333333333333`;
const box = { x: 1, y: 1, width: 0.4, height: 0.4, rotation: 0 };

type Op = SignedBody['changes'][number]['ops'][number];

let folder: TestFolder;
let project: Project;
let projectId: string;
let madeAt = '';

beforeEach(async () => {
  folder = makeTestFolder();
  project = await createProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
  projectId = project.projectId;
  const make = (id: string, type: SbdRecord['type'], parentId: string, props: Props, sortKey = 'a') => ({ kind: 'create' as const, record: { id, type, parentId, sortKey, props } });
  await apply(project.file, [
    make('sc1', 'scene', projectId, { number: '1', name: 'PIER' }),
    make('st1', 'setup', 'sc1', { name: '' }),
    make('sp1', 'plan', 'st1', { kind: 'setup', name: '' }),
    make('f1', 'shot', 'sc1', { number: '1A', status: 'need', setup_id: 'st1' }, 'b'),
    make('f2', 'shot', 'sc1', { number: '1B', status: 'need', setup_id: 'st1' }, 'c'),
    make('cam', 'plan_item', 'sp1', { kind: 'camera', icon: 'camera/sticks', ...box }, 'b'),
    make('camB', 'plan_item', 'sp1', { kind: 'camera', icon: 'camera/camera', shot_ids: ['f1'], ...box }, 'c'),
    make('m1', 'plan_item', 'sp1', { kind: 'mark', icon: 'cast/next-position', camera_id: 'cam', order: 'V', ...box }, 'd'),
    make('m2', 'plan_item', 'sp1', { kind: 'mark', icon: 'cast/next-position', camera_id: 'cam', order: 'W', ...box }, 'e'),
  ]);
  const [setup] = (await log(project.file)).slice(-1);
  madeAt = new Date(Date.parse(setup?.timestamp ?? '')).toISOString();
  const copies = { format: 1, copies: [{ copy_id: CAMERA_COPY, departments: ['camera'], made_at: madeAt, made_by: null, key: KEY, revoked_at: null, made: true }] };
  await project.file.tx([{ sql: "INSERT INTO meta (id, key, value, created_at, updated_at) VALUES ('m-copies', ?, ?, 't', 't')", params: [COPIES_META_KEY, JSON.stringify(copies)] }]);
  await setCopyTrust(project.file, CAMERA_COPY, true);
});

afterEach(async () => {
  await project.close().catch(() => undefined);
  folder.remove();
});

const records = async (): Promise<Record<string, SbdRecord>> => Object.fromEntries((await loadRecords(project.file)).map((r) => [r.id, r]));
const update = (id: string, props: Props, before: Props): Op => ({ kind: 'update', target: { id, type: 'plan_item', label: '', updated_at: at }, data: { props, before } });

async function signed(ops: Op[][]): Promise<Uint8Array> {
  const body: SignedBody = {
    id: '9e0f3c52-5a0e-4c47-9a7e-000000000001',
    projectId,
    projectName: 'Harbor Lights',
    copyId: CAMERA_COPY,
    createdAt: at,
    sender: { name: 'Robin Vale' },
    changes: ops.map((list, n) => ({ group: group(n + 1), at, author: 'Robin Vale', ops: list })),
  };
  return new TextEncoder().encode(await writeSignedChangeFile(body, KEY));
}

/** The dry run written in place and with a new object per change: equal, and how many it applied. */
async function pinned(bytes: Uint8Array): Promise<number> {
  const read = await readSignedChangeFile(bytes, projectId, await copiesOf(project.file));
  if (!read.ok) throw new Error('Not read.');
  const now = await records();
  const base = copyBringInChanges(now, projectId, read.file, ['camera'], await heldSince(project.file, madeAt, createIdsOf(read.file)));
  const decision = { by: 'Robin Vale', slate: NO_SLATE_NUMBERS };
  const inPlace = trustedBringIn(now, projectId, base, decision);
  expect(inPlace).toEqual(trustedBringIn(now, projectId, base, decision, { incremental: false }));
  return inPlace.applied;
}

describe('a trusted Camera copy’s plan changes, worked out in place (D.5b review)', () => {
  it('gives the camera a frame, then shows it on that frame: both applied and written', async () => {
    const file = await signed([[update('cam', { shot_ids: ['f1', 'f2'] }, {})], [update('cam', { shown_shot_id: 'f2' }, {})]]);
    expect(await pinned(file)).toBe(2);
    const done = await bringInAnyChangeFile(project.file, projectId, file, { author: 'Robin Vale' });
    expect(done).toMatchObject({ ok: true, broughtIn: { applied: 2 } });
    const now = await records();
    expect(now.cam?.props.shot_ids).toEqual(['f1', 'f2']);
    expect(now.cam?.props.shown_shot_id).toBe('f2');
    expect(now.camB?.props.shot_ids).toBeUndefined();
  });

  it('renumbers a mark, then gives another mark its old place: both applied', async () => {
    const file = await signed([[update('m1', { order: 'Z' }, { order: 'V' })], [update('m2', { order: 'V' }, { order: 'W' })]]);
    expect(await pinned(file)).toBe(2);
    await bringInAnyChangeFile(project.file, projectId, file, { author: 'Robin Vale' });
    const now = await records();
    expect([now.m1?.props.order, now.m2?.props.order]).toEqual(['Z', 'V']);
  });

  it('gives a mark the place another still holds: left for review, in place as fresh', async () => {
    const file = await signed([[update('m1', { order: 'Y' }, { order: 'V' })], [update('m2', { order: 'Y' }, { order: 'W' })]]);
    expect(await pinned(file)).toBe(1);
  });
});
