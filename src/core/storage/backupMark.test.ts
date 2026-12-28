import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setLocale } from '../i18n';
import { apply } from '../ops/ops';
import { MARK_KEY } from './backupMark';
import type { ProjectFile, SqlDriver } from './driver';
import { createMemoryDriver } from './memoryDriver';
import { nodeDriver, setSyncForTests } from './nodeDriver';
import { copyBackup, copyBeside } from './openBackup';
import { createProject, openProject, type Project } from './project';
import { importProjectJson, projectJsonBytes, readProjectJson, type ProjectJson } from './projectJson';
import { makeTestFolder, type TestFolder } from './testFolder';
import { freshFileId } from './versions';

// What reaches the disk is this file's subject, so the Node driver syncs every commit here, as it does outside the
// unit suite (src/core/storage/testNoSync.ts turns it off for the rest).
beforeAll(() => {
  setSyncForTests(true);
});
afterAll(() => {
  setSyncForTests(false);
});

// The one complete backup's mark (docs/SBD_FORMAT.md, "Backups: the one complete copy", "Where the mark never is"):
// nothing writes it yet, and every place that could carry it into another file drops it first. Each test puts a mark
// where it shouldn't be and checks the file made from it holds none. Made-up names only: Harbor Lights.

const at = () => new Date('2026-12-18T09:05:00.000Z');
const MARK = JSON.stringify({ name: 'Harbor Lights 2026-12-18 09-05.sbd', file_id: 'f', app_version: '0.9.0', at: '2026-12-18T14:05:31Z' });

let folder: TestFolder;
let project: Project;

async function putMark(file: ProjectFile): Promise<void> {
  await file.tx([{ sql: "INSERT INTO meta (id, key, value, created_at, updated_at) VALUES ('m-mark', ?, ?, 't', 't')", params: [MARK_KEY, MARK] }]);
}

async function marksIn(file: ProjectFile): Promise<number> {
  const [row] = await file.query('SELECT count(*) AS n FROM meta WHERE key = ?', [MARK_KEY]);
  return Number(row?.n);
}

/** The marks in a closed file, read without opening it as a project (which drops one at open). */
async function marksAt(driver: SqlDriver, path: string): Promise<number> {
  const file = await driver.open(path);
  try {
    return await marksIn(file);
  } finally {
    await file.close();
  }
}

beforeEach(async () => {
  setLocale('en');
  folder = makeTestFolder();
  project = await createProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false, now: at });
  await apply(project.file, [{ kind: 'create', record: { id: 'sc1', type: 'scene', parentId: project.projectId, sortKey: 'a', props: { number: '1', name: 'DECK' } } }]);
});

afterEach(async () => {
  await project.close().catch(() => undefined);
  folder.remove();
});

describe('the complete copy’s mark', () => {
  it('has the key backup.rs names (MARK_KEY)', () => {
    const rust = readFileSync(new URL('../../../src-tauri/src/backup.rs', import.meta.url), 'utf8');
    expect(/pub const MARK_KEY: &str = "([^"]*)";/.exec(rust)?.[1]).toBe(MARK_KEY);
    expect(MARK_KEY).toBe('backup_checked');
  });

  it('a project that holds one has it removed at open, and nothing else in meta changes', async () => {
    await putMark(project.file);
    const metaOf = async (file: ProjectFile) => file.query('SELECT id, key, value, created_at, updated_at FROM meta WHERE key <> ? ORDER BY key', [MARK_KEY]);
    const before = await metaOf(project.file);
    await project.close();
    project = await openProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false, now: at });
    expect(await marksIn(project.file)).toBe(0);
    expect(await metaOf(project.file)).toEqual(before);
  });

  it('Open backup and Open a copy make a twin without it', async () => {
    await project.file.backup('scheduled', 'Harbor Lights 2026-12-18 09-05.sbd');
    const backup = folder.path('Backups', 'Harbor Lights 2026-12-18 09-05.sbd');
    // As the whole copy's writer will mark it.
    const marked = await nodeDriver.open(backup);
    await putMark(marked);
    await marked.close();
    expect(await marksAt(nodeDriver, backup)).toBe(1);
    expect(await marksAt(nodeDriver, await copyBackup(backup, nodeDriver, folder.dir))).toBe(0);
    await putMark(project.file);
    expect(await marksAt(nodeDriver, await copyBeside(project.file.path, 'copy', nodeDriver))).toBe(0);
  });

  it('Open version makes a twin without it', async () => {
    await putMark(project.file);
    const draft = folder.path('.Harbor Lights (v1) 0a1b2c3d.sbd');
    await project.file.saveCopy(draft);
    const twin = await nodeDriver.open(draft);
    try {
      expect(await marksIn(twin)).toBe(1);
      await freshFileId(twin, at());
      expect(await marksIn(twin)).toBe(0);
    } finally {
      await twin.close();
      await nodeDriver.dropCopy(draft);
    }
  });

  it('JSON export leaves it out of both exports', async () => {
    await putMark(project.file);
    for (const contents of ['project_data', 'full_archive'] as const) {
      const bytes = Buffer.from(await projectJsonBytes(project.file, at(), undefined, undefined, contents));
      expect(bytes.includes(Buffer.from(MARK_KEY, 'utf8')), contents).toBe(false);
      const meta = readProjectJson(bytes.toString('utf8')).tables.meta;
      const key = meta?.columns.indexOf('key') ?? -1;
      expect(meta?.rows.some((row) => row[key] === MARK_KEY), contents).toBe(false);
      expect(meta?.rows.some((row) => row[key] === 'schema_version'), contents).toBe(true);
    }
  });

  it('an import of a JSON that carries it never writes it, a Full archive’s or Project data’s', async () => {
    for (const contents of ['project_data', 'full_archive'] as const) {
      const json = readProjectJson(new TextDecoder().decode(await projectJsonBytes(project.file, at(), undefined, undefined, contents)));
      const meta = json.tables.meta;
      if (!meta) throw new Error('no meta');
      const cells: Record<string, string> = { id: 'm-mark', key: MARK_KEY, value: MARK, created_at: 't', updated_at: 't' };
      const row = meta.columns.map((column) => cells[column] ?? null);
      const carrying: ProjectJson = { ...json, tables: { ...json.tables, meta: { ...meta, rows: [...meta.rows, row] } } };
      const target = folder.path(`Imported ${contents}.sbd`);
      await importProjectJson(nodeDriver, target, carrying, at());
      expect(await marksAt(nodeDriver, target), contents).toBe(0);
    }
  });
});

describe('a backup made by the test drivers carries none, as backup.rs’s give_own_file_id', () => {
  it('the node driver: an ordinary and a migration backup', async () => {
    await putMark(project.file);
    await project.file.backup('scheduled', 'Harbor Lights 2026-12-18 09-05.sbd');
    await project.file.backup('migration', 'Harbor Lights.sbd.bak-v1-2026-12-18 09-06');
    expect(await marksAt(nodeDriver, folder.path('Backups', 'Harbor Lights 2026-12-18 09-05.sbd'))).toBe(0);
    // Its name doesn't end in .sbd, so it's read through SQLite itself.
    const migration = new DatabaseSync(folder.path('Harbor Lights.sbd.bak-v1-2026-12-18 09-06'), { readOnly: true });
    try {
      expect(migration.prepare('SELECT count(*) AS n FROM meta WHERE key = ?').get(MARK_KEY)).toEqual({ n: 0 });
    } finally {
      migration.close();
    }
    // The project's own row is the page's to drop at open, never a backup's to touch.
    expect(await marksIn(project.file)).toBe(1);
  });

  it('the memory driver: an ordinary backup', async () => {
    const driver = await createMemoryDriver({ wasm: createRequire(import.meta.url).resolve('sql.js/dist/sql-wasm.wasm') });
    const memory = await createProject('/memory/Harbor Lights.sbd', { driver, backups: false });
    try {
      await putMark(memory.file);
      await memory.file.backup('scheduled', 'Harbor Lights 2026-12-18 09-05.sbd');
      expect(await marksAt(driver, '/memory/Backups/Harbor Lights 2026-12-18 09-05.sbd')).toBe(0);
      expect(await marksIn(memory.file)).toBe(1);
    } finally {
      await memory.close();
    }
  });
});
