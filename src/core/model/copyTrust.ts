// A trusted copy (D.5b; docs/SBD_FORMAT.md, "A trusted copy"): a person, in the complete project, trusts one department's
// copy, so its changes that pass the strict rule are applied as they come in. Pure: the op log (src/core/ops/ops.ts)
// writes a trust step and the copy's entry together, and src/core/storage/copyTrust.ts reads what this decides from.
//
// A trust step's one op names no record: its `record_id` is the copy's id behind TRUST_PREFIX, an id no record can have,
// and its before and after are null, the shape Empty Trash leaves on a purged record's ops, which every reader skips. So
// an older version reads it as a step whose undo and redo change nothing.

/** The prefix of a trust op's `record_id`. */
export const TRUST_PREFIX = 'copy-trust:';

/** The two op kinds a trust step writes. */
export const COPY_TRUSTED = 'copy_trusted';
export const COPY_UNTRUSTED = 'copy_untrusted';

/** A trust op's `record_id` for a copy. */
export const trustRecordId = (copyId: string): string => `${TRUST_PREFIX}${copyId}`;

/** Whether an op's `record_id` is a trust op's. */
export const isTrustRecordId = (recordId: string): boolean => recordId.startsWith(TRUST_PREFIX);

/** The SQL that holds a read of the log to trust ops' kinds, beside their id range: `o.kind IN (…)`. */
export const TRUST_KINDS_SQL = `('${COPY_TRUSTED}', '${COPY_UNTRUSTED}')`;

/**
 * Whether an op is a trust step's (D.5b review): its kind one of the two AND its id behind the prefix. A record a
 * hand-edited file gives a `copy-trust:` id is an ordinary record, written and read as any other.
 */
export const isTrustOp = (op: { recordId: string; kind?: string }): boolean => isTrustRecordId(op.recordId) && (op.kind === COPY_TRUSTED || op.kind === COPY_UNTRUSTED);

/** The copy a trust op's `record_id` names, or null for any other id. */
export const trustCopyId = (recordId: string): string | null => (isTrustRecordId(recordId) ? recordId.slice(TRUST_PREFIX.length) : null);

/**
 * The state a trust op leaves its copy in: its kind's, reversed when its group is an undo (an undo's ops keep the kind
 * they reverse). Every other group (an edit, a redo, a restore, a bring_back) leaves its kind's; a kind that is neither
 * leaves it untrusted.
 */
export function trustLeft(kind: string, groupKind: string): boolean {
  if (kind !== COPY_TRUSTED && kind !== COPY_UNTRUSTED) return false;
  return (kind === COPY_TRUSTED) !== (groupKind === 'undo');
}

/** What the reader reads a copy's trust from. */
export interface TrustFacts {
  /** The copy's entry in the project's `copies` row, as stored; undefined when the row doesn't list it or can't be read. */
  entry: Readonly<Record<string, unknown>> | undefined;
  /** The copy's newest trust op in the log (ops_by_record) and its group's kind; null when it has none. */
  newest: { kind: string; groupKind: string } | null;
  /** The file is a twin of the project (a backup, a named version's or a backup's copy, an imported Full archive). */
  twin: boolean;
  /** The file has a `copy` entry: it is a department's copy, never the complete project. */
  isCopy: boolean;
}

/**
 * Whether a copy reads as trusted: only when all hold. Its entry says `"trusted": true`; its newest trust op left it
 * trusted; its entry is listed, made and not revoked; and the file is neither a twin of the project nor a copy. Anything
 * else reads as not trusted, so a step an older version undid without touching the row fails closed.
 */
export function readsTrusted({ entry, newest, twin, isCopy }: TrustFacts): boolean {
  if (entry === undefined || twin || isCopy) return false;
  if (entry.trusted !== true || entry.made !== true) return false;
  if (entry.revoked_at !== null && entry.revoked_at !== undefined) return false;
  return newest !== null && trustLeft(newest.kind, newest.groupKind);
}
