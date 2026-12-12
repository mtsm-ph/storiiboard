import { restoreTo } from '../core/ops/ops';
import { CHANGED_ON_DISK } from '../core/storage/driver';
import { keepCopyAtFree, versionCopyPaths } from '../core/storage/openBackup';
import { freshFileId, type NamedVersion } from '../core/storage/versions';
import { fileStem } from '../core/storage/paths';
import { rememberTwin } from '../core/storage/settings';
import { withOpenNote } from './notice';
import { openProjectFile, type OpenFileOptions } from './openFiles';
import { t } from '../core/i18n';
import { editAuthor, profileStore } from './settings/profileStore';

// Open version (1.23, CLAUDE.md: Going back in time): copies the open project, restores the copy to the version's
// step and opens it as a separate project. Everything up to the open happens on the copy's own connection, under a
// draft name, so nothing ever runs on the original: not when the open is cancelled at "open on another computer",
// and not when a step fails. A copy that fails partway is deleted, never left beside the project looking finished
// under the version's name.

/** What Open version made: the copy, and whether it's open (Cancel at "open on another computer" leaves it closed). */
export interface VersionCopy {
  path: string;
  opened: boolean;
}

/**
 * The open project's own file changed on disk while Open version copied it: the one refusal that means the project
 * should be reopened. The same words as every such refusal (CHANGED_ON_DISK); a refusal from the copy's open or its
 * writes is about the copy, never this, so the open project isn't blamed for it.
 */
export class OriginalChangedOnDisk extends Error {}

/** Whether Open version failed because the open project's own file changed on disk (`OriginalChangedOnDisk`). */
export function originalChanged(error: unknown): boolean {
  return error instanceof OriginalChangedOnDisk;
}

export async function openVersionCopy(version: NamedVersion, options: OpenFileOptions): Promise<VersionCopy> {
  const project = options.store.getState().project;
  if (!project) throw new Error(t('project.noneOpenSentence'));
  const { draft, path: pathFor } = versionCopyPaths(project.file.path, version.name, crypto.randomUUID().slice(0, 8));
  // Through the open project's own connection, with the same on-disk check as a write (driver.ts).
  try {
    await project.file.saveCopy(draft);
  } catch (error) {
    if (error instanceof Error && error.message === CHANGED_ON_DISK) {
      throw new OriginalChangedOnDisk(CHANGED_ON_DISK, { cause: error });
    }
    throw error;
  }
  let path: string;
  try {
    const copy = await options.driver.open(draft);
    try {
      // Its own file id, so its backups never mix with the original's (docs/PLAN.md, F).
      await freshFileId(copy);
      // A step of its own in the copy's History, so ⌘Z there takes it back.
      await restoreTo(copy, version.opGroupId, { author: editAuthor(profileStore.getState()) });
    } finally {
      await copy.close();
    }
    path = await keepCopyAtFree(draft, options.driver, pathFor);
    // A twin of the project (D.6b): Update copy… is off in it.
    rememberTwin(path);
  } catch (error) {
    await options.driver.dropCopy(draft).catch(() => undefined);
    throw error;
  }
  return { path, opened: await openProjectFile(path, options) };
}

/**
 * What Open version says once it's done: the copy opened, or kept for later; with whatever the copy's open said
 * itself after it (a picture brought out of the Trash), since a second notice would hide that one.
 */
export function versionCopyNote(version: NamedVersion, copy: VersionCopy): string {
  const name = fileStem(copy.path);
  return withOpenNote(copy.opened ? t('versions.opened', { version: version.name, name }) : t('versions.saved', { version: version.name, name }));
}
