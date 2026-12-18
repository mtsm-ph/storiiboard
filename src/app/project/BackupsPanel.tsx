import { useEffect, useState } from 'react';
import { byNewest, newestComplete, parseBackup, type BackupKeep } from '../../core/storage/backups';
import type { BackupStoreStatus } from '../../core/storage/driver';
import { useDraft } from '../settings/drafts';
import { joinPath } from '../../core/storage/openBackup';
import { loadSettings, saveSettings } from '../../core/storage/settings';
import { showNotice } from '../notice';
import { isTauriApp } from '../fileAccess';
import { openBackup } from '../projects/actions';
import { syncServiceOf } from '../projects/synced';
import { projectStore, useProject } from '../projectStore';
import { backUpNow } from './backUpNow';
import { BackupsView, type BackupEntry } from './BackupsView';

export function BackupsPanel() {
  const project = useProject((s) => s.project);
  const [found, setFound] = useState<{
    folder: string;
    names: readonly string[];
    /** The complete copy by the clock when the list was read, if this project has one. */
    complete: string | null;
    synced: string | null;
    store: BackupStoreStatus | null;
  } | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  // Bumped after Back up now, a change of folder or any backup landing, so the list is read again.
  const [generation, setGeneration] = useState(0);
  // Both wait for Apply changes (drafts.ts), as every setting of this computer's in Settings; read as applied each time
  // the tab draws, so an Apply shows at once. Back up now, Show backups and Open act at once: they're actions.
  const applied = loadSettings();
  const [keep, draftKeep] = useDraft<BackupKeep>('backups', applied.backups, (next) => {
    saveSettings({ backups: next });
  });
  const [nextToProject, draftNextToProject] = useDraft<boolean>('backupsNextToProject', applied.backupsNextToProject, (next) => {
    saveSettings({ backupsNextToProject: next });
    // The project open when it's applied moves its backups at once; earlier copies stay where they were made.
    projectStore
      .getState()
      .project?.file.placeBackups(next)
      .then(() => {
        setGeneration((n) => n + 1);
      })
      .catch(showNotice);
  });

  useEffect(() => {
    if (!project) return;
    let current = true;
    const synced = isTauriApp ? syncServiceOf(project.file.path).catch(() => null) : Promise.resolve(null);
    // The backup store's line, where the driver has one (the desktop app, D.7 part 4).
    const store = project.file.backupStoreStatus?.() ?? Promise.resolve(null);
    const now = new Date();
    Promise.all([project.file.backupsFolder(), project.file.listBackups(now), synced, store])
      .then(([folder, backups, service, storeStatus]) => {
        if (!current) return;
        setFound({
          folder,
          names: backups.map((backup) => backup.name),
          complete: newestComplete(project.name, backups, now)?.name ?? null,
          synced: service,
          store: storeStatus,
        });
      })
      .catch(showNotice);
    return () => {
      current = false;
    };
  }, [project, generation]);

  // Any backup landing (the 5-minute run, a queued hand one, Ctrl+S) reads the list again. The schedule tells it once
  // the copy it replaced and pruning's are gone, so the list never shows a file just deleted.
  useEffect(() => {
    const schedule = project?.backups;
    if (!schedule) return;
    return schedule.onBackup(() => {
      setGeneration((n) => n + 1);
    });
  }, [project]);

  const entries: BackupEntry[] =
    project && found
      ? byNewest(project.name, found.names).map((name) => {
          const parsed = parseBackup(project.name, name);
          return { name, at: parsed?.at ?? null, copy: parsed?.copy ?? 1, complete: name === found.complete };
        })
      : [];

  return (
    <BackupsView
      keep={keep}
      onKeepChange={draftKeep}
      nextToProject={nextToProject}
      appliedNextToProject={applied.backupsNextToProject}
      onNextToProjectChange={draftNextToProject}
      project={project && found ? { folder: found.folder, backups: entries, synced: found.synced, store: found.store } : null}
      status={status}
      onBackUpNow={() => {
        if (!project) return;
        void backUpNow(project, (answer) => {
          setStatus(answer);
          setGeneration((n) => n + 1);
        });
      }}
      onShowBackups={() => {
        project?.file.showBackups().catch(showNotice);
      }}
      onOpen={(name) => {
        if (project && found) void openBackup(joinPath(found.folder, name), project.file.path);
      }}
    />
  );
}
