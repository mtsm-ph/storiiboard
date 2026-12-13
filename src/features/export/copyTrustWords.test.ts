import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setLocale } from '../../core/i18n';
import { COPIES_META_KEY, MAX_COPIES_LENGTH } from '../../core/model/copyKeys';
import { setCopyTrust } from '../../core/ops/ops';
import { nodeDriver } from '../../core/storage/nodeDriver';
import { createProject, type Project } from '../../core/storage/project';
import { makeTestFolder, type TestFolder } from '../../core/storage/testFolder';
import { trustRefusedWords } from './copyRevoke';

// Why Trust this copy… wrote nothing (D.5b review, 3): read from the list again, a copy still listed, made and not
// revoked was held back by the room kept for revokes (the list is full); anything else changed meanwhile. Made-up names.

const KEY = Buffer.from(Array.from({ length: 32 }, (_, i) => i)).toString('base64url');
const WARDROBE = '6f1c0d2e-8a4b-4c3d-9e2f-1a0b9c8d7e6f';
const row = { copyId: WARDROBE, departments: ['wardrobe'] as const };
const entry = { copy_id: WARDROBE, departments: ['wardrobe'], made_at: '2026-12-09T08:00:00.000Z', made_by: null, key: KEY, revoked_at: null, made: true };

let folder: TestFolder;
let project: Project;
beforeEach(async () => {
  setLocale('en');
  folder = makeTestFolder();
  project = await createProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
});
afterEach(async () => {
  setLocale('en');
  await project.close();
  folder.remove();
});

async function setRow(value: object): Promise<void> {
  await project.file.tx([
    {
      sql: `INSERT INTO meta (id, key, value, created_at, updated_at) VALUES ('m-copies', ?, ?, 't', 't') ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      params: [COPIES_META_KEY, JSON.stringify(value)],
    },
  ]);
}

describe('Trust refused, in words', () => {
  it('says the list is full when only the room for revokes held it back', async () => {
    // Filled to within a revoke's room: the trust field doesn't fit beside it.
    const bare = JSON.stringify({ format: 1, copies: [entry], filler: '' }).length;
    await setRow({ format: 1, copies: [entry], filler: 'x'.repeat(MAX_COPIES_LENGTH - bare - 40) });
    await expect(setCopyTrust(project.file, WARDROBE, true)).rejects.toThrow('NOT NULL constraint failed: meta.key');
    expect(await trustRefusedWords(project.file, { ...row, departments: [...row.departments] }, true)).toBe('This project’s list of its copies is full, so the Wardrobe copy wasn’t trusted.');
    setLocale('es');
    expect(await trustRefusedWords(project.file, { ...row, departments: [...row.departments] }, true)).toBe(
      'La lista de copias de este proyecto está llena, así que no se confió en la copia de Vestuario.',
    );
  });

  it('says the copy changed meanwhile when it is no longer listed as the window saw it', async () => {
    await setRow({ format: 1, copies: [{ ...entry, revoked_at: '2026-12-10T08:00:00.000Z' }] });
    await expect(setCopyTrust(project.file, WARDROBE, true)).rejects.toThrow('NOT NULL constraint failed: meta.key');
    expect(await trustRefusedWords(project.file, { ...row, departments: [...row.departments] }, true)).toBe('The Wardrobe copy changed meanwhile, so nothing was written.');
    await setRow({ format: 1, copies: [] });
    expect(await trustRefusedWords(project.file, { ...row, departments: [...row.departments] }, false)).toBe('The Wardrobe copy changed meanwhile, so nothing was written.');
  });
});
