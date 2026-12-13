import { t } from '../i18n';
import { DEPARTMENTS, isDepartment, type Department } from './department';
import { childFolders, fileFolderId, folderDepartment, folderDepth, folderParentId, folderTree, isFolderFile, isInSubtree, isLiveFolder, MAX_FOLDER_DEPTH } from './folder';
import { projectScript } from './keptScript';
import type { JsonValue, Props, SbdRecord } from './record';
import { keptFor, recordsOfType } from './recordIndex';

// Sharing (docs/SBD_FORMAT.md, Sharing (D.7, part 2a)): each file and folder in Assets is for everybody, for its own
// department ("My department") or Sensitive, for the departments it names; its own value, or the nearest folder's above
// it, or with none all the way up, `department`. So everything filed before D.7 reads as its department's, and a file in
// no department's folder reads as in no partial copy: only the complete project holds it.
//
// What a department's copy carries reads two things here: whether a file's or a folder's sharing lets the copy's
// departments have it (`sharingLets`), and the Sensitive folders at or above it by their own value (`holds`), each of
// which holds back everything below it from a copy none of whose departments it names. Both come from one index per
// records object (recordIndex.ts), one pass over the folder tree and the media, never a walk per file.

type Records = Readonly<Record<string, SbdRecord>>;

export const SHARING_VALUES = ['everybody', 'department', 'sensitive'] as const;
export type SharingValue = (typeof SHARING_VALUES)[number];

/** A sharing value and, for `sensitive`, the departments it is for (ids this version doesn't know kept, matching no copy). */
export interface Sharing {
  readonly value: SharingValue;
  readonly departments: readonly string[];
}

/** No value all the way up: the file or folder's own department's. */
export const DEFAULT_SHARING: Sharing = { value: 'department', departments: [] };

/** Anything out of shape, a broken chain or a file whose folder isn't there: in no partial copy. */
export const NO_ONE: Sharing = { value: 'sensitive', departments: [] };

/** `sharing_departments` as read: a list of text, each once, else none. */
function departmentsOf(value: JsonValue | undefined): string[] {
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) return [];
  return [...new Set(value)];
}

/** A record's own sharing; null when it has none, so it inherits. Anything but the three values reads as Sensitive for no one. */
export function ownSharing(props: Props): Sharing | null {
  if (!Object.hasOwn(props, 'sharing') || props.sharing === undefined) return null;
  const value = props.sharing;
  if (value === 'everybody' || value === 'department') return { value, departments: [] };
  if (value === 'sensitive') return { value, departments: departmentsOf(props.sharing_departments) };
  return NO_ONE;
}

/** The departments in the call sheet's order, then ids this version doesn't know as given: how they are stored. */
export function orderedDepartments(departments: readonly string[]): string[] {
  const set = new Set(departments);
  const known = DEPARTMENTS.filter((d) => set.has(d));
  const unknown = [...set].filter((d) => !(DEPARTMENTS as readonly string[]).includes(d));
  return [...known, ...unknown];
}

/** How a file or a folder reads: its sharing, its department, and the Sensitive folders at or above it by their own value. */
export interface SharingRead {
  readonly sharing: Sharing;
  /** Its folder's department (a folder's own); null in the project's own folders or none. */
  readonly department: Department | null;
  /** Each Sensitive folder at or above it, by its own value: the departments it is for. */
  readonly holds: readonly (readonly string[])[];
  /** Those folders' ids, in the same order (the highest first). */
  readonly holders: readonly string[];
  /** Whether it has a value of its own. */
  readonly own: boolean;
}

/** Read for anything in a broken chain or a missing folder: Sensitive for no one, held back from every copy. */
const BROKEN: SharingRead = { sharing: NO_ONE, department: null, holds: [[]], holders: [], own: false };

interface SharingIndex {
  folders: ReadonlyMap<string, SharingRead>;
}

function sharingIndex(records: Records, projectId: string): SharingIndex {
  return keptFor(records, `sharing.index:${projectId}`, (): SharingIndex => {
    const folders = new Map<string, SharingRead>();
    // The tree is depth first, so a folder's parent is read before it.
    for (const { folder } of folderTree(records, projectId)) {
      const parentId = folderParentId(records, projectId, folder);
      const above = parentId === null ? undefined : folders.get(parentId);
      const own = ownSharing(folder.props);
      const holds = above?.holds ?? [];
      const holders = above?.holders ?? [];
      folders.set(folder.id, {
        sharing: own ?? above?.sharing ?? DEFAULT_SHARING,
        // A folder's department is its root's: its parent's, read already, for any folder below the top.
        department: above ? above.department : folderDepartment(records, projectId, folder.id),
        holds: own?.value === 'sensitive' ? [...holds, own.departments] : holds,
        holders: own?.value === 'sensitive' ? [...holders, folder.id] : holders,
        own: own !== null,
      });
    }
    return { folders };
  });
}

/** How a live folder reads; a folder in the Trash, or whose chain is broken, reads as Sensitive for no one. */
export function folderSharing(records: Records, projectId: string, folderId: string): SharingRead {
  return sharingIndex(records, projectId).folders.get(folderId) ?? BROKEN;
}

/**
 * How a file reads: its own value, else its folder's (own or inherited), else `department`. A `folder_id` that names
 * nothing, a record that isn't a folder, a folder in the Trash or a broken chain reads as Sensitive for no one, whatever
 * the file's own value says.
 */
export function fileSharing(records: Records, projectId: string, file: SbdRecord): SharingRead {
  const own = ownSharing(file.props);
  if (file.props.folder_id === undefined) return { sharing: own ?? DEFAULT_SHARING, department: null, holds: [], holders: [], own: own !== null };
  const folderId = fileFolderId(records, projectId, file);
  if (folderId === null) return BROKEN;
  const folder = folderSharing(records, projectId, folderId);
  return { sharing: own ?? folder.sharing, department: folder.department, holds: folder.holds, holders: folder.holders, own: own !== null };
}

/** How a file or a folder reads, by its record. */
export function sharingOf(records: Records, projectId: string, record: SbdRecord): SharingRead {
  return record.type === 'folder' ? folderSharing(records, projectId, record.id) : fileSharing(records, projectId, record);
}

/** Whether a value lets departments D have it: everybody; its department in D; Sensitive with one of D in its list. */
export function sharingLets(read: SharingRead, departments: ReadonlySet<string>): boolean {
  if (read.sharing.value === 'everybody') return true;
  if (read.sharing.value === 'department') return read.department !== null && departments.has(read.department);
  return read.sharing.departments.some((d) => departments.has(d));
}

/** Whether a Sensitive folder at or above it names none of D: it then holds this back, whatever its own value says. */
export const heldBack = (read: SharingRead, departments: ReadonlySet<string>): boolean => read.holds.some((list) => !list.some((d) => departments.has(d)));

/** Whether a file or folder's sharing alone lets a copy for D have it: not held back, and its value lets them. */
export const sharedWith = (read: SharingRead, departments: ReadonlySet<string>): boolean => !heldBack(read, departments) && sharingLets(read, departments);

/**
 * Whether the project's kept script is Sensitive for a copy for these departments: its own or inherited value is
 * Sensitive without one of them, or a Sensitive folder above it holds it back from them (review M3, the safer reading).
 * "Leave out dialogue and action" then starts on for a new copy for them (answer 12).
 */
export function scriptSensitiveFor(records: Records, projectId: string, departments: readonly string[]): boolean {
  const script = projectScript(records, projectId);
  if (!script) return false;
  const read = fileSharing(records, projectId, script);
  const wanted = new Set(departments);
  return (read.sharing.value === 'sensitive' && !read.sharing.departments.some((d) => wanted.has(d))) || heldBack(read, wanted);
}

/**
 * The warning before an Assets file's picture is placed on a frame or a board (D.7): it then goes as that picture in
 * every copy that holds the frame or the board, whatever its sharing says. Null for anything that isn't a Sensitive
 * file's picture (its own value or inherited, or held back by a Sensitive folder).
 */
export function sensitivePictureWarning(records: Records, projectId: string, mediaId: string): string | null {
  const media = Object.hasOwn(records, mediaId) ? records[mediaId] : undefined;
  if (!media || media.type !== 'media' || !isFolderFile(records, media)) return null;
  const mime = typeof media.props.mime === 'string' ? media.props.mime : '';
  if (!mime.startsWith('image/')) return null;
  const read = fileSharing(records, projectId, media);
  return read.sharing.value === 'sensitive' || read.holds.length > 0 ? t('sharing.pictureWarning') : null;
}

/** What a file or a folder would read as with no value of its own: its folder's (own or inherited), else `department`. */
export function inheritedSharing(records: Records, projectId: string, record: SbdRecord): Sharing {
  if (record.type === 'folder') {
    const parentId = folderParentId(records, projectId, record);
    if (parentId === projectId) return DEFAULT_SHARING;
    return parentId === null ? NO_ONE : folderSharing(records, projectId, parentId).sharing;
  }
  if (record.props.folder_id === undefined) return DEFAULT_SHARING;
  const folderId = fileFolderId(records, projectId, record);
  return folderId === null ? NO_ONE : folderSharing(records, projectId, folderId).sharing;
}

// What a department's copy carries of a file, or of a folder and everything below it (D.7 part 2b), read from the
// sharing alone, one department at a time, without making a copy's contents: the same answers as departmentCopy.ts's
// copyContents (its `goingFolders` and `mediaGoes`), which sharingReach.test.ts holds them to over every department and every
// change of a varied project. A change from a copy is held to it before and after (suggestion.ts, sharesWider), and Move
// to's words read it (sharingEdits.ts, moveWords).

/** How a copy carries something: a folder by its name, a folder only as the path to something (unnamed), or a file. */
export type Reach = 'named' | 'path' | 'file';

/** The kinds of file a copy carries by their sharing: never the kept script. */
const CARRIED_KINDS: ReadonlySet<string> = new Set(['pdf', 'link', 'file']);
/** The record types an attachment's holder chain may pass through, each going whenever it is live (D.1's `shared`). */
const HOLDER_TYPES: ReadonlySet<string> = new Set(['scene', 'shot', 'location', 'person']);

/**
 * Whether a file's holder goes in every copy: it and every record above it live, up to the project (`yes`, `no`). A
 * chain through any other kind of record (only a hand-edited file holds one) is `odd`: whether it goes depends on rules
 * this reading doesn't follow, so it can't be told here, and every check that reads the file or a folder above it refuses
 * (subtreeReachRead's `odd`).
 */
function holderGoes(records: Records, projectId: string, file: SbdRecord): 'yes' | 'no' | 'odd' {
  let at = file.parentId;
  for (let depth = 0; at !== null && depth < 256; depth += 1) {
    if (at === projectId) {
      const project = records[at];
      return project?.type === 'project' && project.parentId === null && project.trashedAt === null ? 'yes' : 'no';
    }
    const record = Object.hasOwn(records, at) ? records[at] : undefined;
    if (!record || record.trashedAt !== null) return 'no';
    if (!HOLDER_TYPES.has(record.type)) return 'odd';
    at = record.parentId;
  }
  return 'no';
}

/** The project's Assets files by the folder their `folder_id` names, kept per records object. */
function filesByFolder(records: Records): ReadonlyMap<string, readonly SbdRecord[]> {
  return keptFor(records, 'sharing.filesByFolder', () => {
    const out = new Map<string, SbdRecord[]>();
    for (const media of recordsOfType(records, 'media')) {
      const folderId = media.props.folder_id;
      if (typeof folderId !== 'string') continue;
      const list = out.get(folderId);
      if (list) list.push(media);
      else out.set(folderId, [media]);
    }
    return out;
  });
}

/** A file's or a folder's reading below a folder read as `above`: the sharing index's own rule. */
function readBelow(own: Sharing | null, above: SharingRead, id: string): SharingRead {
  return {
    sharing: own ?? above.sharing,
    department: above.department,
    holds: own?.value === 'sensitive' ? [...above.holds, own.departments] : above.holds,
    holders: own?.value === 'sensitive' ? [...above.holders, id] : above.holders,
    own: own !== null,
  };
}

/**
 * Whether a file is one a copy can carry: an Assets PDF, link or `file`, live, on a holder that goes; `odd` on a holder
 * chain this reading can't tell (read as carried, and the whole reading marked odd).
 */
function carriable(records: Records, projectId: string, file: SbdRecord): 'yes' | 'no' | 'odd' {
  if (file.trashedAt !== null || typeof file.props.kind !== 'string' || !CARRIED_KINDS.has(file.props.kind) || !isFolderFile(records, file)) return 'no';
  return holderGoes(records, projectId, file);
}

/** What subtreeReachRead gives: the reach, and whether any file in it sits on a holder chain it can't tell. */
export interface SubtreeReach {
  readonly reach: Map<Department, Map<string, Reach>>;
  /** A file of it hangs from an odd holder chain (holderGoes): every check that reads it must refuse. */
  readonly odd: boolean;
}

/**
 * What each department's copy carries of `record` (a file, or a folder and everything below it), with `record` read as
 * given (as stored, or as a change would leave it: its props and its parent) and every other record as stored. A folder
 * that would sit in a broken chain, under itself or under a folder below it carries nothing.
 */
export function subtreeReach(records: Records, projectId: string, record: SbdRecord): Map<Department, Map<string, Reach>> {
  return subtreeReachRead(records, projectId, record).reach;
}

/** subtreeReach, and whether it holds a file on an odd holder chain, which a check must refuse rather than read. */
export function subtreeReachRead(records: Records, projectId: string, record: SbdRecord): SubtreeReach {
  const flags = { odd: false };
  const reach = reachOf(records, projectId, record, flags);
  return { reach, odd: flags.odd };
}

function reachOf(records: Records, projectId: string, record: SbdRecord, flags: { odd: boolean }): Map<Department, Map<string, Reach>> {
  const out = new Map<Department, Map<string, Reach>>(DEPARTMENTS.map((d) => [d, new Map<string, Reach>()]));
  if (record.type === 'media') {
    const can = carriable(records, projectId, record);
    if (can === 'odd') flags.odd = true;
    if (can === 'no') return out;
    const read = fileSharing(records, projectId, record);
    for (const d of DEPARTMENTS) if (sharedWith(read, new Set([d]))) out.get(d)?.set(record.id, 'file');
    return out;
  }
  if (record.type !== 'folder' || record.trashedAt !== null || record.parentId === null) return out;
  const stored = Object.hasOwn(records, record.id) ? records[record.id] : undefined;
  // Where it sits: as the tree reads it while its parent is as stored (a second root under the first), else its new parent.
  const parentId = stored && stored.parentId === record.parentId ? folderParentId(records, projectId, stored) : record.parentId;
  let top: SharingRead;
  const own = ownSharing(record.props);
  if (parentId === projectId) {
    const department = isDepartment(record.props.department) ? record.props.department : null;
    top = { sharing: own ?? DEFAULT_SHARING, department, holds: own?.value === 'sensitive' ? [own.departments] : [], holders: own?.value === 'sensitive' ? [record.id] : [], own: own !== null };
  } else {
    if (parentId === null || parentId === record.id || !isLiveFolder(records, projectId, parentId) || isInSubtree(records, projectId, record.id, parentId)) return out;
    top = readBelow(own, folderSharing(records, projectId, parentId), record.id);
  }
  // As deep as the tree reads (review round 2, L3): a folder past 32 deep is in no copy, as copyContents reads it.
  const topDepth = parentId === projectId ? 1 : (folderDepth(records, projectId, parentId) ?? MAX_FOLDER_DEPTH) + 1;
  if (topDepth > MAX_FOLDER_DEPTH) return out;
  // Every folder below and every file in them, read from the top down by the index's rule.
  const folders: { id: string; read: SharingRead; children: string[]; files: { id: string; read: SharingRead }[] }[] = [];
  const byFolder = filesByFolder(records);
  const seen = new Set<string>();
  const walk = (id: string, read: SharingRead, depth: number): number => {
    const at = folders.length;
    seen.add(id);
    const entry = { id, read, children: [] as string[], files: [] as { id: string; read: SharingRead }[] };
    folders.push(entry);
    for (const file of byFolder.get(id) ?? []) {
      const can = carriable(records, projectId, file);
      if (can === 'odd') flags.odd = true;
      if (can === 'no') continue;
      // As fileSharing reads a file in a live folder: its own value, else its folder's; the folder's holds.
      const mine = ownSharing(file.props);
      entry.files.push({ id: file.id, read: { sharing: mine ?? read.sharing, department: read.department, holds: read.holds, holders: read.holders, own: mine !== null } });
    }
    for (const child of childFolders(records, projectId, id)) {
      if (seen.has(child.id) || seen.size > 100_000 || depth + 1 > MAX_FOLDER_DEPTH) continue;
      entry.children.push(child.id);
      walk(child.id, readBelow(ownSharing(child.props), read, child.id), depth + 1);
    }
    return at;
  };
  walk(record.id, top, topDepth);
  const index = new Map(folders.map((f) => [f.id, f]));
  for (const d of DEPARTMENTS) {
    const only = new Set<string>([d]);
    const reach = out.get(d);
    if (!reach) continue;
    // Below first: a folder goes when it is named for the copy, or something below it goes.
    const goes = (id: string): boolean => {
      const folder = index.get(id);
      if (!folder) return false;
      let below = false;
      for (const file of folder.files) {
        if (!sharedWith(file.read, only)) continue;
        reach.set(file.id, 'file');
        below = true;
      }
      for (const child of folder.children) if (goes(child)) below = true;
      const named = sharedWith(folder.read, only);
      if (named) reach.set(id, 'named');
      else if (below) reach.set(id, 'path');
      return named || below;
    };
    goes(record.id);
  }
  return out;
}

/** A sharing value in words: Everybody, My department, Sensitive; a value this version doesn't know as stored. */
export function sharingValueLabel(value: string): string {
  if (value === 'everybody') return t('sharing.everybody');
  if (value === 'department') return t('sharing.department');
  if (value === 'sensitive') return t('sharing.sensitive');
  return value;
}

/**
 * The Sensitive folder above a file or a folder that holds it back though its own value is Everybody or My department
 * (review L8): the nearest one, whose departments alone it goes to. Null when there is none, or its own value is Sensitive.
 */
export function heldBackBy(records: Records, projectId: string, record: SbdRecord): string | null {
  const own = ownSharing(record.props);
  if (own === null || own.value === 'sensitive') return null;
  const above = sharingOf(records, projectId, record).holders.filter((id) => id !== record.id);
  return above.at(-1) ?? null;
}
