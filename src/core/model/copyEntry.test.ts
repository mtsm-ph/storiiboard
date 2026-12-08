import { describe, expect, it } from 'vitest';
import { copyEntry, copyMaker, copyPeople, copySelf, MAX_COPY_ENTRY_LENGTH } from './copyEntry';
import type { Props, RecordType, SbdRecord } from './record';

// D.2: the `copy` meta entry read back as untrusted input, and "Who are you?"'s people.

const PROJECT = '2f1c6a1e-8b7d-4c3a-9e21-5d4b3a2c1f00';
const COPY = '7a9e3b52-1c4d-4e8f-a6b0-9d2c5e7f1a34';
const MARA = '0b6f2d8e-3a1c-4f5b-8e7d-6c9a1b2d3e4f';
const STEP = '5c8d1e2f-4a3b-4c6d-9e8f-7a1b2c3d4e5f';
const AT = '2026-12-08T10:00:00.000Z';

const valid = {
  format: 1,
  kind: 'partial',
  departments: ['wardrobe'],
  made_by: MARA,
  made_at: AT,
  copy_id: COPY,
  project_id: PROJECT,
  made_from_step: STEP,
};

describe('copyEntry', () => {
  it('reads a valid entry, as stored text or as an object', () => {
    const read = copyEntry(JSON.stringify(valid));
    expect(read).toEqual(valid);
    expect(copyEntry(valid)).toEqual(valid);
    // No maker and no History are both null.
    expect(copyEntry({ ...valid, made_by: null, made_from_step: null })).toMatchObject({ made_by: null, made_from_step: null });
    expect(copyEntry({ ...valid, kind: 'complete' })?.kind).toBe('complete');
  });

  it('reads a copy of an imported project, whose ids are short words rather than UUIDs, as a copy', () => {
    const imported = { ...valid, project_id: 'p', made_by: 'mara', made_from_step: 'step_1', copy_id: MARA.toUpperCase() };
    expect(copyEntry(JSON.stringify(imported))).toEqual(imported);
    // At the bounds: one character and 64.
    expect(copyEntry({ ...valid, project_id: 'x'.repeat(64), made_by: 'm' })).toMatchObject({ project_id: 'x'.repeat(64), made_by: 'm' });
  });

  it('puts the departments in the call sheet’s order, and leaves out a field it doesn’t know', () => {
    const read = copyEntry({ ...valid, departments: ['wardrobe', 'camera'], later_field: 'x' });
    expect(read?.departments).toEqual(['camera', 'wardrobe']);
    expect(read).not.toHaveProperty('later_field');
  });

  it('reads no entry as null', () => {
    expect(copyEntry(undefined)).toBeNull();
    expect(copyEntry(null)).toBeNull();
    expect(copyEntry('')).toBeNull();
  });

  it('reads anything that isn’t an entry as null, never a throw', () => {
    for (const raw of ['{', 'null', '[]', '"copy"', '42', 'true', JSON.stringify([valid])]) expect(copyEntry(raw), raw).toBeNull();
  });

  it('reads a newer format, or one with no format, as null', () => {
    expect(copyEntry({ ...valid, format: 2 })).toBeNull();
    expect(copyEntry({ ...valid, format: '1' })).toBeNull();
    expect(copyEntry({ ...valid, format: undefined })).toBeNull();
  });

  it('reads each field out of shape as null', () => {
    const wrong: Record<string, unknown[]> = {
      kind: ['department', '', null, 1],
      departments: [[], ['costume'], ['wardrobe', 'wardrobe'], 'wardrobe', [1], null],
      made_at: ['yesterday', '', 0, null, '2026-13-45T99:99:00Z', '2026-12-08', '2026-02-31T10:00:00Z', '2026-04-31T10:00:00Z', '2026-12-08T24:00:00Z', '2026-00-10T10:00:00Z'],
      copy_id: ['', 'copy/1', null, 7, 'copy.1'],
      project_id: ['', null, undefined, 'p‮'],
      made_from_step: ['step 1', 0],
    };
    for (const [field, values] of Object.entries(wrong)) {
      for (const value of values) expect(copyEntry({ ...valid, [field]: value }), `${field}: ${JSON.stringify(value)}`).toBeNull();
    }
  });

  it('reads a maker out of shape as no one named, the rest of the entry as it is (round 2, L1)', () => {
    for (const made_by of ['', 3, 'Mara Vale', 'x'.repeat(65), {}, ['mara']]) {
      expect(copyEntry({ ...valid, made_by }), JSON.stringify(made_by)).toEqual({ ...valid, made_by: null });
    }
  });

  it('reads real days only: 29 February in a leap year, never 31 February (round 2, L2)', () => {
    expect(copyEntry({ ...valid, made_at: '2028-02-29T10:00:00Z' })?.made_at).toBe('2028-02-29T10:00:00Z');
    expect(copyEntry({ ...valid, made_at: '2026-02-29T10:00:00Z' })).toBeNull();
    expect(copyEntry({ ...valid, made_at: '2026-02-31T10:00:00Z' })).toBeNull();
    expect(copyEntry({ ...valid, made_at: '2026-12-31T23:59:59.999+05:30' })?.made_at).toBe('2026-12-31T23:59:59.999+05:30');
  });

  it('reads within bounds: too long a text, too many departments or too long a date is null', () => {
    const padded = JSON.stringify({ ...valid, pad: 'x'.repeat(MAX_COPY_ENTRY_LENGTH) });
    expect(padded.length).toBeGreaterThan(MAX_COPY_ENTRY_LENGTH);
    expect(copyEntry(padded)).toBeNull();
    expect(copyEntry({ ...valid, departments: Array.from({ length: 12 }, () => 'wardrobe') })).toBeNull();
    expect(copyEntry({ ...valid, made_at: `${AT}${' '.repeat(40)}` })).toBeNull();
    // Every department, once each, is within bounds.
    const all = ['direction', 'camera', 'grip-electric', 'art', 'hmu', 'wardrobe', 'sound', 'production', 'post', 'cast', 'client'];
    expect(copyEntry({ ...valid, departments: all })?.departments).toEqual(all);
  });
});

const record = (id: string, type: RecordType, parentId: string | null, props: Props, trashedAt: string | null = null): SbdRecord => ({
  id,
  type,
  parentId,
  sortKey: 'a',
  props,
  trashedAt,
  trashedBy: trashedAt ? 'local' : null,
  createdAt: AT,
  updatedAt: AT,
});

/** Harbor Lights' people: Mara in wardrobe, Teo in camera, Rosa in wardrobe but in the Trash, Ida in no department. */
const records: Record<string, SbdRecord> = Object.fromEntries(
  [
    record(PROJECT, 'project', null, { title: 'Harbor Lights' }),
    record(MARA, 'person', PROJECT, { name: 'Mara Vale', role: 'wardrobe', departments: ['wardrobe'] }),
    record('teo', 'person', PROJECT, { name: 'Teo Lind', role: 'dp', departments: ['camera', 'grip-electric'] }),
    record('rosa', 'person', PROJECT, { name: 'Rosa Paz', departments: ['wardrobe'] }, AT),
    record('ida', 'person', PROJECT, { name: 'Ida Moss', role: 'producer' }),
    record('ana', 'person', PROJECT, { name: 'Ana Ruiz', departments: ['hmu', 'wardrobe'] }),
  ].map((r) => [r.id, r]),
);

describe('the people “Who are you?” lists', () => {
  it('are the live people in one of the copy’s departments, by name, each with the first of those they’re in', () => {
    const people = copyPeople(records, PROJECT, ['wardrobe']);
    expect(people.map((p) => [p.fields.name, p.department])).toEqual([
      ['Ana Ruiz', 'wardrobe'],
      ['Mara Vale', 'wardrobe'],
    ]);
    // A copy for two departments: the first of the copy's departments (in its order) a person is in.
    expect(copyPeople(records, PROJECT, ['hmu', 'wardrobe', 'camera']).map((p) => [p.fields.name, p.department])).toEqual([
      ['Ana Ruiz', 'hmu'],
      ['Mara Vale', 'wardrobe'],
      ['Teo Lind', 'camera'],
    ]);
  });

  it('leave out a person in the Trash and a person in no department', () => {
    const names = copyPeople(records, PROJECT, ['wardrobe', 'production']).map((p) => p.fields.name);
    expect(names).not.toContain('Rosa Paz');
    expect(names).not.toContain('Ida Moss');
  });

  it('ask “Who are you?” only with no one named here: This is me naming a live person in the file is shown instead (round 2, H1)', () => {
    // Named, and live in the file: that person (the sheet then offers Change who I am…).
    expect(copySelf(records, PROJECT, MARA)?.fields.name).toBe('Mara Vale');
    // No one, someone in the Trash, or an id this file doesn't hold: no one (the sheet asks "Who are you?").
    expect(copySelf(records, PROJECT, null)).toBeNull();
    expect(copySelf(records, PROJECT, 'rosa')).toBeNull();
    expect(copySelf(records, PROJECT, 'someone-elsewhere')).toBeNull();
  });

  it('name whoever made the copy only when they’re a live, named person in it', () => {
    expect(copyMaker(records, PROJECT, { made_by: MARA })).toBe('Mara Vale');
    expect(copyMaker(records, PROJECT, { made_by: null })).toBeNull();
    expect(copyMaker(records, PROJECT, { made_by: 'rosa' })).toBeNull();
    expect(copyMaker(records, PROJECT, { made_by: STEP })).toBeNull();
  });
});
