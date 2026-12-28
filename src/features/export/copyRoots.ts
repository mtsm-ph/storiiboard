import { projectStore } from '../../app/projectStore';
import { t } from '../../core/i18n';
import { DEPARTMENT_LABELS, type Department } from '../../core/model/department';
import { copyRoot, missingRoots } from '../../core/ops/sharingEdits';

/** The roots a copy's run made, and those it brought back from the Trash. */
export interface CopyRoots {
  made: Department[];
  restored: Department[];
}

/**
 * Makes the roots a copy or an update needs (D.7): each department of it without a live root folder gets one in the
 * project, a step of its own (one ⌘Z each, a `copy_root` group: History says it was made for a copy), before the copy
 * is written, so the copy carries its roots and never makes
 * one. One in the Trash is brought back rather than made twice. A root the store doesn't write (a refusal it has said,
 * a project closed meanwhile) stops the copy: it throws, saying which, and nothing more is written (review L5).
 */
export async function makeCopyRoots(projectId: string, departments: readonly Department[]): Promise<CopyRoots> {
  const out: CopyRoots = { made: [], restored: [] };
  for (const department of missingRoots(projectStore.getState().records, projectId, departments)) {
    const how = { restored: false };
    const done = await projectStore.getState().applyWith((now) => {
      const changes = copyRoot(now, projectId, department);
      how.restored = changes.some((change) => change.kind === 'restore');
      return { changes, groupKind: 'copy_root' as const };
    });
    if (!done || missingRoots(projectStore.getState().records, projectId, [department]).length > 0) {
      throw new Error(t('departmentCopy.rootRefused', { department: DEPARTMENT_LABELS[department] }));
    }
    (how.restored ? out.restored : out.made).push(department);
  }
  return out;
}
