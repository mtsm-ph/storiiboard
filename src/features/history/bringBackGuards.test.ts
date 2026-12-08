import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createProjectStore } from '../../app/projectStore';
import { settledThrough, settleUndone } from '../../app/undoSettle';
import { attachCompany } from '../../app/company/companyEdits';
import { setTheme, type ThemeImage } from '../../app/theme/themeEdits';
import { readOriginal, type PreparedImage } from '../../core/media/store';
import type { CompanyProfile } from '../../core/model/company';
import type { SbdRecord } from '../../core/model/record';
import { apply, bringBack, cleanUpPictures, emptyTrash, getRecord, loadRecords, log, redo, restoreTo, stepBefore, undo, type Change, type KeptEdit, type OpGroup } from '../../core/ops/ops';
import { nodeDriver } from '../../core/storage/nodeDriver';
import { createProject, type Project } from '../../core/storage/project';
import { loadSlateNumbers } from '../../core/storage/slateNumbers';
import { makeTestFolder, type TestFolder } from '../../core/storage/testFolder';
import { setLocale } from '../../core/i18n';
import { addShot, moveItem, setNumbersLocked, trashScene } from '../storyboard/board';
import { setPicture, type FramePicture } from '../storyboard/framePictures';
import { broughtBackNotice, itemOps } from './steps';
import { frameRows, keptText } from './summary';
import { shownRun, undoneFacts } from './undone';

// Undoing from History, round 2 (#250): what Bring back what was undone leaves as it is now, and names, rather than
// write something unsafe: slate numbers and locks (1.26), a record that stays naming one the run brought in, a parent
// in the Trash, a picture cleaned up since. And the run itself: a redo ends it, a settled undo never joins it, and a
// Bring back with nothing to write settles it.

let folder: TestFolder;
let project: Project;

beforeEach(async () => {
  folder = makeTestFolder();
  project = await createProject(folder.path('Bey County.sbd'), { driver: nodeDriver, backups: false });
});
afterEach(async () => {
  setLocale('en');
  await project.close().catch(() => undefined);
  folder.remove();
});

const scene = (id: string, number: string, sortKey = 'V'): Change => ({
  kind: 'create',
  record: { id, type: 'scene', parentId: project.projectId, sortKey, props: { number, heading: 'INT. DINER - NIGHT' } },
});
const shot = (id: string, parentId: string, props = {}, sortKey = 'V'): Change => ({ kind: 'create', record: { id, type: 'shot', parentId, sortKey, props } });
const records = async (): Promise<Readonly<Record<string, SbdRecord>>> => Object.fromEntries((await loadRecords(project.file)).map((r) => [r.id, r]));
const newest = async () => (await log(project.file)).at(-1)?.id ?? '';
const why = (kept: readonly KeptEdit[] | undefined) => (kept ?? []).map((k) => [k.record.id, k.prop, k.why]);
const notice = (done: Awaited<ReturnType<typeof bringBack>>) => broughtBackNotice(done ?? { written: 0, kept: [] });
const NOTHING = 'Nothing to bring back: everything there is already back, or was changed again since.';

function picture(seed: number): FramePicture {
  const bytes = new Uint8Array(4000).map((_, i) => (i * seed) % 256);
  const image: PreparedImage = {
    original: { sha256: createHash('sha256').update(bytes).digest('hex'), bytes, mime: 'image/jpeg', width: 2560, height: 1440, colorSpace: 'srgb' },
    thumbnail: { bytes: bytes.slice(0, 500), mime: 'image/jpeg', width: 640, height: 360, longEdge: 640 },
  };
  return { image, source: { name: `IMG_${String(seed)}.JPG` } };
}

describe('slate numbers (1.26)', () => {
  it('(A) never writes a number a live frame holds: the frame made again stays away, and is named', async () => {
    await apply(project.file, [scene('sc4', '4'), shot('4A', 'sc4', { number: '4A' }, 'V'), shot('4B', 'sc4', { number: '4B' }, 'W')]);
    const first = addShot(await records(), project.projectId, 'sc4');
    await apply(project.file, first.changes);
    expect((await getRecord(project.file, first.shotId))?.props.number).toBe('4C');
    await undo(project.file);
    const target = await newest();
    const second = addShot(await records(), project.projectId, 'sc4');
    await apply(project.file, second.changes);
    expect((await getRecord(project.file, second.shotId))?.props.number).toBe('4C');

    const done = await bringBack(project.file, target);
    expect(done?.written).toBe(0);
    expect(await getRecord(project.file, first.shotId)).toBeNull();
    const live = (await loadRecords(project.file)).filter((r) => r.type === 'shot' && r.trashedAt === null);
    expect(live.filter((r) => r.props.number === '4C').map((r) => r.id)).toEqual([second.shotId]);
    expect(why(done?.kept)).toEqual([[first.shotId, null, 'number']]);
    expect(notice(done)).toBe(`${NOTHING} 4C couldn’t come back: its number is taken.`);
  });

  it('(B) never locks a scene again round a frame whose number a slate holds for another shot', async () => {
    await apply(project.file, [
      scene('sc4', '4'),
      shot('4A', 'sc4', { number: '4A' }, 'V'),
      shot('4B', 'sc4', { number: '4B' }, 'W'),
      shot('X', 'sc4', { number: '4C' }, 'X'),
    ]);
    // Locked (as Issue locks a day's scenes) with X slated as 4C, then the lock undone.
    await apply(project.file, setNumbersLocked(await records(), project.projectId, 'sc4', true, await loadSlateNumbers(project.file)));
    expect((await loadSlateNumbers(project.file)).find((row) => row.number === '4C')?.shotId).toBe('X');
    await undo(project.file);
    const target = await newest();
    // Unlocked, a frame before X takes 4C and X becomes 4D.
    const y = addShot(await records(), project.projectId, 'sc4', '4B');
    await apply(project.file, y.changes);
    expect((await getRecord(project.file, y.shotId))?.props.number).toBe('4C');
    expect((await getRecord(project.file, 'X'))?.props.number).toBe('4D');

    const done = await bringBack(project.file, target);
    expect(done?.written).toBe(0);
    expect((await getRecord(project.file, 'sc4'))?.props.numbers_locked).toBeUndefined();
    expect((await getRecord(project.file, y.shotId))?.props.number).toBe('4C');
    expect(why(done?.kept)).toEqual([['sc4', 'numbers_locked', 'slated']]);
    expect(done?.kept[0]?.other?.id).toBe(y.shotId);
    expect(notice(done)).toBe(`${NOTHING} SC 04 stays unlocked: 4C is on a slate with another frame.`);
    setLocale('es');
    expect(notice(done)).toContain('sigue sin bloquear: 4C está en una claqueta con otro cuadro.');
  });

  it('brings a lock back when no frame in the scene holds another shot’s slate number', async () => {
    await apply(project.file, [scene('sc4', '4'), shot('4A', 'sc4', { number: '4A' }, 'V'), shot('4B', 'sc4', { number: '4B' }, 'W')]);
    await apply(project.file, setNumbersLocked(await records(), project.projectId, 'sc4', true, await loadSlateNumbers(project.file)));
    await undo(project.file);
    const done = await bringBack(project.file, await newest());
    expect(done?.written).toBe(1);
    expect(done?.kept).toEqual([]);
    expect((await getRecord(project.file, 'sc4'))?.props.numbers_locked).toBe(true);
  });
});

describe('what a kept record names', () => {
  it('never deletes a record one that stays names: the location stays and 4A still finds it', async () => {
    await apply(project.file, [scene('sc4', '4'), shot('4A', 'sc4', { number: '4A' })]);
    await apply(project.file, [{ kind: 'create', record: { id: 'pier', type: 'location', parentId: project.projectId, sortKey: 'V', props: { name: 'Pier' } } }]);
    const added = await newest();
    await undo(project.file);
    expect(await getRecord(project.file, 'pier')).toBeNull();
    await restoreTo(project.file, added);
    expect(await getRecord(project.file, 'pier')).not.toBeNull();
    const restore = await newest();
    await apply(project.file, [{ kind: 'update', id: '4A', set: { location_id: 'pier' } }]);

    const done = await bringBack(project.file, restore);
    expect(await getRecord(project.file, 'pier')).not.toBeNull();
    const located = (await getRecord(project.file, '4A'))?.props.location_id;
    expect(located).toBe('pier');
    expect(await getRecord(project.file, typeof located === 'string' ? located : '')).not.toBeNull();
    expect(why(done?.kept)).toEqual([['pier', null, 'named']]);
    expect(done?.kept[0]?.other?.id).toBe('4A');
    expect(notice(done)).toBe(`${NOTHING} Pier stays: 4A still uses it.`);
  });
});

describe('a parent in the Trash', () => {
  it('is not there: a frame moved into a scene since trashed stays where it is', async () => {
    await apply(project.file, [scene('sc4', '4', 'V'), scene('sc5', '5', 'W'), shot('4A', 'sc4', { number: '4A' }, 'V'), shot('4B', 'sc4', { number: '4B' }, 'W')]);
    await apply(project.file, moveItem(await records(), project.projectId, '4A', 'sc5', null, await loadSlateNumbers(project.file)));
    expect((await getRecord(project.file, '4A'))?.parentId).toBe('sc5');
    await undo(project.file);
    const target = await newest();
    await apply(project.file, trashScene(await records(), 'sc5'));

    const done = await bringBack(project.file, target);
    const frame = await getRecord(project.file, '4A');
    expect(frame?.parentId).toBe('sc4');
    expect(frame?.props.number).toBe('4A');
    expect(frame?.trashedAt).toBeNull();
    expect((await getRecord(project.file, '4B'))?.props.number).toBe('4B');
    expect(why(done?.kept)[0]).toEqual(['4A', null, 'trashed']);
    expect(notice(done)).toContain('4A couldn’t come back: SC 05 is in the Trash.');
  });
});

describe('the run', () => {
  it('ends where a redo follows it: ⌘Z then ⌘⇧Z shows no run', async () => {
    await apply(project.file, [scene('sc4', '4')]);
    await apply(project.file, [shot('4A', 'sc4', { number: '4A' })]);
    await undo(project.file);
    expect(shownRun(undoneFacts(await log(project.file)), 0)).not.toBeNull();
    await redo(project.file);
    expect(undoneFacts(await log(project.file)).run).toBeNull();
    expect(shownRun(undoneFacts(await log(project.file)), 0)).toBeNull();
  });

  it('a Bring back with nothing to write settles its run: no button left', async () => {
    const store = createProjectStore();
    await store.getState().open(project);
    try {
      await store.getState().apply([scene('sc4', '4'), shot('4A', 'sc4', { number: '4A', lens_mm: 35 })]);
      await store.getState().apply([{ kind: 'update', id: '4A', set: { lens_mm: 50 } }]);
      await store.getState().undo();
      const target = await newest();
      // The same lens typed again by hand: everything the run undid already reads as it would.
      await store.getState().apply([{ kind: 'update', id: '4A', set: { lens_mm: 50 } }]);
      expect(shownRun(undoneFacts(await log(project.file)), settledThrough(project.file))).not.toBeNull();
      const done = await store.getState().bringBack(target);
      expect(done?.written).toBe(0);
      expect(shownRun(undoneFacts(await log(project.file)), settledThrough(project.file))).toBeNull();
    } finally {
      await store.getState().close();
    }
  });

  it('never takes in an undo that settled: only the undos after the settled place show and come back', async () => {
    await apply(project.file, [scene('sc4', '4')]);
    for (const [id, key] of [['4A', 'V'], ['4B', 'W'], ['4C', 'X']] as const) await apply(project.file, [shot(id, 'sc4', { number: id }, key)]);
    await undo(project.file);
    await undo(project.file);
    await settleUndone(project.file);
    await undo(project.file);
    const groups = await log(project.file);
    const run = shownRun(undoneFacts(groups), settledThrough(project.file));
    // Only the newest undo's step, the frame 4A, is outlined.
    expect([...(run?.undone ?? [])]).toEqual([groups[1]?.id]);
    const done = await bringBack(project.file, run?.target ?? '', { settledThrough: settledThrough(project.file) });
    expect(done?.written).toBe(1);
    expect((await getRecord(project.file, '4A'))?.props.number).toBe('4A');
    expect(await getRecord(project.file, '4B')).toBeNull();
    expect(await getRecord(project.file, '4C')).toBeNull();
  });

  it('reads the step before a restore as the previous group in the log, never seq − 1', () => {
    const at = (id: string, seq: number, kind: OpGroup['kind']): OpGroup => ({
      id,
      seq,
      kind,
      targetGroupId: null,
      restoreTo: null,
      author: 'local',
      timestamp: '',
      opCount: 0,
    });
    const groups = [at('a', 1, 'edit'), at('b', 2, 'edit'), at('r', 5, 'restore')];
    expect(stepBefore(groups, 5)?.id).toBe('b');
    expect(stepBefore(groups, 1)).toBeUndefined();
    expect(undoneFacts(groups).marks.get('b')).toBe('r');
  });
});

describe('the words', () => {
  it('say a record deleted for good since couldn’t come back, never that it kept a later edit', async () => {
    await apply(project.file, [scene('sc4', '4'), shot('4A', 'sc4', { number: '4A', lens_mm: 35 })]);
    await apply(project.file, [{ kind: 'update', id: '4A', set: { lens_mm: 50 } }]);
    await undo(project.file);
    const target = await newest();
    await apply(project.file, [{ kind: 'trash', id: '4A' }]);
    await emptyTrash(project.file);
    const done = await bringBack(project.file, target);
    expect(done?.written).toBe(0);
    expect(done?.deleted).toBe(1);
    expect(done?.kept).toEqual([]);
    expect(broughtBackNotice(done ?? { written: 0, kept: [] })).toBe(`${NOTHING} 1 item couldn’t come back: it was deleted for good.`);
  });

  it('in Spanish, a field brought back reads without an adjective that would have to agree with it', async () => {
    await apply(project.file, [scene('sc4', '4'), shot('4A', 'sc4', { number: '4A', lens_mm: 35 })]);
    await apply(project.file, [{ kind: 'update', id: '4A', set: { lens_mm: 50 } }]);
    await undo(project.file);
    await bringBack(project.file, await newest());
    const frame = await getRecord(project.file, '4A');
    if (!frame) throw new Error('no frame');
    setLocale('es');
    expect(frameRows(await itemOps(project.file, frame), '4A')[0]?.change).toBe('lente, de vuelta');
  });
});

describe('pictures cleaned up since', () => {
  it('leave the frame’s picture as it is now, and say so', async () => {
    await apply(project.file, [scene('sc4', '4'), shot('4A', 'sc4', { number: '4A' })]);
    const edit = setPicture(await records(), '4A', picture(3), project.file.path);
    await apply(project.file, edit.changes, { alsoWrite: edit.alsoWrite });
    const mediaId = (await getRecord(project.file, '4A'))?.props.media_id;
    expect(typeof mediaId).toBe('string');
    await undo(project.file);
    const target = await newest();
    // Only the redo stack shows it now, so Clean up old pictures deletes its bytes.
    expect((await cleanUpPictures(project.file)).removed).toBe(1);

    const done = await bringBack(project.file, target);
    expect(done?.written).toBe(0);
    expect((await getRecord(project.file, '4A'))?.props.media_id).toBeUndefined();
    expect(await getRecord(project.file, typeof mediaId === 'string' ? mediaId : '')).toBeNull();
    expect(why(done?.kept)).toEqual([
      [mediaId, null, 'picture'],
      ['4A', 'media_id', 'picture'],
    ]);
    expect(notice(done)).toContain('4A’s picture stays as it is: the one it had was cleaned up.');
  });

  it('bring a picture back when its bytes are still there', async () => {
    await apply(project.file, [scene('sc4', '4'), shot('4A', 'sc4', { number: '4A' })]);
    const edit = setPicture(await records(), '4A', picture(4), project.file.path);
    await apply(project.file, edit.changes, { alsoWrite: edit.alsoWrite });
    const mediaId = (await getRecord(project.file, '4A'))?.props.media_id;
    expect(typeof mediaId).toBe('string');
    await undo(project.file);
    const done = await bringBack(project.file, await newest());
    expect(done?.kept).toEqual([]);
    expect((await getRecord(project.file, '4A'))?.props.media_id).toBe(mediaId);
    expect(await getRecord(project.file, typeof mediaId === 'string' ? mediaId : '')).not.toBeNull();
  });
});

describe('a frame on the board never shows a picture in the Trash (Kevin, Dec 7)', () => {
  const mediaOf = async (id: string) => {
    const media = (await getRecord(project.file, id))?.props.media_id;
    if (typeof media !== 'string') throw new Error(`no picture on ${id}`);
    return media;
  };
  const withPicture = async (shotId: string, seed: number) => {
    const edit = setPicture(await records(), shotId, picture(seed), project.file.path);
    await apply(project.file, edit.changes, { alsoWrite: edit.alsoWrite });
    return mediaOf(shotId);
  };

  it('the picture a frame keeps stays out of the Trash when the picture that replaced it was cleaned up, and Empty Trash leaves it', async () => {
    await apply(project.file, [scene('sc4', '4'), shot('4A', 'sc4', { number: '4A' })]);
    const b = await withPicture('4A', 5);
    // Replaced with A (B to the Trash), and undone (B back).
    const a = await withPicture('4A', 6);
    expect((await getRecord(project.file, b))?.trashedAt).not.toBeNull();
    await undo(project.file);
    expect(await mediaOf('4A')).toBe(b);
    const target = await newest();
    expect((await cleanUpPictures(project.file)).removed).toBe(1);

    const done = await bringBack(project.file, target);
    expect(done?.written).toBe(0);
    expect(await mediaOf('4A')).toBe(b);
    expect((await getRecord(project.file, b))?.trashedAt).toBeNull();
    expect(await getRecord(project.file, a)).toBeNull();
    expect(why(done?.kept)).toContainEqual([b, null, 'shown']);
    expect(done?.kept.find((k) => k.why === 'shown')?.other?.id).toBe('4A');
    expect(notice(done)).toContain('4A’s picture stays out of the Trash: 4A still shows it.');
    setLocale('es');
    expect(notice(done)).toContain('La imagen de 4A se queda fuera de la Papelera: 4A todavía la muestra.');

    // Nothing for Empty Trash to take: B stays, with its bytes.
    await emptyTrash(project.file);
    expect(await getRecord(project.file, b)).not.toBeNull();
    expect(await mediaOf('4A')).toBe(b);
  });

  it('keeps out of the Trash a picture a frame shows when the undone step trashed it', async () => {
    await apply(project.file, [scene('sc4', '4'), shot('4A', 'sc4', { number: '4A' })]);
    const b = await withPicture('4A', 5);
    // A step that trashed the picture alone, the frame still naming it (as an older version could leave it).
    await apply(project.file, [{ kind: 'trash', id: b }]);
    await undo(project.file);
    const done = await bringBack(project.file, await newest());
    expect(done?.written).toBe(0);
    expect((await getRecord(project.file, b))?.trashedAt).toBeNull();
    expect(why(done?.kept)).toEqual([[b, null, 'shown']]);
  });

  it('brings a picture out of the Trash that a frame the run makes again shows', async () => {
    await apply(project.file, [scene('sc4', '4'), shot('4A', 'sc4', { number: '4A' }, 'V')]);
    const b = await withPicture('4A', 5);
    // A frame 4B naming 4A's picture, undone; then 4A lets go of it and it goes to the Trash, so only the frame the run
    // makes again would show it.
    await apply(project.file, [shot('4B', 'sc4', { number: '4B', media_id: b }, 'W')]);
    await undo(project.file);
    const target = await newest();
    await apply(project.file, [{ kind: 'update', id: '4A', unset: ['media_id'] }, { kind: 'trash', id: b }]);

    const done = await bringBack(project.file, target);
    expect(done?.written).toBe(2);
    expect((await getRecord(project.file, '4B'))?.trashedAt).toBeNull();
    expect(await mediaOf('4B')).toBe(b);
    expect((await getRecord(project.file, b))?.trashedAt).toBeNull();
    expect(why(done?.kept)).toEqual([[b, null, 'shown']]);
    expect(done?.kept[0]?.other?.id).toBe('4B');
  });

  it('leaves a picture in the Trash when the frame that names it is in the Trash too', async () => {
    await apply(project.file, [scene('sc4', '4'), shot('4A', 'sc4', { number: '4A', lens_mm: 35 })]);
    const b = await withPicture('4A', 5);
    await apply(project.file, [{ kind: 'update', id: '4A', set: { lens_mm: 50 } }]);
    await undo(project.file);
    const target = await newest();
    await apply(project.file, [{ kind: 'trash', id: b }, { kind: 'trash', id: '4A' }]);
    const done = await bringBack(project.file, target);
    expect((await getRecord(project.file, b))?.trashedAt).not.toBeNull();
    expect(why(done?.kept).filter(([, , reason]) => reason === 'shown')).toEqual([]);
  });

  it('several frames in one step: only the frame still showing its picture keeps it', async () => {
    await apply(project.file, [scene('sc4', '4'), shot('4A', 'sc4', { number: '4A' }, 'V'), shot('4B', 'sc4', { number: '4B' }, 'W')]);
    const b = await withPicture('4A', 5);
    const d = await withPicture('4B', 7);
    // One step: 4B's picture taken off (unnamed, to the Trash), and 4A's trashed while 4A still names it.
    await apply(project.file, [{ kind: 'update', id: '4B', unset: ['media_id'] }, { kind: 'trash', id: d }, { kind: 'trash', id: b }]);
    await undo(project.file);
    const done = await bringBack(project.file, await newest());
    expect(done?.written).toBe(2);
    expect((await getRecord(project.file, '4B'))?.props.media_id).toBeUndefined();
    expect((await getRecord(project.file, d))?.trashedAt).not.toBeNull();
    expect((await getRecord(project.file, b))?.trashedAt).toBeNull();
    expect(why(done?.kept)).toEqual([[b, null, 'shown']]);
  });

  it('a picture in the Trash now that the run doesn’t touch comes out of it, and is named', async () => {
    await apply(project.file, [scene('sc4', '4'), shot('4A', 'sc4', { number: '4A', lens_mm: 35 })]);
    const b = await withPicture('4A', 5);
    await apply(project.file, [{ kind: 'update', id: '4A', set: { lens_mm: 50 } }]);
    await undo(project.file);
    const target = await newest();
    // Left in the Trash with 4A still naming it, as a Bring back before Dec 7 could leave it.
    await apply(project.file, [{ kind: 'trash', id: b }]);
    const done = await bringBack(project.file, target);
    expect(done?.written).toBe(2);
    expect((await getRecord(project.file, '4A'))?.props.lens_mm).toBe(50);
    expect((await getRecord(project.file, b))?.trashedAt).toBeNull();
    expect(why(done?.kept)).toEqual([[b, null, 'shown']]);
    expect(notice(done)).toContain('4A’s picture came out of the Trash: 4A still shows it.');
    setLocale('es');
    expect(notice(done)).toContain('La imagen de 4A salió de la Papelera: 4A todavía la muestra.');
  });

  it('changes nothing for a run that doesn’t touch pictures', async () => {
    await apply(project.file, [scene('sc4', '4'), shot('4A', 'sc4', { number: '4A', lens_mm: 35 })]);
    const b = await withPicture('4A', 5);
    await apply(project.file, [{ kind: 'update', id: '4A', set: { lens_mm: 50 } }]);
    await undo(project.file);
    const done = await bringBack(project.file, await newest());
    expect(done?.written).toBe(1);
    expect(done?.kept).toEqual([]);
    expect((await getRecord(project.file, b))?.trashedAt).toBeNull();
  });

  /**
   * 4A's picture b named by frames the run makes again, undone; then 4A lets go of b, b goes to the Trash, and a new frame
   * takes the number 4B, so the run's 4B can't come back (its number is taken).
   */
  const sharedThenTaken = async (frames: readonly string[]) => {
    await apply(project.file, [scene('sc4', '4'), shot('4A', 'sc4', { number: '4A' }, 'V')]);
    const b = await withPicture('4A', 5);
    await apply(project.file, frames.map((id, i) => shot(id, 'sc4', { number: id, media_id: b }, `W${String(i)}`)));
    await undo(project.file);
    const target = await newest();
    await apply(project.file, [{ kind: 'update', id: '4A', unset: ['media_id'] }, { kind: 'trash', id: b }, shot('4X', 'sc4', { number: '4B' }, 'Y')]);
    return { b, target };
  };

  it('two frames sharing a picture, one dropped for its number: the picture comes out for the other, named by it', async () => {
    const { b, target } = await sharedThenTaken(['4B', '4C']);
    const done = await bringBack(project.file, target);
    expect(await getRecord(project.file, '4B')).toBeNull();
    expect((await getRecord(project.file, '4C'))?.trashedAt).toBeNull();
    expect(await mediaOf('4C')).toBe(b);
    expect((await getRecord(project.file, b))?.trashedAt).toBeNull();
    expect(why(done?.kept)).toContainEqual([b, null, 'shown']);
    expect(why(done?.kept)).toContainEqual(['4B', null, 'number']);
    expect(done?.kept.find((k) => k.why === 'shown')?.other?.id).toBe('4C');
    expect(notice(done)).toContain('4C’s picture came out of the Trash: 4C still shows it.');
  });

  it('a picture brought out only for a frame then dropped for its number stays in the Trash, and isn’t named', async () => {
    const { b, target } = await sharedThenTaken(['4B']);
    const done = await bringBack(project.file, target);
    expect(done?.written).toBe(0);
    expect(await getRecord(project.file, '4B')).toBeNull();
    expect((await getRecord(project.file, b))?.trashedAt).not.toBeNull();
    expect(why(done?.kept)).toEqual([['4B', null, 'number']]);
  });

  it('round 2: a hand-edited key image naming that frame’s picture doesn’t keep it out of the Trash either', async () => {
    const { b, target } = await sharedThenTaken(['4B']);
    // The theme's image_id typed by hand to name the frame's picture: no key image (it isn't under the project).
    await apply(project.file, [{ kind: 'update', id: project.projectId, set: { theme: { image_id: b } } }]);
    const done = await bringBack(project.file, target);
    expect(done?.written).toBe(0);
    expect(await getRecord(project.file, '4B')).toBeNull();
    expect((await getRecord(project.file, b))?.trashedAt).not.toBeNull();
    expect(why(done?.kept)).toEqual([['4B', null, 'number']]);
  });

  it('never writes a picture under a frame that can’t come back: the run began with it in the Trash, the frame’s number taken since', async () => {
    await apply(project.file, [scene('sc4', '4'), shot('4A', 'sc4', { number: '4A' }, 'V')]);
    // 4B and its picture m made, then m trashed while 4B still names it (as an older version could leave it); both undone.
    await apply(project.file, [
      shot('4B', 'sc4', { number: '4B', media_id: 'm' }, 'W'),
      { kind: 'create', record: { id: 'm', type: 'media', parentId: '4B', sortKey: 'V', props: { kind: 'image' } } },
    ]);
    await apply(project.file, [{ kind: 'trash', id: 'm' }]);
    await undo(project.file);
    await undo(project.file);
    const target = await newest();
    await apply(project.file, [shot('4X', 'sc4', { number: '4B' }, 'Y')]);

    const done = await bringBack(project.file, target);
    expect(await getRecord(project.file, '4B')).toBeNull();
    expect(await getRecord(project.file, 'm')).toBeNull();
    expect(done?.written).toBe(0);
    expect(why(done?.kept)).toContainEqual(['4B', null, 'number']);
    expect(why(done?.kept).filter(([, , reason]) => reason === 'shown')).toEqual([]);
  });

  it('names a picture brought out as `shown`, in place of an earlier line for it (a later step trashed it again)', async () => {
    await apply(project.file, [scene('sc4', '4'), shot('4A', 'sc4', { number: '4A', lens_mm: 35 })]);
    const b = await withPicture('4A', 5);
    // One step: a new lens, and the picture trashed while 4A still names it (as an older version could leave it).
    await apply(project.file, [{ kind: 'update', id: '4A', set: { lens_mm: 50 } }, { kind: 'trash', id: b }]);
    await undo(project.file);
    const target = await newest();
    // Trashed again since, at a later time: on its own, a line saying it kept that later edit.
    await apply(project.file, [{ kind: 'trash', id: b }]);
    const done = await bringBack(project.file, target);
    expect(done?.written).toBe(2);
    expect((await getRecord(project.file, '4A'))?.props.lens_mm).toBe(50);
    expect((await getRecord(project.file, b))?.trashedAt).toBeNull();
    expect(why(done?.kept)).toEqual([[b, null, 'shown']]);
    expect(notice(done)).toContain('4A’s picture came out of the Trash: 4A still shows it.');
  });
});

describe('redo after Clean up old pictures (Kevin, Dec 7)', () => {
  const mediaOf = async (id: string) => {
    const media = (await getRecord(project.file, id))?.props.media_id;
    if (typeof media !== 'string') throw new Error(`no picture on ${id}`);
    return media;
  };
  const withPicture = async (shotId: string, seed: number) => {
    const edit = setPicture(await records(), shotId, picture(seed), project.file.path);
    await apply(project.file, edit.changes, { alsoWrite: edit.alsoWrite });
    return mediaOf(shotId);
  };
  const fileOf = async (mediaId: string) => {
    const sha = (await getRecord(project.file, mediaId))?.props.file;
    if (typeof sha !== 'string') throw new Error(`no file on ${mediaId}`);
    return sha;
  };

  it('keeps the frame’s old picture live when the redone picture’s bytes were cleaned up, and ⌘Z puts it back', async () => {
    await apply(project.file, [scene('sc4', '4'), shot('4A', 'sc4', { number: '4A' })]);
    const b = await withPicture('4A', 5);
    const bFile = await fileOf(b);
    // Replaced with A (B to the Trash), undone (B back), and A's bytes cleaned up: only the redo stack showed them.
    const a = await withPicture('4A', 6);
    const aFile = await fileOf(a);
    await undo(project.file);
    expect(await mediaOf('4A')).toBe(b);
    expect((await cleanUpPictures(project.file)).removed).toBe(1);
    expect(await readOriginal(project.file, aFile)).toBeNull();

    await redo(project.file);
    const redone = await newest();
    // The step comes back with A shown as removed, as before; B stays out of the Trash, under its frame.
    expect(await mediaOf('4A')).toBe(a);
    expect(await readOriginal(project.file, aFile)).toBeNull();
    expect((await getRecord(project.file, b))?.trashedAt).toBeNull();
    expect((await getRecord(project.file, b))?.parentId).toBe('4A');

    // Empty Trash can't take B.
    await emptyTrash(project.file);
    expect(await getRecord(project.file, b)).not.toBeNull();
    expect(await readOriginal(project.file, bFile)).not.toBeNull();

    // ⌘Z puts 4A back on B, shown.
    await undo(project.file);
    expect(await mediaOf('4A')).toBe(b);
    expect((await getRecord(project.file, b))?.trashedAt).toBeNull();
    expect(await readOriginal(project.file, bFile)).not.toBeNull();

    // The log stays true: right after the redo, B was live, so a restore to that point leaves it live.
    await restoreTo(project.file, redone);
    expect(await mediaOf('4A')).toBe(a);
    expect((await getRecord(project.file, b))?.trashedAt).toBeNull();
  });

  it('keeps the old picture live when the redone step is a History restore (its writes are reverts)', async () => {
    await apply(project.file, [scene('sc4', '4'), shot('4A', 'sc4', { number: '4A' })]);
    const b = await withPicture('4A', 5);
    const bFile = await fileOf(b);
    // Replaced with A (B to the Trash) and undone; then History → Restore to here on that replace, which is undone too.
    const a = await withPicture('4A', 6);
    const aFile = await fileOf(a);
    const replaced = await newest();
    await undo(project.file);
    await restoreTo(project.file, replaced);
    expect(await mediaOf('4A')).toBe(a);
    expect((await getRecord(project.file, b))?.trashedAt).not.toBeNull();
    await undo(project.file);
    expect(await mediaOf('4A')).toBe(b);
    expect((await cleanUpPictures(project.file)).removed).toBe(1);
    expect(await readOriginal(project.file, aFile)).toBeNull();

    await redo(project.file);
    expect((await log(project.file)).at(-1)?.kind).toBe('redo');
    expect(await mediaOf('4A')).toBe(a);
    expect((await getRecord(project.file, b))?.trashedAt).toBeNull();
    expect((await getRecord(project.file, b))?.parentId).toBe('4A');

    await emptyTrash(project.file);
    expect(await getRecord(project.file, b)).not.toBeNull();
    expect(await readOriginal(project.file, bFile)).not.toBeNull();

    // ⌘Z undoes the redo exactly: 4A on B, B shown, A gone as before.
    await undo(project.file);
    expect(await mediaOf('4A')).toBe(b);
    expect((await getRecord(project.file, b))?.trashedAt).toBeNull();
    expect(await getRecord(project.file, a)).toBeNull();
  });

  it('a step that writes the old picture twice leaves it live with its other change, and ⌘Z puts back both', async () => {
    await apply(project.file, [scene('sc4', '4'), shot('4A', 'sc4', { number: '4A' })]);
    const b = await withPicture('4A', 5);
    const bBefore = await getRecord(project.file, b);
    // One step: A replaces B, and B is trashed and then given a caption, so B's last write in the step is an update.
    const edit = setPicture(await records(), '4A', picture(6), project.file.path);
    await apply(project.file, [...edit.changes, { kind: 'trash', id: b }, { kind: 'update', id: b, set: { caption: 'Old take' } }], {
      alsoWrite: edit.alsoWrite,
    });
    const a = await mediaOf('4A');
    const aFile = await fileOf(a);
    expect((await getRecord(project.file, b))?.trashedAt).not.toBeNull();
    await undo(project.file);
    expect((await cleanUpPictures(project.file)).removed).toBe(1);
    expect(await readOriginal(project.file, aFile)).toBeNull();

    await redo(project.file);
    expect(await mediaOf('4A')).toBe(a);
    const kept = await getRecord(project.file, b);
    expect(kept?.trashedAt).toBeNull();
    expect(kept?.props.caption).toBe('Old take');

    await undo(project.file);
    expect(await mediaOf('4A')).toBe(b);
    const back = await getRecord(project.file, b);
    expect(back?.trashedAt).toBeNull();
    expect(back?.props).toEqual(bBefore?.props);
  });

  it('keeps the picture live when the redone History restore deletes it (made after the restore’s point; round 5)', async () => {
    await apply(project.file, [scene('sc4', '4'), shot('4A', 'sc4', { number: '4A' })]);
    // G0: 4A gets A, undone; then a new edit gives 4A B, which didn't exist at G0.
    const a = await withPicture('4A', 6);
    const aFile = await fileOf(a);
    const g0 = await newest();
    await undo(project.file);
    expect(await getRecord(project.file, a)).toBeNull();
    const b = await withPicture('4A', 5);
    const bFile = await fileOf(b);
    const bBefore = await getRecord(project.file, b);
    // History → Restore to here on G0: 4A back on A, and B deleted. Undone; then Clean up takes A's bytes.
    expect(await restoreTo(project.file, g0)).not.toBeNull();
    expect(await mediaOf('4A')).toBe(a);
    expect(await getRecord(project.file, b)).toBeNull();
    await undo(project.file);
    expect(await mediaOf('4A')).toBe(b);
    expect((await cleanUpPictures(project.file)).removed).toBe(1);
    expect(await readOriginal(project.file, aFile)).toBeNull();

    // ⌘⇧Z: the restore comes back, A shown as removed, and B stays live under 4A.
    await redo(project.file);
    expect((await log(project.file)).at(-1)?.kind).toBe('redo');
    expect(await mediaOf('4A')).toBe(a);
    const kept = await getRecord(project.file, b);
    expect(kept).not.toBeNull();
    expect(kept?.trashedAt).toBeNull();
    expect(kept?.parentId).toBe('4A');
    await emptyTrash(project.file);
    expect(await getRecord(project.file, b)).not.toBeNull();
    expect(await readOriginal(project.file, bFile)).not.toBeNull();

    // ⌘Z undoes the redo exactly: 4A on B, B as it was, A gone as before.
    await undo(project.file);
    expect(await mediaOf('4A')).toBe(b);
    const back = await getRecord(project.file, b);
    expect(back?.trashedAt).toBeNull();
    expect(back?.props).toEqual(bBefore?.props);
    expect(await getRecord(project.file, a)).toBeNull();
  });

  it('a redo whose new picture has its bytes trashes the old one as always', async () => {
    await apply(project.file, [scene('sc4', '4'), shot('4A', 'sc4', { number: '4A' })]);
    const b = await withPicture('4A', 5);
    const a = await withPicture('4A', 6);
    await undo(project.file);
    await redo(project.file);
    expect(await mediaOf('4A')).toBe(a);
    expect(await readOriginal(project.file, await fileOf(a))).not.toBeNull();
    expect((await getRecord(project.file, b))?.trashedAt).not.toBeNull();
    // And ⌘Z brings it back out, as always.
    await undo(project.file);
    expect(await mediaOf('4A')).toBe(b);
    expect((await getRecord(project.file, b))?.trashedAt).toBeNull();
  });
});

describe('History’s lines for a picture brought out (Kevin, Dec 7)', () => {
  const record = (id: string, props: Record<string, string>, type: SbdRecord['type'] = 'shot', trashedAt: string | null = null): SbdRecord => ({
    id,
    type,
    parentId: 'sc4',
    sortKey: 'V',
    props,
    trashedAt,
    trashedBy: trashedAt === null ? null : 'local',
    createdAt: '2026-12-07T09:00:00.000Z',
    updatedAt: '2026-12-07T09:00:00.000Z',
  });
  const later = (number: string): KeptEdit => ({ record: record(number, { number }), prop: 'lens_mm', why: 'later' });

  it('always says the brought-out picture’s line, never counting it among those that stayed', () => {
    const shown: KeptEdit = { record: record('pb', { kind: 'image' }, 'media', '2026-12-07T09:00:00.000Z'), prop: null, why: 'shown', other: record('4E', { number: '4E' }) };
    const text = keptText([later('4A'), later('4B'), later('4C'), later('4D'), shown]);
    expect(text).toContain('4E’s picture came out of the Trash: 4E still shows it.');
    expect(text).toContain('1 more kept its later edit.');
    expect(text).not.toContain('stayed as');
    expect(text).not.toContain('4D');
  });

  it('says it in its place when it comes first, and counts only the rest', () => {
    const shown: KeptEdit = { record: record('pb', { kind: 'image' }), prop: null, why: 'shown', other: record('4E', { number: '4E' }) };
    const text = keptText([shown, later('4A'), later('4B'), later('4C'), later('4D'), later('4F')]);
    expect(text.startsWith('4E’s picture stays out of the Trash: 4E still shows it.')).toBe(true);
    expect(text).toContain('2 more kept their later edits.');
    setLocale('es');
    expect(keptText([later('4A'), later('4B'), later('4C'), later('4D'), shown])).toContain('La imagen de 4E se queda fuera de la Papelera: 4E todavía la muestra.');
  });
});

describe('the key image and the company logo never point into the Trash (Kevin, Dec 7)', () => {
  const inner = (value: unknown, key: string): unknown =>
    value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>)[key] : undefined;
  // Each pointer: how a person replaces it (the old picture to the Trash in the same step), how it's read, and its words.
  const pointers = [
    {
      name: 'the key image',
      prop: 'theme',
      read: (props: SbdRecord['props']) => inner(props.theme, 'image_id'),
      set: async (seed: number) => {
        const image: ThemeImage = { image: picture(seed).image, source: { name: `key-${String(seed)}.png` }, candidates: ['#1E6BD6'], previewUrl: '' };
        const edit = setTheme(await records(), project.projectId, { image }, { projectPath: project.file.path, osDark: false });
        await apply(project.file, edit.changes, { alsoWrite: edit.alsoWrite });
      },
      stays: 'The key image stays out of the Trash: the project still uses it.',
      staysEs: 'La imagen clave se queda fuera de la Papelera: el proyecto todavía la usa.',
      // Named as the theme (round 2): its colours come from the key image, so the whole theme stays as it is.
      field: 'The theme stays as it is: its key image was cleaned up.',
      fieldEs: 'El tema se queda como está: su imagen clave se borró al limpiar imágenes antiguas.',
    },
    {
      name: 'the company logo',
      prop: 'company',
      read: (props: SbdRecord['props']) => inner(props.company, 'logo_id'),
      set: async (seed: number) => {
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
        const edit = attachCompany(await records(), project.projectId, profile, picture(seed).image, project.file.path);
        await apply(project.file, edit.changes, { alsoWrite: edit.alsoWrite });
      },
      stays: 'The company logo stays out of the Trash: the project still uses it.',
      staysEs: 'El logo de la empresa se queda fuera de la Papelera: el proyecto todavía lo usa.',
      field: 'The company logo stays as it is: the one it had was cleaned up.',
      fieldEs: 'El logo de la empresa se queda como está: el que tenía se borró al limpiar imágenes antiguas.',
    },
  ];
  const fileOf = async (mediaId: string) => {
    const sha = (await getRecord(project.file, mediaId))?.props.file;
    if (typeof sha !== 'string') throw new Error(`no file on ${mediaId}`);
    return sha;
  };

  for (const p of pointers) {
    const named = async () => {
      const id = p.read((await getRecord(project.file, project.projectId))?.props ?? {});
      if (typeof id !== 'string') throw new Error(`no ${p.name}`);
      return id;
    };

    it(`${p.name}: replaced, ⌘Z, Clean up, Bring back keeps the old one named and out of the Trash, and Empty Trash leaves it`, async () => {
      await p.set(5);
      const a = await named();
      const aFile = await fileOf(a);
      // Replaced with B (A to the Trash), undone (A back), and B's bytes cleaned up: only the redo stack showed them.
      await p.set(6);
      const b = await named();
      expect((await getRecord(project.file, a))?.trashedAt).not.toBeNull();
      await undo(project.file);
      expect(await named()).toBe(a);
      const target = await newest();
      expect((await cleanUpPictures(project.file)).removed).toBe(1);

      const done = await bringBack(project.file, target);
      expect(done?.written).toBe(0);
      // The pointer stays on A, never on a picture with no bytes, and A stays out of the Trash.
      expect(await named()).toBe(a);
      expect((await getRecord(project.file, a))?.trashedAt).toBeNull();
      expect(await getRecord(project.file, b)).toBeNull();
      expect(why(done?.kept)).toContainEqual([a, null, 'shown']);
      expect(why(done?.kept)).toContainEqual([project.projectId, p.prop, 'picture']);
      expect(done?.kept.find((k) => k.why === 'shown')?.other?.id).toBe(project.projectId);
      expect(notice(done)).toContain(p.stays);
      expect(notice(done)).toContain(p.field);
      setLocale('es');
      expect(notice(done)).toContain(p.staysEs);
      expect(notice(done)).toContain(p.fieldEs);
      setLocale('en');

      // Nothing for Empty Trash to take: A stays, with its bytes.
      await emptyTrash(project.file);
      expect(await getRecord(project.file, a)).not.toBeNull();
      expect(await readOriginal(project.file, aFile)).not.toBeNull();
      expect(await named()).toBe(a);
    });

    it(`${p.name}: Bring back with the new picture's bytes still there replaces it and trashes the old one as always`, async () => {
      await p.set(5);
      const a = await named();
      await p.set(6);
      const b = await named();
      await undo(project.file);
      const done = await bringBack(project.file, await newest());
      expect(done?.kept).toEqual([]);
      expect(await named()).toBe(b);
      expect((await getRecord(project.file, a))?.trashedAt).not.toBeNull();
      expect((await getRecord(project.file, b))?.trashedAt).toBeNull();
    });

    it(`${p.name}: redo after Clean up keeps the old one live, Empty Trash leaves it, and ⌘Z puts it back`, async () => {
      await p.set(5);
      const a = await named();
      const aFile = await fileOf(a);
      await p.set(6);
      const b = await named();
      const bFile = await fileOf(b);
      await undo(project.file);
      expect(await named()).toBe(a);
      expect((await cleanUpPictures(project.file)).removed).toBe(1);
      expect(await readOriginal(project.file, bFile)).toBeNull();

      await redo(project.file);
      // The step comes back with B shown as removed, as a frame's does; A stays out of the Trash, under the project.
      expect(await named()).toBe(b);
      expect((await getRecord(project.file, a))?.trashedAt).toBeNull();
      expect((await getRecord(project.file, a))?.parentId).toBe(project.projectId);

      await emptyTrash(project.file);
      expect(await getRecord(project.file, a)).not.toBeNull();
      expect(await readOriginal(project.file, aFile)).not.toBeNull();

      await undo(project.file);
      expect(await named()).toBe(a);
      expect((await getRecord(project.file, a))?.trashedAt).toBeNull();
    });

    it(`${p.name}: a redo whose new picture has its bytes trashes the old one as always`, async () => {
      await p.set(5);
      const a = await named();
      await p.set(6);
      const b = await named();
      await undo(project.file);
      await redo(project.file);
      expect(await named()).toBe(b);
      expect((await getRecord(project.file, a))?.trashedAt).not.toBeNull();
    });
  }

  // Round 2 (the break-it review).
  const company = (fields: Partial<CompanyProfile>): CompanyProfile => ({
    id: 'co1',
    name: 'Zima Blue Pictures',
    address: '',
    phone: '',
    email: '',
    website: '',
    logo: null,
    brandColors: [],
    brandFonts: [],
    ...fields,
  });
  /** Attaches or updates the company from `profile`; `seed` makes its logo into a picture (none: the same logo kept). */
  const attach = async (profile: CompanyProfile, seed?: number) => {
    const edit = attachCompany(await records(), project.projectId, profile, seed === undefined ? null : picture(seed).image, project.file.path);
    await apply(project.file, edit.changes, { alsoWrite: edit.alsoWrite });
  };
  const projectProp = async (prop: string) => (await getRecord(project.file, project.projectId))?.props[prop];
  const logoNow = async () => inner(await projectProp('company'), 'logo_id');

  it('a picture the run would delete stays while the company logo names it (namedBy reads the pointer list)', async () => {
    // L1 attached; Update from profile with a new logo, L2 (L1 to the Trash).
    await attach(company({ logo: 'data:image/png;base64,1' }), 41);
    const attached = await newest();
    const l1 = await logoNow();
    await attach(company({ logo: 'data:image/png;base64,2' }), 42);
    const l2 = await logoNow();
    expect(typeof l1).toBe('string');
    expect(typeof l2).toBe('string');
    // History restore to after the attach (L2 deleted, L1 back), then ⌘Z the restore (L2 back).
    await restoreTo(project.file, attached);
    expect(await logoNow()).toBe(l1);
    await undo(project.file);
    const target = await newest();
    expect(await logoNow()).toBe(l2);
    // Update from profile with only the name changed: the company still names L2.
    await attach(company({ name: 'Zima Blue Films', logo: 'data:image/png;base64,2' }));
    expect(await logoNow()).toBe(l2);

    const done = await bringBack(project.file, target);
    // L2 still exists, and the company names it.
    expect(await getRecord(project.file, typeof l2 === 'string' ? l2 : '')).not.toBeNull();
    expect(await logoNow()).toBe(l2);
    expect(inner(await projectProp('company'), 'name')).toBe('Zima Blue Films');
    expect(why(done?.kept)).toContainEqual([l2, null, 'named']);
  });

  it('the theme stays whole when its new key image was cleaned up, and the line names the theme', async () => {
    const setKey = async (seed: number, accent: string) => {
      const image: ThemeImage = { image: picture(seed).image, source: { name: `key-${String(seed)}.png` }, candidates: [accent], previewUrl: '' };
      const edit = setTheme(await records(), project.projectId, { image }, { projectPath: project.file.path, osDark: false });
      await apply(project.file, edit.changes, { alsoWrite: edit.alsoWrite });
    };
    await setKey(43, '#1E6BD6');
    const theme = await projectProp('theme');
    await setKey(44, '#2CA05A');
    expect(JSON.stringify(await projectProp('theme'))).not.toBe(JSON.stringify(theme));
    await undo(project.file);
    const target = await newest();
    expect((await cleanUpPictures(project.file)).removed).toBe(1);

    const done = await bringBack(project.file, target);
    // Every field of the theme as it is now: its colours, worked out from the image it names, never the run's.
    expect(await projectProp('theme')).toEqual(theme);
    expect(why(done?.kept)).toContainEqual([project.projectId, 'theme', 'picture']);
    expect(notice(done)).toContain('The theme stays as it is: its key image was cleaned up.');
    expect(notice(done)).not.toContain('The key image stays as it is');
    setLocale('es');
    expect(notice(done)).toContain('El tema se queda como está: su imagen clave se borró al limpiar imágenes antiguas.');
  });

  it('the company’s new phone comes back while its logo stays as it is now, when the new logo was cleaned up', async () => {
    await attach(company({ phone: '555-0100', logo: 'data:image/png;base64,5' }), 45);
    const before = await projectProp('company');
    const l1 = await logoNow();
    // Update from profile: a new phone, a new brand colour and a new logo.
    await attach(company({ phone: '555-0199', brandColors: ['#1E6BD6'], logo: 'data:image/png;base64,6' }), 46);
    await undo(project.file);
    const target = await newest();
    expect((await cleanUpPictures(project.file)).removed).toBe(1);

    const done = await bringBack(project.file, target);
    const after = await projectProp('company');
    // The run's company comes back, but for its logo, which stays L1 with the source it was copied from.
    expect(inner(after, 'phone')).toBe('555-0199');
    expect(inner(after, 'brand_colors')).toEqual(['#1E6BD6']);
    expect(inner(after, 'logo_id')).toBe(l1);
    expect(inner(after, 'logo_source')).toBe(inner(before, 'logo_source'));
    expect((await getRecord(project.file, typeof l1 === 'string' ? l1 : ''))?.trashedAt).toBeNull();
    expect(why(done?.kept)).toContainEqual([project.projectId, 'company', 'picture']);
    expect(notice(done)).toContain('The company logo stays as it is: the one it had was cleaned up.');
  });

  // Round 3: Replace with another company profile, never its name under this one's logo.
  it('the whole company stays as it is now when the run’s company is another profile whose logo was cleaned up', async () => {
    // Company A (logo LA); then Replace with company B (LB made, LA to the Trash).
    await attach(company({ id: 'co-harbor', name: 'Harbor Lights Films', phone: '555-0101', logo: 'data:image/png;base64,7' }), 47);
    const la = await logoNow();
    await attach(
      company({ id: 'co-tidewater', name: 'Tidewater Pictures', phone: '555-0177', brandColors: ['#2CA05A'], logo: 'data:image/png;base64,8' }),
      48,
    );
    expect(inner(await projectProp('company'), 'profile_id')).toBe('co-tidewater');
    expect((await getRecord(project.file, typeof la === 'string' ? la : ''))?.trashedAt).not.toBeNull();
    // ⌘Z: LB gone, A and LA back; Clean up takes LB's bytes.
    await undo(project.file);
    const target = await newest();
    const before = await projectProp('company');
    expect(inner(before, 'profile_id')).toBe('co-harbor');
    expect((await cleanUpPictures(project.file)).removed).toBe(1);

    const done = await bringBack(project.file, target);
    // A's whole company, logo included: never B's name under A's logo.
    expect(await projectProp('company')).toEqual(before);
    expect((await getRecord(project.file, typeof la === 'string' ? la : ''))?.trashedAt).toBeNull();
    expect(why(done?.kept)).toContainEqual([project.projectId, 'company', 'picture']);
    expect(notice(done)).toContain('The company logo stays as it is: the one it had was cleaned up.');
  });
});
