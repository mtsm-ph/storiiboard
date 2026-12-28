import { bounded, copyChanges, groupsInEffect, sentName, startAt, undoneGroups, type CopyChange, type CopyChanges, type CopyOp, type LogOp } from '../model/copyChanges';
import { COPY_KEY_META_KEY, isCopyKey } from '../model/copyKeys';
import type { CopyEntry } from '../model/copyEntry';
import type { JsonValue, SbdRecord } from '../model/record';
import { cleanText, SUGGESTION_BOUNDS } from '../model/suggestion';
import { firstOpsAfter, opsOfGroups, type LoggedOp } from '../ops/ops';
import { MAX_CHANGE_FILE_BYTES, MAX_KEY, MAX_TEXT, nestsDeeper } from './changeFile';
import type { ProjectFile } from './driver';
import {
  bodyVersion,
  MAX_BODY_DEPTH,
  MAX_CHANGES,
  MAX_OP_BYTES,
  MAX_OPS,
  MOVES_CHANGE_FILE_VERSION,
  signedBodyText,
  signedFileText,
  writeSignedChangeFile,
  type SignedBody,
} from './signedChangeFile';
import { liveMarks, logGroups, markPart, partOn, updateFields } from './updateState';
import { same } from '../model/takeUpdate';

// Send my changes… (D.4c; docs/SBD_FORMAT.md, "Version 2: a department copy's changes", its last paragraph): the copy's
// work since "Copy made" as a change file of version 2, signed under the copy's own key. Reads the key and the log, makes
// the changes (src/core/model/copyChanges.ts), checks version 2's bounds before anything is signed, then signs. Nothing
// is written to the copy: sending is not an edit, and every send carries every change since the copy was made (the
// project skips what it has taken in already). The key is read here and handed only to the signer: never into the body,
// the header, a log or a word on screen.

/** Why a body can't go in one file: version 2's bounds on the whole of it, as the reader checks them. */
export type SendBound = 'too_many' | 'too_large';

/** What a send leaves in the copy, counted: edits outside the rows, edits Empty Trash erased, changes too large to send. */
export interface SendCounts {
  kept: number;
  emptied: number;
  /** The departments' own items taken out of the Trash here (the trash already sent stays the project's). */
  untrashed: number;
  /** Ops past a bound of their own (a text past 10,000 characters, 256 KB as JSON): left out, the rest sent (M3). */
  tooLarge: number;
  /** Stored files made here in the departments' folders (D.7 part 2b), by name: they stay in the copy. Absent when none. */
  storedFiles?: string[];
}

/** What a send found: the file's text, ready to save, or why there's none. */
export type SendRead =
  /** A copy made before copies could send changes (D.4a): no key. */
  | { kind: 'no_key' }
  /** Nothing in the departments' part to send since the copy was made, and no step undone to take back. */
  | ({ kind: 'nothing' } & SendCounts)
  | { kind: 'refused'; bound: SendBound }
  /**
   * `undone`: how many of the copy's steps the file names as undone, for the project to take back. `needsNewer`: the
   * file holds a folder's move, so it is version 3 and a project needs this version of Storiiboard or later to bring
   * it in (absent for a version 2 file).
   */
  | ({ kind: 'ready'; text: string; changes: number; undone: number; needsNewer?: true } & SendCounts);

export interface SendOptions {
  /** The project's name as the copy shows it, for the file's header. */
  projectName: string;
  /** Who sends: This is me in the copy, else the name edits are made under. */
  sender: { name: string; personId?: string };
  now?: () => Date;
}

/** The copy's own key, or null when it holds none in the form this version writes. */
async function copyKey(file: ProjectFile): Promise<string | null> {
  const [row] = await file.query('SELECT value FROM meta WHERE key = ?', [COPY_KEY_META_KEY]);
  return row !== undefined && isCopyKey(row.value) ? row.value : null;
}


const asLogOp = (op: LoggedOp): LogOp => ({ groupId: op.groupId, seq: op.seq, recordId: op.recordId, before: op.before, after: op.after, kind: op.kind });

/**
 * The copy's changes since "Copy made", or since the latest update it took (D.6b: a new starting point, whose records are
 * the department's own as that update held them), read from its log and kept to its departments' rows.
 */
export async function readCopyChanges(file: ProjectFile, records: Readonly<Record<string, SbdRecord>>, entry: Pick<CopyEntry, 'departments'>): Promise<CopyChanges> {
  const groups = await logGroups(file);
  // The groups in effect, as last applied, and the undone ones, whose writes say whether they touched a row (L-a).
  const applied = [...groupsInEffect(groups).map((g) => g.applied), ...undoneGroups(groups)];
  const ops = (await opsOfGroups(file, applied)).map(asLogOp);
  const firsts = (await firstOpsAfter(file, startAt(groups))).map(asLogOp);
  return copyChanges(records, { groups, ops, firsts }, entry);
}

const isObject = (value: JsonValue | undefined): value is { [key: string]: JsonValue } => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * A marked field (D.6b, "The director also changed this") goes with the `before` it had before the update, so the project
 * shows it as changed since and both values side by side: a replay's own `before` is the update's value, which would read
 * as no clash at all. It goes on the change of the first replay since the start that wrote the part (N1: the one the
 * project meets first; a later replay's `before` is the copy's own value then), and the value is read from that replay's
 * original, the copy's own step before the update: its link, or for a fresh replay the original the mark names (N2).
 */
async function withMarkedBefores(file: ProjectFile, records: Readonly<Record<string, SbdRecord>>, changes: CopyChange[]): Promise<CopyChange[]> {
  const { marks } = await liveMarks(file, records);
  const fields = marks.filter((mark) => mark.field !== null);
  if (fields.length === 0) return changes;
  const log = await logGroups(file);
  const start = startAt(log);
  const edits = log.filter((g) => g.seq > start && g.kind === 'edit');
  const bySeq = new Map(edits.map((g) => [g.id, g]));
  const editOps = (await opsOfGroups(file, edits.map((g) => g.id))).sort((a, b) => a.seq - b.seq);
  // For each mark: the change it goes on, and the step before the update its value is read from.
  const placed: { mark: (typeof fields)[number]; change: string; source: string }[] = [];
  for (const mark of fields) {
    const part = markPart(mark);
    const op = editOps.find((o) => o.recordId === mark.record_id && !same(partOn(o.before, part), partOn(o.after, part)));
    const first = op ? bySeq.get(op.groupId) : undefined;
    if (!first) continue;
    // The mark's own original first (R1): a mark set on a fresh replay keeps naming its change after a later take links it.
    const source = mark.original ?? first.targetGroupId ?? undefined;
    if (source === undefined) continue;
    placed.push({ mark, change: sentName(first), source });
  }
  if (placed.length === 0) return changes;
  const firstBefore = new Map<string, SbdRecord | null>();
  for (const op of await opsOfGroups(file, [...new Set(placed.map((p) => p.source))])) {
    const key = `${op.groupId}\u0000${op.recordId}`;
    if (!firstBefore.has(key)) firstBefore.set(key, op.before);
  }
  return changes.map((change) => {
    const mine = placed.filter((p) => p.change === change.group);
    if (mine.length === 0) return change;
    const ops = change.ops.map((op) => {
      const here = mine.filter((p) => p.mark.record_id === op.target.id);
      if (op.kind !== 'update' || here.length === 0 || !isObject(op.data) || !isObject(op.data.before)) return op;
      const before: { [key: string]: JsonValue } = { ...op.data.before };
      for (const { mark, source } of here) {
        const was = firstBefore.get(`${source}\u0000${mark.record_id}`);
        if (was === undefined || !Object.hasOwn(before, mark.field ?? '')) continue;
        const value = partOn(was, markPart(mark));
        if (mark.field === 'department_status' && mark.part !== null) {
          // As D.4c sends a frame's own entry: a tick as true or false, a note as its text or null.
          const department = mark.part.slice(0, mark.part.lastIndexOf('.'));
          const key = mark.part.slice(mark.part.lastIndexOf('.') + 1);
          const all = isObject(before.department_status) ? { ...before.department_status } : {};
          const entry = isObject(all[department]) ? { ...all[department] } : null;
          if (entry === null || !Object.hasOwn(entry, key)) continue;
          entry[key] = key === 'note' ? (value ?? null) : value === true;
          all[department] = entry;
          before.department_status = all;
        } else before[mark.field ?? ''] = value ?? null;
      }
      return { ...op, data: { ...op.data, before } };
    });
    return { ...change, ops };
  });
}

/** Whether any string or key anywhere in a value is past version 2's general bounds. */
function overlong(value: JsonValue): boolean {
  if (typeof value === 'string') return value.length > MAX_TEXT;
  if (Array.isArray(value)) return value.some((inner) => overlong(inner));
  if (typeof value === 'object' && value !== null) return Object.entries(value).some(([key, inner]) => key.length > MAX_KEY || overlong(inner));
  return false;
}

const utf8Length = (text: string): number => new TextEncoder().encode(text).byteLength;

/** How deep an op may nest: it sits inside the body, `changes`, a change and `ops`, four levels the body's bound counts. */
const OP_DEPTH = MAX_BODY_DEPTH - 4;

/**
 * Whether one op fits version 2's bounds of its own, as the reader checks them: every string at most MAX_TEXT
 * characters and every key MAX_KEY, at most MAX_OP_BYTES as JSON in UTF-8, nested within the body's depth.
 */
export function opFits(op: CopyOp): boolean {
  const value: JsonValue = { kind: op.kind, target: op.target, ...(op.data === undefined ? {} : { data: op.data }) };
  if (overlong(value)) return false;
  const text = JSON.stringify(value);
  return utf8Length(text) <= MAX_OP_BYTES && !nestsDeeper(text, OP_DEPTH);
}

/**
 * The changes without the ops past a bound of their own (opFits), each counted; a change left with none is left out.
 * The rest still go: one long note doesn't hold back the copy's other work (M3).
 */
export function fittingChanges(changes: readonly CopyChange[]): { changes: CopyChange[]; tooLarge: number } {
  let tooLarge = 0;
  const out: CopyChange[] = [];
  for (const change of changes) {
    const ops = change.ops.filter((op) => opFits(op));
    tooLarge += change.ops.length - ops.length;
    if (ops.length > 0) out.push({ ...change, ops });
  }
  return { changes: out, tooLarge };
}

/**
 * Version 2's bounds on the whole body, read before anything is signed: at most MAX_CHANGES changes and MAX_OPS ops in
 * all; each change's group and time as the reader takes them; the body nested at most MAX_BODY_DEPTH deep; the whole
 * file at most MAX_CHANGE_FILE_BYTES. Every op is within its own bounds already (fittingChanges). Null when it fits.
 * Too many is refused whole for now (Kevin will decide on a "sent through" marker).
 */
export function bodyBound(body: SignedBody): SendBound | null {
  // The undone steps count with the changes, as the reader counts them.
  if (body.changes.length + (body.undone?.length ?? 0) > MAX_CHANGES) return 'too_many';
  if (body.changes.reduce((n, change) => n + change.ops.length, 0) > MAX_OPS) return 'too_many';
  if (body.changes.some((change) => !change.ops.every((op) => opFits({ kind: op.kind as CopyOp['kind'], target: op.target, ...(isJsonObject(op.data) ? { data: op.data } : {}) })))) return 'too_large';
  const text = signedBodyText(body);
  if (nestsDeeper(text, MAX_BODY_DEPTH)) return 'too_large';
  // The file as it will be, with a MAC of the real one's length.
  return utf8Length(signedFileText(body, text, '0'.repeat(64))) > MAX_CHANGE_FILE_BYTES ? 'too_large' : null;
}

const isJsonObject = (value: JsonValue | undefined): value is { [key: string]: JsonValue } => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The open copy's change file: its key read, its changes made, each op held to its own bounds, the whole checked, then
 * signed. Writes nothing to the copy. A copy without a key says so first: it can't send whatever it holds.
 */
export async function copyChangeFile(file: ProjectFile, records: Readonly<Record<string, SbdRecord>>, entry: CopyEntry, options: SendOptions): Promise<SendRead> {
  const key = await copyKey(file);
  if (key === null) return { kind: 'no_key' };
  const read = await readCopyChanges(file, records, entry);
  const { changes, tooLarge } = fittingChanges(await withMarkedBefores(file, records, read.changes));
  const { onUpdate } = await updateFields(file);
  const counts: SendCounts = { kept: read.kept, emptied: read.emptied, untrashed: read.untrashed, tooLarge, ...(read.storedFiles ? { storedFiles: read.storedFiles } : {}) };
  // A file of only undone steps still goes: it takes back what an earlier send may have carried.
  if (changes.length === 0 && read.undone.length === 0) return { kind: 'nothing', ...counts };
  const name = bounded(cleanText(options.sender.name, SUGGESTION_BOUNDS.name), SUGGESTION_BOUNDS.name);
  const personId = options.sender.personId;
  const body: SignedBody = {
    id: crypto.randomUUID(),
    projectId: entry.project_id,
    projectName: bounded(cleanText(options.projectName, SUGGESTION_BOUNDS.name), SUGGESTION_BOUNDS.name),
    copyId: entry.copy_id,
    createdAt: (options.now ?? (() => new Date()))().toISOString(),
    sender: personId !== undefined && personId.length <= SUGGESTION_BOUNDS.id ? { name, personId } : { name },
    changes,
    undone: read.undone,
    // The update the copy is on (D.6b): the project judges what the sender held from that update's time.
    ...(onUpdate > 0 ? { update: onUpdate } : {}),
  };
  const bound = bodyBound(body);
  if (bound !== null) return { kind: 'refused', bound };
  const needsNewer = bodyVersion(body) === MOVES_CHANGE_FILE_VERSION ? { needsNewer: true as const } : {};
  return { kind: 'ready', text: await writeSignedChangeFile(body, key), changes: changes.length, undone: read.undone.length, ...needsNewer, ...counts };
}

/** `YYYY-MM-DD HH-mm` in this computer's time, as a backup's name has it. */
export function sendStamp(at: Date): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return `${String(at.getFullYear())}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}-${two(at.getMinutes())}`;
}
