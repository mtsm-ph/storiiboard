import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLocale } from '../i18n';
import type { CopyChange, CopyOp } from '../model/copyChanges';
import { copyEntry, type CopyEntry } from '../model/copyEntry';
import { COPY_KEY_META_KEY } from '../model/copyKeys';
import type { CopyChoice } from '../model/departmentCopy';
import type { JsonValue, SbdRecord } from '../model/record';
import { gearDepartmentChange, gearListChange, gearQuantityChange, gearTextChange, newGearItem } from '../ops/gearEdits';
import { apply, bringBack, emptyTrash, loadRecords, log, redo, restoreTo, undo, type Change } from '../ops/ops';
import { MAX_CHANGE_FILE_BYTES } from './changeFile';
import { copiesOf, COPY_META_KEY, writeDepartmentCopy } from './departmentCopy';
import type { ProjectFile } from './driver';
import { nodeDriver } from './nodeDriver';
import { createProject, openProject, type Project } from './project';
import { bodyBound, copyChangeFile, fittingChanges, opFits, readCopyChanges, sendStamp } from './sendChanges';
import { MAX_CHANGES, MAX_OPS, readSignedChangeFile, writeSignedChangeFile, type SignedBody } from './signedChangeFile';
import { makeTestFolder, type TestFolder } from './testFolder';

// Send my changes… (D.4c; docs/SBD_FORMAT.md, "Version 2: a department copy's changes", its last paragraph): a real
// Wardrobe copy of Harbor Lights, edited through the app's own ops (undo, redo and History's restore included), read back
// as the changes it sends: only the groups in effect, each kept to Wardrobe's row (D.3), with the edits outside it
// counted. The file is signed under the copy's key and read back through the project's own gate (readSignedChangeFile).
// Made-up names only: Harbor Lights, Mara, Teo.

const at = () => new Date('2026-12-08T10:00:00.000Z');
const WARDROBE: CopyChoice = { departments: ['wardrobe'], leaveOutContacts: false, leaveOutText: false };
const MARA = { author: 'Mara Vale' };

let folder: TestFolder;
let project: Project;
let copy: Project;
let entry: CopyEntry;

const create = (id: string, type: SbdRecord['type'], parentId: string, props: Record<string, unknown> = {}, sortKey = id): Change => ({
  kind: 'create',
  record: { id, type, parentId, sortKey, props: props as SbdRecord['props'] },
});

beforeEach(async () => {
  setLocale('en');
  folder = makeTestFolder();
  project = await createProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
  const p = project.projectId;
  await apply(project.file, [{ kind: 'update', id: p, set: { title: 'Harbor Lights' } }]);
  await apply(project.file, [
    create('sc1', 'scene', p, { number: '1', name: 'DECK' }),
    create('f1', 'shot', 'sc1', { number: '1A', department_status: { camera: { done: true } } }, 'a'),
    create('f2', 'shot', 'sc1', { number: '1B' }, 'b'),
    create('coat', 'gear_item', p, { name: 'Pea coat', department: 'wardrobe', quantity: 2 }, 'g1'),
    create('cam', 'gear_item', p, { name: 'Alexa Mini', department: 'camera', kind: 'camera_body', camera_letter: 'A' }, 'g2'),
    create('tape', 'gear_item', p, { name: 'Gaffer tape' }, 'g3'),
    create('day1', 'shoot_day', p, { date: '2026-12-10', gear_ids: ['cam'] }),
    create('mara', 'person', p, { name: 'Mara Vale', departments: ['wardrobe'] }),
    create('teo', 'person', p, { name: 'Teo Lind', departments: ['camera'] }),
  ]);
  const path = folder.path('Harbor Lights Wardrobe copy.sbd');
  await writeDepartmentCopy(nodeDriver, path, project.file, { choice: WARDROBE, madeBy: 'mara', author: 'Kevin', now: at });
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

const sent = async () => readCopyChanges(copy.file, await recordsOf(copy.file), entry);

/** The newest edit's group id in the copy's log. */
const newestEdit = async (): Promise<string> => {
  const edits = (await log(copy.file)).filter((g) => g.kind === 'edit');
  const last = edits[edits.length - 1];
  if (!last) throw new Error('No edit.');
  return last.id;
};

const tick = (statuses: Record<string, unknown>): Change => ({ kind: 'update', id: 'f1', set: { department_status: statuses as SbdRecord['props'] } });

describe('the changes a copy sends', () => {
  it('sends Wardrobe’s Working on it as an update of its own entry, by its group, time and author', async () => {
    await apply(copy.file, [tick({ wardrobe: { working: true } })], MARA);
    const group = (await log(copy.file)).find((g) => g.kind === 'edit');
    const { changes, kept } = await sent();
    expect(kept).toBe(0);
    expect(changes).toEqual([
      {
        group: group?.id,
        at: group?.timestamp,
        author: 'Mara Vale',
        ops: [
          {
            kind: 'update',
            target: { id: 'f1', type: 'shot', label: 'SC 01 · 1A', updated_at: expect.any(String) as string },
            data: { props: { department_status: { wardrobe: { working: true } } }, before: { department_status: { wardrobe: { working: false } } } },
          },
        ],
      },
    ]);
  });

  it('never sends another department’s entry, Priority, the project record or a non-own gear item, and counts each', async () => {
    await apply(copy.file, [tick({ camera: { done: true, priority: true }, wardrobe: { done: true, priority: true } })], MARA);
    await apply(copy.file, [{ kind: 'update', id: copy.projectId, set: { title: 'Harbor Lights II' } }], MARA);
    await apply(copy.file, [{ kind: 'update', id: 'cam', set: { name: 'Alexa 35' } }], MARA);
    await apply(copy.file, [{ kind: 'trash', id: 'tape' }], MARA);
    const { changes, kept } = await sent();
    expect(changes).toHaveLength(1);
    expect(changes[0]?.ops).toEqual([
      expect.objectContaining({ data: { props: { department_status: { wardrobe: { done: true } } }, before: { department_status: { wardrobe: { done: false } } } } }),
    ]);
    // The frame's other ticks, the project's title, Camera's body and the tape with no department: four edits kept.
    expect(kept).toBe(4);
    const text = JSON.stringify(changes);
    for (const absent of ['priority', 'camera', 'Harbor Lights II', 'Alexa 35', 'tape', copy.projectId]) expect(text).not.toContain(absent);
  });

  it('sends Wardrobe’s gear as create, update and trash, with only the row’s fields', async () => {
    await apply(copy.file, [create('boots', 'gear_item', copy.projectId, { name: 'Boots', department: 'wardrobe', quantity: 1, kind: 'lens', squeeze: 2 }, 'g4')], MARA);
    await apply(copy.file, [{ kind: 'update', id: 'coat', set: { name: 'Navy pea coat', quantity: 3 } }], MARA);
    await apply(copy.file, [{ kind: 'trash', id: 'boots' }], MARA);
    const { changes, kept } = await sent();
    expect(changes.map((c) => c.ops.map((op) => op.kind))).toEqual([['create'], ['update'], ['trash']]);
    expect(changes[0]?.ops[0]).toEqual({
      kind: 'create',
      target: { id: 'boots', type: 'gear_item', label: 'Boots' },
      // A lens's fields are Camera's alone: left out of Wardrobe's create, and counted.
      data: { type: 'gear_item', parent_id: copy.projectId, after_id: 'coat', props: { name: 'Boots', department: 'wardrobe', quantity: 1 } },
    });
    expect(changes[1]?.ops[0]).toEqual({
      kind: 'update',
      target: { id: 'coat', type: 'gear_item', label: 'Navy pea coat', updated_at: expect.any(String) as string },
      data: { props: { name: 'Navy pea coat', quantity: 3 }, before: { name: 'Pea coat', quantity: 2 } },
    });
    expect(changes[2]?.ops[0]).toEqual({ kind: 'trash', target: { id: 'boots', type: 'gear_item', label: 'Boots', updated_at: expect.any(String) as string } });
    expect(kept).toBe(1);
  });

  it('sends a day’s gear list whole with its before when only Wardrobe’s lines change, else keeps it', async () => {
    await apply(copy.file, [{ kind: 'update', id: 'day1', set: { gear_ids: ['cam', 'coat'] } }], MARA);
    await apply(copy.file, [{ kind: 'update', id: 'day1', set: { gear_ids: ['cam', 'coat', 'tape'] } }], MARA);
    await apply(copy.file, [{ kind: 'update', id: 'day1', set: { gear_ids: ['coat', 'tape'] } }], MARA);
    const { changes, kept } = await sent();
    expect(changes).toHaveLength(1);
    expect(changes[0]?.ops[0]).toEqual({
      kind: 'update',
      target: { id: 'day1', type: 'shoot_day', label: '2026-12-10', updated_at: expect.any(String) as string },
      data: { props: { gear_ids: ['cam', 'coat'] }, before: { gear_ids: ['cam'] } },
    });
    expect(kept).toBe(2);
  });

  it('leaves out an undone group and the undo, sends a redone one once by its first id, and a restore as what it changed', async () => {
    await apply(copy.file, [tick({ wardrobe: { working: true } })], MARA);
    const first = await newestEdit();
    await apply(copy.file, [{ kind: 'update', id: 'coat', set: { name: 'Navy pea coat' } }], MARA);
    const undone = await newestEdit();
    await undo(copy.file, MARA);
    expect((await sent()).changes.map((c) => c.group)).toEqual([first]);

    // Redone, twice over: the group comes once, by its own id, as the newest redo wrote it.
    await redo(copy.file, MARA);
    await undo(copy.file, MARA);
    await redo(copy.file, MARA);
    const again = await sent();
    expect(again.changes.map((c) => c.group)).toEqual([first, undone]);
    expect(again.changes[1]?.ops[0]?.data).toEqual({ props: { name: 'Navy pea coat' }, before: { name: 'Pea coat' } });

    // History's restore to "Copy made": one change, what it did (both taken back), by the restore's own group.
    const made = (await log(copy.file)).find((g) => g.kind === 'copy_made');
    await restoreTo(copy.file, made?.id ?? null, MARA);
    const restored = (await log(copy.file)).filter((g) => g.kind === 'restore')[0];
    const after = await sent();
    expect(after.changes.map((c) => c.group)).toEqual([first, undone, restored?.id]);
    expect(after.changes[2]?.ops.map((op) => op.data)).toEqual(
      expect.arrayContaining([
        { props: { department_status: { wardrobe: { working: false } } }, before: { department_status: { wardrobe: { working: true } } } },
        { props: { name: 'Pea coat' }, before: { name: 'Navy pea coat' } },
      ]),
    );
  });

  it('keeps a restore from the Trash and a move in the copy, and leaves out a group with nothing left', async () => {
    await apply(copy.file, [{ kind: 'trash', id: 'coat' }], MARA);
    await apply(copy.file, [{ kind: 'restore', id: 'coat' }], MARA);
    await apply(copy.file, [{ kind: 'move', id: 'f2', parentId: 'sc1', sortKey: '0' }], MARA);
    await apply(copy.file, [{ kind: 'update', id: 'sc1', set: { name: 'UPPER DECK' } }], MARA);
    const { changes, kept } = await sent();
    const read = await sent();
    expect(changes.map((c) => c.ops.map((op) => op.kind))).toEqual([['trash']]);
    // The coat out of the Trash is Wardrobe's own: said as such (L2). The move and the scene's name: outside.
    expect(kept).toBe(2);
    expect(read.untrashed).toBe(1);
  });

  it('names a new record by its own id in its create, and every later change to it the same way (H2)', async () => {
    await apply(copy.file, [create('boots', 'gear_item', copy.projectId, { name: 'Boots', department: 'wardrobe', quantity: 1 }, 'g4')], MARA);
    await apply(copy.file, [{ kind: 'update', id: 'day1', set: { gear_ids: ['cam', 'boots'] } }], MARA);
    await apply(copy.file, [{ kind: 'update', id: 'boots', set: { quantity: 2 } }], MARA);
    await apply(copy.file, [{ kind: 'trash', id: 'boots' }], MARA);
    const records = await recordsOf(copy.file);
    const { changes } = await readCopyChanges(copy.file, records, entry);
    expect(changes.map((c) => c.ops.map((op) => [op.kind, op.target.id]))).toEqual([[['create', 'boots']], [['update', 'day1']], [['update', 'boots']], [['trash', 'boots']]]);
    expect(changes[1]?.ops[0]?.data).toEqual({ props: { gear_ids: ['cam', 'boots'] }, before: { gear_ids: ['cam'] } });
    const read = await copyChangeFile(copy.file, records, entry, { projectName: 'Harbor Lights', sender: { name: 'Mara Vale' } });
    if (read.kind !== 'ready') throw new Error(`Not ready: ${read.kind}`);
    const back = await readSignedChangeFile(new TextEncoder().encode(read.text), project.projectId, await copiesOf(project.file));
    expect(back.ok && back.file.changes.map((c) => c.ops.map((op) => op.target.id))).toEqual([['boots'], ['day1'], ['boots'], ['boots']]);
  });

  it('sends an own record History takes away as a trash, and brought back as a create of the same id; out of the Trash as nothing (M1)', async () => {
    await apply(copy.file, [create('boots', 'gear_item', copy.projectId, { name: 'Boots', department: 'wardrobe' }, 'g4')], MARA);
    const made = (await log(copy.file)).find((g) => g.kind === 'copy_made');
    // Restore to "Copy made": Boots is taken away whole.
    await restoreTo(copy.file, made?.id ?? null, MARA);
    const restore = (await log(copy.file)).filter((g) => g.kind === 'restore')[0];
    const taken = await sent();
    expect(taken.changes.map((c) => c.ops.map((op) => [op.kind, op.target.id]))).toEqual([[['create', 'boots']], [['trash', 'boots']]]);
    // Brought back: a create of the same id (the project reads it as Boots out of its Trash).
    await bringBack(copy.file, restore?.id ?? '', MARA);
    const back = await sent();
    expect(back.changes.map((c) => c.ops.map((op) => [op.kind, op.target.id]))).toEqual([[['create', 'boots']], [['trash', 'boots']], [['create', 'boots']]]);

    // An own item trashed, then out of the Trash by History: the trash stays sent, the way out is kept.
    await apply(copy.file, [{ kind: 'trash', id: 'coat' }], MARA);
    const trashed = await newestEdit();
    const before = await sent();
    const steps = await log(copy.file);
    const trashedAt = steps.find((x) => x.id === trashed)?.seq ?? 0;
    const point = steps.filter((g) => g.seq < trashedAt).pop();
    await restoreTo(copy.file, point?.id ?? null, MARA);
    const after = await sent();
    expect(after.changes.map((c) => c.ops.map((op) => [op.kind, op.target.id])).slice(-1)).toEqual([[['trash', 'coat']]]);
    expect(after.kept).toBe(before.kept);
    expect(after.untrashed).toBe(before.untrashed + 1);
  });

  it('owns only what was Wardrobe’s when the copy was made, or made with Wardrobe in it (M2)', async () => {
    // Camera's body moved to Wardrobe, then renamed, taken off a day and trashed: nothing goes.
    await apply(copy.file, [{ kind: 'update', id: 'cam', set: { department: 'wardrobe' } }], MARA);
    await apply(copy.file, [{ kind: 'update', id: 'cam', set: { name: 'Alexa 35' } }], MARA);
    await apply(copy.file, [{ kind: 'update', id: 'day1', set: { gear_ids: [] } }], MARA);
    await apply(copy.file, [{ kind: 'trash', id: 'cam' }], MARA);
    const moved = await sent();
    expect(moved.changes).toEqual([]);
    expect(moved.kept).toBe(4);
  });

  it('still sends Wardrobe’s coat as it was before it moved to Camera, and nothing after (M2)', async () => {
    await apply(copy.file, [{ kind: 'update', id: 'coat', set: { name: 'Navy pea coat' } }], MARA);
    await apply(copy.file, [{ kind: 'update', id: 'coat', set: { department: 'camera' } }], MARA);
    await apply(copy.file, [{ kind: 'update', id: 'coat', set: { name: 'Camera coat' } }], MARA);
    const { changes, kept } = await sent();
    expect(changes.map((c) => c.ops.map((op) => op.data))).toEqual([[{ props: { name: 'Navy pea coat' }, before: { name: 'Pea coat' } }]]);
    expect(kept).toBe(2);
  });

  it('sends the trash of an item edited and trashed in one step and keeps the edit (L3); an own entry rewritten with no tick changed is nothing (L5)', async () => {
    await apply(copy.file, [{ kind: 'update', id: 'coat', set: { name: 'Navy pea coat' } }, { kind: 'trash', id: 'coat' }], MARA);
    await apply(copy.file, [tick({ wardrobe: { working: false } })], MARA);
    const { changes, kept } = await sent();
    expect(changes.map((c) => c.ops.map((op) => op.kind))).toEqual([['trash']]);
    expect(kept).toBe(1);
  });

  /** An edit the way the Gear tile makes it, from the copy's records as they are. */
  const gear = async (edit: (records: Record<string, SbdRecord>) => Change | Change[]) => {
    const changes = edit(await recordsOf(copy.file));
    await apply(copy.file, Array.isArray(changes) ? changes : [changes], MARA);
  };

  it('sends a new item as one create from the step it became Wardrobe’s, earlier steps folded in (review 2, H1)', async () => {
    // "+ New" makes it with no department; the name and quantity come before the department here.
    await gear((r) => newGearItem(r, copy.projectId, 'boots'));
    await gear((r) => gearTextChange(r, 'boots', 'name', 'Boots'));
    await gear((r) => gearQuantityChange(r, 'boots', 3));
    await gear((r) => gearDepartmentChange(r, 'boots', 'wardrobe'));
    await gear((r) => gearListChange(r, 'day1', ['boots'], true));
    const { changes, kept } = await sent();
    expect(changes.map((c) => c.ops.map((op) => [op.kind, op.target.id]))).toEqual([[['create', 'boots']], [['update', 'day1']]]);
    expect(changes[0]?.ops[0]?.data?.props).toEqual({ name: 'Boots', quantity: 3, source: 'owned', department: 'wardrobe' });
    expect(changes[1]?.ops[0]?.data).toEqual({ props: { gear_ids: ['cam', 'boots'] }, before: { gear_ids: ['cam'] } });
    expect(kept).toBe(0);
  });

  it('sends the department’s pick as the create and later steps as updates, in the Gear tile’s order (review 2, H1)', async () => {
    await gear((r) => newGearItem(r, copy.projectId, 'boots'));
    await gear((r) => gearDepartmentChange(r, 'boots', 'wardrobe'));
    await gear((r) => gearTextChange(r, 'boots', 'name', 'Boots'));
    await gear((r) => gearQuantityChange(r, 'boots', 3));
    await gear((r) => gearListChange(r, 'day1', ['boots'], true));
    const { changes, kept } = await sent();
    expect(changes.map((c) => c.ops.map((op) => [op.kind, op.target.id]))).toEqual([[['create', 'boots']], [['update', 'boots']], [['update', 'boots']], [['update', 'day1']]]);
    expect(changes[0]?.ops[0]?.data?.props).toEqual({ name: '', quantity: 1, source: 'owned', department: 'wardrobe' });
    expect(kept).toBe(0);
  });

  it('keeps, step by step, a new item that never becomes Wardrobe’s', async () => {
    await gear((r) => newGearItem(r, copy.projectId, 'lens'));
    await gear((r) => gearTextChange(r, 'lens', 'name', 'Macro'));
    await gear((r) => gearDepartmentChange(r, 'lens', 'camera'));
    expect(await sent()).toMatchObject({ changes: [], kept: 3 });
  });

  it('counts a day’s line naming own gear Empty Trash purged as emptied, and leaves out a line of gear in the Trash (review 2, L2, L5)', async () => {
    await apply(copy.file, [{ kind: 'update', id: 'day1', set: { gear_ids: ['cam', 'coat'] } }], MARA);
    await apply(copy.file, [{ kind: 'trash', id: 'coat' }], MARA);
    // Taken off the list while in the Trash: not Wardrobe's live gear then, so kept.
    await apply(copy.file, [{ kind: 'update', id: 'day1', set: { gear_ids: ['cam'] } }], MARA);
    expect(await sent()).toMatchObject({ kept: 1, emptied: 0 });
    await emptyTrash(copy.file, MARA);
    // The line added, and the trash, are emptied now; the line taken off names purged gear: emptied too.
    expect(await sent()).toMatchObject({ changes: [], kept: 0, emptied: 3 });
  });

  it('names the steps undone since the copy was made, so the project can take them back (review 2, M1)', async () => {
    await apply(copy.file, [tick({ wardrobe: { working: true } })], MARA);
    const ticked = await newestEdit();
    await apply(copy.file, [{ kind: 'update', id: 'coat', set: { name: 'Navy pea coat' } }], MARA);
    const renamed = await newestEdit();
    await undo(copy.file, MARA);
    await undo(copy.file, MARA);
    const read = await sent();
    expect(read.changes).toEqual([]);
    expect(read.undone).toEqual([ticked, renamed]);
    // Nothing to change, but the file still goes, inside the signed body.
    const file = await copyChangeFile(copy.file, await recordsOf(copy.file), entry, { projectName: 'Harbor Lights', sender: { name: 'Mara Vale' } });
    if (file.kind !== 'ready') throw new Error(`Not ready: ${file.kind}`);
    expect({ changes: file.changes, undone: file.undone }).toEqual({ changes: 0, undone: 2 });
    const back = await readSignedChangeFile(new TextEncoder().encode(file.text), project.projectId, await copiesOf(project.file));
    expect(back.ok && back.file.undone).toEqual([ticked, renamed]);
    expect(JSON.parse((JSON.parse(file.text) as { body: string }).body)).toMatchObject({ undone: [ticked, renamed] });
  });

  it('lists as undone only steps that touched what Wardrobe’s rows name (review 3, L-a)', async () => {
    const opts = { projectName: 'Harbor Lights', sender: { name: 'Mara Vale' } };
    // ⌘Z on a scene's name: nothing of Wardrobe's, so nothing to take back, and still nothing to send.
    await apply(copy.file, [{ kind: 'update', id: 'sc1', set: { name: 'UPPER DECK' } }], MARA);
    await undo(copy.file, MARA);
    expect((await sent()).undone).toEqual([]);
    expect(await copyChangeFile(copy.file, await recordsOf(copy.file), entry, opts)).toMatchObject({ kind: 'nothing' });
    // ⌘Z on Wardrobe's own tick: listed.
    await apply(copy.file, [tick({ wardrobe: { working: true } })], MARA);
    const ticked = await newestEdit();
    await undo(copy.file, MARA);
    expect((await sent()).undone).toEqual([ticked]);
  });
});

describe('the change file a copy saves', () => {
  it('reads back through the project’s gate with the same changes, signed under the copy’s key, which it never holds', async () => {
    await apply(copy.file, [tick({ wardrobe: { working: true } })], MARA);
    await apply(copy.file, [{ kind: 'update', id: 'coat', set: { notes: 'Steam before call' } }], MARA);
    const records = await recordsOf(copy.file);
    const read = await copyChangeFile(copy.file, records, entry, { projectName: 'Harbor Lights', sender: { name: 'Mara Vale', personId: 'mara' }, now: at });
    if (read.kind !== 'ready') throw new Error(`Not ready: ${read.kind}`);
    expect(read.changes).toBe(2);
    expect(read.kept).toBe(0);

    const back = await readSignedChangeFile(new TextEncoder().encode(read.text), project.projectId, await copiesOf(project.file));
    if (!back.ok) throw new Error(`Refused: ${back.refusal.kind}`);
    const { changes } = await readCopyChanges(copy.file, records, entry);
    const asRead = (list: readonly CopyChange[]) => list.map((c) => ({ ...c, ops: c.ops.map((op) => ({ kind: op.kind, target: op.target, data: op.data ?? null })) }));
    expect(back.file.changes).toEqual(asRead(changes));
    expect(back.file.copyId).toBe(entry.copy_id);
    expect(back.file.departments).toEqual(['wardrobe']);
    expect(back.file.sender).toEqual({ name: 'Mara Vale', personId: 'mara' });
    expect(back.file.createdAt).toBe(at().toISOString());

    // The key signs and is nowhere in the file: not as written, nor as its bytes in hex or standard base64.
    const [row] = await copy.file.query('SELECT value FROM meta WHERE key = ?', [COPY_KEY_META_KEY]);
    const key = String(row?.value);
    const bytes = Buffer.from(key, 'base64url');
    for (const form of [key, bytes.toString('hex'), bytes.toString('base64'), bytes.toString('base64').replace(/=+$/, '')]) expect(read.text).not.toContain(form);
    expect(Buffer.from(read.text, 'utf8').includes(bytes)).toBe(false);

    // Every send carries everything since the copy was made: a second one holds the same changes.
    const twice = await copyChangeFile(copy.file, records, entry, { projectName: 'Harbor Lights', sender: { name: 'Mara Vale' }, now: at });
    if (twice.kind !== 'ready') throw new Error('Not ready.');
    const second = await readSignedChangeFile(new TextEncoder().encode(twice.text), project.projectId, await copiesOf(project.file));
    expect(second.ok && second.file.changes).toEqual(back.file.changes);
  });

  it('says a copy without a key can’t send, before anything else', async () => {
    await apply(copy.file, [tick({ wardrobe: { working: true } })], MARA);
    await copy.file.tx([{ sql: 'DELETE FROM meta WHERE key = ?', params: [COPY_KEY_META_KEY] }]);
    const read = await copyChangeFile(copy.file, await recordsOf(copy.file), entry, { projectName: 'Harbor Lights', sender: { name: 'Mara Vale' } });
    expect(read).toEqual({ kind: 'no_key' });
  });

  it('has nothing to send in a fresh copy, or one edited only outside Wardrobe’s part, and counts what stays', async () => {
    const opts = { projectName: 'Harbor Lights', sender: { name: 'Mara Vale' } };
    expect(await copyChangeFile(copy.file, await recordsOf(copy.file), entry, opts)).toEqual({ kind: 'nothing', kept: 0, emptied: 0, untrashed: 0, tooLarge: 0 });
    await apply(copy.file, [{ kind: 'update', id: 'sc1', set: { name: 'UPPER DECK' } }], MARA);
    expect(await copyChangeFile(copy.file, await recordsOf(copy.file), entry, opts)).toEqual({ kind: 'nothing', kept: 1, emptied: 0, untrashed: 0, tooLarge: 0 });
  });

  it('leaves out an op past its own bound and sends the rest, counting it, before anything is signed (M3)', async () => {
    const opts = { projectName: 'Harbor Lights', sender: { name: 'Mara Vale' } };
    // Long notes alone: nothing else to send, so nothing is signed at all.
    await apply(copy.file, [{ kind: 'update', id: 'coat', set: { notes: 'x'.repeat(10_001) } }], MARA);
    const sign = vi.spyOn(crypto.subtle, 'sign');
    try {
      expect(await copyChangeFile(copy.file, await recordsOf(copy.file), entry, opts)).toEqual({ kind: 'nothing', kept: 0, emptied: 0, untrashed: 0, tooLarge: 1 });
      expect(sign).not.toHaveBeenCalled();
    } finally {
      sign.mockRestore();
    }
    // Then shortened (that op holds the long text as its before, so it stays too), and a tick: the tick goes.
    await apply(copy.file, [{ kind: 'update', id: 'coat', set: { notes: 'Steam before call' } }], MARA);
    await apply(copy.file, [tick({ wardrobe: { working: true } })], MARA);
    const read = await copyChangeFile(copy.file, await recordsOf(copy.file), entry, opts);
    if (read.kind !== 'ready') throw new Error(`Not ready: ${read.kind}`);
    expect({ changes: read.changes, tooLarge: read.tooLarge, kept: read.kept }).toEqual({ changes: 1, tooLarge: 2, kept: 0 });
    const back = await readSignedChangeFile(new TextEncoder().encode(read.text), project.projectId, await copiesOf(project.file));
    expect(back.ok && back.file.changes.map((c) => c.ops.map((op) => op.target.id))).toEqual([['f1']]);
  });

  it('counts what Empty Trash erased as emptied, never in silence (H1)', async () => {
    await apply(copy.file, [{ kind: 'update', id: 'coat', set: { name: 'Navy pea coat' } }], MARA);
    await apply(copy.file, [{ kind: 'trash', id: 'coat' }], MARA);
    await emptyTrash(copy.file, MARA);
    const read = await copyChangeFile(copy.file, await recordsOf(copy.file), entry, { projectName: 'Harbor Lights', sender: { name: 'Mara Vale' } });
    expect(read.kind).toBe('nothing');
    expect(read.kind === 'nothing' && read.emptied).toBeGreaterThanOrEqual(1);
  });
});

describe('version 2’s bounds, read before signing', () => {
  const op = (data: Record<string, unknown> = {}): SignedBody['changes'][number]['ops'][number] => ({
    kind: 'update',
    target: { id: 'coat', type: 'gear_item', label: 'Pea coat' },
    data: data as JsonValue,
  });
  const copyOp = (data: Record<string, unknown>): CopyOp => ({ kind: 'update', target: { id: 'coat', type: 'gear_item', label: 'Pea coat' }, data: data as CopyOp['target'] });
  const change = (i: number, ops = [op()]) => ({ group: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, at: '2026-12-09T08:00:00.000Z', author: 'Mara Vale', ops });
  const body = (changes: SignedBody['changes']): SignedBody => ({
    id: '8d0f3c52-5a0e-4c47-9a7e-2b1f0c6e9a11',
    projectId: 'p',
    projectName: 'Harbor Lights',
    copyId: '6f1c0d2e-8a4b-4c3d-9e2f-1a0b9c8d7e6f',
    createdAt: '2026-12-09T09:00:00.000Z',
    sender: { name: 'Mara Vale' },
    changes,
  });

  it('takes a body and an op at each bound', () => {
    expect(bodyBound(body(Array.from({ length: MAX_CHANGES }, (_, i) => change(i))))).toBeNull();
    expect(bodyBound(body([change(1, [op({ props: { notes: 'x'.repeat(10_000) } })])]))).toBeNull();
    expect(opFits(copyOp({ props: { notes: 'x'.repeat(10_000) } }))).toBe(true);
  });

  it('leaves out an op too large, with a long text or key, or nested too deep, and keeps the rest', () => {
    const big = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`f${String(i)}`, 'x'.repeat(10_000)]));
    let deep: unknown = 1;
    for (let i = 0; i < 20; i += 1) deep = { d: deep };
    for (const data of [{ props: big }, { props: { notes: 'x'.repeat(10_001) } }, { props: { ['k'.repeat(101)]: 1 } }, { props: deep }]) expect(opFits(copyOp(data))).toBe(false);
    const fine = copyOp({ props: { name: 'Pea coat' } });
    const changes = [
      { group: 'g1', at: 'a', author: 'Mara Vale', ops: [copyOp({ props: big }), fine] },
      { group: 'g2', at: 'a', author: 'Mara Vale', ops: [copyOp({ props: deep })] },
    ];
    expect(fittingChanges(changes)).toEqual({ changes: [{ group: 'g1', at: 'a', author: 'Mara Vale', ops: [fine] }], tooLarge: 2 });
  });

  it('refuses too many changes or ops in all, and a file too large, whole', () => {
    expect(bodyBound(body(Array.from({ length: MAX_CHANGES + 1 }, (_, i) => change(i))))).toBe('too_many');
    expect(bodyBound(body([change(1, Array.from({ length: MAX_OPS + 1 }, () => op()))]))).toBe('too_many');
    // Every op within 256 KB, the file past 5 MB.
    const many = Array.from({ length: Math.ceil(MAX_CHANGE_FILE_BYTES / 200_000) + 1 }, (_, i) =>
      change(i, [op({ props: Object.fromEntries(Array.from({ length: 20 }, (_, j) => [`f${String(j)}`, 'x'.repeat(10_000)])) })]),
    );
    expect(bodyBound(body(many))).toBe('too_large');
  });
});

describe('a copy’s file read back with its undone steps (review 2, M1)', () => {
  const G1 = '11111111-1111-4111-8111-111111111111';
  const G2 = '22222222-2222-4222-8222-222222222222';
  const bodyOf = (more: Partial<SignedBody>): SignedBody => ({
    id: '8d0f3c52-5a0e-4c47-9a7e-2b1f0c6e9a11',
    projectId: project.projectId,
    projectName: 'Harbor Lights',
    copyId: entry.copy_id,
    createdAt: '2026-12-09T09:00:00.000Z',
    sender: { name: 'Mara Vale' },
    changes: [{ group: G1, at: '2026-12-09T08:00:00.000Z', author: 'Mara Vale', ops: [{ kind: 'trash', target: { id: 'coat', type: 'gear_item', label: 'Pea coat' } }] }],
    ...more,
  });
  const readBack = async (body: SignedBody) => {
    const [row] = await copy.file.query('SELECT value FROM meta WHERE key = ?', [COPY_KEY_META_KEY]);
    const text = await writeSignedChangeFile(body, String(row?.value));
    return readSignedChangeFile(new TextEncoder().encode(text), project.projectId, await copiesOf(project.file));
  };

  it('reads the undone ids, and a file without them as before', async () => {
    const read = await readBack(bodyOf({ undone: [G2] }));
    expect(read.ok && read.file.undone).toEqual([G2]);
    const without = await readBack(bodyOf({}));
    expect(without.ok && 'undone' in without.file).toBe(false);
  });

  it('refuses a group both sent and undone, an id out of shape or twice, and more than 2,000 changes and undone steps together', async () => {
    expect(await readBack(bodyOf({ undone: [G1] }))).toEqual({ ok: false, refusal: { kind: 'bad_field', at: { in: 'file', field: 'undone' } } });
    expect(await readBack(bodyOf({ undone: ['not an id!'] }))).toEqual({ ok: false, refusal: { kind: 'bad_field', at: { in: 'file', field: 'undone' } } });
    expect(await readBack(bodyOf({ undone: [G2, G2] }))).toEqual({ ok: false, refusal: { kind: 'bad_field', at: { in: 'file', field: 'undone' } } });
    const many = Array.from({ length: MAX_CHANGES }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
    expect(await readBack(bodyOf({ undone: many }))).toEqual({ ok: false, refusal: { kind: 'too_many', what: 'changes' } });
    // And the sender refuses it first, counted the same way.
    expect(bodyBound(bodyOf({ undone: many }))).toBe('too_many');
  });
});

describe('the file’s name', () => {
  it('stamps the time on this computer as a backup’s name does', () => {
    expect(sendStamp(new Date(2026, 11, 8, 14, 5))).toBe('2026-12-08 14-05');
  });
});
