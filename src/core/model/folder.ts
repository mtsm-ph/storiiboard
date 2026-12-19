import { getLocale, t } from '../i18n';
import { attachmentFields, attachmentHolder } from './attachment';
import { DEPARTMENT_LABELS, DEPARTMENTS, isDepartment, type Department } from './department';
import type { SbdRecord } from './record';
import { keptFor, recordsOfType } from './recordIndex';

// Folders in the Assets tile (docs/SBD_FORMAT.md, Folders (D.7, part 1)): a `folder` record under the project or under
// another folder, so the tree is the records' own. A department's root folder is a folder under the project with a known
// `department` and no name; it reads as its department's label in the language in use, as a department's board does.
// A file (an Assets PDF, link, kept script or `file`) is in a folder by its `folder_id` prop, never by its parent, so
// filing an attachment never detaches it from what it's on.
//
// Every reader here reads one index, made once per records object (recordIndex.ts, 6.21): an edit costs one pass over
// the folders and the media, never a scan per folder row.

type Records = Readonly<Record<string, SbdRecord>>;

/** At most this many folders deep, the folder under the project counted as 1. */
export const MAX_FOLDER_DEPTH = 32;

/** A folder's typed name: trimmed, 1 to 200 characters. */
export const MAX_FOLDER_NAME = 200;

/** A folder's name as typed, trimmed; null when it can't be a name (empty, or longer than 200 characters). */
export function folderName(typed: string): string | null {
  const trimmed = typed.trim();
  // Counted in code points, not UTF-16 units, so a name in a script outside the Basic Multilingual Plane isn't cut short.
  const length = Array.from(trimmed).length;
  return length >= 1 && length <= MAX_FOLDER_NAME ? trimmed : null;
}

/** The department a folder record names as a root, if it is shaped as one: under the project, with a known department. */
function rootDepartment(folder: SbdRecord, projectId: string): Department | null {
  return folder.type === 'folder' && folder.parentId === projectId && isDepartment(folder.props.department) ? folder.props.department : null;
}

/** Oldest first by `created_at`, then by id: the one rule that picks a department's root of two. */
export const byMade = (a: SbdRecord, b: SbdRecord): number =>
  a.createdAt !== b.createdAt ? (a.createdAt < b.createdAt ? -1 : 1) : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

const bySortKey = (a: SbdRecord, b: SbdRecord): number => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : byMade(a, b));

/** One entry of the tree as the Assets tile lists it. */
export interface FolderEntry {
  folder: SbdRecord;
  depth: number;
}

interface FolderIndex {
  /** Each department's root: of its live roots, the first by created_at, then id. */
  roots: ReadonlyMap<Department, SbdRecord>;
  /** Where each folder (the Trash's too) sits: its parent, or for a second root, the first root. */
  parents: ReadonlyMap<string, string | null>;
  /** Live folders by where they sit, in sort order. */
  children: ReadonlyMap<string, readonly SbdRecord[]>;
  /** Folders of any state by where they sit: what a move takes along, the Trash's too. */
  allChildren: ReadonlyMap<string, readonly SbdRecord[]>;
  /** A live folder's depth (1 under the project), null for a broken chain. */
  depths: Map<string, number | null>;
  /** The tree, depth first; each folder's place in it and how many entries its subtree takes. */
  tree: readonly FolderEntry[];
  place: ReadonlyMap<string, { at: number; size: number }>;
  /** How many levels each listed folder's subtree takes, counting folders in the Trash below it too. */
  heights: ReadonlyMap<string, number>;
  /** How many live files each folder holds directly, those whose holder is live (as the Assets tile lists them). */
  files: ReadonlyMap<string, number>;
}

let indexesMade = 0;

/** How many folder indexes have been made: for tests, which check it is once per records object. */
export const folderIndexesMade = (): number => indexesMade;

function folderIndex(records: Records, projectId: string): FolderIndex {
  return keptFor(records, `folder.index:${projectId}`, (): FolderIndex => {
    indexesMade += 1;
    const folders = recordsOfType(records, 'folder');
    const roots = new Map<Department, SbdRecord>();
    for (const folder of folders) {
      const department = folder.trashedAt === null ? rootDepartment(folder, projectId) : null;
      if (department === null) continue;
      const first = roots.get(department);
      if (!first || byMade(folder, first) < 0) roots.set(department, folder);
    }
    const parents = new Map<string, string | null>();
    const children = new Map<string, SbdRecord[]>();
    const allChildren = new Map<string, SbdRecord[]>();
    const push = (map: Map<string, SbdRecord[]>, key: string, folder: SbdRecord) => {
      const list = map.get(key);
      if (list) list.push(folder);
      else map.set(key, [folder]);
    };
    // A root in the Trash sits under the first root of its department that went to the Trash in the same step, so a
    // restore brings a second root back under the first, as the trash took it.
    const trashedRoots = new Map<string, SbdRecord>();
    for (const folder of folders) {
      const department = folder.trashedAt !== null ? rootDepartment(folder, projectId) : null;
      if (department === null) continue;
      const key = JSON.stringify([department, folder.trashedAt, folder.trashedBy]);
      const first = trashedRoots.get(key);
      if (!first || byMade(folder, first) < 0) trashedRoots.set(key, folder);
    }
    for (const folder of folders) {
      const department = rootDepartment(folder, projectId);
      const first =
        department === null
          ? undefined
          : folder.trashedAt === null
            ? roots.get(department)
            : trashedRoots.get(JSON.stringify([department, folder.trashedAt, folder.trashedBy]));
      const parentId = first && first.id !== folder.id ? first.id : folder.parentId;
      parents.set(folder.id, parentId);
      if (parentId === null) continue;
      push(allChildren, parentId, folder);
      if (folder.trashedAt === null) push(children, parentId, folder);
    }
    for (const list of children.values()) list.sort(bySortKey);
    for (const list of allChildren.values()) list.sort(bySortKey);

    // The tree: the departments' roots first, in the call sheet's order, then the project's own folders.
    const tree: FolderEntry[] = [];
    const place = new Map<string, { at: number; size: number }>();
    const seen = new Set<string>();
    const walk = (folder: SbdRecord, depth: number) => {
      if (seen.has(folder.id) || depth > MAX_FOLDER_DEPTH) return;
      seen.add(folder.id);
      const at = tree.length;
      tree.push({ folder, depth });
      for (const child of children.get(folder.id) ?? []) walk(child, depth + 1);
      place.set(folder.id, { at, size: tree.length - at });
    };
    for (const department of DEPARTMENTS) {
      const root = roots.get(department);
      if (root) walk(root, 1);
    }
    for (const folder of children.get(projectId) ?? []) walk(folder, 1);
    const depths = new Map<string, number | null>(tree.map(({ folder, depth }) => [folder.id, depth]));

    // Heights over every folder below, the Trash's too, so a move can't make room for a subtree a restore brings back.
    const heights = new Map<string, number>();
    const heightOf = (id: string, guard: Set<string>): number => {
      const known = heights.get(id);
      if (known !== undefined) return known;
      if (guard.has(id) || guard.size > MAX_FOLDER_DEPTH * 4) return 1;
      guard.add(id);
      const below = (allChildren.get(id) ?? []).map((child) => heightOf(child.id, guard));
      guard.delete(id);
      const height = 1 + Math.max(0, ...below);
      heights.set(id, height);
      return height;
    };
    for (const { folder } of tree) heightOf(folder.id, new Set());

    const files = new Map<string, number>();
    for (const media of recordsOfType(records, 'media')) {
      const folderId = media.props.folder_id;
      // Only one the tile lists: live, on a live holder (never an issued call sheet's PDF, whose holder isn't one).
      if (typeof folderId !== 'string' || !place.has(folderId) || !attachmentHolder(records, projectId, media)) continue;
      files.set(folderId, (files.get(folderId) ?? 0) + 1);
    }
    return { roots, parents, children, allChildren, depths, tree, place, heights, files };
  });
}

/** A department's root folder (the first of two by created_at, then id); undefined while the department has none. */
export function departmentRoot(records: Records, projectId: string, department: Department): SbdRecord | undefined {
  return folderIndex(records, projectId).roots.get(department);
}

/** Whether a folder is shaped as a department's root (the first or a second one): never renamed or moved. */
export const isRootFolder = (folder: SbdRecord, projectId: string): boolean => rootDepartment(folder, projectId) !== null;

/**
 * Where a folder sits in the tree: its parent, except for a second root of a department, which reads as an ordinary
 * folder under the first one, with its contents.
 */
export function folderParentId(records: Records, projectId: string, folder: SbdRecord): string | null {
  return folderIndex(records, projectId).parents.get(folder.id) ?? folder.parentId;
}

/** How deep a live folder is: 1 for one under the project; 0 for the project itself; null for a broken chain. */
export function folderDepth(records: Records, projectId: string, id: string): number | null {
  if (id === projectId) return 0;
  return folderIndex(records, projectId).depths.get(id) ?? null;
}

/** Whether a record is a live folder of this project whose chain reaches the project whole, within 32 deep. */
export const isLiveFolder = (records: Records, projectId: string, id: string): boolean => folderDepth(records, projectId, id) !== null && id !== projectId;

/**
 * A live folder's chain, itself first and the folder under the project last; null when the chain is broken: a parent
 * that isn't a live folder before the project, more than 32 folders, or a loop (only a hand-edited file holds one).
 */
export function folderChain(records: Records, projectId: string, id: string): SbdRecord[] | null {
  if (!isLiveFolder(records, projectId, id)) return null;
  const index = folderIndex(records, projectId);
  const chain: SbdRecord[] = [];
  let at: string | null | undefined = id;
  while (at && at !== projectId && chain.length < MAX_FOLDER_DEPTH) {
    const folder: SbdRecord | undefined = records[at];
    if (!folder) return null;
    chain.push(folder);
    at = index.parents.get(at);
  }
  return at === projectId ? chain : null;
}

/**
 * A folder's department: its root's (the folder under the project at the end of its chain). None for the project's own
 * folders, a root of a department this version doesn't know, and a broken chain.
 */
export function folderDepartment(records: Records, projectId: string, id: string): Department | null {
  const chain = folderChain(records, projectId, id);
  const top = chain?.[chain.length - 1];
  return top ? rootDepartment(top, projectId) : null;
}

/** The live folders directly under a folder (or under the project, as the tree reads them), in their sort order. */
export function childFolders(records: Records, projectId: string, parentId: string): readonly SbdRecord[] {
  return folderIndex(records, projectId).children.get(parentId) ?? [];
}

/** A listed folder and every live folder below it, itself first: what a trash or a move takes with it. */
export function folderSubtree(records: Records, projectId: string, id: string): SbdRecord[] {
  const index = folderIndex(records, projectId);
  const spot = index.place.get(id);
  if (spot) return index.tree.slice(spot.at, spot.at + spot.size).map((entry) => entry.folder);
  // A live folder the tree doesn't reach (a broken chain): itself and what sits under it.
  const out: SbdRecord[] = [];
  const seen = new Set<string>();
  const walk = (folderId: string) => {
    const folder = records[folderId];
    if (!folder || folder.type !== 'folder' || folder.trashedAt !== null || seen.has(folderId) || out.length > 10_000) return;
    seen.add(folderId);
    out.push(folder);
    for (const child of index.children.get(folderId) ?? []) walk(child.id);
  };
  walk(id);
  return out;
}

/** What movedSubtree gives: the folders below the moved one and the media filed in any of them, live or in the Trash. */
export interface MovedSubtree {
  folders: readonly SbdRecord[];
  media: readonly SbdRecord[];
}

/**
 * A copy's folder move's set (docs/SBD_FORMAT.md, "A move", "the moved subtree"), defined once for every check that names
 * it: every folder whose parent chain reaches `id` (in the Trash too, by its stored parent), and every `media` record of
 * any kind whose `folder_id` names `id` or one of those folders, live or in the Trash. `id` itself isn't listed among the
 * folders. Each record once; a hand-made loop ends where it comes back.
 */
export function movedSubtree(records: Records, id: string): MovedSubtree {
  return keptFor(records, `folder.movedSubtree:${id}`, (): MovedSubtree => {
    const byParent = new Map<string, SbdRecord[]>();
    for (const folder of recordsOfType(records, 'folder')) {
      if (folder.parentId === null) continue;
      const list = byParent.get(folder.parentId);
      if (list) list.push(folder);
      else byParent.set(folder.parentId, [folder]);
    }
    const folders: SbdRecord[] = [];
    const seen = new Set<string>([id]);
    const ahead = [id];
    while (ahead.length > 0) {
      const at = ahead.pop() ?? '';
      for (const child of byParent.get(at) ?? []) {
        if (seen.has(child.id)) continue;
        seen.add(child.id);
        folders.push(child);
        ahead.push(child.id);
      }
    }
    const media = recordsOfType(records, 'media').filter((r) => typeof r.props.folder_id === 'string' && seen.has(r.props.folder_id));
    return { folders, media };
  });
}

/** Whether `inside` is a listed folder at or below `folderId`. */
export function isInSubtree(records: Records, projectId: string, folderId: string, inside: string): boolean {
  const index = folderIndex(records, projectId);
  const spot = index.place.get(folderId);
  const at = index.place.get(inside)?.at;
  return spot !== undefined && at !== undefined && at >= spot.at && at < spot.at + spot.size;
}

/** How many levels a folder's subtree takes, folders in the Trash below it included: 1 for a folder with none below. */
export function subtreeHeight(records: Records, projectId: string, id: string): number {
  return folderIndex(records, projectId).heights.get(id) ?? 1;
}

/** Folders of any state that sit directly under a folder: the Trash's too. */
export function allChildFolders(records: Records, projectId: string, parentId: string): readonly SbdRecord[] {
  return folderIndex(records, projectId).allChildren.get(parentId) ?? [];
}

/** How many live files a folder holds directly, as the Assets tile lists them (their holder live). */
export function folderFileCount(records: Records, projectId: string, id: string): number {
  return folderIndex(records, projectId).files.get(id) ?? 0;
}

/** A folder's name as the app shows it: a root by its department, a named folder by its name, else "Folder". */
export function folderTitle(projectId: string, folder: SbdRecord): string {
  const department = rootDepartment(folder, projectId);
  // The first root and a second one alike read as the department: a root has no name of its own, and renaming one is
  // never offered.
  if (department !== null) return DEPARTMENT_LABELS[department];
  const name = folder.props.name;
  return typeof name === 'string' && name.trim() !== '' ? name.trim() : t('folders.unnamed');
}

/** A folder's place as a path: "Camera / Lenses / Tests". Empty for a broken chain. */
export function folderPath(records: Records, projectId: string, id: string): string {
  const chain = folderChain(records, projectId, id);
  return chain ? [...chain].reverse().map((f) => folderTitle(projectId, f)).join(' / ') : '';
}

/**
 * The folder a file is in: the live folder its `folder_id` names, whole to the project. Null (the Assets root, in no
 * folder) when it names nothing, a record that isn't a folder, a folder in the Trash or one whose chain is broken.
 */
export function fileFolderId(records: Records, projectId: string, file: SbdRecord): string | null {
  const id = file.props.folder_id;
  return typeof id === 'string' && isLiveFolder(records, projectId, id) ? id : null;
}

/** Whether a record is a file a folder can hold: an Assets attachment (a PDF not under a call sheet, a link, the kept script, a `file`). */
export function isFolderFile(records: Records, record: SbdRecord): boolean {
  if (record.type !== 'media' || attachmentFields(record.props) === null) return false;
  // An issued call sheet's PDF is never a file.
  const parent = record.parentId && Object.hasOwn(records, record.parentId) ? records[record.parentId] : undefined;
  return parent?.type !== 'callsheet';
}

/** Every folder of the tree, depth first, each with how deep it is: what the Assets tile lists. */
export function folderTree(records: Records, projectId: string): readonly FolderEntry[] {
  return folderIndex(records, projectId).tree;
}

/** The places a folder can be made in or moved to: the Assets root, then every folder by its path, kept per records. */
export function folderPlaces(records: Records, projectId: string): readonly { id: string; label: string; depth: number }[] {
  // By language too: the labels are words.
  return keptFor(records, `folder.places:${projectId}:${getLocale()}`, () => {
    const paths = new Map<string, string>();
    const out: { id: string; label: string; depth: number }[] = [{ id: projectId, label: t('folders.top'), depth: 0 }];
    for (const { folder, depth } of folderTree(records, projectId)) {
      const parentId = folderParentId(records, projectId, folder);
      const above = parentId === null ? undefined : paths.get(parentId);
      const label = above === undefined ? folderTitle(projectId, folder) : `${above} / ${folderTitle(projectId, folder)}`;
      paths.set(folder.id, label);
      out.push({ id: folder.id, label, depth });
    }
    return out;
  });
}
