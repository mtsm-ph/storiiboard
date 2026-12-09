import { afterEach, describe, expect, it } from 'vitest';
import { setLocale } from '../../core/i18n';
import type { Props, SbdRecord } from '../../core/model/record';
import { keptSuggestion } from '../../core/model/suggestion';
import { headline, plain, targetLine } from './review';

// A copy's change to a stretch of unavailable dates on the review screen (D.3c review, M1): whose dates and which, read
// from the project's records, in English and Spanish; never the label the copy sent, never a record type's name.
// Made-up project and people: Harbor Lights, Robin Vale.

afterEach(() => {
  setLocale('en');
});

const at = '2026-12-09T08:00:00.000Z';
const record = (id: string, type: SbdRecord['type'], parentId: string | null, props: Props): SbdRecord => ({
  id,
  type,
  parentId,
  sortKey: id,
  props,
  trashedAt: null,
  trashedBy: null,
  createdAt: at,
  updatedAt: at,
});

const NEW = '0b1c0000-0000-4000-8000-0000000000f1';
const records = {
  p: record('p', 'project', null, { title: 'Harbor Lights' }),
  robin: record('robin', 'person', 'p', { name: 'Robin Vale', departments: ['wardrobe'] }),
  held: record('held', 'availability', 'robin', { from: '2026-12-20', to: '2026-12-22', state: 'unavailable', note: 'Dentist' }),
};

/** A copy's suggestion on a stretch, with a label the copy chose, which the screen never shows. */
const suggestion = (kind: 'create' | 'update' | 'trash', targetId: string, data: Props) =>
  keptSuggestion(
    record(`s-${kind}`, 'suggestion', 'p', {
      kind,
      target_id: targetId,
      target_type: 'availability',
      target_label: 'LABEL FROM THE COPY',
      data,
      status: 'pending',
      source: 'copy',
      scope: 'department:wardrobe',
      copy_id: '2b3c4d5e-0000-4000-8000-00000000d001',
    }),
  );

const create = suggestion('create', NEW, { type: 'availability', parent_id: 'robin', after_id: null, props: { from: '2027-01-05', to: '2027-01-06', state: 'unavailable', note: 'Fitting' } });
const update = suggestion('update', 'held', { props: { to: '2026-12-23' }, before: { to: '2026-12-22' } });
const trash = suggestion('trash', 'held', {});

const words = (s: typeof create) => ({ headline: plain(headline(records, s)), target: plain(targetLine(records, s)) });

describe('a stretch on the review screen', () => {
  it('names whose dates and which, in English', () => {
    expect(words(create)).toEqual({ headline: 'Add Robin Vale’s unavailable dates Jan 5 – Jan 6, 2027', target: 'Robin Vale’s unavailable dates Jan 5 – Jan 6, 2027' });
    expect(words(update).headline).toBe('Change Robin Vale’s unavailable dates Dec 20 – Dec 22, 2026');
    expect(words(trash).headline).toBe('Remove Robin Vale’s unavailable dates Dec 20 – Dec 22, 2026');
    for (const s of [create, update, trash]) {
      const { headline: line, target } = words(s);
      expect(line).not.toContain('LABEL FROM THE COPY');
      expect(target).not.toContain('LABEL FROM THE COPY');
      expect(line).not.toContain('availability');
    }
  });

  it('names them in Spanish', () => {
    setLocale('es');
    expect(words(create).headline).toMatch(/^Agregar las fechas no disponibles de Robin Vale: /);
    expect(words(update).headline).toMatch(/^Cambiar las fechas no disponibles de Robin Vale: /);
    expect(words(trash).headline).toMatch(/^Quitar las fechas no disponibles de Robin Vale: /);
    expect(words(trash).headline).not.toContain('LABEL FROM THE COPY');
  });

  it('says a person, and no dates, when what it names is gone', () => {
    const gone = suggestion('trash', 'missing', {});
    expect(words(gone).headline).toBe('Remove a person’s unavailable dates');
    setLocale('es');
    expect(words(gone).headline).toBe('Quitar las fechas no disponibles de una persona');
  });
});
