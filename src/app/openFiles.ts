import type { StoreApi } from 'zustand/vanilla';
import type { AppDataStore } from '../core/storage/appData';
import type { BackupOptions } from '../core/storage/backups';
import { ALREADY_OPEN, type LockHolder, type SqlDriver } from '../core/storage/driver';
import { copyBeside } from '../core/storage/openBackup';
import { fileName, fileStem, isSameFile } from '../core/storage/paths';
import { anyStillClosing, createProject, openProject, type Project } from '../core/storage/project';
import { rememberCloseBackupFailure, rememberTwin, takeCloseBackupFailure } from '../core/storage/settings';
import { forgetOpenNote, showInfo, showNotice, withOpenNote } from './notice';
import { whileOpeningProject } from './openingProject';
import type { ProjectState } from './projectStore';
import { localizeError, t } from '../core/i18n';

// Opening or making a .sbd the person asked for: a double-click (0.6), the Projects screen or the switcher (0.7).
// One window holds one project, so the new one replaces the open one. Every edit is already on disk, so closing
// loses nothing.

export interface OpenFileOptions {
  store: StoreApi<ProjectState>;
  driver: SqlDriver;
  recent?: AppDataStore;
  backups?: BackupOptions;
  /** Read at each open: the person's setting to keep synced projects' backups next to them. */
  backupsNextToProject?: () => boolean;
  /**
   * Asked when another computer has the project open (its lock file is fresh). Left out, the project opens anyway,
   * as it would for someone who chose Open anyway.
   */
  askWhenLocked?: (holder: LockHolder, path: string) => Promise<LockedChoice>;
}

/** Open a copy (safe: a separate project), open anyway (edits may end up in two conflicting copies), or cancel. */
export type LockedChoice = 'copy' | 'anyway' | 'cancel';

/** A failure to open, worded for the person: which file, and why. */
export class OpenFileError extends Error {
  /** Refused by the desktop app as a file open or still closing here by another path (ALREADY_OPEN). */
  readonly alreadyOpen: boolean;

  constructor(
    readonly path: string,
    cause: unknown,
  ) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    super(t('open.failed', { name: fileName(path), reason: localizeError(reason) }));
    this.name = 'OpenFileError';
    this.alreadyOpen = reason === ALREADY_OPEN;
  }
}

/**
 * Opens the project at `path` in place of the one open now. The new file is opened before the old one closes, so if
 * it can't be opened (missing, not a project, from a newer Storiiboard) the current project stays as it was. Resolves
 * to whether it's open: Cancel at "open on another computer" opens nothing.
 */
export function openProjectFile(path: string, options: OpenFileOptions): Promise<boolean> {
  // Shown as opening before the ask below, which may wait up to SAME_FILE_WAIT_MS.
  return whileOpeningProject(async () => {
    // The same file by another spelling of its path (`z:/shoots/a.sbd` for `Z:\Shoots\A.sbd`) is the one open: the
    // system says so (`isSameFile`; the desktop app answers for the open project's path from its stored key, never
    // asking its share again), never the paths' text alone.
    const open = options.store.getState().project;
    if (open && (await isSameFile(options.driver, open.file.path, path))) return true;
    try {
      return await openUnlocked(path, options, {});
    } catch (error) {
      // The ask ran out, or couldn't see they're one file (a link of another name), and the desktop app refused it as
      // open here: with no other file closing, that's the project open now, which is where the person already is.
      if (
        error instanceof OpenFileError &&
        error.alreadyOpen &&
        open &&
        options.store.getState().project === open &&
        !anyStillClosing()
      ) {
        return true;
      }
      throw error;
    }
  });
}

/** How the project open now closes once the new one is in: `flush: false` makes no queued backup of it. */
interface CloseOld {
  flush?: boolean;
}

/**
 * Opens the project at `path` again, even though it's the one open: after a sync replaced the file, this loads the
 * newer version. The old connection, still on the replaced file, closes once the new one is open.
 */
export async function reopenProjectFile(path: string, options: OpenFileOptions, closeOld: CloseOld = {}): Promise<boolean> {
  return openChecked(path, options, closeOld);
}

/**
 * Whether it opened: Cancel at the "open on another computer" question opens nothing. Shown as opening from the
 * first step (the lock is read through the driver too), so the sidebar's sections wait for the whole of it.
 */
function openChecked(path: string, options: OpenFileOptions, closeOld: CloseOld = {}): Promise<boolean> {
  return whileOpeningProject(() => openUnlocked(path, options, closeOld));
}

async function openUnlocked(path: string, options: OpenFileOptions, closeOld: CloseOld): Promise<boolean> {
  // A sentence an earlier open said is never joined to a notice of this one (notice.ts, withOpenNote).
  forgetOpenNote();
  const holder = options.askWhenLocked ? await options.driver.lockHolder(path) : null;
  const choice = holder && options.askWhenLocked ? await options.askWhenLocked(holder, path) : 'anyway';
  if (choice === 'cancel') return false;
  // Opened anyway while another computer holds it: the open itself writes nothing (projectStore's mend), so it adds
  // nothing to what may already be two diverging copies. The next ordinary open does it.
  const heldElsewhere = holder !== null && choice === 'anyway';
  let target = path;
  if (choice === 'copy') {
    try {
      // A twin of the project (D.6b's additions): its own file id, made by copyBeside, and remembered here for entries from
      // before the additions, so it never writes an update of a copy the live file updates.
      target = await copyBeside(path, 'copy', options.driver);
      rememberTwin(target);
    } catch (error) {
      throw new OpenFileError(path, error);
    }
  }
  await replaceWith(target, options, openProject, closeOld, !heldElsewhere);
  return true;
}

/** Makes a new project at `path` and opens it in place of the open one. It never overwrites an existing file. */
export async function createProjectFile(path: string, options: OpenFileOptions): Promise<void> {
  forgetOpenNote();
  await whileOpeningProject(() => replaceWith(path, options, createProject));
}

async function replaceWith(
  path: string,
  { store, driver, recent, backups, backupsNextToProject }: OpenFileOptions,
  start: typeof openProject,
  closeOld: CloseOld = {},
  mend = true,
): Promise<void> {
  let project: Project;
  try {
    project = await start(path, {
      driver,
      ...(recent ? { recent } : {}),
      ...(backups ? { backups } : {}),
      backupsNextToProject: backupsNextToProject?.() ?? false,
      // This file's last close (a hand backup made at a switch) has run past its time limit: the open goes on.
      onStillClosing: () => {
        showInfo(t('backups.stillClosing', { project: fileStem(path) }));
      },
      // Kept on this computer for the next time this file opens, as this project's sign can't show it now.
      onCloseBackupFailed: (error) => {
        rememberCloseBackupFailure(path, error instanceof Error ? error.message : String(error));
      },
    });
  } catch (error) {
    throw new OpenFileError(path, error);
  }
  // Open replaces the project in place: the one open now closes once the new one's records are in, so the window
  // never shows "no project" (the Projects screen and the kit's colours) in between.
  try {
    await store.getState().open(project, { ...closeOld, ...(mend ? {} : { mend: false }) });
  } catch (error) {
    throw new OpenFileError(path, error);
  }
  // A backup this file's last close was to make, and couldn't: said once, now that this project is the one open, with
  // anything the open itself said after it.
  const failed = store.getState().project === project ? takeCloseBackupFailure(path) : null;
  if (failed !== null) showNotice(withOpenNote(t('backups.closeFailed', { project: fileStem(path), reason: localizeError(failed) })));
}
