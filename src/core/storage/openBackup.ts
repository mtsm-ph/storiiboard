import { backupFileName, MAX_COPIES as BACKUPS_A_MINUTE, migrationBackupName } from './backups';
import type { SqlDriver, StoreRebuild } from './driver';
import { markTwin } from './fileIdentity';
import { fileStem } from './paths';

// Open backup (CLAUDE.md, The .sbd project file): a backup opens as a separate project and never replaces the
// original. The person works on a copy, not on the backup itself, which pruning may delete later.

const lastSeparator = (path: string) => Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));

/** `/Films/Backups/Bey County 2026-11-02 14-05.sbd` → `/Films/Backups`. */
function folderOf(path: string): string {
  return path.slice(0, Math.max(lastSeparator(path), 0));
}

/**
 * Where the copy goes: beside the project the backup came from (out of its Backups folder), named after the
 * backup, `Bey County 2026-11-02 14-05 (from backup).sbd`. A second copy of the same backup gets a number.
 * `besideFolder` says where the project is, for backups kept in a folder on this computer (a synced project's).
 */
export function backupCopyPath(backupPath: string, attempt = 1, besideFolder?: string): string {
  const separator = backupPath[lastSeparator(backupPath)] ?? '/';
  let folder = besideFolder ?? folderOf(backupPath);
  if (besideFolder === undefined && /(^|[/\\])Backups$/.test(folder)) folder = folderOf(folder);
  const suffix = attempt > 1 ? ` (from backup ${String(attempt)})` : ' (from backup)';
  return `${folder}${separator}${fileStem(backupPath)}${suffix}.sbd`;
}

const MAX_COPIES = 50;

/** Puts a file at the first free path `pathFor` gives, with `put`, which refuses a path that's taken; returns it. */
async function putAtFree(pathFor: (attempt: number) => string, put: (dest: string) => Promise<void>): Promise<string> {
  for (let attempt = 1; attempt <= MAX_COPIES; attempt += 1) {
    const dest = pathFor(attempt);
    try {
      await put(dest);
      return dest;
    } catch (error) {
      if (!(error instanceof Error && error.message === 'A file already exists at that path.')) throw error;
    }
  }
  throw new Error('There are many copies of this project here already; move some of them first.');
}

/** Said when a copy's draft or name beside the project would be too long a path (`error.copyPathTooLong`). */
export const COPY_PATH_TOO_LONG = 'This project’s folder path is too long to put a copy beside it. Move the project to a folder with a shorter path, then try again.';

/** Said when the file to copy isn't a project (`error.notAProject`). */
const NOT_A_PROJECT = "This file isn't a Storiiboard project.";

/** What starts every draft of Open backup and Open a copy: a marker no version's draft or project name can make. */
export const COPY_DRAFT_MARKER = '.~sbd-draft-';

/**
 * A hidden draft beside `path`, `.~sbd-draft-0a1b2c3d <name>.sbd` (D.6b's additions). Open version's drafts begin with
 * the project's own name (versionCopyPaths), so the marker keeps the two apart: the leftover sweep (sbd.rs,
 * is_copy_draft_name) can never take a version's draft for one of these.
 */
export function draftBeside(path: string): string {
  const separator = path[lastSeparator(path)] ?? '/';
  return `${folderOf(path)}${separator}${COPY_DRAFT_MARKER}${crypto.randomUUID().slice(0, 8)} ${fileStem(path)}.sbd`;
}

/**
 * Copies `source` to the first free path `pathFor` gives, and returns it. The copy is a separate project, a twin of the one
 * copied (D.6b's additions): written first as a hidden draft beside its place, given a file id of its own there (every
 * `copies` entry lacking `file_id` null, or no `copies` row when that wouldn't fit) on its own connection, and only then
 * named, as createWhole makes a file whole. A crash never leaves a copy holding the project's id under a project's name;
 * a failure deletes the draft.
 */
async function copyToFree(source: string, driver: SqlDriver, pathFor: (attempt: number) => string): Promise<string> {
  return (await copyToFreeWith(driver, pathFor, async (dest) => {
    await driver.copy(source, dest);
    return null;
  })).path;
}

/** A backup's copy, and what its rebuild couldn't find (null for a complete backup). */
export interface BackupCopy {
  path: string;
  rebuilt: StoreRebuild | null;
}

/** copyToFree, with the copy made by `copy` into the draft, whose answer comes back with the path. */
async function copyToFreeWith(
  driver: SqlDriver,
  pathFor: (attempt: number) => string,
  copy: (draft: string) => Promise<StoreRebuild | null>,
): Promise<BackupCopy> {
  const draft = draftBeside(pathFor(1));
  // The draft and the copy's names must fit the disk and SQLite, as Open version's do (versionCopyPaths).
  if (!fits(draft) || !fits(pathFor(MAX_COPIES))) throw new Error(COPY_PATH_TOO_LONG);
  const rebuilt = await copy(draft);
  try {
    const copy = await driver.open(draft);
    try {
      // A SQLite file that isn't a project has no meta table: refused in the app's own words, never SQLite's.
      const [meta] = await copy.query("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'meta'");
      if (meta === undefined) throw new Error(NOT_A_PROJECT);
      await markTwin(copy);
    } finally {
      await copy.close();
    }
    return { path: await keepCopyAtFree(draft, driver, pathFor), rebuilt };
  } catch (error) {
    await driver.dropCopy(draft).catch(() => undefined);
    throw error;
  }
}

/** Copies a backup next to its project and returns the copy's path, for the caller to open. */
export function copyBackup(source: string, driver: SqlDriver, besideFolder?: string): Promise<string> {
  return copyToFree(source, driver, (attempt) => backupCopyPath(source, attempt, besideFolder));
}

/**
 * Open backup's copy (D.7 part 4): as copyBackup, and a backup in the store's form is rebuilt complete by the driver
 * (the desktop app's `copyBackup`, which reads `files/` beside the backup; the page never names it). Returns the copy's
 * path and what the rebuild couldn't find, for the note once it's open.
 */
export function copyBackupRebuilt(source: string, driver: SqlDriver, besideFolder?: string): Promise<BackupCopy> {
  return copyToFreeWith(
    driver,
    (attempt) => backupCopyPath(source, attempt, besideFolder),
    async (draft) => {
      if (driver.copyBackup) return driver.copyBackup(source, draft);
      await driver.copy(source, draft);
      return null;
    },
  );
}

/** The folder a file is in. */
export function folderOfPath(path: string): string {
  return folderOf(path);
}

/** A file in a folder, with the folder's own separator. */
export function joinPath(folder: string, name: string): string {
  const separator = folder.includes('\\') && !folder.includes('/') ? '\\' : '/';
  return `${folder}${separator}${name}`;
}

/** `/Films/Bey County.sbd` → `/Films/Bey County (copy).sbd`, then `(copy 2)`. */
export function copyPath(source: string, label: string, attempt = 1): string {
  const suffix = attempt > 1 ? ` (${label} ${String(attempt)})` : ` (${label})`;
  return `${folderOf(source)}${source[lastSeparator(source)] ?? '/'}${fileStem(source)}${suffix}.sbd`;
}

/** Copies a project beside itself, for Open a copy when another computer has it open. */
export function copyBeside(source: string, label: string, driver: SqlDriver): Promise<string> {
  return copyToFree(source, driver, (attempt) => copyPath(source, label, attempt));
}

/** A name in a folder is at most 255 bytes of UTF-8 on APFS and ext4, and 255 UTF-16 units on NTFS. */
const MAX_NAME = 255;
/**
 * SQLite on Windows opens a path of at most 259 characters (MAX_PATH, less its terminator), and a project's journal
 * sits at the same path with `-journal` added, so that must fit too. Macs and Linux take far longer paths.
 */
const MAX_WINDOWS_PATH = 259;

const isWindowsPath = (path: string) => /^[A-Za-z]:[\\/]/.test(path) || path.startsWith('\\\\');

const nameFits = (name: string) => new TextEncoder().encode(name).length <= MAX_NAME && name.length <= MAX_NAME;

/** Whether a project file at `path`, its journal and its lock file all have names and paths the disk can hold. */
function fits(path: string): boolean {
  const name = path.slice(lastSeparator(path) + 1);
  if (![`${name}-journal`, `.${name}.lock`].every(nameFits)) return false;
  return !isWindowsPath(path) || `${path}-journal`.length <= MAX_WINDOWS_PATH;
}

/** Any time: the stamp in a backup's name is always the same length. */
const ANY_TIME = new Date(2026, 10, 4, 9, 0);
/** A two-digit schema, so a copy made now can still be upgraded for years. */
const LATER_SCHEMA = 99;

/**
 * Whether the backups a project at `path` will need can be written too, as SQLite writes them, each under its name
 * with `.partial` added until it's complete (src-tauri/src/backup.rs): its scheduled backups in `Backups/` beside it,
 * and the copy made before a schema upgrade, beside it, without which the upgrade refuses to run and the project
 * won't open. A synced project's backups go to a folder on this computer instead, whose path isn't known here; their
 * names are the same, so the name check covers them.
 */
function backupsFit(path: string): boolean {
  const folder = folderOf(path);
  const separator = path[lastSeparator(path)] ?? '/';
  const name = path.slice(lastSeparator(path) + 1);
  // The longest a scheduled backup's name gets: a minute's last copy.
  const scheduled = `${backupFileName(fileStem(path), ANY_TIME, BACKUPS_A_MINUTE)}.partial`;
  const migration = `${migrationBackupName(name, LATER_SCHEMA, ANY_TIME)}.partial`;
  if (![scheduled, migration].every(nameFits)) return false;
  if (!isWindowsPath(path)) return true;
  const paths = [`${folder}${separator}Backups${separator}${scheduled}`, `${folder}${separator}${migration}`];
  return paths.every((p) => p.length <= MAX_WINDOWS_PATH);
}

/**
 * Open version's copy (1.23): beside the project, named after the version, `Bey County (Board sent to client).sbd`
 * (then `(Board sent to client 2)`), and the draft it's made and restored in first, `.Bey County (Board sent to
 * client) 0a1b2c3d.sbd`, hidden on a Mac. A version's name can be 80 characters, which in Japanese or Chinese is about
 * 240 bytes, so a name that would make a file name or a path too long for the disk or SQLite is shortened to fit: the
 * copy's own, and those of the backups it will need, scheduled and before an upgrade.
 */
export function versionCopyPaths(source: string, versionName: string, draftId: string): { draft: string; path: (attempt: number) => string } {
  const folder = folderOf(source);
  const separator = source[lastSeparator(source)] ?? '/';
  const stem = fileStem(source);
  // What a file name can't hold on Windows or a Mac.
  // eslint-disable-next-line no-control-regex
  const cleaned = versionName.replace(/[/\\:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim() || 'version';
  // Shortened a whole character at a time, so an emoji or an accented letter is never cut in half.
  const characters = Array.from(new Intl.Segmenter().segment(cleaned), (part) => part.segment);
  for (let length = characters.length; length > 0; length -= 1) {
    const label = characters.slice(0, length).join('').trimEnd();
    const paths = {
      draft: `${folder}${separator}.${stem} (${label}) ${draftId}.sbd`,
      path: (attempt: number) => copyPath(source, label, attempt),
    };
    // The draft is never backed up or upgraded: it's renamed or deleted in the same Open version.
    if (fits(paths.draft) && fits(paths.path(MAX_COPIES)) && backupsFit(paths.path(MAX_COPIES))) return paths;
  }
  throw new Error('This project’s folder path is too long to put a copy beside it. Move the project to a folder with a shorter path, then open the version again.');
}

/** Gives a draft copy (ProjectFile.saveCopy) the first free name `pathFor` gives, and returns it. */
export function keepCopyAtFree(draft: string, driver: SqlDriver, pathFor: (attempt: number) => string): Promise<string> {
  return putAtFree(pathFor, (dest) => driver.keepCopy(draft, dest));
}
