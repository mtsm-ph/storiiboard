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

/**
 * Whether two paths name one file. The same text always does; otherwise the driver asks the system (`same_file` in the
 * desktop app, sbd.rs: links followed, a mapped drive resolved where the system can), and a driver that can't, or an
 * ask that fails, compares `pathKey`s. Which project is open and which is still closing are compared through this.
 */
export async function isSameFile(driver: Pick<SqlDriver, 'sameFile'>, path: string, other: string): Promise<boolean> {
  if (path === other) return true;
  if (driver.sameFile) {
    try {
      return await driver.sameFile(path, other);
    } catch {
      // Asking never stops an open: the paths' text decides.
    }
  }
  return pathKey(path) === pathKey(other);
}

/** `/Projects/Bey County.sbd` → `Bey County`: the `<Project>` in backup names. */
export function fileStem(path: string): string {
  return fileName(path).replace(/\.sbd$/i, '');
}
