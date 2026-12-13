import { storedFileSizes } from '../model/attachment';
import type { SbdRecord } from '../model/record';
import { fileSpace } from './compact';
import type { ProjectFile } from './driver';

// The size line (D.7, docs/SBD_FORMAT.md, The size line): the project's size as Settings → Storage measures it, and the
// stored bytes of its files, each SHA-256 once, the Trash's included. A file's size is its record's `byte_size`, counted
// only for bytes the project still holds (Empty Trash deletes them for good).

/** Which of these SHA-256s the project holds bytes for. */
export async function heldFiles(file: ProjectFile, hashes: readonly string[]): Promise<Set<string>> {
  if (hashes.length === 0) return new Set();
  const rows = await file.query('SELECT sha256 FROM media_files WHERE sha256 IN (SELECT value FROM json_each(?))', [JSON.stringify(hashes)]);
  return new Set(rows.map((row) => String(row.sha256)));
}

export interface ProjectSizes {
  /** The .sbd's size, in bytes. */
  project: number;
  /** Its files' stored bytes, each once. */
  files: number;
}

export async function projectSizes(file: ProjectFile, records: Readonly<Record<string, SbdRecord>>): Promise<ProjectSizes> {
  const sizes = storedFileSizes(records);
  const [space, held] = await Promise.all([fileSpace(file), heldFiles(file, [...sizes.keys()])]);
  let files = 0;
  for (const [sha, size] of sizes) if (held.has(sha)) files += size;
  return { project: space.bytes, files };
}

/**
 * The type each of these SHA-256s is stored under in `media_files`, as written from the bytes' own signature when the
 * file was added (fileMime.ts): what decides a stored file's kind (D.7 review, L1 and L2), never its record's `mime` or
 * name. A hash the project holds no bytes for isn't in the map.
 */
export async function storedMimes(file: ProjectFile, hashes: readonly string[]): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  for (const sha of new Set(hashes)) {
    const [row] = await file.query('SELECT mime FROM media_files WHERE sha256 = ?', [sha]);
    if (row) found.set(sha, String(row.mime));
  }
  return found;
}
