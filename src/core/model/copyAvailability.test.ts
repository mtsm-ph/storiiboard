import { afterEach, describe, expect, it } from 'vitest';
import { setLocale } from '../i18n';
import { addStretch, isOwnPerson, MAX_STRETCH_NOTE, stretchNote } from './availability';
import { copyChanges, type LogGroup, type LogOp } from './copyChanges';
import { copyAvailabilityLine, copyContents, type CopyChoice } from './departmentCopy';
import type { Props, SbdRecord } from './record';
import { departmentRow, scopeField, scopeType } from './suggestionScope';

// A department's copy and its people's unavailable dates (D.3c; docs/SBD_FORMAT.md, "Which records" and "What a department
// may change"): only the copy's own people's stretches go, with their dates and never their note, and the copy sends its
// changes to them through the availability row. Cast's and Client's rows hold availability alone. Made-up project and
// people: Harbor Lights, Robin Vale.

afterEach(() => {
  setLocale('en');
});

const at = '2026-12-08T10:00:00.000Z';
const record = (id: string, type: SbdRecord['type'], parentId: string | null, props: Props, trashedAt: string | null = null): SbdRecord => ({
  id,
  type,
  parentId,
  sortKey: id,
  props,
  trashedAt,
  trashedBy: trashedAt === null ? null : 'local',
  createdAt: at,
  updatedAt: at,
});
const recordsOf = (...list: SbdRecord[]): Record<string, SbdRecord> => Object.fromEntries(list.map((r) => [r.id, r]));
const away = (from: string, to: string, note = '') => ({ from, to, state: 'unavailable', note });

/** Harbor Lights: Robin (wardrobe), Teo (camera), Rosa (the cast role, no department), Cleo (the client role), Ida (cast department). */
const harbor = () =>
  recordsOf(
    record('p', 'project', null, { title: 'Harbor Lights' }),
    record('robin', 'person', 'p', { name: 'Robin Vale', departments: ['wardrobe'] }),
    record('teo', 'person', 'p', { name: 'Teo Park', departments: ['camera'] }),
    record('rosa', 'person', 'p', { name: 'Rosa Diaz', role: 'cast' }),
    record('cleo', 'person', 'p', { name: 'Cleo Hart', role: 'client' }),
    record('ida', 'person', 'p', { name: 'Ida Moss', departments: ['cast'] }),
    record('gone', 'person', 'p', { name: 'Gus Lane', departments: ['wardrobe'] }, at),
    record('a-robin', 'availability', 'robin', away('2026-12-20', '2026-12-22', 'Dentist')),
    record('a-robin-old', 'availability', 'robin', away('2026-11-01', '2026-11-02'), at),
    record('a-teo', 'availability', 'teo', away('2031-03-17', '2031-03-19', 'Wedding')),
    record('a-rosa', 'availability', 'rosa', away('2026-12-24', '2026-12-24', 'Family')),
    record('a-cleo', 'availability', 'cleo', away('2026-12-26', '2026-12-26')),
    record('a-ida', 'availability', 'ida', away('2026-12-27', '2026-12-27')),
    record('a-gone', 'availability', 'gone', away('2026-12-28', '2026-12-28')),
  );

const choice = (departments: CopyChoice['departments']): CopyChoice => ({ departments, leaveOutContacts: false, leaveOutText: false });
const stretchesIn = (departments: CopyChoice['departments']) =>
  copyContents(harbor(), 'p', choice(departments))
    .records.filter((r) => r.type === 'availability')
    .map((r) => r.id)
    .sort();

describe('a copy’s availability (D.3c)', () => {
  it('holds its own people’s live stretches with their dates only, never a note', () => {
    const contents = copyContents(harbor(), 'p', choice(['wardrobe']));
    const stretches = contents.records.filter((r) => r.type === 'availability');
    expect(stretches.map((r) => r.id)).toEqual(['a-robin']);
    expect(stretches[0]).toMatchObject({ parentId: 'robin', props: { from: '2026-12-20', to: '2026-12-22', state: 'unavailable' } });
    expect(stretches[0]?.props).not.toHaveProperty('note');
  });

  it('leaves out every other department’s people’s stretches, and a person in the Trash’s', () => {
    expect(stretchesIn(['camera'])).toEqual(['a-teo']);
    expect(stretchesIn(['wardrobe', 'camera'])).toEqual(['a-robin', 'a-teo']);
    expect(stretchesIn(['art'])).toEqual([]);
  });

  it('takes, for a cast copy, the cast department and the cast role; for a client copy, the client role', () => {
    expect(stretchesIn(['cast'])).toEqual(['a-ida', 'a-rosa']);
    expect(stretchesIn(['client'])).toEqual(['a-cleo']);
    expect(isOwnPerson({ role: 'client' }, 'cast')).toBe(false);
    expect(isOwnPerson({ role: 'cast' }, 'client')).toBe(false);
    expect(isOwnPerson({ role: 'wardrobe' }, 'wardrobe')).toBe(false);
  });
});

describe('the availability row', () => {
  it('is in every department’s row, and alone in Cast’s and Client’s', () => {
    for (const d of ['cast', 'client'] as const) expect(Object.keys(departmentRow(d).types), d).toEqual(['availability']);
    const entry = scopeType(departmentRow('wardrobe'), 'availability');
    expect(entry?.kinds).toEqual(['create', 'update', 'trash']);
    expect(entry?.parents).toEqual(['person']);
    // The note only on the create of a stretch made in the copy.
    expect(entry && scopeField(entry, 'note')?.madeInCopyOnly).toBe(true);
    expect(entry && scopeField(entry, 'from')?.madeInCopyOnly).toBeUndefined();
  });
});

describe('what a copy sends of its people’s dates', () => {
  const group = (id: string, seq: number, kind: string): LogGroup => ({ id, seq, kind, targetGroupId: null, author: 'Robin Vale', timestamp: `2026-12-09T08:00:${String(seq).padStart(2, '0')}.000Z` });
  const op = (groupId: string, seq: number, before: SbdRecord | null, after: SbdRecord | null): LogOp => ({ groupId, seq, recordId: (before ?? after)?.id ?? '', before, after });
  const G1 = '00000001-2222-4222-8222-222222222222';
  const G2 = '00000002-2222-4222-8222-222222222222';
  const G3 = '00000003-2222-4222-8222-222222222222';
  const G4 = '00000004-2222-4222-8222-222222222222';
  const NEW = '0a1b0000-0000-4000-8000-0000000000d1';

  it('sends a stretch added for its own person whole, a held one’s dates, its trash; never another department’s person’s', () => {
    // The copy as made: Robin's held stretch has no note (none goes into a copy).
    const held = record('a-robin', 'availability', 'robin', { from: '2026-12-20', to: '2026-12-22', state: 'unavailable' });
    const made = { ...record(NEW, 'availability', 'robin', away('2027-01-05', '2027-01-06', 'Fitting in town')), sortKey: 'b' };
    const moved = { ...held, props: { ...held.props, to: '2026-12-23' } };
    const teos = record('a-teo', 'availability', 'teo', { from: '2031-03-17', to: '2031-03-19', state: 'unavailable' });
    const records = recordsOf(
      record('p', 'project', null, { title: 'Harbor Lights' }),
      record('robin', 'person', 'p', { name: 'Robin Vale', departments: ['wardrobe'] }),
      record('teo', 'person', 'p', { name: 'Teo Park', departments: ['camera'] }),
      made,
      { ...moved, trashedAt: '2026-12-09T08:00:04.000Z' },
      { ...teos, trashedAt: '2026-12-09T08:00:03.000Z' },
    );
    const log = {
      groups: [group('m', 1, 'copy_made'), group(G1, 2, 'edit'), group(G2, 3, 'edit'), group(G3, 4, 'edit'), group(G4, 5, 'edit')],
      ops: [
        op(G1, 1, null, made),
        op(G2, 2, held, moved),
        op(G3, 3, teos, { ...teos, trashedAt: '2026-12-09T08:00:03.000Z' }),
        op(G4, 4, moved, { ...moved, trashedAt: '2026-12-09T08:00:04.000Z' }),
      ],
    };
    const sent = copyChanges(records, log, { departments: ['wardrobe'] });
    expect(sent.changes.map((c) => c.group)).toEqual([G1, G2, G4]);
    expect(sent.changes[0]?.ops).toEqual([
      {
        kind: 'create',
        target: { id: NEW, type: 'availability', label: '' },
        data: { type: 'availability', parent_id: 'robin', after_id: 'a-robin', props: { from: '2027-01-05', to: '2027-01-06', state: 'unavailable', note: 'Fitting in town' } },
      },
    ]);
    expect(sent.changes[1]?.ops).toEqual([{ kind: 'update', target: { id: 'a-robin', type: 'availability', label: '', updated_at: at }, data: { props: { to: '2026-12-23' }, before: { to: '2026-12-22' } } }]);
    expect(sent.changes[2]?.ops).toEqual([{ kind: 'trash', target: { id: 'a-robin', type: 'availability', label: '', updated_at: at } }]);
    // Teo's stretch is camera's: its trash stays in the copy.
    expect(sent.kept).toBe(1);
  });

  it('never sends a note set on a held stretch as an update', () => {
    const held = record('a-robin', 'availability', 'robin', { from: '2026-12-20', to: '2026-12-22', state: 'unavailable' });
    const noted = { ...held, props: { ...held.props, note: 'Private' } };
    const records = recordsOf(record('p', 'project', null, {}), record('robin', 'person', 'p', { departments: ['wardrobe'] }), noted);
    const sent = copyChanges(records, { groups: [group('m', 1, 'copy_made'), group(G1, 2, 'edit')], ops: [op(G1, 1, held, noted)] }, { departments: ['wardrobe'] });
    expect(sent.changes).toEqual([]);
    expect(sent.kept).toBe(1);
  });
});

describe('the copy window’s line on unavailable dates (D.3c review, L5)', () => {
  it('counts its own people’s stretches and says notes and other people’s dates are left out, in English and Spanish', () => {
    const line = (departments: CopyChoice['departments']) => copyAvailabilityLine(copyContents(harbor(), 'p', choice(departments)));
    expect(line(['wardrobe'])).toBe('Unavailable dates of its own people: 1 stretch, dates only. Their notes, and other people’s dates, are left out');
    expect(line(['cast'])).toBe('Unavailable dates of its own people: 2 stretches, dates only. Their notes, and other people’s dates, are left out');
    expect(line(['art'])).toBe('Unavailable dates: none of its own people’s. Notes, and other people’s dates, are left out');
    setLocale('es');
    expect(line(['cast'])).toBe('Fechas no disponibles de sus propias personas: 2 tramos, solo las fechas. Sus notas, y las fechas de otras personas, quedan fuera');
    expect(line(['art'])).toBe('Fechas no disponibles: ninguna de sus propias personas. Las notas, y las fechas de otras personas, quedan fuera');
  });
});

describe('a stretch’s note limit (D.3c review, L4)', () => {
  it('keeps at most 10,000 characters, cut by Add dates, never through a pair; the row takes no more', () => {
    expect(MAX_STRETCH_NOTE).toBe(10_000);
    expect(stretchNote(`  ${'a'.repeat(10_050)}  `)).toHaveLength(10_000);
    // A pair across the limit is dropped whole.
    expect(stretchNote(`${'a'.repeat(9_999)}\u{1F3AC}`)).toBe('a'.repeat(9_999));
    const records = recordsOf(record('p', 'project', null, {}), record('robin', 'person', 'p', { name: 'Robin Vale' }));
    const [made] = addStretch(records, 'robin', '2027-01-05', '2027-01-05', 'b'.repeat(12_000), 'new');
    const kept = made?.kind === 'create' ? made.record.props?.note : undefined;
    expect(typeof kept === 'string' ? kept.length : 0).toBe(10_000);
    const note = scopeType(departmentRow('wardrobe'), 'availability')?.fields.note;
    expect(note?.shape('c'.repeat(10_000))).toBeNull();
    expect(note?.shape('c'.repeat(10_001))).toBe('too_long');
  });
});
