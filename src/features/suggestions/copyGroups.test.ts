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
  DECIDED_SHOWN,
  decidedCopyGroups,
  decidedCopyGroupsRun,
  pendingDepartments,
  pendingDepartmentsRun,
  type ListedCopies,
} from './copyGroups';
import { AFTER_DECISION, focusAfterDecision } from './decisionFocus';
import { importGroupId, plain, suggestionGroups } from './review';
import { t } from '../../core/i18n';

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
    expect(counts).toEqual({ brought: 3, outside: 1, decided: 2, applied: 1, pending: 1, lastDecidedAt: LATE });
    expect(plain(copyGroupCountsLine(counts))).toBe('3 changes brought in · 1 outside the scope · 2 decided');
    expect(plain(copyGroupCountsLine({ brought: 1, outside: 0, decided: 1, applied: 1, pending: 0, lastDecidedAt: null }))).toBe('1 change brought in · 0 outside the scope · 1 decided');
    setLocale('es');
    expect(plain(copyGroupCountsLine(counts))).toBe('3 cambios incorporados · 1 fuera de lo permitido · 2 decididos');
    expect(plain(copyGroupCountsLine({ brought: 1, outside: 1, decided: 1, applied: 0, pending: 0, lastDecidedAt: null }))).toBe('1 cambio incorporado · 1 fuera de lo permitido · 1 decidido');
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

  it('reads Changes rejected with the last decision’s date when every decided change was rejected (L3)', () => {
    const rejected = { ...decided, s2: suggestion('s2', 'department:wardrobe', 'rejected', LATE) };
    const status = copyGroupStatus(copyGroupCounts(rejected, groupOf(rejected)));
    expect(status).toEqual({ kind: 'rejected', at: LATE });
    const when = localDateTime(new Date(LATE));
    expect(plain(copyGroupStatusLine(status))).toBe(`Changes rejected · ${when}`);
    setLocale('es');
    expect(plain(copyGroupStatusLine(status))).toBe(`Cambios rechazados · ${when}`);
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
  it('is on the departments a pending change is under, never on the copy’s other departments, and goes once none is', () => {
    // The copy is listed for Wardrobe and Art; its pending change is Wardrobe's alone (L5).
    expect(pendingDepartments(waiting, 'p')).toEqual(new Set(['wardrobe']));
    expect(pendingDepartments(decided, 'p')).toEqual(new Set());
    // Outside the scope: under no department, so no mark.
    expect(pendingDepartments({ ...decided, s3: suggestion('s3', 'outside', 'pending') }, 'p')).toEqual(new Set());
    // Only a copy's: a change file's or the assistant's pending suggestion puts no mark anywhere.
    const assistant = { ...decided, a1: record('a1', 'suggestion', 'p', { ...suggestion('a1', 'department:wardrobe', 'pending').props, source: 'mcp', scope: null, copy_id: null }) };
    expect(pendingDepartments(assistant, 'p').size).toBe(0);
    // Another copy's pending change marks its own department.
    const other = { ...decided, o1: suggestion('o1', 'department:art', 'pending', null, OTHER, 'other-file') };
    expect(pendingDepartments(other, 'p')).toEqual(new Set(['art']));
  });

  it('isn’t worked out again for an edit to anything but a suggestion, and hands back the same set', () => {
    const first = { ...waiting };
    const read = pendingDepartments(first, 'p');
    const runs = pendingDepartmentsRun();
    // A gear item renamed: a new records object, no suggestion changed.
    const edited = { ...first, coat: { ...base.coat, props: { ...base.coat.props, name: 'Wool coat' } } };
    expect(pendingDepartments(edited, 'p')).toBe(read);
    expect(pendingDepartmentsRun()).toBe(runs);
    expect(copyIdsKey(edited, 'p')).toBe(COPY);
    // A suggestion decided: worked out again, and the mark goes.
    const after = { ...edited, s1: suggestion('s1', 'department:wardrobe', 'approved', LATE) };
    expect(pendingDepartments(after, 'p').size).toBe(0);
    expect(pendingDepartmentsRun()).toBe(runs + 1);
  });
});

describe('decided copy groups (L2)', () => {
  /** Seven files from the copy, each with one change, all decided; brought in in order, so the last is the newest. */
  const files = Array.from({ length: 7 }, (_, i) => `8d0f3c52-5a0e-4c47-9a7e-00000000010${String(i)}`);
  const sevenDecided = Object.fromEntries(files.map((file, i) => [`d${String(i)}`, suggestion(`d${String(i)}`, 'department:wardrobe', 'approved', EARLY, COPY, file)]));

  it('lists a copy’s files with nothing left to review, newest first, past the ones to review', () => {
    const records = { ...base, ...sevenDecided, s1: suggestion('s1', 'department:wardrobe', 'pending') };
    const ids = decidedCopyGroups(records, 'p');
    expect(ids).toHaveLength(7);
    expect(ids[0]).toBe(importGroupId({ source: 'copy', copyId: COPY, changeFileId: files[6] ?? '' }, ''));
    // The tile shows the newest DECIDED_SHOWN, then Show older.
    expect(DECIDED_SHOWN).toBe(5);
    expect(ids.slice(0, DECIDED_SHOWN)).toHaveLength(5);
    expect(t('review.showOlder')).toBe('Show older');
    setLocale('es');
    expect(t('review.showOlder')).toBe('Ver anteriores');
  });

  it('isn’t worked out again for an edit to anything but a suggestion', () => {
    const records = { ...base, ...sevenDecided };
    const read = decidedCopyGroups(records, 'p');
    const runs = decidedCopyGroupsRun();
    const edited = { ...records, coat: { ...base.coat, props: { ...base.coat.props, quantity: 3 } } };
    expect(decidedCopyGroups(edited, 'p')).toBe(read);
    expect(decidedCopyGroupsRun()).toBe(runs);
    const reopened = { ...edited, d0: suggestion('d0', 'department:wardrobe', 'pending', null, COPY, files[0]) };
    expect(decidedCopyGroups(reopened, 'p')).toHaveLength(6);
    expect(decidedCopyGroupsRun()).toBe(runs + 1);
  });
});

describe('a copy’s group is its own (M1)', () => {
  it('never takes in another copy’s changes, or a version 1 file’s, that name the same file id', () => {
    const v1 = record('v1', 'suggestion', 'p', { ...suggestion('v1', 'department:wardrobe', 'pending').props, source: 'change_file', scope: null, copy_id: null }, 'k-v1');
    const records = { ...base, s1: suggestion('s1', 'department:wardrobe', 'pending'), o1: suggestion('o1', 'department:art', 'pending', null, OTHER, FILE), v1 };
    const groups = suggestionGroups(records, 'p');
    expect(groups.map((group) => group.ids)).toHaveLength(3);
    const byCopy = new Map(groups.map((group) => [group.copyId ?? null, group.ids]));
    expect(byCopy.get(COPY)).toEqual(['s1']);
    expect(byCopy.get(OTHER)).toEqual(['o1']);
    expect(byCopy.get(null)).toEqual(['v1']);
    // A version 1 file's group keeps its file's id, as before.
    expect(groups.find((group) => group.copyId === undefined)?.id).toBe(FILE);
  });
});

describe('after a decision', () => {
  it('says Show decisions with its visible words first, in English and Spanish (L4)', () => {
    expect(t('review.showInLogOf', { from: 'the Wardrobe copy' }).startsWith(t('review.showInLog'))).toBe(true);
    setLocale('es');
    expect(t('review.showInLogOf', { from: 'la copia de Vestuario' }).startsWith(t('review.showInLog'))).toBe(true);
  });

  it('focuses Restore and apply first when it is offered, else Apply, else the empty line (L4)', () => {
    const focused: string[] = [];
    const root = (present: readonly string[]) => ({
      querySelector: (selector: string) =>
        present.includes(selector)
          ? {
              focus: () => {
                focused.push(selector);
              },
            }
          : null,
    });
    const [restore, applyButton, empty] = AFTER_DECISION;
    expect(focusAfterDecision(root([applyButton, restore, empty]))).toBe(restore);
    expect(focusAfterDecision(root([applyButton, empty]))).toBe(applyButton);
    expect(focusAfterDecision(root([empty]))).toBe(empty);
    expect(focused).toEqual([restore, applyButton, empty]);
    expect(focusAfterDecision(null)).toBeNull();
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
