import { invoke } from '@tauri-apps/api/core';
import type { ProjectFile } from './driver';

// Files kept beside the project (D.7 part 3b), as the page asks Rust about them (src-tauri/src/beside.rs). Rust alone
// reaches such a file, by the video's rule: one dropped or chosen this session, one remembered on this computer, or one
// inside the project's own folder that a live record names by a relative path. The page names a path; Rust decides.
// The browser build (the end-to-end tests) keeps no file beside a project: it reaches none, saves no copy of one and
// copies none beside a department's copy.

/** Whether a beside file is where its record says, and its size. */
export interface BesideStatus {
  exists: boolean;
  size: number | null;
}

/** Each path's status, in order: null for one Rust won't reach ("Not checked"). The browser build reaches none. */
export function besideStatus(paths: readonly string[], handle: number | undefined, desktop: boolean): Promise<(BesideStatus | null)[]> {
  if (!desktop) return Promise.resolve(paths.map(() => null));
  return invoke<(BesideStatus | null)[]>('beside_status', { paths, handle: handle ?? null });
}

/**
 * Save a copy of a beside file (D.7 part 3b): the Save dialog suggests `saveAs`, then Rust copies the file from where it
 * is reached to the file chosen, written whole and marked as coming from another project (src-tauri/src/mark.rs) before
 * it takes that name. Resolves to the name saved under and whether the drive couldn't hold the mark (the file is saved
 * all the same), or null when the dialog was cancelled.
 */
export async function saveBesideCopy(path: string, handle: number | undefined, saveAs: string): Promise<{ name: string; notMarked: boolean } | null> {
  const dest = await invoke<string | null>('export_choose_file', { name: saveAs });
  if (dest === null) return null;
  const mark = await invoke<'marked' | 'not_marked' | 'does_not_apply'>('beside_save_copy', { path, handle: handle ?? null, dest });
  return { name: dest.split(/[/\\]/).pop() ?? saveAs, notMarked: mark === 'not_marked' };
}

/**
 * Remembers a file the page has just added as a beside file (or relinked one to), so the project reaches it again after
 * a restart, as a video handed over is (Rust's `beside_remember`: only one handed over this session, over 50 MB, of a
 * kind Save a copy gives back, and never a picture). Called once the Add or the Relink is made, never for a cancelled
 * one. The browser build keeps no path.
 */
export async function rememberBeside(path: string, handle: number | undefined, desktop: boolean): Promise<void> {
  if (!desktop) return;
  // Rust remembers it only once the open project (`handle`) holds it as a beside file.
  await invoke<boolean>('beside_remember', { path, handle: handle ?? null }).catch(() => false);
}

/** What copying a department's copy's ticked beside files made: a token to remove it by, the folder, the names. */
export interface BesideCopied {
  token: string;
  /** The folder's own name beside the copy: `<Copy name> Files`, or `… Files 2` when that was taken. */
  folder: string;
  /** Each file's name in the folder, in the order given (`name (2).ext` for a second of one name). */
  names: string[];
  /** How many of them the drive couldn't mark as coming from another project (src-tauri/src/mark.rs): copied all the same. */
  unmarked?: number;
}

/**
 * Copies a department's copy's ticked beside files whole into a folder made new beside it (D.7 part 3b). `make` runs on
 * the copy's staged file (createWhole), once its rows are in and before it is named: Rust takes the place beside it from
 * that staged file (its name picked in the app's own Save dialog), never from the page, and keeps what it made once the
 * staged file is named, in that same step. `stop` is Cancel: the copy of that staged file stops at its next read.
 * `remove` takes away what it made (the files still the ones made, then the folder when empty) when the copy then fails,
 * answering the folder's name when files had to stay.
 */
export interface BesideCopier {
  make(staged: ProjectFile, paths: readonly string[], handle: number | undefined): Promise<BesideCopied>;
  stop(staged: ProjectFile): Promise<void>;
  remove(token: string): Promise<string | null>;
}

/** Said when a copy's beside files are asked of the browser build (`error.besideDesktopOnly`). */
export const BESIDE_DESKTOP_ONLY = 'Files beside the project are copied only in the desktop app.';

/** The copier the app uses: Rust's in the desktop app; the browser build refuses, so the copy isn't made. */
export function besideCopier(desktop: boolean): BesideCopier {
  if (!desktop) {
    return {
      make: () => Promise.reject(new Error(BESIDE_DESKTOP_ONLY)),
      stop: () => Promise.resolve(),
      remove: () => Promise.resolve(null),
    };
  }
  return {
    make: (staged, paths, handle) =>
      staged.nativeHandle === undefined
        ? Promise.reject(new Error(BESIDE_DESKTOP_ONLY))
        : invoke<BesideCopied>('beside_copy_files', { staged: staged.nativeHandle, paths, handle: handle ?? null }),
    stop: (staged) => (staged.nativeHandle === undefined ? Promise.resolve() : invoke('beside_copy_stop', { staged: staged.nativeHandle })),
    remove: (token) => invoke<string | null>('beside_copy_remove', { token }),
  };
}
