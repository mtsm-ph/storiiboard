import { localDateTime } from '../../app/format';
import { formatNumber, list, pluralKey, t } from '../../core/i18n';
import { DEPARTMENT_LABELS, DEPARTMENTS, type Department } from '../../core/model/department';
import type { SbdRecord } from '../../core/model/record';
import { keptFor, recordsOfType, unchangedToken } from '../../core/model/recordIndex';
import { COPY_SOURCE } from '../../core/model/suggestion';
import { line, type Line } from '../history/summary';
import { copyDepartment, suggestionGroups, suggestionOf, type SuggestionGroup } from './review';

// A department copy's file in review (D.5a; docs/SBD_FORMAT.md, "Bringing one in (D.4d)", Review): each file one group,
// named by its copy as the project's own `copies` entry lists it (never by the file, which only claims who sent it), with
// how many changes it brought, how many came in outside the scope and how many are decided; "Changes to review" while
// any is pending, "Changes applied" (or, every one rejected, "Changes rejected") with the last decision's date once none
// is. The sidebar's department carries the same mark while a change under it is pending. Nothing is stored: all of it is read from the suggestions and the
// `copies` entry. Pure; the tile and the sidebar draw it.

type Records = Readonly<Record<string, SbdRecord>>;

/** The project's copies by id, each with its departments as the `copies` entry lists them (copiesListed.ts reads it). */
export type ListedCopies = ReadonlyMap<string, readonly Department[]>;

/**
 * A copy group's departments: its copy's, as the project lists them; else (a list not read yet, or one that no longer
 * names it) the departments its suggestions were brought in under, which came from that same list at bring-in.
 */
export function copyGroupDepartments(group: SuggestionGroup, listed: ListedCopies): readonly Department[] {
  const fromList = group.copyId === undefined ? undefined : listed.get(group.copyId);
  return fromList !== undefined && fromList.length > 0 ? fromList : (group.departments ?? []);
}

/** What a copy group holds, counted: changes brought in, outside the scope, decided, and when the last was decided. */
export interface CopyGroupCounts {
  brought: number;
  outside: number;
  decided: number;
  /** Of the decided, how many were applied (the rest were rejected). */
  applied: number;
  pending: number;
  /** The newest decision's time (ISO), or null while none is decided. */
  lastDecidedAt: string | null;
}

/** A copy group's counts, kept per records object. */
export function copyGroupCounts(records: Records, group: SuggestionGroup): CopyGroupCounts {
  return keptFor(records, `suggestions.copyCounts:${group.id}`, () => {
    const counts: CopyGroupCounts = { brought: group.ids.length, outside: 0, decided: 0, applied: 0, pending: group.pending.length, lastDecidedAt: null };
    for (const id of group.ids) {
      const record = records[id];
      if (record?.type !== 'suggestion') continue;
      const suggestion = suggestionOf(record);
      // Outside the scope: read under no department's row (`outside`, or a scope this version doesn't know).
      if (copyDepartment(suggestion) === null) counts.outside += 1;
      if (suggestion.status === 'approved' || suggestion.status === 'rejected') {
        counts.decided += 1;
        if (suggestion.status === 'approved') counts.applied += 1;
        const at = suggestion.decidedAt;
        if (at !== null && (counts.lastDecidedAt === null || at > counts.lastDecidedAt)) counts.lastDecidedAt = at;
      }
    }
    return counts;
  });
}

/** "From the Wardrobe and Art copy". */
export const copyGroupHeading = (departments: readonly Department[]): string =>
  departments.length === 0 ? t('review.groupFrom', { from: t('review.source.copy') }) : t('review.groupFromCopy', { copy: list(departments.map((d) => DEPARTMENT_LABELS[d])) });

/** "sent as Robin Vale": the names the file carries, the copy's claim only; null when it names no one. */
export const copyGroupSentAs = (group: SuggestionGroup): string | null => (group.authors.length > 0 ? t('review.groupSentAs', { name: list(group.authors) }) : null);

/** "3 changes brought in · 1 outside the scope · 2 decided", the numbers in mono. */
export function copyGroupCountsLine(counts: CopyGroupCounts): Line {
  const n = (count: number) => ({ mono: formatNumber(count, 0) });
  return [
    ...line(pluralKey('review.copyBrought', counts.brought), { count: n(counts.brought) }),
    ' · ',
    ...line(pluralKey('review.copyOutside', counts.outside), { count: n(counts.outside) }),
    ' · ',
    ...line(pluralKey('review.copyDecided', counts.decided), { count: n(counts.decided) }),
  ];
}

/**
 * Where a copy group stands: changes to review while any is pending; once none is, applied when at least one change was
 * applied, else rejected (D.5a review, L3), with the last decision's date.
 */
export type CopyGroupStatus = { kind: 'to_review' } | { kind: 'applied' | 'rejected'; at: string | null };

export const copyGroupStatus = (counts: CopyGroupCounts): CopyGroupStatus =>
  counts.pending > 0 ? { kind: 'to_review' } : { kind: counts.applied > 0 || counts.decided === 0 ? 'applied' : 'rejected', at: counts.lastDecidedAt };

/** The status in words: "Changes to review", or "Changes applied · 2026-12-09 10:02" (the date in mono), or rejected. */
export function copyGroupStatusLine(status: CopyGroupStatus): Line {
  if (status.kind === 'to_review') return [t('review.toReview')];
  const when = status.at === null ? '' : localDateTime(new Date(status.at));
  if (status.kind === 'rejected') return when === '' ? [t('review.copyRejected')] : line('review.copyRejectedAt', { when: { mono: when } });
  return when === '' ? [t('review.applied')] : line('review.copyAppliedAt', { when: { mono: when } });
}

// Read by a token of the suggestions alone (6.26's unchangedToken), so an edit to anything else (a frame, a light) never
// works them out again, and a selector keeps the very same value.

/** A reading kept by the suggestions' token and the project. */
function byToken<T>(kept: WeakMap<object, Map<string, T>>, token: object, projectId: string, make: () => T): T {
  let byProject = kept.get(token);
  if (!byProject) {
    byProject = new Map();
    kept.set(token, byProject);
  }
  if (byProject.has(projectId)) return byProject.get(projectId) as T;
  const made = make();
  byProject.set(projectId, made);
  return made;
}

const pendingKept = new WeakMap<object, Map<string, ReadonlySet<Department>>>();
let pendingRuns = 0;

/** How many times the sidebar's departments have been worked out: for tests, which check an unrelated edit costs none. */
export const pendingDepartmentsRun = (): number => pendingRuns;

/**
 * The sidebar's mark (D.5a review, L5): the departments a copy's change still pending is under, by its scope; never
 * another department of the same copy, and never a change outside the scope. The same set while no suggestion changed.
 */
export function pendingDepartments(records: Records, projectId: string): ReadonlySet<Department> {
  return byToken(pendingKept, unchangedToken(records, 'suggestions.pendingDepartments', ['suggestion']), projectId, () => {
    pendingRuns += 1;
    const found = new Set<Department>();
    for (const record of recordsOfType(records, 'suggestion')) {
      if (record.parentId !== projectId || record.trashedAt !== null) continue;
      const suggestion = suggestionOf(record);
      if (suggestion.source !== COPY_SOURCE || suggestion.status !== 'pending') continue;
      const department = copyDepartment(suggestion);
      if (department !== null) found.add(department);
    }
    return new Set(DEPARTMENTS.filter((d) => found.has(d)));
  });
}

/** How many decided copy groups are shown before Show older (D.5a review, L2), and how many more each press shows. */
export const DECIDED_SHOWN = 5;

const decidedKept = new WeakMap<object, Map<string, readonly string[]>>();
let decidedRuns = 0;

/** How many times the decided copy groups have been worked out: for tests. */
export const decidedCopyGroupsRun = (): number => decidedRuns;

/** A copy's files with nothing left to review, by group id, newest import first. The same list while no suggestion changed. */
export function decidedCopyGroups(records: Records, projectId: string): readonly string[] {
  return byToken(decidedKept, unchangedToken(records, 'suggestions.decidedCopyGroups', ['suggestion']), projectId, () => {
    decidedRuns += 1;
    return suggestionGroups(records, projectId)
      .filter((group) => group.source === COPY_SOURCE && group.pending.length === 0)
      .map((group) => group.id);
  });
}

const idsKept = new WeakMap<object, Map<string, string>>();

/** Every copy the project's suggestions name, sorted and joined: what the list of copies is read again for. */
export function copyIdsKey(records: Records, projectId: string): string {
  return byToken(idsKept, unchangedToken(records, 'suggestions.copyIds', ['suggestion']), projectId, () => {
    const ids = new Set<string>();
    for (const record of recordsOfType(records, 'suggestion')) {
      if (record.parentId !== projectId) continue;
      const suggestion = suggestionOf(record);
      if (suggestion.source === COPY_SOURCE && suggestion.copyId !== null) ids.add(suggestion.copyId);
    }
    return [...ids].sort().join(' ');
  });
}
