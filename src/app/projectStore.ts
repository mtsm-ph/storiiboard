import { createStore, type StoreApi } from 'zustand/vanilla';
import { useStore } from 'zustand';
import type { SbdRecord } from '../core/model/record';
import { NO_SLATE_NUMBERS, type SlateNumbers } from '../core/model/shotNumbers';
import { forgetDecoded } from '../core/media/decoded';
import { forgetImageUrls, releaseImageUrls } from '../core/media/urls';
import { adoptFile, apply, type AlsoPurge, bringBack, type BroughtBack, cleanUpPictures, emptyTrash, failedGroupId, history, lastOpTime, loadRecords, picturesShownInTrashBy, type PicturePointer, redo, restoreTo, setCopyTrust, startStepClock, undo, type Change, type OpOptions, type Touched } from '../core/ops/ops';
import { newestBackupAt } from '../core/storage/backups';
import { CHANGED_ON_DISK, type Statement } from '../core/storage/driver';
import { compactProject, type Compacted } from '../core/storage/compact';
import { isCopyGuardFailure } from '../core/storage/departmentCopy';
import { isCopyTrustGuardFailure } from '../core/storage/copiesSql';
import type { Project } from '../core/storage/project';
import { loadSeen, markSeenStatement, NO_SEEN, type Seen } from '../core/storage/seen';
import { slateNumbersAfter, slateNumbersUnknown } from '../core/storage/slateNumbers';
import { untakenUpdate } from '../core/storage/updateState';
import { clearStepNotice, showInfo, showNotice, showOpenNote } from './notice';
import { broughtOutLine } from '../features/trash/broughtOutLine';
import { trustEndedNotice } from '../features/history/trustEnded';
import { editAuthor, profileStore } from './settings/profileStore';
import { dropProjectDraftsOnSwitch } from './settings/drafts';
import { settledThrough, settleUndone } from './undoSettle';

// The open project as the UI sees it. Every edit goes through src/core/ops, which writes it to disk before the store
// updates, so the screen never shows a change the file doesn't have.

const noop = (): void => undefined;

/** What a build returns: the changes to write as one group. */
export interface BuiltEdit {
  changes: readonly Change[];
  alsoWrite?: OpOptions['alsoWrite'];
  /** `copy_root`: a department's root made for a copy (makeCopyRoots), worded as its own step in History. */
  groupKind?: OpOptions['groupKind'];
}

/** What Empty Trash did, as the store gives it (ProjectState's `emptyTrash`). */
export interface EmptiedTrash {
  removed: number;
  freed: number;
  broughtOut: number;
  broughtOutBy?: PicturePointer[];
}

export interface ProjectState {
  project: Project | null;
  /** Every record by id, trashed ones included; views filter. */
  records: Record<string, SbdRecord>;
  /** Every slate number (1.26): what locked scenes have given out, read again after each group touching a shot or scene. */
  slateNumbers: SlateNumbers;
  /** Whether some numbers given out before schema 5 are unknown (an Empty Trash had run); the Empty Trash confirm says so. */
  slateUnknown: boolean;
  /** Which departments have opened each frame (schema 7, polish 6b): automatic, outside the edit log. */
  seen: Seen;
  canUndo: boolean;
  canRedo: boolean;
  /** The last edit that failed, in words a person can read. */
  error: string | null;
  /**
   * True once a write was refused because a sync replaced the file (CHANGED_ON_DISK). The app reopens the newer
   * version and this goes back to false. Usually the refused write never landed, but a check after a commit can refuse
   * one that did, so the reopen looks for each refused step in the newer file (takeLost).
   */
  changedOnDisk: boolean;
  /**
   * Counts edits that stored a picture's bytes. A frame that read a picture as missing (deleted for good, 1.21) looks
   * again when it changes, so the same photo added back shows on every frame that names it.
   */
  picturesWritten: number;
  /**
   * Counts Empty Trash and Clean up old pictures runs that deleted something, and named versions made or deleted (1.23). These
   * change no record and no undo state, yet older steps in History now read "(picture removed)" and Settings → Storage's
   * count changes, so both read again on this.
   */
  deletedForGood: number;
  /**
   * True from a Restore to here's click until it lands or fails (1.22). On a long project it rewrites thousands of
   * records, which takes a while: the History tile says so and takes no more clicks meanwhile, even if it was closed
   * and opened again, since it's kept here rather than in the tile.
   */
  restoring: boolean;
  /** True while Compact project (1.27) runs; kept here, like `restoring`, so a tile closed and opened again knows. */
  compacting: boolean;
  /**
   * When the last op group was committed (ISO), for the status bar's "Saved" sign (6.5.4): set when a commit returns,
   * and at open from the log's newest op; null for a project with none. A failed edit leaves it as it was.
   */
  savedAt: string | null;
  /**
   * Why the last edit's commit failed (6.5.4 round 2), or null: set only when the write itself threw (apply, applyWith's
   * write, undo, redo, restore), never by a failed Compact, Clean up pictures, a build step before any write or a read
   * after the commit, and cleared by the next committed change. The sign shows "Not saved" while it's set. A file a sync
   * replaced is `changedOnDisk` instead.
   */
  saveFailed: string | null;
  /**
   * When this project's newest backup was made (ISO): listed once at open, then told by the schedule. The time read at
   * open comes from the backup's name, which is the local time when it was made, so after travel across time zones it
   * can be off by the difference until the next backup (whose time the schedule hands over as a Date).
   */
  backupAt: string | null;
  /**
   * An update of a department's copy not yet taken, opened by itself (D.6b): its number, and the project is read-only, so
   * a holder never works in two files of one copy. Every edit, undo and restore is refused with words that say to take it
   * in the copy with Take update…, and nothing else is written to it (Seen, read marks). Null for any other project.
   */
  readOnly: { update: number } | null;
  /**
   * Shows `project` in place of the one open, which then closes. `flush: false` when the new one is the reopen after a
   * sync replaced the file (reopenChangedProject says so): the old connection's queued hand backup isn't made.
   * `mend: false` when the person chose Open anyway on a file another computer holds: the open writes nothing of its
   * own (mendShownPictures).
   */
  open: (project: Project, options?: { flush?: boolean; mend?: boolean }) => Promise<void>;
  /** `flush: false` when the file was replaced on disk (the reopen path): its queued hand backup isn't made. */
  close: (options?: { flush?: boolean }) => Promise<void>;
  /** `alsoWrite` saves a picture's bytes in the same transaction as the edit that uses them. */
  apply: (changes: readonly Change[], options?: Pick<OpOptions, 'alsoWrite'>) => Promise<void>;
  /**
   * An edit worked out from the records as they are when its turn comes, after every edit queued before it. For edits
   * that take a while to prepare (pictures), so two of them never number frames from the same records. Resolves to
   * whether it was written; a refusal has set `error` (or `changedOnDisk`) already.
   */
  applyWith: (
    build: (
      records: Readonly<Record<string, SbdRecord>>,
      slateNumbers: SlateNumbers,
    ) => BuiltEdit | Promise<BuiltEdit>,
  ) => Promise<boolean>;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
  /**
   * Trust this copy… or Stop trusting (D.5b): one op group whose one op names the copy, never a record, and writes its
   * entry in the project's `copies` row with it. Resolves to whether it was written: refused (nothing written, no word
   * from the store) when the entry isn't there as the window saw it; the window says so.
   */
  setCopyTrust: (copyId: string, trusted: boolean) => Promise<boolean>;
  /**
   * The one question's Yes (D.6b's additions): this file updates the project's copies from now on, one starting point in
   * History that takes trust off every copy. Resolves to whether it was written (false: the list is full, or unreadable).
   */
  adoptFile: () => Promise<boolean>;
  /**
   * Empty Trash (1.21): deletes the Trash for good, after the person has confirmed it. Resolves to what went, and how
   * many pictures frames still show it brought out of the Trash first (`broughtOut`), or null when nothing did either
   * (an empty Trash, or a refusal, which has set `error`). `broughtOutBy` lists each one's pointer, there only when one
   * is the key image or the company logo (broughtOutLine); without it, all are frames' pictures.
   */
  emptyTrash: (only?: ReadonlySet<string>, alsoPurge?: AlsoPurge) => Promise<EmptiedTrash | null>;
  /**
   * Restores the project to how it was right after a step in History (1.22), or as created with null, as one new op
   * group that undo takes back. Resolves to whether it changed anything.
   */
  restoreTo: (groupId: string | null) => Promise<boolean>;
  /**
   * Bring back what was undone (item 7): takes back the undo run or the restore ending at `targetGroupId`, as one new
   * bring_back group. Resolves to what it did, or null when it wasn't written (not a run, brought back already, or a
   * refusal, which has set `error`). `trustEnded`: the notice's last sentence when it applied a trusted copy's bring-in
   * again whose copy is revoked or no longer trusted (D.5b), else null.
   */
  bringBack: (targetGroupId: string) => Promise<(BroughtBack & { trustEnded: string | null }) | null>;
  /** Clean up old pictures (1.21): deletes the stored pictures only History uses, after a confirm. */
  cleanUpPictures: (only?: ReadonlySet<string>) => Promise<{ removed: number; freed: number } | null>;
  /** Compact project (1.27): a backup, then the file rewritten without its free space. Null when it failed (`error` says why). */
  compact: () => Promise<Compacted | null>;
  /**
   * Marks a frame seen by these departments (polish 6b): when someone opens it. Not an op, so never undone; written
   * once per frame and department, in the queue with the edits so it never lands in a project switched to since.
   */
  markSeen: (shotId: string, departments: readonly string[]) => Promise<void>;
  /**
   * Writes statements that aren't an edit (3.10: notifications read), in the queue with the edits, so they never land
   * in a project switched to since. Never undone and never a step. Resolves to whether they were written.
   */
  writeAside: (statements: readonly Statement[]) => Promise<boolean>;
  /**
   * The edits made in `project` that a sync replacing its file kept from being saved (file-swapped-words): counted from
   * the first refusal until this is called, after the reopened project is on screen. In the queue behind every edit
   * made before then, so none is missed; the count starts again after.
   */
  takeLost: (project: Project) => Promise<LostEdits>;
  /**
   * Work that rewrites the open project's records outside an edit (D.6b: a copy taking an update), in the queue with the
   * edits; then every record, the stacks and the slate numbers are read again. `run` says whether it wrote anything: only
   * then is the Saved sign's time set (a take refused in words wrote nothing). Resolves to what `run` resolved to, or null
   * when the project was switched or closed first, or is read-only. A failure is thrown to the caller, which says it.
   */
  rewrite: <T>(run: (project: Project) => Promise<{ value: T; wrote: boolean }>) => Promise<{ value: T } | null>;
}

/** Said when an edit is tried in an update not yet taken (`error.updateReadOnly`). */
export const UPDATE_READ_ONLY = 'This is update {n} of your copy: open your copy and take it with Take update….';

/** What takeLost hands over. */
export interface LostEdits {
  /**
   * Each refused edit's op group id, or null for one refused before its group was made. A refused group may still be
   * in the file (a check after the commit failed), so the reopen looks for it there.
   */
  groups: readonly (string | null)[];
  /** Edits made in the old project that ran only after the reopened one took its place, so were never written. */
  dropped: number;
}

/**
 * `author`: who each edit is by, read when it's made (the profile can change between edits); the app's store reads
 * the profile, tests and tools write `local`, the log's word for no name.
 */
export function createProjectStore({ author = () => 'local' }: { author?: () => string } = {}): StoreApi<ProjectState> {
  // Edits run one at a time, in the order they were made: each reads the records the previous one wrote.
  let queue: Promise<unknown> = Promise.resolve();
  const enqueue = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work, work);
    queue = next.catch(() => undefined);
    return next;
  };

  let restoresInFlight = 0;
  // Unsubscribes the open project's backup schedule from the store (6.5.4's sign).
  let stopHearingBackups: () => void = noop;
  // The last slate number row the store has read, for the open project.
  let slateRead = 0;
  // Edits a sync replacing the file kept from being saved (takeLost), per project they were made in: a refusal in the
  // reopened project before the old one's are taken neither takes nor clears them.
  const lost = new Map<Project, { groups: (string | null)[]; dropped: number }>();
  const lostIn = (project: Project) => {
    let entry = lost.get(project);
    if (!entry) {
      entry = { groups: [], dropped: 0 };
      lost.set(project, entry);
    }
    return entry;
  };
  // An edit made in `madeIn` that won't be written because another project took its place: counted only when a write
  // in `madeIn` was refused as changed on disk, so what replaced it is the reopen that follows (the newer version, or a
  // copy of it the person chose to open at the lock question). A switch the person made with nothing refused drops edits
  // they made in the project they left, and counts none.
  const droppedFrom = (madeIn: Project | null, now: Project | null) => {
    if (madeIn === null || now === madeIn) return;
    const entry = lost.get(madeIn);
    if (entry) entry.dropped += 1;
  };

  return createStore<ProjectState>()((set, get) => {
    const merge = async (project: Project, touched: Touched | null) => {
      if (touched === null) return;
      const before = get().records;
      // Only a group that touched a shot or a scene can have added slate numbers (1.26).
      const numbered = [...touched].some(([id, record]) => {
        const type = (record ?? before[id])?.type;
        return type === 'shot' || type === 'scene';
      });
      // A trust op (D.5b) names no record: its id is touched as gone, which no record in memory has.
      const records = Object.fromEntries(Object.entries(before).filter(([id]) => !touched.has(id)));
      for (const [id, record] of touched) if (record) records[id] = record;
      const stacks = await history(project.file);
      // Read last, and kept in the same step as it's stored, so a read that fails never skips rows next time.
      const slateNumbers = numbered ? await newSlateNumbers(project) : null;
      set({ records, ...(slateNumbers ? { slateNumbers } : {}), ...stacks, error: null });
    };

    const newSlateNumbers = async (project: Project) => {
      const { rows, last } = await slateNumbersAfter(project.file, slateRead);
      slateRead = last;
      return rows.length > 0 ? [...get().slateNumbers, ...rows] : get().slateNumbers;
    };

    /**
     * An edit's commit: the write itself (6.5.4 round 2). A throw here is a change that never reached the file, so the
     * sign says "Not saved"; the error goes on to `edit`, which reports it as ever. A file a sync replaced isn't marked
     * here: `changedOnDisk` says that.
     */
    const commit = async <T>(write: () => Promise<T>): Promise<T> => {
      try {
        return await write();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        // A copy's bring-in refused by its guard (D.4d) is a refusal its caller says in words, never a failed save.
        if (message !== CHANGED_ON_DISK && !isCopyGuardFailure(message) && !isCopyTrustGuardFailure(message)) set({ saveFailed: message });
        throw error;
      }
    };

    /** `counted: false` for work that isn't a person's edit (Compact, Clean up pictures): never counted as lost. */
    const edit = (run: (project: Project) => Promise<Touched | null>, counted = true) => {
      // The project the edit was made in. If a switch replaced it before the edit's turn, the edit is dropped: it
      // never lands in the other project.
      const madeIn = get().project;
      return enqueue(async () => {
        const { project } = get();
        if (!project || project !== madeIn) {
          if (counted) droppedFrom(madeIn, project);
          return false;
        }
        // An update not yet taken is read-only (D.6b): said, and nothing written.
        const readOnly = get().readOnly;
        if (readOnly !== null) {
          showNotice(new Error(UPDATE_READ_ONLY.replace('{n}', String(readOnly.update))));
          return false;
        }
        try {
          const touched = await run(project);
          // A group was committed (null or empty: nothing was written). Recorded before the merge's reads, since the
          // group is in the file once the commit returns, whatever they do.
          if (touched !== null && touched.size > 0) set({ savedAt: new Date().toISOString(), saveFailed: null });
          await merge(project, touched);
          return true;
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (message === CHANGED_ON_DISK) {
            if (counted) lostIn(project).groups.push(failedGroupId(error));
            set({ changedOnDisk: true });
          } else if (isCopyGuardFailure(message) || isCopyTrustGuardFailure(message)) {
            // Refused, not failed: the bring-in reads its copy again and says why (src/app/changeFiles.ts).
          } else {
            set({ error: message });
            // Said wherever the edit was made: the board has no field of its own to show it in, and an edit that
            // didn't save must never look as if it had (found with a 300-frame project, quality pass).
            showNotice(new Error(message));
          }
          return false;
        }
      });
    };

    /**
     * A project that opens with a frame on the board showing a picture in the Trash (left so by a Bring back before
     * Dec 7), or with its key image or company logo in the Trash (picturesShownInTrashBy), has those pictures brought out
     * of it, as Restore would: one step, in History, that ⌘Z undoes, and said once.
     * Run inside the open's turn, once the project is on screen and its lock held; nothing is written when there is none.
     * Its sentence is kept for a notice the same open shows next (showOpenNote), so that one doesn't hide it.
     *
     * Known and left as they are (Kevin, Dec 7, round 2): it is an edit like any other, so it clears ⌘⇧Z; it can make a
     * scene approved while the picture was in the Trash show "Changed since approval" (the picture is something every
     * department sees); and an Open version copy restored to a point in that state gets this one more step after the
     * version's point. Never run on a file opened anyway while another computer holds it (`mend: false`): the next
     * ordinary open mends it.
     */
    const mendShownPictures = async (project: Project) => {
      const shownBy = picturesShownInTrashBy(Object.values(get().records));
      const shown = shownBy.map((named) => named.id);
      if (shown.length === 0) return;
      let touched: Touched;
      try {
        // `apply` itself, never `commit` (round 5): a write that fails here leaves `saveFailed` as the open set it, so a
        // read-only file doesn't open saying "Not saved" before any edit.
        touched = await apply(project.file, shown.map((id) => ({ kind: 'restore', id }) as const), { author: author() });
      } catch (error) {
        // Quiet (round 4): the project opens as it would have, and the next open tries again. A file that can't be
        // written (read-only, say) would otherwise show an error at every open for a step the person never asked for.
        // A file replaced on disk is still said, as for any write.
        const message = error instanceof Error ? error.message : String(error);
        if (message === CHANGED_ON_DISK) set({ changedOnDisk: true });
        return;
      }
      if (touched.size > 0) set({ savedAt: new Date().toISOString(), saveFailed: null });
      try {
        await merge(project, touched);
      } catch {
        // The step is in the file; a merge that fails after it re-reads the records rather than leave the store behind
        // the file. If that read fails too, the next edit's merge or the next open catches up.
        try {
          const records = Object.fromEntries((await loadRecords(project.file)).map((r) => [r.id, r]));
          const stacks = await history(project.file);
          const slateNumbers = await newSlateNumbers(project).catch(() => get().slateNumbers);
          if (get().project === project) set({ records, slateNumbers, ...stacks });
        } catch {
          // Left as it is: see above.
        }
      }
      // Frames' pictures counted; the key image and the company logo named as such (as Empty Trash says them).
      showOpenNote(broughtOutLine(shownBy.length, shownBy.map((named) => named.pointer)));
    };

    return {
      project: null,
      records: {},
      slateNumbers: NO_SLATE_NUMBERS,
      slateUnknown: false,
      seen: NO_SEEN,
      canUndo: false,
      canRedo: false,
      error: null,
      changedOnDisk: false,
      picturesWritten: 0,
      deletedForGood: 0,
      restoring: false,
      compacting: false,
      savedAt: null,
      saveFailed: null,
      backupAt: null,
      readOnly: null,
      open: (project, options) =>
        enqueue(async () => {
          let loaded: Pick<ProjectState, 'records' | 'slateNumbers' | 'slateUnknown' | 'seen' | 'canUndo' | 'canRedo' | 'savedAt' | 'readOnly'>;
          let read = 0;
          try {
            const records = Object.fromEntries((await loadRecords(project.file)).map((r) => [r.id, r]));
            const slate = await slateNumbersAfter(project.file, 0);
            read = slate.last;
            loaded = {
              records,
              slateNumbers: slate.rows,
              slateUnknown: await slateNumbersUnknown(project.file),
              seen: await loadSeen(project.file),
              ...(await history(project.file)),
              savedAt: await lastOpTime(project.file),
              readOnly: await untakenUpdate(project.file).then((update) => (update === null ? null : { update })),
            };
            // History's undo outline starts settled (item 7): a run from before the project was opened never shows.
            await settleUndone(project.file);
          } catch (error) {
            // It can't be read: it closes again (its lock with it), and the project open now stays as it was.
            await project.close().catch(() => undefined);
            throw error;
          }
          // The newest step's time (6.24), read while the project comes up and never waited for here: the first edit
          // finds it read, rather than scanning a long History itself.
          startStepClock(project.file);
          // The sign's backup time only: a listing that fails says "No backup yet" rather than stop the project opening.
          const newest = await newestBackupAt(project.file).catch(() => null);
          // A project already open (a switch) closes only after the new one is on screen, so there's never a
          // moment with none, and nothing on screen reads a closed file.
          const before = get().project;
          slateRead = read;
          stopHearingBackups();
          set({ project, ...loaded, backupAt: newest?.toISOString() ?? null, saveFailed: null, error: null, changedOnDisk: false });
          // The schedule says when it writes a backup (no polling of the disk); one for a project no longer open is
          // never heard.
          stopHearingBackups =
            project.backups?.onBackup((at) => {
              if (get().project === project) set({ backupAt: at.toISOString() });
            }) ?? noop;
          if (before && before !== project) {
            // The caller says whether the old connection's queued hand backup is made: not on the reopen after a sync
            // replaced the file (reopenChangedProject passes `flush: false`), since that file is no longer the project.
            const flush = options?.flush !== false;
            // Read before the close begins, which takes the queued one off the schedule at once.
            const copyFirst = flush && before.backups?.pending() === true;
            // Closing the old one can only fail to tidy its lock, which another computer then counts stale.
            const closed = before.close({ flush }).catch(() => undefined);
            // With a hand backup still to make or finish, the old project closes on its own, outside this queue, so the
            // new one's edits never queue behind its copy (#244 round 3). In the desktop app every open file still
            // shares one lock in Rust (`OpenFiles`, sbd.rs), so a copy step that stalls (a share) holds the new
            // project's writes until that step ends; a lock per file is a later item. Its schedule tells nobody of it
            // (unsubscribed above) and drops its failures (flushQueued; openFiles keeps them for that file's next
            // open), so none lands on the project open now; project.ts holds back a reopen of that file until it's
            // closed, for at most CLOSE_WAIT_MS.
            if (!copyFirst) await closed;
            forgetDecoded();
            await releaseImageUrls(before.file);
          }
          // An earlier open's sentence is let go where every open starts (openFiles.ts), not here.
          if (options?.mend !== false && loaded.readOnly === null) await mendShownPictures(project);
        }),
      close: (options) =>
        enqueue(async () => {
          const { project } = get();
          try {
            if (project) {
              // A queued hand backup is made first, unless the caller says the file is no longer the project.
              await project.close({ flush: options?.flush !== false });
              forgetDecoded();
              await releaseImageUrls(project.file);
            }
          } finally {
            // Closed or not, it's no longer the open project.
            slateRead = 0;
            lost.clear();
            stopHearingBackups();
            stopHearingBackups = noop;
            set({
              savedAt: null,
              saveFailed: null,
              backupAt: null,
              readOnly: null,
              project: null,
              records: {},
              slateNumbers: NO_SLATE_NUMBERS,
              slateUnknown: false,
              seen: NO_SEEN,
              canUndo: false,
              canRedo: false,
              error: null,
              changedOnDisk: false,
            });
          }
        }),
      apply: async (changes, options) => {
        await edit(async (project) => {
          const touched = await commit(() => apply(project.file, changes, { ...options, author: author() }));
          if (options?.alsoWrite?.length) set((s) => ({ picturesWritten: s.picturesWritten + 1 }));
          return touched;
        });
      },
      applyWith: async (build) => {
        const dropped = { value: false };
        const written = await edit(async (project) => {
          // A build may wait (for a font to load): it keeps its place in the queue meanwhile, so no later edit, undo or
          // delete lands before it. It is handed the records as they were when its turn began; one that waits reads
          // them again from the store when it is done waiting.
          const { changes, alsoWrite, groupKind } = await build(get().records, get().slateNumbers);
          // A project closed or switched during the wait: the edit belongs to the one it was made in, so it's dropped,
          // and the caller is told it wasn't written.
          if (get().project !== project) {
            dropped.value = true;
            droppedFrom(project, get().project);
            return null;
          }
          if (changes.length === 0) return null;
          const touched = await commit(() => apply(project.file, changes, { author: author(), ...(alsoWrite ? { alsoWrite } : {}), ...(groupKind ? { groupKind } : {}) }));
          if (alsoWrite?.length) set((s) => ({ picturesWritten: s.picturesWritten + 1 }));
          return touched;
        });
        return written && !dropped.value;
      },
      undo: async () => {
        // A notice about the step just made ("Locked SC 04. … 4C is now 4E.") would describe one that's no longer
        // there (1.28's low): it goes, but only when something was undone, and only a notice about a step.
        // A holder, since the edit sets it inside a callback.
        const outcome = { changed: false };
        await edit(async (project) => {
          const touched = await commit(() => undo(project.file, { author: author() }));
          outcome.changed = touched !== null;
          return touched;
        });
        if (outcome.changed) clearStepNotice();
      },
      setCopyTrust: async (copyId, trusted) => {
        const outcome = { written: false };
        await edit(async (project) => {
          const touched = await commit(() => setCopyTrust(project.file, copyId, trusted, { author: author() }));
          outcome.written = true;
          return touched;
        });
        return outcome.written;
      },
      adoptFile: async () => {
        const outcome = { written: false };
        await edit(async (project) => {
          const touched = await commit(() => adoptFile(project.file, { author: author() }));
          outcome.written = touched !== null;
          return touched;
        });
        return outcome.written;
      },
      markSeen: (shotId, departments) => {
        const madeIn = get().project;
        return enqueue(async () => {
          const { project, seen, records } = get();
          if (!project || project !== madeIn || get().readOnly !== null) return;
          // A live frame only: one trashed, emptied or undone away while this waited its turn gets no rows.
          const shot = records[shotId];
          if (shot?.type !== 'shot' || shot.trashedAt !== null) return;
          const missing = departments.filter((d) => !(seen[shotId] ?? []).includes(d));
          if (missing.length === 0) return;
          try {
            await project.file.tx([markSeenStatement(shotId, missing, new Date().toISOString())]);
            set((s) => ({ seen: { ...s.seen, [shotId]: [...(s.seen[shotId] ?? []), ...missing] } }));
          } catch (error) {
            // Seen is best-effort: a write that fails is tried again on the next opening, and never shown as an
            // edit that failed. A file a sync replaced is still reopened, as for any write.
            if (error instanceof Error && error.message === CHANGED_ON_DISK) set({ changedOnDisk: true });
          }
        });
      },
      takeLost: (project) =>
        enqueue(() => {
          const taken = lost.get(project);
          lost.delete(project);
          return Promise.resolve({ groups: taken?.groups ?? [], dropped: taken?.dropped ?? 0 });
        }),
      writeAside: (statements) => {
        const madeIn = get().project;
        return enqueue(async () => {
          const { project } = get();
          if (!project || project !== madeIn || statements.length === 0 || get().readOnly !== null) return false;
          try {
            await project.file.tx(statements);
            return true;
          } catch (error) {
            // A file a sync replaced is reopened, as for any write; the rest is best-effort, like Seen.
            if (error instanceof Error && error.message === CHANGED_ON_DISK) set({ changedOnDisk: true });
            return false;
          }
        });
      },
      rewrite: <T>(run: (project: Project) => Promise<{ value: T; wrote: boolean }>) => {
        const madeIn = get().project;
        return enqueue(async (): Promise<{ value: T } | null> => {
          const { project } = get();
          if (!project || project !== madeIn || get().readOnly !== null) return null;
          let done: { value: T; wrote: boolean };
          try {
            done = await commit(() => run(project));
          } catch (error) {
            if (error instanceof Error && error.message === CHANGED_ON_DISK) set({ changedOnDisk: true });
            throw error;
          }
          // Everything read again: the records were rewritten outside an edit, so no merge can tell what changed.
          const records = Object.fromEntries((await loadRecords(project.file)).map((r) => [r.id, r]));
          const stacks = await history(project.file);
          const slateNumbers = await newSlateNumbers(project).catch(() => get().slateNumbers);
          if (get().project === project) set({ records, slateNumbers, ...stacks, ...(done.wrote ? { savedAt: new Date().toISOString(), saveFailed: null } : {}), error: null });
          return { value: done.value };
        });
      },
      emptyTrash: async (only, alsoPurge) => {
        let result: EmptiedTrash | null = null;
        await edit(async (project) => {
          const done = await emptyTrash(project.file, { author: author(), ...(only ? { only } : {}), ...(alsoPurge ? { alsoPurge } : {}) });
          if (!done) return null;
          // Each picture's pointer only when one isn't a frame's: a frames-only result reads as it always has.
          const named = done.broughtOutBy.some((pointer) => pointer !== 'frame');
          result = { removed: done.removed, freed: done.freed, broughtOut: done.broughtOut, ...(named ? { broughtOutBy: done.broughtOutBy } : {}) };
          // Only pictures frames still show were in it: they came out of the Trash, and nothing was deleted.
          if (done.removed === 0) return done.touched;
          await forgetImageUrls(project.file, done.pictures);
          // After the URLs, so a picture read again finds the file without it.
          forgetDecoded(done.pictures);
          set((s) => ({ deletedForGood: s.deletedForGood + 1 }));
          return done.touched;
        });
        // Seen rows went with the frames deleted for good, in the same transaction: drop them here too (a frame no
        // longer in the records is one of them, or one undone away, which shows nothing either way).
        set((s) => ({ seen: Object.fromEntries(Object.entries(s.seen).filter(([id]) => id in s.records)) }));
        return result;
      },
      restoreTo: async (groupId) => {
        let changed = false;
        // Counted, so a second restore queued behind the first doesn't clear it while that one still runs.
        restoresInFlight += 1;
        set({ restoring: true });
        try {
          await edit(async (project) => {
            const touched = await commit(() => restoreTo(project.file, groupId, { author: author() }));
            changed = touched !== null;
            return touched;
          });
        } finally {
          restoresInFlight -= 1;
          if (restoresInFlight === 0) set({ restoring: false });
        }
        return changed;
      },
      bringBack: async (targetGroupId) => {
        // A holder, since the edit sets it inside a callback.
        const outcome: { done: (BroughtBack & { trustEnded: string | null }) | null } = { done: null };
        const merged = await edit(async (project) => {
          // A settled undo never joins the run: only the part after the settled place comes back.
          const done = await commit(() => bringBack(project.file, targetGroupId, { author: author(), settledThrough: settledThrough(project.file) }));
          outcome.done = done && { ...done, trustEnded: await trustEndedOf(project.file, done.touched) };
          // One that wrote nothing still settles its run, so the button doesn't keep pulsing over nothing to do.
          if (done?.written === 0) await settleUndone(project.file);
          return done?.touched ?? null;
        });
        // A merge that failed after the write has said its error: no trust sentence goes over it (D.5b review).
        if (!merged && outcome.done !== null) return { ...outcome.done, trustEnded: null };
        return outcome.done;
      },
      cleanUpPictures: async (only) => {
        let result: { removed: number; freed: number } | null = null;
        // In the queue like an edit, so no edit lands between reading what's unused and deleting it.
        await edit(async (project) => {
          const done = await cleanUpPictures(project.file, only);
          result = { removed: done.removed, freed: done.freed };
          await forgetImageUrls(project.file, done.pictures);
          // After the URLs, so a picture read again finds the file without it.
          forgetDecoded(done.pictures);
          if (done.removed > 0) set((s) => ({ deletedForGood: s.deletedForGood + 1 }));
          return null;
        }, false);
        return result;
      },
      redo: async () => {
        // A holder, since the edit sets it inside a callback.
        const outcome: { changed: boolean; trustEnded: string | null } = { changed: false, trustEnded: null };
        const merged = await edit(async (project) => {
          const touched = await commit(() => redo(project.file, { author: author() }));
          outcome.changed = touched !== null;
          outcome.trustEnded = await trustEndedOf(project.file, touched);
          return touched;
        });
        if (outcome.changed) clearStepNotice();
        // A redo shows no notice, but one of a trusted copy's bring-in whose copy is revoked or no longer trusted (D.5b);
        // never over an error the edit has said.
        if (merged && outcome.trustEnded !== null) showInfo(outcome.trustEnded, { step: true });
      },
      compact: async () => {
        if (get().compacting) return null;
        let result: Compacted | null = null;
        set({ compacting: true });
        try {
          // In the queue like an edit: nothing is written while the file is rewritten.
          await edit(async (project) => {
            result = await compactProject(project.file, { schedule: project.backups });
            // Compacting may renumber the table's rows, so the slate numbers are read again from the start.
            const slate = await slateNumbersAfter(project.file, 0);
            slateRead = slate.last;
            set({ slateNumbers: slate.rows, error: null });
            return null;
          }, false);
        } finally {
          set({ compacting: false });
        }
        return result;
      },
    };
  });
}

/** The last sentences of a redo's or a bring back's notice (D.5b), or null. Never throws: a step already written stands. */
async function trustEndedOf(file: Project['file'], touched: Touched | null): Promise<string | null> {
  try {
    return await trustEndedNotice(file, touched);
  } catch {
    return null;
  }
}

/** The app's one project store. Tests make their own with createProjectStore. */
export const projectStore = createProjectStore({ author: () => editAuthor(profileStore.getState()) });

// A setting kept per project waiting in Settings (Your role on this project) goes with the project it was for.
dropProjectDraftsOnSwitch(projectStore);

export function useProject<T>(select: (state: ProjectState) => T): T {
  return useStore(projectStore, select);
}
