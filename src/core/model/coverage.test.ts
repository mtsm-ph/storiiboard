import { afterEach, describe, expect, it } from 'vitest';
import { setLocale } from '../i18n';
import { COVERAGE_KINDS, coverageFor, MAX_SINGLES, matchScriptScene, scriptScenesOf, type KeptScriptText } from './coverage';
import { COVERAGE_TEMPLATES, coverageAction } from './coverageTemplates';
import type { Props, SbdRecord } from './record';

// Suggest coverage's rule (7.8, Phase 7 decision 11): a master, a medium, a single per speaking character (at most four)
// and one insert, speakers from the kept script's cues, else the scene's characters in their stored order. Made-up
// project and people only: "Harbor Lights", Mara, Theo and their friends.

const record = (id: string, type: SbdRecord['type'], parentId: string | null, props: Props, trashed = false): SbdRecord => ({
  id,
  type,
  parentId,
  sortKey: id,
  props,
  trashedAt: trashed ? '2026-11-20T09:00:00.000Z' : null,
  trashedBy: trashed ? 'local' : null,
  createdAt: '2026-11-20T09:00:00.000Z',
  updatedAt: '2026-11-20T09:00:00.000Z',
});
const recordsOf = (...list: SbdRecord[]): Record<string, SbdRecord> => Object.fromEntries(list.map((r) => [r.id, r]));

const NAMES = ['MARA', 'THEO', 'IRIS', 'JONAH', 'PEARL', 'SILAS'] as const;
const characters = NAMES.map((name) => record(name.toLowerCase(), 'character', 'p', { name }));

/** Harbor Lights with scene 4, INT. HARBOR OFFICE - NIGHT, holding `ids` as its characters. */
const harbor = (ids: string[], ...more: SbdRecord[]) =>
  recordsOf(
    record('p', 'project', null, { title: 'Harbor Lights' }),
    record('sc4', 'scene', 'p', { number: '4', name: 'HARBOR OFFICE', int_ext: 'INT', day_night: 'NIGHT', ...(ids.length > 0 ? { character_ids: ids } : {}) }),
    ...characters,
    ...more,
  );

const fountain = (body: string): KeptScriptText => ({ text: `Title: Harbor Lights\n\nINT. HARBOR OFFICE - NIGHT\n\nRain on the glass.\n\n${body}`, format: 'fountain' });

/** Cues in the order given, each a line of dialogue. */
const cues = (...names: string[]) => names.map((name) => `${name}\nA line.\n`).join('\n');

const sizes = (records: Record<string, SbdRecord>, script: KeptScriptText | null) => coverageFor(records, 'sc4', script)?.frames.map((f) => f.size);

afterEach(() => {
  setLocale('en');
});

describe('the coverage rule', () => {
  it('a scene with no characters still gets a master, a medium and an insert', () => {
    const coverage = coverageFor(harbor([]), 'sc4', null);
    expect(coverage?.frames).toEqual([
      { kind: 'master', size: 'WS', characterIds: [] },
      { kind: 'medium', size: 'MS', characterIds: [] },
      { kind: 'insert', size: 'INSERT', characterIds: [] },
    ]);
    expect(coverage?.speakers).toBe('stored');
  });

  it('one speaker in the kept script: the master has everyone, the medium and the one single only the speaker', () => {
    const coverage = coverageFor(harbor(['mara', 'theo']), 'sc4', fountain(cues('THEO')));
    expect(coverage?.speakers).toBe('script');
    expect(coverage?.frames).toEqual([
      { kind: 'master', size: 'WS', characterIds: ['mara', 'theo'] },
      { kind: 'medium', size: 'MS', characterIds: ['theo'] },
      { kind: 'single', size: 'MCU', characterIds: ['theo'] },
      { kind: 'insert', size: 'INSERT', characterIds: [] },
    ]);
  });

  it('six speakers: four singles, in the order they first speak', () => {
    const all = NAMES.map((name) => name.toLowerCase());
    const records = harbor(all);
    const coverage = coverageFor(records, 'sc4', fountain(cues('SILAS', 'PEARL', 'SILAS', 'MARA', 'JONAH', 'THEO', 'IRIS')));
    const singles = coverage?.frames.filter((f) => f.kind === 'single').map((f) => f.characterIds);
    expect(MAX_SINGLES).toBe(4);
    expect(singles).toEqual([['silas'], ['pearl'], ['mara'], ['jonah']]);
    expect(coverage?.frames.find((f) => f.kind === 'medium')?.characterIds).toEqual(['silas', 'pearl', 'mara', 'jonah', 'theo', 'iris']);
    expect(coverage?.frames.find((f) => f.kind === 'master')?.characterIds).toEqual(all);
    expect(sizes(records, fountain(cues('SILAS')))).toEqual(['WS', 'MS', 'MCU', 'INSERT']);
  });

  it('no kept script: the scene’s characters in their stored order count as speaking', () => {
    const coverage = coverageFor(harbor(['theo', 'mara']), 'sc4', null);
    expect(coverage?.speakers).toBe('stored');
    expect(coverage?.frames.map((f) => [f.kind, f.characterIds])).toEqual([
      ['master', ['theo', 'mara']],
      ['medium', ['theo', 'mara']],
      ['single', ['theo']],
      ['single', ['mara']],
      ['insert', []],
    ]);
  });

  it('a kept script with no cue in the scene, or no scene that matches, reads as no script', () => {
    const records = harbor(['mara', 'theo']);
    expect(coverageFor(records, 'sc4', fountain('Nobody speaks.\n'))?.speakers).toBe('stored');
    const elsewhere: KeptScriptText = { text: `EXT. PIER - DAY\n\n${cues('THEO')}`, format: 'fountain' };
    expect(coverageFor(records, 'sc4', elsewhere)?.frames.filter((f) => f.kind === 'single').map((f) => f.characterIds)).toEqual([['mara'], ['theo']]);
  });

  it('a character in the Trash is left out, even when the script has them speak', () => {
    const records = harbor(['mara', 'theo', 'iris'], record('iris', 'character', 'p', { name: 'IRIS' }, true));
    const coverage = coverageFor(records, 'sc4', fountain(cues('IRIS', 'THEO')));
    expect(coverage?.frames.map((f) => [f.kind, f.characterIds])).toEqual([
      ['master', ['mara', 'theo']],
      ['medium', ['theo']],
      ['single', ['theo']],
      ['insert', []],
    ]);
    // With no script, the stored order without her.
    expect(coverageFor(records, 'sc4', null)?.frames.find((f) => f.kind === 'medium')?.characterIds).toEqual(['mara', 'theo']);
  });

  it('nothing for a scene in the Trash, or a record that isn’t a scene', () => {
    const records = harbor(['mara']);
    const scene = records.sc4;
    if (!scene) throw new Error('no scene');
    expect(coverageFor({ ...records, sc4: { ...scene, trashedAt: '2026-11-21T09:00:00.000Z' } }, 'sc4', null)).toBeNull();
    expect(coverageFor(records, 'mara', null)).toBeNull();
    expect(coverageFor(records, 'nope', null)).toBeNull();
  });

  it('matches the script’s scene by its printed number under the same heading, and reads Final Draft too', () => {
    const scene = record('sc4', 'scene', 'p', { number: '4', name: 'HARBOR OFFICE', int_ext: 'INT' });
    const twice = scriptScenesOf({ text: `INT. HARBOR OFFICE - NIGHT #3#\n\n${cues('MARA')}\nINT. HARBOR OFFICE - NIGHT #4#\n\n${cues('THEO')}`, format: 'fountain' });
    expect(matchScriptScene(scene, twice)?.characters).toEqual(['THEO']);
    const fdx = `<?xml version="1.0" encoding="UTF-8"?>
<FinalDraft DocumentType="Script" Version="5"><Content>
<Paragraph Number="4" Type="Scene Heading"><Text>INT. HARBOR OFFICE - NIGHT</Text></Paragraph>
<Paragraph Type="Character"><Text>THEO</Text></Paragraph>
<Paragraph Type="Dialogue"><Text>You came back.</Text></Paragraph>
</Content></FinalDraft>`;
    expect(coverageFor(harbor(['mara', 'theo']), 'sc4', { text: fdx, format: 'fdx' })?.frames.filter((f) => f.kind === 'single').map((f) => f.characterIds)).toEqual([['theo']]);
  });
});

describe('the coverage templates', () => {
  it('one per kind', () => {
    expect(Object.keys(COVERAGE_TEMPLATES).sort()).toEqual([...COVERAGE_KINDS].sort());
  });

  it('in English', () => {
    expect(coverageAction({ kind: 'master' }, ['MARA', 'THEO'])).toBe('Master: MARA and THEO.');
    expect(coverageAction({ kind: 'master' }, [])).toBe('Master.');
    expect(coverageAction({ kind: 'medium' }, ['THEO'])).toBe('Medium: THEO.');
    expect(coverageAction({ kind: 'medium' }, [])).toBe('Medium.');
    expect(coverageAction({ kind: 'single' }, ['MARA'])).toBe('Single on MARA.');
    expect(coverageAction({ kind: 'insert' }, [])).toBe('Insert.');
    expect(coverageAction({ kind: 'single' }, [''])).toBe('Single on a character.');
  });

  it('in Spanish', () => {
    setLocale('es');
    expect(coverageAction({ kind: 'master' }, ['MARA', 'THEO'])).toBe('Plano general: MARA y THEO.');
    expect(coverageAction({ kind: 'master' }, [])).toBe('Plano general.');
    expect(coverageAction({ kind: 'medium' }, ['THEO'])).toBe('Plano medio: THEO.');
    expect(coverageAction({ kind: 'single' }, ['MARA'])).toBe('Plano individual de MARA.');
    expect(coverageAction({ kind: 'insert' }, [])).toBe('Inserto.');
  });
});
