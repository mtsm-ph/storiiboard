import { existsSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { COPIES_META_KEY, COPY_KEY_META_KEY, isCopyKey, MAX_COPIES_LENGTH } from '../model/copyKeys';
import type { CopyChoice } from '../model/departmentCopy';
import { apply } from '../ops/ops';
import { COPIES_FULL, COPIES_UNREADABLE, writeDepartmentCopy } from './departmentCopy';
import { CHANGED_ON_DISK, type ProjectFile, type SqlDriver, type SqlValue } from './driver';
import { migrate } from './migrate';
import { fileIdOf } from './fileIdentity';
import { nodeDriver, nodeDriverFor, setSyncForTests } from './nodeDriver';
import { createProject, openProject, type Project } from './project';
import { importProjectJson, projectJsonBytes, readProjectJson, type ProjectJson } from './projectJson';
import { arriveFromSync, makeTestFolder, type TestFolder } from './testFolder';

// What reaches the disk is this file's subject, so the Node driver syncs every commit here, as it does outside the
// unit suite (src/core/storage/testNoSync.ts turns it off for the rest).
beforeAll(() => {
  setSyncForTests(true);
});
afterAll(() => {
  setSyncForTests(false);
});

// A copy's key and the project's copies (D.4a; docs/SBD_FORMAT.md, "A copy's key and the project's copies"): the key is
// made when a department's copy is written, kept in the copy (`copy_key`) and listed in the project (`copies`) before the
// copy's file is made, `made: false` until it is, never as an op. The list is appended to in one transaction, so copies
// made at once are all listed. Project data leaves both rows out and never brings them in; Full archive keeps them; a
// copy of a copy carries only its own key. Every search here is of raw bytes (UTF-8 and UTF-16LE, and again after VACUUM
// INTO) or of every row of a table, so a key anywhere is found.

const at = () => new Date('2026-12-08T10:00:00.000Z');
const WARDROBE: CopyChoice = { departments: ['wardrobe'], leaveOutContacts: false, leaveOutText: false };
const ART: CopyChoice = { departments: ['art', 'wardrobe'], leaveOutContacts: false, leaveOutText: false };

interface Listed {
  copy_id: string;
  departments: string[];
  made_at: string;
  made_by: string | null;
  key: string;
  revoked_at: string | null;
  made: boolean;
}

async function metaValue(file: ProjectFile, key: string): Promise<string | null> {
  const [row] = await file.query('SELECT value FROM meta WHERE key = ?', [key]);
  return row === undefined ? null : String(row.value);
}

async function metaKeys(file: ProjectFile): Promise<string[]> {
  return (await file.query('SELECT key FROM meta ORDER BY key')).map((r) => String(r.key));
}

async function listed(file: ProjectFile): Promise<Listed[]> {
  const value = await metaValue(file, COPIES_META_KEY);
  return value === null ? [] : (JSON.parse(value) as { copies: Listed[] }).copies;
}

/** Every value of every row of a table, as one text: a key anywhere in it is found. */
async function tableText(file: ProjectFile, table: string): Promise<string> {
  return JSON.stringify(await file.query(`SELECT * FROM ${table}`));
}

/** Whether some bytes hold a text, as UTF-8 or as UTF-16LE. */
const holds = (bytes: Uint8Array, text: string): boolean => {
  const buffer = Buffer.from(bytes);
  return buffer.includes(Buffer.from(text, 'utf8')) || buffer.includes(Buffer.from(text, 'utf16le'));
};

/** A .sbd's bytes as they are, and again after SQLite's VACUUM INTO (free pages dropped, every page rewritten). */
function fileBytes(path: string, folder: TestFolder): Buffer[] {
  const vacuumed = folder.path(`vacuumed ${String(Math.random()).slice(2)}.sbd`);
  const db = new DatabaseSync(path);
  try {
    db.exec(`VACUUM INTO '${vacuumed.replaceAll("'", "''")}'`);
  } finally {
    db.close();
  }
  return [readFileSync(path), readFileSync(vacuumed)];
}

const insertCopies = (value: SqlValue) => ({ sql: "INSERT INTO meta (id, key, value, created_at, updated_at) VALUES ('m-copies', ?, ?, 't', 't')", params: [COPIES_META_KEY, value] });

let folder: TestFolder;
let project: Project;

beforeEach(async () => {
  folder = makeTestFolder();
  project = await createProject(folder.path('Harbor Lights.sbd'), { driver: nodeDriver, backups: false });
  const create = (id: string, type: string, props: Record<string, unknown>, parentId = project.projectId) =>
    ({ kind: 'create', record: { id, type, parentId, sortKey: 'a', props } }) as Parameters<typeof apply>[1][number];
  await apply(
    project.file,
    [
      create('sc1', 'scene', { number: '1', heading: 'EXT. PIER – NIGHT', int_ext: 'EXT', day_night: 'NIGHT' }),
      create('s1', 'shot', { number: '1A', size: 'WS' }, 'sc1'),
      create('mara', 'person', { name: 'Mara Vale', departments: ['wardrobe'] }),
      create('coat', 'gear_item', { name: 'Rain coat', department: 'wardrobe', quantity: 2 }),
    ],
    { author: 'Kevin', now: at },
  );
});

afterEach(async () => {
  await project.close().catch(() => undefined);
  folder.remove();
});

/** The `copies` row with each entry's `file_id` null, as a Full archive carries it (D.6b's additions). */
function withNullFileIds(text: string | null): string | null {
  if (text === null) return null;
  const row = JSON.parse(text) as { copies: Record<string, unknown>[] };
  return JSON.stringify({ ...row, copies: row.copies.map((entry) => ({ ...entry, file_id: null })) });
}

async function openedCopy(path: string): Promise<Project> {
  return openProject(path, { driver: nodeDriver, backups: false, now: at });
}

describe('a copy’s key', () => {
  it('is 32 random bytes as base64url without padding, kept in the copy and listed in the project, made: true once written', async () => {
    const path = folder.path('Wardrobe copy.sbd');
    const { meta } = await writeDepartmentCopy(nodeDriver, path, project.file, { choice: WARDROBE, madeBy: 'mara', author: 'Kevin', now: at });
    const [entry, ...more] = await listed(project.file);
    expect(more).toEqual([]);
    // The entry names the project's own file (D.6b's additions).
    const own = await fileIdOf(project.file);
    expect(entry).toEqual({ copy_id: meta.copy_id, departments: ['wardrobe'], made_at: at().toISOString(), made_by: 'mara', key: entry?.key, revoked_at: null, made: true, leave_out_contacts: false, leave_out_text: false, file_id: own });
    const key = String(entry?.key);
    expect(key).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(isCopyKey(key)).toBe(true);
    // 32 bytes back from it, and the same text again from them: one spelling per key.
    const bytes = Buffer.from(key, 'base64url');
    expect(bytes.length).toBe(32);
    expect(bytes.toString('base64url')).toBe(key);
    // The row's own shape.
    expect(JSON.parse(String(await metaValue(project.file, COPIES_META_KEY)))).toEqual({ format: 1, copies: [entry] });
    // The resolved result never carries the key.
    expect(JSON.stringify(meta)).not.toContain(key);

    const copy = await openedCopy(path);
    try {
      expect(await metaValue(copy.file, COPY_KEY_META_KEY)).toBe(key);
      expect(await metaValue(copy.file, COPIES_META_KEY)).toBeNull();
    } finally {
      await copy.close();
    }
  });

  it('is a new key for every copy, each listed in the order made, and each copy holds only its own, before and after VACUUM INTO', async () => {
    const first = folder.path('Wardrobe copy.sbd');
    const second = folder.path('Art copy.sbd');
    const a = await writeDepartmentCopy(nodeDriver, first, project.file, { choice: WARDROBE, madeBy: null, author: 'Kevin', now: at });
    const b = await writeDepartmentCopy(nodeDriver, second, project.file, { choice: ART, madeBy: null, author: 'Kevin', now: at });
    const entries = await listed(project.file);
    expect(entries.map((e) => [e.copy_id, e.departments, e.made_by, e.made])).toEqual([
      [a.meta.copy_id, ['wardrobe'], null, true],
      [b.meta.copy_id, ['art', 'wardrobe'], null, true],
    ]);
    const [keyA = '', keyB = ''] = entries.map((e) => e.key);
    expect(keyA).not.toBe(keyB);
    for (const bytes of fileBytes(first, folder)) expect([holds(bytes, keyA), holds(bytes, keyB)]).toEqual([true, false]);
    for (const bytes of fileBytes(second, folder)) expect([holds(bytes, keyA), holds(bytes, keyB)]).toEqual([false, true]);
  });

  it('is listed without an op: no History step, nothing ⌘Z takes back, and no key in the project’s or the copy’s log', async () => {
    const groups = await tableText(project.file, 'op_groups');
    const ops = await tableText(project.file, 'ops');
    const path = folder.path('Wardrobe copy.sbd');
    await writeDepartmentCopy(nodeDriver, path, project.file, { choice: WARDROBE, madeBy: null, author: 'Kevin', now: at });
    const [entry] = await listed(project.file);
    const key = String(entry?.key);
    expect(await tableText(project.file, 'op_groups')).toBe(groups);
    expect(await tableText(project.file, 'ops')).toBe(ops);
    const copy = await openedCopy(path);
    try {
      for (const table of ['op_groups', 'ops', 'records', 'versions']) expect(await tableText(copy.file, table), table).not.toContain(key);
      for (const table of ['op_groups', 'ops', 'records', 'versions']) expect(await tableText(project.file, table), table).not.toContain(key);
    } finally {
      await copy.close();
    }
  });
});

describe('the list of copies, appended in one transaction', () => {
  it('lists both of two copies made at once, though each one’s reads are slowed so they overlap', async () => {
    // Every read of the project waits a moment, so the two runs' reads and writes interleave.
    const slow: ProjectFile = new Proxy(project.file, {
      get(target, name, receiver) {
        if (name !== 'query') return Reflect.get(target, name, receiver) as unknown;
        return async (sql: string, params?: readonly SqlValue[]) => {
          await new Promise((resolve) => setTimeout(resolve, 5));
          return target.query(sql, params);
        };
      },
    });
    const [a, b] = await Promise.all([
      writeDepartmentCopy(nodeDriver, folder.path('Wardrobe copy.sbd'), slow, { choice: WARDROBE, madeBy: null, author: 'Kevin', now: at }),
      writeDepartmentCopy(nodeDriver, folder.path('Art copy.sbd'), slow, { choice: ART, madeBy: null, author: 'Kevin', now: at }),
    ]);
    const entries = await listed(project.file);
    expect(entries.map((e) => e.copy_id).sort()).toEqual([a.meta.copy_id, b.meta.copy_id].sort());
    expect(entries.map((e) => e.made)).toEqual([true, true]);
  });
});

describe('the project lists a copy before the copy’s file is made (whole or none), made: false until it is', () => {
  /** A driver whose copy's write fails as a full disk would, once the schema is in and the rows go. */
  const failing = (driver: SqlDriver): SqlDriver => ({
    ...driver,
    createWhole: (path, fill) =>
      driver.createWhole(path, (file) =>
        fill({ ...file, tx: (statements, options) => (options?.imported ? Promise.reject(new Error('database or disk is full')) : file.tx(statements, options)) }),
      ),
  });

  it('keeps the entry, made: false, when the copy’s write fails after it, and leaves nothing at the copy’s path', async () => {
    const path = folder.path('Wardrobe copy.sbd');
    // While the copy's file is being made, the project already lists it.
    const seen: Listed[][] = [];
    const watching: SqlDriver = { ...nodeDriver, createWhole: async (target, fill) => (seen.push(await listed(project.file)), failing(nodeDriver).createWhole(target, fill)) };
    await expect(writeDepartmentCopy(watching, path, project.file, { choice: WARDROBE, madeBy: null, author: 'Kevin', now: at })).rejects.toThrow('database or disk is full');
    expect(existsSync(path)).toBe(false);
    const entries = await listed(project.file);
    expect(entries).toHaveLength(1);
    expect(seen).toEqual([entries]);
    expect(entries[0]?.made).toBe(false);
    expect(isCopyKey(entries[0]?.key)).toBe(true);
  });

  it('keeps made: false when the path is taken, and the file there is untouched', async () => {
    const path = folder.path('Wardrobe copy.sbd');
    await writeDepartmentCopy(nodeDriver, path, project.file, { choice: WARDROBE, madeBy: null, author: 'Kevin', now: at });
    const before = readFileSync(path);
    await expect(writeDepartmentCopy(nodeDriver, path, project.file, { choice: WARDROBE, madeBy: null, author: 'Kevin', now: at })).rejects.toThrow();
    expect(readFileSync(path).equals(before)).toBe(true);
    expect((await listed(project.file)).map((e) => e.made)).toEqual([true, false]);
  });

  it('keeps made: false when the run is cancelled once the copy is listed, and makes no file', async () => {
    const path = folder.path('Wardrobe copy.sbd');
    const controller = new AbortController();
    // The listing is the run's one write to the project: cancelled the moment it lands.
    const cancelling: ProjectFile = new Proxy(project.file, {
      get(target, name, receiver) {
        if (name !== 'tx') return Reflect.get(target, name, receiver) as unknown;
        return async (...args: Parameters<ProjectFile['tx']>) => {
          await target.tx(...args);
          controller.abort();
        };
      },
    });
    await expect(writeDepartmentCopy(nodeDriver, path, cancelling, { choice: WARDROBE, madeBy: null, author: 'Kevin', now: at, signal: controller.signal })).rejects.toThrow();
    expect(existsSync(path)).toBe(false);
    expect((await listed(project.file)).map((e) => e.made)).toEqual([false]);
  });

  it('lists nothing and makes no file when a sync has replaced the project before the listing is written', async () => {
    const path = folder.path('Wardrobe copy.sbd');
    const projectPath = folder.path('Harbor Lights.sbd');
    const laptop = nodeDriverFor({ id: 'laptop', name: 'Kevin’s MacBook Pro' });
    const incoming = await laptop.create(folder.path('incoming.sbd'));
    await migrate(incoming, { isNew: true });
    await incoming.close();
    // The newer version arrives just before the run's one write to the project.
    const replaced: ProjectFile = new Proxy(project.file, {
      get(target, name, receiver) {
        if (name !== 'tx') return Reflect.get(target, name, receiver) as unknown;
        return (...args: Parameters<ProjectFile['tx']>) => {
          if (existsSync(folder.path('incoming.sbd'))) arriveFromSync(folder.path('incoming.sbd'), projectPath);
          return target.tx(...args);
        };
      },
    });
    await expect(writeDepartmentCopy(nodeDriver, path, replaced, { choice: WARDROBE, madeBy: null, author: 'Kevin', now: at })).rejects.toThrow(CHANGED_ON_DISK);
    expect(existsSync(path)).toBe(false);
    await project.close().catch(() => undefined);
    const db = new DatabaseSync(projectPath, { readOnly: true });
    try {
      expect(db.prepare('SELECT count(*) AS n FROM meta WHERE key = ?').get(COPIES_META_KEY)).toEqual({ n: 0 });
    } finally {
      db.close();
    }
  });
});

describe('an existing `copies` row this version can’t read is never written over', () => {
  const rows = {
    notJson: '{"format":1,"copies":[',
    newerFormat: JSON.stringify({ format: 2, copies: [] }),
    formatAsText: JSON.stringify({ format: '1', copies: [] }),
    notAList: JSON.stringify({ format: 1, copies: 'none' }),
    notObjects: JSON.stringify({ format: 1, copies: ['x'] }),
    notAnObject: JSON.stringify([1]),
    tooLong: JSON.stringify({ format: 1, copies: [], pad: 'x'.repeat(MAX_COPIES_LENGTH) }),
  };

  for (const [name, value] of Object.entries(rows)) {
    it(`refuses the copy with its words, writes no file and keeps the row as it was: ${name}`, async () => {
      await project.file.tx([insertCopies(value)]);
      const path = folder.path('Wardrobe copy.sbd');
      await expect(writeDepartmentCopy(nodeDriver, path, project.file, { choice: WARDROBE, madeBy: null, author: 'Kevin', now: at })).rejects.toThrow(COPIES_UNREADABLE);
      expect(existsSync(path)).toBe(false);
      expect(await metaValue(project.file, COPIES_META_KEY)).toBe(value);
    });
  }

  it('refuses a value that isn’t text (a hand-made file whose meta isn’t STRICT) with its words, never bytes or a number read back', async () => {
    const projectPath = folder.path('Harbor Lights.sbd');
    await project.close();
    const db = new DatabaseSync(projectPath);
    try {
      db.exec(`ALTER TABLE meta RENAME TO meta_strict;
        CREATE TABLE meta (id TEXT PRIMARY KEY, key TEXT NOT NULL UNIQUE, value NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        INSERT INTO meta SELECT * FROM meta_strict;
        DROP TABLE meta_strict;`);
    } finally {
      db.close();
    }
    for (const value of [new Uint8Array([123, 34, 102, 111, 114, 109, 97, 116, 34, 58, 49, 125]), 42]) {
      const opened = await openProject(projectPath, { driver: nodeDriver, backups: false, now: at });
      const path = folder.path('Wardrobe copy.sbd');
      try {
        await opened.file.tx([{ sql: 'DELETE FROM meta WHERE key = ?', params: [COPIES_META_KEY] }, insertCopies(value)]);
        await expect(writeDepartmentCopy(nodeDriver, path, opened.file, { choice: WARDROBE, madeBy: null, author: 'Kevin', now: at })).rejects.toThrow(COPIES_UNREADABLE);
        expect(existsSync(path)).toBe(false);
        const [row] = await opened.file.query('SELECT typeof(value) AS kind FROM meta WHERE key = ?', [COPIES_META_KEY]);
        // A number is bound as SQLite's real or integer, by the driver: either way it isn't text.
        expect(typeof value === 'number' ? ['integer', 'real'] : ['blob']).toContain(row?.kind);
      } finally {
        await opened.close();
      }
    }
  });

  it('refuses the copy when its entry would take the row past its bound', async () => {
    const value = JSON.stringify({ format: 1, copies: [], pad: 'x'.repeat(MAX_COPIES_LENGTH - 60) });
    await project.file.tx([insertCopies(value)]);
    const path = folder.path('Wardrobe copy.sbd');
    await expect(writeDepartmentCopy(nodeDriver, path, project.file, { choice: WARDROBE, madeBy: null, author: 'Kevin', now: at })).rejects.toThrow(COPIES_FULL);
    expect(existsSync(path)).toBe(false);
    expect(await metaValue(project.file, COPIES_META_KEY)).toBe(value);
  });

  it('keeps what a later version wrote in a row it can read: its fields and its entries’ fields, a `__proto__` key as plain data', async () => {
    const later = '{"format":1,"note":"later","__proto__":{"polluted":true},"copies":[{"copy_id":"old","key":"kept as it is","extra":{"deep":true}}]}';
    await project.file.tx([insertCopies(later)]);
    const { meta } = await writeDepartmentCopy(nodeDriver, folder.path('Wardrobe copy.sbd'), project.file, { choice: WARDROBE, madeBy: null, author: 'Kevin', now: at });
    const row = JSON.parse(String(await metaValue(project.file, COPIES_META_KEY))) as Record<string, unknown> & { copies: Record<string, unknown>[] };
    expect(row.note).toBe('later');
    expect(Object.hasOwn(row, '__proto__')).toBe(true);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    // Listing a copy stamps an entry from before D.6b's additions with the project's own file id; nothing else changes.
    expect(row.copies[0]).toEqual({ copy_id: 'old', key: 'kept as it is', extra: { deep: true }, file_id: await fileIdOf(project.file) });
    expect(row.copies[1]).toMatchObject({ copy_id: meta.copy_id, made: true });
  });
});

describe('the key in exports and imports', () => {
  it('Project data leaves out both rows, in the project and in a copy; its bytes hold neither key, nor does the project it imports as', async () => {
    const path = folder.path('Wardrobe copy.sbd');
    await writeDepartmentCopy(nodeDriver, path, project.file, { choice: WARDROBE, madeBy: null, author: 'Kevin', now: at });
    const [entry] = await listed(project.file);
    const key = String(entry?.key);

    const projectData = await projectJsonBytes(project.file, at(), undefined, undefined, 'project_data');
    expect(holds(projectData, key)).toBe(false);
    expect(holds(projectData, `"${COPIES_META_KEY}"`)).toBe(false);
    // The search can see the key: the full archive holds it.
    expect(holds(await projectJsonBytes(project.file, at()), key)).toBe(true);
    const imported = folder.path('From project data.sbd');
    await importProjectJson(nodeDriver, imported, readProjectJson(new TextDecoder().decode(projectData)), at());
    for (const bytes of fileBytes(imported, folder)) expect(holds(bytes, key)).toBe(false);

    const copy = await openedCopy(path);
    try {
      const copyData = await projectJsonBytes(copy.file, at(), undefined, undefined, 'project_data');
      expect(holds(copyData, key)).toBe(false);
      expect(holds(copyData, `"${COPY_KEY_META_KEY}"`)).toBe(false);
      // The copy entry itself still goes: only the key is left out.
      expect(holds(copyData, '"copy"')).toBe(true);
    } finally {
      await copy.close();
    }
  });

  it('Project data never brings either row in, though a hand-made file holds them; a full archive keeps them', async () => {
    await writeDepartmentCopy(nodeDriver, folder.path('Wardrobe copy.sbd'), project.file, { choice: WARDROBE, madeBy: null, author: 'Kevin', now: at });
    const copies = await metaValue(project.file, COPIES_META_KEY);
    const full = readProjectJson(new TextDecoder().decode(await projectJsonBytes(project.file, at())));
    // A full archive with a `copy_key` row added, as a hand-made file could hold.
    const meta = full.tables.meta;
    if (!meta) throw new Error('The archive has no meta table.');
    const row = meta.columns.map((column) => (column === 'id' ? 'm-hand' : column === 'key' ? COPY_KEY_META_KEY : column === 'value' ? 'HANDMADEKEY' : 't'));
    const archive: ProjectJson = { ...full, tables: { ...full.tables, meta: { ...meta, rows: [...meta.rows, row] } } };
    const asProjectData: ProjectJson = { ...archive, contents: 'project_data' };

    for (const [name, data, kept] of [
      ['Hand-made project data.sbd', asProjectData, false],
      ['Full archive.sbd', archive, true],
    ] as const) {
      const target = folder.path(name);
      await importProjectJson(nodeDriver, target, data, at());
      const back = await openedCopy(target);
      try {
        // Kevin's "never in an export" (D.6b's additions) excepts the project's identity from the round-trip: each entry's
        // `file_id` comes back null; every other field byte for byte.
        expect(await metaValue(back.file, COPIES_META_KEY), name).toBe(kept ? withNullFileIds(copies) : null);
        expect(await metaValue(back.file, COPY_KEY_META_KEY), name).toBe(kept ? 'HANDMADEKEY' : null);
      } finally {
        await back.close();
      }
    }
  });

  it('Full archive keeps both rows and imports back with them as they were', async () => {
    const path = folder.path('Wardrobe copy.sbd');
    await writeDepartmentCopy(nodeDriver, path, project.file, { choice: WARDROBE, madeBy: null, author: 'Kevin', now: at });
    const copies = await metaValue(project.file, COPIES_META_KEY);
    const archived = folder.path('Archived.sbd');
    await importProjectJson(nodeDriver, archived, readProjectJson(new TextDecoder().decode(await projectJsonBytes(project.file, at()))), at());
    const back = await openedCopy(archived);
    try {
      // Every field byte for byte but each entry's `file_id`, null: the identity is never in an export (D.6b's additions).
      expect(await metaValue(back.file, COPIES_META_KEY)).toBe(withNullFileIds(copies));
    } finally {
      await back.close();
    }

    const copy = await openedCopy(path);
    const key = await metaValue(copy.file, COPY_KEY_META_KEY);
    const copyArchived = folder.path('Copy archived.sbd');
    try {
      await importProjectJson(nodeDriver, copyArchived, readProjectJson(new TextDecoder().decode(await projectJsonBytes(copy.file, at()))), at());
    } finally {
      await copy.close();
    }
    const copyBack = await openedCopy(copyArchived);
    try {
      expect(isCopyKey(key)).toBe(true);
      expect(await metaValue(copyBack.file, COPY_KEY_META_KEY)).toBe(key);
    } finally {
      await copyBack.close();
    }
  });

  it('a copy of a copy carries only its own key: never the copy’s key, the copy’s list or the project’s', async () => {
    const pathA = folder.path('Wardrobe copy.sbd');
    await writeDepartmentCopy(nodeDriver, pathA, project.file, { choice: WARDROBE, madeBy: null, author: 'Kevin', now: at });
    const [entry] = await listed(project.file);
    const keyA = String(entry?.key);
    const copyA = await openedCopy(pathA);
    const pathB = folder.path('Wardrobe copy of a copy.sbd');
    let listedInA: Listed[];
    try {
      await writeDepartmentCopy(nodeDriver, pathB, copyA.file, { choice: WARDROBE, madeBy: null, author: 'Mara', now: at });
      listedInA = await listed(copyA.file);
    } finally {
      await copyA.close();
    }
    // The copy lists the copy made from it, as any project does.
    expect(listedInA).toHaveLength(1);
    const keyB = String(listedInA[0]?.key);
    expect(keyB).not.toBe(keyA);

    const copyB = await openedCopy(pathB);
    try {
      expect(await metaKeys(copyB.file)).toEqual(['app_version', 'copy', COPY_KEY_META_KEY, 'file_id', 'schema_version']);
      expect(await metaValue(copyB.file, COPY_KEY_META_KEY)).toBe(keyB);
    } finally {
      await copyB.close();
    }
    for (const bytes of fileBytes(pathB, folder)) expect([holds(bytes, keyA), holds(bytes, keyB), holds(bytes, COPIES_META_KEY)]).toEqual([false, true, false]);
  });
});
