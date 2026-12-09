import { labels, list, t } from '../i18n';
import { DEPARTMENT_LABELS, DEPARTMENTS, type Department } from './department';
import type { JsonValue, Props } from './record';
import { isRole, type Role } from './role';

// Department status per shot (polish 6, Kevin Nov 5). Every department is involved in every shot; what a shot keeps
// is how far each one has got with it:
// - Priority: the departments this shot depends on most, listed first. Ticked by hand.
// - Seen: automatic, when someone from that department opens the shot (polish 6b; kept outside the edit log).
// - Working on it, Done: ticked by the department.
// - Approved: per scene since 3.6b (src/core/model/sceneApprovals.ts). Only the director or the DP gives it, and it
//   keeps who did. A person who is both counts once.
//
// Stored in the shot's `department_status` prop, by department id, with only what's set:
//   { "camera": { "priority": true, "done": true, "note": "Use the B body" } }
// The note (D.3d, Kevin Dec 8) is the department's own, typed under its ticks: text, trimmed, at most NOTE_MAX
// characters. A stored note this version can't read (not text, or past the bound: a hand-edited or newer file's) reads
// as none and stays as stored until someone types a note there.
// Before schema 9 an entry kept `approvals` too, the frame's own sign-offs; migration 9 moved them to the scene. A shot
// read from an older point in History still has them: they're read for History's words, kept as stored, and shown
// nowhere else.
// Before polish 6 a shot kept `departments`, a list of the departments that were on. Migration 6 turns each into
// Priority; a shot read from an older point in History (Restore to here, Open version) still has the list, so it
// reads the same way here.

/** The states a department can be in on a frame, in the order the inspector's columns show them. */
export const DEPARTMENT_STATES = ['priority', 'seen', 'working', 'done'] as const;
export type FrameState = (typeof DEPARTMENT_STATES)[number];
/** A frame's states, and Approved, which a department is in on a whole scene (3.6b). */
export type DepartmentState = FrameState | 'approved';

/** The states a person ticks by hand (Seen is automatic, Approved keeps who). */
export type TickedState = 'priority' | 'working' | 'done';

export const DEPARTMENT_STATE_LABELS: Readonly<Record<DepartmentState, string>> = labels({
  priority: 'departmentState.priority',
  seen: 'departmentState.seen',
  working: 'departmentState.working',
  done: 'departmentState.done',
  approved: 'departmentState.approved',
});

/** Who signs a scene's departments off. */
export const APPROVERS = ['director', 'dp'] as const;
export type Approver = (typeof APPROVERS)[number];

export const APPROVER_LABELS: Readonly<Record<Approver, string>> = labels({
  director: 'approver.director',
  dp: 'approver.dp',
});

/** As a sentence names them: "the director and DP". */
const APPROVER_IN_SENTENCE: Readonly<Record<Approver, string>> = labels({
  director: 'approver.directorInSentence',
  dp: 'approver.dpInSentence',
});

export interface Approval {
  /** The approver's name from their profile, as it was then; empty when they had none. */
  name: string;
  /** Director, DP, or both when one person holds the two roles: one tick, counted once. */
  roles: Approver[];
  /** When, as an ISO timestamp. */
  at: string;
  /** The approval as stored, written back as it was: a role or a field a newer version added stays. */
  raw?: Readonly<JsonObject>;
}

export interface DepartmentStatus {
  priority: boolean;
  working: boolean;
  done: boolean;
  /** The department's own note on the frame (D.3d); '' for none, or for a stored one this version can't read. */
  note: string;
  /** A frame's own sign-offs from before schema 9, read only for History's words (approvals are per scene now). */
  approvals: Approval[];
  /** The entry as stored, so what a newer version keeps beside these (a field, an approver) is never dropped. */
  raw: Readonly<JsonObject>;
}

/** By department id. Ids this version doesn't know (a newer one's) are kept as they are, never dropped. */
export type DepartmentStatuses = Readonly<Record<string, DepartmentStatus>>;

const EMPTY: DepartmentStatus = { priority: false, working: false, done: false, note: '', approvals: [], raw: {} };

/** A department's note on a frame, in characters (UTF-16 code units, as an input's maxLength counts them). */
export const NOTE_MAX = 2000;

/** A stored note as shown: text within the bound, else none (kept as stored all the same). */
export const noteOf = (value: JsonValue | undefined): string => (typeof value === 'string' && value.length <= NOTE_MAX ? value : '');

/** Whether an entry's stored note, if any, is one this version reads (absent counts): only such a note is ever replaced. */
export const noteReadable = (value: JsonValue | undefined): boolean => value === undefined || (typeof value === 'string' && value.length <= NOTE_MAX);

/**
 * Typed text as a note is stored: trimmed and cut to NOTE_MAX, never between the two halves of a surrogate pair (an
 * emoji), then trimmed again so a cut never leaves a space at the end.
 */
export function cleanNote(text: string): string {
  let note = text.trim().slice(0, NOTE_MAX);
  // A field's maxLength can cut a paste the same way, so the end is checked whatever the length.
  const last = note.charCodeAt(note.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) note = note.slice(0, -1);
  return note.trim();
}

export type JsonObject = { [key: string]: JsonValue };
export const isObject = (value: JsonValue | undefined): value is JsonObject => typeof value === 'object' && value !== null && !Array.isArray(value);
const isApprover = (value: JsonValue): value is Approver => value === 'director' || value === 'dp';

export function approvalOf(value: JsonValue): Approval | null {
  if (!isObject(value)) return null;
  const roles = Array.isArray(value.roles) ? [...new Set(value.roles.filter(isApprover))] : [];
  if (roles.length === 0) return null;
  return { name: typeof value.name === 'string' ? value.name : '', roles, at: typeof value.at === 'string' ? value.at : '', raw: value };
}

function statusOf(value: JsonValue): DepartmentStatus {
  if (!isObject(value)) return EMPTY;
  const approvals = Array.isArray(value.approvals) ? value.approvals.map(approvalOf).filter((a): a is Approval => a !== null) : [];
  return { priority: value.priority === true, working: value.working === true, done: value.done === true, note: noteOf(value.note), approvals, raw: value };
}

// The note isn't here: it's written back from `raw` as stored (withNote rewrites `raw`), so a note this version can't
// read is never dropped.
const KNOWN = new Set(['priority', 'working', 'done', 'approvals']);
/** What an entry keeps that this version doesn't read: other fields, and approvals by roles it doesn't know. */
const unreadFields = (raw: Readonly<JsonObject>): JsonObject => Object.fromEntries(Object.entries(raw).filter(([key]) => !KNOWN.has(key)));
const unreadApprovals = (raw: Readonly<JsonObject>): JsonValue[] =>
  Array.isArray(raw.approvals) ? raw.approvals.filter((a) => approvalOf(a) === null) : [];

const isSet = (status: DepartmentStatus) =>
  status.priority ||
  status.working ||
  status.done ||
  status.approvals.length > 0 ||
  Object.keys(unreadFields(status.raw)).length > 0 ||
  unreadApprovals(status.raw).length > 0;

/** A shot's department statuses, from its props; an older file's on/off departments read as Priority. */
export function departmentStatuses(props: Props): DepartmentStatuses {
  const stored = props.department_status;
  const out: Record<string, DepartmentStatus> = {};
  if (isObject(stored)) {
    for (const [id, value] of Object.entries(stored)) {
      const status = statusOf(value);
      if (isSet(status)) out[id] = status;
    }
    return out;
  }
  if (Array.isArray(props.departments)) {
    for (const id of props.departments) if (typeof id === 'string') out[id] = { ...EMPTY, priority: true };
  }
  return out;
}

/** "Kevin Matos (Director and DP)", or "the DP" when they had no name in their profile. */
export function approvalWho(approval: Approval): string {
  return approval.name
    ? t('departmentStatus.whoNamed', { name: approval.name, roles: list(approval.roles.map((role) => APPROVER_LABELS[role])) })
    : t('departmentStatus.whoRole', { roles: list(approval.roles.map((role) => APPROVER_IN_SENTENCE[role])) });
}

/**
 * One department's status in words, as History lists it: "Priority, Done, approved by Kevin Matos (DP)", or —. Its note
 * as any field's text (D.3d), on one line and cut to 40 characters when `short`, as History's lists cut a value.
 */
export function statusText(value: JsonValue | undefined, short = false): string {
  if (value === undefined) return '—';
  const status = statusOf(value);
  const states = (['priority', 'working', 'done'] as const).filter((s) => status[s]).map((s) => DEPARTMENT_STATE_LABELS[s]);
  const approvals = status.approvals.map((a) => t('departmentStatus.approvedByWho', { who: approvalWho(a) }));
  const line = short ? status.note.replace(/\s+/g, ' ') : status.note;
  const note = short && line.length > 40 ? `${line.slice(0, 39)}…` : line;
  return [...states, ...approvals, ...(note ? [t('departmentStatus.noteText', { note })] : [])].join(', ') || '—';
}

export const statusIn = (statuses: DepartmentStatuses, department: string): DepartmentStatus => statuses[department] ?? EMPTY;

/** Whether a department is in a state. Seen isn't kept here, but in its own table (inState, polish 6b). */
export function hasState(status: DepartmentStatus, state: Exclude<FrameState, 'seen'>): boolean {
  return status[state];
}

/** The prop as stored: only departments with something set, and in each only what's set. */
export function storedStatuses(statuses: DepartmentStatuses): JsonObject {
  const out: JsonObject = {};
  for (const [id, status] of Object.entries(statuses)) {
    if (!isSet(status)) continue;
    const entry: JsonObject = unreadFields(status.raw);
    if (status.priority) entry.priority = true;
    if (status.working) entry.working = true;
    if (status.done) entry.done = true;
    const approvals = [...status.approvals.map((a): JsonValue => a.raw ?? { name: a.name, roles: [...a.roles], at: a.at }), ...unreadApprovals(status.raw)];
    if (approvals.length > 0) entry.approvals = approvals;
    out[id] = entry;
  }
  return out;
}

/**
 * The edit that stores `next`, taking an older point in History's list off the shot as it goes (unsetting a prop the
 * shot doesn't have changes nothing, and History lists only what changed).
 */
export function departmentStatusChange(next: DepartmentStatuses): { set: Props; unset: string[] } {
  return { set: { department_status: storedStatuses(next) }, unset: ['departments'] };
}

/** `statuses` with one ticked state of one department turned on or off. */
export function withState(statuses: DepartmentStatuses, department: string, state: TickedState, on: boolean): DepartmentStatuses {
  return { ...statuses, [department]: { ...statusIn(statuses, department), [state]: on } };
}

/**
 * `statuses` with one department's note set to `text` as typed (cleaned; '' takes it off), or null when the note already
 * reads so. A stored note this version can't read is replaced only by text typed over it: emptying a field that shows
 * none never touches it.
 */
export function withNote(statuses: DepartmentStatuses, department: string, text: string): DepartmentStatuses | null {
  const status = statusIn(statuses, department);
  const note = cleanNote(text);
  if (note === status.note && (note === '' || noteReadable(status.raw.note))) return null;
  const rest: JsonObject = Object.fromEntries(Object.entries(status.raw).filter(([key]) => key !== 'note'));
  return { ...statuses, [department]: { ...status, note, raw: note === '' ? rest : { ...rest, note } } };
}

/** The departments in the inspector's order: Priority first, then the rest, each group in call-sheet order. */
export function orderedDepartments(statuses: DepartmentStatuses): Department[] {
  const priority = DEPARTMENTS.filter((d) => statusIn(statuses, d).priority);
  return [...priority, ...DEPARTMENTS.filter((d) => !statusIn(statuses, d).priority)];
}

/** Whether a department is in a state, Seen included (`seen`: the departments that have opened the frame). */
export function inState(statuses: DepartmentStatuses, seen: readonly string[], department: string, state: FrameState): boolean {
  return state === 'seen' ? seen.includes(department) : hasState(statusIn(statuses, department), state);
}

/** Every department id the frame names: the known ones in the inspector's order, then any a newer version added. */
function allDepartments(statuses: DepartmentStatuses, seen: readonly string[]): string[] {
  const known: readonly string[] = DEPARTMENTS;
  const unknown = [...new Set([...Object.keys(statuses), ...seen])].filter((id) => !known.includes(id));
  return [...orderedDepartments(statuses), ...unknown];
}

/**
 * The departments with anything set or seen, Priority first (ids a newer version added come last), each with its
 * states in column order; only those in `only` when it's given (a focus view, 3.6c).
 */
export function departmentStates(statuses: DepartmentStatuses, seen: readonly string[], only?: readonly string[]): { department: string; states: FrameState[] }[] {
  return allDepartments(statuses, seen)
    .filter((department) => !only || only.includes(department))
    .map((department) => ({ department, states: DEPARTMENT_STATES.filter((state) => inState(statuses, seen, department, state)) }))
    .filter((row) => row.states.length > 0);
}

/**
 * The departments with anything set or seen, or a note (D.3d), in departmentStates' order, each with its states and its
 * note: what the shot list's Departments cell lists, so a department with only a note is listed too.
 */
export function departmentLines(statuses: DepartmentStatuses, seen: readonly string[]): { department: string; states: FrameState[]; note: string }[] {
  return allDepartments(statuses, seen)
    .map((department) => ({
      department,
      states: DEPARTMENT_STATES.filter((state) => inState(statuses, seen, department, state)),
      note: statusIn(statuses, department).note,
    }))
    .filter((row) => row.states.length > 0 || row.note !== '');
}

/** How many departments (of `only`, when given) are in each state, for a frame card's summary; states nobody is in left out. */
export function stateCounts(statuses: DepartmentStatuses, seen: readonly string[], only?: readonly string[]): { state: FrameState; count: number }[] {
  const all = allDepartments(statuses, seen).filter((department) => !only || only.includes(department));
  return DEPARTMENT_STATES.map((state) => ({ state, count: all.filter((d) => inState(statuses, seen, d, state)).length })).filter(
    (row) => row.count > 0,
  );
}

/** A department by its name; an id this version doesn't know (a newer one's), as stored. */
export function departmentName(id: string): string {
  return Object.hasOwn(DEPARTMENT_LABELS, id) ? DEPARTMENT_LABELS[id as Department] : id;
}

/** One department's states on a frame for the CSV: "Priority, Seen, Done". Approvals are the scene's (3.6b). */
export function departmentStatesText(statuses: DepartmentStatuses, seen: readonly string[], department: string): string {
  return DEPARTMENT_STATES.filter((state) => inState(statuses, seen, department, state))
    .map((state) => DEPARTMENT_STATE_LABELS[state])
    .join(', ');
}

/**
 * A person's role on one project (polish 6, Settings → Project): a role from the profile's list, or director and DP
 * together, for the many shoots where one person does both. Kept on this computer, by project.
 */
export type ProjectRole = Role | 'director-dp';

export const isProjectRole = (value: unknown): value is ProjectRole => value === 'director-dp' || isRole(value);

/** What a role signs off: one approval, for both roles at once when one person holds them. */
export function approverRoles(role: ProjectRole | null): Approver[] {
  if (role === 'director-dp') return ['director', 'dp'];
  return role === 'director' || role === 'dp' ? [role] : [];
}

/** The departments a role opens a shot for, so it can be marked Seen by them (polish 6b). */
export const ROLE_DEPARTMENTS: Readonly<Record<ProjectRole, readonly Department[]>> = {
  director: ['direction'],
  dp: ['camera'],
  'director-dp': ['direction', 'camera'],
  producer: ['production'],
  'first-ad': ['production'],
  gaffer: ['grip-electric'],
  'key-grip': ['grip-electric'],
  'production-designer': ['art'],
  hmu: ['hmu'],
  wardrobe: ['wardrobe'],
  sound: ['sound'],
  editor: ['post'],
  cast: ['cast'],
  client: ['client'],
  other: [],
};
