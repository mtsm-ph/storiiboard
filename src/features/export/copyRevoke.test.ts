import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setLocale } from '../../core/i18n';
import { MAX_COPIES_LENGTH } from '../../core/model/copyKeys';
import { listedCopies, writeDepartmentCopy } from '../../core/storage/departmentCopy';
import { CHANGED_ON_DISK, type ProjectFile, type SqlValue } from '../../core/storage/driver';
import { nodeDriver } from '../../core/storage/nodeDriver';
import { createProject, type Project } from '../../core/storage/project';
import { makeTestFolder, type TestFolder } from '../../core/storage/testFolder';
import { revokeListed } from './copyRevoke';

// Revoke's words in the Department copy… window (D.6a review, L1): a revoke that didn't take says so in the window's own
// words, in the language in use, never an export's failure. Harbor Lights and its Wardrobe copy are made up.

const at = () => new Date('2026-12-09T10:00:00.000Z');

let folder: TestFolder;
let project: Project;
let copyId: string;

beforeEach(async () => {
  setLocale('en');
  folder = makeTestFolder();
  project = await createProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
  const written = await writeDepartmentCopy(nodeDriver, folder.path('Harbor Lights Wardrobe copy.sbd'), project.file, {
    choice: { departments: ['wardrobe'], leaveOutContacts: false, leaveOutText: false },
    madeBy: null,
    author: 'Robin Vale',
    now: at,
  });
  copyId = written.meta.copy_id;
});

afterEach(async () => {
  setLocale('en');
  await project.close().catch(() => undefined);
  folder.remove();
});

describe('revokeListed (D.6a)', () => {
  it('says the copy was revoked', async () => {
    expect(await revokeListed(project.file, { copyId, departments: ['wardrobe'] }, at())).toEqual({ ok: true, said: 'Revoked the Wardrobe copy.' });
  });

  it('says in its own words when the list no longer holds the copy, in English and Spanish', async () => {
    const gone = { copyId: 'not-listed', departments: ['wardrobe'] as const };
    expect(await revokeListed(project.file, { ...gone, departments: [...gone.departments] }, at())).toEqual({
      ok: false,
      failed: 'The Wardrobe copy couldn’t be revoked: this project’s list no longer holds it.',
    });
    setLocale('es');
    const said = await revokeListed(project.file, { ...gone, departments: [...gone.departments] }, at());
    expect(said.ok).toBe(false);
    expect(said.ok ? '' : said.failed).toMatch(/^No se pudo revocar la copia de /);
  });

  it('says a list it can’t read in its own words, in English and Spanish (L15)', async () => {
    const [row] = await project.file.query("SELECT value FROM meta WHERE key = 'copies'");
    const stored = JSON.parse(String(row?.value)) as { format: number; copies: object[] };
    await project.file.tx([{ sql: "UPDATE meta SET value = ? WHERE key = 'copies'", params: [JSON.stringify({ ...stored, format: 2 })] }]);
    expect(await revokeListed(project.file, { copyId, departments: ['wardrobe'] }, at())).toEqual({
      ok: false,
      failed: 'The Wardrobe copy couldn’t be revoked: this project’s list of its copies can’t be read.',
    });
    setLocale('es');
    expect(await revokeListed(project.file, { copyId, departments: ['wardrobe'] }, at())).toEqual({
      ok: false,
      failed: 'No se pudo revocar la copia de Vestuario: no se puede leer la lista de copias de este proyecto.',
    });
  });

  it('says a revoke that threw in the window’s own words, never the database’s, in English and Spanish (C4 review)', async () => {
    // History's clock can't be read: a file object whose reads all fail, so revokeCopy throws before it writes.
    const failing: ProjectFile = Object.create(project.file) as ProjectFile;
    Object.defineProperty(failing, 'query', { value: () => Promise.reject(new Error('SQLITE_IOERR: disk I/O error')) });
    expect(await revokeListed(failing, { copyId, departments: ['wardrobe'] }, at())).toEqual({
      ok: false,
      failed: 'This copy couldn’t be revoked. Check the list and try again.',
    });
    setLocale('es');
    expect(await revokeListed(failing, { copyId, departments: ['wardrobe'] }, at())).toEqual({
      ok: false,
      failed: 'No se pudo revocar esta copia. Revisa la lista y vuelve a intentarlo.',
    });
    const rows = await listedCopies(project.file);
    expect(rows === 'unreadable' ? null : rows.find((r) => r.copyId === copyId)?.revoked).toBe(false);
  });

  it('says a file a sync replaced in its own words (C4 review 2)', async () => {
    const replaced: ProjectFile = Object.create(project.file) as ProjectFile;
    Object.defineProperty(replaced, 'tx', { value: () => Promise.reject(new Error(CHANGED_ON_DISK)) });
    expect(await revokeListed(replaced, { copyId, departments: ['wardrobe'] }, at())).toEqual({ ok: false, failed: CHANGED_ON_DISK });
  });

  it('says a list it couldn’t read again in the window’s words, never the database’s (C4 review 2)', async () => {
    // The revoke writes nothing (the list no longer holds the copy); reading the list again to say why then fails.
    let listReads = 0;
    const failing: ProjectFile = Object.create(project.file) as ProjectFile;
    Object.defineProperty(failing, 'query', {
      value: (sql: string, params?: readonly SqlValue[]) => {
        if (sql.includes('AS kind') && ++listReads > 1) return Promise.reject(new Error('SQLITE_IOERR: disk I/O error'));
        return project.file.query(sql, params);
      },
    });
    const said = await revokeListed(failing, { copyId: 'not-listed', departments: ['wardrobe'] }, at());
    expect(listReads).toBe(2);
    expect(said).toEqual({ ok: false, failed: 'This copy couldn’t be revoked. Check the list and try again.' });
    expect(said.ok ? '' : said.failed).not.toMatch(/SQLITE/);
  });

  it('says a full list in its own words', async () => {
    const [row] = await project.file.query("SELECT value FROM meta WHERE key = 'copies'");
    const stored = JSON.parse(String(row?.value)) as { format: number; copies: object[] };
    const filler = { copy_id: 'filler-entry', pad: '' };
    const without = JSON.stringify({ ...stored, copies: [...stored.copies, filler] }).length;
    filler.pad = 'x'.repeat(MAX_COPIES_LENGTH - 10 - without);
    await project.file.tx([{ sql: "UPDATE meta SET value = ? WHERE key = 'copies'", params: [JSON.stringify({ ...stored, copies: [...stored.copies, filler] })] }]);
    expect(await revokeListed(project.file, { copyId, departments: ['wardrobe'] }, at())).toEqual({
      ok: false,
      failed: 'This project’s list of its copies is full, so the copy wasn’t revoked.',
    });
  });
});
