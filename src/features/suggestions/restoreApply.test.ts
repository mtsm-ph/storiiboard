import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setLocale } from '../../core/i18n';
import { COPIES_META_KEY } from '../../core/model/copyKeys';
import type { Props, SbdRecord } from '../../core/model/record';
import { NO_SLATE_NUMBERS } from '../../core/model/shotNumbers';
import { reviewSuggestion } from '../../core/model/suggestion';
import type { HeldSince } from '../../core/ops/copyBringIn';
import { apply, loadRecords, log, undo } from '../../core/ops/ops';
import { nodeDriver } from '../../core/storage/nodeDriver';
import { createProject, type Project } from '../../core/storage/project';
import { makeTestFolder, type TestFolder } from '../../core/storage/testFolder';
import { restoreChanges } from '../trash/trash';
import { restoreApplyOutcome, type RestoreQueue } from './decide';
import { heldHistoryReads, logMark, readHeld, restoreApplyChanges, restoreApplyReview, restoredIds } from './restoreApply';
import { groupReviews, restToApply, suggestionGroups } from './review';

// Restore and apply (D.5a): a copy's update whose target is in the project's Trash comes back as the Trash's own Restore
// brings it (with what went to the Trash with it) and the change is written, in one op group that one undo takes back;
// offered only when everything the restore brings back is the department's own as the copy held it. Apply the rest
// never restores. Made-up project and people: Harbor Lights, Robin Vale.

type Records = Record<string, SbdRecord>;

const T0 = '2026-12-01T08:00:00.000Z';
const TRASHED = '2026-12-05T08:00:00.000Z';
const BROUGHT = '2026-12-09T08:00:00.000Z';
const LATER = '2026-12-10T08:00:00.000Z';
const COPY = '2b3c4d5e-0000-4000-8000-00000000d001';

const record = (id: string, type: SbdRecord['type'], parentId: string | null, props: Props, more: Partial<SbdRecord> = {}): SbdRecord => ({
  id,
  type,
  parentId,
  sortKey: id,
  props,
  trashedAt: null,
  trashedBy: null,
  createdAt: T0,
  updatedAt: T0,
  ...more,
});

/** In the Trash since `at`, by one step. */
const trashed = (r: SbdRecord, at = TRASHED): SbdRecord => ({ ...r, trashedAt: at, trashedBy: 'local', updatedAt: at });

/** A copy's update, brought in at BROUGHT under a department's row. */
const update = (id: string, target: SbdRecord, props: Props, before: Props, scope: string): SbdRecord =>
  record(
    id,
    'suggestion',
    'p',
    {
      kind: 'update',
      target_id: target.id,
      target_type: target.type,
      target_label: '',
      target_updated_at: T0,
      author: { name: 'Robin Vale', role: '' },
      suggested_at: BROUGHT,
      data: { props, before },
      status: 'pending',
      source: 'copy',
      scope,
      copy_id: COPY,
      copy_group: '00000001-1111-4111-8111-111111111111',
      change_file_id: '8d0f3c52-5a0e-4c47-9a7e-000000000001',
    },
    { createdAt: BROUGHT, updatedAt: BROUGHT, sortKey: `k-${id}` },
  );

const box = { x: 1, y: 1, width: 0.4, height: 0.4, rotation: 0 };
const project = record('p', 'project', null, { title: 'Harbor Lights' });
const scene = record('sc1', 'scene', 'p', { number: '1' });
const setup = record('st1', 'setup', 'sc1', { name: '' });
const setupPlan = record('sp1', 'plan', 'st1', { kind: 'setup', name: '' });
const camera = record('cam', 'plan_item', 'sp1', { kind: 'camera', icon: 'camera/sticks', ...box });
// The camera's later position, which went to the Trash with it.
const position = record('m1', 'plan_item', 'sp1', { kind: 'mark', icon: 'cast/cast-mark', camera_id: 'cam', order: '1', ...box, x: 3 });
const coat = record('coat', 'gear_item', 'p', { name: 'Pea coat', department: 'wardrobe', quantity: 1, source: 'owned' });
const lamp = record('lamp', 'gear_item', 'p', { name: 'Lamp', department: 'art', quantity: 1, source: 'owned' });

const base = (): Records => ({ p: project, sc1: scene, st1: setup, sp1: setupPlan, cam: trashed(camera), m1: trashed(position), coat: trashed(coat), lamp: trashed(lamp) });
const moveCamera = update('s-cam', camera, { x: 2.5 }, { x: 1 }, 'department:camera');
const renameCoat = update('s-coat', coat, { name: 'Wool coat' }, { name: 'Pea coat' }, 'department:wardrobe');

afterEach(() => {
  setLocale('en');
});

/**
 * What the copy held, as heldSince reads History since the copy was made: by default the camera, its position, the gear
 * and the frame each touched since (they went to the Trash since), nothing made or moved.
 */
const since = (over: Partial<Record<'made' | 'moved' | 'touched' | 'cameras' | 'holders', string[]>> = {}): HeldSince => ({
  made: new Set(over.made),
  moved: new Set(over.moved),
  touched: new Set(over.touched ?? ['cam', 'm1', 'coat', 'lamp', 'f1']),
  cameras: new Set(over.cameras),
  holders: new Set(over.holders),
  logged: new Set(),
  before: new Set(),
  unknown: false,
});
const HELD = since();

describe('Restore and apply', () => {
  it('is offered for an own camera in the Trash: its positions come back with it, then the change, in one list', () => {
    const records = { ...base(), [moveCamera.id]: moveCamera };
    // As it stands, the change is flagged in the Trash, and Apply can't write it.
    const flagged = reviewSuggestion(records, 'p', moveCamera.id);
    expect(flagged?.canApply).toBe(false);
    expect(flagged?.flags).toContainEqual({ kind: 'trashed', what: 'target', restoreFirst: true });
    const offer = restoreApplyReview(records, 'p', moveCamera.id, HELD);
    expect(offer?.trashedAt).toBe(TRASHED);
    // Exactly the Trash's own Restore of the camera.
    expect(offer?.restore).toEqual(restoreChanges(records, 'p', 'cam'));
    expect(offer?.restore).toEqual([
      { kind: 'restore', id: 'cam' },
      { kind: 'restore', id: 'm1' },
    ]);
    const changes = restoreApplyChanges(records, 'p', moveCamera.id, { by: 'Robin Vale' }, HELD);
    expect(changes?.slice(0, 2)).toEqual(offer?.restore);
    expect(changes).toContainEqual({ kind: 'update', id: 'cam', set: { x: 2.5 } });
    expect(changes?.at(-1)).toMatchObject({ kind: 'update', id: moveCamera.id, set: { status: 'approved', decided_by: 'Robin Vale' }, stamp: ['decided_at'] });
  });

  it('isn’t offered when what comes back wasn’t held by the copy, as its History since the copy says', () => {
    const records = { ...base(), [moveCamera.id]: moveCamera };
    // A position made between the copy and the bring-in (D.5a review, H1).
    expect(restoreApplyReview(records, 'p', moveCamera.id, since({ made: ['m1'] }))).toBeNull();
    // A position relinked to the camera after the bring-in: its camera link changed, so it moved.
    expect(restoreApplyReview(records, 'p', moveCamera.id, since({ moved: ['m1'] }))).toBeNull();
    // A position whose camera changed since (kind, icon, link, in or out of the Trash).
    expect(restoreApplyReview(records, 'p', moveCamera.id, since({ cameras: ['cam'] }))).toBeNull();
    // The setup's plan in or out of the Trash since.
    expect(restoreApplyReview(records, 'p', moveCamera.id, since({ holders: ['sp1'] }))).toBeNull();
    // In the Trash and untouched since the copy was made: in it then, so never held.
    expect(restoreApplyReview(records, 'p', moveCamera.id, since({ touched: ['cam'] }))).toBeNull();
    // When the copy was made can't be read: nothing is held.
    expect(restoreApplyReview(records, 'p', moveCamera.id, { ...HELD, unknown: true })).toBeNull();
    expect(restoreApplyChanges(records, 'p', moveCamera.id, { by: 'Robin Vale' }, since({ made: ['m1'] }))).toBeNull();
  });

  it('isn’t offered when the restore would bring back what isn’t the department’s own', () => {
    // The setup's plan went to the Trash too: the restore brings the plan back, which no department's row holds.
    const planGone = { ...base(), sp1: trashed(setupPlan), [moveCamera.id]: moveCamera };
    expect(restoreApplyReview(planGone, 'p', moveCamera.id, since({ touched: ['cam', 'm1', 'sp1'] }))).toBeNull();
    expect(restoreApplyChanges(planGone, 'p', moveCamera.id, { by: 'Robin Vale' }, since({ touched: ['cam', 'm1', 'sp1'] }))).toBeNull();
    // Another department's gear under Wardrobe's row: not its own.
    const lampRename = update('s-lamp', lamp, { name: 'Desk lamp' }, { name: 'Lamp' }, 'department:wardrobe');
    expect(restoreApplyReview({ ...base(), [lampRename.id]: lampRename }, 'p', lampRename.id, HELD)).toBeNull();
    // Outside the scope: no row at all.
    const outside = update('s-out', coat, { name: 'Wool coat' }, { name: 'Pea coat' }, 'outside');
    expect(restoreApplyReview({ ...base(), [outside.id]: outside }, 'p', outside.id, HELD)).toBeNull();
    // A frame is shared, never a department's own to bring back.
    const frame = record('f1', 'shot', 'sc1', { number: '1A', status: 'need' });
    const tick = update('s-tick', frame, { department_status: { wardrobe: { working: true } } }, { department_status: {} }, 'department:wardrobe');
    expect(restoreApplyReview({ ...base(), f1: trashed(frame), [tick.id]: tick }, 'p', tick.id, HELD)).toBeNull();
    // Not in the Trash, or decided already: nothing to offer.
    expect(restoreApplyReview({ ...base(), coat, [renameCoat.id]: renameCoat }, 'p', renameCoat.id, HELD)).toBeNull();
    const done = { ...renameCoat, props: { ...renameCoat.props, status: 'rejected' } };
    expect(restoreApplyReview({ ...base(), [done.id]: done }, 'p', done.id, HELD)).toBeNull();
  });

  it('is offered for an item the project put in the Trash after the change came in', () => {
    const records = { ...base(), coat: trashed(coat, LATER), [renameCoat.id]: renameCoat };
    expect(restoreApplyReview(records, 'p', renameCoat.id, HELD)?.restore).toEqual([{ kind: 'restore', id: 'coat' }]);
  });

  it('writes nothing when the restore or its time isn’t the one shown', () => {
    const records = { ...base(), [moveCamera.id]: moveCamera };
    const ids = ['cam', 'm1'];
    expect(restoreApplyChanges(records, 'p', moveCamera.id, { by: 'Robin Vale' }, HELD, { ids, trashedAt: TRASHED })).not.toBeNull();
    expect(restoreApplyChanges(records, 'p', moveCamera.id, { by: 'Robin Vale' }, HELD, { ids: ['cam'], trashedAt: TRASHED })).toBeNull();
    expect(restoreApplyChanges(records, 'p', moveCamera.id, { by: 'Robin Vale' }, HELD, { ids, trashedAt: LATER })).toBeNull();
  });

  it('is never taken by Apply the rest', () => {
    const create = record(
      's-new',
      'suggestion',
      'p',
      {
        ...renameCoat.props,
        kind: 'create',
        target_id: '0b1c0000-0000-4000-8000-0000000000f1',
        target_label: 'Scarf',
        data: { type: 'gear_item', parent_id: 'p', after_id: null, props: { name: 'Scarf', department: 'wardrobe', quantity: 1, source: 'owned' } },
      },
      { createdAt: BROUGHT, updatedAt: BROUGHT, sortKey: 'k-s-new' },
    );
    const records = { ...base(), [renameCoat.id]: renameCoat, [create.id]: create };
    const [group] = suggestionGroups(records, 'p');
    if (!group) throw new Error('no group');
    expect(group.pending).toEqual([renameCoat.id, create.id]);
    expect(restoreApplyReview(records, 'p', renameCoat.id, HELD)).not.toBeNull();
    // The rest takes the unflagged add only: the change in the Trash waits for a person.
    expect(restToApply(group, groupReviews(records, 'p', group, NO_SLATE_NUMBERS))).toEqual([create.id]);
  });
});

describe('Restore and apply in a project file', () => {
  let folder: TestFolder;
  let harbor: Project;
  let projectId: string;

  beforeEach(async () => {
    folder = makeTestFolder();
    harbor = await createProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
    projectId = harbor.projectId;
    const make = (id: string, type: SbdRecord['type'], parentId: string, props: Props) => ({ kind: 'create' as const, record: { id, type, parentId, sortKey: id, props } });
    await apply(harbor.file, [
      make('coat', 'gear_item', projectId, { name: 'Pea coat', department: 'wardrobe', quantity: 1, source: 'owned' }),
      make('sc1', 'scene', projectId, { number: '1' }),
      make('st1', 'setup', 'sc1', { name: '' }),
      make('sp1', 'plan', 'st1', { kind: 'setup', name: '' }),
      make('cam', 'plan_item', 'sp1', camera.props),
      make('other', 'plan_item', 'sp1', { ...camera.props, x: 4 }),
      make('m1', 'plan_item', 'sp1', { ...position.props, camera_id: 'other' }),
    ]);
    // The copy, made now: listed as Department copy… lists one.
    const [made] = (await log(harbor.file)).slice(-1);
    const entry = { copy_id: COPY, departments: ['wardrobe', 'camera'], made_at: new Date(Date.parse(made?.timestamp ?? '')).toISOString(), made_by: null, key: 'k', revoked_at: null, made: true };
    await harbor.file.tx([{ sql: "INSERT INTO meta (id, key, value, created_at, updated_at) VALUES ('m-copies', ?, ?, 't', 't')", params: [COPIES_META_KEY, JSON.stringify({ format: 1, copies: [entry] })] }]);
  });

  afterEach(async () => {
    await harbor.close().catch(() => undefined);
    folder.remove();
  });

  const recordsOf = async (): Promise<Records> => Object.fromEntries((await loadRecords(harbor.file)).map((r) => [r.id, r]));
  /** As the bring-in writes a copy's suggestion. */
  const bring = (s: SbdRecord) => apply(harbor.file, [{ kind: 'create', record: { id: s.id, type: 'suggestion', parentId: projectId, sortKey: s.sortKey, props: s.props } }]);

  /** The store's queue, on the open file, as Restore and apply uses it; `mark` stands in for the log's when given. */
  const queueOf = (mark?: () => Promise<number>): RestoreQueue => ({
    project: () => harbor,
    projectId: () => projectId,
    by: () => 'Robin Vale',
    logMark: mark ?? (() => logMark(harbor.file)),
    applyWith: async (build) => {
      const { changes } = await build(await recordsOf(), NO_SLATE_NUMBERS);
      if (changes.length === 0) return false;
      await apply(harbor.file, changes, { author: 'Robin Vale' });
      return true;
    },
  });

  it('is one op group, and one undo takes all of it back', async () => {
    await apply(harbor.file, [{ kind: 'trash', id: 'coat' }]);
    await bring(renameCoat);
    const before = await recordsOf();
    const held = await readHeld(harbor.file, COPY);
    const offer = restoreApplyReview(before, projectId, renameCoat.id, held.since);
    if (!offer) throw new Error('not offered');
    const groups = (await log(harbor.file)).length;

    const outcome = await restoreApplyOutcome(renameCoat.id, { held, ids: restoredIds(offer.restore), trashedAt: offer.trashedAt }, { queue: queueOf() });
    expect(outcome).toEqual({ kind: 'done' });
    expect((await log(harbor.file)).length).toBe(groups + 1);
    const after = await recordsOf();
    expect(after.coat).toMatchObject({ trashedAt: null, props: { name: 'Wool coat' } });
    expect(after[renameCoat.id]?.props).toMatchObject({ status: 'approved', decided_by: 'Robin Vale' });

    await undo(harbor.file);
    const undone = await recordsOf();
    expect(undone.coat?.trashedAt).not.toBeNull();
    expect(undone.coat?.props.name).toBe('Pea coat');
    expect(undone[renameCoat.id]?.props.status).toBe('pending');
  });

  it('writes nothing at its turn when the log grew since the read, or the restore shown isn’t the one it would make', async () => {
    await apply(harbor.file, [{ kind: 'trash', id: 'coat' }]);
    await bring(renameCoat);
    const held = await readHeld(harbor.file, COPY);
    const shown = { held, ids: ['coat'], trashedAt: (await recordsOf()).coat?.trashedAt ?? '' };
    const groups = (await log(harbor.file)).length;
    // A step since the read.
    expect(await restoreApplyOutcome(renameCoat.id, shown, { queue: queueOf(() => Promise.resolve(held.mark + 1)) })).toEqual({ kind: 'changed', flag: null });
    // Another restore, or another time in the Trash, than the one shown (L1).
    expect(await restoreApplyOutcome(renameCoat.id, { ...shown, ids: ['coat', 'cam'] }, { queue: queueOf() })).toEqual({ kind: 'changed', flag: null });
    expect(await restoreApplyOutcome(renameCoat.id, { ...shown, trashedAt: LATER }, { queue: queueOf() })).toEqual({ kind: 'changed', flag: null });
    expect((await log(harbor.file)).length).toBe(groups);
    expect((await recordsOf()).coat?.trashedAt).not.toBeNull();
    // As shown: written.
    expect(await restoreApplyOutcome(renameCoat.id, shown, { queue: queueOf() })).toEqual({ kind: 'done' });
  });

  it('isn’t offered for a camera whose position was made between the copy and the bring-in', async () => {
    await apply(harbor.file, [{ kind: 'create', record: { id: 'm2', type: 'plan_item', parentId: 'sp1', sortKey: 'm2', props: { ...position.props, order: '2' } } }]);
    await bring(moveCamera);
    await apply(harbor.file, [
      { kind: 'trash', id: 'cam' },
      { kind: 'trash', id: 'm2' },
    ]);
    const held = await readHeld(harbor.file, COPY);
    expect(held.since.made.has('m2')).toBe(true);
    expect(restoreApplyReview(await recordsOf(), projectId, moveCamera.id, held.since)).toBeNull();
  });

  it('isn’t offered for a camera whose position was relinked to it after the bring-in', async () => {
    await bring(moveCamera);
    await apply(harbor.file, [{ kind: 'update', id: 'm1', set: { camera_id: 'cam' } }]);
    await apply(harbor.file, [
      { kind: 'trash', id: 'cam' },
      { kind: 'trash', id: 'm1' },
    ]);
    const held = await readHeld(harbor.file, COPY);
    expect(held.since.moved.has('m1')).toBe(true);
    expect(restoreApplyReview(await recordsOf(), projectId, moveCamera.id, held.since)).toBeNull();
  });

  it('reads History again only when the log grew since the last read (L3)', async () => {
    await apply(harbor.file, [{ kind: 'trash', id: 'coat' }]);
    await bring(renameCoat);
    const first = await readHeld(harbor.file, COPY);
    const reads = heldHistoryReads();
    // Nothing written since: the mark alone is read, and the same History comes back.
    const again = await readHeld(harbor.file, COPY);
    expect(heldHistoryReads()).toBe(reads);
    expect(again.since).toBe(first.since);
    expect(again.mark).toBe(first.mark);
    // A step since: read again.
    await apply(harbor.file, [{ kind: 'update', id: 'sc1', set: { name: 'DOCK' } }]);
    const later = await readHeld(harbor.file, COPY);
    expect(heldHistoryReads()).toBe(reads + 1);
    expect(later.mark).toBeGreaterThan(first.mark);
    expect(later.since).not.toBe(first.since);
  });

  it('holds nothing for a copy the project doesn’t list as made', async () => {
    await apply(harbor.file, [{ kind: 'trash', id: 'coat' }]);
    await bring(renameCoat);
    const other = await readHeld(harbor.file, '2b3c4d5e-0000-4000-8000-00000000d009');
    expect(other.since.unknown).toBe(true);
  });
});
