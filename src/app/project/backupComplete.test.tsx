import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLocale } from '../../core/i18n';
import type { BackupStoreStatus } from '../../core/storage/driver';
import { BackupsView, whenTheDayChanges, type BackupEntry } from './BackupsView';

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

  it('labels a whole copy named today with the store in use and with its files folder gone', () => {
    for (const store of [{ inUse: true, kept: null }, { inUse: false, kept: null }]) {
      const [today, earlier] = rows(view([entry(18, true), entry(17)], store));
      expect(today).toContain('>Complete<');
      expect(earlier).not.toContain('data-backup-complete');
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

describe('the line after a whole copy failed its check', () => {
  const failed = { inUse: true, kept: null, wholeFailedDay: '2026-12-18' };

  // The line says "Today’s": it is about the day the attempt failed, here the 18th, in local time.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 18, 12, 0));
  });

  afterEach(() => {
    vi.useRealTimers();
  });
  const FAILED =
    'Today’s complete backup didn’t pass its check and was kept as an ordinary backup. The project file or the backups drive may be damaged.';

  it('names the complete copy that still stands, as its row reads', () => {
    const html = view([entry(18), entry(17, true)], failed);
    expect(html).toContain('data-backups-whole-failed');
    expect(html).toContain(`${FAILED} The backup marked Complete, from 2026-12-17 09:00, is still whole.`);
  });

  it('says none is marked Complete where none is', () => {
    const html = view([entry(18), entry(17)], failed);
    expect(html).toContain(`${FAILED} No backup here is marked Complete.`);
  });

  it('shows nothing while the last whole attempt didn’t fail', () => {
    for (const store of [{ inUse: true, kept: null }, { inUse: true, kept: null, wholeFailedDay: null }, null]) {
      expect(view([entry(18), entry(17, true)], store)).not.toContain('data-backups-whole-failed');
    }
  });

  it('shows only on the day the attempt failed, never the day after or before', () => {
    vi.setSystemTime(new Date(2026, 11, 19, 0, 5));
    expect(view([entry(18), entry(17, true)], failed)).not.toContain('data-backups-whole-failed');
    vi.setSystemTime(new Date(2026, 11, 17, 23, 55));
    expect(view([entry(17, true)], failed)).not.toContain('data-backups-whole-failed');
    vi.setSystemTime(new Date(2026, 11, 18, 0, 0));
    expect(view([entry(18), entry(17, true)], failed)).toContain('data-backups-whole-failed');
  });

  it('whenTheDayChanges, driven by hand, draws once at the next local midnight, sets itself again on a clock set back, and leaves no timer once cleared', () => {
    // The page's unit tests have no DOM, so the tile's timeout is the one its hook sets (`whenTheDayChanges`), and each
    // render reads the clock as the tile does when that timeout draws it again.
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval'] });
    vi.setSystemTime(new Date(2026, 11, 18, 23, 59));
    expect(view([entry(18), entry(17, true)], failed)).toContain('data-backups-whole-failed');
    const drawn = vi.fn();
    const clear = whenTheDayChanges(drawn);
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(59_000);
    expect(drawn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_000);
    expect(drawn).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    expect(view([entry(18), entry(17, true)], failed)).not.toContain('data-backups-whole-failed');
    clear();
    // A timeout that fires while the clock still says the same day (set back meanwhile) is set once more.
    vi.setSystemTime(new Date(2026, 11, 18, 23, 59));
    const again = vi.fn();
    const clearAgain = whenTheDayChanges(again);
    vi.setSystemTime(new Date(2026, 11, 18, 23, 0));
    vi.advanceTimersByTime(60_000);
    expect(again).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(1);
    // The tile closed, or the line gone: nothing left running.
    clearAgain();
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(24 * 60 * 60_000);
    expect(again).not.toHaveBeenCalled();
  });

  it('says it in Spanish', () => {
    setLocale('es');
    const es =
      'El respaldo completo de hoy no pasó su revisión y se guardó como un respaldo normal. Puede que el archivo del proyecto o el disco de los respaldos estén dañados.';
    expect(view([entry(18), entry(17, true)], failed)).toContain(
      `${es} El respaldo marcado como Completo, del 2026-12-17 09:00, sigue entero.`,
    );
    expect(view([entry(18)], failed)).toContain(`${es} Ningún respaldo de aquí está marcado como Completo.`);
  });
});
