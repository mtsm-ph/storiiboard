import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setLocale } from '../i18n';
import { COPIES_META_KEY } from '../model/copyKeys';
import type { Props, SbdRecord } from '../model/record';
import { proposedChange, reviewFlagWords, reviewSuggestion } from '../model/suggestion';
import { departmentRow, DEPARTMENT_ROWS, scopeType, scopeWords } from '../model/suggestionScope';
import { copiesOf } from '../storage/departmentCopy';
import { nodeDriver } from '../storage/nodeDriver';
import { createProject, type Project } from '../storage/project';
import { writeSignedChangeFile, type SignedBody } from '../storage/signedChangeFile';
import { makeTestFolder, type TestFolder } from '../storage/testFolder';
import { assignFrameChanges } from '../model/planCamera';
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
const wall = { kind: 'wall', x: 0, y: 0, width: 4, height: 0.1, rotation: 0 };
const door = (wallId: string) => ({ kind: 'door', wall_id: wallId, along_m: 1, width_m: 0.9, hinge: 'start', swing: 'left' });
// Ids a copy's create may name (lowercase UUIDs).
const MARK_M = '0a1b0000-0000-4000-8000-0000000000b1';
const OLD_LIGHT = '0a1b0000-0000-4000-8000-0000000000b2';
const OLD_GEAR = '0a1b0000-0000-4000-8000-0000000000b3';
const CAM_R = '0a1b0000-0000-4000-8000-0000000000b4';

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
    make('cammark', 'plan_item', 'sp1', { kind: 'mark', icon: 'cast/next-position', camera_id: 'cam', order: 'V', ...box }, 'g'),
    // D.3b review: a second setup with its own plan and camera; a second plan of Setup 1 that the plan view doesn't read;
    // frames of each setup; a second camera of Setup 1 holding 1A; walls and doors of Setup 1 and the room; north.
    make('st2', 'setup', 'sc1', { name: '' }, 'b'),
    make('sp2', 'plan', 'st2', { kind: 'setup', name: '' }),
    make('sp1b', 'plan', 'st1', { kind: 'setup', name: '' }, 'b'),
    make('f1', 'shot', 'sc1', { number: '1A', status: 'need', setup_id: 'st1' }, 'b'),
    make('f2', 'shot', 'sc1', { number: '1B', status: 'need', setup_id: 'st1' }, 'c'),
    make('f3', 'shot', 'sc1', { number: '1C', status: 'need', setup_id: 'st2' }, 'd'),
    make('camB', 'plan_item', 'sp1', { kind: 'camera', icon: 'camera/camera', shot_ids: ['f1'], ...box }, 'h'),
    make('cam2', 'plan_item', 'sp2', { kind: 'camera', icon: 'camera/camera', ...box }, 'b'),
    make('cammark2', 'plan_item', 'sp1', { kind: 'mark', icon: 'cast/next-position', camera_id: 'cam', order: 'W', ...box }, 'i'),
    make(MARK_M, 'plan_item', 'sp1', { kind: 'mark', icon: 'cast/next-position', camera_id: 'cam', order: 'X', ...box }, 'j'),
    make('swall', 'plan_item', 'sp1', wall, 'k'),
    make('swall2', 'plan_item', 'sp1', wall, 'l'),
    make('swall3', 'plan_item', 'sp1', wall, 'm'),
    make('sdoor3', 'plan_item', 'sp1', door('swall3'), 'n'),
    make('roomdoor', 'plan_item', 'room', door('swall2'), 'c'),
    make('roomwall', 'plan_item', 'room', wall, 'd'),
    make('snorth', 'plan_item', 'sp1', { kind: 'north', icon: 'production/north', ...box }, 'o'),
    make(OLD_LIGHT, 'plan_item', 'sp1', { kind: 'light', icon: 'lighting/fresnel', ...box }, 'p'),
    make(OLD_GEAR, 'gear_item', projectId, { name: 'Old flag', department: 'grip-electric', quantity: 1, source: 'owned' }, 'a'),
    make('body1', 'gear_item', projectId, { name: 'Alexa', department: 'camera', kind: 'camera_body', camera_letter: 'A', quantity: 1, source: 'owned' }, 'b'),
    // Round 2: a camera to bring back, a mark of Setup 1's second camera, a light and grip's own stand.
    make(CAM_R, 'plan_item', 'sp1', { kind: 'camera', icon: 'camera/camera', ...box }, 'r'),
    make('bmark', 'plan_item', 'sp1', { kind: 'mark', icon: 'cast/next-position', camera_id: 'camB', order: 'V', ...box }, 's'),
    make('slight', 'plan_item', 'sp1', { kind: 'light', icon: 'lighting/fresnel', ...box }, 't'),
    make('cstand', 'gear_item', projectId, { name: 'C-stand', department: 'grip-electric', quantity: 4, source: 'owned' }, 'd'),
    make('lens1', 'gear_item', projectId, { name: 'Prime 50', department: 'camera', kind: 'lens', focal_min_mm: 50, focal_max_mm: 50, quantity: 1, source: 'owned' }, 'c'),
  ]);
  // In the Trash already when the copies are made (review M4).
  await apply(project.file, [
    { kind: 'trash', id: OLD_LIGHT },
    { kind: 'trash', id: OLD_GEAR },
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
/** Each file a change of its own (a group the project hasn't seen), so every bring-in adds what it holds. */
let sent = 0;

async function bring(copyId: string, key: string, ops: Op[]) {
  sent += 1;
  const id = `9e0f3c52-5a0e-4c47-9a7e-${String(sent).padStart(12, '0')}`;
  const body: SignedBody = { id, projectId, projectName: 'Harbor Lights', copyId, createdAt: at, sender: { name: 'Robin Vale' }, changes: [{ group: group(100 + sent), at, author: 'Robin Vale', ops }] };
  const done = await bringInAnyChangeFile(project.file, projectId, new TextEncoder().encode(await writeSignedChangeFile(body, key)), { author: 'Kevin' });
  expect(done.ok).toBe(true);
  // This file's suggestions only.
  return (await suggestions()).filter((s) => s.props.change_file_id === id);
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
    // A camera's kind is given on a create only (review H3): made a light, it is outside the scope.
    const [light] = (await bring(CAMERA_COPY, CAMERA_KEY, [move('cam', { kind: 'light' }, { kind: 'camera' })])).filter((s) => s.props.target_id === 'cam');
    expect(reviewSuggestion(await records(), projectId, light?.id ?? '')?.flags).toContainEqual({ kind: 'outside_scope', what: 'field', name: 'kind' });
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
    await apply(project.file, [{ kind: 'create', record: { id: 'cam9', type: 'plan_item', parentId: 'sp1', sortKey: 'z', props: { kind: 'camera', ...box } } }], { author: 'Kevin' });
    await outside(CAMERA_COPY, CAMERA_KEY, move('cam9', { x: 3 }, { x: 1 }));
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

describe('D.3b review: what a plan item’s change can’t reach', () => {
  const trash = (id: string): Op => ({ kind: 'trash', target: { id, type: 'plan_item', label: '', updated_at: at } });
  const flagsOf = async (id: string | undefined) => reviewSuggestion(await records(), projectId, id ?? '')?.flags ?? [];
  const outsideRecord = { kind: 'outside_scope', what: 'record', name: 'plan_item' };
  const live = async (...ids: string[]) => {
    const now = await records();
    for (const id of ids) expect(now[id]?.trashedAt, id).toBeNull();
  };

  it('H1: refuses a camera’s Trash that would take a mark added since the copy was made; nothing is trashed', async () => {
    await apply(project.file, [{ kind: 'create', record: { id: 'late', type: 'plan_item', parentId: 'sp1', sortKey: 'q', props: { kind: 'mark', icon: 'cast/next-position', camera_id: 'cam', order: 'Y', ...box } } }]);
    const [made] = await bring(CAMERA_COPY, CAMERA_KEY, [trash('cam')]);
    expect(made?.props.scope).toBe('outside');
    expect((await applySuggestion(project.file, projectId, made?.id ?? '')).applied).toBe(false);
    await live('cam', 'late', 'cammark');
  });

  it('H1: refuses it too when the mark is added after the change came in', async () => {
    const [made] = await bring(CAMERA_COPY, CAMERA_KEY, [trash('cam')]);
    expect(made?.props.scope).toBe('department:camera');
    await apply(project.file, [{ kind: 'create', record: { id: 'late', type: 'plan_item', parentId: 'sp1', sortKey: 'q', props: { kind: 'mark', icon: 'cast/next-position', camera_id: 'cam', order: 'Y', ...box } } }]);
    expect(await flagsOf(made?.id)).toContainEqual(outsideRecord);
    expect((await applySuggestion(project.file, projectId, made?.id ?? '')).applied).toBe(false);
    await live('cam', 'late');
  });

  it('H1: refuses a wall’s Trash that would take a door added since, or a door of the room’s (Scenario B); takes its own door', async () => {
    await apply(project.file, [{ kind: 'create', record: { id: 'latedoor', type: 'plan_item', parentId: 'sp1', sortKey: 'q', props: door('swall') } }]);
    const [added] = await bring(ART_COPY, ART_KEY, [trash('swall')]);
    expect(added?.props.scope).toBe('outside');
    const room = (await bring(ART_COPY, ART_KEY, [trash('swall2')])).find((s) => s.props.target_id === 'swall2');
    expect(room?.props.scope).toBe('outside');
    for (const s of [added, room]) expect((await applySuggestion(project.file, projectId, s?.id ?? '')).applied).toBe(false);
    await live('swall', 'latedoor', 'swall2', 'roomdoor');
    // A wall and its door both held as the copy held them: trashed together, as the plan's Delete does.
    const own = (await bring(ART_COPY, ART_KEY, [trash('swall3')])).find((s) => s.props.target_id === 'swall3');
    expect(own?.props.scope).toBe('department:art');
    expect((await applySuggestion(project.file, projectId, own?.id ?? '')).applied).toBe(true);
    const now = await records();
    expect([now.swall3?.trashedAt, now.sdoor3?.trashedAt].every((t) => t !== null)).toBe(true);
  });

  it('H2: refuses bringing a mark back from the Trash into another setup’s plan, on another camera', async () => {
    await apply(project.file, [{ kind: 'trash', id: MARK_M }]);
    const create: Op = {
      kind: 'create',
      target: { id: MARK_M, type: 'plan_item', label: '' },
      data: { type: 'plan_item', parent_id: 'sp2', after_id: null, props: { kind: 'mark', icon: 'cast/next-position', camera_id: 'cam2', order: 'X', ...box } },
    };
    const [made] = await bring(CAMERA_COPY, CAMERA_KEY, [create]);
    const review = reviewSuggestion(await records(), projectId, made?.id ?? '');
    expect(review?.canApply).toBe(false);
    expect(review?.flags).toContainEqual(outsideRecord);
    expect((await records())[MARK_M]?.trashedAt).not.toBeNull();
  });

  it('H3: an icon changes within its group, never across; kind never changes', async () => {
    const [within] = await bring(CAMERA_COPY, CAMERA_KEY, [move('cam', { icon: 'camera/dolly-track' }, { icon: 'camera/sticks' })]);
    expect((await applySuggestion(project.file, projectId, within?.id ?? '')).applied).toBe(true);
    expect((await records()).cam?.props.icon).toBe('camera/dolly-track');
    const row = departmentRow('camera');
    const update = (id: string, props: Record<string, unknown>) =>
      proposedChange(
        // A camera keeps its layer whatever icon it shows, so only the icon's own rule refuses this.
        recsNow,
        projectId,
        { kind: 'update', targetId: id, targetType: 'plan_item', targetUpdatedAt: null, data: { kind: 'update', props: new Map(Object.entries(props) as [string, never][]), before: new Map() } },
        row,
      ).flags;
    const recsNow = await records();
    expect(update('cam', { icon: 'lighting/fresnel' })).toContainEqual({ kind: 'invalid', field: 'icon', problem: 'choice' });
    expect(update('cam', { kind: 'icon' })).toContainEqual({ kind: 'outside_scope', what: 'field', name: 'kind' });
  });

  it('M1: links a frame through the Frames tile’s edit, taking it off the camera that had it; refuses another setup’s frame', async () => {
    const before = await records();
    const expected = assignFrameChanges(before, 'f1', 'cam');
    const [linked] = await bring(CAMERA_COPY, CAMERA_KEY, [move('cam', { shot_ids: ['f1'] }, {})]);
    expect((await applySuggestion(project.file, projectId, linked?.id ?? '')).applied).toBe(true);
    const now = await records();
    // Each record the tile's edit writes reads as that edit would leave it.
    for (const change of expected) {
      if (change.kind !== 'update') continue;
      const was = before[change.id]?.props ?? {};
      const want = Object.fromEntries(Object.entries({ ...was, ...change.set }).filter(([key]) => !(change.unset ?? []).includes(key)));
      expect(now[change.id]?.props, change.id).toEqual(want);
    }
    expect(now.cam?.props.shot_ids).toEqual(['f1']);
    expect(now.camB?.props.shot_ids).toBeUndefined();
    const [other] = await bring(CAMERA_COPY, CAMERA_KEY, [move('cam', { shot_ids: ['f1', 'f3'] }, { shot_ids: ['f1'] })]);
    expect(await flagsOf(other?.id)).toContainEqual({ kind: 'cant_apply', why: 'other_setup' });
  });

  it('M2, M3: a door’s wall and a mark’s camera in its own plan; no path, no north; a create only in the setup’s read plan, the setup live', async () => {
    const row = departmentRow('camera');
    const art = departmentRow('art');
    const recs = await records();
    const create = (r: typeof row, parentId: string, props: Record<string, unknown>) =>
      proposedChange(
        recs,
        projectId,
        { kind: 'create', targetId: null, targetType: 'plan_item', targetUpdatedAt: null, createId: NEW_LIGHT, data: { kind: 'create', type: 'plan_item', parentId, afterId: null, props: new Map(Object.entries(props) as [string, never][]) } },
        r,
      ).flags;
    expect(create(art, 'sp1', door('roomwall'))).toContainEqual({ kind: 'invalid', field: 'wall_id', problem: 'not_found' });
    expect(create(art, 'sp1', door('swall'))).toEqual([]);
    expect(create(row, 'sp1', { kind: 'mark', icon: 'cast/next-position', camera_id: 'cam2', ...box })).toContainEqual({ kind: 'invalid', field: 'camera_id', problem: 'not_found' });
    expect(create(row, 'sp1', { kind: 'path', camera_id: 'cam' })).toContainEqual({ kind: 'invalid', field: 'kind', problem: 'choice' });
    expect(create(art, 'sp1', { kind: 'north', icon: 'production/north', ...box })).toContainEqual({ kind: 'invalid', field: 'kind', problem: 'choice' });
    // Setup 1's second plan isn't the one its view reads.
    expect(create(row, 'sp1b', { kind: 'camera', ...box })).toContainEqual(outsideRecord);
    expect(create(row, 'sp2', { kind: 'camera', ...box })).toEqual([]);
    // North in a setup's plan is no department's, for an update too.
    const [north] = await bring(ART_COPY, ART_KEY, [move('snorth', { rotation: 90 }, { rotation: 0 })]);
    expect(north?.props.scope).toBe('outside');
    // A setup in the Trash takes no new item.
    await apply(project.file, [{ kind: 'trash', id: 'st2' }]);
    expect(
      proposedChange(
        await records(),
        projectId,
        { kind: 'create', targetId: null, targetType: 'plan_item', targetUpdatedAt: null, createId: NEW_LIGHT, data: { kind: 'create', type: 'plan_item', parentId: 'sp2', afterId: null, props: new Map(Object.entries({ kind: 'camera', ...box }) as [string, never][]) } },
        row,
      ).flags,
    ).toContainEqual(outsideRecord);
  });

  it('M4: never brings back what was in the Trash when the copy was made, a plan item or gear', async () => {
    const light: Op = { kind: 'create', target: { id: OLD_LIGHT, type: 'plan_item', label: '' }, data: { type: 'plan_item', parent_id: 'sp1', after_id: null, props: { kind: 'light', icon: 'lighting/fresnel', ...box } } };
    const gear: Op = {
      kind: 'create',
      target: { id: OLD_GEAR, type: 'gear_item', label: 'Old flag' },
      data: { type: 'gear_item', parent_id: projectId, after_id: null, props: { name: 'Old flag', department: 'grip-electric', quantity: 1, source: 'owned' } },
    };
    const made = await bring(GRIP_COPY, GRIP_KEY, [light, gear]);
    expect(made.map((s) => s.props.scope)).toEqual(['outside', 'outside']);
    for (const s of made) expect((await applySuggestion(project.file, projectId, s.id)).applied).toBe(false);
    const now = await records();
    expect([now[OLD_LIGHT]?.trashedAt, now[OLD_GEAR]?.trashedAt].every((t) => t !== null)).toBe(true);
  });

  it('L1: reads a mark as not held once its camera went to the Trash and back since the copy was made', async () => {
    await apply(project.file, [{ kind: 'trash', id: 'cam' }]);
    await apply(project.file, [{ kind: 'restore', id: 'cam' }]);
    const [made] = (await bring(CAMERA_COPY, CAMERA_KEY, [move('cammark2', { x: 3 }, { x: 1 })])).filter((s) => s.props.target_id === 'cammark2');
    expect(made?.props.scope).toBe('outside');
  });

  it('L2, L3: a body only a body, a lens only a lens; a wall never shorter than its door; a mark’s place never another’s of its owner', async () => {
    const recs = await records();
    // Changed since what the proposal saw (it names no before) is beside the point here: left out.
    const update = (r: ReturnType<typeof departmentRow>, id: string, props: Record<string, unknown>) =>
      proposedChange(recs, projectId, { kind: 'update', targetId: id, targetType: 'plan_item', targetUpdatedAt: null, data: { kind: 'update', props: new Map(Object.entries(props) as [string, never][]), before: new Map() } }, r).flags.filter(
        (flag) => flag.kind !== 'changed_since',
      );
    const camera = departmentRow('camera');
    expect(update(camera, 'cam', { body_id: 'lens1' })).toContainEqual({ kind: 'invalid', field: 'body_id', problem: 'not_found' });
    expect(update(camera, 'cam', { lens_id: 'body1' })).toContainEqual({ kind: 'invalid', field: 'lens_id', problem: 'not_found' });
    expect(update(camera, 'cam', { body_id: 'body1', lens_id: 'lens1' })).toEqual([]);
    expect(update(departmentRow('art'), 'swall3', { width: 1 })).toContainEqual({ kind: 'invalid', field: 'width', problem: 'range' });
    expect(update(departmentRow('art'), 'swall3', { width: 3 })).toEqual([]);
    expect(update(camera, 'cammark2', { order: 'V' })).toContainEqual({ kind: 'cant_apply', why: 'order_taken' });
    expect(update(camera, 'cammark2', { order: 'Z' })).toEqual([]);
  });

  it('L4: names each field once', () => {
    const line = scopeWords(departmentRow('camera')).lines.at(-1) ?? '';
    expect(line.match(/\bposition\b/g)).toHaveLength(1);
    expect(line.match(/\bwidth\b/g)).toHaveLength(1);
    setLocale('es');
    const es = scopeWords(departmentRow('camera')).lines.at(-1) ?? '';
    expect(es.match(/posición/g)).toHaveLength(1);
  });
});

describe('D.3b review, round 2', () => {
  const outsideRecord = { kind: 'outside_scope', what: 'record', name: 'plan_item' };
  const flagsOf = async (id: string | undefined) => reviewSuggestion(await records(), projectId, id ?? '')?.flags ?? [];
  const bringBack = (id: string, props: Record<string, unknown>): Op => ({
    kind: 'create',
    target: { id, type: 'plan_item', label: '' },
    data: { type: 'plan_item', parent_id: 'sp1', after_id: null, props: props as Props },
  });

  it('refuses a camera brought back as an icon, and a mark brought back as a camera', async () => {
    await apply(project.file, [{ kind: 'trash', id: CAM_R }, { kind: 'trash', id: MARK_M }]);
    const [icon] = await bring(CAMERA_COPY, CAMERA_KEY, [bringBack(CAM_R, { kind: 'icon', icon: 'camera/sticks', ...box })]);
    expect(await flagsOf(icon?.id)).toContainEqual(outsideRecord);
    const [camera] = await bring(CAMERA_COPY, CAMERA_KEY, [bringBack(MARK_M, { kind: 'camera', icon: 'camera/camera', ...box })]);
    expect(await flagsOf(camera?.id)).toContainEqual(outsideRecord);
    // Brought back as it was, it applies.
    const [same] = await bring(CAMERA_COPY, CAMERA_KEY, [bringBack(CAM_R, { kind: 'camera', icon: 'camera/sticks', ...box })]);
    expect(await flagsOf(same?.id)).not.toContainEqual(outsideRecord);
  });

  it('brings a camera back with a frame on another camera, moving it as the Frames tile would', async () => {
    await apply(project.file, [{ kind: 'trash', id: CAM_R }]);
    const [made] = await bring(CAMERA_COPY, CAMERA_KEY, [bringBack(CAM_R, { kind: 'camera', icon: 'camera/camera', shot_ids: ['f1'], ...box })]);
    expect((await applySuggestion(project.file, projectId, made?.id ?? '')).applied).toBe(true);
    const now = await records();
    expect(now[CAM_R]).toMatchObject({ trashedAt: null, props: { shot_ids: ['f1'] } });
    expect(now.camB?.props.shot_ids).toBeUndefined();
  });

  it('checks a mark’s place against the owner a change gives it', () => {
    return records().then((recs) => {
      const flags = proposedChange(
        recs,
        projectId,
        { kind: 'update', targetId: 'cammark', targetType: 'plan_item', targetUpdatedAt: null, data: { kind: 'update', props: new Map([['camera_id', 'camB']]), before: new Map() } },
        departmentRow('camera'),
      ).flags;
      expect(flags).toContainEqual({ kind: 'cant_apply', why: 'order_taken' });
    });
  });

  it('takes as a light’s gear only the department’s own; a path’s ends only items of its own plan', async () => {
    const recs = await records();
    const update = (department: 'grip-electric' | 'camera', id: string, props: Record<string, unknown>) =>
      proposedChange(recs, projectId, { kind: 'update', targetId: id, targetType: 'plan_item', targetUpdatedAt: null, data: { kind: 'update', props: new Map(Object.entries(props) as [string, never][]), before: new Map() } }, departmentRow(department)).flags.filter(
        (flag) => flag.kind !== 'changed_since',
      );
    expect(update('grip-electric', 'slight', { gear_id: 'body1' })).toContainEqual({ kind: 'invalid', field: 'gear_id', problem: 'not_own' });
    expect(update('grip-electric', 'slight', { gear_id: 'cstand' })).toEqual([]);
    expect(update('camera', 'cam', { from: 'roomsofa' })).toContainEqual({ kind: 'invalid', field: 'from', problem: 'not_found' });
    expect(update('camera', 'cam', { to: 'cammark' })).toEqual([]);
  });

  it('holds no item of a plan that went to the Trash and back since the copy was made', async () => {
    await apply(project.file, [{ kind: 'trash', id: 'sp1' }]);
    await apply(project.file, [{ kind: 'restore', id: 'sp1' }]);
    const [made] = await bring(CAMERA_COPY, CAMERA_KEY, [move('cam', { x: 3 }, { x: 1 })]);
    expect(made?.props.scope).toBe('outside');
  });
});

describe('D.3b review, round 3', () => {
  const bringBack = (id: string, props: Record<string, unknown>): Op => ({
    kind: 'create',
    target: { id, type: 'plan_item', label: '' },
    data: { type: 'plan_item', parent_id: 'sp1', after_id: null, props: props as Props },
  });

  it('refuses bringing a camera back without the marks that went to the Trash with it; brings back one trashed alone', async () => {
    // The camera and its mark trashed in one step, as the plan's Delete takes them.
    await apply(project.file, [{ kind: 'create', record: { id: 'rmark', type: 'plan_item', parentId: 'sp1', sortKey: 'u', props: { kind: 'mark', icon: 'cast/next-position', camera_id: CAM_R, order: 'V', ...box } } }]);
    await apply(project.file, [{ kind: 'trash', id: CAM_R }, { kind: 'trash', id: 'rmark' }]);
    const [together] = await bring(CAMERA_COPY, CAMERA_KEY, [bringBack(CAM_R, { kind: 'camera', icon: 'camera/camera', ...box })]);
    const review = reviewSuggestion(await records(), projectId, together?.id ?? '');
    expect(review?.flags).toContainEqual({ kind: 'cant_apply', why: 'trashed_with' });
    expect(reviewFlagWords({ kind: 'cant_apply', why: 'trashed_with' })).toMatch(/Restore it from the Trash in the project/);
    expect((await applySuggestion(project.file, projectId, together?.id ?? '')).applied).toBe(false);
    // Its mark back first: then the camera alone in the Trash comes back.
    await apply(project.file, [{ kind: 'restore', id: 'rmark' }]);
    const [alone] = await bring(CAMERA_COPY, CAMERA_KEY, [bringBack(CAM_R, { kind: 'camera', icon: 'camera/camera', ...box })]);
    expect((await applySuggestion(project.file, projectId, alone?.id ?? '')).applied).toBe(true);
    expect((await records())[CAM_R]?.trashedAt).toBeNull();
  });

  it('holds no item of a setup one of whose plans went to the Trash since the copy was made', async () => {
    await apply(project.file, [{ kind: 'create', record: { id: 'cam1b', type: 'plan_item', parentId: 'sp1b', sortKey: 'a', props: { kind: 'camera', ...box } } }], { author: 'Kevin' });
    // Made before the copy: the madeAt the copies were listed at is the setup's; list a copy made now.
    const [last] = (await log(project.file)).slice(-1);
    const now = new Date(Date.parse(last?.timestamp ?? '')).toISOString();
    const LATE_COPY = '1a2b3c4d-0000-4000-8000-00000000c005';
    const LATE_KEY = keyOf(5);
    const read = await copiesOf(project.file);
    if (read.kind !== 'list') throw new Error('The project lists its copies.');
    const copies = [...read.copies, { copy_id: LATE_COPY, departments: ['camera'], made_at: now, made_by: null, key: LATE_KEY, revoked_at: null, made: true }];
    await project.file.tx([{ sql: 'UPDATE meta SET value = ? WHERE key = ?', params: [JSON.stringify({ ...read.row, copies }), COPIES_META_KEY] }]);
    // Setup 1's first plan to the Trash after that copy: the second is the one its view reads now.
    await apply(project.file, [{ kind: 'trash', id: 'sp1' }]);
    const [made] = await bring(LATE_COPY, LATE_KEY, [move('cam1b', { x: 3 }, { x: 1 })]);
    expect(made?.props.scope).toBe('outside');
  });
});
