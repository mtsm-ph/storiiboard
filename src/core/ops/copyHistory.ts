import type { ProjectFile } from '../storage/driver';

// What a department copy's own changes wrote here, read from the project's History (D.7 part 2b, review rounds 2 and 3):
// the op groups that applied one of the copy's suggestions (by a person, or in a trusted bring-in), and the folders and
// files some other step wrote since a time. The bring-in reads the first (heldSince: the copy's own applied change is no
// move); a copy's folder trash reads the second (folderHistorySince: what something else wrote below the folder since the
// change came in, the copy never saw). Reads only; History is append-only, so a later step only adds to what these find.

/**
 * The op groups since `since` in which a suggestion of this copy became applied: its op's `after` is the copy's
 * suggestion with `status` `approved`, and its `before` wasn't (made applied in a trusted bring-in, or applied by a
 * person). The suggestion's type is looked for in the op's first bytes before any JSON is read, as the other readers of
 * suggestions in the log do.
 */
export async function ownApplyGroups(file: ProjectFile, copyId: string, since: string): Promise<Set<string>> {
  const groups = new Set<string>();
  for (const row of await file.query(
    `SELECT DISTINCT o.group_id AS g FROM ops o JOIN op_groups g ON g.id = o.group_id
      WHERE g.timestamp > ? AND instr(substr(o.after, 1, 300), '"type":"suggestion"') > 0
        AND json_extract(o.after, '$.type') = 'suggestion' AND json_extract(o.after, '$.props.source') = 'copy'
        AND json_extract(o.after, '$.props.copy_id') = ? AND json_extract(o.after, '$.props.status') = 'approved'
        AND coalesce(json_extract(o.before, '$.props.status'), '') <> 'approved'`,
    [new Date(since).toISOString(), copyId],
  )) {
    groups.add(String(row.g));
  }
  return groups;
}

/**
 * The folders and files any step since `since` wrote, but those this copy's own applied changes wrote (ownApplyGroups):
 * what a copy's folder trash brought in at `since` never saw. Empty for a time that can't be read: nothing is read then,
 * and the caller passes no History at all rather than this.
 */
export async function foreignWritesSince(file: ProjectFile, copyId: string, since: string): Promise<Set<string>> {
  const written = new Set<string>();
  if (Number.isNaN(Date.parse(since))) return written;
  const own = await ownApplyGroups(file, copyId, since);
  for (const row of await file.query(
    `SELECT o.record_id AS id, o.group_id AS g FROM ops o JOIN op_groups g ON g.id = o.group_id
      WHERE g.timestamp > ? AND json_extract(coalesce(o.after, o.before), '$.type') IN ('folder', 'media')`,
    [new Date(since).toISOString()],
  )) {
    if (!own.has(String(row.g))) written.add(String(row.id));
  }
  return written;
}

/** What a copy's suggestion is read with when it is a folder's trash: what else wrote folders and files since it came in. */
export interface FolderHistory {
  /** Folders and files a step other than the copy's own applied changes wrote since the change came in. */
  readonly foreignSince: ReadonlySet<string>;
  /**
   * The newest step's time when History was read: anything written later is past what the read saw, so it reads as
   * unseen. Absent: no step since but the reader's own (a trusted bring-in's group).
   */
  readonly through?: string;
}

/** foreignWritesSince, with the time of the newest step it could see. */
export async function folderHistorySince(file: ProjectFile, copyId: string, since: string): Promise<FolderHistory> {
  const [row] = await file.query('SELECT MAX(timestamp) AS t FROM op_groups');
  const through = typeof row?.t === 'string' ? row.t : new Date(0).toISOString();
  return { foreignSince: await foreignWritesSince(file, copyId, since), through };
}
