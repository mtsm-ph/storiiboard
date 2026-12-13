import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';
import { setProjectSelf } from '../../app/settings/projectRole';
import { copyEntry, isCopyId, MAX_COPY_ENTRY_LENGTH, type CopyEntry, type CopyPerson } from '../../core/model/copyEntry';
import type { Department } from '../../core/model/department';
import { COPY_META_KEY } from '../../core/storage/departmentCopy';
import type { ProjectFile } from '../../core/storage/driver';
import type { Project } from '../../core/storage/project';
import { copySeen, rememberCopySeen } from '../../core/storage/settings';
import { openDepartment } from './openDepartment';

// Opening a department's copy (D.2, decision 3): what the open project is, read once from its `copy` meta entry as it
// opens, and the sheet that says so the first time each copy opens on this computer. The entry is untrusted (copyEntry
// reads it); one this version can't read opens the project as an ordinary one, with a line that says so, once. The
// computer that made a copy never shows its sheet: the export's run remembers it as described once the file is written
// (src/features/export/departmentCopyFormat.ts).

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
 * A read that fails reads as `none` too: the project opened, and nothing here may stop it. At most one character past
 * the entry's bound is read, so an entry too long to be one costs nothing to refuse.
 */
export async function readCopyState(file: ProjectFile): Promise<CopyRead> {
  try {
    // The file id whole (never cut short, as everywhere it is read); the entry only to one past its bound.
    const rows = await file.query(`SELECT key, CASE WHEN key = 'file_id' THEN value ELSE substr(value, 1, ${String(MAX_COPY_ENTRY_LENGTH + 1)}) END AS value FROM meta WHERE key IN (?, 'file_id')`, [
      COPY_META_KEY,
    ]);
    const raw = rows.find((r) => r.key === COPY_META_KEY)?.value;
    const fileId = rows.find((r) => r.key === 'file_id')?.value;
    return copyStateOf(raw, await fileKeyOf(typeof fileId === 'string' ? fileId : null));
  } catch {
    return { state: { kind: 'none' }, seenKey: null };
  }
}

/**
 * The key an unreadable copy is remembered by: `file:` and the file's id when it's a plain id, else `file:sha256:` and
 * its hash, so an odd or long id (the file came from elsewhere) still gets a key that fits. Null for no id at all.
 */
export async function fileKeyOf(fileId: string | null): Promise<string | null> {
  if (fileId === null || fileId === '') return null;
  if (isCopyId(fileId)) return `file:${fileId}`;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(fileId)));
  return `file:sha256:${[...digest].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/** The state for a stored entry (undefined or null when the file has none), and the key its file is remembered by. */
export function copyStateOf(raw: unknown, fileKey: string | null): CopyRead {
  if (raw === undefined || raw === null) return { state: { kind: 'none' }, seenKey: null };
  const entry = copyEntry(raw);
  if (!entry) return { state: { kind: 'unreadable' }, seenKey: fileKey };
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

export interface PickOptions {
  /**
   * Asked first when This is me already names someone in this file: a copy shares its complete project's id, so the
   * change is the complete project's too on this computer. Resolves to whether to go on.
   */
  confirm?: () => Promise<boolean>;
  /**
   * Read after the question is answered: whether the project the sheet was drawn for is still the open one. A switch or
   * a close while the question was up means nothing is done (This is me would be set on a project no longer on screen).
   */
  stillOpen?: () => boolean;
  /** Called once it's going ahead, before This is me changes (the sheet closes, so focus lands in the workspace). */
  close?: () => void;
  open?: (department: Department) => void;
}

/**
 * How a pick in "Who are you?" goes, from who This is me names now (`selfId`, by the project's id, which the copy shares
 * with its complete project) and whether that person is live in this copy (`current`, their name):
 * - `set`: no one is named; This is me is set with no question.
 * - `same`: the person picked is already you; the sheet closes and their department opens, with no question.
 * - `ask`: someone else is named, in the copy or not (added after the copy was made, or trashed before): asked first,
 *   naming them when they're in the copy (`current`), else as "someone else".
 */
export type PickPlan = { kind: 'set' } | { kind: 'same' } | { kind: 'ask'; current: string | null };

export function pickPlan(selfId: string | null, current: string | null, personId: string): PickPlan {
  if (selfId === null) return { kind: 'set' };
  if (selfId === personId) return { kind: 'same' };
  return { kind: 'ask', current };
}

/**
 * Picking yourself in "Who are you?": This is me for this project on this computer, exactly as Cast and crew's switch
 * sets it, then that person's department's workspace, as a department's name in the Inspector opens it (3.6a).
 * Resolves to whether it did (false when the change was asked and declined, or the project closed meanwhile: nothing
 * changed).
 */
export async function pickCopyPerson(projectId: string, person: Pick<CopyPerson, 'record' | 'department'>, options: PickOptions = {}): Promise<boolean> {
  if (options.confirm && !(await options.confirm())) return false;
  if (options.stillOpen && !options.stillOpen()) return false;
  options.close?.();
  setProjectSelf(projectId, person.record.id);
  (options.open ?? openDepartment)(person.department);
  return true;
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

/**
 * When the sheet, or its list of people, last came up (`performance.now()`, or a press's own time): a double click's
 * second press within SWALLOW_MS of it does nothing (src/ui/doublePress.ts). Kept here, outside React, since only the
 * buttons' handlers read it, at the press.
 */
let sheetShown = 0;

export function markSheetShown(at: number = performance.now()): void {
  sheetShown = at;
}

export function sheetShownAt(): number {
  return sheetShown;
}

export function closeCopySheet(): void {
  copyStore.setState({ sheet: null });
}
