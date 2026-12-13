import { describe, expect, it } from 'vitest';
import { RECORD_TYPES, type SbdRecord } from '../../core/model/record';
import { isTrashListedType, TRASH_LISTED_TYPES } from './listedTypes';
import { trashKindOf } from './trash';

// The Trash's types by name (D.5b) are exactly those trash.ts gives a kind: one added there and not here fails.

const sample = (type: SbdRecord['type'], props: SbdRecord['props'] = {}): SbdRecord => ({
  id: 'r1',
  type,
  parentId: null,
  sortKey: 'a',
  props,
  trashedAt: '2026-12-09T08:00:00.000Z',
  trashedBy: 'local',
  createdAt: '2026-12-09T08:00:00.000Z',
  updatedAt: '2026-12-09T08:00:00.000Z',
});

describe('the Trash’s listed types', () => {
  it('are the types trashKindOf gives a kind, every record type checked', () => {
    for (const type of RECORD_TYPES) {
      expect(TRASH_LISTED_TYPES.has(type), type).toBe(trashKindOf(sample(type)) !== null);
      expect(isTrashListedType(type), type).toBe(TRASH_LISTED_TYPES.has(type));
    }
    expect([...TRASH_LISTED_TYPES].every((type) => (RECORD_TYPES as readonly string[]).includes(type))).toBe(true);
    expect(isTrashListedType('availability')).toBe(false);
    expect(isTrashListedType(undefined)).toBe(false);
  });
});
