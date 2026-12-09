import { projectStore } from '../../app/projectStore';
import type { DepartmentStatuses } from '../../core/model/departmentStatus';
import { departmentStatusEdit } from '../../core/ops/departmentStatusEdits';

/**
 * A department status edit on a frame (polish 6), from the inspector or a department's workspace (3.6a): worked out
 * from the frame as it is when the edit lands, as custom fields are, so two quick ticks both stay. Null changes nothing.
 * The edit itself is core's (departmentStatusEdit, D.4d), so an applied copy's change makes the same one.
 */
export function editDepartmentStatus(shotId: string, edit: (now: DepartmentStatuses) => DepartmentStatuses | null): void {
  void projectStore.getState().applyWith((now) => ({ changes: departmentStatusEdit(now, shotId, edit) }));
}
