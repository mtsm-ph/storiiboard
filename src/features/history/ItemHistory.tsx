import { useRef } from 'react';
import { localDateTime } from '../../app/format';
import type { PlanUnit } from '../../core/model/length';
import type { JsonValue, SbdRecord } from '../../core/model/record';
import type { LoggedOp } from '../../core/ops/ops';
import { Button } from '../../ui/Button';
import { cx } from '../../ui/cx';
import { canPutBack, putBackChange } from './putBack';
import { changeLabel, changeText, frameRows, isMono, who, type FieldChange } from './summary';
import { t, type MessageKey } from '../../core/i18n';

// One item's own history (1.22): a frame, a scene or a note, every change to it newest first, field by field, each
// with its old value to put back. Values show in full, line breaks and all: an old action or dialogue is read here
// before it goes back over the one there now, so it's never cut short (a step's one-line summary is).

/**
 * Every change to one item, newest first. `title` names it in a sentence ("frame 4A", "scene SC 05", "this note");
 * `places` names a location, a shoot day or a setup by its id, as the board has it now (summary.ts, namedById).
 */
export function ItemHistory({
  item,
  title,
  ops,
  places,
  unit,
  busy = false,
  barredThrough = 0,
  problem = () => null,
  onPutBack,
}: {
  item: SbdRecord;
  title: string;
  ops: readonly LoggedOp[];
  places: (id: string) => string | null;
  /** A plan's lengths in this unit (the setting as the tile reads it); the setting at the moment when not given. */
  unit?: PlanUnit;
  /** A Restore to here is running: Put back takes no clicks until it lands (the tile ignores them too). */
  busy?: boolean;
  /**
   * A department's copy's latest update taken (D.6b): no old value from a write at or before this op is put back, as no
   * Restore goes before it (the update rewrote those records outside History).
   */
  barredThrough?: number;
  /**
   * Why an old value can't go back as the project is now (putBackProblem: a focal length outside the frame's lens's
   * range), or null: a row it would refuse offers no Put back.
   */
  problem?: (recordId: string, field: FieldChange) => string | null;
  /** `seq`: the write the old value is from. */
  onPutBack: (recordId: string, field: FieldChange, seq: number) => Promise<boolean>;
}) {
  const table = useRef<HTMLTableElement>(null);
  const rows = frameRows(ops, item.id);
  if (rows.length === 0) return <p className="p-3 text-[13px] text-text-muted">{t('history.noChangesTo', { title })}</p>;
  const putBack = (recordId: string, field: FieldChange, seq: number) => {
    void onPutBack(recordId, field, seq).then(() => {
      // The pressed button goes once its value is back: focus stays on the table rather than falling out of the
      // window, so the next Tab reaches the rows again.
      requestAnimationFrame(() => {
        if (document.activeElement === document.body || document.activeElement === null) table.current?.focus();
      });
    });
  };
  // A scene keeps its location and its room (6.2a) by id, and a frame its shoot day (3.7) and its setup (6.0), which mean
  // nothing to a person.
  const named: Readonly<Record<'location_id' | 'shoot_day_id' | 'setup_id' | 'room_id', MessageKey>> = {
    location_id: 'history.aLocation',
    shoot_day_id: 'history.aShootDay',
    setup_id: 'history.aSetup',
    room_id: 'history.aRoom',
  };
  const value = (field: FieldChange, v: JsonValue | undefined): string =>
    field.key === undefined && Object.hasOwn(named, field.prop) && typeof v === 'string' && v !== ''
      ? (places(v) ?? t(named[field.prop as keyof typeof named]))
      : changeText(field, v, unit);
  return (
    <table ref={table} tabIndex={-1} aria-busy={busy} className="w-full border-collapse text-[12px]">
      <caption className="sr-only">{t('history.changesTo', { title })}</caption>
      <thead>
        <tr className="border-b border-border">
          {[t('history.col.change'), t('history.col.before'), t('history.col.after'), t('history.col.who'), t('history.col.when'), ''].map((head) => (
            <th key={head} scope="col" className="sb-label px-2 py-1.5 text-left font-normal text-text-muted">
              {head === '' ? <span className="sr-only">{t('itemHistory.putBack')}</span> : head}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map(({ key, op, change, field }) => {
          const mono = field !== null && field.key === undefined && isMono(field.prop);
          // Offered only where it would change something (the value already there is no step to take), and the item can
          // take it now.
          const offered = field !== null && op.seq > barredThrough && canPutBack(item.type, field) && putBackChange(item, field) !== null && problem(op.recordId, field) === null;
          const cell = cx('px-2 py-1.5 align-top whitespace-pre-wrap wrap-anywhere', mono && 'font-mono');
          return (
            <tr key={key} className="border-b border-border">
              <td className="px-2 py-1.5 align-top">{change}</td>
              <td className={cell}>{field ? value(field, field.before) : ''}</td>
              <td className={cell}>{field ? value(field, field.after) : ''}</td>
              {/* An edit from before names were kept has none: a dash, so the column still reads as one. */}
              <td className="px-2 py-1.5 align-top wrap-anywhere">{who(op.author) || '—'}</td>
              <td className="px-2 py-1.5 align-top font-mono whitespace-nowrap">{localDateTime(new Date(op.timestamp))}</td>
              <td className="px-2 py-1 text-right align-top">
                {offered && (
                  <Button
                    aria-label={t('history.putBackLabel', { field: changeLabel(field), value: value(field, field.before) })}
                    aria-disabled={busy || undefined}
                    onClick={() => {
                      putBack(op.recordId, field, op.seq);
                    }}
                  >
                    {t('itemHistory.putBack')}
                  </Button>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
