import type { SqlDriver } from './driver';

// node:path isn't available in the webview, and a path here can come from either a Mac or Windows. Only the file
// name is ever needed above the drivers, so this is all there is.

/** `/Projects/Bey County.sbd` → `Bey County.sbd`; Windows separators work too. */
export function fileName(path: string): string {
  return path.split(/[/\\]/).pop() ?? path;
}

/**
 * A path as the system compares it, for telling whether two spellings name the same file: separators made the same,
 * and on Windows (a drive letter or a share) in any case, as NTFS and SMB match names. `Z:\Shoots\A.sbd` and
 * `z:/shoots/a.sbd` give one key; a Mac or Linux path keeps its case.
 */
export function pathKey(path: string): string {
  const same = path.replace(/\\/g, '/');
  return /^[A-Za-z]:\//.test(same) || same.startsWith('//') ? same.toLowerCase() : same;
}

/** How long asking the system whether two paths are one file may take before the paths' text decides. */
export const SAME_FILE_WAIT_MS = 2 * 1000;

/**
 * Whether two paths name one file. The same text always does, and two file names that differ (in any case) never do,
 * without asking: one of the paths may sit on a share that has stopped answering, and asking would wait on it before
 * the open even shows. A link by another name is still one file to Rust, which refuses a second open of it
 * (`OpenFiles::add`). Otherwise the driver asks the system (`same_file` in the desktop app, sbd.rs: links followed, a
 * mapped drive resolved where the system can) for at most `limitMs`, and a driver that can't, an ask that fails or one
 * that runs past it compares `pathKey`s. Which project is open and which is still closing are compared through this.
 */
export async function isSameFile(
  driver: Pick<SqlDriver, 'sameFile'>,
  path: string,
  other: string,
  limitMs = SAME_FILE_WAIT_MS,
): Promise<boolean> {
  if (path === other) return true;
  if (fileName(path).toLowerCase() !== fileName(other).toLowerCase()) return false;
  if (driver.sameFile) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const answer = await Promise.race([
        driver.sameFile(path, other),
        new Promise<undefined>((resolve) => {
          timer = setTimeout(() => {
            resolve(undefined);
          }, limitMs);
        }),
      ]);
      if (answer !== undefined) return answer;
    } catch {
      // Asking never stops an open: the paths' text decides.
    } finally {
      clearTimeout(timer);
    }
  }
  return pathKey(path) === pathKey(other);
}

/** `/Projects/Bey County.sbd` → `Bey County`: the `<Project>` in backup names. */
export function fileStem(path: string): string {
  return fileName(path).replace(/\.sbd$/i, '');
}
