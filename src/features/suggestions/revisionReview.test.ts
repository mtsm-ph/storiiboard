import { afterEach, describe, expect, it } from 'vitest';
import { setLocale } from '../../core/i18n';
import type { Props, SbdRecord } from '../../core/model/record';
import { keptSuggestion, reviewSuggestion } from '../../core/model/suggestion';
import { createRows, fieldLabel, fieldValue, headline, plain, updateRows } from './review';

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

  it('never shows a rejected character or place “to add”: the rows read as Apply writes them', () => {
    const project = record('p', 'project', { title: 'Harbor Lights' });
    const scene = { ...record('sc1', 'scene', { number: '1', name: 'TICKET OFFICE', int_ext: 'INT', character_ids: ['mara'] }), parentId: 'p' };
    const mara = record('mara', 'character', { name: 'MARA' });
    const reject = (r: SbdRecord): SbdRecord => ({ ...r, props: { ...r.props, status: 'rejected', decided_at: at } });
    const teo = create('s1', 'character', 'TEO');
    const diner = create('s2', 'location', 'Harbor Diner');
    const change = record('u1', 'suggestion', {
      kind: 'update',
      status: 'pending',
      source: 'app',
      scope: 'script_revision',
      change_file_id: 'g1',
      target_id: 'sc1',
      target_type: 'scene',
      target_label: 'SC 01 TICKET OFFICE',
      target_updated_at: at,
      data: { props: { character_ids: ['mara', 's1'], location_id: 's2' }, before: { character_ids: ['mara'] } },
    });
    const made = record('c1', 'suggestion', {
      kind: 'create',
      status: 'pending',
      source: 'app',
      scope: 'script_revision',
      change_file_id: 'g1',
      target_type: 'scene',
      target_label: 'SC 04 HARBOR DINER',
      data: { type: 'scene', parent_id: 'p', after_id: 'sc1', props: { number: '4', name: 'HARBOR DINER', location_id: 's2', character_ids: ['mara', 's1'] } },
    });
    const base = { p: project, sc1: scene, mara, u1: change, c1: made };
    const rowsText = (records: Record<string, SbdRecord>): string => {
      const review = reviewSuggestion(records, 'p', 'u1');
      if (!review) throw new Error('no review');
      const update = updateRows(records, review).map((row) => `${row.label}: ${plain([row.now])} → ${plain([row.suggested])}`);
      const create = createRows(records, keptSuggestion(made)).map((row) => `${row.label}: ${plain([row.value])}`);
      return [...update, ...create].join('\n');
    };
    // Pending: each is "to add".
    const pending = rowsText({ ...base, s1: teo, s2: diner });
    expect(pending).toContain('TEO (to add)');
    expect(pending).toContain('Harbor Diner (to add)');
    // The character rejected: no "(to add)" and no name for it; the place still to add.
    const noTeo = rowsText({ ...base, s1: reject(teo), s2: diner });
    expect(noTeo).not.toContain('TEO');
    expect(noTeo).toContain('Harbor Diner (to add)');
    // The place rejected too: neither is named, and nothing is "to add".
    const neither = rowsText({ ...base, s1: reject(teo), s2: reject(diner) });
    expect(neither).not.toContain('(to add)');
    expect(neither).not.toContain('TEO');
    expect(neither).not.toContain('Harbor Diner');
    setLocale('es');
    expect(rowsText({ ...base, s1: reject(teo), s2: reject(diner) })).not.toContain('(por agregar)');
  });
});
