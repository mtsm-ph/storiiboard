import { afterEach, describe, expect, it } from 'vitest';
import { setLocale } from '../i18n';
import { bounded, copyChanges, groupsInEffect, type CopyOp, type LogGroup, type LogOp } from './copyChanges';
import type { Props, SbdRecord } from './record';

// The changes a department's copy sends, from its log (D.4c): which groups are in effect, and what of each goes. The
// replay over a real copy's log is in src/core/storage/sendChanges.test.ts; here the log is made by hand, for the cases
// a person's hands rarely make (an Empty Trash after edits, a record made and trashed in one step, a purge).

afterEach(() => {
  setLocale('en');
});

const group = (id: string, seq: number, kind: string, targetGroupId: string | null = null): LogGroup => ({
  id,
  seq,
  kind,
  targetGroupId,
  author: 'Mara Vale',
  timestamp: `2026-12-09T08:00:${String(seq).padStart(2, '0')}.000Z`,
});

const ids = (groups: readonly LogGroup[]) => groupsInEffect(groups).map((g) => `${g.id}:${g.applied}`);

describe('groups in effect', () => {
  it('starts after Copy made, leaves out undone groups, undos and redos, and keeps a redone group by its first id', () => {
    const log = [
      group('before', 1, 'edit'),
      group('made', 2, 'copy_made'),
      group('a', 3, 'edit'),
      group('b', 4, 'edit'),
      group('u1', 5, 'undo', 'b'),
      group('r1', 6, 'redo', 'b'),
      group('c', 7, 'edit'),
      group('u2', 8, 'undo', 'c'),
    ];
    expect(ids(log)).toEqual(['a:a', 'b:r1']);
    expect(groupsInEffect(log)[1]).toEqual({ id: 'b', at: '2026-12-09T08:00:04.000Z', author: 'Mara Vale', applied: 'r1' });
  });

  it('keeps edits made before an Empty Trash, which ends the undo stack, and a restore and a Bring back as their own', () => {
    const log = [group('made', 1, 'copy_made'), group('a', 2, 'edit'), group('e', 3, 'empty_trash'), group('r', 4, 'restore'), group('bb', 5, 'bring_back')];
    expect(ids(log)).toEqual(['a:a', 'r:r', 'bb:bb']);
  });
});

const record = (id: string, type: SbdRecord['type'], parentId: string | null, props: Props, trashedAt: string | null = null): SbdRecord => ({
  id,
  type,
  parentId,
  sortKey: id,
  props,
  trashedAt,
  trashedBy: trashedAt === null ? null : 'Mara Vale',
  createdAt: '2026-12-08T10:00:00.000Z',
  updatedAt: '2026-12-08T10:00:00.000Z',
});

const op = (groupId: string, seq: number, before: SbdRecord | null, after: SbdRecord | null): LogOp => ({ groupId, seq, recordId: (before ?? after)?.id ?? '', before, after });

/** An op's target id, as text. */
const idOf = (o: CopyOp): string => (typeof o.target.id === 'string' ? o.target.id : '');

describe('what a group sends', () => {
  const project = record('p', 'project', null, { title: 'Harbor Lights' });
  const records = { p: project };

  it('counts the writes Empty Trash erased as emptied, as the real Empty Trash leaves the log', () => {
    // Boots made, then trashed, then Empty Trash: it sets every earlier write of a purged record to neither before nor
    // after (src/core/ops/ops.ts, emptyTrash), and writes a purge of its own with neither, in a group never in effect.
    const log = {
      groups: [group('made', 1, 'copy_made'), group('a', 2, 'edit'), group('b', 3, 'edit'), group('e', 4, 'empty_trash')],
      ops: [op('a', 1, null, null), op('b', 2, null, null), op('e', 3, null, null)].map((o) => ({ ...o, recordId: 'boots' })),
    };
    expect(copyChanges(records, log, { departments: ['wardrobe'] })).toEqual({ changes: [], kept: 0, emptied: 2, untrashed: 0, undone: [] });
  });

  it('sends nothing for a record made and taken away in one step, and keeps a made-and-trashed one or a changed type', () => {
    const made = record('boots', 'gear_item', 'p', { name: 'Boots', department: 'wardrobe' });
    const trashed = { ...made, trashedAt: '2026-12-09T08:00:03.000Z' };
    const note = record('n1', 'note', 'p', { text: 'Hem' });
    const log = {
      groups: [group('made', 1, 'copy_made'), group('a', 2, 'edit'), group('b', 3, 'edit'), group('c', 4, 'edit')],
      ops: [
        op('a', 1, null, made),
        op('a', 2, made, null),
        op('b', 3, null, { ...made, id: 'belt' }),
        op('b', 4, { ...made, id: 'belt' }, { ...trashed, id: 'belt' }),
        op('c', 5, note, { ...note, type: 'gear_item', props: { text: 'Hem', department: 'wardrobe' } }),
      ],
    };
    expect(copyChanges(records, log, { departments: ['wardrobe'] })).toEqual({ changes: [], kept: 2, emptied: 0, untrashed: 0, undone: [] });
  });

  it('never sends nor counts a schema upgrade’s rewrite, or Empty Trash bringing shown pictures out (review 2, L1, L2)', () => {
    const scene = record('sc1', 'scene', 'p', { number: '1' });
    const picture = record('m1', 'media', 'sc1', { kind: 'image' }, '2026-12-09T08:00:01.000Z');
    const rewrite = { ...group('w', 2, 'edit'), undoTop: null };
    const log = {
      groups: [group('made', 1, 'copy_made'), rewrite, group('pic', 3, 'edit'), group('e', 4, 'empty_trash')],
      ops: [op('w', 1, scene, { ...scene, props: { number: '1', character_ids: [] } }), op('pic', 2, picture, { ...picture, trashedAt: null, trashedBy: null })],
    };
    expect(copyChanges(records, log, { departments: ['wardrobe'] })).toEqual({ changes: [], kept: 0, emptied: 0, untrashed: 0, undone: [] });
    expect(groupsInEffect(log.groups).map((g) => g.id)).toEqual(['pic']);
  });

  it('reads a group touching 10,000 records in well under a second (review 2, M2)', () => {
    const many: SbdRecord[] = [];
    const ops: LogOp[] = [];
    const all: Record<string, SbdRecord> = { p: project, sc1: record('sc1', 'scene', 'p', { number: '1' }) };
    for (let i = 0; i < 5000; i += 1) {
      const id = `g${String(i).padStart(5, '0')}`;
      const made = record(id, 'gear_item', 'p', { name: id, department: 'wardrobe' });
      many.push(made);
      ops.push(op('a', ops.length + 1, null, made));
      const frame = record(`f${String(i)}`, 'shot', 'sc1', { number: String(i) });
      all[frame.id] = frame;
      ops.push(op('a', ops.length + 1, frame, { ...frame, props: { number: String(i), department_status: { wardrobe: { done: true } } } }));
    }
    for (const made of many) all[made.id] = made;
    const started = performance.now();
    const read = copyChanges(all, { groups: [group('made', 1, 'copy_made'), group('a', 2, 'edit')], ops }, { departments: ['wardrobe'] });
    expect(performance.now() - started).toBeLessThan(1000);
    expect(read.changes[0]?.ops).toHaveLength(10_000);
    expect(read.changes[0]?.ops.find((o) => o.target.id === 'g00001')?.data).toMatchObject({ after_id: 'g00000' });
    expect(read.changes[0]?.ops.find((o) => o.target.id === 'g00002')?.data).toMatchObject({ after_id: 'g00001' });
  });

  it('chains the places of several items made in one step, whatever order its writes are read in (review 3, M-a)', () => {
    const [a, b, c] = ['a', 'b', 'c'].map((id) => record(id, 'gear_item', 'p', { name: id.toUpperCase(), department: 'wardrobe' }));
    if (!a || !b || !c) throw new Error('No items.');
    const all = { p: project, a, b, c };
    const groups = [group('made', 1, 'copy_made'), group('g', 2, 'edit')];
    for (const order of [[a, b, c], [c, b, a], [b, c, a]]) {
      const read = copyChanges(all, { groups, ops: order.map((r, i) => op('g', i + 1, null, r)) }, { departments: ['wardrobe'] });
      const places: Record<string, unknown> = Object.fromEntries((read.changes[0]?.ops ?? []).map((o) => [idOf(o), o.data?.after_id]));
      expect(places).toEqual({ a: null, b: 'a', c: 'b' });
    }
  });

  it('reads an item made and put on a day’s list in one step the same, whichever write comes first (review 3, M-a)', () => {
    const boots = record('boots', 'gear_item', 'p', { name: 'Boots', department: 'wardrobe' });
    const day = record('day1', 'shoot_day', 'p', { date: '2026-12-10' });
    const listed = { ...day, props: { date: '2026-12-10', gear_ids: ['boots'] } };
    const all = { p: project, boots, day1: listed };
    const groups = [group('made', 1, 'copy_made'), group('g', 2, 'edit')];
    const made = op('g', 1, null, boots);
    const onDay = op('g', 2, day, listed);
    const read = (ops: LogOp[]) => {
      const out = copyChanges(all, { groups, ops: ops.map((o, i) => ({ ...o, seq: i + 1 })) }, { departments: ['wardrobe'] });
      return { kept: out.kept, ops: [...(out.changes[0]?.ops ?? [])].sort((x, y) => idOf(x).localeCompare(idOf(y))) };
    };
    const first = read([made, onDay]);
    expect(first.ops.map((o) => [o.kind, o.target.id])).toEqual([['create', 'boots'], ['update', 'day1']]);
    expect(first.kept).toBe(0);
    expect(read([onDay, made])).toEqual(first);
  });

  it('cuts a name to the reader’s own measure, never through a pair', () => {
    expect(bounded('a'.repeat(99) + '😀', 100)).toBe('a'.repeat(99));
    expect(bounded('😀'.repeat(50), 100)).toBe('😀'.repeat(50));
  });
});

describe('a department’s plan items (D.3b)', () => {
  const project = record('p', 'project', null, { title: 'Harbor Lights' });
  const scene = record('sc1', 'scene', 'p', { number: '1' });
  const setup = record('st1', 'setup', 'sc1', { name: '' });
  const setupPlan = record('sp1', 'plan', 'st1', { kind: 'setup', name: '' });
  const room = record('room', 'plan', 'p', { kind: 'room', name: 'Pier' });
  const box = { x: 1, y: 1, width: 0.4, height: 0.4, rotation: 0 };
  const camera = record('cam', 'plan_item', 'sp1', { kind: 'camera', icon: 'camera/sticks', ...box });
  const sofa = record('sofa', 'plan_item', 'room', { kind: 'icon', icon: 'set-art/sofa', ...box });
  const records = { p: project, sc1: scene, st1: setup, sp1: setupPlan, room, cam: camera, sofa };

  it('sends a camera moved on a setup’s plan and a light added there, through the rows; never the room’s set piece', () => {
    const light = record('0a1b0000-0000-4000-8000-0000000000a1', 'plan_item', 'sp1', { kind: 'light', icon: 'lighting/fresnel', ...box });
    const log = {
      groups: [group('made', 1, 'copy_made'), group('a', 2, 'edit'), group('b', 3, 'edit'), group('c', 4, 'edit')],
      ops: [
        op('a', 1, camera, { ...camera, props: { ...camera.props, x: 2.5 } }),
        op('b', 2, null, light),
        op('c', 3, sofa, { ...sofa, props: { ...sofa.props, x: 3 } }),
      ],
    };
    const camerasOwn = copyChanges({ ...records, [light.id]: light }, log, { departments: ['camera'] });
    expect(camerasOwn.changes.map((c) => c.ops)).toEqual([[{ kind: 'update', target: { id: 'cam', type: 'plan_item', label: '', updated_at: camera.updatedAt }, data: { props: { x: 2.5 }, before: { x: 1 } } }]]);
    expect(camerasOwn.kept).toBe(2);
    const grips = copyChanges({ ...records, [light.id]: light }, log, { departments: ['grip-electric'] });
    expect(grips.changes.map((c) => c.ops.map((o) => [o.kind, idOf(o), o.data?.parent_id]))).toEqual([[['create', light.id, 'sp1']]]);
    // Art's set piece is the room's: no department's, kept in the copy.
    expect(copyChanges(records, log, { departments: ['art'] }).changes).toEqual([]);
  });
});
