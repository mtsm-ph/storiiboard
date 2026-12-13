import type { ProjectState } from '../../core/model/project';
import { CHANGED_ON_DISK } from '../../core/storage/driver';
import { appDataDir } from '@tauri-apps/api/path';
import { copyBackupRebuilt, folderOfPath, type BackupCopy } from '../../core/storage/openBackup';
import { storeNotFoundNote } from './backupStoreNote';
import { importProjectJson, ProjectJsonError, projectJsonText, projectJsonTitle, readProjectJson, type ImportReport, type ProjectJson } from '../../core/storage/projectJson';
import { leftOutNote } from './leftOutFiles';
import { chooseProjectJson } from '../projectJsonFile';
import { safeName } from '../../features/export/names';
import type { NamedVersion } from '../../core/storage/versions';
import { setRecentState } from '../../core/storage/recent';
import { loadSettings, rememberTwin } from '../../core/storage/settings';
import { appData, appDriver, isTauriApp } from '../fileAccess';
import { fileStem } from '../../core/storage/paths';
import { clearNoticeFrom, noticeCount, showInfo, showNotice, withOpenNote } from '../notice';
import { createProjectFile, openProjectFile, reopenProjectFile, type OpenFileOptions } from '../openFiles';
import { openVersionCopy, originalChanged, versionCopyNote } from '../openVersion';
import { whileOpeningProject } from '../openingProject';
import { whileOpening } from '../openingVersion';
import { projectStore, type LostEdits } from '../projectStore';
import { openOnboarding } from '../theme/onboarding';
import { askWhenLocked, pickBackupToOpen, pickNewProjectPath, pickProjectToOpen } from './dialogs';
import { createRecentStore } from './recentStore';
import { projectsFolderForNew } from './synced';
import { localizeError, t } from '../../core/i18n';
import {
  carryOn,
  changedNotReopenedNotice,
  failedReopenNotice,
  keepReplacedVersion,
  lostTotal,
  missingOf,
  NOTHING_CARRIED,
  reopenedWords,
  type Carried,
} from './changedNotice';

// What the Projects screen and the switcher do: in the desktop app, or in the end-to-end tests' memory build
// (src/app/fileAccess.ts). The plain browser build has no files to open, and says so instead of failing.

/** The app's Recent list. Empty in the plain browser build. */
export const recentStore = createRecentStore(appData);

/** How the desktop app opens files: through Rust, remembered in Recent, backed up as Settings says. */
export const files: OpenFileOptions = {
  store: projectStore,
  driver: appDriver,
  ...(appData ? { recent: appData } : {}),
  ...(isTauriApp ? { askWhenLocked } : {}),
  backupsNextToProject: () => loadSettings().backupsNextToProject,
  backups: {
    keep: () => loadSettings().backups,
    onError: (error) => {
      // A backup refused because a sync replaced the file is handled like a refused edit: reopen the new version.
      if (error instanceof Error && error.message === CHANGED_ON_DISK) projectStore.setState({ changedOnDisk: true });
      else showNotice(t('backups.failed', { reason: localizeError(error instanceof Error ? error.message : String(error)) }));
    },
  },
};

let reopening = false;

/**
 * After a write was refused because a sync put a newer version of the file in place (most likely edited on another
 * computer): keep a copy of the version being edited, open the newer one, and say what happened: how many changes
 * weren't saved, or that they are in the newer file after all, and where the old version was kept
 * (src/app/projects/changedNotice.ts).
 */
export async function reopenChangedProject(carried: Carried = NOTHING_CARRIED): Promise<void> {
  const old = projectStore.getState().project;
  const path = old?.file.path;
  if (!old || !path || reopening) return;
  reopening = true;
  // What this round and the ones before it found, for a rerun's notice: each notice replaces the last (src/app/notice.ts).
  let sofar = carried;
  try {
    // The close after a failed reopen counts as opening too: the sidebar shrinks as the project goes, so its sections
    // stay disabled until it has (src/app/openingProject.ts), with no gap between the reopen's end and the close.
    await whileOpeningProject(async () => {
      // Before the old connection closes, while the version it was editing can still be read through it: every edit
      // since the two versions parted may be only there. A copy that fails is left unsaid.
      const kept = await keepReplacedVersion(old.file);
      let lost: LostEdits | null = null;
      try {
        // The old connection is on a file that's no longer the project: it closes with no backup made of it.
        if (!(await reopenProjectFile(path, files, { flush: false }))) {
          // Not opened (Cancel at "open on another computer"): the one open is on a replaced file and can't be saved
          // to, so it closes rather than refuse every edit without a word. No queued backup is made of a file that's
          // no longer the project. The changes refused are counted first: the close forgets them.
          lost = await projectStore.getState().takeLost(old);
          sofar = carryOn(carried, lostTotal(lost), kept);
          await projectStore.getState().close({ flush: false });
          showNotice(changedNotReopenedNotice(lost, kept, carried));
          return;
        }
        // In the queue behind every edit made in the old project, so those dropped as the newer one came in count too.
        lost = await projectStore.getState().takeLost(old);
        const reopened = projectStore.getState().project;
        // With no project to look in, every change counted is said not saved, as when the newer one isn't opened.
        const missing = reopened ? await missingOf(reopened.file, lost) : lostTotal(lost);
        sofar = carryOn(carried, missing, kept);
        // What the newer version's open said itself (the mend) goes after it, or it would be hidden (withOpenNote).
        showNotice(withOpenNote(reopenedWords(lostTotal(lost), sofar)));
      } catch (error) {
        // The open project is on a file that's been replaced, so it can't be saved to: it closes, and the notice says
        // why, how many changes weren't saved, and where the version being edited was kept. The changes are counted
        // before the close, which forgets them; with no newer file to look in, each counts. No queued backup, as above.
        lost ??= await projectStore.getState().takeLost(old);
        sofar = carryOn(carried, lostTotal(lost), kept);
        await projectStore.getState().close({ flush: false });
        showNotice(failedReopenNotice(localizeError(error instanceof Error ? error.message : String(error)), sofar));
      }
    });
  } finally {
    reopening = false;
    // Recent is only a list: one that can't be read now is read again later, and never keeps the rerun below from running.
    await recentStore.getState().refresh().catch(() => undefined);
    // A write refused in the reopened project while this ran found the reopen busy and was let go: it reopens now,
    // rather than leave a project that refuses every edit with nothing to reopen it. Its notice replaces this one, so
    // it says this round's count and kept version too.
    if (projectStore.getState().changedOnDisk) await reopenChangedProject(sofar);
  }
}

/**
 * Runs an action; on failure the reason shows as a notice, on success any old notice goes. Recent is re-read. Returns
 * whether it worked.
 */
async function attempt(action: () => Promise<void>): Promise<boolean> {
  let worked = false;
  const shown = noticeCount();
  try {
    await action();
    // A notice the action showed (an open's "still being made") stays.
    clearNoticeFrom(shown);
    worked = true;
  } catch (error) {
    showNotice(error);
  }
  await recentStore.getState().refresh();
  return worked;
}

export async function newProject(): Promise<void> {
  await attempt(async () => {
    const path = await pickNewProjectPath();
    if (path === null) return;
    await createProjectFile(path, files);
    // The new project's first step: its look, which can be skipped (docs/PLAN.md B).
    const created = projectStore.getState().project;
    if (created?.file.path === path) openOnboarding({ projectId: created.projectId, path });
  });
}

/** Why a project's JSON can't be imported, in words. */
function projectJsonWords(error: ProjectJsonError, name: string): string {
  switch (error.problem) {
    case 'notJson':
      return t('projectJson.notJson', { name });
    case 'notProject':
      return t('projectJson.notProject', { name });
    case 'formatNewer':
      return t('projectJson.formatNewer', { name });
    case 'schemaNewer':
      return t('projectJson.schemaNewer', { name });
    case 'tables':
      return t('projectJson.tables', { name });
    case 'tooLarge':
      return t('projectJson.tooLarge', { name });
  }
}

let importing = false;

/**
 * Import project data… (2.9): a project's JSON export made into a new project, at the place the Save dialog picks,
 * then opened. The JSON is checked before anything is made; the new file holds exactly what the exported one did.
 */
export async function importProjectData(): Promise<void> {
  // One at a time: a second click while one is read or written does nothing.
  if (importing) return;
  importing = true;
  try {
    // An object, so the check after the closure sees what the closure set.
    const made = { note: NO_NOTE };
    const worked = await attempt(async () => {
      made.note = await importChosen();
    });
    // After attempt, which clears the notice once the action worked. Copy list keeps every place (round 4).
    // What the new project's open said itself goes after it, or it would be hidden (notice.ts, withOpenNote).
    if (worked && made.note.short !== '') showInfo(withOpenNote(made.note.short), { copy: made.note.every });
  } finally {
    importing = false;
  }
}

/** Read in a function of its own, so the file's bytes and text are let go once parsed: a large one is hundreds of MB. */
async function readChosen(chosen: { name: string; bytes(): Promise<ArrayBuffer> }): Promise<ProjectJson> {
  return readProjectJson(projectJsonText(await chosen.bytes()));
}

/** What an import left out, in words: the notice's (at most 10 places) and Copy list's (every place); '' for nothing. */
interface LeftOutWords {
  short: string;
  every: string;
}

const NO_NOTE: LeftOutWords = { short: '', every: '' };

/** Imports the file the person picks; what the import left out, in words. */
async function importChosen(): Promise<LeftOutWords> {
  const chosen = await chooseProjectJson();
  if (chosen === null) return NO_NOTE;
  let data: ProjectJson | null;
  try {
    data = await readChosen(chosen);
  } catch (error) {
    if (error instanceof ProjectJsonError) throw new Error(projectJsonWords(error, chosen.name));
    throw error;
  }
  const title = projectJsonTitle(data);
  const path = await pickNewProjectPath(title ? safeName(title) : undefined, t('dialogs.importProjectData'));
  if (path === null) return NO_NOTE;
  let report: ImportReport;
  try {
    report = await importProjectJson(appDriver, path, data);
  } catch (error) {
    if (error instanceof ProjectJsonError) throw new Error(projectJsonWords(error, chosen.name));
    throw error;
  }
  // A Full archive keeps the project's list of copies: a twin (D.6b), where Update copy… is off. Project data drops the list.
  if (data.contents === 'full_archive') rememberTwin(path);
  data = null;
  await openProjectFile(path, files);
  // Stored files whose bytes didn't match their hash were left out (6.27b round 3): worked out once the project is
  // open, so the places read the records as the person now sees them.
  const { project, records } = projectStore.getState();
  if (!project) return NO_NOTE;
  return { short: leftOutNote(records, project.projectId, report), every: leftOutNote(records, project.projectId, report, true) };
}

export async function openWithDialog(): Promise<void> {
  await attempt(async () => {
    const path = await pickProjectToOpen();
    if (path !== null) await openProjectFile(path, files);
  });
}

export async function openRecent(path: string): Promise<void> {
  await attempt(async () => {
    await openProjectFile(path, files);
  });
}

/**
 * Opens a copy of a backup as its own project; the backup itself is never edited. From the Backups tile the copy goes
 * beside the open project, wherever its backups are kept.
 */
export async function openBackup(path: string, projectPath: string): Promise<void> {
  // An object, so the check after the closure sees what the closure set.
  const made: { copy: BackupCopy | null } = { copy: null };
  const worked = await attempt(async () => {
    made.copy = await copyBackupRebuilt(path, appDriver, folderOfPath(projectPath));
    // A twin of the project (D.6b): Update copy… is off in it.
    rememberTwin(made.copy.path);
    await openProjectFile(made.copy.path, files);
  });
  if (worked && made.copy !== null) announceBackupCopy(made.copy);
}

/** Open version (1.23, src/app/openVersion.ts): a copy restored to the version's step, opened as a separate project. */
export async function openVersion(version: NamedVersion): Promise<void> {
  if (!projectStore.getState().project) return;
  // An object, so the check after the closure sees what the closure set.
  const made: { copy: { path: string; opened: boolean } | null; worked: boolean } = { copy: null, worked: false };
  // One at a time (a double-click would otherwise make two copies), and History says which one is being copied.
  const ran = await whileOpening(version.name, async () => {
    made.worked = await attempt(async () => {
      try {
        made.copy = await openVersionCopy(version, files);
      } catch (error) {
        // A sync replaced the open file: nothing was copied, and the newer version is reopened as after a refused edit.
        // Only the open project's own refusal: one from the copy's open or its writes is the copy's, and is said.
        if (originalChanged(error)) projectStore.setState({ changedOnDisk: true });
        else throw error;
      }
    });
  });
  const copy = made.copy;
  if (!ran || !made.worked || !copy) return;
  showInfo(versionCopyNote(version, copy));
}

/**
 * A backup's copy keeps the project's title, so the notice says which file is open and that the original is safe; with
 * what the copy's open said itself after it (notice.ts, withOpenNote).
 */
function announceBackupCopy(copy: BackupCopy): void {
  const opened = t('backups.openedCopy', { name: fileStem(copy.path) });
  // A backup in the store's form that opened without some of its files says which (D.7 part 4), worked out once the
  // copy is open, so the uses read the records as the person now sees them.
  const { project, records } = projectStore.getState();
  const note = project ? storeNotFoundNote(records, project.projectId, copy.rebuilt) : '';
  if (note === '') {
    showInfo(withOpenNote(opened));
    return;
  }
  const every = project ? storeNotFoundNote(records, project.projectId, copy.rebuilt, true) : note;
  showInfo(withOpenNote(`${opened} ${note}`), { copy: `${opened} ${every}` });
}

/**
 * Open backup… on the Projects screen. A backup picked from a Backups folder beside its project is copied beside the
 * project; one from the app's own folder (a synced project's) is copied where New project would start.
 */
export async function openBackupWithDialog(): Promise<void> {
  // An object, so the check after the closure sees what the closure set.
  const opened: { copy: BackupCopy | null } = { copy: null };
  const worked = await attempt(async () => {
    const path = await pickBackupToOpen();
    if (path === null) return;
    const local = isTauriApp && path.startsWith(await appDataDir());
    const beside = local ? await projectsFolderForNew() : undefined;
    opened.copy = await copyBackupRebuilt(path, appDriver, beside);
    rememberTwin(opened.copy.path);
    await openProjectFile(opened.copy.path, files);
  });
  if (worked && opened.copy !== null) announceBackupCopy(opened.copy);
}

/** Draft, active or archived: an op on the project record, so undo takes it back. */
export async function setProjectState(state: ProjectState): Promise<void> {
  const project = projectStore.getState().project;
  if (!project) return;
  await projectStore.getState().apply([{ kind: 'update', id: project.projectId, set: { state } }]);
}

/** Keeps Recent's copy of a project's state in step, whether it changed by a command or by undo. */
export async function syncRecentState(path: string, state: ProjectState): Promise<void> {
  if (!appData) return;
  await setRecentState(appData, path, state).catch(() => undefined);
  await recentStore.getState().refresh();
}
