import { list, localizeError, t } from '../../core/i18n';
import type { CopyRow } from '../../core/model/copyUpdate';
import { DEPARTMENT_LABELS } from '../../core/model/department';
import type { ProjectFile } from '../../core/storage/driver';
import { revokeCopy } from '../../core/storage/departmentCopy';

// Revoke in the Department copy… window (D.6a), once the person has said yes: the project's entry for the copy is marked
// (revokeCopy, never an op), and what happened is said in the window's own words, never an export's.

/** A copy's departments in the language in use: "Wardrobe and Art". */
export const rowDepartments = (row: Pick<CopyRow, 'departments'>): string => list(row.departments.map((d) => DEPARTMENT_LABELS[d]));

/** What a revoke did: the line to show, or why it didn't. */
export type RevokeSaid = { ok: true; said: string } | { ok: false; failed: string };

/** Revokes a listed copy and says what happened; never throws. */
export async function revokeListed(file: ProjectFile, row: Pick<CopyRow, 'copyId' | 'departments'>, now: Date): Promise<RevokeSaid> {
  const departments = rowDepartments(row);
  try {
    // False: the list no longer holds the copy, or can't be read; nothing was written.
    if (!(await revokeCopy(file, row.copyId, now))) return { ok: false, failed: t('departmentCopy.revokeFailed', { departments }) };
    return { ok: true, said: t('departmentCopy.revokedDone', { departments }) };
  } catch (error) {
    return { ok: false, failed: localizeError(error instanceof Error ? error.message : String(error)) };
  }
}
