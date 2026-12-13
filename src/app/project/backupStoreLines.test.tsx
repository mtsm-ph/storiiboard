import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { setLocale } from '../../core/i18n';
import type { BackupStoreStatus } from '../../core/storage/driver';
import { BackupsView } from './BackupsView';

// Settings → Backups and the backup store (D.7 part 4; docs/SBD_FORMAT.md, Backups: the store): one line where the store
// is in use, and the sweep's word when a backup in the folder couldn't be read, in English and Spanish.

const noop = () => undefined;

const view = (store: BackupStoreStatus | null) =>
  renderToString(
    <BackupsView
      keep={{ recent: 12, days: 14 }}
      onKeepChange={noop}
      project={{ folder: '/Films/Backups', backups: [], synced: null, store }}
      nextToProject={false}
      onNextToProjectChange={noop}
      status={null}
      onBackUpNow={noop}
      onShowBackups={noop}
      onOpen={noop}
    />,
  ).replaceAll('<!-- -->', '');

afterEach(() => {
  setLocale('en');
});

describe('the Backups tile and the store (D.7 part 4)', () => {
  it('says nothing of a store where there is none', () => {
    for (const store of [null, { inUse: false, kept: null }]) {
      const html = view(store);
      expect(html).not.toContain('data-backups-store');
      expect(html).not.toContain('files folder');
    }
  });

  it('says the folder is shared where the store is in use, and what a sweep kept', () => {
    const shared = 'Backups here share one files folder. Copy or move the Backups folder whole, never one backup alone.';
    expect(view({ inUse: true, kept: null })).toContain(shared);
    const html = view({ inUse: true, kept: { count: 14, bytes: 230 * 1024 * 1024 } });
    expect(html).toContain(shared);
    expect(html).toContain('A file in the Backups folder couldn’t be read, so 14 stored files no backup uses (230.0 MB) were kept.');
    expect(view({ inUse: true, kept: { count: 1, bytes: 2048 } })).toContain(
      'A file in the Backups folder couldn’t be read, so 1 stored file no backup uses (2 KB) was kept.',
    );
  });

  it('says the store is off where something that isn’t a file has its lock’s name', () => {
    const html = view({ inUse: true, blocked: true, kept: null });
    expect(html).toContain(
      'Backups here keep their files inside each backup: something named .lock in the Backups folder’s files folder isn’t a file, so its files folder can’t be shared safely.',
    );
    expect(html).not.toContain('Backups here share one files folder.');
    setLocale('es');
    expect(view({ inUse: true, blocked: true, kept: null })).toContain('Los respaldos de aquí guardan sus archivos dentro de cada respaldo');
  });

  it('says it in Spanish', () => {
    setLocale('es');
    const html = view({ inUse: true, kept: { count: 14, bytes: 230 * 1024 * 1024 } });
    expect(html).toContain('Los respaldos de aquí comparten una carpeta de archivos. Copia o mueve la carpeta Backups entera, nunca un respaldo solo.');
    expect(html).toContain(
      'No se pudo leer un archivo de la carpeta Backups, así que se conservaron 14 archivos guardados que ningún respaldo usa (230.0 MB).',
    );
  });
});
