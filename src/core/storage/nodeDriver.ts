import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, type BigIntStats } from 'node:fs';
import { hostname } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { COPIES_META_KEY } from '../model/copyKeys';
import { MARK_KEY } from './backupMark';
import { isBackupName, isMigrationBackupName, isReplacedName } from './backups';
import { BACKUP_FILE_IDS_SQL } from './copiesSql';
import { blobOf, CHANGED_ON_DISK, fillWhole, NOT_REPLACED, refuseBytes, STAGED_NAME_TAKEN, stagedName, type BackupKind, type LockHolder, type ProjectFile, type Row, type SqlDriver, type SqlValue } from './driver';
import { fileStem } from './paths';

// The same contract as the Rust commands in src-tauri/src/sbd.rs, on Node's built-in SQLite: Vitest runs on it now,
// and the MCP server will in Phase 7. Keep the pragmas, refusals and messages in step with sbd.rs. Never import this
// from app code; the webview has no node: modules.

function checkExtension(path: string): void {
  if (!/\.sbd$/i.test(path)) throw new Error('A Storiiboard project file ends in .sbd.');
}

// Every commit syncs to disk, as sbd.rs does, for every caller outside the unit suite (the MCP tests included). Only
// the unit suite turns it off (Kevin, Dec 18): a saved step there is a commit, and its sync alone is about 11 ms and
// several times that under the full suite's load, so a test that makes a hundred steps ran out of time (#379). What
// reaches the disk is then the OS's business; tests about durability turn it back on in their own beforeAll.
/** The setting every connection starts from until a test calls setSyncForTests: sync every commit. */
export const SYNC_BY_DEFAULT = true;
let syncEveryCommit = SYNC_BY_DEFAULT;

/**
 * Test-only: whether connections opened from now on sync every commit (`synchronous = FULL`, `fullfsync = ON`) or not
 * (`synchronous = OFF`). Called from the unit suite's setup file (src/core/storage/testNoSync.ts) and from tests
 * about the disk. It throws outside Vitest, so a stray call in the MCP server or app code fails loudly instead of
 * quietly dropping the sync a crash needs: the environment is read only here, when the setter is called, never in the
 * driver's own paths.
 */
export function setSyncForTests(sync: boolean): void {
  if (!process.env.VITEST) throw new Error('setSyncForTests runs only under Vitest.');
  syncEveryCommit = sync;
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
  // As sbd.rs: the app's schema has no triggers or views, so a file holding one came from elsewhere and is refused
  // before its SQL can run on an edit; trusted_schema off keeps schema objects from unsafe functions meanwhile.
  // Only tables and indexes pass, their type compared ignoring case as SQLite compares it when it loads the schema.
  db.exec('PRAGMA trusted_schema = OFF');
  const foreign = db.prepare("SELECT 1 AS found FROM sqlite_master WHERE lower(type) NOT IN ('table', 'index') LIMIT 1");
  if (foreign.get() !== undefined) {
    db.close();
    throw new Error("This file isn't a Storiiboard project.");
  }
  if (syncEveryCommit) {
    db.exec('PRAGMA synchronous = FULL');
    db.exec('PRAGMA fullfsync = ON');
  } else {
    db.exec('PRAGMA synchronous = OFF');
  }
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
/**
 * Gives a backup copy a `meta.file_id` of its own, and null `file_id` in its entries lacking one (D.6b's additions), as
 * sbd.rs's give_own_file_id does: through a
 * connection on the copy alone, before it takes its backup's name; a file with no meta table (not a project) is left be.
 */
function giveOwnFileId(path: string): void {
  const db = new DatabaseSync(path);
  try {
    const meta = db.prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'meta'").get();
    if (meta === undefined) return;
    // A complete backup's mark the project held is never carried along (backupMark.ts), as give_own_file_id deletes it.
    db.prepare('DELETE FROM meta WHERE key = ?').run(MARK_KEY);
    const id = randomUUID();
    const changed = db.prepare("UPDATE meta SET value = ? WHERE key = 'file_id'").run(id).changes;
    if (Number(changed) === 0) db.prepare("INSERT INTO meta (id, key, value, created_at, updated_at) VALUES (?, 'file_id', ?, '', '')").run(randomUUID(), id);
    // Null `file_id` in every entry still lacking one, within the row's bound; the row is never dropped.
    db.prepare(BACKUP_FILE_IDS_SQL).run(null, new Date().toISOString(), COPIES_META_KEY, null);
  } finally {
    db.close();
  }
}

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
  /** Tests only: runs inside a transaction after its first statement, once SQLite's journal is open (sbd.rs's `mid_tx`). */
  midTx?: (path: string) => void;
  /**
   * Tests only: runs just before a transaction begins (a write's, or the one a compaction compares data_version in), as
   * sbd.rs's `before_begin` does, so a test can commit from another connection at the last moment it could.
   */
  beforeBegin?: (path: string) => void;
  /**
   * Tests only: runs when a project is opened, after SQLite opened the file and before its identity is taken, as
   * sbd.rs's `MID_OPEN` does.
   */
  midOpen?: (path: string) => void;
  /**
   * Tests only: runs at open between the identity and the fingerprint, as sbd.rs's `BETWEEN_OPEN_READS` does; true makes
   * the fingerprint's read fail, as a one-off stat failure would.
   */
  betweenOpenReads?: (path: string) => boolean;
  /** Tests only: runs before each read of `data_version` after a compaction; true makes that read fail. */
  failVersionRead?: () => boolean;
  /**
   * Tests only: an error code (`EIO`, `ENOENT`) the identity read before keeping a replaced version fails with, as
   * sbd.rs's `FAIL_FINGERPRINT` does; undefined reads the file.
   */
  failSwapRead?: () => string | undefined;
  /**
   * Tests only: leaves out the identity check after a transaction (settleAfterWrite), so a test can see that SQLite's
   * own refusal of a moved file is told in the app's words by itself, with nothing after it to hide a wrong mapping. The
   * file as the write left it is still recorded, so the handle's own writes before that pass their check.
   */
  skipSettle?: boolean;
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

/** The device and file id in a stat (Node's `ino` on Windows is the file index), null for a zero id, which names no file. */
function idOf(stat: BigIntStats): string | null {
  return stat.ino === 0n ? null : `${String(stat.dev)}:${String(stat.ino)}`;
}

/**
 * The device and file id of the file at the path, as sbd.rs's `stable_identity` takes it: stat'd twice and kept only
 * when both agree and aren't zero. node:sqlite exposes no descriptor to fstat, so the identity taken when the project
 * opens stands for the connection's own file: a connection never changes files. Null (nothing there, or an id a network
 * drive makes up afresh) means no identity to compare, never a refusal on it.
 */
function stableIdentity(path: string): string | null {
  try {
    const first = idOf(statSync(path, { bigint: true }));
    const second = idOf(statSync(path, { bigint: true }));
    return first !== null && first === second ? first : null;
  } catch {
    return null;
  }
}

/** SQLITE_READONLY_DBMOVED: SQLite's own refusal to write into a file renamed over since it opened (macOS and Linux). */
const SQLITE_READONLY_DBMOVED = 1032;

/** node:sqlite's errors carry SQLite's extended result code as `errcode`. */
function movedError(error: unknown): boolean {
  return error instanceof Error && (error as Error & { errcode?: unknown }).errcode === SQLITE_READONLY_DBMOVED;
}

function dataVersion(db: DatabaseSync): number {
  return Number((db.prepare('PRAGMA data_version').get() as { data_version: number | bigint }).data_version);
}

/** Copies saveCopy made and keepCopy hasn't named yet, as sbd.rs keeps them: only these can be renamed or deleted. */
type Drafts = Set<string>;

/**
 * The file's identity and its stat as a project opens, taken one after the other, as sbd.rs's `open_snapshot`: null
 * when they don't describe the same file (a sync renamed another over it in between) or the stat failed, so the open
 * tries again rather than record one file's fingerprint under another's identity.
 */
function openSnapshot(path: string, machine: NodeMachine): { identity: string | null; stat: BigIntStats } | null {
  const identity = stableIdentity(path);
  if (machine.betweenOpenReads?.(path) === true) return null;
  let stat: BigIntStats;
  try {
    stat = statSync(path, { bigint: true });
  } catch {
    return null;
  }
  if (identity !== null && idOf(stat) !== identity) return null;
  return { identity, stat };
}

function nodeFile(
  db: DatabaseSync,
  path: string,
  ownIdentity: string | null,
  opening: BigIntStats,
  openingVersion: number,
  machine: NodeMachine,
  drafts: Drafts,
  open: Map<string, number>,
  // createWhole's staged file takes no lock file, as in sbd.rs: nobody else opens a file that isn't named .sbd.
  lockFile = true,
): ProjectFile {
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

  /** Size, modified time and the file's identity (left out when it has none), as sbd.rs compares them. */
  const fingerprintOf = (stat: BigIntStats): string =>
    `${String(stat.size)}|${String(stat.mtimeNs)}|${ownIdentity === null ? '' : (idOf(stat) ?? '')}`;
  /** The file at the path now; null when nothing is there. */
  const fingerprintNow = (): string | null => {
    try {
      return fingerprintOf(statSync(path, { bigint: true }));
    } catch {
      return null;
    }
  };

  let lastWrite = fingerprintOf(opening);
  // Null when it couldn't be read again after a compaction, or after a failed transaction that moved it or left it
  // unreadable: then taken afresh at the next check whose fingerprint matches, as in sbd.rs. Read at open before the
  // file's snapshot (openFile), in the same order as sbd.rs's configure.
  let lastVersion: number | null = openingVersion;
  // Set once this handle has refused a write because the file changed, as in sbd.rs: from then on it writes nothing,
  // its lock included, so it can't overwrite the lock of the handle the page reopens with and then delete it on close.
  let replaced = false;
  const poison = () => {
    lastWrite = 'replaced';
    replaced = true;
  };
  // A refusal poisons the handle, even one a one-off stat failure caused, as in sbd.rs: otherwise the next edit would
  // pass while refreshLock stayed off for good, and another computer would open the project unwarned.
  const checkUnchanged = () => {
    if (replaced || fingerprintNow() !== lastWrite) {
      poison();
      throw new Error(CHANGED_ON_DISK);
    }
  };
  /** data_version read again after a compaction, as sbd.rs's `version_after_compact`: null when the read fails. */
  const versionAfterCompact = (): number | null => {
    if (machine.failVersionRead?.() === true) return null;
    try {
      return dataVersion(db);
    } catch {
      return null;
    }
  };
  // After every write, as sbd.rs's settle_after_write: the file as the write left it is recorded only when the file now
  // at the path is the one this connection writes to. A newer file renamed over the project meanwhile means the write
  // went into the old, unlinked one; its fingerprint must never be taken, or every later edit would pass the check and
  // vanish into that orphan. So the fingerprint is poisoned (every later write refuses too) and this one says so. One
  // stat gives both the identity and the fingerprint, so the two can't describe different files.
  const settleAfterWrite = () => {
    try {
      const stat = statSync(path, { bigint: true });
      if (ownIdentity !== null && idOf(stat) !== ownIdentity) throw new Error(CHANGED_ON_DISK);
      lastWrite = fingerprintOf(stat);
    } catch (error) {
      poison();
      throw new Error(CHANGED_ON_DISK, { cause: error });
    }
  };
  // As sbd.rs's swapped_out: whether the file at the path is another than this connection reads (gone, or another
  // identity). False without an identity: size and time can't tell a rename from a rewrite in place. Gone means "not
  // found" only (ENOENT, which Node gives for Windows' file and path not found too): a read that failed otherwise (a
  // stalled share, a denied read) can't say whether another file is there.
  const swappedOut = (): boolean => {
    if (ownIdentity === null) return false;
    try {
      const failed = machine.failSwapRead?.();
      if (failed !== undefined) throw Object.assign(new Error(failed), { code: failed });
      return idOf(statSync(path, { bigint: true })) !== ownIdentity;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT';
    }
  };
  // Tests only (skipSettle): the file as the write left it, with no identity check, so only SQLite's own refusal can
  // refuse a moved file. Still recorded, or the handle's next write would fail its check on its own last write.
  const recordUnchecked = () => {
    const now = fingerprintNow();
    if (now !== null) lastWrite = now;
  };
  // As sbd.rs's unlock_after_compact: normal locking again, and the lock given up at a read of the file. Best effort.
  const unlockAfterCompact = () => {
    try {
      if (db.isTransaction) db.exec('ROLLBACK');
    } catch {
      // Nothing open to roll back.
    }
    try {
      db.exec('PRAGMA locking_mode = NORMAL');
      db.prepare('SELECT count(*) FROM sqlite_master').get();
    } catch {
      // Left until the connection closes, which refuses nothing of this driver's.
    }
  };
  // Sets SQLite's locking mode and requires the mode it reports back to be that one, as sbd.rs's set_locking_mode.
  const setLockingMode = (mode: 'NORMAL' | 'EXCLUSIVE') => {
    const row = db.prepare(`PRAGMA locking_mode = ${mode}`).get() as { locking_mode?: unknown } | undefined;
    const now = typeof row?.locking_mode === 'string' ? row.locking_mode : '';
    if (now.toUpperCase() !== mode) throw new Error(`Couldn't set the project's locking mode (got ${now}).`);
  };
  // As sbd.rs's lock_unwritten_elsewhere, before a compaction: data_version compared under the write lock, whose
  // reserved lock exclusive locking mode keeps after the ROLLBACK and into the VACUUM, so no commit can slip in between
  // while readers read on. Normal mode is set again before the VACUUM, with no read in between (the lock held carries
  // into it), or its commit would keep its journal beside the project. Whatever it does, unlockAfterCompact must follow.
  const lockUnwrittenElsewhere = () => {
    setLockingMode('EXCLUSIVE');
    machine.beforeBegin?.(path);
    db.exec('BEGIN IMMEDIATE');
    let now: number;
    try {
      now = dataVersion(db);
    } finally {
      // Nothing was written: a rollback ends the transaction and keeps its reserved lock. A commit, in exclusive mode,
      // would take the exclusive lock and block every reader until the VACUUM ends.
      db.exec('ROLLBACK');
    }
    if (lastVersion !== null && now !== lastVersion) {
      poison();
      throw new Error(CHANGED_ON_DISK);
    }
    lastVersion = now;
    setLockingMode('NORMAL');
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
    if (lockFile) writeFileSync(lockPath(path), JSON.stringify(lock));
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
        let moved = false;
        try {
          machine.beforeBegin?.(path);
          // IMMEDIATE takes the write lock up front, as rusqlite's Immediate behaviour does.
          db.exec('BEGIN IMMEDIATE');
          let writtenElsewhere = false;
          const expected = lastVersion;
          try {
            // As sbd.rs's run_tx: data_version is compared inside the transaction, where nobody else can commit until
            // it ends, and stored just before the commit, which doesn't move it. Unknown since a failed re-read after a
            // compaction, or since a failed transaction that moved it, it's taken as it is now, the fingerprint having
            // just matched.
            if (expected !== null && dataVersion(db) !== expected) {
              writtenElsewhere = true;
              throw new Error(CHANGED_ON_DISK);
            }
            statements.forEach(({ sql, params }, i) => {
              db.prepare(sql).run(...(params ?? []));
              if (i === 0) machine.midTx?.(path);
            });
            const stored = dataVersion(db);
            db.exec('COMMIT');
            lastVersion = stored;
          } catch (error) {
            // SQLite may have rolled back itself (a full disk, out of memory): the error that did it is the one said.
            try {
              db.exec('ROLLBACK');
            } catch {
              // Nothing open to roll back.
            }
            // A write that failed once begun (an I/O error, a full disk, a journal that can't be deleted) can reset
            // SQLite's pager, which moves data_version though nobody else committed. So it's read again after the
            // rollback, as in sbd.rs: unchanged (a plain SQL error, a busy commit, an ordinary rollback), it's kept, so
            // a later commit in place by another program is still seen; moved, or unreadable, it's left unknown and
            // taken inside the next transaction once its fingerprint has matched, or that edit would be refused.
            if (!writtenElsewhere) {
              let after: number | null;
              try {
                after = dataVersion(db);
              } catch {
                after = null;
              }
              if (after === null || after !== expected) lastVersion = null;
            }
            throw error;
          }
        } catch (error) {
          // Written elsewhere since this driver's last write (above): refused as it stands, and poisoned below.
          if (error instanceof Error && error.message === CHANGED_ON_DISK) {
            moved = true;
            throw error;
          }
          // SQLite's own refusal of a file renamed over, in the words the page reopens on, as sbd.rs's sql_error.
          if (!movedError(error)) throw error;
          moved = true;
          throw new Error(CHANGED_ON_DISK, { cause: error });
        } finally {
          // Committed or not: a replaced file's refusal comes first, as in sbd.rs.
          if (machine.skipSettle === true) recordUnchecked();
          else settleAfterWrite();
          if (moved) poison();
        }
      }),
    query: (sql, params) => settle(() => queryRows(db, sql, params ?? [])),
    readBlob: (sql, params) => settle(() => blobOf(firstValue(db, sql, params ?? []))),
    backup: (kind, name) =>
      settle(() => {
        checkUnchanged();
        const dest = backupPath(kind, name);
        if (existsSync(dest)) throw new Error(`A backup named "${name}" already exists.`);
        // At `<backup>.partial`, given its own file id, then named (D.6b's additions), as sbd.rs makes every backup.
        const partial = `${dest}.partial`;
        rmSync(partial, { force: true });
        try {
          db.prepare('VACUUM INTO ?').run(partial);
          giveOwnFileId(partial);
          linkSync(partial, dest);
        } finally {
          rmSync(partial, { force: true });
        }
      }),
    compact: () =>
      settle(() => {
        checkUnchanged();
        try {
          lockUnwrittenElsewhere();
        } catch (error) {
          unlockAfterCompact();
          throw error;
        }
        machine.midWrite?.(path);
        // As sbd.rs does (1.27's low): a file renamed over the project while it was rewritten has another identity, and
        // is never taken for the one this driver wrote; every write after refuses.
        let failed: Error | null = null;
        try {
          db.exec('VACUUM');
        } catch (error) {
          // node:sqlite throws Errors; anything else isn't one of its failures and goes straight up.
          if (!(error instanceof Error)) {
            unlockAfterCompact();
            throw error;
          }
          failed = error;
        }
        // A VACUUM that failed before its own transaction may have left the lock held.
        unlockAfterCompact();
        // A replaced file comes first, failed VACUUM or not, as in sbd.rs.
        settleAfterWrite();
        // Our own VACUUM can move data_version, so it's read again, once more if that fails; failed twice, it's left
        // unknown and taken at the next check whose fingerprint matches, rather than refusing a file nobody else wrote.
        lastVersion = versionAfterCompact() ?? versionAfterCompact();
        if (failed !== null && movedError(failed)) {
          poison();
          throw new Error(CHANGED_ON_DISK, { cause: failed });
        }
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
    // As sbd.rs's keep_replaced: no check that the file is still the one open, since it was replaced; but only when
    // another file is at the path (or none is), or the copy would be of the newer file this connection now reads.
    keepReplaced: (name) =>
      settle(() => {
        if (!isReplacedName(stem, name)) throw new Error(`"${name}" isn't a name for a replaced version of this project.`);
        if (!swappedOut()) throw new Error(NOT_REPLACED);
        if (backupsDir !== join(dir, 'Backups')) {
          // A synced project's backups folder is in the app's own data, never the project's folder: made whole, as on a
          // computer where no backup has been made yet.
          mkdirSync(backupsDir, { recursive: true });
        } else {
          if (!existsSync(dir)) throw new Error("The project's folder isn't there any more.");
          // Only the Backups folder itself: a project folder moved or deleted is never made again.
          try {
            mkdirSync(backupsDir);
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
          }
        }
        const dest = join(backupsDir, name);
        if (existsSync(dest)) throw new Error('A file already exists at that path.');
        const draft = `${dest}.partial`;
        try {
          closeSync(openSync(draft, 'wx'));
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('A file already exists at that path.', { cause: error });
          throw error;
        }
        try {
          machine.midWrite?.(path);
          db.prepare('VACUUM INTO ?').run(draft);
          // Its own file id (D.6b's additions), as every backup has.
          giveOwnFileId(draft);
          const written = openSync(draft, 'r+');
          try {
            fsyncSync(written);
          } finally {
            closeSync(written);
          }
          // A hard link refuses a name that's taken, as sbd.rs's rename_new does; the draft's name then goes.
          try {
            linkSync(draft, dest);
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('A file already exists at that path.', { cause: error });
            throw error;
          }
        } catch (error) {
          rmSync(draft, { force: true });
          throw error;
        }
        // Linked under its name, the copy is kept: the draft's name going is best effort, as sbd.rs's rename_new, and
        // never makes a kept copy read as failed.
        try {
          rmSync(draft, { force: true });
        } catch {
          // The draft's name stays; the copy under its own name is whole.
        }
      }),
    listBackups: () =>
      settle(() =>
        existsSync(backupsDir)
          ? readdirSync(backupsDir)
              .filter((name) => isBackupName(stem, name))
              .sort()
              // Node has no clones: every backup here is a full copy.
              // Each reads as complete and none is marked, so none is protected (the one complete copy is Rust's).
              .map((name) => ({
                name,
                bytes: statSync(join(backupsDir, name)).size,
                form: 'complete' as const,
                marked: false,
                complete: false,
              }))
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
        // A handle that has seen the file replaced leaves the lock to the one the page reopens with.
        if (replaced) return;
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
    if (isNew) {
      const db = new DatabaseSync(path);
      configure(db);
      const version = dataVersion(db);
      const made = openSnapshot(path, machine);
      if (made === null) {
        db.close();
        throw new Error(CHANGED_ON_DISK);
      }
      open.set(path, (open.get(path) ?? 0) + 1);
      return nodeFile(db, path, made.identity, made.stat, version, machine, drafts, open);
    }
    // As sbd.rs's open: the identity taken after SQLite opened the file must be the file it opened. A sync that renamed
    // a newer version over the project in between would otherwise have every edit of the session go into the old one.
    // So the path's identity is taken before the open too; when they differ, the file is opened once more, and replaced
    // twice running, the open is refused in the words the page reopens on. The identity and the stat after the open
    // must describe one file too (openSnapshot); when they don't, or the stat fails, the open goes round again the same way.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const before = stableIdentity(path);
      const db = new DatabaseSync(path);
      machine.midOpen?.(path);
      configure(db);
      // Before the snapshot, as sbd.rs's configure reads it.
      const version = dataVersion(db);
      const after = openSnapshot(path, machine);
      if (after !== null && after.identity === before) {
        open.set(path, (open.get(path) ?? 0) + 1);
        return nodeFile(db, path, after.identity, after.stat, version, machine, drafts, open);
      }
      db.close();
    }
    throw new Error(CHANGED_ON_DISK);
  });
}

/**
 * As sbd.rs's create_staged, finish_staged and abandon_staged: a new project made under a staged name beside `path`
 * (create_new, so nothing there is touched), filled, closed, then linked to `path` (a hard link refuses a name that's
 * taken) and the staged name removed; or removed after a failure, only while it is still the file made (its identity).
 */
function createWhole<T>(path: string, fill: (file: ProjectFile) => Promise<T>, machine: NodeMachine, drafts: Drafts, open: Map<string, number>): Promise<T> {
  const staged = join(dirname(path), stagedName(basename(path)));
  let made: string | null = null;
  const removeIfMade = () => {
    if (made !== null && stableIdentity(staged) === made) rmSync(staged, { force: true });
  };
  return settle(() => {
    checkExtension(path);
    if (existsSync(path)) throw new Error('A file already exists at that path.');
    try {
      closeSync(openSync(staged, 'wx'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error(STAGED_NAME_TAKEN, { cause: error });
      throw error;
    }
    made = stableIdentity(staged);
    let db: DatabaseSync | null = null;
    try {
      db = new DatabaseSync(staged);
      configure(db);
      const version = dataVersion(db);
      const snapshot = openSnapshot(staged, machine);
      if (snapshot === null) throw new Error(CHANGED_ON_DISK);
      open.set(staged, (open.get(staged) ?? 0) + 1);
      return nodeFile(db, staged, snapshot.identity, snapshot.stat, version, machine, drafts, open, false);
    } catch (error) {
      try {
        db?.close();
      } catch {
        // configure closes the connection itself when the file isn't a database.
      }
      removeIfMade();
      throw error;
    }
  }).then((file) =>
    fillWhole(
      file,
      fill,
      async () => {
        try {
          // Inside the try: a close that throws still removes the staged file it leaves.
          await file.close();
          if (made !== null && stableIdentity(staged) !== made) throw new Error("The new project's file changed on disk while it was written.");
          try {
            linkSync(staged, path);
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('A file already exists at that path.', { cause: error });
            throw error;
          }
        } catch (error) {
          removeIfMade();
          throw error;
        }
        // Linked under its name, the project is whole: the staged name goes, tried twice, as sbd.rs's remove_staged_name.
        for (let attempt = 0; attempt < 2; attempt += 1) {
          try {
            rmSync(staged, { force: true });
            break;
          } catch {
            // Tried again; then the staged name stays beside it, hidden, and the project under its own name is whole.
          }
        }
      },
      async () => {
        try {
          await file.close();
        } finally {
          removeIfMade();
        }
      },
    ),
  );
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
    createWhole: (path, fill) => createWhole(path, fill, machine, drafts, open),
    open: (path) => openFile(path, false, machine, drafts, open),
    // A draft of this driver's, as sbd.rs's copy: named with keepCopy or deleted with dropCopy (D.6b's additions).
    copy: (source, dest) =>
      copyFile(source, dest).then(() => {
        drafts.add(dest);
      }),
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
