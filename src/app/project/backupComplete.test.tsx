import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { setLocale } from '../../core/i18n';
import type { BackupStoreStatus } from '../../core/storage/driver';
import { BackupsView, type BackupEntry } from './BackupsView';

// Settings → Backups and the one complete copy (docs/SBD_FORMAT.md, "Backups: the one complete copy"): the label after
// its time and the note under the list, wherever this project has one (never keyed on whether `files/` is there), and
// neither where it has none, in English and Spanish.

const noop = () => undefined;

const view = (backups: readonly BackupEntry[], store: BackupStoreStatus | null = { inUse: false, kept: null }) =>
  renderToString(
    <BackupsView
      keep={{ recent: 12, days: 14 }}
      onKeepChange={noop}
      project={{ folder: '/Films/Backups', backups, synced: null, store }}
      nextToProject={false}
      onNextToProjectChange={noop}
      status={null}
      onBackUpNow={noop}
      onShowBackups={noop}
      onOpen={noop}
    />,
  ).replaceAll('<!-- -->', '');

const entry = (day: number, complete = false): BackupEntry => ({
  name: `Harbor Lights 2026-12-${String(day)} 09-00.sbd`,
  at: new Date(2026, 11, day, 9, 0),
  copy: 1,
  complete,
});

const NOTE =
  'The backup marked Complete holds every file itself, so it opens even if the backups’ files folder is lost. A new one is made the first time the project is backed up each day.';

/** The list's rows, each as its HTML. */
const rows = (html: string) => html.split('<li').slice(1);

afterEach(() => {
  setLocale('en');
});

describe('the complete copy in Settings → Backups', () => {
  it('labels only the complete copy and says what it is, with the store’s files folder gone', () => {
    // `inUse` false: the files folder was deleted, where the label matters most.
    const html = view([entry(18), entry(17, true), entry(16)]);
    const [newest, complete, oldest] = rows(html);
    expect(complete).toContain('data-backup-complete');
    expect(complete).toContain('>Complete<');
    expect(newest).not.toContain('data-backup-complete');
    expect(oldest).not.toContain('data-backup-complete');
    expect(html.match(/data-backup-complete=""/g)).toHaveLength(1);
    expect(html).toContain(NOTE);
    expect(view([entry(17, true)], { inUse: true, kept: null })).toContain(NOTE);
  });

  it('shows neither label nor note where none is complete, as on a Mac list of clones', () => {
    for (const backups of [[entry(18), entry(17)], []]) {
      const html = view(backups);
      expect(html).not.toContain('data-backup-complete');
      expect(html).not.toContain('data-backups-complete-note');
      expect(html).not.toContain('Complete');
    }
  });

  it('says both in Spanish', () => {
    setLocale('es');
    const html = view([entry(18), entry(17, true)]);
    expect(rows(html)[1]).toContain('>Completo<');
    expect(html).toContain(
      'El respaldo marcado como Completo guarda dentro todos sus archivos, así que se abre aunque se pierda la carpeta files de los respaldos. Se hace uno nuevo la primera vez que se respalda el proyecto cada día.',
    );
  });
});
