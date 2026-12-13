import { useState } from 'react';
import { showInfo } from '../../app/notice';
import { projectStore, useProject } from '../../app/projectStore';
import { t, tn } from '../../core/i18n';
import type { CopiesRead } from '../../core/model/copyKeys';
import { copyHeldThrough, copyRows, type CopyRow } from '../../core/model/copyUpdate';
import { DEPARTMENT_LABELS, DEPARTMENTS } from '../../core/model/department';
import type { SbdRecord } from '../../core/model/record';
import { folderTitle } from '../../core/model/folder';
import { heldBackBy, inheritedSharing, ownSharing, type SharingValue } from '../../core/model/sharing';
import { setSharing, sharingNotes, withChanges, type SharingNotes } from '../../core/ops/sharingEdits';
import { copiesOf } from '../../core/storage/departmentCopy';
import { Button } from '../../ui/Button';
import { Select, Toggle } from '../../ui/fields';

// Sharing on a file's or a folder's row in Assets (D.7 part 2a; docs/SBD_FORMAT.md, Sharing): As its folder (inherited),
// My department, Everybody or Sensitive with the departments it is for. A list and a Set button, as Move is: arrowing
// through the list (a change on every key in WebView2) changes nothing until Set is pressed. Marking something Sensitive
// or narrowing who gets it says how many copies already hold it, which keep it until their next update.

type Records = Readonly<Record<string, SbdRecord>>;

/** The list's value for "As its folder": no value of its own. */
const INHERIT = 'inherit';

const VALUE_LABEL: Readonly<Record<SharingValue, string>> = {
  get everybody() {
    return t('sharing.everybody');
  },
  get department() {
    return t('sharing.department');
  },
  get sensitive() {
    return t('sharing.sensitive');
  },
};

/** What the Assets tile says after a sharing change: copies that keep what they hold, and the script's switches. */
export function sharingNoteWords(notes: SharingNotes, folder: boolean): string[] {
  return [
    ...(notes.copiesHolding > 0 ? [tn(folder ? 'sharing.copiesHoldFolder' : 'sharing.copiesHoldFile', notes.copiesHolding)] : []),
    ...(notes.scriptSwitches ? [t('sharing.scriptSwitches')] : []),
  ];
}

/** A key that changes with the record's own sharing, so the control starts again from it after an undo. */
export const sharingKey = (record: SbdRecord): string => `${record.id}:${JSON.stringify([record.props.sharing ?? null, record.props.sharing_departments ?? null])}`;

export function SharingControl({ records, projectId, record, name }: { records: Records; projectId: string; record: SbdRecord; name: string }) {
  const file = useProject((s) => s.project?.file ?? null);
  const own = ownSharing(record.props);
  const current = own === null ? INHERIT : own.value;
  const [chosen, setChosen] = useState<string>(current);
  const [departments, setDepartments] = useState<ReadonlySet<string>>(new Set(own?.value === 'sensitive' ? own.departments : []));
  const named = (shown: string) => t('assets.forItem', { shown, name });
  // What it inherits, as the list names it: the folder's value, or with none all the way up, My department.
  const inherited = inheritedSharing(records, projectId, record).value;
  const sameDepartments = own?.value === 'sensitive' && own.departments.length === departments.size && own.departments.every((d) => departments.has(d));
  const unchanged = chosen === current && (chosen !== 'sensitive' || sameDepartments);
  // Its own value is Everybody or My department, but a Sensitive folder above holds it back (review L8).
  const heldBy = heldBackBy(records, projectId, record);
  const holder = heldBy === null ? undefined : records[heldBy];
  const heldByName = holder ? folderTitle(projectId, holder) : '';

  const apply = async () => {
    if (unchanged) return;
    if (chosen === 'sensitive' && departments.size === 0) {
      showInfo(t('sharing.pickDepartment'));
      return;
    }
    const next = chosen === INHERIT ? null : { value: chosen as SharingValue, departments: [...departments] };
    // The project's copies, as listed now, to say which keep what they hold.
    const read: CopiesRead = file ? await copiesOf(file).catch((): CopiesRead => ({ kind: 'unreadable' })) : { kind: 'unreadable' };
    const rows: CopyRow[] = copyRows(read);
    const heldThrough = copyHeldThrough(read);
    // A holder, since the edit sets it inside a callback.
    const said: { notes: SharingNotes | null } = { notes: null };
    const done = await projectStore.getState().applyWith((now) => {
      const changes = setSharing(now, projectId, record.id, next);
      said.notes = changes.length > 0 ? sharingNotes(now, withChanges(now, changes), projectId, record.id, rows, heldThrough) : null;
      return { changes };
    });
    if (!done || said.notes === null) return;
    showInfo([t('sharing.done', { name }), ...sharingNoteWords(said.notes, record.type === 'folder')].join(' '));
  };

  return (
    <>
      <div className="w-48">
        <Select
          label={t('sharing.label')}
          aria-label={named(t('sharing.label'))}
          data-sharing={record.id}
          value={chosen}
          onChange={(event) => {
            setChosen(event.currentTarget.value);
          }}
        >
          <option value={INHERIT}>{t('sharing.inherit', { value: VALUE_LABEL[inherited] })}</option>
          <option value="department">{VALUE_LABEL.department}</option>
          <option value="everybody">{VALUE_LABEL.everybody}</option>
          <option value="sensitive">{VALUE_LABEL.sensitive}</option>
        </Select>
      </div>
      {chosen === 'sensitive' && (
        <fieldset className="flex w-full flex-col gap-1 border-[1.5px] border-text p-2" data-sharing-departments={record.id}>
          <legend className="sb-label px-1">{named(t('sharing.for'))}</legend>
          {DEPARTMENTS.map((department) => (
            <Toggle
              key={department}
              label={DEPARTMENT_LABELS[department]}
              checked={departments.has(department)}
              onChange={(on) => {
                setDepartments((before) => {
                  const next = new Set(before);
                  if (on) next.add(department);
                  else next.delete(department);
                  return next;
                });
              }}
            />
          ))}
        </fieldset>
      )}
      <Button
        aria-label={named(t('sharing.set'))}
        // Not disabled, which would drop focus once set: a press with nothing changed does nothing.
        aria-disabled={unchanged || undefined}
        onClick={() => {
          void apply();
        }}
      >
        {t('sharing.set')}
      </Button>
      {heldBy !== null && (
        <p data-sharing-held-back={record.id} className="w-full text-[12px]">
          {t('sharing.heldBack', { folder: heldByName })}
        </p>
      )}
    </>
  );
}
