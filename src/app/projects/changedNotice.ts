import { t, tn } from '../../core/i18n';
import { MAX_COPIES, replacedFileName } from '../../core/storage/backups';
import type { ProjectFile } from '../../core/storage/driver';
import { fileStem } from '../../core/storage/paths';
import type { LostEdits } from '../projectStore';

// What the person is told after a sync replaced the open project (file-swapped-words, Kevin, Dec 6: "Say what the
// person sees"): how many changes weren't saved, counted rather than "your last change"; none when every refused step
// turns out to be in the newer file after all; and where the version they were editing was kept.

/** sbd.rs's and nodeDriver.ts's refusal of a name already taken, the one refusal another name can get past. */
const NAME_TAKEN = 'A file already exists at that path.';

/**
 * Keeps a copy of the version being edited in the backups folder, through the connection still open on it, before it
 * closes: `<Project> (replaced YYYY-MM-DD HH-mm).sbd`, or `<Project> (replaced YYYY-MM-DD HH-mm) (2).sbd` on for a
 * minute's later ones. Its name, or null when nothing was kept, which the notice then leaves unsaid: the page's dev
 * driver, a copy that failed, or no other file in the project's place (NOT_REPLACED: after a rewrite in place, as on
 * Windows, the connection reads the newer file, so a copy would be called the version being edited and wouldn't be).
 */
export async function keepReplacedVersion(file: ProjectFile, at = new Date()): Promise<string | null> {
  if (!file.keepReplaced) return null;
  const stem = fileStem(file.path);
  for (let copy = 1; copy <= MAX_COPIES; copy += 1) {
    const name = replacedFileName(stem, at, copy);
    try {
      await file.keepReplaced(name);
      return name;
    } catch (error) {
      // A name taken is the one refusal another name gets past; NOT_REPLACED and every other end it.
      if (!(error instanceof Error && error.message === NAME_TAKEN)) return null;
    }
  }
  return null;
}

/**
 * How many of the lost edits the reopened file doesn't hold: each refused group is looked up in its log (read only),
 * since a check after a commit can refuse a write that landed; a group with no id, and an edit dropped, are missing. A
 * lookup that fails finds none, so the notice never says a change is there when it couldn't look.
 */
export async function missingEdits(file: ProjectFile, lost: LostEdits): Promise<number> {
  const ids = lost.groups.filter((id): id is string => id !== null);
  let found = new Set<string>();
  if (ids.length > 0) {
    try {
      const rows = await file.query('SELECT id FROM op_groups WHERE id IN (SELECT value FROM json_each(?))', [JSON.stringify(ids)]);
      found = new Set(rows.map((row) => String(row.id)));
    } catch {
      found = new Set();
    }
  }
  return lost.groups.filter((id) => id === null || !found.has(id)).length + lost.dropped;
}

/**
 * What the earlier rounds of one reopen found, carried into the round that follows when the reopened project refused
 * an edit too (src/app/projects/actions.ts): there is one notice at a time, and each replaces the last, so the rerun's
 * says the whole of it: the changes not saved in every round, summed, and every version kept.
 */
export interface Carried {
  missing: number;
  kept: readonly string[];
}

/** Nothing carried: the first round. */
export const NOTHING_CARRIED: Carried = { missing: 0, kept: [] };

/** What `carried` becomes with this round's changes not saved and the version it kept, if any. */
export function carryOn(carried: Carried, missing: number, kept: string | null): Carried {
  return { missing: carried.missing + missing, kept: kept === null ? carried.kept : [...carried.kept, kept] };
}

/** How many edits were counted as lost in `lost`. */
export function lostTotal(lost: LostEdits): number {
  return lost.groups.length + lost.dropped;
}

/**
 * The words after the reopen: what became of the lost edits, then where the old version was kept, if it was. With
 * `carried`, an earlier round's count and kept versions are said too.
 */
export async function changedReopenedNotice(file: ProjectFile, lost: LostEdits, kept: string | null, carried = NOTHING_CARRIED): Promise<string> {
  return reopenedWords(lostTotal(lost), carryOn(carried, await missingOf(file, lost), kept));
}

/** How many of `lost` the reopened file doesn't hold; none looked up when none was counted. */
export async function missingOf(file: ProjectFile, lost: LostEdits): Promise<number> {
  return lostTotal(lost) === 0 ? 0 : missingEdits(file, lost);
}

/**
 * The words after a reopen, from this round's count (`total`) and everything so far (`sofar`, this round included):
 * the changes not saved, summed over every round, or, with none missing, what this round found.
 */
export function reopenedWords(total: number, sofar: Carried): string {
  // Nothing counted (a refused backup step, Seen mark or note marked read): no change of the person's was refused, so
  // they're never told to make one again, which may be in the file and would then be made twice.
  const said =
    sofar.missing > 0
      ? tn('open.changedReopened', sofar.missing)
      : total === 0
        ? t('open.changedReopenedNone')
        : total === 1
          ? t('open.changedFoundOne')
          : t('open.changedFoundAll');
  return withKept(said, sofar.kept);
}

/**
 * The words when the newer version wasn't opened (Cancel at "open on another computer"): the old one closed, and how
 * many changes were refused. With no newer file to look in, every refused change is counted as not saved.
 */
export function changedNotReopenedNotice(lost: LostEdits, kept: string | null, carried = NOTHING_CARRIED): string {
  const sofar = carryOn(carried, lostTotal(lost), kept);
  return withKept(sofar.missing === 0 ? t('open.changedNotReopenedNone') : tn('open.changedNotReopened', sofar.missing), sofar.kept);
}

/**
 * The words when the reopen failed: why, how many changes weren't saved (every one counted, with no newer file to look
 * in), and where the version being edited was kept.
 */
export function failedReopenNotice(reason: string, sofar: Carried): string {
  const said = sofar.missing === 0 ? reason : `${reason} ${tn('open.changesNotSaved', sofar.missing)}`;
  return withKept(said, sofar.kept);
}

/** A notice with a sentence for each replaced version kept, saying where it was kept. */
export function withKept(said: string, kept: string | null | readonly string[]): string {
  const names = kept === null ? [] : typeof kept === 'string' ? [kept] : kept;
  return [said, ...names.map((name) => t('open.replacedKept', { name }))].join(' ');
}
