import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';
import { setProjectSelf } from '../../app/settings/projectRole';
import { copyEntry, type CopyEntry, type CopyPerson } from '../../core/model/copyEntry';
import type { Department } from '../../core/model/department';
import type { ProjectFile } from '../../core/storage/driver';
import type { Project } from '../../core/storage/project';
import { copySeen, rememberCopySeen } from '../../core/storage/settings';
import { openDepartment } from './openDepartment';

// Opening a department's copy (D.2, decision 3): what the open project is, read once from its `copy` meta entry as it
// opens, and the sheet that says so the first time each copy opens on this computer. The entry is untrusted (copyEntry
// reads it); one this version can't read opens the project as an ordinary one, with a line that says so, once.

/** The meta key D.1 writes the entry under (src/core/storage/departmentCopy.ts, COPY_META_KEY). */
const COPY_KEY = 'copy';

/** What the open project is: a project (or a complete copy, which shows nothing new), a department's copy, or neither. */
export type CopyState =
  | { kind: 'none' }
  | { kind: 'copy'; entry: CopyEntry }
  /** A `copy` entry this version can't read: the project opens as one, and a line says so once. */
  | { kind: 'unreadable' };

export interface CopyRead {
  state: CopyState;
  /** What "described here already" is kept by: the copy's id, or the file's id for an entry that can't be read. */
  seenKey: string | null;
}

/**
 * What the file says it is, from its meta. A complete copy reads as `none` (D.2 shows a complete project nothing new).
 * A read that fails reads as `none` too: the project opened, and nothing here may stop it.
 */
export async function readCopyState(file: ProjectFile): Promise<CopyRead> {
  try {
    const rows = await file.query("SELECT key, value FROM meta WHERE key IN (?, 'file_id')", [COPY_KEY]);
    const raw = rows.find((r) => r.key === COPY_KEY)?.value;
    const fileId = rows.find((r) => r.key === 'file_id')?.value;
    return copyStateOf(raw, typeof fileId === 'string' ? fileId : null);
  } catch {
    return { state: { kind: 'none' }, seenKey: null };
  }
}

/** The state for a stored entry (undefined or null when the file has none) and the file's id. */
export function copyStateOf(raw: unknown, fileId: string | null): CopyRead {
  if (raw === undefined || raw === null) return { state: { kind: 'none' }, seenKey: null };
  const entry = copyEntry(raw);
  if (!entry) return { state: { kind: 'unreadable' }, seenKey: fileId === null || fileId === '' ? null : `file:${fileId}` };
  if (entry.kind !== 'partial') return { state: { kind: 'none' }, seenKey: null };
  return { state: { kind: 'copy', entry }, seenKey: entry.copy_id };
}

/**
 * Whether the sheet shows for this open: only the first time this copy opens on this computer, and remembered as it
 * shows, so it never shows twice (a switch away while it's up, or the app closed, included).
 */
export function firstOpen(read: CopyRead, storage?: Parameters<typeof rememberCopySeen>[1]): boolean {
  if (read.state.kind === 'none') return false;
  // With no key to keep it by (a file with no id, which every open gives one), it would show every time: say it once now.
  if (read.seenKey === null) return true;
  if (copySeen(read.seenKey, storage)) return false;
  rememberCopySeen(read.seenKey, storage);
  return true;
}

/**
 * Picking yourself in "Who are you?": This is me for this project on this computer, exactly as Cast and crew's switch
 * sets it, then that person's department's workspace, as a department's name in the Inspector opens it (3.6a).
 */
export function pickCopyPerson(projectId: string, person: Pick<CopyPerson, 'record' | 'department'>, open: (department: Department) => void = openDepartment): void {
  setProjectSelf(projectId, person.record.id);
  open(person.department);
}

/** The open project's copy state, and which sheet shows: the first open's, the description from the status bar, or none. */
interface CopyView {
  project: Project | null;
  state: CopyState;
  sheet: 'first' | 'about' | null;
}

export const copyStore = createStore<CopyView>()(() => ({ project: null, state: { kind: 'none' }, sheet: null }));

export function useCopyView<T>(select: (view: CopyView) => T): T {
  return useStore(copyStore, select);
}

/** The description again, from the status bar's tag: read-only, no "Who are you?". */
export function showCopyAbout(): void {
  if (copyStore.getState().state.kind === 'copy') copyStore.setState({ sheet: 'about' });
}

export function closeCopySheet(): void {
  copyStore.setState({ sheet: null });
}
