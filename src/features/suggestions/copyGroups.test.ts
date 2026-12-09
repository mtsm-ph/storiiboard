import { afterEach, describe, expect, it } from 'vitest';
import { localDateTime } from '../../app/format';
import { setLocale } from '../../core/i18n';
import { readCopies } from '../../core/model/copyKeys';
import type { Props, SbdRecord } from '../../core/model/record';
import { listedDepartments } from './copiesListed';
import {
  copyGroupCounts,
  copyGroupCountsLine,
  copyGroupDepartments,
  copyGroupHeading,
  copyGroupSentAs,
  copyGroupStatus,
  copyGroupStatusLine,
  copyIdsKey,
  departmentsToReview,
  pendingCopies,
  pendingCopiesRun,
  type ListedCopies,
} from './copyGroups';
import { plain, suggestionGroups } from './review';

// A department copy's file in the Suggestions tile (D.5a): named by its copy as the project's own `copies` entry lists it,
// never by the file's claim; counted (brought in, outside the scope, decided); "Changes to review" while any change
// waits, "Changes applied" with the last decision's date once none does; and the sidebar's mark, read by a token of the
// suggestions alone. In English and Spanish. Made-up project and people: Harbor Lights, Robin Vale.

afterEach(() => {
  setLocale('en');
});

const at = '2026-12-09T08:00:00.000Z';
const COPY = '2b3c4d5e-0000-4000-8000-00000000d001';
const OTHER = '2b3c4d5e-0000-4000-8000-00000000d002';
const FILE = '8d0f3c52-5a0e-4c47-9a7e-000000000001';

const record = (id: string, type: SbdRecord['type'], parentId: string | null, props: Props, sortKey = id): SbdRecord => ({
  id,
  type,
  parentId,
  sortKey,
  props,
  trashedAt: null,
  trashedBy: null,
  createdAt: at,
  updatedAt: at,
});

/** A copy's suggestion: a rename of a gear item, under a scope, decided or not. */
const suggestion = (id: string, scope: string, status: 'pending' | 'approved' | 'rejected', decidedAt: string | null = null, copyId = COPY, file = FILE): SbdRecord =>
  record(
    id,
    'suggestion',
    'p',
    {
      kind: 'update',
      target_id: 'coat',
      target_type: 'gear_item',
      target_label: 'Pea coat',
      target_updated_at: at,
      author: { name: 'Robin Vale', role: '' },
      suggested_at: at,
      data: { props: { name: 'Wool coat' }, before: { name: 'Pea coat' } },
      status,
      source: 'copy',
      scope,
      copy_id: copyId,
      copy_group: '00000001-1111-4111-8111-111111111111',
      change_file_id: file,
      ...(decidedAt === null ? {} : { decided_at: decidedAt, decided_by: 'local' }),
    },
    `k-${id}`,
  );

const base = {
  p: record('p', 'project', null, { title: 'Harbor Lights' }),
  coat: record('coat', 'gear_item', 'p', { name: 'Pea coat', department: 'wardrobe', quantity: 1, source: 'owned' }),
};

const EARLY = '2026-12-09T09:00:00.000Z';
const LATE = '2026-12-09T11:30:00.000Z';

/** Three changes from the copy: one waiting, one applied, one outside the scope and rejected. */
const waiting = {
  ...base,
  s1: suggestion('s1', 'department:wardrobe', 'pending'),
  s2: suggestion('s2', 'department:wardrobe', 'approved', LATE),
  s3: suggestion('s3', 'outside', 'rejected', EARLY),
};
const decided = { ...waiting, s1: suggestion('s1', 'department:wardrobe', 'rejected', EARLY) };

/** The project's list names the copy for Wardrobe and Art, in the order a person picked them. */
const listed: ListedCopies = listedDepartments(readCopies(JSON.stringify({ format: 1, copies: [{ copy_id: COPY, departments: ['wardrobe', 'art'], key: 'k', made: true }] })));

const groupOf = (records: Readonly<Record<string, SbdRecord>>) => {
  const [group] = suggestionGroups(records, 'p');
  if (!group) throw new Error('no group');
  return group;
};

describe('a copy’s file as a group', () => {
  it('is named by its copy as the project lists it, in the call sheet’s order, never by the file’s claim', () => {
    const group = groupOf(waiting);
    expect(group.copyId).toBe(COPY);
    // Its suggestions came in under Wardrobe alone; the project lists the copy for Wardrobe and Art.
    expect(group.departments).toEqual(['wardrobe']);
    expect(copyGroupDepartments(group, listed)).toEqual(['art', 'wardrobe']);
    expect(copyGroupHeading(copyGroupDepartments(group, listed))).toBe('From the Art and Wardrobe copy');
    expect(copyGroupHeading(copyGroupDepartments(group, listed))).not.toContain('Robin Vale');
    // The name the file carries is shown as its claim only.
    expect(copyGroupSentAs(group)).toBe('sent as Robin Vale');
    setLocale('es');
    expect(copyGroupHeading(copyGroupDepartments(group, listed))).toBe('De la copia de Arte y Vestuario');
    expect(copyGroupSentAs(group)).toBe('enviado como Robin Vale');
  });

  it('falls back to the departments its changes came in under while the list isn’t read, never to the file', () => {
    const group = groupOf(waiting);
    expect(copyGroupDepartments(group, new Map())).toEqual(['wardrobe']);
    expect(copyGroupHeading(copyGroupDepartments(group, new Map()))).toBe('From the Wardrobe copy');
    // A list that names it with no department this version knows: the same fallback.
    expect(copyGroupDepartments(group, new Map([[COPY, []]]))).toEqual(['wardrobe']);
    // Every change outside the scope and no list: the copy as a copy, never the sender's name.
    const outside = groupOf({ ...base, s3: suggestion('s3', 'outside', 'pending') });
    expect(copyGroupHeading(copyGroupDepartments(outside, new Map()))).toBe('From a department’s copy');
  });

  it('counts what it brought, what came in outside the scope and what is decided, in English and Spanish', () => {
    const counts = copyGroupCounts(waiting, groupOf(waiting));
    expect(counts).toEqual({ brought: 3, outside: 1, decided: 2, pending: 1, lastDecidedAt: LATE });
    expect(plain(copyGroupCountsLine(counts))).toBe('3 changes brought in · 1 outside the scope · 2 decided');
    expect(plain(copyGroupCountsLine({ brought: 1, outside: 0, decided: 1, pending: 0, lastDecidedAt: null }))).toBe('1 change brought in · 0 outside the scope · 1 decided');
    setLocale('es');
    expect(plain(copyGroupCountsLine(counts))).toBe('3 cambios incorporados · 1 fuera de lo permitido · 2 decididos');
    expect(plain(copyGroupCountsLine({ brought: 1, outside: 1, decided: 1, pending: 0, lastDecidedAt: null }))).toBe('1 cambio incorporado · 1 fuera de lo permitido · 1 decidido');
  });

  it('reads Changes to review while any change waits, then Changes applied with the last decision’s date', () => {
    const open = copyGroupStatus(copyGroupCounts(waiting, groupOf(waiting)));
    expect(open).toEqual({ kind: 'to_review' });
    expect(plain(copyGroupStatusLine(open))).toBe('Changes to review');
    const done = copyGroupStatus(copyGroupCounts(decided, groupOf(decided)));
    // The newest decision, not the last in the file's order.
    expect(done).toEqual({ kind: 'applied', at: LATE });
    const when = localDateTime(new Date(LATE));
    expect(plain(copyGroupStatusLine(done))).toBe(`Changes applied · ${when}`);
    setLocale('es');
    expect(plain(copyGroupStatusLine(open))).toBe('Cambios por revisar');
    expect(plain(copyGroupStatusLine(done))).toBe(`Cambios aplicados · ${when}`);
  });

  it('never says Approved for a copy’s changes', () => {
    const group = groupOf(decided);
    const counts = copyGroupCounts(decided, group);
    const words = [
      copyGroupHeading(copyGroupDepartments(group, listed)),
      copyGroupSentAs(group) ?? '',
      plain(copyGroupCountsLine(counts)),
      plain(copyGroupStatusLine(copyGroupStatus(counts))),
      plain(copyGroupStatusLine({ kind: 'to_review' })),
    ].join(' ');
    expect(words).not.toMatch(/approv/i);
  });
});

describe('the sidebar’s mark', () => {
  it('is on each of a copy’s departments while it has a change pending, and goes once none is', () => {
    expect(departmentsToReview(pendingCopies(waiting, 'p'), listed)).toEqual(new Set(['art', 'wardrobe']));
    // Before the list is read: the departments its pending changes are under.
    expect(departmentsToReview(pendingCopies(waiting, 'p'), new Map())).toEqual(new Set(['wardrobe']));
    expect(departmentsToReview(pendingCopies(decided, 'p'), listed)).toEqual(new Set());
    // Only a copy's: a change file's or the assistant's pending suggestion puts no mark anywhere.
    const assistant = { ...decided, a1: record('a1', 'suggestion', 'p', { ...suggestion('a1', 'department:wardrobe', 'pending').props, source: 'mcp', scope: null, copy_id: null }) };
    expect(pendingCopies(assistant, 'p').size).toBe(0);
    // Another copy's pending change marks its own departments only.
    const other = { ...decided, o1: suggestion('o1', 'department:art', 'pending', null, OTHER, 'other-file') };
    expect(departmentsToReview(pendingCopies(other, 'p'), new Map([[OTHER, ['art']]]))).toEqual(new Set(['art']));
  });

  it('isn’t worked out again for an edit to anything but a suggestion, and hands back the same map', () => {
    const first = { ...waiting };
    const read = pendingCopies(first, 'p');
    const runs = pendingCopiesRun();
    // A gear item renamed: a new records object, no suggestion changed.
    const edited = { ...first, coat: { ...base.coat, props: { ...base.coat.props, name: 'Wool coat' } } };
    expect(pendingCopies(edited, 'p')).toBe(read);
    expect(pendingCopiesRun()).toBe(runs);
    expect(copyIdsKey(edited, 'p')).toBe(COPY);
    // A suggestion decided: worked out again, and the mark goes.
    const after = { ...edited, s1: suggestion('s1', 'department:wardrobe', 'approved', LATE) };
    expect(pendingCopies(after, 'p').size).toBe(0);
    expect(pendingCopiesRun()).toBe(runs + 1);
  });
});

describe('the project’s list of copies as read', () => {
  it('keeps each copy’s departments it knows, in the call sheet’s order, and nothing else of an entry', () => {
    const read = listedDepartments(
      readCopies(JSON.stringify({ format: 1, copies: [{ copy_id: COPY, departments: ['wardrobe', 'catering', 'art'], key: 'secret', made_by: 'robin' }, { departments: ['art'] }] })),
    );
    expect([...read]).toEqual([[COPY, ['art', 'wardrobe']]]);
    expect(JSON.stringify([...read])).not.toContain('secret');
    expect(listedDepartments(readCopies('not json')).size).toBe(0);
    expect(listedDepartments(readCopies(undefined)).size).toBe(0);
  });
});
