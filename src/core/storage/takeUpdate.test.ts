import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setLocale } from '../i18n';
import { copyEntry, type CopyEntry } from '../model/copyEntry';
import type { CopyChoice } from '../model/departmentCopy';
import type { JsonValue, Props, SbdRecord } from '../model/record';
import { copyHolds } from '../ops/copyBringIn';
import { bringInAnyChangeFile } from '../ops/copyBringIn';
import { apply, BEFORE_UPDATE_TAKEN, history, loadRecords, log, opsBeforeUpdate, redo, restoreTo, undo, UPDATE_TAKEN, type Change } from '../ops/ops';
import { applySuggestion } from '../ops/suggestions';
import { copiesOf, COPY_META_KEY, writeCopyUpdate, writeDepartmentCopy } from './departmentCopy';
import type { ProjectFile } from './driver';
import { nodeDriver } from './nodeDriver';
import { createProject, openProject, type Project } from './project';
import { copyChangeFile } from './sendChanges';
import { readSignedChangeFile, writeSignedChangeFile } from './signedChangeFile';
import { takeUpdate, type TakeResult } from './takeUpdate';
import { liveMarks, marksStatement, storedMarks, untakenUpdate, updateFields } from './updateState';
import { makeTestFolder, type TestFolder } from './testFolder';
import { theirsChange } from '../../features/department/takeUpdate';

// Taking an update in a department's copy (D.6b; docs/SBD_FORMAT.md, "Taking an update: the copy's side"), on real files
// through the node driver: Harbor Lights makes a Wardrobe copy for Robin Vale; the copy works and sends; the project brings
// it in, changes things of its own and writes an update (D.6a); the copy takes it. Each spec rule has a case here. Made-up
// project and people only.

const at = () => new Date('2026-12-09T10:00:00.000Z');
const WARDROBE: CopyChoice = { departments: ['wardrobe'], leaveOutContacts: false, leaveOutText: false };
const ROBIN = { author: 'Robin Vale' };
const KEVIN = { author: 'Kevin' };
const STRETCH = '0b1c0000-0000-4000-8000-0000000000f1';
const NEW_GEAR = '0b1c0000-0000-4000-8000-0000000000f2';

let folder: TestFolder;
let project: Project;
let copy: Project;
let entry: CopyEntry;
let copyId: string;
let updates = 0;

const create = (id: string, type: SbdRecord['type'], parentId: string, props: Props = {}, sortKey = id): Change => ({
  kind: 'create',
  record: { id, type, parentId, sortKey, props },
});

beforeEach(async () => {
  setLocale('en');
  updates = 0;
  folder = makeTestFolder();
  project = await createProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
  const p = project.projectId;
  await apply(project.file, [{ kind: 'update', id: p, set: { title: 'Harbor Lights' } }], KEVIN);
  await apply(
    project.file,
    [
      create('sc1', 'scene', p, { number: '1', name: 'DECK' }),
      create('sc2', 'scene', p, { number: '2', name: 'PIER' }, 'sc2'),
      create('f1', 'shot', 'sc1', { number: '1A', action: 'Rain on the deck.' }, 'a'),
      create('f2', 'shot', 'sc1', { number: '1B' }, 'b'),
      create('n1', 'note', 'sc1', { text: 'Bring towels' }, 'c'),
      create('coat', 'gear_item', p, { name: 'Pea coat', department: 'wardrobe', quantity: 2 }, 'g1'),
      create('boots', 'gear_item', p, { name: 'Rain boots', department: 'wardrobe', quantity: 4 }, 'g2'),
      create('cam', 'gear_item', p, { name: 'Alexa Mini', department: 'camera' }, 'g3'),
      create('lamp', 'gear_item', p, { name: 'Skypanel', department: 'grip-electric' }, 'g4'),
      create('day1', 'shoot_day', p, { date: '2026-12-10', gear_ids: ['cam', 'boots'] }),
      create('robin', 'person', p, { name: 'Robin Vale', departments: ['wardrobe'], phone: '555-0101' }),
    ],
    KEVIN,
  );
  const path = folder.path('Harbor Lights Wardrobe copy.sbd');
  const written = await writeDepartmentCopy(nodeDriver, path, project.file, { choice: WARDROBE, madeBy: 'robin', author: 'Kevin', now: at });
  copyId = written.meta.copy_id;
  copy = await openProject(path, { driver: nodeDriver, backups: false, now: at });
  const [row] = await copy.file.query('SELECT value FROM meta WHERE key = ?', [COPY_META_KEY]);
  const read = copyEntry(row?.value);
  if (!read) throw new Error('The copy has no entry.');
  entry = read;
});

afterEach(async () => {
  await copy.close().catch(() => undefined);
  await project.close().catch(() => undefined);
  folder.remove();
});

async function recordsOf(file: ProjectFile): Promise<Record<string, SbdRecord>> {
  return Object.fromEntries((await loadRecords(file)).map((r) => [r.id, r]));
}

/** The copy's send now, as its text and its body read back by the project. */
async function send() {
  const read = await copyChangeFile(copy.file, await recordsOf(copy.file), entry, { projectName: 'Harbor Lights', sender: { name: 'Robin Vale' }, now: at });
  if (read.kind !== 'ready') throw new Error(`Nothing to send: ${read.kind}`);
  const checked = await readSignedChangeFile(new TextEncoder().encode(read.text), project.projectId, await copiesOf(project.file));
  if (!checked.ok) throw new Error(`Refused: ${checked.refusal.kind}`);
  return { text: read.text, file: checked.file };
}

/** The project brings a sent file in; its suggestions' ids. */
async function bringIn(text: string): Promise<string[]> {
  const done = await bringInAnyChangeFile(project.file, project.projectId, new TextEncoder().encode(text), KEVIN);
  if (!done.ok) throw new Error(`Refused: ${done.refusal.kind}`);
  return Object.values(await recordsOf(project.file))
    .filter((r) => r.type === 'suggestion' && r.props.status === 'pending')
    .map((r) => r.id);
}

/** Update copy… in the project: its file's path. */
async function writeUpdate(): Promise<string> {
  updates += 1;
  const path = folder.path(`Harbor Lights Wardrobe update ${String(updates)}.sbd`);
  await writeCopyUpdate(nodeDriver, path, project.file, { copyId, madeBy: null, author: 'Kevin', now: at });
  return path;
}

/** Take update… in the copy, with the update's file opened and closed around it. */
async function take(path: string): Promise<TakeResult> {
  const update = await nodeDriver.open(path);
  try {
    return await takeUpdate(copy.file, update, ROBIN);
  } finally {
    await update.close();
  }
}

async function taken(path: string) {
  const result = await take(path);
  if (!result.ok) throw new Error(`Refused: ${result.refusal}`);
  return result.done;
}

const record = async (id: string): Promise<SbdRecord | undefined> => (await recordsOf(copy.file))[id];
const status = (r: SbdRecord | undefined): JsonValue | undefined => r?.props.department_status;
const newestEdit = async (file: ProjectFile): Promise<string> => {
  const edits = (await log(file)).filter((g) => g.kind === 'edit');
  return edits[edits.length - 1]?.id ?? '';
};

/** Every text the copy's file holds in records, the log and meta, joined: for what must be nowhere in it. */
async function everything(file: ProjectFile): Promise<string> {
  const parts: string[] = [];
  for (const table of ['records', 'ops', 'op_groups', 'meta']) parts.push(JSON.stringify(await file.query(`SELECT * FROM ${table}`)));
  return parts.join('\n');
}

describe('Take update… refuses, writing nothing', () => {
  it('refuses a file that isn’t an update, another copy’s, another project’s, a wrong key, and the same or an older update', async () => {
    const before = await everything(copy.file);
    const older = await writeUpdate();
    // Not an update: the project itself.
    await project.close();
    expect(await take(folder.path('Harbor Lights.sbd'))).toEqual({ ok: false, refusal: 'not_update' });
    project = await openProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false, now: at });
    // Another copy of the project: an Art copy's update.
    const art = await writeDepartmentCopy(nodeDriver, folder.path('Art copy.sbd'), project.file, {
      choice: { departments: ['art'], leaveOutContacts: false, leaveOutText: false },
      madeBy: null,
      author: 'Kevin',
      now: at,
    });
    const artUpdate = folder.path('Art update.sbd');
    await writeCopyUpdate(nodeDriver, artUpdate, project.file, { copyId: art.meta.copy_id, madeBy: null, author: 'Kevin', now: at });
    expect(await take(artUpdate)).toEqual({ ok: false, refusal: 'other_copy' });
    // Not an update: the Art copy itself.
    expect(await take(folder.path('Art copy.sbd'))).toEqual({ ok: false, refusal: 'not_update' });

    // A wrong key, and another project's id: the same update file, changed by hand.
    const path = await writeUpdate();
    const edited = async (sql: string, params: string[]) => {
      const file = await nodeDriver.open(path);
      try {
        await file.tx([{ sql, params }]);
      } finally {
        await file.close();
      }
    };
    await edited("UPDATE meta SET value = ? WHERE key = 'copy_key'", ['A'.repeat(43)]);
    expect(await take(path)).toEqual({ ok: false, refusal: 'wrong_key' });
    const right = await writeUpdate();
    const file = await nodeDriver.open(right);
    const [row] = await file.query("SELECT value FROM meta WHERE key = 'copy'");
    await file.close();
    const other = JSON.stringify({ ...(JSON.parse(String(row?.value)) as Record<string, unknown>), project_id: 'another-project' });
    const otherPath = await writeUpdate();
    const otherFile = await nodeDriver.open(otherPath);
    await otherFile.tx([{ sql: "UPDATE meta SET value = ? WHERE key = 'copy'", params: [other] }]);
    await otherFile.close();
    expect(await take(otherPath)).toEqual({ ok: false, refusal: 'other_project' });
    expect(await everything(copy.file)).toBe(before);

    // The same update again, then an older one: already taken.
    await taken(right);
    expect(await take(right)).toEqual({ ok: false, refusal: 'already' });
    expect(await take(older)).toEqual({ ok: false, refusal: 'already' });
    expect((await updateFields(copy.file)).onUpdate).toBe(3);
  });
});

describe('the copy’s unsent work, replayed on top', () => {
  it('replays an unsent tick as a step linked to its original, and sends it once, by the original', async () => {
    await apply(copy.file, [{ kind: 'update', id: 'f1', set: { department_status: { wardrobe: { working: true } } } }], ROBIN);
    const original = await newestEdit(copy.file);
    const done = await taken(await writeUpdate());
    expect(done).toMatchObject({ update: 1, replayed: 1, needLook: 0, directorChanged: 0 });
    expect(status(await record('f1'))).toEqual({ wardrobe: { working: true } });
    const groups = await log(copy.file);
    expect(groups.map((g) => g.kind)).toEqual(['copy_made', 'edit', UPDATE_TAKEN, 'edit']);
    const replay = groups[3];
    expect(replay?.targetGroupId).toBe(original);

    const { file, text } = await send();
    expect(file.update).toBe(1);
    expect(file.changes.map((c) => c.group)).toEqual([original]);
    expect(file.undone).toEqual([]);
    expect(await bringIn(text)).toHaveLength(1);
    // The same file again, and a send after a later edit: the original is already in.
    expect(await bringIn(text)).toHaveLength(1);
  });

  it('marks a field the director also changed, keeps the copy’s value, and sends it as changed since', async () => {
    await apply(copy.file, [{ kind: 'update', id: 'f1', set: { department_status: { wardrobe: { note: 'Wet coats' } } } }], ROBIN);
    await apply(project.file, [{ kind: 'update', id: 'f1', set: { department_status: { wardrobe: { note: 'Dry coats' } } } }], KEVIN);
    const done = await taken(await writeUpdate());
    expect(done).toMatchObject({ replayed: 1, directorChanged: 1 });
    expect(status(await record('f1'))).toEqual({ wardrobe: { note: 'Wet coats' } });
    const { marks } = await liveMarks(copy.file, await recordsOf(copy.file));
    expect(marks).toEqual([{ record_id: 'f1', field: 'department_status', part: 'wardrobe.note', theirs: 'Dry coats', group: expect.any(String) as string }]);
    // Sent with the before it had before the update, so the project reads it as changed since.
    const first = await send();
    expect(first.file.changes[0]?.ops[0]?.data).toEqual({ props: { department_status: { wardrobe: { note: 'Wet coats' } } }, before: { department_status: { wardrobe: { note: null } } } });

    // Keep mine: the mark goes (never a step), and the field is sent over the director's value.
    const steps = (await log(copy.file)).length;
    await copy.file.tx([marksStatement([], at())]);
    expect((await log(copy.file)).length).toBe(steps);
    const second = await send();
    expect(second.file.changes[0]?.ops[0]?.data).toEqual({ props: { department_status: { wardrobe: { note: 'Wet coats' } } }, before: { department_status: { wardrobe: { note: 'Dry coats' } } } });
  });

  it('Take the director’s writes the update’s value as a step, and the mark goes', async () => {
    await apply(copy.file, [{ kind: 'update', id: 'f1', set: { department_status: { wardrobe: { note: 'Wet coats' } } } }], ROBIN);
    await apply(project.file, [{ kind: 'update', id: 'f1', set: { department_status: { wardrobe: { note: 'Dry coats' } } } }], KEVIN);
    await taken(await writeUpdate());
    const records = await recordsOf(copy.file);
    const [mark] = (await liveMarks(copy.file, records)).marks;
    if (!mark) throw new Error('No mark.');
    const change = theirsChange(records, mark);
    if (!change) throw new Error('No change.');
    await apply(copy.file, [change], { ...ROBIN, alsoWrite: [marksStatement([], at())] });
    expect(status(await record('f1'))).toEqual({ wardrobe: { note: 'Dry coats' } });
    expect((await liveMarks(copy.file, await recordsOf(copy.file))).marks).toEqual([]);
    // ⌘Z takes it back to the copy's value; the mark, taken off with the step, stays off.
    await undo(copy.file, ROBIN);
    expect(status(await record('f1'))).toEqual({ wardrobe: { note: 'Wet coats' } });
  });

  it('takes a mark off when its replay is undone, or its field no longer holds the copy’s value', async () => {
    await apply(copy.file, [{ kind: 'update', id: 'f1', set: { department_status: { wardrobe: { note: 'Wet coats' } } } }], ROBIN);
    await apply(project.file, [{ kind: 'update', id: 'f1', set: { department_status: { wardrobe: { note: 'Dry coats' } } } }], KEVIN);
    await taken(await writeUpdate());
    expect((await liveMarks(copy.file, await recordsOf(copy.file))).marks).toHaveLength(1);
    await undo(copy.file, ROBIN);
    expect((await liveMarks(copy.file, await recordsOf(copy.file))).marks).toEqual([]);
    await redo(copy.file, ROBIN);
    expect((await liveMarks(copy.file, await recordsOf(copy.file))).marks).toHaveLength(1);
    await apply(copy.file, [{ kind: 'update', id: 'f1', set: { department_status: { wardrobe: { note: 'Damp coats' } } } }], ROBIN);
    expect((await liveMarks(copy.file, await recordsOf(copy.file))).marks).toEqual([]);
    // Stored until a write prunes it; read live, it's gone.
    expect(await storedMarks(copy.file)).toHaveLength(1);
  });

  it('lays a gear list’s own adds and removes on the update’s list, never the whole field', async () => {
    await apply(copy.file, [{ kind: 'update', id: 'day1', set: { gear_ids: ['cam', 'coat'] } }], ROBIN);
    await apply(project.file, [{ kind: 'update', id: 'day1', set: { gear_ids: ['cam', 'boots', 'lamp'] } }], KEVIN);
    const done = await taken(await writeUpdate());
    expect(done).toMatchObject({ replayed: 1, directorChanged: 0 });
    expect((await record('day1'))?.props.gear_ids).toEqual(['cam', 'lamp', 'coat']);
  });

  it('compares a frame’s own entry sub-field by sub-field', async () => {
    await apply(copy.file, [{ kind: 'update', id: 'f1', set: { department_status: { wardrobe: { working: true, note: 'Wet' } } } }], ROBIN);
    await apply(project.file, [{ kind: 'update', id: 'f1', set: { department_status: { wardrobe: { done: true } } } }], KEVIN);
    const done = await taken(await writeUpdate());
    expect(done).toMatchObject({ replayed: 1, directorChanged: 0 });
    expect(status(await record('f1'))).toEqual({ wardrobe: { done: true, working: true, note: 'Wet' } });
  });

  it('lists a change whose own gear is gone in the update, or no longer Wardrobe’s, to look at, and writes it nowhere', async () => {
    await apply(copy.file, [{ kind: 'update', id: 'coat', set: { quantity: 3 } }], ROBIN);
    await apply(copy.file, [{ kind: 'update', id: 'boots', set: { quantity: 6 } }], ROBIN);
    await apply(project.file, [{ kind: 'trash', id: 'coat' }], KEVIN);
    await apply(project.file, [{ kind: 'update', id: 'boots', set: { department: 'art' } }], KEVIN);
    const done = await taken(await writeUpdate());
    expect(done).toMatchObject({ replayed: 0, needLook: 2 });
    const { marks } = await liveMarks(copy.file, await recordsOf(copy.file));
    expect(marks.map((m) => [m.record_id, m.field, m.part])).toEqual([
      ['coat', null, 'gone'],
      ['boots', null, 'not_own'],
    ]);
    expect(await record('coat')).toBeUndefined();
    expect((await record('boots'))?.props.quantity).toBe(4);
    // What the copy did is kept whole for the person to decide.
    expect(marks[1]?.theirs).toMatchObject({ kind: 'update', type: 'gear_item', parts: ['quantity'], after: { quantity: 6 }, before: { quantity: 4 } });
  });

  it('keeps a note card’s text the copy changed before a sent step: what stayed in the copy is never overwritten unseen (H2)', async () => {
    await apply(copy.file, [{ kind: 'update', id: 'n1', set: { text: 'Bring dry towels' } }], ROBIN);
    await apply(copy.file, [{ kind: 'update', id: 'f1', set: { department_status: { wardrobe: { working: true } } } }], ROBIN);
    await bringIn((await send()).text);
    const done = await taken(await writeUpdate());
    // The tick went and was taken in: not replayed; the note card's text, which D.4c never sends, is.
    expect(done).toMatchObject({ replayed: 1, taken: true });
    expect((await record('n1'))?.props.text).toBe('Bring dry towels');
    expect(status(await record('f1'))).toBeUndefined();
    expect((await updateFields(copy.file)).sentThrough).toBe(await newestEditBefore(UPDATE_TAKEN));
  });

  it('keeps a stretch’s note made in the copy, which D.1 never sends (M2)', async () => {
    await apply(copy.file, [create(STRETCH, 'availability', 'robin', { from: '2026-12-20', to: '2026-12-21', state: 'unavailable', note: 'Fitting' })], ROBIN);
    const [suggestion] = await bringIn((await send()).text);
    expect((await applySuggestion(project.file, project.projectId, String(suggestion), KEVIN)).applied).toBe(true);
    await taken(await writeUpdate());
    expect((await record(STRETCH))?.props).toEqual({ from: '2026-12-20', to: '2026-12-21', state: 'unavailable', note: 'Fitting' });
  });

  it('reads `sent_through` from each update, a later one replacing it even when older, and one the log doesn’t hold as none (M3)', async () => {
    await apply(copy.file, [{ kind: 'update', id: 'f1', set: { department_status: { wardrobe: { working: true } } } }], ROBIN);
    const first = await newestEdit(copy.file);
    await apply(copy.file, [{ kind: 'update', id: 'f2', set: { department_status: { wardrobe: { working: true } } } }], ROBIN);
    await bringIn((await send()).text);
    const path = await writeUpdate();
    // The update said, by hand, that the project holds only the first change: the second is replayed.
    const older = async (through: string | null) => {
      const file = await nodeDriver.open(path);
      const [row] = await file.query("SELECT value FROM meta WHERE key = 'copy'");
      await file.tx([{ sql: "UPDATE meta SET value = ? WHERE key = 'copy'", params: [JSON.stringify({ ...(JSON.parse(String(row?.value)) as object), taken_through: through })] }]);
      await file.close();
    };
    await older(first);
    expect(await taken(path)).toMatchObject({ replayed: 1 });
    expect((await updateFields(copy.file)).sentThrough).toBe(first);
    expect(status(await record('f2'))).toEqual({ wardrobe: { working: true } });

    // Another update naming a group this copy's log doesn't hold: everything since the start is unsent again.
    const unknown = await writeUpdate();
    const file = await nodeDriver.open(unknown);
    const [row] = await file.query("SELECT value FROM meta WHERE key = 'copy'");
    await file.tx([{ sql: "UPDATE meta SET value = ? WHERE key = 'copy'", params: [JSON.stringify({ ...(JSON.parse(String(row?.value)) as object), taken_through: 'not-in-this-log' })] }]);
    await file.close();
    expect(await taken(unknown)).toMatchObject({ replayed: 1, taken: false });
  });

  it('starts sending again from the update: a withdrawal made before it is still sent (N3)', async () => {
    await apply(copy.file, [{ kind: 'update', id: 'f1', set: { department_status: { wardrobe: { working: true } } } }], ROBIN);
    const original = await newestEdit(copy.file);
    await bringIn((await send()).text);
    await undo(copy.file, ROBIN);
    await taken(await writeUpdate());
    const { file } = await send();
    expect(file.changes).toEqual([]);
    expect(file.undone).toEqual([original]);
  });
});

/** The copy's newest edit before its newest group of this kind. */
async function newestEditBefore(kind: string): Promise<string> {
  const groups = await log(copy.file);
  const at = groups.findLastIndex((g) => g.kind === kind);
  return groups.slice(0, at).filter((g) => g.kind === 'edit').at(-1)?.id ?? '';
}

describe('History after an update', () => {
  it('never undoes `update_taken`, clears the redo stack, and bars Restore and old values from before it', async () => {
    await apply(copy.file, [{ kind: 'update', id: 'f2', set: { title: 'Wide' } }], ROBIN);
    await apply(copy.file, [{ kind: 'update', id: 'f1', set: { department_status: { wardrobe: { working: true } } } }], ROBIN);
    await undo(copy.file, ROBIN);
    expect((await history(copy.file)).canRedo).toBe(true);
    const made = (await log(copy.file)).find((g) => g.kind === 'copy_made');
    await taken(await writeUpdate());
    expect(await history(copy.file)).toEqual({ canUndo: true, canRedo: false });
    // ⌘Z takes the replay back, then stops: the update stays taken.
    expect(await undo(copy.file, ROBIN)).not.toBeNull();
    expect(await undo(copy.file, ROBIN)).toBeNull();
    expect((await record('f2'))?.props.title).toBeUndefined();
    await expect(restoreTo(copy.file, made?.id ?? null, ROBIN)).rejects.toThrow(BEFORE_UPDATE_TAKEN);
    await expect(restoreTo(copy.file, null, ROBIN)).rejects.toThrow(BEFORE_UPDATE_TAKEN);
    // Restore to the update itself is the update as taken.
    const taking = (await log(copy.file)).find((g) => g.kind === UPDATE_TAKEN);
    await expect(restoreTo(copy.file, taking?.id ?? null, ROBIN)).resolves.toBeDefined();
    // Put back: every write before the update is past it.
    const barred = await opsBeforeUpdate(copy.file);
    const [newest] = await copy.file.query('SELECT max(o.seq) AS s FROM ops o JOIN op_groups g ON g.id = o.group_id WHERE g.kind = ?', ['edit']);
    expect(barred).toBeGreaterThan(0);
    expect(barred).toBeLessThan(Number(newest?.s));
  });

  it('keeps no value the update withholds: a phone left out is nowhere in the copy, and can’t come back (N5)', async () => {
    expect((await record('robin'))?.props.phone).toBe('555-0101');
    // Robin is off the call sheet now: the update leaves the phone out.
    await apply(project.file, [{ kind: 'update', id: 'robin', set: { contact_on_sheet: false } }], KEVIN);
    await taken(await writeUpdate());
    expect((await record('robin'))?.props.phone).toBeUndefined();
    expect(await everything(copy.file)).not.toContain('555-0101');
    await expect(restoreTo(copy.file, null, ROBIN)).rejects.toThrow(BEFORE_UPDATE_TAKEN);
  });
});

describe('an update opened by itself', () => {
  it('reads as an update not yet taken; the copy that took it doesn’t', async () => {
    const path = await writeUpdate();
    const update = await nodeDriver.open(path);
    try {
      expect(await untakenUpdate(update)).toBe(1);
    } finally {
      await update.close();
    }
    await taken(path);
    expect(await untakenUpdate(copy.file)).toBeNull();
    expect(await untakenUpdate(project.file)).toBeNull();
  });
});

describe('the project’s side (D.6b)', () => {
  it('judges what the sender held from the update’s time, and refuses an update it has no record of', async () => {
    // Gear made in the project after the copy and before the update: Wardrobe's in the update, so the copy's own.
    await apply(project.file, [create(NEW_GEAR, 'gear_item', project.projectId, { name: 'Oilskin', department: 'wardrobe', quantity: 1 }, 'g5')], KEVIN);
    await taken(await writeUpdate());
    await apply(copy.file, [{ kind: 'update', id: NEW_GEAR, set: { quantity: 2 } }], ROBIN);
    const { text, file } = await send();
    expect(file.update).toBe(1);
    await bringIn(text);
    const suggestion = Object.values(await recordsOf(project.file)).find((r) => r.type === 'suggestion' && r.props.target_id === NEW_GEAR);
    expect(suggestion?.props.scope).toBe('department:wardrobe');

    // Judged from the copy as first made, the same change would be outside the scope.
    const read = copyHolds(await copiesOf(project.file), copyId, 0);
    const fromUpdate = copyHolds(await copiesOf(project.file), copyId, 1);
    expect(read.ok && fromUpdate.ok && read.madeAt !== fromUpdate.madeAt).toBe(true);
    // An update past the project's count: refused whole.
    expect(copyHolds(await copiesOf(project.file), copyId, 2)).toEqual({ ok: false, refusal: { kind: 'unknown_update', update: 2 } });
    const [row] = await project.file.query("SELECT value FROM meta WHERE key = 'copies'");
    const listedKey = (JSON.parse(String(row?.value)) as { copies: { key: string }[] }).copies[0]?.key ?? '';
    const forged = await writeSignedChangeFile(
      { id: crypto.randomUUID(), projectId: project.projectId, projectName: 'Harbor Lights', copyId, createdAt: at().toISOString(), sender: { name: 'Robin Vale' }, changes: [], undone: [], update: 7 },
      listedKey,
    );
    const refused = await bringInAnyChangeFile(project.file, project.projectId, new TextEncoder().encode(forged), KEVIN);
    expect(refused).toMatchObject({ ok: false, refusal: { kind: 'unknown_update', update: 7 } });
  });

  it('reads a body’s `update` only as a whole number above 0', async () => {
    const [row] = await project.file.query("SELECT value FROM meta WHERE key = 'copies'");
    const listedKey = (JSON.parse(String(row?.value)) as { copies: { key: string }[] }).copies[0]?.key ?? '';
    for (const update of [0, -1, 1.5]) {
      const text = await writeSignedChangeFile(
        { id: crypto.randomUUID(), projectId: project.projectId, projectName: 'Harbor Lights', copyId, createdAt: at().toISOString(), sender: { name: 'Robin Vale' }, changes: [], update },
        listedKey,
      );
      const read = await readSignedChangeFile(new TextEncoder().encode(text), project.projectId, await copiesOf(project.file));
      expect(read, String(update)).toMatchObject({ ok: false, refusal: { kind: 'bad_field', at: { in: 'file', field: 'update' } } });
    }
  });
});
