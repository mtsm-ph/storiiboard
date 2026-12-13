import { ask, confirmForGood } from '../../app/ask';
import { formatDate, t, tn } from '../../core/i18n';
import { copyMaker } from '../../core/model/copyEntry';
import { isUpdatable, type CopyRow } from '../../core/model/copyUpdate';
import type { SbdRecord } from '../../core/model/record';
import { Button } from '../../ui/Button';
import { rowDepartments } from './copyRevoke';

// The project's copies in the Department copy… window (D.6a): each with its departments, when it was made and by whom,
// and whether it was revoked; Update copy… on one made and not revoked, Revoke on one not revoked. Read from the project's
// own `copies` row (listedCopies), never from a copy's file; the rows hold no key. D.5b: Trust this copy… and Stop
// trusting on one made and not revoked, only in the complete project (`canTrust`), and "Trusted" on one that reads so.

/** The list as read: not yet, one this version can't read, or the copies. */
export type CopiesShown = null | 'unreadable' | readonly CopyRow[];

const when = (at: string): string => formatDate(new Date(at), { dateStyle: 'medium', timeStyle: 'short' });

export function CopiesList({
  rows,
  records,
  projectId,
  disabled,
  updateOff = null,
  updateOffRows,
  trusted = new Set(),
  canTrust = false,
  onUpdate,
  onRevoke,
  onTrust = () => undefined,
  onAdopt,
}: {
  rows: CopiesShown;
  records: Readonly<Record<string, SbdRecord>>;
  projectId: string;
  disabled: boolean;
  /** Why Update copy… is off here (D.6b: a twin of the project), or null. Said once, and the button takes no press. */
  updateOff?: string | null;
  /** The rows Update copy… is off for (D.6b's additions: their entries name another file); every row when absent. */
  updateOffRows?: ReadonlySet<string>;
  onUpdate: (row: CopyRow) => void;
  onRevoke: (row: CopyRow) => void;
  /** The copies that read as trusted (D.5b), by id. */
  trusted?: ReadonlySet<string>;
  /** Whether this file may trust a copy: the complete project, never a twin of it or a department's copy. */
  canTrust?: boolean;
  /** Trust this copy… (true) or Stop trusting (false). */
  onTrust?: (row: CopyRow, trusted: boolean) => void;
  /** Update copies from this file… (D.6b's additions): offered where the list names another file. */
  onAdopt?: (() => void) | undefined;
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
      {updateOff !== null && onAdopt !== undefined && (
        <div>
          <Button aria-describedby="department-copy-update-off" disabled={disabled} onClick={onAdopt} data-copy-adopt="">
            {t('departmentCopy.adopt')}
          </Button>
        </div>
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
            const isTrusted = !row.revoked && trusted.has(row.copyId);
            const off = updateOff !== null && (updateOffRows === undefined || updateOffRows.has(row.copyId));
            return (
              <li
                key={row.copyId}
                className="flex flex-wrap items-center gap-2"
                data-copy-row={row.copyId}
                data-copy-revoked={row.revoked ? '' : undefined}
                data-copy-trusted={isTrusted ? '' : undefined}
              >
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
                  {isTrusted && (
                    <>
                      {' · '}
                      <span className="font-semibold" data-copy-trust-state="">
                        {t('departmentCopy.trusted')}
                      </span>
                    </>
                  )}
                </span>
                {canTrust && row.made && !row.revoked && (
                  <Button
                    aria-describedby={described}
                    disabled={disabled}
                    onClick={() => {
                      onTrust(row, !isTrusted);
                    }}
                  >
                    {isTrusted ? t('departmentCopy.stopTrusting') : t('departmentCopy.trust')}
                  </Button>
                )}
                {isUpdatable(row) && (
                  <Button
                    aria-describedby={off ? `${described} department-copy-update-off` : described}
                    disabled={disabled}
                    // Off for a row whose entry names another file (D.6b's additions), but still reachable, so its reason is read with it.
                    aria-disabled={off || undefined}
                    onClick={() => {
                      if (!off) onUpdate(row);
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

/**
 * Trust this copy…'s question (D.5b), in plain words: what trust lets anyone holding the copy do, that an update keeps it,
 * and that changes already waiting aren't applied by it. Stop trusting asks too, saying what changes.
 */
export async function confirmTrust(row: CopyRow, trusted: boolean): Promise<boolean> {
  const departments = rowDepartments(row);
  const answer = await ask({
    title: t(trusted ? 'departmentCopy.trustTitle' : 'departmentCopy.stopTrustingTitle', { departments }),
    text: trusted ? t('departmentCopy.trustText', { departments }) : t('departmentCopy.stopTrustingText'),
    choices: [
      { id: 'cancel', label: t('common.cancel') },
      { id: 'act', label: t(trusted ? 'departmentCopy.trustConfirm' : 'departmentCopy.stopTrustingConfirm'), variant: 'primary' },
    ],
    cancel: 'cancel',
  });
  return answer === 'act';
}

/**
 * The one question (D.6b's additions), in plain words: what may go wrong when a file that isn't the one the copies are
 * updated from starts updating them, and that Yes takes trust off every copy.
 */
export async function confirmAdopt(): Promise<boolean> {
  const answer = await ask({
    title: t('departmentCopy.adoptTitle'),
    text: t('departmentCopy.adoptText'),
    choices: [
      { id: 'cancel', label: t('common.cancel') },
      { id: 'act', label: t('departmentCopy.adoptConfirm'), variant: 'primary' },
    ],
    cancel: 'cancel',
  });
  return answer === 'act';
}

/** Revoke's question: asked first, since a revoke is never undone. */
export function confirmRevoke(row: CopyRow): Promise<boolean> {
  const departments = rowDepartments(row);
  return confirmForGood(t('departmentCopy.revokeTitle', { departments }), t('departmentCopy.revokeText'), t('departmentCopy.revokeConfirm'));
}
