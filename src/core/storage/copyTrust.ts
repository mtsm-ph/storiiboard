import { readsTrusted, TRUST_KINDS_SQL, trustRecordId } from '../model/copyTrust';
import { namesThisFile } from '../model/copyFileId';
import { copiesOf, readCopyMeta } from './departmentCopy';
import type { ProjectFile } from './driver';
import { copiesNameAnotherFile, fileSelf } from './fileIdentity';

// Reading a copy's trust in an open file (D.5b), by the one rule (readsTrusted in src/core/model/copyTrust.ts): the
// project's own entry, the copy's newest trust op in the log, and whether this file is a twin of the project or a copy.
// A twin, for a copy, is a file its entry doesn't name (D.6b's additions: the entry's `file_id`, or for an entry from
// before them, this computer's memory of twins).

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

/**
 * Whether this file can trust a copy at all: the complete project, never a department's copy, nor a twin of the project
 * (a file any entry of whose list names another file: it asks the one question first, D.6b's additions).
 */
export async function canTrustHere(file: ProjectFile): Promise<boolean> {
  return !(await copiesNameAnotherFile(file)) && (await readCopyMeta(file)) === null;
}

/** Whether a copy reads as trusted in this file, and its newest trust op. Never throws on a row it can't read. */
export async function copyTrustOf(file: ProjectFile, copyId: string): Promise<TrustRead> {
  const read = await copiesOf(file);
  const entry = read.kind === 'list' ? read.copies.find((listed) => listed.copy_id === copyId) : undefined;
  const newest = await newestTrustOp(file, copyId);
  const self = await fileSelf(file);
  const twin = entry === undefined || !namesThisFile(entry, self.fileId, self.rememberedTwin);
  const isCopy = (await readCopyMeta(file)) !== null;
  return { trusted: readsTrusted({ entry, newest, twin, isCopy }), opId: newest?.id ?? null };
}

/** Every listed copy that reads as trusted in this file, by id: what the Department copy… window marks "Trusted". */
export async function trustedCopies(file: ProjectFile): Promise<Set<string>> {
  const read = await copiesOf(file);
  if (read.kind !== 'list' || !(await canTrustHere(file))) return new Set();
  const trusted = new Set<string>();
  const self = await fileSelf(file);
  for (const entry of read.copies) {
    const copyId = entry.copy_id;
    if (typeof copyId !== 'string' || entry.trusted !== true) continue;
    const twin = !namesThisFile(entry, self.fileId, self.rememberedTwin);
    if (readsTrusted({ entry, newest: await newestTrustOp(file, copyId), twin, isCopy: false })) trusted.add(copyId);
  }
  return trusted;
}
