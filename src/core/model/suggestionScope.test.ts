import { afterEach, describe, expect, it } from 'vitest';
import { list, setLocale, t } from '../i18n';
import type { JsonValue, SbdRecord } from './record';
import { ASSISTANT_SCOPE, SCOPE_ROWS, scopeField, scopeType, scopeWords, type FieldContext } from './suggestionScope';

// The scope table (7.0, departments decision 5): one table of rows; the assistant's row is Phase 7's list, and its
// words are made from the table, so they name every allowed field and nothing else.

afterEach(() => {
  setLocale('en');
});

describe('the assistant’s row', () => {
  it('allows frames, scenes and notes; a day’s frames, order and gear list; a call sheet’s notes and calls', () => {
    const allowed = Object.fromEntries(Object.entries(ASSISTANT_SCOPE.types).map(([type, entry]) => [type, { kinds: [...entry.kinds], fields: Object.keys(entry.fields) }]));
    expect(allowed).toEqual({
      shot: {
        kinds: ['trash', 'update', 'create', 'reorder'],
        fields: ['title', 'size', 'lens_mm', 't_stop', 'support', 'height', 'move', 'status', 'action', 'dialogue', 'location_id', 'shoot_day_id', 'gear_ids'],
      },
      // 7.7: the five breakdown lists joined the scene's fields, and nothing else.
      scene: {
        kinds: ['trash', 'update', 'create'],
        fields: ['name', 'int_ext', 'day_night', 'location_id', 'page_eighths', 'breakdown_props', 'breakdown_wardrobe', 'breakdown_vehicles', 'breakdown_stunts', 'breakdown_vfx'],
      },
      note: { kinds: ['trash', 'update', 'create', 'reorder'], fields: ['text'] },
      shoot_day: { kinds: ['update'], fields: ['gear_ids', 'call_time', 'wrap_time'] },
      callsheet: { kinds: ['update'], fields: ['notes', 'safety_notes', 'department_calls', 'person_times'] },
    });
    expect(Object.keys(SCOPE_ROWS)).toEqual(['assistant']);
  });

  it('never names contact details, numbers, approvals, pictures, sketches, settings or the Trash', () => {
    const never = ['phone', 'email', 'address', 'contact_phone', 'contact_email', 'number', 'numbers_locked', 'department_approvals', 'department_status', 'media_id', 'crop', 'clip', 'custom', 'trashed_at', 'setup_id', 'lens_id'];
    for (const entry of Object.values(ASSISTANT_SCOPE.types)) for (const field of never) expect(scopeField(entry, field)).toBeNull();
    for (const type of ['project', 'person', 'media', 'stroke', 'location', 'gear_item', 'plan_item', 'settings_preset']) expect(scopeType(ASSISTANT_SCOPE, type)).toBeNull();
  });

  it('looks up no key of Object’s own', () => {
    expect(scopeType(ASSISTANT_SCOPE, '__proto__')).toBeNull();
    expect(scopeType(ASSISTANT_SCOPE, 'constructor')).toBeNull();
    const shot = scopeType(ASSISTANT_SCOPE, 'shot');
    expect(shot && scopeField(shot, '__proto__')).toBeNull();
    expect(shot && scopeField(shot, 'toString')).toBeNull();
  });
});

describe('each field’s shape and stored bound (7.6 round 5)', () => {
  const at = '2026-11-21T10:00:00.000Z';
  const rec = (id: string, type: SbdRecord['type'], props: SbdRecord['props'], parentId = 'p'): SbdRecord => ({ id, type, parentId, sortKey: 'a', props, trashedAt: null, trashedBy: null, createdAt: at, updatedAt: at });
  const lens = rec('lens', 'gear_item', { name: 'Zoom', kind: 'lens', focal_min_mm: 24, focal_max_mm: 70 });
  const frame = rec('frame', 'shot', { number: '1A', lens_id: 'lens', gear_ids: 'not a list', size: 'CU' }, 'scene');
  const sheet = rec('sheet', 'callsheet', { department_calls: 'late', person_times: { robin: 'early' } }, 'day');
  const records: Record<string, SbdRecord> = { lens, frame, sheet, robin: rec('robin', 'person', { name: 'Robin Vale' }), gear: rec('gear', 'gear_item', { name: 'Sticks' }) };
  const contexts: FieldContext[] = [
    { records: {}, record: null },
    { records, record: frame },
    { records, record: sheet, day: rec('day', 'shoot_day', { people_ids: ['robin'] }) },
  ];
  const samples: JsonValue[] = [
    null,
    '',
    'x',
    'x'.repeat(201),
    'x'.repeat(10_001),
    'CU',
    'INT',
    'DAY',
    '06:30',
    '25:00',
    85,
    0,
    -1,
    2001,
    4,
    1.5,
    true,
    [],
    ['gear'],
    ['gear', 'gear'],
    [1],
    Array.from({ length: 501 }, (_, i) => `g${String(i)}`),
    'x'.repeat(101),
    {},
    { sound: '06:30' },
    { sound: 'late' },
    { nobody: '06:30' },
    { robin: null },
    { robin: { call: '06:00' } },
    { robin: { lunch: '12:00' } },
    { robin: {} },
    { stranger: { call: '06:00' } },
  ];

  it('refuses by its shape only what its full check refuses, in any project', () => {
    for (const [type, entry] of Object.entries(ASSISTANT_SCOPE.types)) {
      for (const [name, field] of Object.entries(entry.fields)) {
        for (const value of samples) {
          if (field.shape(value) === null) continue;
          for (const context of contexts) expect(field.check(value, context), `${type}.${name} ${JSON.stringify(value).slice(0, 40)}`).not.toBeNull();
        }
      }
    }
  });

  it('gives every field a stored bound no larger than the change file’s strings', () => {
    for (const entry of Object.values(ASSISTANT_SCOPE.types)) {
      for (const field of Object.values(entry.fields)) {
        if (field.stored.kind === 'text') expect(field.stored.max).toBeLessThanOrEqual(10_000);
        // Round 6: a stored list keeps deleted ids for good, so it can hold more than a suggestion sends (500).
        if (field.stored.kind === 'ids') expect(field.stored.most).toBeLessThanOrEqual(2000);
        expect(field.stored.kind === 'by_key', field.label).toBe(field.byKey === true);
      }
    }
  });

  it('bounds a stored title and scene name at 1,000 and a stored list at 2,000, what is sent at 200 and 500 (round 6)', () => {
    const shot = ASSISTANT_SCOPE.types.shot;
    const scene = ASSISTANT_SCOPE.types.scene;
    const day = ASSISTANT_SCOPE.types.shoot_day;
    for (const field of [shot?.fields.title, scene?.fields.name]) {
      expect(field?.stored).toEqual({ kind: 'text', max: 1000 });
      expect(field?.shape('x'.repeat(200))).toBeNull();
      expect(field?.shape('x'.repeat(201))).toBe('too_long');
    }
    for (const field of [shot?.fields.gear_ids, day?.fields.gear_ids]) {
      expect(field?.stored).toEqual({ kind: 'ids', most: 2000 });
      expect(field?.shape(Array.from({ length: 500 }, (_, i) => `g${String(i)}`))).toBeNull();
      expect(field?.shape(Array.from({ length: 501 }, (_, i) => `g${String(i)}`))).toBe('too_many');
    }
  });
});

describe('a scene’s breakdown lists (7.7)', () => {
  const at = '2026-12-06T10:00:00.000Z';
  const scene = (props: SbdRecord['props']): SbdRecord => ({ id: 'sc', type: 'scene', parentId: 'p', sortKey: 'a', props, trashedAt: null, trashedBy: null, createdAt: at, updatedAt: at });
  const fields = ['breakdown_props', 'breakdown_wardrobe', 'breakdown_vehicles', 'breakdown_stunts', 'breakdown_vfx'];

  it('takes lines of at most 200 characters on one line, at most 200 of them; null or [] takes the list off', () => {
    const entry = ASSISTANT_SCOPE.types.scene;
    for (const name of fields) {
      const field = entry && scopeField(entry, name);
      if (!field) throw new Error(name);
      expect(field.stored).toEqual({ kind: 'lines', most: 200, max: 200 });
      expect(field.shape(['Ticket stub', 'Brass lantern'])).toBeNull();
      expect(field.shape(['x'.repeat(200)])).toBeNull();
      expect(field.shape(Array.from({ length: 200 }, (_, i) => `Line ${String(i)}`))).toBeNull();
      // A line repeated isn't refused: Apply adds it once.
      expect(field.shape(['Lantern', 'lantern'])).toBeNull();
      expect(field.shape(['x'.repeat(201)])).toBe('too_long');
      expect(field.shape(Array.from({ length: 201 }, (_, i) => `Line ${String(i)}`))).toBe('too_many');
      expect(field.shape(['Two\nlines'])).toBe('type');
      expect(field.shape(['Tab\there'])).toBe('type');
      expect(field.shape([`Half ${String.fromCharCode(0xd800)} pair`])).toBe('type');
      expect(field.shape([3])).toBe('type');
      expect(field.shape('Lantern')).toBe('type');
      expect(field.takesOff(null)).toBe(true);
      expect(field.takesOff([])).toBe(true);
      expect(field.takesOff(['Lantern'])).toBe(false);
      // A list stored as anything but a list (a newer version's) is never written over.
      expect(field.check(['Lantern'], { records: {}, record: scene({ [name]: { newer: true } }) })).toBe('unreadable');
      expect(field.check(['Lantern'], { records: {}, record: scene({ [name]: ['Rope'] }) })).toBeNull();
      expect(field.check(['Lantern'], { records: {}, record: scene({}) })).toBeNull();
    }
  });
});

describe('What the assistant can suggest, in words', () => {
  it('names every allowed field and nothing else, from the table', () => {
    const words = scopeWords(ASSISTANT_SCOPE);
    expect(words.title).toBe('What the assistant can suggest');
    expect(words.lines).toEqual([
      'Frames: move to the Trash, change, add and reorder. Fields: title, size, lens, T-stop, support, height, move, status, action, dialogue, location, shoot day and gear.',
      // 7.7: the scene's five breakdown lists joined the row.
      'Scenes: move to the Trash, change and add. Fields: name, INT/EXT, time of day, location, length, props, wardrobe, vehicles, stunts and VFX.',
      'Notes: move to the Trash, change, add and reorder. Fields: text.',
      'Shoot days: change. Fields: gear, call and wrap.',
      'Call sheets: change. Fields: general notes, safety notes, department calls and times.',
    ]);
    // Each line's fields are exactly its type's, by the table's own labels.
    Object.values(ASSISTANT_SCOPE.types).forEach((entry, i) => {
      const fields = list(Object.values(entry.fields).map((field) => t(field.label)));
      expect(words.lines[i]?.endsWith(`Fields: ${fields}.`)).toBe(true);
    });
    const all = words.lines.join(' ');
    for (const left of [t('history.field.phone'), t('history.field.email'), t('history.field.number'), t('history.field.custom'), t('history.field.mediaId')]) {
      expect(all.includes(` ${left},`) || all.includes(` ${left}.`)).toBe(false);
    }
  });

  it('says it in Spanish too', () => {
    setLocale('es');
    const words = scopeWords(ASSISTANT_SCOPE);
    expect(words.title).toBe('Lo que el asistente puede sugerir');
    expect(words.lines[3]).toBe('Días de rodaje: cambiar. Campos: equipamiento, llamado y fin de jornada.');
  });
});
