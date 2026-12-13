import { beforeEach, describe, expect, it } from 'vitest';
import { setLocale } from '../i18n';
import type { Props, SbdRecord } from '../model/record';
import { moveWords } from './sharingEdits';

// Move to's words (D.7 part 2b): a move changes what the moved files are and inherit, so the Assets tile says so before
// it is made: whose they will be, and who will get them when the move shares them more widely. Made-up project: Harbor
// Lights.

const record = (id: string, type: SbdRecord['type'], parentId: string | null, props: Props): SbdRecord => ({
  id,
  type,
  parentId,
  sortKey: id,
  props,
  trashedAt: null,
  trashedBy: null,
  createdAt: '2026-12-12T08:00:00.000Z',
  updatedAt: '2026-12-12T08:00:00.000Z',
});

const project = (): Record<string, SbdRecord> =>
  Object.fromEntries(
    [
      record('p', 'project', null, { name: 'Harbor Lights' }),
      record('W', 'folder', 'p', { name: null, department: 'wardrobe' }),
      record('C', 'folder', 'p', { name: null, department: 'camera' }),
      record('WF', 'folder', 'W', { name: 'Fittings' }),
      record('WE', 'folder', 'W', { name: 'Shared', sharing: 'everybody' }),
      record('WL', 'folder', 'W', { name: 'Leads', sharing: 'sensitive', sharing_departments: ['wardrobe'] }),
      record('WN', 'folder', 'W', { name: 'Empty' }),
      record('CF', 'folder', 'C', { name: 'Lenses' }),
      record('wlink', 'media', 'p', { kind: 'link', url: 'https://example.com/a', title: 'Swatches', folder_id: 'WF' }),
      record('wpdf', 'media', 'p', { kind: 'link', url: 'https://example.com/b', title: 'Sizes', folder_id: 'WF' }),
      record('lead', 'media', 'p', { kind: 'link', url: 'https://example.com/c', title: 'Lead', folder_id: 'WL', sharing: 'everybody' }),
    ].map((r) => [r.id, r]),
  );

beforeEach(() => {
  setLocale('en');
});

describe('Move to says what the move changes', () => {
  it('says whose a file will be, and who else will get it, moved into another department’s folder', () => {
    const records = project();
    const wlink = records.wlink;
    if (!wlink) throw new Error('No file.');
    expect(moveWords(records, 'p', wlink, 'CF')).toBe('This file will be Camera’s. This file will also go to the copies of Camera.');
  });

  it('says a file goes to every department’s copy, moved into a folder for everybody or out of a Sensitive one', () => {
    const records = project();
    const { wlink, lead } = records;
    if (!wlink || !lead) throw new Error('No file.');
    expect(moveWords(records, 'p', wlink, 'WE')).toBe('This file will go to every department’s copy.');
    expect(moveWords(records, 'p', lead, 'WF')).toBe('This file will go to every department’s copy.');
  });

  it('counts a folder’s files, and speaks of the folder when it holds none', () => {
    const records = project();
    const { WF, WN } = records;
    if (!WF || !WN) throw new Error('No folder.');
    expect(moveWords(records, 'p', WF, 'WE')).toBe('These 2 files will go to every department’s copy.');
    expect(moveWords(records, 'p', WN, 'WE')).toBe('This folder will go to every department’s copy.');
  });

  it('says nothing for a move within the department that shares no more widely, and in Spanish too', () => {
    const records = project();
    const { wlink, WF } = records;
    if (!wlink || !WF) throw new Error('No file.');
    expect(moveWords(records, 'p', wlink, 'WL')).toBeNull();
    expect(moveWords(records, 'p', wlink, 'WF')).toBeNull();
    setLocale('es');
    expect(moveWords(records, 'p', WF, 'WE')).toBe('Estos 2 archivos irán a la copia de cada departamento.');
    expect(moveWords(records, 'p', wlink, 'p')).toBe('Este archivo no estará en la carpeta de ningún departamento.');
  });
});

describe('Move to’s words, round 2 of the review (L5)', () => {
  it('says every department’s copy only when every file goes to every department, and counts no kept script', () => {
    const records = project();
    records.wpdf = { ...(records.wpdf as SbdRecord), props: { ...records.wpdf?.props, sharing: 'sensitive', sharing_departments: ['wardrobe'] } };
    records.script = record('script', 'media', 'p', { kind: 'script', file: 'a1'.repeat(32), source_name: 'Harbor Lights.fountain', folder_id: 'WF' });
    const { WF } = records;
    if (!WF) throw new Error('No folder.');
    const words = moveWords(records, 'p', WF, 'WE') ?? '';
    expect(words).toMatch(/^These 2 files will also go to the copies of /);
    expect(words).not.toContain('every department');
    expect(words).not.toContain('Wardrobe');
  });

  it('says when a folder a copy had only as a path will show its name there', () => {
    const records = project();
    records.open = record('open', 'media', 'p', { kind: 'link', url: 'https://example.com/d', title: 'Open', folder_id: 'WN', sharing: 'everybody' });
    const { WN } = records;
    if (!WN) throw new Error('No folder.');
    const words = moveWords(records, 'p', WN, 'WE') ?? '';
    expect(words).toMatch(/^The copies of .+ will also see this folder’s name\.$/);
    expect(words).not.toContain('Wardrobe');
  });
});
