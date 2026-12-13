import { COPIES_META_KEY, MAX_COPIES_LENGTH } from '../model/copyKeys';
import { TRUST_KINDS_SQL, trustRecordId } from '../model/copyTrust';
import type { Statement } from './driver';

// The SQL that reads and writes the project's `copies` meta row in place (D.4, D.6a, D.5b), shared by the copy's writer
// (departmentCopy.ts) and the op log (src/core/ops/ops.ts, which writes a trust step's entry in its own transaction). It
// imports nothing that imports the op log, so both can use it.

/** The row's bound, as SQL text. */
export const MAX = String(MAX_COPIES_LENGTH);

/**
 * Room kept in the `copies` row for each entry not yet revoked (D.6a review, M1 and L12): its `revoked_at`, so a revoke
 * always fits. Listing a copy, reserving an update and trusting a copy (D.5b) need the row, with them, to keep this room
 * per such entry; a revoke is checked against the bound alone, and only a row filled by hand can refuse it.
 */
export const REVOKE_ROOM = 32;

/** How many entries in the row (inside readable() only) aren't revoked yet: each keeps REVOKE_ROOM. */
export const UNREVOKED = `(SELECT count(*) FROM json_each(meta.value, '$.copies') AS c WHERE coalesce(json_type(c.value, '$.revoked_at'), 'null') = 'null')`;

/**
 * Whether the `copies` row (`meta.value`) is one readCopies takes as a list, and then `then`: so a row this version can't
 * read is never written over. Text within the bound, JSON, an object whose `format` is the number 1, and whose `copies`
 * is a list of objects. Nested CASEs, so no JSON function ever runs on text that isn't JSON (it would throw, failing the
 * write) whatever order SQLite takes the terms of a WHERE in. Every column is named by its table, as json_each has
 * columns of its own (`value`, `type`).
 */
export const readable = (then = '1'): string => `(CASE WHEN typeof(meta.value) = 'text' AND length(meta.value) <= ${MAX} AND json_valid(meta.value) THEN
  (CASE WHEN json_type(meta.value) = 'object' AND json_type(meta.value, '$.format') IN ('integer', 'real') AND json_extract(meta.value, '$.format') = 1
    AND json_type(meta.value, '$.copies') = 'array' AND NOT EXISTS (SELECT 1 FROM json_each(meta.value, '$.copies') AS e WHERE e.type <> 'object')
  THEN (${then}) ELSE 0 END) ELSE 0 END) = 1`;

/** Where the row's entry for a copy is (`$.copies[3]`), by its id; null where it lists none. Only inside readable(). */
export const ENTRY_PATH = `(SELECT e.fullkey FROM json_each(meta.value, '$.copies') AS e WHERE json_extract(e.value, '$.copy_id') = ? LIMIT 1)`;

/** Inside readable(), with the copy's id bound three times: its entry is listed, made and not revoked. */
const LIVE_ENTRY = `${ENTRY_PATH} IS NOT NULL AND json_type(meta.value, ${ENTRY_PATH} || '.made') = 'true'
  AND coalesce(json_type(meta.value, ${ENTRY_PATH} || '.revoked_at'), 'null') = 'null'`;

/**
 * The statement a trust op writes with it (D.5b): `"trusted": true` set on the copy's entry, or the field taken off, in
 * the op's own transaction. Only on an entry listed, made and not revoked, in a row this version can read; a trust set
 * only while the row keeps every unrevoked entry's room (REVOKE_ROOM), so a revoke always fits after it. Anything else is
 * left as it is: the op still counts as done, and the reader (copyTrust.ts) reads that copy as not trusted.
 */
export function trustMetaStatement(copyId: string, trusted: boolean, at: string): Statement {
  if (trusted) {
    const value = `json_set(meta.value, ${ENTRY_PATH} || '.trusted', json('true'))`;
    return {
      sql: `UPDATE meta SET value = ${value}, updated_at = ?
        WHERE key = ? AND ${readable(`${LIVE_ENTRY} AND length(${value}) + ${String(REVOKE_ROOM)} * ${UNREVOKED} <= ${MAX}`)}`,
      params: [copyId, at, COPIES_META_KEY, copyId, copyId, copyId, copyId],
    };
  }
  return {
    sql: `UPDATE meta SET value = json_remove(meta.value, ${ENTRY_PATH} || '.trusted'), updated_at = ?
      WHERE key = ? AND ${readable(LIVE_ENTRY)}`,
    params: [copyId, at, COPIES_META_KEY, copyId, copyId, copyId],
  };
}

/**
 * A statement that fails its transaction unless the statement just before it changed exactly one row (SQLite's
 * changes(), the same on every driver), as an update's reservation does: a trust step's first write is refused whole when
 * the entry isn't there as the window saw it, so History never records a step that took nothing. Its failure is the copy
 * guard's (`meta.key`), which the store reads as a refusal.
 */
export const changedOneRow = (): Statement => ({
  sql: "INSERT INTO meta (id, key, value, created_at, updated_at) SELECT ?, NULL, '', '', '' WHERE changes() <> 1",
  params: [crypto.randomUUID()],
});

/**
 * A statement that fails its transaction unless the copy still reads as trusted as a bring-in's build saw it (D.5b): its
 * entry listed, made, not revoked and saying `"trusted": true`, and its newest trust op the one the build read. It inserts
 * nothing when so; else a row with a null `value`, which the table refuses (NOT NULL), so the whole transaction rolls back
 * and the file is brought in again untrusted (isCopyTrustGuardFailure).
 */
export function copyStillTrusted(copyId: string, opId: string): Statement {
  const holds = `EXISTS (SELECT 1 FROM meta WHERE key = ? AND ${readable(`${LIVE_ENTRY} AND json_type(meta.value, ${ENTRY_PATH} || '.trusted') = 'true'`)})`;
  const newest = `(SELECT o.id FROM ops o WHERE o.record_id = ? AND o.kind IN ${TRUST_KINDS_SQL} ORDER BY o.seq DESC LIMIT 1)`;
  return {
    sql: `INSERT INTO meta (id, key, value, created_at, updated_at) SELECT ?, ?, NULL, '', '' WHERE NOT (${holds} AND ${newest} IS ?)`,
    params: [crypto.randomUUID(), `trust-guard-${crypto.randomUUID()}`, COPIES_META_KEY, copyId, copyId, copyId, copyId, trustRecordId(copyId), opId],
  };
}

/** Whether a write's failure is copyStillTrusted refusing it: the one statement that writes a null `value` into `meta`. */
export const isCopyTrustGuardFailure = (message: string): boolean => message.includes('NOT NULL constraint failed: meta.value');
