import { keepCopyBesidePaths } from '../model/besideFile';
import { groupsInEffectAt, sentName, undoneNames, type CopyChange } from '../model/copyChanges';
import { copyEntry, MAX_COPY_ENTRY_LENGTH, type CopyEntry } from '../model/copyEntry';
import { COPY_KEY_META_KEY, isCopyKey } from '../model/copyKeys';
import type { SbdRecord } from '../model/record';
import { planTake, same, type Touch, type TouchedGroup } from '../model/takeUpdate';
import { MAX_UPDATE_MARKS, type UpdateMark } from '../model/updateMarks';
import { isTrustOp } from '../model/copyTrust';
import { firstOps, loadRecords, opsOfGroups, recordWrite, takeUpdateStatements } from '../ops/ops';
import type { ProjectFile, Statement } from './driver';
import { setMeta } from './migrate';
import { layPending, pendingRowOf, pendingStatement, readPendingGroups, waitingGroupIds, type PendingRead } from './pendingGroups';
import { missingFileRows } from './projectJson';
import { fittingChanges, readCopyChanges } from './sendChanges';
import { liveMarks, logGroups, markPart, marksStatement, partOn, storedCopyEntry, storedMarks, updateFieldsOf } from './updateState';

// Take update… in a department's copy (D.6b; docs/SBD_FORMAT.md, "Taking an update: the copy's side"). The open copy takes
// an update file its project wrote (D.6a): checked first, refused whole with its own words and nothing written, unless it is
// an update of this very copy (its project, its copy id, its key, compared in constant time) and newer than the one the
// copy is on. Then, in one transaction (so a failure writes nothing): the records rewritten to the update's outside the log
// (its stored files brought in as Import project data brings them, each checked against its name), the `update_taken`
// group (no ops, off both stacks), the copy's unsent work replayed on top as groups linked to their originals
// (src/core/model/takeUpdate.ts works them out), the marks and the changes to look at in `update_marks`, and the copy's
// entry's `on_update` and `sent_through`. The update file is only read.

/** Why an update can't be taken, each said in its own words (src/features/department/takeUpdate.ts). */
export type TakeRefusal =
  /** The open project isn't a department's copy. */
  | 'not_copy'
  /** The copy holds no key (made before D.4): it can't tell its own updates. */
  | 'no_key'
  /** The file isn't an update: no `copy` entry this version reads, or no `update` in it. */
  | 'not_update'
  /** An update of another project. */
  | 'other_project'
  /** An update of another copy of this project. */
  | 'other_copy'
  /** Its key isn't this copy's. */
  | 'wrong_key'
  /** The same update this copy is on, or an older one. */
  | 'already'
  /** Made by another version of Storiiboard (another schema). */
  | 'other_version'
  /** More marks and changes to look at than the copy keeps. */
  | 'too_many';

/** What taking an update did, for the window's words. */
export interface TakeDone {
  update: number;
  /** Changes replayed, each a step of its own. */
  replayed: number;
  /** Changes listed to look at, written nowhere. */
  needLook: number;
  /** Fields the director also changed, written with the copy's value and marked. */
  directorChanged: number;
  /** Whether the project had taken in any of the copy's changes (`sent_through` names one the copy holds). */
  taken: boolean;
  /**
   * The changes the project took in but hasn't decided (D.6b's additions), when the update carries them (absent for one
   * written before the additions): how many are kept as waiting, how many couldn't come, and how many listed before are
   * no longer waiting with this update.
   */
  waiting?: TakenWaiting;
  /**
   * Version 3: folder moves waiting in the project that didn't come, in groups that came by their other ops; found from
   * the copy's own log, never the row (absent for none).
   */
  foldersMoved?: number;
}

/** The waiting changes a take found (D.6b's additions), counted apart as the words say them. */
export interface TakenWaiting {
  /** Kept here as the copy made them: laid on its records. */
  laid: number;
  /** Waiting in the project, not shown here: listed only. */
  listed: number;
  couldNotCome: number;
  noLonger: number;
}

export type TakeResult = { ok: true; done: TakeDone } | { ok: false; refusal: TakeRefusal };

/** Two keys compared in constant time: every character is read, whatever the first difference. */
function sameKey(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

async function metaValue(file: ProjectFile, key: string): Promise<string | null> {
  const [row] = await file.query(`SELECT CASE WHEN typeof(value) = 'text' THEN substr(value, 1, ${String(MAX_COPY_ENTRY_LENGTH + 1)}) END AS value FROM meta WHERE key = ?`, [key]);
  return row && typeof row.value === 'string' ? row.value : null;
}

/** What an update file is, checked against the open copy: its number and `taken_through`, or why it is refused. */
export async function checkUpdate(
  copy: ProjectFile,
  update: ProjectFile,
): Promise<{ ok: true; entry: CopyEntry; number: number; takenThrough: string | null } | { ok: false; refusal: TakeRefusal }> {
  const refuse = (refusal: TakeRefusal) => ({ ok: false as const, refusal });
  const mineRaw = await storedCopyEntry(copy);
  const mine = copyEntry(mineRaw);
  if (mine === null || mine.kind !== 'partial') return refuse('not_copy');
  const myKey = await metaValue(copy, COPY_KEY_META_KEY);
  if (myKey === null || !isCopyKey(myKey)) return refuse('no_key');
  const theirsRaw = await storedCopyEntry(update);
  const theirs = copyEntry(theirsRaw);
  const fields = updateFieldsOf(theirsRaw);
  if (theirs === null || theirs.kind !== 'partial' || fields.update === null) return refuse('not_update');
  if (theirs.project_id !== mine.project_id) return refuse('other_project');
  if (theirs.copy_id !== mine.copy_id) return refuse('other_copy');
  const theirKey = await metaValue(update, COPY_KEY_META_KEY);
  if (theirKey === null || !sameKey(theirKey, myKey)) return refuse('wrong_key');
  if (fields.update <= updateFieldsOf(mineRaw).onUpdate) return refuse('already');
  const version = async (file: ProjectFile) => (await file.query("SELECT value FROM meta WHERE key = 'schema_version'"))[0]?.value;
  if (String(await version(copy)) !== String(await version(update))) return refuse('other_version');
  return { ok: true, entry: mine, number: fields.update, takenThrough: fields.takenThrough };
}

/** What a take says of the waiting changes: kept, couldn't come, and listed before but no longer waiting. */
function waitingDone(before: readonly string[], now: PendingRead, laidGroups: ReadonlySet<string>): TakenWaiting {
  const listed = new Set([...now.groups.map((g) => g.group), ...now.leftOut]);
  // A change laid on the records is kept as made; any other waiting change is only listed, waiting in the project.
  const laid = now.groups.filter((g) => laidGroups.has(g.group) && g.ops.length > 0).length;
  return {
    laid,
    listed: now.groups.length - laid,
    couldNotCome: now.leftOut.length + now.unreadable,
    noLonger: before.filter((group) => !listed.has(group)).length,
  };
}

/** A change's folder moves (`reorder` ops) whose folder the update doesn't hold where the move puts it. */
function waitingMoves(change: CopyChange | undefined, update: Readonly<Record<string, SbdRecord>>): CopyChange['ops'] {
  return (change?.ops ?? []).filter((op) => {
    if (op.kind !== 'reorder') return false;
    const id = op.target.id;
    const record = typeof id === 'string' && Object.hasOwn(update, id) ? update[id] : undefined;
    return record === undefined || record.parentId !== op.data?.parent_id;
  });
}

/**
 * What D.4c sends now, by change name, with a group's folder moves counted as sent only when the update shows the project
 * knows that group (docs/SBD_FORMAT.md, the copy-update section): waiting there (`pending_groups`' groups or `left_out`),
 * or its moves already applied (the update holds each folder where its move puts it). A group the project took in from a
 * file written before version 3 (by an older version of the copy) never carried its move, which is then replayed here,
 * never dropped unseen.
 */
function knownMoves(changes: readonly CopyChange[], pending: PendingRead, update: Readonly<Record<string, SbdRecord>>): Map<string, CopyChange> {
  const known = new Set([...pending.groups.map((g) => g.group), ...pending.leftOut]);
  return new Map(
    changes.map((change) => {
      if (known.has(change.group) || waitingMoves(change, update).length === 0) return [change.group, change];
      return [change.group, { ...change, ops: change.ops.filter((op) => op.kind !== 'reorder') }];
    }),
  );
}

/** Each group's writes, record by record: its first write's before and its last write's after. */
function touchesOf(ops: readonly { groupId: string; recordId: string; kind: string; before: SbdRecord | null; after: SbdRecord | null }[]): Map<string, Map<string, Touch>> {
  const byGroup = new Map<string, Map<string, Touch>>();
  for (const op of ops) {
    // A trust op (D.5b) names no record, and a copy never trusts: one found in a log is no one's write.
    if (isTrustOp(op)) continue;
    const touches = byGroup.get(op.groupId) ?? new Map<string, Touch>();
    const was = touches.get(op.recordId);
    touches.set(op.recordId, { before: was ? was.before : op.before, after: op.after });
    byGroup.set(op.groupId, touches);
  }
  return byGroup;
}

export interface TakeOptions {
  /** Who the steps are by, as every edit names its author. */
  author: string;
  now?: () => Date;
}

/**
 * Takes an update into the open copy (D.6b): `update` is the update's file, opened and only read. Resolves to what it did,
 * or why it was refused (nothing written then). One transaction writes everything, so a failure writes nothing either.
 */
export async function takeUpdate(copy: ProjectFile, update: ProjectFile, options: TakeOptions): Promise<TakeResult> {
  const checked = await checkUpdate(copy, update);
  if (!checked.ok) return checked;
  const now = (options.now ?? (() => new Date()))();
  const copyRecords = Object.fromEntries((await loadRecords(copy)).map((r) => [r.id, r]));
  const asWritten = Object.fromEntries((await loadRecords(update)).map((r) => [r.id, r]));
  // The changes waiting in the project (D.6b's additions), read as untrusted and held to this copy's own rows; only plain
  // field updates that still match are laid on the update's records, before the replay, outside the log.
  // A waiting change the copy's own log holds as undone is never laid, only listed (M1).
  const groups = await logGroups(copy);
  const pending = readPendingGroups(await pendingRowOf(update), checked.entry.departments, asWritten);
  const lay = layPending(asWritten, pending, new Set(undoneNames(groups)));
  // An update carries a beside file's record and never the file (D.7 part 3b): the copy keeps its own path to it while
  // the record still names the same file (its name and size unchanged).
  const updateRecords = keepCopyBesidePaths(copyRecords, lay.records);

  // The copy's groups in effect since its latest start, each with what it touched, and what D.4c would send of them now.
  const inEffect = groupsInEffectAt(groups);
  const touches = touchesOf(await opsOfGroups(copy, inEffect.map((g) => g.applied)));
  const touched: TouchedGroup[] = inEffect.map((g) => ({ name: g.id, seq: g.seq, touches: touches.get(g.applied) ?? new Map() }));
  // Where `sent_through` sits (L2, N7): among every group of the copy, undone ones and those before the latest start too,
  // by the name each is sent under, the newest of that name (a replay after the start carries its original's); one the log
  // doesn't hold is none, so everything since the start is unsent again.
  const named = checked.takenThrough === null ? [] : groups.filter((g) => (g.kind === 'edit' || g.kind === 'restore' || g.kind === 'bring_back') && sentName(g) === checked.takenThrough);
  const sentSeq = named.length === 0 ? null : Math.max(...named.map((g) => g.seq));
  const read = await readCopyChanges(copy, copyRecords, checked.entry);
  const sent = knownMoves(fittingChanges(read.changes).changes, pending, updateRecords);
  const madeHere = new Set((await firstOps(copy)).filter((op) => op.before === null && op.after !== null).map((op) => op.recordId));

  const plan = planTake({
    copy: copyRecords,
    update: updateRecords,
    departments: checked.entry.departments,
    groups: touched,
    sentThrough: checked.takenThrough,
    sentSeq,
    sent,
    madeHere,
  });
  // Changes still to look at from before stay until decided. A field mark goes on (H2) when its replay's original is
  // replayed again, linked (so still after `taken_through`), and the field still holds the copy's value: moved to the last
  // replay in this take that writes it, unless this take marks that field itself.
  const live = (await liveMarks(copy, copyRecords)).marks;
  const byId = new Map(groups.map((g) => [g.id, g]));
  const linked = new Set(plan.replays.filter((r) => r.original !== null).map((r) => r.id));
  const carried: UpdateMark[] = [];
  for (const mark of live) {
    if (mark.field === null) continue;
    const old = byId.get(mark.group);
    const name = old ? sentName(old) : mark.group;
    const part = markPart(mark);
    const again = plan.written.some((w) => w.name === name && linked.has(w.replay) && w.record === mark.record_id && w.part === part);
    const last = plan.written.filter((w) => w.record === mark.record_id && w.part === part).at(-1);
    if (!again || !last || plan.marks.some((m) => m.record_id === mark.record_id && markPart(m) === part)) continue;
    // Only while the update still holds the director's value (N5): one that took the copy's, or another, ends the mark.
    if (!same(partOn(Object.hasOwn(updateRecords, mark.record_id) ? updateRecords[mark.record_id] : undefined, part), mark.theirs)) continue;
    carried.push({ ...mark, group: last.replay });
  }
  const kept = (await storedMarks(copy)).filter((mark) => mark.field === null);
  const marks: UpdateMark[] = [...kept, ...plan.looks, ...carried, ...plan.marks];
  if (marks.length > MAX_UPDATE_MARKS) return { ok: false, refusal: 'too_many' };

  // The rewrite: records the update doesn't hold go, every other written as the update has it (outside the log).
  const gone = Object.keys(copyRecords).filter((id) => !plan.records.has(id));
  const rewrite: Statement[] = [
    ...(await missingFileRows(copy, update)),
    ...(gone.length > 0 ? [{ sql: 'DELETE FROM records WHERE id IN (SELECT value FROM json_each(?))', params: [JSON.stringify(gone)] }] : []),
    ...[...plan.records].filter(([id, record]) => JSON.stringify(copyRecords[id] ?? null) !== JSON.stringify(record)).map(([id, record]) => recordWrite(id, record)),
  ];
  // The copy's own entry: the update it is on, and the project's word on what it has taken (a later update's replaces it).
  const raw = JSON.parse((await storedCopyEntry(copy)) ?? '{}') as Record<string, unknown>;
  const entryText = JSON.stringify({ ...raw, on_update: checked.number, sent_through: checked.takenThrough });
  if (entryText.length > MAX_COPY_ENTRY_LENGTH || copyEntry(entryText) === null) return { ok: false, refusal: 'not_copy' };
  const { statements } = await takeUpdateStatements(copy, {
    rewrite,
    records: plan.records,
    replays: plan.replays,
    author: options.author,
    now: () => now,
  });
  statements.push(setMeta('copy', entryText, now), marksStatement(marks, now));
  // What was waiting before, to say which no longer are.
  const before = waitingGroupIds(await pendingRowOf(copy));
  // Always written, empty when the update carries none, so what was waiting before never lingers.
  statements.push(pendingStatement(pending, now));
  // Version 3 (docs/SBD_FORMAT.md, the copy-update section): a waiting group whose own step here moved a folder, which no
  // op of the group moves (a move never rides), read from this copy's own log.
  // Only a move that was sent (a `reorder` the sender writes, so a folder within the department's own folders) and is still
  // waiting there: the update doesn't yet hold the folder where the move puts it.
  const foldersMoved = pending.groups.reduce((count, group) => count + waitingMoves(sent.get(group.group), updateRecords).length, 0);
  // Through the import's door: the update's stored files are written as they came, each checked against its name.
  await copy.tx(statements, { imported: true });
  return {
    ok: true,
    done: {
      update: checked.number,
      replayed: plan.replays.length,
      needLook: plan.looks.length,
      directorChanged: plan.marks.length,
      taken: plan.sentFound,
      ...(pending.present ? { waiting: waitingDone(before, pending, lay.laidGroups) } : {}),
      ...(foldersMoved > 0 ? { foldersMoved } : {}),
    },
  };
}
