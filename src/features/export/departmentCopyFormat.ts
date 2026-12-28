import { list, t, tn } from '../../core/i18n';
import { DEPARTMENT_LABELS, isDepartment, type Department } from '../../core/model/department';
import type { CopyChoice, CopyContents } from '../../core/model/departmentCopy';
import type { BesideCopier } from '../../core/storage/besideFiles';
import type { SqlDriver } from '../../core/storage/driver';
import { writeCopyUpdate, writeDepartmentCopy } from '../../core/storage/departmentCopy';
import { ProjectJsonChangedError } from '../../core/storage/projectJson';
import { sendStamp } from '../../core/storage/sendChanges';
import { rememberCopySeen } from '../../core/storage/settings';
import { leftOutNote } from '../../app/projects/leftOutFiles';
import { safeName } from './names';
import type { ExportFormat } from './registry';

// Department copy… (D.1, the project menu): a new project file for the departments picked, built from the records
// chosen (src/core/model/departmentCopy.ts) and written as a new database (src/core/storage/departmentCopy.ts). It is
// a project, not a file of a view, so it goes where the new-project Save dialog says, through the driver, never through
// an export target's bytes.

/** What a department copy's run is given beyond any export's: the choice, and where and by whom. */
export interface DepartmentCopyRun {
  choice: CopyChoice;
  driver: SqlDriver;
  /** The new file, from the new-project Save dialog. */
  path: string;
  madeBy: string | null;
  author: string;
  /**
   * Update copy… (D.6a): the listed copy the file is an update for. Its departments and switches are the project's record
   * of them, read by the writer; `choice` then only names the departments for the words.
   */
  update?: { copyId: string };
  /**
   * The beside files ticked to go with a copy (D.7 part 3b), by record id, and what copies them beside it. Never for an
   * update, which carries the record and never the file.
   */
  beside?: { ids: readonly string[]; copier: BesideCopier };
}

/** The departments' names, in the language in use: "Wardrobe", "Wardrobe and Art". */
export function departmentsLabel(choice: Pick<CopyChoice, 'departments'>): string {
  return list(choice.departments.map((d) => DEPARTMENT_LABELS[d]));
}

/** The new file's suggested name: "Harbor Lights Wardrobe copy". */
export function departmentCopyName(title: string, choice: Pick<CopyChoice, 'departments'>): string {
  return safeName(t('departmentCopy.fileName', { title, departments: choice.departments.map((d) => DEPARTMENT_LABELS[d]).join(' ') }));
}

/** An update's suggested name (D.6a): "Harbor Lights Wardrobe update 2 2026-12-09 14-30". */
export function copyUpdateName(title: string, choice: Pick<CopyChoice, 'departments'>, update: number, at: Date): string {
  return safeName(t('departmentCopy.updateFileName', { title, departments: choice.departments.map((d) => DEPARTMENT_LABELS[d]).join(' '), update, date: sendStamp(at) }));
}

/**
 * The window's line naming each file that goes kept byte for byte and may hold where and when it was made (D.7), said
 * only with "Leave out contact details" on; null when there is none to name.
 */
export function keptAsCameLine(contents: Pick<CopyContents, 'keptAsCame'>, leaveOutContacts: boolean): string | null {
  if (!leaveOutContacts || contents.keptAsCame.length === 0) return null;
  return t('departmentCopy.keptAsCame', { names: list(contents.keptAsCame.map((name) => name || t('departmentCopy.unnamed'))) });
}

/**
 * The window's sentence beside a Sensitive script's switch (D.7, answer 12): why it is on, as it starts (Kevin, Dec 13,
 * answer 8), naming the departments picked, or what turning it off sends; null when the script isn't Sensitive for the
 * copy's departments.
 */
export function scriptSwitchLine(scriptSensitive: boolean, leaveOutText: boolean, choice: Pick<CopyChoice, 'departments'>): string | null {
  if (!scriptSensitive) return null;
  return leaveOutText ? t('departmentCopy.scriptSensitiveOn', { departments: departmentsLabel(choice) }) : t('departmentCopy.scriptSensitive');
}

/** What the done message adds about the roots the run made or brought back for the copy (D.7). */
export function rootsWords(roots: { made: readonly Department[]; restored: readonly Department[] }): string[] {
  return [
    ...(roots.made.length > 0 ? [tn('departmentCopy.rootsMade', roots.made.length, { departments: departmentsLabel({ departments: [...roots.made] }) })] : []),
    ...(roots.restored.length > 0 ? [tn('departmentCopy.rootsRestored', roots.restored.length, { departments: departmentsLabel({ departments: [...roots.restored] }) })] : []),
  ];
}

/**
 * An update's waiting changes in words (D.6b's additions): how many went with it and how many couldn't; and (version 3)
 * the folder moves waiting here, which never go. '' for none.
 */
export function pendingWords(pending: { carried: number; leftOut: number; moves?: number }): string {
  return [
    ...(pending.carried > 0 ? [tn('departmentCopy.pendingCarried', pending.carried)] : []),
    ...(pending.leftOut > 0 ? [tn('departmentCopy.pendingLeftOut', pending.leftOut)] : []),
    ...((pending.moves ?? 0) > 0 ? [tn('departmentCopy.pendingMoveStays', pending.moves ?? 0)] : []),
  ].join(' ');
}

export const departmentCopyFormat: ExportFormat = {
  id: 'department-copy',
  get label() {
    return t('departmentCopy.label');
  },
  get description() {
    return t('departmentCopy.description');
  },
  output: 'project',
  wholeProject: true,
  name: (title) => `${safeName(title)}.sbd`,
  run: async ({ file, signal, progress, departmentCopy, projectId }) => {
    if (!departmentCopy) throw new Error(t('departmentCopy.noChoice'));
    signal.throwIfAborted();
    progress(0, 1, t('departmentCopy.writing'));
    let written: Awaited<ReturnType<typeof writeDepartmentCopy>>;
    try {
      const who = { madeBy: departmentCopy.madeBy, author: departmentCopy.author, signal };
      written = departmentCopy.update
        ? await writeCopyUpdate(departmentCopy.driver, departmentCopy.path, file, { copyId: departmentCopy.update.copyId, ...who })
        : await writeDepartmentCopy(departmentCopy.driver, departmentCopy.path, file, {
            choice: departmentCopy.choice,
            ...who,
            ...(departmentCopy.beside ? { beside: departmentCopy.beside } : {}),
          });
    } catch (error) {
      if (error instanceof ProjectJsonChangedError) throw new Error(t('export.json.changing'));
      throw error;
    }
    // Written: the computer that made it never shows the copy's "what this is" sheet (D.2). This is me is kept by the
    // project's id, which the copy shares, so asking its maker "Who are you?" would change who they are in the project.
    rememberCopySeen(written.meta.copy_id);
    // A stored file whose bytes aren't the ones its name says was left out at the import's door (6.27b round 3): said
    // as Import project data says it, by the places in the copy that show it (round 3, F7: the copy's own records, so a
    // place left out of the copy is never named).
    const copied = Object.fromEntries(written.contents.records.map((record) => [record.id, record]));
    const warning = leftOutNote(copied, projectId, written.report);
    // An update's departments are the project's record of them, as written: named from the file's entry.
    const departments = departmentsLabel({ departments: written.meta.departments.filter(isDepartment) });
    const what = written.meta.update !== undefined ? t('departmentCopy.updateWhat', { departments, update: written.meta.update }) : t('departmentCopy.what', { departments });
    // An update's waiting changes (D.6b's additions): how many went with it, and how many couldn't.
    const pending = written.pending;
    const pendingNote = pending ? pendingWords(pending) : '';
    // Beside files a drive couldn't mark as coming from another project (src-tauri/src/mark.rs): said once, with the count.
    const unmarked = written.besideUnmarked ?? 0;
    const note = [pendingNote, ...(unmarked > 0 ? [tn('departmentCopy.filesNotMarked', unmarked)] : [])].filter((part) => part !== '').join(' ');
    return { what, ...(warning === '' ? {} : { warning }), ...(note === '' ? {} : { note }) };
  },
};
