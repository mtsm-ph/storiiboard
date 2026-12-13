import type { Department } from '../model/department';
import {
  allChildFolders,
  departmentRoot,
  folderDepth,
  folderName,
  folderParentId,
  folderSubtree,
  isFolderFile,
  isInSubtree,
  isLiveFolder,
  isRootFolder,
  MAX_FOLDER_DEPTH,
  subtreeHeight,
} from '../model/folder';
import type { SbdRecord } from '../model/record';
import { recordsOfType } from '../model/recordIndex';
import type { Change } from './ops';
import { keyAfterKeys } from './order';

// The edits folders take (docs/SBD_FORMAT.md, Folders (D.7, part 1)), each worked out from the records as they are and
// applied as one op group by the caller, so one ⌘Z: a folder made (a `create`), renamed (an `update` of `name`), moved
// (a `move` within the tree), sent to the Trash with everything below it, and brought back. Each returns no change when
// the edit can't be made: a name that can't be one, a move into itself, a tree deeper than 32 folders.

type Records = Readonly<Record<string, SbdRecord>>;

/** The key after the parent's last child's, or after its last readable one past an odd imported key (6.23). */
const nextKey = (records: Records, parentId: string): string =>
  keyAfterKeys(
    Object.values(records)
      .filter((r) => r.parentId === parentId)
      .map((r) => r.sortKey),
  );

/** Why a new folder can't be made: its name, or the depth (a folder 32 deep holds no folder). Null when it can. */
export function newFolderRefusal(records: Records, projectId: string, parentId: string, typed: string): 'name' | 'depth' | 'place' | null {
  if (folderName(typed) === null) return 'name';
  const depth = folderDepth(records, projectId, parentId);
  const project = records[projectId];
  if (depth === null || !project || project.trashedAt !== null) return 'place';
  return depth + 1 > MAX_FOLDER_DEPTH ? 'depth' : null;
}

/** A new folder named `typed` under the project or a live folder, while it stays within 32 folders deep. */
export function newFolder(records: Records, projectId: string, parentId: string, typed: string, id: string = crypto.randomUUID()): Change[] {
  const name = folderName(typed);
  if (name === null || newFolderRefusal(records, projectId, parentId, typed) !== null) return [];
  return [{ kind: 'create', record: { id, type: 'folder', parentId, sortKey: nextKey(records, parentId), props: { name } } }];
}

/**
 * The edit that opens a department's folder in Assets: its root, made the first time it's opened in the project (never
 * ahead, as a department's board is, and never in a department's copy, whose department's folder comes from the
 * project). One in the Trash is brought back rather than made twice; one that's there needs nothing.
 */
export function openDepartmentFolder(
  records: Records,
  projectId: string,
  department: Department,
  options: { inCopy?: boolean; id?: string } = {},
): Change[] {
  const project = records[projectId];
  if (options.inCopy === true || !project || project.trashedAt !== null || departmentRoot(records, projectId, department)) return [];
  const trashed = recordsOfType(records, 'folder')
    .filter((r) => r.parentId === projectId && r.trashedAt !== null && r.props.department === department)
    .sort((a, b) => (a.createdAt !== b.createdAt ? (a.createdAt < b.createdAt ? -1 : 1) : a.id < b.id ? -1 : 1))[0];
  if (trashed) return restoreFolder(records, projectId, trashed.id);
  const id = options.id ?? crypto.randomUUID();
  return [{ kind: 'create', record: { id, type: 'folder', parentId: projectId, sortKey: nextKey(records, projectId), props: { name: null, department } } }];
}

/** A folder's new name. Never a root's (it reads as its department), and nothing when the name is the same or can't be one. */
export function renameFolder(records: Records, projectId: string, id: string, typed: string): Change[] {
  const folder = records[id];
  const name = folderName(typed);
  if (!folder || !isLiveFolder(records, projectId, id) || isRootFolder(folder, projectId) || name === null || folder.props.name === name) return [];
  return [{ kind: 'update', id, set: { name } }];
}

/**
 * Whether a folder can move under `parentId`: never a root, never into itself or below itself, and the whole subtree it
 * takes within 32 folders deep, the folders in the Trash below it counted too, so a restore can't later pass 32 (a
 * folder 30 deep can't take a subtree 3 deep).
 */
export function canMoveFolder(records: Records, projectId: string, id: string, parentId: string): boolean {
  const folder = records[id];
  if (!folder || !isLiveFolder(records, projectId, id) || isRootFolder(folder, projectId)) return false;
  const depth = folderDepth(records, projectId, parentId);
  if (depth === null || isInSubtree(records, projectId, id, parentId)) return false;
  return depth + subtreeHeight(records, projectId, id) <= MAX_FOLDER_DEPTH;
}

/** A folder moved to the end of another folder, or to the project's own folders. Nothing when it's there already. */
export function moveFolder(records: Records, projectId: string, id: string, parentId: string): Change[] {
  const folder = records[id];
  if (!folder || folder.parentId === parentId || !canMoveFolder(records, projectId, id, parentId)) return [];
  return [{ kind: 'move', id, parentId, sortKey: nextKey(records, parentId) }];
}

/**
 * A folder to the Trash in one op group: it, every live folder below it and every live file whose `folder_id` names one
 * of them, so they all carry the same `trashed_at` and `trashed_by` and Restore brings them back together.
 */
export function trashFolder(records: Records, projectId: string, id: string): Change[] {
  const folders = folderSubtree(records, projectId, id);
  if (folders.length === 0 || records[id]?.type !== 'folder') return [];
  const ids = new Set(folders.map((f) => f.id));
  const files = recordsOfType(records, 'media').filter(
    (r) => r.trashedAt === null && isFolderFile(records, r) && typeof r.props.folder_id === 'string' && ids.has(r.props.folder_id),
  );
  return [...files.map((f): Change => ({ kind: 'trash', id: f.id })), ...folders.map((f): Change => ({ kind: 'trash', id: f.id }))];
}

/**
 * The folders in the Trash at and above `folderId`, the highest first, walked as the tree reads them (folderParentId):
 * what a file or a folder whose folder is in the Trash brings back with it. Stops at a live folder, the project, or
 * anything else.
 */
export function trashedFoldersAbove(records: Records, projectId: string, folderId: string | null): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  let at = folderId && Object.hasOwn(records, folderId) ? records[folderId] : undefined;
  while (at && at.type === 'folder' && at.trashedAt !== null && at.id !== projectId && !seen.has(at.id) && out.length < MAX_FOLDER_DEPTH * 4) {
    seen.add(at.id);
    out.push(at.id);
    const parentId: string | null = folderParentId(records, projectId, at);
    at = parentId && Object.hasOwn(records, parentId) ? records[parentId] : undefined;
  }
  return out.reverse();
}

/** A trashed folder and every folder and file that went to the Trash with it, in the same step, below it. */
export function trashedWithFolder(records: Records, projectId: string, folder: SbdRecord): { folders: string[]; files: string[] } {
  const same = (r: SbdRecord) => r.trashedAt !== null && r.trashedAt === folder.trashedAt && r.trashedBy === folder.trashedBy;
  const folders = [folder.id];
  const taken = new Set(folders);
  for (let i = 0; i < folders.length; i += 1) {
    for (const child of allChildFolders(records, projectId, folders[i] ?? '')) {
      if (!taken.has(child.id) && same(child)) {
        taken.add(child.id);
        folders.push(child.id);
      }
    }
  }
  const files = recordsOfType(records, 'media')
    .filter((r) => isFolderFile(records, r) && same(r) && typeof r.props.folder_id === 'string' && taken.has(r.props.folder_id))
    .map((r) => r.id);
  return { folders, files };
}

/**
 * A folder back from the Trash in one op group: each folder in the Trash at and above it, each with every folder and
 * file that went to the Trash with it in the same step (as a scene comes back whole), not ones deleted before. Files
 * come last, so the Trash can bring each back by its own rule.
 */
export function restoreFolder(records: Records, projectId: string, id: string): Change[] {
  const folder = records[id];
  if (!folder || folder.type !== 'folder' || folder.trashedAt === null) return [];
  const folders: string[] = [];
  const files: string[] = [];
  for (const restoring of trashedFoldersAbove(records, projectId, id)) {
    const record = records[restoring];
    if (!record) continue;
    const step = trashedWithFolder(records, projectId, record);
    folders.push(...step.folders);
    files.push(...step.files);
  }
  return [...new Set([...folders, ...files])].map((restoring): Change => ({ kind: 'restore', id: restoring }));
}

/** Where a folder would sit, counted up to the project with no limit; null for a chain that doesn't reach it. */
function depthUnbounded(records: Records, projectId: string, id: string): number | null {
  const seen = new Set<string>();
  let at: string | null = id;
  let depth = 0;
  while (at !== null && at !== projectId) {
    const record: SbdRecord | undefined = Object.hasOwn(records, at) ? records[at] : undefined;
    if (!record || record.type !== 'folder' || record.trashedAt !== null || seen.has(at)) return null;
    seen.add(at);
    depth += 1;
    at = folderParentId(records, projectId, record);
  }
  return at === projectId ? depth : null;
}

/**
 * Whether these changes would bring a folder back deeper than 32 (a folder moved deep while what was below it was in
 * the Trash, in a file from before the move counted it): the Trash says so rather than restore it.
 */
export function restoresTooDeep(records: Records, projectId: string, changes: readonly Change[]): boolean {
  const back = new Set(changes.flatMap((c) => (c.kind === 'restore' && records[c.id]?.type === 'folder' ? [c.id] : [])));
  if (back.size === 0) return false;
  const after: Record<string, SbdRecord> = { ...records };
  for (const id of back) {
    const record = records[id];
    if (record) after[id] = { ...record, trashedAt: null, trashedBy: null };
  }
  return [...back].some((id) => (depthUnbounded(after, projectId, id) ?? 0) > MAX_FOLDER_DEPTH);
}

/** A file put in a folder, or taken out of its folder (null): an `update` of its `folder_id`. */
export function fileToFolder(records: Records, projectId: string, fileId: string, folderId: string | null): Change[] {
  const file = records[fileId];
  if (!file || file.trashedAt !== null || !isFolderFile(records, file)) return [];
  if (folderId === null) return file.props.folder_id === undefined ? [] : [{ kind: 'update', id: fileId, unset: ['folder_id'] }];
  if (!isLiveFolder(records, projectId, folderId) || file.props.folder_id === folderId) return [];
  return [{ kind: 'update', id: fileId, set: { folder_id: folderId } }];
}
