import { DEPARTMENT_LABELS } from '../../core/model/department';
import { TRUST_KINDS_SQL, trustLeft, trustRecordId } from '../../core/model/copyTrust';
import { COPY_SOURCE } from '../../core/model/suggestion';
import { list, t } from '../../core/i18n';
import type { OpGroup, Touched } from '../../core/ops/ops';
import { listedCopies } from '../../core/storage/departmentCopy';
import type { ProjectFile } from '../../core/storage/driver';

// A redo or bring back that applies a trusted copy's bring-in again (D.5b, Kevin Dec 13): what it applied, and whether
// the copy was revoked or no longer trusted, for History's lines (steps.ts) and the notice. Kept apart from History's
// wording (summary.ts), so the project store reads the notice without loading it.

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The project's list of its copies as read, or a list that can't be read. */
export type Listed = Awaited<ReturnType<typeof listedCopies>>;

/** At most this many copies are named in one step's words or one notice. */
export const MAX_NAMED = 3;

/**
 * The copy a suggestion's first write made it applied in (D.5b): only a trusted copy's bring-in creates a copy's
 * suggestion already applied (`status` approved); one applied by hand was made pending. Null for anything else, or a
 * value out of shape: the file is untrusted input.
 */
function createdApplied(kind: unknown, after: unknown): string | null {
  if (kind !== 'create' || typeof after !== 'string') return null;
  let made: unknown;
  try {
    made = JSON.parse(after) as unknown;
  } catch {
    return null;
  }
  if (!isObject(made) || made.type !== 'suggestion' || !isObject(made.props)) return null;
  const { source, status, copy_id: copyId } = made.props;
  return source === COPY_SOURCE && status === 'approved' && typeof copyId === 'string' && copyId !== '' && copyId.length <= 100 ? copyId : null;
}

/** Whether a record a step left is one of a copy's suggestions, applied. */
const isAppliedCopySuggestion = (after: unknown): boolean => {
  if (typeof after !== 'string') return false;
  try {
    const left = JSON.parse(after) as unknown;
    return isObject(left) && left.type === 'suggestion' && isObject(left.props) && left.props.source === COPY_SOURCE && left.props.status === 'approved';
  } catch {
    return false;
  }
};

/**
 * Whether an op makes a copy's suggestion applied: what it left is applied (isAppliedCopySuggestion) and what it found
 * was not, or nothing. One that only sets or takes off a withdrawn mark on a suggestion already applied applies nothing.
 */
const makesApplied = (before: unknown, after: unknown): boolean => isAppliedCopySuggestion(after) && !isAppliedCopySuggestion(before);

/**
 * By step, the copies whose trusted bring-in these steps applied again, in the order first met: each suggestion a step
 * made applied (makesApplied) whose first write made it applied (createdApplied). Read from the ops themselves, never the
 * records as they are now: an undo or a restore since may have deleted the row. One read for them all, of their
 * suggestions' writes only (an `after` that isn't JSON is passed over, never parsed by SQLite), each beside its record's
 * first write (ops_by_record).
 */
export async function appliedByCopy(file: ProjectFile, groupIds: readonly string[]): Promise<Map<string, string[]>> {
  const rows = await file.query(
    `SELECT o.group_id AS group_id, o.before AS before, o.after AS after, f.kind AS first_kind, f.after AS first_after FROM ops o
      JOIN ops f ON f.record_id = o.record_id AND f.seq = (SELECT min(x.seq) FROM ops x WHERE x.record_id = o.record_id)
      WHERE o.group_id IN (SELECT value FROM json_each(?))
        AND (CASE WHEN json_valid(o.after) THEN json_extract(o.after, '$.type') END) = 'suggestion' ORDER BY o.seq`,
    [JSON.stringify(groupIds)],
  );
  const by = new Map<string, string[]>();
  for (const row of rows) {
    if (!makesApplied(row.before, row.after)) continue;
    const copyId = createdApplied(row.first_kind, row.first_after);
    if (copyId === null) continue;
    const id = String(row.group_id);
    const copies = by.get(id) ?? [];
    if (!copies.includes(copyId)) copies.push(copyId);
    by.set(id, copies);
  }
  return by;
}

/** Why a redo of a trusted copy's bring-in reads differently (D.5b): its copy revoked, or no longer trusted. */
export type TrustEnded = 'revoked' | 'untrusted';

/** A copy as its words read it: never its key. */
export interface CopyState {
  /** Its departments, as History names it; '' for none this version knows. */
  name: string;
  /** Null: not revoked. `at` null: revoked at a time that can't be read. */
  revoked: { at: string | null } | null;
  /** Its trust ops, oldest first, each with its group's place in the log and kind. */
  trust: { groupSeq: number; kind: string; groupKind: string }[];
}

/**
 * These copies as the project lists them (`rows`, read by the caller), with their trust ops: one read of the log by the
 * trust ops' own ids. A copy the list doesn't hold, or a list that can't be read, is left out: its words say nothing, never a guess.
 */
export async function copyStates(file: ProjectFile, copyIds: readonly string[], rows: Listed): Promise<Map<string, CopyState>> {
  const states = new Map<string, CopyState>();
  if (rows === 'unreadable') return states;
  const wanted = rows.filter((row) => copyIds.includes(row.copyId));
  if (wanted.length === 0) return states;
  for (const row of wanted) {
    states.set(row.copyId, {
      name: list(row.departments.map((d) => DEPARTMENT_LABELS[d])),
      revoked: row.revoked ? { at: row.revokedAt } : null,
      trust: [],
    });
  }
  const ops = await file.query(
    `SELECT o.record_id AS record_id, o.kind AS kind, g.seq AS group_seq, g.kind AS group_kind FROM ops o JOIN op_groups g ON g.id = o.group_id
      WHERE o.record_id IN (SELECT value FROM json_each(?)) AND o.kind IN ${TRUST_KINDS_SQL} ORDER BY o.seq`,
    [JSON.stringify(wanted.map((row) => trustRecordId(row.copyId)))],
  );
  for (const op of ops) {
    const state = states.get(String(op.record_id).slice(trustRecordId('').length));
    const groupSeq = Number(op.group_seq);
    if (state !== undefined && Number.isFinite(groupSeq)) state.trust.push({ groupSeq, kind: String(op.kind), groupKind: String(op.group_kind) });
  }
  return states;
}

/**
 * Whether a copy was revoked or no longer trusted at the time of `step`, or now (null). Revoked: its `revoked_at` at or
 * before the step's time; a time that can't be read is passed over. Trusted: by its newest trust op before the step's group
 * (trustLeft's rule). Revoked wins when both hold.
 */
export function trustEnded(state: CopyState | undefined, step: Pick<OpGroup, 'seq' | 'timestamp'> | null): TrustEnded | null {
  if (state === undefined) return null;
  if (state.revoked !== null) {
    if (step === null) return 'revoked';
    // A time that can't be read can't be set against the step's: the trust ops still say what they can.
    const at = state.revoked.at === null ? Number.NaN : Date.parse(state.revoked.at);
    const time = Date.parse(step.timestamp);
    if (!Number.isNaN(at) && !Number.isNaN(time) && at <= time) return 'revoked';
  }
  const newest = (step === null ? state.trust : state.trust.filter((op) => op.groupSeq < step.seq)).at(-1);
  return newest !== undefined && trustLeft(newest.kind, newest.groupKind) ? null : 'untrusted';
}

/**
 * The last sentences of what a redo or a bring back says (D.5b), when the step just made applied a trusted copy's bring-in
 * again whose copy is revoked or no longer trusted now: "The Camera copy is revoked." One per copy, at most three; null
 * for every other step. Read only when `touched`, what the step wrote, holds a copy's suggestion left applied; then from
 * the step's own op for each (each record's newest, as the step was just written): one it made applied (makesApplied)
 * whose first write made it applied, in one read beside those records' first writes. One applied by hand stays out, and
 * so does one the step only marked withdrawn or unmarked.
 */
export async function trustEndedNotice(file: ProjectFile, touched: Touched | null): Promise<string | null> {
  if (touched === null) return null;
  const ids = [...touched].filter(([, r]) => r?.type === 'suggestion' && r.props.source === COPY_SOURCE && r.props.status === 'approved').map(([id]) => id);
  if (ids.length === 0) return null;
  const written = await file.query(
    `SELECT o.before AS before, o.after AS after, f.kind AS first_kind, f.after AS first_after FROM ops o
      JOIN ops f ON f.record_id = o.record_id AND f.seq = (SELECT min(x.seq) FROM ops x WHERE x.record_id = o.record_id)
      WHERE o.record_id IN (SELECT value FROM json_each(?)) AND o.seq = (SELECT max(y.seq) FROM ops y WHERE y.record_id = o.record_id)
      ORDER BY f.seq`,
    [JSON.stringify(ids)],
  );
  const made = written.filter((row) => makesApplied(row.before, row.after));
  const copyIds = [...new Set(made.flatMap((row) => createdApplied(row.first_kind, row.first_after) ?? []))].slice(0, MAX_NAMED);
  if (copyIds.length === 0) return null;
  const rows = await listedCopies(file).catch((): 'unreadable' => 'unreadable');
  const states = await copyStates(file, copyIds, rows);
  const said = copyIds.flatMap((copyId) => {
    const state = states.get(copyId);
    const ended = trustEnded(state, null);
    if (state === undefined || ended === null) return [];
    if (state.name === '') return [t(ended === 'revoked' ? 'history.copyRevokedNoticeAny' : 'history.copyUntrustedNoticeAny')];
    return [t(ended === 'revoked' ? 'history.copyRevokedNotice' : 'history.copyUntrustedNotice', { copy: state.name })];
  });
  return said.length === 0 ? null : [...new Set(said)].join(' ');
}
