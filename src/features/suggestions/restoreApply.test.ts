import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setLocale } from '../../core/i18n';
import type { Props, SbdRecord } from '../../core/model/record';
import { NO_SLATE_NUMBERS } from '../../core/model/shotNumbers';
import { reviewSuggestion } from '../../core/model/suggestion';
import { apply, loadRecords, log, undo } from '../../core/ops/ops';
import { nodeDriver } from '../../core/storage/nodeDriver';
import { createProject, type Project } from '../../core/storage/project';
import { makeTestFolder, type TestFolder } from '../../core/storage/testFolder';
import { restoreChanges } from '../trash/trash';
import { restoreApplyChanges, restoreApplyReview } from './restoreApply';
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

describe('Restore and apply', () => {
  it('is offered for an own camera in the Trash: its positions come back with it, then the change, in one list', () => {
    const records = { ...base(), [moveCamera.id]: moveCamera };
    // As it stands, the change is flagged in the Trash, and Apply can't write it.
    const flagged = reviewSuggestion(records, 'p', moveCamera.id);
    expect(flagged?.canApply).toBe(false);
    expect(flagged?.flags).toContainEqual({ kind: 'trashed', what: 'target', restoreFirst: true });
    const offer = restoreApplyReview(records, 'p', moveCamera.id);
    expect(offer?.trashedAt).toBe(TRASHED);
    // Exactly the Trash's own Restore of the camera.
    expect(offer?.restore).toEqual(restoreChanges(records, 'p', 'cam'));
    expect(offer?.restore).toEqual([
      { kind: 'restore', id: 'cam' },
      { kind: 'restore', id: 'm1' },
    ]);
    const changes = restoreApplyChanges(records, 'p', moveCamera.id, { by: 'Robin Vale' });
    expect(changes?.slice(0, 2)).toEqual(offer?.restore);
    expect(changes).toContainEqual({ kind: 'update', id: 'cam', set: { x: 2.5 } });
    expect(changes?.at(-1)).toMatchObject({ kind: 'update', id: moveCamera.id, set: { status: 'approved', decided_by: 'Robin Vale' }, stamp: ['decided_at'] });
  });

  it('isn’t offered when the restore would bring back what isn’t the department’s own as the copy held it', () => {
    // The setup's plan went to the Trash too: the restore brings the plan back, which no department's row holds.
    const planGone = { ...base(), sp1: trashed(setupPlan), [moveCamera.id]: moveCamera };
    expect(restoreApplyReview(planGone, 'p', moveCamera.id)).toBeNull();
    expect(restoreApplyChanges(planGone, 'p', moveCamera.id, { by: 'Robin Vale' })).toBeNull();
    // A position made after the change came in, gone to the Trash with the camera since: never the copy's.
    const madeSince = { ...base(), cam: trashed(camera, LATER), m1: trashed({ ...position, createdAt: LATER }, LATER), [moveCamera.id]: moveCamera };
    expect(restoreApplyReview(madeSince, 'p', moveCamera.id)).toBeNull();
    // Another department's gear under Wardrobe's row: not its own.
    const lampRename = update('s-lamp', lamp, { name: 'Desk lamp' }, { name: 'Lamp' }, 'department:wardrobe');
    expect(restoreApplyReview({ ...base(), [lampRename.id]: lampRename }, 'p', lampRename.id)).toBeNull();
    // Outside the scope: no row at all.
    const outside = update('s-out', coat, { name: 'Wool coat' }, { name: 'Pea coat' }, 'outside');
    expect(restoreApplyReview({ ...base(), [outside.id]: outside }, 'p', outside.id)).toBeNull();
    // A frame is shared, never a department's own to bring back.
    const frame = record('f1', 'shot', 'sc1', { number: '1A', status: 'need' });
    const tick = update('s-tick', frame, { department_status: { wardrobe: { working: true } } }, { department_status: {} }, 'department:wardrobe');
    expect(restoreApplyReview({ ...base(), f1: trashed(frame), [tick.id]: tick }, 'p', tick.id)).toBeNull();
    // Not in the Trash, or decided already: nothing to offer.
    expect(restoreApplyReview({ ...base(), coat, [renameCoat.id]: renameCoat }, 'p', renameCoat.id)).toBeNull();
    const done = { ...renameCoat, props: { ...renameCoat.props, status: 'rejected' } };
    expect(restoreApplyReview({ ...base(), [done.id]: done }, 'p', done.id)).toBeNull();
  });

  it('is offered for an item the project put in the Trash after the change came in', () => {
    const records = { ...base(), coat: trashed(coat, LATER), [renameCoat.id]: renameCoat };
    expect(restoreApplyReview(records, 'p', renameCoat.id)?.restore).toEqual([{ kind: 'restore', id: 'coat' }]);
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
    expect(restoreApplyReview(records, 'p', renameCoat.id)).not.toBeNull();
    // The rest takes the unflagged add only: the change in the Trash waits for a person.
    expect(restToApply(group, groupReviews(records, 'p', group, NO_SLATE_NUMBERS))).toEqual([create.id]);
  });
});

describe('Restore and apply in a project file', () => {
  let folder: TestFolder;
  let harbor: Project;

  beforeEach(async () => {
    folder = makeTestFolder();
    harbor = await createProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
  });

  afterEach(async () => {
    await harbor.close().catch(() => undefined);
    folder.remove();
  });

  const recordsOf = async (): Promise<Records> => Object.fromEntries((await loadRecords(harbor.file)).map((r) => [r.id, r]));

  it('is one op group, and one undo takes all of it back', async () => {
    const projectId = harbor.projectId;
    await apply(harbor.file, [{ kind: 'create', record: { id: 'coat', type: 'gear_item', parentId: projectId, sortKey: 'a', props: { name: 'Pea coat', department: 'wardrobe', quantity: 1, source: 'owned' } } }]);
    await apply(harbor.file, [{ kind: 'trash', id: 'coat' }]);
    // Brought in after: as the bring-in writes a copy's suggestion.
    await apply(harbor.file, [{ kind: 'create', record: { id: 's-coat', type: 'suggestion', parentId: projectId, sortKey: 'b', props: renameCoat.props } }]);
    const before = await recordsOf();
    const groups = (await log(harbor.file)).length;

    const changes = restoreApplyChanges(before, projectId, 's-coat', { by: 'Robin Vale' });
    if (!changes) throw new Error('not offered');
    await apply(harbor.file, changes, { author: 'Robin Vale' });
    expect((await log(harbor.file)).length).toBe(groups + 1);
    const after = await recordsOf();
    expect(after.coat).toMatchObject({ trashedAt: null, props: { name: 'Wool coat' } });
    expect(after['s-coat']?.props).toMatchObject({ status: 'approved', decided_by: 'Robin Vale' });

    await undo(harbor.file);
    const undone = await recordsOf();
    expect(undone.coat?.trashedAt).not.toBeNull();
    expect(undone.coat?.props.name).toBe('Pea coat');
    expect(undone['s-coat']?.props.status).toBe('pending');
  });
});
