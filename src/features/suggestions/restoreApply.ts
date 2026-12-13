import { recordsCache } from '../../core/model/recordIndex';
import type { SbdRecord } from '../../core/model/record';
import { NO_SLATE_NUMBERS, type SlateNumbers } from '../../core/model/shotNumbers';
import { COPY_SOURCE, keptSuggestion, reviewSuggestion, scopeRowFor, type SuggestionReview } from '../../core/model/suggestion';
import { rowOwns, scopeType } from '../../core/model/suggestionScope';
import { copyHolds, gearSince, HELD_UNKNOWN, type HeldSince } from '../../core/ops/copyBringIn';
import type { Change } from '../../core/ops/ops';
import { applySuggestionChanges, type SuggestionDecision } from '../../core/ops/suggestions';
import { copiesOf } from '../../core/storage/departmentCopy';
import type { ProjectFile } from '../../core/storage/driver';
import { restoreChanges } from '../trash/trash';

// Restore and apply (D.5a; docs/SBD_FORMAT.md, "Bringing one in (D.4d)", Review): a copy's update whose target is in the
// project's Trash ("In the Trash since") can be applied in one op group that first brings the record back exactly as
// the Trash's own Restore does (restoreChanges: with what went to the Trash with it) and then writes the change, so one
// undo takes all of it back. Offered only when that restore is the department's own as the copy held it, read from the
// project's History since the copy was made (heldSince, as the bring-in reads it): every record it brings back is a type
// the department's row says which are its own, that record its own, neither made nor moved since the copy was made, and
// touched since (one in the Trash that no step since touched was in it when the copy was made, so never held); a mark's
// camera unchanged since, and no plan of its setup in or out of the Trash since; and the restore does nothing but
// restore (no renumbered scene, no picture swapped). Anything else keeps the flag that says to restore it from the Trash
// first. Apply the rest never takes one: it applies only unflagged adds.

type Records = Readonly<Record<string, SbdRecord>>;

/** What Restore and apply would do: the Trash's restore, and the review of the change against the records it leaves. */
export interface RestoreApply {
  restore: Change[];
  /** The suggestion reviewed as if the record were back: its rows and flags are what Apply would then write and say. */
  review: SuggestionReview;
  /** When the target went to the Trash (ISO). */
  trashedAt: string;
}

/** The copy's History since it was made, and how long the log was when it was read (logMark). */
export interface HeldRead {
  since: HeldSince;
  mark: number;
}

/** The log's length as its newest op's number: it only grows (append-only), so a different one means a step since. */
export async function logMark(file: ProjectFile): Promise<number> {
  const [row] = await file.query('SELECT COALESCE(MAX(seq), 0) AS n FROM ops');
  return Number(row?.n ?? 0);
}

// The last read per file and copy (D.5a review 2, L3): History is read again only when the log grew since, or the copy's
// entry reads otherwise (its time, or no longer held), so a tile that reads after every edit pays a mark read, not a scan.
const lastHeld = new WeakMap<ProjectFile, Map<string, { mark: number; madeAt: string | null; ok: boolean; since: HeldSince }>>();
let historyReads = 0;

/** How many times History has been read for Restore and apply: for tests, which check an unchanged log reads none. */
export const heldHistoryReads = (): number => historyReads;

/**
 * Reads what the copy held, for Restore and apply: the log's mark first, so a step written while the History is read
 * makes the mark stale and the turn refuses. A copy the project no longer lists as made (or revoked) holds nothing. The
 * last read is reused while the mark and the copy's entry are as they were.
 */
export async function readHeld(file: ProjectFile, copyId: string, update = 0): Promise<HeldRead> {
  const mark = await logMark(file);
  // From the update the suggestion was sent from (D.6b's additions): the project's own `update_times[update-1]`, never a
  // time from the file. A number the project doesn't list (or one out of shape, -1) holds nothing, so nothing is offered.
  const held = update < 0 ? ({ ok: false } as const) : copyHolds(await copiesOf(file), copyId, update);
  const madeAt = held.ok ? held.madeAt : null;
  let byCopy = lastHeld.get(file);
  if (!byCopy) {
    byCopy = new Map();
    lastHeld.set(file, byCopy);
  }
  // Kept per copy and per update: two suggestions of one copy sent from different updates are judged from different times.
  const cacheKey = `${copyId}|${String(update)}`;
  const known = byCopy.get(cacheKey);
  if (known && known.mark === mark && known.ok === held.ok && known.madeAt === madeAt) return { mark, since: known.since };
  let since = HELD_UNKNOWN;
  if (held.ok) {
    historyReads += 1;
    // This copy's own applied changes are no move (D.7 part 2b review round 2, M-b), as the bring-in reads them.
    since = await gearSince(file, madeAt, copyId);
  }
  byCopy.set(cacheKey, { mark, madeAt, ok: held.ok, since });
  return { mark, since };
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

/** The copy's suggestion id a Restore and apply is for, or null when it can't be one (cheap: no restore worked out). */
export function restoreApplyCopy(records: Records, suggestionId: string): string | null {
  const record = Object.hasOwn(records, suggestionId) ? records[suggestionId] : undefined;
  if (record?.type !== 'suggestion') return null;
  const suggestion = keptSuggestion(record);
  if (suggestion.source !== COPY_SOURCE || suggestion.status !== 'pending' || suggestion.kind !== 'update' || suggestion.targetId === null) return null;
  const target = Object.hasOwn(records, suggestion.targetId) ? records[suggestion.targetId] : undefined;
  return target && target.trashedAt !== null ? suggestion.copyId : null;
}

/**
 * The update a copy's suggestion was sent from (D.6b's additions, `copy_update`): 0 when it has none (sent from the copy as
 * first made, or brought in before these additions: judged from `made_at`), the number when it is a whole number from 1,
 * and -1 for anything else, which holds nothing (Restore and apply isn't offered).
 */
export function restoreApplyUpdate(records: Records, suggestionId: string): number {
  const record = Object.hasOwn(records, suggestionId) ? records[suggestionId] : undefined;
  if (record?.type !== 'suggestion' || !Object.hasOwn(record.props, 'copy_update')) return 0;
  const update = record.props.copy_update;
  return typeof update === 'number' && Number.isSafeInteger(update) && update > 0 ? update : -1;
}

/**
 * Restore and apply for a copy's pending update whose target is in the Trash, or null when it isn't offered: not such a
 * suggestion, a restore that isn't the department's own as the copy held it (`since`, read by readHeld), or a change
 * that still couldn't be applied with the record back.
 */
export function restoreApplyReview(records: Records, projectId: string, suggestionId: string, since: HeldSince, slate: SlateNumbers = NO_SLATE_NUMBERS): RestoreApply | null {
  if (since.unknown || restoreApplyCopy(records, suggestionId) === null) return null;
  const suggestion = keptSuggestion(records[suggestionId] as SbdRecord);
  const row = scopeRowFor(suggestion);
  if (row?.department === undefined) return null;
  const target = records[suggestion.targetId ?? ''];
  // A stretch is never listed in the Trash (D.3c review, M2): its removal is undone in History, so it has no restore here.
  if (!target || target.trashedAt === null || target.type === 'availability') return null;
  const restore = restoreChanges(records, projectId, target.id, slate);
  if (restore.length === 0 || restore.some((change) => change.kind !== 'restore')) return null;
  const ids = restore.flatMap((change) => (change.kind === 'restore' ? [change.id] : []));
  if (!ids.includes(target.id)) return null;
  const after = restored(records, ids);
  const held = (id: string): boolean => {
    const back = after[id];
    if (!back) return false;
    // As the bring-in holds a department's record (copyBringIn.ts, departmentOf): made or moved since the copy was made,
    // never; in the Trash and untouched since, in it when the copy was made, so never held either.
    if (since.made.has(id) || since.moved.has(id) || !since.touched.has(id)) return false;
    if (back.type === 'plan_item') {
      // A mark whose camera changed since may have changed layer with it.
      const camera = back.props.camera_id;
      if (typeof camera === 'string' && since.cameras.has(camera)) return false;
      // Its setup, or any plan of its setup, in or out of the Trash at some step since: which plan its view reads may differ.
      const setupId = back.parentId === null ? null : (after[back.parentId]?.parentId ?? null);
      const ofSetup = (holder: string) => {
        const plan = after[holder];
        return holder === back.parentId || (setupId !== null && (holder === setupId || (plan?.type === 'plan' && plan.parentId === setupId)));
      };
      if ([...since.holders].some(ofSetup)) return false;
    }
    const entry = scopeType(row, back.type);
    // Only a type the row says which are its own (gear, a department's record, a plan item): never a shared record.
    return entry?.owns !== undefined && rowOwns(row, entry, after, back);
  };
  if (!ids.every(held)) return null;
  const review = reviewSuggestion(after, projectId, suggestionId, slate);
  if (!review?.canApply) return null;
  return { restore, review, trashedAt: target.trashedAt };
}

// The offer the tile shows, kept per records object, History read and slate numbers (as review.ts keeps a group's
// reviews), so the tile works it out once per edit for the one suggestion it shows, never on every render.
const offered = recordsCache<Map<string, { since: HeldSince; slate: SlateNumbers; offer: RestoreApply | null }>>();

/** restoreApplyReview, kept per records object, project, suggestion, History read and slate numbers. */
export function restoreApplyOffer(records: Records, projectId: string, suggestionId: string, since: HeldSince, slate: SlateNumbers): RestoreApply | null {
  let byId = offered.get(records);
  if (!byId) {
    byId = new Map();
    offered.set(records, byId);
  }
  const key = `${projectId}/${suggestionId}`;
  const known = byId.get(key);
  if (known && known.slate === slate && known.since === since) return known.offer;
  const offer = restoreApplyReview(records, projectId, suggestionId, since, slate);
  byId.set(key, { since, slate, offer });
  return offer;
}

/** The ids a restore brings back, in its order. */
export const restoredIds = (restore: readonly Change[]): string[] => restore.flatMap((change) => (change.kind === 'restore' ? [change.id] : []));

/**
 * Restore and apply's one op group: the Trash's restore, then Apply's own change list worked out on the records as the
 * restore leaves them (the change and the suggestion's decision). Null when it isn't offered, or (`shown`) when what it
 * would bring back, or when the target went to the Trash, isn't what the person was shown.
 */
export function restoreApplyChanges(
  records: Records,
  projectId: string,
  suggestionId: string,
  decision: SuggestionDecision,
  since: HeldSince,
  shown?: { ids: readonly string[]; trashedAt: string },
): Change[] | null {
  const offer = restoreApplyReview(records, projectId, suggestionId, since, decision.slate);
  if (offer === null) return null;
  const ids = restoredIds(offer.restore);
  if (shown && (shown.trashedAt !== offer.trashedAt || shown.ids.length !== ids.length || shown.ids.some((id, i) => ids[i] !== id))) return null;
  const { changes } = applySuggestionChanges(restored(records, ids), projectId, suggestionId, decision);
  return changes === null ? null : [...offer.restore, ...changes];
}
