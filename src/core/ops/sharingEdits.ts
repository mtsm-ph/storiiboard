import { list, t, tn } from '../i18n';
import type { CopyRow } from '../model/copyUpdate';
import { DEPARTMENT_LABELS, DEPARTMENTS, type Department } from '../model/department';
import { attachmentHolder } from '../model/attachment';
import { departmentRoot, folderSubtree, isFolderFile, isLiveFolder } from '../model/folder';
import { recordsOfType } from '../model/recordIndex';
import { fileOwner, folderOwner } from '../model/suggestionScope';
import type { SbdRecord } from '../model/record';
import { reachedIds } from '../model/departmentCopy';
import { orderedDepartments, ownSharing, scriptSensitiveFor, subtreeReach, type Sharing } from '../model/sharing';
import type { Change } from './ops';
import { openDepartmentFolder } from './folderEdits';

// Sharing's edits (docs/SBD_FORMAT.md, Sharing (D.7, part 2a)): a file's or a folder's own value set or taken off (so it
// inherits again), one `update` op, one ⌘Z; and the departments' roots a copy or an update needs, each made before it
// is written, in an op group of its own. What a change of sharing does to copies that exist is worked out here too, so
// the Assets tile can say it: a copy keeps what it holds until its next update.

type Records = Readonly<Record<string, SbdRecord>>;

/** Whether a record takes a sharing value: a live folder of the project, or a live file in Assets. */
export function takesSharing(records: Records, projectId: string, record: SbdRecord | undefined): record is SbdRecord {
  if (!record || record.trashedAt !== null) return false;
  if (record.type === 'folder') return isLiveFolder(records, projectId, record.id);
  return record.type === 'media' && isFolderFile(records, record);
}

const sameSharing = (a: Sharing | null, b: Sharing | null): boolean =>
  a === b || (a !== null && b !== null && a.value === b.value && a.departments.length === b.departments.length && a.departments.every((d, i) => d === b.departments[i]));

/**
 * A file's or a folder's own sharing set, or taken off (null: it inherits from the folder above). Sensitive keeps its
 * departments each once, in the call sheet's order; the other two values hold none. Nothing when it is the same.
 */
export function setSharing(records: Records, projectId: string, id: string, next: Sharing | null): Change[] {
  const record = Object.hasOwn(records, id) ? records[id] : undefined;
  if (!takesSharing(records, projectId, record)) return [];
  const value: Sharing | null = next === null ? null : { value: next.value, departments: next.value === 'sensitive' ? orderedDepartments(next.departments) : [] };
  const stored = Object.hasOwn(record.props, 'sharing') ? ownSharing(record.props) : null;
  const storedDepartments = record.props.sharing_departments;
  // The same reading, stored the same way: nothing to do.
  if (sameSharing(stored, value) && (value?.value === 'sensitive' || storedDepartments === undefined)) return [];
  if (value === null) {
    const unset = ['sharing', 'sharing_departments'].filter((prop) => Object.hasOwn(record.props, prop));
    return unset.length === 0 ? [] : [{ kind: 'update', id, unset }];
  }
  if (value.value === 'sensitive') return [{ kind: 'update', id, set: { sharing: value.value, sharing_departments: [...value.departments] } }];
  return [{ kind: 'update', id, set: { sharing: value.value }, ...(storedDepartments === undefined ? {} : { unset: ['sharing_departments'] }) }];
}

/** The departments of a copy or an update that have no live root folder yet: each is made before the copy is written. */
export function missingRoots(records: Records, projectId: string, departments: readonly Department[]): Department[] {
  return departments.filter((department) => departmentRoot(records, projectId, department) === undefined);
}

/**
 * A department's root, made (or brought back from the Trash) before a copy or an update for it is written: never in a
 * copy, never twice. Its own op group, so one ⌘Z takes it back.
 */
export function copyRoot(records: Records, projectId: string, department: Department, options: { inCopy?: boolean; id?: string } = {}): Change[] {
  return openDepartmentFolder(records, projectId, department, options);
}

/** Records as these changes leave them: only the props they set and take off, enough to read sharing again. */
export function withChanges(records: Records, changes: readonly Change[]): Records {
  const out: Record<string, SbdRecord> = { ...records };
  for (const change of changes) {
    if (change.kind !== 'update') continue;
    const record = out[change.id];
    if (!record) continue;
    const unset = new Set(change.unset ?? []);
    const props = Object.fromEntries(Object.entries({ ...record.props, ...(change.set ?? {}) }).filter(([prop]) => !unset.has(prop)));
    out[change.id] = { ...record, props };
  }
  return out;
}

/**
 * A file or a folder as Move to would leave it (D.7 part 2b): a folder under `to`, a file in folder `to` (or in no
 * folder, `to` the project). Null when it can't be moved there.
 */
function movedTo(records: Records, projectId: string, record: SbdRecord, to: string): SbdRecord | null {
  if (record.type === 'folder') return to === record.id ? null : { ...record, parentId: to };
  if (record.type !== 'media' || !isFolderFile(records, record)) return null;
  if (to === projectId) {
    return { ...record, props: Object.fromEntries(Object.entries(record.props).filter(([prop]) => prop !== 'folder_id')) };
  }
  return isLiveFolder(records, projectId, to) ? { ...record, props: { ...record.props, folder_id: to } } : null;
}

/**
 * What a move says before it is made (D.7 part 2b, docs/SBD_FORMAT.md "What a department may change in its folder"): a
 * move changes what the moved files are and inherit, so the line says whose they will be when that changes ("These 4
 * files will be Camera's"), and who will get them when the move shares them more widely, into a folder that shares
 * more widely or out of a Sensitive one ("These 4 files will go to every department's copy"). Null when neither changes.
 */
export function moveWords(records: Records, projectId: string, record: SbdRecord, to: string): string | null {
  const after = movedTo(records, projectId, record, to);
  if (after === null) return null;
  // The files it moves: itself, or the live files a folder holds anywhere below it, never counting a kept script.
  const files = record.type === 'folder' ? filesBelow(records, projectId, record.id) : 1;
  const lines: string[] = [];
  // Whose it is: read from the folders above it, which the move doesn't change.
  const owner = (item: SbdRecord): Department | null =>
    item.type === 'folder' ? folderOwner(records, { id: item.id, parentId: item.parentId, props: item.props }) : fileOwner(records, { id: item.id, parentId: item.parentId, props: item.props });
  const was = owner(record);
  const now = owner(after);
  if (was !== now) {
    if (files > 0) lines.push(now === null ? tn('folders.moveNoDepartment', files) : tn('folders.moveDepartment', files, { department: DEPARTMENT_LABELS[now] }));
    else lines.push(now === null ? t('folders.moveFolderNoDepartment') : t('folders.moveFolderDepartment', { department: DEPARTMENT_LABELS[now] }));
  }
  // Who gets it, from its sharing alone (subtreeReach), before and after: never a copy's whole contents.
  const before = subtreeReach(records, projectId, record);
  const reach = subtreeReach(records, projectId, after);
  const newly = (department: Department, kinds: readonly string[]) =>
    [...(reach.get(department) ?? [])].filter(([id, how]) => kinds.includes(how) && !(before.get(department)?.has(id) ?? false));
  // Departments that would get a file they don't now; else a folder they don't now; else a folder's name they had
  // only as a path to something (review round 2, L5).
  const fileWider = DEPARTMENTS.filter((d) => newly(d, ['file']).length > 0);
  const folderWider = DEPARTMENTS.filter((d) => !fileWider.includes(d) && newly(d, ['named', 'path']).length > 0);
  const named = DEPARTMENTS.filter(
    (d) => !fileWider.includes(d) && !folderWider.includes(d) && [...(reach.get(d) ?? [])].some(([id, how]) => how === 'named' && before.get(d)?.get(id) === 'path'),
  );
  const names = (departments: readonly Department[]) => list(departments.map((d) => DEPARTMENT_LABELS[d]));
  if (fileWider.length > 0) {
    // Every department's copy only when every file goes to every one of them.
    const everyone = files > 0 && DEPARTMENTS.every((d) => [...(reach.get(d) ?? [])].filter(([, how]) => how === 'file').length >= files);
    lines.push(everyone ? tn('folders.moveEveryone', files) : tn('folders.moveWider', files, { departments: names(fileWider) }));
  }
  if (folderWider.length > 0) {
    const everyone = fileWider.length === 0 && DEPARTMENTS.every((d) => reach.get(d)?.get(after.id) === 'named');
    lines.push(everyone ? t('folders.moveFolderEveryone') : t('folders.moveFolderWider', { departments: names(folderWider) }));
  }
  if (named.length > 0) lines.push(t('folders.moveFolderNamed', { departments: names(named) }));
  return lines.length > 0 ? lines.join(' ') : null;
}

/** How many live files a folder holds anywhere below it, as the Assets tile lists them, a kept script left out. */
function filesBelow(records: Records, projectId: string, folderId: string): number {
  const tree = new Set(folderSubtree(records, projectId, folderId).map((folder) => folder.id));
  const counted = (media: SbdRecord): boolean =>
    media.props.kind !== 'script' &&
    typeof media.props.folder_id === 'string' &&
    tree.has(media.props.folder_id) &&
    attachmentHolder(records, projectId, media) !== undefined &&
    isFolderFile(records, media);
  return recordsOfType(records, 'media').filter(counted).length;
}

/** What a sharing change says about copies that exist, for the Assets tile to show. */
export interface SharingNotes {
  /** Listed, made, unrevoked copies that hold something of it now and won't after: they keep it until their next update. */
  readonly copiesHolding: number;
  /** The kept script (or a folder holding it) newly Sensitive while copies exist that carry dialogue and action. */
  readonly scriptSwitches: boolean;
}

/**
 * How many of these copies hold something of the record before the change and not after (narrowing who gets it). A
 * copy holds only what was made by the time it last took the project in (`heldThrough`: its made_at or its newest
 * update's time, by copy id; review L6): a record made since is in none of them.
 */
export function sharingNotes(
  before: Records,
  after: Records,
  projectId: string,
  id: string,
  copies: readonly CopyRow[],
  heldThrough: ReadonlyMap<string, string> = new Map(),
): SharingNotes {
  const was = before[id];
  const now = after[id];
  const live = copies.filter((row) => row.made && !row.revoked && row.departments.length > 0);
  let copiesHolding = 0;
  if (was && now) {
    for (const row of live) {
      const departments = new Set<string>(row.departments);
      const through = Date.parse(heldThrough.get(row.copyId) ?? row.madeAt ?? '');
      const madeBy = (reached: string) => {
        const at = Date.parse(before[reached]?.createdAt ?? '');
        return !Number.isNaN(through) && !Number.isNaN(at) && at <= through;
      };
      const held = [...reachedIds(before, projectId, was, departments)].filter(madeBy);
      const kept = reachedIds(after, projectId, now, departments);
      if (held.some((reached) => !kept.has(reached))) copiesHolding += 1;
    }
  }
  // The kept script newly Sensitive for a copy that carries dialogue and action (its own or inherited value, or held
  // back by a Sensitive folder above it): that copy keeps carrying them, since an update keeps its switches.
  const scriptSwitches = live.some((row) => !row.leaveOutText && !scriptSensitiveFor(before, projectId, row.departments) && scriptSensitiveFor(after, projectId, row.departments));
  return { copiesHolding, scriptSwitches };
}
