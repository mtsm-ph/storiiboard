import type { CopyRow } from '../model/copyUpdate';
import type { Department } from '../model/department';
import { departmentRoot, isFolderFile, isLiveFolder } from '../model/folder';
import type { SbdRecord } from '../model/record';
import { reachedIds } from '../model/departmentCopy';
import { orderedDepartments, ownSharing, scriptSensitiveFor, type Sharing } from '../model/sharing';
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
