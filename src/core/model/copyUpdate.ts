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
