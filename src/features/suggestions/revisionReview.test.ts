import { afterEach, describe, expect, it } from 'vitest';
import { setLocale } from '../../core/i18n';
import type { Props, SbdRecord } from '../../core/model/record';
import { keptSuggestion } from '../../core/model/suggestion';
import { fieldLabel, fieldValue, headline, plain } from './review';

// The review screen's words for a revised script's suggestions (7.11): a new character or place by its name, a scene's
// characters by their names (a new one "to add" until it's applied), a new scene's number. Made-up names only.

const at = '2026-12-07T10:00:00.000Z';
const record = (id: string, type: SbdRecord['type'], props: Props): SbdRecord => ({ id, type, parentId: 'p', sortKey: 'V', props, trashedAt: null, trashedBy: null, createdAt: at, updatedAt: at });
const create = (id: string, type: 'character' | 'location', name: string, extra: Props = {}): SbdRecord =>
  record(id, 'suggestion', { kind: 'create', status: 'pending', source: 'app', scope: 'script_revision', change_file_id: 'g1', target_type: type, data: { type, parent_id: 'p', after_id: null, props: { name } }, ...extra });

afterEach(() => {
  setLocale('en');
});

describe('a revised script’s suggestions in words', () => {
  it('names a new character or place by its name, in English and Spanish', () => {
    const teo = create('s1', 'character', 'TEO');
    const diner = create('s2', 'location', 'Harbor Diner');
    expect(plain(headline({}, keptSuggestion(teo)))).toBe('Add the character TEO');
    expect(plain(headline({}, keptSuggestion(diner)))).toBe('Add the location Harbor Diner');
    setLocale('es');
    expect(plain(headline({}, keptSuggestion(teo)))).toBe('Agregar el personaje TEO');
    expect(plain(headline({}, keptSuggestion(diner)))).toBe('Agregar la locación Harbor Diner');
  });

  it('shows a scene’s characters and place by name, a new one “to add” until it is applied, and its number', () => {
    const mara = record('mara', 'character', { name: 'MARA' });
    const teo = create('s1', 'character', 'TEO');
    const records = { mara, s1: teo };
    expect(fieldValue(records, 'character_ids', ['mara', 's1'])).toBe('MARA, TEO (to add)');
    expect(fieldValue(records, 'location_id', 's1')).toBe('TEO (to add)');
    const made = record('c-teo', 'character', { name: 'TEO' });
    const applied = { ...records, 'c-teo': made, s1: { ...teo, props: { ...teo.props, status: 'approved', created_id: 'c-teo' } } };
    expect(fieldValue(applied, 'character_ids', ['mara', 's1'])).toBe('MARA, TEO');
    expect(fieldValue({}, 'number', '12')).toEqual({ mono: '12' });
    expect([fieldLabel('scene', 'character_ids'), fieldLabel('scene', 'number'), fieldLabel('location', 'name')]).toEqual(['Characters', 'Number', 'Name']);
    setLocale('es');
    expect(fieldValue(records, 'character_ids', ['mara', 's1'])).toBe('MARA, TEO (por agregar)');
  });
});
