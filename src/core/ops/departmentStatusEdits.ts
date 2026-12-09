import { departmentStatusChange, departmentStatuses, statusIn, withNote, withState, type DepartmentStatuses } from '../model/departmentStatus';
import type { OWN_TICKS } from '../model/suggestionScope';
import type { SbdRecord } from '../model/record';
import type { Change } from './ops';

// A frame's department status, as the Inspector and a department's workspace tick it (polish 6, 3.6a). In core since D.4d
// (moved from src/features/storyboard/departmentEdit.ts, unchanged), so a department copy's change, applied from the
// review screen, ticks Working on it and Done with the very edit a person makes by hand.

type Records = Readonly<Record<string, SbdRecord>>;

/**
 * The edit that stores a frame's statuses as `edit` leaves them, worked out from the frame as it is now; [] for a frame
 * that isn't there, or an edit that gives null.
 */
export function departmentStatusEdit(records: Records, shotId: string, edit: (now: DepartmentStatuses) => DepartmentStatuses | null): Change[] {
  const current = Object.hasOwn(records, shotId) ? records[shotId] : undefined;
  const next = current ? edit(departmentStatuses(current.props)) : null;
  return current && next ? [{ kind: 'update', id: shotId, ...departmentStatusChange(next) }] : [];
}

/**
 * One department's Working on it or Done on a live frame turned on or off, as one tick in the Inspector does it; [] when
 * it already reads so. Every other entry and Priority stay as they are.
 */
export function frameTickChange(records: Records, shotId: string, department: string, tick: (typeof OWN_TICKS)[number], on: boolean): Change[] {
  const shot = Object.hasOwn(records, shotId) ? records[shotId] : undefined;
  if (shot?.type !== 'shot' || shot.trashedAt !== null) return [];
  return departmentStatusEdit(records, shotId, (now) => (statusIn(now, department)[tick] === on ? null : withState(now, department, tick, on)));
}

/**
 * One department's note on a live frame set to `text` as typed in the Inspector (D.3d): trimmed, cut to the bound, ''
 * taking it off; [] when it already reads so. Every other entry, the department's ticks and Priority stay as they are.
 */
export function frameNoteChange(records: Records, shotId: string, department: string, text: string): Change[] {
  const shot = Object.hasOwn(records, shotId) ? records[shotId] : undefined;
  if (shot?.type !== 'shot' || shot.trashedAt !== null) return [];
  return departmentStatusEdit(records, shotId, (now) => withNote(now, department, text));
}
