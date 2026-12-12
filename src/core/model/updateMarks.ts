import { isCopyId } from './copyEntry';
import type { JsonValue } from './record';

// What taking an update leaves for the person (D.6b; docs/SBD_FORMAT.md, "Taking an update: the copy's side"), kept in the
// copy's `meta` as `update_marks`: a JSON list of `{record_id, field, part, theirs, group}`, never an op, so marking and
// unmarking is never a step in History.
//
// Two kinds of entry share that one shape (the format names no other row):
// - a mark, "The director also changed this": `field` names the field the replay wrote with the copy's value over one the
//   update had changed (`part` its sub-field: a frame's own entry as `<department>.<key>`), `theirs` the update's value
//   (null where the update had none), `group` the replay group that wrote it;
// - a change that needs a look: `field` null, `part` why (UpdateLookWhy), `group` the copy's original group, and `theirs`
//   what the copy did (UpdateLookOp), so nothing of it is dropped unseen: the person writes it anyway or drops it.
//
// The row comes from the copy's own file, which its holder can edit: read with bounds and rebuilt clean, and anything out
// of shape is left out rather than read.

export const UPDATE_MARKS_META_KEY = 'update_marks';

/** At most this many entries are kept, marks and changes to look at together. */
export const MAX_UPDATE_MARKS = 2000;

/** The longest row read at all, as stored text. */
export const MAX_UPDATE_MARKS_LENGTH = 32 * 1024 * 1024;

/** Why a change wasn't written against the update. */
export type UpdateLookWhy = 'gone' | 'trashed' | 'not_own' | 'parent' | 'exists' | 'moved' | 'made_trashed' | 'retyped';
export const LOOK_WHYS: readonly UpdateLookWhy[] = ['gone', 'trashed', 'not_own', 'parent', 'exists', 'moved', 'made_trashed', 'retyped'];

/** What the copy did that a look holds: a record made, changed field by field, or put in the Trash. */
export interface UpdateLookOp {
  kind: 'create' | 'update' | 'trash';
  type: string;
  parent_id: string | null;
  sort_key: string;
  /** The parts the copy changed (UpdatePart ids), for an update; empty for a create or a trash. */
  parts: string[];
  /** The record's props as the copy left them (a create: every prop). */
  after: { [key: string]: JsonValue };
  /** The record's props before the copy's change, for the parts it names (a gear list's lines are laid on as adds and removes). */
  before: { [key: string]: JsonValue };
}

export interface UpdateMark {
  record_id: string;
  field: string | null;
  part: string | null;
  /**
   * A mark's: the update's value, null when it held null, and absent when it held none (L6), so Take the director's puts
   * back exactly that. A look's: what the copy did (UpdateLookOp), always there.
   */
  theirs?: JsonValue;
  group: string;
  /**
   * For a mark first set on a fresh replay (N2: one replaying what D.4c never sent of a change the project already has, so
   * not linked to it): that change's group, the copy's own step before the update, where its value before is read.
   */
  original?: string;
}

const isObject = (value: unknown): value is { [key: string]: JsonValue } => typeof value === 'object' && value !== null && !Array.isArray(value);

/** A look's op, read clean; null when out of shape. */
export function lookOp(value: JsonValue): UpdateLookOp | null {
  if (!isObject(value)) return null;
  const { kind, type, parent_id, sort_key, parts, after, before } = value;
  if (kind !== 'create' && kind !== 'update' && kind !== 'trash') return null;
  if (typeof type !== 'string' || typeof sort_key !== 'string' || !(parent_id === null || isCopyId(parent_id))) return null;
  if (!Array.isArray(parts) || !parts.every((p) => typeof p === 'string') || !isObject(after) || !isObject(before)) return null;
  return { kind, type, parent_id, sort_key, parts: parts.filter((p): p is string => typeof p === 'string'), after, before };
}

/** One entry, rebuilt clean; null when out of shape. */
function markOf(value: unknown): UpdateMark | null {
  if (!isObject(value)) return null;
  const { record_id, field, part, theirs, group, original } = value;
  if (!(original === undefined || isCopyId(original))) return null;
  if (!isCopyId(record_id) || !isCopyId(group)) return null;
  if (!(field === null || (typeof field === 'string' && field.length > 0 && field.length <= 100))) return null;
  if (!(part === null || (typeof part === 'string' && part.length > 0 && part.length <= 200))) return null;
  if (field === null) {
    if (typeof part !== 'string' || !(LOOK_WHYS as readonly string[]).includes(part) || theirs === undefined || lookOp(theirs) === null) return null;
  }
  return { record_id, field, part, ...(theirs === undefined ? {} : { theirs }), group, ...(original === undefined ? {} : { original }) };
}

/** The stored row, read: every entry in shape, at most MAX_UPDATE_MARKS; none for no row or one that can't be read. */
export function readUpdateMarks(raw: unknown): UpdateMark[] {
  if (typeof raw !== 'string' || raw.length > MAX_UPDATE_MARKS_LENGTH) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const out: UpdateMark[] = [];
  for (const entry of parsed.slice(0, MAX_UPDATE_MARKS)) {
    const mark = markOf(entry);
    if (mark) out.push(mark);
  }
  return out;
}

/** Whether an entry is a change that needs a look (else a mark). */
export const isLook = (mark: UpdateMark): boolean => mark.field === null;

/** The same entry: by record, field and part, and its group. */
/**
 * The same entry: a field mark by its record, field and part (one a field, whichever replay it is read against now: N6
 * moves it back when its replay is undone); a change to look at by those and its group.
 */
export const sameMark = (a: UpdateMark, b: UpdateMark): boolean =>
  a.record_id === b.record_id && a.field === b.field && a.part === b.part && (a.field !== null || a.group === b.group);
