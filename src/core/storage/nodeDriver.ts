import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isBackupName, isMigrationBackupName } from './backups';
import { blobOf, CHANGED_ON_DISK, refuseBytes, type BackupKind, type LockHolder, type ProjectFile, type Row, type SqlDriver, type SqlValue } from './driver';
import { fileStem } from './paths';

// The same contract as the Rust commands in src-tauri/src/sbd.rs, on Node's built-in SQLite: Vitest runs on it now,
// and the MCP server will in Phase 7. Keep the pragmas, refusals and messages in step with sbd.rs. Never import this
// from app code; the webview has no node: modules.

function checkExtension(path: string): void {
  if (!/\.sbd$/i.test(path)) throw new Error('A Storiiboard project file ends in .sbd.');
}

function configure(db: DatabaseSync): void {
  try {
    db.exec('PRAGMA journal_mode = DELETE');
  } catch (error) {
    db.close();
    if (error instanceof Error && error.message.includes('file is not a database')) {
      throw new Error("This file isn't a Storiiboard project.", { cause: error });
    }
    throw error;
  }
  db.exec('PRAGMA synchronous = FULL');
  db.exec('PRAGMA fullfsync = ON');
  db.exec('PRAGMA foreign_keys = ON');
  // As the app does: deleted rows are overwritten, so what Empty Trash deletes is gone from the file itself.
  db.exec('PRAGMA secure_delete = ON');
}

function toValue(value: unknown, column: string): Row[string] {
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'string' || typeof value === 'number' || value === null || value instanceof Uint8Array) return value;
  throw new Error(`Unexpected value in column ${column}.`);
}

/**
 * A query's rows as sbd.rs makes them: every value checked by its position, before rows become objects, so bytes behind
 * a later column of the same name (`SELECT bytes AS v, id AS v`) are refused as Rust refuses them; then by name, the
 * later of two same-named columns winning, as Rust's map insert does.
 */
function queryRows(db: DatabaseSync, sql: string, params: readonly SqlValue[]): Row[] {
  const statement = db.prepare(sql);
  statement.setReturnArrays(true);
  const names = statement.columns().map((column) => column.name);
  const rows = statement.all(...params) as unknown as unknown[][];
  refuseBytes(rows);
  return rows.map((values) => {
    const row: Row = {};
    values.forEach((value, i) => {
      const name = names[i] ?? String(i);
      row[name] = toValue(value, name);
    });
    return row;
  });
}

/** A blob read's value: the first column of the first row by position, as sbd.rs reads it (undefined: no row). */
function firstValue(db: DatabaseSync, sql: string, params: readonly SqlValue[]): unknown {
  const statement = db.prepare(sql);
  statement.setReturnArrays(true);
  const row = statement.get(...params) as unknown as unknown[] | undefined;
  return row?.[0];
}

/**
 * Runs a synchronous node:sqlite call and settles a promise with it. The desktop driver rejects on every failure,
 * refusals included, so this one must never throw instead.
 */
function settle<T>(run: () => T): Promise<T> {
  try {
    return Promise.resolve(run());
  } catch (error) {
    return Promise.reject(error instanceof Error ? error : new Error(String(error)));
  }
}

/** This computer, as the lock file names it (src-tauri/src/lock.rs). Tests make two to act as two computers. */
export interface NodeMachine {
  id: string;
  name: string;
  /**
   * Stands in for sync-folder detection (src-tauri/src/synced.rs), which needs the desktop app: a project in a synced
   * folder keeps its backups under `localBackups`, as the app keeps them in its data folder.
   */
  synced?: (path: string) => boolean;
  localBackups?: string;
  /**
   * Tests only: runs between a write's check and the write itself (a transaction, a compaction), so a test can rename
   * another file over the project at exactly the moment a sync would, as sbd.rs's `mid_write` does.
   */
  midWrite?: (path: string) => void;
}

/** FNV-1a, as sbd.rs names local backup folders. */
function fnv1a(text: string): number {
  let hash = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(text)) hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
  return Number(hash & 0xffffffffn);
}

/** Five minutes without a refresh: the lock was left by a crash, as in lock.rs. */
const STALE_MS = 5 * 60 * 1000;

interface LockInfo {
  app: string;
  computer: string;
  machine: string;
  session: string;
  opened_at: number;
  refreshed_at: number;
}

const lockPath = (path: string) => join(dirname(path), `.${basename(path)}.lock`);

function readLock(path: string): LockInfo | null {
  try {
    return JSON.parse(readFileSync(lockPath(path), 'utf8')) as LockInfo;
  } catch {
    return null;
  }
}

/** Size, modified time and (on Mac and Linux) device and inode, as sbd.rs compares them. */
function fingerprint(path: string): string {
  if (!existsSync(path)) throw new Error(CHANGED_ON_DISK);
  const stat = statSync(path, { bigint: true });
  const id = process.platform === 'win32' ? '' : `${String(stat.dev)}:${String(stat.ino)}`;
  return `${String(stat.size)}|${String(stat.mtimeNs)}|${id}`;
}

/**
 * The device and file id of whatever is at the path, null when nothing is. node:sqlite exposes no descriptor to fstat,
 * so the identity taken when the project opens stands for the connection's own file: a connection never changes
 * files. Unlike sbd.rs, every system has it: Node's `ino` on Windows is the file index, which is stable.
 */
function identity(path: string): string | null {
  try {
    const stat = statSync(path, { bigint: true });
    return `${String(stat.dev)}:${String(stat.ino)}`;
  } catch {
    return null;
  }
}

/** Copies saveCopy made and keepCopy hasn't named yet, as sbd.rs keeps them: only these can be renamed or deleted. */
type Drafts = Set<string>;

function nodeFile(db: DatabaseSync, path: string, machine: NodeMachine, drafts: Drafts, open: Map<string, number>): ProjectFile {
  const dir = dirname(path);
  let backupsDir = join(dir, 'Backups');
  const stem = fileStem(path);

  const backupPath = (kind: BackupKind, name: string): string => {
    if (kind === 'migration') {
      if (!isMigrationBackupName(basename(path), name)) {
        throw new Error(`"${name}" isn't a migration backup name for this project.`);
      }
      return join(dir, name);
    }
    if (!isBackupName(stem, name)) throw new Error(`"${name}" isn't a backup name for this project.`);
    mkdirSync(backupsDir, { recursive: true });
    return join(backupsDir, name);
  };

  let lastWrite = fingerprint(path);
  const ownIdentity = identity(path);
  const checkUnchanged = () => {
    if (fingerprint(path) !== lastWrite) throw new Error(CHANGED_ON_DISK);
  };
  // After every write, as sbd.rs's settle_after_write: the file as the write left it is recorded only when the file now
  // at the path is the one this connection writes to. A newer file renamed over the project meanwhile means the write
  // went into the old, unlinked one; its fingerprint must never be taken, or every later edit would pass the check and
  // vanish into that orphan. So the fingerprint is poisoned (every later write refuses too) and this one says so.
  const settleAfterWrite = () => {
    if (ownIdentity === null || identity(path) !== ownIdentity) {
      lastWrite = 'replaced';
      throw new Error(CHANGED_ON_DISK);
    }
    lastWrite = fingerprint(path);
  };

  // The lock file, written as lock.rs writes it; a folder that can't be written to gets none.
  const now = Date.now();
  const lock: LockInfo = {
    app: 'Storiiboard',
    computer: machine.name,
    machine: machine.id,
    session: randomUUID(),
    opened_at: now,
    refreshed_at: now,
  };
  const writeLock = () => {
    writeFileSync(lockPath(path), JSON.stringify(lock));
  };
  try {
    writeLock();
  } catch {
    // Read-only volume: the project still opens.
  }

  return {
    path,
    tx: (statements) =>
      settle(() => {
        checkUnchanged();
        machine.midWrite?.(path);
        try {
          // IMMEDIATE takes the write lock up front, as rusqlite's Immediate behaviour does.
          db.exec('BEGIN IMMEDIATE');
          try {
            for (const { sql, params } of statements) db.prepare(sql).run(...(params ?? []));
            db.exec('COMMIT');
          } catch (error) {
            // SQLite may have rolled back itself (a full disk, out of memory): the error that did it is the one said.
            try {
              db.exec('ROLLBACK');
            } catch {
              // Nothing open to roll back.
            }
            throw error;
          }
        } finally {
          // Committed or not: a replaced file's refusal comes first, as in sbd.rs.
          settleAfterWrite();
        }
      }),
    query: (sql, params) => settle(() => queryRows(db, sql, params ?? [])),
    readBlob: (sql, params) => settle(() => blobOf(firstValue(db, sql, params ?? []))),
    backup: (kind, name) =>
      settle(() => {
        checkUnchanged();
        const dest = backupPath(kind, name);
        if (existsSync(dest)) throw new Error(`A backup named "${name}" already exists.`);
        db.prepare('VACUUM INTO ?').run(dest);
      }),
    compact: () =>
      settle(() => {
        checkUnchanged();
        machine.midWrite?.(path);
        // As sbd.rs does (1.27's low): a file renamed over the project while it was rewritten has another identity, and
        // is never taken for the one this driver wrote; every write after refuses.
        let failed: Error | null = null;
        try {
          db.exec('VACUUM');
        } catch (error) {
          // node:sqlite throws Errors; anything else isn't one of its failures and goes straight up.
          if (!(error instanceof Error)) throw error;
          failed = error;
        }
        // A replaced file comes first, failed VACUUM or not, as in sbd.rs.
        settleAfterWrite();
        if (failed !== null) throw failed;
      }),
    saveCopy: (dest) =>
      settle(() => {
        checkExtension(dest);
        checkUnchanged();
        // Made new and empty first ('wx' fails on any file there), as sbd.rs does; VACUUM INTO accepts an empty file.
        try {
          closeSync(openSync(dest, 'wx'));
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('A file already exists at that path.', { cause: error });
          throw error;
        }
        try {
          db.prepare('VACUUM INTO ?').run(dest);
          checkUnchanged();
        } catch (error) {
          rmSync(dest, { force: true });
          throw error;
        }
        drafts.add(dest);
      }),
    listBackups: () =>
      settle(() =>
        existsSync(backupsDir)
          ? readdirSync(backupsDir)
              .filter((name) => isBackupName(stem, name))
              .sort()
              // Node has no clones: every backup here is a full copy.
              .map((name) => ({ name, bytes: statSync(join(backupsDir, name)).size }))
          : [],
      ),
    deleteBackup: (name) =>
      settle(() => {
        if (!isBackupName(stem, name)) throw new Error(`"${name}" isn't a backup name for this project.`);
        rmSync(join(backupsDir, name));
      }),
    placeBackups: (nextToProject) =>
      settle(() => {
        const synced = machine.synced?.(path) === true && machine.localBackups !== undefined;
        if (synced && !nextToProject) {
          let fileId = '';
          try {
            fileId = String(db.prepare("SELECT value FROM meta WHERE key = 'file_id'").get()?.value ?? '');
          } catch {
            // No meta table yet: keyed by the path alone, as in sbd.rs.
          }
          const key = fnv1a(`${fileId}\n${path}`).toString(16).padStart(8, '0');
          backupsDir = join(machine.localBackups ?? '', `${stem} ${key}`);
        } else {
          backupsDir = join(dir, 'Backups');
        }
        return backupsDir;
      }),
    backupsFolder: () => settle(() => backupsDir),
    showBackups: () => settle(() => undefined),
    refreshLock: () =>
      settle(() => {
        lock.refreshed_at = Date.now();
        writeLock();
      }),
    close: () =>
      settle(() => {
        db.close();
        open.set(path, (open.get(path) ?? 1) - 1);
        // Another computer may have taken the lock over with Open anyway; only this session's lock is removed.
        if (readLock(path)?.session === lock.session) rmSync(lockPath(path), { force: true });
      }),
  };
}

function openFile(path: string, isNew: boolean, machine: NodeMachine, drafts: Drafts, open: Map<string, number>): Promise<ProjectFile> {
  return settle(() => {
    checkExtension(path);
    if (isNew && existsSync(path)) throw new Error('A file already exists at that path.');
    if (!isNew && !existsSync(path)) throw new Error("There's no project file at that path.");
    const db = new DatabaseSync(path);
    configure(db);
    open.set(path, (open.get(path) ?? 0) + 1);
    return nodeFile(db, path, machine, drafts, open);
  });
}

/** The draft, once it's known to be one saveCopy made and is closed, as sbd.rs checks it. */
function checkDraft(draft: string, drafts: Drafts, open: Map<string, number>): void {
  if (!drafts.has(draft)) throw new Error("That isn't a copy Storiiboard is making.");
  if ((open.get(draft) ?? 0) > 0) throw new Error('That copy is still open.');
}

/** The Node driver as one computer. `nodeDriver` is this one; tests make others to act as a second computer. */
export function nodeDriverFor(machine: NodeMachine): SqlDriver {
  const drafts: Drafts = new Set();
  // How many connections each path has open here, so a draft still open is never renamed or deleted.
  const open = new Map<string, number>();
  return {
    create: (path) => openFile(path, true, machine, drafts, open),
    open: (path) => openFile(path, false, machine, drafts, open),
    copy: (source, dest) => copyFile(source, dest),
    keepCopy: (draft, dest) =>
      settle(() => {
        checkExtension(dest);
        checkDraft(draft, drafts, open);
        // Checked first: rename itself would replace a file that's there.
        if (existsSync(dest)) throw new Error('A file already exists at that path.');
        renameSync(draft, dest);
        drafts.delete(draft);
      }),
    dropCopy: (draft) =>
      settle(() => {
        checkDraft(draft, drafts, open);
        rmSync(draft, { force: true });
        drafts.delete(draft);
      }),
    lockHolder: (path) =>
      settle((): LockHolder | null => {
        const info = readLock(path);
        if (!info || info.machine === machine.id || Date.now() - info.refreshed_at > STALE_MS) return null;
        return { computer: info.computer, openedAt: info.opened_at };
      }),
  };
}

function copyFile(source: string, dest: string): Promise<void> {
  return settle(() => {
    checkExtension(source);
    checkExtension(dest);
    if (!existsSync(source)) throw new Error("There's no project file at that path.");
    if (existsSync(dest)) throw new Error('A file already exists at that path.');
    const db = new DatabaseSync(source, { readOnly: true });
    try {
      db.prepare('VACUUM INTO ?').run(dest);
    } catch (error) {
      if (error instanceof Error && error.message.includes('file is not a database')) {
        throw new Error("This file isn't a Storiiboard project.", { cause: error });
      }
      throw error;
    } finally {
      db.close();
    }
  });
}

export const nodeDriver: SqlDriver = nodeDriverFor({ id: randomUUID(), name: hostname() });
