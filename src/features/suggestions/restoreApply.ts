import type { SbdRecord } from '../../core/model/record';
import { NO_SLATE_NUMBERS, type SlateNumbers } from '../../core/model/shotNumbers';
import { COPY_SOURCE, keptSuggestion, reviewSuggestion, scopeRowFor, type SuggestionReview } from '../../core/model/suggestion';
import { rowOwns, scopeType } from '../../core/model/suggestionScope';
import type { Change } from '../../core/ops/ops';
import { applySuggestionChanges, type SuggestionDecision } from '../../core/ops/suggestions';
import { restoreChanges } from '../trash/trash';

// Restore and apply (D.5a; docs/SBD_FORMAT.md, "Bringing one in (D.4d)", Review): a copy's update whose target is in the
// project's Trash ("In the Trash since") can be applied in one op group that first brings the record back exactly as
// the Trash's own Restore does (restoreChanges: with what went to the Trash with it) and then writes the change, so one
// undo takes all of it back. Offered only when that restore is the department's own as the copy held it: every record
// it brings back is one the department's row owns (a type its row says which are its own, and that record its own),
// none was made after the change came in, and none was changed since but by going to the Trash; and the restore does
// nothing but restore (no renumbered scene, no picture swapped). Anything else keeps the flag that says to restore it
// from the Trash first. Apply the rest never takes one: it applies only unflagged adds.

type Records = Readonly<Record<string, SbdRecord>>;

/** What Restore and apply would do: the Trash's restore, and the review of the change against the records it leaves. */
export interface RestoreApply {
  restore: Change[];
  /** The suggestion reviewed as if the record were back: its rows and flags are what Apply would then write and say. */
  review: SuggestionReview;
  /** When the target went to the Trash (ISO). */
  trashedAt: string;
}

/** The records as a restore of only these leaves them: out of the Trash, nothing else changed. */
function restored(records: Records, ids: readonly string[]): Records {
  const next: Record<string, SbdRecord> = { ...records };
  for (const id of ids) {
    const record = records[id];
    if (record) Object.defineProperty(next, id, { value: { ...record, trashedAt: null, trashedBy: null }, enumerable: true, writable: true, configurable: true });
  }
  return next;
}

/** A time as a number, NaN for one that can't be read (which then holds nothing). */
const time = (at: string): number => (at === '' ? Number.NaN : Date.parse(at));

/**
 * Restore and apply for a copy's pending update whose target is in the Trash, or null when it isn't offered: not such a
 * suggestion, a restore that isn't the department's own as the copy held it, or a change that still couldn't be applied
 * with the record back.
 */
export function restoreApplyReview(records: Records, projectId: string, suggestionId: string, slate: SlateNumbers = NO_SLATE_NUMBERS): RestoreApply | null {
  const record = Object.hasOwn(records, suggestionId) ? records[suggestionId] : undefined;
  if (record?.type !== 'suggestion') return null;
  const suggestion = keptSuggestion(record);
  if (suggestion.source !== COPY_SOURCE || suggestion.status !== 'pending' || suggestion.kind !== 'update' || suggestion.targetId === null) return null;
  const row = scopeRowFor(suggestion);
  if (row?.department === undefined) return null;
  const target = Object.hasOwn(records, suggestion.targetId) ? records[suggestion.targetId] : undefined;
  // A stretch is never listed in the Trash (D.3c review, M2): its removal is undone in History, so it has no restore here.
  if (!target || target.trashedAt === null || target.type === 'availability') return null;
  const restore = restoreChanges(records, projectId, target.id, slate);
  if (restore.length === 0 || restore.some((change) => change.kind !== 'restore')) return null;
  const ids = restore.flatMap((change) => (change.kind === 'restore' ? [change.id] : []));
  if (!ids.includes(target.id)) return null;
  const after = restored(records, ids);
  // When the change came in: the bring-in held it to the copy then (the sweep's check in proposedChange, D.3b review H1).
  const heldUntil = time(record.createdAt);
  const held = (id: string): boolean => {
    const back = after[id];
    const was = records[id];
    if (!back || !was) return false;
    const entry = scopeType(row, back.type);
    // Only a type the row says which are its own (gear, a department's record, a plan item): never a shared record.
    if (!entry?.owns || !rowOwns(row, entry, after, back)) return false;
    const updated = time(was.updatedAt);
    const untouched = updated < heldUntil || (was.trashedAt !== null && was.updatedAt === was.trashedAt);
    return time(was.createdAt) < heldUntil && untouched;
  };
  if (!ids.every(held)) return null;
  const review = reviewSuggestion(after, projectId, suggestionId, slate);
  if (!review?.canApply) return null;
  return { restore, review, trashedAt: target.trashedAt };
}

// The offer the tile shows, kept per records object and slate numbers (as review.ts keeps a group's reviews), so the
// tile works it out once per edit for the one suggestion it shows, never on every render.
const offered = new WeakMap<Records, Map<string, { slate: SlateNumbers; offer: RestoreApply | null }>>();

/** restoreApplyReview, kept per records object, project, suggestion and slate numbers. */
export function restoreApplyOffer(records: Records, projectId: string, suggestionId: string, slate: SlateNumbers): RestoreApply | null {
  let byId = offered.get(records);
  if (!byId) {
    byId = new Map();
    offered.set(records, byId);
  }
  const key = `${projectId}/${suggestionId}`;
  const known = byId.get(key);
  if (known && known.slate === slate) return known.offer;
  const offer = restoreApplyReview(records, projectId, suggestionId, slate);
  byId.set(key, { slate, offer });
  return offer;
}

/**
 * Restore and apply's one op group: the Trash's restore, then Apply's own change list worked out on the records as the
 * restore leaves them (the change and the suggestion's decision). Null when it isn't offered.
 */
export function restoreApplyChanges(records: Records, projectId: string, suggestionId: string, decision: SuggestionDecision): Change[] | null {
  const offer = restoreApplyReview(records, projectId, suggestionId, decision.slate);
  if (offer === null) return null;
  const ids = offer.restore.flatMap((change) => (change.kind === 'restore' ? [change.id] : []));
  const { changes } = applySuggestionChanges(restored(records, ids), projectId, suggestionId, decision);
  return changes === null ? null : [...offer.restore, ...changes];
}
