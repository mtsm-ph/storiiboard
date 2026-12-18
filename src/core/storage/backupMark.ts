import type { Statement } from './driver';

// The one complete backup's mark (docs/SBD_FORMAT.md, "Backups: the one complete copy"): a `meta` row only the whole
// copy's writer will put in a checked backup. Nothing writes or reads it yet; every place that could carry it along
// into another file drops it first, so when it exists only the file it was written for holds it: a project at open
// (project.ts), every twin (fileIdentity.ts), JSON export and import (projectJson.ts), and every backup as it is made
// (backup.rs's give_own_file_id, and the node and memory drivers beside it).

/** The mark's `meta` key. Must match `MARK_KEY` in src-tauri/src/backup.rs (backupMark.test.ts reads it from there). */
export const MARK_KEY = 'backup_checked';

/** Deletes the mark, if the file holds one. */
export function dropMark(): Statement {
  return { sql: 'DELETE FROM meta WHERE key = ?', params: [MARK_KEY] };
}
