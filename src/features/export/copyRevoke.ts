import { list, localizeError, t } from '../../core/i18n';
import { copyRows, type CopyRow } from '../../core/model/copyUpdate';
import { DEPARTMENT_LABELS } from '../../core/model/department';
import { CHANGED_ON_DISK, type ProjectFile } from '../../core/storage/driver';
import { COPIES_FULL_NO_REVOKE, copiesOf, revokeCopy } from '../../core/storage/departmentCopy';

// Revoke in the Department copy… window (D.6a), once the person has said yes: the project's entry for the copy is marked
// (revokeCopy, never an op), and what happened is said in the window's own words, never an export's.

/** A copy's departments in the language in use: "Wardrobe and Art". */
export const rowDepartments = (row: Pick<CopyRow, 'departments'>): string => list(row.departments.map((d) => DEPARTMENT_LABELS[d]));

/** What a revoke did: the line to show, or why it didn't. */
export type RevokeSaid = { ok: true; said: string } | { ok: false; failed: string };

/** Revokes a listed copy and says what happened; never throws. */
export async function revokeListed(file: ProjectFile, row: Pick<CopyRow, 'copyId' | 'departments'>, now: Date): Promise<RevokeSaid> {
  const departments = rowDepartments(row);
  let revoked: boolean;
  try {
    revoked = await revokeCopy(file, row.copyId, now);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // A full list and a file a sync replaced keep their own words. Anything else the revoke threw (History's clock that
    // couldn't be read, C4 review, or a write refused, perhaps after it landed) is said in the window's words, never a
    // database's.
    if (message === COPIES_FULL_NO_REVOKE || message === CHANGED_ON_DISK) return { ok: false, failed: localizeError(message) };
    return { ok: false, failed: t('departmentCopy.revokeError') };
  }
  try {
    // False: nothing was written, as the list can't be read (its own words, L15) or no longer holds the copy.
    if (!revoked) {
      const unreadable = (await copiesOf(file)).kind === 'unreadable';
      return { ok: false, failed: unreadable ? t('departmentCopy.revokeUnreadable', { departments }) : t('departmentCopy.revokeFailed', { departments }) };
    }
    return { ok: true, said: t('departmentCopy.revokedDone', { departments }) };
  } catch {
    // The list couldn't be read again to say why: the window's words, never the database's text.
    return { ok: false, failed: t('departmentCopy.revokeError') };
  }
}

/**
 * Why Trust this copy… or Stop trusting wrote nothing (D.5b review, 3), read from the list again as an update's
 * reservation does: a copy still listed, made and not revoked, being trusted, was held back only by the room the list
 * keeps for every revoke, so the list is full; anything else changed meanwhile.
 */
export async function trustRefusedWords(file: ProjectFile, row: Pick<CopyRow, 'copyId' | 'departments'>, trusting: boolean): Promise<string> {
  const departments = rowDepartments(row);
  const read = await copiesOf(file).catch(() => null);
  const now = read === null ? undefined : copyRows(read).find((listed) => listed.copyId === row.copyId);
  if (trusting && now !== undefined && now.made && !now.revoked) return t('departmentCopy.trustFull', { departments });
  return t('departmentCopy.trustNotWritten', { departments });
}
