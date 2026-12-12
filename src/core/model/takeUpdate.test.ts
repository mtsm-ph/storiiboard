import { describe, expect, it } from 'vitest';
import { lookChanges, planTake, type TouchedGroup } from './takeUpdate';
import { lookOp, readUpdateMarks, type UpdateMark } from './updateMarks';
import type { Props, SbdRecord } from './record';

// Taking an update, worked out (D.6b; src/core/model/takeUpdate.ts): the cases a real update rarely gives (an update holds
// nothing in its Trash), by hand. A change that can't be written over the update is listed to look at, never written and
// never dropped: its record in the update's Trash, its parent gone, a create of an id the update holds. Made-up project
// and people only: Harbor Lights, Robin Vale.

const rec = (id: string, type: SbdRecord['type'], parentId: string | null, props: Props = {}, trashed = false): SbdRecord => ({
  id,
  type,
  parentId,
  sortKey: id,
  props,
  trashedAt: trashed ? '2026-12-09T09:00:00.000Z' : null,
  trashedBy: trashed ? 'Robin Vale' : null,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
});

const byId = (...records: SbdRecord[]): Record<string, SbdRecord> => Object.fromEntries(records.map((r) => [r.id, r]));

const project = rec('p', 'project', null, { title: 'Harbor Lights' });
const scene = rec('sc1', 'scene', 'p', { number: '1' });
const note = rec('n1', 'note', 'sc1', { text: 'Bring towels' });
const coat = rec('coat', 'gear_item', 'p', { name: 'Pea coat', department: 'wardrobe', quantity: 2 });

const group = (name: string, touches: [string, SbdRecord | null, SbdRecord | null][]): TouchedGroup => ({
  name,
  touches: new Map(touches.map(([id, before, after]) => [id, { before, after }])),
});

let n = 0;
const plan = (copy: Record<string, SbdRecord>, update: Record<string, SbdRecord>, groups: TouchedGroup[], sentThrough: string | null = null) =>
  planTake({ copy, update, departments: ['wardrobe'], groups, sentThrough, sent: new Map(), madeHere: new Set(), newId: () => `replay-${String((n += 1))}` });

describe('a change that needs a look', () => {
  it('lists an edit of a record in the update’s Trash, under a parent gone, and a create of an id the update holds', () => {
    const edited = { ...note, props: { text: 'Bring dry towels' } };
    const added = rec('n2', 'note', 'sc1', { text: 'Rain bars' });
    const coatEdited = { ...coat, props: { ...coat.props, quantity: 3 } };
    const copy = byId(project, scene, edited, added, coatEdited);
    const update = byId(project, { ...scene, trashedAt: '2026-12-09T09:00:00.000Z' }, { ...note, trashedAt: '2026-12-09T09:00:00.000Z' }, coat, rec('n2', 'note', 'sc1', { text: 'Theirs' }));
    const done = plan(copy, update, [group('g1', [['n1', note, edited]]), group('g2', [['n2', null, added]]), group('g3', [['coat', coat, coatEdited]])]);
    expect(done.looks.map((m) => [m.record_id, m.part, m.group])).toEqual([
      ['n1', 'trashed', 'g1'],
      ['n2', 'exists', 'g2'],
    ]);
    // The gear item, held and still Wardrobe's, is written.
    expect(done.replays.map((r) => r.original)).toEqual(['g3']);
    // Nothing of a listed change is written: the update's records as they were.
    expect(done.records.get('n1')?.props.text).toBe('Bring towels');
  });

  it('lists a note card made under a scene the update no longer holds', () => {
    const added = rec('n2', 'note', 'sc2', { text: 'Rain bars' });
    const done = plan(byId(project, scene, added), byId(project, scene), [group('g1', [['n2', null, added]])]);
    expect(done.looks.map((m) => [m.record_id, m.part])).toEqual([['n2', 'parent']]);
    expect(lookOp(done.looks[0]?.theirs ?? null)).toMatchObject({ kind: 'create', type: 'note', parent_id: 'sc2', after: { text: 'Rain bars' } });
  });

  it('writes a listed change anyway only where it can be written as the copy is now', () => {
    const mark: UpdateMark = {
      record_id: 'n1',
      field: null,
      part: 'trashed',
      theirs: { kind: 'update', type: 'note', parent_id: 'sc1', sort_key: 'n1', parts: ['text'], after: { text: 'Bring dry towels' }, before: { text: 'Bring towels' } },
      group: 'g1',
    };
    const op = lookOp(mark.theirs ?? null);
    if (!op) throw new Error('No op.');
    expect(lookChanges(byId(project, scene, note), 'n1', op)).toEqual([{ kind: 'update', id: 'n1', set: { text: 'Bring dry towels' } }]);
    expect(lookChanges(byId(project, scene), 'n1', op)).toBeNull();
    const create = { ...op, kind: 'create' as const, parts: [], after: { text: 'Rain bars' } };
    expect(lookChanges(byId(project, scene), 'n2', create)).toEqual([{ kind: 'create', record: { id: 'n2', type: 'note', parentId: 'sc1', sortKey: 'n1', props: { text: 'Rain bars' } } }]);
    expect(lookChanges(byId(project), 'n2', create)).toBeNull();
  });
});

describe('`sent_through`', () => {
  it('replays every change when it is none, or names a change this copy’s log doesn’t hold', () => {
    const edited = { ...note, props: { text: 'Bring dry towels' } };
    for (const through of [null, 'not-in-this-log']) {
      const done = plan(byId(project, scene, edited), byId(project, scene, note), [group('g1', [['n1', note, edited]])], through);
      expect(done.sentFound, String(through)).toBe(false);
      expect(done.replays.map((r) => r.original), String(through)).toEqual(['g1']);
    }
  });

  it('replays what D.4c never sends from a change at or before it, and nothing it sent', () => {
    const ticked = { ...rec('f1', 'shot', 'sc1', { action: 'Rain', department_status: { wardrobe: { working: true } } }) };
    const before = rec('f1', 'shot', 'sc1', { action: 'Dry' });
    const after = { ...ticked };
    const sent = new Map([['g1', { group: 'g1', at: '', author: '', ops: [{ kind: 'update' as const, target: { id: 'f1' }, data: { props: { department_status: { wardrobe: { working: true } } }, before: {} } }] }]]);
    const done = planTake({
      copy: byId(project, scene, after),
      update: byId(project, scene, before),
      departments: ['wardrobe'],
      groups: [group('g1', [['f1', before, after]])],
      sentThrough: 'g1',
      sent,
      madeHere: new Set(),
    });
    expect(done.replays[0]?.changes).toEqual([{ kind: 'update', id: 'f1', set: { action: 'Rain' } }]);
  });
});

describe('the marks row', () => {
  it('is read bounded and rebuilt clean: entries out of shape are left out', () => {
    const good: UpdateMark = { record_id: 'f1', field: 'action', part: null, theirs: 'Dry', group: 'g1' };
    const raw = JSON.stringify([good, { ...good, record_id: 'not an id!' }, { ...good, field: null, part: 'nonsense' }, 'x', { ...good, extra: 1 }]);
    expect(readUpdateMarks(raw)).toEqual([good, good]);
    expect(readUpdateMarks('{')).toEqual([]);
    expect(readUpdateMarks(JSON.stringify(Array.from({ length: 2100 }, () => good)))).toHaveLength(2000);
  });
});

describe('break-it findings (D.6b review)', () => {
  it('L1: lists a type change to look at, and writes it anyway as the type and the copy’s fields', () => {
    const retyped = { ...note, type: 'shot' as const, props: { text: 'Bring towels', number: '1C' } };
    const done = plan(byId(project, scene, retyped), byId(project, scene, note), [group('g1', [['n1', note, retyped]])]);
    expect(done.replays).toEqual([]);
    expect(done.looks.map((m) => [m.record_id, m.part])).toEqual([['n1', 'retyped']]);
    const op = lookOp(done.looks[0]?.theirs ?? null);
    if (!op) throw new Error('No op.');
    expect(lookChanges(byId(project, scene, note), 'n1', op)).toEqual([
      { kind: 'retype', id: 'n1', type: 'shot' },
      { kind: 'update', id: 'n1', set: { number: '1C' } },
    ]);
  });

  it('L6: keeps a mark’s update value absent apart from null', () => {
    const absent: UpdateMark = { record_id: 'f1', field: 'action', part: null, group: 'g1' };
    const nulled: UpdateMark = { ...absent, theirs: null };
    expect(readUpdateMarks(JSON.stringify([absent, nulled]))).toEqual([absent, nulled]);
    expect(Object.hasOwn(readUpdateMarks(JSON.stringify([absent]))[0] ?? {}, 'theirs')).toBe(false);
    // A field the update holds none of is marked with no `theirs`.
    const edited = { ...note, props: { text: 'Mine' } };
    const theirs = { ...note, props: {} };
    const done = plan(byId(project, scene, edited), byId(project, scene, theirs), [group('g1', [['n1', note, edited]])]);
    expect(done.marks).toEqual([{ record_id: 'n1', field: 'text', part: null, group: done.replays[0]?.id }]);
  });
});
