import { list, t, tn } from '../../core/i18n';
import { copySelf, type CopyEntry } from '../../core/model/copyEntry';
import { DEPARTMENT_LABELS } from '../../core/model/department';
import { chooseExportFile } from '../../core/storage/exportFiles';
import { waitingCount } from '../../core/storage/pendingGroups';
import { copyChangeFile, sendStamp, type SendBound, type SendCounts, type SendRead } from '../../core/storage/sendChanges';
import { isTauriApp } from '../../app/fileAccess';
import { showInfo, showNotice } from '../../app/notice';
import { projectStore } from '../../app/projectStore';
import { editAuthor, profileStore } from '../../app/settings/profileStore';
import { projectSelfStore } from '../../app/settings/projectRole';
import { safeName } from '../export/names';
import { copyStore } from './copyOpen';

// Send my changes… (D.4c), in the project menu of a department's copy: the copy's work since it was made, as a signed
// change file saved where the person chooses (src/core/storage/sendChanges.ts makes it), to give to whoever keeps the
// complete project. Nothing in the copy changes: sending is not an edit, and the next send carries everything again.

/** The departments' names, in the language in use: "Wardrobe and Art". */
const departmentsOf = (entry: Pick<CopyEntry, 'departments'>): string => list(entry.departments.map((d) => DEPARTMENT_LABELS[d]));

/** The file's suggested name: `Harbor Lights Wardrobe changes 2026-12-08 14-05.sbdchanges`. */
export function changeFileName(title: string, entry: Pick<CopyEntry, 'departments'>, at: Date): string {
  const departments = entry.departments.map((d) => DEPARTMENT_LABELS[d]).join(' ');
  return `${safeName(t('sendChanges.fileName', { title, departments, date: sendStamp(at) }))}.sbdchanges`;
}

const BOUND_WORDS: Readonly<Record<SendBound, () => string>> = {
  too_many: () => t('sendChanges.tooMany'),
  too_large: () => t('sendChanges.tooLarge'),
};

/** How many names the new files' sentence shows before "and 3 more", so it never grows without end. */
const NAMES_SHOWN = 3;

/**
 * The stored files made in the copy, which a change file can't carry: one sentence with their count and the first
 * names, the named ones first in the list's order, so a real name is never hidden behind "a file with no name". A file
 * with no name is counted, and named as one when there are names beside it; with no name at all the sentence keeps
 * only its count (a key of its own, never words cut out of a translated sentence). "and 2 more" is the translation's
 * own sentence around the names, since word order differs by language.
 */
function newFilesWords(names: readonly string[]): string {
  if (names.every((name) => name === '')) return tn('sendChanges.newFiles', names.length);
  const ordered = [...names.filter((name) => name !== ''), ...names.filter((name) => name === '')];
  const shown = ordered.slice(0, NAMES_SHOWN).map((name) => (name === '' ? t('sendChanges.unnamedFile') : name));
  const rest = names.length - shown.length;
  const named = rest > 0 ? tn('sendChanges.moreFiles', rest, { names: shown.join(t('list.separator')) }) : list(shown);
  return tn('sendChanges.newFilesNamed', names.length, { names: named });
}

/**
 * What stays in the copy, each said when there is any, never left out in silence: "2 edits outside what Wardrobe can
 * change stay in this copy. 1 change too large to send stays in this copy. 1 edit emptied from the Trash can't be sent."
 */
const keptWords = (counts: SendCounts, entry: Pick<CopyEntry, 'departments'>): string =>
  [
    ...(counts.kept > 0 ? [tn('sendChanges.kept', counts.kept, { departments: departmentsOf(entry) })] : []),
    ...(counts.untrashed > 0 ? [tn('sendChanges.untrashed', counts.untrashed)] : []),
    ...(counts.tooLarge > 0 ? [tn('sendChanges.tooLargeKept', counts.tooLarge)] : []),
    ...(counts.emptied > 0 ? [tn('sendChanges.emptied', counts.emptied)] : []),
    // D.7 part 2b: stored files made here stay in the copy, said once, counted (Kevin, Dec 13).
    ...(counts.storedFiles && counts.storedFiles.length > 0 ? [newFilesWords(counts.storedFiles)] : []),
  ]
    .map((words) => ` ${words}`)
    .join('');

/** The words for a send that has no file to save, or null when there is one. */
export function sendWords(read: SendRead, entry: Pick<CopyEntry, 'departments'>): string | null {
  if (read.kind === 'no_key') return t('sendChanges.noKey');
  if (read.kind === 'nothing') return `${t('sendChanges.nothing')}${keptWords(read, entry)}`;
  if (read.kind === 'refused') return BOUND_WORDS[read.bound]();
  return null;
}

/** The line once the file is saved. */
export function sentWords(read: Extract<SendRead, { kind: 'ready' }>, entry: Pick<CopyEntry, 'departments'>, file: string): string {
  const undone = read.undone > 0 ? ` ${tn('sendChanges.withdrawn', read.undone)}` : '';
  // A version 3 file (a folder's move): an older Storiiboard refuses it whole, so the person is told before it goes.
  const newer = read.needsNewer === true ? ` ${t('sendChanges.needsNewer')}` : '';
  return `${tn('sendChanges.sent', read.changes, { file })}${undone}${newer}${keptWords(read, entry)}`;
}

/** One send at a time: a second press while the Save dialog is up does nothing. */
let sending = false;

/** Send my changes…: only in a department's copy, the one on screen. */
export async function sendMyChanges(): Promise<void> {
  if (sending) return;
  const { project, records } = projectStore.getState();
  const view = copyStore.getState();
  if (project === null || view.project !== project || view.state.kind !== 'copy') return;
  const entry = view.state.entry;
  sending = true;
  try {
    const projectProps = records[project.projectId]?.props;
    const title = typeof projectProps?.title === 'string' && projectProps.title.trim() !== '' ? projectProps.title : project.name;
    const self = copySelf(records, project.projectId, projectSelfStore.getState()[project.projectId] ?? null);
    const sender = self && self.fields.name !== '' ? { name: self.fields.name, personId: self.record.id } : { name: editAuthor(profileStore.getState()) };
    const now = new Date();
    const read = await copyChangeFile(project.file, records, entry, { projectName: title, sender, now: () => now });
    if (projectStore.getState().project !== project) return;
    const words = sendWords(read, entry);
    // Changes waiting in the project (D.6b's additions) are counted apart: never sent again, the project holds them.
    const waiting = await waitingCount(project.file);
    const waitingLine = waiting > 0 ? ` ${tn('sendChanges.waiting', waiting)}` : '';
    if (read.kind !== 'ready') {
      if (read.kind === 'nothing') showInfo(`${words ?? ''}${waitingLine}`);
      else showNotice(new Error(words ?? ''));
      return;
    }
    const target = await chooseExportFile(changeFileName(title, entry, now), isTauriApp, 'own');
    if (target === null) return;
    try {
      await target.write(target.label, new TextEncoder().encode(read.text));
    } finally {
      await target.end?.();
    }
    showInfo(`${sentWords(read, entry, target.label)}${waitingLine}`);
  } catch (error) {
    showNotice(error);
  } finally {
    sending = false;
  }
}
