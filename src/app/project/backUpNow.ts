import { CHANGED_ON_DISK } from '../../core/storage/driver';
import { localDateTime } from '../format';
import { showNotice } from '../notice';
import { projectStore } from '../projectStore';
import { t } from '../../core/i18n';

type OpenProject = NonNullable<ReturnType<typeof projectStore.getState>['project']>;

/**
 * Back up now in Settings → Backups: the hand-backup rule (Kevin, Nov 18), one with Ctrl+S, so a press under a minute
 * after the newest backup waits until that minute is up. `done` gets the status line once the run is answered. The
 * answer is this project's: one switched to meanwhile never shows it, as with Ctrl+S (pressSave). Refused because a sync
 * replaced the file, it's handled like a refused edit and the newer version reopened, as the scheduled backups' onError
 * does (src/app/projects/actions.ts); any other failure is said.
 */
export async function backUpNow(project: OpenProject, done: (status: string) => void): Promise<void> {
  const schedule = project.backups;
  if (!schedule) return;
  const stillOpen = () => projectStore.getState().project === project;
  try {
    const run = await schedule.backUpByHand();
    if (!stillOpen()) return;
    done(
      run.kind === 'nothing'
        ? t('backups.nothingChanged')
        : run.kind === 'queued'
          ? t('backups.queued', { time: localDateTime(run.at) })
          : t('backups.backedUpAt', { time: localDateTime(new Date()) }),
    );
  } catch (error) {
    if (!stillOpen()) return;
    if (error instanceof Error && error.message === CHANGED_ON_DISK) projectStore.setState({ changedOnDisk: true });
    else showNotice(error);
  }
}
