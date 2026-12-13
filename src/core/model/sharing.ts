import { t } from '../i18n';
import { DEPARTMENTS, type Department } from './department';
import { fileFolderId, folderDepartment, folderParentId, folderTree, isFolderFile } from './folder';
import { projectScript } from './keptScript';
import type { JsonValue, Props, SbdRecord } from './record';
import { keptFor } from './recordIndex';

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
