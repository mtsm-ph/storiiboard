import { readsTrusted, TRUST_KINDS_SQL, trustRecordId } from '../model/copyTrust';
import { copiesOf, readCopyMeta, twinRefusal } from './departmentCopy';
import type { ProjectFile } from './driver';

// Reading a copy's trust in an open file (D.5b), by the one rule (readsTrusted in src/core/model/copyTrust.ts): the
// project's own entry, the copy's newest trust op in the log, and whether this file is a twin of the project or a copy.

/** A copy's trust as read: whether it reads as trusted, and its newest trust op's id (a bring-in's guard holds to it). */
export interface TrustRead {
  trusted: boolean;
  opId: string | null;
}

/** The copy's newest trust op (ops_by_record) and its group's kind, or null. */
async function newestTrustOp(file: ProjectFile, copyId: string): Promise<{ id: string; kind: string; groupKind: string } | null> {
  const [row] = await file.query(
    `SELECT o.id AS id, o.kind AS kind, g.kind AS group_kind FROM ops o JOIN op_groups g ON g.id = o.group_id WHERE o.record_id = ? AND o.kind IN ${TRUST_KINDS_SQL} ORDER BY o.seq DESC LIMIT 1`,
    [trustRecordId(copyId)],
  );
  return row === undefined ? null : { id: String(row.id), kind: String(row.kind), groupKind: String(row.group_kind) };
}

/** Whether this file can trust a copy at all: the complete project, never a twin of it or a department's copy. */
export async function canTrustHere(file: ProjectFile): Promise<boolean> {
  return twinRefusal(file.path) === null && (await readCopyMeta(file)) === null;
}

/** Whether a copy reads as trusted in this file, and its newest trust op. Never throws on a row it can't read. */
export async function copyTrustOf(file: ProjectFile, copyId: string): Promise<TrustRead> {
  const read = await copiesOf(file);
  const entry = read.kind === 'list' ? read.copies.find((listed) => listed.copy_id === copyId) : undefined;
  const newest = await newestTrustOp(file, copyId);
  const twin = twinRefusal(file.path) !== null;
  const isCopy = (await readCopyMeta(file)) !== null;
  return { trusted: readsTrusted({ entry, newest, twin, isCopy }), opId: newest?.id ?? null };
}

/** Every listed copy that reads as trusted in this file, by id: what the Department copy… window marks "Trusted". */
export async function trustedCopies(file: ProjectFile): Promise<Set<string>> {
  const read = await copiesOf(file);
  if (read.kind !== 'list' || !(await canTrustHere(file))) return new Set();
  const trusted = new Set<string>();
  for (const entry of read.copies) {
    const copyId = entry.copy_id;
    if (typeof copyId !== 'string' || entry.trusted !== true) continue;
    if (readsTrusted({ entry, newest: await newestTrustOp(file, copyId), twin: false, isCopy: false })) trusted.add(copyId);
  }
  return trusted;
}
