import { describe, expect, it } from 'vitest';
import { projectSelfStore, setProjectSelf } from '../../app/settings/projectRole';
import type { Department } from '../../core/model/department';
import type { SbdRecord } from '../../core/model/record';
import { COPIES_SEEN_KEY, copySeen, MAX_COPIES_SEEN, rememberCopySeen } from '../../core/storage/settings';
import { copyStateOf, fileKeyOf, firstOpen, pickCopyPerson, pickPlan } from './copyOpen';

// D.2: what an opened file is, the sheet once per copy on this computer, and picking yourself in "Who are you?".

const PROJECT = '2f1c6a1e-8b7d-4c3a-9e21-5d4b3a2c1f00';
const OTHER_PROJECT = '9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a';
const COPY = '7a9e3b52-1c4d-4e8f-a6b0-9d2c5e7f1a34';
const FILE = '3e4f5a6b-7c8d-4e9f-a0b1-c2d3e4f5a6b7';
const FILE_KEY = `file:${FILE}`;
const entry = { format: 1, kind: 'partial', departments: ['wardrobe'], made_by: null, made_at: '2026-12-08T10:00:00.000Z', copy_id: COPY, project_id: PROJECT, made_from_step: null };

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    values,
  };
}

describe('what an opened file is', () => {
  it('is a department’s copy by its entry, kept by its copy id', () => {
    const read = copyStateOf(JSON.stringify(entry), FILE_KEY);
    expect(read.state).toMatchObject({ kind: 'copy', entry: { departments: ['wardrobe'], copy_id: COPY } });
    expect(read.seenKey).toBe(COPY);
  });

  it('is an ordinary project with no entry, and with a complete copy’s (D.2 shows those nothing new)', () => {
    expect(copyStateOf(undefined, FILE_KEY)).toEqual({ state: { kind: 'none' }, seenKey: null });
    expect(copyStateOf(null, FILE_KEY)).toEqual({ state: { kind: 'none' }, seenKey: null });
    expect(copyStateOf(JSON.stringify({ ...entry, kind: 'complete' }), FILE_KEY)).toEqual({ state: { kind: 'none' }, seenKey: null });
  });

  it('is a copy this version can’t describe when its entry can’t be read, kept by the file’s id', () => {
    for (const raw of ['{', JSON.stringify({ ...entry, format: 2 }), JSON.stringify({ ...entry, departments: ['costume'] })]) {
      expect(copyStateOf(raw, FILE_KEY), raw).toEqual({ state: { kind: 'unreadable' }, seenKey: FILE_KEY });
    }
  });

  it('keys a file by its id when it’s a plain one, else by its id’s SHA-256, so an odd or long one still fits (round 2, L4)', async () => {
    expect(await fileKeyOf(FILE)).toBe(FILE_KEY);
    expect(await fileKeyOf(null)).toBeNull();
    expect(await fileKeyOf('')).toBeNull();
    for (const odd of ['x'.repeat(5000), 'a file id with spaces', 'id‮eliF']) {
      const key = await fileKeyOf(odd);
      expect(key, odd.slice(0, 20)).toMatch(/^file:sha256:[0-9a-f]{64}$/);
      expect(key).toBe(await fileKeyOf(odd));
    }
    expect(await fileKeyOf('one id')).not.toBe(await fileKeyOf('another id'));
  });
});

describe('the sheet, once per copy on this computer', () => {
  it('shows the first time a copy opens, and never again for that copy', () => {
    const storage = memoryStorage();
    const read = copyStateOf(JSON.stringify(entry), FILE_KEY);
    expect(firstOpen(read, storage)).toBe(true);
    expect(firstOpen(read, storage)).toBe(false);
    expect(copySeen(COPY, storage)).toBe(true);
    expect(JSON.parse(storage.values.get(COPIES_SEEN_KEY) ?? '[]')).toEqual([COPY]);
    // Another copy (a new copy id, as every export makes) shows again.
    const other = copyStateOf(JSON.stringify({ ...entry, copy_id: '1b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d5e' }), FILE_KEY);
    expect(firstOpen(other, storage)).toBe(true);
  });

  it('never shows on the computer that made the copy, which remembered it as it wrote it (round 2, H1)', () => {
    const storage = memoryStorage();
    rememberCopySeen(COPY, storage);
    expect(firstOpen(copyStateOf(JSON.stringify(entry), FILE_KEY), storage)).toBe(false);
  });

  it('shows the unreadable line once per file, and never for an ordinary project', () => {
    const storage = memoryStorage();
    const unreadable = copyStateOf('{', FILE_KEY);
    expect(firstOpen(unreadable, storage)).toBe(true);
    expect(firstOpen(unreadable, storage)).toBe(false);
    expect(firstOpen(copyStateOf(undefined, FILE_KEY), storage)).toBe(false);
    expect(storage.values.get(COPIES_SEEN_KEY)).toBe(JSON.stringify([FILE_KEY]));
  });

  it('shows the unreadable line once for a file whose id is odd or long (round 2, L4)', async () => {
    const storage = memoryStorage();
    const unreadable = copyStateOf('{', await fileKeyOf('x'.repeat(5000)));
    expect(firstOpen(unreadable, storage)).toBe(true);
    expect(firstOpen(copyStateOf('{', await fileKeyOf('x'.repeat(5000))), storage)).toBe(false);
  });

  it('with no key to keep it by, says it every time rather than never (round 2, L8)', () => {
    const storage = memoryStorage();
    const keyless = copyStateOf('{', null);
    expect(keyless.seenKey).toBeNull();
    expect(firstOpen(keyless, storage)).toBe(true);
    expect(firstOpen(keyless, storage)).toBe(true);
    expect(storage.values.get(COPIES_SEEN_KEY)).toBeUndefined();
  });

  it('keeps at most so many copies, the oldest going first, and reads junk as none seen', () => {
    const storage = memoryStorage();
    for (let i = 0; i <= MAX_COPIES_SEEN; i += 1) rememberCopySeen(`copy-${String(i)}`, storage);
    expect(copySeen('copy-0', storage)).toBe(false);
    expect(copySeen(`copy-${String(MAX_COPIES_SEEN)}`, storage)).toBe(true);
    storage.setItem(COPIES_SEEN_KEY, '{"not":"a list"}');
    expect(copySeen(COPY, storage)).toBe(false);
    storage.setItem(COPIES_SEEN_KEY, 'not json');
    expect(copySeen(COPY, storage)).toBe(false);
  });
});

describe('picking yourself in “Who are you?”', () => {
  const mara = { record: { id: 'mara' } as SbdRecord, department: 'wardrobe' as const };

  it('sets This is me for this project only, and opens that person’s department', async () => {
    setProjectSelf(OTHER_PROJECT, 'someone-there');
    const opened: Department[] = [];
    const steps: string[] = [];
    const done = await pickCopyPerson(PROJECT, mara, {
      close: () => steps.push('close'),
      open: (d) => {
        opened.push(d);
        steps.push('open');
      },
    });
    expect(done).toBe(true);
    expect(projectSelfStore.getState()[PROJECT]).toBe('mara');
    expect(projectSelfStore.getState()[OTHER_PROJECT]).toBe('someone-there');
    expect(opened).toEqual(['wardrobe']);
    expect(steps).toEqual(['close', 'open']);
    setProjectSelf(PROJECT, null);
    setProjectSelf(OTHER_PROJECT, null);
  });

  it('with someone already named, changes only when the change is confirmed (round 2, H1)', async () => {
    setProjectSelf(PROJECT, 'teo');
    const opened: Department[] = [];
    const declined = await pickCopyPerson(PROJECT, mara, { confirm: () => Promise.resolve(false), open: (d) => opened.push(d) });
    expect(declined).toBe(false);
    expect(projectSelfStore.getState()[PROJECT]).toBe('teo');
    expect(opened).toEqual([]);

    const confirmed = await pickCopyPerson(PROJECT, mara, { confirm: () => Promise.resolve(true), open: (d) => opened.push(d) });
    expect(confirmed).toBe(true);
    expect(projectSelfStore.getState()[PROJECT]).toBe('mara');
    expect(opened).toEqual(['wardrobe']);
    setProjectSelf(PROJECT, null);
  });

  it('does nothing when the project closed or switched while the question was up (round 3, L-e)', async () => {
    setProjectSelf(PROJECT, 'teo');
    const opened: Department[] = [];
    const closed: string[] = [];
    const done = await pickCopyPerson(PROJECT, mara, {
      confirm: () => Promise.resolve(true),
      stillOpen: () => false,
      close: () => closed.push('close'),
      open: (d) => opened.push(d),
    });
    expect(done).toBe(false);
    expect(projectSelfStore.getState()[PROJECT]).toBe('teo');
    expect(opened).toEqual([]);
    expect(closed).toEqual([]);
    setProjectSelf(PROJECT, null);
  });
});

describe('how a pick goes (round 3, M1 and L-c)', () => {
  it('sets with no question when no one is named', () => {
    expect(pickPlan(null, null, 'mara')).toEqual({ kind: 'set' });
  });

  it('asks, naming them, when someone in the copy is named', () => {
    expect(pickPlan('teo', 'Teo Lind', 'mara')).toEqual({ kind: 'ask', current: 'Teo Lind' });
  });

  it('asks as “someone else” when the one named isn’t in the copy (added after it was made, or trashed before)', () => {
    expect(pickPlan('ida-added-later', null, 'mara')).toEqual({ kind: 'ask', current: null });
  });

  it('asks nothing when the person picked is already you: the sheet closes and their department opens', () => {
    expect(pickPlan('mara', 'Mara Vale', 'mara')).toEqual({ kind: 'same' });
  });
});
