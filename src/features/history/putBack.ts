import { frameLens, rangeMessage } from '../../core/model/cameraGear';
import { customFieldsOf, hiddenFieldNames, withField, withoutField } from '../../core/model/customFields';
import type { JsonValue, SbdRecord } from '../../core/model/record';
import { BEFORE_UPDATE_TAKEN, opsBeforeUpdate, type Change } from '../../core/ops/ops';
import { localizeError } from '../../core/i18n';
import type { ProjectFile } from '../../core/storage/driver';
import type { ProjectState } from '../../app/projectStore';
import type { FieldChange } from './summary';

// Put back (1.22): an old value from an item's own history set again, as one step. Only the fields a person sets by
// hand go back on their own; numbers, pictures and framing the board keeps in step, so Restore to here is the way
// back for those. A scene's location is kept by id, and the location it named may be in the Trash or gone for good
// since, so it goes back only with Restore to here too.

/** Fields a person sets by hand, by kind of item, so an old value can go back on its own without leaving the board inconsistent. */
const PUTTABLE: Readonly<Partial<Record<SbdRecord['type'], ReadonlySet<string>>>> = {
  // Not department status (polish 6): an approval is a sign-off with a name and a time, never one to put back by hand.
  // Not the older departments list either: a frame reads its status now, so putting the list back would change nothing.
  shot: new Set(['title', 'size', 'lens_mm', 't_stop', 'support', 'height', 'move', 'status', 'action', 'dialogue', 'custom']),
  scene: new Set(['name', 'int_ext', 'day_night', 'page_eighths']),
  note: new Set(['text']),
};

// A frame's own empty and unset fields read the same in the inspector and in History (`—`), so neither is put back
// over the other: an empty text, say.
const blank = (v: JsonValue | undefined) => (v === undefined || v === '' ? null : v);
const same = (a: JsonValue | undefined, b: JsonValue | undefined) => JSON.stringify(blank(a)) === JSON.stringify(blank(b));

/** Whether this change's old value can be put back by hand on this kind of item. A custom field holding more than text never is (1.19). */
export function canPutBack(type: SbdRecord['type'], field: FieldChange): boolean {
  if (!PUTTABLE[type]?.has(field.prop)) return false;
  return field.key === undefined || field.before === undefined || typeof field.before === 'string';
}

/**
 * The update that puts `field`'s old value back on the record as it is now, or null when there's nothing to do: the
 * value is already there (an empty step in History helps no one), or it can't go back by hand. A custom field goes
 * back on its own, so the frame's other custom fields stay as they are now.
 */
export function putBackChange(record: SbdRecord | undefined, field: FieldChange): Change | null {
  if (!record || !canPutBack(record.type, field)) return null;
  const { key, before } = field;
  if (key !== undefined) {
    // Something this version can't show sits under that name now: never written over (1.19).
    if (hiddenFieldNames(record.props).includes(key)) return null;
    // Exact here: a field emptied and a field taken off read apart ("—", "no field"), so neither stands for the other.
    if (customFieldsOf(record.props)[key] === before) return null;
    return { kind: 'update', id: record.id, ...(typeof before === 'string' ? withField(record.props, key, before) : withoutField(record.props, key)) };
  }
  if (same(record.props[field.prop], before)) return null;
  return { kind: 'update', id: record.id, ...(before === undefined ? { unset: [field.prop] } : { set: { [field.prop]: before } }) };
}

/**
 * Why an old value can't go back on the item as the project is now, in the words the Inspector uses; null when it can.
 * A frame's focal length must sit inside its picked lens's range (6.1), and a frame with a lens picked always has one,
 * so an old `lens_mm` outside the range, or none at all, is refused while that lens is picked.
 */
export function putBackProblem(records: Readonly<Record<string, SbdRecord>>, recordId: string, field: FieldChange): string | null {
  const record = records[recordId];
  if (record?.type !== 'shot' || field.prop !== 'lens_mm' || field.key !== undefined) return null;
  const range = frameLens(records, record)?.fields.range;
  if (!range) return null;
  const mm = field.before;
  return typeof mm === 'number' && mm >= range.min && mm <= range.max ? null : rangeMessage(range);
}

/**
 * Put back as the History tile runs it: worked out from the item as it is when the edit's turn comes, so an edit
 * queued just before isn't undone by it, and refused (no step written) when the item can't take the value then: the
 * Put back button isn't offered for such a row, but the lens's range can change between showing it and the press.
 * `done` is whether the edit went through, `changed` whether it wrote a step, `problem` why it was refused.
 */
export async function putBackStep(
  applyWith: ProjectState['applyWith'],
  recordId: string,
  field: FieldChange,
  /** The write the old value is from (D.6b): one at or before a copy's latest update taken is never put back. */
  from?: { file: ProjectFile; seq: number },
): Promise<{ done: boolean; changed: boolean; problem: string | null }> {
  // Set inside the edit's callback, so read through a box: the compiler can't follow it there.
  const out: { changed: boolean; problem: string | null } = { changed: false, problem: null };
  const done = await applyWith(async (now) => {
    // Read at the edit's turn: the update rewrote that record outside History, so its old values are past reach.
    if (from && from.seq <= (await opsBeforeUpdate(from.file))) {
      out.problem = localizeError(BEFORE_UPDATE_TAKEN);
      return { changes: [] };
    }
    out.problem = putBackProblem(now, recordId, field);
    const change = out.problem === null ? putBackChange(now[recordId], field) : null;
    out.changed = change !== null;
    return { changes: change ? [change] : [] };
  });
  return { done, changed: out.changed && done, problem: out.problem };
}
