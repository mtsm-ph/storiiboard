import { useEffect } from 'react';
import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';
import { isTauriApp } from '../../app/fileAccess';
import { besideShown } from '../../app/opener';
import { projectStore } from '../../app/projectStore';
import { resolveSourcePath } from '../../core/media/video';
import { besidePath } from '../../core/model/besideFile';
import { recordsOfType, unchangedToken } from '../../core/model/recordIndex';
import { besideStatus, type BesideStatus } from '../../core/storage/besideFiles';

// Whether each file kept beside the project (D.7 part 3b) is where its record says, for its row in Assets: as a linked
// video's file is checked (src/features/video/videoStatus.ts), when the project opens, when those records change and
// when the window comes back into focus. Rust answers null for a path it won't reach (one the record names elsewhere,
// never handed over on this computer): that row reads "Not checked: Relink…".
//
// With each answer, for a file found, whether Rust will show it in its folder (Show in Finder / Show in Explorer; Kevin,
// Dec 13): asked here, when the statuses are read, never by a row on every edit. A browser build is always told no.

interface Statuses {
  /** By record id: what Rust said, null for a path it won't reach. A record not here is still being checked. */
  status: Readonly<Record<string, BesideStatus | null>>;
  /** By record id: whether Rust will show the file in its folder now; a record not here is told no. */
  shown: Readonly<Record<string, boolean>>;
}

export const besideStatusStore = createStore<Statuses>()(() => ({ status: {}, shown: {} }));

/** Bumped by every check, so an answer older than the latest check is dropped. */
let latestShown = 0;

/**
 * By record id: the check under way when that row's reveal failed (`forgetShown`). An answer from that check is dropped
 * for that row alone; the other rows keep theirs. Cleared as each check begins, since it asks afresh.
 */
const forgotten = new Map<string, number>();

/** The live beside records and where each one's file should be. */
function besideFiles(): { id: string; path: string }[] {
  const { project, records } = projectStore.getState();
  if (!project) return [];
  const out: { id: string; path: string }[] = [];
  for (const record of recordsOfType(records, 'media')) {
    if (record.trashedAt !== null) continue;
    const path = besidePath(record.props);
    if (path !== '') out.push({ id: record.id, path: resolveSourcePath(path, project.file.path) });
  }
  return out;
}

/** Looks at every beside file now; another project opened meanwhile has its own check. */
export async function checkBeside(): Promise<void> {
  const project = projectStore.getState().project;
  const files = besideFiles();
  if (!project || files.length === 0) {
    latestShown += 1;
    forgotten.clear();
    besideStatusStore.setState({ status: {}, shown: {} });
    return;
  }
  let answers: (BesideStatus | null)[];
  try {
    answers = await besideStatus(
      files.map((f) => f.path),
      project.file.nativeHandle,
      isTauriApp,
    );
  } catch {
    answers = files.map(() => null);
  }
  if (projectStore.getState().project !== project) return;
  latestShown += 1;
  forgotten.clear();
  const mine = latestShown;
  // Only the files found: Rust is asked by the records' ids, all in one ask, and looks the paths up itself. Until it
  // answers, a found file keeps what Rust said last (the reveal checks it all again), so the button doesn't blink on
  // every check.
  const found = files.filter((_, i) => answers[i]?.exists === true).map((f) => f.id);
  besideStatusStore.setState((s) => ({
    status: Object.fromEntries(files.map((f, i) => [f.id, answers[i] ?? null])),
    shown: Object.fromEntries(found.filter((id) => s.shown[id] === true).map((id) => [id, true])),
  }));
  if (found.length === 0) return;
  const shown = await besideShown(found);
  if (mine !== latestShown || projectStore.getState().project !== project) return;
  besideStatusStore.setState({
    shown: Object.fromEntries(found.map((id, i) => [id, shown[i] === true && forgotten.get(id) !== mine])),
  });
}

/** A reveal that failed: that row's Show in Finder goes until the next check says otherwise; the other rows keep theirs. */
export function forgetShown(id: string): void {
  forgotten.set(id, latestShown);
  besideStatusStore.setState((s) => ({ shown: { ...s.shown, [id]: false } }));
}

/**
 * What the check depends on: the project, and its media records as one token (unchangedToken), so an edit to anything
 * else (a frame's action, a plan) checks nothing.
 */
function signature(state: ReturnType<typeof projectStore.getState>): { project: unknown; media: object | null } {
  return { project: state.project, media: state.project ? unchangedToken(state.records, 'assets.besideStatus', ['media']) : null };
}

/** How many rows show a beside file now; the check runs only while one does (L11). */
let shown = 0;
let stopWatching: (() => void) | null = null;

/** Starts checking on open, when the media records change and on focus: while a beside row is shown, and only then. */
function startWatching(): void {
  if (stopWatching || typeof window === 'undefined') return;
  let last = signature(projectStore.getState());
  void checkBeside();
  const unsubscribe = projectStore.subscribe((state) => {
    const next = signature(state);
    if (next.project === last.project && next.media === last.media) return;
    last = next;
    void checkBeside();
  });
  const onFocus = () => {
    void checkBeside();
  };
  window.addEventListener('focus', onFocus);
  stopWatching = () => {
    unsubscribe();
    window.removeEventListener('focus', onFocus);
    stopWatching = null;
  };
}

/** A row showing a beside file: watched while any is mounted, and no longer once the last one goes. */
function useWatched(): void {
  useEffect(() => {
    shown += 1;
    startWatching();
    return () => {
      shown -= 1;
      if (shown === 0) stopWatching?.();
    };
  }, []);
}

/** Whether the beside files are being watched now: for tests. */
export const besideWatching = (): boolean => stopWatching !== null;

/** What Rust said of this beside file: undefined while unknown, null for a path it won't reach. */
export function useBesideStatus(id: string): BesideStatus | null | undefined {
  useWatched();
  return useStore(besideStatusStore, (s) => (Object.hasOwn(s.status, id) ? s.status[id] : undefined));
}

/** Whether Rust said this beside file can be shown in its folder; false until it has. */
export function useBesideShown(id: string): boolean {
  return useStore(besideStatusStore, (s) => s.shown[id] === true);
}
