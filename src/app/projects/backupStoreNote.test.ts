import { afterEach, describe, expect, it } from 'vitest';
import { setLocale } from '../../core/i18n';
import type { Props, RecordType, SbdRecord } from '../../core/model/record';
import { sceneLabel } from '../../core/model/storyboard';
import { storeNotFoundNote } from './backupStoreNote';

// Open backup's note for a backup in the store's form that opened without some of its stored files (D.7 part 4): how
// many of how many, named by the records that used them, in English and Spanish. Made-up project: Harbor Lights.

const at = '2026-12-13T09:00:00.000Z';
const record = (id: string, type: RecordType, parentId: string | null, props: Props = {}, trashedAt: string | null = null): SbdRecord => ({
  id,
  type,
  parentId,
  sortKey: id,
  props,
  trashedAt,
  trashedBy: null,
  createdAt: at,
  updatedAt: at,
});

const CONTRACT = 'a'.repeat(64);
const FRAME = 'b'.repeat(64);
const DAMAGED = 'c'.repeat(64);

const records: Record<string, SbdRecord> = Object.fromEntries(
  [
    record('p', 'project', null, { name: 'Harbor Lights' }),
    record('s4', 'scene', 'p', { number: '4' }),
    record('f4a', 'shot', 's4', { number: '4A' }),
    record('pdf', 'media', 's4', { kind: 'pdf', file: CONTRACT, source_name: 'Location contract.pdf', byte_size: 2048 }),
    record('pic', 'media', 'f4a', { kind: 'image', file: FRAME, mime: 'image/jpeg', width: 640, height: 360 }),
    // In the Trash: never named.
    record('old', 'media', 'p', { kind: 'pdf', file: DAMAGED, source_name: 'Old draft.pdf', byte_size: 10 }, at),
  ].map((r) => [r.id, r]),
);

afterEach(() => {
  setLocale('en');
});

describe('Open backup’s note on stored files not found (D.7 part 4)', () => {
  it('says nothing when every file was found, or the backup was complete', () => {
    expect(storeNotFoundNote(records, 'p', null)).toBe('');
    expect(storeNotFoundNote(records, 'p', { storedFiles: 240, notFound: [] })).toBe('');
  });

  it('counts the files and names each by the record that used it', () => {
    const scene = sceneLabel('4');
    expect(storeNotFoundNote(records, 'p', { storedFiles: 240, notFound: [CONTRACT, FRAME] })).toBe(
      `2 of this backup’s 240 stored files weren’t found, so the copy opened without them: Location contract.pdf (${scene}) and a picture on ${scene} · Frame 4A. ` +
        'They show as missing where they’re used. Keep the Backups folder whole: a backup’s files are in its files folder.',
    );
    // A file used only by a record in the Trash is counted, and named nowhere.
    expect(storeNotFoundNote(records, 'p', { storedFiles: 3, notFound: [DAMAGED] })).toBe(
      '1 of this backup’s 3 stored files wasn’t found, so the copy opened without it. It shows as missing where it’s used. ' +
        'Keep the Backups folder whole: a backup’s files are in its files folder.',
    );
  });

  it('says it in Spanish', () => {
    setLocale('es');
    const scene = sceneLabel('4');
    expect(storeNotFoundNote(records, 'p', { storedFiles: 240, notFound: [CONTRACT] })).toBe(
      `No se encontró 1 de los 240 archivos guardados de este respaldo, así que la copia se abrió sin él: Location contract.pdf (${scene}). ` +
        'Aparece como faltante donde se usa. Mantén entera la carpeta Backups: los archivos de un respaldo están en su carpeta files.',
    );
  });
});
