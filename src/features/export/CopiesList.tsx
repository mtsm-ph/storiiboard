import { confirmForGood } from '../../app/ask';
import { formatDate, t, tn } from '../../core/i18n';
import { copyMaker } from '../../core/model/copyEntry';
import { isUpdatable, type CopyRow } from '../../core/model/copyUpdate';
import type { SbdRecord } from '../../core/model/record';
import { Button } from '../../ui/Button';
import { rowDepartments } from './copyRevoke';

// The project's copies in the Department copy… window (D.6a): each with its departments, when it was made and by whom,
// and whether it was revoked; Update copy… on one made and not revoked, Revoke on one not revoked. Read from the project's
// own `copies` row (listedCopies), never from a copy's file; the rows hold no key.

/** The list as read: not yet, one this version can't read, or the copies. */
export type CopiesShown = null | 'unreadable' | readonly CopyRow[];

const when = (at: string): string => formatDate(new Date(at), { dateStyle: 'medium', timeStyle: 'short' });

export function CopiesList({
  rows,
  records,
  projectId,
  disabled,
  updateOff = null,
  onUpdate,
  onRevoke,
}: {
  rows: CopiesShown;
  records: Readonly<Record<string, SbdRecord>>;
  projectId: string;
  disabled: boolean;
  /** Why Update copy… is off here (D.6b: a twin of the project), or null. Said once, and the button takes no press. */
  updateOff?: string | null;
  onUpdate: (row: CopyRow) => void;
  onRevoke: (row: CopyRow) => void;
}) {
  return (
    <section aria-labelledby="department-copy-copies" className="flex flex-col gap-2 border-[1.5px] border-text p-3" data-department-copies="">
      <h3 id="department-copy-copies" className="sb-label">
        {t('departmentCopy.copies')}
      </h3>
      {updateOff !== null && (
        <p id="department-copy-update-off" className="text-[12px]" data-copy-update-off="">
          {updateOff}
        </p>
      )}
      {rows === null ? null : rows === 'unreadable' ? (
        <p className="text-[13px]">{t('departmentCopy.copiesUnreadable')}</p>
      ) : rows.length === 0 ? (
        <p className="text-[13px]">{t('departmentCopy.noCopies')}</p>
      ) : (
        <ul aria-labelledby="department-copy-copies" className="flex flex-col gap-2 text-[13px]">
          {rows.map((row) => {
            const departments = rowDepartments(row);
            // Who made it, by name from the project's people; "someone" when the person is gone or was never named.
            const person = copyMaker(records, projectId, { made_by: row.madeBy }) ?? t('departmentCopy.someone');
            const made = row.madeAt !== null ? t('departmentCopy.copyMade', { departments, date: when(row.madeAt), person }) : t('departmentCopy.copyMadeUndated', { departments, person });
            const state = row.revoked
              ? row.revokedAt !== null
                ? t('departmentCopy.revokedAt', { date: when(row.revokedAt) })
                : t('departmentCopy.revoked')
              : !row.made
                ? t('departmentCopy.notMade')
                : row.updates > 0
                  ? tn('departmentCopy.updates', row.updates)
                  : null;
            const described = `department-copy-row-${row.copyId}`;
            return (
              <li key={row.copyId} className="flex flex-wrap items-center gap-2" data-copy-row={row.copyId} data-copy-revoked={row.revoked ? '' : undefined}>
                <span id={described} className="min-w-0 flex-1">
                  {made}
                  {state !== null && (
                    <>
                      {' · '}
                      <span className={row.revoked ? 'font-semibold' : undefined} data-copy-state="">
                        {state}
                      </span>
                    </>
                  )}
                </span>
                {isUpdatable(row) && (
                  <Button
                    aria-describedby={updateOff !== null ? `${described} department-copy-update-off` : described}
                    disabled={disabled}
                    // Off in a twin (D.6b), but still reachable, so its reason is read with it.
                    aria-disabled={updateOff !== null || undefined}
                    onClick={() => {
                      if (updateOff === null) onUpdate(row);
                    }}
                  >
                    {t('departmentCopy.update')}
                  </Button>
                )}
                {!row.revoked && (
                  <Button variant="warning" aria-describedby={described} disabled={disabled} onClick={() => {
                      onRevoke(row);
                    }}>
                    {t('departmentCopy.revoke')}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** Revoke's question: asked first, since a revoke is never undone. */
export function confirmRevoke(row: CopyRow): Promise<boolean> {
  const departments = rowDepartments(row);
  return confirmForGood(t('departmentCopy.revokeTitle', { departments }), t('departmentCopy.revokeText'), t('departmentCopy.revokeConfirm'));
}
