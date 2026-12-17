import { afterEach, describe, expect, it } from 'vitest';
import { setLocale, tn } from '../../core/i18n';
import { savedCopyWords } from './savedCopy';

// A Save a copy the drive couldn't mark as coming from another project (src-tauri/src/mark.rs): the copy's usual notice,
// then one sentence. Never a failure; the file is saved.
afterEach(() => {
  setLocale('en');
});

describe('a saved copy’s notice', () => {
  it('adds the sentence only when the drive couldn’t mark it', () => {
    setLocale('en');
    expect(savedCopyWords('Harbor Lights.pdf', false)).toBe('Saved a copy of Harbor Lights.pdf.');
    expect(savedCopyWords('Harbor Lights.pdf', true)).toBe(
      'Saved a copy of Harbor Lights.pdf. This drive can’t mark it as coming from another project, so it will open without a warning.',
    );
  });

  it('is said in Spanish too', () => {
    setLocale('es');
    expect(savedCopyWords('Harbor Lights.pdf', false)).toBe('Se guardó una copia de Harbor Lights.pdf.');
    expect(savedCopyWords('Harbor Lights.pdf', true)).toBe(
      'Se guardó una copia de Harbor Lights.pdf. Esta unidad no puede marcar el archivo como procedente de otro proyecto, así que se abrirá sin advertencia.',
    );
  });

  it('for a department’s copy’s files, once, with the count', () => {
    setLocale('en');
    expect(tn('departmentCopy.filesNotMarked', 1)).toBe('This drive can’t mark 1 file as coming from another project, so it will open without a warning.');
    expect(tn('departmentCopy.filesNotMarked', 3)).toBe('This drive can’t mark 3 files as coming from another project, so they will open without a warning.');
    setLocale('es');
    expect(tn('departmentCopy.filesNotMarked', 3)).toBe(
      'Esta unidad no puede marcar 3 archivos como procedentes de otro proyecto, así que se abrirán sin advertencia.',
    );
  });
});
