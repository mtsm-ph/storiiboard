import { list, t } from '../../core/i18n';
import { DEPARTMENT_LABELS } from '../../core/model/department';
import type { CopyChoice } from '../../core/model/departmentCopy';
import type { SqlDriver } from '../../core/storage/driver';
import { writeDepartmentCopy } from '../../core/storage/departmentCopy';
import { ProjectJsonChangedError } from '../../core/storage/projectJson';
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
}

/** The departments' names, in the language in use: "Wardrobe", "Wardrobe and Art". */
export function departmentsLabel(choice: Pick<CopyChoice, 'departments'>): string {
  return list(choice.departments.map((d) => DEPARTMENT_LABELS[d]));
}

/** The new file's suggested name: "Harbor Lights Wardrobe copy". */
export function departmentCopyName(title: string, choice: Pick<CopyChoice, 'departments'>): string {
  return safeName(t('departmentCopy.fileName', { title, departments: choice.departments.map((d) => DEPARTMENT_LABELS[d]).join(' ') }));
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
      written = await writeDepartmentCopy(departmentCopy.driver, departmentCopy.path, file, {
        choice: departmentCopy.choice,
        madeBy: departmentCopy.madeBy,
        author: departmentCopy.author,
        signal,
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
    return { what: t('departmentCopy.what', { departments: departmentsLabel(departmentCopy.choice) }), ...(warning === '' ? {} : { warning }) };
  },
};
