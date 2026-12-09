import { DEPARTMENTS, isDepartment, type Department } from './department';
import { projectPeople, type PersonFields } from './person';
import type { SbdRecord } from './record';

// Opening a department's copy (D.2, private/DEPARTMENTS_DECISIONS.md, decision 3): the `copy` meta entry D.1 writes
// (docs/SBD_FORMAT.md, "The `copy` meta entry"), read back. The file came from someone else's computer, so the entry is
// untrusted input: read with bounds, rebuilt clean, and anything this version can't read (a newer format, a field out of
// shape) reads as null, never a throw, so the project still opens as an ordinary one and only the sheet says so.

/** The entry's format this version reads; a higher one reads as "a copy this version can't describe". */
export const COPY_ENTRY_FORMAT = 1;

/** The longest entry read at all, as stored text: D.1's is a few hundred characters, with every department picked. */
export const MAX_COPY_ENTRY_LENGTH = 4096;

/** The longest `made_at` read: an ISO time is 24 characters. */
const MAX_DATE_LENGTH = 40;

/**
 * A record's id as a file can hold it: 1 to 64 letters, digits, `-` and `_`. The app writes UUIDs, but a project brought
 * in through Import project data keeps the ids its file gave (`p`, `mara`), and a copy of it must still read as a copy.
 */
const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** A time in ISO 8601's form, as `toISOString` writes it (the time zone may be Z or an offset). */
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;

/** The `copy` entry, as read: only the fields this version knows, each checked. */
export interface CopyEntry {
  format: typeof COPY_ENTRY_FORMAT;
  kind: 'partial' | 'complete';
  /** The copy's departments, each once, in the call sheet's order; at least one. */
  departments: Department[];
  /** The person record of whoever made it, or null. Whether that person is in this copy is the caller's to look up. */
  made_by: string | null;
  /** When it was made, as stored (ISO). */
  made_at: string;
  copy_id: string;
  project_id: string;
  made_from_step: string | null;
  /**
   * The switches as chosen (D.3b), when the entry holds them as true or false; absent in a copy made before D.3b. Only
   * said: a change coming back is held to the project's record of them (`copies`), never to this.
   */
  leave_out_contacts?: boolean;
  leave_out_text?: boolean;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isId = (value: unknown): value is string => typeof value === 'string' && ID.test(value);
const isIdOrNull = (value: unknown): value is string | null => value === null || isId(value);

/** Whether an id fits in a copy's entry: 1 to 64 letters, digits, `-` and `_` (D.1's writer checks before it writes). */
export const isCopyId = isId;

/** A real day: the month 1 to 12 and the day within that month's length (no 31 February), the hour and minute in range. */
function isRealTime(at: string): boolean {
  const [, year, month, day, hour, minute] = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(at) ?? [];
  const y = Number(year);
  const m = Number(month);
  const d = Number(day);
  if (m < 1 || m > 12 || d < 1 || Number(hour) > 23 || Number(minute) > 59) return false;
  // Day 0 of the next month is this month's last day.
  return d <= new Date(Date.UTC(y, m, 0)).getUTCDate() && !Number.isNaN(Date.parse(at));
}

/**
 * The `copy` meta entry (its stored text, or the parsed object), checked and bounded; null for no entry, and for one this
 * version can't read: not JSON, too long, a format other than 1, an unknown kind, no departments or one this version
 * doesn't know, a department twice, a copy, project or step id that isn't 1 to 64 letters, digits, `-` or `_`, or a
 * date that isn't a real one. A `made_by` out of shape reads as null (no one named), not as an unreadable entry: who
 * made it is only said, never relied on. Fields it doesn't know are left out. Never throws.
 */
export function copyEntry(meta: unknown): CopyEntry | null {
  let value = meta;
  if (typeof value === 'string') {
    if (value.length > MAX_COPY_ENTRY_LENGTH) return null;
    try {
      value = JSON.parse(value) as unknown;
    } catch {
      return null;
    }
  }
  if (!isObject(value)) return null;
  const { format, kind, departments, made_by, made_at, copy_id, project_id, made_from_step, leave_out_contacts, leave_out_text } = value;
  if (format !== COPY_ENTRY_FORMAT) return null;
  if (kind !== 'partial' && kind !== 'complete') return null;
  if (!Array.isArray(departments) || departments.length === 0 || departments.length > DEPARTMENTS.length) return null;
  if (!departments.every(isDepartment) || new Set(departments).size !== departments.length) return null;
  if (!isId(copy_id) || !isId(project_id) || !isIdOrNull(made_from_step)) return null;
  if (typeof made_at !== 'string' || made_at.length > MAX_DATE_LENGTH || !ISO_TIME.test(made_at) || !isRealTime(made_at)) return null;
  return {
    format: COPY_ENTRY_FORMAT,
    kind,
    departments: DEPARTMENTS.filter((d) => departments.includes(d)),
    made_by: isId(made_by) ? made_by : null,
    made_at,
    copy_id,
    project_id,
    made_from_step,
    ...(typeof leave_out_contacts === 'boolean' ? { leave_out_contacts } : {}),
    ...(typeof leave_out_text === 'boolean' ? { leave_out_text } : {}),
  };
}

/** One of the copy's people, for "Who are you?". */
export interface CopyPerson {
  record: SbdRecord;
  fields: PersonFields;
  /** The first of the copy's departments this person is in: the workspace picking them opens. */
  department: Department;
}

/**
 * The people "Who are you?" lists: the live people in the copy's project who are in at least one of the copy's
 * departments, by name as Cast and crew lists them. Someone in the Trash or in no department isn't listed.
 */
export function copyPeople(records: Readonly<Record<string, SbdRecord>>, projectId: string, departments: readonly Department[]): CopyPerson[] {
  const people: CopyPerson[] = [];
  for (const { record, fields } of projectPeople(records, projectId)) {
    const department = departments.find((d) => fields.departments.includes(d));
    if (department) people.push({ record, fields, department });
  }
  return people;
}

/**
 * Who This is me already names in this file (`selfId`, kept on this computer by the project's id, which a copy shares with
 * its complete project), when that is a live person in it; else null. With someone named, the sheet doesn't ask "Who are
 * you?": changing it changes who you are in the complete project too, so it's asked as a change.
 */
export function copySelf(records: Readonly<Record<string, SbdRecord>>, projectId: string, selfId: string | null): { record: SbdRecord; fields: PersonFields } | null {
  if (selfId === null) return null;
  return projectPeople(records, projectId).find((p) => p.record.id === selfId) ?? null;
}

/** The name of whoever made the copy, when `made_by` is a live, named person in it; else null (the sheet then says no one). */
export function copyMaker(records: Readonly<Record<string, SbdRecord>>, projectId: string, entry: Pick<CopyEntry, 'made_by'>): string | null {
  if (entry.made_by === null) return null;
  const person = projectPeople(records, projectId).find((p) => p.record.id === entry.made_by);
  return person && person.fields.name !== '' ? person.fields.name : null;
}
