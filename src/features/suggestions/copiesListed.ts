import { useEffect } from 'react';
import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';
import { projectStore, useProject } from '../../app/projectStore';
import { DEPARTMENTS, isDepartment, type Department } from '../../core/model/department';
import type { CopiesRead } from '../../core/model/copyKeys';
import { copiesOf } from '../../core/storage/departmentCopy';
import type { ProjectFile } from '../../core/storage/driver';
import { copyIdsKey, type ListedCopies } from './copyGroups';

// The open project's copies by id, each with only its departments (D.5a): what names a copy's file in the Suggestions
// tile and puts the review mark on a department in the sidebar. Read from the project's own `copies` meta row
// (copiesOf), never from a change file; the keys in that row never leave this module, and nothing is stored. The row is
// read when a project opens and again when its suggestions name a copy not read yet (a bring-in from a copy made
// since): a copy's file is the only thing that can name one, and it comes in only after its copy is listed.

interface ListedState {
  /** The file the list was read from, and which suggestions' copies it was read for. */
  path: string | null;
  key: string;
  copies: ListedCopies;
  /** The listed copies that are revoked, by id (D.5b): their pending changes are marked "From a revoked copy". */
  revoked: ReadonlySet<string>;
}

const NONE: ListedCopies = new Map();

const NO_IDS: ReadonlySet<string> = new Set();

export const copiesListedStore = createStore<ListedState>()(() => ({ path: null, key: '', copies: NONE, revoked: NO_IDS }));

/** The listed copies that are revoked, by id (D.5b). Exported for tests. */
export function listedRevoked(read: CopiesRead): ReadonlySet<string> {
  if (read.kind !== 'list') return NO_IDS;
  return new Set(read.copies.flatMap((entry) => (typeof entry.copy_id === 'string' && entry.revoked_at !== null && entry.revoked_at !== undefined ? [entry.copy_id] : [])));
}

/** The list is read again on its next use (D.5b): a revoke changes it, and is never an op. */
export function forgetListedCopies(): void {
  copiesListedStore.setState({ key: '' });
}

/** Each listed copy's departments, those this version knows, by its id; nothing else of an entry is kept. Exported for tests. */
export function listedDepartments(read: CopiesRead): ListedCopies {
  if (read.kind !== 'list') return NONE;
  const out = new Map<string, readonly Department[]>();
  for (const entry of read.copies) {
    const id = entry.copy_id;
    if (typeof id !== 'string' || out.has(id)) continue;
    const named = new Set(Array.isArray(entry.departments) ? entry.departments.filter((d): d is Department => typeof d === 'string' && isDepartment(d)) : []);
    // In the call sheet's order, as every list of departments reads.
    out.set(id, DEPARTMENTS.filter((d) => named.has(d)));
  }
  return out;
}

/** Reads the list for this file and these copies, unless it was read for them already; a later read wins. */
async function readListed(file: ProjectFile, key: string): Promise<void> {
  const now = copiesListedStore.getState();
  if (now.path === file.path && now.key === key) return;
  const read = await copiesOf(file).catch((): CopiesRead => ({ kind: 'unreadable' }));
  // Another file opened meanwhile: its list is its own.
  if (projectStore.getState().project?.file !== file) return;
  copiesListedStore.setState({ path: file.path, key, copies: listedDepartments(read), revoked: listedRevoked(read) });
}

/** The open project's copies by id, read as its suggestions need them. */
export function useListedCopies(): ListedCopies {
  const file = useProject((s) => s.project?.file ?? null);
  const key = useProject((s) => (s.project ? copyIdsKey(s.records, s.project.projectId) : ''));
  const listed = useStore(copiesListedStore);
  // Read again when the list was let go (forgetListedCopies), as well as for a new file or a copy not read yet.
  const read = listed.key;
  useEffect(() => {
    // No copy named: nothing to read, and nothing shown by a list.
    if (file === null || key === '') return;
    void readListed(file, key);
  }, [file, key, read]);
  return file !== null && listed.path === file.path ? listed.copies : NONE;
}

/** The open project's revoked copies by id, read with useListedCopies (which must be used beside it). */
export function useRevokedCopies(): ReadonlySet<string> {
  const file = useProject((s) => s.project?.file ?? null);
  const listed = useStore(copiesListedStore);
  return file !== null && listed.path === file.path ? listed.revoked : NO_IDS;
}
