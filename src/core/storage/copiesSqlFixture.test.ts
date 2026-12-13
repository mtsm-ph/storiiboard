import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BACKUP_FILE_IDS_SQL } from './copiesSql';

const FIXTURE = join(process.cwd(), 'src-tauri', 'sql', 'backup_file_ids.sql');

// Every backup writes null `file_id` into its entries lacking one (D.6b's additions) with one statement, built here from
// copiesSql.ts and run by Rust from src-tauri/sql/backup_file_ids.sql: the two must be the same text.

describe('the SQL every backup runs (D.6b’s additions)', () => {
  it('is the text Rust runs, byte for byte', () => {
    expect(readFileSync(FIXTURE, 'utf8')).toBe(`${BACKUP_FILE_IDS_SQL}\n`);
  });
});

describe('the statement on each SQLite the app runs (node:sqlite here, sql.js in the memory build; rusqlite in sbd.rs)', () => {
  const row = '{"format":1,"copies":[{"copy_id":"b2","revoked_at":null},{"copy_id":"b1","file_id":"x"}],"later":{"kept":true}}';
  const want = '{"format":1,"copies":[{"copy_id":"b2","revoked_at":null,"file_id":null},{"copy_id":"b1","file_id":"x"}],"later":{"kept":true}}';
  const table = 'CREATE TABLE meta (id TEXT PRIMARY KEY, key TEXT NOT NULL UNIQUE, value TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)';

  it('node:sqlite: the list stays a list, its order and an entry with an id as they were', async () => {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(':memory:');
    db.exec(table);
    db.prepare("INSERT INTO meta VALUES ('m', 'copies', ?, '', '')").run(row);
    db.prepare(BACKUP_FILE_IDS_SQL).run(null, 't', 'copies', null);
    expect(db.prepare('SELECT value FROM meta').get()?.value).toBe(want);
    db.close();
  });

  it('sql.js: the same', async () => {
    const initSqlJs = (await import('sql.js')).default;
    const SQL = await initSqlJs();
    const db = new SQL.Database();
    db.run(table);
    db.run("INSERT INTO meta VALUES ('m', 'copies', ?, '', '')", [row]);
    db.run(BACKUP_FILE_IDS_SQL, [null, 't', 'copies', null]);
    const read = db.prepare('SELECT value FROM meta');
    read.step();
    expect(read.get()[0]).toBe(want);
    read.free();
    db.close();
  });
});
