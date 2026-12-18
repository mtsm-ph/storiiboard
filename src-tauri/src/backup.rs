//! How a backup copy is made (docs/SBD_FORMAT.md, Backups). On a Mac it's an APFS clone: instant, and it shares every
//! block the project hasn't changed since, so it takes almost no space. Where a clone isn't possible (Windows, exFAT,
//! a backups folder on another volume), it's a full copy made with SQLite's online backup a few pages at a time, so an
//! edit waits for one step at most, never the whole copy (Kevin, Nov 3: no edit held up more than about 100 ms).

use std::ffi::CStr;
use std::fs;
use std::path::{Path, PathBuf};
use std::ptr::NonNull;
use std::time::{Duration, Instant};

use rusqlite::{ffi, Connection};

use crate::store;

/// Pages a full copy takes per step at most: 4 MB at SQLite's 4 KB pages, a few milliseconds on an SSD. The
/// measurement in sbd.rs (measures_how_long_a_backup_holds_up_an_edit) checks the longest wait an edit sees.
pub const STEP_PAGES: i32 = 1024;
/// The fewest pages a step takes, on a slow drive.
const MIN_STEP_PAGES: i32 = 32;
/// A step that takes longer than this halves the next one, so a slow external drive still lets edits in quickly.
const SLOW_STEP: Duration = Duration::from_millis(20);
/// How long the project can stay busy (another program writing to it) before the copy gives up rather than waiting
/// for ever. Counted in time, not steps: a busy step takes about 20 ms on Windows and next to nothing elsewhere.
const BUSY_LIMIT: Duration = Duration::from_secs(10);

/// The pause between steps, so an edit waiting for the project gets it before the next step does.
pub const STEP_PAUSE: Duration = Duration::from_millis(2);

/// A fresh file id (D.6b's additions): a random v4 UUID from the system's random source (ring's SystemRandom, already
/// built for the network), lowercase as the page's `crypto.randomUUID` writes one, with nothing of this computer, a path
/// or a person in it.
pub fn fresh_file_id() -> Result<String, String> {
    use ring::rand::SecureRandom;
    let mut bytes = [0u8; 16];
    ring::rand::SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| "No random number could be made for the backup.".to_string())?;
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let hex: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    Ok(format!(
        "{}-{}-{}-{}-{}",
        &hex[0..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..32]
    ))
}

/// The one complete backup's mark (docs/SBD_FORMAT.md, "Backups: the one complete copy"): the `meta` key only the whole
/// copy's writer will write, into a backup that passed its check. Must match `MARK_KEY` in
/// src/core/storage/backupMark.ts (backupMark.test.ts reads this line).
pub const MARK_KEY: &str = "backup_checked";

/// Gives a backup a `meta.file_id` of its own, and null `file_id` in its entries lacking one (D.6b's additions), through a connection on the backup alone, never the
/// project: a backup is then a twin of the project for its department copies, and asks before it updates one. The
/// project's own id, and so its local backups folder, never changes. A mark (`MARK_KEY`) the source held is deleted
/// first: every full copy, clone, migration backup and kept replaced version runs this before it is named, so none
/// carries one along; only the whole copy's writer puts one in, after this.
pub fn give_own_file_id(conn: &Connection) -> Result<(), String> {
    // A file with no meta table isn't a project (only this module's tests make one): there is no id to give.
    let has_meta: bool = conn
        .query_row(
            "SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meta')",
            [],
            |row| row.get(0),
        )
        .map_err(text)?;
    if !has_meta {
        return Ok(());
    }
    conn.execute("DELETE FROM meta WHERE key = ?1", [MARK_KEY])
        .map_err(text)?;
    let id = fresh_file_id()?;
    let changed = conn
        .execute("UPDATE meta SET value = ?1 WHERE key = 'file_id'", [&id])
        .map_err(text)?;
    if changed == 0 {
        // A file opened before 1.4 that never got one: the project would have written it on open, so this is rare.
        conn.execute(
            "INSERT INTO meta (id, key, value, created_at, updated_at) VALUES (?1, 'file_id', ?2, '', '')",
            [&fresh_file_id()?, &id],
        )
        .map_err(text)?;
    }
    // Null `file_id` in every `copies` entry still lacking one, in the same write, so an entry listed before these
    // additions names another file here too; within the row's bound, and the row is never dropped.
    let at: String = conn
        .query_row("SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now')", [], |row| {
            row.get(0)
        })
        .map_err(text)?;
    conn.execute(
        BACKUP_FILE_IDS_SQL,
        rusqlite::params![rusqlite::types::Null, at, "copies", rusqlite::types::Null],
    )
    .map_err(text)?;
    Ok(())
}

/// The statement every backup runs to write null `file_id` into its entries lacking one: the page's own text
/// (src/core/storage/copiesSql.ts, BACKUP_FILE_IDS_SQL), checked equal by copiesSqlFixture.test.ts.
pub const BACKUP_FILE_IDS_SQL: &str = include_str!("../sql/backup_file_ids.sql");

/// Opens a backup copy at `path` (not yet under its name) and gives it its own file id, then closes it.
pub fn give_file_own_id(path: &Path) -> Result<(), String> {
    let conn = Connection::open(path).map_err(text)?;
    // Nothing reads the copy until it's named, so it needs no journal (as Copying::start's copy).
    conn.pragma_update_and_check(None, "journal_mode", "OFF", |row| row.get::<_, String>(0))
        .map_err(text)?;
    give_own_file_id(&conn)?;
    conn.close().map_err(|(_, error)| text(error))
}

/// Clones `source` to `dest`. Only APFS can, and only within one volume; any other case fails, as does a `dest` that
/// already exists. Taken between transactions, the clone is as consistent as the file: nothing is half-written.
#[cfg(target_os = "macos")]
pub fn clone_file(source: &Path, dest: &Path) -> std::io::Result<()> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;
    let source = CString::new(source.as_os_str().as_bytes())?;
    let dest = CString::new(dest.as_os_str().as_bytes())?;
    // SAFETY: both paths are NUL-terminated and outlive the call.
    if unsafe { libc::clonefile(source.as_ptr(), dest.as_ptr(), 0) } == 0 {
        Ok(())
    } else {
        Err(std::io::Error::last_os_error())
    }
}

#[cfg(not(target_os = "macos"))]
pub fn clone_file(_source: &Path, _dest: &Path) -> std::io::Result<()> {
    Err(std::io::ErrorKind::Unsupported.into())
}

/// The space only this file takes: what deleting it alone would free. A full copy's is its size. An APFS clone's is
/// the blocks no other file shares, which starts at nothing and grows with what the project changes after it. This is
/// what the 5 GB cap on a project's backups counts (backups.ts). For clones the sum is a lower bound: a block two old
/// clones still share, and the project no longer has, belongs to neither alone.
pub fn own_bytes(path: &Path) -> std::io::Result<u64> {
    let len = fs::metadata(path)?.len();
    Ok(private_size(path).map_or(len, |size| size.min(len)))
}

#[cfg(target_os = "macos")]
fn private_size(path: &Path) -> Option<u64> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;
    let path = CString::new(path.as_os_str().as_bytes()).ok()?;
    let mut request = libc::attrlist {
        bitmapcount: libc::ATTR_BIT_MAP_COUNT,
        reserved: 0,
        // Asked for so the reply says whether the volume keeps a private size at all: exFAT, HFS+ and network shares
        // don't, and would otherwise read as zero.
        commonattr: libc::ATTR_CMN_RETURNED_ATTRS,
        volattr: 0,
        dirattr: 0,
        fileattr: 0,
        forkattr: libc::ATTR_CMNEXT_PRIVATESIZE,
    };
    // The reply: its own length (u32), the attributes that came back (five u32s, the extended ones last), then the
    // private size (off_t).
    let mut reply = [0u8; 40];
    // SAFETY: the path is NUL-terminated, and the reply buffer is as long as the length passed with it.
    let read = unsafe {
        libc::getattrlist(
            path.as_ptr(),
            (&raw mut request).cast(),
            reply.as_mut_ptr().cast(),
            reply.len(),
            libc::FSOPT_ATTR_CMN_EXTENDED,
        )
    };
    if read != 0 {
        return None;
    }
    let length = u32::from_ne_bytes(reply[0..4].try_into().ok()?) as usize;
    let returned = u32::from_ne_bytes(reply[20..24].try_into().ok()?);
    if returned & libc::ATTR_CMNEXT_PRIVATESIZE == 0 || length < 32 {
        return None;
    }
    let size = i64::from_ne_bytes(reply[24..32].try_into().ok()?);
    u64::try_from(size).ok()
}

#[cfg(not(target_os = "macos"))]
fn private_size(_path: &Path) -> Option<u64> {
    None
}

/// Pushes what a copy has written so far out to the disk, between steps and with the project let go. Every edit's
/// commit flushes the disk's own write cache, and with a copy's writes left to pile up there, that flush held one commit
/// past 100 ms in the 1000-frame measurement. On a Mac a plain fsync sends the data to the disk without flushing its
/// cache, which save() does once, at the end; elsewhere this is the system's usual sync.
pub fn flush(file: &fs::File) {
    #[cfg(target_os = "macos")]
    {
        use std::os::fd::AsRawFd;
        // SAFETY: the descriptor belongs to a file that's open for the length of the call. A failed flush only means
        // the final sync has more to do.
        unsafe { libc::fsync(file.as_raw_fd()) };
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = file.sync_data();
    }
}

/// How long a partial copy is taken to be in use after it was last written: a finished copy still syncing to disk
/// after letting go of the project (back_up) writes nothing new for a while, but it isn't a leftover yet.
pub const IN_USE: Duration = Duration::from_secs(10 * 60);

/// Whether a file was written within `age`, or claims a time still to come (a clock set back, or another computer's
/// ahead, in a synced folder), so it may still be in use.
pub fn written_within(path: &Path, age: Duration) -> bool {
    fs::metadata(path)
        .and_then(|meta| meta.modified())
        .is_ok_and(|at| at.elapsed().map_or(true, |elapsed| elapsed < age))
}

/// Whether a file was written in the last ten minutes (IN_USE), so it may still be in use.
pub fn recently_written(path: &Path) -> bool {
    written_within(path, IN_USE)
}

/// Where a full copy is written until it's complete.
pub fn partial_path(dest: &Path) -> PathBuf {
    let mut name = dest.file_name().unwrap_or_default().to_os_string();
    name.push(".partial");
    dest.with_file_name(name)
}

/// A full copy being made. It's written to `<backup>.partial` and takes the backup's name only once it's complete and
/// on disk, so a copy cut off by a crash or a quit never passes for a backup. Edits made through the project's own
/// connection while it runs reach the copy as they're made (SQLite does this for a backup read through the same
/// connection), so it never has to start over and ends as the project stood at its last step.
pub struct Copying {
    /// None once finished.
    backup: Option<NonNull<ffi::sqlite3_backup>>,
    /// None once handed on by end().
    partial: Option<Partial>,
    /// Pages the next step takes; fewer on a slow drive.
    pages: i32,
    /// When the steps started finding the project busy, if the last one did.
    busy_since: Option<Instant>,
    busy_limit: Duration,
}

// SAFETY: the bundled SQLite is built thread-safe, and SbdFile only touches a copy while its own mutex in OpenFiles is
// held, so the backup handle is never used from two threads at once.
unsafe impl Send for Copying {}

impl Copying {
    /// Starts copying `source` to `dest_path`.
    ///
    /// # Safety
    ///
    /// The copy keeps SQLite's handle on `source` without borrowing it, so `source` must stay open until the copy has
    /// ended or been dropped, and must only be used from one thread at a time meanwhile. SbdFile keeps both behind
    /// its own mutex in OpenFiles and declares its copy before its connection, so the copy drops first.
    pub unsafe fn start(source: &Connection, dest_path: &Path) -> Result<Self, String> {
        let path = partial_path(dest_path);
        // One still being written may be a finished copy syncing after a close and reopen: left alone, or its rename
        // would give this unfinished one the backup's name. An older one was cut off and never was a backup.
        if recently_written(&path) {
            return Err("A backup with that name is still being written.".into());
        }
        let _ = fs::remove_file(&path);
        // Made new here, refusing a file that appeared since, before SQLite opens it as an empty database.
        fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
            .map_err(text)?;
        let partial = Partial {
            dest: Some(Connection::open(&path).map_err(text)?),
            path,
            backup_path: dest_path.to_path_buf(),
            store: None,
            lock_wait: store::LOCK_WAIT,
        };
        let dest = partial.dest.as_ref().ok_or("The copy isn't open.")?;
        // Nothing reads the copy until it's renamed, so it needs no journal and no syncs on the way; save() syncs it
        // once, whole.
        dest.pragma_update_and_check(None, "journal_mode", "OFF", |row| row.get::<_, String>(0))
            .map_err(text)?;
        dest.pragma_update(None, "synchronous", "OFF")
            .map_err(text)?;
        // SAFETY: both connections are open and the names are NUL-terminated. The handle is finished before either
        // connection closes: in end() or drop here, and SbdFile drops its copy before its connection.
        let backup = unsafe {
            ffi::sqlite3_backup_init(
                dest.handle(),
                c"main".as_ptr(),
                source.handle(),
                c"main".as_ptr(),
            )
        };
        let Some(backup) = NonNull::new(backup) else {
            // SAFETY: the connection is open; SQLite owns the message, which is copied before it closes.
            return Err(
                unsafe { CStr::from_ptr(ffi::sqlite3_errmsg(dest.handle())) }
                    .to_string_lossy()
                    .into_owned(),
            );
        };
        Ok(Self {
            backup: Some(backup),
            partial: Some(partial),
            pages: STEP_PAGES,
            busy_since: None,
            busy_limit: BUSY_LIMIT,
        })
    }

    /// A shorter busy limit, so a test needn't wait ten seconds.
    #[cfg(test)]
    pub fn set_busy_limit(&mut self, limit: Duration) {
        self.busy_limit = limit;
    }

    /// Keeps this copy's stored files in the store of the backups folder `backups` (store.rs): only a scheduled backup
    /// made as a full copy, whose backups folder isn't inside a synced folder (the caller decides). `files/` is made only
    /// when the copy has something to put there.
    pub fn use_store(&mut self, backups: PathBuf) {
        if let Some(partial) = self.partial.as_mut() {
            partial.store = Some(backups);
        }
    }

    /// A shorter wait for the store's lock, so a test needn't wait ten seconds.
    #[cfg(test)]
    pub fn set_store_lock_wait(&mut self, wait: Duration) {
        if let Some(partial) = self.partial.as_mut() {
            partial.lock_wait = wait;
        }
    }

    /// The file the copy is being written to.
    pub fn path(&self) -> Option<&Path> {
        self.partial.as_ref().map(|partial| partial.path.as_path())
    }

    /// Copies the next few pages, and says whether that was the last of them. A step that ran slow makes the next one
    /// smaller, and a quick one lets it grow back.
    pub fn step(&mut self) -> Result<bool, String> {
        let backup = self.backup.ok_or("The backup copy has already ended.")?;
        let started = Instant::now();
        // SAFETY: the handle is live until finish_handle() takes it.
        let code = unsafe { ffi::sqlite3_backup_step(backup.as_ptr(), self.pages) };
        self.pages = if started.elapsed() > SLOW_STEP {
            (self.pages / 2).max(MIN_STEP_PAGES)
        } else if started.elapsed() < SLOW_STEP / 4 {
            (self.pages * 2).min(STEP_PAGES)
        } else {
            self.pages
        };
        match code {
            ffi::SQLITE_DONE => Ok(true),
            ffi::SQLITE_OK => {
                self.busy_since = None;
                Ok(false)
            }
            // Busy or locked: something held the project for a moment, and the next step tries again.
            ffi::SQLITE_BUSY | ffi::SQLITE_LOCKED => {
                let since = *self.busy_since.get_or_insert(started);
                if since.elapsed() > self.busy_limit {
                    Err("Another program is using the project file, so the backup stopped.".into())
                } else {
                    Ok(false)
                }
            }
            code => Err(error_text(code)),
        }
    }

    /// Ends a complete copy and lets go of the project's connection. The copy still has to be saved.
    pub fn end(mut self) -> Result<Partial, String> {
        self.finish_handle()?;
        self.partial
            .take()
            .ok_or_else(|| "The copy isn't open.".into())
    }

    fn finish_handle(&mut self) -> Result<(), String> {
        let Some(backup) = self.backup.take() else {
            return Ok(());
        };
        // SAFETY: taken out above, so it's finished exactly once. Finishing reports any error a step met.
        match unsafe { ffi::sqlite3_backup_finish(backup.as_ptr()) } {
            ffi::SQLITE_OK => Ok(()),
            code => Err(error_text(code)),
        }
    }
}

impl Drop for Copying {
    fn drop(&mut self) {
        // Before `partial` drops and closes the copy's connection.
        let _ = self.finish_handle();
    }
}

/// A complete copy, not yet on disk under its backup's name. Dropped unsaved, it's deleted.
pub struct Partial {
    /// None once closed.
    dest: Option<Connection>,
    path: PathBuf,
    backup_path: PathBuf,
    /// The backups folder whose store (`files/`) this backup keeps its stored files in (D.7 part 4): None for a migration
    /// backup and a backups folder inside a synced folder, which stay complete.
    store: Option<PathBuf>,
    /// How long it waits for the store's lock before it is made complete instead, this time.
    lock_wait: Duration,
}

impl Partial {
    /// Writes the copy to disk and gives it the backup's name. Syncing hundreds of MB takes a while, so it's called
    /// after letting go of the project, and edits go on meanwhile. A store file the backup names that is gone once it is
    /// named can't be written again here: the backup fails (`save_with` asks the project). Tests only: the app saves
    /// through `save_with`.
    #[cfg(test)]
    pub fn save(self) -> Result<PathBuf, String> {
        self.save_with(&mut |_| Ok(None))
    }

    /// `save`, with `refill` reading a stored file's bytes from the project by SHA-256 (None when it no longer holds
    /// them), for the check after naming.
    ///
    /// For a backup that keeps its files in the store, in this order on the copy's own connection, before it is synced
    /// and named (docs/SBD_FORMAT.md, Backups: the store): its `file_id`, its stored files put in the store and their
    /// bytes emptied, `meta` renamed `backup_meta` with `backup_store`, then a VACUUM. The order of the first and the
    /// third is held by `store_backup_writes_its_file_id_before_renaming_meta` (sbd.rs). The store's lock is held from
    /// the second step until every file the named backup names is checked, and made fresh before each file, the VACUUM,
    /// the sync, the rename and the check; one held by another for ten seconds makes this backup complete instead, and one
    /// lost to another meanwhile fails it. A backup with nothing to store stays complete, and makes no `files/`. A failure
    /// deletes the copy; store files already written stay for the next backup.
    pub fn save_with(mut self, refill: &mut store::Refill<'_>) -> Result<PathBuf, String> {
        let mut stored: Option<(store::StoreLock, Vec<store::Named>, PathBuf)> = None;
        if let Some(dest) = self.dest.take() {
            // Its own file id (D.6b's additions), through the copy's own connection, before it is synced and named.
            give_own_file_id(&dest)?;
            let files = self
                .store
                .clone()
                .filter(|_| store::can_take_form(&dest) && store::has_files_to_store(&dest))
                .and_then(|backups| store::prepare_folder(&backups));
            if let Some(files) = files {
                if let Some(lock) = store::StoreLock::take(&files, self.lock_wait) {
                    let named = store::put_files(&dest, &files, &lock)?;
                    // Nothing could go in the store: the backup stays complete, `meta` and all.
                    if !named.is_empty() {
                        store::take_form(&dest, &lock)?;
                        store::sync_folder(&files);
                        stored = Some((lock, named, files));
                    }
                }
            }
            dest.close().map_err(|(_, error)| text(error))?;
        }
        if let Some((lock, _, _)) = &stored {
            lock.ensure()?;
        }
        // Opened for writing, as Windows needs to flush a file.
        fs::OpenOptions::new()
            .write(true)
            .open(&self.path)
            .and_then(|file| file.sync_all())
            .map_err(text)?;
        #[cfg(test)]
        BEFORE_RENAME.with(|hook| {
            if let Some(hook) = hook.borrow_mut().as_mut() {
                hook(&self.path);
            }
        });
        if let Some((lock, _, _)) = &stored {
            lock.ensure()?;
        }
        rename_new(&self.path, &self.backup_path)?;
        if let Some((lock, named, files)) = stored {
            // Checked after naming, still under the lock; one the project no longer holds fails the backup, which is
            // deleted before the lock is let go of.
            if let Err(error) = store::check_named(&files, &named, &lock, refill) {
                let discarded = discard_named(&self.backup_path, &self.path);
                drop(lock);
                return Err(match discarded {
                    Ok(()) => error,
                    Err(name) => format!("{error} {}", not_deleted(&name)),
                });
            }
        }
        Ok(self.backup_path.clone())
    }
}

/// Said after a failed backup that couldn't be deleted or set back to its partial name (`error.backupNotDeleted`).
pub fn not_deleted(name: &str) -> String {
    format!("The failed backup \"{name}\" couldn't be deleted: delete it from the Backups folder.")
}

/// Deletes a named backup that failed its check, trying once more after a moment (on Windows another program may have
/// it open). One that still can't be deleted is renamed back to its partial name, which the next backup deletes; when
/// that fails too, its name is returned to be said.
pub fn discard_named(named: &Path, partial: &Path) -> Result<(), String> {
    for attempt in 0..2 {
        match fs::remove_file(named) {
            Ok(()) => return Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(_) if attempt == 0 => std::thread::sleep(Duration::from_millis(200)),
            Err(_) => {}
        }
    }
    if fs::rename(named, partial).is_ok() {
        let _ = fs::remove_file(partial);
        return Ok(());
    }
    Err(named
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default())
}

/// Tests only: a hook run with a path.
#[cfg(test)]
pub(crate) type TestHook = Box<dyn FnMut(&Path)>;

#[cfg(test)]
thread_local! {
    /// Tests only: runs in `save_with` just before the lock's last check before the rename, with the partial's path.
    pub(crate) static BEFORE_RENAME: std::cell::RefCell<Option<TestHook>> =
        const { std::cell::RefCell::new(None) };
}

impl Drop for Partial {
    fn drop(&mut self) {
        drop(self.dest.take());
        // A copy cut off before it was saved. Once saved, the file has its backup name and there's nothing here.
        let _ = fs::remove_file(&self.path);
    }
}

/// Renames `from` to `to`, refusing if `to` exists, without the gap between checking and renaming a plain rename
/// would leave (rename replaces whatever is there, on every system).
#[cfg(target_os = "macos")]
pub fn rename_new(from: &Path, to: &Path) -> Result<(), String> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;
    let source = CString::new(from.as_os_str().as_bytes()).map_err(text)?;
    let dest = CString::new(to.as_os_str().as_bytes()).map_err(text)?;
    // SAFETY: both paths are NUL-terminated and outlive the call.
    if unsafe { libc::renamex_np(source.as_ptr(), dest.as_ptr(), libc::RENAME_EXCL) } == 0 {
        return Ok(());
    }
    let error = std::io::Error::last_os_error();
    match error.raw_os_error() {
        Some(libc::EEXIST) => Err("A backup with that name already exists.".into()),
        // A volume without an exclusive rename (some exFAT, SMB and HFS+ drives, where full copies are made).
        Some(libc::ENOTSUP | libc::EINVAL) => link_then_remove(from, to),
        _ => Err(text(error)),
    }
}

#[cfg(not(target_os = "macos"))]
pub fn rename_new(from: &Path, to: &Path) -> Result<(), String> {
    link_then_remove(from, to)
}

/// Renames `from` to `to` only if it can be done without ever replacing a file at `to`: an exclusive rename on a Mac, a
/// hard link then the old name removed elsewhere. A drive with neither fails, rather than fall back to a plain rename
/// (the store's lock, store.rs, is never put back over another's).
pub fn rename_exclusive(from: &Path, to: &Path) -> std::io::Result<()> {
    #[cfg(target_os = "macos")]
    {
        use std::ffi::CString;
        use std::os::unix::ffi::OsStrExt;
        let source = CString::new(from.as_os_str().as_bytes())?;
        let dest = CString::new(to.as_os_str().as_bytes())?;
        // SAFETY: both paths are NUL-terminated and outlive the call.
        if unsafe { libc::renamex_np(source.as_ptr(), dest.as_ptr(), libc::RENAME_EXCL) } == 0 {
            return Ok(());
        }
        let error = std::io::Error::last_os_error();
        if !matches!(error.raw_os_error(), Some(libc::ENOTSUP | libc::EINVAL)) {
            return Err(error);
        }
    }
    fs::hard_link(from, to)?;
    let _ = fs::remove_file(from);
    Ok(())
}

/// A hard link refuses an existing name, and the partial name then goes. A drive without hard links (exFAT) falls
/// back to checking first.
fn link_then_remove(from: &Path, to: &Path) -> Result<(), String> {
    match fs::hard_link(from, to) {
        // The backup is there under its name; a partial name left behind goes with the next backup.
        Ok(()) => {
            let _ = fs::remove_file(from);
            Ok(())
        }
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
            Err("A backup with that name already exists.".into())
        }
        Err(_) if to.exists() => Err("A backup with that name already exists.".into()),
        Err(_) => fs::rename(from, to).map_err(text),
    }
}

fn error_text(code: i32) -> String {
    // SAFETY: SQLite returns a static, NUL-terminated message for every code.
    let message = unsafe { CStr::from_ptr(ffi::sqlite3_errstr(code)) };
    format!("The backup copy failed: {}.", message.to_string_lossy())
}

fn text(error: impl std::fmt::Display) -> String {
    error.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_the_partial_copy_after_its_backup() {
        assert_eq!(
            partial_path(Path::new("/p/Backups/Bey 2026-11-03 09-00.sbd")),
            Path::new("/p/Backups/Bey 2026-11-03 09-00.sbd.partial")
        );
    }

    #[test]
    fn renames_without_ever_replacing() {
        let dir = std::env::temp_dir().join(format!("sbd-rename-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let (from, to) = (dir.join("a.partial"), dir.join("a.sbd"));
        fs::write(&from, "new").unwrap();
        fs::write(&to, "old").unwrap();
        assert!(rename_new(&from, &to).is_err());
        assert_eq!(fs::read_to_string(&to).unwrap(), "old");
        fs::remove_file(&to).unwrap();
        rename_new(&from, &to).unwrap();
        assert_eq!(fs::read_to_string(&to).unwrap(), "new");
        assert!(!from.exists());
        fs::remove_dir_all(&dir).unwrap();
    }

    /// A full copy on a drive that keeps no private sizes (HFS+ here; exFAT and network shares are the same) counts in
    /// full toward the cap, rather than as nothing. Runs on a disk image, so it needs hdiutil; it's skipped without.
    #[cfg(target_os = "macos")]
    #[test]
    fn counts_a_whole_file_on_a_drive_without_private_sizes() {
        use std::process::Command;
        let dir = std::env::temp_dir().join(format!("sbd-hfs-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let image = dir.join("plain.dmg");
        let mount = dir.join("mount");
        let made = Command::new("hdiutil")
            .args([
                "create", "-size", "8m", "-fs", "HFS+", "-volname", "sbdtest", "-quiet",
            ])
            .arg(&image)
            .status();
        let attached = made.is_ok_and(|status| status.success())
            && Command::new("hdiutil")
                .args(["attach", "-nobrowse", "-quiet", "-mountpoint"])
                .arg(&mount)
                .arg(&image)
                .status()
                .is_ok_and(|status| status.success());
        if !attached {
            eprintln!("hdiutil couldn't make a disk image here; skipped");
            let _ = fs::remove_dir_all(&dir);
            return;
        }
        let file = mount.join("copy.sbd");
        fs::write(&file, vec![1u8; 1_000_000]).unwrap();
        let own = own_bytes(&file);
        let _ = Command::new("hdiutil")
            .args(["detach", "-quiet"])
            .arg(&mount)
            .status();
        let _ = fs::remove_dir_all(&dir);
        assert_eq!(own.unwrap(), 1_000_000);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_clone_takes_no_space_until_the_original_changes() {
        use std::io::{Seek, SeekFrom, Write};
        let dir = std::env::temp_dir().join(format!("sbd-clone-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let (original, clone) = (dir.join("a.sbd"), dir.join("b.sbd"));
        let _ = fs::remove_file(&original);
        let _ = fs::remove_file(&clone);
        let block: Vec<u8> = (0..4_000_000_u32).map(|i| (i % 251) as u8).collect();
        fs::write(&original, &block).unwrap();
        // The temp folder is on the startup volume, which is APFS on every Mac this app supports.
        clone_file(&original, &clone).unwrap();
        assert!(
            clone_file(&original, &clone).is_err(),
            "never over an existing file"
        );
        assert_eq!(own_bytes(&clone).unwrap(), 0);

        let mut file = fs::OpenOptions::new().write(true).open(&original).unwrap();
        file.seek(SeekFrom::Start(0)).unwrap();
        file.write_all(&[7; 1_000_000]).unwrap();
        file.sync_all().unwrap();
        // The clone alone now holds the old first megabyte.
        let own = own_bytes(&clone).unwrap();
        assert!((1_000_000..1_100_000).contains(&own), "{own}");
        fs::remove_dir_all(&dir).unwrap();
    }
}
