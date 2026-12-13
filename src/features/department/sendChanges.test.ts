import { afterEach, describe, expect, it } from 'vitest';
import { setLocale } from '../../core/i18n';
import { emptyTrashMessage } from '../trash/trash';
import { changeFileName, sendWords, sentWords } from './sendChanges';

// Send my changes…'s words (D.4c), in English and Spanish: the file's name, the line once it is saved, why there is no
// file when there is none, and what stays in the copy, every count said. And Empty Trash's confirm in a copy, which says
// to send first.

afterEach(() => {
  setLocale('en');
});

const WARDROBE = { departments: ['wardrobe' as const] };
const TWO = { departments: ['art' as const, 'wardrobe' as const] };
const NONE = { kept: 0, emptied: 0, tooLarge: 0, untrashed: 0 };

describe('Send my changes…', () => {
  it('names the file by the project, its departments and the time', () => {
    expect(changeFileName('Harbor Lights', WARDROBE, new Date(2026, 11, 8, 14, 5))).toBe('Harbor Lights Wardrobe changes 2026-12-08 14-05.sbdchanges');
    expect(changeFileName('Harbor Lights', TWO, new Date(2026, 11, 8, 9, 0))).toBe('Harbor Lights Art Wardrobe changes 2026-12-08 09-00.sbdchanges');
    setLocale('es');
    expect(changeFileName('Harbor Lights', WARDROBE, new Date(2026, 11, 8, 14, 5))).toBe('Harbor Lights cambios Vestuario 2026-12-08 14-05.sbdchanges');
  });

  it('says what was saved and every count of what stays in the copy', () => {
    const file = 'Harbor Lights Wardrobe changes 2026-12-08 14-05.sbdchanges';
    expect(sentWords({ kind: 'ready', text: '', changes: 1, undone: 0, ...NONE }, WARDROBE, file)).toBe(`1 change saved to send, in “${file}”.`);
    expect(sentWords({ kind: 'ready', text: '', changes: 3, undone: 0, kept: 2, emptied: 1, tooLarge: 2, untrashed: 0 }, TWO, file)).toBe(
      `3 changes saved to send, in “${file}”. 2 edits outside what Art and Wardrobe can change stay in this copy. 2 changes too large to send stay in this copy. 1 edit emptied from the Trash can’t be sent.`,
    );
    expect(sentWords({ kind: 'ready', text: '', changes: 0, undone: 2, ...NONE, untrashed: 1 }, WARDROBE, file)).toBe(
      `0 changes saved to send, in “${file}”. 2 steps undone here go too, to be taken back. 1 item taken out of the Trash here stays in this copy.`,
    );
    setLocale('es');
    expect(sentWords({ kind: 'ready', text: '', changes: 1, undone: 1, ...NONE, untrashed: 2 }, WARDROBE, file)).toBe(
      `1 cambio guardado para enviar, en “${file}”. 1 paso deshecho aquí también va, para retirarlo. 2 elementos sacados de la Papelera aquí se quedan en esta copia.`,
    );
    expect(sentWords({ kind: 'ready', text: '', changes: 3, undone: 0, kept: 1, emptied: 2, tooLarge: 1, untrashed: 0 }, WARDROBE, file)).toBe(
      `3 cambios guardados para enviar, en “${file}”. 1 edición fuera de lo que Vestuario puede cambiar se queda en esta copia. 1 cambio demasiado grande para enviar se queda en esta copia. 2 ediciones vaciadas de la Papelera no se pueden enviar.`,
    );
  });

  it('says why there is no file: no key, nothing to send (with what was emptied), or past a bound', () => {
    expect(sendWords({ kind: 'no_key' }, WARDROBE)).toBe('This copy was made before copies could send changes. Ask for a new copy.');
    expect(sendWords({ kind: 'nothing', ...NONE }, WARDROBE)).toBe('No changes to send since this copy was made.');
    expect(sendWords({ kind: 'nothing', ...NONE, kept: 1 }, WARDROBE)).toBe('No changes to send since this copy was made. 1 edit outside what Wardrobe can change stays in this copy.');
    expect(sendWords({ kind: 'nothing', ...NONE, emptied: 2 }, WARDROBE)).toBe('No changes to send since this copy was made. 2 edits emptied from the Trash can’t be sent.');
    expect(sendWords({ kind: 'refused', bound: 'too_many' }, WARDROBE)).toBe('Too many changes to send in one file. Ask for a new copy.');
    expect(sendWords({ kind: 'refused', bound: 'too_large' }, WARDROBE)).toBe('These changes are too large to send in one file.');
    expect(sendWords({ kind: 'ready', text: '', changes: 1, undone: 0, ...NONE }, WARDROBE)).toBeNull();
    setLocale('es');
    expect(sendWords({ kind: 'no_key' }, WARDROBE)).toBe('Esta copia se hizo antes de que las copias pudieran enviar cambios. Pide una copia nueva.');
    expect(sendWords({ kind: 'nothing', ...NONE }, WARDROBE)).toBe('No hay cambios para enviar desde que se hizo esta copia.');
  });

  it('names each stored file made in the copy, which stays there (D.7 part 2b)', () => {
    const file = 'Harbor Lights Wardrobe changes 2026-12-08 14-05.sbdchanges';
    expect(sentWords({ kind: 'ready', text: '', changes: 1, undone: 0, ...NONE, kept: 2, storedFiles: ['Fittings.pdf'] }, WARDROBE, file)).toBe(
      `1 change saved to send, in “${file}”. 2 edits outside what Wardrobe can change stay in this copy. Fittings.pdf stays in this copy: its file can’t come back in a change file yet.`,
    );
    // One with no name reads "a file" (L2).
    expect(sendWords({ kind: 'nothing', ...NONE, storedFiles: [''] }, WARDROBE)).toBe(
      'No changes to send since this copy was made. A file stays in this copy: its file can’t come back in a change file yet.',
    );
    setLocale('es');
    expect(sendWords({ kind: 'nothing', ...NONE, storedFiles: ['Notas.pdf'] }, WARDROBE)).toBe(
      'No hay cambios para enviar desde que se hizo esta copia. Notas.pdf se queda en esta copia: su archivo aún no puede volver en un archivo de cambios.',
    );
  });

  it('has Empty Trash’s confirm say to send first, in a copy only', () => {
    expect(emptyTrashMessage({}, 1)).not.toContain('Send your changes first');
    expect(emptyTrashMessage({}, 1, 0, false, 0, true)).toContain('Send your changes first: what you empty here can’t be sent.');
    setLocale('es');
    expect(emptyTrashMessage({}, 1, 0, false, 0, true)).toContain('Envía tus cambios primero: lo que vacíes aquí no se puede enviar.');
  });
});
