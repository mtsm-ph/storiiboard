import { createStore } from 'zustand/vanilla';
import { useStore } from 'zustand';
import { t, tn } from '../../core/i18n';
import type { SbdRecord } from '../../core/model/record';
import { lookChanges, setKey, STATUS, statusPartOf } from '../../core/model/takeUpdate';
import { isLook, lookOp, sameMark, type UpdateMark } from '../../core/model/updateMarks';
import type { Change } from '../../core/ops/ops';
import type { ProjectFile } from '../../core/storage/driver';
import { isSameFile } from '../../core/storage/paths';
import { takeUpdate, type TakeDone, type TakeRefusal } from '../../core/storage/takeUpdate';
import { marksStatement, storedMarks } from '../../core/storage/updateState';
import { appDriver } from '../../app/fileAccess';
import { showInfo, showNotice } from '../../app/notice';
import { projectStore } from '../../app/projectStore';
import { pickProjectToOpen } from '../../app/projects/dialogs';
import { editAuthor, profileStore } from '../../app/settings/profileStore';
import { copyStore } from './copyOpen';

// Take update… in a department's copy's project menu (D.6b): pick the update's file, check it against this copy, take it
// in one step in the store's queue (src/core/storage/takeUpdate.ts), and say what it did. After the update… lists what is
// left to decide: fields the director also changed (Keep mine, or Take the director's as an edit) and changes that need a
// look (Write mine anyway as an edit, when it can be, or Drop). Keeping, dropping and taking a mark off are never steps.

const REFUSALS: Readonly<Record<TakeRefusal, () => string>> = {
  not_copy: () => t('takeUpdate.refused.not_copy'),
  no_key: () => t('takeUpdate.refused.no_key'),
  not_update: () => t('takeUpdate.refused.not_update'),
  other_project: () => t('takeUpdate.refused.other_project'),
  other_copy: () => t('takeUpdate.refused.other_copy'),
  wrong_key: () => t('takeUpdate.refused.wrong_key'),
  already: () => t('takeUpdate.refused.already'),
  other_version: () => t('takeUpdate.refused.other_version'),
  too_many: () => t('takeUpdate.refused.too_many'),
};

/** A refusal's words. */
export const refusalWords = (refusal: TakeRefusal): string => REFUSALS[refusal]();

/** What a take did, in words: the number, then what was replayed, what needs a look and what the director also changed. */
export function takenWords(done: TakeDone): string {
  return [
    t('takeUpdate.done', { n: done.update }),
    ...(done.replayed > 0 ? [tn('takeUpdate.replayed', done.replayed)] : []),
    ...(done.needLook > 0 ? [tn('takeUpdate.needLook', done.needLook)] : []),
    ...(done.directorChanged > 0 ? [tn('takeUpdate.directorChanged', done.directorChanged)] : []),
    // An update from before D.6b's additions carries no waiting changes: they leave the copy until the project applies them.
    ...(done.waiting === undefined
      ? done.taken
        ? [t('takeUpdate.undecided')]
        : []
      : [
          ...(done.waiting.laid > 0 ? [tn('takeUpdate.waitingLaid', done.waiting.laid)] : []),
          ...(done.waiting.listed > 0 ? [tn('takeUpdate.waitingListed', done.waiting.listed)] : []),
          ...(done.waiting.couldNotCome > 0 ? [tn('takeUpdate.waitingCouldNotCome', done.waiting.couldNotCome)] : []),
          ...(done.waiting.noLonger > 0 ? [tn('takeUpdate.waitingNoLonger', done.waiting.noLonger)] : []),
        ]),
    // Version 3: a folder move waiting in the project never comes with an update.
    ...((done.foldersMoved ?? 0) > 0 ? [tn('takeUpdate.folderMoveNotCome', done.foldersMoved ?? 0)] : []),
  ].join(' ');
}

/** Whether After the update… is up, and a count that makes it read the marks again. */
export const updateReviewStore = createStore<{ open: boolean; read: number }>()(() => ({ open: false, read: 0 }));

export const useUpdateReview = <T>(select: (state: { open: boolean; read: number }) => T): T => useStore(updateReviewStore, select);

export function openUpdateReview(): void {
  updateReviewStore.setState((s) => ({ open: true, read: s.read + 1 }));
}

export function closeUpdateReview(): void {
  updateReviewStore.setState({ open: false });
}

/** One take at a time: a second press while the file dialog is up does nothing. */
let taking = false;

/** Take update…: only in a department's copy, the one on screen. */
export async function takeUpdateFromFile(): Promise<void> {
  if (taking) return;
  const { project } = projectStore.getState();
  const view = copyStore.getState();
  if (project === null || view.project !== project || view.state.kind !== 'copy') return;
  taking = true;
  try {
    const path = await pickProjectToOpen(t('takeUpdate.pickTitle'));
    if (path === null || projectStore.getState().project !== project) return;
    if (await isSameFile(appDriver, path, project.file.path)) {
      showNotice(new Error(t('takeUpdate.sameFile')));
      return;
    }
    let update: ProjectFile;
    try {
      update = await appDriver.open(path);
    } catch {
      showNotice(new Error(t('takeUpdate.unreadable')));
      return;
    }
    let result: Awaited<ReturnType<typeof takeUpdate>> | null = null;
    try {
      const run = await projectStore.getState().rewrite(async (open) => {
        const taken = await takeUpdate(open.file, update, { author: editAuthor(profileStore.getState()) });
        return { value: taken, wrote: taken.ok };
      });
      result = run?.value ?? null;
    } finally {
      await update.close().catch(() => undefined);
    }
    if (result === null) return;
    if (!result.ok) {
      showNotice(new Error(refusalWords(result.refusal)));
      return;
    }
    const done = result.done;
    const left = done.needLook + done.directorChanged > 0;
    showInfo(takenWords(done), { step: true, action: left ? { label: t('topBar.afterUpdate'), run: openUpdateReview } : null });
    if (left) openUpdateReview();
  } catch (error) {
    showNotice(error);
  } finally {
    taking = false;
  }
}

/** The marks without this one, as a statement in the edit's own transaction. */
async function without(file: ProjectFile, mark: UpdateMark) {
  return marksStatement(
    (await storedMarks(file)).filter((m) => !sameMark(m, mark)),
    new Date(),
  );
}

/** Keep mine, or Drop: the entry goes, never a step. */
export async function dismissMark(mark: UpdateMark): Promise<void> {
  await projectStore.getState().rewrite(async (project) => {
    await project.file.tx([await without(project.file, mark)]);
    return { value: null, wrote: true };
  });
  updateReviewStore.setState((s) => ({ read: s.read + 1 }));
}

/** The update's value put back on a marked field: an edit, so ⌘Z takes it back. */
export function theirsChange(records: Readonly<Record<string, SbdRecord>>, mark: UpdateMark): Change | null {
  const record = records[mark.record_id];
  if (!record || mark.field === null) return null;
  const status = mark.field === STATUS && mark.part !== null ? statusPartOf(`${STATUS}:${mark.part}`) : null;
  if (status) {
    const all = record.props[STATUS];
    const entries = typeof all === 'object' && all !== null && !Array.isArray(all) ? { ...all } : {};
    const was = entries[status.department];
    const entry = setKey(typeof was === 'object' && was !== null && !Array.isArray(was) ? was : {}, status.key, mark.theirs === null ? undefined : mark.theirs);
    entries[status.department] = entry;
    return { kind: 'update', id: record.id, set: { [STATUS]: entries } };
  }
  // Absent stays absent and null stays null (L6): the field as the update held it.
  return mark.theirs === undefined ? { kind: 'update', id: record.id, unset: [mark.field] } : { kind: 'update', id: record.id, set: { [mark.field]: mark.theirs } };
}

/**
 * Take the director's, or Write mine anyway: one edit with the entry taken off in its own transaction. Resolves to whether
 * it was written (a change that can't be written as the copy is now isn't).
 */
export async function decideMark(mark: UpdateMark): Promise<boolean> {
  // Set inside the build, at its turn.
  const wrote = { value: false };
  const done = await projectStore.getState().applyWith(async (records) => {
    const file = projectStore.getState().project?.file;
    if (!file) return { changes: [] };
    let changes: Change[] | null;
    if (isLook(mark)) {
      const op = mark.theirs === undefined ? null : lookOp(mark.theirs);
      changes = op ? lookChanges(records, mark.record_id, op) : null;
    } else {
      const change = theirsChange(records, mark);
      changes = change ? [change] : null;
    }
    if (changes === null || changes.length === 0) return { changes: [] };
    wrote.value = true;
    return { changes, alsoWrite: [await without(file, mark)] };
  });
  updateReviewStore.setState((s) => ({ read: s.read + 1 }));
  return done && wrote.value;
}
