import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setLocale, tn } from '../i18n';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { cleanUpConfirmed, emptyTrashConfirmed } from '../../app/deleteForGood';
import { writeIssue } from '../../features/callsheets/issueCallSheet';
import { openVersionCopy } from '../../app/openVersion';
import { createProjectStore } from '../../app/projectStore';
import { addScene, addShot, moveItem, setSceneLocation, setSceneNumber, trashShot } from '../../features/storyboard/board';
import { pictureView, setPicture, type FramePicture } from '../../features/storyboard/framePictures';
import { emptyTrashMessage, oldCompanyLogos, trashItems } from '../../features/trash/trash';
import { attachCompany } from '../../app/company/companyEdits';
import { currentTheme, resetTheme, setTheme, type ThemeImage } from '../../app/theme/themeEdits';
import { broughtOutLine } from '../../features/trash/broughtOutLine';
import type { CompanyProfile } from '../model/company';
import { addStroke, eraseStrokes } from '../../features/storyboard/sketch/strokes';
import { imageStatements, mediaProps, readOriginal, readThumbnail, type PreparedImage } from '../media/store';
import { videoProps } from '../media/video';
import { shotFields } from '../model/storyboard';
import { nodeDriver, setSyncForTests } from '../storage/nodeDriver';
import { createProject, openProject, type Project } from '../storage/project';
import { makeTestFolder, type TestFolder } from '../storage/testFolder';
import { deleteVersion, listVersions, nameVersion } from '../storage/versions';
import { newPdf, pdfFileStatement } from '../../features/assets/attachmentEdits';
import { writeImport } from '../../features/script/keepScript';
import { projectScript } from '../model/keptScript';
import { parseFountain } from '../script/fountain';
import { cleanUpPictures, historyOnlyPictures, log, opsOfRecords, restoreTo, trashedRoots } from './ops';

// What reaches the disk is this file's subject, so the Node driver syncs every commit here, as it does outside the
// unit suite (src/core/storage/testNoSync.ts turns it off for the rest).
beforeAll(() => {
  setSyncForTests(true);
});
afterAll(() => {
  setSyncForTests(false);
});

function picture(seed: number): FramePicture {
  const bytes = new Uint8Array(4000).map((_, i) => (i * seed) % 256);
  const image: PreparedImage = {
    original: { sha256: createHash('sha256').update(bytes).digest('hex'), bytes, mime: 'image/jpeg', width: 2560, height: 1440, colorSpace: 'srgb' },
    thumbnail: { bytes: bytes.slice(0, 500), mime: 'image/jpeg', width: 640, height: 360, longEdge: 640 },
  };
  return { image, source: { name: `IMG_${String(seed)}.JPG` } };
}

let folder: TestFolder;
let project: Project;
let store = createProjectStore();
beforeEach(async () => {
  folder = makeTestFolder();
  project = await createProject(folder.path('Bey County.sbd'), { driver: nodeDriver, backups: false });
  store = createProjectStore();
  await store.getState().open(project);
  await store.getState().apply([
    { kind: 'create', record: { id: 'sc4', type: 'scene', parentId: project.projectId, sortKey: 'V', props: { number: '4' } } },
    { kind: 'create', record: { id: 'sc5', type: 'scene', parentId: project.projectId, sortKey: 'W', props: { number: '5' } } },
  ]);
});
afterEach(async () => {
  await store.getState().close();
  folder.remove();
});

const records = () => store.getState().records;
const reopen = async () => {
  await store.getState().close();
  project = await openProject(folder.path('Bey County.sbd'), { driver: nodeDriver, backups: false });
  await store.getState().open(project);
};
const frame = async (sceneId = 'sc4') => {
  const added = addShot(records(), project.projectId, sceneId);
  await store.getState().apply(added.changes);
  return added.shotId;
};
const withPicture = async (shotId: string, seed: number) => {
  const edit = setPicture(records(), shotId, picture(seed), project.file.path);
  await store.getState().apply(edit.changes, { alsoWrite: edit.alsoWrite });
  return picture(seed).image.original.sha256;
};
const trash = (id: string) => store.getState().applyWith((now) => ({ changes: trashShot(now, project.projectId, id) }));
/**
 * Breaks the next write after its last statement, as a crash before it commits would: every statement before it has
 * run, so anything not rolled back with the rest would show.
 */
const failNextWrite = () => {
  const write = project.file.tx.bind(project.file);
  project.file.tx = (statements) => {
    project.file.tx = write;
    return write([...statements, { sql: 'INSERT INTO no_such_table VALUES (1)' }]);
  };
};
/** Whether the project file on disk still holds a picture's bytes anywhere, free pages included. */
const fileHolds = (seed: number) => {
  const bytes = Buffer.from(picture(seed).image.original.bytes.slice(1000, 1200));
  return readFileSync(folder.path('Bey County.sbd')).includes(bytes);
};

describe('a video’s poster (schema 8)', () => {
  it('is a picture in use, so neither Empty Trash nor Clean up old pictures deletes it', async () => {
    // A video under the project, its poster an image record under it, as 2.2b links one; and a trashed frame, so
    // Empty Trash has something to do.
    const poster = picture(7);
    const probe = {
      codec: 'h264', width: 2560, height: 1440, sarNum: 1, sarDen: 1, fpsNum: 24000, fpsDen: 1001, durationFrames: 48,
      startTimecode: null, rotation: 0, hasAudio: false, hdr: false, bitDepth: 8,
    };
    await store.getState().apply(
      [
        { kind: 'create', record: { id: 'v', type: 'media', parentId: project.projectId, sortKey: 'X', props: videoProps(probe, { name: 'C0042.MP4' }, '', 'p') } },
        { kind: 'create', record: { id: 'p', type: 'media', parentId: 'v', sortKey: 'V', props: mediaProps(poster.image, poster.source) } },
      ],
      { alsoWrite: imageStatements(poster.image, new Date()) },
    );
    const gone = await frame();
    const trashed = await withPicture(gone, 1);
    await trash(gone);
    const sha = poster.image.original.sha256;

    await store.getState().emptyTrash();
    // Empty Trash ran: the trashed frame's picture is gone for good, and the poster's isn't.
    expect(await readOriginal(project.file, trashed)).toBeNull();
    expect(await readOriginal(project.file, sha)).not.toBeNull();
    expect((await historyOnlyPictures(project.file, { fresh: true })).map((p) => p.sha256)).not.toContain(sha);
    expect((await cleanUpPictures(project.file)).pictures).not.toContain(sha);
    expect(await readOriginal(project.file, sha)).not.toBeNull();
  });
});

describe('Empty Trash', () => {
  it('deletes trashed frames with their sketch and pictures for good, and keeps a picture another frame still uses', async () => {
    const [gone, kept] = [await frame(), await frame()];
    const own = await withPicture(gone, 1);
    const shared = await withPicture(kept, 2);
    // The same picture on the frame that's going, as a second media record.
    const second = setPicture(records(), gone, picture(2), project.file.path);
    await store.getState().apply(second.changes, { alsoWrite: second.alsoWrite });
    const stroke = addStroke(records(), gone, { tool: 'pen', points: [0.1, 0.1, 0.2, 0.2], width: 0.008, pressures: null });
    await store.getState().apply([stroke]);
    await trash(gone);

    const done = await store.getState().emptyTrash();
    expect(done?.removed).toBeGreaterThanOrEqual(4);
    expect(Object.values(records()).filter((r) => r.trashedAt !== null)).toEqual([]);
    expect(records()[gone]).toBeUndefined();
    expect(Object.values(records()).filter((r) => r.parentId === gone)).toEqual([]);
    expect(await readOriginal(project.file, own)).toBeNull();
    expect(await readThumbnail(project.file, own)).toBeNull();
    expect(await readOriginal(project.file, shared)).not.toBeNull();
    expect(shotFields(records()[kept]?.props ?? {}).number).toBe('4A');
  });

  it('deletes a trashed person for good, their phone gone from History and from the file (3.5)', async () => {
    const id = 'pe1';
    await store.getState().apply([{ kind: 'create', record: { id, type: 'person', parentId: project.projectId, sortKey: 'a', props: { name: 'Ana Ruiz' } } }]);
    await store.getState().apply([{ kind: 'update', id, set: { phone: '+1 212 555 0177' } }]);
    await store.getState().apply([{ kind: 'trash', id }]);
    expect(trashedRoots(Object.values(records()))).toContain(id);
    await store.getState().emptyTrash();
    expect(records()[id]).toBeUndefined();
    const left = await opsOfRecords(project.file, [id]);
    expect(left.every((op) => op.before === null && op.after === null)).toBe(true);
    await reopen();
    expect(readFileSync(folder.path('Bey County.sbd')).includes(Buffer.from('555 0177'))).toBe(false);
  });

  it('deletes only what the confirm counted: a frame trashed while it was up stays in the Trash', async () => {
    const [first, second] = [await frame(), await frame()];
    await trash(first);
    const confirmed = new Set(trashedRoots(Object.values(records())));
    await trash(second);
    expect(await store.getState().emptyTrash(confirmed)).not.toBeNull();
    expect(records()[first]).toBeUndefined();
    expect(typeof records()[second]?.trashedAt).toBe('string');
  });

  it('keeps pictures only History uses: that’s Clean up’s job, after its own confirm', async () => {
    const [undone, gone] = [await frame(), await frame()];
    const historyOnly = await withPicture(undone, 7);
    await store.getState().undo();
    await trash(gone);
    await store.getState().emptyTrash();
    expect(await readOriginal(project.file, historyOnly)).not.toBeNull();
    expect((await historyOnlyPictures(project.file)).map((p) => p.sha256)).toEqual([historyOnly]);
  });

  it('clears what only History holds under a deleted scene: a note and a picture made and undone there', async () => {
    const shot = await frame('sc4');
    await store.getState().apply([
      { kind: 'create', record: { id: 'n1', type: 'note', parentId: 'sc4', sortKey: 'Z', props: { text: 'SECRET-NOTE-TEXT-XYZ' } } },
    ]);
    await store.getState().undo();
    await withPicture(shot, 11);
    await store.getState().undo();
    await store.getState().apply([{ kind: 'trash', id: 'sc4' }]);
    await store.getState().emptyTrash();
    await store.getState().close();
    const bytes = readFileSync(folder.path('Bey County.sbd'));
    expect(bytes.includes(Buffer.from('SECRET-NOTE-TEXT-XYZ'))).toBe(false);
    expect(fileHolds(11)).toBe(false);
    await reopen();
  });

  it('keeps what only History holds under a parent that stays: a note made and undone in a live scene', async () => {
    await store.getState().apply([
      { kind: 'create', record: { id: 'n2', type: 'note', parentId: 'sc5', sortKey: 'Z', props: { text: 'KEPT-NOTE-TEXT' } } },
    ]);
    const made = (await log(project.file)).at(-1)?.id ?? null;
    await store.getState().undo();
    await trash(await frame('sc4'));
    await store.getState().emptyTrash();
    await restoreTo(project.file, made);
    await reopen();
    expect(records().n2?.props.text).toBe('KEPT-NOTE-TEXT');
  });

  it('leaves a stroke erased from a frame still on the board, so History can bring the sketch back', async () => {
    const [kept, gone] = [await frame(), await frame()];
    const stroke = addStroke(records(), kept, { tool: 'pen', points: [0.1, 0.1, 0.2, 0.2], width: 0.008, pressures: null });
    await store.getState().apply([stroke]);
    const strokeId = stroke.record.id ?? '';
    const drawn = (await log(project.file)).at(-1)?.id ?? null;
    await store.getState().apply(eraseStrokes([strokeId]));
    await trash(gone);

    // The person was told about one item: the frame. The erased stroke isn't in the Trash, so it isn't deleted.
    expect((await store.getState().emptyTrash())?.removed).toBe(1);
    expect(typeof records()[strokeId]?.trashedAt).toBe('string');
    await restoreTo(project.file, drawn);
    await reopen();
    expect(records()[strokeId]?.trashedAt).toBeNull();
    expect(records()[strokeId]?.parentId).toBe(kept);
  });

  it('can’t be undone: the stacks end at it, it’s in History as purges, and older steps lose those records’ data', async () => {
    const shot = await frame();
    await trash(shot);
    // Something to redo, so the redo stack really is ended by it.
    await frame();
    await store.getState().undo();
    expect(store.getState().canUndo).toBe(true);
    expect(store.getState().canRedo).toBe(true);
    await store.getState().emptyTrash();
    expect(store.getState().canUndo).toBe(false);
    expect(store.getState().canRedo).toBe(false);
    await store.getState().undo();
    expect(records()[shot]).toBeUndefined();
    const groups = await log(project.file);
    expect(groups.at(-1)?.kind).toBe('empty_trash');
    const ops = await project.file.query('SELECT kind, before, after FROM ops WHERE record_id = ? ORDER BY seq', [shot]);
    expect(ops.map((o) => [o.kind, o.before, o.after])).toEqual([
      ['create', null, null],
      ['trash', null, null],
      ['purge', null, null],
    ]);
  });

  it('never brings a deleted record back through a History restore, nor moves one under a deleted parent', async () => {
    const moved = await frame('sc4');
    const before = (await log(project.file)).at(-1)?.id ?? null;
    // Moved out of scene 4, then scene 4 deleted for good.
    await store.getState().applyWith((now) => ({ changes: moveItem(now, project.projectId, moved, 'sc5', null) }));
    await store.getState().apply([{ kind: 'trash', id: 'sc4' }]);
    await store.getState().emptyTrash();

    await reopen();
    await restoreTo(project.file, before);
    await reopen();
    expect(records().sc4).toBeUndefined();
    // Its place at that point was under scene 4, which is gone: it stays in scene 5, as it is there, number and all.
    expect(records()[moved]?.parentId).toBe('sc5');
    expect(shotFields(records()[moved]?.props ?? {}).number).toBe('5A');
  });

  it('keeps the scene a frame stays in as it is now, so no two frames share a slate number', async () => {
    const stays = await frame('sc5');
    const moved = await frame('sc4');
    const before = (await log(project.file)).at(-1)?.id ?? null;
    // Moved to the front of scene 5: it's 5A there now, and the frame that was 5A is 5B.
    await store.getState().applyWith((now) => ({ changes: moveItem(now, project.projectId, moved, 'sc5', stays) }));
    await store.getState().apply([{ kind: 'update', id: 'sc5', set: { name: 'Road' } }]);
    await store.getState().apply([{ kind: 'trash', id: 'sc4' }]);
    await store.getState().emptyTrash();

    await restoreTo(project.file, before);
    await reopen();
    const number = (id: string) => shotFields(records()[id]?.props ?? {}).number;
    expect([number(moved), number(stays)]).toEqual(['5A', '5B']);
    expect(records().sc5?.props.name).toBe('Road');
  });

  it('never puts a scene back on a number a scene kept as it is now has taken, nor its frames on one slate number', async () => {
    const moved = await frame('sc4');
    const other = await frame('sc5');
    const before = (await log(project.file)).at(-1)?.id ?? null;
    // Scene 5 becomes 9; a new scene takes 5, and the frame from scene 4 moves into it as 5A.
    await store.getState().applyWith((now) => ({ changes: setSceneNumber(now, project.projectId, 'sc5', '9') }));
    const added = addScene(records(), project.projectId);
    await store.getState().apply([added]);
    await store.getState().applyWith((now) => ({ changes: setSceneNumber(now, project.projectId, added.record.id, '5') }));
    await store.getState().applyWith((now) => ({ changes: moveItem(now, project.projectId, moved, added.record.id, null) }));
    await store.getState().apply([{ kind: 'trash', id: 'sc4' }]);
    await store.getState().emptyTrash();

    await restoreTo(project.file, before);
    await reopen();
    const live = Object.values(records()).filter((r) => r.trashedAt === null);
    const scenes = live.filter((r) => r.type === 'scene').map((r) => r.props.number);
    const frames = live.filter((r) => r.type === 'shot').map((r) => shotFields(r.props).number);
    expect(new Set(scenes).size).toBe(scenes.length);
    expect(new Set(frames).size).toBe(frames.length);
    expect(records()[moved]?.parentId).toBe(added.record.id);
    expect(records()[other]?.parentId).toBe('sc5');
  });

  it('keeps a scene kept as it is now with the location it names, so its location is never deleted from under it', async () => {
    const moved = await frame('sc4');
    const before = (await log(project.file)).at(-1)?.id ?? null;
    await store.getState().applyWith((now) => ({ changes: moveItem(now, project.projectId, moved, 'sc5', null) }));
    await store.getState().applyWith((now) => ({ changes: setSceneLocation(now, project.projectId, 'sc5', 'Diner') }));
    await store.getState().apply([{ kind: 'trash', id: 'sc4' }]);
    await store.getState().emptyTrash();

    await restoreTo(project.file, before);
    await reopen();
    const locationId = records().sc5?.props.location_id;
    expect(typeof locationId).toBe('string');
    expect(typeof locationId === 'string' ? records()[locationId]?.props.name : null).toBe('Diner');
  });

  it('keeps a frame kept as it is now with its newer picture and sketch, so nothing it shows is deleted', async () => {
    const moved = await frame('sc4');
    const before = (await log(project.file)).at(-1)?.id ?? null;
    await store.getState().applyWith((now) => ({ changes: moveItem(now, project.projectId, moved, 'sc5', null) }));
    const sha = await withPicture(moved, 10);
    await store.getState().apply([addStroke(records(), moved, { tool: 'pen', points: [0.1, 0.1, 0.2, 0.2], width: 0.008, pressures: null })]);
    await store.getState().apply([{ kind: 'trash', id: 'sc4' }]);
    await store.getState().emptyTrash();

    await restoreTo(project.file, before);
    await reopen();
    const mediaId = shotFields(records()[moved]?.props ?? {}).mediaId ?? '';
    expect(records()[mediaId]?.trashedAt).toBeNull();
    expect(Object.values(records()).filter((r) => r.type === 'stroke' && r.parentId === moved && r.trashedAt === null)).toHaveLength(1);
    expect(await historyOnlyPictures(project.file)).toEqual([]);
    expect(await readOriginal(project.file, sha)).not.toBeNull();
  });

  it('restores a point from before a scene that a frame moved into, keeping both, when the frame’s first scene is gone', async () => {
    const moved = await frame('sc4');
    const before = (await log(project.file)).at(-1)?.id ?? null;
    await store.getState().apply([
      { kind: 'create', record: { id: 'sc6', type: 'scene', parentId: project.projectId, sortKey: 'X', props: { number: '6' } } },
    ]);
    await store.getState().applyWith((now) => ({ changes: moveItem(now, project.projectId, moved, 'sc6', null) }));
    await store.getState().apply([{ kind: 'update', id: 'sc5', set: { name: 'Road' } }]);
    await store.getState().apply([{ kind: 'trash', id: 'sc4' }]);
    await store.getState().emptyTrash();

    // Scene 6 came after the point, but the frame stays in it, so it stays too; the rest goes back.
    expect(await restoreTo(project.file, before)).not.toBeNull();
    await reopen();
    expect(records().sc6).toBeDefined();
    expect(records()[moved]?.parentId).toBe('sc6');
    expect(records().sc5?.props.name).toBeUndefined();
  });

  it('restores a point whose frame and sketch were undone and then deleted for good with their scene: both stay away', async () => {
    const shot = await frame('sc4');
    await store.getState().apply([addStroke(records(), shot, { tool: 'pen', points: [0.1, 0.1, 0.2, 0.2], width: 0.008, pressures: null })]);
    const point = (await log(project.file)).at(-1)?.id ?? null;
    await store.getState().undo();
    await store.getState().undo();
    await store.getState().apply([{ kind: 'update', id: 'sc5', set: { name: 'Road' } }]);
    await store.getState().apply([{ kind: 'trash', id: 'sc4' }]);
    await store.getState().emptyTrash();

    expect(await restoreTo(project.file, point)).not.toBeNull();
    await reopen();
    expect(records()[shot]).toBeUndefined();
    expect(Object.values(records()).filter((r) => r.type === 'stroke')).toEqual([]);
    // What could come back did: scene 5's name from before the point.
    expect(records().sc5?.props.name).toBeUndefined();
  });

  it('is still done after the project is closed and opened again, and edits go on as before', async () => {
    const shot = await frame();
    await trash(shot);
    await store.getState().emptyTrash();
    await reopen();
    expect(records()[shot]).toBeUndefined();
    const next = await frame();
    expect(shotFields(records()[next]?.props ?? {}).number).toBe('4A');
    await store.getState().undo();
    expect(records()[next]).toBeUndefined();
  });

  it('changes nothing when the write dies halfway: the Trash and its pictures are all still there', async () => {
    const shot = await frame();
    const sha = await withPicture(shot, 3);
    await trash(shot);
    failNextWrite();
    expect(await store.getState().emptyTrash()).toBeNull();
    expect(store.getState().error).not.toBeNull();
    await reopen();
    expect(records()[shot]).toBeDefined();
    expect(typeof records()[shot]?.trashedAt).toBe('string');
    expect(Object.values(records()).filter((r) => r.parentId === shot)).not.toEqual([]);
    expect(await readOriginal(project.file, sha)).not.toBeNull();
    expect((await log(project.file)).some((g) => g.kind === 'empty_trash')).toBe(false);
    // And it works once the file is well again, and the picture's bytes are gone from the file itself.
    expect(fileHolds(3)).toBe(true);
    await store.getState().emptyTrash();
    expect(records()[shot]).toBeUndefined();
    expect(fileHolds(3)).toBe(false);
  });
});

describe('Clean up old pictures', () => {
  it('finds pictures only History uses, deletes them for good, and leaves every picture on the board or in the Trash', async () => {
    const [shown, trashed, undone] = [await frame(), await frame(), await frame()];
    const onBoard = await withPicture(shown, 4);
    const inTrash = await withPicture(trashed, 5);
    await trash(trashed);
    const historyOnly = await withPicture(undone, 6);
    await store.getState().undo();
    expect((await historyOnlyPictures(project.file)).map((p) => p.sha256)).toEqual([historyOnly]);

    const done = await store.getState().cleanUpPictures();
    expect(done?.removed).toBe(1);
    expect(await readOriginal(project.file, historyOnly)).toBeNull();
    expect(await readOriginal(project.file, onBoard)).not.toBeNull();
    expect(await readOriginal(project.file, inTrash)).not.toBeNull();
    expect(await historyOnlyPictures(project.file)).toEqual([]);
    expect(fileHolds(6)).toBe(false);
    expect(fileHolds(4)).toBe(true);
  });

  it('tells History it ran, though it changes no record and no undo state, so older steps say the picture went', async () => {
    const shot = await frame();
    await withPicture(shot, 3);
    await store.getState().undo();
    const before = store.getState();
    expect((await store.getState().cleanUpPictures())?.removed).toBe(1);
    const after = store.getState();
    expect(after.records).toBe(before.records);
    expect([after.canUndo, after.canRedo]).toEqual([before.canUndo, before.canRedo]);
    expect(after.deletedForGood).toBe(before.deletedForGood + 1);
    // Nothing left to clean up: nothing to read again.
    await store.getState().cleanUpPictures();
    expect(store.getState().deletedForGood).toBe(after.deletedForGood);
    // Empty Trash says so too.
    await trash(shot);
    expect(await store.getState().emptyTrash()).not.toBeNull();
    expect(store.getState().deletedForGood).toBe(after.deletedForGood + 1);
  });

  it('keeps a picture one ⌘Z can bring back: the frame a History restore took away', async () => {
    const point = (await log(project.file)).at(-1)?.id ?? null;
    const shot = await frame();
    const sha = await withPicture(shot, 12);
    await restoreTo(project.file, point);
    await reopen();
    expect(await historyOnlyPictures(project.file)).toEqual([]);
    await store.getState().cleanUpPictures();
    await store.getState().undo();
    expect(await readOriginal(project.file, sha)).not.toBeNull();
    expect(shotFields(records()[shot]?.props ?? {}).mediaId).toBeTruthy();
  });

  it('still cleans up a picture added and then undone, once a new edit has cleared redo', async () => {
    const shot = await frame();
    const sha = await withPicture(shot, 13);
    await store.getState().undo();
    await store.getState().apply([{ kind: 'update', id: 'sc4', set: { name: 'Road' } }]);
    expect((await historyOnlyPictures(project.file)).map((p) => p.sha256)).toEqual([sha]);
  });

  it('deletes only the pictures the confirm counted', async () => {
    const [one, two] = [await frame(), await frame()];
    const counted = await withPicture(one, 8);
    await store.getState().undo();
    const confirmed = new Set((await historyOnlyPictures(project.file)).map((p) => p.sha256));
    // Another one is left to History while the confirm is up.
    const later = await withPicture(two, 9);
    await store.getState().undo();
    expect((await store.getState().cleanUpPictures(confirmed))?.removed).toBe(1);
    expect(await readOriginal(project.file, counted)).toBeNull();
    expect(await readOriginal(project.file, later)).not.toBeNull();
  });

  it('lets History restore a point where the picture showed: the frame names it again, and it reads as missing', async () => {
    const shot = await frame();
    const sha = await withPicture(shot, 9);
    const point = (await log(project.file)).at(-1)?.id ?? null;
    await store.getState().undo();
    await store.getState().cleanUpPictures();
    await reopen();
    expect(await restoreTo(project.file, point)).not.toBeNull();
    await reopen();
    expect(shotFields(records()[shot]?.props ?? {}).mediaId).not.toBeNull();
    expect(await readOriginal(project.file, sha)).toBeNull();
  });

  it('leaves redo working: the step comes back with its picture shown as removed, and it all lasts a restart', async () => {
    const shot = await frame();
    const sha = await withPicture(shot, 7);
    await store.getState().undo();
    await store.getState().cleanUpPictures();
    await store.getState().redo();
    const mediaId = shotFields(records()[shot]?.props ?? {}).mediaId;
    expect(mediaId).not.toBeNull();
    expect(await readOriginal(project.file, sha)).toBeNull();
    await reopen();
    expect(shotFields(records()[shot]?.props ?? {}).mediaId).toBe(mediaId);
    expect(await readOriginal(project.file, sha)).toBeNull();
  });

  it('keeps a picture a named version shows until the version is deleted, so Open version still has it', async () => {
    const shot = await frame();
    const sent = await withPicture(shot, 10);
    await nameVersion(project.file, { name: 'Board sent to client', opGroupId: (await log(project.file)).at(-1)?.id ?? '' });
    // Taken back off the frame, so no record shows it: only History and the version do.
    await store.getState().undo();
    // One no version shows, which Clean up still takes.
    const tried = await withPicture(shot, 11);
    await store.getState().undo();
    expect((await historyOnlyPictures(project.file)).map((p) => p.sha256)).toEqual([tried]);
    expect((await store.getState().cleanUpPictures())?.removed).toBe(1);
    expect(await readOriginal(project.file, sent)).not.toBeNull();

    // Deleting the version leaves the picture to History alone.
    const [version] = await listVersions(project.file);
    if (!version) throw new Error('no version');
    const other = await nameVersion(project.file, { name: 'Spare', opGroupId: version.opGroupId });
    await deleteVersion(project.file, other);
    expect(await historyOnlyPictures(project.file)).toEqual([]);

    await openVersionCopy(version, { store, driver: nodeDriver });
    const copy = store.getState().project;
    const mediaId = shotFields(records()[shot]?.props ?? {}).mediaId ?? '';
    expect(records()[mediaId]?.props.file).toBe(sent);
    expect(await readOriginal(copy?.file ?? project.file, sent)).not.toBeNull();

    await reopen();
    await deleteVersion(project.file, version.id);
    expect((await historyOnlyPictures(project.file)).map((p) => p.sha256)).toEqual([sent]);
  });

  it('keeps a picture a version names after an earlier read took in the log', async () => {
    const shot = await frame();
    const tried = await withPicture(shot, 14);
    await store.getState().undo();
    await nameVersion(project.file, { name: 'Before', opGroupId: (await log(project.file)).at(-1)?.id ?? '' });
    expect((await historyOnlyPictures(project.file)).map((p) => p.sha256)).toEqual([tried]);
    // Written after that read: only the new writes are read next time, and they still count.
    const sent = await withPicture(shot, 15);
    await nameVersion(project.file, { name: 'Board sent to client', opGroupId: (await log(project.file)).at(-1)?.id ?? '' });
    await store.getState().undo();
    expect((await historyOnlyPictures(project.file)).map((p) => p.sha256)).toEqual([tried]);
    expect((await store.getState().cleanUpPictures())?.removed).toBe(1);
    expect(await readOriginal(project.file, sent)).not.toBeNull();
  });

  it('deletes nothing when the write dies halfway', async () => {
    const shot = await frame();
    const sha = await withPicture(shot, 8);
    await store.getState().undo();
    failNextWrite();
    await store.getState().cleanUpPictures();
    expect(store.getState().error).not.toBeNull();
    await reopen();
    expect(await readOriginal(project.file, sha)).not.toBeNull();
    expect(await readThumbnail(project.file, sha)).not.toBeNull();
  });
});

describe('Clean up old pictures and the kept script (7.7)', () => {
  const DRAFT = 'INT. TICKET OFFICE - DAWN\n\nMara counts the till.\n';
  const REVISED = `${DRAFT}\nEXT. DECK - NIGHT\n\nWind.\n`;
  const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
  const importScript = (text: string) => writeImport(store, project.projectId, { fileName: 'Harbor Lights.fountain', script: parseFountain(text), text, format: 'fountain' });
  const keptFile = () => projectScript(records(), project.projectId)?.props.file;
  const loose = async () => (await historyOnlyPictures(project.file, { fresh: true })).map((p) => p.sha256);
  /** A PDF attached to the project, its bytes stored with it, as the Assets tile adds one. */
  const attachPdf = async (seed: number) => {
    const bytes = new TextEncoder().encode(`%PDF-1.4\n% Harbor Lights call sheet ${String(seed)}\n`);
    const hash = createHash('sha256').update(bytes).digest('hex');
    await store.getState().applyWith((now) => ({ changes: newPdf(now, project.projectId, `Sheet ${String(seed)}.pdf`, hash, bytes.length), alsoWrite: [pdfFileStatement(hash, bytes, new Date().toISOString())] }));
    return hash;
  };
  /** Empty Trash of a frame, which ends the undo and redo stacks. */
  const emptyTheTrash = async () => {
    const gone = await frame();
    await trash(gone);
    expect(await store.getState().emptyTrash()).not.toBeNull();
  };

  it('keeps an undone revision’s text through Clean up, so redo finds it', async () => {
    await importScript(DRAFT);
    await importScript(REVISED);
    await store.getState().undo();
    expect(keptFile()).toBe(sha(DRAFT));
    // Settings → Storage never counts it, and Clean up never takes it.
    expect(await loose()).toEqual([]);
    await store.getState().cleanUpPictures();
    expect(await readOriginal(project.file, sha(REVISED))).not.toBeNull();
    await store.getState().redo();
    expect(keptFile()).toBe(sha(REVISED));
    expect(new TextDecoder().decode((await readOriginal(project.file, sha(REVISED)))?.bytes)).toBe(REVISED);
  });

  it('keeps the text a revision replaced through Clean up after Empty Trash ended the stacks', async () => {
    await importScript(DRAFT);
    await importScript(REVISED);
    await emptyTheTrash();
    expect(store.getState().canUndo).toBe(false);
    expect(await loose()).not.toContain(sha(DRAFT));
    await store.getState().cleanUpPictures();
    expect(new TextDecoder().decode((await readOriginal(project.file, sha(DRAFT)))?.bytes)).toBe(DRAFT);
  });

  it('keeps an undone import’s text through Clean up once a new edit has cleared redo', async () => {
    await importScript(DRAFT);
    await store.getState().undo();
    expect(keptFile()).toBeUndefined();
    await store.getState().apply([{ kind: 'update', id: 'sc4', set: { name: 'Road' } }]);
    expect(store.getState().canRedo).toBe(false);
    expect(await loose()).toEqual([]);
    await store.getState().cleanUpPictures();
    expect(await readOriginal(project.file, sha(DRAFT))).not.toBeNull();
  });

  it('keeps a PDF’s bytes that History names, in every case', async () => {
    const pdfOf = (hash: string) => Object.values(records()).find((r) => r.type === 'media' && r.props.file === hash);
    // Undone, then a new edit clears redo.
    const undone = await attachPdf(1);
    await store.getState().undo();
    await store.getState().apply([{ kind: 'update', id: 'sc4', set: { name: 'Road' } }]);
    expect(store.getState().canRedo).toBe(false);
    expect(await loose()).not.toContain(undone);
    await store.getState().cleanUpPictures();
    expect(await readOriginal(project.file, undone)).not.toBeNull();
    // Undone, on the redo stack: Clean up leaves it, and the redo brings the PDF back with its bytes.
    const redoable = await attachPdf(2);
    await store.getState().undo();
    expect(pdfOf(redoable)).toBeUndefined();
    expect(await loose()).not.toContain(redoable);
    await store.getState().cleanUpPictures();
    expect(await readOriginal(project.file, redoable)).not.toBeNull();
    await store.getState().redo();
    expect(pdfOf(redoable)?.props.kind).toBe('pdf');
    expect((await readOriginal(project.file, redoable))?.mime).toBe('application/pdf');
    await store.getState().undo();
    // Undone, then Empty Trash ends the stacks: both still never listed, never deleted.
    await emptyTheTrash();
    expect(store.getState().canUndo).toBe(false);
    expect(await loose()).not.toContain(undone);
    expect(await loose()).not.toContain(redoable);
    await store.getState().cleanUpPictures();
    expect(await readOriginal(project.file, undone)).not.toBeNull();
    expect(await readOriginal(project.file, redoable)).not.toBeNull();
  });

  it('deletes a loose picture and keeps a loose PDF: the count and the confirm’s number are the picture’s alone', async () => {
    const shot = await frame();
    const pictureSha = await withPicture(shot, 21);
    await store.getState().undo();
    const pdf = await attachPdf(3);
    await store.getState().undo();
    await store.getState().apply([{ kind: 'update', id: 'sc4', set: { name: 'Road' } }]);
    const counted = new Set(await loose());
    expect([...counted]).toEqual([pictureSha]);
    let asked = '';
    const done = await cleanUpConfirmed(store, { current: false }, counted, (text) => {
      asked = text;
      return Promise.resolve(true);
    });
    expect(asked).toBe(tn('storage.cleanUpConfirm', 1));
    expect(done.ran && done.result?.removed).toBe(1);
    expect(await readOriginal(project.file, pictureSha)).toBeNull();
    expect(await readOriginal(project.file, pdf)).not.toBeNull();
  });

  it('keeps an issued call sheet’s PDF that was undone', async () => {
    await store.getState().apply([
      { kind: 'create', record: { id: 'day1', type: 'shoot_day', parentId: project.projectId, sortKey: 'a', props: { date: '2030-11-16', call_time: '07:00' } } },
      { kind: 'create', record: { id: 'f1', type: 'shot', parentId: 'sc4', sortKey: 'a', props: { number: '4A', shoot_day_id: 'day1' } } },
    ]);
    const bytes = new TextEncoder().encode('%PDF-1.4\n% Harbor Lights call sheet, day 1\n');
    const hash = createHash('sha256').update(bytes).digest('hex');
    const issued = await writeIssue(store, {
      projectId: project.projectId, dayId: 'day1', version: 1, author: 'local', issuedAt: new Date('2030-11-16T23:04:00Z'),
      zone: 'America/New_York', sha256: hash, bytes, byteSize: bytes.length, name: 'Call sheet.pdf', fingerprint: 'f',
    });
    expect(issued.kind).toBe('issued');
    await store.getState().undo();
    expect(Object.values(records()).some((r) => r.props.file === hash)).toBe(false);
    expect(await loose()).not.toContain(hash);
    await store.getState().cleanUpPictures();
    expect((await readOriginal(project.file, hash))?.mime).toBe('application/pdf');
  });

  it('lets Empty Trash delete a PDF’s bytes once its record is deleted for good, as before', async () => {
    const hash = await attachPdf(4);
    const id = Object.values(records()).find((r) => r.props.file === hash)?.id ?? '';
    await store.getState().apply([{ kind: 'trash', id }]);
    expect(await store.getState().emptyTrash()).not.toBeNull();
    expect(records()[id]).toBeUndefined();
    expect(await readOriginal(project.file, hash)).toBeNull();
  });

  it('decides by the stored type: a record of kind pdf whose stored bytes are a JPEG is a picture, and goes', async () => {
    const jpeg = picture(22).image;
    await store.getState().apply(
      [{ kind: 'create', record: { id: 'odd', type: 'media', parentId: project.projectId, sortKey: 'Y', props: { kind: 'pdf', file: jpeg.original.sha256, source_name: 'Sheet.pdf', byte_size: jpeg.original.bytes.length } } }],
      { alsoWrite: imageStatements(jpeg, new Date()) },
    );
    await store.getState().undo();
    await store.getState().apply([{ kind: 'update', id: 'sc4', set: { name: 'Road' } }]);
    expect(await loose()).toEqual([jpeg.original.sha256]);
    expect((await store.getState().cleanUpPictures())?.removed).toBe(1);
    expect(await readOriginal(project.file, jpeg.original.sha256)).toBeNull();
  });

  it('decides by the stored type when one hash is named by a PDF record and by a picture record', async () => {
    // JPEG bytes named by both: a picture, so it goes once neither names it live.
    const jpeg = picture(23).image;
    const jpegSha = jpeg.original.sha256;
    await store.getState().apply(
      [
        { kind: 'create', record: { id: 'asPdf', type: 'media', parentId: project.projectId, sortKey: 'Y', props: { kind: 'pdf', file: jpegSha, source_name: 'Sheet.pdf', byte_size: jpeg.original.bytes.length } } },
        { kind: 'create', record: { id: 'asImage', type: 'media', parentId: project.projectId, sortKey: 'Z', props: mediaProps(jpeg) } },
      ],
      { alsoWrite: imageStatements(jpeg, new Date()) },
    );
    await store.getState().undo();
    // PDF bytes named by both (a hand-edited image record naming a PDF's hash): not a picture, so it stays.
    const pdf = await attachPdf(5);
    await store.getState().apply([{ kind: 'create', record: { id: 'imageOfPdf', type: 'media', parentId: project.projectId, sortKey: 'Zz', props: { kind: 'image', file: pdf, mime: 'image/jpeg', width: 10, height: 10 } } }]);
    await store.getState().undo();
    await store.getState().undo();
    await store.getState().apply([{ kind: 'update', id: 'sc4', set: { name: 'Road' } }]);
    expect(await loose()).toEqual([jpegSha]);
    await store.getState().cleanUpPictures();
    expect(await readOriginal(project.file, jpegSha)).toBeNull();
    expect(await readOriginal(project.file, pdf)).not.toBeNull();
  });

  it('lets Empty Trash delete the text once the script record itself is deleted for good', async () => {
    await importScript(DRAFT);
    await importScript(REVISED);
    const id = projectScript(records(), project.projectId)?.id ?? '';
    await store.getState().apply([{ kind: 'trash', id }]);
    const done = await store.getState().emptyTrash();
    expect(done).not.toBeNull();
    expect(records()[id]).toBeUndefined();
    expect(await readOriginal(project.file, sha(DRAFT))).toBeNull();
    expect(await readOriginal(project.file, sha(REVISED))).toBeNull();
  });
});

describe('Clean up old pictures on a long project', () => {
  /**
   * `groups` steps of `perGroup` sketch edits each, appended to the log as commit writes them: built in SQL, since
   * writing 60k ops through the store takes minutes, and what's tested is how Clean up reads them.
   */
  const longLog = async (groups: number, perGroup: number): Promise<string[]> => {
    const [top] = await project.file.query(
      'SELECT (SELECT coalesce(max(seq), 0) FROM ops) AS op, (SELECT coalesce(max(seq), 0) FROM op_groups) AS grp',
    );
    const [op, grp] = [Number(top?.op ?? 0), Number(top?.grp ?? 0)];
    const at = '2026-11-04T09:00:00.000Z';
    const stroke = (n: string) =>
      `json_object('id', 'stroke-' || ${n}, 'type', 'stroke', 'parentId', 'sc4', 'sortKey', 'a', 'props', json_object('tool', 'pen', 'width', ${n}), 'trashedAt', NULL, 'trashedBy', NULL, 'createdAt', '${at}', 'updatedAt', '${at}')`;
    await project.file.tx([
      {
        sql: `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
          INSERT INTO op_groups (id, seq, kind, target_group_id, restore_to, stack_below, undo_top, redo_top, author,
            timestamp, created_at, updated_at)
          SELECT 'long-' || i, ? + i, 'edit', NULL, NULL, NULL, 'long-' || i, NULL, 'local', ?, ?, ? FROM n`,
        params: [groups, grp, at, at, at],
      },
      {
        sql: `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
          INSERT INTO ops (id, seq, group_id, record_id, kind, before, after, author, timestamp, created_at, updated_at)
          SELECT 'long-op-' || i, ? + i, 'long-' || ((i - 1) / CAST(? AS INTEGER) + 1), 'stroke-' || (i % 500), 'update',
            ${stroke('(i - 1)')}, ${stroke('i')}, 'local', ?, ?, ? FROM n`,
        params: [groups * perGroup, op, perGroup, at, at, at],
      },
    ]);
    return Array.from({ length: groups }, (_, i) => `long-${String(i + 1)}`);
  };

  it('stays quick with 60k ops and 30 named versions, so Settings → Storage keeps up with every edit', async () => {
    const shot = await frame();
    const sent = await withPicture(shot, 12);
    await nameVersion(project.file, { name: 'Board sent to client', opGroupId: (await log(project.file)).at(-1)?.id ?? '' });
    await store.getState().undo();
    const tried = await withPicture(shot, 13);
    await store.getState().undo();
    const steps = await longLog(6000, 10);
    for (let i = 1; i < 30; i += 1) await nameVersion(project.file, { name: `Cut ${String(i)}`, opGroupId: steps[i * 200] ?? '' });
    // The first read takes in the whole log once.
    expect((await historyOnlyPictures(project.file)).map((p) => p.sha256)).toEqual([tried]);

    // Then the reads after each edit, as the tile makes them. One shows the version's picture again on another frame,
    // and is undone, so the log's newest writes name it: they're read too.
    const other = await frame();
    await withPicture(other, 12);
    await store.getState().undo();
    const start = performance.now();
    const found = (await historyOnlyPictures(project.file)).map((p) => p.sha256);
    const ms = performance.now() - start;
    // Still right: the version keeps the picture it shows, and the one no version shows is History's alone.
    expect(found).toEqual([tried]);
    expect(found).not.toContain(sent);
    expect((await historyOnlyPictures(project.file, { fresh: true })).map((p) => p.sha256)).toEqual([tried]);
    // Reading only the new writes and then through the indexes takes a few ms; joining every op after every point
    // took over a second, and reading the whole log each time about a tenth. Generous for a slow machine.
    expect(ms).toBeLessThan(40);
  });
});

describe('Empty Trash and a picture a frame still shows (Kevin, Dec 7)', () => {
  const mediaOf = (shotId: string) => {
    const media = records()[shotId]?.props.media_id;
    if (typeof media !== 'string') throw new Error(`no picture on ${shotId}`);
    return media;
  };
  // A picture in the Trash while its frame, on the board, still names it (as a Bring back before Dec 7 could leave it).
  const shownInTrash = async (seed: number) => {
    const shot = await frame();
    const sha = await withPicture(shot, seed);
    const media = mediaOf(shot);
    await store.getState().apply([{ kind: 'trash', id: media }]);
    return { shot, sha, media };
  };

  it('brings the picture out of the Trash first, with its bytes, so the frame draws it; and deletes the rest', async () => {
    const shown = await shownInTrash(21);
    const gone = await frame();
    const goneSha = await withPicture(gone, 22);
    await trash(gone);
    const steps = (await log(project.file)).length;

    const done = await store.getState().emptyTrash();
    expect(done?.broughtOut).toBe(1);
    expect(records()[gone]).toBeUndefined();
    expect(await readOriginal(project.file, goneSha)).toBeNull();
    expect(records()[shown.media]?.trashedAt).toBeNull();
    expect(mediaOf(shown.shot)).toBe(shown.media);
    expect(pictureView(records(), shotFields(records()[shown.shot]?.props ?? {}))?.sha256).toBe(shown.sha);
    expect(await readOriginal(project.file, shown.sha)).not.toBeNull();
    expect(await readThumbnail(project.file, shown.sha)).not.toBeNull();
    // Two steps: the restore, then Empty Trash's own.
    expect((await log(project.file)).slice(steps).map((g) => g.kind)).toEqual(['edit', 'empty_trash']);
    // Still there after a reopen, and Clean up old pictures doesn't take it either.
    await reopen();
    expect(records()[shown.media]?.trashedAt).toBeNull();
    expect(await readOriginal(project.file, shown.sha)).not.toBeNull();
    expect((await cleanUpPictures(project.file)).pictures).not.toContain(shown.sha);
  });

  it('follows the same rule for the items the person confirmed (`only`)', async () => {
    const shown = await shownInTrash(23);
    const gone = await frame();
    await trash(gone);
    const done = await store.getState().emptyTrash(new Set(trashedRoots(Object.values(records()))));
    expect(done?.broughtOut).toBe(1);
    expect(records()[gone]).toBeUndefined();
    expect(records()[shown.media]?.trashedAt).toBeNull();
    expect(await readOriginal(project.file, shown.sha)).not.toBeNull();
  });

  it('shows the Trash as empty when that picture is all it holds; Empty Trash then only brings it out, and says so', async () => {
    const shown = await shownInTrash(24);
    expect(trashItems(records(), project.projectId)).toEqual([]);
    const steps = (await log(project.file)).length;
    const done = await store.getState().emptyTrash();
    expect(done).toEqual({ removed: 0, freed: 0, broughtOut: 1 });
    // One step, the restore; nothing deleted.
    expect((await log(project.file)).slice(steps).map((g) => g.kind)).toEqual(['edit']);
    expect(records()[shown.media]?.trashedAt).toBeNull();
    expect(pictureView(records(), shotFields(records()[shown.shot]?.props ?? {}))?.sha256).toBe(shown.sha);
    expect(store.getState().canUndo).toBe(true);
    // Nothing left: a second press finds an empty Trash.
    expect(await store.getState().emptyTrash()).toBeNull();
    // The words the Trash and Settings → Storage add after emptying, the same an open says.
    expect(tn('trash.mendedShown', 1)).toBe('Brought 1 picture out of the Trash: a frame still shows it.');
    expect(tn('trash.mendedShown', 2)).toBe('Brought 2 pictures out of the Trash: frames still show them.');
    setLocale('es');
    expect(tn('trash.mendedShown', 1)).toBe('Se sacó 1 imagen de la Papelera: un cuadro todavía la muestra.');
    expect(tn('trash.mendedShown', 2)).toBe('Se sacaron 2 imágenes de la Papelera: los cuadros todavía las muestran.');
    setLocale('en');
  });

  it('leaves the picture out of the confirm’s count, and tells the Trash tile how many came out', async () => {
    await shownInTrash(28);
    const gone = await frame();
    await trash(gone);
    expect(trashItems(records(), project.projectId).map((i) => i.id)).toEqual([gone]);
    const asked: string[] = [];
    const done = await emptyTrashConfirmed(store, { current: false }, (text) => {
      asked.push(text);
      return Promise.resolve(true);
    });
    expect(asked).toEqual([emptyTrashMessage(records(), 1)]);
    expect(asked[0]).toContain('1 item will be deleted for good');
    expect(done).toEqual({ ran: true, result: { items: 1, freed: 0, broughtOut: 1 } });
  });

  it('still deletes a trashed frame’s picture, and one only a trashed frame names', async () => {
    // A frame in the Trash with its picture under it.
    const gone = await frame();
    const goneSha = await withPicture(gone, 25);
    await trash(gone);
    // A picture in the Trash named only by a frame that's in the Trash too.
    const named = await shownInTrash(26);
    await trash(named.shot);
    // A frame on the board in a scene in the Trash: not on the board, so its picture in the Trash goes too.
    const inScene = await frame('sc5');
    const inSceneSha = await withPicture(inScene, 27);
    await store.getState().apply([{ kind: 'trash', id: mediaOf(inScene) }]);
    await store.getState().apply([{ kind: 'trash', id: 'sc5' }]);

    const done = await store.getState().emptyTrash();
    expect(done?.broughtOut).toBe(0);
    expect(Object.values(records()).filter((r) => r.trashedAt !== null)).toEqual([]);
    for (const sha of [goneSha, named.sha, inSceneSha]) expect(await readOriginal(project.file, sha)).toBeNull();
  });
});

describe('Empty Trash and the key image or company logo the project still uses (Kevin, Dec 7)', () => {
  const inner = (value: unknown, key: string): unknown =>
    value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>)[key] : undefined;
  const setKeyImage = (seed: number) => {
    const image: ThemeImage = { image: picture(seed).image, source: { name: `key-${String(seed)}.png` }, candidates: ['#1E6BD6'], previewUrl: '' };
    return store.getState().applyWith((now) => setTheme(now, project.projectId, { image }, { projectPath: project.file.path, osDark: false }));
  };
  const setLogo = (seed: number) => {
    const profile: CompanyProfile = {
      id: 'co1',
      name: 'Zima Blue Pictures',
      address: '',
      phone: '',
      email: '',
      website: '',
      logo: `data:image/png;base64,${String(seed)}`,
      brandColors: [],
      brandFonts: [],
    };
    return store.getState().applyWith((now) => attachCompany(now, project.projectId, profile, picture(seed).image, project.file.path));
  };
  const pointers = [
    { name: 'the key image', pointer: 'key_image' as const, set: setKeyImage, read: () => inner(records()[project.projectId]?.props.theme, 'image_id') },
    { name: 'the company logo', pointer: 'company_logo' as const, set: setLogo, read: () => inner(records()[project.projectId]?.props.company, 'logo_id') },
  ];
  const idOf = (read: () => unknown) => {
    const id = read();
    if (typeof id !== 'string') throw new Error('no picture');
    return id;
  };

  for (const p of pointers) {
    it(`brings ${p.name} out of the Trash first and never deletes it`, async () => {
      await p.set(31);
      const id = idOf(p.read);
      const sha = picture(31).image.original.sha256;
      // In the Trash while the project still names it, as a Bring back before Dec 7 could leave it.
      await store.getState().apply([{ kind: 'trash', id }]);
      expect(trashItems(records(), project.projectId)).toEqual([]);
      // The confirm counts no old logo for it: it isn't deleted.
      expect(oldCompanyLogos(records(), project.projectId)).toBe(0);
      const steps = (await log(project.file)).length;

      const done = await store.getState().emptyTrash();
      // Round 2: with the pointer it was brought out for, so the words name it.
      expect(done).toEqual({ removed: 0, freed: 0, broughtOut: 1, broughtOutBy: [p.pointer] });
      expect((await log(project.file)).slice(steps).map((g) => g.kind)).toEqual(['edit']);
      expect(records()[id]?.trashedAt).toBeNull();
      expect(idOf(p.read)).toBe(id);
      expect(await readOriginal(project.file, sha)).not.toBeNull();
      await reopen();
      expect(records()[id]?.trashedAt).toBeNull();
      expect(await readOriginal(project.file, sha)).not.toBeNull();
    });
  }

  it('still deletes a replaced key image and logo the project no longer uses, and brings nothing out', async () => {
    await setKeyImage(32);
    const oldKey = idOf(pointers[0]?.read ?? (() => null));
    await setKeyImage(33);
    await setLogo(34);
    const oldLogo = idOf(pointers[1]?.read ?? (() => null));
    await setLogo(35);
    expect(records()[oldKey]?.trashedAt).not.toBeNull();
    expect(records()[oldLogo]?.trashedAt).not.toBeNull();
    expect(oldCompanyLogos(records(), project.projectId)).toBe(1);

    const done = await store.getState().emptyTrash();
    expect(done?.broughtOut).toBe(0);
    expect(records()[oldKey]).toBeUndefined();
    expect(records()[oldLogo]).toBeUndefined();
    for (const seed of [32, 34]) expect(await readOriginal(project.file, picture(seed).image.original.sha256)).toBeNull();
    for (const seed of [33, 35]) expect(await readOriginal(project.file, picture(seed).image.original.sha256)).not.toBeNull();
  });

  it('round 2: tells the Trash tile and Settings → Storage which picture each was, and words it as an open does', async () => {
    // A frame's picture, the key image and the company logo, each in the Trash while still shown.
    const shot = await frame();
    await withPicture(shot, 36);
    const framePicture = records()[shot]?.props.media_id;
    if (typeof framePicture !== 'string') throw new Error('no picture');
    await setKeyImage(37);
    await setLogo(38);
    const key = idOf(pointers[0]?.read ?? (() => null));
    const logo = idOf(pointers[1]?.read ?? (() => null));
    await store.getState().apply([{ kind: 'trash', id: framePicture }, { kind: 'trash', id: key }, { kind: 'trash', id: logo }]);
    const gone = await frame();
    await trash(gone);

    const done = await emptyTrashConfirmed(store, { current: false }, () => Promise.resolve(true));
    expect(done.ran).toBe(true);
    const result = done.ran ? done.result : null;
    expect(result?.broughtOut).toBe(3);
    expect([...(result?.broughtOutBy ?? [])].sort()).toEqual(['company_logo', 'frame', 'key_image']);
    for (const id of [framePicture, key, logo]) expect(records()[id]?.trashedAt).toBeNull();
    expect(records()[gone]).toBeUndefined();
    expect(broughtOutLine(result?.broughtOut ?? 0, result?.broughtOutBy)).toBe(
      'Brought 1 picture out of the Trash: a frame still shows it. Brought the key image out of the Trash: the project still uses it. ' +
        'Brought the company logo out of the Trash: the project still uses it.',
    );
    setLocale('es');
    expect(broughtOutLine(result?.broughtOut ?? 0, result?.broughtOutBy)).toBe(
      'Se sacó 1 imagen de la Papelera: un cuadro todavía la muestra. Se sacó la imagen clave de la Papelera: el proyecto todavía la usa. ' +
        'Se sacó el logo de la empresa de la Papelera: el proyecto todavía lo usa.',
    );
    setLocale('en');
    // Frames alone read as they always have: counted, no list of pointers.
    expect(broughtOutLine(2)).toBe('Brought 2 pictures out of the Trash: frames still show them.');
    expect(broughtOutLine(0)).toBe('');
  });

  it('round 2: a key image alone is named, never counted as a frame’s picture', async () => {
    await setKeyImage(39);
    const key = idOf(pointers[0]?.read ?? (() => null));
    await store.getState().apply([{ kind: 'trash', id: key }]);
    const gone = await frame();
    await trash(gone);
    const done = await emptyTrashConfirmed(store, { current: false }, () => Promise.resolve(true));
    expect(done).toEqual({ ran: true, result: { items: 1, freed: 0, broughtOut: 1, broughtOutBy: ['key_image'] } });
    const result = done.ran ? done.result : null;
    expect(broughtOutLine(result?.broughtOut ?? 0, result?.broughtOutBy)).toBe('Brought the key image out of the Trash: the project still uses it.');
  });

  it('round 2: a hand-edited key image naming a PDF asset is no key image: Empty Trash deletes the PDF', async () => {
    const bytes = new TextEncoder().encode('%PDF-1.4 call sheet');
    const hash = createHash('sha256').update(bytes).digest('hex');
    await store.getState().applyWith((now) => ({
      changes: newPdf(now, project.projectId, 'Sheet.pdf', hash, bytes.length, 'pdf1'),
      alsoWrite: [pdfFileStatement(hash, bytes, new Date().toISOString())],
    }));
    // The theme's image_id typed by hand to name the PDF, and the PDF deleted to the Trash.
    await store.getState().apply([{ kind: 'update', id: project.projectId, set: { theme: { image_id: 'pdf1' } } }, { kind: 'trash', id: 'pdf1' }]);
    expect(trashItems(records(), project.projectId).map((i) => i.id)).toContain('pdf1');

    const done = await store.getState().emptyTrash();
    expect(done?.broughtOut).toBe(0);
    expect(records()['pdf1']).toBeUndefined();
    // And the theme never reads it as its image, in or out of the Trash.
    expect(currentTheme(records(), project.projectId, false).imageId).toBeNull();
  });

  it('round 2: the theme never reads a PDF asset under the project as its image', async () => {
    const bytes = new TextEncoder().encode('%PDF-1.4 sides');
    const hash = createHash('sha256').update(bytes).digest('hex');
    await store.getState().applyWith((now) => ({
      changes: newPdf(now, project.projectId, 'Sides.pdf', hash, bytes.length, 'pdf2'),
      alsoWrite: [pdfFileStatement(hash, bytes, new Date().toISOString())],
    }));
    await store.getState().apply([{ kind: 'update', id: project.projectId, set: { theme: { image_id: 'pdf2' } } }]);
    expect(currentTheme(records(), project.projectId, false).imageId).toBeNull();
    // Reset to default never trashes it as the theme's image.
    const changes = resetTheme(records(), project.projectId);
    expect(changes).toEqual([{ kind: 'update', id: project.projectId, unset: ['theme'] }]);
  });
});
