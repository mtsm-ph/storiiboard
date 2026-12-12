import { useEffect, useState } from 'react';
import { NoticeBar } from '../../app/NoticeBar';
import { projectStore, useProject } from '../../app/projectStore';
import { t } from '../../core/i18n';
import { DEPARTMENT_LABELS, isDepartment } from '../../core/model/department';
import { DEPARTMENT_STATE_LABELS } from '../../core/model/departmentStatus';
import type { JsonValue, SbdRecord } from '../../core/model/record';
import { sceneLabel } from '../../core/model/storyboard';
import { lookChanges, PLACE, STATUS, TRASH } from '../../core/model/takeUpdate';
import { isLook, LOOK_WHYS, lookOp, type UpdateLookOp, type UpdateLookWhy, type UpdateMark } from '../../core/model/updateMarks';
import { liveMarks } from '../../core/storage/updateState';
import { Button } from '../../ui/Button';
import { InAppWindow } from '../../ui/InAppWindow';
import { changeLabel, changeText } from '../history/summary';
import { closeUpdateReview, decideMark, dismissMark, useUpdateReview } from './takeUpdate';

// After the update… (D.6b), in a department's copy: what taking an update left for the person to decide. Fields the
// director also changed, each with the update's value: Keep mine takes the mark off, Take the director's writes theirs as
// an edit. Changes that need a look, each with why: Write mine anyway (an edit, offered when it can be written as the
// copy is now) or Drop. Values the History never shows (a phone, an address) aren't shown here either.

const text = (value: JsonValue | undefined): string => (typeof value === 'string' ? value : '');

/** Why a change needs a look, in words. */
const WHY: Readonly<Record<UpdateLookWhy, () => string>> = {
  gone: () => t('updateReview.why.gone'),
  trashed: () => t('updateReview.why.trashed'),
  not_own: () => t('updateReview.why.not_own'),
  parent: () => t('updateReview.why.parent'),
  exists: () => t('updateReview.why.exists'),
  moved: () => t('updateReview.why.moved'),
  made_trashed: () => t('updateReview.why.made_trashed'),
  retyped: () => t('updateReview.why.retyped'),
};

/** What the copy did, in words. */
const KIND: Readonly<Record<UpdateLookOp['kind'], () => string>> = {
  create: () => t('updateReview.kind.create'),
  update: () => t('updateReview.kind.update'),
  trash: () => t('updateReview.kind.trash'),
};

/** A record as the list names it: a frame by its scene and number, anything else by its name. */
function recordName(records: Readonly<Record<string, SbdRecord>>, id: string, type?: string, props?: Readonly<Record<string, JsonValue>>): string {
  const record = records[id];
  const kind = record?.type ?? type;
  const own = record?.props ?? props ?? {};
  if (kind === 'shot') {
    const scene = record?.parentId ? records[record.parentId] : undefined;
    const sceneNumber = text(scene?.props.number);
    return [sceneNumber === '' ? '' : sceneLabel(sceneNumber), text(own.number)].filter((part) => part !== '').join(' · ') || t('updateReview.item');
  }
  return text(own.name) || text(own.title) || text(own.date) || t('updateReview.item');
}

/** A part's name: a frame's own entry by its department and tick, anything else as History names the field. */
function partName(field: string, part: string | null): string {
  if (field === STATUS && part !== null) {
    const dot = part.lastIndexOf('.');
    const department = part.slice(0, dot);
    const key = part.slice(dot + 1);
    const tick = key === 'working' || key === 'done' || key === 'priority' || key === 'seen' ? DEPARTMENT_STATE_LABELS[key] : t('updateReview.note');
    return `${isDepartment(department) ? DEPARTMENT_LABELS[department] : department}: ${tick}`;
  }
  if (field === PLACE) return t('updateReview.place');
  if (field === TRASH) return t('updateReview.trash');
  return changeLabel({ prop: field, before: undefined, after: undefined });
}

/** A value as the list shows it: a tick on or off, anything else as History shows it in full. */
function valueOf(field: string, part: string | null, value: JsonValue | undefined): string {
  if (field === STATUS && part !== null) {
    if (part.endsWith('.note')) return typeof value === 'string' && value !== '' ? value : t('updateReview.empty');
    return value === true ? t('updateReview.on') : t('updateReview.off');
  }
  return changeText({ prop: field, before: value, after: value }, value === null ? undefined : value);
}

/** Mounted at the shell's root: the window while it's up. */
export function UpdateReviewHost() {
  const open = useUpdateReview((s) => s.open);
  if (!open) return null;
  return <UpdateReview />;
}

function UpdateReview() {
  const project = useProject((s) => s.project);
  const records = useProject((s) => s.records);
  const read = useUpdateReview((s) => s.read);
  const [marks, setMarks] = useState<UpdateMark[] | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!project) return;
    let live = true;
    void liveMarks(project.file, projectStore.getState().records)
      .then((found) => {
        if (live) setMarks(found.marks);
      })
      .catch(() => {
        if (live) setMarks([]);
      });
    return () => {
      live = false;
    };
  }, [project, records, read]);
  if (!project) return null;
  const run = (work: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    void work().finally(() => {
      setBusy(false);
    });
  };
  const fields = (marks ?? []).filter((m) => !isLook(m));
  const looks = (marks ?? []).filter(isLook);
  return (
    <InAppWindow title={t('updateReview.title')} onClose={closeUpdateReview} width={560} closeLabel={t('window.closePlain')}>
      {/* What the take said, read here: everything behind the window is out of reach. */}
      <NoticeBar />
      <div className="flex flex-col gap-4 p-4 text-[13px]" data-update-review="">
        {marks !== null && fields.length === 0 && looks.length === 0 && <p>{t('updateReview.nothing')}</p>}
        {fields.length > 0 && (
          <section aria-labelledby="update-review-marks" className="flex flex-col gap-2">
            <h3 id="update-review-marks" className="sb-label">
              {t('updateReview.marks')}
            </h3>
            <ul aria-labelledby="update-review-marks" className="flex flex-col gap-2">
              {fields.map((mark) => {
                const field = mark.field ?? '';
                const what = `${recordName(records, mark.record_id)} · ${partName(field, mark.part)}`;
                const record = records[mark.record_id];
                const mine = field === STATUS && mark.part !== null ? statusOf(record, mark.part) : record?.props[field];
                return (
                  <li key={`${mark.record_id}:${field}:${mark.part ?? ''}:${mark.group}`} className="flex flex-col gap-1 border-[1.5px] border-text p-2" data-update-mark={mark.record_id}>
                    <p className="font-semibold">{what}</p>
                    <p>{t('updateReview.mine', { value: valueOf(field, mark.part, mine) })}</p>
                    <p>{t('updateReview.theirs', { value: valueOf(field, mark.part, mark.theirs) })}</p>
                    <div className="flex justify-end gap-2">
                      <Button aria-label={t('updateReview.keepMineLabel', { what })} aria-disabled={busy || undefined} onClick={() => {
                          run(() => dismissMark(mark));
                        }}>
                        {t('updateReview.keepMine')}
                      </Button>
                      <Button aria-label={t('updateReview.takeTheirsLabel', { what })} aria-disabled={busy || undefined} onClick={() => {
                          run(() => decideMark(mark));
                        }}>
                        {t('updateReview.takeTheirs')}
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        )}
        {looks.length > 0 && (
          <section aria-labelledby="update-review-looks" className="flex flex-col gap-2">
            <h3 id="update-review-looks" className="sb-label">
              {t('updateReview.looks')}
            </h3>
            <ul aria-labelledby="update-review-looks" className="flex flex-col gap-2">
              {looks.map((mark) => {
                const op = mark.theirs === undefined ? null : lookOp(mark.theirs);
                const what = recordName(records, mark.record_id, op?.type, op?.after);
                const writable = op !== null && lookChanges(records, mark.record_id, op) !== null;
                const why: UpdateLookWhy = LOOK_WHYS.find((w) => w === mark.part) ?? 'gone';
                return (
                  <li key={`${mark.record_id}:${mark.part ?? ''}:${mark.group}`} className="flex flex-col gap-1 border-[1.5px] border-text p-2" data-update-look={mark.record_id}>
                    <p className="font-semibold">{what}</p>
                    <p>
                      {op ? KIND[op.kind]() : ''} {WHY[why]()}
                      {!writable && ` ${t('updateReview.cantWrite')}`}
                    </p>
                    <div className="flex justify-end gap-2">
                      {writable && (
                        <Button aria-label={t('updateReview.writeAnywayLabel', { what })} aria-disabled={busy || undefined} onClick={() => {
                          run(() => decideMark(mark));
                        }}>
                          {t('updateReview.writeAnyway')}
                        </Button>
                      )}
                      <Button aria-label={t('updateReview.dropLabel', { what })} aria-disabled={busy || undefined} onClick={() => {
                          run(() => dismissMark(mark));
                        }}>
                        {t('updateReview.drop')}
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        )}
      </div>
    </InAppWindow>
  );
}

/** A frame's own sub-field as the copy has it now. */
function statusOf(record: SbdRecord | undefined, part: string): JsonValue | undefined {
  const dot = part.lastIndexOf('.');
  const all = record?.props[STATUS];
  const entry = typeof all === 'object' && all !== null && !Array.isArray(all) ? all[part.slice(0, dot)] : undefined;
  return typeof entry === 'object' && entry !== null && !Array.isArray(entry) ? entry[part.slice(dot + 1)] : undefined;
}
