import { isCopyId } from './copyEntry';
import { copySwitchesOf, isCopyKey, type CopiesRead } from './copyKeys';
import { DEPARTMENTS, isDepartment, type Department } from './department';
import type { CopyChoice } from './departmentCopy';

// Updates out, the project's side (D.6a; docs/SBD_FORMAT.md, "Updates out: the project's side"). The Department copy…
// window lists the project's copies from its own `copies` meta row; Revoke and Update copy… act on one. Pure: the storage
// side (src/core/storage/departmentCopy.ts) reads and writes the row. A row here never holds the copy's key, so nothing a
// screen holds can sign a change file.

/** One listed copy, as the window shows it: never its key. */
export interface CopyRow {
  copyId: string;
  /** Those this version knows, in the call sheet's order. */
  departments: Department[];
  /** As listed (ISO), or null when the entry's is out of shape. */
  madeAt: string | null;
  /** The person record of whoever made it, or null. */
  madeBy: string | null;
  /** True once the copy's file was made; a copy whose write failed or was cancelled stays false. */
  made: boolean;
  /** When it was revoked (ISO), or null. A value out of shape still reads as revoked: it is never offered an update. */
  revokedAt: string | null;
  revoked: boolean;
  /** How many updates were written for it (`updates`, absent for 0). */
  updates: number;
  /** The switches as the project recorded them (D.3b): absent reads as on. */
  leaveOutContacts: boolean;
  leaveOutText: boolean;
}

/** An `updates` count as stored: a whole number above 0, else 0 (absent, or anything out of shape). */
export function updatesOf(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0;
}

/** Each listed copy, in the order listed, once by its id; an entry whose id is out of shape isn't listed. Never throws. */
export function copyRows(read: CopiesRead): CopyRow[] {
  if (read.kind !== 'list') return [];
  const seen = new Set<string>();
  const rows: CopyRow[] = [];
  for (const entry of read.copies) {
    const id = entry.copy_id;
    if (!isCopyId(id) || seen.has(id)) continue;
    seen.add(id);
    const named = new Set(Array.isArray(entry.departments) ? entry.departments.filter((d): d is Department => typeof d === 'string' && isDepartment(d)) : []);
    const revoked = entry.revoked_at !== null && entry.revoked_at !== undefined;
    const switches = copySwitchesOf(entry);
    rows.push({
      copyId: id,
      departments: DEPARTMENTS.filter((d) => named.has(d)),
      madeAt: typeof entry.made_at === 'string' && !Number.isNaN(Date.parse(entry.made_at)) ? entry.made_at : null,
      madeBy: isCopyId(entry.made_by) ? entry.made_by : null,
      made: entry.made === true,
      revokedAt: revoked && typeof entry.revoked_at === 'string' && !Number.isNaN(Date.parse(entry.revoked_at)) ? entry.revoked_at : null,
      revoked,
      updates: updatesOf(entry.updates),
      leaveOutContacts: switches.leaveOutContacts,
      leaveOutText: switches.leaveOutText,
    });
  }
  return rows;
}

/** Whether a listed copy can be given an update: made, not revoked, with a department this version knows. */
export const isUpdatable = (row: CopyRow): boolean => row.made && !row.revoked && row.departments.length > 0;

/** What an update is written from: the departments and switches the project's entry records, never new ones. */
export function updateChoice(row: CopyRow): CopyChoice {
  return { departments: [...row.departments], leaveOutContacts: row.leaveOutContacts, leaveOutText: row.leaveOutText };
}

/**
 * Every field a `copies` entry may hold as this version writes it. An update is refused for an entry holding any other
 * (a later version's): this version can't tell what an update would have to carry for it (D.6a review, M3). `trusted`
 * (D.5b) is the project's own: an update never carries it (its writer builds the copy's entry field by field), and a
 * trusted copy's update keeps its trust.
 */
export const KNOWN_ENTRY_FIELDS: ReadonlySet<string> = new Set([
  'copy_id',
  'departments',
  'made_at',
  'made_by',
  'key',
  'made',
  'revoked_at',
  'leave_out_contacts',
  'leave_out_text',
  'updates',
  'update_times',
  'trusted',
  // D.6b's additions: the file that may update the copy.
  'file_id',
]);

/** An update's times as stored (`update_times`): absent reads as none; anything but a list of texts is out of shape (null). */
export function updateTimesOf(value: unknown): string[] | null {
  if (value === undefined) return [];
  return Array.isArray(value) && value.every((at) => typeof at === 'string') ? value : null;
}

/** What Update copy… may write for a copy, read from the project's own list (D.6a). */
export type UpdatePlan =
  | { ok: true; row: CopyRow; key: string; update: number; times: string[] }
  | { ok: false; why: 'revoked' | 'not_updatable' };

/**
 * Whether a listed copy can be given an update, and with what: made, not revoked, every department one this version
 * knows, no field this version doesn't write, its key in the form written, its `update_times` one per update so far, and
 * its next number a safe integer. `countType`, when the caller read it, is SQLite's json_type of the stored `updates`: a
 * count stored as anything but an integer is refused. Never throws.
 */
export function updatePlan(read: CopiesRead, copyId: string, countType?: string | null): UpdatePlan {
  if (read.kind !== 'list') return { ok: false, why: 'not_updatable' };
  const entry = read.copies.find((listed) => listed.copy_id === copyId);
  const row = copyRows(read).find((listed) => listed.copyId === copyId);
  if (entry === undefined || row === undefined) return { ok: false, why: 'not_updatable' };
  if (row.revoked) return { ok: false, why: 'revoked' };
  const departments = entry.departments;
  if (!Array.isArray(departments) || !departments.every(isDepartment)) return { ok: false, why: 'not_updatable' };
  if (!Object.keys(entry).every((field) => KNOWN_ENTRY_FIELDS.has(field))) return { ok: false, why: 'not_updatable' };
  // `updates` out of shape (a text, a negative) reads as 0 in the list, but is never counted on from.
  if (entry.updates !== undefined && updatesOf(entry.updates) === 0) return { ok: false, why: 'not_updatable' };
  // Nor one stored as anything but a JSON integer: `1.0` reads as 1 here, but the reservation's write reads only integers (L11).
  if (countType !== undefined && countType !== null && countType !== 'integer') return { ok: false, why: 'not_updatable' };
  // The next number must be one a count can hold exactly, before anything else is read of the count.
  const update = row.updates + 1;
  if (!Number.isSafeInteger(update)) return { ok: false, why: 'not_updatable' };
  const key = listedKey(read, copyId);
  const times = updateTimesOf(entry.update_times);
  if (key === null || !isUpdatable(row) || times === null || times.length !== row.updates) return { ok: false, why: 'not_updatable' };
  return { ok: true, row, key, update, times };
}

/** A listed copy's key, read from the project's own entry, for the writer alone; null when it isn't in the form written. */
export function listedKey(read: CopiesRead, copyId: string): string | null {
  if (read.kind !== 'list') return null;
  const entry = read.copies.find((listed) => listed.copy_id === copyId);
  return entry !== undefined && isCopyKey(entry.key) ? entry.key : null;
}

/** One suggestion from a copy, as taken_through reads it. */
export interface TakenChange {
  /** The copy's op group (`copy_group`). */
  group: unknown;
  /** The `seq` of the first op that wrote the suggestion, or null when the log has none (a file imported as Project data). */
  first: number | null;
  sortKey: string;
}

/**
 * `taken_through` (D.6a, the "sent through" marker): the copy's op group of the newest change the project has brought in
 * from the copy, whatever its status since, in the copy's own order: within a file the order its changes came in, files in
 * the order brought in. Each bring-in is one op group writing its suggestions in the file's order, so the first op that
 * wrote each suggestion orders them both ways at once; a suggestion the log holds no op for (a Project data import) comes
 * before those it does, by its place in the list. Only a group shaped as an id counts (the signed file's reader holds
 * every group to that already), so the entry stays within its bound. Null when none.
 */
export function newestTaken(changes: readonly TakenChange[]): string | null {
  let newest: TakenChange | null = null;
  for (const change of changes) {
    if (!isCopyId(change.group)) continue;
    if (newest === null || later(change, newest)) newest = change;
  }
  return newest !== null && isCopyId(newest.group) ? newest.group : null;
}

function later(a: TakenChange, b: TakenChange): boolean {
  const af = a.first ?? -1;
  const bf = b.first ?? -1;
  if (af !== bf) return af > bf;
  return a.sortKey > b.sortKey;
}

/**
 * When each listed copy last took the project in (D.7 review, L6): its `made_at`, or its newest update's time when it
 * has one. A record made after that time can't be one the copy holds. Entries out of shape are left out.
 */
export function copyHeldThrough(read: CopiesRead): Map<string, string> {
  const out = new Map<string, string>();
  if (read.kind !== 'list') return out;
  for (const entry of read.copies) {
    if (!isCopyId(entry.copy_id) || out.has(entry.copy_id)) continue;
    const times = [entry.made_at, ...(updateTimesOf(entry.update_times) ?? [])].filter((at): at is string => typeof at === 'string' && !Number.isNaN(Date.parse(at)));
    const newest = times.sort((a, b) => Date.parse(a) - Date.parse(b)).at(-1);
    if (newest !== undefined) out.set(entry.copy_id, newest);
  }
  return out;
}
