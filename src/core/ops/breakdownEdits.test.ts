import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { breakdownLines, MAX_LINES } from '../model/breakdown';
import type { Props, SbdRecord } from '../model/record';
import { nodeDriver } from '../storage/nodeDriver';
import { createProject, type Project } from '../storage/project';
import { makeTestFolder, type TestFolder } from '../storage/testFolder';
import { breakdownChange, type BreakdownEdit } from './breakdownEdits';
import { apply, getRecord, loadRecords, log, undo } from './ops';

// The scene details' breakdown edits (7.7, Phase 7 decision 9): a line added, changed and removed, each one op on the
// scene, undone one at a time, with the list before and after in History. Made-up project: "Harbor Lights".

let folder: TestFolder;
let project: Project;

beforeEach(async () => {
  folder = makeTestFolder();
  project = await createProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
  await apply(project.file, [{ kind: 'create', record: { id: 'sc4', type: 'scene', parentId: project.projectId, sortKey: 'a', props: { number: '4', name: 'Dock' } } }]);
});

afterEach(async () => {
  await project.close();
  folder.remove();
});

const recordsNow = async (): Promise<Record<string, SbdRecord>> => Object.fromEntries((await loadRecords(project.file)).map((r) => [r.id, r]));
const propsOf = async (): Promise<Props> => (await getRecord(project.file, 'sc4'))?.props ?? {};

/** One edit as the details make it: worked out from the records now, then written as one group. */
async function edit(list: 'props' | 'wardrobe', change: BreakdownEdit) {
  const result = breakdownChange(await recordsNow(), 'sc4', list, change);
  if (result.changes.length > 0) await apply(project.file, result.changes, { author: 'Robin Vale' });
  return result;
}

describe('a scene’s breakdown lists in its details (7.7)', () => {
  it('adds, changes and removes a line, each one op on the scene, undone one at a time', async () => {
    const groups = (await log(project.file)).length;
    expect((await edit('props', { kind: 'add', text: '  Brass lantern ' })).problem).toBeNull();
    expect((await propsOf()).breakdown_props).toEqual(['Brass lantern']);
    await edit('props', { kind: 'add', text: 'Ticket stub' });
    await edit('props', { kind: 'change', index: 0, line: 'Brass lantern', text: 'Brass storm lantern' });
    expect((await propsOf()).breakdown_props).toEqual(['Brass storm lantern', 'Ticket stub']);
    await edit('props', { kind: 'remove', index: 1, line: 'Ticket stub' });
    expect((await propsOf()).breakdown_props).toEqual(['Brass storm lantern']);
    expect((await log(project.file)).length).toBe(groups + 4);
    // History holds each list before and after.
    const ops = await project.file.query("SELECT before, after FROM ops WHERE record_id = 'sc4' ORDER BY seq");
    const last = ops.at(-1);
    expect((JSON.parse(String(last?.before)) as { props: Props }).props.breakdown_props).toEqual(['Brass storm lantern', 'Ticket stub']);
    expect((JSON.parse(String(last?.after)) as { props: Props }).props.breakdown_props).toEqual(['Brass storm lantern']);
    // Undo, one step at a time.
    await undo(project.file);
    expect((await propsOf()).breakdown_props).toEqual(['Brass storm lantern', 'Ticket stub']);
    await undo(project.file);
    expect((await propsOf()).breakdown_props).toEqual(['Brass lantern', 'Ticket stub']);
    await undo(project.file);
    await undo(project.file);
    expect((await propsOf()).breakdown_props).toBeUndefined();
  });

  it('takes the list off when its last line goes, and an emptied line goes as Remove takes it', async () => {
    await edit('wardrobe', { kind: 'add', text: 'Yellow oilskin' });
    await edit('wardrobe', { kind: 'add', text: 'Wool cap' });
    await edit('wardrobe', { kind: 'change', index: 1, line: 'Wool cap', text: '   ' });
    expect((await propsOf()).breakdown_wardrobe).toEqual(['Yellow oilskin']);
    await edit('wardrobe', { kind: 'remove', index: 0, line: 'Yellow oilskin' });
    expect(Object.hasOwn(await propsOf(), 'breakdown_wardrobe')).toBe(false);
  });

  it('never adds a line twice, ignoring case, and says so; nor past 200 lines', async () => {
    await edit('props', { kind: 'add', text: 'Brass lantern' });
    const groups = (await log(project.file)).length;
    expect(await edit('props', { kind: 'add', text: 'brass LANTERN' })).toEqual({ changes: [], problem: 'duplicate' });
    await edit('props', { kind: 'add', text: 'Rope' });
    expect(await edit('props', { kind: 'change', index: 1, line: 'Rope', text: 'BRASS lantern' })).toEqual({ changes: [], problem: 'duplicate' });
    // A line changed to itself in another case is a change of its own.
    expect((await edit('props', { kind: 'change', index: 1, line: 'Rope', text: 'ROPE' })).problem).toBeNull();
    expect((await propsOf()).breakdown_props).toEqual(['Brass lantern', 'ROPE']);
    expect((await log(project.file)).length).toBe(groups + 2);
    const full = Array.from({ length: MAX_LINES }, (_, i) => `Line ${String(i)}`);
    await apply(project.file, [{ kind: 'update', id: 'sc4', set: { breakdown_props: full } }]);
    expect(await edit('props', { kind: 'add', text: 'One more' })).toEqual({ changes: [], problem: 'full' });
  });

  it('writes nothing for nothing typed, a line out of range, a scene in the Trash or a list it can’t read', async () => {
    const records = await recordsNow();
    expect(breakdownChange(records, 'sc4', 'props', { kind: 'add', text: '  ' })).toEqual({ changes: [], problem: null });
    expect(breakdownChange(records, 'sc4', 'props', { kind: 'remove', index: 0, line: 'Rope' })).toEqual({ changes: [], problem: null });
    expect(breakdownChange(records, 'nope', 'props', { kind: 'add', text: 'Rope' })).toEqual({ changes: [], problem: null });
    const sc4 = records.sc4 as SbdRecord;
    expect(breakdownChange({ ...records, sc4: { ...sc4, trashedAt: '2026-12-06T10:00:00.000Z' } }, 'sc4', 'props', { kind: 'add', text: 'Rope' }).changes).toEqual([]);
    expect(breakdownChange({ ...records, sc4: { ...sc4, props: { breakdown_props: { newer: true } } } }, 'sc4', 'props', { kind: 'add', text: 'Rope' }).changes).toEqual([]);
  });

  it('writes nothing when the list changed between drawing and landing: a change or remove names its line', async () => {
    await edit('props', { kind: 'add', text: 'Rope' });
    await edit('props', { kind: 'add', text: 'Oar' });
    // Drawn as ['Rope', 'Oar']; Rope went meanwhile, so place 0 holds Oar now.
    const drawn = await recordsNow();
    await edit('props', { kind: 'remove', index: 0, line: 'Rope' });
    const groups = (await log(project.file)).length;
    expect(breakdownChange(drawn, 'sc4', 'props', { kind: 'remove', index: 0, line: 'Rope' }).changes).toHaveLength(1);
    expect(await edit('props', { kind: 'remove', index: 0, line: 'Rope' })).toEqual({ changes: [], problem: null });
    expect(await edit('props', { kind: 'change', index: 0, line: 'Rope', text: 'Net' })).toEqual({ changes: [], problem: null });
    expect(await edit('props', { kind: 'remove', index: 1, line: 'Oar' })).toEqual({ changes: [], problem: null });
    expect((await propsOf()).breakdown_props).toEqual(['Oar']);
    expect((await log(project.file)).length).toBe(groups);
  });

  it('never writes over a list with an entry that isn’t text: shown by its text lines, not editable', async () => {
    const mixed = ['Rope', { text: 'Oar', done: true }];
    await apply(project.file, [{ kind: 'update', id: 'sc4', set: { breakdown_props: mixed } }]);
    const records = await recordsNow();
    expect(breakdownLines((records.sc4 as SbdRecord).props, 'props')).toEqual({ lines: ['Rope'], writable: false });
    expect(await edit('props', { kind: 'add', text: 'Net' })).toEqual({ changes: [], problem: null });
    expect(await edit('props', { kind: 'remove', index: 0, line: 'Rope' })).toEqual({ changes: [], problem: null });
    expect(breakdownChange(records, 'sc4', 'props', { kind: 'lines', add: ['Net'], remove: [] }).changes).toEqual([]);
    expect((await propsOf()).breakdown_props).toEqual(mixed);
  });

  it('applies a suggestion’s lines: those it takes off, then its new ones at the end, each once', () => {
    const at = '2026-12-06T10:00:00.000Z';
    const scene: SbdRecord = { id: 'sc4', type: 'scene', parentId: 'p', sortKey: 'a', props: { breakdown_props: ['Rope', 'Oar'] }, trashedAt: null, trashedBy: null, createdAt: at, updatedAt: at };
    expect(breakdownChange({ sc4: scene }, 'sc4', 'props', { kind: 'lines', add: ['Net', 'rope', 'Buoy'], remove: ['OAR'] }).changes).toEqual([
      { kind: 'update', id: 'sc4', set: { breakdown_props: ['Rope', 'Net', 'Buoy'] } },
    ]);
    expect(breakdownChange({ sc4: scene }, 'sc4', 'props', { kind: 'lines', add: ['oar'], remove: [] }).changes).toEqual([]);
  });
});
