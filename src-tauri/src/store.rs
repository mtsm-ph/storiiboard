//! The backup store (D.7 part 4; docs/SBD_FORMAT.md, Folders, sharing and stored files, Backups: the store). A scheduled
//! backup made as a full copy keeps each stored file's bytes once, in `files/<sha-256>` in its backups folder, and is
//! then no longer complete on its own: its `meta` table is renamed `backup_meta`, so no version opens it as a project,
//! and Open backup puts the bytes back (`rebuild`). A clone, a migration backup, a replaced version and a backups folder
//! inside a synced folder never use it (the caller decides: `Partial` carries a store only for those that may).
//!
//! In `files/` the app reads, writes and deletes only names of exactly 64 lowercase hex digits, its own
//! `<sha-256>.partial-<8 hex digits>` (a file being written), `<sha-256>.sweep-<8 hex digits>` (a file the sweep set
//! aside to delete), its `.lock` and `.lock.stale-<8 hex digits>` (a lock set aside to be taken over or let go of); never
//! a link, never anything else. The page never names a path here: every path is the backups folder's own, worked out in
//! Rust.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};

use rusqlite::types::Value;
use rusqlite::{params_from_iter, Connection, OpenFlags, OptionalExtension};
use serde::Serialize;

use crate::backup;
use crate::changes::open_regular;
use crate::sbd::{refuse_misnamed_pictures, sha256_hex, Bound};

/// The store's folder, in the backups folder.
pub const FOLDER: &str = "files";
/// The lock, in the store's folder.
const LOCK: &str = ".lock";
/// A lock older than this is a crash's leftover and is taken over; a store file or a partial written more recently is
/// never deleted.
pub const STALE: Duration = Duration::from_secs(10 * 60);
/// How long a backup waits for the lock before it is made complete instead, this time.
pub const LOCK_WAIT: Duration = Duration::from_secs(10);
/// The largest file kept in the store: Assets' limit, `MAX_PDF_BYTES` (src/core/model/attachment.ts). Open backup reads
/// no larger one, so a row above it (none is written today) stays inline.
pub const MAX_STORED: u64 = 52_428_800;
/// The store's form this version writes and reads (`backup_store`'s `format`).
const FORMAT: i64 = 1;

/// Said when a backup in the store's form is opened directly (Open…, a double-click, the MCP server): the page has it as
/// `error.backupStoreForm`.
pub const STORE_FORM: &str =
    "This is a backup that keeps its files in its Backups folder. Use Open backup… so they are put back.";
/// Said for a `backup_store` whose `format` is above 1 or can't be read (`error.backupNewer`).
pub const NEWER_BACKUP: &str =
    "This backup was made by a newer version of Storiiboard. Update Storiiboard to open it.";
/// Said when a file a fresh backup names is gone from the store and from the project (`error.backupStoreFileGone`).
pub const FILE_GONE: &str =
    "A file this backup keeps in the Backups folder is no longer in the project, so the backup was deleted. The next one is made as usual.";

/// Said when another took the store's lock over while a backup held it (`error.backupStoreLockLost`): the backup stops,
/// and the next is made as usual.
pub const LOCK_LOST: &str =
    "Another backup took over the Backups folder's files while this one was being made, so it stopped. The next one is made as usual.";
/// Said when a link or a folder has a stored file's name once the backup is named (`error.backupStoreNameTaken`).
pub const NAME_TAKEN: &str =
    "Something other than a stored file has a file's name in the Backups folder, so the backup was deleted. The next one keeps that file inside itself.";

/// Said when a backup's own `media_files` can't be read for the rebuild (`error.backupFilesUnreadable`).
pub const FILES_UNREADABLE: &str = "This backup's stored files can't be read.";

/// Whether `name` is a store file's: exactly 64 lowercase hex digits, checked before any file operation.
pub fn is_store_name(name: &str) -> bool {
    name.len() == 64
        && name
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn is_hex8(hex: &str) -> bool {
    hex.len() == 8
        && hex
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// `<sha-256>.partial-<8 hex digits>`: a store file being written.
pub fn is_store_partial(name: &str) -> bool {
    name.split_once(".partial-")
        .is_some_and(|(sha, hex)| is_store_name(sha) && is_hex8(hex))
}

/// `<sha-256>.sweep-<8 hex digits>`: a store file the sweep set aside to delete.
pub fn is_sweep_aside(name: &str) -> bool {
    name.split_once(".sweep-")
        .is_some_and(|(sha, hex)| is_store_name(sha) && is_hex8(hex))
}

/// `.lock.stale-<8 hex digits>`: a lock set aside to be taken over or let go of.
pub fn is_lock_aside(name: &str) -> bool {
    name.strip_prefix(".lock.stale-").is_some_and(is_hex8)
}

/// A folder that is itself a folder: never a link or a junction.
fn real_folder(path: &Path) -> bool {
    fs::symlink_metadata(path)
        .is_ok_and(|meta| meta.file_type().is_dir() && !meta.file_type().is_symlink())
}

/// The store's folder in `backups`, made when it isn't there; None when something else has its name (a file, a link).
pub fn prepare_folder(backups: &Path) -> Option<PathBuf> {
    let files = backups.join(FOLDER);
    match fs::symlink_metadata(&files) {
        Ok(_) if real_folder(&files) => Some(files),
        Ok(_) => None,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            // Only the store's own folder is made, in a backups folder that exists.
            match fs::create_dir(&files) {
                Ok(()) => Some(files),
                Err(error)
                    if error.kind() == io::ErrorKind::AlreadyExists && real_folder(&files) =>
                {
                    Some(files)
                }
                Err(_) => None,
            }
        }
        Err(_) => None,
    }
}

/// The store's folder in `backups` when it is there and a plain folder; never made here.
pub fn existing_folder(backups: &Path) -> Option<PathBuf> {
    let files = backups.join(FOLDER);
    real_folder(&files).then_some(files)
}

/// Whether a backups folder has a store folder: Settings → Backups' line says so.
pub fn in_use(backups: &Path) -> bool {
    real_folder(&backups.join(FOLDER))
}

/// Whether something that isn't a readable file (a folder, a link, a file that can't be read) has the lock's name in a
/// backups folder's store: no backup can take the lock there, so every backup in that folder stays complete, and
/// Settings → Backups says the store is off.
pub fn lock_blocked(backups: &Path) -> bool {
    let files = backups.join(FOLDER);
    let lock = files.join(LOCK);
    real_folder(&files)
        && match fs::symlink_metadata(&lock) {
            Ok(meta) => !meta.file_type().is_file() || lock_bytes(&lock).is_none(),
            Err(_) => false,
        }
}

/// How often a held lock is made fresh by its own thread, whatever its holder is doing (well inside STALE).
pub const HEARTBEAT: Duration = Duration::from_secs(60);
/// A lock dated further ahead than this was dated by a clock that is wrong: it is stale, as an old one is.
const FUTURE: Duration = Duration::from_secs(24 * 60 * 60);

/// Whether a lock (or a lock set aside) is stale: last made fresh more than ten minutes ago, or dated more than a day
/// ahead of this computer's clock. Every lock's time is set by a computer's own clock (`touch`, right after its token is
/// written), so computers that share a backups folder need clocks that agree (docs/SBD_FORMAT.md).
fn lock_stale(meta: &fs::Metadata) -> bool {
    let Ok(at) = meta.modified() else {
        return false;
    };
    match at.elapsed() {
        Ok(age) => age >= STALE,
        Err(ahead) => ahead.duration() > FUTURE,
    }
}

/// `files/.lock`, made with create-new around every write to the store, every sweep and every Open backup's rebuild,
/// holding a random token of its own. Its modified time is set by this computer's clock right after the token is
/// written, refreshed as the work goes on (`refresh`) and by its own thread every minute (HEARTBEAT), so a long step never
/// looks stale; a lock older than ten minutes is a crash's leftover and is taken over. Let go of on drop the way a stale
/// one is taken over: set aside, its token checked, then deleted, or put back if it was another's.
#[derive(Debug)]
pub struct StoreLock {
    path: PathBuf,
    token: Vec<u8>,
    /// Dropped to stop the heartbeat, which is then joined.
    heartbeat: Option<(std::sync::mpsc::Sender<()>, std::thread::JoinHandle<()>)>,
}

/// The lock's raw bytes, read without following a link (a lock is a few bytes: more is never read).
fn lock_bytes(path: &Path) -> Option<Vec<u8>> {
    let (file, _) = open_regular(path).ok()?;
    let mut bytes = Vec::new();
    file.take(256).read_to_end(&mut bytes).ok()?;
    Some(bytes)
}

/// Whether the lock at `path` holds `token`. A first read that finds nothing is tried once more after about 100 ms: a
/// taker setting a stale-looking lock aside to check it puts a live one back at once.
fn holds(path: &Path, token: &[u8]) -> bool {
    match lock_bytes(path) {
        Some(bytes) => bytes == token,
        None => {
            std::thread::sleep(Duration::from_millis(100));
            lock_bytes(path).is_some_and(|bytes| bytes == token)
        }
    }
}

/// Tests only: a hook run with a path.
#[cfg(test)]
pub(crate) type TestHook = Box<dyn FnMut(&Path)>;

#[cfg(test)]
thread_local! {
    /// Tests only: runs in the sweep between setting a file aside and checking the lock, with the store's folder.
    pub(crate) static SWEEP_SET_ASIDE: std::cell::RefCell<Option<TestHook>> =
        const { std::cell::RefCell::new(None) };
}

impl StoreLock {
    /// Takes the lock, waiting at most `wait` for another to let it go; a stale lock is taken over. None when it stayed
    /// held, or when something that isn't a plain file has its name.
    pub fn take(files: &Path, wait: Duration) -> Option<Self> {
        Self::take_beating(files, wait, HEARTBEAT)
    }

    /// `take`, with the heartbeat at `every`.
    pub fn take_beating(files: &Path, wait: Duration, every: Duration) -> Option<Self> {
        let path = files.join(LOCK);
        let token = format!(
            "{}{}{}{}",
            hex8().ok()?,
            hex8().ok()?,
            hex8().ok()?,
            hex8().ok()?
        )
        .into_bytes();
        let started = Instant::now();
        loop {
            match fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&path)
            {
                Ok(mut file) => {
                    let written = file.write_all(&token);
                    drop(file);
                    // A lock it couldn't write its token into is its own still, made just now: let go of at once.
                    if written.is_err() {
                        let _ = fs::remove_file(&path);
                        return None;
                    }
                    let mut lock = Self {
                        path,
                        token,
                        heartbeat: None,
                    };
                    // Dated by this computer's clock, not a file server's.
                    touch(&lock.path);
                    lock.beat(every);
                    return Some(lock);
                }
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
                Err(_) => return None,
            }
            match fs::symlink_metadata(&path) {
                // Let go of meanwhile: tried again at once.
                Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
                Ok(meta) if !meta.file_type().is_file() => return None,
                Ok(meta) if lock_stale(&meta) && take_over(files, &path) => continue,
                _ => {}
            }
            if started.elapsed() >= wait {
                return None;
            }
            std::thread::sleep(Duration::from_millis(50).min(wait));
        }
    }

    /// Starts the thread that makes the lock fresh every `every` until the lock is dropped.
    fn beat(&mut self, every: Duration) {
        let (stop, stopped) = std::sync::mpsc::channel::<()>();
        let (path, token) = (self.path.clone(), self.token.clone());
        let thread = std::thread::spawn(move || {
            while let Err(std::sync::mpsc::RecvTimeoutError::Timeout) = stopped.recv_timeout(every)
            {
                if !holds(&path, &token) {
                    break;
                }
                touch(&path);
            }
        });
        self.heartbeat = Some((stop, thread));
    }

    /// Whether the lock's file still holds this lock's token.
    pub fn still_held(&self) -> bool {
        holds(&self.path, &self.token)
    }

    /// Sets the lock's modified time to now while it is still this lock's, so no one takes it over as stale. False when
    /// it isn't any more.
    pub fn refresh(&self) -> bool {
        if !self.still_held() {
            return false;
        }
        touch(&self.path);
        true
    }

    /// `refresh`, as the store's steps use it: an error in the backup's words once the lock is another's.
    pub fn ensure(&self) -> Result<(), String> {
        if self.refresh() {
            Ok(())
        } else {
            Err(LOCK_LOST.into())
        }
    }
}

/// What a taker saw of a stale lock before setting it aside: its bytes when they could be read, its length and time.
struct Seen {
    bytes: Option<Vec<u8>>,
    len: u64,
    modified: Option<SystemTime>,
}

impl Seen {
    fn of(path: &Path) -> Option<Self> {
        let meta = fs::symlink_metadata(path).ok()?;
        if !meta.file_type().is_file() {
            return None;
        }
        Some(Self {
            bytes: lock_bytes(path),
            len: meta.len(),
            modified: meta.modified().ok(),
        })
    }

    /// The same lock, still stale: its bytes when they were read, else (an old lock that can't be read) its length and
    /// time.
    fn matches(&self, other: &Self, meta: &fs::Metadata) -> bool {
        lock_stale(meta)
            && match (&self.bytes, &other.bytes) {
                (Some(seen), Some(now)) => seen == now,
                (None, None) => {
                    self.len == other.len
                        && self.modified.is_some()
                        && self.modified == other.modified
                }
                _ => false,
            }
    }
}

/// A stale lock taken over: renamed first to a name of this taker's own, so two takers can never both delete it and both
/// make a new one; then checked to be the lock seen and still stale, and only then deleted. A lock that turns out to be
/// another's fresh one is put back (`put_back`). True when the stale lock is gone.
fn take_over(files: &Path, path: &Path) -> bool {
    let Some(seen) = Seen::of(path) else {
        return false;
    };
    let Ok(hex) = hex8() else {
        return false;
    };
    let aside = files.join(format!("{LOCK}.stale-{hex}"));
    if fs::rename(path, &aside).is_err() {
        return false;
    }
    let same = match (Seen::of(&aside), fs::symlink_metadata(&aside)) {
        (Some(now), Ok(meta)) => seen.matches(&now, &meta),
        _ => false,
    };
    if same {
        let _ = fs::remove_file(&aside);
        return true;
    }
    put_back(&aside, path);
    false
}

/// Puts a lock set aside back at `path`, only by an exclusive rename: never over a lock made meanwhile. When one was made
/// meanwhile (or there is no exclusive rename here and something is at `path`), the one set aside is no one's any more and
/// goes only once stale; a live one is never deleted, and an old one is cleaned up with the partials.
fn put_back(aside: &Path, path: &Path) {
    if backup::rename_exclusive(aside, path).is_ok() {
        return;
    }
    let taken = fs::symlink_metadata(path).is_ok();
    let stale = fs::symlink_metadata(aside).is_ok_and(|meta| lock_stale(&meta));
    if taken && stale {
        let _ = fs::remove_file(aside);
    }
}

impl Drop for StoreLock {
    /// Let go of as a stale lock is taken over: set aside, its token checked, then deleted, or put back if it was
    /// another's. Never another holder's lock deleted.
    fn drop(&mut self) {
        if let Some((stop, thread)) = self.heartbeat.take() {
            drop(stop);
            let _ = thread.join();
        }
        let (Some(files), Ok(hex)) = (self.path.parent(), hex8()) else {
            return;
        };
        let aside = files.join(format!("{LOCK}.stale-{hex}"));
        if fs::rename(&self.path, &aside).is_err() {
            return;
        }
        if lock_bytes(&aside).is_some_and(|bytes| bytes == self.token) {
            let _ = fs::remove_file(&aside);
        } else {
            put_back(&aside, &self.path);
        }
    }
}

/// Reads a stored file's bytes from the project by SHA-256 (None when it no longer holds them): the check after naming.
pub type Refill<'a> = dyn FnMut(&str) -> Result<Option<Vec<u8>>, String> + 'a;

/// A store file a backup names: its SHA-256 and its size.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Named {
    pub sha256: String,
    pub bytes: u64,
}

/// What is at a store file's name.
#[derive(Debug, PartialEq)]
enum Held {
    /// The file, its size and its SHA-256 checked.
    Good,
    Absent,
    /// Another size, or bytes that don't check: replaced.
    Damaged,
    /// A link or a folder at the name, looked at without following it: never touched.
    Untouchable,
    /// A file whose open or read was refused just now (a sharing violation, an antivirus holding it): never touched,
    /// and counted as unwritten, so a conversion that stored nothing for it is tried again.
    Refused,
}

fn held(files: &Path, sha: &str, size: u64) -> Held {
    let path = files.join(sha);
    match open_store_file(&path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Held::Absent,
        // Only an entry definitely not a plain file is Untouchable; any other refusal may go another way later.
        Err(_) => match fs::symlink_metadata(&path) {
            Ok(meta) if !meta.file_type().is_file() => Held::Untouchable,
            _ => Held::Refused,
        },
        Ok((file, meta)) => {
            if meta.len() != size {
                return Held::Damaged;
            }
            let mut bytes = Vec::new();
            match file.take(size + 1).read_to_end(&mut bytes) {
                Ok(_) if sha256_hex(&bytes).as_deref() == Some(sha) => Held::Good,
                Ok(_) => Held::Damaged,
                Err(_) => Held::Refused,
            }
        }
    }
}

/// `open_regular` of a store file; under `OPEN_REFUSED` (tests only) a file there is refused, as a sharing violation is.
fn open_store_file(path: &Path) -> io::Result<(fs::File, fs::Metadata)> {
    #[cfg(test)]
    if OPEN_REFUSED.with(std::cell::Cell::get) && path.exists() {
        return Err(io::Error::from(io::ErrorKind::PermissionDenied));
    }
    open_regular(path)
}

/// Sets a store file's modified time to now, so the sweep keeps it for ten minutes. Best effort, without following a
/// link: on Windows the handle is opened for its attributes alone, on the link itself if one were put there.
fn touch(path: &Path) {
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES, FILE_WRITE_ATTRIBUTES,
        };
        // Read attributes too: the check that it is a file reads them.
        if let Ok(file) = fs::OpenOptions::new()
            .access_mode(FILE_READ_ATTRIBUTES | FILE_WRITE_ATTRIBUTES)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path)
        {
            if file.metadata().is_ok_and(|meta| meta.file_type().is_file()) {
                let _ = file.set_modified(SystemTime::now());
            }
        }
    }
    #[cfg(not(windows))]
    {
        // The owner may set a file's times through a handle opened for reading.
        if let Ok((file, _)) = open_regular(path) {
            let _ = file.set_modified(SystemTime::now());
        }
    }
}

/// 8 hex digits from the system's random source, for a partial's name.
fn hex8() -> io::Result<String> {
    use ring::rand::SecureRandom;
    let mut bytes = [0u8; 4];
    ring::rand::SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| io::Error::other("no random number"))?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

/// Writes a store file through `<sha-256>.partial-<8 hex digits>`, synced, then renamed into place: never over a file
/// unless `replace` (a damaged one, the only file ever replaced: content-addressed, so the new bytes are the right ones).
fn write_store_file(files: &Path, sha: &str, bytes: &[u8], replace: bool) -> Result<(), String> {
    // Only a store name is ever written: every caller has checked it (is_store_name) before reading the row.
    debug_assert!(is_store_name(sha));
    #[cfg(test)]
    if WRITES_FAIL.with(std::cell::Cell::get) {
        return Err("refused by a test".into());
    }
    let partial = files.join(format!("{sha}.partial-{}", hex8().map_err(text)?));
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&partial)
        .map_err(text)?;
    let written = file.write_all(bytes).and_then(|()| file.sync_all());
    drop(file);
    let target = files.join(sha);
    let renamed = written.map_err(text).and_then(|()| {
        if replace {
            fs::rename(&partial, &target).map_err(text)
        } else {
            backup::rename_new(&partial, &target)
        }
    });
    if renamed.is_err() {
        let _ = fs::remove_file(&partial);
    }
    renamed
}

/// Deletes what a crash left: `<sha-256>.partial-<8 hex digits>` and `<sha-256>.sweep-<8 hex digits>` files not written
/// in the last ten minutes, and `.lock.stale-<8 hex digits>` locks set aside that are stale.
fn remove_stale_partials(files: &Path) {
    let Ok(entries) = fs::read_dir(files) else {
        return;
    };
    for name in entries.filter_map(|entry| entry.ok()?.file_name().into_string().ok()) {
        let path = files.join(&name);
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if !meta.file_type().is_file() {
            continue;
        }
        let old = if is_store_partial(&name) || is_sweep_aside(&name) {
            !backup::written_within(&path, STALE)
        } else {
            is_lock_aside(&name) && lock_stale(&meta)
        };
        if old {
            let _ = fs::remove_file(path);
        }
    }
}

pub(crate) fn has_table(conn: &Connection, name: &str) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1)",
        [name],
        |row| row.get(0),
    )
}

/// Whether a backup copy can take the store's form: a project's, with `meta` and `media_files` (a file only this
/// module's tests make has neither).
pub fn can_take_form(conn: &Connection) -> bool {
    has_table(conn, "meta").unwrap_or(false) && has_table(conn, "media_files").unwrap_or(false)
}

/// Whether a backup copy has a row the store could keep. One with none stays complete, and no `files/` is made for it.
pub fn has_files_to_store(conn: &Connection) -> bool {
    files_to_store(conn).unwrap_or(false)
}

fn files_to_store(conn: &Connection) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM media_files WHERE byte_size > 0 AND byte_size <= ?1 AND length(bytes) = byte_size)",
        [MAX_STORED as i64],
        |row| row.get(0),
    )
}

/// `can_take_form` and `has_files_to_store` for a conversion, with a read that failed kept apart: Ok(false) only when
/// the backup definitely has no row to store; an error is no answer, and the conversion is tried again.
fn has_rows_to_store(conn: &Connection) -> rusqlite::Result<bool> {
    #[cfg(test)]
    if READ_FAILS.with(std::cell::Cell::get) {
        return Err(rusqlite::Error::SqliteFailure(
            rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_IOERR),
            None,
        ));
    }
    Ok(has_table(conn, "meta")? && has_table(conn, "media_files")? && files_to_store(conn)?)
}

/// Syncs the store's folder once after the store step, so the names of the files just written are on disk before the
/// backup that names them is. macOS and Linux; Windows has no handle on a folder to sync, and its renames are durable
/// with the file's own sync.
pub fn sync_folder(files: &Path) {
    #[cfg(unix)]
    {
        if let Ok(folder) = fs::File::open(files) {
            let _ = folder.sync_all();
        }
    }
    #[cfg(not(unix))]
    {
        let _ = files;
    }
}

/// Step 2 of a store backup, on the copy's own connection, under the lock: each `media_files` row with bytes, by itself,
/// checked against its name; reused from the store when the file there checks (its time then set to now), else written
/// there; then its bytes made an empty blob by this fixed statement, never the page's door. A row whose bytes don't match
/// its name, of another length than its `byte_size`, above MAX_STORED, or whose store name is held by a link, stays inline.
/// Returns what the backup now names.
pub fn put_files(conn: &Connection, files: &Path, lock: &StoreLock) -> Result<Vec<Named>, String> {
    put_files_counted(conn, files, lock).map(|(named, _)| named)
}

/// `put_files`, also counting the rows that stayed inline only because their file couldn't be written to the store (a
/// full disk, a refused write) or the file there couldn't be opened or read just now (`Held::Refused`): a conversion
/// that stored nothing for that reason is tried again.
fn put_files_counted(
    conn: &Connection,
    files: &Path,
    lock: &StoreLock,
) -> Result<(Vec<Named>, usize), String> {
    // Partials a crash left: deleted here, at the start of the next store step, under the lock.
    remove_stale_partials(files);
    let rows: Vec<(String, String, i64)> = {
        let mut statement = conn
            .prepare(
                "SELECT id, sha256, byte_size FROM media_files WHERE byte_size > 0 AND byte_size <= ?1 AND length(bytes) = byte_size",
            )
            .map_err(text)?;
        let rows = statement
            .query_map([MAX_STORED as i64], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?))
            })
            .map_err(text)?;
        rows.collect::<Result<_, _>>().map_err(text)?
    };
    let mut named = Vec::new();
    let mut unwritten = 0;
    for (id, sha, size) in rows {
        let size = size as u64;
        if !is_store_name(&sha) {
            continue;
        }
        // Kept fresh file by file, so a long store step is never taken for a crash's leftover.
        lock.ensure()?;
        let bytes: Vec<u8> = conn
            .query_row(
                "SELECT bytes FROM media_files WHERE id = ?1",
                [&id],
                |row| row.get(0),
            )
            .map_err(text)?;
        // A file damaged before: kept inline in this backup, as it is.
        if sha256_hex(&bytes).as_deref() != Some(sha.as_str()) {
            continue;
        }
        let state = held(files, &sha, size);
        let writes = matches!(state, Held::Absent | Held::Damaged | Held::Refused);
        let stored = match state {
            Held::Good => {
                touch(&files.join(&sha));
                true
            }
            Held::Absent => {
                write_store_file(files, &sha, &bytes, false).is_ok()
                    || held(files, &sha, size) == Held::Good
            }
            Held::Damaged => write_store_file(files, &sha, &bytes, true).is_ok(),
            Held::Untouchable | Held::Refused => false,
        };
        if !stored {
            unwritten += usize::from(writes);
            continue;
        }
        conn.execute("UPDATE media_files SET bytes = x'' WHERE id = ?1", [&id])
            .map_err(text)?;
        named.push(Named {
            sha256: sha,
            bytes: size,
        });
    }
    Ok((named, unwritten))
}

/// Steps 3 and 4 of a store backup: `meta` renamed `backup_meta`, which gains `backup_store` = `{"format":1}`, then the
/// copy vacuumed in place, so it takes only what its records and History take.
pub fn take_form(conn: &Connection, lock: &StoreLock) -> Result<(), String> {
    conn.execute_batch("ALTER TABLE meta RENAME TO backup_meta")
        .map_err(text)?;
    let at: String = conn
        .query_row("SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now')", [], |row| {
            row.get(0)
        })
        .map_err(text)?;
    conn.execute(
        "INSERT INTO backup_meta (id, key, value, created_at, updated_at) VALUES (?1, 'backup_store', ?2, ?3, ?3)",
        rusqlite::params![backup::fresh_file_id()?, format!("{{\"format\":{FORMAT}}}"), at],
    )
    .map_err(text)?;
    lock.ensure()?;
    conn.execute_batch("VACUUM").map_err(text)
}

/// Checked once the backup has its name, still under the lock: every store file it names is there with its size. One
/// that isn't is written again from the project's own row (`refill`, by SHA-256); one the project no longer holds fails
/// the backup, which the caller then deletes.
pub fn check_named(
    files: &Path,
    named: &[Named],
    lock: &StoreLock,
    refill: &mut Refill<'_>,
) -> Result<(), String> {
    lock.ensure()?;
    for file in named {
        let path = files.join(&file.sha256);
        let meta = fs::symlink_metadata(&path);
        if meta
            .as_ref()
            .is_ok_and(|meta| meta.file_type().is_file() && meta.len() == file.bytes)
        {
            continue;
        }
        // A link or a folder put at the name is never touched: the backup can't count on it.
        if meta.as_ref().is_ok_and(|meta| !meta.file_type().is_file()) {
            return Err(NAME_TAKEN.into());
        }
        let replace = meta.is_ok();
        lock.ensure()?;
        match refill(&file.sha256)? {
            Some(bytes)
                if bytes.len() as u64 == file.bytes
                    && sha256_hex(&bytes).as_deref() == Some(file.sha256.as_str()) =>
            {
                write_store_file(files, &file.sha256, &bytes, replace)?;
            }
            _ => return Err(FILE_GONE.into()),
        }
    }
    Ok(())
}

/// How a conversion of the earlier whole copy into the store's form ended (`convert`; docs/SBD_FORMAT.md, "Backups: the
/// one complete copy", To build: the conversion and its gates). Only `Done` and `CheckFailed` changed the backup; every
/// other ending left it as it was, complete and marked, with its partial deleted.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Converted {
    /// In the store's form under its own name, every file it names checked after the rename.
    Done,
    /// Definitely nothing to store: the source has no row the store could keep, or every such row's name in `files/` is
    /// held by a link or a folder. It stays complete, an ordinary backup. Rows left inline only because a write failed
    /// or a store file was refused just now end `Failed` instead.
    Nothing,
    /// The fresh gate didn't hold: the newer copy no longer reads as complete and marked under its own name, or isn't
    /// newer by the shared order. The source stays complete and marked.
    Superseded,
    /// A Mac clone that still shares blocks with the project (`own_bytes` smaller than its length): never converted.
    Shared,
    /// The store's lock stayed held (or its folder can't be used), or `stop` was set between two steps before the
    /// rename (the app quitting, or the project closing): tried again at a later prune.
    Held,
    /// A file the converted copy names wasn't in `files/` with its size before the rename.
    Missing,
    /// `backup::replace_with` refused: the source changed, or is gone, since the conversion started.
    Refused,
    /// Renamed, then the check after naming failed: the backup stays in the store's form (never deleted), and is never
    /// tried again in this run.
    CheckFailed(String),
    /// The source is gone, already in the store's form, or no longer marked: nothing to convert, ever.
    Gone,
    /// The source's form couldn't be read just now: never converted in that pass.
    Unread,
    /// Any other error on the way (a read, a write, a sync, the store's lock lost).
    Failed(String),
}

impl Converted {
    /// Whether this ending counts as one of the source's tries (at most 3 in a run): an ending that may go another way at
    /// a later prune. Every other ending drops the source from the run's memory at once.
    pub fn is_try(&self) -> bool {
        matches!(
            self,
            Converted::Held
                | Converted::Missing
                | Converted::Refused
                | Converted::Unread
                | Converted::Failed(_)
        )
    }
}

/// The steps of a conversion a test can stop at (`CONVERT_STEP`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Step {
    /// As `convert` begins, before anything is looked at or opened.
    Begin,
    /// Every gate before the copy held and the store's lock is taken; nothing copied yet.
    Gated,
    /// The source copied into the partial, its connection closed.
    Copied,
    /// The mark deleted on the partial's connection.
    Unmarked,
    /// The stored files put in `files/` and emptied in the partial.
    FilesPut,
    /// `meta` renamed `backup_meta`, the partial vacuumed, `files/` synced.
    FormTaken,
    /// The partial's connection closed and the partial synced.
    Synced,
    /// The fresh gate read again; just before `replace_with`.
    BeforeRename,
    /// Just after the rename, before the check after naming.
    Renamed,
}

/// How long a conversion waits for the store's lock, and how often it touches its partial.
#[derive(Debug, Clone, Copy)]
pub struct Waits {
    pub lock: Duration,
    pub touch: Duration,
}

impl Waits {
    /// The app's: as a backup's store step waits (`LOCK_WAIT`), and a touch a minute (`backup::KEEP_FRESH`).
    pub const APP: Waits = Waits {
        lock: LOCK_WAIT,
        touch: backup::KEEP_FRESH,
    };
}

/// Tests only: what `CONVERT_STEP` runs.
#[cfg(test)]
pub(crate) type StepHook = Box<dyn FnMut(Step, &Path) -> bool>;

#[cfg(test)]
thread_local! {
    /// Tests only: runs at each `Step` of a conversion with the backup's path (`Begin`, `Gated`, `Renamed`) or its
    /// partial's (the rest); true stops the conversion there, as a kill would, though its partial is then deleted.
    pub(crate) static CONVERT_STEP: std::cell::RefCell<Option<StepHook>> =
        const { std::cell::RefCell::new(None) };
    /// Tests only: set, the source reads as a Mac clone that still shares blocks with the project.
    pub(crate) static SHARED: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    /// Tests only: set, a conversion's read of whether the source has rows to store fails, as a busy or refused read.
    pub(crate) static READ_FAILS: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    /// Tests only: set, every open of a store file that is there is refused, as a sharing violation (an antivirus).
    pub(crate) static OPEN_REFUSED: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    /// Tests only: set, every write of a store file fails, as on a full disk.
    pub(crate) static WRITES_FAIL: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

/// Runs the test hook for `step`; Err when a test stops the conversion there. Always Ok in the app.
fn reached(step: Step, path: &Path) -> Result<(), Converted> {
    #[cfg(test)]
    if CONVERT_STEP.with(|hook| {
        hook.borrow_mut()
            .as_mut()
            .is_some_and(|hook| hook(step, path))
    }) {
        return Err(Converted::Failed("stopped by a test".into()));
    }
    let _ = (step, path);
    Ok(())
}

/// `reached`, then `stop`: in the app, the project's `stopping` flag, set when the app quits (`close_all`) or the project
/// closes (`close`, a project switch among them). Set, the conversion ends here as `Held` (a try). Read only at the steps
/// before the rename, never after it.
fn between(step: Step, path: &Path, stop: &dyn Fn() -> bool) -> Result<(), Converted> {
    reached(step, path)?;
    if stop() {
        return Err(Converted::Held);
    }
    Ok(())
}

fn file_name(path: &Path) -> Option<&str> {
    path.file_name().and_then(|name| name.to_str())
}

/// The fresh gate (read from the files, never from cached forms): `newer` reads as complete and is marked under its own
/// name, and is newer than the source `name` by the shared order. `Superseded` only for a definite answer (not newer,
/// gone, not a plain file, read as anything but marked); a newer copy that couldn't be read just now is `Unread`, a try.
fn newer_still_complete(
    newer: &Path,
    newer_name: &str,
    name: &str,
    stem: &str,
) -> Result<(), Converted> {
    if !crate::sbd::backup_order(stem, newer_name, name).is_gt() {
        return Err(Converted::Superseded);
    }
    match fs::symlink_metadata(newer) {
        Ok(meta) if meta.file_type().is_file() => {}
        Ok(_) => return Err(Converted::Superseded),
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Err(Converted::Superseded),
        Err(_) => return Err(Converted::Unread),
    }
    match backup::read_form(newer, newer_name) {
        backup::Form::Marked => Ok(()),
        backup::Form::Unknown => Err(Converted::Unread),
        backup::Form::Store | backup::Form::Complete | backup::Form::Other => {
            Err(Converted::Superseded)
        }
    }
}

/// Whether the backup is a Mac clone still sharing blocks with the project: the space it alone takes is less than its
/// length. Elsewhere the two are equal.
fn shares_blocks(path: &Path, len: u64) -> bool {
    #[cfg(test)]
    if SHARED.with(std::cell::Cell::get) {
        return true;
    }
    backup::own_bytes(path).is_ok_and(|own| own < len)
}

/// A conversion's partial until it takes the backup's name: deleted on every other ending.
struct Unnamed {
    path: PathBuf,
    named: bool,
}

impl Drop for Unnamed {
    fn drop(&mut self) {
        if !self.named {
            let _ = fs::remove_file(&self.path);
        }
    }
}

/// The conversion of one earlier whole copy `backup` into the store's form (docs/SBD_FORMAT.md, "Backups: the one
/// complete copy", To build: the conversion and its gates), `newer` being the marked copy this run named after it, both
/// this project's (`stem`) in one backups folder. Off the project's lock: it opens backups. In this order: the source
/// looked at (a plain file, its size and modified time kept for `replace_with`) and its form read (marked, else
/// `Gone` or `Unread`); opened read-only, it must have a row to store (`Nothing`); the fresh gate (`Superseded`); a Mac
/// clone (`Shared`); the store's lock (`Held`), held from here until the check after the rename. Then the source is
/// copied with SQLite's backup API into its `.partial` (no journal, no syncs) and closed; on the partial's connection
/// the mark is deleted, its own `file_id` kept, the files put in the store, `meta` renamed and the copy vacuumed;
/// `files/` synced, the partial closed and synced; every file it names checked present with its size, with no refill
/// (`Missing`); the lock made fresh; the fresh gate again; `replace_with` (`Refused`); then `check_named` with the
/// project's `refill` (`CheckFailed`, the backup kept in the store's form). The partial is touched every `waits.touch`
/// from a thread of its own until just before the rename, so the leftover cleanup never takes it; on every ending
/// short of the rename it is deleted. `stop` (in the app the project's `stopping`, set by a quit or by the project's
/// close) is read at `Begin`, `Gated`, `Copied`, `Unmarked`, `FilesPut`, `FormTaken`, `Synced` and `BeforeRename`, and
/// ends it as `Held`; never after the rename. The converted partial is read back (`quick_check`) before it replaces the
/// backup.
pub fn convert(
    backup: &Path,
    newer: &Path,
    stem: &str,
    waits: Waits,
    stop: &dyn Fn() -> bool,
    refill: &mut Refill<'_>,
) -> Converted {
    if let Err(stopped) = between(Step::Begin, backup, stop) {
        return stopped;
    }
    let (Some(backups), Some(name), Some(newer_name)) =
        (backup.parent(), file_name(backup), file_name(newer))
    else {
        return Converted::Gone;
    };
    if newer.parent() != Some(backups)
        || !crate::sbd::is_backup_name(stem, name)
        || !crate::sbd::is_backup_name(stem, newer_name)
    {
        return Converted::Gone;
    }
    // The source as the conversion starts, looked at without following a link: `replace_with` checks the same again
    // just before the rename.
    let meta = match fs::symlink_metadata(backup) {
        Ok(meta) if meta.file_type().is_file() => meta,
        Ok(_) => return Converted::Gone,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Converted::Gone,
        Err(_) => return Converted::Unread,
    };
    let (size, Ok(modified)) = (meta.len(), meta.modified()) else {
        return Converted::Unread;
    };
    match backup::read_form(backup, name) {
        backup::Form::Marked => {}
        backup::Form::Unknown => return Converted::Unread,
        backup::Form::Store | backup::Form::Complete | backup::Form::Other => {
            return Converted::Gone
        }
    }
    let Ok(source) = Connection::open_with_flags(
        backup,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    ) else {
        return Converted::Unread;
    };
    // A read that fails just now (busy, locked, refused) is no answer on whether it has rows to store.
    if source.busy_timeout(Duration::from_secs(1)).is_err()
        || source.pragma_update(None, "trusted_schema", "OFF").is_err()
        || source
            .query_row("SELECT count(*) FROM sqlite_master", [], |row| {
                row.get::<_, i64>(0)
            })
            .is_err()
    {
        return Converted::Unread;
    }
    // A backup is a file in the backups folder, which someone could drop there or a synced folder carry: the writes to
    // its partial would run a trigger (or a view's) it holds. Only tables and indexes are ever converted; anything else
    // is never ours, so it ends as a source not in the marked form does.
    match source.query_row(
        "SELECT count(*) FROM sqlite_master WHERE type IS NULL OR lower(type) NOT IN ('table', 'index')",
        [],
        |row| row.get::<_, i64>(0),
    ) {
        Ok(0) => {}
        Ok(_) => return Converted::Gone,
        Err(_) => return Converted::Unread,
    }
    match has_rows_to_store(&source) {
        Ok(true) => {}
        Ok(false) => return Converted::Nothing,
        Err(_) => return Converted::Unread,
    }
    if let Err(ended) = newer_still_complete(newer, newer_name, name, stem) {
        return ended;
    }
    if shares_blocks(backup, size) {
        return Converted::Shared;
    }
    let Some(files) = prepare_folder(backups) else {
        return Converted::Held;
    };
    let Some(lock) = StoreLock::take(&files, waits.lock) else {
        return Converted::Held;
    };
    if let Err(stopped) = between(Step::Gated, backup, stop) {
        return stopped;
    }
    let partial = backup::partial_path(backup);
    // One written in the last ten minutes may be an earlier conversion still at work: left alone.
    if backup::recently_written(&partial) {
        return Converted::Failed("A backup with that name is still being written.".into());
    }
    let _ = fs::remove_file(&partial);
    // Made new here, refusing a file that appeared since, before SQLite opens it as an empty database.
    if let Err(error) = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&partial)
    {
        return Converted::Failed(text(error));
    }
    let mut unnamed = Unnamed {
        path: partial.clone(),
        named: false,
    };
    // Declared after `unnamed`, so it stops before the partial is deleted.
    let mut keep_fresh = backup::KeepFresh::start(&partial, waits.touch);
    let named = match write_converted(source, &partial, &files, &lock, stop) {
        Ok(named) => named,
        Err(ended) => return ended,
    };
    if let Err(ended) = newer_still_complete(newer, newer_name, name, stem) {
        return ended;
    }
    if let Err(stopped) = between(Step::BeforeRename, &partial, stop) {
        return stopped;
    }
    keep_fresh.stop();
    // Made fresh once more just before the rename, as a store backup's is: lost to another, nothing is renamed.
    if let Err(error) = lock.ensure() {
        return Converted::Failed(error);
    }
    if backup::replace_with(&partial, backup, size, modified).is_err() {
        return Converted::Refused;
    }
    unnamed.named = true;
    if let Err(stopped) = reached(Step::Renamed, backup) {
        return stopped;
    }
    // Checked after naming, still under the lock, as a store backup is; a failure never deletes it.
    let checked = check_named(&files, &named, &lock, refill);
    drop(lock);
    match checked {
        Ok(()) => Converted::Done,
        Err(error) => Converted::CheckFailed(error),
    }
}

/// `convert`'s writes to its partial, under the store's lock: the copy, the mark deleted, the store step, the syncs, the
/// partial read back, and every named file checked present. Returns what the converted copy names.
fn write_converted(
    source: Connection,
    partial: &Path,
    files: &Path,
    lock: &StoreLock,
    stop: &dyn Fn() -> bool,
) -> Result<Vec<Named>, Converted> {
    let failed = Converted::Failed;
    // Never creates: the partial was made just before, and one gone meanwhile fails here.
    let dest = Connection::open_with_flags(
        partial,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|error| failed(text(error)))?;
    // Checked trigger-free before the copy; this too, so nothing in the schema runs a function of its own.
    dest.pragma_update(None, "trusted_schema", "OFF")
        .map_err(|error| failed(text(error)))?;
    // No journal (a `-journal` beside the partial would be a file the leftover cleanup doesn't know) and no syncs while
    // it is written: it is synced once, whole.
    dest.pragma_update_and_check(None, "journal_mode", "OFF", |row| row.get::<_, String>(0))
        .map_err(|error| failed(text(error)))?;
    dest.pragma_update(None, "synchronous", "OFF")
        .map_err(|error| failed(text(error)))?;
    let copied = backup::copy_all(&source, &dest);
    // The source is closed as soon as it is copied, long before the rename.
    drop(source);
    copied.map_err(failed)?;
    // The source was checked before the copy; the partial is checked too, so a backup replaced meanwhile by a file
    // holding a trigger or a view never becomes the converted backup.
    if crate::sbd::holds_foreign_schema(&dest).map_err(|error| failed(text(error)))? {
        return Err(failed("the backup holds a trigger or a view".into()));
    }
    between(Step::Copied, partial, stop)?;
    backup::remove_mark(&dest).map_err(failed)?;
    between(Step::Unmarked, partial, stop)?;
    let (named, unwritten) = put_files_counted(&dest, files, lock).map_err(failed)?;
    if named.is_empty() {
        // Nothing stored because writes failed (a full disk) or a file there was refused just now is tried again;
        // nothing the store could keep is final.
        if unwritten > 0 {
            return Err(failed("no store file could be written or read".into()));
        }
        return Err(Converted::Nothing);
    }
    between(Step::FilesPut, partial, stop)?;
    take_form(&dest, lock).map_err(failed)?;
    sync_folder(files);
    between(Step::FormTaken, partial, stop)?;
    dest.close().map_err(|(_, error)| failed(text(error)))?;
    // Opened for writing, as Windows needs to flush a file; never created.
    fs::OpenOptions::new()
        .write(true)
        .open(partial)
        .and_then(|file| file.sync_all())
        .map_err(|error| failed(text(error)))?;
    between(Step::Synced, partial, stop)?;
    // Read back, closed and synced, before it can replace the backup: damage on the way ends it here.
    quick_check(partial).map_err(failed)?;
    // Every file it names in `files/` with its size, before the rename and with no refill.
    for file in &named {
        let there = fs::symlink_metadata(files.join(&file.sha256))
            .is_ok_and(|meta| meta.file_type().is_file() && meta.len() == file.bytes);
        if !there {
            return Err(Converted::Missing);
        }
    }
    lock.ensure().map_err(failed)?;
    Ok(named)
}

/// SQLite's `quick_check` of the file at `path`, opened read-only: Ok only when it answers `ok` alone.
fn quick_check(path: &Path) -> Result<(), String> {
    let conn = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(text)?;
    // Untrusted before its first read, as every connection to a project-shaped file.
    conn.pragma_update(None, "trusted_schema", "OFF")
        .map_err(text)?;
    let found: Vec<String> = conn
        .prepare("PRAGMA quick_check")
        .and_then(|mut statement| {
            statement
                .query_map([], |row| row.get::<_, String>(0))?
                .collect::<rusqlite::Result<_>>()
        })
        .map_err(text)?;
    if found != ["ok"] {
        return Err(format!("quick_check: {}", found.join("; ")));
    }
    Ok(())
}

/// A file's form, read before its schema.
#[derive(Debug, PartialEq, Eq)]
pub enum Form {
    /// A project, or a complete backup: it has no `backup_meta`.
    Complete,
    /// A backup in the store's form this version reads.
    Store,
    /// A `backup_store` whose `format` is above 1, or that can't be read.
    Newer,
}

pub fn form(conn: &Connection) -> rusqlite::Result<Form> {
    if !has_table(conn, "backup_meta")? {
        return Ok(Form::Complete);
    }
    let value: Option<Option<String>> = conn
        .query_row(
            "SELECT value FROM backup_meta WHERE key = 'backup_store'",
            [],
            |row| row.get(0),
        )
        .optional()
        .or_else(|_| Ok::<_, rusqlite::Error>(Some(None)))?;
    let format = value
        .flatten()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
        .and_then(|json| json.get("format").and_then(serde_json::Value::as_i64));
    Ok(if format == Some(FORMAT) {
        Form::Store
    } else {
        Form::Newer
    })
}

/// The refusal for a file in a backup's form, in the words the page has: None for a project.
pub fn refusal(conn: &Connection) -> Option<&'static str> {
    match form(conn) {
        Ok(Form::Store) => Some(STORE_FORM),
        Ok(Form::Newer) => Some(NEWER_BACKUP),
        // A file SQLite can't read is refused later, in the open's own words.
        Ok(Form::Complete) | Err(_) => None,
    }
}

/// What Open backup's rebuild did: how many files the backup kept in the store, and the SHA-256 of each that wasn't
/// found there (missing, of another size, or damaged), whose rows the copy no longer holds.
#[derive(Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Rebuilt {
    pub stored_files: usize,
    pub not_found: Vec<String>,
}

/// A stored file's bytes for Open backup: a regular file of exactly `size` bytes, at most MAX_STORED, whose SHA-256 is
/// its name; None for anything else.
fn read_stored(files: &Path, sha: &str, size: u64) -> Option<Vec<u8>> {
    if size > MAX_STORED || !is_store_name(sha) {
        return None;
    }
    let (file, meta) = open_regular(&files.join(sha)).ok()?;
    if meta.len() != size {
        return None;
    }
    let mut bytes = Vec::with_capacity(size as usize);
    file.take(size + 1).read_to_end(&mut bytes).ok()?;
    (bytes.len() as u64 == size && sha256_hex(&bytes).as_deref() == Some(sha)).then_some(bytes)
}

fn columns(conn: &Connection, table: &str) -> Result<Vec<String>, String> {
    let mut statement = conn
        .prepare(&format!("SELECT name FROM pragma_table_info('{table}')"))
        .map_err(text)?;
    let names = statement
        .query_map([], |row| row.get(0))
        .map_err(text)?
        .collect::<Result<Vec<String>, _>>()
        .map_err(text);
    names
}

fn rows_of(
    conn: &Connection,
    sql: &str,
    key: &str,
    width: usize,
) -> Result<Vec<Vec<Value>>, String> {
    let mut statement = conn.prepare(sql).map_err(text)?;
    let rows = statement
        .query_map([key], |row| {
            (0..width)
                .map(|i| row.get::<_, Value>(i))
                .collect::<Result<Vec<_>, _>>()
        })
        .map_err(text)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(text);
    rows
}

fn insert_sql(table: &str, columns: &[String]) -> String {
    let names: Vec<String> = columns.iter().map(|c| format!("\"{c}\"")).collect();
    let marks = vec!["?"; columns.len()].join(", ");
    format!(
        "INSERT INTO \"{table}\" ({}) VALUES ({marks})",
        names.join(", ")
    )
}

/// Open backup's rebuild, on the hidden draft's own connection (a VACUUM INTO copy of a backup in the store's form):
/// each stored file read from `files` beside the backup that was opened, its row's thumbnails taken out, the row deleted
/// and inserted again with its bytes at the import's door (which checks each one against its name), and the thumbnails
/// put back, since a thumbnail must name a row. A row whose file is missing, of another size or damaged is deleted with
/// its thumbnails, so no row in the copy is ever empty. Then `backup_meta` becomes `meta` without `backup_store`; the
/// page gives the draft its own `file_id` (D.6b's additions) before it is named. The caller holds the store's lock from
/// before its VACUUM INTO until this ends, when it could take it; it is kept fresh file by file here.
pub fn rebuild(
    conn: &Connection,
    files: &Path,
    lock: Option<&StoreLock>,
) -> Result<Rebuilt, String> {
    let usable = real_folder(files);
    let rows: Vec<(String, String, i64)> = {
        let mut statement = conn
            .prepare("SELECT id, sha256, byte_size FROM media_files WHERE byte_size > 0 AND length(bytes) = 0")
            .map_err(text)?;
        let rows = statement
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
            .map_err(text)?;
        rows.collect::<Result<_, _>>().map_err(text)?
    };
    let media_columns = columns(conn, "media_files")?;
    let bytes_at = media_columns
        .iter()
        .position(|c| c == "bytes")
        .ok_or(FILES_UNREADABLE)?;
    let thumbnails = has_table(conn, "thumbnails").map_err(text)?;
    let thumb_columns = if thumbnails {
        columns(conn, "thumbnails")?
    } else {
        Vec::new()
    };
    let mut rebuilt = Rebuilt {
        stored_files: rows.len(),
        not_found: Vec::new(),
    };
    conn.execute_batch("BEGIN").map_err(text)?;
    for (id, sha, size) in rows {
        if let Some(lock) = lock {
            lock.refresh();
        }
        let bytes = if usable {
            read_stored(files, &sha, size.max(0) as u64)
        } else {
            None
        };
        let mut statements: Vec<Bound> = Vec::new();
        let thumbs = if thumbnails {
            rows_of(
                conn,
                "SELECT * FROM thumbnails WHERE sha256 = ?1",
                &sha,
                thumb_columns.len(),
            )?
        } else {
            Vec::new()
        };
        if thumbnails {
            statements.push((
                "DELETE FROM \"thumbnails\" WHERE sha256 = ?".into(),
                vec![Value::Text(sha.clone())],
            ));
        }
        let mut row = rows_of(
            conn,
            "SELECT * FROM media_files WHERE id = ?1",
            &id,
            media_columns.len(),
        )?
        .pop()
        .ok_or(FILES_UNREADABLE)?;
        statements.push((
            "DELETE FROM \"media_files\" WHERE id = ?".into(),
            vec![Value::Text(id.clone())],
        ));
        match bytes {
            Some(bytes) => {
                row[bytes_at] = Value::Blob(bytes);
                statements.push((insert_sql("media_files", &media_columns), row));
                for thumb in thumbs {
                    statements.push((insert_sql("thumbnails", &thumb_columns), thumb));
                }
            }
            None => rebuilt.not_found.push(sha),
        }
        refuse_misnamed_pictures(&statements)?;
        for (sql, params) in &statements {
            conn.execute(sql, params_from_iter(params.iter()))
                .map_err(text)?;
        }
    }
    conn.execute_batch(
        "ALTER TABLE backup_meta RENAME TO meta; DELETE FROM meta WHERE key = 'backup_store'; COMMIT",
    )
    .map_err(text)?;
    Ok(rebuilt)
}

/// What a backup names in the store, read only; an error for one that can't be read (or a link, never followed), or
/// in a form this version doesn't know. A complete backup names nothing.
pub fn named_by(path: &Path) -> Result<Vec<Named>, String> {
    if !fs::symlink_metadata(path).is_ok_and(|meta| meta.file_type().is_file()) {
        return Err("not a plain file".into());
    }
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(text)?;
    // Untrusted before the first read (S1.2): read only, so no trigger runs, and no schema object may call a function
    // SQLite doesn't mark safe.
    conn.pragma_update(None, "trusted_schema", "OFF")
        .map_err(text)?;
    match form(&conn).map_err(text)? {
        Form::Complete => Ok(Vec::new()),
        Form::Newer => Err(NEWER_BACKUP.into()),
        Form::Store => {
            let mut statement = conn
                .prepare("SELECT sha256, byte_size FROM media_files WHERE byte_size > 0 AND length(bytes) = 0")
                .map_err(text)?;
            let named = statement
                .query_map([], |row| {
                    Ok(Named {
                        sha256: row.get(0)?,
                        bytes: row.get::<_, i64>(1)?.max(0) as u64,
                    })
                })
                .map_err(text)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(text);
            named
        }
    }
}

/// What the cap reads (src/core/storage/backups.ts, backupsOverCap): each stored file the given backups name, once,
/// with its size, and the files each backup names, by index.
#[derive(Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoreUse {
    pub files: Vec<Named>,
    pub named: BTreeMap<String, Vec<usize>>,
}

/// The store use of the backups named in `backups` (a project's own): one that can't be read names nothing here, so it
/// counts at its own size.
pub fn store_use(backups: &Path, names: &[String]) -> StoreUse {
    let mut use_ = StoreUse::default();
    let mut index: HashMap<String, usize> = HashMap::new();
    for name in names {
        let Ok(named) = named_by(&backups.join(name)) else {
            continue;
        };
        if named.is_empty() {
            continue;
        }
        let mut list = Vec::new();
        for file in named {
            let at = *index.entry(file.sha256.clone()).or_insert_with(|| {
                use_.files.push(file.clone());
                use_.files.len() - 1
            });
            list.push(at);
        }
        use_.named.insert(name.clone(), list);
    }
    use_
}

/// Stored files a sweep kept because a backup couldn't be read: Settings → Backups says so.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Kept {
    pub count: usize,
    pub bytes: u64,
}

/// What a sweep did.
#[derive(Debug, PartialEq, Eq)]
pub enum Swept {
    /// No store folder here.
    NoStore,
    /// The lock was held: the sweep waits for the next pruning.
    Held,
    Done {
        deleted: usize,
    },
    /// A `*.sbd` in the folder couldn't be read: nothing deleted.
    Unread(Kept),
}

/// The sweep, after pruning, under the lock: a store file is deleted when no `*.sbd` directly in the backups folder (any
/// name, any project's, read only, never deleted here) names it, every one of them could be read, and it wasn't modified
/// in the last ten minutes. Only store names; never a link, a partial, the lock or anything else.
pub fn sweep(backups: &Path) -> Result<Swept, String> {
    let files = backups.join(FOLDER);
    if !real_folder(&files) {
        return Ok(Swept::NoStore);
    }
    let Some(lock) = StoreLock::take(&files, Duration::ZERO) else {
        return Ok(Swept::Held);
    };
    let mut named: HashSet<String> = HashSet::new();
    let mut unread = false;
    for entry in fs::read_dir(backups).map_err(text)? {
        let Ok(entry) = entry else {
            unread = true;
            continue;
        };
        let name = entry.file_name();
        let Some(name) = name.to_str() else {
            // A name that isn't text may still be a backup: it can't be ruled out.
            unread |= name
                .to_string_lossy()
                .to_ascii_lowercase()
                .ends_with(".sbd");
            continue;
        };
        if !name.to_ascii_lowercase().ends_with(".sbd") {
            continue;
        }
        match named_by(&backups.join(name)) {
            Ok(list) => named.extend(list.into_iter().map(|file| file.sha256)),
            Err(_) => unread = true,
        }
    }
    let mut kept = Kept { count: 0, bytes: 0 };
    let mut deleted = 0;
    // Reading every backup may take a while: the lock is made fresh again, and one taken over meanwhile ends the sweep.
    if !lock.refresh() {
        return Ok(Swept::Held);
    }
    for entry in fs::read_dir(&files).map_err(text)? {
        let Ok(entry) = entry else {
            continue;
        };
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        if !is_store_name(&name) || named.contains(&name) {
            continue;
        }
        let path = files.join(&name);
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if !meta.file_type().is_file() || backup::written_within(&path, STALE) {
            continue;
        }
        if unread {
            kept.count += 1;
            kept.bytes += meta.len();
            continue;
        }
        // Set aside first, then the lock checked and made fresh, and only then deleted: one another took over meanwhile
        // (whose backup may now name the file) puts it back and stops the sweep.
        let Ok(hex) = hex8() else {
            return Ok(Swept::Held);
        };
        let aside = files.join(format!("{name}.sweep-{hex}"));
        if fs::rename(&path, &aside).is_err() {
            continue;
        }
        #[cfg(test)]
        SWEEP_SET_ASIDE.with(|hook| {
            if let Some(hook) = hook.borrow_mut().as_mut() {
                hook(&files);
            }
        });
        if lock.refresh() {
            if fs::remove_file(&aside).is_ok() {
                deleted += 1;
            }
            continue;
        }
        // Written again meanwhile: the new file stands, and the copy set aside goes. Otherwise it is put back as it was.
        if backup::rename_new(&aside, &path).is_err() && fs::symlink_metadata(&path).is_ok() {
            let _ = fs::remove_file(&aside);
        }
        return Ok(Swept::Held);
    }
    Ok(if unread {
        Swept::Unread(kept)
    } else {
        Swept::Done { deleted }
    })
}

fn text(error: impl std::fmt::Display) -> String {
    error.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    pub(crate) fn temp_dir(tag: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir =
            std::env::temp_dir().join(format!("sbd-store-{tag}-{}-{nanos}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn set_old(path: &Path) {
        let file = fs::OpenOptions::new().write(true).open(path).unwrap();
        file.set_modified(SystemTime::now() - Duration::from_secs(60 * 60))
            .unwrap();
    }

    fn sha(bytes: &[u8]) -> String {
        sha256_hex(bytes).unwrap()
    }

    #[test]
    fn knows_store_names_and_partials_and_nothing_else() {
        let name = sha(b"Harbor Lights");
        assert!(is_store_name(&name));
        assert!(!is_store_name(&name.to_uppercase()));
        assert!(!is_store_name(&name[..63]));
        assert!(!is_store_name(&format!("{name}0")));
        assert!(!is_store_name(&format!("{}g", &name[..63])));
        assert!(!is_store_name(".lock"));
        assert!(!is_store_name(&format!("{name}.pdf")));
        assert!(is_store_partial(&format!("{name}.partial-0a1b2c3d")));
        assert!(!is_store_partial(&format!("{name}.partial-0A1B2C3D")));
        assert!(!is_store_partial(&format!("{name}.partial-0a1b2c3")));
        assert!(!is_store_partial("notes.partial-0a1b2c3d"));
    }

    #[test]
    fn the_lock_is_made_new_taken_over_when_stale_and_let_go_on_drop() {
        let files = temp_dir("lock");
        let first = StoreLock::take(&files, Duration::ZERO).expect("free");
        assert!(files.join(LOCK).is_file());
        // Held and fresh: a sweep (no wait) and a short wait both go without it.
        assert!(StoreLock::take(&files, Duration::ZERO).is_none());
        let started = Instant::now();
        assert!(StoreLock::take(&files, Duration::from_millis(200)).is_none());
        assert!(started.elapsed() >= Duration::from_millis(200));
        drop(first);
        assert!(!files.join(LOCK).exists());
        // A crash's leftover, older than ten minutes, is taken over.
        fs::write(files.join(LOCK), "").unwrap();
        set_old(&files.join(LOCK));
        let taken = StoreLock::take(&files, Duration::ZERO).expect("stale lock taken over");
        drop(taken);
        // A folder at the lock's name is never touched or held.
        fs::create_dir(files.join(LOCK)).unwrap();
        assert!(StoreLock::take(&files, Duration::ZERO).is_none());
        assert!(files.join(LOCK).is_dir());
        let _ = fs::remove_dir_all(&files);
    }

    #[test]
    fn a_lock_refreshed_during_a_long_store_step_is_never_taken_over() {
        let dir = temp_dir("refresh");
        let files = dir.join(FOLDER);
        fs::create_dir(&files).unwrap();
        let lock = StoreLock::take(&files, Duration::ZERO).unwrap();
        // As if the step had run past ten minutes: the lock looks stale to any other taker.
        set_old(&files.join(LOCK));
        let conn = copy_with(
            &dir.join("copy.sbd"),
            &[("a", b"Call sheet"), ("b", b"Recce")],
        );
        // The store step makes it fresh file by file.
        assert_eq!(put_files(&conn, &files, &lock).unwrap().len(), 2);
        assert!(backup::written_within(&files.join(LOCK), STALE));
        assert!(StoreLock::take(&files, Duration::ZERO).is_none());
        assert!(lock.still_held());
        // Stale again before the VACUUM: made fresh there too, and still this lock's after it.
        set_old(&files.join(LOCK));
        take_form(&conn, &lock).unwrap();
        assert!(StoreLock::take(&files, Duration::ZERO).is_none());
        assert!(lock.still_held());
        drop(conn);
        drop(lock);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn two_takers_racing_over_a_stale_lock_end_with_one_holder() {
        for round in 0..20 {
            let files = temp_dir(&format!("race-{round}"));
            fs::write(files.join(LOCK), "a crash's leftover").unwrap();
            set_old(&files.join(LOCK));
            let start = std::sync::Arc::new(std::sync::Barrier::new(4));
            let takers: Vec<_> = (0..4)
                .map(|_| {
                    let (files, start) = (files.clone(), start.clone());
                    std::thread::spawn(move || {
                        start.wait();
                        StoreLock::take(&files, Duration::ZERO)
                    })
                })
                .collect();
            let locks: Vec<StoreLock> = takers
                .into_iter()
                .filter_map(|taker| taker.join().unwrap())
                .collect();
            let holders = locks.iter().filter(|lock| lock.still_held()).count();
            assert_eq!(holders, 1, "round {round}: {} took it", locks.len());
            // Nothing set aside but a lock no one holds any more: a live lock set aside while another was made in its
            // place is never deleted (it goes once stale), and it is never the holder's.
            let holder = fs::read(files.join(LOCK)).unwrap();
            for name in fs::read_dir(&files)
                .unwrap()
                .map(|e| e.unwrap().file_name().into_string().unwrap())
            {
                assert!(
                    name == LOCK || is_lock_aside(&name),
                    "round {round}: {name}"
                );
                if name != LOCK {
                    assert_ne!(
                        fs::read(files.join(&name)).unwrap(),
                        holder,
                        "round {round}"
                    );
                }
            }
            drop(locks);
            assert!(
                !files.join(LOCK).exists(),
                "round {round}: the holder let it go"
            );
            let _ = fs::remove_dir_all(&files);
        }
    }

    fn asides(files: &Path) -> Vec<String> {
        fs::read_dir(files)
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .filter(|name| name.contains(".stale-") || name.contains(".sweep-"))
            .collect()
    }

    #[test]
    fn take_over_leaves_a_fresh_lock_as_it_was() {
        let files = temp_dir("fresh-take-over");
        let lock = StoreLock::take(&files, Duration::ZERO).unwrap();
        let token = fs::read(files.join(LOCK)).unwrap();
        // Called on a lock that is fresh (as a taker that saw it stale just before it was made fresh would).
        assert!(!take_over(&files, &files.join(LOCK)));
        assert_eq!(fs::read(files.join(LOCK)).unwrap(), token);
        assert!(lock.still_held());
        assert!(asides(&files).is_empty(), "{:?}", asides(&files));
        drop(lock);
        let _ = fs::remove_dir_all(&files);
    }

    #[test]
    fn put_back_never_replaces_a_lock_made_meanwhile_nor_deletes_a_live_one() {
        let files = temp_dir("put-back");
        let (path, aside) = (files.join(LOCK), files.join(".lock.stale-0a1b2c3d"));
        fs::write(&path, "made meanwhile").unwrap();
        fs::write(&aside, "live, set aside").unwrap();
        put_back(&aside, &path);
        assert_eq!(fs::read_to_string(&path).unwrap(), "made meanwhile");
        assert_eq!(fs::read_to_string(&aside).unwrap(), "live, set aside");
        // Once stale, the one set aside is no one's and goes.
        set_old(&aside);
        put_back(&aside, &path);
        assert!(!aside.exists());
        assert_eq!(fs::read_to_string(&path).unwrap(), "made meanwhile");
        // With nothing at the lock's name it goes back.
        fs::remove_file(&path).unwrap();
        fs::write(&aside, "back again").unwrap();
        put_back(&aside, &path);
        assert_eq!(fs::read_to_string(&path).unwrap(), "back again");
        assert!(!aside.exists());
        let _ = fs::remove_dir_all(&files);
    }

    #[test]
    fn a_lock_dated_more_than_a_day_ahead_is_stale_and_a_new_one_is_dated_now() {
        let files = temp_dir("future");
        fs::write(files.join(LOCK), "a wrong clock's").unwrap();
        let file = fs::OpenOptions::new()
            .write(true)
            .open(files.join(LOCK))
            .unwrap();
        file.set_modified(SystemTime::now() + Duration::from_secs(2 * 24 * 60 * 60))
            .unwrap();
        drop(file);
        let lock = StoreLock::take(&files, Duration::ZERO).expect("taken over");
        let at = fs::metadata(files.join(LOCK)).unwrap().modified().unwrap();
        let off = at
            .duration_since(SystemTime::now())
            .unwrap_or_else(|ahead| ahead.duration());
        assert!(
            off < Duration::from_secs(60),
            "dated by this clock: {off:?}"
        );
        // A day ahead or less is not stale: it may be a clock a little off.
        drop(lock);
        fs::write(files.join(LOCK), "a little ahead").unwrap();
        let file = fs::OpenOptions::new()
            .write(true)
            .open(files.join(LOCK))
            .unwrap();
        file.set_modified(SystemTime::now() + Duration::from_secs(60 * 60))
            .unwrap();
        drop(file);
        assert!(StoreLock::take(&files, Duration::ZERO).is_none());
        let _ = fs::remove_dir_all(&files);
    }

    #[test]
    fn the_heartbeat_keeps_a_lock_fresh_until_it_is_dropped() {
        let files = temp_dir("heartbeat");
        let lock =
            StoreLock::take_beating(&files, Duration::ZERO, Duration::from_millis(50)).unwrap();
        set_old(&files.join(LOCK));
        let started = Instant::now();
        while !backup::written_within(&files.join(LOCK), STALE) {
            assert!(
                started.elapsed() < Duration::from_secs(5),
                "never made fresh"
            );
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(StoreLock::take(&files, Duration::ZERO).is_none());
        drop(lock);
        assert!(!files.join(LOCK).exists());
        assert!(asides(&files).is_empty());
        let _ = fs::remove_dir_all(&files);
    }

    #[test]
    fn cleans_up_what_a_crash_left_set_aside() {
        let files = temp_dir("crash-left");
        let sha = sha(b"Harbor frame");
        let (old_sweep, new_sweep) = (
            files.join(format!("{sha}.sweep-0a1b2c3d")),
            files.join(format!("{sha}.sweep-0a1b2c3e")),
        );
        let (old_lock, new_lock) = (
            files.join(".lock.stale-0a1b2c3d"),
            files.join(".lock.stale-0a1b2c3e"),
        );
        for path in [&old_sweep, &new_sweep, &old_lock, &new_lock] {
            fs::write(path, "left").unwrap();
        }
        set_old(&old_sweep);
        set_old(&old_lock);
        fs::write(files.join(".lock.stale-notours"), "keep").unwrap();
        set_old(&files.join(".lock.stale-notours"));
        remove_stale_partials(&files);
        assert!(!old_sweep.exists() && !old_lock.exists());
        assert!(new_sweep.exists() && new_lock.exists());
        assert!(files.join(".lock.stale-notours").exists());
        let _ = fs::remove_dir_all(&files);
    }

    #[test]
    fn a_takeover_mid_sweep_ends_held_with_the_file_kept() {
        let dir = temp_dir("sweep-mid");
        let files = dir.join(FOLDER);
        fs::create_dir(&files).unwrap();
        let loose = b"No backup uses this yet".as_slice();
        fs::write(files.join(sha(loose)), loose).unwrap();
        set_old(&files.join(sha(loose)));
        // Between setting the file aside and checking the lock, another takes the lock over (the sweep hung past ten
        // minutes) and may name the file in its backup.
        let taken: std::rc::Rc<std::cell::RefCell<Option<StoreLock>>> = std::rc::Rc::default();
        let keep = taken.clone();
        SWEEP_SET_ASIDE.with(|hook| {
            *hook.borrow_mut() = Some(Box::new(move |files: &Path| {
                set_old(&files.join(LOCK));
                *keep.borrow_mut() = StoreLock::take(files, Duration::ZERO);
            }))
        });
        let swept = sweep(&dir);
        SWEEP_SET_ASIDE.with(|hook| *hook.borrow_mut() = None);
        assert_eq!(swept.unwrap(), Swept::Held);
        assert!(taken.borrow().as_ref().is_some_and(StoreLock::still_held));
        assert_eq!(fs::read(files.join(sha(loose))).unwrap(), loose);
        assert!(asides(&files).is_empty(), "{:?}", asides(&files));
        drop(taken);
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn an_old_lock_that_cant_be_read_is_taken_over_and_said() {
        use std::os::unix::fs::PermissionsExt;
        let dir = temp_dir("unreadable");
        let files = dir.join(FOLDER);
        fs::create_dir(&files).unwrap();
        fs::write(files.join(LOCK), "someone's").unwrap();
        fs::set_permissions(files.join(LOCK), fs::Permissions::from_mode(0o000)).unwrap();
        if lock_bytes(&files.join(LOCK)).is_some() {
            eprintln!("this user reads any file; skipped");
            let _ = fs::remove_dir_all(&dir);
            return;
        }
        assert!(lock_blocked(&dir));
        // Fresh: kept. Old: taken over by its length and time.
        assert!(StoreLock::take(&files, Duration::ZERO).is_none());
        let old = SystemTime::now() - Duration::from_secs(60 * 60);
        let times = fs::FileTimes::new().set_modified(old);
        fs::set_permissions(files.join(LOCK), fs::Permissions::from_mode(0o200)).unwrap();
        fs::OpenOptions::new()
            .write(true)
            .open(files.join(LOCK))
            .unwrap()
            .set_times(times)
            .unwrap();
        fs::set_permissions(files.join(LOCK), fs::Permissions::from_mode(0o000)).unwrap();
        let lock = StoreLock::take(&files, Duration::ZERO).expect("taken over");
        assert!(lock.still_held());
        drop(lock);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn drop_never_deletes_another_holders_lock() {
        let files = temp_dir("drop");
        let first = StoreLock::take(&files, Duration::ZERO).unwrap();
        // Taken over as stale meanwhile (the first holder hung past ten minutes).
        set_old(&files.join(LOCK));
        let second = StoreLock::take(&files, Duration::ZERO).expect("taken over");
        assert!(!first.still_held());
        assert!(first.ensure().is_err());
        drop(first);
        assert!(files.join(LOCK).is_file(), "the second holder's lock stays");
        assert!(second.still_held());
        drop(second);
        assert!(!files.join(LOCK).exists());
        let _ = fs::remove_dir_all(&files);
    }

    #[test]
    fn the_sweep_stops_once_another_has_taken_its_lock() {
        let dir = temp_dir("sweep-lost");
        let files = dir.join(FOLDER);
        fs::create_dir(&files).unwrap();
        let loose = b"No backup uses this".as_slice();
        fs::write(files.join(sha(loose)), loose).unwrap();
        set_old(&files.join(sha(loose)));
        // Another holder's fresh lock: no sweep, nothing deleted.
        fs::write(files.join(LOCK), "another holder").unwrap();
        assert_eq!(sweep(&dir).unwrap(), Swept::Held);
        assert!(files.join(sha(loose)).is_file());
        assert_eq!(
            fs::read_to_string(files.join(LOCK)).unwrap(),
            "another holder"
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn says_when_something_that_isnt_a_file_has_the_locks_name() {
        let dir = temp_dir("blocked");
        assert!(!lock_blocked(&dir));
        fs::create_dir_all(dir.join(FOLDER).join(LOCK)).unwrap();
        assert!(lock_blocked(&dir));
        let _ = fs::remove_dir_all(&dir);
    }

    /// A backup's copy as a store backup reads it: a `meta` table and `media_files` rows.
    fn copy_with(path: &Path, rows: &[(&str, &[u8])]) -> Connection {
        let conn = Connection::open(path).unwrap();
        conn.execute_batch(
            "CREATE TABLE meta (id TEXT PRIMARY KEY, key TEXT NOT NULL UNIQUE, value TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL) STRICT;
             INSERT INTO meta VALUES ('m1', 'file_id', 'harbor-lights', '', '');
             CREATE TABLE media_files (id TEXT PRIMARY KEY, sha256 TEXT NOT NULL UNIQUE, mime TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL, byte_size INTEGER NOT NULL, color_space TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, bytes BLOB NOT NULL) STRICT;
             CREATE TABLE thumbnails (id TEXT PRIMARY KEY, sha256 TEXT NOT NULL REFERENCES media_files (sha256), long_edge INTEGER NOT NULL, mime TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, bytes BLOB NOT NULL, UNIQUE (sha256, long_edge)) STRICT;",
        )
        .unwrap();
        for (id, bytes) in rows {
            conn.execute(
                "INSERT INTO media_files VALUES (?1, ?2, 'application/pdf', 0, 0, ?3, '', '', '', ?4)",
                rusqlite::params![id, sha(bytes), bytes.len() as i64, bytes],
            )
            .unwrap();
        }
        conn
    }

    #[test]
    fn reuses_a_store_file_only_when_it_checks_and_replaces_only_a_damaged_one() {
        let dir = temp_dir("reuse");
        let files = dir.join(FOLDER);
        fs::create_dir(&files).unwrap();
        let (good, damaged, fresh) = (
            b"Call sheet day 1".as_slice(),
            b"Location contract".as_slice(),
            b"Recce notes".as_slice(),
        );
        // One there and right, one of the right size with other bytes, one not there.
        fs::write(files.join(sha(good)), good).unwrap();
        set_old(&files.join(sha(good)));
        let mut wrong = damaged.to_vec();
        wrong[0] ^= 1;
        fs::write(files.join(sha(damaged)), &wrong).unwrap();
        // A file the app doesn't know, and one of another project's names, are never touched.
        fs::write(files.join("notes.txt"), "keep").unwrap();
        let conn = copy_with(
            &dir.join("copy.sbd"),
            &[("a", good), ("b", damaged), ("c", fresh)],
        );
        // The reused file is an hour old before the step, so only the step can make it fresh.
        assert!(!backup::written_within(&files.join(sha(good)), STALE));
        let lock = StoreLock::take(&files, Duration::ZERO).unwrap();
        let named = put_files(&conn, &files, &lock).unwrap();
        assert_eq!(named.len(), 3);
        for bytes in [good, damaged, fresh] {
            assert_eq!(fs::read(files.join(sha(bytes))).unwrap(), bytes);
        }
        // The reused file's time is now: the sweep keeps it for ten minutes.
        assert!(backup::written_within(&files.join(sha(good)), STALE));
        assert_eq!(fs::read_to_string(files.join("notes.txt")).unwrap(), "keep");
        // Every row's bytes are now empty; nothing else changed.
        let empty: i64 = conn
            .query_row(
                "SELECT count(*) FROM media_files WHERE length(bytes) = 0",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(empty, 3);
        // No partial left.
        let partials = fs::read_dir(&files)
            .unwrap()
            .filter(|e| {
                e.as_ref()
                    .unwrap()
                    .file_name()
                    .to_string_lossy()
                    .contains(".partial-")
            })
            .count();
        assert_eq!(partials, 0);
        drop(conn);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn keeps_inline_a_row_whose_bytes_dont_match_its_name() {
        let dir = temp_dir("misnamed");
        let files = dir.join(FOLDER);
        fs::create_dir(&files).unwrap();
        let conn = copy_with(&dir.join("copy.sbd"), &[("a", b"Storyboard page")]);
        // Damaged in the project before: its bytes are no longer the ones its name says.
        conn.execute(
            "UPDATE media_files SET bytes = x'00112233445566778899aabbccddeeff' WHERE id = 'a'",
            [],
        )
        .unwrap();
        conn.execute("UPDATE media_files SET byte_size = 16 WHERE id = 'a'", [])
            .unwrap();
        let lock = StoreLock::take(&files, Duration::ZERO).unwrap();
        assert_eq!(put_files(&conn, &files, &lock).unwrap(), Vec::new());
        let length: i64 = conn
            .query_row(
                "SELECT length(bytes) FROM media_files WHERE id = 'a'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(length, 16);
        drop(lock);
        assert_eq!(fs::read_dir(&files).unwrap().count(), 0);
        drop(conn);
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn never_follows_or_deletes_a_link_in_the_store() {
        let dir = temp_dir("links");
        let files = dir.join(FOLDER);
        fs::create_dir(&files).unwrap();
        let outside = dir.join("outside.bin");
        let bytes = b"Mood board".as_slice();
        fs::write(&outside, b"other").unwrap();
        std::os::unix::fs::symlink(&outside, files.join(sha(bytes))).unwrap();
        let stray = sha(b"stray");
        std::os::unix::fs::symlink(&outside, files.join(&stray)).unwrap();
        let conn = copy_with(&dir.join("copy.sbd"), &[("a", bytes)]);
        let lock = StoreLock::take(&files, Duration::ZERO).unwrap();
        // The row stays inline: its name is held by a link, which is neither read through nor replaced.
        assert_eq!(put_files(&conn, &files, &lock).unwrap(), Vec::new());
        assert!(fs::symlink_metadata(files.join(sha(bytes)))
            .unwrap()
            .file_type()
            .is_symlink());
        assert_eq!(fs::read(&outside).unwrap(), b"other");
        drop(conn);
        drop(lock);
        // The sweep leaves links alone, named or not.
        assert!(matches!(sweep(&dir).unwrap(), Swept::Done { deleted: 0 }));
        assert!(fs::symlink_metadata(files.join(&stray)).is_ok());
        // Open backup reads no link either.
        assert_eq!(read_stored(&files, &sha(bytes), bytes.len() as u64), None);
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(windows)]
    #[test]
    fn never_follows_or_deletes_a_link_in_the_store() {
        let dir = temp_dir("links");
        let files = dir.join(FOLDER);
        fs::create_dir(&files).unwrap();
        let outside = dir.join("outside.bin");
        let bytes = b"Mood board".as_slice();
        fs::write(&outside, b"other").unwrap();
        // Making a link needs Developer Mode or an administrator on Windows: skipped without.
        if std::os::windows::fs::symlink_file(&outside, files.join(sha(bytes))).is_err() {
            eprintln!("no symbolic link could be made here; skipped");
            let _ = fs::remove_dir_all(&dir);
            return;
        }
        let conn = copy_with(&dir.join("copy.sbd"), &[("a", bytes)]);
        let lock = StoreLock::take(&files, Duration::ZERO).unwrap();
        assert_eq!(put_files(&conn, &files, &lock).unwrap(), Vec::new());
        assert!(fs::symlink_metadata(files.join(sha(bytes)))
            .unwrap()
            .file_type()
            .is_symlink());
        assert_eq!(fs::read(&outside).unwrap(), b"other");
        drop(conn);
        drop(lock);
        assert!(matches!(sweep(&dir).unwrap(), Swept::Done { deleted: 0 }));
        assert!(fs::symlink_metadata(files.join(sha(bytes))).is_ok());
        assert_eq!(read_stored(&files, &sha(bytes), bytes.len() as u64), None);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_check_after_naming_writes_a_missing_file_again_or_fails() {
        let dir = temp_dir("check");
        let files = dir.join(FOLDER);
        fs::create_dir(&files).unwrap();
        let bytes = b"Shot list".to_vec();
        let named = vec![Named {
            sha256: sha(&bytes),
            bytes: bytes.len() as u64,
        }];
        let lock = StoreLock::take(&files, Duration::ZERO).unwrap();
        // Gone since it was written: written again from the project's own row.
        let held = bytes.clone();
        check_named(&files, &named, &lock, &mut |_| Ok(Some(held.clone()))).unwrap();
        assert_eq!(fs::read(files.join(sha(&bytes))).unwrap(), bytes);
        // There with its size: nothing asked of the project.
        check_named(&files, &named, &lock, &mut |_| panic!("not asked")).unwrap();
        // Gone, and the project no longer holds it: the backup fails.
        fs::remove_file(files.join(sha(&bytes))).unwrap();
        assert_eq!(
            check_named(&files, &named, &lock, &mut |_| Ok(None)),
            Err(FILE_GONE.to_string())
        );
        // A folder put at the name: never touched, and the backup fails with its own reason.
        fs::create_dir(files.join(sha(&bytes))).unwrap();
        assert_eq!(
            check_named(&files, &named, &lock, &mut |_| panic!("not asked")),
            Err(NAME_TAKEN.to_string())
        );
        assert!(files.join(sha(&bytes)).is_dir());
        drop(lock);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn refuses_a_newer_form_and_one_that_cant_be_read() {
        let conn = Connection::open_in_memory().unwrap();
        assert_eq!(form(&conn).unwrap(), Form::Complete);
        conn.execute_batch(
            "CREATE TABLE backup_meta (id TEXT PRIMARY KEY, key TEXT NOT NULL UNIQUE, value TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
        )
        .unwrap();
        // No backup_store at all: can't be read.
        assert_eq!(refusal(&conn), Some(NEWER_BACKUP));
        conn.execute(
            "INSERT INTO backup_meta VALUES ('s', 'backup_store', '{\"format\":1}', '', '')",
            [],
        )
        .unwrap();
        assert_eq!(refusal(&conn), Some(STORE_FORM));
        for value in [
            "{\"format\":2}",
            "{\"format\":\"1\"}",
            "not json",
            "{}",
            "[1]",
        ] {
            conn.execute(
                "UPDATE backup_meta SET value = ?1 WHERE key = 'backup_store'",
                [value],
            )
            .unwrap();
            assert_eq!(refusal(&conn), Some(NEWER_BACKUP), "{value}");
        }
    }

    /// A store backup in `backups` named `name`, naming the given files (put there too unless `missing`).
    fn store_backup(backups: &Path, name: &str, rows: &[(&str, &[u8])]) {
        let files = prepare_folder(backups).unwrap();
        let lock = StoreLock::take(&files, Duration::ZERO).unwrap();
        let conn = copy_with(&backups.join(name), rows);
        put_files(&conn, &files, &lock).unwrap();
        take_form(&conn, &lock).unwrap();
    }

    #[test]
    fn the_sweep_keeps_what_any_backup_names_and_deletes_the_rest() {
        let dir = temp_dir("sweep");
        let (ours, theirs, gone) = (
            b"Harbor frame".as_slice(),
            b"Pier frame".as_slice(),
            b"Cut frame".as_slice(),
        );
        store_backup(&dir, "Harbor Lights 2026-12-13 09-00.sbd", &[("a", ours)]);
        // Another project's backup in the same folder: its files stay too.
        store_backup(&dir, "Pier Nine 2026-12-13 09-00.sbd", &[("b", theirs)]);
        let files = dir.join(FOLDER);
        fs::write(files.join(sha(gone)), gone).unwrap();
        for bytes in [ours, theirs, gone] {
            set_old(&files.join(sha(bytes)));
        }
        // A fresh one no backup names yet (a backup being made): kept for ten minutes.
        let fresh = b"Being written".as_slice();
        fs::write(files.join(sha(fresh)), fresh).unwrap();
        // Not the store's names: never touched.
        fs::write(files.join("notes.txt"), "keep").unwrap();
        assert_eq!(sweep(&dir).unwrap(), Swept::Done { deleted: 1 });
        assert!(files.join(sha(ours)).is_file());
        assert!(files.join(sha(theirs)).is_file());
        assert!(!files.join(sha(gone)).exists());
        assert!(files.join(sha(fresh)).is_file());
        assert!(files.join("notes.txt").is_file());
        assert!(!files.join(LOCK).exists());
        // A sweep that finds the lock held waits for the next pruning.
        let held = StoreLock::take(&files, Duration::ZERO).unwrap();
        set_old(&files.join(sha(fresh)));
        assert_eq!(sweep(&dir).unwrap(), Swept::Held);
        assert!(files.join(sha(fresh)).is_file());
        drop(held);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_sweep_deletes_nothing_when_a_backup_cant_be_read() {
        let dir = temp_dir("sweep-unread");
        let named = b"Harbor frame".as_slice();
        store_backup(&dir, "Harbor Lights 2026-12-13 09-00.sbd", &[("a", named)]);
        let files = dir.join(FOLDER);
        let loose = b"No backup uses this".as_slice();
        fs::write(files.join(sha(loose)), loose).unwrap();
        set_old(&files.join(sha(loose)));
        fs::write(
            dir.join("Harbor Lights 2026-12-13 09-05.sbd"),
            b"not a database at all, cut off",
        )
        .unwrap();
        assert_eq!(
            sweep(&dir).unwrap(),
            Swept::Unread(Kept {
                count: 1,
                bytes: loose.len() as u64
            })
        );
        assert!(files.join(sha(loose)).is_file());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn rebuilds_a_complete_copy_and_names_each_file_it_couldnt_find() {
        let dir = temp_dir("rebuild");
        let (kept, missing, damaged, resized) = (
            b"Location contract".as_slice(),
            b"Frame 4A".as_slice(),
            b"Frame 4B".as_slice(),
            b"Frame 4C".as_slice(),
        );
        let backup = dir.join("Harbor Lights 2026-12-13 09-00.sbd");
        {
            let files = prepare_folder(&dir).unwrap();
            let lock = StoreLock::take(&files, Duration::ZERO).unwrap();
            let conn = copy_with(
                &backup,
                &[("a", kept), ("b", missing), ("c", damaged), ("d", resized)],
            );
            conn.execute(
                "INSERT INTO thumbnails VALUES ('t1', ?1, 320, 'image/jpeg', 32, 18, '', '', x'0102')",
                [sha(kept)],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO thumbnails VALUES ('t2', ?1, 320, 'image/jpeg', 32, 18, '', '', x'0304')",
                [sha(missing)],
            )
            .unwrap();
            assert_eq!(put_files(&conn, &files, &lock).unwrap().len(), 4);
            take_form(&conn, &lock).unwrap();
        }
        let files = dir.join(FOLDER);
        fs::remove_file(files.join(sha(missing))).unwrap();
        let mut bad = damaged.to_vec();
        bad[0] ^= 1;
        fs::write(files.join(sha(damaged)), bad).unwrap();
        fs::write(files.join(sha(resized)), b"Frame 4C, longer").unwrap();
        // Open backup's draft: a VACUUM INTO copy, rebuilt on its own connection.
        let draft = dir.join("draft.sbd");
        let source =
            Connection::open_with_flags(&backup, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        source
            .execute("VACUUM INTO ?1", [draft.to_str().unwrap()])
            .unwrap();
        drop(source);
        let conn = Connection::open(&draft).unwrap();
        assert_eq!(form(&conn).unwrap(), Form::Store);
        let rebuilt = rebuild(&conn, &files, None).unwrap();
        assert_eq!(rebuilt.stored_files, 4);
        let mut not_found = rebuilt.not_found.clone();
        not_found.sort();
        let mut want = vec![sha(missing), sha(damaged), sha(resized)];
        want.sort();
        assert_eq!(not_found, want);
        // Complete: `meta` again, without backup_store; the found file's bytes and thumbnail back; no empty row.
        assert_eq!(form(&conn).unwrap(), Form::Complete);
        let keys: Vec<String> = conn
            .prepare("SELECT key FROM meta ORDER BY key")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(keys, vec!["file_id".to_string()]);
        let bytes: Vec<u8> = conn
            .query_row("SELECT bytes FROM media_files WHERE id = 'a'", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(bytes, kept);
        let rows: i64 = conn
            .query_row("SELECT count(*) FROM media_files", [], |row| row.get(0))
            .unwrap();
        assert_eq!(rows, 1);
        let thumbs: Vec<String> = conn
            .prepare("SELECT id FROM thumbnails")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(thumbs, vec!["t1".to_string()]);
        drop(conn);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn lists_what_each_backup_names_once_per_file() {
        let dir = temp_dir("use");
        let (shared, own) = (b"Shared frame".as_slice(), b"Own frame".as_slice());
        store_backup(&dir, "Harbor Lights 2026-12-13 09-00.sbd", &[("a", shared)]);
        store_backup(
            &dir,
            "Harbor Lights 2026-12-13 09-05.sbd",
            &[("a", shared), ("b", own)],
        );
        let names = vec![
            "Harbor Lights 2026-12-13 09-00.sbd".to_string(),
            "Harbor Lights 2026-12-13 09-05.sbd".to_string(),
        ];
        let use_ = store_use(&dir, &names);
        assert_eq!(use_.files.len(), 2);
        assert_eq!(use_.named[&names[0]], vec![0]);
        assert_eq!(use_.named[&names[1]], vec![0, 1]);
        assert_eq!(
            use_.files[0],
            Named {
                sha256: sha(shared),
                bytes: shared.len() as u64
            }
        );
        let _ = fs::remove_dir_all(&dir);
    }
}
