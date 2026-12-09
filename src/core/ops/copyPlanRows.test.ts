import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setLocale } from '../i18n';
import { COPIES_META_KEY } from '../model/copyKeys';
import type { Props, SbdRecord } from '../model/record';
import { proposedChange, reviewSuggestion } from '../model/suggestion';
import { departmentRow, DEPARTMENT_ROWS, scopeType, scopeWords } from '../model/suggestionScope';
import { copiesOf } from '../storage/departmentCopy';
import { nodeDriver } from '../storage/nodeDriver';
import { createProject, type Project } from '../storage/project';
import { writeSignedChangeFile, type SignedBody } from '../storage/signedChangeFile';
import { makeTestFolder, type TestFolder } from '../storage/testFolder';
import { bringInAnyChangeFile, copyHolds } from './copyBringIn';
import { apply, loadRecords, log } from './ops';
import { applySuggestion } from './suggestions';

// The plan layer row (D.3b; docs/SBD_FORMAT.md, "What a department may change (D.3)"): a department's plan items, those of
// its own layers in a setup's plan, brought in from its copy's signed file and applied through the plan's own edits. The
// room, the blocking, another department's layer, an item with no layer, cast and client are outside; an item that moved
// into the layer since the copy was made is outside too, as the copy held it. Made-up project and people: Harbor Lights,
// Robin Vale.

const keyOf = (seed: number) => Buffer.from(Array.from({ length: 32 }, (_, i) => (i * 11 + seed) % 256)).toString('base64url');
const CAMERA_COPY = '1a2b3c4d-0000-4000-8000-00000000c001';
const GRIP_COPY = '1a2b3c4d-0000-4000-8000-00000000c002';
const ART_COPY = '1a2b3c4d-0000-4000-8000-00000000c003';
const CAST_COPY = '1a2b3c4d-0000-4000-8000-00000000c004';
const CAMERA_KEY = keyOf(1);
const GRIP_KEY = keyOf(2);
const ART_KEY = keyOf(3);
const CAST_KEY = keyOf(4);
const NEW_LIGHT = '0a1b0000-0000-4000-8000-0000000000a1';

const at = '2026-12-09T08:00:00.000Z';
const group = (n: number) => `${String(n).padStart(8, '0')}-2222-4222-8222-222222222222`;

type Op = SignedBody['changes'][number]['ops'][number];

let folder: TestFolder;
let project: Project;
let projectId: string;
let madeAt = '';

const box = { x: 1, y: 1, width: 0.4, height: 0.4, rotation: 0 };

beforeEach(async () => {
  setLocale('en');
  folder = makeTestFolder();
  project = await createProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
  projectId = project.projectId;
  const make = (id: string, type: SbdRecord['type'], parentId: string, props: Props, sortKey = 'a') => ({ kind: 'create' as const, record: { id, type, parentId, sortKey, props } });
  await apply(project.file, [
    make('sc1', 'scene', projectId, { number: '1', name: 'PIER' }),
    make('st1', 'setup', 'sc1', { name: '' }),
    make('room', 'plan', projectId, { kind: 'room', name: 'Pier' }),
    make('block', 'plan', 'sc1', { kind: 'blocking', name: '' }),
    make('sp1', 'plan', 'st1', { kind: 'setup', name: '' }),
    make('cam', 'plan_item', 'sp1', { kind: 'camera', icon: 'camera/sticks', ...box }, 'b'),
    make('sofa', 'plan_item', 'sp1', { kind: 'icon', icon: 'set-art/sofa', ...box, width: 2, height: 0.9 }, 'c'),
    make('boom', 'plan_item', 'sp1', { kind: 'icon', icon: 'sound/boom', ...box }, 'd'),
    make('odd', 'plan_item', 'sp1', { kind: 'icon', icon: 'misc/thing', ...box }, 'e'),
    make('kit', 'plan_item', 'sp1', { kind: 'icon', icon: 'production/first-aid', ...box }, 'f'),
    make('roomsofa', 'plan_item', 'room', { kind: 'icon', icon: 'set-art/sofa', ...box, width: 2, height: 0.9 }, 'b'),
    make('mark', 'plan_item', 'block', { kind: 'mark', icon: 'cast/cast-mark', ...box }, 'b'),
  ]);
  const [setup] = (await log(project.file)).slice(-1);
  madeAt = new Date(Date.parse(setup?.timestamp ?? '')).toISOString();
  const entry = (copyId: string, key: string, departments: string[]) => ({ copy_id: copyId, departments, made_at: madeAt, made_by: null, key, revoked_at: null, made: true });
  const copies = { format: 1, copies: [entry(CAMERA_COPY, CAMERA_KEY, ['camera']), entry(GRIP_COPY, GRIP_KEY, ['grip-electric']), entry(ART_COPY, ART_KEY, ['art']), entry(CAST_COPY, CAST_KEY, ['cast', 'client'])] };
  await project.file.tx([{ sql: "INSERT INTO meta (id, key, value, created_at, updated_at) VALUES ('m-copies', ?, ?, 't', 't')", params: [COPIES_META_KEY, JSON.stringify(copies)] }]);
});

afterEach(async () => {
  await project.close().catch(() => undefined);
  folder.remove();
});

const records = async (): Promise<Record<string, SbdRecord>> => Object.fromEntries((await loadRecords(project.file)).map((r) => [r.id, r]));
const suggestions = async (): Promise<SbdRecord[]> =>
  (await loadRecords(project.file)).filter((r) => r.type === 'suggestion').sort((a, b) => (a.sortKey < b.sortKey ? -1 : 1));

const move = (id: string, props: Props, before: Props): Op => ({ kind: 'update', target: { id, type: 'plan_item', label: '', updated_at: at }, data: { props, before } });

/** A copy's file of one change, signed as its Send my changes… signs one, brought into Harbor Lights. */
async function bring(copyId: string, key: string, ops: Op[]) {
  const body: SignedBody = { id: '9e0f3c52-5a0e-4c47-9a7e-000000000001', projectId, projectName: 'Harbor Lights', copyId, createdAt: at, sender: { name: 'Robin Vale' }, changes: [{ group: group(1), at, author: 'Robin Vale', ops }] };
  const done = await bringInAnyChangeFile(project.file, projectId, new TextEncoder().encode(await writeSignedChangeFile(body, key)), { author: 'Kevin' });
  expect(done.ok).toBe(true);
  return suggestions();
}

describe('a department’s plan items in a setup’s plan', () => {
  it('lets camera move its camera, and grip and electric add a light, each applied through the plan’s own edits', async () => {
    const [moved] = await bring(CAMERA_COPY, CAMERA_KEY, [move('cam', { x: 2.5, y: 3 }, { x: 1, y: 1 })]);
    expect(moved?.props.scope).toBe('department:camera');
    expect((await applySuggestion(project.file, projectId, moved?.id ?? '')).applied).toBe(true);
    expect((await records()).cam?.props).toMatchObject({ kind: 'camera', icon: 'camera/sticks', x: 2.5, y: 3, width: 0.4 });

    const light: Op = {
      kind: 'create',
      target: { id: NEW_LIGHT, type: 'plan_item', label: '' },
      data: { type: 'plan_item', parent_id: 'sp1', after_id: null, props: { kind: 'light', icon: 'lighting/fresnel', x: 0, y: 0, width: 0.31, height: 0.4, rotation: 0 } },
    };
    const all = await bring(GRIP_COPY, GRIP_KEY, [light]);
    const made = all.find((s) => s.props.target_id === NEW_LIGHT);
    expect(made?.props.scope).toBe('department:grip-electric');
    expect((await applySuggestion(project.file, projectId, made?.id ?? '')).applied).toBe(true);
    const now = await records();
    expect(now[NEW_LIGHT]).toMatchObject({ type: 'plan_item', parentId: 'sp1', trashedAt: null, props: { kind: 'light', icon: 'lighting/fresnel' } });
    // At the front of the setup's plan, as the Library places an item.
    expect((now[NEW_LIGHT]?.sortKey ?? '') > (now.kit?.sortKey ?? '')).toBe(true);
  });

  it('lets art move a set piece placed in a setup’s plan', async () => {
    const [moved] = await bring(ART_COPY, ART_KEY, [move('sofa', { x: 4, rotation: 90 }, { x: 1, rotation: 0 })]);
    expect(moved?.props.scope).toBe('department:art');
    expect((await applySuggestion(project.file, projectId, moved?.id ?? '')).applied).toBe(true);
    expect((await records()).sofa?.props).toMatchObject({ x: 4, rotation: 90 });
  });

  it('trashes a camera with its later positions, as the plan’s Delete does', async () => {
    await apply(project.file, [{ kind: 'create', record: { id: 'cammark', type: 'plan_item', parentId: 'sp1', sortKey: 'g', props: { kind: 'mark', icon: 'cast/next-position', camera_id: 'cam', order: 'V', ...box } } }]);
    const [trash] = await bring(CAMERA_COPY, CAMERA_KEY, [{ kind: 'trash', target: { id: 'cam', type: 'plan_item', label: '', updated_at: at } }]);
    expect(trash?.props.scope).toBe('department:camera');
    expect((await applySuggestion(project.file, projectId, trash?.id ?? '')).applied).toBe(true);
    const now = await records();
    expect(now.cam?.trashedAt).not.toBeNull();
    expect(now.cammark?.trashedAt).not.toBeNull();
  });

  it('refuses a value the plan can’t read, as every plan edit does', async () => {
    const [far] = await bring(CAMERA_COPY, CAMERA_KEY, [move('cam', { x: 1e9 }, { x: 1 })]);
    expect(far?.props.scope).toBe('department:camera');
    const review = reviewSuggestion(await records(), projectId, far?.id ?? '');
    expect(review?.canApply).toBe(false);
    expect(review?.flags).toContainEqual({ kind: 'invalid', field: 'x', problem: 'range' });
  });
});

describe('what a department’s plan row never reaches', () => {
  const outside = async (copyId: string, key: string, op: Op) => {
    const [made] = await bring(copyId, key, [op]);
    expect(made?.props.scope, JSON.stringify(op.target)).toBe('outside');
    expect(reviewSuggestion(await records(), projectId, made?.id ?? '')?.canApply).toBe(false);
  };

  it('refuses any item in a room’s plan, even art’s own set piece', async () => {
    await outside(ART_COPY, ART_KEY, move('roomsofa', { x: 3 }, { x: 1 }));
  });

  it('refuses a cast mark in the blocking, for camera and for cast', async () => {
    await outside(CAMERA_COPY, CAMERA_KEY, move('mark', { x: 3 }, { x: 1 }));
    await outside(CAST_COPY, CAST_KEY, move('mark', { x: 3 }, { x: 1 }));
  });

  it('refuses another department’s layer, and an item with no layer', async () => {
    await outside(CAMERA_COPY, CAMERA_KEY, move('boom', { x: 3 }, { x: 1 }));
    await outside(CAMERA_COPY, CAMERA_KEY, move('sofa', { x: 3 }, { x: 1 }));
    await outside(CAMERA_COPY, CAMERA_KEY, move('odd', { x: 3 }, { x: 1 }));
    await outside(ART_COPY, ART_KEY, move('odd', { x: 3 }, { x: 1 }));
  });

  it('refuses an icon changed into another layer: the item as the change would leave it isn’t the department’s', async () => {
    const [changed] = await bring(ART_COPY, ART_KEY, [move('sofa', { icon: 'camera/sticks' }, { icon: 'set-art/sofa' })]);
    // Art's set piece as stored, so read under art's row, where the change is refused.
    expect(changed?.props.scope).toBe('department:art');
    const review = reviewSuggestion(await records(), projectId, changed?.id ?? '');
    expect(review?.canApply).toBe(false);
    expect(review?.flags).toContainEqual({ kind: 'outside_scope', what: 'record', name: 'plan_item' });
    // A camera made a light is refused the same way.
    const [light] = (await bring(CAMERA_COPY, CAMERA_KEY, [move('cam', { kind: 'light' }, { kind: 'camera' })])).filter((s) => s.props.target_id === 'cam');
    expect(reviewSuggestion(await records(), projectId, light?.id ?? '')?.flags).toContainEqual({ kind: 'outside_scope', what: 'record', name: 'plan_item' });
  });

  it('refuses a reparent to another plan, which no row holds', async () => {
    const recs = await records();
    const row = departmentRow('camera');
    const reorder = proposedChange(recs, projectId, { kind: 'reorder', targetId: 'cam', targetType: 'plan_item', targetUpdatedAt: null, data: { kind: 'reorder', parentId: 'room', afterId: null } }, row);
    expect(reorder.flags).toContainEqual({ kind: 'outside_scope', what: 'kind', name: 'reorder' });
    const parent = proposedChange(
      recs,
      projectId,
      { kind: 'update', targetId: 'cam', targetType: 'plan_item', targetUpdatedAt: null, data: { kind: 'update', props: new Map([['parent_id', 'room']]), before: new Map() } },
      row,
    );
    expect(parent.flags).toContainEqual({ kind: 'outside_scope', what: 'field', name: 'parent_id' });
    // A create made in a room's plan, or in the blocking, is no department's either.
    for (const planId of ['room', 'block']) {
      const create = proposedChange(
        recs,
        projectId,
        { kind: 'create', targetId: null, targetType: 'plan_item', targetUpdatedAt: null, createId: NEW_LIGHT, data: { kind: 'create', type: 'plan_item', parentId: planId, afterId: null, props: new Map(Object.entries({ kind: 'camera', ...box })) } },
        row,
      );
      expect(create.flags, planId).toContainEqual({ kind: 'outside_scope', what: 'record', name: 'plan_item' });
    }
  });

  it('gives cast and client no plan items, and every other department with a layer its own', () => {
    expect(scopeType(departmentRow('cast'), 'plan_item')).toBeNull();
    expect(scopeType(departmentRow('client'), 'plan_item')).toBeNull();
    for (const d of ['wardrobe', 'hmu', 'direction', 'post'] as const) expect(scopeType(departmentRow(d), 'plan_item'), d).toBeNull();
    for (const d of ['camera', 'grip-electric', 'art', 'sound', 'production'] as const) expect(scopeType(departmentRow(d), 'plan_item'), d).not.toBeNull();
  });

  it('reads an item moved into the layer after the copy was made as outside: as the copy held it', async () => {
    // First aid (production's) made a camera's sticks after the copy was made: the copy held it as production's.
    await apply(project.file, [{ kind: 'update', id: 'kit', set: { icon: 'camera/sticks' } }], { author: 'Kevin' });
    await outside(CAMERA_COPY, CAMERA_KEY, move('kit', { x: 3 }, { x: 1 }));
    // An item made in the project since is no copy's either.
    await apply(project.file, [{ kind: 'create', record: { id: 'cam2', type: 'plan_item', parentId: 'sp1', sortKey: 'h', props: { kind: 'camera', ...box } } }], { author: 'Kevin' });
    await outside(CAMERA_COPY, CAMERA_KEY, move('cam2', { x: 3 }, { x: 1 }));
  });

  it('lets a light the copy made, applied here, be changed later by the same copy', async () => {
    const light: Op = {
      kind: 'create',
      target: { id: NEW_LIGHT, type: 'plan_item', label: '' },
      data: { type: 'plan_item', parent_id: 'sp1', after_id: null, props: { kind: 'light', ...box } },
    };
    const [made] = await bring(GRIP_COPY, GRIP_KEY, [light]);
    expect((await applySuggestion(project.file, projectId, made?.id ?? '')).applied).toBe(true);
    const body: SignedBody = {
      id: '9e0f3c52-5a0e-4c47-9a7e-000000000002',
      projectId,
      projectName: 'Harbor Lights',
      copyId: GRIP_COPY,
      createdAt: at,
      sender: { name: 'Robin Vale' },
      changes: [{ group: group(2), at, author: 'Robin Vale', ops: [move(NEW_LIGHT, { watts: 650 }, {})] }],
    };
    await bringInAnyChangeFile(project.file, projectId, new TextEncoder().encode(await writeSignedChangeFile(body, GRIP_KEY)), { author: 'Kevin' });
    const later = (await suggestions()).find((s) => s.props.copy_group === group(2));
    expect(later?.props.scope).toBe('department:grip-electric');
    expect((await applySuggestion(project.file, projectId, later?.id ?? '')).applied).toBe(true);
    expect((await records())[NEW_LIGHT]?.props.watts).toBe(650);
  });
});

describe('the plan row in words', () => {
  it('lists plan items in its layers for each department that has one, in English and Spanish', () => {
    expect(scopeWords(departmentRow('camera')).lines.at(-1)).toMatch(/^Plan items \(only those in Camera’s layers, in a setup’s plan\): add, change and move to the Trash\. Fields: kind, /);
    expect(scopeWords(departmentRow('wardrobe')).lines.some((line) => line.startsWith('Plan items'))).toBe(false);
    setLocale('es');
    expect(scopeWords(departmentRow('art')).lines.at(-1)).toMatch(/^Elementos del plano \(solo los de las capas de Arte, en el plano de un emplazamiento\)/);
    for (const row of Object.values(DEPARTMENT_ROWS)) for (const line of scopeWords(row).lines) expect(line).not.toMatch(/suggestionScope\.|history\.field\.|\{/);
  });

  it('reads both switches on for a copy listed without them', async () => {
    const held = copyHolds(await copiesOf(project.file), CAMERA_COPY);
    expect(held).toMatchObject({ ok: true, switches: { leaveOutContacts: true, leaveOutText: true } });
  });
});
