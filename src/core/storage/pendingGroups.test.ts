import { describe, expect, it } from 'vitest';
import type { JsonValue, SbdRecord } from '../model/record';
import { layPending, pendingGroupsFor, readPendingGroups, waitingGroupIds, type PendingSource } from './pendingGroups';

// The changes waiting in the project that an update carries (D.6b's additions; docs/SBD_FORMAT.md, "An update carries
// the changes the project hasn't decided"): only this copy's pending ones, rebuilt field by field, within a change file's
// bounds, oldest first without a gap; read by the copy as untrusted; only a plain field update that still matches is
// laid. Made-up names only.

type Records = Record<string, SbdRecord>;

const record = (id: string, type: SbdRecord['type'], parentId: string | null, props: Record<string, JsonValue>): SbdRecord => ({
  id,
  type,
  parentId,
  sortKey: id,
  props,
  trashedAt: null,
  trashedBy: null,
  createdAt: '',
  updatedAt: '',
});

const UPDATE: Records = {
  p: record('p', 'project', null, { title: 'Harbor Lights' }),
  sc1: record('sc1', 'scene', 'p', { number: '1' }),
  f1: record('f1', 'shot', 'sc1', { number: '1A', action: 'Rain.' }),
  coat: record('coat', 'gear_item', 'p', { name: 'Pea coat', department: 'wardrobe', quantity: 2 }),
  cam: record('cam', 'gear_item', 'p', { name: 'Alexa Mini', department: 'camera', quantity: 1 }),
};

const COPY = 'c0000000-0000-4000-8000-000000000001';
const SWITCHES = { leaveOutContacts: false, leaveOutText: false };

const waiting = (group: string, target: string, type: string, data: JsonValue, more: Record<string, JsonValue> = {}): PendingSource => ({
  props: { kind: 'update', target_id: target, target_type: type, data, status: 'pending', source: 'copy', scope: 'department:wardrobe', copy_id: COPY, copy_group: group, suggested_at: '2026-12-12T10:00:00.000Z', ...more },
});

describe('the project’s side', () => {
  it('carries only this copy’s pending ones under its departments, rebuilt field by field', () => {
    const out = pendingGroupsFor(
      [
        waiting('g-01', 'coat', 'gear_item', { props: { quantity: 5, notes_private: 'x' }, before: { quantity: 2 } }),
        waiting('g-02', 'f1', 'shot', { props: { action: 'MARKER', department_status: { wardrobe: { working: true }, camera: { note: 'MARKER' } } }, before: {} }),
        waiting('g-03', 'cam', 'gear_item', { props: { quantity: 3 }, before: { quantity: 1 } }),
        waiting('g-04', 'coat', 'gear_item', { props: { quantity: 9 } }, { scope: 'outside' }),
        waiting('g-05', 'coat', 'gear_item', { props: { quantity: 8 } }, { status: 'rejected' }),
        waiting('g-06', 'coat', 'gear_item', { props: { quantity: 7 } }, { withdrawn_at: '2026-12-12T11:00:00.000Z' }),
      ],
      UPDATE,
      ['wardrobe'],
      SWITCHES,
    );
    expect(out.groups.map((g) => g.group)).toEqual(['g-01', 'g-02']);
    expect(out.groups[0]?.ops).toEqual([{ kind: 'update', target: { id: 'coat', type: 'gear_item' }, data: { props: { quantity: 5 }, before: { quantity: 2 } } }]);
    expect(out.groups[1]?.ops[0]?.data).toEqual({ props: { department_status: { wardrobe: { working: true } } }, before: {} });
    // Another department's gear and one outside the scope are this copy's own group ids, left out; decided and withdrawn ones aren't listed.
    expect(out.left_out).toEqual(['g-03', 'g-04']);
    expect(JSON.stringify(out)).not.toContain('MARKER');
  });

  it('takes groups whole, oldest first: the first past a bound and every later one are left out', () => {
    const long = 'x'.repeat(10_001);
    const out = pendingGroupsFor(
      [
        waiting('g-01', 'coat', 'gear_item', { props: { quantity: 3 }, before: { quantity: 2 } }),
        waiting('g-02', 'coat', 'gear_item', { props: { name: long }, before: { name: 'Pea coat' } }),
        waiting('g-03', 'coat', 'gear_item', { props: { quantity: 4 }, before: { quantity: 3 } }),
      ],
      UPDATE,
      ['wardrobe'],
      SWITCHES,
    );
    expect(out.groups.map((g) => g.group)).toEqual(['g-01']);
    expect(out.left_out).toEqual(['g-02', 'g-03']);
  });

  it('never more than 2,000 groups', () => {
    const many = Array.from({ length: 2005 }, (_, i) => waiting(`g-${String(i).padStart(5, '0')}`, 'coat', 'gear_item', { props: { quantity: 3 }, before: { quantity: 2 } }));
    const out = pendingGroupsFor(many, UPDATE, ['wardrobe'], SWITCHES);
    expect(out.groups).toHaveLength(2000);
    expect(out.left_out).toHaveLength(5);
  });
});

describe('the copy’s side, read as untrusted', () => {
  const row = (groups: JsonValue, leftOut: JsonValue = []) => JSON.stringify({ format: 1, groups, left_out: leftOut });

  it('an update without the row carries none; a row it can’t read is one left out', () => {
    expect(readPendingGroups(null, ['wardrobe'], UPDATE)).toMatchObject({ present: false, groups: [] });
    for (const raw of ['not json', '{"format":2,"groups":[]}', JSON.stringify({ format: 1, groups: {} }), `${'['.repeat(40)}${']'.repeat(40)}`]) {
      expect(readPendingGroups(raw, ['wardrobe'], UPDATE)).toEqual({ present: true, groups: [], leftOut: [], unreadable: 1 });
    }
  });

  it('rebuilds each op clean against its own rows: a field or another department’s entry it may not set never rides', () => {
    const read = readPendingGroups(
      row([
        { group: 'g-01', at: '2026-12-12T10:00:00.000Z', ops: [{ kind: 'update', target: { id: 'coat', type: 'gear_item' }, data: { props: { quantity: 5, not_a_field: 'MARKER' }, before: { quantity: 2 } } }] },
        { group: 'g-02', at: '2026-12-12T10:00:00.000Z', ops: [{ kind: 'update', target: { id: 'cam', type: 'gear_item' }, data: { props: { quantity: 5 } } }] },
        { group: 'bad id!', at: 'x', ops: [] },
        'not a group',
        { group: 'g-03', at: '2026-12-12T10:00:00.000Z', ops: [{ kind: 'reorder', target: { id: 'coat', type: 'gear_item' }, data: {} }] },
      ], ['g-09']),
      ['wardrobe'],
      UPDATE,
    );
    expect(read.groups).toEqual([{ group: 'g-01', at: '2026-12-12T10:00:00.000Z', ops: [{ kind: 'update', target: { id: 'coat', type: 'gear_item' }, data: { props: { quantity: 5 }, before: { quantity: 2 } } }] }]);
    expect(read.leftOut).toEqual(['g-02', 'g-03', 'g-09']);
    expect(read.unreadable).toBe(2);
    expect(waitingGroupIds(row([{ group: 'g-01' }, { group: 'g-01' }, { group: 'no good' }]))).toEqual(['g-01']);
  });

  it('lays only a plain field update whose before still matches; everything else is listed, never written', () => {
    const read = readPendingGroups(
      row([
        { group: 'g-01', at: 'a', ops: [{ kind: 'update', target: { id: 'coat', type: 'gear_item' }, data: { props: { quantity: 5 }, before: { quantity: 2 } } }] },
        { group: 'g-02', at: 'a', ops: [{ kind: 'update', target: { id: 'coat', type: 'gear_item' }, data: { props: { name: 'Wool coat' }, before: { name: 'Old name' } } }] },
        { group: 'g-03', at: 'a', ops: [{ kind: 'update', target: { id: 'coat', type: 'gear_item' }, data: { props: { notes: 'Dry clean' } } }] },
        { group: 'g-04', at: 'a', ops: [{ kind: 'trash', target: { id: 'coat', type: 'gear_item' }, data: {} }] },
        { group: 'g-05', at: 'a', ops: [{ kind: 'update', target: { id: 'f1', type: 'shot' }, data: { props: { department_status: { wardrobe: { working: true } } }, before: { department_status: { wardrobe: { working: false } } } } }] },
      ]),
      ['wardrobe'],
      UPDATE,
    );
    expect(read.groups.map((g) => g.group)).toEqual(['g-01', 'g-02', 'g-03', 'g-04', 'g-05']);
    const laid = layPending(UPDATE, read);
    expect(laid.laid).toBe(1);
    expect(laid.records.coat?.props).toEqual({ name: 'Pea coat', department: 'wardrobe', quantity: 5 });
    expect(laid.records.coat?.trashedAt).toBeNull();
    expect(laid.records.f1?.props).toEqual(UPDATE.f1?.props);
    // The update's own records are never changed in place.
    expect(UPDATE.coat?.props.quantity).toBe(2);
  });
});

describe('break-it review (lows)', () => {
  it('a row that isn’t text is counted as unreadable, never absent; left_out is bounded at 2,000', () => {
    expect(readPendingGroups('', ['wardrobe'], UPDATE)).toEqual({ present: true, groups: [], leftOut: [], unreadable: 1 });
    const ids = Array.from({ length: 2100 }, (_, i) => `g-${String(i).padStart(5, '0')}`);
    const read = readPendingGroups(JSON.stringify({ format: 1, groups: [], left_out: ids }), ['wardrobe'], UPDATE);
    expect(read.leftOut).toHaveLength(2000);
    expect(read.unreadable).toBe(0);
  });
});
