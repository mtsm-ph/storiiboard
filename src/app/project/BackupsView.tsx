import { useEffect, useId, useState } from 'react';
import type { BackupKeep } from '../../core/storage/backups';
import { KEEP_LIMITS } from '../../core/storage/settings';
import { Button } from '../../ui/Button';
import { TextField, Toggle } from '../../ui/fields';
import { localDateTime } from '../format';
import { t, tn } from '../../core/i18n';
import { sizeLabel } from '../../core/model/attachment';
import type { BackupStoreStatus } from '../../core/storage/driver';

// The Backups tile in Settings: how many copies to keep (the person's setting, for every project), and the open
// project's backups, newest first, each of which opens as a separate project. This part only draws.

export interface BackupEntry {
  name: string;
  /** From the file name; null for a name that doesn't parse, which then sorts last. */
  at: Date | null;
  /** Which backup of that minute: 1, or 2 for `… (2).sbd` (1.28). */
  copy?: number;
  /** The project's complete copy (backups.ts, newestComplete): labelled Complete, whether or not `files/` is there. */
  complete?: boolean;
}

/** "2026-11-04 18:30", or "2026-11-04 18:30 (2)" for that minute's second backup, so no two rows read alike. */
function backupLabel(backup: BackupEntry): string {
  if (!backup.at) return backup.name;
  return `${localDateTime(backup.at)}${backup.copy && backup.copy > 1 ? ` (${String(backup.copy)})` : ''}`;
}

export interface BackupsViewProps {
  keep: BackupKeep;
  onKeepChange: (keep: BackupKeep) => void;
  /** The person's setting: keep a synced project's backups next to it instead of on this computer. */
  nextToProject: boolean;
  /** The setting as applied, which the project's backups folder follows; `nextToProject` when not given. */
  appliedNextToProject?: boolean;
  onNextToProjectChange: (next: boolean) => void;
  /**
   * Null with no project open. `synced` names the sync service the project is in, if any. `store`: what the backup
   * store says (D.7 part 4), null where there is none to ask (outside the desktop app).
   */
  project: { folder: string; backups: readonly BackupEntry[]; synced: string | null; store?: BackupStoreStatus | null } | null;
  /** What the last Back up now did, for the live region. */
  status: string | null;
  onBackUpNow: () => void;
  onShowBackups: () => void;
  onOpen: (name: string) => void;
}

/** Where this project's backups are, and why, in a line. */
export function placeNote(synced: string | null, nextToProject: boolean): string {
  if (synced === null) return t('backups.placeLocal');
  return nextToProject ? t('backups.placeSyncedNext', { service: synced }) : t('backups.placeSyncedLocal', { service: synced });
}

/** A whole number in range, or null for anything else, which leaves the setting as it was. */
export function parseKeep(text: string, field: keyof BackupKeep): number | null {
  const { min, max } = KEEP_LIMITS[field];
  if (!/^\d+$/.test(text.trim())) return null;
  const value = Number(text);
  return value >= min && value <= max ? value : null;
}

interface KeepFieldProps extends Pick<BackupsViewProps, 'keep' | 'onKeepChange'> {
  label: string;
  field: keyof BackupKeep;
  helpId: string;
}

function KeepField({ label, field, keep, onKeepChange, helpId }: KeepFieldProps) {
  // What is typed. Each change that reads as a number in range is handed on at once (a draft waiting for Apply, as
  // Profile's name is), so one click on Apply applies it; a refused entry snaps back when the field is left.
  const [text, setText] = useState(String(keep[field]));
  // The value shown changed from elsewhere (Discard, Apply, a preset): the field follows, unless it's what is typed.
  const [shown, setShown] = useState(keep[field]);
  if (shown !== keep[field]) {
    setShown(keep[field]);
    if (parseKeep(text, field) !== keep[field]) setText(String(keep[field]));
  }
  return (
    <TextField
      label={label}
      mono
      inputMode="numeric"
      value={text}
      aria-describedby={helpId}
      onChange={(event) => {
        const typed = event.currentTarget.value;
        setText(typed);
        const value = parseKeep(typed, field);
        if (value !== null && value !== keep[field]) onKeepChange({ ...keep, [field]: value });
      }}
      onBlur={() => {
        if (parseKeep(text, field) === null) setText(String(keep[field]));
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
      }}
    />
  );
}

/**
 * Whether the day a whole attempt failed (`YYYY-MM-DD`, from the backup's name, which is local time) is today here: the
 * line says "Today’s", so it shows only on that day.
 */
function failedToday(day: string | null | undefined): boolean {
  return typeof day === 'string' && day === localDay(new Date());
}

/** This computer's date for `at`, `YYYY-MM-DD`. */
function localDay(at: Date): string {
  return localDateTime(at).slice(0, 10);
}

/**
 * Calls `onNewDay` once this computer's clock has passed the next local midnight: one timeout, set once more if it
 * fires while the clock still says the same day. No interval and no polling. Returns what clears it.
 */
export function whenTheDayChanges(onNewDay: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = () => {
    const now = new Date();
    const day = localDay(now);
    // Built from the calendar date, so a daylight-saving change that day still lands on midnight.
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    timer = setTimeout(
      () => {
        timer = undefined;
        if (localDay(new Date()) === day) arm();
        else onNewDay();
      },
      Math.max(0, midnight.getTime() - now.getTime()),
    );
  };
  arm();
  return () => {
    if (timer !== undefined) clearTimeout(timer);
  };
}

/**
 * While `showing`, draws the tile again at the next local midnight, so a line that says "Today’s" goes with the day
 * even when nothing else happens. The timeout goes when the tile closes or the line does.
 */
function useNewDayWhile(showing: boolean): void {
  const [days, setDays] = useState(0);
  useEffect(() => {
    if (!showing) return undefined;
    return whenTheDayChanges(() => {
      setDays((count) => count + 1);
    });
    // `days`: once a new day is drawn, a line still showing (a failed attempt that new day) waits for the next one.
  }, [showing, days]);
}

/**
 * The standing line while this run's last whole attempt failed its check, on that day: it names the complete copy that
 * still stands as its row reads, or says none here is marked Complete.
 */
function WholeFailed({ backups }: { backups: readonly BackupEntry[] }) {
  const complete = backups.find((backup) => backup.complete === true);
  return (
    <p data-backups-whole-failed="" className="text-[12px]">
      {complete ? t('backups.wholeFailed', { date: backupLabel(complete) }) : t('backups.wholeFailedNone')}
    </p>
  );
}

export function BackupsView({
  keep,
  onKeepChange,
  nextToProject,
  appliedNextToProject = nextToProject,
  onNextToProjectChange,
  project,
  status,
  onBackUpNow,
  onShowBackups,
  onOpen,
}: BackupsViewProps) {
  const helpId = useId();
  const wholeFailed = failedToday(project?.store?.wholeFailedDay);
  useNewDayWhile(wholeFailed);
  return (
    <div className="flex flex-col gap-4 p-4">
      <div className="grid max-w-[420px] grid-cols-2 gap-3">
        <KeepField label={t('backupsView.keepTheLast')} field="recent" keep={keep} onKeepChange={onKeepChange} helpId={helpId} />
        <KeepField label={t('backupsView.plusOneADayFor')} field="days" keep={keep} onKeepChange={onKeepChange} helpId={helpId} />
      </div>
      <p id={helpId} className="text-[12px] text-text-muted">
        {t('backupsView.copiesThenDaysEvery5')}
      </p>
      <div className="flex max-w-[420px] flex-col gap-1.5">
        <Toggle
          label={t('backupsView.keepSyncedProjectsBackupsNext')}
          checked={nextToProject}
          onChange={onNextToProjectChange}
        />
        <p className="text-[12px] text-text-muted">
          {t('backupsView.offBackupsOfAProject')}
        </p>
      </div>
      {project === null ? (
        <p className="sb-label text-text-muted">{t('backupsView.noProjectOpen')}</p>
      ) : (
        <>
          <div className="flex items-center gap-3">
            <Button onClick={onBackUpNow}>{t('backupsView.backUpNow')}</Button>
            <Button onClick={onShowBackups}>{t('backupsView.showBackups')}</Button>
            <p role="status" className="text-[12px]">
              {status}
            </p>
          </div>
          {/* Where they go now, as the folder below it says; a change waiting for Apply says where they'd go after it. */}
          <p className="text-[12px]">{placeNote(project.synced, appliedNextToProject)}</p>
          {project.synced !== null && appliedNextToProject !== nextToProject && (
            <p data-backups-after-apply="" className="text-[12px]">
              {t('backups.placeAfterApply', { place: placeNote(project.synced, nextToProject) })}
            </p>
          )}
          <p className="font-mono text-[11px] text-text-muted">{project.folder}</p>
          {/* The store (D.7 part 4): its folder sits beside every backup here, so they are moved together. */}
          {project.store?.blocked === true && (
            <p data-backups-store-off="" className="text-[12px]">
              {t('backups.storeOff')}
            </p>
          )}
          {project.store?.inUse === true && project.store.blocked !== true && (
            <p data-backups-store="" className="text-[12px]">
              {t('backups.storeInUse')}
            </p>
          )}
          {project.store?.kept && (
            <p data-backups-store-kept="" className="text-[12px]">
              {tn('backups.storeKept', project.store.kept.count, { size: sizeLabel(project.store.kept.bytes) })}
            </p>
          )}
          {project.backups.length === 0 ? (
            <p className="text-[13px] text-text-muted">{t('backupsView.noBackupsYetTheFirst')}</p>
          ) : (
            <ul aria-label={t('backupsView.backups')} className="border-t border-border">
              {project.backups.map((backup) => (
                <li key={backup.name} className="flex items-center gap-3 border-b border-border py-1.5">
                  <span className="font-mono text-[12px]">{backupLabel(backup)}</span>
                  {backup.complete === true && (
                    <span data-backup-complete="" className="sb-label">
                      {t('backups.complete')}
                    </span>
                  )}
                  <Button
                    className="ml-auto"
                    aria-label={t('backups.openLabel', { name: backupLabel(backup) })}
                    onClick={() => {
                      onOpen(backup.name);
                    }}
                  >
                    {t('backupsView.open')}
                  </Button>
                </li>
              ))}
            </ul>
          )}
          {/* Only where this project has a complete copy: never on a Mac list of clones. */}
          {project.backups.some((backup) => backup.complete === true) && (
            <p data-backups-complete-note="" className="text-[12px]">
              {t('backups.completeNote')}
            </p>
          )}
          {wholeFailed && <WholeFailed backups={project.backups} />}
        </>
      )}
    </div>
  );
}
