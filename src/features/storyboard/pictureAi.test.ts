import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createProjectStore } from '../../app/projectStore';
import type { PreparedImage } from '../../core/media/store';
import { pictureIsAi, shotFields } from '../../core/model/storyboard';
import { log } from '../../core/ops/ops';
import { nodeDriver } from '../../core/storage/nodeDriver';
import { createProject, type Project } from '../../core/storage/project';
import { makeTestFolder, type TestFolder } from '../../core/storage/testFolder';
import { changeLabel, fieldChanges } from '../history/summary';
import { restoreChanges } from '../trash/trash';
import { addShot } from './board';
import { canMarkPicture, removePicture, setPicture, setPictureAi, type FramePicture, type PictureEdit } from './framePictures';

// The AI-generated mark (7.9, Phase 7 decision 13): a switch on the frame's picture, set by hand, one op; it belongs
// to the picture, so any edit that replaces or removes the picture takes it off in the same op, and undo brings both
// back together.

function picture(seed: number): FramePicture {
  const bytes = new Uint8Array(4000).map((_, i) => (i * seed) % 256);
  const image: PreparedImage = {
    original: { sha256: createHash('sha256').update(bytes).digest('hex'), bytes, mime: 'image/jpeg', width: 1600, height: 900, colorSpace: 'srgb' },
    thumbnail: { bytes: bytes.slice(0, 500), mime: 'image/jpeg', width: 640, height: 360, longEdge: 640 },
  };
  return { image, source: { name: `IMG_${String(4000 + seed)}.JPG` } };
}

let folder: TestFolder;
let project: Project;
const store = createProjectStore();
let shotId = '';
beforeEach(async () => {
  folder = makeTestFolder();
  project = await createProject(folder.path('Bey County.sbd'), { driver: nodeDriver, backups: false });
  await store.getState().open(project);
  await store.getState().apply([{ kind: 'create', record: { id: 'sc4', type: 'scene', parentId: project.projectId, sortKey: 'V', props: { number: '4' } } }]);
  const added = addShot(store.getState().records, project.projectId, 'sc4');
  shotId = added.shotId;
  await store.getState().apply(added.changes);
});
afterEach(async () => {
  await store.getState().close();
  folder.remove();
});

const records = () => store.getState().records;
const props = () => records()[shotId]?.props ?? {};
const marked = () => pictureIsAi(records(), props());
const apply = (edit: PictureEdit) => store.getState().apply(edit.changes, { alsoWrite: edit.alsoWrite });
const mark = (on: boolean) => store.getState().apply(setPictureAi(records(), shotId, on));

describe('the AI-generated mark on a frame’s picture', () => {
  it('is set and taken off by hand, one op each, and only on a frame with a picture', async () => {
    expect(setPictureAi(records(), shotId, true)).toEqual([]);
    await apply(setPicture(records(), shotId, picture(1), project.file.path));
    expect(marked()).toBe(false);
    expect(setPictureAi(records(), shotId, true)).toEqual([{ kind: 'update', id: shotId, set: { picture_ai: true } }]);
    await mark(true);
    expect(props().picture_ai).toBe(true);
    expect(marked()).toBe(true);
    // Already so: nothing to write.
    expect(setPictureAi(records(), shotId, true)).toEqual([]);
    await mark(false);
    expect(props()).not.toHaveProperty('picture_ai');
    await store.getState().undo();
    expect(marked()).toBe(true);
  });

  it('goes when the picture is replaced, and comes back with it on undo', async () => {
    await apply(setPicture(records(), shotId, picture(1), project.file.path));
    const first = shotFields(props()).mediaId;
    await mark(true);
    await apply(setPicture(records(), shotId, picture(2), project.file.path));
    expect(shotFields(props()).mediaId).not.toBe(first);
    expect(props()).not.toHaveProperty('picture_ai');
    expect(marked()).toBe(false);
    await store.getState().undo();
    expect(shotFields(props()).mediaId).toBe(first);
    expect(marked()).toBe(true);
  });

  it('goes when the picture is removed, and comes back with it on undo', async () => {
    await apply(setPicture(records(), shotId, picture(1), project.file.path));
    await mark(true);
    await store.getState().apply(removePicture(records(), shotId));
    expect(props()).not.toHaveProperty('picture_ai');
    await store.getState().undo();
    expect(marked()).toBe(true);
  });

  it('goes when an older picture comes back from the Trash in its place', async () => {
    await apply(setPicture(records(), shotId, picture(1), project.file.path));
    const first = shotFields(props()).mediaId ?? '';
    await apply(setPicture(records(), shotId, picture(2), project.file.path));
    await mark(true);
    await store.getState().apply(restoreChanges(records(), project.projectId, first));
    expect(shotFields(props()).mediaId).toBe(first);
    expect(props()).not.toHaveProperty('picture_ai');
  });

  it('never reads as marked without a picture, whatever the file says', () => {
    const live = { m1: { id: 'm1', type: 'media', parentId: 's1', sortKey: 'V', props: { kind: 'image' }, createdAt: '', updatedAt: '', trashedAt: null, trashedBy: null } } as const;
    expect(pictureIsAi(live, { picture_ai: true })).toBe(false);
    expect(pictureIsAi(live, { picture_ai: 'yes', media_id: 'm1' })).toBe(false);
    expect(pictureIsAi(live, { picture_ai: true, media_id: 'm1' })).toBe(true);
    // Round 2: a picture missing (Empty Trash deleted it, a restore named it again) or in the Trash carries no mark, so
    // the board's card, the CSV and the PDF, which all read through this, say not-AI.
    expect(pictureIsAi(live, { picture_ai: true, media_id: 'm2' })).toBe(false);
    expect(pictureIsAi({ m1: { ...live.m1, trashedAt: '2026-12-06T12:00:00.000Z', trashedBy: 'local' } }, { picture_ai: true, media_id: 'm1' })).toBe(false);
  });

  it('shows its switch only for a live picture: never for a missing one (round 2)', async () => {
    expect(canMarkPicture(records(), shotId)).toBe(false);
    await apply(setPicture(records(), shotId, picture(1), project.file.path));
    expect(canMarkPicture(records(), shotId)).toBe(true);
    await store.getState().apply([{ kind: 'update', id: shotId, set: { media_id: 'deleted-for-good', picture_ai: true } }]);
    expect(canMarkPicture(records(), shotId)).toBe(false);
    expect(marked()).toBe(false);
    expect(setPictureAi(records(), shotId, false)).toEqual([]);
  });

  describe('through Bring back (round 2): the mark moves with its picture, never field by field', () => {
    const newest = async () => (await log(project.file)).at(-1)?.id ?? '';

    it('a picture that comes back brings no mark set on another one since', async () => {
      await apply(setPicture(records(), shotId, picture(1), project.file.path));
      const a = shotFields(props()).mediaId;
      await apply(setPicture(records(), shotId, picture(2), project.file.path));
      const b = shotFields(props()).mediaId;
      await store.getState().undo();
      expect(shotFields(props()).mediaId).toBe(a);
      const target = await newest();
      await mark(true);
      expect(marked()).toBe(true);
      const done = await store.getState().bringBack(target);
      expect(done?.written).toBeGreaterThan(0);
      expect(shotFields(props()).mediaId).toBe(b);
      expect(props()).not.toHaveProperty('picture_ai');
      expect(marked()).toBe(false);
    });

    it('a picture kept as it is now keeps its mark, when the one to bring back was cleaned up', async () => {
      await apply(setPicture(records(), shotId, picture(1), project.file.path));
      const b = shotFields(props()).mediaId;
      await mark(true);
      await apply(setPicture(records(), shotId, picture(2), project.file.path));
      await store.getState().undo();
      expect(shotFields(props()).mediaId).toBe(b);
      expect(marked()).toBe(true);
      const target = await newest();
      // Only the redo stack shows the replacing picture now, so Clean up old pictures deletes its bytes.
      expect((await store.getState().cleanUpPictures())?.removed).toBe(1);
      await store.getState().bringBack(target);
      expect(shotFields(props()).mediaId).toBe(b);
      expect(props().picture_ai).toBe(true);
    });

    it('a marked picture that comes back keeps its mark', async () => {
      await apply(setPicture(records(), shotId, picture(1), project.file.path));
      await apply(setPicture(records(), shotId, picture(2), project.file.path));
      const b = shotFields(props()).mediaId;
      await mark(true);
      // One undo run: the mark off, then the first picture back.
      await store.getState().undo();
      await store.getState().undo();
      expect(shotFields(props()).mediaId).not.toBe(b);
      expect(marked()).toBe(false);
      const target = await newest();
      await store.getState().bringBack(target);
      expect(shotFields(props()).mediaId).toBe(b);
      expect(props().picture_ai).toBe(true);
      expect(marked()).toBe(true);
    });

    it('a mark alone comes back on the same picture (round 3)', async () => {
      await apply(setPicture(records(), shotId, picture(1), project.file.path));
      const a = shotFields(props()).mediaId;
      await mark(true);
      await store.getState().undo();
      expect(marked()).toBe(false);
      const target = await newest();
      const done = await store.getState().bringBack(target);
      expect(done?.written).toBeGreaterThan(0);
      expect(shotFields(props()).mediaId).toBe(a);
      expect(props().picture_ai).toBe(true);
      expect(marked()).toBe(true);
    });

    it('an unmark alone comes back on the same picture (round 3)', async () => {
      await apply(setPicture(records(), shotId, picture(1), project.file.path));
      const a = shotFields(props()).mediaId;
      await mark(true);
      await mark(false);
      await store.getState().undo();
      expect(marked()).toBe(true);
      const target = await newest();
      const done = await store.getState().bringBack(target);
      expect(done?.written).toBeGreaterThan(0);
      expect(shotFields(props()).mediaId).toBe(a);
      expect(props()).not.toHaveProperty('picture_ai');
      expect(marked()).toBe(false);
    });

    it('a frame made again whose picture was cleaned up comes back without a mark (round 3)', async () => {
      const added = addShot(records(), project.projectId, 'sc4');
      await store.getState().apply(added.changes);
      const other = added.shotId;
      const otherProps = () => records()[other]?.props ?? {};
      await apply(setPicture(records(), other, picture(3), project.file.path));
      await store.getState().apply(setPictureAi(records(), other, true));
      expect(otherProps().picture_ai).toBe(true);
      // One undo run: the mark, the picture and the frame itself.
      await store.getState().undo();
      await store.getState().undo();
      await store.getState().undo();
      expect(records()[other]).toBeUndefined();
      const target = await newest();
      // Only the redo stack shows the picture now, so Clean up old pictures deletes its bytes.
      expect((await store.getState().cleanUpPictures())?.removed).toBe(1);
      await store.getState().bringBack(target);
      expect(records()[other]).toBeDefined();
      expect(otherProps()).not.toHaveProperty('media_id');
      expect(otherProps()).not.toHaveProperty('picture_ai');
    });
  });

  it('is named in History in words', async () => {
    await apply(setPicture(records(), shotId, picture(1), project.file.path));
    const before = records()[shotId];
    await mark(true);
    const after = records()[shotId];
    if (!before || !after) throw new Error('no frame');
    expect(fieldChanges(before, after).map((c) => changeLabel(c))).toEqual(['AI-generated image']);
  });
});
