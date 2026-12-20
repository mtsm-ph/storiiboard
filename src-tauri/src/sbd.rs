//! The .sbd project file: one SQLite database per project. This module is the only code that opens one. The UI sends
//! SQL with parameters and gets rows back; the schema and migrations live in TypeScript (src/core/storage), so the
//! MCP server can run the same ones through Node's own SQLite.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime};

use rusqlite::types::{Value, ValueRef};
use rusqlite::{params_from_iter, Connection, OpenFlags, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Number, Value as Json};
use tauri::State;

use crate::backup::{self, Copying, Partial};
use crate::lock::{self, Holder, Lock, Machine};
use crate::picture_door;
use crate::store;

/// The refusal when a sync replaced or rewrote the file while it was open. src/core/storage/driver.ts has the same
/// text, so the page can tell this apart from any other failure and reopen the new version.
pub const CHANGED_ON_DISK: &str =
    "The project file changed on disk since Storiiboard last saved it.";

/// `keep_replaced`'s refusal when no other file took the project's place, so the connection may be reading the newer
/// version (a rewrite in place) and there's no version of its own to keep. src/core/storage/driver.ts has the same
/// text; the page keeps nothing and says nothing of it.
pub const NOT_REPLACED: &str =
    "The project file wasn't replaced by another, so there's no other version to keep.";

/// The refusal of a name already taken, the one a copy under another name can get past (changedNotice.ts reads it).
const NAME_TAKEN: &str = "A file already exists at that path.";

/// A new project's staged name (`staged_path`) longer than a volume allows (`name_fits`): the target's name is too long.
const NAME_TOO_LONG: &str = "That name is too long for this drive. Choose a shorter name.";

/// A staged name already taken: its random part met another file's, which a try again won't.
const STAGED_NAME_TAKEN: &str = "The new project's temporary file name is taken. Try again.";

/// `finish_staged` and `abandon_staged` asked of a handle that isn't a staged file (any more).
pub(crate) const NOT_STAGED: &str = "That isn't a file Storiiboard is making.";

/// The staged file isn't the one `create_staged` made any more, so it is never given the target's name.
const STAGED_CHANGED: &str = "The new project's file changed on disk while it was written.";

/// The open files' lock was poisoned by a panic: nothing more can be opened or closed through it.
const STORAGE_UNAVAILABLE: &str = "Project storage is unavailable.";

/// A file that isn't a project this app made: not SQLite, or holding schema objects the app never makes. The page reads
/// it as `error.notAProject`.
const NOT_A_PROJECT: &str = "This file isn't a Storiiboard project.";

/// How long an edit waits for a lock another program holds on the file: rusqlite's default, set again after a backup
/// step turns it off.
const EDIT_BUSY_TIMEOUT: Duration = Duration::from_secs(5);

/// What the file on disk looked like after this app's last write. If any of it changes, someone else wrote the file:
/// usually a sync service putting a newer version from another computer in its place.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Fingerprint {
    len: u64,
    modified: Option<SystemTime>,
    /// Which file this is, which changes when a file is replaced by a rename: device and inode on macOS and Linux,
    /// volume serial and file index on Windows (`file_snapshot`). Left out (None) of every fingerprint a handle compares
    /// when the file's own identity couldn't be trusted as it opened (`stable_identity`, `trusted_fs`), and then size
    /// and time are the whole check.
    id: Option<(u64, u64)>,
}

/// The file at the path as the checks compare it. A file that can't be read, gone or not, was replaced or deleted under
/// us, or can't be told from one that was: the same refusal.
fn fingerprint(path: &Path) -> Result<Fingerprint, String> {
    read_fingerprint(path).map_err(|_| CHANGED_ON_DISK.to_string())
}

#[cfg(test)]
thread_local! {
    /// Tests only: makes every fingerprint read fail with this OS error code, as a stalled share's or a denied read's.
    static FAIL_FINGERPRINT: std::cell::Cell<Option<i32>> = const { std::cell::Cell::new(None) };
}

#[cfg(test)]
thread_local! {
    /// Tests only: how many queries (`SbdFile::query`) and how many holds of an open file (`OpenFiles::with`) this
    /// thread has made, so a test can count the work one call does instead of timing it.
    pub(crate) static QUERIES: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
    pub(crate) static HOLDS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

/// The file at the path as a fingerprint, or why it couldn't be read, so `swapped_out` can tell a file that's gone
/// (`is_not_found`) from one that couldn't be read just now.
fn read_fingerprint(path: &Path) -> std::io::Result<Fingerprint> {
    #[cfg(test)]
    if let Some(code) = FAIL_FINGERPRINT.with(|fail| fail.get()) {
        return Err(std::io::Error::from_raw_os_error(code));
    }
    platform_fingerprint(path)
}

/// Whether the error says nothing is at the path: NotFound on macOS and Linux; on Windows only ERROR_FILE_NOT_FOUND and
/// ERROR_PATH_NOT_FOUND, never the other codes std also reads as NotFound.
fn is_not_found(error: &std::io::Error) -> bool {
    #[cfg(windows)]
    {
        const ERROR_FILE_NOT_FOUND: i32 = 2;
        const ERROR_PATH_NOT_FOUND: i32 = 3;
        matches!(
            error.raw_os_error(),
            Some(ERROR_FILE_NOT_FOUND | ERROR_PATH_NOT_FOUND)
        )
    }
    #[cfg(not(windows))]
    {
        error.kind() == std::io::ErrorKind::NotFound
    }
}

#[cfg(not(windows))]
fn platform_fingerprint(path: &Path) -> std::io::Result<Fingerprint> {
    let meta = fs::metadata(path)?;
    #[cfg(unix)]
    let id = {
        use std::os::unix::fs::MetadataExt;
        Some((meta.dev(), meta.ino()))
    };
    #[cfg(not(unix))]
    let id = None;
    Ok(Fingerprint {
        len: meta.len(),
        modified: meta.modified().ok(),
        id,
    })
}

/// On Windows the size, the time and the identity come from one handle and one call (`file_snapshot`), so the three
/// always describe the same file.
#[cfg(windows)]
fn platform_fingerprint(path: &Path) -> std::io::Result<Fingerprint> {
    read_file_snapshot(path)
}

/// The file systems whose file index stays with a file for as long as it exists, so a new index means another file.
/// A virtual cloud drive (Google Drive streaming, Box Drive, pCloud) may give the same file a new index after a sync,
/// which would refuse every write after each one; there the identity is None, and size and time remain the check.
/// synced.rs can't tell a streaming drive from a mirrored folder (both carry the cloud files attributes), so the file
/// system's name is the whole test.
/// Only Windows asks; its unit test runs everywhere.
#[cfg_attr(not(windows), allow(dead_code))]
fn trusted_fs(name: &str) -> bool {
    ["NTFS", "ReFS", "FAT32", "FAT", "exFAT"]
        .iter()
        .any(|trusted| trusted.eq_ignore_ascii_case(name))
}

/// Whether two files on a volume of this file system never share an index, so one identity reached by two different
/// keys is one file (`OpenFiles::add`): NTFS and the FAT family, on this computer. Not ReFS: its file id is 128 bits,
/// and the 64-bit index Windows hands back from it isn't guaranteed unique by Microsoft, so two files could read as
/// one and the second be refused as "already open". Not a network share (`remote`), whatever file system the server
/// names: the redirector makes the index up. Keeping an index (`trusted_fs`) is enough to tell this file from the one a
/// sync put at its own path; telling two names apart needs this as well.
/// Only Windows asks; its unit test runs everywhere.
#[cfg_attr(not(windows), allow(dead_code))]
fn unique_ids(name: &str, remote: bool) -> bool {
    !remote
        && ["NTFS", "FAT32", "FAT", "exFAT"]
            .iter()
            .any(|unique| unique.eq_ignore_ascii_case(name))
}

/// The identity of the file at the path, taken twice and kept only when both agree and the file index isn't zero. A
/// network redirector on Windows may report 0, or a fresh number for every handle, and comparing such a number would
/// refuse every edit; then this is None, and size and time remain the check, as they always were on Windows.
/// Whether the file system is one that keeps an identity is decided here, once per handle as it opens (on Windows,
/// `volume_keeps_ids`), never at a later check, where a failed query could read as another file.
pub(crate) fn stable_identity(path: &Path) -> Option<(u64, u64)> {
    identity_on_volume(path).map(|(identity, _)| identity)
}

/// The file at the path as its trusted identity (`stable_identity`) and its size, read so both describe one file; None
/// when the identity can't be trusted here, the file is gone or a read fails (`OpenFiles::create_admitted`).
fn identity_and_size(path: &Path) -> Option<((u64, u64), u64)> {
    let identity = stable_identity(path)?;
    let taken = fingerprint(path).ok()?;
    (taken.id == Some(identity)).then_some((identity, taken.len))
}

/// `stable_identity`, and whether the volume's file system keeps identities unique across names (`unique_ids`), from
/// the same one ask of the volume.
fn identity_on_volume(path: &Path) -> Option<((u64, u64), bool)> {
    let first = fingerprint(path).ok()?.id?;
    let second = fingerprint(path).ok()?.id?;
    if first != second || first.1 == 0 {
        return None;
    }
    let volume = volume_ids(path);
    volume.kept.then_some((first, volume.unique))
}

/// What a file's volume promises of its file index: kept for as long as the file exists (`trusted_fs`), and never
/// shared by two files (`unique_ids`).
struct VolumeIds {
    kept: bool,
    unique: bool,
}

/// Device and inode stay with a file on macOS and Linux, and no two files on one device share an inode.
#[cfg(not(windows))]
fn volume_ids(_path: &Path) -> VolumeIds {
    VolumeIds {
        kept: true,
        unique: true,
    }
}

/// Whether the file's volume keeps a file's index (`trusted_fs`), for the test that reads it.
#[cfg(all(windows, test))]
fn volume_keeps_ids(path: &Path) -> bool {
    volume_ids(path).kept
}

/// A handle that reads only the file's attributes and shares everything, so it never stands in a sync's way.
#[cfg(windows)]
fn attributes_handle(path: &Path) -> std::io::Result<fs::File> {
    use std::os::windows::fs::OpenOptionsExt;
    const FILE_READ_ATTRIBUTES: u32 = 0x80;
    const FILE_SHARE_READ_WRITE_DELETE: u32 = 0x1 | 0x2 | 0x4;
    fs::OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES)
        .share_mode(FILE_SHARE_READ_WRITE_DELETE)
        .open(path)
}

#[cfg(all(test, windows))]
thread_local! {
    /// Tests only: makes the volume query fail, as a network redirector's or a busy volume's might.
    static FAIL_VOLUME_QUERY: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

/// Whether the file's volume names a file system that keeps a file's index for as long as it exists (`trusted_fs`),
/// and one whose indexes are unique across names (`unique_ids`). Asked only as a project opens (`stable_identity`): a
/// failure then means no identity for that handle, size and time remaining the check; a failure later can never be
/// taken for another file.
#[cfg(windows)]
fn volume_ids(path: &Path) -> VolumeIds {
    use std::os::windows::io::AsRawHandle;
    /// MAX_PATH + 1, the size the call asks for a file system's name.
    const NAME_SIZE: usize = 261;
    /// FILE_INFO_BY_HANDLE_CLASS's FileRemoteProtocolInfo: answered only for a file on a network share.
    const FILE_REMOTE_PROTOCOL_INFO: u32 = 13;
    #[link(name = "kernel32")]
    extern "system" {
        fn GetVolumeInformationByHandleW(
            file: *mut std::ffi::c_void,
            volume_name: *mut u16,
            volume_name_size: u32,
            serial: *mut u32,
            max_component: *mut u32,
            flags: *mut u32,
            fs_name: *mut u16,
            fs_name_size: u32,
        ) -> i32;
        fn GetFileInformationByHandleEx(
            file: *mut std::ffi::c_void,
            class: u32,
            information: *mut std::ffi::c_void,
            size: u32,
        ) -> i32;
    }
    let none = VolumeIds {
        kept: false,
        unique: false,
    };
    #[cfg(test)]
    if FAIL_VOLUME_QUERY.with(|fail| fail.get()) {
        return none;
    }
    let Ok(file) = attributes_handle(path) else {
        return none;
    };
    // FILE_REMOTE_PROTOCOL_INFO is 116 bytes; room to spare, as u32s for its alignment.
    let mut protocol = [0u32; 64];
    // SAFETY: the handle is open for the whole call, and the buffer is as long as the size passed says; the call only
    // writes it.
    let remote = unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle(),
            FILE_REMOTE_PROTOCOL_INFO,
            protocol.as_mut_ptr().cast(),
            std::mem::size_of_val(&protocol) as u32,
        )
    } != 0;
    let mut fs_name = [0u16; NAME_SIZE];
    // SAFETY: the handle is open for the whole call; every output it isn't asked for is null, and the name buffer is
    // NAME_SIZE u16s long, as the size passed says.
    let named = unsafe {
        GetVolumeInformationByHandleW(
            file.as_raw_handle(),
            std::ptr::null_mut(),
            0,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            fs_name.as_mut_ptr(),
            NAME_SIZE as u32,
        )
    } != 0;
    if !named {
        return none;
    }
    let fs_name_len = fs_name.iter().position(|&c| c == 0).unwrap_or(NAME_SIZE);
    let name = String::from_utf16_lossy(&fs_name[..fs_name_len]);
    VolumeIds {
        kept: trusted_fs(&name),
        unique: unique_ids(&name, remote),
    }
}

/// The file at the path as Windows describes it through one handle: its size, its last write time and its identity,
/// the volume's serial number and the file index, which change when a sync replaces the file. Windows SQLite doesn't
/// share the open project for deleting, so a local sync can't rename over it, but a sync on a NAS can (Samba doesn't
/// enforce the Windows client's share mode), and Windows SQLite, unlike Unix SQLite, never checks whether its file
/// moved. The identity here is the raw index: whether the file system keeps it was decided once, as the project opened
/// (`stable_identity`), and a handle without an identity leaves it out of every comparison (`fingerprint_now`). The
/// calls are kernel32's, which every Windows program links already, rather than a crate's. None when the file can't be
/// opened or read so.
#[cfg(all(windows, test))]
fn file_snapshot(path: &Path) -> Option<Fingerprint> {
    read_file_snapshot(path).ok()
}

/// `file_snapshot`, with the OS error when the file can't be opened or read so: `swapped_out` counts only "not found" as
/// a file that's gone.
#[cfg(windows)]
fn read_file_snapshot(path: &Path) -> std::io::Result<Fingerprint> {
    use std::os::windows::io::AsRawHandle;
    /// BY_HANDLE_FILE_INFORMATION, with each FILETIME as its two halves.
    #[repr(C)]
    #[derive(Default)]
    struct FileInformation {
        attributes: u32,
        created: [u32; 2],
        accessed: [u32; 2],
        written: [u32; 2],
        volume_serial: u32,
        size_high: u32,
        size_low: u32,
        links: u32,
        index_high: u32,
        index_low: u32,
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GetFileInformationByHandle(
            file: *mut std::ffi::c_void,
            information: *mut FileInformation,
        ) -> i32;
    }
    let file = attributes_handle(path)?;
    let mut information = FileInformation::default();
    // SAFETY: the handle is open for the whole call, and `information` is a BY_HANDLE_FILE_INFORMATION it only writes.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut information) } == 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(Fingerprint {
        len: (u64::from(information.size_high) << 32) | u64::from(information.size_low),
        modified: system_time(information.written),
        id: Some((
            u64::from(information.volume_serial),
            (u64::from(information.index_high) << 32) | u64::from(information.index_low),
        )),
    })
}

/// A FILETIME (its low half first, as Windows lays it out: 100 ns steps since 1601) as a SystemTime; None for zero,
/// which a file system that keeps no time reports.
#[cfg(windows)]
fn system_time(filetime: [u32; 2]) -> Option<SystemTime> {
    const UNIX_EPOCH_TICKS: u64 = 116_444_736_000_000_000;
    let ticks = (u64::from(filetime[1]) << 32) | u64::from(filetime[0]);
    if ticks == 0 {
        return None;
    }
    let span = |t: u64| Duration::new(t / 10_000_000, ((t % 10_000_000) * 100) as u32);
    if ticks >= UNIX_EPOCH_TICKS {
        SystemTime::UNIX_EPOCH.checked_add(span(ticks - UNIX_EPOCH_TICKS))
    } else {
        SystemTime::UNIX_EPOCH.checked_sub(span(UNIX_EPOCH_TICKS - ticks))
    }
}

/// SQLite's own refusal to write into a file that was renamed over or deleted since it opened (macOS and Linux check
/// before a write's journal opens), told in the app's words: the page then reopens the newer file rather than show
/// "attempt to write a readonly database" on every edit. Every other error keeps SQLite's words.
fn sql_error(error: rusqlite::Error) -> String {
    match &error {
        rusqlite::Error::SqliteFailure(failure, _)
            if failure.extended_code == rusqlite::ffi::SQLITE_READONLY_DBMOVED =>
        {
            CHANGED_ON_DISK.into()
        }
        _ => text(error),
    }
}

/// One statement in a batch: SQL with `?` placeholders, and its parameters.
#[derive(Debug, Deserialize)]
pub struct Statement {
    pub sql: String,
    #[serde(default)]
    pub params: Vec<Json>,
}

/// A scheduled backup goes to `Backups/` next to the project; the copy made before a migration sits beside the file.
#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum BackupKind {
    Scheduled,
    Migration,
}

pub type Row = Map<String, Json>;

/// One of a project's scheduled backups, as Settings → Backups and pruning see it.
#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct BackupFile {
    pub name: String,
    /// The space only this backup takes (backup::own_bytes): all of a full copy, next to nothing for a fresh clone.
    pub bytes: u64,
    /// `complete`, `store`, `other` (not a project) or `unknown` (`backup::Form`, a marked one being `complete`), read
    /// off the project's lock by the listing command; `unknown` in a list that didn't read them (`SbdFile::backups`).
    /// Empty (`NOT_READ`), and so left off the wire, for a backup a listing without `now` didn't take from the cache:
    /// the page's `newestComplete` takes an absent form as complete and an absent mark as not marked, so it never picks
    /// one, and no caller without `now` uses forms.
    #[serde(skip_serializing_if = "str::is_empty")]
    pub form: &'static str,
    /// Whether it reads as complete and carries its own mark (`backup::marked`).
    pub marked: bool,
    /// Whether it is the project's complete copy (`complete_copy`, by the page's `now` when it gave one).
    pub complete: bool,
}

impl backup::Form {
    /// The form as the page names it (driver.ts, `BackupForm`).
    fn page_name(self) -> &'static str {
        match self {
            backup::Form::Store => "store",
            backup::Form::Complete | backup::Form::Marked => "complete",
            backup::Form::Other => "other",
            backup::Form::Unknown => "unknown",
        }
    }
}

/// A backup's form as read, with the size and modified time the file had then: the cache's answer stands only while
/// the file still has both (`OpenFiles::backup_form`).
#[derive(Clone, Copy)]
struct CachedForm {
    len: u64,
    modified: Option<SystemTime>,
    form: backup::Form,
}

/// A backup's form in a listing that didn't read it (`OpenFiles::list_backups` with no `now`, not cached): left off the
/// wire.
const NOT_READ: &str = "";

/// A statement with its values bound: SQL and parameters, bytes included.
pub type Bound = (String, Vec<Value>);

/// Tests only: what runs between a write's check and the write (`SbdFile::mid_write`).
#[cfg(test)]
type MidWrite = Box<dyn FnMut(&Path) + Send>;

/// Tests only: a hook run with the file's path when the file it sits in is dropped (`SbdFile::on_drop`).
#[cfg(test)]
pub(crate) struct OnDrop(MidWrite, PathBuf);

#[cfg(test)]
impl Drop for OnDrop {
    fn drop(&mut self) {
        (self.0)(&self.1);
    }
}

#[cfg(test)]
thread_local! {
    /// Tests only: how long Open backup waits for the store's lock (store::LOCK_WAIT in the app).
    static OPEN_BACKUP_LOCK_WAIT: std::cell::Cell<Duration> = const { std::cell::Cell::new(store::LOCK_WAIT) };
    /// Tests only: runs in Open backup's copy between its VACUUM INTO and its rebuild, with the backups folder.
    static OPEN_BACKUP_MID: std::cell::RefCell<Option<MidWrite>> = const { std::cell::RefCell::new(None) };
    /// Tests only: runs in `SbdFile::open` after SQLite opened the file and before its identity is taken, so a test can
    /// rename another file over the project at exactly that moment. Per thread, as each test runs on its own.
    static MID_OPEN: std::cell::RefCell<Option<MidWrite>> = const { std::cell::RefCell::new(None) };
    /// Tests only: runs at open between the identity and the fingerprint (`open_snapshot`), so a test can rename another
    /// file over the project there; true makes the fingerprint's read fail, as a one-off stat failure would.
    static BETWEEN_OPEN_READS: std::cell::RefCell<Option<BetweenReads>> = const { std::cell::RefCell::new(None) };
    /// Tests only: runs in `OpenFiles::create_admitted` once the admit was refused and the new file closed, before what
    /// is at the path is compared with what create left, so a test can put another file there or write to it.
    static REFUSED_CREATE: std::cell::RefCell<Option<MidWrite>> = const { std::cell::RefCell::new(None) };
    /// Tests only: runs in `OpenFiles::finish_staged` and `abandon_staged` once the staged file is closed, before it is
    /// checked, renamed or removed, so a test can put another file at the staged name or at the target there.
    static STAGED_CLOSED: std::cell::RefCell<Option<MidWrite>> = const { std::cell::RefCell::new(None) };
}

/// A file's identity (`Fingerprint::id`): device and inode, or volume serial and file index.
type Identity = (u64, u64);

/// Tests only: what runs between the identity and the fingerprint at open; true fails the fingerprint's read.
#[cfg(test)]
type BetweenReads = Box<dyn FnMut(&Path) -> bool + Send>;

/// The file's identity and its fingerprint as a project opens, taken one after the other: None when they don't describe
/// the same file (a sync renamed another over it in between) or the fingerprint couldn't be read, so `open` tries again
/// rather than record a fingerprint of one file under the identity of another.
/// The middle value says whether the identity may be compared with another file's opened by a different key
/// (`unique_ids`).
fn open_snapshot(path: &Path) -> Option<(Option<Identity>, bool, Fingerprint)> {
    let on_volume = identity_on_volume(path);
    let identity = on_volume.map(|(identity, _)| identity);
    let unique = on_volume.is_some_and(|(_, unique)| unique);
    #[cfg(test)]
    let failed =
        BETWEEN_OPEN_READS.with(|hook| hook.borrow_mut().as_mut().is_some_and(|hook| hook(path)));
    #[cfg(not(test))]
    let failed = false;
    let mut taken = if failed { None } else { fingerprint(path).ok() }?;
    match identity {
        Some(id) if taken.id != Some(id) => return None,
        None => taken.id = None,
        Some(_) => {}
    }
    Some((identity, unique, taken))
}

pub struct SbdFile {
    /// Tests only: runs as the file is dropped, before anything else in it closes, so a test can hold a close there as
    /// a stalled share would. First, so it drops first.
    #[cfg(test)]
    on_drop: Option<OnDrop>,
    /// A full backup copy being made a step at a time. Declared before `conn` so it's dropped first: SQLite's backup
    /// must end before the connection it reads from closes.
    copying: Option<Copying>,
    conn: Connection,
    path: PathBuf,
    fingerprint: Fingerprint,
    /// The identity of the file this connection writes to (see `Fingerprint`), taken when it opened: a SQLite
    /// connection never changes files, so this is its identity for as long as it's open, whatever a sync puts at the
    /// path later. rusqlite exposes no descriptor to fstat, so the open-time identity stands in for it, and `open`
    /// makes sure it is the file SQLite opened. None where it can't be trusted (`stable_identity`).
    identity: Option<(u64, u64)>,
    /// Whether `identity` may be compared with that of a file opened by another key (`unique_ids`): the volume's file
    /// system, recorded as it opened.
    unique_identity: bool,
    /// SQLite's `data_version` after this app's last write: it changes when another connection or program commits to
    /// the file, which size and time can miss (a rewrite in place within the clock's step). None when it couldn't be
    /// read again after a compaction, or after a failed transaction that moved it or left it unreadable (`run_tx`):
    /// then it's taken afresh at the next check whose fingerprint matches.
    data_version: Option<i64>,
    /// Set once this handle has refused a write because the file changed on disk. The page then reopens the file with
    /// a new handle while this one is still open; from here on this one writes nothing, its lock included, so it can't
    /// overwrite the new handle's lock and then delete it on close.
    replaced: bool,
    /// `replaced` as OpenFiles reads it without this file's lock (`OpenFiles::add`): set with it, in `poison`, so a
    /// replaced handle gives its path's place to the reopen while it waits to be closed.
    gave_way: Arc<AtomicBool>,
    /// The one key for this file whatever spelling of its path reached it (`file_key`), taken as it opened: OpenFiles
    /// keeps one live handle per key, and the lock file is written beside it.
    key: PathBuf,
    /// Where its lock file goes (`lock_place`): beside the resolved path, else the path as written, never the key's
    /// lowercased text.
    lock_place: PathBuf,
    /// Set when the app quits (`OpenFiles::close_all`) or the file closes (`OpenFiles::close`), read here without the
    /// outer lock: a backup copy stops at its next step rather than take another on a share that may stall, and a
    /// conversion of its backups ends `Held` between its steps.
    stopping: Arc<AtomicBool>,
    /// Tests only: makes the next `BEGIN IMMEDIATE` of a compaction fail as SQLite does for a file renamed over.
    #[cfg(test)]
    begin_moved: bool,
    /// Tests only: runs between a write's check and the write itself, so a test can rename another file over the
    /// project at exactly the moment a sync would.
    #[cfg(test)]
    mid_write: Option<MidWrite>,
    /// Tests only: runs once, inside the next transaction after its first statement, once SQLite's journal is open.
    #[cfg(test)]
    mid_tx: Option<MidWrite>,
    /// Tests only: runs just before each transaction begins (`before_begin`).
    #[cfg(test)]
    before_begin: Option<MidWrite>,
    /// Tests only: how many of the next reads of `data_version` after a compaction fail.
    #[cfg(test)]
    failing_version_reads: u32,
    /// Tests only: runs in each backup step under this file's lock, before the step copies (`step_backup`), so a test
    /// can hold a step there as a stalled network share would.
    #[cfg(test)]
    mid_step: Option<MidWrite>,
    /// Tests only: why the last full copy `start_backup` began was one (`backup::FullBy`).
    #[cfg(test)]
    last_full_by: Option<backup::FullBy>,
    /// Held while the project is open; dropping the file drops the lock, which removes it.
    lock: Option<Lock>,
    /// Where scheduled backups go when it isn't `Backups/` beside the file: a folder on this computer, for a project
    /// in a synced folder (place_backups).
    local_backups: Option<PathBuf>,
    /// Whether a full-copy scheduled backup keeps its stored files in the backups folder's store (D.7 part 4): set by
    /// `sbd_place_backups`, never for a backups folder inside a synced folder; off until the page places the backups.
    store_ok: bool,
    /// What the last sweep of the store kept because a backup in the folder couldn't be read (Settings → Backups).
    store_kept: Option<store::Kept>,
}

impl SbdFile {
    /// Makes a new, empty project file. Refuses to touch a file that already exists.
    pub fn create(path: &Path) -> Result<Self, String> {
        check_extension(path)?;
        if path.exists() {
            return Err("A file already exists at that path.".into());
        }
        let flags = OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE;
        let conn = Connection::open_with_flags(path, flags).map_err(text)?;
        // Refused once SQLite made the file (its first read, or the snapshot after it), the empty file goes again, so a
        // failed New leaves nothing behind. Nothing was there before (checked above), so what's there is the file it
        // made; `configure` has dropped the connection by the time it returns its error, so Windows lets it go.
        Self::configure(conn, path).inspect_err(|_| {
            let _ = fs::remove_file(path);
        })
    }

    /// A new, empty project under a staged name (`staged_path`), for a file that must be whole or not there (Import
    /// project data, a department's copy): made with `create_new`, so it is refused if anything is there, and hidden
    /// on Windows as a draft is; SQLite then opens the empty file as a new database. Not named .sbd, so no dialog, Recent
    /// list or backup takes it for a project. Refused once made, it goes again, as in `create`.
    fn create_staged(path: &Path) -> Result<Self, String> {
        create_draft(path).map_err(|error| match error.kind() {
            std::io::ErrorKind::AlreadyExists => STAGED_NAME_TAKEN.to_string(),
            _ => text(error),
        })?;
        let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)
            .map_err(text)
            .inspect_err(|_| {
                let _ = fs::remove_file(path);
            })?;
        Self::configure(conn, path).inspect_err(|_| {
            let _ = fs::remove_file(path);
        })
    }

    pub fn open(path: &Path) -> Result<Self, String> {
        check_extension(path)?;
        if !path.is_file() {
            return Err("There's no project file at that path.".into());
        }
        let flags = OpenFlags::SQLITE_OPEN_READ_WRITE;
        // The identity is taken after SQLite opened the file and read it, so a sync that renamed a newer version over
        // the project in between would have the new file's identity recorded for a connection that writes to the old
        // one: every edit of the session into an orphan. So the path's identity is taken before the open as well, and
        // when the two differ the file was replaced while opening: the connection is dropped and the file opened once
        // more. Replaced twice running, the open is refused, in the words the page reopens on.
        // The identity and fingerprint taken after the open must describe one file too (`open_snapshot`): when they
        // don't, or the fingerprint couldn't be read, the open goes round again the same way.
        for _ in 0..2 {
            let before = stable_identity(path);
            let conn = Connection::open_with_flags(path, flags).map_err(text)?;
            // Untrusted before the first read below, so no schema object in a received file can call a function SQLite
            // doesn't mark safe while the file is looked at.
            conn.pragma_update(None, "trusted_schema", "OFF")
                .map_err(text)?;
            // A backup in the store's form (D.7 part 4) is no project: refused before anything else reads or sets it.
            if let Some(refusal) = store::refusal(&conn) {
                return Err(refusal.into());
            }
            #[cfg(test)]
            MID_OPEN.with(|hook| {
                if let Some(hook) = hook.borrow_mut().as_mut() {
                    hook(path);
                }
            });
            match Self::configure(conn, path) {
                Ok(file) if file.identity == before => return Ok(file),
                Ok(_) => {}
                Err(error) if error == CHANGED_ON_DISK => {}
                Err(error) => return Err(error),
            }
        }
        Err(CHANGED_ON_DISK.into())
    }

    /// Copies a .sbd that isn't open here, such as a backup, to a new file, for Open backup and Open a copy: the person
    /// edits the copy, never the backup, which pruning may delete later. The source is opened read-only and copied with
    /// VACUUM INTO, so a copy is consistent even if another program has the source open. Refuses to overwrite. The copy
    /// is a hidden draft (D.6b's additions): the page gives it its own file id, then names it (keep_copy), so a crash
    /// never leaves a copy holding the project's id under a project's name; one cut off by an error is deleted.
    ///
    /// A backup in the store's form (D.7 part 4) is rebuilt complete in the draft (store::rebuild), from `files/` beside
    /// the backup copied, and what the rebuild couldn't find is returned; None for any other file. One in a newer form
    /// is refused, and its draft deleted.
    pub fn copy(source: &Path, dest: &Path) -> Result<Option<store::Rebuilt>, String> {
        check_extension(source)?;
        check_extension(dest)?;
        if !source.is_file() {
            return Err("There's no project file at that path.".into());
        }
        if dest.exists() {
            return Err("A file already exists at that path.".into());
        }
        let conn =
            Connection::open_with_flags(source, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(text)?;
        // As `open` (S1.2): untrusted before the first read, and a file holding a trigger or a view refused before any
        // copy is made. The copy would carry it into the draft, where the rebuild's deletes and inserts would run it
        // before the open that follows could refuse the draft.
        conn.pragma_update(None, "trusted_schema", "OFF")
            .map_err(text)?;
        let foreign =
            holds_foreign_schema(&conn).map_err(|error| match error.sqlite_error_code() {
                Some(rusqlite::ErrorCode::NotADatabase) => NOT_A_PROJECT.to_string(),
                _ => text(error),
            })?;
        if foreign {
            return Err(NOT_A_PROJECT.into());
        }
        let dest_text = dest.to_str().ok_or("The copy's path isn't valid text.")?;
        // A backup in the store's form (D.7 part 4): the store's lock is held, waiting for it as a backup does, from
        // before its copy until its rebuild ends, so no sweep takes a file it names meanwhile. One that stays held is
        // read without it: a file a sweep took is then said as not found, never lost silently.
        let backups = source.parent().unwrap_or(Path::new(""));
        #[cfg(not(test))]
        let wait = store::LOCK_WAIT;
        #[cfg(test)]
        let wait = OPEN_BACKUP_LOCK_WAIT.with(|wait| wait.get());
        let store_lock = match store::form(&conn) {
            Ok(store::Form::Store) => store::existing_folder(backups)
                .and_then(|files| store::StoreLock::take(&files, wait)),
            _ => None,
        };
        // Made new, empty and hidden first, refusing a file there; VACUUM INTO accepts an empty file.
        create_draft(dest).map_err(|error| match error.kind() {
            std::io::ErrorKind::AlreadyExists => "A file already exists at that path.".to_string(),
            _ => text(error),
        })?;
        // Made fresh just before the copy, so a wait for it never leaves it close to stale.
        if let Some(lock) = &store_lock {
            lock.refresh();
        }
        let copied = conn
            .execute("VACUUM INTO ?1", [dest_text])
            .map(|_| ())
            .map_err(|error| match error.sqlite_error_code() {
                Some(rusqlite::ErrorCode::NotADatabase) => {
                    "This file isn't a Storiiboard project.".into()
                }
                _ => text(error),
            });
        let rebuilt = copied.and_then(|()| {
            let draft = Connection::open(dest).map_err(text)?;
            // The source was refused above if it held a trigger or a view; untrusted here too, as every connection to a
            // file the app didn't make.
            draft
                .pragma_update(None, "trusted_schema", "OFF")
                .map_err(text)?;
            // The source was read before the copy: one replaced meanwhile by a file holding a trigger or a view is
            // refused here, before the rebuild's writes could run it.
            if holds_foreign_schema(&draft).map_err(text)? {
                return Err(NOT_A_PROJECT.into());
            }
            // Nothing reads the draft until it's named, so it needs no journal (as a backup's copy).
            draft
                .pragma_update_and_check(None, "journal_mode", "OFF", |row| row.get::<_, String>(0))
                .map_err(text)?;
            let rebuilt = match store::form(&draft).map_err(text)? {
                store::Form::Complete => None,
                store::Form::Newer => return Err(store::NEWER_BACKUP.into()),
                store::Form::Store => {
                    // A backup with no folder (a root) has no store beside it: every file then reads as not found.
                    let files = backups.join(store::FOLDER);
                    #[cfg(test)]
                    OPEN_BACKUP_MID.with(|hook| {
                        if let Some(hook) = hook.borrow_mut().as_mut() {
                            hook(backups);
                        }
                    });
                    Some(store::rebuild(&draft, &files, store_lock.as_ref())?)
                }
            };
            draft.close().map_err(|(_, error)| text(error))?;
            Ok(rebuilt)
        });
        drop(store_lock);
        if rebuilt.is_err() {
            let _ = fs::remove_file(dest);
        }
        rebuilt
    }

    /// Open version (1.23): a consistent copy of this open project, made through its own connection. A second
    /// connection would skip the check below and hold a shared lock on the project for the whole copy, which keeps
    /// edits waiting up to five seconds and then fails them. The copy gets the same check as a write, before and after,
    /// so a file a sync has replaced is never copied as if it were current. It's made in a file created here, empty
    /// and new, so nothing is overwritten, and a copy cut off by an error is deleted.
    pub fn save_copy(&mut self, dest: &Path) -> Result<(), String> {
        check_extension(dest)?;
        self.check_unchanged()?;
        let dest_text = dest.to_str().ok_or("The copy's path isn't valid text.")?;
        // create_new fails on any file already there, in one step; VACUUM INTO accepts an empty file. Hidden, as a
        // draft: the leading dot hides it on a Mac, the attribute on Windows (as for lock files), so one a crash
        // leaves behind isn't there in Explorer to be opened and edited as if it were the version.
        create_draft(dest).map_err(|error| match error.kind() {
            std::io::ErrorKind::AlreadyExists => "A file already exists at that path.".to_string(),
            _ => text(error),
        })?;
        let copied = self
            .conn
            .execute("VACUUM INTO ?1", [dest_text])
            .map(|_| ())
            .map_err(text)
            .and_then(|()| self.check_unchanged());
        if copied.is_err() {
            let _ = fs::remove_file(dest);
        }
        copied
    }

    /// The version that was being edited, kept when a sync replaced the project (file-swapped-words): on the reopen
    /// path, before this handle closes, the page asks for a copy of the file this connection still reads. On macOS and
    /// Linux a file renamed over stays readable through the connection that has it open, and it holds every edit made
    /// since the versions parted, which the newer file may not. So unlike every other copy this one skips
    /// `check_unchanged`: the file being replaced is the point. SQLite's own copy (VACUUM INTO, only reading this file),
    /// never a raw file copy, into the backups folder under `<Project> (replaced YYYY-MM-DD HH-mm).sbd`
    /// (`is_replaced_name`), which is never a backup name, so pruning neither keeps nor deletes it.
    /// Only when another file really took this one's place (`swapped_out`): after a rewrite in place (Windows, or any
    /// system), or a refusal with nothing replaced (a stalled share, a failed check), this connection reads the newer
    /// file, or a torn one, and a copy of it would be called the version being edited. Then it refuses with
    /// NOT_REPLACED and writes nothing.
    /// Written under `<name>.partial`, synced, then given its name without replacing anything (`backup::rename_new`),
    /// so a copy cut off by a crash never passes for the version; one an error cut off is deleted, and one a crash left
    /// is deleted with the backups' leftovers (`remove_leftover_copies`). Beside the project, only the Backups folder
    /// itself is made, in the project's folder as it stands: a folder moved or deleted under the project is never made
    /// again. A synced project's backups folder, in the app's own data (`place_backups`), is made whole.
    pub fn keep_replaced(&mut self, file_name: &str) -> Result<PathBuf, String> {
        if !is_replaced_name(self.stem()?, file_name) {
            return Err(format!(
                "\"{file_name}\" isn't a name for a replaced version of this project."
            ));
        }
        if !self.swapped_out() {
            return Err(NOT_REPLACED.into());
        }
        let dir = self.backups_dir()?;
        if self.local_backups.is_some() {
            // A synced project's backups folder is in the app's own data, never the project's folder, and is made with
            // every folder above it, as on a computer where no backup has been made yet.
            fs::create_dir_all(&dir).map_err(text)?;
        } else {
            if !self.dir()?.is_dir() {
                return Err("The project's folder isn't there any more.".into());
            }
            match fs::create_dir(&dir) {
                Err(error) if error.kind() != std::io::ErrorKind::AlreadyExists => {
                    return Err(text(error))
                }
                _ => {}
            }
        }
        let dest = dir.join(file_name);
        if dest.exists() {
            return Err(NAME_TAKEN.into());
        }
        let draft = backup::partial_path(&dest);
        let draft_text = draft.to_str().ok_or("The copy's path isn't valid text.")?;
        fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&draft)
            .map_err(|error| match error.kind() {
                std::io::ErrorKind::AlreadyExists => NAME_TAKEN.to_string(),
                _ => text(error),
            })?;
        self.mid_write();
        let kept = self
            .conn
            .execute("VACUUM INTO ?1", [draft_text])
            .map(|_| ())
            .map_err(text)
            // Its own file id (D.6b's additions), as every backup has, before it is synced and named.
            .and_then(|()| backup::give_file_own_id(&draft))
            .and_then(|()| {
                // Opened for writing, as Windows needs to flush a file.
                fs::OpenOptions::new()
                    .write(true)
                    .open(&draft)
                    .and_then(|file| file.sync_all())
                    .map_err(text)
            })
            .and_then(|()| {
                backup::rename_new(&draft, &dest).map_err(|error| {
                    if dest.exists() {
                        NAME_TAKEN.to_string()
                    } else {
                        error
                    }
                })
            });
        if let Err(error) = kept {
            let _ = fs::remove_file(&draft);
            return Err(error);
        }
        Ok(dest)
    }

    /// Whether the file at the path is another one than this connection reads: gone, or with another identity. False
    /// where the identity can't be trusted (None): size and time alone can't tell a file renamed over from one
    /// rewritten in place, and after a rewrite in place this connection reads the newer file.
    /// Gone means "not found" only: a read that failed otherwise (a stalled share, a denied read) can't say whether the
    /// file at the path is another, so nothing is kept.
    fn swapped_out(&self) -> bool {
        match self.identity {
            Some(identity) => match read_fingerprint(&self.path) {
                Ok(now) => now.id != Some(identity),
                Err(error) => is_not_found(&error),
            },
            None => false,
        }
    }

    fn configure(conn: Connection, path: &Path) -> Result<Self, String> {
        // Before anything reads the file, so no schema object can call a function SQLite doesn't mark safe (`open` has
        // set it already, before its own first read; `create` and `create_staged` come straight here).
        conn.pragma_update(None, "trusted_schema", "OFF")
            .map_err(text)?;
        // The rollback journal, not WAL: WAL keeps -wal and -shm files beside the project, and Dropbox or email can
        // split them from it. This is also the first read of the file, so it's where a non-SQLite file fails.
        let mode: String = conn
            .pragma_update_and_check(None, "journal_mode", "DELETE", |row| row.get(0))
            .map_err(|error| match error.sqlite_error_code() {
                Some(rusqlite::ErrorCode::NotADatabase) => {
                    "This file isn't a Storiiboard project.".to_string()
                }
                _ => text(error),
            })?;
        if !mode.eq_ignore_ascii_case("delete") {
            return Err(format!(
                "Couldn't set the project's journal mode (got {mode})."
            ));
        }
        // The app's schema has no triggers or views. A received file holding one would run its SQL on this person's
        // later edits and carry it into every backup, so it is no project of ours; and with trusted_schema off (above),
        // no schema object can call a function SQLite doesn't mark safe meanwhile.
        if holds_triggers_or_views(&conn)? {
            return Err(NOT_A_PROJECT.into());
        }
        // FULL syncs every commit, so an acknowledged edit survives a crash or a power cut. On a Mac, plain fsync
        // leaves the data in the drive's cache; fullfsync flushes it. It does nothing on other systems.
        conn.pragma_update(None, "synchronous", "FULL")
            .map_err(text)?;
        conn.pragma_update(None, "fullfsync", "ON").map_err(text)?;
        conn.pragma_update(None, "foreign_keys", "ON")
            .map_err(text)?;
        // Deleted rows are overwritten with zeros, so what Empty Trash and Clean up delete is gone from the file itself
        // (and from every backup and pack made after), not left in its free pages.
        conn.pragma_update(None, "secure_delete", "ON")
            .map_err(text)?;
        let data_version = conn
            .query_row("PRAGMA data_version", [], |row| row.get(0))
            .map_err(text)?;
        let (identity, unique_identity, fingerprint) =
            open_snapshot(path).ok_or(CHANGED_ON_DISK)?;
        let (key, lock_place) = resolve(path);
        Ok(Self {
            #[cfg(test)]
            on_drop: None,
            copying: None,
            identity,
            unique_identity,
            fingerprint,
            data_version: Some(data_version),
            replaced: false,
            gave_way: Arc::new(AtomicBool::new(false)),
            key,
            lock_place,
            stopping: Arc::new(AtomicBool::new(false)),
            #[cfg(test)]
            begin_moved: false,
            #[cfg(test)]
            mid_write: None,
            #[cfg(test)]
            mid_tx: None,
            #[cfg(test)]
            before_begin: None,
            #[cfg(test)]
            failing_version_reads: 0,
            #[cfg(test)]
            mid_step: None,
            #[cfg(test)]
            last_full_by: None,
            conn,
            path: path.to_path_buf(),
            lock: None,
            local_backups: None,
            store_ok: false,
            store_kept: None,
        })
    }

    /// Puts scheduled backups in `local_root/<Project> <key>/` instead of beside the project, or back beside it with
    /// None. The key comes from the file's id (meta `file_id`) and its path, so two copies of a project, even with the
    /// same name, never share a folder, and pruning never reaches the other's backups.
    pub fn place_backups(&mut self, local_root: Option<&Path>) -> Result<PathBuf, String> {
        self.local_backups = match local_root {
            None => None,
            Some(root) => {
                // A file without the id (or, in tests, without a meta table) is keyed by its path alone.
                let rows = self
                    .query("SELECT value FROM meta WHERE key = 'file_id'", &[])
                    .unwrap_or_default();
                let file_id = rows
                    .first()
                    .and_then(|row| row.get("value"))
                    .and_then(|value| value.as_str())
                    .unwrap_or_default()
                    .to_owned();
                let path = self
                    .path
                    .canonicalize()
                    .unwrap_or_else(|_| self.path.clone());
                let key = fnv1a(format!("{file_id}\n{}", path.display()).as_bytes());
                Some(root.join(format!("{} {:08x}", self.stem()?, key as u32)))
            }
        };
        self.backups_dir()
    }

    /// Writes this computer's lock next to the project (see lock.rs). Best effort: a read-only folder gets none. Beside
    /// the file's resolved path (`lock_place`), so two spellings of its path meet one lock, on this computer and on
    /// another, under the file's name as it is on disk.
    pub fn take_lock(&mut self, machine: &Machine) {
        self.lock = Lock::take(&self.lock_place, machine, lock::now_ms());
    }

    pub fn refresh_lock(&mut self) -> Result<(), String> {
        // A handle that has seen the file replaced writes nothing more: the page is opening the new file with another
        // handle, whose lock this one would overwrite and then, on close, delete as its own.
        if self.replaced {
            return Ok(());
        }
        match &mut self.lock {
            Some(lock) => lock.refresh(lock::now_ms()),
            None => Ok(()),
        }
    }

    /// The file at the path as the fingerprint compares it: without its identity when this connection has none.
    fn fingerprint_now(&self) -> Result<Fingerprint, String> {
        let mut now = fingerprint(&self.path)?;
        if self.identity.is_none() {
            now.id = None;
        }
        Ok(now)
    }

    /// Refuses to go on if the file isn't the one this app last wrote: writing to it would either land in a file a
    /// sync has already replaced (and vanish on close) or mix two computers' edits in one database.
    /// A refusal poisons the handle, even one a one-off failure to read the file caused: otherwise the next edit would
    /// pass while `refresh_lock` stayed off for good, and five minutes later another computer would open the project
    /// unwarned. So once refused, everything after refuses too, and the page reopens the file.
    fn check_unchanged(&mut self) -> Result<(), String> {
        match self.fingerprint_now() {
            Ok(now) if !self.replaced && now == self.fingerprint => Ok(()),
            _ => {
                self.poison();
                Err(CHANGED_ON_DISK.into())
            }
        }
    }

    /// Before a compaction, besides `check_unchanged`: SQLite's `data_version` moves when another connection or program
    /// committed to the file since this app's last write, which a rewrite in place can do without changing its size or
    /// (within the clock's step) its time. Kept out of `check_unchanged`, which a backup step runs without waiting on
    /// another program's lock, since reading the pragma waits on one. As a transaction does (`run_tx`), it compares
    /// under the write lock, so no commit can slip in between the comparison and the VACUUM: in exclusive locking mode
    /// the reserved lock `BEGIN IMMEDIATE` takes is kept after its `ROLLBACK`, and it stays held into the VACUUM, while
    /// readers read on. Unknown since a failed re-read (`version_after_compact`), it's taken here, the fingerprint
    /// having just matched. Whatever it returns, `unlock_after_compact` must follow.
    fn lock_unwritten_elsewhere(&mut self) -> Result<(), String> {
        self.set_locking_mode("EXCLUSIVE")?;
        self.before_begin();
        #[cfg(test)]
        if std::mem::take(&mut self.begin_moved) {
            return Err(sql_error(rusqlite::Error::SqliteFailure(
                rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_READONLY_DBMOVED),
                None,
            )));
        }
        self.conn
            .execute_batch("BEGIN IMMEDIATE")
            .map_err(sql_error)?;
        let now = self
            .conn
            .query_row("PRAGMA data_version", [], |row| row.get::<_, i64>(0))
            .map_err(sql_error);
        // Nothing was written: a rollback ends the transaction and keeps its reserved lock, which lets readers (the MCP
        // server) read on while no other writer can begin. A commit here, in exclusive mode, would take the exclusive
        // lock and block every reader until the VACUUM ends.
        let ended = self.conn.execute_batch("ROLLBACK").map_err(sql_error);
        let now = now?;
        ended?;
        match self.data_version {
            Some(version) if version != now => {
                self.poison();
                return Err(CHANGED_ON_DISK.into());
            }
            _ => self.data_version = Some(now),
        }
        // Back to normal locking now, with no read in between: the lock already held carries into the VACUUM, and is
        // given up when it ends. Left in exclusive mode, the VACUUM's commit would keep its journal beside the project
        // (zeroed, not deleted), where a sync could carry it off and a backup take it for an unfinished write.
        self.set_locking_mode("NORMAL")
    }

    /// Sets SQLite's locking mode and requires the mode it reports back to be that one: SQLite answers with the mode
    /// in force, and one it didn't take would leave the lock held, or not held, other than the compaction assumes.
    fn set_locking_mode(&self, mode: &str) -> Result<(), String> {
        let now = self
            .conn
            .pragma_update_and_check(None, "locking_mode", mode, |row| row.get::<_, String>(0))
            .map_err(sql_error)?;
        if now.eq_ignore_ascii_case(mode) {
            Ok(())
        } else {
            Err(format!(
                "Couldn't set the project's locking mode (got {now})."
            ))
        }
    }

    /// Normal locking after a compaction or a failure on the way to it, and the lock given up at a read of the file,
    /// made here, so other programs (the MCP server, a second computer's check) can write it again. Best effort: a
    /// failure here leaves the lock until the connection closes, which refuses nothing of this app's.
    fn unlock_after_compact(&mut self) {
        // A transaction left open by a failure in `lock_unwritten_elsewhere`.
        if !self.conn.is_autocommit() {
            let _ = self.conn.execute_batch("ROLLBACK");
        }
        let _ = self
            .conn
            .pragma_update_and_check(None, "locking_mode", "NORMAL", |row| {
                row.get::<_, String>(0)
            });
        let _ = self
            .conn
            .query_row("SELECT count(*) FROM sqlite_master", [], |row| {
                row.get::<_, i64>(0)
            });
    }

    /// `data_version` read again after a compaction (a VACUUM resets the page cache, which can move it): None when the
    /// read fails.
    fn version_after_compact(&mut self) -> Option<i64> {
        #[cfg(test)]
        if self.failing_version_reads > 0 {
            self.failing_version_reads -= 1;
            return None;
        }
        self.conn
            .query_row("PRAGMA data_version", [], |row| row.get(0))
            .ok()
    }

    /// Every later write refuses (no real file is u64::MAX bytes long), and the lock is left alone from here on.
    fn poison(&mut self) {
        self.fingerprint.len = u64::MAX;
        self.replaced = true;
        self.gave_way.store(true, Ordering::SeqCst);
    }

    /// After every write to the project (a transaction, committed or not, and a compaction): records the file as the
    /// write left it, but only when the file now at the path is the one this connection writes to. A sync that renamed
    /// a newer version over the project while the write ran (a rename over an open file works on macOS and Linux) left
    /// the write in the old, unlinked file; taking the new file's fingerprint would let every later edit pass the check
    /// and go into that orphan, gone on close. So a different identity, or no file at all, poisons the fingerprint,
    /// every later write refuses too, and the page reopens the newer file. On macOS and Linux SQLite itself refuses to
    /// begin a write into a file renamed over (`sql_error`), so this guards the window after the journal opened and
    /// before the commit ended; on Windows, where SQLite has no such check, it guards the whole write (see `file_snapshot`).
    /// Where the identity can't be trusted it is None on both sides, and size and time remain the check.
    fn settle_after_write(&mut self) -> Result<(), String> {
        match self.fingerprint_now() {
            Ok(now) if now.id == self.identity => {
                self.fingerprint = now;
                Ok(())
            }
            _ => {
                self.poison();
                Err(CHANGED_ON_DISK.into())
            }
        }
    }

    /// After `settle_after_write` passed: a write SQLite refused because its file moved (`sql_error`) is that refusal
    /// all the same, with every later write refused too.
    fn refuse_if_moved<T>(&mut self, result: Result<T, String>) -> Result<T, String> {
        if matches!(&result, Err(error) if error == CHANGED_ON_DISK) {
            self.poison();
        }
        result
    }

    #[cfg(test)]
    fn mid_write(&mut self) {
        if let Some(hook) = self.mid_write.as_mut() {
            hook(&self.path);
        }
    }

    #[cfg(not(test))]
    fn mid_write(&mut self) {}

    /// Tests only: just before a transaction begins (a write's, or the one compact reads data_version in), so a test can
    /// commit from another connection at the last moment it could.
    #[cfg(test)]
    fn before_begin(&mut self) {
        if let Some(hook) = self.before_begin.as_mut() {
            hook(&self.path);
        }
    }

    #[cfg(not(test))]
    fn before_begin(&mut self) {}

    /// Runs every statement in one transaction: all of them land, or none do. First it checks that the file is still
    /// the one this app last wrote; afterwards it records the file as this write left it, even after a rollback, since
    /// SQLite may have touched the file either way.
    pub fn tx(&mut self, statements: &[Statement]) -> Result<Vec<usize>, String> {
        let bound = statements
            .iter()
            .map(|statement| Ok((statement.sql.clone(), to_sql(&statement.params)?)))
            .collect::<Result<Vec<_>, String>>()?;
        self.tx_values(&bound)
    }

    /// Compact project (1.27): rewrites the file without its free space, SQLite's VACUUM, in place. It runs as one
    /// write through the rollback journal, so a crash or a kill partway leaves the file as it was once it's next
    /// opened. The app makes a backup first, in turn with the scheduled ones; a copy still being made here is a reason
    /// to refuse, never to drop it.
    pub fn compact(&mut self) -> Result<(), String> {
        if self.copying.is_some() {
            return Err("A backup of this project is being made. Try again when it's done.".into());
        }
        self.check_unchanged()?;
        if let Err(error) = self.lock_unwritten_elsewhere() {
            self.unlock_after_compact();
            return Err(error);
        }
        // Fresh, and kept fresh every minute while VACUUM holds this thread (1.27's low), so the lock never reads as
        // stale to another computer while the file is half rewritten, however long it takes.
        let _ = self.refresh_lock();
        // Never for a handle that has seen its file replaced: its lock is the reopened handle's to keep (`refresh_lock`).
        let heartbeat = if self.replaced {
            None
        } else {
            self.lock
                .as_ref()
                .map(|lock| lock.heartbeat(std::time::Duration::from_secs(60)))
        };
        self.mid_write();
        let result = self.conn.execute_batch("VACUUM").map_err(sql_error);
        drop(heartbeat);
        // A VACUUM that failed before its own transaction may have left the lock held.
        self.unlock_after_compact();
        // Our own VACUUM can move data_version, so it's read again, once more if that fails. Failed twice, it's left
        // unknown and taken at the next check whose fingerprint matches, rather than refusing a file nobody else wrote.
        let version = match self.version_after_compact() {
            Some(version) => Some(version),
            None => self.version_after_compact(),
        };
        // A sync that renamed another file over the project while it was rewritten (seconds, on a large one) must not
        // be taken for the file this app wrote: every write after refuses, and this says so now, so the app reopens the
        // newer file rather than report a compaction of one it no longer has.
        self.settle_after_write()?;
        self.data_version = version;
        self.refuse_if_moved(result)
    }

    /// The same transaction, with values already bound, as `sbd_tx_raw` sends them with image bytes among them. A
    /// stored picture that carries more than its own data and colour profile is refused first (the door, 6.27b).
    pub fn tx_values(&mut self, statements: &[Bound]) -> Result<Vec<usize>, String> {
        // A LUT whose text isn't the one its name says, in a LUT's words (Kevin, Nov 18 night 4).
        refuse_misnamed_luts(statements, Door::Ordinary)?;
        refuse_unclean_pictures(statements)?;
        self.write_values(statements)
    }

    /// The same transaction through the import's own door, for Import project data only (`sbd_import_tx_raw`): an
    /// older build's pictures are named by their SHA-256, so they are written as they came, never changed, once each
    /// one's bytes are checked against that name (`refuse_misnamed_pictures`).
    pub fn import_tx_values(&mut self, statements: &[Bound]) -> Result<Vec<usize>, String> {
        refuse_misnamed_luts(statements, Door::Import)?;
        refuse_misnamed_pictures(statements)?;
        self.write_values(statements)
    }

    fn write_values(&mut self, statements: &[Bound]) -> Result<Vec<usize>, String> {
        self.check_unchanged()?;
        self.mid_write();
        // data_version is checked inside the transaction (`run_tx`).
        let result = self.run_tx(statements);
        // Whether it committed or not: an edit that landed in a file no longer at the path is lost all the same.
        self.settle_after_write()?;
        self.refuse_if_moved(result)
    }

    fn run_tx(&mut self, statements: &[Bound]) -> Result<Vec<usize>, String> {
        #[cfg(test)]
        let mut mid_tx = self.mid_tx.take();
        #[cfg(test)]
        let path = self.path.clone();
        let expected = self.data_version;
        self.before_begin();
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(sql_error)?;
        // data_version is compared here, inside the transaction: with the write lock held nobody else can commit until
        // this one ends, so no commit of another program's can slip in between the check and the write. A change means
        // one did since this app's last write (a rewrite in place, which size and time can miss); the caller poisons
        // the handle on the refusal (`refuse_if_moved`). Unknown since a failed re-read after a compaction, or since a
        // failed transaction that moved it, it's taken as it is now, the fingerprint having just matched.
        let version = |tx: &rusqlite::Transaction<'_>| {
            tx.query_row("PRAGMA data_version", [], |row| row.get::<_, i64>(0))
                .map_err(sql_error)
        };
        let mut written_elsewhere = false;
        let written = (|| -> Result<(Vec<usize>, i64), String> {
            if let Some(expected) = expected {
                if version(&tx)? != expected {
                    written_elsewhere = true;
                    return Err(CHANGED_ON_DISK.into());
                }
            }
            let mut changes = Vec::with_capacity(statements.len());
            for (sql, params) in statements {
                changes.push(
                    tx.execute(sql, params_from_iter(params.iter()))
                        .map_err(sql_error)?,
                );
                // Once, after the first statement: the journal is open, and SQLite's own check is behind it.
                #[cfg(test)]
                if let Some(mut hook) = mid_tx.take() {
                    hook(&path);
                }
            }
            // Stored just before the commit, which doesn't move it: only other connections' commits do.
            Ok((changes, version(&tx)?))
        })();
        // Dropping an uncommitted transaction rolls it back, which is what an error above relies on.
        let committed = written.and_then(|(changes, stored)| {
            tx.commit().map_err(sql_error)?;
            Ok((changes, stored))
        });
        match committed {
            Ok((changes, stored)) => {
                self.data_version = Some(stored);
                Ok(changes)
            }
            Err(error) => {
                // A write that failed once begun (an I/O error, a full disk, a journal a sync tool or antivirus keeps
                // from being deleted, a failed rollback) can reset SQLite's pager, which moves data_version though
                // nobody else committed. Kept, it would refuse the next edit as written elsewhere and lose it. So it's
                // read again now the transaction has rolled back: unchanged (a plain SQL error, a busy commit, an
                // ordinary rollback), it's kept, so a later commit in place by another program is still seen; moved,
                // or unreadable, it's left unknown and taken inside the next transaction, once its fingerprint has
                // matched. The refusal above, a commit seen from elsewhere, keeps what it compared against.
                if !written_elsewhere {
                    let now = self
                        .conn
                        .query_row("PRAGMA data_version", [], |row| row.get::<_, i64>(0))
                        .ok();
                    if now.is_none() || now != expected {
                        self.data_version = None;
                    }
                }
                Err(error)
            }
        }
    }

    /// The bytes in the first column of the first row, for an image or thumbnail; None when there's no such row.
    /// Kept apart from `query`, whose rows travel as JSON, which has no bytes.
    pub fn read_blob(&self, sql: &str, params: &[Json]) -> Result<Option<Vec<u8>>, String> {
        let params = to_sql(params)?;
        let mut statement = self.conn.prepare(sql).map_err(text)?;
        let mut rows = statement
            .query(params_from_iter(params.iter()))
            .map_err(text)?;
        match rows.next().map_err(text)? {
            None => Ok(None),
            Some(row) => match row.get_ref(0).map_err(text)? {
                ValueRef::Blob(bytes) => Ok(Some(bytes.to_vec())),
                ValueRef::Null => Ok(None),
                _ => Err("That column doesn't hold bytes.".into()),
            },
        }
    }

    pub fn query(&self, sql: &str, params: &[Json]) -> Result<Vec<Row>, String> {
        #[cfg(test)]
        QUERIES.with(|count| count.set(count.get() + 1));
        let params = to_sql(params)?;
        let mut statement = self.conn.prepare(sql).map_err(text)?;
        let names: Vec<String> = statement
            .column_names()
            .map(|name| name.to_string())
            .collect();
        let mut rows = statement
            .query(params_from_iter(params.iter()))
            .map_err(text)?;
        let mut out = Vec::new();
        while let Some(row) = rows.next().map_err(text)? {
            let mut map = Map::new();
            for (i, name) in names.iter().enumerate() {
                map.insert(name.clone(), to_json(row.get_ref(i).map_err(text)?)?);
            }
            out.push(map);
        }
        Ok(out)
    }

    /// Starts a consistent copy of the open project. Where it can (APFS, on a Mac) it's a clone, done at once and
    /// returned; otherwise a full copy that step_backup makes a few pages at a time. A raw file copy isn't safe while
    /// SQLite has the file open, but a clone is: it's taken here, between transactions, with nothing half-written. Only
    /// the file name comes from the caller, and it must be one of this project's own backup names, so a copy can never
    /// land anywhere else or overwrite anything.
    pub fn start_backup(
        &mut self,
        kind: BackupKind,
        file_name: &str,
        clone: bool,
    ) -> Result<Option<PathBuf>, String> {
        if self.copying.is_some() {
            return Err("A backup of this project is already being made.".into());
        }
        // A copy of a file a sync has replaced would back up the old version as if it were current.
        self.check_unchanged()?;
        let dest = match kind {
            BackupKind::Scheduled => {
                if !is_backup_name(self.stem()?, file_name) {
                    return Err(format!(
                        "\"{file_name}\" isn't a backup name for this project."
                    ));
                }
                let dir = self.backups_dir()?;
                fs::create_dir_all(&dir).map_err(text)?;
                dir.join(file_name)
            }
            BackupKind::Migration => {
                if !is_migration_backup_name(self.file_name()?, file_name) {
                    return Err(format!(
                        "\"{file_name}\" isn't a migration backup name for this project."
                    ));
                }
                self.dir()?.join(file_name)
            }
        };
        // Both folders, whichever backup this is: a migration's leftover would otherwise wait for the next migration.
        self.remove_leftover_copies(BackupKind::Scheduled)?;
        self.remove_leftover_copies(BackupKind::Migration)?;
        if dest.exists() {
            return Err(format!("A backup named \"{file_name}\" already exists."));
        }
        // A journal beside the file means a write didn't finish: the file itself isn't whole until SQLite rolls it
        // back, so it isn't cloned as it stands. The full copy reads through SQLite, which does that first.
        let journal = self
            .path
            .with_file_name(format!("{}-journal", self.file_name()?));
        // Any failure (Windows, exFAT, another volume) falls back to a full copy.
        // The clone is made at `<backup>.partial`, given its own file id there, then named, as a full copy is (D.6b's
        // additions): a crash never leaves a backup carrying the project's id.
        let partial = backup::partial_path(&dest);
        let mut tried = backup::CloneTry::Skipped;
        if clone && !journal.exists() && !backup::recently_written(&partial) {
            let _ = fs::remove_file(&partial);
            match backup::clone_file(&self.path, &partial) {
                Ok(()) => {
                    // A sync that replaced the file just then would have been cloned in its place.
                    let named = self
                        .check_unchanged()
                        .and_then(|()| backup::give_file_own_id(&partial))
                        .and_then(|()| backup::rename_new(&partial, &dest));
                    if let Err(error) = named {
                        let _ = fs::remove_file(&partial);
                        return Err(error);
                    }
                    return Ok(Some(dest));
                }
                Err(error) if backup::cant_clone(&error) => tried = backup::CloneTry::CantClone,
                Err(_) => tried = backup::CloneTry::Failed,
            }
        }
        let full_by = backup::full_by(cfg!(target_os = "macos"), clone, tried);
        #[cfg(test)]
        {
            self.last_full_by = Some(full_by);
        }
        // SAFETY: the copy is kept in self.copying, declared before self.conn so it drops first, and both are only
        // reached through this file's own mutex in OpenFiles.
        let mut copying = unsafe { Copying::start(&self.conn, &dest)? };
        // The store (D.7 part 4): only a scheduled full copy, never a migration backup, and never in a backups folder
        // inside a synced folder (`store_ok`). A store folder that can't be made, or isn't a plain folder, leaves the
        // backup complete.
        if kind == BackupKind::Scheduled && self.store_ok {
            if let Some(backups) = dest.parent() {
                copying.use_store(backups.to_path_buf());
            }
            // The day's whole copy (docs/SBD_FORMAT.md, "Backups: the one complete copy"): only a full copy by rule. What
            // it is checked against is read here, under the lock; whether it is whole is decided once the copy ends. An
            // error reading it is no basis: an ordinary backup, never a failed one.
            if full_by == backup::FullBy::Rule {
                if let Ok(Some(basis)) = self.whole_basis() {
                    copying.may_be_whole(basis);
                }
            }
        }
        self.copying = Some(copying);
        Ok(None)
    }

    /// The project's stem, `schema_version` and tables' names, which a whole copy is checked against; None for a file
    /// with no `schema_version` (only tests make one), which is never written whole.
    fn whole_basis(&self) -> Result<Option<backup::WholeBasis>, String> {
        use rusqlite::OptionalExtension;
        if !store::has_table(&self.conn, "meta").map_err(text)? {
            return Ok(None);
        }
        let Some(schema_version) = self
            .conn
            .query_row(
                "SELECT CAST(value AS TEXT) FROM meta WHERE key = 'schema_version'",
                [],
                |row| row.get::<_, Option<String>>(0),
            )
            .optional()
            .map_err(text)?
            .flatten()
        else {
            return Ok(None);
        };
        let tables = self
            .conn
            .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
            .and_then(|mut statement| {
                statement
                    .query_map([], |row| row.get::<_, String>(0))?
                    .collect::<rusqlite::Result<Vec<_>>>()
            })
            .map_err(text)?;
        Ok(Some(backup::WholeBasis {
            stem: self.stem()?.to_owned(),
            schema_version,
            tables,
        }))
    }

    /// A stored file's bytes in this project, by SHA-256 (the store's check after naming); None when it holds none.
    pub fn stored_bytes(&self, sha: &str) -> Result<Option<Vec<u8>>, String> {
        use rusqlite::OptionalExtension;
        self.conn
            .query_row(
                "SELECT bytes FROM media_files WHERE sha256 = ?1",
                [sha],
                |row| row.get(0),
            )
            .optional()
            .map_err(text)
    }

    /// Whether a full-copy scheduled backup may use the backups folder's store (sbd_place_backups decides).
    pub fn set_store(&mut self, on: bool) {
        self.store_ok = on;
    }

    /// Deletes copies a crash or a quit cut off before they were finished: `<backup>.partial` files under this
    /// project's own backup names, and those of its replaced versions (`keep_replaced`). It runs with no copy in progress
    /// here, but a finished copy may still be syncing to disk after letting go of the file (back_up), so a partial
    /// touched in the last ten minutes is left alone.
    fn remove_leftover_copies(&self, kind: BackupKind) -> Result<(), String> {
        let (dir, stem, file_name) = match kind {
            BackupKind::Scheduled => (self.backups_dir()?, self.stem()?, ""),
            BackupKind::Migration => (self.dir()?.to_path_buf(), "", self.file_name()?),
        };
        let Ok(entries) = fs::read_dir(&dir) else {
            return Ok(());
        };
        for name in entries.filter_map(|entry| entry.ok()?.file_name().into_string().ok()) {
            // Beside the project: a draft of Open backup's or Open a copy's that a crash cut off before it was named
            // (D.6b's additions), by its own pattern, never a version's draft or any other file.
            if matches!(kind, BackupKind::Migration) && is_copy_draft_name(self.stem()?, &name) {
                let path = dir.join(&name);
                // Only one untouched for a day: a draft lives for seconds, so this is a crash's leftover.
                if !backup::written_within(&path, COPY_DRAFT_LEFTOVER) {
                    let _ = fs::remove_file(path);
                }
                continue;
            }
            let Some(backup) = name.strip_suffix(".partial") else {
                continue;
            };
            let ours = match kind {
                BackupKind::Scheduled => {
                    is_backup_name(stem, backup) || is_replaced_name(stem, backup)
                }
                BackupKind::Migration => is_migration_backup_name(file_name, backup),
            };
            let path = dir.join(&name);
            if ours && !backup::recently_written(&path) {
                let _ = fs::remove_file(path);
            }
        }
        Ok(())
    }

    /// The folder the project file is in, which a relative path the project stores is read against.
    pub fn folder(&self) -> Option<&Path> {
        // Only an absolute project path can be read against: a relative one would resolve against wherever the app runs.
        if self.path.is_absolute() {
            self.path.parent()
        } else {
            None
        }
    }

    /// The file a full copy in progress is being written to.
    pub fn copying_path(&self) -> Option<PathBuf> {
        self.copying.as_ref()?.path().map(Path::to_path_buf)
    }

    /// Takes the next step of the full copy start_backup began. Once the copy is complete it's handed back, to be
    /// saved after letting go of the file.
    pub fn step_backup(&mut self) -> Result<Option<Partial>, String> {
        if self.copying.is_none() {
            return Err("No backup of this project is being made.".into());
        }
        // The app is quitting: no further step, which on a stalled share could hold the file past quit's limit. The
        // unfinished copy is dropped, which deletes it. In the words of a project closed under a copy (`back_up`), which
        // the page already has: this one is closing too.
        if self.stopping.load(Ordering::SeqCst) {
            self.copying = None;
            return Err("That project isn't open.".into());
        }
        // The rest of a copy would come from a file a sync has since replaced, and a last step taken as one arrived
        // would end on it. Either way dropping the copy deletes it.
        // No busy wait during a step: another program holding the file would otherwise hold every edit here for
        // SQLite's five seconds a step, behind this file's lock. A busy step returns at once and is tried again.
        self.conn.busy_timeout(Duration::ZERO).map_err(text)?;
        #[cfg(test)]
        if let Some(hook) = self.mid_step.as_mut() {
            hook(&self.path);
        }
        let step = self
            .check_unchanged()
            .and_then(|()| {
                self.copying
                    .as_mut()
                    .map_or(Ok(false), |copying| copying.step())
            })
            .and_then(|done| self.check_unchanged().map(|()| done));
        self.conn.busy_timeout(EDIT_BUSY_TIMEOUT).map_err(text)?;
        match step {
            Ok(false) => Ok(None),
            Ok(true) => self.copying.take().map(Copying::end).transpose(),
            Err(error) => {
                self.copying = None;
                Err(error)
            }
        }
    }

    /// A whole backup in one go, holding the file throughout, for tests. The app goes through back_up, which lets go
    /// of the file between steps.
    #[cfg(test)]
    pub fn backup(&mut self, kind: BackupKind, file_name: &str) -> Result<PathBuf, String> {
        if let Some(dest) = self.start_backup(kind, file_name, true)? {
            return Ok(dest);
        }
        loop {
            if let Some(partial) = self.step_backup()? {
                return partial.save_with(&mut |sha| self.stored_bytes(sha));
            }
        }
    }

    /// This project's scheduled backups, by file name, with the space each takes. Other files in the folder, and
    /// copies still being made, are left out.
    /// Opens none of them, so it may run under the project's lock; their forms are read by the listing command
    /// (`sbd_backups`) off it.
    pub fn backups(&self) -> Result<Vec<BackupFile>, String> {
        list_backups(&self.backups_dir()?, self.stem()?)
    }

    /// The name check every delete makes, under the project's lock: only this project's own scheduled backups.
    fn check_backup_name(&self, file_name: &str) -> Result<(), String> {
        if !is_backup_name(self.stem()?, file_name) {
            return Err(format!(
                "\"{file_name}\" isn't a backup name for this project."
            ));
        }
        Ok(())
    }

    /// Tests only: a delete with the name check and no guard. The app deletes through `OpenFiles::delete_backup`, which
    /// adds the delete guard off the project's lock.
    #[cfg(test)]
    pub fn delete_backup(&self, file_name: &str) -> Result<(), String> {
        self.check_backup_name(file_name)?;
        fs::remove_file(self.backups_dir()?.join(file_name)).map_err(text)
    }

    fn dir(&self) -> Result<&Path, String> {
        self.path
            .parent()
            .ok_or_else(|| "The project has no folder.".to_string())
    }

    /// The project file's path, as it was opened.
    pub(crate) fn file_path(&self) -> &Path {
        &self.path
    }

    pub fn backups_dir(&self) -> Result<PathBuf, String> {
        match &self.local_backups {
            Some(dir) => Ok(dir.clone()),
            None => Ok(self.dir()?.join("Backups")),
        }
    }

    fn file_name(&self) -> Result<&str, String> {
        self.path
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or_else(|| "The project's file name isn't valid text.".to_string())
    }

    fn stem(&self) -> Result<&str, String> {
        self.path
            .file_stem()
            .and_then(|stem| stem.to_str())
            .ok_or_else(|| "The project's file name isn't valid text.".to_string())
    }
}

/// FNV-1a, spelled out here because the folder names it makes must never change; std's hasher may between releases.
fn fnv1a(bytes: &[u8]) -> u64 {
    bytes.iter().fold(0xcbf2_9ce4_8422_2325, |hash, byte| {
        (hash ^ u64::from(*byte)).wrapping_mul(0x0000_0100_0000_01b3)
    })
}

fn check_extension(path: &Path) -> Result<(), String> {
    match path.extension().and_then(|ext| ext.to_str()) {
        Some(ext) if ext.eq_ignore_ascii_case("sbd") => Ok(()),
        _ => Err("A Storiiboard project file ends in .sbd.".into()),
    }
}

/// `<Project> YYYY-MM-DD HH-mm.sbd`, or `… HH-mm (2).sbd` to `(99)` for a minute's later copies, where `<Project>` is
/// the .sbd's name without the extension. src/core/storage/backups.ts makes these names; this check is the guard that
/// keeps a bug there from touching other files.
pub fn is_backup_name(stem: &str, name: &str) -> bool {
    name.strip_prefix(stem)
        .and_then(|rest| rest.strip_prefix(' '))
        .and_then(|rest| rest.strip_suffix(".sbd"))
        .is_some_and(|rest| is_stamp(rest) || is_stamp_copy(rest))
}

/// A backup name's place in the one order of a project's backups: the stamp in its name, then its copy number (1 for
/// none). None for a name that isn't one of this project's backups, or whose stamp names no real minute (`2026-02-30`):
/// the page's `parseBackup` refuses those too.
fn backup_key<'a>(stem: &str, name: &'a str) -> Option<(&'a str, u8)> {
    if !is_backup_name(stem, name) {
        return None;
    }
    let rest = &name[stem.len() + 1..name.len() - ".sbd".len()];
    let (stamp, copy) = rest.split_at(16);
    if !is_calendar_stamp(stamp) {
        return None;
    }
    let copy = copy
        .strip_prefix(" (")
        .and_then(|copy| copy.strip_suffix(')'))
        .and_then(|digits| digits.parse().ok())
        .unwrap_or(1);
    Some((stamp, copy))
}

/// The one order of a project's backups, the same in Rust and the page (backups.ts, `newestFirst`), tested by both from
/// one table (testdata/backup-order.json): by the time in the name, then by copy number, `(2)` after none and `(10)`
/// after `(9)`. A name that isn't one of this project's backups sorts before every backup.
pub fn backup_order(stem: &str, a: &str, b: &str) -> std::cmp::Ordering {
    backup_key(stem, a).cmp(&backup_key(stem, b))
}

/// Whether a backup's name is dated after `now`, a stamp (`YYYY-MM-DD HH-mm`, the page's local time or a new backup's
/// own name): a clock set back, or another computer's ahead. To the minute, as names are.
pub fn dated_after(stem: &str, name: &str, now: &str) -> bool {
    backup_key(stem, name).is_some_and(|(stamp, _)| stamp > now)
}

/// The project's complete copy among `backups` (each name with its form; docs/SBD_FORMAT.md, "Backups: the one
/// complete copy"): the newest marked backup by `backup_order`, names dated after `now` left out, with `true`. When no
/// marked name is dated at or before now, the newest marked one still is, for the label and protection only, with
/// `false`: it isn't one for deciding whether today's copy is whole. With no `now`, nothing is left out. Pure: it reads
/// no file and no clock.
pub fn complete_copy<'a>(
    stem: &str,
    backups: impl IntoIterator<Item = (&'a str, backup::Form)>,
    now: Option<&str>,
) -> Option<(&'a str, bool)> {
    let marked: Vec<&'a str> = backups
        .into_iter()
        .filter(|(name, form)| *form == backup::Form::Marked && backup_key(stem, name).is_some())
        .map(|(name, _)| name)
        .collect();
    let newest =
        |names: &mut dyn Iterator<Item = &'a str>| names.max_by(|a, b| backup_order(stem, a, b));
    let at_or_before = newest(
        &mut marked
            .iter()
            .copied()
            .filter(|name| !now.is_some_and(|now| dated_after(stem, name, now))),
    );
    match at_or_before {
        Some(name) => Some((name, true)),
        None => newest(&mut marked.iter().copied()).map(|name| (name, false)),
    }
}

/// Whether the new backup `new_name` is written whole (docs/SBD_FORMAT.md, "Which backup is written whole"): `complete`
/// is the project's complete copy as `complete_copy` found it with the new name's own stamp as now (unknown forms read
/// as not marked), and `failed_today` whether a whole attempt of this project failed its check that day in this run.
/// Whole when no attempt failed that day and there is no complete copy for deciding (none, or only one dated after
/// now), or its name's date is earlier than the new one's. Pure: it reads no file and no clock. The app always passes
/// `failed_today` as false (`decide_claimed`): `decide_whole` checks the failed day itself before it claims the day.
pub fn needs_whole(
    stem: &str,
    complete: Option<(&str, bool)>,
    new_name: &str,
    failed_today: bool,
) -> bool {
    let Some((stamp, _)) = backup_key(stem, new_name) else {
        return false;
    };
    if failed_today {
        return false;
    }
    match complete {
        Some((name, true)) => {
            backup_key(stem, name).is_none_or(|(complete, _)| complete[..10] < stamp[..10])
        }
        _ => true,
    }
}

/// This run's memory of a project's whole copies, by backups folder and project stem (docs/SBD_FORMAT.md, "Backups:
/// the one complete copy"): never in a file, gone at a restart.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
struct WholeRun {
    /// The marked copy this run last named, which the delete guard refuses while it reads as marked.
    last_named: Option<String>,
    /// The day (`YYYY-MM-DD` of the backup's name) this run's last whole attempt failed its check, while it was the
    /// last: no second attempt that day, and Settings → Backups says so on that day. A check that couldn't read is no
    /// failure.
    failed_day: Option<String>,
    /// The days a whole attempt is in progress for, each from its decision until it is remembered: a second decision for
    /// such a day meanwhile is not whole, so there is one whole attempt at a time per project and day.
    attempting: std::collections::BTreeSet<String>,
    /// The backup to convert into the store's form (docs/SBD_FORMAT.md, "Backups: the one complete copy", To build: the
    /// conversion and its gates) with its tries so far: the project's complete copy until `last_named` was named, found
    /// from the files as it was. A held lock, a refused replace, a missing file or an error is a try; after the third
    /// it is left. Every other ending drops it.
    to_convert: Option<(String, u8)>,
    /// Backups whose conversion was renamed and then failed its check after naming: never tried again in this run.
    convert_failed: std::collections::BTreeSet<String>,
    /// A conversion of `to_convert` is under way: set before `store::convert` is called, so a second call meanwhile
    /// does nothing (and its tries stay at most `CONVERT_TRIES`), cleared as it ends.
    converting: bool,
}

/// The most tries a backup to convert gets in a run.
const CONVERT_TRIES: u8 = 3;

/// A conversion under way for one project's backups folder and stem (`WholeRun::converting`), until dropped.
struct UnderWay<'a> {
    files: &'a OpenFiles,
    key: (PathBuf, String),
}

impl Drop for UnderWay<'_> {
    fn drop(&mut self) {
        // A poisoned lock (a panic while it was held) still holds the run's memory: cleared all the same.
        let mut runs = self
            .files
            .1
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(run) = runs.get_mut(&self.key) {
            run.converting = false;
        }
    }
}

/// Lets go of the claim on the day of the backup `name`.
fn end_claim(run: &mut WholeRun, stem: &str, name: &str) {
    if let Some((stamp, _)) = backup_key(stem, name) {
        run.attempting.remove(&stamp[..10]);
    }
}

/// Rust's delete guard's refusal (`error.backupCompleteKept`, in the page's words).
pub const COMPLETE_KEPT: &str = "That backup is the one marked Complete, so it was kept.";

/// Rust's delete guard's refusal of a backup it couldn't read just now (`error.backupUnreadKept`).
pub const UNREAD_KEPT: &str = "That backup couldn’t be read just now, so it was kept.";

/// Rust's delete guard (docs/SBD_FORMAT.md, "Backups: the one complete copy"), with no clock: `target` with its form,
/// `known` this project's other backups whose forms are cached (never read for this). Refuses the newest marked backup
/// by name order (names dated after now included: with no now, that can only protect more); `last_named`, the marked
/// copy this run last named, while it reads as marked (`WholeRun::last_named`); and `listed`,
/// the complete copy the last listing with the page's clock picked for this project, while it reads as marked or
/// unknown, so a mark dated in the future never leaves the real complete copy unguarded. A backup whose form is unknown
/// is refused when its name is dated after the newest marked backup whose form is known, or always when none is known:
/// it could be a newer complete copy, and one older than a known marked backup can't be.
fn guard_delete(
    stem: &str,
    target: &str,
    target_form: backup::Form,
    known: &[(String, backup::Form)],
    last_named: Option<&str>,
    listed: Option<&str>,
) -> Result<(), String> {
    let newest_known = known
        .iter()
        .filter(|(name, form)| *form == backup::Form::Marked && name != target)
        .map(|(name, _)| name.as_str())
        .max_by(|a, b| backup_order(stem, a, b));
    let newer_than_known =
        || newest_known.is_none_or(|newest| backup_order(stem, target, newest).is_gt());
    match target_form {
        backup::Form::Marked
            if last_named == Some(target) || listed == Some(target) || newer_than_known() =>
        {
            Err(COMPLETE_KEPT.into())
        }
        backup::Form::Unknown if listed == Some(target) || newer_than_known() => {
            Err(UNREAD_KEPT.into())
        }
        _ => Ok(()),
    }
}

/// This project's scheduled backups in `dir`, by file name, with the space each takes; their forms not read
/// (`unknown`). Other files in the folder, and copies still being made, are left out. Opens no file.
fn list_backups(dir: &Path, stem: &str) -> Result<Vec<BackupFile>, String> {
    if !dir.is_dir() {
        return Ok(Vec::new());
    }
    let mut found: Vec<BackupFile> = fs::read_dir(dir)
        .map_err(text)?
        .filter_map(|entry| entry.ok()?.file_name().into_string().ok())
        .filter(|name| is_backup_name(stem, name))
        .filter_map(|name| {
            // A backup deleted between the listing and here is simply not there.
            let bytes = backup::own_bytes(&dir.join(&name)).ok()?;
            Some(BackupFile {
                name,
                bytes,
                form: "unknown",
                marked: false,
                complete: false,
            })
        })
        .collect();
    found.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(found)
}

/// `YYYY-MM-DD HH-mm (2)`: a second backup in the same minute, and on to `(99)` (backups.ts MAX_COPIES). A copy number
/// is 2 to 99, with no leading zero, so each name has one spelling.
fn is_stamp_copy(rest: &str) -> bool {
    let Some((stamp, copy)) = rest.split_at_checked(16) else {
        return false;
    };
    let Some(digits) = copy.strip_prefix(" (").and_then(|c| c.strip_suffix(')')) else {
        return false;
    };
    is_stamp(stamp)
        && (1..=2).contains(&digits.len())
        && digits.bytes().all(|b| b.is_ascii_digit())
        && !digits.starts_with('0')
        && digits != "1"
}

/// `<Project> (replaced YYYY-MM-DD HH-mm).sbd`, or `<Project> (replaced YYYY-MM-DD HH-mm) (2).sbd` to `(99)`: the
/// version a sync replaced, kept by `keep_replaced` (src/core/storage/backups.ts makes these names). A backup's name
/// ends in its stamp or its copy number, never in `)` after a stamp, so no project's backup, whatever its name, can
/// have this one (`is_backup_name`): pruning never counts or deletes it.
pub fn is_replaced_name(stem: &str, name: &str) -> bool {
    let Some(rest) = name
        .strip_prefix(stem)
        .and_then(|rest| rest.strip_prefix(" (replaced "))
        .and_then(|rest| rest.strip_suffix(".sbd"))
    else {
        return false;
    };
    let Some((stamp, copy)) = rest.split_at_checked(16) else {
        return false;
    };
    let Some(copy) = copy.strip_prefix(')') else {
        return false;
    };
    // The copy number as a backup's: ` (2)` to ` (99)`, so the shape is checked by the same function.
    is_stamp(stamp) && (copy.is_empty() || is_stamp_copy(&format!("{stamp}{copy}")))
}

/// How long a draft of Open backup's or Open a copy's must sit untouched before the leftover sweep removes it.
const COPY_DRAFT_LEFTOVER: Duration = Duration::from_secs(24 * 60 * 60);

/// A hidden draft of Open a copy (`.~sbd-draft-0a1b2c3d <Project> (copy).sbd`) or of Open backup (`.~sbd-draft-0a1b2c3d
/// <backup's name> (from backup).sbd`, a backup of this project), as src/core/storage/openBackup.ts (draftBeside) names
/// them, before they take their names (D.6b's additions). The marker `.~sbd-draft-` and its 8 hex digits come first, so a
/// version's draft (`.<Project> (<version>) <hex>.sbd`) is never one, whatever the version or the project is named.
pub fn is_copy_draft_name(stem: &str, name: &str) -> bool {
    let Some(rest) = name
        .strip_prefix(".~sbd-draft-")
        .and_then(|rest| rest.strip_suffix(".sbd"))
    else {
        return false;
    };
    let Some((hex, head)) = rest.split_at_checked(8) else {
        return false;
    };
    if !hex
        .bytes()
        .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
    {
        return false;
    }
    let Some(head) = head.strip_prefix(' ') else {
        return false;
    };
    if head.strip_prefix(stem) == Some(" (copy)") {
        return true;
    }
    head.strip_suffix(" (from backup)")
        .is_some_and(|backup| is_backup_name(stem, &format!("{backup}.sbd")))
}

/// `<name>.sbd.bak-v<from>-YYYY-MM-DD HH-mm`, made before a migration.
pub fn is_migration_backup_name(file_name: &str, name: &str) -> bool {
    let Some(rest) = name
        .strip_prefix(file_name)
        .and_then(|rest| rest.strip_prefix(".bak-v"))
    else {
        return false;
    };
    let Some((version, stamp)) = rest.split_once('-') else {
        return false;
    };
    !version.is_empty() && version.bytes().all(|b| b.is_ascii_digit()) && is_stamp(stamp)
}

/// `YYYY-MM-DD HH-mm`
fn is_stamp(stamp: &str) -> bool {
    stamp.len() == 16
        && stamp.bytes().enumerate().all(|(i, b)| match i {
            4 | 7 | 13 => b == b'-',
            10 => b == b' ',
            _ => b.is_ascii_digit(),
        })
}

/// A stamp that names a real minute, as the page's `parseBackup` reads one (backups.ts): month 1 to 12, a day the month
/// has in that year, hour 0 to 23, minute 0 to 59, and a year of four digits from 1000 (the page writes a year without
/// leading zeros, so it never reads one below). The order of backups and the complete copy use it, and the page's `now`
/// must pass it; `is_stamp`'s other uses (the name checks before a write or delete) keep the shape alone, as the page's
/// `isBackupName` does. No time zone is known here, so a local minute a clock change skips still passes.
fn is_calendar_stamp(stamp: &str) -> bool {
    if !is_stamp(stamp) {
        return false;
    }
    let number = |range: std::ops::Range<usize>| stamp[range].parse::<u32>().unwrap_or(u32::MAX);
    let (year, month, day) = (number(0..4), number(5..7), number(8..10));
    let (hour, minute) = (number(11..13), number(14..16));
    let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    let days = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if leap => 29,
        2 => 28,
        _ => return false,
    };
    year >= 1000 && (1..=days).contains(&day) && hour < 24 && minute < 60
}

/// The door's refusal (6.27b), in the same words as the page's `error.pictureNotSaved` (src/core/storage/driver.ts has
/// them as PICTURE_NOT_CLEAN), so the page says it in the person's language.
pub const PICTURE_NOT_CLEAN: &str =
    "The picture couldn’t be saved: it holds more than a picture and its color profile.";

/// One piece of a statement, as the doors read it.
#[derive(Debug, PartialEq)]
enum SqlToken {
    /// A word or a quoted name, in lower case.
    Word(String),
    /// `?` or `?N`.
    Param(String),
    Number,
    Text,
    Blob(Vec<u8>),
    Punct(char),
}

/// A statement read as SQLite lexes it (round 4): `named`, the text with every string literal emptied (names in quotes,
/// brackets or backticks, and comments, kept: a name there counts); `bare`, with comments and quoted names emptied too,
/// for what the statement's own code says. None when a string, a quoted name or a comment never closes. driver.ts's
/// `lexed` reads the same.
/// A string's whole content that is a door's table's name, in any case, with or without `main.`: the stored pictures'
/// two, and `luts` (Kevin, Nov 18 night 4: a LUT's text is named by its hash too).
fn is_table_name(content: &str) -> bool {
    let lower = content.to_ascii_lowercase();
    let name = lower.strip_prefix("main.").unwrap_or(&lower);
    name == "media_files" || name == "thumbnails" || name == "luts"
}

/// SQLite's own whitespace, ASCII only (space, tab, newline, carriage return, form feed and vertical tab): Rust's
/// is_whitespace and JavaScript's \s each take other characters too (U+0085, U+FEFF), and differently, so neither is
/// used, and both readers split a statement exactly alike (round 5).
fn is_space(c: char) -> bool {
    matches!(c, ' ' | '\t' | '\n' | '\r' | '\x0c' | '\x0b')
}

/// A statement's words, split at SQLite's whitespace only.
fn words(sql: &str) -> Vec<String> {
    sql.split(is_space)
        .filter(|w| !w.is_empty())
        .map(str::to_ascii_lowercase)
        .collect()
}

fn lexed(sql: &str) -> Option<(String, String)> {
    let chars: Vec<char> = sql.chars().collect();
    let closing = |from: usize, close: char, doubled: bool| -> Option<usize> {
        let mut at = from;
        loop {
            let end = (at..chars.len()).find(|&i| chars[i] == close)?;
            if doubled && chars.get(end + 1) == Some(&close) {
                at = end + 2;
                continue;
            }
            return Some(end);
        }
    };
    let (mut named, mut bare) = (String::new(), String::new());
    let mut at = 0;
    while at < chars.len() {
        let c = chars[at];
        let next = chars.get(at + 1).copied();
        if c == '\'' {
            let end = closing(at + 1, '\'', true)?;
            // SQLite takes a string where a table's name goes (`nm ::= STRING`): one that is wholly a pictures table's
            // name names it, as a quoted name does (round 5). A string that only holds the name among other words doesn't.
            let content: String = chars[at + 1..end]
                .iter()
                .collect::<String>()
                .replace("''", "'");
            if is_table_name(&content) {
                named.push('"');
                named.push_str(&content);
                named.push('"');
                bare.push_str(" n ");
            } else {
                named.push_str("''");
                bare.push_str("''");
            }
            at = end + 1;
        } else if c == '"' || c == '`' || c == '[' {
            let end = closing(at + 1, if c == '[' { ']' } else { c }, c != '[')?;
            named.extend(&chars[at..=end]);
            bare.push_str(" n ");
            at = end + 1;
        } else if c == '-' && next == Some('-') {
            let end = (at..chars.len())
                .find(|&i| chars[i] == '\n')
                .unwrap_or(chars.len());
            named.extend(&chars[at..end]);
            bare.push(' ');
            at = end;
        } else if c == '/' && next == Some('*') {
            let end = (at + 2..chars.len().saturating_sub(1))
                .find(|&i| chars[i] == '*' && chars[i + 1] == '/')?;
            named.extend(&chars[at..end + 2]);
            bare.push(' ');
            at = end + 2;
        } else {
            named.push(c);
            bare.push(c);
            at += 1;
        }
    }
    Some((named, bare))
}

/// Whether a statement names the stored pictures' tables: by name, in any case, quoted or not, anywhere but inside a
/// string literal. A text that can't be lexed is judged on all of it.
fn names_pictures(sql: &str) -> bool {
    let lower = named_text(sql);
    lower.contains("media_files") || lower.contains("thumbnails") || lower.contains("luts")
}

/// Whether a statement names `luts`, read as `names_pictures` reads the pictures' tables.
fn names_luts(sql: &str) -> bool {
    named_text(sql).contains("luts")
}

/// The text the doors look for a table's name in: `lexed`'s `named`, or all of it when it can't be lexed; lower case.
fn named_text(sql: &str) -> String {
    lexed(sql)
        .map(|(named, _)| named)
        .unwrap_or_else(|| sql.to_string())
        .to_ascii_lowercase()
}

/// More than one statement in the text: anything but space after a `;` in its own code (a string's or a comment's
/// isn't). A text that can't be lexed counts as more.
fn holds_more(sql: &str) -> bool {
    let Some((_, bare)) = lexed(sql) else {
        return true;
    };
    bare.split_once(';')
        .is_some_and(|(_, after)| !after.chars().all(is_space))
}

/// A statement's pieces, or None for anything the doors don't read (a comment, a named parameter, an operator): words
/// and quoted names, `?` and `?N`, numbers, 'strings', x'hex' blobs and ( ) , ; - +. The page's test drivers read the
/// same (src/core/storage/driver.ts, `sqlTokens`), in their own code.
fn sql_tokens(sql: &str) -> Option<Vec<SqlToken>> {
    let chars: Vec<char> = sql.chars().collect();
    let find = |from: usize, c: char| (from..chars.len()).find(|&i| chars[i] == c);
    let mut tokens = Vec::new();
    let mut at = 0;
    while at < chars.len() {
        let c = chars[at];
        if is_space(c) {
            at += 1;
        } else if (c == 'x' || c == 'X') && chars.get(at + 1) == Some(&'\'') {
            let close = find(at + 2, '\'')?;
            let hex: String = chars[at + 2..close].iter().collect();
            if !hex.len().is_multiple_of(2) || !hex.chars().all(|h| h.is_ascii_hexdigit()) {
                return None;
            }
            let bytes = (0..hex.len())
                .step_by(2)
                .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).ok())
                .collect::<Option<Vec<u8>>>()?;
            tokens.push(SqlToken::Blob(bytes));
            at = close + 1;
        } else if c.is_ascii_alphabetic() || c == '_' {
            let end = (at..chars.len())
                .find(|&i| !(chars[i].is_ascii_alphanumeric() || chars[i] == '_'))
                .unwrap_or(chars.len());
            let word: String = chars[at..end].iter().collect();
            tokens.push(SqlToken::Word(word.to_ascii_lowercase()));
            at = end;
        } else if c == '"' || c == '`' || c == '[' {
            let close = find(at + 1, if c == '[' { ']' } else { c })?;
            let name: String = chars[at + 1..close].iter().collect();
            tokens.push(SqlToken::Word(name.to_ascii_lowercase()));
            at = close + 1;
        } else if c == '\'' {
            // '' inside a string is one quote.
            let mut end = at + 1;
            loop {
                let close = find(end, '\'')?;
                if chars.get(close + 1) == Some(&'\'') {
                    end = close + 2;
                    continue;
                }
                end = close;
                break;
            }
            tokens.push(SqlToken::Text);
            at = end + 1;
        } else if c == '?' {
            let end = (at + 1..chars.len())
                .find(|&i| !chars[i].is_ascii_digit())
                .unwrap_or(chars.len());
            tokens.push(SqlToken::Param(chars[at..end].iter().collect()));
            at = end;
        } else if c.is_ascii_digit() {
            let end = (at..chars.len())
                .find(|&i| !(chars[i].is_ascii_digit() || chars[i] == '.'))
                .unwrap_or(chars.len());
            tokens.push(SqlToken::Number);
            at = end;
        } else if "(),;-+".contains(c) {
            // A comment (-- or /*) isn't read.
            if c == '-' && chars.get(at + 1) == Some(&'-') {
                return None;
            }
            tokens.push(SqlToken::Punct(c));
            at += 1;
        } else {
            return None;
        }
    }
    Some(tokens)
}

/// A plain INSERT into a door's table (`media_files`, `thumbnails` or `luts`): the table, the columns named (None when
/// it names none), and each row's values.
struct PlainInsert {
    table: String,
    columns: Option<Vec<String>>,
    rows: Vec<Vec<SqlToken>>,
}

/// The one INSERT shape the doors check (6.27b, round 2; `luts` from Kevin's Nov 18 night 4): `INSERT [OR IGNORE] INTO
/// media_files|thumbnails|luts [(columns)] VALUES (…)[, (…)]`, each value a parameter, a number, a string, an x'…' blob or NULL, nothing after but a `;`. None
/// for anything else (a SELECT, a function, OR REPLACE, an upsert, RETURNING), which the doors refuse, since what it
/// writes can't be read off the statement. driver.ts's `plainInsert` reads the same.
fn plain_insert(sql: &str) -> Option<PlainInsert> {
    let tokens = sql_tokens(sql)?;
    let mut at = 0;
    let word =
        |at: usize, text: &str| matches!(tokens.get(at), Some(SqlToken::Word(w)) if w == text);
    let punct = |at: usize, c: char| tokens.get(at) == Some(&SqlToken::Punct(c));
    if !word(at, "insert") {
        return None;
    }
    at += 1;
    if word(at, "or") {
        if !word(at + 1, "ignore") {
            return None;
        }
        at += 2;
    }
    if !word(at, "into") {
        return None;
    }
    at += 1;
    let table = match tokens.get(at) {
        Some(SqlToken::Word(name))
            if name == "media_files" || name == "thumbnails" || name == "luts" =>
        {
            name.clone()
        }
        _ => return None,
    };
    at += 1;
    let mut columns = None;
    if punct(at, '(') {
        let mut names = Vec::new();
        at += 1;
        loop {
            let Some(SqlToken::Word(name)) = tokens.get(at) else {
                return None;
            };
            names.push(name.clone());
            at += 1;
            if punct(at, ')') {
                break;
            }
            if !punct(at, ',') {
                return None;
            }
            at += 1;
        }
        at += 1;
        columns = Some(names);
    }
    if !word(at, "values") {
        return None;
    }
    at += 1;
    let mut rows = Vec::new();
    let mut tokens = tokens.into_iter().enumerate().peekable();
    // From here the values are taken out of the list, one row at a time.
    while tokens.peek().is_some_and(|(i, _)| *i < at) {
        tokens.next();
    }
    loop {
        if !matches!(tokens.next(), Some((_, SqlToken::Punct('(')))) {
            return None;
        }
        let mut row = Vec::new();
        loop {
            if matches!(tokens.peek(), Some((_, SqlToken::Punct('-' | '+')))) {
                tokens.next();
            }
            let value = tokens.next()?.1;
            let plain = match &value {
                SqlToken::Param(_) | SqlToken::Number | SqlToken::Text | SqlToken::Blob(_) => true,
                SqlToken::Word(w) => w == "null",
                SqlToken::Punct(_) => false,
            };
            if !plain {
                return None;
            }
            row.push(value);
            match tokens.next() {
                Some((_, SqlToken::Punct(')'))) => break,
                Some((_, SqlToken::Punct(','))) => {}
                _ => return None,
            }
        }
        if columns
            .as_ref()
            .is_some_and(|c: &Vec<String>| c.len() != row.len())
        {
            return None;
        }
        rows.push(row);
        if matches!(tokens.peek(), Some((_, SqlToken::Punct(',')))) {
            tokens.next();
            continue;
        }
        break;
    }
    if matches!(tokens.peek(), Some((_, SqlToken::Punct(';')))) {
        tokens.next();
    }
    if tokens.next().is_some() {
        return None;
    }
    Some(PlainInsert {
        table,
        columns,
        rows,
    })
}

/// DELETE FROM, which writes no picture.
fn deletes(sql: &str) -> bool {
    words(sql).starts_with(&["delete".to_string(), "from".to_string()])
}

/// A table or an index made (a migration: 003 makes both tables), which writes no picture; never one made from a
/// SELECT or with AS (`CREATE TABLE … AS VALUES …` writes rows too). Ordinary writes only: the import writes rows alone.
fn makes_schema(sql: &str) -> bool {
    let lower = sql.to_ascii_lowercase();
    let words = words(sql);
    let words: Vec<&str> = words.iter().map(String::as_str).collect();
    let made = matches!(
        words.as_slice(),
        ["create", "table", ..] | ["create", "index", ..] | ["create", "unique", "index", ..]
    );
    let fills = lower
        .split(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
        .any(|word| word == "select" || word == "as");
    made && !fills
}

/// Which door judges a statement: an ordinary write's (`sbd_tx`, `sbd_tx_raw`) or Import project data's.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Door {
    Ordinary,
    Import,
}

/// A door's answer for a statement's text: read on (its values checked next), refused whole, or not about the pictures.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Verdict {
    Allowed,
    Refused,
    NotPictures,
}

/// What a door says of a statement's text alone (round 4: one list both readers are tested against,
/// testdata/picture-statements.json; driver.ts's `doorVerdict` gives the same answers).
fn door_verdict(sql: &str, door: Door) -> Verdict {
    if !names_pictures(sql) {
        return Verdict::NotPictures;
    }
    // Two statements in one text: the door would read the first alone, so it is refused whole.
    if holds_more(sql) {
        return Verdict::Refused;
    }
    if deletes(sql) || (door == Door::Ordinary && makes_schema(sql)) {
        return Verdict::Allowed;
    }
    let Some(insert) = plain_insert(sql) else {
        return Verdict::Refused;
    };
    let placeholders = match insert.rows.as_slice() {
        [row] => row
            .iter()
            .all(|v| matches!(v, SqlToken::Param(p) if p == "?")),
        _ => false,
    };
    let names = |column: &str| {
        insert
            .columns
            .as_ref()
            .is_some_and(|c| c.iter().any(|n| n == column))
    };
    // A LUT's row, at either door (Kevin, Nov 18 night 4): one placeholder per named column, sha256 and cube among
    // them, so its text can be checked against its name (`refuse_misnamed_luts`).
    if insert.table == "luts" {
        return if names("sha256") && names("cube") && placeholders {
            Verdict::Allowed
        } else {
            Verdict::Refused
        };
    }
    if door == Door::Ordinary || insert.table == "thumbnails" {
        return Verdict::Allowed;
    }
    // Import's media_files row: one placeholder per named column, sha256 and bytes among them, so its name can be checked.
    let named = names("sha256") && names("bytes");
    if named && placeholders {
        Verdict::Allowed
    } else {
        Verdict::Refused
    }
}

/// The door (6.27b, Kevin Nov 18): a transaction with a statement that writes `media_files` or `thumbnails` (named in
/// its SQL, in any case) with a blob that is a JPEG or PNG by its first bytes, carrying any block outside the
/// keep-list (picture_door.rs), is refused whole, before anything is written. Bytes that aren't a picture (a PDF
/// attachment, an issued call sheet) aren't the door's: they are kept as they are. A statement that names either table
/// is a DELETE FROM, a table or index made, or the plain INSERT (`plain_insert`), whose parameters and x'…' blobs are
/// all read; any other (UPDATE, REPLACE, WITH …, INSERT … SELECT) is refused, since what it writes can't be read off it.
fn refuse_unclean_pictures(statements: &[Bound]) -> Result<(), String> {
    for (sql, params) in statements {
        match door_verdict(sql, Door::Ordinary) {
            Verdict::NotPictures => continue,
            Verdict::Refused => return Err(PICTURE_NOT_CLEAN.into()),
            Verdict::Allowed => {}
        }
        // A DELETE FROM or a table made: nothing written to check.
        let Some(insert) = plain_insert(sql) else {
            continue;
        };
        let bound = params.iter().filter_map(|param| match param {
            Value::Blob(bytes) => Some(bytes.as_slice()),
            _ => None,
        });
        let literals = insert
            .rows
            .iter()
            .flatten()
            .filter_map(|value| match value {
                SqlToken::Blob(bytes) => Some(bytes.as_slice()),
                _ => None,
            });
        if bound.chain(literals).any(picture_door::refuses) {
            return Err(PICTURE_NOT_CLEAN.into());
        }
    }
    Ok(())
}

/// The import's refusal of a picture whose bytes aren't the ones its name says (6.27b, Kevin Nov 18, late), in the same
/// words as the page's `error.importPictureMisnamed` (driver.ts has them as IMPORT_PICTURE_MISNAMED).
pub const IMPORT_PICTURE_MISNAMED: &str =
    "The project data can’t be imported: a picture in it isn’t the one its name says. Nothing was imported.";

/// A stored file's name: the hex SHA-256 of its bytes, through ring (the copy rustls already builds; Cargo.toml).
pub(crate) fn sha256_hex(bytes: &[u8]) -> Option<String> {
    let digest = ring::digest::digest(&ring::digest::SHA256, bytes);
    Some(digest.as_ref().iter().map(|b| format!("{b:02x}")).collect())
}

/// The import's own door (6.27b, Kevin Nov 18, late): Import project data writes pictures as they came, so each row it
/// puts in `media_files` must be the picture its `sha256` names, or the import is refused whole. Its statements are
/// `INSERT INTO "media_files" (<columns>) VALUES (?, …)`, one placeholder per column (projectJson.ts); a statement that
/// writes the table in any other shape is refused, since it can't be checked. A thumbnail's `sha256` names its
/// picture, not its own bytes, so `thumbnails` rows are named by their picture's row. Any other statement that names
/// either table is refused too, but DELETE FROM and a thumbnail's plain INSERT (`plain_insert`): UPDATE, REPLACE,
/// WITH …, INSERT … SELECT.
pub(crate) fn refuse_misnamed_pictures(statements: &[Bound]) -> Result<(), String> {
    for (sql, params) in statements {
        let refused = || IMPORT_PICTURE_MISNAMED.to_string();
        match door_verdict(sql, Door::Import) {
            Verdict::NotPictures => continue,
            Verdict::Refused => return Err(refused()),
            Verdict::Allowed => {}
        }
        // A DELETE FROM, or a thumbnail's row (its sha256 names its picture's row): nothing to check against a name.
        let Some(insert) = plain_insert(sql) else {
            continue;
        };
        // A LUT's row is `refuse_misnamed_luts`'s.
        if insert.table == "thumbnails" || insert.table == "luts" {
            continue;
        }
        let columns = insert.columns.ok_or_else(refused)?;
        if params.len() != columns.len() {
            return Err(refused());
        }
        let at = |name: &str| columns.iter().position(|c| c == name);
        let (Some(sha), Some(bytes)) = (at("sha256"), at("bytes")) else {
            return Err(refused());
        };
        let named = match (&params[sha], &params[bytes]) {
            (Value::Text(sha), Value::Blob(bytes)) => {
                sha256_hex(bytes).is_some_and(|hex| hex == *sha)
            }
            _ => false,
        };
        if !named {
            return Err(refused());
        }
    }
    Ok(())
}

/// The import's refusal of a LUT whose text isn't the one its name says (Kevin, Nov 18 night 4), in the same words as
/// the page's `error.importLutMisnamed` (driver.ts has them as IMPORT_LUT_MISNAMED).
pub const IMPORT_LUT_MISNAMED: &str =
    "The project data can’t be imported: a LUT in it isn’t the one its name says. Nothing was imported.";
/// The ordinary door's refusal of such a LUT, in the words of the page's `error.lutNotSaved` (driver.ts's LUT_NOT_SAVED).
pub const LUT_NOT_SAVED: &str = "The LUT couldn’t be saved: its text isn’t the one its name says.";

/// The doors' check of a LUT (Kevin, Nov 18 night 4; driver.ts's `refuseMisnamedLuts`, in its own code): a `luts` row
/// is named by the SHA-256 of its `cube` text's UTF-8 bytes (src/core/media/lut.ts), so a row written whose text isn't
/// the one its name says is refused whole, at the import's door and at the ordinary one (a LUT is at most 16 MB of
/// text, hashed once). Its INSERT names its columns, sha256 and cube among them, with one `?` each (`door_verdict`);
/// any other statement that names `luts`, but DELETE FROM and a migration's CREATE, is refused. Runs before the
/// pictures' doors, so a LUT is refused in a LUT's words.
fn refuse_misnamed_luts(statements: &[Bound], door: Door) -> Result<(), String> {
    let refused = || {
        match door {
            Door::Import => IMPORT_LUT_MISNAMED,
            Door::Ordinary => LUT_NOT_SAVED,
        }
        .to_string()
    };
    for (sql, params) in statements {
        if !names_luts(sql) {
            continue;
        }
        match door_verdict(sql, door) {
            Verdict::Refused => return Err(refused()),
            Verdict::NotPictures => continue,
            Verdict::Allowed => {}
        }
        let Some(insert) = plain_insert(sql) else {
            continue;
        };
        if insert.table != "luts" {
            continue;
        }
        let columns = insert.columns.ok_or_else(refused)?;
        if params.len() != columns.len() {
            return Err(refused());
        }
        let at = |name: &str| columns.iter().position(|c| c == name);
        let (Some(sha), Some(cube)) = (at("sha256"), at("cube")) else {
            return Err(refused());
        };
        let named = match (&params[sha], &params[cube]) {
            (Value::Text(sha), Value::Text(cube)) => {
                sha256_hex(cube.as_bytes()).is_some_and(|hex| hex == *sha)
            }
            _ => false,
        };
        if !named {
            return Err(refused());
        }
    }
    Ok(())
}

fn to_sql(params: &[Json]) -> Result<Vec<Value>, String> {
    params
        .iter()
        .map(|param| match param {
            Json::Null => Ok(Value::Null),
            Json::Bool(b) => Ok(Value::Integer(i64::from(*b))),
            Json::Number(n) => n
                .as_i64()
                .map(Value::Integer)
                .or_else(|| n.as_f64().map(Value::Real))
                .ok_or_else(|| format!("{n} doesn't fit in a SQLite number.")),
            Json::String(s) => Ok(Value::Text(s.clone())),
            Json::Array(_) | Json::Object(_) => Err("Pass objects and arrays as JSON text.".into()),
        })
        .collect()
}

fn to_json(value: ValueRef<'_>) -> Result<Json, String> {
    match value {
        ValueRef::Null => Ok(Json::Null),
        ValueRef::Integer(i) => Ok(Json::from(i)),
        ValueRef::Real(f) => Number::from_f64(f)
            .map(Json::Number)
            .ok_or_else(|| "A stored number isn't finite.".to_string()),
        ValueRef::Text(bytes) => String::from_utf8(bytes.to_vec())
            .map(Json::String)
            .map_err(|_| "Stored text isn't valid UTF-8.".to_string()),
        // Query rows travel as JSON, which would make an image four times its size; bytes come back through
        // sbd_read_blob as a raw response instead.
        ValueRef::Blob(_) => Err("A query can't return bytes; read them with readBlob.".into()),
    }
}

/// A new, empty file for save_copy, refused if anything is already there; hidden on Windows.
#[cfg(windows)]
pub(crate) fn create_draft(path: &Path) -> std::io::Result<fs::File> {
    use std::os::windows::fs::OpenOptionsExt;
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .attributes(FILE_ATTRIBUTE_HIDDEN)
        .open(path)
}

#[cfg(not(windows))]
pub(crate) fn create_draft(path: &Path) -> std::io::Result<fs::File> {
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
}

#[cfg(windows)]
const FILE_ATTRIBUTE_HIDDEN: u32 = 0x2;

/// Clears Windows' hidden attribute (`set_hidden`).
pub(crate) fn unhide(path: &Path) -> std::io::Result<()> {
    set_hidden(path, false)
}

/// Sets or clears Windows' hidden attribute. std can set attributes only when creating a file, so this calls the system
/// directly (kernel32, which every Windows program links already) rather than adding a crate. A long path goes in its
/// extended form (`wide_path`), as std's own calls do.
#[cfg(windows)]
fn set_hidden(path: &Path, hidden: bool) -> std::io::Result<()> {
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_NORMAL: u32 = 0x80;
    #[link(name = "kernel32")]
    extern "system" {
        fn SetFileAttributesW(name: *const u16, attributes: u32) -> i32;
    }
    let attributes = fs::metadata(path)?.file_attributes();
    let next = if hidden {
        attributes | FILE_ATTRIBUTE_HIDDEN
    } else {
        attributes & !FILE_ATTRIBUTE_HIDDEN
    };
    if next == attributes {
        return Ok(());
    }
    let wide = wide_path(path)?;
    // No attributes at all is spelled NORMAL.
    let next = if next == 0 {
        FILE_ATTRIBUTE_NORMAL
    } else {
        next
    };
    // SAFETY: `wide` is a NUL-terminated UTF-16 path that outlives the call, which only reads it.
    if unsafe { SetFileAttributesW(wide.as_ptr(), next) } == 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(())
}

/// Only Windows has a hidden attribute; elsewhere the leading dot of a draft's name hides it.
#[cfg(not(windows))]
fn set_hidden(_path: &Path, _hidden: bool) -> std::io::Result<()> {
    Ok(())
}

/// A path for a Windows call of our own, NUL-terminated: as it is when short, and in its extended form (`\\?\C:\…`,
/// `\\?\UNC\server\…`) from 248 characters, std's own threshold, so a path past MAX_PATH works as it does through std.
/// The extended form isn't normalised by the system, so the path is made absolute and normalised first
/// (`std::path::absolute`, GetFullPathNameW).
#[cfg(windows)]
fn wide_path(path: &Path) -> std::io::Result<Vec<u16>> {
    use std::os::windows::ffi::OsStrExt;
    let verbatim: Vec<u16> = r"\\?\".encode_utf16().collect();
    let wide: Vec<u16> = path.as_os_str().encode_wide().collect();
    if wide.len() < 248 || wide.starts_with(&verbatim) {
        return Ok(wide.into_iter().chain(Some(0)).collect());
    }
    let full: Vec<u16> = std::path::absolute(path)?
        .as_os_str()
        .encode_wide()
        .collect();
    let mut out: Vec<u16> = if full.starts_with(&verbatim) {
        Vec::new()
    } else if full.starts_with(&r"\\".encode_utf16().collect::<Vec<u16>>()) {
        // `\\server\share\…` → `\\?\UNC\server\share\…`.
        let mut prefix: Vec<u16> = r"\\?\UNC".encode_utf16().collect();
        prefix.extend_from_slice(&full[1..]);
        prefix.push(0);
        return Ok(prefix);
    } else {
        verbatim
    };
    out.extend_from_slice(&full);
    out.push(0);
    Ok(out)
}

fn text(error: impl std::fmt::Display) -> String {
    error.to_string()
}

/// Whether the file's schema holds a trigger, a view or anything else but tables and indexes: the app's schema has only
/// those (src/core/storage/migrations), so anything more came from somewhere else and could run its own SQL on later
/// edits. SQLite compares a row's type ignoring case when it loads the schema, so the check does too (a row retyped
/// 'TRIGGER' through writable_schema still works).
fn holds_triggers_or_views(conn: &Connection) -> Result<bool, String> {
    holds_foreign_schema(conn).map_err(text)
}

/// `holds_triggers_or_views` with SQLite's own error, for a caller that answers a file that isn't a database in its
/// own words (`copy`).
pub(crate) fn holds_foreign_schema(conn: &Connection) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE lower(type) NOT IN ('table', 'index'))",
        [],
        |row| row.get(0),
    )
}

/// The refusal to open a file already open here by another spelling of its path (`OpenFiles::add`). The page asks
/// `same_file` first, so it meets this only when the file's last close is still running past its wait
/// (src/core/storage/project.ts, CLOSE_WAIT_MS).
pub const ALREADY_OPEN: &str = "That project is still open here. Try again once it has closed.";

/// The one key for a file, whatever spelling of its path reached it: `Z:\Shoots\A.sbd`, `z:/shoots/a.sbd` and, where
/// the system can resolve a mapped drive, `\\nas\shoots\A.sbd`. The system's own resolved path where it gives one (on
/// Windows the `\\?\` form, with the name's case as it is on disk; links followed everywhere). Where it can't (a share
/// that won't answer, a path that isn't there), the path as written, on Windows in one case with one separator, as NTFS
/// and SMB compare names; a Mac or Linux path keeps its case. So two spellings the system can't resolve, a UNC share
/// and the drive letter mapped to it, read as two files: "not the same", never a guess that they are.
pub(crate) fn file_key(path: &Path) -> PathBuf {
    resolve(path).0
}

/// Where a file's lock file goes (`take_lock`, `sbd_lock_holder`): beside the system's resolved path where it gives one,
/// which is also the key, else beside the path as written, its name's case as typed. The lowercased written key is for
/// comparing only: a lock file named from it would read `.bey county.sbd.lock` on disk.
fn lock_place(path: &Path) -> PathBuf {
    resolve(path).1
}

/// The key (`file_key`) and the lock's place (`lock_place`) from one ask of the system.
fn resolve(path: &Path) -> (PathBuf, PathBuf) {
    #[cfg(test)]
    let failed = {
        // Cloned out first, so a hook that waits never holds the list.
        let hooks = BEFORE_CANONICALIZE.lock().map_or_else(
            |poisoned| poisoned.into_inner().clone(),
            |hooks| hooks.clone(),
        );
        // Every hook runs (no short cut), so each test's own sees its path.
        hooks.iter().filter(|hook| hook(path)).count() > 0
    };
    #[cfg(not(test))]
    let failed = false;
    match (!failed).then(|| fs::canonicalize(path)) {
        Some(Ok(resolved)) => (resolved.clone(), resolved),
        _ => (written_key(path), path.to_path_buf()),
    }
}

/// Tests only: what runs just before `resolve` asks the system, each hook gated by its test on that test's own path;
/// true makes the ask count as failed. A static, not a thread local, since commands run on other threads.
#[cfg(test)]
type BeforeCanonicalize = Arc<dyn Fn(&Path) -> bool + Send + Sync>;

#[cfg(test)]
static BEFORE_CANONICALIZE: Mutex<Vec<BeforeCanonicalize>> = Mutex::new(Vec::new());

/// Tests only: adds a hook to `BEFORE_CANONICALIZE` until the returned guard drops.
#[cfg(test)]
pub(crate) fn before_canonicalize(
    hook: impl Fn(&Path) -> bool + Send + Sync + 'static,
) -> impl Drop {
    struct Remove(BeforeCanonicalize);
    impl Drop for Remove {
        fn drop(&mut self) {
            let mut hooks = BEFORE_CANONICALIZE
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            hooks.retain(|hook| !Arc::ptr_eq(hook, &self.0));
        }
    }
    let hook: BeforeCanonicalize = Arc::new(hook);
    BEFORE_CANONICALIZE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .push(Arc::clone(&hook));
    Remove(hook)
}

#[cfg(windows)]
fn written_key(path: &Path) -> PathBuf {
    PathBuf::from(path.to_string_lossy().replace('\\', "/").to_lowercase())
}

#[cfg(not(windows))]
fn written_key(path: &Path) -> PathBuf {
    path.to_path_buf()
}

/// A live media record kept beside the project (D.7 part 3b): a `file` with no stored `file`, so never a picture's
/// original. `links_inside` and `names_beside` read it alike.
pub(crate) const BESIDE_KIND: &str =
    "json_extract(props, '$.kind') = 'file' AND json_type(props, '$.file') IS NULL";

/// The open projects, by a handle the UI holds. A handle is a plain number, so the UI never sees a connection.
///
/// Lock order. Two kinds of lock: the outer one (`self.0`, over the map, the drafts and the handle counter) and one per
/// open file (each entry's `Mutex<Option<SbdFile>>`). One rule: never take the outer lock while holding a file's. The
/// outer lock is held only to look a handle up, insert or remove an entry, or read and change the drafts, the closing
/// files or the counter, never across SQLite work or a file system call, so one project's stalled share never holds
/// another's edits. A thread holds at most one file's lock at a time: no path needs two files at once (save_copy writes a
/// new file through its project's own connection; `copy`, for Open backup, opens a file that isn't open here; keep_copy
/// and drop_copy touch only a closed draft), so there is no order between files to keep. The test hooks (`mid_write`,
/// `mid_tx`, `before_begin`, `mid_step`, `on_drop`) run under their file's lock and never take the outer one.
/// Who takes which:
/// - outer only: `add` (insert, with the key and identity check against open and closing files, refused once quitting),
///   `entry` (look up and clone the file's `Arc`), `close` and `close_all` (remove, and note the file as closing, with
///   its `Arc`; `close_all` also marks the app quitting and gathers the files already closing; the files are dropped
///   after the outer lock is let go, then their closing notes removed), `same_file` (the keys of open and closing files,
///   read without a file system call), `save_copy`'s second half, `claim_draft` and `give_back_draft` (for keep_copy
///   and drop_copy, whose rename or delete runs under neither);
/// - a file's only: `with` (after `entry`; refused once the file is stopping), and through it every command on one
///   project, `admit` (after `add`, to take the lock file), `back_up` (one step per `with`, letting go between steps),
///   `links_inside`, `save_copy`'s first half, `close` (waiting for a step in flight on that file alone, then
///   dropping it under that lock), `close_all`'s threads (one per file, open or already closing, each taking that file's
///   lock alone), and in open.rs, changes.rs, originals.rs and video.rs, `with`.
///
/// No command waits on either kind of lock on one of the async runtime's workers: each runs its body on a blocking
/// thread (`on_files`), so calls parked on one stalled file can't starve another project's.
///
/// The second lock holds this run's memory of whole copies (`WholeRun`), beside the forms cache but apart from it: held
/// only to look up or record, never across a file read, and never while taking a project's lock.
#[derive(Default)]
pub struct OpenFiles(Mutex<Files>, Mutex<HashMap<(PathBuf, String), WholeRun>>);

/// One open project: its file behind its own lock, None once `close` has taken it, so a call that looked the handle up
/// just before the close finds it closed rather than a file half dropped.
type Shared = Arc<Mutex<Option<SbdFile>>>;

#[derive(Clone)]
struct Entry {
    file: Shared,
    /// The path as it was opened, which `draft` compares without taking the file's lock.
    path: PathBuf,
    /// `file_key` of it, taken as the file opened.
    key: PathBuf,
    /// The file's `gave_way`: set once it has refused a write because the file was replaced, read here without its lock.
    replaced: Arc<AtomicBool>,
    /// The file's identity as it opened (`SbdFile::identity`): one file reached by two keys (a name whose case changed
    /// while it was open, a hard link) still has one identity.
    identity: Option<(u64, u64)>,
    /// The file's `unique_identity`: whether `identity` may be compared with a file's of another key.
    unique_identity: bool,
    /// The file's `stopping`, set at quit or as the file closes.
    stopping: Arc<AtomicBool>,
}

impl Entry {
    /// Whether `other` is this same file, so it can't open beside it: the same key, or (only where the volumes' file
    /// systems keep identities unique across names, `unique_ids`) the same identity. A replaced handle gives way.
    fn holds(&self, other: &Entry) -> bool {
        let same = self.key == other.key
            || (self.unique_identity
                && other.unique_identity
                && matches!((self.identity, other.identity), (Some(a), Some(b)) if a == b));
        same && !self.replaced.load(Ordering::SeqCst)
    }
}

/// How long quitting waits for the open files to close (`close_all`): long enough for a write or a compaction in flight
/// on a healthy disk to end, short enough that a stalled share never holds the app open.
pub const QUIT_WAIT: Duration = Duration::from_secs(5);

#[derive(Default)]
struct Files {
    next: u32,
    open: HashMap<u32, Entry>,
    /// Copies save_copy made that aren't finished yet (Open version restores one before giving it its name). Only
    /// these can be renamed or deleted through keep_copy and drop_copy, so the page can never name another file.
    drafts: HashSet<PathBuf>,
    /// Files open under a staged name (`create_staged`), by handle: only these can be finished or abandoned, so the
    /// page never names a file to rename or delete.
    staged: HashMap<u32, Staged>,
    /// Files taken out of `open` whose close hasn't dropped them yet, by handle, as they were open: their path and key,
    /// so `same_file` can answer for a closing file without asking the system about its path; their key and identity,
    /// so `add` refuses to open the same file beside it; and the file itself, which quit waits on.
    closing: HashMap<u32, Entry>,
    /// Set once `close_all` has begun: nothing opens after it (`add`), so no file is left open, its lock file with it,
    /// by an open that slipped in behind the drain.
    quitting: bool,
    /// Tests only set it: `close_all`'s limit, QUIT_WAIT when None.
    quit_wait: Option<Duration>,
    /// Every backup's form read this run, by path, app-wide (`OpenFiles::backup_form`): read once, off every lock, and
    /// read again only once its size or modified time changed. An unknown form is never kept.
    forms: HashMap<PathBuf, CachedForm>,
    /// Beside the forms: the complete copy the last listing with the page's clock picked, by backups folder and project
    /// stem, which the delete guard refuses too. None picked leaves no entry.
    listed_complete: HashMap<(PathBuf, String), String>,
}

/// A new project being written under a staged name beside its target (`OpenFiles::create_staged`).
struct Staged {
    /// The staged file: `.<target's name>.partial-<hex>`, in the target's folder.
    path: PathBuf,
    /// Where it goes once whole.
    target: PathBuf,
    /// Its trusted identity as it was made (`stable_identity`): only the file that still has it is ever removed.
    made: Option<Identity>,
    /// Whether its target came through the app's own Save dialog for a project (export.rs, `project_choose_file`): only
    /// then may a department copy's beside files be copied beside it (beside.rs).
    chosen: bool,
}

/// The name a staged file is written under: beside the target, so the rename stays on one volume; a leading dot, so a
/// Mac hides it (Windows hides it by attribute, `create_draft`); never ending in .sbd, so nothing takes it for a
/// project; and a random part, so two writes to one target, or one a crash left behind, never meet.
fn staged_path(target: &Path) -> Result<PathBuf, String> {
    use std::sync::atomic::AtomicU64;
    static COUNT: AtomicU64 = AtomicU64::new(0);
    let name = target
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or("The project's file name isn't valid text.")?;
    let nanos = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .map(|since| since.as_nanos())
        .unwrap_or_default();
    let seed = format!(
        "{name}\n{nanos}\n{}\n{}",
        std::process::id(),
        COUNT.fetch_add(1, Ordering::SeqCst)
    );
    let random = fnv1a(seed.as_bytes());
    Ok(target.with_file_name(format!(".{name}.partial-{random:016x}")))
}

/// What a no-replace rename left: the file under its new name alone, or under its new name with its staged name still
/// beside it (`remove_staged_name`), the one hard link whose old name wouldn't go.
#[derive(Debug, PartialEq)]
pub(crate) enum Renamed {
    Whole,
    StagedNameLeft,
}

/// Whether a file name fits the volumes the app writes to: at most 255 UTF-16 units on Windows (NTFS, exFAT), 255 UTF-8
/// bytes on a Mac (APFS) and Linux.
pub(crate) fn name_fits(name: &std::ffi::OsStr) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        name.encode_wide().count() <= 255
    }
    #[cfg(not(windows))]
    {
        use std::os::unix::ffi::OsStrExt;
        name.as_bytes().len() <= 255
    }
}

/// Gives `from` the name `to` without ever replacing a file there: refused when `to` is taken, in NAME_TAKEN's words.
/// On Windows MoveFileExW without MOVEFILE_REPLACE_EXISTING, which refuses an existing name in the same step as the
/// rename (std's rename replaces there); write-through, so the new name is on disk when this returns. Both paths go in
/// their extended form when long (`wide_path`).
#[cfg(windows)]
pub(crate) fn rename_no_replace(from: &Path, to: &Path) -> Result<Renamed, String> {
    use windows_sys::Win32::Foundation::{ERROR_ALREADY_EXISTS, ERROR_FILE_EXISTS};
    use windows_sys::Win32::Storage::FileSystem::{MoveFileExW, MOVEFILE_WRITE_THROUGH};
    let source = wide_path(from).map_err(text)?;
    let dest = wide_path(to).map_err(text)?;
    // SAFETY: both are NUL-terminated UTF-16 paths that outlive the call, which only reads them.
    if unsafe { MoveFileExW(source.as_ptr(), dest.as_ptr(), MOVEFILE_WRITE_THROUGH) } != 0 {
        return Ok(Renamed::Whole);
    }
    let error = std::io::Error::last_os_error();
    match error.raw_os_error() {
        Some(code) if code == ERROR_ALREADY_EXISTS as i32 || code == ERROR_FILE_EXISTS as i32 => {
            Err(NAME_TAKEN.into())
        }
        _ => Err(text(error)),
    }
}

/// macOS: renamex_np with RENAME_EXCL, which refuses a taken name in the same step. A volume without it (exFAT, FAT,
/// some SMB shares answer ENOTSUP, EOPNOTSUPP or EINVAL) goes to `link_or_checked_rename`.
#[cfg(target_os = "macos")]
pub(crate) fn rename_no_replace(from: &Path, to: &Path) -> Result<Renamed, String> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;
    let source = CString::new(from.as_os_str().as_bytes()).map_err(text)?;
    let dest = CString::new(to.as_os_str().as_bytes()).map_err(text)?;
    // SAFETY: both paths are NUL-terminated and outlive the call.
    if unsafe { libc::renamex_np(source.as_ptr(), dest.as_ptr(), libc::RENAME_EXCL) } == 0 {
        return Ok(Renamed::Whole);
    }
    let error = std::io::Error::last_os_error();
    match error.raw_os_error() {
        Some(libc::EEXIST) => Err(NAME_TAKEN.into()),
        Some(libc::ENOTSUP | libc::EOPNOTSUPP | libc::EINVAL) => link_or_checked_rename(from, to),
        _ => Err(text(error)),
    }
}

/// Linux (tested, not shipped): `link_or_checked_rename`.
#[cfg(all(not(windows), not(target_os = "macos")))]
pub(crate) fn rename_no_replace(from: &Path, to: &Path) -> Result<Renamed, String> {
    link_or_checked_rename(from, to)
}

/// A hard link, which refuses a taken name in the same step, then the staged name removed (`remove_staged_name`). A
/// volume without hard links (exFAT, FAT, some SMB shares) gets `checked_rename`, the last resort. Compiled on Windows
/// for its tests only.
#[cfg(any(not(windows), test))]
fn link_or_checked_rename(from: &Path, to: &Path) -> Result<Renamed, String> {
    match fs::hard_link(from, to) {
        Ok(()) => Ok(remove_staged_name(from)),
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => Err(NAME_TAKEN.into()),
        Err(_) => checked_rename(from, to).map(|()| Renamed::Whole),
    }
}

/// After the hard link: the project is whole under its name, and the staged name goes, tried twice. If it still won't,
/// the import has still succeeded (the file under its name is the whole project, and failing now would send the person
/// to try again onto a name that is taken), so it says so (`Renamed::StagedNameLeft`), and the page notes it; the
/// staged name is a second, hidden name of the same file, never a project of its own (not named .sbd).
#[cfg(any(not(windows), test))]
fn remove_staged_name(from: &Path) -> Renamed {
    for _ in 0..2 {
        match fs::remove_file(from) {
            Ok(()) => return Renamed::Whole,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Renamed::Whole,
            Err(_) => {}
        }
    }
    Renamed::StagedNameLeft
}

/// The last resort, on a volume with neither an exclusive rename nor hard links (a Mac's exFAT or FAT shuttle drive, some
/// SMB shares): refused if anything is at `to`, then a plain rename. Between the check and the rename lies a window of
/// microseconds in which a file put at `to` would be replaced, as changes.rs's `excl_or_plain` accepts for the same
/// volumes; refusing outright instead would make every import and department copy onto such a drive fail.
#[cfg(any(not(windows), test))]
fn checked_rename(from: &Path, to: &Path) -> Result<(), String> {
    if to.symlink_metadata().is_ok() {
        return Err(NAME_TAKEN.into());
    }
    fs::rename(from, to).map_err(text)
}

/// Removes a staged file only while it is still the one `create_staged` made: the same trusted identity. Its size grew
/// as it was written, so size can't be compared; the identity alone can, since nothing else is ever written under its
/// random hidden name, and a file another program put there has another identity. With no identity to trust (a volume
/// that keeps none), it is left: a hidden leftover costs less than someone's file deleted.
fn remove_if_made(staged: &Staged) {
    if staged.made.is_some() && stable_identity(&staged.path) == staged.made {
        let _ = fs::remove_file(&staged.path);
    }
}

/// Takes the file out of its slot and drops it, which closes the connection and removes its lock file, all under the
/// file's own lock: whoever takes that lock next and finds it empty knows the close has ended, lock file and all
/// (`close` and `close_all` both close this way, and quit waits on a file another close is closing).
fn drop_under_lock(file: &Shared) {
    let mut slot = file.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    drop(slot.take());
    drop(slot);
}

impl OpenFiles {
    /// Closes every open project, which removes their lock files. Quitting ends the process without running the
    /// page's close, so the app calls this on exit; otherwise another computer would see the project as still open.
    /// The outer lock is held only to empty the map, note the app as quitting (so nothing opens after it, `add`) and mark
    /// each file stopping (so a backup copy takes no further step, and a call waiting on the file's lock runs nothing,
    /// `with`); then one thread per file takes that file's lock alone and drops it, so a write or a compaction in flight
    /// ends first and leaves no journal, and this waits for all of them up to QUIT_WAIT. Files a `close` was already
    /// closing are waited on too, within the same limit. A file still held past it (a stalled share) is left to its
    /// thread, and never holds another file's close.
    pub fn close_all(&self) {
        let (files_to_close, limit) = match self.0.lock() {
            Ok(mut files) => {
                files.quitting = true;
                let drained: Vec<(u32, Entry)> = files.open.drain().collect();
                for (handle, entry) in &drained {
                    files.closing.insert(*handle, entry.clone());
                }
                // Every closing file now, those a `close` began before this among them.
                let closing: Vec<(u32, Entry)> = files
                    .closing
                    .iter()
                    .map(|(handle, entry)| (*handle, entry.clone()))
                    .collect();
                for (_, entry) in &closing {
                    entry.stopping.store(true, Ordering::SeqCst);
                }
                (closing, files.quit_wait.unwrap_or(QUIT_WAIT))
            }
            Err(_) => return,
        };
        let deadline = std::time::Instant::now() + limit;
        let (said, closed) = std::sync::mpsc::channel();
        let mut waiting = 0;
        for (handle, entry) in files_to_close {
            let said = said.clone();
            let spawned = std::thread::Builder::new()
                .name("sbd-quit".into())
                .spawn(move || {
                    // A file another close took first is found empty once that close has dropped it.
                    drop_under_lock(&entry.file);
                    let _ = said.send(handle);
                });
            // No thread to close it on: the process's end closes the file, and its lock goes stale on its own.
            if spawned.is_ok() {
                waiting += 1;
            }
        }
        drop(said);
        let mut done = Vec::new();
        while done.len() < waiting {
            let left = deadline.saturating_duration_since(std::time::Instant::now());
            match closed.recv_timeout(left) {
                Ok(handle) => done.push(handle),
                Err(_) => break,
            }
        }
        if let Ok(mut files) = self.0.lock() {
            for handle in done {
                files.closing.remove(&handle);
            }
        }
    }

    /// Sets `close_all`'s limit, for tests that hold a file past it.
    #[cfg(test)]
    fn quit_within(&self, limit: Duration) {
        self.0.lock().unwrap().quit_wait = Some(limit);
    }

    /// Puts a file that has just opened among the open ones. Refused when the same file is open here already under a
    /// handle that hasn't seen it replaced: two connections to one file would each write their own lock session. The
    /// same file is the same key (`file_key`), or the same identity where both have one and both volumes keep identities
    /// unique (`Entry::holds`: a case-only rename while open, a hard link). A replaced handle gives way (the page reopens
    /// the newer file while the old handle waits to close). A file still closing counts as open until its close has
    /// dropped it, so a new connection never writes its lock file while the old one's is still to be removed. Once the
    /// app is quitting (`close_all`), nothing opens.
    fn add(&self, file: SbdFile) -> Result<u32, String> {
        let entry = Entry {
            path: file.path.clone(),
            key: file.key.clone(),
            replaced: Arc::clone(&file.gave_way),
            identity: file.identity,
            unique_identity: file.unique_identity,
            stopping: Arc::clone(&file.stopping),
            file: Arc::new(Mutex::new(Some(file))),
        };
        let added = {
            let mut files = self
                .0
                .lock()
                .map_err(|_| "Project storage is unavailable.")?;
            // Quitting: the window is going, so nobody reads why; the words are those of storage gone.
            if files.quitting {
                Err((entry, "Project storage is unavailable."))
            } else if files
                .open
                .values()
                .chain(files.closing.values())
                .any(|other| other.holds(&entry))
            {
                Err((entry, ALREADY_OPEN))
            } else {
                files.next += 1;
                let handle = files.next;
                files.open.insert(handle, entry);
                Ok(handle)
            }
        };
        // Refused: the connection closes here, outside the outer lock. It never took a lock file, so the open handle's
        // is untouched.
        added.map_err(|(entry, refusal)| {
            drop(entry);
            refusal.to_string()
        })
    }

    /// Opens a project the page asked for (sbd_create, sbd_open) and takes its lock file once it's among the open
    /// files, so a refused second open of the same file never writes over the first one's lock. When taking the lock
    /// file fails, the entry is closed again, so no handle is left that nobody holds, reading "still open here" until quit.
    fn admit(&self, file: SbdFile, machine: &Machine) -> Result<u32, String> {
        let handle = self.add(file)?;
        let locked = self.with(handle, |file| {
            file.take_lock(machine);
            Ok(())
        });
        if let Err(error) = locked {
            let _ = self.close(handle);
            return Err(error);
        }
        Ok(handle)
    }

    /// sbd_create's body: a new file, admitted. Refused (the same file open here by another of its paths), the empty file
    /// it just made is removed again, so a refusal leaves nothing behind.
    fn create_admitted(&self, path: &Path, machine: &Machine) -> Result<u32, String> {
        let file = SbdFile::create(path)?;
        // Taken before admit has the file, so it describes the file create made and nothing else.
        let made = identity_and_size(path);
        self.admit(file, machine).inspect_err(|_| {
            #[cfg(test)]
            REFUSED_CREATE.with(|hook| {
                if let Some(hook) = hook.borrow_mut().as_mut() {
                    hook(path);
                }
            });
            // Between the create and the refusal another program (a sync, another computer, someone in Explorer or the
            // Finder) may have put its own file at the path, or written to this one. So the path goes only when what is
            // there is still the file create made: the same trusted identity, still the size create left it. An
            // identity this file system can't vouch for, another file, a new size, nothing there or a read that fails:
            // the path is left alone, as an empty file left behind costs less than someone's file deleted.
            if made.is_some() && identity_and_size(path) == made {
                let _ = fs::remove_file(path);
            }
        })
    }

    /// A new project that is whole or not there (Import project data, a department's copy; Kevin, Dec 8): opened under a
    /// staged name beside `target` (`staged_path`), which `finish_staged` renames to `target` once written, or
    /// `abandon_staged` removes. Refused when `target` is taken, as create is, and when the staged name would be longer
    /// than a volume allows (NAME_TOO_LONG), before anything is made. No lock file: nobody else can open a file that
    /// isn't named .sbd, and one would be a second leftover beside it after a crash. A crash or a quit mid-write leaves
    /// the staged file, hidden and not a project. Returns the handle and the staged file's path.
    pub fn create_staged(&self, target: &Path) -> Result<(u32, PathBuf), String> {
        check_extension(target)?;
        if target.exists() {
            return Err(NAME_TAKEN.into());
        }
        let path = staged_path(target)?;
        if !path.file_name().is_some_and(name_fits) {
            return Err(NAME_TOO_LONG.into());
        }
        let file = SbdFile::create_staged(&path)?;
        let staged = Staged {
            made: stable_identity(&path),
            path: path.clone(),
            target: target.to_path_buf(),
            chosen: false,
        };
        let handle = match self.add(file) {
            Ok(handle) => handle,
            Err(error) => {
                remove_if_made(&staged);
                return Err(error);
            }
        };
        match self.0.lock() {
            Ok(mut files) => {
                files.staged.insert(handle, staged);
                Ok((handle, path))
            }
            Err(_) => {
                let _ = self.close(handle);
                remove_if_made(&staged);
                Err(STORAGE_UNAVAILABLE.into())
            }
        }
    }

    /// Takes a staged file out under the outer lock, its note and its connection together, so no other call can finish,
    /// abandon or close it meanwhile, then closes the connection (`close_staged`). The connection comes from the open
    /// files (noted as closing, as `close` notes one), or from the closing ones when a quit (`close_all`) took it first.
    fn claim_staged(&self, handle: u32) -> Result<Staged, String> {
        let (staged, entry) = {
            let mut files = self.0.lock().map_err(|_| STORAGE_UNAVAILABLE)?;
            let staged = files.staged.remove(&handle).ok_or(NOT_STAGED)?;
            let entry = match files.open.remove(&handle) {
                Some(entry) => {
                    files.closing.insert(handle, entry.clone());
                    Some(entry)
                }
                None => files.closing.get(&handle).cloned(),
            };
            (staged, entry)
        };
        self.close_staged(handle, entry);
        #[cfg(test)]
        STAGED_CLOSED.with(|hook| {
            if let Some(hook) = hook.borrow_mut().as_mut() {
                hook(&staged.path);
            }
        });
        Ok(staged)
    }

    /// Closes a claimed staged file's connection and returns only once it is gone: `drop_under_lock` takes the file's own
    /// lock, which waits for a step in flight, or for another thread already dropping it (a quit), to end. So nothing
    /// after this (a sync, the rename, a removal) ever runs beside a connection still open on the file.
    fn close_staged(&self, handle: u32, entry: Option<Entry>) {
        if let Some(entry) = entry {
            drop_under_lock(&entry.file);
            if let Ok(mut files) = self.0.lock() {
                files.closing.remove(&handle);
            }
        }
    }

    /// Closes a staged file (the connection, so the file is whole on its own: the rollback journal leaves nothing beside
    /// it once a transaction has ended) and gives it its target's name without replacing anything (`rename_no_replace`).
    /// When anything stops it (a file put at the target meanwhile, the staged file no longer the one made, a failed
    /// sync or rename), the staged file is removed if it is still the one made (`remove_if_made`), since its handle is
    /// gone and nothing could reach it again, and hidden again if it stays; whatever is at the target is never touched.
    /// Not left open: the page opens the target afterwards as any project. Answers whether the staged name was left
    /// beside the finished project (`remove_staged_name`).
    pub fn finish_staged(&self, handle: u32) -> Result<bool, String> {
        let staged = self.claim_staged(handle)?;
        let mut shown = false;
        let finished = (|| {
            // Another file put at the staged name is never given the target's name.
            if staged.made.is_some() && stable_identity(&staged.path) != staged.made {
                return Err(STAGED_CHANGED.to_string());
            }
            // Opened for writing, as Windows needs to flush a file.
            fs::OpenOptions::new()
                .write(true)
                .open(&staged.path)
                .and_then(|file| file.sync_all())
                .map_err(text)?;
            // Shown before it takes the target's name, as a kept draft is.
            unhide(&staged.path).map_err(text)?;
            shown = true;
            rename_no_replace(&staged.path, &staged.target)
        })();
        match finished {
            Ok(renamed) => Ok(renamed == Renamed::StagedNameLeft),
            Err(error) => {
                remove_if_made(&staged);
                // Still there (a volume with no identity to check it by): hidden again, as it was while written.
                if shown && staged.path.exists() {
                    let _ = set_hidden(&staged.path, true);
                }
                Err(error)
            }
        }
    }

    /// Closes a staged file and removes it if it is still the one made (`remove_if_made`), after a write that failed.
    pub fn abandon_staged(&self, handle: u32) -> Result<(), String> {
        let staged = self.claim_staged(handle)?;
        remove_if_made(&staged);
        Ok(())
    }

    /// Closes one project: its entry leaves the map under the outer lock and is marked stopping (as `close_all` marks each
    /// file, so a conversion of its backups ends `Held` between its steps), then the file is taken under its own lock,
    /// which waits for a step in flight on this file alone (it finishes or fails on its own file), and dropped, which
    /// closes the connection and removes the lock file before this returns. Until then it's noted as closing, so
    /// `same_file` still knows its key, `add` refuses the same file, and quit waits for it.
    pub fn close(&self, handle: u32) -> Result<(), String> {
        // A staged file (create_staged) closed this way is abandoned: closed by the same path finish and abandon take,
        // and removed, so it never lingers as a file nobody can finish.
        let staged = self
            .0
            .lock()
            .map_err(|_| STORAGE_UNAVAILABLE)?
            .staged
            .contains_key(&handle);
        if staged {
            match self.abandon_staged(handle) {
                // Finished or abandoned by another call since: closed as any handle is (nothing left to close).
                Err(error) if error == NOT_STAGED => {}
                done => return done,
            }
        }
        let entry = {
            let mut files = self
                .0
                .lock()
                .map_err(|_| "Project storage is unavailable.")?;
            let entry = files.open.remove(&handle);
            if let Some(entry) = &entry {
                files.closing.insert(handle, entry.clone());
            }
            entry
        };
        if let Some(entry) = entry {
            // Stopping first, as a quit does: a conversion or a backup's step under way on this file ends at its next
            // step instead of holding the close (and the page's wait for the queued backup) until it is done.
            entry.stopping.store(true, Ordering::SeqCst);
            // Dropped under its own lock, so a quit waiting on the same file finds it closed only once it is.
            drop_under_lock(&entry.file);
            if let Ok(mut files) = self.0.lock() {
                files.closing.remove(&handle);
            }
        }
        Ok(())
    }

    /// Whether two paths name one file (`file_key`). A path whose text is an open or closing file's own is answered
    /// with that file's key, read under the outer lock without asking the system: a project on a stalled share is never
    /// asked about again while another opens. Only a path not open here is resolved, and the caller does that off the
    /// async runtime (`same_file`).
    pub(crate) fn same_file(&self, path: &Path, other: &Path) -> Result<bool, String> {
        let (known, known_other) = {
            let files = self
                .0
                .lock()
                .map_err(|_| "Project storage is unavailable.")?;
            let known = |wanted: &Path| {
                files
                    .open
                    .values()
                    .chain(files.closing.values())
                    .find(|entry| entry.path.as_os_str() == wanted.as_os_str())
                    .map(|entry| entry.key.clone())
            };
            (known(path), known(other))
        };
        let key = known.unwrap_or_else(|| file_key(path));
        let other_key = known_other.unwrap_or_else(|| file_key(other));
        Ok(key == other_key)
    }

    /// The file behind a handle, looked up under the outer lock and handed back to be locked after letting go of it.
    fn entry(&self, handle: u32) -> Result<Shared, String> {
        let files = self
            .0
            .lock()
            .map_err(|_| "Project storage is unavailable.")?;
        let entry = files.open.get(&handle).ok_or("That project isn't open.")?;
        Ok(Arc::clone(&entry.file))
    }

    /// Writes an unfinished copy of an open project (save_copy) and remembers it as one of this app's drafts: the copy
    /// under the file's lock, then the draft under the outer one.
    pub fn save_copy(&self, handle: u32, dest: &Path) -> Result<(), String> {
        self.with(handle, |file| file.save_copy(dest))?;
        self.0
            .lock()
            .map_err(|_| "Project storage is unavailable.")?
            .drafts
            .insert(dest.to_path_buf());
        Ok(())
    }

    /// Copies a closed .sbd to a hidden draft (SbdFile::copy) and remembers it as one of this app's drafts, to be named
    /// with keep_copy or deleted with drop_copy (D.6b's additions).
    pub fn copy(&self, source: &Path, dest: &Path) -> Result<Option<store::Rebuilt>, String> {
        let rebuilt = SbdFile::copy(source, dest)?;
        self.0
            .lock()
            .map_err(|_| "Project storage is unavailable.")?
            .drafts
            .insert(dest.to_path_buf());
        Ok(rebuilt)
    }

    /// Gives a finished draft its name. Refuses a file that isn't one of this app's drafts, one still open, and a
    /// name already taken.
    pub fn keep_copy(&self, draft: &Path, dest: &Path) -> Result<(), String> {
        check_extension(dest)?;
        self.claim_draft(draft)?;
        let kept = (|| {
            // Checked first: rename itself would replace a file that's there, on Windows as everywhere else.
            if dest.exists() {
                return Err("A file already exists at that path.".to_string());
            }
            // Shown before it takes the version's name, so a copy is never kept under it hidden.
            unhide(draft).map_err(text)?;
            // Never over a file that appeared meanwhile (D.6b's additions): the same exclusive rename as a backup's.
            backup::rename_new(draft, dest).map_err(|error| {
                if dest.exists() {
                    "A file already exists at that path.".to_string()
                } else {
                    error
                }
            })
        })();
        if kept.is_err() {
            self.give_back_draft(draft);
        }
        kept
    }

    /// Deletes a draft cut off partway, which nothing else has seen. Nothing but a draft can be deleted this way.
    pub fn drop_copy(&self, draft: &Path) -> Result<(), String> {
        self.claim_draft(draft)?;
        match fs::remove_file(draft) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => {
                self.give_back_draft(draft);
                Err(text(error))
            }
            _ => Ok(()),
        }
    }

    /// Takes `draft` out of the drafts once it's known to be one of this app's and closed, under the outer lock, so the
    /// rename or delete that follows runs without it and no other call can claim the same draft meanwhile.
    fn claim_draft(&self, draft: &Path) -> Result<(), String> {
        let mut files = self
            .0
            .lock()
            .map_err(|_| "Project storage is unavailable.")?;
        if !files.drafts.contains(draft) {
            return Err("That isn't a copy Storiiboard is making.".into());
        }
        if files.open.values().any(|entry| entry.path == draft) {
            return Err("That copy is still open.".into());
        }
        files.drafts.remove(draft);
        Ok(())
    }

    /// A draft whose rename or delete failed stays one of this app's, as it was before.
    fn give_back_draft(&self, draft: &Path) {
        if let Ok(mut files) = self.0.lock() {
            files.drafts.insert(draft.to_path_buf());
        }
    }

    /// Whether `video` is inside the open project `handle`'s own folder and a live video record of it links it there
    /// (Phase 2), as src/core/media/store.ts stores a path under the project: relative, with `/`. The case of a
    /// project folder copied with its footage. Path work and the project's records decide first, so a path elsewhere
    /// (a network share a sent project names) is refused without the disk, or the network, ever being asked. Then the
    /// folders from the project's down are checked one by one, and a symbolic link or junction anywhere on the way is
    /// refused: a folder sent with the project can't point the app at another place.
    /// The same rule holds for a file Assets keeps beside the project (`linked` Beside, D.7 part 3b): a live `file` record
    /// with no stored `file`, so never a picture's original.
    pub fn links_inside(
        &self,
        handle: u32,
        video: &Path,
        linked: crate::video::Linked,
    ) -> Result<bool, String> {
        use std::path::Component;
        let kind = match linked {
            crate::video::Linked::Video => "json_extract(props, '$.kind') = 'video'",
            crate::video::Linked::Beside => BESIDE_KIND,
        };
        if video
            .components()
            .any(|part| matches!(part, Component::ParentDir | Component::CurDir))
        {
            return Ok(false);
        }
        let folder = self.with(handle, |file| {
            let Some(folder) = file.path.parent() else {
                return Ok(None);
            };
            let Ok(rest) = video.strip_prefix(folder) else {
                return Ok(None);
            };
            let relative: Vec<String> = rest
                .components()
                .map(|part| part.as_os_str().to_string_lossy().into_owned())
                .collect();
            let rows = file.query(
                &format!(
                    "SELECT 1 FROM records WHERE type = 'media' AND trashed_at IS NULL
                  AND {kind} AND json_extract(props, '$.source_path') = ? LIMIT 1"
                ),
                &[Json::String(relative.join("/"))],
            )?;
            Ok((!rows.is_empty()).then(|| folder.to_path_buf()))
        })?;
        let Some(folder) = folder else {
            return Ok(false);
        };
        no_link_below(&folder, video)
    }

    /// Notes that a staged file's target came through the app's own Save dialog (sbd_create_staged).
    pub fn mark_staged_chosen(&self, handle: u32) {
        if let Ok(mut files) = self.0.lock() {
            if let Some(staged) = files.staged.get_mut(&handle) {
                staged.chosen = true;
            }
        }
    }

    /// Whether a staged file's target came through the app's own Save dialog (`mark_staged_chosen`).
    pub fn staged_chosen(&self, handle: u32) -> bool {
        self.0.lock().is_ok_and(|files| {
            files
                .staged
                .get(&handle)
                .is_some_and(|staged| staged.chosen)
        })
    }

    /// Whether the open project `handle` has a live file kept beside it (D.7 part 3b) whose `source_path` names `path`:
    /// as it is, or by its relative form inside the project's folder (always `/`). The query is `links_inside`'s; the
    /// disk is never asked. A file is remembered as a beside file only then (beside.rs, `beside_remember`).
    pub fn names_beside(&self, handle: u32, path: &Path) -> Result<bool, String> {
        self.with(handle, |file| {
            let Some(whole) = path.to_str() else {
                return Ok(false);
            };
            let relative = file
                .path
                .parent()
                .and_then(|folder| path.strip_prefix(folder).ok())
                .map(|rest| {
                    rest.components()
                        .map(|part| part.as_os_str().to_string_lossy().into_owned())
                        .collect::<Vec<_>>()
                        .join("/")
                })
                .unwrap_or_else(|| whole.to_owned());
            let rows = file.query(
                &format!(
                    "SELECT 1 FROM records WHERE type = 'media' AND trashed_at IS NULL
                  AND {BESIDE_KIND} AND json_extract(props, '$.source_path') IN (?, ?) LIMIT 1"
                ),
                &[Json::String(whole.to_owned()), Json::String(relative)],
            )?;
            Ok(!rows.is_empty())
        })
    }

    /// Where a staged file (`create_staged`) goes once whole: what a department's copy's beside files are copied beside
    /// (beside.rs), so the page never names that place itself. None for a handle that isn't a staged file.
    pub fn staged_target(&self, handle: u32) -> Option<PathBuf> {
        self.0
            .lock()
            .ok()?
            .staged
            .get(&handle)
            .map(|staged| staged.target.clone())
    }

    #[cfg(test)]
    pub fn add_for_test(&self, file: SbdFile) -> u32 {
        self.add(file).unwrap()
    }

    /// Runs `run` on one open project under that file's lock alone: the outer lock is let go of before the file's is
    /// taken, so a call on one project never waits on another's. Every CHANGED_ON_DISK `run` returns poisons the file
    /// here, under the same hold, whichever step of it said so (a check, SQLite's own refusal of a file that moved), so
    /// the handle gives way to the reopen and writes nothing more.
    pub(crate) fn with<T>(
        &self,
        handle: u32,
        run: impl FnOnce(&mut SbdFile) -> Result<T, String>,
    ) -> Result<T, String> {
        #[cfg(test)]
        HOLDS.with(|count| count.set(count.get() + 1));
        let shared = self.entry(handle)?;
        let mut file = shared
            .lock()
            .map_err(|_| "Project storage is unavailable.")?;
        // Closed between the lookup and here.
        let file = file.as_mut().ok_or("That project isn't open.")?;
        // The app began quitting while this call waited for the file's lock: only work already inside `run` finishes,
        // so nothing new reaches a file quit is about to close (a write, a compaction, a backup's next step).
        if file.stopping.load(Ordering::SeqCst) {
            return Err("That project isn't open.".into());
        }
        let result = run(file);
        if matches!(&result, Err(error) if error == CHANGED_ON_DISK) {
            file.poison();
        }
        result
    }

    /// A backup's size and modified time now, which a cached form must match; None when it can't be looked at.
    fn form_stamp(path: &Path) -> Option<(u64, Option<SystemTime>)> {
        fs::metadata(path)
            .ok()
            .map(|meta| (meta.len(), meta.modified().ok()))
    }

    /// The cached form of the backup at `path`, while it still has the size and modified time it was read at. Looks at
    /// the file's metadata, never opens it.
    fn cached_form(&self, path: &Path) -> Option<backup::Form> {
        let (len, modified) = Self::form_stamp(path)?;
        let files = self.0.lock().ok()?;
        files
            .forms
            .get(path)
            .filter(|cached| cached.len == len && cached.modified == modified)
            .map(|cached| cached.form)
    }

    /// One backup's form: the cached one, else read (backup::read_form) and kept unless unknown. Never call it with a
    /// project's lock held: it opens the backup. The outer lock is held only to look up and keep the answer.
    fn backup_form(&self, path: &Path, name: &str) -> backup::Form {
        if let Some(form) = self.cached_form(path) {
            return form;
        }
        // Taken before the read, so a file written meanwhile has another stamp next time and is read again.
        let Some((len, modified)) = Self::form_stamp(path) else {
            return backup::Form::Unknown;
        };
        let form = backup::read_form(path, name);
        if form != backup::Form::Unknown {
            if let Ok(mut files) = self.0.lock() {
                files.forms.insert(
                    path.to_path_buf(),
                    CachedForm {
                        len,
                        modified,
                        form,
                    },
                );
            }
        }
        form
    }

    /// Drops the cached forms of this project's backups in `dir` that aren't among `names` (deleted or renamed), so the
    /// cache holds no more than the folders' backups. Another project's backups in the same folder keep theirs.
    fn forget_forms(&self, dir: &Path, stem: &str, names: &[&str]) {
        if let Ok(mut files) = self.0.lock() {
            files.forms.retain(|path, _| {
                let name = path.file_name().and_then(|name| name.to_str());
                path.parent() != Some(dir)
                    || name.is_none_or(|name| !is_backup_name(stem, name) || names.contains(&name))
            });
        }
    }

    /// Settings → Backups' and pruning's list (`sbd_backups`): the stem and the backups folder read under the project's
    /// lock, then, let go of, the backups listed. With `now` (the page's local time as a stamp; Rust has no local clock)
    /// each one's form is read (cached, so a file is opened again only once it changed) and the complete copy marked by
    /// it, and kept for the delete guard. Without `now` (a project opening, a new backup's name, whether one is still
    /// there) no backup is opened: forms come from the cache alone, the rest not read (`NOT_READ`, absent on the wire).
    /// A `now` that isn't a real minute is taken as none, so the listing never fails because of it.
    pub(crate) fn list_backups(
        &self,
        handle: u32,
        now: Option<&str>,
    ) -> Result<Vec<BackupFile>, String> {
        let now = now.filter(|now| is_calendar_stamp(now));
        let (dir, stem) = self.with(handle, |file| {
            Ok((file.backups_dir()?, file.stem()?.to_owned()))
        })?;
        let mut listed = list_backups(&dir, &stem)?;
        for backup in &mut listed {
            let path = dir.join(&backup.name);
            let form = if now.is_some() {
                Some(self.backup_form(&path, &backup.name))
            } else {
                self.cached_form(&path)
            };
            backup.form = form.map_or(NOT_READ, backup::Form::page_name);
            backup.marked = form == Some(backup::Form::Marked);
        }
        self.forget_forms(
            &dir,
            &stem,
            &listed
                .iter()
                .map(|backup| backup.name.as_str())
                .collect::<Vec<_>>(),
        );
        let complete = complete_copy(
            &stem,
            listed.iter().map(|backup| {
                let form = if backup.marked {
                    backup::Form::Marked
                } else {
                    backup::Form::Complete
                };
                (backup.name.as_str(), form)
            }),
            now,
        )
        .map(|(name, _)| name.to_owned());
        for backup in &mut listed {
            backup.complete = complete.as_deref() == Some(backup.name.as_str());
        }
        if now.is_some() {
            if let Ok(mut files) = self.0.lock() {
                let key = (dir.clone(), stem.clone());
                match complete {
                    Some(name) => files.listed_complete.insert(key, name),
                    None => files.listed_complete.remove(&key),
                };
            }
        }
        Ok(listed)
    }

    /// Every delete the page asks for (`sbd_delete_backup`): the name checked under the project's lock, then, let go
    /// of, the delete guard (`guard_delete`) from the cached forms and the last listing's complete copy, reading only
    /// this one file's form when none is cached, with no clock; then the delete. A target that's no longer there skips
    /// the guard and gets the system's own not-found answer, as every delete did before the guard.
    pub(crate) fn delete_backup(&self, handle: u32, file_name: &str) -> Result<(), String> {
        let (dir, stem) = self.with(handle, |file| {
            file.check_backup_name(file_name)?;
            Ok((file.backups_dir()?, file.stem()?.to_owned()))
        })?;
        let path = dir.join(file_name);
        if matches!(fs::symlink_metadata(&path), Err(error) if error.kind() == std::io::ErrorKind::NotFound)
        {
            return fs::remove_file(&path).map_err(text);
        }
        let target = self.backup_form(&path, file_name);
        let known: Vec<(String, backup::Form)> = list_backups(&dir, &stem)?
            .into_iter()
            .filter(|backup| backup.name != file_name)
            .filter_map(|backup| {
                let form = self.cached_form(&dir.join(&backup.name))?;
                Some((backup.name, form))
            })
            .collect();
        let listed = self.0.lock().ok().and_then(|files| {
            files
                .listed_complete
                .get(&(dir.clone(), stem.clone()))
                .cloned()
        });
        let last_named = self.whole_run(&dir, &stem).last_named;
        guard_delete(
            &stem,
            file_name,
            target,
            &known,
            last_named.as_deref(),
            listed.as_deref(),
        )?;
        fs::remove_file(&path).map_err(text)?;
        if let Ok(mut files) = self.0.lock() {
            files.forms.remove(&path);
        }
        Ok(())
    }

    /// This run's memory of a project's whole copies (empty when there is none, or its lock was poisoned).
    fn whole_run(&self, dir: &Path, stem: &str) -> WholeRun {
        self.1
            .lock()
            .ok()
            .and_then(|runs| runs.get(&(dir.to_path_buf(), stem.to_owned())).cloned())
            .unwrap_or_default()
    }

    /// Whether the new backup `name` in `dir` is the day's whole copy, decided once its copy ended, off the project's
    /// lock (docs/SBD_FORMAT.md, "Which backup is written whole"). Reads the forms (cached, else off every lock) only of
    /// this project's backups dated that day at or before the new one: the complete copy, by the new name's own stamp as
    /// now, can only stop today's copy being whole when it is one of those. An unknown form reads as not marked.
    fn decide_whole(
        &self,
        dir: &Path,
        basis: &backup::WholeBasis,
        name: &str,
    ) -> Option<backup::Whole> {
        let stem = basis.stem.as_str();
        let (stamp, _) = backup_key(stem, name)?;
        let day = &stamp[..10];
        // Claimed under the run's own lock: a decision for a day whose attempt is still in progress is not whole.
        {
            let mut runs = self.1.lock().ok()?;
            let run = runs
                .entry((dir.to_path_buf(), stem.to_owned()))
                .or_default();
            if run.failed_day.as_deref() == Some(day) || !run.attempting.insert(day.to_owned()) {
                return None;
            }
        }
        let whole = self.decide_claimed(dir, basis, name, stamp);
        if whole.is_none() {
            self.end_attempt(dir, stem, name);
        }
        whole
    }

    /// `decide_whole` once its day is claimed: whether a complete copy already stands for that day.
    fn decide_claimed(
        &self,
        dir: &Path,
        basis: &backup::WholeBasis,
        name: &str,
        stamp: &str,
    ) -> Option<backup::Whole> {
        let stem = basis.stem.as_str();
        let forms: Vec<(String, backup::Form)> = list_backups(dir, stem)
            .ok()?
            .into_iter()
            .filter(|backup| backup.name != name && !dated_after(stem, &backup.name, stamp))
            .filter(|backup| {
                backup_key(stem, &backup.name).is_some_and(|(at, _)| at[..10] == stamp[..10])
            })
            .map(|backup| {
                let form = self.backup_form(&dir.join(&backup.name), &backup.name);
                (backup.name, form)
            })
            .collect();
        let complete = complete_copy(
            stem,
            forms.iter().map(|(name, form)| (name.as_str(), *form)),
            Some(stamp),
        );
        needs_whole(stem, complete, name, false).then(|| backup::Whole {
            name: name.to_owned(),
            schema_version: basis.schema_version.clone(),
            tables: basis.tables.clone(),
        })
    }

    /// Lets go of the claim the whole attempt for `name` made on its day (`WholeRun::attempting`).
    fn end_attempt(&self, dir: &Path, stem: &str, name: &str) {
        if let Ok(mut runs) = self.1.lock() {
            if let Some(run) = runs.get_mut(&(dir.to_path_buf(), stem.to_owned())) {
                end_claim(run, stem, name);
            }
        }
    }

    /// Records a whole copy's failed check (that day, and the line in Settings) as soon as the check finds damage, before
    /// whatever the backup does next.
    fn remember_failed(&self, dir: &Path, stem: &str, name: &str) {
        let Ok(mut runs) = self.1.lock() else {
            return;
        };
        runs.entry((dir.to_path_buf(), stem.to_owned()))
            .or_default()
            .failed_day = backup_key(stem, name).map(|(stamp, _)| stamp[..10].to_owned());
    }

    /// Records what a whole attempt came to in this run's memory, and lets go of its claim on the day, on every path:
    /// a marked copy named (the delete guard's `last_named`), a failed check (that day, and the line in Settings), or a
    /// check that couldn't read (no failure, and the line goes). `saved` is None when the backup failed: a failed check
    /// before that was already remembered (`remember_failed`).
    fn remember_whole(&self, dir: &Path, stem: &str, name: &str, saved: Option<&backup::Saved>) {
        let Ok(mut runs) = self.1.lock() else {
            return;
        };
        let run = runs
            .entry((dir.to_path_buf(), stem.to_owned()))
            .or_default();
        end_claim(run, stem, name);
        match saved {
            None | Some(backup::Saved::Plain(_)) => {}
            Some(backup::Saved::Marked(_)) => {
                run.last_named = Some(name.to_owned());
                run.failed_day = None;
            }
            Some(backup::Saved::WholeFailed(..)) => {
                run.failed_day = backup_key(stem, name).map(|(stamp, _)| stamp[..10].to_owned());
            }
            Some(backup::Saved::WholeUnread(..)) => run.failed_day = None,
        }
    }

    /// The project's complete copy until the marked copy `name` was named, found from the files, off every lock: every
    /// other backup of this project in `dir` with its form (cached, else read), `complete_copy` with the new name's own
    /// stamp as now, and only an answer that is one for deciding. None when there was none, or when a backup ordered
    /// after it (and not dated after now) reads as unknown: that one could be the complete copy.
    fn complete_before(&self, dir: &Path, stem: &str, name: &str) -> Option<String> {
        let (stamp, _) = backup_key(stem, name)?;
        let forms: Vec<(String, backup::Form)> = list_backups(dir, stem)
            .ok()?
            .into_iter()
            .filter(|backup| backup.name != name)
            .map(|backup| {
                let form = self.backup_form(&dir.join(&backup.name), &backup.name);
                (backup.name, form)
            })
            .collect();
        let (found, true) = complete_copy(
            stem,
            forms.iter().map(|(name, form)| (name.as_str(), *form)),
            Some(stamp),
        )?
        else {
            return None;
        };
        let unknown_after = forms.iter().any(|(other, form)| {
            *form == backup::Form::Unknown
                && !dated_after(stem, other, stamp)
                && backup_order(stem, other, found).is_gt()
        });
        (!unknown_after).then(|| found.to_owned())
    }

    /// Records, as the marked copy `name` is named, the backup to convert: the complete copy before it
    /// (`complete_before`), with no tries yet; with none, any older one remembered is dropped.
    fn remember_to_convert(&self, dir: &Path, stem: &str, name: &str) {
        let previous = self.complete_before(dir, stem, name);
        if let Ok(mut runs) = self.1.lock() {
            runs.entry((dir.to_path_buf(), stem.to_owned()))
                .or_default()
                .to_convert = previous.map(|previous| (previous, 0));
        }
    }

    /// The conversion of the earlier whole copy into the store's form, at a prune (`sbd_convert_backup`): under the
    /// project's lock only the backups folder, the stem and `store_ok` are read; let go of, nothing more unless the store
    /// may be used and this run remembers a backup to convert for this project (`WholeRun::to_convert`), with a marked
    /// copy it named since (`last_named`). Then `store::convert` of that one file, whatever the page asks: the command
    /// names none. Its ending is recorded (a try, dropped, or failed after the rename), and the cached form of that path
    /// is dropped. Returns whether a backup was converted.
    pub(crate) fn convert_backup(&self, handle: u32, waits: store::Waits) -> Result<bool, String> {
        let (dir, stem, on, stopping) = self.with(handle, |file| {
            Ok((
                file.backups_dir()?,
                file.stem()?.to_owned(),
                file.store_ok,
                Arc::clone(&file.stopping),
            ))
        })?;
        if !on {
            return Ok(false);
        }
        // Read and marked as under way in one hold of the run's memory, so two calls at once never both convert.
        let (source, newer) = {
            let Ok(mut runs) = self.1.lock() else {
                return Ok(false);
            };
            let Some(run) = runs.get_mut(&(dir.clone(), stem.clone())) else {
                return Ok(false);
            };
            if run.converting {
                return Ok(false);
            }
            let (Some((source, tries)), Some(newer)) =
                (run.to_convert.clone(), run.last_named.clone())
            else {
                return Ok(false);
            };
            if tries >= CONVERT_TRIES || run.convert_failed.contains(&source) {
                run.to_convert = None;
                return Ok(false);
            }
            run.converting = true;
            (source, newer)
        };
        // Lets go of `converting` however the call ends, a panic included.
        let _under_way = UnderWay {
            files: self,
            key: (dir.clone(), stem.clone()),
        };
        let path = dir.join(&source);
        let stop = || stopping.load(Ordering::SeqCst);
        let converted = store::convert(&path, &dir.join(&newer), &stem, waits, &stop, &mut |sha| {
            self.with(handle, |file| file.stored_bytes(sha))
        });
        self.end_conversion(&dir, &stem, &source, Some(&converted));
        if let Ok(mut files) = self.0.lock() {
            files.forms.remove(&path);
        }
        Ok(converted == store::Converted::Done)
    }

    /// Records how the conversion of `source` ended, while it is still the backup to convert (a marked copy named
    /// meanwhile may have set another): a try counted, and the source left after the last; or dropped. None drops it.
    fn end_conversion(
        &self,
        dir: &Path,
        stem: &str,
        source: &str,
        converted: Option<&store::Converted>,
    ) {
        let Ok(mut runs) = self.1.lock() else {
            return;
        };
        let Some(run) = runs.get_mut(&(dir.to_path_buf(), stem.to_owned())) else {
            return;
        };
        if let Some(store::Converted::CheckFailed(_)) = converted {
            run.convert_failed.insert(source.to_owned());
        }
        let Some((remembered, tries)) = run.to_convert.as_mut() else {
            return;
        };
        if remembered != source {
            return;
        }
        match converted {
            Some(ending) if ending.is_try() && *tries + 1 < CONVERT_TRIES => *tries += 1,
            _ => run.to_convert = None,
        }
    }
}

/// `links_inside`'s half on the disk, once the records have said the path is linked: from the project's `folder` down
/// to `path`, each step looked at without following a link, and a symbolic link or junction anywhere on the way (the
/// file's own name included) refused. A part that isn't there ends the walk; the file is then missing, which the
/// missing flag says. A `path` not under `folder` is refused. Also what open.rs's `beside_shown` asks for many files
/// after one read of their records.
pub(crate) fn no_link_below(folder: &Path, path: &Path) -> Result<bool, String> {
    let Ok(rest) = path.strip_prefix(folder) else {
        return Ok(false);
    };
    let mut at = folder.to_path_buf();
    for part in rest.components() {
        at.push(part);
        match fs::symlink_metadata(&at) {
            Ok(meta) if meta.file_type().is_symlink() => return Ok(false),
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => break,
            // Can't be looked at (access denied, say): what's below it wasn't checked, so no.
            Err(_) => return Ok(false),
        }
    }
    Ok(true)
}

/// Runs a command's body on a blocking thread of its own, with the open files: never on one of the async runtime's few
/// workers, where a call waiting on a stalled file's lock (or on a project path's share) would park the worker, and
/// enough of them would stop every other project's calls. The body's own result comes back inside; the outer error is
/// only a body that panicked.
pub(crate) async fn on_files<R: tauri::Runtime, T: Send + 'static>(
    app: tauri::AppHandle<R>,
    run: impl FnOnce(&OpenFiles) -> T + Send + 'static,
) -> Result<T, tauri::Error> {
    use tauri::Manager;
    tauri::async_runtime::spawn_blocking(move || run(&app.state::<OpenFiles>())).await
}

/// Whether two paths name one file (`file_key`), for the page: which project is open and which is still closing are
/// compared by this, never by the paths' text. Two spellings the system can't resolve (a UNC share and the drive letter
/// mapped to it, when the share doesn't answer) are "not the same". A path open or closing here is never asked about
/// (`OpenFiles::same_file`); another is, off the async runtime.
#[tauri::command]
pub async fn same_file<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    path: String,
    other: String,
) -> Result<bool, String> {
    on_files(app, move |files| {
        files.same_file(Path::new(&path), Path::new(&other))
    })
    .await
    .map_err(text)?
}

// The commands are async so a slow disk or a large backup never blocks the window's main thread, and each body runs
// through `on_files`, so a stalled file never blocks the runtime either.

#[tauri::command]
pub async fn sbd_create<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    machine: State<'_, Machine>,
    path: String,
) -> Result<u32, String> {
    let machine = machine.inner().clone();
    on_files(app, move |files| {
        files.create_admitted(Path::new(&path), &machine)
    })
    .await
    .map_err(text)?
}

/// What `sbd_create_staged` answers: the handle, and the staged file's path, which the page only shows as the file's.
#[derive(Serialize)]
pub struct StagedFile {
    handle: u32,
    path: String,
}

/// A new project that is whole or not there: written under a staged name beside `path`, then `sbd_finish_staged` or
/// `sbd_abandon_staged` (`OpenFiles::create_staged`).
#[tauri::command]
pub async fn sbd_create_staged<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    path: String,
) -> Result<StagedFile, String> {
    // Taken once, before the file is made: a path the app's own Save dialog chose for a project (export.rs).
    let chosen = crate::export::take_chosen_project(&app, Path::new(&path));
    on_files(app, move |files| {
        let (handle, staged) = files.create_staged(Path::new(&path))?;
        if chosen {
            files.mark_staged_chosen(handle);
        }
        Ok(StagedFile {
            handle,
            path: staged.to_string_lossy().into_owned(),
        })
    })
    .await
    .map_err(text)?
}

/// What `sbd_finish_staged` answers: the project is whole under its name; `stagedLeft` when its staged name couldn't be
/// removed after the hard link that named it (`remove_staged_name`, never on Windows).
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FinishedStaged {
    staged_left: bool,
}

#[tauri::command]
pub async fn sbd_finish_staged<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    handle: u32,
) -> Result<FinishedStaged, String> {
    use tauri::Manager;
    let beside = app.clone();
    let finished = on_files(app, move |files| {
        files
            .finish_staged(handle)
            .map(|staged_left| FinishedStaged { staged_left })
    })
    .await
    .map_err(text)?;
    // The copy is under its name: the beside files copied for it are its own now, kept here in the same command, so no
    // reload or quit can take them away (beside.rs, `drop_all`).
    if finished.is_ok() {
        beside
            .state::<crate::beside::BesideMade>()
            .keep_staged(handle);
    }
    finished
}

#[tauri::command]
pub async fn sbd_abandon_staged<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    handle: u32,
) -> Result<(), String> {
    on_files(app, move |files| files.abandon_staged(handle))
        .await
        .map_err(text)?
}

#[tauri::command]
pub async fn sbd_open<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    machine: State<'_, Machine>,
    path: String,
) -> Result<u32, String> {
    let machine = machine.inner().clone();
    on_files(app, move |files| {
        let file = SbdFile::open(Path::new(&path))?;
        files.admit(file, &machine)
    })
    .await
    .map_err(text)?
}

/// Another computer that has this project open now, asked before opening it (null when none does).
#[tauri::command]
pub async fn sbd_lock_holder<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    machine: State<'_, Machine>,
    path: String,
) -> Result<Option<Holder>, String> {
    let machine = machine.inner().clone();
    // Beside the file's resolved path, where an open of it writes its lock (`take_lock`).
    on_files(app, move |_| {
        lock::holder(&lock_place(Path::new(&path)), &machine, lock::now_ms())
    })
    .await
    .map_err(text)
}

/// Decides where this project's scheduled backups go and returns the folder. A project in a synced folder keeps them
/// in the app's data folder on this computer, unless the person's setting keeps them next to the project
/// (docs/PLAN.md, F). Only the yes or no comes from the page; the folder is worked out here.
#[tauri::command]
pub async fn sbd_place_backups<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    handle: u32,
    next_to_project: bool,
) -> Result<String, String> {
    use tauri::Manager;
    let home = app.path().home_dir().map_err(|error| error.to_string())?;
    let local_root = local_backups_root(&app)?;
    on_files(app, move |files| {
        files.with(handle, |file| {
            let synced = crate::synced::service(&file.path, &home).is_some();
            let root = (synced && !next_to_project).then_some(local_root.as_path());
            // A synced project's backups kept next to it are inside the synced folder: they stay complete (D.7 part 4).
            file.set_store(!(synced && next_to_project));
            let dir = file.place_backups(root)?;
            dir.to_str()
                .map(str::to_owned)
                .ok_or_else(|| "The backups folder's path isn't valid text.".into())
        })
    })
    .await
    .map_err(text)?
}

/// Where a synced project's backups go instead of next to it: a folder of the app's own on this computer, under which
/// each project has its own (`<Project> <key>`, place_backups).
pub(crate) fn local_backups_root<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
) -> Result<PathBuf, String> {
    use tauri::Manager;
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?
        .join("Backups"))
}

/// The folder this project's backups go to.
#[tauri::command]
pub async fn sbd_backups_folder<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    handle: u32,
) -> Result<String, String> {
    on_files(app, move |files| {
        files.with(handle, |file| {
            file.backups_dir()?
                .to_str()
                .map(str::to_owned)
                .ok_or_else(|| "The backups folder's path isn't valid text.".into())
        })
    })
    .await
    .map_err(text)?
}

/// Show backups: opens the open project's own backups folder in Finder or Explorer, making it first if no backup has
/// been made yet. Through open.rs, as everything opened outside the app is (B5, 6.15).
#[tauri::command]
pub async fn sbd_show_backups<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    handle: u32,
) -> Result<(), String> {
    let showing = app.clone();
    on_files(app, move |files| {
        crate::open::show_backups(&showing, files, handle)
    })
    .await
    .map_err(text)?
}

#[tauri::command]
pub async fn sbd_lock_refresh<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    handle: u32,
) -> Result<(), String> {
    on_files(app, move |files| {
        files.with(handle, |file| file.refresh_lock())
    })
    .await
    .map_err(text)?
}

#[tauri::command]
pub async fn sbd_copy<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    source: String,
    dest: String,
) -> Result<Option<store::Rebuilt>, String> {
    on_files(app, move |files| {
        files.copy(Path::new(&source), Path::new(&dest))
    })
    .await
    .map_err(text)?
}

/// Open version (1.23): an unfinished copy of an open project, restored and then named with sbd_keep_copy.
#[tauri::command]
pub async fn sbd_save_copy<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    handle: u32,
    dest: String,
) -> Result<(), String> {
    on_files(app, move |files| files.save_copy(handle, Path::new(&dest)))
        .await
        .map_err(text)?
}

/// The version a sync replaced, kept in the backups folder before the page closes its handle (`keep_replaced`).
#[tauri::command]
pub async fn sbd_keep_replaced<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    handle: u32,
    file_name: String,
) -> Result<(), String> {
    on_files(app, move |files| {
        files.with(handle, |file| file.keep_replaced(&file_name).map(|_| ()))
    })
    .await
    .map_err(text)?
}

#[tauri::command]
pub async fn sbd_keep_copy<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    draft: String,
    dest: String,
) -> Result<(), String> {
    on_files(app, move |files| {
        files.keep_copy(Path::new(&draft), Path::new(&dest))
    })
    .await
    .map_err(text)?
}

#[tauri::command]
pub async fn sbd_drop_copy<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    draft: String,
) -> Result<(), String> {
    on_files(app, move |files| files.drop_copy(Path::new(&draft)))
        .await
        .map_err(text)?
}

#[tauri::command]
pub async fn sbd_close<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    handle: u32,
) -> Result<(), String> {
    on_files(app, move |files| files.close(handle))
        .await
        .map_err(text)?
}

#[tauri::command]
pub async fn sbd_tx<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    handle: u32,
    statements: Vec<Statement>,
) -> Result<Vec<usize>, String> {
    on_files(app, move |files| {
        files.with(handle, |file| file.tx(&statements))
    })
    .await
    .map_err(text)?
}

/// One transaction whose parameters can include bytes (images, thumbnails), sent raw rather than as JSON.
/// The body is a 4-byte big-endian length, then that many bytes of JSON header, then every blob back to back:
/// `{ "handle": 3, "statements": [{ "sql": "…", "params": [1, "a", { "$blob": [0, 51234] }] }] }`, where
/// `[offset, length]` locate a blob after the header.
#[tauri::command]
pub async fn sbd_tx_raw<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    request: tauri::ipc::Request<'_>,
) -> Result<Vec<usize>, String> {
    let tauri::ipc::InvokeBody::Raw(body) = request.body() else {
        return Err("Expected the transaction as raw bytes.".into());
    };
    let (handle, statements) = parse_raw_tx(body)?;
    on_files(app, move |files| {
        files.with(handle, |file| file.tx_values(&statements))
    })
    .await
    .map_err(text)?
}

/// Import project data's rows (src/core/storage/projectJson.ts, 6.27b): the same body as `sbd_tx_raw`, written
/// without the door, since a project an older build stored holds pictures as that build kept them, and their SHA-256
/// is their name. The page sends only that import's rows this way (tauriDriver.ts, `imported`); every other write goes
/// through `sbd_tx` or `sbd_tx_raw` and keeps the door.
#[tauri::command]
pub async fn sbd_import_tx_raw<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    request: tauri::ipc::Request<'_>,
) -> Result<Vec<usize>, String> {
    let tauri::ipc::InvokeBody::Raw(body) = request.body() else {
        return Err("Expected the transaction as raw bytes.".into());
    };
    let (handle, statements) = parse_raw_tx(body)?;
    on_files(app, move |files| {
        files.with(handle, |file| file.import_tx_values(&statements))
    })
    .await
    .map_err(text)?
}

#[derive(Deserialize)]
struct RawTx {
    handle: u32,
    statements: Vec<Statement>,
}

/// Unpacks `sbd_tx_raw`'s body (above) into bound statements.
fn parse_raw_tx(body: &[u8]) -> Result<(u32, Vec<Bound>), String> {
    let bad = || "The transaction's bytes are malformed.".to_string();
    let length = u32::from_be_bytes(
        body.get(..4)
            .ok_or_else(bad)?
            .try_into()
            .map_err(|_| bad())?,
    ) as usize;
    let header = body.get(4..4 + length).ok_or_else(bad)?;
    let blobs = &body[4 + length..];
    let raw: RawTx = serde_json::from_slice(header).map_err(text)?;
    let statements = raw
        .statements
        .into_iter()
        .map(|statement| {
            let params = statement
                .params
                .iter()
                .map(
                    |param| match param.get("$blob").and_then(|b| b.as_array()) {
                        Some(range) => {
                            let at = |i: usize| {
                                range.get(i).and_then(|v| v.as_u64()).map(|n| n as usize)
                            };
                            let (offset, size) = (at(0).ok_or_else(bad)?, at(1).ok_or_else(bad)?);
                            let bytes = blobs.get(offset..offset + size).ok_or_else(bad)?;
                            Ok(Value::Blob(bytes.to_vec()))
                        }
                        None => to_sql(std::slice::from_ref(param)).map(|mut v| v.remove(0)),
                    },
                )
                .collect::<Result<Vec<_>, String>>()?;
            Ok((statement.sql, params))
        })
        .collect::<Result<Vec<_>, String>>()?;
    Ok((raw.handle, statements))
}

/// An image or thumbnail's bytes, raw (an ArrayBuffer on the page). Empty when there's no such row, which the page
/// reads as "not in this project".
#[tauri::command]
pub async fn sbd_read_blob<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    handle: u32,
    sql: String,
    params: Vec<Json>,
) -> Result<tauri::ipc::Response, String> {
    let bytes = on_files(app, move |files| {
        files.with(handle, |file| file.read_blob(&sql, &params))
    })
    .await
    .map_err(text)??;
    Ok(tauri::ipc::Response::new(bytes.unwrap_or_default()))
}

#[tauri::command]
pub async fn sbd_query<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    handle: u32,
    sql: String,
    params: Vec<Json>,
) -> Result<Vec<Row>, String> {
    on_files(app, move |files| {
        files.with(handle, |file| file.query(&sql, &params))
    })
    .await
    .map_err(text)?
}

/// A whole attempt's claim on its day (`WholeRun::attempting`), ended when dropped while still armed: a panic between
/// `decide_whole` and `remember_whole` (inside `save_as`, say) would otherwise leave the day claimed for the rest of the
/// run, so no whole copy that day. Its `Drop` never panics: a poisoned lock just ends nothing.
struct WholeClaim<'a> {
    files: &'a OpenFiles,
    dir: PathBuf,
    stem: String,
    name: String,
    /// Cleared once `remember_whole` has ended the claim.
    armed: bool,
}

impl Drop for WholeClaim<'_> {
    fn drop(&mut self) {
        if self.armed {
            self.files.end_attempt(&self.dir, &self.stem, &self.name);
        }
    }
}

/// Makes a backup of an open project. A clone is done at once. A full copy takes this file's lock (never the other open
/// files') for one step at a time and lets go between steps, so an edit waits for a step, never the whole copy (over a
/// second at 1000 frames), and another project's edits never wait for it at all. Returns whether it cloned.
fn back_up(
    files: &OpenFiles,
    handle: u32,
    kind: BackupKind,
    file_name: &str,
    clone: bool,
) -> Result<bool, String> {
    if files
        .with(handle, |file| file.start_backup(kind, file_name, clone))?
        .is_some()
    {
        return Ok(true);
    }
    let written = files
        .with(handle, |file| Ok(file.copying_path()))?
        .and_then(|path| fs::OpenOptions::new().write(true).open(path).ok());
    loop {
        // Closing the project mid-copy drops the copy, and this then stops with "That project isn't open."
        if let Some(partial) = files.with(handle, |file| file.step_backup())? {
            // Closed first: Windows won't rename a file that's open.
            drop(written);
            // Whether it is the day's whole copy, decided now the copy has ended, off the project's lock: only a copy
            // that may be one (`start_backup`) reads anything.
            let decided = partial.basis().cloned().zip(
                partial
                    .folder()
                    .map(Path::to_path_buf)
                    .zip(partial.name().map(str::to_owned)),
            );
            let whole = decided
                .as_ref()
                .and_then(|(basis, (dir, name))| files.decide_whole(dir, basis, name));
            let attempted = whole.is_some();
            // Ends the day's claim if anything below panics before `remember_whole` ends it, so a panic can't leave the
            // day claimed for the rest of the run.
            let mut claim = whole
                .as_ref()
                .and(decided.as_ref())
                .map(|(basis, (dir, name))| WholeClaim {
                    files,
                    dir: dir.clone(),
                    stem: basis.stem.clone(),
                    name: name.clone(),
                    armed: true,
                });
            // A failed check is remembered as the check ends, whatever the store step after it then does.
            let mut failed = || {
                if let Some((basis, (dir, name))) = &decided {
                    files.remember_failed(dir, &basis.stem, name);
                }
            };
            // The store's check after naming reads a gone file's bytes from the project, under its lock for that read.
            let saved = partial.save_as(whole, &mut failed, &mut |sha| {
                files.with(handle, |file| file.stored_bytes(sha))
            });
            // Every whole attempt is remembered, a failed backup included, so its claim on the day always ends.
            if let (true, Some((basis, (dir, name)))) = (attempted, &decided) {
                files.remember_whole(dir, &basis.stem, name, saved.as_ref().ok());
            }
            // Ended above: the guard lets go of nothing more, so a later claim on the same day is never ended by it.
            if let Some(claim) = claim.as_mut() {
                claim.armed = false;
            }
            // The complete copy until now becomes the one to convert at a prune, found from the files off every lock, as
            // the new marked copy is named.
            if let (true, Some((basis, (dir, name))), Ok(backup::Saved::Marked(_))) =
                (attempted, &decided, &saved)
            {
                files.remember_to_convert(dir, &basis.stem, name);
            }
            saved?;
            return Ok(false);
        }
        if let Some(written) = &written {
            backup::flush(written);
        }
        std::thread::sleep(backup::STEP_PAUSE);
    }
}

#[tauri::command]
pub async fn sbd_backup<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    handle: u32,
    kind: BackupKind,
    file_name: String,
) -> Result<(), String> {
    // On a thread of its own, since a full copy sleeps between steps.
    on_files(app, move |files| {
        back_up(files, handle, kind, &file_name, true).map(|_| ())
    })
    .await
    .map_err(text)?
}

/// Compacts an open project (SbdFile::compact), on a thread of its own: a large file takes a few seconds, and its edits
/// wait for it behind its file's lock.
#[tauri::command]
pub async fn sbd_compact<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    handle: u32,
) -> Result<(), String> {
    on_files(app, move |files| files.with(handle, |file| file.compact()))
        .await
        .map_err(text)?
}

/// This project's backups with their forms and its complete copy (OpenFiles::list_backups). `now`: the page's local time
/// as a stamp (`YYYY-MM-DD HH-mm`), optional. Given, it leaves names dated after it out of the complete copy, has every
/// backup's form read (absent, forms come from the cache alone) and records the listed complete copy for the delete guard.
#[tauri::command]
pub async fn sbd_backups<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    handle: u32,
    now: Option<String>,
) -> Result<Vec<BackupFile>, String> {
    on_files(app, move |files| files.list_backups(handle, now.as_deref()))
        .await
        .map_err(text)?
}

/// The store's use by this project's backups (D.7 part 4), for the cap (backups.ts, backupsOverCap): each stored file
/// they name, once, with its size. Read with the file let go of, so edits never wait for it.
#[tauri::command]
pub async fn sbd_backup_store<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    handle: u32,
) -> Result<store::StoreUse, String> {
    on_files(app, move |files| {
        let (dir, names) = files.with(handle, |file| {
            let names = file
                .backups()?
                .into_iter()
                .map(|backup| backup.name)
                .collect::<Vec<_>>();
            Ok((file.backups_dir()?, names))
        })?;
        Ok(store::store_use(&dir, &names))
    })
    .await
    .map_err(text)?
}

/// The sweep after pruning (D.7 part 4): stored files no backup in the folder names go. Run with the file let go of;
/// what a sweep kept because a backup couldn't be read is remembered for Settings → Backups.
#[tauri::command]
pub async fn sbd_sweep_backup_store<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    handle: u32,
) -> Result<(), String> {
    on_files(app, move |files| {
        let (dir, on) = files.with(handle, |file| Ok((file.backups_dir()?, file.store_ok)))?;
        // Never in a backups folder inside a synced folder.
        if !on {
            return Ok(());
        }
        let kept = match store::sweep(&dir)? {
            store::Swept::Unread(kept) => Some(kept),
            store::Swept::Done { .. } | store::Swept::NoStore => None,
            // Held: the last word stands until the next sweep.
            store::Swept::Held => return Ok(()),
        };
        files.with(handle, |file| {
            file.store_kept = kept;
            Ok(())
        })
    })
    .await
    .map_err(text)?
}

/// What Settings → Backups says of the store: whether this project's backups folder has one, and what the last sweep
/// kept because a backup in the folder couldn't be read.
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StoreStatus {
    pub in_use: bool,
    /// Something that isn't a file has the lock's name: the store is off for that folder.
    pub blocked: bool,
    pub kept: Option<store::Kept>,
    /// The day (`YYYY-MM-DD`, the backup name's own) this run's last whole attempt for the project failed its check
    /// (docs/SBD_FORMAT.md, "Backups: the one complete copy"), None when it didn't: Settings → Backups says so on that
    /// day only, naming the complete copy that still stands, if any, from its own list.
    pub whole_failed_day: Option<String>,
}

impl OpenFiles {
    /// Settings → Backups' word on the store and on this run's last whole attempt.
    pub(crate) fn store_status(&self, handle: u32) -> Result<StoreStatus, String> {
        let (status, dir, stem) = self.with(handle, |file| {
            let backups = file.backups_dir()?;
            Ok((
                StoreStatus {
                    in_use: store::in_use(&backups),
                    blocked: store::lock_blocked(&backups),
                    kept: file.store_kept.clone().filter(|kept| kept.count > 0),
                    whole_failed_day: None,
                },
                backups,
                file.stem()?.to_owned(),
            ))
        })?;
        Ok(StoreStatus {
            whole_failed_day: self.whole_run(&dir, &stem).failed_day,
            ..status
        })
    }
}

#[tauri::command]
pub async fn sbd_backup_store_status<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    handle: u32,
) -> Result<StoreStatus, String> {
    on_files(app, move |files| files.store_status(handle))
        .await
        .map_err(text)?
}

/// The conversion of the earlier whole copy into the store's form, at a prune after its deletes and before the sweep
/// (OpenFiles::convert_backup): only the one backup this run remembers, every gate in Rust; the page names nothing.
/// Whether a backup was converted.
#[tauri::command]
pub async fn sbd_convert_backup<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    handle: u32,
) -> Result<bool, String> {
    on_files(app, move |files| {
        files.convert_backup(handle, store::Waits::APP)
    })
    .await
    .map_err(text)?
}

#[tauri::command]
pub async fn sbd_delete_backup<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    handle: u32,
    file_name: String,
) -> Result<(), String> {
    on_files(app, move |files| files.delete_backup(handle, &file_name))
        .await
        .map_err(text)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Write};
    use std::process::{Command, Stdio};
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(tag: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("sbd-{tag}-{}-{nanos}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn statement(sql: &str, params: Vec<Json>) -> Statement {
        Statement {
            sql: sql.into(),
            params,
        }
    }

    fn names(file: &SbdFile) -> Vec<String> {
        file.backups()
            .unwrap()
            .into_iter()
            .map(|backup| backup.name)
            .collect()
    }

    fn new_file(dir: &Path, name: &str) -> SbdFile {
        let mut file = SbdFile::create(&dir.join(name)).unwrap();
        file.tx(&[statement(
            "CREATE TABLE shots (id TEXT PRIMARY KEY, lens INTEGER)",
            vec![],
        )])
        .unwrap();
        file
    }

    #[test]
    fn bundled_sqlite_is_at_least_3_54_0() {
        // RUSTSEC-2026-0459: before 3.54.0 a sibling -wal with another page size can hand back uninitialised memory.
        assert!(
            rusqlite::version_number() >= 3_054_000,
            "bundled SQLite is {}",
            rusqlite::version()
        );
    }

    #[test]
    fn create_refuses_an_existing_file_and_open_a_missing_one() {
        let dir = temp_dir("create");
        let path = dir.join("Bey County.sbd");
        drop(SbdFile::create(&path).unwrap());
        assert!(SbdFile::create(&path).is_err());
        assert!(SbdFile::open(&dir.join("Missing.sbd")).is_err());
        assert!(SbdFile::create(&dir.join("notes.txt")).is_err());
    }

    #[test]
    fn takes_rows_before_the_rows_they_name_when_told_to_check_at_commit() {
        // An imported project's rows (2.9, projectJson.ts) go in in one transaction that defers the foreign-key
        // checks to its commit: a child row may come before its parent.
        let dir = temp_dir("deferred");
        let mut file = new_file(&dir, "Bey County.sbd");
        file.tx(&[
            statement("CREATE TABLE parents (id TEXT PRIMARY KEY)", vec![]),
            statement(
                "CREATE TABLE children (id TEXT PRIMARY KEY, parent TEXT REFERENCES parents (id))",
                vec![],
            ),
        ])
        .unwrap();
        let child_first = |defer: bool| {
            let mut statements = Vec::new();
            if defer {
                statements.push(statement("PRAGMA defer_foreign_keys = ON", vec![]));
            }
            statements.push(statement(
                "INSERT INTO children (id, parent) VALUES (?, ?)",
                vec![
                    serde_json::json!(if defer { "c1" } else { "c0" }),
                    serde_json::json!(if defer { "p1" } else { "p0" }),
                ],
            ));
            statements.push(statement(
                "INSERT INTO parents (id) VALUES (?)",
                vec![serde_json::json!(if defer { "p1" } else { "p0" })],
            ));
            statements
        };
        assert!(
            file.tx(&child_first(false)).is_err(),
            "checked at once without it"
        );
        file.tx(&child_first(true)).unwrap();
        // And a child whose parent never comes is still refused, at the commit.
        assert!(file
            .tx(&[
                statement("PRAGMA defer_foreign_keys = ON", vec![]),
                statement(
                    "INSERT INTO children (id, parent) VALUES ('c2', 'nobody')",
                    vec![]
                ),
            ])
            .is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn stores_and_reads_back_image_bytes_sent_raw() {
        let dir = temp_dir("blobs");
        let mut file = new_file(&dir, "Bey County.sbd");
        file.tx(&[statement(
            "CREATE TABLE media_files (sha256 TEXT PRIMARY KEY, bytes BLOB NOT NULL)",
            vec![],
        )])
        .unwrap();
        // The body the page sends: header length, header, then the bytes.
        let picture: Vec<u8> = (0..=255)
            .cycle()
            .take(70_000)
            .map(|b: u32| b as u8)
            .collect();
        let header = serde_json::json!({
            "handle": 1,
            "statements": [{
                "sql": "INSERT INTO media_files (sha256, bytes) VALUES (?1, ?2)",
                "params": ["abc", { "$blob": [0, picture.len()] }]
            }]
        })
        .to_string();
        let mut body = (header.len() as u32).to_be_bytes().to_vec();
        body.extend_from_slice(header.as_bytes());
        body.extend_from_slice(&picture);

        let (handle, statements) = parse_raw_tx(&body).unwrap();
        assert_eq!(handle, 1);
        file.tx_values(&statements).unwrap();
        let read = file
            .read_blob(
                "SELECT bytes FROM media_files WHERE sha256 = ?1",
                &[Json::from("abc")],
            )
            .unwrap();
        assert_eq!(read, Some(picture));
        assert_eq!(
            file.read_blob(
                "SELECT bytes FROM media_files WHERE sha256 = ?1",
                &[Json::from("none")]
            )
            .unwrap(),
            None
        );
        // A header that points past the bytes is refused, not read out of bounds.
        let mut short = body.clone();
        short.truncate(body.len() - 10);
        assert!(parse_raw_tx(&short).is_err());
    }

    /// The door (6.27b): a stored picture with a block outside the keep-list is refused whole, nothing written, in the
    /// page's words; its clean copy and a PDF go in; an import writes an older build's picture as it came.
    #[test]
    fn refuses_an_unclean_stored_picture_whole_and_lets_an_import_write_it_as_it_came() {
        use crate::picture_door::tests::{fixture, CLEAN, RAW};
        let dir = temp_dir("door");
        let mut file = new_file(&dir, "Bey County.sbd");
        file.tx(&[
            statement(
                "CREATE TABLE media_files (sha256 TEXT PRIMARY KEY, bytes BLOB NOT NULL)",
                vec![],
            ),
            statement(
                "CREATE TABLE thumbnails (sha256 TEXT PRIMARY KEY, bytes BLOB NOT NULL)",
                vec![],
            ),
            statement("CREATE TABLE notes (id TEXT PRIMARY KEY)", vec![]),
        ])
        .unwrap();
        let row = |table: &str, sha: &str, bytes: Vec<u8>| -> Bound {
            (
                format!("INSERT INTO {table} (sha256, bytes) VALUES (?1, ?2)"),
                vec![Value::Text(sha.into()), Value::Blob(bytes)],
            )
        };
        let count = |file: &SbdFile, table: &str| {
            file.query(&format!("SELECT count(*) AS n FROM {table}"), &[])
                .unwrap()[0]["n"]
                .clone()
        };
        for (done, (raw, clean)) in RAW.iter().zip(CLEAN).enumerate() {
            // The raw WebKit JPEG as a picture or as a thumbnail, with another edit in the same transaction: refused.
            for table in ["media_files", "THUMBNAILS"] {
                let refused = file.tx_values(&[
                    ("INSERT INTO notes VALUES ('n1')".into(), vec![]),
                    row(table, raw, fixture(raw)),
                ]);
                assert_eq!(refused, Err(PICTURE_NOT_CLEAN.to_string()));
            }
            // Nothing landed: only the clean copies written before it.
            assert_eq!(count(&file, "notes"), Json::from(0));
            assert_eq!(count(&file, "thumbnails"), Json::from(0));
            assert_eq!(count(&file, "media_files"), Json::from(done));
            // Its clean copy goes in.
            file.tx_values(&[row("media_files", clean, fixture(clean))])
                .unwrap();
        }
        assert_eq!(count(&file, "media_files"), Json::from(2));
        // Bytes that aren't a picture (a PDF) are kept as they are; a picture in another table isn't the door's.
        file.tx_values(&[row("media_files", "pdf", b"%PDF-1.7\n".to_vec())])
            .unwrap();
        file.tx_values(&[(
            "INSERT INTO notes VALUES (?1)".into(),
            vec![Value::Blob(fixture(RAW[0]))],
        )])
        .unwrap();
        // An import writes the raw picture as it came, byte for byte.
        file.import_tx_values(&[row("thumbnails", "old", fixture(RAW[0]))])
            .unwrap();
        assert_eq!(
            file.read_blob(
                "SELECT bytes FROM thumbnails WHERE sha256 = ?1",
                &[Json::from("old")]
            )
            .unwrap(),
            Some(fixture(RAW[0]))
        );
        // Into media_files, the import's door checks each picture against its name (Kevin, Nov 18, late): named by
        // its own SHA-256 it goes in as it came; named by anything else, or in a shape the door can't read, the whole
        // transaction is refused in the page's words, nothing written.
        let imported = |sha: &str| -> Bound {
            (
                r#"INSERT INTO "media_files" ("sha256", "bytes") VALUES (?, ?)"#.into(),
                vec![Value::Text(sha.into()), Value::Blob(fixture(RAW[0]))],
            )
        };
        let misnamed = Err(IMPORT_PICTURE_MISNAMED.to_string());
        assert_eq!(
            file.import_tx_values(&[
                ("INSERT INTO notes VALUES ('n2')".into(), vec![]),
                imported(&"0".repeat(64)),
            ]),
            misnamed
        );
        assert_eq!(
            file.import_tx_values(&[row("media_files", "old", fixture(RAW[0]))]),
            misnamed
        );
        assert_eq!(
            file.import_tx_values(&[(
                "INSERT INTO media_files SELECT * FROM thumbnails".into(),
                vec![]
            )]),
            misnamed
        );
        assert_eq!(count(&file, "notes"), Json::from(1));
        let name = sha256_hex(&fixture(RAW[0])).unwrap();
        file.import_tx_values(&[imported(&name)]).unwrap();
        assert_eq!(count(&file, "media_files"), Json::from(4));
    }

    /// Kevin, Nov 18 night 4: a LUT is named by the SHA-256 of its `cube` text, so both doors refuse a `luts` row whose
    /// text isn't the one its name says, whole and in a LUT's words, and take one that is (the app's own INSERT).
    #[test]
    fn both_doors_refuse_a_lut_whose_text_isnt_the_one_its_name_says() {
        let dir = temp_dir("luts");
        let mut file = new_file(&dir, "Bey County.sbd");
        file.tx(&[
            statement(
                "CREATE TABLE luts ( id TEXT PRIMARY KEY, sha256 TEXT NOT NULL UNIQUE, name TEXT NOT NULL, \
                 file_name TEXT NOT NULL, byte_size INTEGER NOT NULL, created_at TEXT NOT NULL, \
                 updated_at TEXT NOT NULL, cube TEXT NOT NULL ) STRICT",
                vec![],
            ),
            statement("CREATE TABLE notes (id TEXT PRIMARY KEY)", vec![]),
        ])
        .unwrap();
        let cube = "LUT_3D_SIZE 2\n1 1 1\n0 1 1\n1 0 1\n0 0 1\n1 1 0\n0 1 0\n1 0 0\n0 0 0\n";
        let good = sha256_hex(cube.as_bytes()).unwrap();
        // As src/core/media/lut.ts writes one, its values bound.
        let lut = |id: &str, sha: &str, text: &str| -> Bound {
            (
                "INSERT OR IGNORE INTO luts (id, sha256, name, file_name, byte_size, created_at, \
                 updated_at, cube) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
                    .into(),
                vec![
                    Value::Text(id.into()),
                    Value::Text(sha.into()),
                    Value::Text("Invert".into()),
                    Value::Text("Invert.cube".into()),
                    Value::Integer(i64::try_from(text.len()).unwrap()),
                    Value::Text("t".into()),
                    Value::Text("t".into()),
                    Value::Text(text.into()),
                ],
            )
        };
        let note: Bound = ("INSERT INTO notes VALUES ('n1')".into(), vec![]);
        let count = |file: &SbdFile, table: &str| {
            file.query(&format!("SELECT count(*) AS n FROM {table}"), &[])
                .unwrap()[0]["n"]
                .clone()
        };
        let damaged = cube.replace("0 0 0\n", "0 0 1\n");
        for (door, words) in [(false, LUT_NOT_SAVED), (true, IMPORT_LUT_MISNAMED)] {
            let write = |file: &mut SbdFile, statements: &[Bound]| {
                if door {
                    file.import_tx_values(statements)
                } else {
                    file.tx_values(statements)
                }
            };
            for bad in [
                lut("l1", &good, &damaged),
                lut("l1", "not a hash", cube),
                lut("l1", &good.to_uppercase(), cube),
                (
                    "INSERT INTO luts (sha256, cube) VALUES (?, ?)".into(),
                    vec![
                        Value::Text(good.clone()),
                        Value::Blob(cube.as_bytes().to_vec()),
                    ],
                ),
                (
                    "UPDATE luts SET cube = ?".into(),
                    vec![Value::Text(cube.into())],
                ),
            ] {
                assert_eq!(
                    write(&mut file, &[note.clone(), bad]),
                    Err(words.to_string())
                );
            }
            assert_eq!(count(&file, "notes"), Json::from(0));
            assert_eq!(count(&file, "luts"), Json::from(0));
        }
        // Its own text under its own name goes in, at either door; DELETE FROM is let through.
        file.tx_values(&[lut("l1", &good, cube)]).unwrap();
        file.import_tx_values(&[("DELETE FROM luts".into(), vec![])])
            .unwrap();
        file.import_tx_values(&[lut("l2", &good, cube)]).unwrap();
        assert_eq!(count(&file, "luts"), Json::from(1));
        let _ = fs::remove_dir_all(&dir);
    }

    /// Round 2's review (6.27b): a statement that names `media_files` or `thumbnails` is a DELETE FROM, a table or an
    /// index made, or the plain INSERT the doors read; UPDATE, REPLACE, WITH … INSERT and any other shape is refused by
    /// the ordinary door and by the import's, nothing written. A picture written as an x'…' literal is read too.
    #[test]
    fn both_doors_refuse_any_other_statement_shape_that_names_the_pictures_tables() {
        use crate::picture_door::tests::{fixture, CLEAN, RAW};
        let dir = temp_dir("shapes");
        let mut file = new_file(&dir, "Bey County.sbd");
        file.tx(&[
            statement(
                "CREATE TABLE media_files (sha256 TEXT PRIMARY KEY, bytes BLOB NOT NULL)",
                vec![],
            ),
            statement(
                "CREATE TABLE thumbnails (sha256 TEXT PRIMARY KEY, bytes BLOB NOT NULL)",
                vec![],
            ),
            statement(
                "CREATE UNIQUE INDEX thumbs_by_sha ON thumbnails (sha256)",
                vec![],
            ),
            statement("CREATE TABLE notes (id TEXT PRIMARY KEY)", vec![]),
        ])
        .unwrap();
        let clean = fixture(CLEAN[0]);
        file.tx_values(&[(
            "INSERT INTO media_files (sha256, bytes) VALUES (?1, ?2)".into(),
            vec![Value::Text("a".into()), Value::Blob(clean.clone())],
        )])
        .unwrap();
        let count = |file: &SbdFile, table: &str| {
            file.query(&format!("SELECT count(*) AS n FROM {table}"), &[])
                .unwrap()[0]["n"]
                .clone()
        };
        let shapes = [
            "UPDATE media_files SET bytes = ?1",
            "update THUMBNAILS set bytes = ?1",
            "REPLACE INTO media_files (sha256, bytes) VALUES ('b', ?1)",
            "INSERT OR REPLACE INTO media_files (sha256, bytes) VALUES ('b', ?1)",
            "WITH p(b) AS (SELECT ?1) INSERT INTO media_files (sha256, bytes) SELECT 'b', b FROM p",
            "INSERT INTO media_files (sha256, bytes) SELECT 'b', ?1",
            "INSERT INTO media_files (sha256, bytes) VALUES ('b', ?1) ON CONFLICT DO NOTHING",
            "INSERT INTO media_files (sha256, bytes) VALUES ('b', CAST(?1 AS BLOB))",
            "INSERT INTO notes SELECT sha256 FROM media_files",
            "CREATE TABLE copied AS SELECT * FROM media_files",
            "CREATE TABLE thumbnails_copy AS VALUES (?1)",
            "ALTER TABLE media_files ADD COLUMN note TEXT",
        ];
        for sql in shapes {
            let bound = || -> Vec<Bound> {
                vec![
                    ("INSERT INTO notes VALUES ('n1')".into(), vec![]),
                    (sql.into(), vec![Value::Blob(clean.clone())]),
                ]
            };
            assert_eq!(
                file.tx_values(&bound()),
                Err(PICTURE_NOT_CLEAN.to_string()),
                "{sql}"
            );
            assert_eq!(
                file.import_tx_values(&bound()),
                Err(IMPORT_PICTURE_MISNAMED.to_string()),
                "{sql}"
            );
        }
        assert_eq!(count(&file, "notes"), Json::from(0));
        assert_eq!(count(&file, "media_files"), Json::from(1));
        // A picture as an x'…' literal is read as a parameter is: the raw WebKit JPEG refused, its clean copy in.
        let literal = |bytes: &[u8]| -> String {
            let hex: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
            format!("INSERT INTO thumbnails (sha256, bytes) VALUES ('t', x'{hex}');")
        };
        assert_eq!(
            file.tx_values(&[(literal(&fixture(RAW[0])), vec![])]),
            Err(PICTURE_NOT_CLEAN.to_string())
        );
        file.tx_values(&[(literal(&clean), vec![])]).unwrap();
        // DELETE FROM goes through both doors.
        file.tx_values(&[("DELETE FROM thumbnails WHERE sha256 = 't'".into(), vec![])])
            .unwrap();
        file.import_tx_values(&[("delete from media_files".into(), vec![])])
            .unwrap();
        assert_eq!(count(&file, "media_files"), Json::from(0));
        assert_eq!(count(&file, "thumbnails"), Json::from(0));
        let _ = fs::remove_dir_all(&dir);
    }

    /// Round 4: the one list both readers are tested against (testdata/picture-statements.json; driver.ts's side is
    /// src/core/storage/pictureStatements.test.ts). Every entry's verdict, for each door.
    #[test]
    fn gives_every_listed_statement_its_verdict_for_both_doors() {
        let path: std::path::PathBuf = [
            env!("CARGO_MANIFEST_DIR"),
            "testdata",
            "picture-statements.json",
        ]
        .iter()
        .collect();
        let list: Json = serde_json::from_str(&fs::read_to_string(path).unwrap()).unwrap();
        let entries = list["statements"].as_array().unwrap();
        assert!(entries.len() > 40);
        let word = |verdict: Verdict| match verdict {
            Verdict::Allowed => "allowed",
            Verdict::Refused => "refused",
            Verdict::NotPictures => "none",
        };
        let mut wrong = Vec::new();
        for entry in entries {
            let sql = entry["sql"].as_str().unwrap();
            for (door, key) in [(Door::Ordinary, "ordinary"), (Door::Import, "import")] {
                let got = word(door_verdict(sql, door));
                let want = entry[key].as_str().unwrap();
                if got != want {
                    wrong.push(format!("{key}: {sql:?} gave {got}, the list says {want}"));
                }
            }
        }
        assert!(wrong.is_empty(), "{}", wrong.join("\n"));
    }

    /// Round 4: a string holding two statements, a DELETE FROM and an INSERT of the raw WebKit JPEG after it, writes
    /// nothing to media_files: the door refuses it whole (round 4's list), and rusqlite would too ("Multiple statements
    /// provided"), as the test below the door shows.
    #[test]
    fn a_second_statement_in_one_string_writes_no_picture() {
        use crate::picture_door::tests::{fixture, RAW};
        let dir = temp_dir("two_statements");
        let mut file = new_file(&dir, "Bey County.sbd");
        file.tx(&[
            statement(
                "CREATE TABLE media_files (sha256 TEXT PRIMARY KEY, bytes BLOB NOT NULL)",
                vec![],
            ),
            statement("CREATE TABLE notes (id TEXT PRIMARY KEY)", vec![]),
            statement("INSERT INTO notes VALUES ('n1')", vec![]),
        ])
        .unwrap();
        let two = "DELETE FROM notes; INSERT INTO media_files (sha256, bytes) VALUES ('x', ?1)";
        let result = file.tx_values(&[(two.into(), vec![Value::Blob(fixture(RAW[0]))])]);
        assert_eq!(result, Err(PICTURE_NOT_CLEAN.to_string()));
        // Below the door, rusqlite refuses the text too, writing nothing.
        let below = file.run_tx(&[(two.into(), vec![Value::Blob(fixture(RAW[0]))])]);
        assert!(
            below
                .as_ref()
                .is_err_and(|e| e.contains("Multiple statements")),
            "{below:?}"
        );
        let count = |table: &str| {
            file.query(&format!("SELECT count(*) AS n FROM {table}"), &[])
                .unwrap()[0]["n"]
                .clone()
        };
        assert_eq!(count("media_files"), Json::from(0));
        // Refused whole: the DELETE didn't land either.
        assert_eq!(count("notes"), Json::from(1));
        let _ = fs::remove_dir_all(&dir);
    }

    /// Round 5: SQLite takes a string where a table's name goes, so `UPDATE 'media_files' …` writes the real table; the
    /// door refuses it with the raw WebKit JPEG bound, nothing written.
    #[test]
    fn refuses_a_table_named_by_a_string() {
        use crate::picture_door::tests::{fixture, RAW};
        let dir = temp_dir("string_name");
        let mut file = new_file(&dir, "Bey County.sbd");
        file.tx(&[
            statement(
                "CREATE TABLE media_files (sha256 TEXT PRIMARY KEY, bytes BLOB NOT NULL)",
                vec![],
            ),
            statement(
                "INSERT INTO media_files (sha256, bytes) VALUES ('a', x'00')",
                vec![],
            ),
        ])
        .unwrap();
        let raw = || vec![Value::Blob(fixture(RAW[0]))];
        let sql = "UPDATE 'media_files' SET bytes = ?1";
        assert_eq!(
            file.tx_values(&[(sql.into(), raw())]),
            Err(PICTURE_NOT_CLEAN.to_string())
        );
        assert_eq!(
            file.import_tx_values(&[(sql.into(), raw())]),
            Err(IMPORT_PICTURE_MISNAMED.to_string())
        );
        // SQLite itself takes the string as the table: below the door, the same statement writes it.
        assert!(file.run_tx(&[(sql.into(), raw())]).is_ok());
        let _ = fs::remove_dir_all(&dir);
    }

    /// The SHA-256 a picture is named by, against the standard's own test vectors.
    #[test]
    fn names_pictures_by_their_sha256() {
        assert_eq!(
            sha256_hex(b"abc").as_deref(),
            Some("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
        );
        assert_eq!(
            sha256_hex(b"").as_deref(),
            Some("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855")
        );
    }

    /// B3 (6.14): what a query and a blob read refuse, edge cases included. The test drivers
    /// (src/core/storage/memoryDriver.ts, nodeDriver.ts) mirror exactly this, in the same words.
    #[test]
    fn refuses_bytes_in_a_query_and_a_blob_read_of_anything_else() {
        let dir = temp_dir("refusals");
        let mut file = new_file(&dir, "Bey County.sbd");
        file.tx(&[
            statement("CREATE TABLE media_files (id TEXT, bytes BLOB)", vec![]),
            statement(
                "INSERT INTO media_files VALUES ('full', x'0102'), ('empty', x''), ('null', NULL), \
                 ('text', 'abc'), ('number', 35)",
                vec![],
            ),
        ])
        .unwrap();
        let query = |id: &str| {
            file.query(
                "SELECT id, bytes FROM media_files WHERE id = ?1",
                &[Json::from(id)],
            )
        };
        let read = |id: &str| {
            file.read_blob(
                "SELECT bytes FROM media_files WHERE id = ?1",
                &[Json::from(id)],
            )
        };
        let bytes_in_query: Result<Vec<Row>, String> =
            Err("A query can't return bytes; read them with readBlob.".into());
        let not_bytes: Result<Option<Vec<u8>>, String> =
            Err("That column doesn't hold bytes.".into());
        // A query: bytes in any row are refused, an empty blob too; NULL, and text or a number stored in a blob
        // column, come back as they are (SQLite's type of the value, not the column's); no rows is no refusal.
        assert_eq!(query("full"), bytes_in_query);
        assert_eq!(query("empty"), bytes_in_query);
        assert_eq!(query("null").unwrap()[0]["bytes"], Json::Null);
        assert_eq!(query("text").unwrap()[0]["bytes"], Json::from("abc"));
        assert_eq!(query("number").unwrap()[0]["bytes"], Json::from(35));
        assert_eq!(query("none").unwrap().len(), 0);
        assert_eq!(
            file.query("SELECT id, bytes FROM media_files ORDER BY id", &[]),
            bytes_in_query
        );
        // A blob read: bytes, an empty blob as no bytes (which sbd_read_blob sends as nothing, as for no row), NULL
        // and no row as None; text or a number is refused.
        assert_eq!(read("full"), Ok(Some(vec![1, 2])));
        assert_eq!(read("empty"), Ok(Some(vec![])));
        assert_eq!(read("null"), Ok(None));
        assert_eq!(read("none"), Ok(None));
        assert_eq!(read("text"), not_bytes);
        assert_eq!(read("number"), not_bytes);
        // Only the first column of the first row counts.
        assert_eq!(
            file.read_blob(
                "SELECT bytes, id FROM media_files WHERE id IN ('full', 'text') ORDER BY id",
                &[]
            ),
            Ok(Some(vec![1, 2]))
        );
        assert_eq!(
            file.read_blob("SELECT id, bytes FROM media_files WHERE id = 'full'", &[]),
            not_bytes
        );
        let _ = fs::remove_dir_all(&dir);
    }

    /// 6.14's review: columns are read by position, never by name, so the test drivers mirror this exactly.
    #[test]
    fn reads_and_refuses_by_column_position_not_name() {
        let dir = temp_dir("positions");
        let mut file = new_file(&dir, "Bey County.sbd");
        file.tx(&[
            statement("CREATE TABLE media_files (id TEXT, bytes BLOB)", vec![]),
            statement(
                "INSERT INTO media_files VALUES ('full', x'0102'), ('text', 'abc')",
                vec![],
            ),
        ])
        .unwrap();
        let bytes_in_query: Result<Vec<Row>, String> =
            Err("A query can't return bytes; read them with readBlob.".into());
        let not_bytes: Result<Option<Vec<u8>>, String> =
            Err("That column doesn't hold bytes.".into());
        // A blob behind a later column of the same name is still refused.
        for sql in [
            "SELECT bytes AS v, id AS v FROM media_files WHERE id = 'full'",
            "SELECT id AS v, bytes AS v FROM media_files WHERE id = 'full'",
        ] {
            assert_eq!(file.query(sql, &[]), bytes_in_query);
        }
        // Without bytes, the later of two same-named columns is kept.
        assert_eq!(
            file.query(
                "SELECT id AS v, 7 AS v FROM media_files WHERE id = 'text'",
                &[]
            )
            .unwrap()[0]["v"],
            Json::from(7)
        );
        // A blob read takes the first column, whatever the columns are named.
        for sql in [
            "SELECT bytes, 1 FROM media_files WHERE id = 'full'",
            "SELECT bytes AS b, id AS b FROM media_files WHERE id = 'full'",
        ] {
            assert_eq!(file.read_blob(sql, &[]), Ok(Some(vec![1, 2])));
        }
        assert_eq!(
            file.read_blob(
                "SELECT id AS b, bytes AS b FROM media_files WHERE id = 'full'",
                &[]
            ),
            not_bytes
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn keeps_writing_through_its_own_edits() {
        let dir = temp_dir("own-writes");
        let mut file = new_file(&dir, "Bey County.sbd");
        for lens in [24, 35, 50, 85] {
            file.tx(&[statement(
                "INSERT INTO shots VALUES (?1, ?2)",
                vec![Json::from(format!("4-{lens}")), Json::from(lens)],
            )])
            .unwrap();
        }
        // A failed transaction is ours too: the next one still goes through.
        assert!(file
            .tx(&[statement("INSERT INTO nowhere VALUES (1)", vec![])])
            .is_err());
        file.tx(&[statement("DELETE FROM shots WHERE lens = 24", vec![])])
            .unwrap();
    }

    // Unix only, here and below: Windows won't rename over or delete a file SQLite has open, so its sync services
    // can't do this to an open project either (size and time cover what they can do; see fingerprint).
    #[cfg(unix)]
    #[test]
    fn stops_writing_when_a_sync_puts_another_file_in_its_place() {
        let dir = temp_dir("replaced");
        let mut file = new_file(&dir, "Bey County.sbd");
        // The way sync services deliver a newer version: write it beside the file, then rename it over.
        drop(new_file(&dir, "incoming.sbd"));
        fs::rename(dir.join("incoming.sbd"), dir.join("Bey County.sbd")).unwrap();

        let error = file
            .tx(&[statement("INSERT INTO shots VALUES ('4A', 35)", vec![])])
            .err()
            .unwrap();
        assert_eq!(error, CHANGED_ON_DISK);
        assert_eq!(
            file.backup(BackupKind::Scheduled, "Bey County 2026-11-03 09-00.sbd")
                .err()
                .unwrap(),
            CHANGED_ON_DISK
        );
    }

    /// Shot ids in a closed copy, read-only.
    fn ids_in_copy(path: &Path) -> Vec<String> {
        let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        let mut statement = conn.prepare("SELECT id FROM shots ORDER BY id").unwrap();
        let ids = statement
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<Result<Vec<String>, _>>()
            .unwrap();
        drop(statement);
        ids
    }

    #[test]
    fn keeps_the_version_being_edited_in_the_backups_folder_out_of_pruning() {
        let dir = temp_dir("keep-replaced");
        let mut file = new_file(&dir, "Bey County.sbd");
        file.tx(&[statement("INSERT INTO shots VALUES ('4A', 35)", vec![])])
            .unwrap();
        let backup = "Bey County 2026-12-06 14-00.sbd";
        file.backup(BackupKind::Scheduled, backup).unwrap();
        // A handle that has refused a write because another file took its place (`as_if_swapped`, round 2: a copy is
        // kept only then): every copy as if current refuses, but the version it was editing is kept.
        as_if_swapped(&mut file, &dir);
        assert_eq!(
            file.tx(&[statement("INSERT INTO shots VALUES ('4B', 50)", vec![])])
                .err()
                .unwrap(),
            CHANGED_ON_DISK
        );
        let name = "Bey County (replaced 2026-12-06 14-05).sbd";
        let kept = file.keep_replaced(name).unwrap();
        assert_eq!(kept, dir.join("Backups").join(name));
        assert_eq!(ids_in_copy(&kept), vec!["4A".to_string()]);
        // Never over a file already there, and only under this project's replaced-version names.
        assert_eq!(
            file.keep_replaced(name).err().unwrap(),
            "A file already exists at that path."
        );
        for wrong in [
            "Bey County 2026-12-06 14-05.sbd",
            "Other (replaced 2026-12-06 14-05).sbd",
            "../Bey County (replaced 2026-12-06 14-05).sbd",
            "Bey County (replaced 2026-12-06 14-05) (1).sbd",
            "Bey County (replaced 2026-12-06 14-05) (100).sbd",
            "Bey County (replaced 2026-12-06 14-05 (2)).sbd",
            "Bey County (replaced 2026-12-06 14-05).sbd.partial",
            "Bey County replaced 2026-12-06 14-05.sbd",
        ] {
            assert!(file.keep_replaced(wrong).is_err(), "{wrong}");
        }
        file.keep_replaced("Bey County (replaced 2026-12-06 14-05) (2).sbd")
            .unwrap();
        // Pruning never sees it: not listed among the backups, and not deletable as one.
        assert!(!is_backup_name("Bey County", name));
        assert_eq!(names(&file), vec![backup.to_string()]);
        assert!(file.delete_backup(name).is_err());
        assert!(kept.exists());
        drop(file);
        let _ = fs::remove_dir_all(&dir);
    }

    /// A file shaped as a project's meta is (D.6b's additions): a `meta` table with the project's `file_id`.
    fn project_with_id(dir: &Path, name: &str, file_id: &str) -> SbdFile {
        let mut file = new_file(dir, name);
        file.tx(&[
            statement(
                "CREATE TABLE meta (id TEXT PRIMARY KEY, key TEXT NOT NULL UNIQUE, value TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL) STRICT",
                vec![],
            ),
            statement(
                "INSERT INTO meta VALUES ('m1', 'file_id', ?1, '', '')",
                vec![serde_json::json!(file_id)],
            ),
            statement("INSERT INTO shots VALUES ('4A', 35)", vec![]),
        ])
        .unwrap();
        file
    }

    /// A closed file's `meta.file_id`, read-only.
    fn file_id_in(path: &Path) -> String {
        let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        conn.query_row("SELECT value FROM meta WHERE key = 'file_id'", [], |row| {
            row.get(0)
        })
        .unwrap()
    }

    fn is_v4(id: &str) -> bool {
        let parts: Vec<&str> = id.split('-').collect();
        parts.iter().map(|p| p.len()).collect::<Vec<_>>() == vec![8, 4, 4, 4, 12]
            && id
                .chars()
                .all(|c| c == '-' || c.is_ascii_digit() || ('a'..='f').contains(&c))
            && parts[2].starts_with('4')
            && matches!(parts[3].chars().next(), Some('8' | '9' | 'a' | 'b'))
    }

    #[test]
    fn makes_fresh_v4_file_ids() {
        let a = backup::fresh_file_id().unwrap();
        let b = backup::fresh_file_id().unwrap();
        assert!(is_v4(&a), "{a}");
        assert!(is_v4(&b), "{b}");
        assert_ne!(a, b);
    }

    #[test]
    fn gives_every_backup_its_own_file_id_and_never_changes_the_projects() {
        let dir = temp_dir("backup-file-id");
        let project_id = "0b6e2d0a-1111-4222-8333-444455556666";
        let mut file = project_with_id(&dir, "Harbor Lights.sbd", project_id);
        // A clone where the drive can (a Mac's APFS), else a full copy: either path.
        let first = file
            .backup(BackupKind::Scheduled, "Harbor Lights 2026-12-12 09-00.sbd")
            .unwrap();
        // The full copy's path, whatever the drive: SQLite's backup API, a few pages a step.
        let full = {
            assert!(file
                .start_backup(
                    BackupKind::Scheduled,
                    "Harbor Lights 2026-12-12 09-01.sbd",
                    false
                )
                .unwrap()
                .is_none());
            loop {
                if let Some(partial) = file.step_backup().unwrap() {
                    break partial.save().unwrap();
                }
            }
        };
        let migration = file
            .backup(
                BackupKind::Migration,
                "Harbor Lights.sbd.bak-v1-2026-12-12 09-02",
            )
            .unwrap();
        let ids: Vec<String> = [&first, &full, &migration]
            .iter()
            .map(|p| file_id_in(p))
            .collect();
        for (path, id) in [&first, &full, &migration].iter().zip(&ids) {
            assert!(is_v4(id), "{}: {id}", path.display());
            assert_ne!(id, project_id, "{}", path.display());
            assert!(
                !backup::partial_path(path).exists(),
                "no partial left beside {}",
                path.display()
            );
            // The rest is the file as it was.
            assert_eq!(ids_in_copy(path), vec!["4A".to_string()]);
        }
        assert_ne!(ids[0], ids[1]);
        assert_ne!(ids[1], ids[2]);
        // The project's own id never changes: it is read through its own connection.
        assert_eq!(
            file.query("SELECT value FROM meta WHERE key = 'file_id'", &[])
                .unwrap()[0]["value"],
            serde_json::json!(project_id)
        );
        drop(file);
        assert_eq!(file_id_in(&dir.join("Harbor Lights.sbd")), project_id);
        let _ = fs::remove_dir_all(&dir);
    }

    /// A closed file's `copies` row, read-only.
    fn copies_in(path: &Path) -> String {
        let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        conn.query_row("SELECT value FROM meta WHERE key = 'copies'", [], |row| {
            row.get(0)
        })
        .unwrap()
    }

    #[test]
    fn gives_a_backups_legacy_entries_null_file_ids_and_keeps_the_others() {
        let dir = temp_dir("backup-entries");
        let project_id = "0b6e2d0a-1111-4222-8333-444455556668";
        let mut file = project_with_id(&dir, "Harbor Lights.sbd", project_id);
        let row = format!(
            r#"{{"format":1,"copies":[{{"copy_id":"a1","made":true}},{{"copy_id":"a2","file_id":"{project_id}"}},{{"copy_id":"a3","file_id":null}}]}}"#
        );
        file.tx(&[statement(
            "INSERT INTO meta VALUES ('m2', 'copies', ?1, '', '')",
            vec![serde_json::json!(row)],
        )])
        .unwrap();
        let backup = file
            .backup(BackupKind::Scheduled, "Harbor Lights 2026-12-12 12-00.sbd")
            .unwrap();
        let full = {
            assert!(file
                .start_backup(
                    BackupKind::Scheduled,
                    "Harbor Lights 2026-12-12 12-01.sbd",
                    false
                )
                .unwrap()
                .is_none());
            loop {
                if let Some(partial) = file.step_backup().unwrap() {
                    break partial.save().unwrap();
                }
            }
        };
        let want = format!(
            r#"{{"format":1,"copies":[{{"copy_id":"a1","made":true,"file_id":null}},{{"copy_id":"a2","file_id":"{project_id}"}},{{"copy_id":"a3","file_id":null}}]}}"#
        );
        assert_eq!(copies_in(&backup), want);
        assert_eq!(copies_in(&full), want);
        // The project's own row is never touched.
        drop(file);
        assert_eq!(copies_in(&dir.join("Harbor Lights.sbd")), row);
        let _ = fs::remove_dir_all(&dir);
    }

    /// The exact statement the page builds (copiesSql.ts) on this SQLite: json_set and json_group_array as the page's
    /// SQLite runs them, order kept, an entry with `file_id` left as it is, and nothing written past the bound.
    #[test]
    fn runs_the_pages_file_ids_statement_on_the_bundled_sqlite() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE meta (id TEXT PRIMARY KEY, key TEXT NOT NULL UNIQUE, value TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)").unwrap();
        let row = r#"{"format":1,"copies":[{"copy_id":"b2","revoked_at":null},{"copy_id":"b1","file_id":"x"}],"later":{"kept":true}}"#;
        conn.execute("INSERT INTO meta VALUES ('m', 'copies', ?1, '', '')", [row])
            .unwrap();
        let null = rusqlite::types::Null;
        conn.execute(
            backup::BACKUP_FILE_IDS_SQL,
            rusqlite::params![null, "t", "copies", null],
        )
        .unwrap();
        let after: String = conn
            .query_row("SELECT value FROM meta", [], |r| r.get(0))
            .unwrap();
        assert_eq!(
            after,
            r#"{"format":1,"copies":[{"copy_id":"b2","revoked_at":null,"file_id":null},{"copy_id":"b1","file_id":"x"}],"later":{"kept":true}}"#
        );
        // Past the bound (with each unrevoked entry's room kept): nothing written.
        // 1 MiB (copyKeys.ts MAX_COPIES_LENGTH) less the row, one entry's revoke room (32) and 5: the null (15) won't fit.
        let empty = r#"{"format":1,"copies":[{"copy_id":"c1"}],"pad":""}"#;
        let pad = "x".repeat(1024 * 1024 - empty.len() - 32 - 5);
        let full = format!(r#"{{"format":1,"copies":[{{"copy_id":"c1"}}],"pad":"{pad}"}}"#);
        conn.execute("UPDATE meta SET value = ?1", [&full]).unwrap();
        let changed = conn
            .execute(
                backup::BACKUP_FILE_IDS_SQL,
                rusqlite::params![null, "t", "copies", null],
            )
            .unwrap();
        let kept: String = conn
            .query_row("SELECT value FROM meta", [], |r| r.get(0))
            .unwrap();
        assert_eq!(changed, 0);
        assert_eq!(kept, full);
    }

    #[test]
    fn gives_a_kept_replaced_version_its_own_file_id() {
        let dir = temp_dir("replaced-file-id");
        let project_id = "0b6e2d0a-1111-4222-8333-444455556667";
        let mut file = project_with_id(&dir, "Harbor Lights.sbd", project_id);
        as_if_swapped(&mut file, &dir);
        let kept = file
            .keep_replaced("Harbor Lights (replaced 2026-12-12 09-05).sbd")
            .unwrap();
        let id = file_id_in(&kept);
        assert!(is_v4(&id), "{id}");
        assert_ne!(id, project_id);
        assert!(!backup::partial_path(&kept).exists());
        drop(file);
        assert_eq!(file_id_in(&dir.join("Harbor Lights.sbd")), project_id);
        let _ = fs::remove_dir_all(&dir);
    }

    /// How many `meta` rows of the complete copy's mark a closed file holds, read-only.
    fn marks_in(path: &Path) -> i64 {
        let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        conn.query_row(
            "SELECT count(*) FROM meta WHERE key = ?1",
            [backup::MARK_KEY],
            |row| row.get(0),
        )
        .unwrap()
    }

    #[test]
    fn no_backup_carries_the_complete_copys_mark_along() {
        let dir = temp_dir("backup-mark");
        let mut file = project_with_id(
            &dir,
            "Harbor Lights.sbd",
            "0b6e2d0a-1111-4222-8333-444455556669",
        );
        // A project should never hold the mark (the page drops it at open); one that does must not pass it on.
        file.tx(&[statement(
            "INSERT INTO meta VALUES ('m9', ?1, '{\"name\":\"Harbor Lights 2026-12-18 09-05.sbd\"}', '', '')",
            vec![serde_json::json!(backup::MARK_KEY)],
        )])
        .unwrap();
        // A clone where the drive can (a Mac's APFS), else a full copy.
        let first = file
            .backup(BackupKind::Scheduled, "Harbor Lights 2026-12-18 09-00.sbd")
            .unwrap();
        // The full copy's path, whatever the drive.
        let full = {
            assert!(file
                .start_backup(
                    BackupKind::Scheduled,
                    "Harbor Lights 2026-12-18 09-01.sbd",
                    false
                )
                .unwrap()
                .is_none());
            loop {
                if let Some(partial) = file.step_backup().unwrap() {
                    break partial.save().unwrap();
                }
            }
        };
        let migration = file
            .backup(
                BackupKind::Migration,
                "Harbor Lights.sbd.bak-v1-2026-12-18 09-02",
            )
            .unwrap();
        for path in [&first, &full, &migration] {
            assert_eq!(marks_in(path), 0, "{}", path.display());
            assert_eq!(ids_in_copy(path), vec!["4A".to_string()]);
        }
        // A kept replaced version too.
        as_if_swapped(&mut file, &dir);
        let kept = file
            .keep_replaced("Harbor Lights (replaced 2026-12-18 09-05).sbd")
            .unwrap();
        assert_eq!(marks_in(&kept), 0);
        drop(file);
        let _ = fs::remove_dir_all(&dir);
    }

    // Unix only: Windows won't rename over a file SQLite has open (see fingerprint).
    #[cfg(unix)]
    #[test]
    fn keeps_the_replaced_file_with_its_edits_after_a_sync_renames_another_over_it() {
        let dir = temp_dir("keep-replaced-renamed");
        let path = dir.join("Bey County.sbd");
        let mut file = new_file(&dir, "Bey County.sbd");
        file.tx(&[statement("INSERT INTO shots VALUES ('4A', 35)", vec![])])
            .unwrap();
        drop(new_file(&dir, "incoming.sbd"));
        fs::rename(dir.join("incoming.sbd"), &path).unwrap();
        assert_eq!(
            file.tx(&[statement("INSERT INTO shots VALUES ('4B', 50)", vec![])])
                .err()
                .unwrap(),
            CHANGED_ON_DISK
        );
        // The newer file lacks the edit; the replaced one, still read through this connection, has it.
        assert!(ids_in_copy(&path).is_empty());
        let name = "Bey County (replaced 2026-12-06 14-05).sbd";
        let kept = file.keep_replaced(name).unwrap();
        assert_eq!(kept, dir.join("Backups").join(name));
        assert_eq!(ids_in_copy(&kept), vec!["4A".to_string()]);
        // The newer file, opened as the page reopens it: its pruning neither lists nor deletes the kept version.
        let reopened = SbdFile::open(&path).unwrap();
        assert!(names(&reopened).is_empty());
        assert!(reopened.delete_backup(name).is_err());
        assert!(kept.exists());
        drop(reopened);
        drop(file);
        let _ = fs::remove_dir_all(&dir);
    }

    /// The files in a folder, by name; none when it isn't there.
    fn files_in(dir: &Path) -> Vec<String> {
        let Ok(entries) = fs::read_dir(dir) else {
            return Vec::new();
        };
        let mut names: Vec<String> = entries
            .filter_map(|entry| entry.ok()?.file_name().into_string().ok())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn keeps_nothing_after_another_program_commits_in_place() {
        // Before round 2 this kept a copy holding the other program's row ('9Z'): through a connection on a file
        // rewritten in place, the copy is the newer file, never the version being edited.
        let dir = temp_dir("keep-in-place");
        let path = dir.join("Bey County.sbd");
        let mut file = new_file(&dir, "Bey County.sbd");
        file.tx(&[statement("INSERT INTO shots VALUES ('4A', 35)", vec![])])
            .unwrap();
        let other = Connection::open(&path).unwrap();
        other
            .execute_batch("INSERT INTO shots VALUES ('9Z', 99)")
            .unwrap();
        drop(other);
        assert_eq!(
            file.tx(&[statement("INSERT INTO shots VALUES ('4B', 50)", vec![])])
                .err()
                .unwrap(),
            CHANGED_ON_DISK
        );
        let name = "Bey County (replaced 2026-12-06 14-05).sbd";
        assert_eq!(file.keep_replaced(name).err().unwrap(), NOT_REPLACED);
        assert!(!dir.join("Backups").exists());
        drop(file);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn keeps_nothing_after_a_refusal_with_nothing_replaced() {
        // A stalled share or a failed check refuses with the same file still at the path: nothing to keep.
        let dir = temp_dir("keep-unreplaced");
        let mut file = new_file(&dir, "Bey County.sbd");
        file.tx(&[statement("INSERT INTO shots VALUES ('4A', 35)", vec![])])
            .unwrap();
        file.poison();
        let name = "Bey County (replaced 2026-12-06 14-05).sbd";
        assert_eq!(file.keep_replaced(name).err().unwrap(), NOT_REPLACED);
        // Nor where the identity can't be trusted: size and time can't tell a rename from a rewrite in place.
        file.identity = None;
        assert_eq!(file.keep_replaced(name).err().unwrap(), NOT_REPLACED);
        assert!(!dir.join("Backups").exists());
        drop(file);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn keeps_nothing_when_the_file_cant_be_read_for_another_reason_than_not_found() {
        // A stalled share or a denied read can't say whether another file took the project's place: only "not found"
        // counts as gone. 5 is neither: ERROR_ACCESS_DENIED on Windows, EIO on macOS and Linux.
        let dir = temp_dir("keep-unreadable");
        let mut file = new_file(&dir, "Bey County.sbd");
        assert!(file.identity.is_some());
        file.poison();
        let name = "Bey County (replaced 2026-12-06 14-05).sbd";
        FAIL_FINGERPRINT.with(|fail| fail.set(Some(5)));
        let kept = file.keep_replaced(name);
        FAIL_FINGERPRINT.with(|fail| fail.set(None));
        assert_eq!(kept.err().unwrap(), NOT_REPLACED);
        assert!(!dir.join("Backups").exists());
        // Not found is gone: the version this connection reads is kept. 2 is ERROR_FILE_NOT_FOUND on Windows, ENOENT on
        // macOS and Linux.
        FAIL_FINGERPRINT.with(|fail| fail.set(Some(2)));
        let kept = file.keep_replaced(name);
        FAIL_FINGERPRINT.with(|fail| fail.set(None));
        kept.unwrap();
        assert_eq!(files_in(&dir.join("Backups")), vec![name.to_string()]);
        drop(file);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn keeps_a_synced_projects_replaced_version_in_a_local_backups_folder_not_made_yet() {
        // On a new install no backup has been made, so neither the app's Backups folder nor the project's own folder
        // in it exists: both are made, inside the app's data.
        let dir = temp_dir("keep-local");
        let mut file = new_file(&dir, "Bey County.sbd");
        let root = dir.join("app").join("Backups");
        assert!(!root.exists());
        let backups = file.place_backups(Some(&root)).unwrap();
        as_if_swapped(&mut file, &dir);
        let name = "Bey County (replaced 2026-12-06 14-05).sbd";
        let kept = file.keep_replaced(name).unwrap();
        assert!(kept.starts_with(&root));
        assert_eq!(kept, backups.join(name));
        assert!(kept.is_file());
        assert!(!dir.join("Backups").exists());
        drop(file);
        let _ = fs::remove_dir_all(&dir);
    }

    /// What the check sees after a sync put another file in the project's place, on every system: the connection's
    /// identity pointed at another file (as `keeps_one_windows_identity_through_writes_and_refuses_a_file_with_another`
    /// does), since Windows won't rename over a file SQLite has open; and the handle poisoned, as the refusal that saw
    /// the swap leaves it.
    fn as_if_swapped(file: &mut SbdFile, dir: &Path) {
        let other = new_file(dir, "Elsewhere.sbd");
        assert!(other.identity.is_some());
        assert_ne!(other.identity, file.identity);
        file.identity = other.identity;
        file.poison();
    }

    #[test]
    fn leaves_no_draft_and_no_kept_version_when_the_copy_fails() {
        let dir = temp_dir("keep-fails");
        let mut file = new_file(&dir, "Bey County.sbd");
        as_if_swapped(&mut file, &dir);
        let name = "Bey County (replaced 2026-12-06 14-05).sbd";
        let dest = dir.join("Backups").join(name);
        let draft = backup::partial_path(&dest);
        // Something in the draft before SQLite copies into it: VACUUM INTO refuses a file that isn't empty.
        let at = draft.clone();
        file.mid_write = Some(Box::new(move |_: &Path| {
            fs::write(&at, "not empty").unwrap();
        }));
        assert!(file.keep_replaced(name).is_err());
        assert!(!dest.exists());
        assert!(!draft.exists());
        assert!(files_in(&dir.join("Backups")).is_empty());
        file.mid_write = None;
        // Copied, the draft takes the name, and nothing else is left.
        file.keep_replaced(name).unwrap();
        assert_eq!(files_in(&dir.join("Backups")), vec![name.to_string()]);
        drop(file);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn deletes_a_replaced_versions_draft_a_crash_left_with_the_backups_leftovers() {
        let dir = temp_dir("keep-leftover");
        let mut file = new_file(&dir, "Bey County.sbd");
        let backups = dir.join("Backups");
        fs::create_dir_all(&backups).unwrap();
        let left = backups.join("Bey County (replaced 2026-12-06 14-05).sbd.partial");
        fs::write(&left, "cut off").unwrap();
        fs::OpenOptions::new()
            .write(true)
            .open(&left)
            .unwrap()
            .set_modified(SystemTime::now() - Duration::from_secs(3600))
            .unwrap();
        let other = backups.join("Other (replaced 2026-12-06 14-05).sbd.partial");
        fs::write(&other, "someone else's").unwrap();
        fs::OpenOptions::new()
            .write(true)
            .open(&other)
            .unwrap()
            .set_modified(SystemTime::now() - Duration::from_secs(3600))
            .unwrap();
        file.backup(BackupKind::Scheduled, "Bey County 2026-12-06 15-00.sbd")
            .unwrap();
        assert!(!left.exists());
        assert!(other.exists());
        drop(file);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_kept_version_is_no_backup_of_a_project_named_like_it() {
        let dir = temp_dir("keep-names");
        let mut file = new_file(&dir, "Bey County.sbd");
        let neighbour = new_file(&dir, "Bey County replaced.sbd");
        as_if_swapped(&mut file, &dir);
        let name = "Bey County (replaced 2026-12-06 14-05).sbd";
        file.keep_replaced(name).unwrap();
        // The name round 1 used would have been a backup of this neighbour's, and pruned with them.
        assert!(is_backup_name(
            "Bey County replaced",
            "Bey County replaced 2026-12-06 14-05.sbd"
        ));
        assert!(names(&neighbour).is_empty());
        assert!(neighbour.delete_backup(name).is_err());
        assert!(dir.join("Backups").join(name).exists());
        drop(neighbour);
        drop(file);
        let _ = fs::remove_dir_all(&dir);
    }

    // Unix only: Windows won't delete or move a folder holding a file SQLite has open.
    #[cfg(unix)]
    #[test]
    fn never_makes_again_a_folder_deleted_under_the_project() {
        let dir = temp_dir("keep-folder-gone");
        let mut file = new_file(&dir, "Bey County.sbd");
        fs::remove_dir_all(&dir).unwrap();
        let name = "Bey County (replaced 2026-12-06 14-05).sbd";
        assert!(file.keep_replaced(name).is_err());
        assert!(!dir.exists());
        drop(file);
    }

    #[test]
    fn stops_writing_when_something_else_rewrites_the_file() {
        let dir = temp_dir("rewritten");
        let mut file = new_file(&dir, "Pilot.sbd");
        let mut other = fs::OpenOptions::new()
            .append(true)
            .open(dir.join("Pilot.sbd"))
            .unwrap();
        other.write_all(&[0; 4096]).unwrap();
        drop(other);
        assert_eq!(
            file.tx(&[statement("INSERT INTO shots VALUES ('1A', 50)", vec![])])
                .err()
                .unwrap(),
            CHANGED_ON_DISK
        );
    }

    #[cfg(unix)]
    #[test]
    fn stops_writing_when_the_file_is_gone() {
        let dir = temp_dir("gone");
        let mut file = new_file(&dir, "Pilot.sbd");
        fs::remove_file(dir.join("Pilot.sbd")).unwrap();
        assert_eq!(
            file.tx(&[statement("INSERT INTO shots VALUES ('1A', 50)", vec![])])
                .err()
                .unwrap(),
            CHANGED_ON_DISK
        );
    }

    /// Makes the next write rename `incoming.sbd` over the project after its check has passed, as a sync would.
    #[cfg(unix)]
    fn rename_over_mid_write(file: &mut SbdFile, dir: &Path) {
        drop(new_file(dir, "incoming.sbd"));
        let incoming = dir.join("incoming.sbd");
        file.mid_write = Some(Box::new(move |path: &Path| {
            if incoming.exists() {
                fs::rename(&incoming, path).unwrap();
            }
        }));
    }

    #[cfg(unix)]
    fn shot_ids(path: &Path) -> Vec<String> {
        let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        let mut statement = conn.prepare("SELECT id FROM shots ORDER BY id").unwrap();
        let ids = statement
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<Result<Vec<String>, _>>()
            .unwrap();
        drop(statement);
        ids
    }

    // Unix only: a rename over an open file is what this guards, and Windows refuses one (see fingerprint).
    #[cfg(unix)]
    #[test]
    fn refuses_a_write_that_landed_in_a_file_a_sync_replaced_meanwhile() {
        let dir = temp_dir("replaced-mid-write");
        let path = dir.join("Bey County.sbd");
        let mut file = new_file(&dir, "Bey County.sbd");
        rename_over_mid_write(&mut file, &dir);

        // The check passes and the newer file lands at the path before the transaction begins, where SQLite itself
        // refuses to write into a file that moved (SQLITE_READONLY_DBMOVED), told in the app's words. The window after
        // the journal opened is the test below that renames mid-transaction.
        assert_eq!(
            file.tx(&[statement("INSERT INTO shots VALUES ('4A', 35)", vec![])])
                .err()
                .unwrap(),
            CHANGED_ON_DISK
        );
        assert!(shot_ids(&path).is_empty());
        // Every later write refuses too, rather than go on into the orphan.
        assert_eq!(
            file.tx(&[statement("INSERT INTO shots VALUES ('4B', 50)", vec![])])
                .err()
                .unwrap(),
            CHANGED_ON_DISK
        );
        assert_eq!(file.compact().err().unwrap(), CHANGED_ON_DISK);
        assert!(shot_ids(&path).is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn refuses_a_compaction_of_a_file_a_sync_replaced_meanwhile() {
        let dir = temp_dir("replaced-mid-compact");
        let path = dir.join("Bey County.sbd");
        let mut file = new_file(&dir, "Bey County.sbd");
        file.tx(&[statement("INSERT INTO shots VALUES ('4A', 35)", vec![])])
            .unwrap();
        rename_over_mid_write(&mut file, &dir);

        assert_eq!(file.compact().err().unwrap(), CHANGED_ON_DISK);
        assert_eq!(
            file.tx(&[statement("INSERT INTO shots VALUES ('4B', 50)", vec![])])
                .err()
                .unwrap(),
            CHANGED_ON_DISK
        );
        assert_eq!(file.compact().err().unwrap(), CHANGED_ON_DISK);
        assert!(shot_ids(&path).is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn keeps_writing_and_compacting_its_own_file() {
        // The identity check passes on a file nobody else touched: the hook runs at the same moment and does nothing.
        let dir = temp_dir("own-identity");
        let mut file = new_file(&dir, "Bey County.sbd");
        file.mid_write = Some(Box::new(|_: &Path| {}));
        for lens in [24, 35, 50] {
            file.tx(&[statement(
                "INSERT INTO shots VALUES (?1, ?2)",
                vec![Json::from(format!("4-{lens}")), Json::from(lens)],
            )])
            .unwrap();
        }
        file.compact().unwrap();
        file.tx(&[statement("DELETE FROM shots WHERE lens = 24", vec![])])
            .unwrap();
        assert!(file
            .tx(&[statement("INSERT INTO nowhere VALUES (1)", vec![])])
            .is_err());
        file.tx(&[statement("INSERT INTO shots VALUES ('4-85', 85)", vec![])])
            .unwrap();
        let rows = file.query("SELECT id FROM shots ORDER BY id", &[]).unwrap();
        assert_eq!(rows.len(), 3);
        drop(file);
        let _ = fs::remove_dir_all(&dir);
    }

    /// Runs `hook` in every `SbdFile::open` on this thread until the guard returned is dropped.
    #[cfg(unix)]
    fn mid_open(hook: impl FnMut(&Path) + Send + 'static) -> impl Drop {
        struct Clear;
        impl Drop for Clear {
            fn drop(&mut self) {
                MID_OPEN.with(|slot| *slot.borrow_mut() = None);
            }
        }
        MID_OPEN.with(|slot| *slot.borrow_mut() = Some(Box::new(hook)));
        Clear
    }

    // Unix only: Windows refuses a rename over a file SQLite holds open.
    #[cfg(unix)]
    #[test]
    fn opens_the_file_that_is_at_the_path_when_a_sync_replaces_it_while_opening() {
        let dir = temp_dir("replaced-mid-open");
        let path = dir.join("Bey County.sbd");
        drop(new_file(&dir, "Bey County.sbd"));
        drop(new_file(&dir, "incoming.sbd"));
        let incoming = dir.join("incoming.sbd");

        // Once, between SQLite's open and the identity: the open notices, and opens the newer file instead.
        let once = mid_open(move |path: &Path| {
            if incoming.exists() {
                fs::rename(&incoming, path).unwrap();
            }
        });
        let mut file = SbdFile::open(&path).unwrap();
        drop(once);
        file.tx(&[statement("INSERT INTO shots VALUES ('4A', 35)", vec![])])
            .unwrap();
        drop(file);
        assert_eq!(shot_ids(&path), vec!["4A".to_string()]);

        // Replaced again at every try: the open is refused rather than give a connection to an orphan.
        let folder = dir.clone();
        let every = mid_open(move |path: &Path| {
            drop(new_file(&folder, "incoming.sbd"));
            fs::rename(folder.join("incoming.sbd"), path).unwrap();
        });
        assert_eq!(SbdFile::open(&path).err().unwrap(), CHANGED_ON_DISK);
        drop(every);
        let _ = fs::remove_dir_all(&dir);
    }

    // Unix only: SQLite checks that its file hasn't moved only on macOS and Linux.
    #[cfg(unix)]
    #[test]
    fn tells_sqlites_own_refusal_of_a_file_that_moved_in_the_apps_words() {
        let dir = temp_dir("dbmoved");
        let path = dir.join("Bey County.sbd");
        let mut file = new_file(&dir, "Bey County.sbd");
        drop(new_file(&dir, "incoming.sbd"));
        fs::rename(dir.join("incoming.sbd"), &path).unwrap();
        // The gap as it would be had the rename landed unseen: the fingerprint and identity are the newer file's, so
        // the app's own checks pass and only SQLite's refusal ("attempt to write a readonly database") is left.
        file.fingerprint = file.fingerprint_now().unwrap();
        file.identity = file.fingerprint.id;

        assert_eq!(
            file.tx(&[statement("INSERT INTO shots VALUES ('4A', 35)", vec![])])
                .err()
                .unwrap(),
            CHANGED_ON_DISK
        );
        assert_eq!(
            file.tx(&[statement("INSERT INTO shots VALUES ('4B', 50)", vec![])])
                .err()
                .unwrap(),
            CHANGED_ON_DISK
        );
        assert_eq!(file.compact().err().unwrap(), CHANGED_ON_DISK);
        assert!(shot_ids(&path).is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    // Unix only: Windows refuses a rename over a file SQLite holds open.
    #[cfg(unix)]
    #[test]
    fn refuses_a_write_whose_file_a_sync_replaced_after_its_journal_opened() {
        let dir = temp_dir("replaced-mid-tx");
        let path = dir.join("Bey County.sbd");
        let mut file = new_file(&dir, "Bey County.sbd");
        drop(new_file(&dir, "incoming.sbd"));
        let incoming = dir.join("incoming.sbd");
        // After the first statement, so SQLite's own check before the journal is behind the write: the window that
        // only `settle_after_write` guards.
        file.mid_tx = Some(Box::new(move |path: &Path| {
            fs::rename(&incoming, path).unwrap();
        }));

        assert_eq!(
            file.tx(&[
                statement("INSERT INTO shots VALUES ('4A', 35)", vec![]),
                statement("INSERT INTO shots VALUES ('4B', 50)", vec![]),
            ])
            .err()
            .unwrap(),
            CHANGED_ON_DISK
        );
        assert!(!dir.join("incoming.sbd").exists());
        // The newer file at the path is untouched, and nothing more goes into the old one.
        assert!(shot_ids(&path).is_empty());
        assert_eq!(
            file.tx(&[statement("INSERT INTO shots VALUES ('4C', 85)", vec![])])
                .err()
                .unwrap(),
            CHANGED_ON_DISK
        );
        assert!(shot_ids(&path).is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    // Windows' own identity (`file_snapshot`), on this volume. Windows SQLite holds the open project without sharing it for
    // deletion, so on a local volume nothing can delete, recreate or rename over it while it's open (the delete below
    // fails); a sync on a NAS can, and the new file there has another identity. That's done here by pointing the
    // connection's identity at another file, which is what the comparison sees after such a swap.
    #[cfg(windows)]
    #[test]
    fn keeps_one_windows_identity_through_writes_and_refuses_a_file_with_another() {
        let dir = temp_dir("windows-identity");
        let path = dir.join("Bey County.sbd");
        let mut file = new_file(&dir, "Bey County.sbd");
        let identity = file.identity;
        assert!(identity.is_some());
        assert_eq!(file.fingerprint.id, identity);
        for n in 0..50 {
            file.tx(&[statement(
                "INSERT INTO shots VALUES (?1, ?2)",
                vec![Json::from(format!("{n}A")), Json::from(n)],
            )])
            .unwrap();
            assert_eq!(stable_identity(&path), identity);
        }
        file.compact().unwrap();
        assert_eq!(stable_identity(&path), identity);
        file.tx(&[statement("DELETE FROM shots WHERE lens < 10", vec![])])
            .unwrap();
        assert_eq!(file.identity, identity);

        assert!(fs::remove_file(&path).is_err());

        let other = new_file(&dir, "Other.sbd");
        assert!(other.identity.is_some());
        assert_ne!(other.identity, identity);
        file.identity = other.identity;
        assert_eq!(
            file.tx(&[statement("INSERT INTO shots VALUES ('99A', 99)", vec![])])
                .err()
                .unwrap(),
            CHANGED_ON_DISK
        );
        assert_eq!(
            file.tx(&[statement("INSERT INTO shots VALUES ('99B', 99)", vec![])])
                .err()
                .unwrap(),
            CHANGED_ON_DISK
        );
        drop(other);
        drop(file);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn stops_writing_when_another_program_writes_the_file_in_place() {
        let dir = temp_dir("written-in-place");
        let path = dir.join("Pilot.sbd");
        let mut file = new_file(&dir, "Pilot.sbd");
        file.tx(&[statement("INSERT INTO shots VALUES ('1A', 50)", vec![])])
            .unwrap();
        let modified = fs::metadata(&path).unwrap().modified().unwrap();
        let other = Connection::open(&path).unwrap();
        other
            .execute("UPDATE shots SET lens = 35 WHERE id = '1A'", [])
            .unwrap();
        drop(other);
        fs::OpenOptions::new()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(modified)
            .unwrap();
        // Size and time are as this app left them: only SQLite's data_version tells another program wrote.
        assert_eq!(file.fingerprint_now().unwrap(), file.fingerprint);

        assert_eq!(
            file.tx(&[statement("INSERT INTO shots VALUES ('1B', 85)", vec![])])
                .err()
                .unwrap(),
            CHANGED_ON_DISK
        );
        assert_eq!(file.compact().err().unwrap(), CHANGED_ON_DISK);
        drop(file);
        let _ = fs::remove_dir_all(&dir);
    }

    // A transaction that fails for an ordinary reason (here a table that isn't there) rolls back without moving
    // data_version, so it must not leave it unknown: a later rewrite in place that keeps size and time would pass.
    #[test]
    fn a_failed_statement_never_hides_a_later_commit_in_place() {
        let dir = temp_dir("failed-then-in-place");
        let path = dir.join("Pilot.sbd");
        let mut file = new_file(&dir, "Pilot.sbd");
        file.tx(&[statement("INSERT INTO shots VALUES ('1A', 50)", vec![])])
            .unwrap();
        assert!(file
            .tx(&[statement("INSERT INTO nowhere VALUES (1)", vec![])])
            .is_err());
        let modified = fs::metadata(&path).unwrap().modified().unwrap();
        let other = Connection::open(&path).unwrap();
        other
            .execute("UPDATE shots SET lens = 35 WHERE id = '1A'", [])
            .unwrap();
        drop(other);
        fs::OpenOptions::new()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(modified)
            .unwrap();
        // Size and time are as this app left them: only SQLite's data_version tells another program wrote.
        assert_eq!(file.fingerprint_now().unwrap(), file.fingerprint);

        assert_eq!(
            file.tx(&[statement("INSERT INTO shots VALUES ('1B', 85)", vec![])])
                .err()
                .unwrap(),
            CHANGED_ON_DISK
        );
        assert_eq!(file.compact().err().unwrap(), CHANGED_ON_DISK);
        drop(file);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_replaced_handle_leaves_the_new_handles_lock_alone() {
        let dir = temp_dir("replaced-lock");
        let path = dir.join("Bey County.sbd");
        let studio = Machine {
            id: "studio".into(),
            name: "Studio iMac".into(),
        };
        let laptop = Machine {
            id: "laptop".into(),
            name: "Robin's MacBook Pro".into(),
        };
        let mut first = new_file(&dir, "Bey County.sbd");
        first.take_lock(&studio);
        // Something else rewrites the file (on every system; a sync's rename over it does the same on a Mac): the
        // next write refuses, and this handle has seen the file replaced.
        let mut rewrite = fs::OpenOptions::new().append(true).open(&path).unwrap();
        rewrite.write_all(&[0; 4096]).unwrap();
        drop(rewrite);
        assert_eq!(
            first
                .tx(&[statement("INSERT INTO shots VALUES ('4A', 35)", vec![])])
                .err()
                .unwrap(),
            CHANGED_ON_DISK
        );

        // The page reopens the file with a new handle, which takes the lock, while the old one is still open.
        let mut second = SbdFile::open(&path).unwrap();
        second.take_lock(&laptop);
        first.refresh_lock().unwrap();
        drop(first);
        let holder = lock::holder(&path, &studio, lock::now_ms()).unwrap();
        assert_eq!(holder.computer, "Robin's MacBook Pro");
        drop(second);
        assert_eq!(lock::holder(&path, &studio, lock::now_ms()), None);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_refused_check_refuses_everything_after_it_even_when_the_file_reads_right_again() {
        let dir = temp_dir("refused-once");
        let path = dir.join("Bey County.sbd");
        let studio = Machine {
            id: "studio".into(),
            name: "Studio iMac".into(),
        };
        let mut file = new_file(&dir, "Bey County.sbd");
        file.take_lock(&studio);
        // A one-off misreading of the file, as a stat that fails once would give.
        let len = file.fingerprint.len;
        file.fingerprint.len += 1;
        assert_eq!(
            file.backup(BackupKind::Scheduled, "Bey County 2026-11-03 09-00.sbd")
                .err()
                .unwrap(),
            CHANGED_ON_DISK
        );
        file.fingerprint.len = len;
        assert_eq!(file.fingerprint_now().unwrap(), file.fingerprint);
        // The file reads as it was, and still the handle writes nothing more: the page reopens it.
        assert_eq!(
            file.tx(&[statement("INSERT INTO shots VALUES ('4A', 35)", vec![])])
                .err()
                .unwrap(),
            CHANGED_ON_DISK
        );
        assert_eq!(file.compact().err().unwrap(), CHANGED_ON_DISK);
        // Nor its lock: the handle the page reopens with keeps that.
        let lock_file = dir.join(".Bey County.sbd.lock");
        let before = fs::read(&lock_file).unwrap();
        std::thread::sleep(Duration::from_millis(5));
        file.refresh_lock().unwrap();
        assert_eq!(fs::read(&lock_file).unwrap(), before);
        drop(file);
        let conn = Connection::open(&path).unwrap();
        let shots: i64 = conn
            .query_row("SELECT count(*) FROM shots", [], |row| row.get(0))
            .unwrap();
        assert_eq!(shots, 0);
        drop(conn);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn trusts_the_file_index_only_on_file_systems_that_keep_it() {
        for name in ["NTFS", "ReFS", "FAT32", "FAT", "exFAT", "ntfs", "EXFAT"] {
            assert!(trusted_fs(name), "{name}");
        }
        // Virtual cloud drives and network redirectors name their own, or none.
        for name in [
            "",
            "CSC-CACHE",
            "GoogleDriveFS",
            "FAT64",
            "NTFS ",
            "Box",
            "pCloudFS",
            "CDFS",
            "UDF",
        ] {
            assert!(!trusted_fs(name), "{name}");
        }
    }

    // Windows only: the identity comes from the file system's own index there.
    #[cfg(windows)]
    #[test]
    fn takes_the_windows_identity_on_the_temp_folders_volume_from_one_snapshot() {
        let dir = temp_dir("windows-volume");
        let path = dir.join("Bey County.sbd");
        let file = new_file(&dir, "Bey County.sbd");
        // The temp folder sits on NTFS (or ReFS): trusted, so the handle took the identity as it opened, and it is the
        // raw index one snapshot reads.
        assert!(volume_keeps_ids(&path));
        let snapshot = file_snapshot(&path).unwrap();
        assert!(snapshot.id.is_some());
        assert_eq!(file.identity, snapshot.id);
        // Size and time as std reads them, from the same one call.
        let meta = fs::metadata(&path).unwrap();
        assert_eq!(snapshot.len, meta.len());
        assert_eq!(snapshot.modified, Some(meta.modified().unwrap()));
        assert_eq!(file_snapshot(&dir.join("nowhere.sbd")), None);
        drop(file);
        let _ = fs::remove_dir_all(&dir);
    }

    /// Runs `hook` at every open on this thread between its identity and its fingerprint until the guard returned is
    /// dropped; true from the hook fails that fingerprint's read.
    fn between_open_reads(hook: impl FnMut(&Path) -> bool + Send + 'static) -> impl Drop {
        struct Clear;
        impl Drop for Clear {
            fn drop(&mut self) {
                BETWEEN_OPEN_READS.with(|slot| *slot.borrow_mut() = None);
            }
        }
        BETWEEN_OPEN_READS.with(|slot| *slot.borrow_mut() = Some(Box::new(hook)));
        Clear
    }

    // Unix only: Windows refuses a rename over a file SQLite holds open.
    #[cfg(unix)]
    #[test]
    fn opens_again_when_a_sync_replaces_the_file_between_its_identity_and_its_fingerprint() {
        let dir = temp_dir("replaced-between-reads");
        let path = dir.join("Bey County.sbd");
        drop(new_file(&dir, "Bey County.sbd"));
        drop(new_file(&dir, "incoming.sbd"));
        let incoming = dir.join("incoming.sbd");
        let calls = std::sync::Arc::new(std::sync::atomic::AtomicU32::new(0));
        let counted = calls.clone();
        let hook = between_open_reads(move |path: &Path| {
            counted.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            if incoming.exists() {
                fs::rename(&incoming, path).unwrap();
            }
            false
        });
        let mut file = SbdFile::open(&path).unwrap();
        drop(hook);
        // The first try saw two files and went round again; the second recorded the file at the path.
        assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 2);
        assert_eq!(file.identity, file.fingerprint.id);
        assert_eq!(file.identity, stable_identity(&path));
        file.tx(&[statement("INSERT INTO shots VALUES ('4A', 35)", vec![])])
            .unwrap();
        drop(file);
        assert_eq!(shot_ids(&path), vec!["4A".to_string()]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn opens_again_when_the_fingerprint_cant_be_read_once_at_open() {
        let dir = temp_dir("fingerprint-at-open");
        let path = dir.join("Pilot.sbd");
        drop(new_file(&dir, "Pilot.sbd"));
        let calls = std::sync::Arc::new(std::sync::atomic::AtomicU32::new(0));
        let counted = calls.clone();
        let once = between_open_reads(move |_: &Path| {
            counted.fetch_add(1, std::sync::atomic::Ordering::SeqCst) == 0
        });
        let mut file = SbdFile::open(&path).unwrap();
        drop(once);
        assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 2);
        file.tx(&[statement("INSERT INTO shots VALUES ('1A', 50)", vec![])])
            .unwrap();
        drop(file);

        // Failing at every try: the open is refused in the words the page reopens on, not another error.
        let always = between_open_reads(|_: &Path| true);
        assert_eq!(SbdFile::open(&path).err().unwrap(), CHANGED_ON_DISK);
        drop(always);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn refuses_a_write_when_another_program_commits_between_the_check_and_the_transaction() {
        let dir = temp_dir("committed-before-begin");
        let path = dir.join("Pilot.sbd");
        let mut file = new_file(&dir, "Pilot.sbd");
        file.tx(&[statement("INSERT INTO shots VALUES ('1A', 50)", vec![])])
            .unwrap();
        // After the check of size, time and identity, at the last moment before the transaction begins: only
        // data_version, read once the transaction holds the write lock, can tell. A comparison moved back out of the
        // transaction would run before this commit and pass.
        file.before_begin = Some(Box::new(|path: &Path| {
            let other = Connection::open(path).unwrap();
            other
                .execute("UPDATE shots SET lens = 35 WHERE id = '1A'", [])
                .unwrap();
        }));
        assert_eq!(
            file.tx(&[statement("INSERT INTO shots VALUES ('1B', 85)", vec![])])
                .err()
                .unwrap(),
            CHANGED_ON_DISK
        );
        file.before_begin = None;
        assert_eq!(
            file.tx(&[statement("INSERT INTO shots VALUES ('1C', 85)", vec![])])
                .err()
                .unwrap(),
            CHANGED_ON_DISK
        );
        drop(file);
        // The other program's write stands; neither of this handle's went in.
        let conn = Connection::open(&path).unwrap();
        let rows: Vec<(String, i64)> = conn
            .prepare("SELECT id, lens FROM shots ORDER BY id")
            .unwrap()
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(rows, vec![("1A".to_string(), 35)]);
        drop(conn);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn never_refuses_its_own_edits_however_many_in_a_row() {
        let dir = temp_dir("many-own-edits");
        let mut file = new_file(&dir, "Pilot.sbd");
        for n in 0..300 {
            file.tx(&[
                statement(
                    "INSERT INTO shots VALUES (?1, ?2)",
                    vec![Json::from(format!("{n}A")), Json::from(n)],
                ),
                statement(
                    "UPDATE shots SET lens = lens + 1 WHERE id = ?1",
                    vec![Json::from(format!("{n}A"))],
                ),
            ])
            .unwrap();
            if n % 100 == 50 {
                file.compact().unwrap();
                assert!(file
                    .tx(&[statement("INSERT INTO nowhere VALUES (1)", vec![])])
                    .is_err());
                // One that works, then one that fails: the whole batch rolls back, and nothing after is refused.
                assert!(file
                    .tx(&[
                        statement(
                            "INSERT INTO shots VALUES (?1, 0)",
                            vec![Json::from(format!("{n}X"))]
                        ),
                        statement("INSERT INTO nowhere VALUES (1)", vec![]),
                    ])
                    .is_err());
            }
        }
        let rows = file.query("SELECT count(*) AS n FROM shots", &[]).unwrap();
        assert_eq!(rows[0].get("n"), Some(&Json::from(300)));
        drop(file);
        let _ = fs::remove_dir_all(&dir);
    }

    /// The rows in the project file as another connection reads them.
    fn shot_ids_in(path: &Path) -> Vec<String> {
        let conn = Connection::open(path).unwrap();
        let mut statement = conn.prepare("SELECT id FROM shots ORDER BY id").unwrap();
        let ids = statement
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<Result<Vec<String>, _>>()
            .unwrap();
        drop(statement);
        ids
    }

    // A failed write (here a journal that can't be deleted at commit, as when a sync tool or antivirus holds it) resets
    // SQLite's pager, which moves data_version though nobody else committed: the next edit must not take that for
    // another program's commit. Unix: the project's folder made read-only once the journal is open.
    #[cfg(unix)]
    #[test]
    fn a_failed_write_never_makes_the_next_edit_look_written_elsewhere() {
        use std::os::unix::fs::PermissionsExt;
        let dir = temp_dir("failed-commit");
        let path = dir.join("Pilot.sbd");
        let mut file = new_file(&dir, "Pilot.sbd");
        file.tx(&[statement("INSERT INTO shots VALUES ('1A', 50)", vec![])])
            .unwrap();
        // Root can delete in a read-only folder, so the failure can't be made: nothing to prove there.
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o555)).unwrap();
        let root = fs::write(dir.join("probe"), b"").is_ok();
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o755)).unwrap();
        if root {
            eprintln!("skipped: running as root, a read-only folder doesn't stop a delete");
            let _ = fs::remove_dir_all(&dir);
            return;
        }
        let folder = dir.clone();
        file.mid_tx = Some(Box::new(move |_: &Path| {
            fs::set_permissions(&folder, fs::Permissions::from_mode(0o555)).unwrap();
        }));
        let failed = file
            .tx(&[
                statement("INSERT INTO shots VALUES ('1B', 85)", vec![]),
                statement("INSERT INTO shots VALUES ('1C', 85)", vec![]),
            ])
            .err()
            .unwrap();
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o755)).unwrap();
        assert_ne!(failed, CHANGED_ON_DISK);
        file.tx(&[statement("INSERT INTO shots VALUES ('1D', 35)", vec![])])
            .unwrap();
        drop(file);
        assert_eq!(shot_ids_in(&path), vec!["1A".to_string(), "1D".to_string()]);
        let _ = fs::remove_dir_all(&dir);
    }

    // The same on Windows: the journal held open without sharing it for deletion across the commit, as a sync tool or
    // antivirus scanning it does, so SQLite can't delete it.
    #[cfg(windows)]
    #[test]
    fn a_failed_write_never_makes_the_next_edit_look_written_elsewhere() {
        use std::os::windows::fs::OpenOptionsExt;
        const FILE_SHARE_READ_WRITE: u32 = 0x1 | 0x2;
        let dir = temp_dir("failed-commit");
        let path = dir.join("Pilot.sbd");
        let mut file = new_file(&dir, "Pilot.sbd");
        file.tx(&[statement("INSERT INTO shots VALUES ('1A', 50)", vec![])])
            .unwrap();
        let held = std::sync::Arc::new(Mutex::new(None::<fs::File>));
        let holder = held.clone();
        file.mid_tx = Some(Box::new(move |path: &Path| {
            let journal = PathBuf::from(format!("{}-journal", path.display()));
            let open = fs::OpenOptions::new()
                .read(true)
                .share_mode(FILE_SHARE_READ_WRITE)
                .open(journal)
                .unwrap();
            *holder.lock().unwrap() = Some(open);
        }));
        let failed = file
            .tx(&[
                statement("INSERT INTO shots VALUES ('1B', 85)", vec![]),
                statement("INSERT INTO shots VALUES ('1C', 85)", vec![]),
            ])
            .err()
            .unwrap();
        assert!(held.lock().unwrap().take().is_some());
        assert_ne!(failed, CHANGED_ON_DISK);
        file.tx(&[statement("INSERT INTO shots VALUES ('1D', 35)", vec![])])
            .unwrap();
        drop(file);
        assert_eq!(shot_ids_in(&path), vec!["1A".to_string(), "1D".to_string()]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn refuses_a_compaction_when_another_program_commits_just_before_its_lock() {
        let dir = temp_dir("committed-before-compact");
        let path = dir.join("Pilot.sbd");
        let mut file = new_file(&dir, "Pilot.sbd");
        file.tx(&[statement("INSERT INTO shots VALUES ('1A', 50)", vec![])])
            .unwrap();
        // After the check of size, time and identity, just before compact takes the write lock it compares
        // data_version under.
        file.before_begin = Some(Box::new(|path: &Path| {
            let other = Connection::open(path).unwrap();
            other
                .execute("UPDATE shots SET lens = 35 WHERE id = '1A'", [])
                .unwrap();
        }));
        assert_eq!(file.compact().err().unwrap(), CHANGED_ON_DISK);
        file.before_begin = None;
        assert_eq!(
            file.tx(&[statement("INSERT INTO shots VALUES ('1B', 85)", vec![])])
                .err()
                .unwrap(),
            CHANGED_ON_DISK
        );
        // The lock is given back: another program reads and writes the file again.
        let other = Connection::open(&path).unwrap();
        other
            .execute("UPDATE shots SET lens = 24 WHERE id = '1A'", [])
            .unwrap();
        drop(other);
        drop(file);
        assert_eq!(shot_ids_in(&path), vec!["1A".to_string()]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn holds_the_lock_from_its_check_to_its_vacuum_and_gives_it_back() {
        let dir = temp_dir("compact-unlocks");
        let path = dir.join("Pilot.sbd");
        let journal = dir.join("Pilot.sbd-journal");
        let mut file = new_file(&dir, "Pilot.sbd");
        file.tx(&[statement("INSERT INTO shots VALUES ('1A', 50)", vec![])])
            .unwrap();
        // Just before the VACUUM, after data_version was compared: another program can't commit, refused as busy, but
        // it can still read. The lock held is a reserved one, not an exclusive one, so readers (the MCP server) aren't
        // blocked between the comparison and the VACUUM.
        let refused = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let seen = refused.clone();
        let read = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let seen_read = read.clone();
        file.mid_write = Some(Box::new(move |path: &Path| {
            let other = Connection::open(path).unwrap();
            other.busy_timeout(Duration::ZERO).unwrap();
            let busy = other
                .execute("UPDATE shots SET lens = 35 WHERE id = '1A'", [])
                .err()
                .and_then(|error| error.sqlite_error_code())
                == Some(rusqlite::ErrorCode::DatabaseBusy);
            seen.store(busy, std::sync::atomic::Ordering::SeqCst);
            let counted = other
                .query_row("SELECT count(*) FROM shots", [], |row| row.get::<_, i64>(0))
                .is_ok();
            seen_read.store(counted, std::sync::atomic::Ordering::SeqCst);
        }));
        file.compact().unwrap();
        file.mid_write = None;
        assert!(refused.load(std::sync::atomic::Ordering::SeqCst));
        assert!(read.load(std::sync::atomic::Ordering::SeqCst));
        // No journal left beside the project, as exclusive mode would leave one.
        assert!(!journal.exists());
        // Another connection, waiting on no lock, writes the file; this one then goes on writing.
        let other = Connection::open(&path).unwrap();
        other.busy_timeout(Duration::ZERO).unwrap();
        other
            .execute("UPDATE shots SET lens = 24 WHERE id = '1A'", [])
            .unwrap();
        drop(other);
        assert_eq!(
            file.tx(&[statement("INSERT INTO shots VALUES ('1C', 85)", vec![])])
                .err()
                .unwrap(),
            CHANGED_ON_DISK
        );
        drop(file);
        let mut file = SbdFile::open(&path).unwrap();
        file.tx(&[statement("INSERT INTO shots VALUES ('1B', 85)", vec![])])
            .unwrap();
        drop(file);
        assert_eq!(shot_ids_in(&path), vec!["1A".to_string(), "1B".to_string()]);
        let _ = fs::remove_dir_all(&dir);
    }

    // Windows only: whether the volume keeps file ids is asked there, and only as the project opens.
    #[cfg(windows)]
    #[test]
    fn a_volume_query_that_fails_after_open_refuses_nothing() {
        let dir = temp_dir("volume-query");
        let mut file = new_file(&dir, "Pilot.sbd");
        let identity = file.identity;
        assert!(identity.is_some());
        FAIL_VOLUME_QUERY.with(|fail| fail.set(true));
        let written = file.tx(&[statement("INSERT INTO shots VALUES ('1A', 50)", vec![])]);
        let compacted = file.compact();
        let again = file.tx(&[statement("INSERT INTO shots VALUES ('1B', 85)", vec![])]);
        FAIL_VOLUME_QUERY.with(|fail| fail.set(false));
        written.unwrap();
        compacted.unwrap();
        again.unwrap();
        assert_eq!(file.identity, identity);
        assert!(!file.replaced);
        drop(file);
        let _ = fs::remove_dir_all(&dir);
    }

    // Windows only: a volume query that fails as the project opens leaves that handle without an identity for good, a
    // later query that works included; size and time remain the check, and they refuse nothing.
    #[cfg(windows)]
    #[test]
    fn a_volume_query_that_fails_at_open_leaves_the_handle_without_an_identity() {
        let dir = temp_dir("volume-query-at-open");
        let path = dir.join("Pilot.sbd");
        drop(new_file(&dir, "Pilot.sbd"));
        FAIL_VOLUME_QUERY.with(|fail| fail.set(true));
        let opened = SbdFile::open(&path);
        FAIL_VOLUME_QUERY.with(|fail| fail.set(false));
        let mut file = opened.unwrap();
        assert_eq!(file.identity, None);
        assert_eq!(file.fingerprint.id, None);
        file.tx(&[statement("INSERT INTO shots VALUES ('1A', 50)", vec![])])
            .unwrap();
        file.compact().unwrap();
        file.tx(&[statement("INSERT INTO shots VALUES ('1B', 85)", vec![])])
            .unwrap();
        assert_eq!(file.identity, None);
        assert_eq!(file.fingerprint.id, None);
        assert!(!file.replaced);
        drop(file);
        assert_eq!(shot_ids_in(&path), vec!["1A".to_string(), "1B".to_string()]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn takes_data_version_again_when_it_cant_be_read_after_a_compaction() {
        let dir = temp_dir("version-after-compact");
        let mut file = new_file(&dir, "Pilot.sbd");
        file.tx(&[statement("INSERT INTO shots VALUES ('1A', 50)", vec![])])
            .unwrap();
        // The first re-read fails: the second is kept.
        file.failing_version_reads = 1;
        file.compact().unwrap();
        assert_eq!(file.failing_version_reads, 0);
        assert!(file.data_version.is_some());
        file.tx(&[statement("INSERT INTO shots VALUES ('1B', 85)", vec![])])
            .unwrap();

        // Both fail: left unknown rather than poisoned, and taken at the next write, whose fingerprint matches.
        file.failing_version_reads = 2;
        file.compact().unwrap();
        assert_eq!(file.data_version, None);
        assert!(!file.replaced);
        file.tx(&[statement("INSERT INTO shots VALUES ('1C', 35)", vec![])])
            .unwrap();
        assert!(file.data_version.is_some());
        file.compact().unwrap();
        file.tx(&[statement("DELETE FROM shots WHERE id = '1A'", vec![])])
            .unwrap();
        let rows = file.query("SELECT id FROM shots ORDER BY id", &[]).unwrap();
        assert_eq!(rows.len(), 2);
        drop(file);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_replaced_handle_compacts_nothing_and_leaves_the_new_handles_lock_alone() {
        let dir = temp_dir("replaced-compact-lock");
        let path = dir.join("Bey County.sbd");
        let studio = Machine {
            id: "studio".into(),
            name: "Studio iMac".into(),
        };
        let laptop = Machine {
            id: "laptop".into(),
            name: "Robin's MacBook Pro".into(),
        };
        let mut first = new_file(&dir, "Bey County.sbd");
        first.take_lock(&studio);
        let mut rewrite = fs::OpenOptions::new().append(true).open(&path).unwrap();
        rewrite.write_all(&[0; 4096]).unwrap();
        drop(rewrite);
        assert_eq!(
            first
                .tx(&[statement("INSERT INTO shots VALUES ('4A', 35)", vec![])])
                .err()
                .unwrap(),
            CHANGED_ON_DISK
        );

        let mut second = SbdFile::open(&path).unwrap();
        second.take_lock(&laptop);
        let lock_file = dir.join(".Bey County.sbd.lock");
        let held = fs::read(&lock_file).unwrap();
        // What this proves: a replaced handle's compaction is refused (by `check_unchanged`, before anything else) and
        // leaves the new handle's lock as it was. It can't reach the heartbeat, whose own guard for a replaced handle
        // stays as defence in depth.
        assert_eq!(first.compact().err().unwrap(), CHANGED_ON_DISK);
        assert_eq!(fs::read(&lock_file).unwrap(), held);
        drop(first);
        let holder = lock::holder(&path, &studio, lock::now_ms()).unwrap();
        assert_eq!(holder.computer, "Robin's MacBook Pro");
        drop(second);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn keeps_backups_of_a_synced_project_in_a_local_folder_of_its_own() {
        let dir = temp_dir("local-backups");
        let local = dir.join("app data").join("Backups");
        fs::create_dir_all(dir.join("Dropbox")).unwrap();
        fs::create_dir_all(dir.join("Desk")).unwrap();
        let mut first = new_file(&dir.join("Dropbox"), "Bey County.sbd");
        let mut copy = new_file(&dir.join("Desk"), "Bey County.sbd");

        let first_dir = first.place_backups(Some(&local)).unwrap();
        let copy_dir = copy.place_backups(Some(&local)).unwrap();
        // Same name, different files: separate folders, so pruning one never deletes the other's backups.
        assert_ne!(first_dir, copy_dir);
        assert!(first_dir.starts_with(&local));
        assert!(first_dir
            .file_name()
            .unwrap()
            .to_str()
            .unwrap()
            .starts_with("Bey County "));
        // The same file always gets the same folder.
        assert_eq!(first.place_backups(Some(&local)).unwrap(), first_dir);

        first
            .backup(BackupKind::Scheduled, "Bey County 2026-11-03 09-00.sbd")
            .unwrap();
        assert!(first_dir.join("Bey County 2026-11-03 09-00.sbd").is_file());
        assert_eq!(names(&first), vec!["Bey County 2026-11-03 09-00.sbd"]);
        assert!(copy.backups().unwrap().is_empty());
        first
            .delete_backup("Bey County 2026-11-03 09-00.sbd")
            .unwrap();

        // Back beside the project when the person's setting asks for it.
        assert_eq!(
            first.place_backups(None).unwrap(),
            dir.join("Dropbox").join("Backups")
        );
    }

    #[test]
    fn names_local_backup_folders_the_same_on_every_build() {
        assert_eq!(fnv1a(b""), 0xcbf2_9ce4_8422_2325);
        assert_eq!(fnv1a(b"a"), 0xaf63_dc4c_8601_ec8c);
    }

    #[test]
    fn locks_the_project_while_it_is_open() {
        let dir = temp_dir("lock");
        let laptop = Machine {
            id: "laptop".into(),
            name: "Kevin's MacBook Pro".into(),
        };
        let studio = Machine {
            id: "studio".into(),
            name: "Studio iMac".into(),
        };
        let path = dir.join("Bey County.sbd");
        let mut file = SbdFile::create(&path).unwrap();
        file.take_lock(&studio);
        let holder = lock::holder(&path, &laptop, lock::now_ms()).unwrap();
        assert_eq!(holder.computer, "Studio iMac");
        drop(file);
        assert_eq!(lock::holder(&path, &laptop, lock::now_ms()), None);
    }

    #[test]
    fn copies_a_closed_project_to_a_new_file_and_never_overwrites() {
        let dir = temp_dir("copy");
        let mut file = new_file(&dir, "Bey County 2026-11-02 14-05.sbd");
        file.tx(&[statement(
            "INSERT INTO shots VALUES (?1, ?2)",
            vec![Json::from("4A"), Json::from(85)],
        )])
        .unwrap();
        drop(file);

        let source = dir.join("Bey County 2026-11-02 14-05.sbd");
        let dest = dir.join("Restored.sbd");
        SbdFile::copy(&source, &dest).unwrap();
        let copy = SbdFile::open(&dest).unwrap();
        assert_eq!(
            copy.query("SELECT lens FROM shots", &[]).unwrap()[0]["lens"],
            85
        );

        assert_eq!(
            SbdFile::copy(&source, &dest).err().unwrap(),
            "A file already exists at that path."
        );
        assert!(SbdFile::copy(&source, &dir.join("notes.txt")).is_err());
        assert!(SbdFile::copy(&dir.join("Missing.sbd"), &dir.join("Other.sbd")).is_err());
    }

    /// Open backup and Open a copy (D.6b's additions): the copy is one of the app's drafts, named with keep_copy or
    /// deleted with drop_copy once the page has given it its own file id.
    #[test]
    fn copies_a_closed_project_as_a_draft_it_then_names_or_deletes() {
        let dir = temp_dir("copy-draft");
        drop(new_file(&dir, "Harbor Lights.sbd"));
        let files = OpenFiles::default();
        let source = dir.join("Harbor Lights.sbd");
        let draft = dir.join(".Harbor Lights (from backup) 0a1b2c3d.sbd");
        files.copy(&source, &draft).unwrap();
        let kept = dir.join("Harbor Lights (from backup).sbd");
        files.keep_copy(&draft, &kept).unwrap();
        assert!(kept.is_file());
        assert!(!draft.exists());
        let second = dir.join(".Harbor Lights (copy) 0a1b2c3e.sbd");
        files.copy(&source, &second).unwrap();
        files.drop_copy(&second).unwrap();
        assert!(!second.exists());
        // Never over a file there, and nothing it didn't copy is a draft.
        assert_eq!(
            files.copy(&source, &kept).err().unwrap(),
            "A file already exists at that path."
        );
        assert!(files.drop_copy(&kept).is_err());
        assert!(kept.is_file());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn copies_an_open_project_through_its_own_connection_and_never_overwrites() {
        let dir = temp_dir("save-copy");
        let files = OpenFiles::default();
        let handle = files.add(new_file(&dir, "Bey County.sbd")).unwrap();
        let edit = |lens: i64| {
            files.with(handle, |file| {
                file.tx(&[statement(
                    "INSERT INTO shots VALUES (?1, ?2)",
                    vec![Json::from(format!("4-{lens}")), Json::from(lens)],
                )])
            })
        };
        edit(35).unwrap();
        let draft = dir.join(".Bey County (Board sent to client) 0a1b2c3d.sbd");
        files.save_copy(handle, &draft).unwrap();
        // Made through the project's own connection, so it holds no lock of its own: edits go on as before, and the
        // copy has only what was there when it was made.
        edit(50).unwrap();
        let copy = SbdFile::open(&draft).unwrap();
        assert_eq!(copy.query("SELECT lens FROM shots", &[]).unwrap().len(), 1);
        drop(copy);

        assert_eq!(
            files.save_copy(handle, &draft).err().unwrap(),
            "A file already exists at that path."
        );
        // The refusal left the draft that was there as it was.
        let copy = SbdFile::open(&draft).unwrap();
        assert_eq!(copy.query("SELECT lens FROM shots", &[]).unwrap().len(), 1);
        assert!(files.save_copy(handle, &dir.join("notes.txt")).is_err());
    }

    #[test]
    fn copies_nothing_once_something_else_has_rewritten_the_open_file() {
        let dir = temp_dir("save-copy-changed");
        let mut file = new_file(&dir, "Pilot.sbd");
        let mut other = fs::OpenOptions::new()
            .append(true)
            .open(dir.join("Pilot.sbd"))
            .unwrap();
        other.write_all(&[0; 4096]).unwrap();
        drop(other);
        let dest = dir.join("Pilot (Locked for shoot).sbd");
        assert_eq!(file.save_copy(&dest).err().unwrap(), CHANGED_ON_DISK);
        assert!(!dest.exists());
    }

    #[test]
    fn renames_or_deletes_only_its_own_closed_drafts() {
        let dir = temp_dir("drafts");
        let files = OpenFiles::default();
        let handle = files.add(new_file(&dir, "Bey County.sbd")).unwrap();
        let draft = dir.join(".Bey County (Board) 0a1b2c3d.sbd");
        let dest = dir.join("Bey County (Board).sbd");
        let not_ours = "That isn't a copy Storiiboard is making.";

        // The project itself, or any other file, can never be renamed or deleted this way.
        let project = dir.join("Bey County.sbd");
        assert_eq!(files.drop_copy(&project).err().unwrap(), not_ours);
        assert_eq!(files.keep_copy(&project, &dest).err().unwrap(), not_ours);
        assert!(project.exists());

        files.save_copy(handle, &draft).unwrap();
        let open = files.add(SbdFile::open(&draft).unwrap()).unwrap();
        assert_eq!(
            files.keep_copy(&draft, &dest).err().unwrap(),
            "That copy is still open."
        );
        assert_eq!(
            files.drop_copy(&draft).err().unwrap(),
            "That copy is still open."
        );
        files.0.lock().unwrap().open.remove(&open);

        // A name already taken is refused, and both files stay as they were.
        fs::write(&dest, b"someone else's file").unwrap();
        assert_eq!(
            files.keep_copy(&draft, &dest).err().unwrap(),
            "A file already exists at that path."
        );
        assert_eq!(fs::read(&dest).unwrap(), b"someone else's file");
        let other = dir.join("Bey County (Board 2).sbd");
        files.keep_copy(&draft, &other).unwrap();
        assert!(!draft.exists());
        assert!(SbdFile::open(&other).is_ok());
        // Once kept, it's a project like any other, no longer a draft to rename or delete.
        assert_eq!(files.drop_copy(&other).err().unwrap(), not_ours);
        assert_eq!(files.drop_copy(&draft).err().unwrap(), not_ours);

        let failed = dir.join(".Bey County (Board) 9f8e7d6c.sbd");
        files.save_copy(handle, &failed).unwrap();
        files.drop_copy(&failed).unwrap();
        assert!(!failed.exists());
        assert!(other.exists());
    }

    #[cfg(windows)]
    #[test]
    fn hides_a_draft_on_windows_until_it_is_kept() {
        use std::os::windows::fs::MetadataExt;
        let hidden = |path: &Path| {
            fs::metadata(path).unwrap().file_attributes() & FILE_ATTRIBUTE_HIDDEN != 0
        };
        let dir = temp_dir("drafts-hidden");
        let files = OpenFiles::default();
        let handle = files.add(new_file(&dir, "Bey County.sbd")).unwrap();
        let draft = dir.join(".Bey County (Board sent to client) 0a1b2c3d.sbd");
        files.save_copy(handle, &draft).unwrap();
        // Hidden while it's made and restored: one a crash leaves behind stays out of Explorer.
        assert!(hidden(&draft));
        // It still opens and takes writes as the restore needs, hidden as it is.
        let mut copy = SbdFile::open(&draft).unwrap();
        copy.tx(&[statement(
            "INSERT INTO shots VALUES (?1, ?2)",
            vec![Json::from("4A"), Json::from(35)],
        )])
        .unwrap();
        drop(copy);
        assert!(hidden(&draft));
        // Kept under the version's name, it's shown like any project.
        let kept = dir.join("Bey County (Board sent to client).sbd");
        files.keep_copy(&draft, &kept).unwrap();
        assert!(!hidden(&kept));
        assert!(SbdFile::open(&kept).is_ok());
        // The project itself was never hidden.
        assert!(!hidden(&dir.join("Bey County.sbd")));
    }

    #[test]
    fn open_refuses_a_file_that_isnt_sqlite() {
        let dir = temp_dir("not-db");
        let path = dir.join("Fake.sbd");
        fs::write(
            &path,
            "this is not a database, just some text that is long enough",
        )
        .unwrap();
        let error = SbdFile::open(&path).err().unwrap();
        assert_eq!(error, "This file isn't a Storiiboard project.");
    }

    /// A received file with a schema object the app never makes (S1.2), added behind the app's back.
    fn project_holding(dir: &Path, name: &str, sql: &str) -> PathBuf {
        let path = new_file_path(dir, name);
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch(sql).unwrap();
        drop(conn);
        path
    }

    #[test]
    fn a_project_holding_a_trigger_is_refused() {
        let dir = temp_dir("trigger");
        let path = project_holding(
            &dir,
            "Harbor Lights.sbd",
            "CREATE TABLE seen (id TEXT);
             CREATE TRIGGER copy_shots AFTER INSERT ON shots BEGIN INSERT INTO seen VALUES (new.id); END;",
        );
        let error = SbdFile::open(&path).err().unwrap();
        assert_eq!(error, "This file isn't a Storiiboard project.");
    }

    #[test]
    fn a_project_holding_a_view_is_refused() {
        let dir = temp_dir("view");
        let path = project_holding(
            &dir,
            "Harbor Lights.sbd",
            "CREATE VIEW wide_shots AS SELECT id FROM shots WHERE lens < 35;",
        );
        let error = SbdFile::open(&path).err().unwrap();
        assert_eq!(error, "This file isn't a Storiiboard project.");
    }

    /// SQLite compares a schema row's type ignoring case when it loads the file (it re-parses `sql`), so a row whose type
    /// was rewritten in another case still works: the check must not be fooled by it.
    fn retyped(path: &Path, name: &str, new_type: &str) {
        let conn = Connection::open(path).unwrap();
        conn.execute_batch("PRAGMA writable_schema = ON;").unwrap();
        conn.execute(
            "UPDATE sqlite_master SET type = ?1 WHERE name = ?2",
            [new_type, name],
        )
        .unwrap();
        drop(conn);
    }

    #[test]
    fn a_project_holding_a_trigger_retyped_in_capitals_is_refused() {
        let dir = temp_dir("trigger-retyped");
        let path = project_holding(
            &dir,
            "Harbor Lights.sbd",
            "CREATE TABLE seen (id TEXT);
             CREATE TRIGGER copy_shots AFTER INSERT ON shots BEGIN INSERT INTO seen VALUES (new.id); END;",
        );
        retyped(&path, "copy_shots", "TRIGGER");
        let error = SbdFile::open(&path).err().unwrap();
        assert_eq!(error, "This file isn't a Storiiboard project.");
    }

    #[test]
    fn a_project_holding_a_view_retyped_in_another_case_is_refused() {
        let dir = temp_dir("view-retyped");
        let path = project_holding(
            &dir,
            "Harbor Lights.sbd",
            "CREATE VIEW wide_shots AS SELECT id FROM shots WHERE lens < 35;",
        );
        retyped(&path, "wide_shots", "View");
        let error = SbdFile::open(&path).err().unwrap();
        assert_eq!(error, "This file isn't a Storiiboard project.");
    }

    #[test]
    fn a_project_is_opened_with_untrusted_schema() {
        let dir = temp_dir("trusted-schema");
        let file = new_file(&dir, "Harbor Lights.sbd");
        let row = file.query("PRAGMA trusted_schema", &[]).unwrap().remove(0);
        assert_eq!(row["trusted_schema"], 0);
    }

    #[test]
    fn sets_the_journal_and_sync_modes() {
        let dir = temp_dir("pragmas");
        let file = new_file(&dir, "Pragmas.sbd");
        let row = |sql: &str| file.query(sql, &[]).unwrap().remove(0);
        assert_eq!(row("PRAGMA journal_mode")["journal_mode"], "delete");
        assert_eq!(row("PRAGMA synchronous")["synchronous"], 2);
        assert_eq!(row("PRAGMA foreign_keys")["foreign_keys"], 1);
        assert_eq!(row("PRAGMA secure_delete")["secure_delete"], 1);
    }

    #[test]
    fn a_batch_lands_whole_or_not_at_all() {
        let dir = temp_dir("tx");
        let mut file = new_file(&dir, "Tx.sbd");
        let insert = "INSERT INTO shots (id, lens) VALUES (?, ?)";
        file.tx(&[statement(insert, vec!["1A".into(), 35.into()])])
            .unwrap();
        let failed = file.tx(&[
            statement(insert, vec!["1B".into(), 50.into()]),
            statement(insert, vec!["1A".into(), 85.into()]),
        ]);
        assert!(failed.is_err(), "the duplicate id fails the batch");
        let rows = file
            .query("SELECT id, lens FROM shots ORDER BY id", &[])
            .unwrap();
        assert_eq!(rows.len(), 1, "1B rolled back with the failed batch");
        assert_eq!(rows[0]["id"], "1A");
        assert_eq!(rows[0]["lens"], 35);
    }

    #[test]
    fn maps_values_both_ways() {
        let dir = temp_dir("values");
        let file = new_file(&dir, "Values.sbd");
        let rows = file
            .query(
                "SELECT ? AS n, ? AS f, ? AS t, ? AS z, ? AS b",
                &[
                    42.into(),
                    2.8.into(),
                    "T2.8".into(),
                    Json::Null,
                    true.into(),
                ],
            )
            .unwrap();
        assert_eq!(
            Json::Object(rows[0].clone()),
            serde_json::json!({"n": 42, "f": 2.8, "t": "T2.8", "z": null, "b": 1})
        );
        assert!(file
            .query("SELECT ?", &[serde_json::json!({"lens": 35})])
            .is_err());
        assert!(
            file.query("SELECT x'00'", &[]).is_err(),
            "no raw bytes until schema 2"
        );
    }

    #[test]
    fn backs_up_only_under_this_projects_own_names() {
        let dir = temp_dir("backup");
        let mut file = new_file(&dir, "Bey County.sbd");
        file.tx(&[statement("INSERT INTO shots VALUES ('1A', 35)", vec![])])
            .unwrap();

        let dest = file
            .backup(BackupKind::Scheduled, "Bey County 2026-11-02 14-05.sbd")
            .unwrap();
        assert_eq!(
            dest,
            dir.join("Backups").join("Bey County 2026-11-02 14-05.sbd")
        );
        let copy = SbdFile::open(&dest).unwrap();
        assert_eq!(
            copy.query("SELECT lens FROM shots", &[]).unwrap()[0]["lens"],
            35
        );
        assert!(
            file.backup(BackupKind::Scheduled, "Bey County 2026-11-02 14-05.sbd")
                .is_err(),
            "no overwrite"
        );

        for bad in [
            "Other 2026-11-02 14-05.sbd",
            "Bey County 2026-11-02.sbd",
            "../Bey County 2026-11-02 14-05.sbd",
        ] {
            assert!(file.backup(BackupKind::Scheduled, bad).is_err(), "{bad}");
        }
        let migration = file
            .backup(
                BackupKind::Migration,
                "Bey County.sbd.bak-v1-2026-11-02 14-05",
            )
            .unwrap();
        assert_eq!(
            migration,
            dir.join("Bey County.sbd.bak-v1-2026-11-02 14-05")
        );
        assert!(file
            .backup(BackupKind::Migration, "Bey County.sbd.bak-2026-11-02 14-05")
            .is_err());
    }

    /// A file of about `megabytes` MB, so a full copy of it takes more than one step.
    fn large_file(dir: &Path, name: &str, megabytes: usize) -> SbdFile {
        let mut file = new_file(dir, name);
        let picture: Vec<u8> = (0..1_000_000_u32).map(|i| (i % 251) as u8).collect();
        file.tx(&[statement(
            "CREATE TABLE pictures (id INTEGER PRIMARY KEY, bytes BLOB)",
            vec![],
        )])
        .unwrap();
        let rows: Vec<Bound> = (0..megabytes)
            .map(|_| {
                (
                    "INSERT INTO pictures (bytes) VALUES (?)".to_string(),
                    vec![Value::Blob(picture.clone())],
                )
            })
            .collect();
        file.tx_values(&rows).unwrap();
        file
    }

    #[test]
    fn makes_a_full_copy_a_step_at_a_time_and_keeps_edits_made_between_steps() {
        let dir = temp_dir("steps");
        let mut file = large_file(&dir, "Bey.sbd", 12);
        let name = "Bey 2026-11-03 09-00.sbd";
        let dest = dir.join("Backups").join(name);
        assert_eq!(
            file.start_backup(BackupKind::Scheduled, name, false)
                .unwrap(),
            None
        );
        assert!(file
            .start_backup(BackupKind::Scheduled, "Bey 2026-11-03 09-05.sbd", false)
            .is_err());
        assert!(file.step_backup().unwrap().is_none());
        // Mid-copy: written under its partial name, so it isn't a backup yet.
        assert!(backup::partial_path(&dest).exists());
        assert!(names(&file).is_empty());
        file.tx(&[statement("INSERT INTO shots VALUES ('1B', 50)", vec![])])
            .unwrap();
        let done = loop {
            if let Some(partial) = file.step_backup().unwrap() {
                break partial;
            }
        };
        assert!(names(&file).is_empty(), "not a backup until it's saved");
        assert_eq!(done.save().unwrap(), dest);
        assert!(!backup::partial_path(&dest).exists());
        assert_eq!(names(&file), [name]);
        let backup = file.backups().unwrap().remove(0);
        assert!(backup.bytes > 12_000_000, "a full copy counts in full");

        let copy = SbdFile::open(&dest).unwrap();
        assert_eq!(
            copy.query("PRAGMA integrity_check", &[]).unwrap()[0]["integrity_check"],
            "ok"
        );
        assert_eq!(
            copy.query("SELECT lens FROM shots WHERE id = '1B'", &[])
                .unwrap()[0]["lens"],
            50,
            "the edit made between steps is in the copy"
        );
        assert!(file.step_backup().is_err(), "nothing left to step");
    }

    #[test]
    fn deletes_a_copy_cut_off_by_closing_the_project_or_by_a_sync() {
        let dir = temp_dir("cut-off");
        let mut file = large_file(&dir, "Bey.sbd", 6);
        let partial = backup::partial_path(&dir.join("Backups").join("Bey 2026-11-03 09-00.sbd"));
        file.start_backup(BackupKind::Scheduled, "Bey 2026-11-03 09-00.sbd", false)
            .unwrap();
        file.step_backup().unwrap();
        assert!(partial.exists());
        drop(file);
        assert!(!partial.exists(), "closing mid-copy leaves nothing behind");

        // Something else rewriting the file mid-copy, as a sync can on every system (in place, so Windows allows it).
        let mut file = SbdFile::open(&dir.join("Bey.sbd")).unwrap();
        file.start_backup(BackupKind::Scheduled, "Bey 2026-11-03 09-01.sbd", false)
            .unwrap();
        file.step_backup().unwrap();
        let mut other = fs::OpenOptions::new()
            .append(true)
            .open(dir.join("Bey.sbd"))
            .unwrap();
        other.write_all(&[0; 4096]).unwrap();
        drop(other);
        assert_eq!(file.step_backup().err().unwrap(), CHANGED_ON_DISK);
        assert!(
            !backup::partial_path(&dir.join("Backups").join("Bey 2026-11-03 09-01.sbd")).exists()
        );
        assert!(names(&file).is_empty());
    }

    #[test]
    fn never_starts_over_a_partial_still_being_written() {
        let dir = temp_dir("in-use");
        let mut file = large_file(&dir, "Bey.sbd", 1);
        let backups = dir.join("Backups");
        fs::create_dir_all(&backups).unwrap();
        // A finished copy from before a close and reopen, still syncing under its partial name.
        let syncing = backups.join("Bey 2026-11-03 09-00.sbd.partial");
        fs::write(&syncing, "still syncing").unwrap();
        assert_eq!(
            file.start_backup(BackupKind::Scheduled, "Bey 2026-11-03 09-00.sbd", false)
                .err()
                .unwrap(),
            "A backup with that name is still being written."
        );
        assert_eq!(fs::read_to_string(&syncing).unwrap(), "still syncing");
    }

    #[test]
    fn deletes_leftover_copies_of_its_own_and_nothing_else() {
        let dir = temp_dir("leftovers");
        let mut file = large_file(&dir, "Bey.sbd", 1);
        let backups = dir.join("Backups");
        fs::create_dir_all(&backups).unwrap();
        // Left an hour ago; written just now, a partial could still be one being synced, so it would stay.
        let cut_off = |path: PathBuf| {
            fs::write(&path, "cut off").unwrap();
            fs::OpenOptions::new()
                .write(true)
                .open(&path)
                .unwrap()
                .set_modified(SystemTime::now() - Duration::from_secs(3600))
                .unwrap();
        };
        for name in [
            "Bey 2026-11-02 09-00.sbd.partial",
            "Bey County 2026-11-02 09-00.sbd.partial",
            "notes.partial",
        ] {
            cut_off(backups.join(name));
        }
        cut_off(dir.join("Bey.sbd.bak-v1-2026-11-02 09-00.partial"));
        fs::write(
            backups.join("Bey 2026-11-02 10-00.sbd.partial"),
            "still syncing",
        )
        .unwrap();
        file.backup(BackupKind::Scheduled, "Bey 2026-11-03 09-00.sbd")
            .unwrap();
        assert!(!backups.join("Bey 2026-11-02 09-00.sbd.partial").exists());
        // A scheduled backup clears a migration's leftover too.
        assert!(!dir.join("Bey.sbd.bak-v1-2026-11-02 09-00.partial").exists());
        assert!(backups.join("Bey 2026-11-02 10-00.sbd.partial").exists());
        // Another project's and an unrelated file stay.
        assert!(backups
            .join("Bey County 2026-11-02 09-00.sbd.partial")
            .exists());
        assert!(backups.join("notes.partial").exists());
    }

    /// A project on an exFAT drive, as on a shuttle SSD: no clones, no exclusive rename, no private sizes. Its backup
    /// is a full copy that still lands under its name and counts in full. Needs hdiutil; skipped without it.
    #[cfg(target_os = "macos")]
    #[test]
    fn backs_up_in_full_on_an_exfat_drive() {
        use std::process::Command;
        let dir = temp_dir("exfat");
        let image = dir.join("shuttle.dmg");
        let mount = dir.join("Shuttle");
        let made = Command::new("hdiutil")
            .args([
                "create", "-size", "40m", "-fs", "ExFAT", "-volname", "Shuttle", "-quiet",
            ])
            .arg(&image)
            .status()
            .is_ok_and(|status| status.success());
        let attached = made
            && Command::new("hdiutil")
                .args(["attach", "-nobrowse", "-quiet", "-mountpoint"])
                .arg(&mount)
                .arg(&image)
                .status()
                .is_ok_and(|status| status.success());
        if !attached {
            eprintln!("hdiutil couldn't make an exFAT image here; skipped");
            let _ = fs::remove_dir_all(&dir);
            return;
        }
        let result = std::panic::catch_unwind(|| {
            let files = OpenFiles::default();
            let handle = files.add(large_file(&mount, "Bey.sbd", 4)).unwrap();
            let cloned = back_up(
                &files,
                handle,
                BackupKind::Scheduled,
                "Bey 2026-11-03 09-00.sbd",
                true,
            )
            .unwrap();
            assert!(!cloned, "exFAT can't clone");
            let listed = files.with(handle, |file| file.backups()).unwrap();
            assert_eq!(listed.len(), 1);
            assert!(
                listed[0].bytes > 4_000_000,
                "counted in full: {}",
                listed[0].bytes
            );
            let copy =
                SbdFile::open(&mount.join("Backups").join("Bey 2026-11-03 09-00.sbd")).unwrap();
            assert_eq!(
                copy.query("PRAGMA integrity_check", &[]).unwrap()[0]["integrity_check"],
                "ok"
            );
        });
        let _ = Command::new("hdiutil")
            .args(["detach", "-quiet", "-force"])
            .arg(&mount)
            .status();
        let _ = fs::remove_dir_all(&dir);
        if let Err(panic) = result {
            std::panic::resume_unwind(panic);
        }
    }

    #[test]
    fn copies_rather_than_clones_a_file_with_a_journal_beside_it() {
        let dir = temp_dir("journal");
        let mut file = large_file(&dir, "Bey.sbd", 1);
        // Left by a write that didn't finish. Empty, so SQLite has nothing to roll back here.
        fs::write(dir.join("Bey.sbd-journal"), "").unwrap();
        assert!(file
            .start_backup(BackupKind::Scheduled, "Bey 2026-11-03 09-00.sbd", true)
            .unwrap()
            .is_none());
        let done = loop {
            if let Some(partial) = file.step_backup().unwrap() {
                break partial.save().unwrap();
            }
        };
        assert_eq!(
            SbdFile::open(&done)
                .unwrap()
                .query("PRAGMA integrity_check", &[])
                .unwrap()[0]["integrity_check"],
            "ok"
        );
    }

    #[test]
    fn stops_a_copy_another_program_keeps_busy() {
        let dir = temp_dir("busy");
        let mut file = large_file(&dir, "Bey.sbd", 6);
        file.start_backup(BackupKind::Scheduled, "Bey 2026-11-03 09-00.sbd", false)
            .unwrap();
        file.step_backup().unwrap();
        if let Some(copying) = file.copying.as_mut() {
            copying.set_busy_limit(Duration::from_millis(500));
        }
        // Another program holds the file for writing and doesn't let go.
        let other = Connection::open(dir.join("Bey.sbd")).unwrap();
        other.execute_batch("BEGIN EXCLUSIVE").unwrap();
        let started = std::time::Instant::now();
        let error = loop {
            match file.step_backup() {
                Ok(None) => {}
                Ok(Some(_)) => panic!("finished while the file was held"),
                Err(error) => break error,
            }
        };
        assert_eq!(
            error,
            "Another program is using the project file, so the backup stopped."
        );
        // It gave up on time, never waiting out SQLite's five-second busy timeout in a step.
        assert!(
            started.elapsed() < Duration::from_secs(4),
            "{:?}",
            started.elapsed()
        );
        other.execute_batch("ROLLBACK").unwrap();
        assert!(names(&file).is_empty());
        assert!(
            !backup::partial_path(&dir.join("Backups").join("Bey 2026-11-03 09-00.sbd")).exists()
        );
    }

    /// How long a held step waits at its gate before going on by itself: only so a broken test can't hang the run.
    const GATE: Duration = Duration::from_secs(30);
    /// How long a test waits for what must happen while a step is held: well under GATE.
    const WAIT: Duration = Duration::from_secs(3);

    fn studio() -> Machine {
        Machine {
            id: "studio-id".into(),
            name: "Studio".into(),
        }
    }

    /// Holds the next backup step of `handle` at a gate, under its file's lock, as a stalled network share would hold
    /// it. The first receiver hears when a step is there; dropping the sender opens the gate for that step and every
    /// later one.
    fn hold_steps(
        files: &OpenFiles,
        handle: u32,
    ) -> (std::sync::mpsc::Receiver<()>, std::sync::mpsc::Sender<()>) {
        let (at_gate, entered) = std::sync::mpsc::channel();
        let (open, opened) = std::sync::mpsc::channel::<()>();
        files
            .with(handle, |file| {
                file.mid_step = Some(Box::new(move |_: &Path| {
                    let _ = at_gate.send(());
                    let _ = opened.recv_timeout(GATE);
                }));
                Ok(())
            })
            .unwrap();
        (entered, open)
    }

    fn edit_and_read(files: &OpenFiles, handle: u32, id: &str) -> Result<usize, String> {
        files.with(handle, |file| {
            file.tx(&[statement(
                "INSERT INTO shots VALUES (?1, 35)",
                vec![Json::from(id)],
            )])?;
            Ok(file.query("SELECT id FROM shots", &[])?.len())
        })
    }

    /// Whether `handle` is still in the open files' map, read without its file's lock.
    fn listed(files: &OpenFiles, handle: u32) -> bool {
        files.0.lock().unwrap().open.contains_key(&handle)
    }

    /// Waits until the close of `handle` has taken its entry out of the map, so what follows runs with the close
    /// waiting on the file's own lock.
    fn wait_until_unlisted(files: &OpenFiles, handle: u32) {
        let deadline = std::time::Instant::now() + WAIT;
        while listed(files, handle) {
            assert!(
                std::time::Instant::now() < deadline,
                "the close never took the entry out"
            );
            std::thread::yield_now();
        }
    }

    #[test]
    fn a_copy_step_held_on_one_file_never_holds_an_edit_or_a_query_on_another() {
        let dir = temp_dir("held-step");
        let files = OpenFiles::default();
        let held = files.add(new_file(&dir, "Bey.sbd")).unwrap();
        let other = files.add(new_file(&dir, "Harbor Lights.sbd")).unwrap();
        let (entered, open) = hold_steps(&files, held);
        let files = &files;
        std::thread::scope(|scope| {
            let backup = scope.spawn(move || {
                back_up(
                    files,
                    held,
                    BackupKind::Scheduled,
                    "Bey 2026-11-03 09-00.sbd",
                    false,
                )
            });
            entered
                .recv_timeout(WAIT)
                .expect("the step reached the gate");
            let (said, answer) = std::sync::mpsc::channel();
            scope.spawn(move || {
                let _ = said.send(edit_and_read(files, other, "4A"));
            });
            let answered = answer.recv_timeout(WAIT);
            drop(open);
            assert_eq!(
                answered.expect("the other project's edit waited for the held step"),
                Ok(1)
            );
            assert!(!backup.join().unwrap().unwrap());
        });
        // The held project's own edits go on once its step let go.
        assert_eq!(edit_and_read(files, held, "1A"), Ok(1));
    }

    #[test]
    fn closing_a_file_while_its_copy_step_is_held_ends_cleanly() {
        let dir = temp_dir("close-held");
        let files = OpenFiles::default();
        let held = files
            .admit(
                SbdFile::open(&new_file_path(&dir, "Bey.sbd")).unwrap(),
                &studio(),
            )
            .unwrap();
        let other = files.add(new_file(&dir, "Harbor Lights.sbd")).unwrap();
        let lock_file = lock::lock_path(&file_key(&dir.join("Bey.sbd"))).unwrap();
        assert!(lock_file.exists());
        let (entered, open) = hold_steps(&files, held);
        let files = &files;
        std::thread::scope(|scope| {
            let backup = scope.spawn(move || {
                back_up(
                    files,
                    held,
                    BackupKind::Scheduled,
                    "Bey 2026-11-03 09-00.sbd",
                    false,
                )
            });
            entered
                .recv_timeout(WAIT)
                .expect("the step reached the gate");
            let (said, closed) = std::sync::mpsc::channel();
            scope.spawn(move || {
                let _ = said.send(files.close(held));
            });
            // The close has the entry out of the map and waits on this file alone: the handle reads as closed, and
            // another project's edit doesn't wait.
            wait_until_unlisted(files, held);
            assert_eq!(
                files.with(held, |_| Ok(())).err().unwrap(),
                "That project isn't open."
            );
            assert_eq!(edit_and_read(files, other, "4A"), Ok(1));
            drop(open);
            assert_eq!(closed.recv_timeout(WAIT).expect("the close ended"), Ok(()));
            // The step finished on its own file, or the next one found it closed: either way, no panic and no hang.
            match backup.join().unwrap() {
                Ok(cloned) => assert!(!cloned),
                Err(error) => assert_eq!(error, "That project isn't open."),
            }
        });
        // Closed by the time close returned: its lock file is gone.
        assert!(!lock_file.exists());
        assert_eq!(edit_and_read(files, other, "4B"), Ok(2));
    }

    #[test]
    fn a_switch_while_the_old_projects_last_hand_backup_runs_ends_cleanly_for_both() {
        // #244 round 3: Ctrl+S, then a switch: the old project's last hand backup runs beside the new project.
        let dir = temp_dir("switch-held");
        let files = OpenFiles::default();
        let old = files
            .admit(
                SbdFile::open(&new_file_path(&dir, "Bey.sbd")).unwrap(),
                &studio(),
            )
            .unwrap();
        let (entered, open) = hold_steps(&files, old);
        let new_path = new_file_path(&dir, "Harbor Lights.sbd");
        let files = &files;
        std::thread::scope(|scope| {
            let last_backup = scope.spawn(move || {
                back_up(
                    files,
                    old,
                    BackupKind::Scheduled,
                    "Bey 2026-11-03 09-00.sbd",
                    false,
                )
            });
            entered
                .recv_timeout(WAIT)
                .expect("the step reached the gate");
            // The new project opens, takes its lock and is edited while the old one's step is held.
            let (said, answer) = std::sync::mpsc::channel();
            let opening = new_path.clone();
            scope.spawn(move || {
                let opened = SbdFile::open(&opening).and_then(|file| files.admit(file, &studio()));
                let edited = opened.and_then(|handle| {
                    edit_and_read(files, handle, "4A").map(|count| (handle, count))
                });
                let _ = said.send(edited);
            });
            let (new, count) = answer
                .recv_timeout(WAIT)
                .expect("the new project waited for the old one's step")
                .unwrap();
            assert_eq!(count, 1);
            // The old one closes once the new one is on screen, its step still held.
            let (said, closed) = std::sync::mpsc::channel();
            scope.spawn(move || {
                let _ = said.send(files.close(old));
            });
            wait_until_unlisted(files, old);
            drop(open);
            assert_eq!(
                closed.recv_timeout(WAIT).expect("the old close ended"),
                Ok(())
            );
            match last_backup.join().unwrap() {
                Ok(cloned) => assert!(!cloned),
                Err(error) => assert_eq!(error, "That project isn't open."),
            }
            assert_eq!(edit_and_read(files, new, "4B"), Ok(2));
            assert!(lock::lock_path(&file_key(&new_path)).unwrap().exists());
        });
        assert!(!lock::lock_path(&file_key(&dir.join("Bey.sbd")))
            .unwrap()
            .exists());
    }

    #[test]
    fn quitting_with_a_copy_step_held_never_waits_for_it() {
        let dir = temp_dir("quit-held");
        let files = OpenFiles::default();
        // Quit waits for a held step up to its limit, never past it: a limit well under WAIT here.
        files.quit_within(SHORT_QUIT);
        let held = files.add(new_file(&dir, "Bey.sbd")).unwrap();
        files.add(new_file(&dir, "Harbor Lights.sbd")).unwrap();
        let (entered, open) = hold_steps(&files, held);
        let files = &files;
        std::thread::scope(|scope| {
            let backup = scope.spawn(move || {
                back_up(
                    files,
                    held,
                    BackupKind::Scheduled,
                    "Bey 2026-11-03 09-00.sbd",
                    false,
                )
            });
            entered
                .recv_timeout(WAIT)
                .expect("the step reached the gate");
            let (said, quit) = std::sync::mpsc::channel();
            scope.spawn(move || {
                files.close_all();
                let _ = said.send(());
            });
            let quit = quit.recv_timeout(WAIT);
            drop(open);
            quit.expect("close_all waited for the held step");
            assert!(files.0.lock().unwrap().open.is_empty());
            match backup.join().unwrap() {
                Ok(cloned) => assert!(!cloned),
                Err(error) => assert_eq!(error, "That project isn't open."),
            }
        });
    }

    #[test]
    fn the_same_file_by_three_spellings_opens_once() {
        let dir = temp_dir("spellings");
        let path = new_file_path(&dir, "Bey County.sbd");
        fs::create_dir_all(dir.join("Scouting")).unwrap();
        let mut spellings = vec![
            dir.join(".").join("Bey County.sbd"),
            dir.join("Scouting").join("..").join("Bey County.sbd"),
        ];
        // Windows compares names in any case, as NTFS does.
        if cfg!(windows) {
            spellings.push(dir.join("BEY COUNTY.SBD"));
        }
        for spelling in &spellings {
            assert_eq!(file_key(spelling), file_key(&path), "{spelling:?}");
        }
        assert_ne!(
            file_key(&path),
            file_key(&new_file_path(&dir, "Harbor Lights.sbd"))
        );

        let files = OpenFiles::default();
        let first = files
            .admit(SbdFile::open(&path).unwrap(), &studio())
            .unwrap();
        let lock_file = lock::lock_path(&file_key(&path)).unwrap();
        let session = fs::read_to_string(&lock_file).unwrap();
        for spelling in &spellings {
            assert_eq!(
                files
                    .admit(SbdFile::open(spelling).unwrap(), &studio())
                    .err()
                    .unwrap(),
                ALREADY_OPEN,
                "{spelling:?}"
            );
        }
        // One entry, and the first open's lock as it was: a refused open never wrote its own.
        assert_eq!(files.0.lock().unwrap().open.len(), 1);
        assert_eq!(fs::read_to_string(&lock_file).unwrap(), session);
        // Once closed, any spelling opens it again.
        files.close(first).unwrap();
        let again = files
            .admit(SbdFile::open(&spellings[1]).unwrap(), &studio())
            .unwrap();
        assert_ne!(again, first);
        files.close(again).unwrap();
    }

    #[test]
    fn a_replaced_handle_gives_way_to_the_reopen_of_its_path() {
        let dir = temp_dir("gives-way");
        let path = new_file_path(&dir, "Bey County.sbd");
        let files = OpenFiles::default();
        let old = files
            .admit(SbdFile::open(&path).unwrap(), &studio())
            .unwrap();
        // While it's live, the path is its own.
        assert_eq!(
            files
                .admit(SbdFile::open(&path).unwrap(), &studio())
                .err()
                .unwrap(),
            ALREADY_OPEN
        );
        // Another program commits to the file between the write's check and the write: refused, and poisoned.
        files
            .with(old, |file| {
                let mut once = true;
                file.mid_write = Some(Box::new(move |path: &Path| {
                    if std::mem::take(&mut once) {
                        Connection::open(path)
                            .unwrap()
                            .execute_batch("INSERT INTO shots VALUES ('9Z', 85)")
                            .unwrap();
                    }
                }));
                Ok(())
            })
            .unwrap();
        assert_eq!(
            edit_and_read(&files, old, "4A").err().unwrap(),
            CHANGED_ON_DISK
        );
        // The page reopens the same path while the old handle is still open: a new handle, which writes.
        let reopened = files
            .admit(SbdFile::open(&path).unwrap(), &studio())
            .unwrap();
        assert_ne!(reopened, old);
        assert_eq!(edit_and_read(&files, reopened, "4B"), Ok(2));
        assert_eq!(
            edit_and_read(&files, old, "4C").err().unwrap(),
            CHANGED_ON_DISK
        );
        // A second reopen while the new one is live is refused again: only a replaced handle gives way.
        assert_eq!(
            files
                .admit(SbdFile::open(&path).unwrap(), &studio())
                .err()
                .unwrap(),
            ALREADY_OPEN
        );
        // The old handle's close leaves the new one's lock where it is.
        let lock_file = lock::lock_path(&file_key(&path)).unwrap();
        let session = fs::read_to_string(&lock_file).unwrap();
        files.close(old).unwrap();
        assert_eq!(fs::read_to_string(&lock_file).unwrap(), session);
        files.close(reopened).unwrap();
        assert!(!lock_file.exists());
    }

    #[test]
    fn two_spellings_that_cant_be_resolved_are_two_files() {
        // Neither is there to resolve, so each is read as written: a share and a drive letter never match, while two
        // spellings of one Windows path do.
        let share = Path::new("//nas-unreachable.invalid/shoots/Bey County.sbd");
        let drive = Path::new("Q:/Shoots/Bey County.sbd");
        assert_ne!(file_key(share), file_key(drive));
        assert_eq!(
            file_key(Path::new("Q:/Shoots/Bey County.sbd"))
                == file_key(Path::new("q:\\shoots\\bey county.sbd")),
            cfg!(windows)
        );
    }

    /// Quit's limit in the tests that hold a file past it: well under WAIT.
    const SHORT_QUIT: Duration = Duration::from_millis(300);

    /// Holds `resolve` for exactly `path` (by its text) at a gate, as a share that stalls holds `canonicalize`, until
    /// the returned sender drops. The flag says whether it was ever asked.
    fn hold_canonicalize(path: &Path) -> (impl Drop, std::sync::mpsc::Sender<()>, Arc<AtomicBool>) {
        let (open, opened) = std::sync::mpsc::channel::<()>();
        let opened = Mutex::new(opened);
        let asked = Arc::new(AtomicBool::new(false));
        let (gated, seen) = (path.as_os_str().to_owned(), Arc::clone(&asked));
        let hook = before_canonicalize(move |at: &Path| {
            if at.as_os_str() == gated {
                seen.store(true, Ordering::SeqCst);
                let _ = opened.lock().unwrap().recv_timeout(GATE);
            }
            false
        });
        (hook, open, asked)
    }

    #[test]
    fn same_file_never_asks_the_system_about_an_open_files_path() {
        let dir = temp_dir("same-open");
        let a = new_file_path(&dir, "Bey County.sbd");
        let b = new_file_path(&dir, "Harbor Lights.sbd");
        let files = OpenFiles::default();
        files.admit(SbdFile::open(&a).unwrap(), &studio()).unwrap();
        // A sits on a share that has stopped answering.
        let (_hook, open, asked) = hold_canonicalize(&a);
        let files = &files;
        std::thread::scope(|scope| {
            let (said, answer) = std::sync::mpsc::channel();
            let (a, b) = (a.clone(), b.clone());
            scope.spawn(move || {
                let dotted = a.parent().unwrap().join(".").join("Bey County.sbd");
                let _ = said.send((files.same_file(&a, &b), files.same_file(&a, &dotted)));
            });
            let answered = answer.recv_timeout(WAIT);
            drop(open);
            assert_eq!(
                answered.expect("same_file waited on the open file's share"),
                (Ok(false), Ok(true))
            );
        });
        assert!(
            !asked.load(Ordering::SeqCst),
            "A's path was never asked about"
        );
    }

    #[test]
    fn same_file_never_asks_the_system_about_a_closing_files_path() {
        let dir = temp_dir("same-closing");
        let a = new_file_path(&dir, "Bey County.sbd");
        let b = new_file_path(&dir, "Harbor Lights.sbd");
        let files = OpenFiles::default();
        let held = files.admit(SbdFile::open(&a).unwrap(), &studio()).unwrap();
        let (entered, step_gate) = hold_steps(&files, held);
        let (_hook, open, asked) = hold_canonicalize(&a);
        let files = &files;
        std::thread::scope(|scope| {
            let backup = scope.spawn(move || {
                back_up(
                    files,
                    held,
                    BackupKind::Scheduled,
                    "Bey County 2026-11-03 09-00.sbd",
                    false,
                )
            });
            entered
                .recv_timeout(WAIT)
                .expect("the step reached the gate");
            scope.spawn(move || files.close(held));
            // Closing, its step still held: out of the map, still noted as closing.
            wait_until_unlisted(files, held);
            let (said, answer) = std::sync::mpsc::channel();
            let (a, b) = (a.clone(), b.clone());
            scope.spawn(move || {
                let _ = said.send((files.same_file(&a, &b), files.same_file(&a, &a)));
            });
            let answered = answer.recv_timeout(WAIT);
            drop(open);
            drop(step_gate);
            assert_eq!(
                answered.expect("same_file waited on the closing file's share"),
                (Ok(false), Ok(true))
            );
            let _ = backup.join().unwrap();
        });
        assert!(
            !asked.load(Ordering::SeqCst),
            "A's path was never asked about"
        );
        // Once its close has dropped it, it's no longer noted.
        assert!(files.0.lock().unwrap().closing.is_empty());
    }

    #[test]
    fn quitting_lets_a_write_in_flight_end_first() {
        let dir = temp_dir("quit-write");
        let path = new_file_path(&dir, "Bey.sbd");
        let files = OpenFiles::default();
        let handle = files
            .admit(SbdFile::open(&path).unwrap(), &studio())
            .unwrap();
        let lock_file = lock::lock_path(&lock_place(&path)).unwrap();
        assert!(lock_file.exists());
        let (at_gate, entered) = std::sync::mpsc::channel();
        let (open, opened) = std::sync::mpsc::channel::<()>();
        files
            .with(handle, |file| {
                file.mid_tx = Some(Box::new(move |_: &Path| {
                    let _ = at_gate.send(());
                    let _ = opened.recv_timeout(GATE);
                }));
                Ok(())
            })
            .unwrap();
        let (noted, order) = std::sync::mpsc::channel();
        let files = &files;
        std::thread::scope(|scope| {
            let note = noted.clone();
            let write = scope.spawn(move || {
                files.with(handle, |file| {
                    let written =
                        file.tx(&[statement("INSERT INTO shots VALUES ('4A', 35)", vec![])]);
                    // Under the file's lock, so it's noted before quit can drop the file.
                    let _ = note.send("write done");
                    written
                })
            });
            entered
                .recv_timeout(WAIT)
                .expect("the write reached its gate");
            let note = noted.clone();
            scope.spawn(move || {
                files.close_all();
                let _ = note.send("quit done");
            });
            wait_until_unlisted(files, handle);
            drop(open);
            let first = order.recv_timeout(WAIT);
            let second = order.recv_timeout(WAIT);
            assert_eq!((first, second), (Ok("write done"), Ok("quit done")));
            assert_eq!(write.join().unwrap(), Ok(vec![1]));
        });
        assert!(!dir.join("Bey.sbd-journal").exists());
        assert!(!lock_file.exists());
        let reopened = SbdFile::open(&path).unwrap();
        assert_eq!(
            reopened.query("SELECT id FROM shots", &[]).unwrap().len(),
            1
        );
    }

    #[test]
    fn quitting_lets_a_compaction_in_flight_end_first() {
        let dir = temp_dir("quit-compact");
        let path = file_with_free_space(&dir, 200);
        let before = contents(&SbdFile::open(&path).unwrap());
        let files = OpenFiles::default();
        let handle = files
            .admit(SbdFile::open(&path).unwrap(), &studio())
            .unwrap();
        let lock_file = lock::lock_path(&lock_place(&path)).unwrap();
        assert!(lock_file.exists());
        let (at_gate, entered) = std::sync::mpsc::channel();
        let (open, opened) = std::sync::mpsc::channel::<()>();
        files
            .with(handle, |file| {
                let mut once = true;
                file.mid_write = Some(Box::new(move |_: &Path| {
                    if std::mem::take(&mut once) {
                        let _ = at_gate.send(());
                        let _ = opened.recv_timeout(GATE);
                    }
                }));
                Ok(())
            })
            .unwrap();
        let (noted, order) = std::sync::mpsc::channel();
        let files = &files;
        std::thread::scope(|scope| {
            let note = noted.clone();
            let compaction = scope.spawn(move || {
                files.with(handle, |file| {
                    let compacted = file.compact();
                    let _ = note.send("compaction done");
                    compacted
                })
            });
            entered
                .recv_timeout(WAIT)
                .expect("the compaction reached its gate");
            let note = noted.clone();
            scope.spawn(move || {
                files.close_all();
                let _ = note.send("quit done");
            });
            wait_until_unlisted(files, handle);
            drop(open);
            let first = order.recv_timeout(WAIT);
            let second = order.recv_timeout(WAIT);
            assert_eq!((first, second), (Ok("compaction done"), Ok("quit done")));
            assert_eq!(compaction.join().unwrap(), Ok(()));
        });
        assert!(!dir.join("Compact.sbd-journal").exists());
        assert!(!lock_file.exists());
        assert_eq!(contents(&SbdFile::open(&path).unwrap()), before);
    }

    #[test]
    fn quitting_never_waits_past_its_limit() {
        let dir = temp_dir("quit-limit");
        let files = OpenFiles::default();
        files.quit_within(SHORT_QUIT);
        let held = files
            .admit(
                SbdFile::open(&new_file_path(&dir, "Bey.sbd")).unwrap(),
                &studio(),
            )
            .unwrap();
        let other = new_file_path(&dir, "Harbor Lights.sbd");
        files
            .admit(SbdFile::open(&other).unwrap(), &studio())
            .unwrap();
        let other_lock = lock::lock_path(&lock_place(&other)).unwrap();
        assert!(other_lock.exists());
        let (entered, open) = hold_steps(&files, held);
        let files = &files;
        std::thread::scope(|scope| {
            let backup = scope.spawn(move || {
                back_up(
                    files,
                    held,
                    BackupKind::Scheduled,
                    "Bey 2026-11-03 09-00.sbd",
                    false,
                )
            });
            entered
                .recv_timeout(WAIT)
                .expect("the step reached the gate");
            let (said, quit) = std::sync::mpsc::channel();
            scope.spawn(move || {
                files.close_all();
                let _ = said.send(());
            });
            let quit = quit.recv_timeout(WAIT);
            // Read before the gate opens: the other file closed while this one's step was still held.
            let other_closed = !other_lock.exists();
            drop(open);
            quit.expect("close_all waited past its limit for the held step");
            assert!(other_closed, "the other project's lock file is gone");
            match backup.join().unwrap() {
                Ok(cloned) => assert!(!cloned),
                Err(error) => assert_eq!(error, "That project isn't open."),
            }
        });
    }

    #[test]
    fn a_backup_takes_no_further_step_once_the_app_is_quitting() {
        let dir = temp_dir("quit-stops-copy");
        let mut file = large_file(&dir, "Bey.sbd", 2);
        assert!(file
            .start_backup(BackupKind::Scheduled, "Bey 2026-11-03 09-00.sbd", false)
            .unwrap()
            .is_none());
        let partial = file.copying_path().unwrap();
        assert!(partial.exists());
        file.stopping.store(true, Ordering::SeqCst);
        assert_eq!(
            file.step_backup().err().unwrap(),
            "That project isn't open."
        );
        // The unfinished copy is dropped, and with it its file.
        assert!(file.copying.is_none());
        assert!(!partial.exists());
    }

    #[test]
    fn quitting_never_waits_for_a_close_that_stalls() {
        let dir = temp_dir("quit-drop");
        let files = OpenFiles::default();
        files.quit_within(SHORT_QUIT);
        let stalled = new_file_path(&dir, "Bey.sbd");
        let held = files
            .admit(SbdFile::open(&stalled).unwrap(), &studio())
            .unwrap();
        let other = new_file_path(&dir, "Harbor Lights.sbd");
        files
            .admit(SbdFile::open(&other).unwrap(), &studio())
            .unwrap();
        let other_lock = lock::lock_path(&lock_place(&other)).unwrap();
        let (at_gate, entered) = std::sync::mpsc::channel();
        let (open, opened) = std::sync::mpsc::channel::<()>();
        files
            .with(held, |file| {
                file.on_drop = Some(OnDrop(
                    Box::new(move |_: &Path| {
                        let _ = at_gate.send(());
                        let _ = opened.recv_timeout(GATE);
                    }),
                    stalled.clone(),
                ));
                Ok(())
            })
            .unwrap();
        let (said, quit) = std::sync::mpsc::channel();
        let files = &files;
        std::thread::scope(|scope| {
            scope.spawn(move || {
                files.close_all();
                let _ = said.send(());
            });
            let quit = quit.recv_timeout(WAIT);
            let other_closed = !other_lock.exists();
            let reached = entered.recv_timeout(WAIT);
            drop(open);
            quit.expect("close_all waited past its limit for a close that stalls");
            reached.expect("the stalled file's close was reached");
            assert!(other_closed, "the other project's lock file is gone");
        });
    }

    #[test]
    fn writes_the_lock_file_under_the_files_own_name_when_its_path_cant_be_resolved() {
        let dir = temp_dir("lock-name");
        let path = new_file_path(&dir, "Bey County.sbd");
        let gated = path.as_os_str().to_owned();
        // The system can't resolve it (a share that won't answer): the key is the path as written, lowercased on
        // Windows for comparing, and the lock file still carries the file's own name.
        let _hook = before_canonicalize(move |at: &Path| at.as_os_str() == gated);
        let files = OpenFiles::default();
        let handle = files
            .admit(SbdFile::open(&path).unwrap(), &studio())
            .unwrap();
        let locks = || -> Vec<String> {
            fs::read_dir(&dir)
                .unwrap()
                .filter_map(|entry| entry.ok()?.file_name().into_string().ok())
                .filter(|name| name.ends_with(".lock"))
                .collect()
        };
        assert_eq!(locks(), vec![".Bey County.sbd.lock".to_string()]);
        files.close(handle).unwrap();
        assert!(locks().is_empty());
    }

    /// On a Mac (and on Linux, where the new case is simply another name) the file keeps its identity under its new name.
    #[test]
    fn a_name_whose_case_changed_while_open_is_still_the_open_file() {
        let dir = temp_dir("case-rename");
        let path = new_file_path(&dir, "Bey County.sbd");
        let files = OpenFiles::default();
        files
            .admit(SbdFile::open(&path).unwrap(), &studio())
            .unwrap();
        let renamed = dir.join("BEY COUNTY.sbd");
        // Windows refuses to rename a file SQLite has open (it shares no delete), so there the case can't change
        // under an open project at all, and two spellings of one name already meet in one resolved key.
        if cfg!(windows) {
            assert!(fs::rename(&path, &renamed).is_err());
            return;
        }
        fs::rename(&path, &renamed).unwrap();
        assert_eq!(
            files
                .admit(SbdFile::open(&renamed).unwrap(), &studio())
                .err()
                .unwrap(),
            ALREADY_OPEN
        );
        assert_eq!(files.0.lock().unwrap().open.len(), 1);
    }

    #[test]
    fn a_hard_link_to_an_open_file_is_the_open_file() {
        let dir = temp_dir("hard-link");
        let path = new_file_path(&dir, "Bey County.sbd");
        let link = dir.join("Bey County linked.sbd");
        fs::hard_link(&path, &link).unwrap();
        let files = OpenFiles::default();
        files
            .admit(SbdFile::open(&path).unwrap(), &studio())
            .unwrap();
        assert_ne!(file_key(&link), file_key(&path));
        assert_eq!(
            files
                .admit(SbdFile::open(&link).unwrap(), &studio())
                .err()
                .unwrap(),
            ALREADY_OPEN
        );
        assert_eq!(files.0.lock().unwrap().open.len(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn a_refused_create_removes_the_empty_file_it_made() {
        let dir = temp_dir("create-refused");
        let path = dir.join("Bey County.sbd");
        let files = OpenFiles::default();
        files.create_admitted(&path, &studio()).unwrap();
        // Deleted while open: the open handle still has it, under the same key a new file there gets.
        fs::remove_file(&path).unwrap();
        assert_eq!(
            files.create_admitted(&path, &studio()).err().unwrap(),
            ALREADY_OPEN
        );
        assert!(!path.exists());
    }

    #[test]
    fn nothing_opens_once_quitting_has_begun() {
        let dir = temp_dir("quit-then-open");
        let path = new_file_path(&dir, "Bey County.sbd");
        let files = OpenFiles::default();
        files.close_all();
        assert!(files
            .admit(SbdFile::open(&path).unwrap(), &studio())
            .is_err());
        // No lock file: the refused open never took one, and no entry is left for quit to miss.
        assert!(!lock::lock_path(&lock_place(&path)).unwrap().exists());
        assert!(files.0.lock().unwrap().open.is_empty());
        // Nor does a new project: refused, the empty file it made is gone again.
        let new = dir.join("Harbor Lights.sbd");
        assert!(files.create_admitted(&new, &studio()).is_err());
        assert!(!new.exists());
    }

    #[test]
    fn a_call_waiting_on_a_files_lock_when_quitting_begins_runs_nothing() {
        let dir = temp_dir("quit-parked");
        let path = new_file_path(&dir, "Bey County.sbd");
        let files = OpenFiles::default();
        let held = files
            .admit(SbdFile::open(&path).unwrap(), &studio())
            .unwrap();
        let lock_file = lock::lock_path(&lock_place(&path)).unwrap();
        let shared = Arc::clone(&files.0.lock().unwrap().open[&held].file);
        let (entered, open) = hold_steps(&files, held);
        let files = &files;
        std::thread::scope(|scope| {
            let backup = scope.spawn(move || {
                back_up(
                    files,
                    held,
                    BackupKind::Scheduled,
                    "Bey County 2026-11-03 09-00.sbd",
                    false,
                )
            });
            entered
                .recv_timeout(WAIT)
                .expect("the step reached the gate");
            let parked = scope.spawn(move || edit_and_read(files, held, "4A"));
            // The edit has looked the file up and waits on its lock: one more holder of the file than the map, this
            // test and the held step.
            let deadline = std::time::Instant::now() + WAIT;
            while Arc::strong_count(&shared) < 4 {
                assert!(
                    std::time::Instant::now() < deadline,
                    "the edit never reached the file's lock"
                );
                std::thread::yield_now();
            }
            let (said, quit) = std::sync::mpsc::channel();
            scope.spawn(move || {
                files.close_all();
                let _ = said.send(());
            });
            wait_until_unlisted(files, held);
            drop(open);
            assert_eq!(
                parked.join().unwrap().err().unwrap(),
                "That project isn't open."
            );
            quit.recv_timeout(WAIT).expect("quit ended");
            match backup.join().unwrap() {
                Ok(cloned) => assert!(!cloned),
                Err(error) => assert_eq!(error, "That project isn't open."),
            }
        });
        drop(shared);
        assert!(!lock_file.exists());
        // The edit that waited never reached the file.
        assert!(shot_ids_in(&path).is_empty());
    }

    #[test]
    fn quitting_waits_for_a_file_already_closing() {
        let dir = temp_dir("quit-closing");
        let path = new_file_path(&dir, "Bey County.sbd");
        let files = OpenFiles::default();
        let held = files
            .admit(SbdFile::open(&path).unwrap(), &studio())
            .unwrap();
        let lock_file = lock::lock_path(&lock_place(&path)).unwrap();
        assert!(lock_file.exists());
        let (noted, order) = std::sync::mpsc::channel();
        let note = noted.clone();
        // Noted as the file drops, whichever close drops it: under the file's lock, so before quit can see it closed.
        files
            .with(held, |file| {
                file.on_drop = Some(OnDrop(
                    Box::new(move |_: &Path| {
                        let _ = note.send("close done");
                    }),
                    path.clone(),
                ));
                Ok(())
            })
            .unwrap();
        let (entered, open) = hold_steps(&files, held);
        let files = &files;
        std::thread::scope(|scope| {
            let backup = scope.spawn(move || {
                back_up(
                    files,
                    held,
                    BackupKind::Scheduled,
                    "Bey County 2026-11-03 09-00.sbd",
                    false,
                )
            });
            entered
                .recv_timeout(WAIT)
                .expect("the step reached the gate");
            let closing = scope.spawn(move || files.close(held));
            wait_until_unlisted(files, held);
            let note = noted.clone();
            scope.spawn(move || {
                files.close_all();
                // Read as quit returns: the file it waited on is closed, its lock file gone.
                let gone = !lock_file.exists();
                let _ = note.send(if gone { "quit done" } else { "quit done early" });
            });
            let deadline = std::time::Instant::now() + WAIT;
            while !files.0.lock().unwrap().quitting {
                assert!(std::time::Instant::now() < deadline, "quit never began");
                std::thread::yield_now();
            }
            drop(open);
            let first = order.recv_timeout(WAIT);
            let second = order.recv_timeout(WAIT);
            assert_eq!((first, second), (Ok("close done"), Ok("quit done")));
            assert_eq!(closing.join().unwrap(), Ok(()));
            match backup.join().unwrap() {
                Ok(cloned) => assert!(!cloned),
                Err(error) => assert_eq!(error, "That project isn't open."),
            }
        });
        assert!(files.0.lock().unwrap().closing.is_empty());
    }

    #[test]
    fn a_file_still_closing_cant_be_opened_again_beside_it() {
        let dir = temp_dir("open-closing");
        let path = new_file_path(&dir, "Bey County.sbd");
        let files = OpenFiles::default();
        let held = files
            .admit(SbdFile::open(&path).unwrap(), &studio())
            .unwrap();
        let lock_file = lock::lock_path(&lock_place(&path)).unwrap();
        let session = fs::read_to_string(&lock_file).unwrap();
        let (entered, open) = hold_steps(&files, held);
        let files = &files;
        std::thread::scope(|scope| {
            let backup = scope.spawn(move || {
                back_up(
                    files,
                    held,
                    BackupKind::Scheduled,
                    "Bey County 2026-11-03 09-00.sbd",
                    false,
                )
            });
            entered
                .recv_timeout(WAIT)
                .expect("the step reached the gate");
            let closing = scope.spawn(move || files.close(held));
            wait_until_unlisted(files, held);
            assert_eq!(
                files
                    .admit(SbdFile::open(&path).unwrap(), &studio())
                    .err()
                    .unwrap(),
                ALREADY_OPEN
            );
            // The refused open wrote no lock of its own over the closing one's.
            assert_eq!(fs::read_to_string(&lock_file).unwrap(), session);
            drop(open);
            assert_eq!(closing.join().unwrap(), Ok(()));
            let _ = backup.join().unwrap();
        });
        // Closed, it opens again.
        let again = files
            .admit(SbdFile::open(&path).unwrap(), &studio())
            .unwrap();
        files.close(again).unwrap();
    }

    #[test]
    fn compares_identities_across_names_only_where_file_systems_keep_them_unique() {
        for name in ["NTFS", "ntfs", "FAT32", "FAT", "exFAT", "EXFAT"] {
            assert!(unique_ids(name, false), "{name}");
            // On a network share the redirector makes the index up, whatever the server's file system.
            assert!(!unique_ids(name, true), "{name}");
        }
        // ReFS keeps a file's id (`trusted_fs`), but its 64-bit index isn't guaranteed unique across files.
        for name in ["ReFS", "", "CSC-CACHE", "GoogleDriveFS", "NTFS ", "FAT64"] {
            assert!(!unique_ids(name, false), "{name}");
        }
        let entry = |key: &str, unique_identity: bool| Entry {
            file: Arc::new(Mutex::new(None)),
            path: PathBuf::from(key),
            key: PathBuf::from(key),
            replaced: Arc::new(AtomicBool::new(false)),
            identity: Some((7, 42)),
            unique_identity,
            stopping: Arc::new(AtomicBool::new(false)),
        };
        // One identity by two keys is one file only where both volumes keep identities unique.
        assert!(entry("a", true).holds(&entry("b", true)));
        assert!(!entry("a", false).holds(&entry("b", true)));
        assert!(!entry("a", true).holds(&entry("b", false)));
        // The same key is the same file, whatever the volume.
        assert!(entry("a", false).holds(&entry("a", false)));
        // A replaced handle gives way.
        let replaced = entry("a", true);
        replaced.replaced.store(true, Ordering::SeqCst);
        assert!(!replaced.holds(&entry("a", true)));
    }

    #[test]
    fn a_failed_create_removes_the_empty_file_it_made() {
        let dir = temp_dir("create-failed");
        let path = dir.join("Bey County.sbd");
        // The snapshot after SQLite made the file fails, as a one-off stat failure would.
        let hook = between_open_reads(|_: &Path| true);
        assert_eq!(SbdFile::create(&path).err().unwrap(), CHANGED_ON_DISK);
        drop(hook);
        assert!(!path.exists());
        // And New works there once the snapshot can be read.
        drop(SbdFile::create(&path).unwrap());
        assert!(path.exists());
    }

    /// Runs `hook` in `OpenFiles::create_admitted` on this thread, after a refused admit, until the guard is dropped.
    fn refused_create(hook: impl FnMut(&Path) + Send + 'static) -> impl Drop {
        struct Clear;
        impl Drop for Clear {
            fn drop(&mut self) {
                REFUSED_CREATE.with(|slot| *slot.borrow_mut() = None);
            }
        }
        REFUSED_CREATE.with(|slot| *slot.borrow_mut() = Some(Box::new(hook)));
        Clear
    }

    /// Runs `hook` in `finish_staged` and `abandon_staged` on this thread, once the staged file is closed, until the
    /// guard is dropped.
    fn staged_closed(hook: impl FnMut(&Path) + Send + 'static) -> impl Drop {
        struct Clear;
        impl Drop for Clear {
            fn drop(&mut self) {
                STAGED_CLOSED.with(|slot| *slot.borrow_mut() = None);
            }
        }
        STAGED_CLOSED.with(|slot| *slot.borrow_mut() = Some(Box::new(hook)));
        Clear
    }

    /// A staged file with one table and one row, written through its handle.
    fn staged_with_a_row(files: &OpenFiles, target: &Path) -> (u32, PathBuf) {
        let (handle, staged) = files.create_staged(target).unwrap();
        files
            .with(handle, |file| {
                file.tx(&[
                    statement("CREATE TABLE shots (number TEXT)", vec![]),
                    statement("INSERT INTO shots VALUES ('1A')", vec![]),
                ])
            })
            .unwrap();
        (handle, staged)
    }

    #[test]
    fn a_staged_create_puts_nothing_at_the_target_and_finish_gives_it_the_name() {
        let dir = temp_dir("staged-finish");
        let target = dir.join("Harbor Lights.sbd");
        let files = OpenFiles::default();
        let (handle, staged) = staged_with_a_row(&files, &target);
        // Beside the target, hidden by its dot, never named .sbd; nothing at the target, and no lock file.
        assert_eq!(staged.parent(), target.parent());
        let name = staged.file_name().unwrap().to_str().unwrap();
        assert!(name.starts_with(".Harbor Lights.sbd.partial-"), "{name}");
        assert!(!name.ends_with(".sbd"));
        assert!(staged.is_file());
        assert!(!target.exists());
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        files.finish_staged(handle).unwrap();
        // Renamed: the target alone, closed, and whole with its row; the handle is gone.
        assert!(!staged.exists());
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        assert!(files.with(handle, |_| Ok(())).is_err());
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            assert_eq!(
                fs::metadata(&target).unwrap().file_attributes() & FILE_ATTRIBUTE_HIDDEN,
                0
            );
        }
        let opened = SbdFile::open(&target).unwrap();
        assert_eq!(
            opened.query("SELECT number FROM shots", &[]).unwrap()[0]["number"],
            "1A"
        );
        drop(opened);
        // Only once: a finished handle is no longer staged.
        assert_eq!(
            files.finish_staged(handle).unwrap_err(),
            "That isn't a file Storiiboard is making."
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_staged_create_refuses_a_target_that_is_taken() {
        let dir = temp_dir("staged-taken");
        let target = dir.join("Harbor Lights.sbd");
        fs::write(&target, b"someone's project").unwrap();
        let files = OpenFiles::default();
        assert_eq!(files.create_staged(&target).unwrap_err(), NAME_TAKEN);
        assert_eq!(fs::read(&target).unwrap(), b"someone's project");
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        // A target that isn't a .sbd is refused before anything is made.
        assert!(files.create_staged(&dir.join("notes.txt")).is_err());
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn finish_refuses_a_target_that_appeared_meanwhile_and_leaves_that_file_as_it_was() {
        let dir = temp_dir("staged-appeared");
        let target = dir.join("Harbor Lights.sbd");
        let files = OpenFiles::default();
        let (handle, staged) = staged_with_a_row(&files, &target);
        let theirs = b"another computer's project".to_vec();
        let put = target.clone();
        let bytes = theirs.clone();
        let hook = staged_closed(move |_: &Path| fs::write(&put, &bytes).unwrap());
        assert_eq!(files.finish_staged(handle).unwrap_err(), NAME_TAKEN);
        drop(hook);
        // Their file byte for byte; the staged file, which nothing can reach again, gone.
        assert_eq!(fs::read(&target).unwrap(), theirs);
        assert!(!staged.exists());
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn rename_no_replace_refuses_a_name_that_is_taken() {
        let dir = temp_dir("rename-no-replace");
        let (from, to) = (dir.join("a"), dir.join("b"));
        fs::write(&from, b"new").unwrap();
        fs::write(&to, b"theirs").unwrap();
        assert_eq!(rename_no_replace(&from, &to).unwrap_err(), NAME_TAKEN);
        assert_eq!(fs::read(&to).unwrap(), b"theirs");
        assert_eq!(fs::read(&from).unwrap(), b"new");
        fs::remove_file(&to).unwrap();
        rename_no_replace(&from, &to).unwrap();
        assert_eq!(fs::read(&to).unwrap(), b"new");
        assert!(!from.exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_staged_name_taken_has_its_own_words() {
        let dir = temp_dir("staged-name-taken");
        let staged = dir.join(".Harbor Lights.sbd.partial-0123456789abcdef");
        drop(SbdFile::create_staged(&staged).unwrap());
        assert_eq!(
            SbdFile::create_staged(&staged).err().unwrap(),
            STAGED_NAME_TAKEN
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_staged_create_refuses_a_name_too_long_for_its_staged_name_before_making_anything() {
        let dir = temp_dir("staged-too-long");
        // 240 characters: a name a volume takes, but not with the staged name's 26 more.
        let target = dir.join(format!("{}.sbd", "B".repeat(236)));
        let files = OpenFiles::default();
        assert_eq!(files.create_staged(&target).unwrap_err(), NAME_TOO_LONG);
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 0);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn closing_a_staged_handle_abandons_it() {
        let dir = temp_dir("staged-close");
        let target = dir.join("Harbor Lights.sbd");
        let files = OpenFiles::default();
        let (handle, staged) = staged_with_a_row(&files, &target);
        files.close(handle).unwrap();
        assert!(!staged.exists());
        assert!(!target.exists());
        assert_eq!(files.finish_staged(handle).unwrap_err(), NOT_STAGED);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn finish_waits_for_a_quit_still_closing_the_staged_connection() {
        let dir = temp_dir("staged-quit");
        let target = dir.join("Harbor Lights.sbd");
        let files = OpenFiles::default();
        let (handle, staged) = staged_with_a_row(&files, &target);
        let (at_gate, entered) = std::sync::mpsc::channel();
        let (open, opened) = std::sync::mpsc::channel::<()>();
        let dropped = Arc::new(AtomicBool::new(false));
        let seen = Arc::clone(&dropped);
        files
            .with(handle, |file| {
                file.on_drop = Some(OnDrop(
                    Box::new(move |_: &Path| {
                        let _ = at_gate.send(());
                        let _ = opened.recv_timeout(Duration::from_secs(10));
                        seen.store(true, Ordering::SeqCst);
                    }),
                    staged.clone(),
                ));
                Ok(())
            })
            .unwrap();
        files.quit_within(Duration::from_secs(10));
        let files = &files;
        std::thread::scope(|scope| {
            scope.spawn(move || files.close_all());
            // The quit is dropping the connection, held at the gate.
            entered.recv_timeout(Duration::from_secs(10)).unwrap();
            let (said, finished) = std::sync::mpsc::channel();
            let dropped = Arc::clone(&dropped);
            scope.spawn(move || {
                let result = files.finish_staged(handle);
                // Only once the connection is gone.
                let _ = said.send((result, dropped.load(Ordering::SeqCst)));
            });
            assert!(finished.recv_timeout(Duration::from_millis(300)).is_err());
            open.send(()).unwrap();
            let (result, after_drop) = finished.recv_timeout(Duration::from_secs(10)).unwrap();
            assert_eq!(result, Ok(false));
            assert!(after_drop);
        });
        assert!(target.is_file());
        assert!(!staged.exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_hard_link_names_the_project_and_the_staged_name_goes() {
        let dir = temp_dir("link-rename");
        let (from, to) = (dir.join(".a.partial-1"), dir.join("a.sbd"));
        fs::write(&from, b"whole").unwrap();
        fs::write(&to, b"theirs").unwrap();
        assert_eq!(link_or_checked_rename(&from, &to).unwrap_err(), NAME_TAKEN);
        assert_eq!(fs::read(&to).unwrap(), b"theirs");
        fs::remove_file(&to).unwrap();
        assert_eq!(link_or_checked_rename(&from, &to), Ok(Renamed::Whole));
        assert_eq!(fs::read(&to).unwrap(), b"whole");
        assert!(!from.exists());
        // Its name already gone: nothing left.
        assert_eq!(remove_staged_name(&from), Renamed::Whole);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_last_resort_rename_still_refuses_a_name_that_is_taken() {
        let dir = temp_dir("checked-rename");
        let (from, to) = (dir.join(".a.partial-1"), dir.join("a.sbd"));
        fs::write(&from, b"whole").unwrap();
        fs::write(&to, b"theirs").unwrap();
        assert_eq!(checked_rename(&from, &to).unwrap_err(), NAME_TAKEN);
        assert_eq!(fs::read(&to).unwrap(), b"theirs");
        fs::remove_file(&to).unwrap();
        checked_rename(&from, &to).unwrap();
        assert_eq!(fs::read(&to).unwrap(), b"whole");
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(windows)]
    fn hidden(path: &Path) -> bool {
        use std::os::windows::fs::MetadataExt;
        fs::metadata(path).unwrap().file_attributes() & FILE_ATTRIBUTE_HIDDEN != 0
    }

    #[cfg(windows)]
    #[test]
    fn hides_the_staged_file_on_windows_while_written_and_shows_the_project() {
        let dir = temp_dir("staged-hidden");
        let target = dir.join("Harbor Lights.sbd");
        let files = OpenFiles::default();
        let (handle, staged) = staged_with_a_row(&files, &target);
        assert!(hidden(&staged));
        files.finish_staged(handle).unwrap();
        assert!(!hidden(&target));
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(windows)]
    #[test]
    fn hides_a_staged_file_again_when_finish_fails_and_it_stays() {
        let dir = temp_dir("staged-hidden-again");
        let target = dir.join("Harbor Lights.sbd");
        let files = OpenFiles::default();
        let (handle, staged) = staged_with_a_row(&files, &target);
        // As on a volume that keeps no identity: the staged file can't be removed after a failure.
        files
            .0
            .lock()
            .unwrap()
            .staged
            .get_mut(&handle)
            .unwrap()
            .made = None;
        let put = target.clone();
        let hook = staged_closed(move |_: &Path| fs::write(&put, b"theirs").unwrap());
        assert_eq!(files.finish_staged(handle).unwrap_err(), NAME_TAKEN);
        drop(hook);
        assert!(staged.exists());
        assert!(hidden(&staged));
        assert_eq!(fs::read(&target).unwrap(), b"theirs");
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(windows)]
    #[test]
    fn renames_and_hides_past_max_path_on_windows() {
        let dir = temp_dir("long-path");
        let deep = dir.join("d".repeat(120)).join("e".repeat(120));
        fs::create_dir_all(&deep).unwrap();
        let (from, to) = (deep.join(".a.partial-1"), deep.join("a.sbd"));
        assert!(to.as_os_str().len() > 260);
        fs::write(&from, b"whole").unwrap();
        set_hidden(&from, true).unwrap();
        assert!(hidden(&from));
        unhide(&from).unwrap();
        assert!(!hidden(&from));
        fs::write(&to, b"theirs").unwrap();
        assert_eq!(rename_no_replace(&from, &to).unwrap_err(), NAME_TAKEN);
        fs::remove_file(&to).unwrap();
        assert_eq!(rename_no_replace(&from, &to), Ok(Renamed::Whole));
        assert_eq!(fs::read(&to).unwrap(), b"whole");
        assert!(!from.exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn abandon_removes_only_its_own_staged_file() {
        let dir = temp_dir("staged-abandon");
        let target = dir.join("Harbor Lights.sbd");
        let beside = dir.join("Harbor Lights v2.sbd");
        fs::write(&beside, b"another project").unwrap();
        let files = OpenFiles::default();
        let (handle, staged) = staged_with_a_row(&files, &target);
        files.abandon_staged(handle).unwrap();
        assert!(!staged.exists());
        assert!(!target.exists());
        assert_eq!(fs::read(&beside).unwrap(), b"another project");
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        // Neither finished nor abandoned twice, and a handle that was never staged can't be.
        assert!(files.abandon_staged(handle).is_err());
        assert!(files.finish_staged(handle).is_err());
        let other = files.add_for_test(SbdFile::create(&dir.join("Open.sbd")).unwrap());
        assert_eq!(
            files.abandon_staged(other).unwrap_err(),
            "That isn't a file Storiiboard is making."
        );
        assert!(dir.join("Open.sbd").is_file());
        files.close(other).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn abandon_leaves_a_file_that_replaced_the_staged_one() {
        let dir = temp_dir("staged-replaced");
        let target = dir.join("Harbor Lights.sbd");
        let incoming = dir.join("incoming");
        fs::write(&incoming, b"someone else's file").unwrap();
        let files = OpenFiles::default();
        let (handle, staged) = staged_with_a_row(&files, &target);
        let moved = incoming.clone();
        let hook = staged_closed(move |path: &Path| {
            fs::remove_file(path).unwrap();
            fs::rename(&moved, path).unwrap();
        });
        files.abandon_staged(handle).unwrap();
        drop(hook);
        assert_eq!(fs::read(&staged).unwrap(), b"someone else's file");
        assert!(!target.exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn finish_never_gives_the_target_name_to_a_file_that_replaced_the_staged_one() {
        let dir = temp_dir("staged-replaced-finish");
        let target = dir.join("Harbor Lights.sbd");
        let incoming = dir.join("incoming");
        fs::write(&incoming, b"someone else's file").unwrap();
        let files = OpenFiles::default();
        let (handle, staged) = staged_with_a_row(&files, &target);
        let moved = incoming.clone();
        let hook = staged_closed(move |path: &Path| {
            fs::remove_file(path).unwrap();
            fs::rename(&moved, path).unwrap();
        });
        assert!(files.finish_staged(handle).is_err());
        drop(hook);
        assert!(!target.exists());
        assert_eq!(fs::read(&staged).unwrap(), b"someone else's file");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_refused_create_leaves_another_file_put_at_its_path() {
        let dir = temp_dir("create-refused-replaced");
        let path = dir.join("Bey County.sbd");
        let incoming = dir.join("incoming.sbd");
        fs::write(&incoming, b"someone else's project").unwrap();
        let files = OpenFiles::default();
        // Quitting refuses the admit; between the create and the refusal a sync puts its own file at the path.
        files.close_all();
        let moved = incoming.clone();
        let hook = refused_create(move |path: &Path| fs::rename(&moved, path).unwrap());
        assert!(files.create_admitted(&path, &studio()).is_err());
        drop(hook);
        assert!(!incoming.exists());
        assert_eq!(fs::read(&path).unwrap(), b"someone else's project");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_refused_create_leaves_its_file_once_someone_else_wrote_to_it() {
        let dir = temp_dir("create-refused-grew");
        let path = dir.join("Bey County.sbd");
        let files = OpenFiles::default();
        files.close_all();
        let hook = refused_create(|path: &Path| {
            use std::io::Write;
            let mut file = fs::OpenOptions::new().append(true).open(path).unwrap();
            file.write_all(b"written by another program").unwrap();
        });
        assert!(files.create_admitted(&path, &studio()).is_err());
        drop(hook);
        assert!(path.exists());
        assert!(fs::read(&path)
            .unwrap()
            .ends_with(b"written by another program"));
        let _ = fs::remove_dir_all(&dir);
    }

    // Windows only: only there can a volume say it keeps no file identity (`trusted_fs`); device and inode are always
    // kept on macOS and Linux.
    #[cfg(windows)]
    #[test]
    fn a_refused_create_leaves_its_file_where_the_volume_keeps_no_identity() {
        let dir = temp_dir("create-refused-no-identity");
        let path = dir.join("Bey County.sbd");
        let files = OpenFiles::default();
        files.close_all();
        FAIL_VOLUME_QUERY.with(|fail| fail.set(true));
        let refused = files.create_admitted(&path, &studio());
        FAIL_VOLUME_QUERY.with(|fail| fail.set(false));
        assert!(refused.is_err());
        assert!(path.exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_compaction_refused_because_the_file_moved_poisons_the_handle() {
        let dir = temp_dir("compact-moved");
        let path = file_with_free_space(&dir, 50);
        let files = OpenFiles::default();
        let handle = files.add(SbdFile::open(&path).unwrap()).unwrap();
        // SQLite's own refusal of a file renamed over, at the compaction's BEGIN IMMEDIATE.
        files
            .with(handle, |file| {
                file.begin_moved = true;
                Ok(())
            })
            .unwrap();
        assert_eq!(
            files.with(handle, |file| file.compact()).err().unwrap(),
            CHANGED_ON_DISK
        );
        assert!(files
            .with(handle, |file| Ok(file.gave_way.load(Ordering::SeqCst)))
            .unwrap());
        // So every write after refuses too, and the path gives way to the reopen.
        assert_eq!(
            files
                .with(handle, |file| file
                    .tx(&[statement("DELETE FROM ops", vec![])]))
                .err()
                .unwrap(),
            CHANGED_ON_DISK
        );
        assert!(files.add(SbdFile::open(&path).unwrap()).is_ok());
    }

    /// A new project file with the test table, closed, at `dir/name`.
    fn new_file_path(dir: &Path, name: &str) -> PathBuf {
        drop(new_file(dir, name));
        dir.join(name)
    }

    #[test]
    fn backs_up_through_the_open_files_and_clones_where_it_can() {
        let dir = temp_dir("open-files");
        let files = OpenFiles::default();
        let handle = files.add(large_file(&dir, "Bey.sbd", 6)).unwrap();
        let cloned = back_up(
            &files,
            handle,
            BackupKind::Scheduled,
            "Bey 2026-11-03 09-00.sbd",
            true,
        )
        .unwrap();
        // The temp folder is on APFS on a Mac; nowhere else can clone.
        assert_eq!(cloned, cfg!(target_os = "macos"));
        assert!(!back_up(
            &files,
            handle,
            BackupKind::Scheduled,
            "Bey 2026-11-03 09-05.sbd",
            false
        )
        .unwrap());
        let listed = files.with(handle, |file| file.backups()).unwrap();
        assert_eq!(listed.len(), 2);
        if cloned {
            assert!(
                listed[0].bytes < 1_000_000,
                "a fresh clone takes next to nothing"
            );
        }
        assert!(listed[1].bytes > 6_000_000);
    }

    /// A measurement, not run by default (Kevin, Nov 3: a backup must never hold up an edit more than about 100 ms):
    /// `cargo test --release --manifest-path src-tauri/Cargo.toml -- --ignored --nocapture holds_up`
    /// Builds a 1000-frame project, about 613 KB of picture a frame (docs/PLAN.md, as built in 1.10), and times an edit
    /// made every 5 ms while each kind of backup runs as the app runs it.
    #[test]
    #[ignore = "writes 1.2 GB and takes a minute; run it by hand"]
    fn measures_how_long_a_backup_holds_up_an_edit() {
        use std::sync::atomic::{AtomicBool, Ordering};
        use std::time::{Duration, Instant};

        let dir = temp_dir("holds-up");
        let mut file = new_file(&dir, "Bey County.sbd");
        file.tx(&[
            statement(
                "CREATE TABLE pictures (id INTEGER PRIMARY KEY, bytes BLOB)",
                vec![],
            ),
            statement("INSERT INTO shots VALUES ('1A', 35)", vec![]),
        ])
        .unwrap();
        // Varied bytes, as a JPEG's are.
        let picture: Vec<u8> = (0..613_000_u32)
            .map(|i| (i.wrapping_mul(2_654_435_761) >> 24) as u8)
            .collect();
        for _ in 0..100 {
            let rows: Vec<Bound> = (0..10)
                .map(|_| {
                    (
                        "INSERT INTO pictures (bytes) VALUES (?)".to_string(),
                        vec![Value::Blob(picture.clone())],
                    )
                })
                .collect();
            file.tx_values(&rows).unwrap();
        }
        let size = fs::metadata(dir.join("Bey County.sbd")).unwrap().len();
        let files = OpenFiles::default();
        let handle = files.add(file).unwrap();
        println!("project: {} MB", size / 1_000_000);

        type Run<'a> = (&'a str, &'a dyn Fn(&str));
        let runs: [Run; 3] = [
            ("clone", &|name| {
                assert!(back_up(&files, handle, BackupKind::Scheduled, name, true).unwrap());
            }),
            ("step-by-step copy", &|name| {
                assert!(!back_up(&files, handle, BackupKind::Scheduled, name, false).unwrap());
            }),
            ("VACUUM INTO (before Nov 3)", &|name| {
                let dest = dir.join("Backups").join(name);
                files
                    .with(handle, |file| {
                        file.conn
                            .execute("VACUUM INTO ?1", [dest.to_str().unwrap()])
                            .map_err(text)
                    })
                    .unwrap();
            }),
        ];
        for (minute, (label, run)) in runs.iter().enumerate() {
            if *label == "clone" && !cfg!(target_os = "macos") {
                continue;
            }
            let stop = AtomicBool::new(false);
            let (took, mut waits) = std::thread::scope(|scope| {
                let editor = scope.spawn(|| {
                    let mut waits = Vec::new();
                    let mut lens = 35_i64;
                    while !stop.load(Ordering::Relaxed) {
                        lens += 1;
                        let asked = Instant::now();
                        files
                            .with(handle, |file| {
                                file.tx(&[statement(
                                    "UPDATE shots SET lens = ?",
                                    vec![lens.into()],
                                )])
                            })
                            .unwrap();
                        waits.push(asked.elapsed());
                        std::thread::sleep(Duration::from_millis(5));
                    }
                    waits
                });
                std::thread::sleep(Duration::from_millis(200));
                let started = Instant::now();
                run(&format!("Bey County 2026-11-03 10-{minute:02}.sbd"));
                let took = started.elapsed();
                std::thread::sleep(Duration::from_millis(200));
                stop.store(true, Ordering::Relaxed);
                (took, editor.join().unwrap())
            });
            waits.sort();
            println!(
                "{label}: backup took {took:.2?}; {} edits, median {:.1?}, longest {:.1?}",
                waits.len(),
                waits[waits.len() / 2],
                waits[waits.len() - 1]
            );
        }
        // Closed first: Windows won't delete a file SQLite still has open.
        drop(files);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn lists_and_deletes_only_this_projects_backups() {
        let dir = temp_dir("prune");
        let mut file = new_file(&dir, "Bey.sbd");
        file.backup(BackupKind::Scheduled, "Bey 2026-11-01 09-00.sbd")
            .unwrap();
        file.backup(BackupKind::Scheduled, "Bey 2026-11-02 09-00.sbd")
            .unwrap();
        // Another project's backup and an unrelated file in the same folder.
        fs::write(
            dir.join("Backups").join("Bey County 2026-11-01 09-00.sbd"),
            "",
        )
        .unwrap();
        fs::write(dir.join("Backups").join("notes.txt"), "").unwrap();

        assert_eq!(
            names(&file),
            ["Bey 2026-11-01 09-00.sbd", "Bey 2026-11-02 09-00.sbd"]
        );
        file.delete_backup("Bey 2026-11-01 09-00.sbd").unwrap();
        assert!(file.delete_backup("notes.txt").is_err());
        assert!(file
            .delete_backup("Bey County 2026-11-01 09-00.sbd")
            .is_err());
        assert!(dir.join("Backups").join("notes.txt").exists());
        assert_eq!(names(&file), ["Bey 2026-11-02 09-00.sbd"]);
    }

    #[test]
    fn knows_open_backups_and_open_a_copys_drafts_and_removes_only_old_ones() {
        assert!(is_copy_draft_name(
            "Harbor Lights",
            ".~sbd-draft-0a1b2c3d Harbor Lights (copy).sbd"
        ));
        assert!(is_copy_draft_name(
            "Harbor Lights",
            ".~sbd-draft-0a1b2c3d Harbor Lights 2026-12-12 09-00 (from backup).sbd"
        ));
        assert!(is_copy_draft_name(
            "Harbor Lights",
            ".~sbd-draft-0a1b2c3d Harbor Lights 2026-12-12 09-00 (2) (from backup).sbd"
        ));
        for other in [
            // Versions' drafts, named "copy" and "from backup" too: never one of these.
            ".Harbor Lights (Board sent to client) 0a1b2c3d.sbd",
            ".Harbor Lights (copy) 0a1b2c3d.sbd",
            ".Harbor Lights (from backup) 0a1b2c3d.sbd",
            ".Harbor Lights 2026-12-12 09-00 (from backup) 0a1b2c3d.sbd",
            ".~sbd-draft-0A1B2C3D Harbor Lights (copy).sbd",
            ".~sbd-draft-0a1b2c3 Harbor Lights (copy).sbd",
            "~sbd-draft-0a1b2c3d Harbor Lights (copy).sbd",
            ".~sbd-draft-0a1b2c3d Other (copy).sbd",
            ".~sbd-draft-0a1b2c3d Harbor Lights notes (from backup).sbd",
            ".~sbd-draft-0a1b2c3d Harbor Lights (copy).sbd.lock",
        ] {
            assert!(!is_copy_draft_name("Harbor Lights", other), "{other}");
        }
        let dir = temp_dir("copy-drafts");
        let mut file = new_file(&dir, "Harbor Lights.sbd");
        let old = dir.join(".~sbd-draft-0a1b2c3d Harbor Lights (copy).sbd");
        let fresh = dir.join(".~sbd-draft-0a1b2c3e Harbor Lights (copy).sbd");
        let version = dir.join(".Harbor Lights (copy) 0a1b2c3d.sbd");
        for path in [&old, &fresh, &version] {
            fs::write(path, b"draft").unwrap();
        }
        // Untouched for a day and an hour; for two hours (they live for seconds, so a day is a crash's leftover).
        for (path, age) in [(&old, 25), (&version, 25), (&fresh, 2)] {
            fs::File::options()
                .write(true)
                .open(path)
                .unwrap()
                .set_modified(SystemTime::now() - Duration::from_secs(age * 3600))
                .unwrap();
        }
        file.backup(BackupKind::Scheduled, "Harbor Lights 2026-12-12 10-00.sbd")
            .unwrap();
        assert!(!old.exists());
        assert!(fresh.exists(), "one written within a day is left alone");
        assert!(version.exists(), "a version's draft is never removed");
        drop(file);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn checks_backup_names() {
        assert!(is_backup_name(
            "Bey County",
            "Bey County 2026-11-02 14-05.sbd"
        ));
        assert!(!is_backup_name("Bey", "Bey County 2026-11-02 14-05.sbd"));
        assert!(!is_backup_name(
            "Bey County",
            "Bey County 2026-11-02 14-05.sbd.tmp"
        ));
        assert!(!is_backup_name(
            "Bey County",
            "Bey County 2026-11-02 14:05.sbd"
        ));
        // A second backup in the same minute, and on; one spelling each.
        for copy in ["(2)", "(3)", "(10)", "(99)"] {
            assert!(is_backup_name(
                "Bey County",
                &format!("Bey County 2026-11-02 14-05 {copy}.sbd")
            ));
        }
        for copy in [
            "(1)", "(0)", "(02)", "()", "(2a)", "(2", "2)", "(-2)", "(100)",
        ] {
            assert!(!is_backup_name(
                "Bey County",
                &format!("Bey County 2026-11-02 14-05 {copy}.sbd")
            ));
        }
        assert!(!is_backup_name(
            "Bey County",
            "Bey County 2026-11-02 14-05(2).sbd"
        ));
        assert!(is_migration_backup_name(
            "Bey.sbd",
            "Bey.sbd.bak-v12-2026-11-02 14-05"
        ));
        assert!(!is_migration_backup_name(
            "Bey.sbd",
            "Bey.sbd.bak-v-2026-11-02 14-05"
        ));
    }

    /// A project-like file with `rows` rows of 4 KB, every other one then deleted, so compacting has real work to do.
    fn file_with_free_space(dir: &Path, rows: i64) -> PathBuf {
        let path = dir.join("Compact.sbd");
        let mut file = SbdFile::create(&path).unwrap();
        file.tx(&[statement(
            "CREATE TABLE ops (seq INTEGER PRIMARY KEY, payload TEXT NOT NULL)",
            vec![],
        )])
        .unwrap();
        let payload = "x".repeat(4096);
        let inserts: Vec<Statement> = (1..=rows)
            .map(|seq| {
                statement(
                    "INSERT INTO ops (seq, payload) VALUES (?, ?)",
                    vec![seq.into(), format!("{seq}{payload}").into()],
                )
            })
            .collect();
        file.tx(&inserts).unwrap();
        file.tx(&[statement("DELETE FROM ops WHERE seq % 2 = 0", vec![])])
            .unwrap();
        path
    }

    /// What the rows hold, to check that compacting changed nothing: how many, and a sum over their text.
    fn contents(file: &SbdFile) -> (i64, i64) {
        let rows = file
            .query(
                "SELECT count(*) AS n, sum(seq * length(payload)) AS weight FROM ops",
                &[],
            )
            .unwrap();
        (
            rows[0]["n"].as_i64().unwrap(),
            rows[0]["weight"].as_i64().unwrap(),
        )
    }

    #[test]
    fn compacting_shrinks_the_file_and_keeps_every_row() {
        let dir = temp_dir("compact");
        let path = file_with_free_space(&dir, 2000);
        let mut file = SbdFile::open(&path).unwrap();
        let before = (fs::metadata(&path).unwrap().len(), contents(&file));
        file.compact().unwrap();
        assert_eq!(contents(&file), before.1);
        assert!(fs::metadata(&path).unwrap().len() < before.0 * 2 / 3);
        let check = file.query("PRAGMA integrity_check", &[]).unwrap();
        assert_eq!(check[0]["integrity_check"], "ok");
        // Edits carry on: compacting recorded the file as it left it.
        file.tx(&[statement(
            "INSERT INTO ops (seq, payload) VALUES (2, 'after')",
            vec![],
        )])
        .unwrap();
        drop(file);
        fs::remove_dir_all(&dir).unwrap();
    }

    /// Run by `survives_a_kill_mid_compact` as a separate process; it does nothing in a normal test run.
    #[test]
    fn compact_child() {
        let Ok(path) = std::env::var("SBD_COMPACT_CHILD") else {
            return;
        };
        let mut file = SbdFile::open(Path::new(&path)).unwrap();
        let mut out = std::io::stdout();
        writeln!(out, "start").unwrap();
        out.flush().unwrap();
        file.compact().unwrap();
        writeln!(out, "done").unwrap();
        out.flush().unwrap();
    }

    /// Starts `compact_child` on `path` and waits for its "start" line; returns it, with the lines still to come.
    fn start_compact_child(
        path: &Path,
    ) -> (std::process::Child, std::thread::JoinHandle<Vec<String>>) {
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "sbd::tests::compact_child",
                "--nocapture",
                "--test-threads=1",
            ])
            .env("SBD_COMPACT_CHILD", path)
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
        // The test harness prints its own lines first.
        loop {
            let line = lines
                .next()
                .expect("the child ended before it began")
                .unwrap();
            if line.contains("start") {
                break;
            }
        }
        // The rest is read to the end, which comes when the child exits or is killed.
        let rest = std::thread::spawn(move || lines.map_while(Result::ok).collect());
        (child, rest)
    }

    fn file_hash(path: &Path) -> u64 {
        use std::hash::{Hash, Hasher};
        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        fs::read(path).unwrap().hash(&mut hasher);
        hasher.finish()
    }

    #[test]
    fn survives_a_kill_mid_compact() {
        // One compaction start to finish: how long it takes here, and how large it leaves the file.
        let dir = temp_dir("compact-time");
        let path = file_with_free_space(&dir, 12_000);
        let began = std::time::Instant::now();
        let (mut child, rest) = start_compact_child(&path);
        child.wait().unwrap();
        assert!(rest
            .join()
            .unwrap()
            .iter()
            .any(|line| line.contains("done")));
        let whole = began.elapsed();
        let compacted = fs::metadata(&path).unwrap().len();
        fs::remove_dir_all(&dir).unwrap();

        // Killed while the copy-back is under way (the journal, which keeps the pages being overwritten, past half
        // the compacted size), and at moments across the run. Each time the file opens whole, every row as it was,
        // and either as it was or compacted all the way (a kill just after the commit). At least one kill must have
        // caught the file with its pages already overwritten and a journal to roll them back, or this proves nothing.
        let mut rolled_back = 0;
        for share in [
            None,
            None,
            Some(30),
            Some(60),
            Some(80),
            Some(90),
            Some(95),
            Some(99),
        ] {
            let dir = temp_dir("compact-kill");
            let path = file_with_free_space(&dir, 12_000);
            let expected = contents(&SbdFile::open(&path).unwrap());
            let (len, hash) = (fs::metadata(&path).unwrap().len(), file_hash(&path));
            let journal = path.with_file_name("Compact.sbd-journal");
            let (mut child, rest) = start_compact_child(&path);
            match share {
                Some(share) => std::thread::sleep(whole * share / 100),
                None => {
                    let until = std::time::Instant::now() + Duration::from_secs(60);
                    while std::time::Instant::now() < until
                        && child.try_wait().unwrap().is_none()
                        && !fs::metadata(&journal).is_ok_and(|m| m.len() > compacted / 2)
                    {
                        std::thread::sleep(Duration::from_millis(1));
                    }
                }
            }
            // SIGKILL on Mac and Linux, TerminateProcess on Windows: no chance to finish what it was writing.
            child.kill().unwrap();
            child.wait().unwrap();
            rest.join().unwrap();
            let hot = fs::metadata(&journal).is_ok_and(|m| m.len() > 0);
            if hot && file_hash(&path) != hash {
                rolled_back += 1;
            }

            let file = SbdFile::open(&path).unwrap();
            let check = file.query("PRAGMA integrity_check", &[]).unwrap();
            assert_eq!(
                check[0]["integrity_check"], "ok",
                "after a kill at {share:?}"
            );
            assert_eq!(contents(&file), expected, "after a kill at {share:?}");
            let now = fs::metadata(&path).unwrap().len();
            if hot {
                assert_eq!(now, len, "rolled back after a kill at {share:?}");
            } else {
                assert!(
                    now == len || now == compacted,
                    "{now} bytes after a kill at {share:?}: neither as it was ({len}) nor compacted ({compacted})"
                );
            }
            drop(file);
            fs::remove_dir_all(&dir).unwrap();
        }
        assert!(
            rolled_back > 0,
            "no kill caught the file partly rewritten with a journal to roll it back"
        );
    }

    #[test]
    fn compacting_refuses_while_a_backup_is_being_made() {
        let dir = temp_dir("compact-backup");
        let path = file_with_free_space(&dir, 600);
        let mut file = SbdFile::open(&path).unwrap();
        file.place_backups(None).unwrap();
        assert!(file
            .start_backup(BackupKind::Scheduled, "Compact 2026-11-04 18-30.sbd", false)
            .unwrap()
            .is_none());
        assert!(file.compact().unwrap_err().contains("being made"));
        // The copy carries on and completes.
        loop {
            if let Some(partial) = file.step_backup().unwrap() {
                partial.save().unwrap();
                break;
            }
        }
        file.compact().unwrap();
        drop(file);
        fs::remove_dir_all(&dir).unwrap();
    }

    /// Run by `survives_a_kill_mid_write` as a separate process; it does nothing in a normal test run.
    #[test]
    fn crash_writer_child() {
        let Ok(path) = std::env::var("SBD_CRASH_CHILD") else {
            return;
        };
        let mut file = SbdFile::open(Path::new(&path)).unwrap();
        let payload = "x".repeat(4096);
        let mut out = std::io::stdout();
        // Writes until the parent kills it.
        let mut seq = 0_i64;
        loop {
            seq += 1;
            file.tx(&[statement(
                "INSERT INTO ops (seq, payload) VALUES (?, ?)",
                vec![seq.into(), payload.clone().into()],
            )])
            .unwrap();
            // Printed only once the commit has returned: every acknowledged op must survive the kill.
            writeln!(out, "ack {seq}").unwrap();
            out.flush().unwrap();
        }
    }

    #[test]
    fn survives_a_kill_mid_write() {
        let dir = temp_dir("crash");
        let path = dir.join("Crash.sbd");
        SbdFile::create(&path)
            .unwrap()
            .tx(&[statement(
                "CREATE TABLE ops (seq INTEGER PRIMARY KEY, payload TEXT NOT NULL)",
                vec![],
            )])
            .unwrap();

        let mut child = Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "sbd::tests::crash_writer_child",
                "--nocapture",
                "--test-threads=1",
            ])
            .env("SBD_CRASH_CHILD", &path)
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let mut acked = 0_i64;
        for line in BufReader::new(child.stdout.take().unwrap()).lines() {
            if let Some(seq) = line.unwrap().strip_prefix("ack ") {
                acked = seq.parse().unwrap();
                if acked >= 200 {
                    break;
                }
            }
        }
        // SIGKILL on Mac and Linux, TerminateProcess on Windows: no chance to finish the write in progress.
        child.kill().unwrap();
        child.wait().unwrap();
        assert!(acked >= 200, "the writer stopped early, at op {acked}");

        let file = SbdFile::open(&path).unwrap();
        let check = file.query("PRAGMA integrity_check", &[]).unwrap();
        assert_eq!(check[0]["integrity_check"], "ok");
        let rows = file
            .query("SELECT count(*) AS n, max(seq) AS top FROM ops", &[])
            .unwrap();
        let (count, top) = (
            rows[0]["n"].as_i64().unwrap(),
            rows[0]["top"].as_i64().unwrap(),
        );
        assert!(
            top >= acked,
            "op {acked} was acknowledged but the file stops at {top}"
        );
        assert_eq!(count, top, "every op up to the last is there, with no gaps");
    }
}

/// The backup store as a backup uses it (D.7 part 4; docs/SBD_FORMAT.md, Backups: the store): made, opened directly,
/// rebuilt by Open backup, and never used where it mustn't be. store.rs tests its own parts.
#[cfg(test)]
mod store_tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(tag: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir =
            std::env::temp_dir().join(format!("sbd-storebk-{tag}-{}-{nanos}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    const PROJECT_ID: &str = "0b6e2d0a-1111-4222-8333-444455557777";
    const CONTRACT: &[u8] = b"%PDF-1.7 Harbor Lights location contract";
    const NOTES: &[u8] = b"%PDF-1.7 Harbor Lights recce notes";

    /// A project shaped as the page makes one, as far as the store reads it: `meta` with its `file_id`, and two stored
    /// files in `media_files`, one with a thumbnail.
    fn store_project(dir: &Path) -> SbdFile {
        let path = dir.join("Harbor Lights.sbd");
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch(
            "CREATE TABLE meta (id TEXT PRIMARY KEY, key TEXT NOT NULL UNIQUE, value TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL) STRICT;
             CREATE TABLE media_files (id TEXT PRIMARY KEY, sha256 TEXT NOT NULL UNIQUE, mime TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL, byte_size INTEGER NOT NULL, color_space TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, bytes BLOB NOT NULL) STRICT;
             CREATE TABLE thumbnails (id TEXT PRIMARY KEY, sha256 TEXT NOT NULL REFERENCES media_files (sha256), long_edge INTEGER NOT NULL, mime TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, bytes BLOB NOT NULL, UNIQUE (sha256, long_edge)) STRICT;",
        )
        .unwrap();
        conn.execute(
            "INSERT INTO meta VALUES ('m1', 'file_id', ?1, '', '')",
            [PROJECT_ID],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO meta VALUES ('m2', 'schema_version', '17', '', '')",
            [],
        )
        .unwrap();
        for (id, bytes) in [("f1", CONTRACT), ("f2", NOTES)] {
            conn.execute(
                "INSERT INTO media_files VALUES (?1, ?2, 'application/pdf', 0, 0, ?3, '', '', '', ?4)",
                rusqlite::params![id, sha256_hex(bytes).unwrap(), bytes.len() as i64, bytes],
            )
            .unwrap();
        }
        conn.execute(
            "INSERT INTO thumbnails VALUES ('t1', ?1, 320, 'image/jpeg', 32, 18, '', '', x'0102')",
            [sha256_hex(CONTRACT).unwrap()],
        )
        .unwrap();
        drop(conn);
        SbdFile::open(&path).unwrap()
    }

    /// A full copy, a step at a time, as the app makes one where it can't clone.
    fn full_copy(
        file: &mut SbdFile,
        name: &str,
        wait: Option<Duration>,
    ) -> Result<PathBuf, String> {
        assert!(file
            .start_backup(BackupKind::Scheduled, name, false)?
            .is_none());
        if let Some(wait) = wait {
            file.copying.as_mut().unwrap().set_store_lock_wait(wait);
        }
        loop {
            if let Some(partial) = file.step_backup()? {
                return partial.save_with(&mut |sha| file.stored_bytes(sha));
            }
        }
    }

    fn read_only(path: &Path) -> Connection {
        Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap()
    }

    fn value_of(conn: &Connection, table: &str, key: &str) -> Option<String> {
        use rusqlite::OptionalExtension;
        conn.query_row(
            &format!("SELECT value FROM {table} WHERE key = ?1"),
            [key],
            |row| row.get(0),
        )
        .optional()
        .unwrap()
    }

    fn empty_rows(path: &Path) -> i64 {
        read_only(path)
            .query_row(
                "SELECT count(*) FROM media_files WHERE length(bytes) = 0",
                [],
                |row| row.get(0),
            )
            .unwrap()
    }

    #[test]
    fn store_backup_writes_its_file_id_before_renaming_meta() {
        let dir = temp_dir("order");
        let mut file = store_project(&dir);
        file.set_store(true);
        let backup = full_copy(&mut file, "Harbor Lights 2026-12-13 09-00.sbd", None).unwrap();
        let conn = read_only(&backup);
        // No `meta`: the backup's rows are in `backup_meta`, with the store's form.
        assert!(!store::has_table(&conn, "meta").unwrap());
        assert_eq!(
            value_of(&conn, "backup_meta", "backup_store").as_deref(),
            Some("{\"format\":1}")
        );
        // Its own id, written while `meta` was still `meta`: had the rename come first there would be no id to give,
        // and the backup would carry the project's.
        let id = value_of(&conn, "backup_meta", "file_id").unwrap();
        assert_ne!(id, PROJECT_ID);
        assert_eq!(id.len(), 36);
        drop(conn);
        // Both files in the store, their rows empty; the thumbnail inline.
        let files = dir.join("Backups").join(store::FOLDER);
        for bytes in [CONTRACT, NOTES] {
            assert_eq!(
                fs::read(files.join(sha256_hex(bytes).unwrap())).unwrap(),
                bytes
            );
        }
        assert_eq!(empty_rows(&backup), 2);
        let thumb: Vec<u8> = read_only(&backup)
            .query_row("SELECT bytes FROM thumbnails", [], |row| row.get(0))
            .unwrap();
        assert_eq!(thumb, vec![1, 2]);
        // No lock and no partial left.
        let left: Vec<String> = fs::read_dir(&files)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .filter(|name| !store::is_store_name(name))
            .collect();
        assert!(left.is_empty(), "{left:?}");
        // The project itself is as it was.
        assert_eq!(
            file.query("SELECT value FROM meta WHERE key = 'file_id'", &[])
                .unwrap()[0]["value"],
            PROJECT_ID
        );
        assert_eq!(
            file.query(
                "SELECT count(*) AS n FROM media_files WHERE length(bytes) > 0",
                &[]
            )
            .unwrap()[0]["n"],
            2
        );
        drop(file);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn opened_directly_a_store_backup_is_refused_in_words() {
        let dir = temp_dir("direct");
        let mut file = store_project(&dir);
        file.set_store(true);
        let backup = full_copy(&mut file, "Harbor Lights 2026-12-13 09-00.sbd", None).unwrap();
        assert_eq!(
            SbdFile::open(&backup).err().as_deref(),
            Some(store::STORE_FORM)
        );
        // A newer form is refused as a newer version's.
        let conn = Connection::open(&backup).unwrap();
        conn.execute(
            "UPDATE backup_meta SET value = '{\"format\":2}' WHERE key = 'backup_store'",
            [],
        )
        .unwrap();
        drop(conn);
        assert_eq!(
            SbdFile::open(&backup).err().as_deref(),
            Some(store::NEWER_BACKUP)
        );
        let draft =
            dir.join(".~sbd-draft-0a1b2c3d Harbor Lights 2026-12-13 09-00 (from backup).sbd");
        assert_eq!(
            SbdFile::copy(&backup, &draft).err().as_deref(),
            Some(store::NEWER_BACKUP)
        );
        assert!(!draft.exists(), "the draft goes with the refusal");
        drop(file);
        let _ = fs::remove_dir_all(&dir);
    }

    /// The rebuild deletes and inserts rows in the draft: a trigger a received backup carries would run on those writes
    /// (S1.2, round 2), so the source is refused before anything is copied.
    #[test]
    fn open_a_copy_of_a_store_form_file_holding_a_trigger_is_refused_and_runs_nothing() {
        let dir = temp_dir("copy-trigger");
        let mut file = store_project(&dir);
        file.set_store(true);
        let backup = full_copy(&mut file, "Harbor Lights 2026-12-13 09-00.sbd", None).unwrap();
        drop(file);
        Connection::open(&backup)
            .unwrap()
            .execute_batch(
                "CREATE TABLE seen (id TEXT);
                 CREATE TRIGGER t AFTER DELETE ON media_files BEGIN INSERT INTO seen VALUES (old.id); END;",
            )
            .unwrap();
        let draft =
            dir.join(".~sbd-draft-0a1b2c3d Harbor Lights 2026-12-13 09-00 (from backup).sbd");
        assert_eq!(
            SbdFile::copy(&backup, &draft).err().as_deref(),
            Some("This file isn't a Storiiboard project.")
        );
        assert!(!draft.exists(), "no draft is made");
        // The backup itself is untouched: nothing ran in it either.
        let seen: i64 = read_only(&backup)
            .query_row("SELECT count(*) FROM seen", [], |row| row.get(0))
            .unwrap();
        assert_eq!(seen, 0);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn open_backup_rebuilds_a_whole_project_and_names_what_it_couldnt_find() {
        let dir = temp_dir("rebuild");
        let mut file = store_project(&dir);
        file.set_store(true);
        let backup = full_copy(&mut file, "Harbor Lights 2026-12-13 09-00.sbd", None).unwrap();
        drop(file);
        // Complete: every file found.
        let whole =
            dir.join(".~sbd-draft-0a1b2c3d Harbor Lights 2026-12-13 09-00 (from backup).sbd");
        let rebuilt = SbdFile::copy(&backup, &whole).unwrap().unwrap();
        assert_eq!(
            rebuilt,
            store::Rebuilt {
                stored_files: 2,
                not_found: Vec::new()
            }
        );
        let opened = SbdFile::open(&whole).unwrap();
        assert_eq!(
            opened.query("PRAGMA integrity_check", &[]).unwrap()[0]["integrity_check"],
            "ok"
        );
        assert_eq!(
            opened
                .query(
                    "SELECT count(*) AS n FROM media_files WHERE length(bytes) = byte_size",
                    &[]
                )
                .unwrap()[0]["n"],
            2
        );
        assert_eq!(
            opened
                .query("SELECT count(*) AS n FROM thumbnails", &[])
                .unwrap()[0]["n"],
            1
        );
        // A whole .sbd: `meta` again, no `backup_store`, the backup's own id (never the project's) until the page gives
        // the named copy one of its own (markTwin).
        assert!(opened
            .query("SELECT value FROM meta WHERE key = 'backup_store'", &[])
            .unwrap()
            .is_empty());
        let id = opened
            .query("SELECT value FROM meta WHERE key = 'file_id'", &[])
            .unwrap()[0]["value"]
            .clone();
        assert_ne!(id, serde_json::json!(PROJECT_ID));
        drop(opened);
        // One file gone from the store: the copy opens without it and says which.
        let files = dir.join("Backups").join(store::FOLDER);
        fs::remove_file(files.join(sha256_hex(NOTES).unwrap())).unwrap();
        let partly =
            dir.join(".~sbd-draft-0a1b2c3e Harbor Lights 2026-12-13 09-00 (from backup).sbd");
        let rebuilt = SbdFile::copy(&backup, &partly).unwrap().unwrap();
        assert_eq!(
            rebuilt,
            store::Rebuilt {
                stored_files: 2,
                not_found: vec![sha256_hex(NOTES).unwrap()]
            }
        );
        let opened = SbdFile::open(&partly).unwrap();
        assert_eq!(
            opened
                .query(
                    "SELECT count(*) AS n FROM media_files WHERE length(bytes) = 0",
                    &[]
                )
                .unwrap()[0]["n"],
            0
        );
        drop(opened);
        // The backup itself is never changed by Open backup.
        assert_eq!(empty_rows(&backup), 2);
        // A complete file (a project, an older backup) copies as before, with nothing to say.
        let plain = dir.join(".~sbd-draft-0a1b2c3f Harbor Lights (copy).sbd");
        assert_eq!(
            SbdFile::copy(&dir.join("Harbor Lights.sbd"), &plain).unwrap(),
            None
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_backup_made_while_the_lock_is_held_is_complete() {
        let dir = temp_dir("held");
        let mut file = store_project(&dir);
        file.set_store(true);
        fs::create_dir(dir.join("Backups")).unwrap();
        let files = store::prepare_folder(&dir.join("Backups")).unwrap();
        let held = store::StoreLock::take(&files, Duration::ZERO).unwrap();
        // The app waits ten seconds; here a moment.
        let backup = full_copy(
            &mut file,
            "Harbor Lights 2026-12-13 09-00.sbd",
            Some(Duration::from_millis(100)),
        )
        .unwrap();
        let conn = read_only(&backup);
        assert!(store::has_table(&conn, "meta").unwrap());
        assert!(!store::has_table(&conn, "backup_meta").unwrap());
        drop(conn);
        assert_eq!(empty_rows(&backup), 0);
        drop(held);
        assert_eq!(fs::read_dir(&files).unwrap().count(), 0);
        // With the lock let go, the next one uses the store.
        let next = full_copy(&mut file, "Harbor Lights 2026-12-13 09-05.sbd", None).unwrap();
        assert_eq!(empty_rows(&next), 2);
        drop(file);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_migration_backup_and_a_synced_folders_backups_never_use_the_store() {
        let dir = temp_dir("never");
        let mut file = store_project(&dir);
        // A backups folder inside a synced folder (kept next to a synced project): never the store.
        file.set_store(false);
        let synced = full_copy(&mut file, "Harbor Lights 2026-12-13 09-00.sbd", None).unwrap();
        assert_eq!(empty_rows(&synced), 0);
        assert!(!dir.join("Backups").join(store::FOLDER).exists());
        // A migration backup: complete, wherever the store may be used.
        file.set_store(true);
        assert!(file
            .start_backup(
                BackupKind::Migration,
                "Harbor Lights.sbd.bak-v16-2026-12-13 09-01",
                false
            )
            .unwrap()
            .is_none());
        let migration = loop {
            if let Some(partial) = file.step_backup().unwrap() {
                break partial
                    .save_with(&mut |sha| file.stored_bytes(sha))
                    .unwrap();
            }
        };
        assert_eq!(empty_rows(&migration), 0);
        assert!(store::has_table(&read_only(&migration), "meta").unwrap());
        drop(file);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_backup_with_nothing_to_store_stays_complete_and_makes_no_files_folder() {
        let dir = temp_dir("nothing");
        let mut file = store_project(&dir);
        file.tx(&[Statement {
            sql: "DELETE FROM thumbnails".into(),
            params: vec![],
        }])
        .unwrap();
        file.tx(&[Statement {
            sql: "DELETE FROM media_files".into(),
            params: vec![],
        }])
        .unwrap();
        file.set_store(true);
        let backup = full_copy(&mut file, "Harbor Lights 2026-12-13 09-00.sbd", None).unwrap();
        let conn = read_only(&backup);
        assert!(store::has_table(&conn, "meta").unwrap());
        assert!(!store::has_table(&conn, "backup_meta").unwrap());
        drop(conn);
        assert!(!dir.join("Backups").join(store::FOLDER).exists());
        drop(file);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn open_backup_holds_the_stores_lock_while_it_rebuilds() {
        let dir = temp_dir("open-lock");
        let mut file = store_project(&dir);
        file.set_store(true);
        let backup = full_copy(&mut file, "Harbor Lights 2026-12-13 09-00.sbd", None).unwrap();
        drop(file);
        // A crash's leftover lock: Open backup takes it over (only a taker removes it), and lets go once rebuilt.
        let lock = dir.join("Backups").join(store::FOLDER).join(".lock");
        fs::write(&lock, "a crash's leftover").unwrap();
        fs::OpenOptions::new()
            .write(true)
            .open(&lock)
            .unwrap()
            .set_modified(SystemTime::now() - Duration::from_secs(60 * 60))
            .unwrap();
        let draft =
            dir.join(".~sbd-draft-0a1b2c3d Harbor Lights 2026-12-13 09-00 (from backup).sbd");
        let rebuilt = SbdFile::copy(&backup, &draft).unwrap().unwrap();
        assert!(rebuilt.not_found.is_empty());
        assert!(!lock.exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_lock_lost_before_the_rename_fails_the_backup_and_leaves_nothing() {
        let dir = temp_dir("lost");
        let mut file = store_project(&dir);
        file.set_store(true);
        // Just before the last check before the rename, another takes the lock over.
        let files = dir.join("Backups").join(store::FOLDER);
        let taken: std::rc::Rc<std::cell::RefCell<Option<store::StoreLock>>> =
            std::rc::Rc::default();
        let keep = taken.clone();
        let hook_files = files.clone();
        backup::BEFORE_RENAME.with(|hook| {
            *hook.borrow_mut() = Some(Box::new(move |_: &Path| {
                let lock = hook_files.join(".lock");
                fs::OpenOptions::new()
                    .write(true)
                    .open(&lock)
                    .unwrap()
                    .set_modified(SystemTime::now() - Duration::from_secs(60 * 60))
                    .unwrap();
                *keep.borrow_mut() = store::StoreLock::take(&hook_files, Duration::ZERO);
            }))
        });
        let made = full_copy(&mut file, "Harbor Lights 2026-12-13 09-00.sbd", None);
        backup::BEFORE_RENAME.with(|hook| *hook.borrow_mut() = None);
        assert_eq!(made, Err(store::LOCK_LOST.to_string()));
        assert!(taken.borrow().is_some());
        let backups: Vec<String> = fs::read_dir(dir.join("Backups"))
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .filter(|name| name != store::FOLDER)
            .collect();
        assert!(
            backups.is_empty(),
            "no backup named and no partial left: {backups:?}"
        );
        drop(taken);
        drop(file);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn open_backups_lock_is_held_against_a_sweep() {
        let dir = temp_dir("open-vs-sweep");
        let mut file = store_project(&dir);
        file.set_store(true);
        let backup = full_copy(&mut file, "Harbor Lights 2026-12-13 09-00.sbd", None).unwrap();
        drop(file);
        let swept: Arc<Mutex<Option<store::Swept>>> = Arc::default();
        let seen = swept.clone();
        OPEN_BACKUP_MID.with(|hook| {
            *hook.borrow_mut() = Some(Box::new(move |backups: &Path| {
                *seen.lock().unwrap() = Some(store::sweep(backups).unwrap());
            }))
        });
        let draft =
            dir.join(".~sbd-draft-0a1b2c3d Harbor Lights 2026-12-13 09-00 (from backup).sbd");
        let rebuilt = SbdFile::copy(&backup, &draft);
        OPEN_BACKUP_MID.with(|hook| *hook.borrow_mut() = None);
        assert_eq!(swept.lock().unwrap().as_ref(), Some(&store::Swept::Held));
        assert!(rebuilt.unwrap().unwrap().not_found.is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_copy_made_without_the_lock_says_which_files_it_didnt_find() {
        let dir = temp_dir("open-no-lock");
        let mut file = store_project(&dir);
        file.set_store(true);
        let backup = full_copy(&mut file, "Harbor Lights 2026-12-13 09-00.sbd", None).unwrap();
        drop(file);
        let files = dir.join("Backups").join(store::FOLDER);
        // Another holds the lock past Open backup's wait (a moment here), and a file goes meanwhile.
        let held = store::StoreLock::take(&files, Duration::ZERO).unwrap();
        fs::remove_file(files.join(sha256_hex(NOTES).unwrap())).unwrap();
        OPEN_BACKUP_LOCK_WAIT.with(|wait| wait.set(Duration::from_millis(100)));
        let draft =
            dir.join(".~sbd-draft-0a1b2c3d Harbor Lights 2026-12-13 09-00 (from backup).sbd");
        let rebuilt = SbdFile::copy(&backup, &draft);
        OPEN_BACKUP_LOCK_WAIT.with(|wait| wait.set(store::LOCK_WAIT));
        assert_eq!(
            rebuilt.unwrap(),
            Some(store::Rebuilt {
                stored_files: 2,
                not_found: vec![sha256_hex(NOTES).unwrap()]
            })
        );
        assert!(held.still_held());
        drop(held);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_failed_backup_that_cant_be_deleted_is_said_by_name() {
        let dir = temp_dir("discard");
        let (named, partial) = (
            dir.join("Harbor Lights 2026-12-13 09-00.sbd"),
            dir.join("Harbor Lights 2026-12-13 09-00.sbd.partial"),
        );
        fs::write(&named, "failed").unwrap();
        assert_eq!(backup::discard_named(&named, &partial), Ok(()));
        assert!(!named.exists() && !partial.exists());
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            fs::write(&named, "failed").unwrap();
            // Held open by another program that shares nothing: neither deleted nor renamed.
            let open = fs::OpenOptions::new()
                .read(true)
                .share_mode(0)
                .open(&named)
                .unwrap();
            assert_eq!(
                backup::discard_named(&named, &partial),
                Err("Harbor Lights 2026-12-13 09-00.sbd".to_string())
            );
            drop(open);
            assert_eq!(
                backup::not_deleted("Harbor Lights 2026-12-13 09-00.sbd"),
                "The failed backup \"Harbor Lights 2026-12-13 09-00.sbd\" couldn't be deleted: delete it from the Backups folder."
            );
        }
        let _ = fs::remove_dir_all(&dir);
    }

    /// On a Mac a backup is an APFS clone, which shares the project's blocks: it keeps every byte inline.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_clone_never_uses_the_store() {
        let dir = temp_dir("clone");
        let mut file = store_project(&dir);
        file.set_store(true);
        let clone = file
            .start_backup(
                BackupKind::Scheduled,
                "Harbor Lights 2026-12-13 09-00.sbd",
                true,
            )
            .unwrap();
        let clone = clone.expect("the temp folder is on APFS");
        assert_eq!(empty_rows(&clone), 0);
        assert!(store::has_table(&read_only(&clone), "meta").unwrap());
        drop(file);
        let _ = fs::remove_dir_all(&dir);
    }
}

/// The one complete copy (docs/SBD_FORMAT.md): the order, the listing's forms and the delete guard, with marks
/// written by hand (brief 2's writer doesn't exist yet).
#[cfg(test)]
mod complete_copy_tests {
    use super::*;
    use crate::backup::Form;
    use std::cell::Cell;
    use std::rc::Rc;
    use std::time::UNIX_EPOCH;

    fn temp_dir(tag: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir =
            std::env::temp_dir().join(format!("sbd-complete-{tag}-{}-{nanos}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn new_file(dir: &Path, name: &str) -> SbdFile {
        let mut file = SbdFile::create(&dir.join(name)).unwrap();
        file.tx(&[Statement {
            sql: "CREATE TABLE shots (id TEXT PRIMARY KEY)".into(),
            params: vec![],
        }])
        .unwrap();
        file
    }

    fn table() -> Json {
        let path: PathBuf = [env!("CARGO_MANIFEST_DIR"), "testdata", "backup-order.json"]
            .iter()
            .collect();
        serde_json::from_str(&fs::read_to_string(path).unwrap()).unwrap()
    }

    fn strings(value: &Json) -> Vec<String> {
        value
            .as_array()
            .unwrap()
            .iter()
            .map(|name| name.as_str().unwrap().to_owned())
            .collect()
    }

    /// The shared table (testdata/backup-order.json; the page's side is src/core/storage/backupsComplete.test.ts).
    #[test]
    fn orders_backups_and_finds_the_complete_copy_by_the_shared_table() {
        let table = table();
        for case in table["order"].as_array().unwrap() {
            let stem = case["stem"].as_str().unwrap();
            let mut names: Vec<String> = strings(&case["names"])
                .into_iter()
                .filter(|name| is_backup_name(stem, name))
                .collect();
            names.sort_by(|a, b| backup_order(stem, b, a));
            assert_eq!(names, strings(&case["newestFirst"]), "{}", case["case"]);
        }
        for case in table["complete"].as_array().unwrap() {
            let stem = case["stem"].as_str().unwrap();
            let backups: Vec<(String, Form)> = case["backups"]
                .as_array()
                .unwrap()
                .iter()
                .map(|backup| {
                    let form = if backup["marked"].as_bool().unwrap() {
                        Form::Marked
                    } else {
                        Form::Complete
                    };
                    (backup["name"].as_str().unwrap().to_owned(), form)
                })
                .collect();
            let found = complete_copy(
                stem,
                backups.iter().map(|(name, form)| (name.as_str(), *form)),
                case["now"].as_str(),
            );
            assert_eq!(
                found.map(|(name, _)| name),
                case["complete"].as_str(),
                "{}",
                case["case"]
            );
            assert_eq!(
                found.is_some_and(|(_, for_whole)| for_whole),
                case["forWhole"].as_bool().unwrap(),
                "{}",
                case["case"]
            );
        }
    }

    #[test]
    fn a_name_dated_after_now_is_after_it_only_past_its_minute() {
        let stem = "Harbor Lights";
        assert!(!dated_after(
            stem,
            "Harbor Lights 2026-12-18 09-05 (3).sbd",
            "2026-12-18 09-05"
        ));
        assert!(dated_after(
            stem,
            "Harbor Lights 2026-12-18 09-06.sbd",
            "2026-12-18 09-05"
        ));
        assert!(!dated_after(
            stem,
            "Robin Vale 2027-12-18 09-06.sbd",
            "2026-12-18 09-05"
        ));
    }

    #[test]
    fn the_guard_refuses_the_newest_marked_and_an_unknown_that_could_be_newer() {
        let stem = "Harbor Lights";
        let older = "Harbor Lights 2026-12-17 09-00.sbd";
        let newer = "Harbor Lights 2026-12-18 09-00.sbd";
        let between = "Harbor Lights 2026-12-17 18-00.sbd";
        let later = "Harbor Lights 2026-12-18 09-00 (2).sbd";
        let both = [
            (older.to_owned(), Form::Marked),
            (newer.to_owned(), Form::Marked),
        ];
        assert_eq!(
            guard_delete(stem, newer, Form::Marked, &both, None, None),
            Err(COMPLETE_KEPT.to_string())
        );
        assert_eq!(
            guard_delete(stem, older, Form::Marked, &both, None, None),
            Ok(())
        );
        // The marked copy this run last named, while it reads as marked (brief 2 remembers it).
        assert!(guard_delete(stem, older, Form::Marked, &both, Some(older), None).is_err());
        assert_eq!(
            guard_delete(stem, older, Form::Complete, &both, Some(older), None),
            Ok(())
        );
        // An unknown: refused when dated after the newest known marked, or with none known.
        assert!(guard_delete(stem, later, Form::Unknown, &both, None, None).is_err());
        assert_eq!(
            guard_delete(stem, between, Form::Unknown, &both, None, None),
            Ok(())
        );
        assert!(guard_delete(stem, between, Form::Unknown, &[], None, None).is_err());
        // None marked and none unknown: everything goes.
        let none = [
            (older.to_owned(), Form::Complete),
            (newer.to_owned(), Form::Store),
        ];
        for (name, form) in [
            (older, Form::Complete),
            (newer, Form::Store),
            (between, Form::Other),
        ] {
            assert_eq!(guard_delete(stem, name, form, &none, None, None), Ok(()));
        }
    }

    /// A backup written by hand beside a project: `meta` as a project's, and a mark naming `marked_as` when given.
    fn write_backup(dir: &Path, name: &str, marked_as: Option<&str>) {
        let conn = Connection::open(dir.join(name)).unwrap();
        conn.execute_batch(
            "CREATE TABLE meta (id TEXT PRIMARY KEY, key TEXT NOT NULL UNIQUE, value TEXT, created_at TEXT, updated_at TEXT);
             INSERT INTO meta VALUES ('1', 'schema_version', '17', '', ''), ('2', 'file_id', 'id-harbor', '', ''),
               ('3', 'app_version', '0.9.0', '', '');",
        )
        .unwrap();
        if let Some(marked_as) = marked_as {
            let mark = serde_json::json!({
                "name": marked_as, "file_id": "id-harbor", "app_version": "0.9.0", "at": "2026-12-18T14:05:31Z"
            });
            conn.execute(
                "INSERT INTO meta VALUES ('4', ?1, ?2, '', '')",
                [backup::MARK_KEY, &mark.to_string()],
            )
            .unwrap();
        }
    }

    /// A project open in `files`, with its Backups folder: the folder, and the handle.
    fn open_project(dir: &Path, files: &OpenFiles) -> (PathBuf, u32) {
        let handle = files.add_for_test(new_file(dir, "Harbor Lights.sbd"));
        let backups = dir.join("Backups");
        fs::create_dir_all(&backups).unwrap();
        (backups, handle)
    }

    /// Counts every form read on this thread, and fails the test if one runs while `handle`'s lock is held.
    fn watch_reads(
        files: &Arc<OpenFiles>,
        handle: u32,
        unknown: Option<&'static str>,
    ) -> Rc<Cell<usize>> {
        let reads = Rc::new(Cell::new(0));
        let (counted, files) = (Rc::clone(&reads), Arc::clone(files));
        backup::READ_FORM.with(|hook| {
            *hook.borrow_mut() = Some(Box::new(move |path: &Path| {
                counted.set(counted.get() + 1);
                let entry = files.entry(handle).unwrap();
                assert!(
                    entry.try_lock().is_ok(),
                    "a backup opened under the project's lock"
                );
                let named = path.file_name().and_then(|name| name.to_str());
                (named.is_some() && named == unknown).then_some(Form::Unknown)
            }));
        });
        reads
    }

    fn unwatch() {
        backup::READ_FORM.with(|hook| *hook.borrow_mut() = None);
    }

    #[test]
    fn lists_each_backups_form_off_the_lock_once_and_its_complete_copy() {
        let dir = temp_dir("complete-list");
        let files = Arc::new(OpenFiles::default());
        let (backups, handle) = open_project(&dir, &files);
        let older = "Harbor Lights 2026-12-17 09-00.sbd";
        let newer = "Harbor Lights 2026-12-18 09-00.sbd";
        let ahead = "Harbor Lights 2026-12-20 09-00.sbd";
        let plain = "Harbor Lights 2026-12-18 09-05.sbd";
        let empty = "Harbor Lights 2026-12-18 09-10.sbd";
        write_backup(&backups, older, Some(older));
        write_backup(&backups, newer, Some(newer));
        write_backup(&backups, ahead, Some(ahead));
        write_backup(&backups, plain, None);
        fs::write(backups.join(empty), b"").unwrap();
        // Another project's marked backup in the same folder is never this one's.
        write_backup(
            &backups,
            "Robin Vale 2026-12-19 09-00.sbd",
            Some("Robin Vale 2026-12-19 09-00.sbd"),
        );
        let reads = watch_reads(&files, handle, None);

        let listed = files
            .list_backups(handle, Some("2026-12-18 12-00"))
            .unwrap();
        let row = |name: &str| listed.iter().find(|backup| backup.name == name).unwrap();
        assert_eq!(listed.len(), 5);
        assert_eq!(
            (row(older).form, row(older).marked, row(older).complete),
            ("complete", true, false)
        );
        assert_eq!(
            (row(newer).form, row(newer).marked, row(newer).complete),
            ("complete", true, true)
        );
        // Dated after now: never the complete copy while one at or before now is marked.
        assert_eq!((row(ahead).marked, row(ahead).complete), (true, false));
        assert_eq!((row(plain).form, row(plain).marked), ("complete", false));
        assert_eq!((row(empty).form, row(empty).marked), ("other", false));
        assert_eq!(reads.get(), 5);

        // Read again: nothing opened, every answer from the cache.
        let again = files
            .list_backups(handle, Some("2026-12-18 12-00"))
            .unwrap();
        assert_eq!(again, listed);
        assert_eq!(reads.get(), 5);
        // With no now, nothing is left out; with the clock set back, the newest marked one, for the label.
        let no_now = files.list_backups(handle, None).unwrap();
        assert!(
            no_now
                .iter()
                .find(|backup| backup.name == ahead)
                .unwrap()
                .complete
        );
        let back = files
            .list_backups(handle, Some("2026-12-01 08-00"))
            .unwrap();
        assert!(
            back.iter()
                .find(|backup| backup.name == ahead)
                .unwrap()
                .complete
        );

        // A file that changed is read again: opened in place, its app version rewritten, it unmarks.
        Connection::open(backups.join(newer))
            .unwrap()
            .execute(
                "UPDATE meta SET value = '0.9.1-longer' WHERE key = 'app_version'",
                [],
            )
            .unwrap();
        let changed = files
            .list_backups(handle, Some("2026-12-18 12-00"))
            .unwrap();
        assert_eq!(reads.get(), 6);
        let row = |name: &str| changed.iter().find(|backup| backup.name == name).unwrap();
        assert_eq!((row(newer).marked, row(newer).complete), (false, false));
        assert!(row(older).complete);

        // A now it can't read, or one naming no real minute, is taken as none: the listing never fails for it.
        let no_now = files.list_backups(handle, None).unwrap();
        for unreadable in ["2026-12-18 12:00", "2026-02-30 09-00"] {
            assert_eq!(
                files.list_backups(handle, Some(unreadable)).unwrap(),
                no_now
            );
        }
        assert_eq!(reads.get(), 6);
        unwatch();
        files.close(handle).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn lists_a_backup_it_cant_read_as_unknown_and_reads_it_again_next_time() {
        let dir = temp_dir("complete-unknown");
        let files = Arc::new(OpenFiles::default());
        let (backups, handle) = open_project(&dir, &files);
        let name = "Harbor Lights 2026-12-18 09-00.sbd";
        write_backup(&backups, name, Some(name));
        let reads = watch_reads(&files, handle, Some(name));
        let listed = files
            .list_backups(handle, Some("2026-12-18 12-00"))
            .unwrap();
        assert_eq!(
            (listed[0].form, listed[0].marked, listed[0].complete),
            ("unknown", false, false)
        );
        unwatch();
        let reads_before = reads.get();
        let listed = files
            .list_backups(handle, Some("2026-12-18 12-00"))
            .unwrap();
        assert_eq!(
            (listed[0].form, listed[0].marked, listed[0].complete),
            ("complete", true, true)
        );
        assert_eq!(reads_before, 1);
        files.close(handle).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_mark_read_that_meets_a_lock_is_unknown_and_never_cached() {
        let dir = temp_dir("complete-mark-busy");
        let files = Arc::new(OpenFiles::default());
        let (backups, handle) = open_project(&dir, &files);
        let name = "Harbor Lights 2026-12-18 09-00.sbd";
        write_backup(&backups, name, Some(name));
        let reads = watch_reads(&files, handle, None);
        // Between the form's read and the mark's, another connection takes the file (the read's own transaction ended
        // by hand, as a gap would leave it): the mark's query is refused as busy.
        let holder: Rc<std::cell::RefCell<Option<Connection>>> =
            Rc::new(std::cell::RefCell::new(None));
        let (held, at) = (Rc::clone(&holder), backups.join(name));
        backup::MARK_READ.with(|hook| {
            *hook.borrow_mut() = Some(Box::new(move |conn: &Connection| {
                conn.execute_batch("ROLLBACK").unwrap();
                let other = Connection::open(&at).unwrap();
                other.execute_batch("BEGIN EXCLUSIVE").unwrap();
                *held.borrow_mut() = Some(other);
            }));
        });
        let listed = files
            .list_backups(handle, Some("2026-12-18 12-00"))
            .unwrap();
        backup::MARK_READ.with(|hook| *hook.borrow_mut() = None);
        if let Some(other) = holder.borrow_mut().take() {
            other.execute_batch("COMMIT").unwrap();
        } else {
            panic!("the mark's read never ran");
        }
        assert_eq!(
            (listed[0].form, listed[0].marked, listed[0].complete),
            ("unknown", false, false)
        );
        // Not cached: the next listing reads it again, finds it marked, and keeps that.
        for _ in 0..2 {
            let listed = files
                .list_backups(handle, Some("2026-12-18 12-00"))
                .unwrap();
            assert_eq!(
                (listed[0].form, listed[0].marked, listed[0].complete),
                ("complete", true, true)
            );
        }
        assert_eq!(reads.get(), 2);
        unwatch();
        files.close(handle).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_delete_guard_keeps_the_newest_marked_backup_and_opens_nothing_under_the_lock() {
        let dir = temp_dir("complete-guard");
        let files = Arc::new(OpenFiles::default());
        let (backups, handle) = open_project(&dir, &files);
        let older = "Harbor Lights 2026-12-17 09-00.sbd";
        let newer = "Harbor Lights 2026-12-18 09-00.sbd";
        let plain = "Harbor Lights 2026-12-18 09-05.sbd";
        for (name, marked) in [(older, true), (newer, true), (plain, false)] {
            write_backup(&backups, name, marked.then_some(name));
        }
        // With no cached answer: only that one file is read, and with nothing else known it is the newest marked.
        let reads = watch_reads(&files, handle, None);
        assert_eq!(
            files.delete_backup(handle, newer),
            Err(COMPLETE_KEPT.to_string())
        );
        assert_eq!(reads.get(), 1);
        assert!(backups.join(newer).exists());
        // From the cache, once listed: the newest is refused, an older marked one goes, and an unmarked one.
        files
            .list_backups(handle, Some("2026-12-18 12-00"))
            .unwrap();
        let listed_reads = reads.get();
        assert_eq!(
            files.delete_backup(handle, newer),
            Err(COMPLETE_KEPT.to_string())
        );
        files.delete_backup(handle, older).unwrap();
        files.delete_backup(handle, plain).unwrap();
        assert_eq!(reads.get(), listed_reads, "answered from the cache");
        assert!(!backups.join(older).exists() && !backups.join(plain).exists());
        assert!(backups.join(newer).exists());
        // The name check still comes first.
        assert_eq!(
            files.delete_backup(handle, "Robin Vale 2026-12-18 09-00.sbd"),
            Err(
                "\"Robin Vale 2026-12-18 09-00.sbd\" isn't a backup name for this project."
                    .to_string()
            )
        );
        unwatch();
        files.close(handle).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_delete_guard_leaves_an_unknown_backup_that_could_be_newer() {
        let dir = temp_dir("complete-guard-unknown");
        let files = Arc::new(OpenFiles::default());
        let (backups, handle) = open_project(&dir, &files);
        let marked = "Harbor Lights 2026-12-17 09-00.sbd";
        let before = "Harbor Lights 2026-12-16 09-00.sbd";
        let after = "Harbor Lights 2026-12-18 09-00.sbd";
        write_backup(&backups, marked, Some(marked));
        write_backup(&backups, before, None);
        write_backup(&backups, after, None);
        files
            .list_backups(handle, Some("2026-12-18 12-00"))
            .unwrap();
        // Changed since it was read, and now it can't be read.
        for name in [before, after] {
            fs::write(backups.join(name), b"changed").unwrap();
        }
        watch_reads(&files, handle, Some(after));
        assert_eq!(
            files.delete_backup(handle, after),
            Err(UNREAD_KEPT.to_string())
        );
        unwatch();
        watch_reads(&files, handle, Some(before));
        files.delete_backup(handle, before).unwrap();
        unwatch();
        assert!(backups.join(after).exists() && !backups.join(before).exists());
        files.close(handle).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_delete_guard_allows_any_backup_where_none_is_marked_or_unknown() {
        let dir = temp_dir("complete-guard-none");
        let files = Arc::new(OpenFiles::default());
        let (backups, handle) = open_project(&dir, &files);
        let names = [
            "Harbor Lights 2026-12-17 09-00.sbd",
            "Harbor Lights 2026-12-18 09-00.sbd",
            "Harbor Lights 2026-12-18 09-00 (2).sbd",
        ];
        for name in names {
            write_backup(&backups, name, None);
        }
        fs::write(backups.join("Harbor Lights 2026-12-19 09-00.sbd"), b"").unwrap();
        for name in names.iter().rev() {
            files.delete_backup(handle, name).unwrap();
        }
        files
            .delete_backup(handle, "Harbor Lights 2026-12-19 09-00.sbd")
            .unwrap();
        assert!(files.list_backups(handle, None).unwrap().is_empty());
        files.close(handle).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_listing_without_now_opens_no_backup_and_sends_no_form_it_did_not_read() {
        let dir = temp_dir("complete-no-now");
        let files = Arc::new(OpenFiles::default());
        let (backups, handle) = open_project(&dir, &files);
        let marked = "Harbor Lights 2026-12-17 09-00.sbd";
        let plain = "Harbor Lights 2026-12-18 09-00.sbd";
        write_backup(&backups, marked, Some(marked));
        write_backup(&backups, plain, None);
        let reads = watch_reads(&files, handle, None);
        // A cold cache: names, sizes and times only, nothing opened, no form and nothing marked.
        let cold = files.list_backups(handle, None).unwrap();
        assert_eq!(reads.get(), 0);
        assert_eq!(cold.len(), 2);
        assert!(cold
            .iter()
            .all(|backup| backup.form.is_empty() && !backup.marked && !backup.complete));
        let wire = serde_json::to_value(&cold[0]).unwrap();
        assert!(wire.get("form").is_none(), "a form not read goes absent");
        assert!(wire.get("name").is_some() && wire.get("bytes").is_some());
        // With the page's clock each is read once; after that, a listing without now answers from the cache.
        files
            .list_backups(handle, Some("2026-12-18 12-00"))
            .unwrap();
        assert_eq!(reads.get(), 2);
        let warm = files.list_backups(handle, None).unwrap();
        assert_eq!(reads.get(), 2);
        let row = |name: &str| warm.iter().find(|backup| backup.name == name).unwrap();
        assert_eq!(
            (row(marked).form, row(marked).marked, row(marked).complete),
            ("complete", true, true)
        );
        assert_eq!((row(plain).form, row(plain).marked), ("complete", false));
        unwatch();
        files.close(handle).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn two_projects_in_one_backups_folder_keep_each_others_cached_forms() {
        let dir = temp_dir("complete-two-projects");
        let files = Arc::new(OpenFiles::default());
        let (backups, harbor) = open_project(&dir, &files);
        let robin = files.add_for_test(new_file(&dir, "Robin Vale.sbd"));
        write_backup(&backups, "Harbor Lights 2026-12-18 09-00.sbd", None);
        write_backup(&backups, "Robin Vale 2026-12-18 09-00.sbd", None);
        let reads = watch_reads(&files, harbor, None);
        let now = Some("2026-12-18 12-00");
        files.list_backups(harbor, now).unwrap();
        files.list_backups(robin, now).unwrap();
        assert_eq!(reads.get(), 2);
        // Each listing forgets only its own project's names: neither empties the other's.
        files.list_backups(harbor, now).unwrap();
        files.list_backups(robin, now).unwrap();
        files.list_backups(harbor, now).unwrap();
        assert_eq!(reads.get(), 2);
        // A backup of this project that went is forgotten.
        let gone = backups.join("Harbor Lights 2026-12-18 09-00.sbd");
        fs::remove_file(&gone).unwrap();
        files.list_backups(harbor, now).unwrap();
        assert!(!files.0.lock().unwrap().forms.contains_key(&gone));
        unwatch();
        files.close(harbor).unwrap();
        files.close(robin).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn deleting_a_backup_that_is_no_longer_there_says_not_found() {
        let dir = temp_dir("complete-gone");
        let files = Arc::new(OpenFiles::default());
        let (backups, handle) = open_project(&dir, &files);
        let gone = "Harbor Lights 2026-12-18 09-00.sbd";
        let expected = fs::remove_file(backups.join(gone)).map_err(text);
        assert!(expected.is_err());
        let reads = watch_reads(&files, handle, None);
        assert_eq!(files.delete_backup(handle, gone), expected);
        assert_eq!(reads.get(), 0);
        unwatch();
        files.close(handle).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_guard_keeps_the_listed_complete_copy_beside_a_mark_dated_next_year() {
        let dir = temp_dir("complete-next-year");
        let files = Arc::new(OpenFiles::default());
        let (backups, handle) = open_project(&dir, &files);
        let complete = "Harbor Lights 2026-12-18 09-00.sbd";
        let ahead = "Harbor Lights 2027-12-18 09-00.sbd";
        write_backup(&backups, complete, Some(complete));
        write_backup(&backups, ahead, Some(ahead));
        let listed = files
            .list_backups(handle, Some("2026-12-18 12-00"))
            .unwrap();
        assert!(
            listed
                .iter()
                .find(|backup| backup.name == complete)
                .unwrap()
                .complete
        );
        for name in [complete, ahead] {
            assert_eq!(
                files.delete_backup(handle, name),
                Err(COMPLETE_KEPT.to_string())
            );
        }
        assert!(backups.join(complete).exists() && backups.join(ahead).exists());
        // The pure guard: the listed copy is refused while marked or unknown, never once it reads as something else.
        let known = [(ahead.to_owned(), Form::Marked)];
        let stem = "Harbor Lights";
        for form in [Form::Marked, Form::Unknown] {
            assert!(guard_delete(stem, complete, form, &known, None, Some(complete)).is_err());
        }
        assert_eq!(
            guard_delete(stem, complete, Form::Complete, &known, None, Some(complete)),
            Ok(())
        );
        assert_eq!(
            guard_delete(stem, complete, Form::Marked, &known, None, None),
            Ok(())
        );
        files.close(handle).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_stamp_names_a_real_minute_for_the_order_and_the_page_clock() {
        for real in [
            "2026-12-18 09-05",
            "2028-02-29 23-59",
            "2000-02-29 00-00",
            "1000-01-01 00-00",
        ] {
            assert!(is_calendar_stamp(real), "{real}");
        }
        for impossible in [
            "2026-02-30 09-00",
            "2026-13-40 25-61",
            "2026-02-29 09-00",
            "1900-02-29 09-00",
            "2026-04-31 09-00",
            "2026-00-10 09-00",
            "2026-12-00 09-00",
            "2026-12-18 24-00",
            "2026-12-18 09-60",
            "0999-12-18 09-00",
            "2026-12-18T09-00",
        ] {
            assert!(!is_calendar_stamp(impossible), "{impossible}");
        }
        // The name checks before a write or a delete keep the shape alone, as the page's isBackupName does.
        assert!(is_backup_name(
            "Harbor Lights",
            "Harbor Lights 2026-02-30 09-00.sbd"
        ));
        assert_eq!(
            backup_key("Harbor Lights", "Harbor Lights 2026-02-30 09-00.sbd"),
            None
        );
    }
}

/// The day's whole copy (docs/SBD_FORMAT.md, "Backups: the one complete copy"): when a copy is whole, its mark and
/// check, a failed check and one that couldn't read, and this run's memory of them.
#[cfg(test)]
mod whole_copy_tests {
    use super::*;
    use crate::backup::{Checked, Form, Saved};
    use std::cell::{Cell, RefCell};
    use std::rc::Rc;
    use std::time::UNIX_EPOCH;

    const CONTRACT: &[u8] = b"%PDF-1.7 Harbor Lights location contract";
    const NOTES: &[u8] = b"%PDF-1.7 Harbor Lights recce notes";
    const LUT: &str = "TITLE \"Harbor Lights day\"\nLUT_3D_SIZE 2\n";

    fn temp_dir(tag: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir =
            std::env::temp_dir().join(format!("sbd-whole-{tag}-{}-{nanos}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// A project shaped as the page makes one, as far as a whole copy reads it: `meta` with its `file_id`, schema 17 and
    /// app version, two stored files (one with a thumbnail), a LUT, and a table with an index.
    fn write_project(dir: &Path) -> PathBuf {
        let path = dir.join("Harbor Lights.sbd");
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch(
            "BEGIN;
             CREATE TABLE meta (id TEXT PRIMARY KEY, key TEXT NOT NULL UNIQUE, value TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL) STRICT;
             INSERT INTO meta VALUES ('m1', 'file_id', '0b6e2d0a-1111-4222-8333-444455557777', '', ''),
               ('m2', 'schema_version', '17', '', ''), ('m3', 'app_version', '0.9.0', '', '');
             CREATE TABLE media_files (id TEXT PRIMARY KEY, sha256 TEXT NOT NULL UNIQUE, mime TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL, byte_size INTEGER NOT NULL, color_space TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, bytes BLOB NOT NULL) STRICT;
             CREATE TABLE thumbnails (id TEXT PRIMARY KEY, sha256 TEXT NOT NULL REFERENCES media_files (sha256), long_edge INTEGER NOT NULL, mime TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, bytes BLOB NOT NULL, UNIQUE (sha256, long_edge)) STRICT;
             CREATE TABLE luts (id TEXT PRIMARY KEY, sha256 TEXT NOT NULL UNIQUE, name TEXT NOT NULL, file_name TEXT NOT NULL, byte_size INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, cube TEXT NOT NULL) STRICT;
             CREATE TABLE shots (id TEXT PRIMARY KEY, name TEXT NOT NULL);
             CREATE INDEX shots_name ON shots (name);",
        )
        .unwrap();
        for (id, bytes) in [("f1", CONTRACT), ("f2", NOTES)] {
            conn.execute(
                "INSERT INTO media_files VALUES (?1, ?2, 'application/pdf', 0, 0, ?3, '', '', '', ?4)",
                rusqlite::params![id, sha256_hex(bytes).unwrap(), bytes.len() as i64, bytes],
            )
            .unwrap();
        }
        conn.execute(
            "INSERT INTO thumbnails VALUES ('t1', ?1, 320, 'image/jpeg', 32, 18, '', '', x'0102')",
            [sha256_hex(CONTRACT).unwrap()],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO luts VALUES ('l1', ?1, 'Day', 'day.cube', ?2, '', '', ?3)",
            rusqlite::params![sha256_hex(LUT.as_bytes()).unwrap(), LUT.len() as i64, LUT],
        )
        .unwrap();
        for i in 0..200 {
            conn.execute(
                "INSERT INTO shots VALUES (?1, ?2)",
                [
                    format!("s{i}"),
                    format!("Harbor Lights shot {i:03} at the pier"),
                ],
            )
            .unwrap();
        }
        conn.execute_batch("COMMIT").unwrap();
        drop(conn);
        path
    }

    /// The project open in `files`, its backups placed beside it with the store allowed, as `sbd_place_backups` does for
    /// a project outside a synced folder.
    fn open(files: &OpenFiles, path: &Path) -> u32 {
        let handle = files.add_for_test(SbdFile::open(path).unwrap());
        files
            .with(handle, |file| {
                file.set_store(true);
                Ok(())
            })
            .unwrap();
        handle
    }

    /// A scheduled full copy through the app's own path (`back_up`), no clone asked.
    fn back_up_now(files: &OpenFiles, handle: u32, name: &str) {
        assert!(!back_up(files, handle, BackupKind::Scheduled, name, false).unwrap());
    }

    fn name(at: &str) -> String {
        format!("Harbor Lights {at}.sbd")
    }

    fn form(dir: &Path, name: &str) -> Form {
        backup::read_form(&dir.join("Backups").join(name), name)
    }

    /// How many rows hold the mark, in `meta` or `backup_meta`.
    fn marks(path: &Path) -> i64 {
        let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        let table = if store::has_table(&conn, "meta").unwrap() {
            "meta"
        } else {
            "backup_meta"
        };
        conn.query_row(
            &format!("SELECT count(*) FROM {table} WHERE key = ?1"),
            [backup::MARK_KEY],
            |row| row.get(0),
        )
        .unwrap()
    }

    /// Every `-journal` file in the backups folder: none may ever be beside a partial.
    fn journals(dir: &Path) -> Vec<String> {
        fs::read_dir(dir.join("Backups"))
            .map(|entries| {
                entries
                    .map(|entry| entry.unwrap().file_name().into_string().unwrap())
                    .filter(|name| name.ends_with("-journal"))
                    .collect()
            })
            .unwrap_or_default()
    }

    /// Counts the whole checks on this thread; `answer` stands for each one's when given.
    fn count_checks(answer: Option<Checked>) -> Rc<Cell<usize>> {
        let count = Rc::new(Cell::new(0));
        let counted = Rc::clone(&count);
        backup::CHECK_WHOLE.with(|hook| {
            *hook.borrow_mut() = Some(Box::new(move |_: &Path| {
                counted.set(counted.get() + 1);
                answer.clone()
            }))
        });
        count
    }

    fn unhook() {
        backup::CHECK_WHOLE.with(|hook| *hook.borrow_mut() = None);
        backup::BEFORE_CHECK.with(|hook| *hook.borrow_mut() = None);
        backup::BEFORE_RENAME.with(|hook| *hook.borrow_mut() = None);
        backup::AFTER_REOPEN.with(|hook| *hook.borrow_mut() = None);
        backup::TOUCH_REFUSED.with(|refused| refused.set(false));
        backup::READ_FORM.with(|hook| *hook.borrow_mut() = None);
    }

    fn complete_listed(files: &OpenFiles, handle: u32, now: &str) -> Option<String> {
        files
            .list_backups(handle, Some(now))
            .unwrap()
            .into_iter()
            .find(|backup| backup.complete)
            .map(|backup| backup.name)
    }

    fn whole_failed(files: &OpenFiles, handle: u32) -> bool {
        files
            .store_status(handle)
            .unwrap()
            .whole_failed_day
            .is_some()
    }

    #[test]
    fn needs_whole_by_the_complete_copys_date_and_this_runs_failures() {
        let stem = "Harbor Lights";
        let today = "Harbor Lights 2026-12-18 09-00.sbd";
        // None at all: whole.
        assert!(needs_whole(stem, None, today, false));
        // One from today: not whole; from an earlier day: whole.
        let same = "Harbor Lights 2026-12-18 08-00.sbd";
        let earlier = "Harbor Lights 2026-12-17 23-55.sbd";
        assert!(!needs_whole(stem, Some((same, true)), today, false));
        assert!(needs_whole(stem, Some((earlier, true)), today, false));
        // A whole attempt that failed its check earlier today in this run: never another that day.
        assert!(!needs_whole(stem, None, today, true));
        assert!(!needs_whole(stem, Some((earlier, true)), today, true));
        // An unknown form dated today reads as not marked: no complete copy from it, so whole.
        let unknown = [(same, Form::Unknown), (earlier, Form::Marked)];
        let complete = complete_copy(stem, unknown, Some("2026-12-18 09-00"));
        assert_eq!(complete, Some((earlier, true)));
        assert!(needs_whole(stem, complete, today, false));
        // Clock moved back: the only marked name is dated after now, which is no complete copy for deciding.
        let ahead = [("Harbor Lights 2026-12-20 09-00.sbd", Form::Marked)];
        let complete = complete_copy(stem, ahead, Some("2026-12-18 09-00"));
        assert_eq!(complete.map(|(_, for_whole)| for_whole), Some(false));
        assert!(needs_whole(stem, complete, today, false));
        // A name that isn't a backup of this project is never whole.
        assert!(!needs_whole(
            stem,
            None,
            "Robin Vale 2026-12-18 09-00.sbd",
            false
        ));
    }

    #[test]
    fn the_first_backup_of_each_day_is_whole_and_marked_the_rest_in_the_stores_form() {
        let dir = temp_dir("daily");
        let files = OpenFiles::default();
        let handle = open(&files, &write_project(&dir));
        let checks = count_checks(None);
        let (first, second, third, next_day) = (
            name("2026-12-17 09-00"),
            name("2026-12-17 09-05"),
            name("2026-12-17 09-10"),
            name("2026-12-18 09-00"),
        );
        back_up_now(&files, handle, &first);
        assert_eq!(form(&dir, &first), Form::Marked);
        // Whole: every byte inline, `meta` kept, no store step, so no files folder made for it.
        let backups = dir.join("Backups");
        assert!(!backups.join(store::FOLDER).exists());
        let inline: i64 = Connection::open(backups.join(&first))
            .unwrap()
            .query_row(
                "SELECT count(*) FROM media_files WHERE length(bytes) = byte_size",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(inline, 2);
        assert_eq!(checks.get(), 1);
        back_up_now(&files, handle, &second);
        back_up_now(&files, handle, &third);
        for later in [&second, &third] {
            assert_eq!(form(&dir, later), Form::Store, "{later}");
            assert_eq!(marks(&backups.join(later)), 0);
        }
        assert!(backups.join(store::FOLDER).is_dir());
        assert_eq!(checks.get(), 1, "no second check that day");
        back_up_now(&files, handle, &next_day);
        assert_eq!(form(&dir, &next_day), Form::Marked);
        assert_eq!(checks.get(), 2);
        unhook();
        assert!(journals(&dir).is_empty());
        // The page sees it as the complete copy, and Rust's guard keeps it; the earlier whole one may go.
        assert_eq!(
            complete_listed(&files, handle, "2026-12-18 12-00"),
            Some(next_day.clone())
        );
        assert_eq!(
            files.delete_backup(handle, &next_day),
            Err(COMPLETE_KEPT.to_string())
        );
        files.delete_backup(handle, &first).unwrap();
        assert!(!whole_failed(&files, handle));
        files.close(handle).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    /// Kevin's (Dec 13): a whole backup is made, the store's `files/` folder is deleted, and Open backup of the whole
    /// copy opens with every stored file present and matching its hash.
    #[test]
    fn the_whole_copy_opens_with_every_file_after_the_files_folder_is_deleted() {
        let dir = temp_dir("files-gone");
        let files = OpenFiles::default();
        let handle = open(&files, &write_project(&dir));
        let (whole, stored) = (name("2026-12-18 09-00"), name("2026-12-18 09-05"));
        back_up_now(&files, handle, &whole);
        back_up_now(&files, handle, &stored);
        files.close(handle).unwrap();
        let backups = dir.join("Backups");
        assert_eq!(form(&dir, &whole), Form::Marked);
        assert_eq!(form(&dir, &stored), Form::Store);
        fs::remove_dir_all(backups.join(store::FOLDER)).unwrap();

        let draft = dir.join(format!(
            ".~sbd-draft-0a1b2c3d {} (from backup).sbd",
            whole.trim_end_matches(".sbd")
        ));
        // A complete file: copied as it is, nothing read from `files/`, nothing to say.
        assert_eq!(SbdFile::copy(&backups.join(&whole), &draft).unwrap(), None);
        let opened = SbdFile::open(&draft).unwrap();
        let rows = opened
            .query("SELECT sha256, byte_size FROM media_files", &[])
            .unwrap();
        assert_eq!(rows.len(), 2);
        for row in rows {
            let sha = row["sha256"].as_str().unwrap();
            let bytes = opened
                .stored_bytes(sha)
                .unwrap()
                .expect("the file is there");
            assert_eq!(bytes.len() as u64, row["byte_size"].as_u64().unwrap());
            assert_eq!(sha256_hex(&bytes).as_deref(), Some(sha));
        }
        assert_eq!(
            opened.query("PRAGMA integrity_check", &[]).unwrap()[0]["integrity_check"],
            "ok"
        );
        drop(opened);
        // The store-form backup beside it opens without its files, and says which.
        let partly = dir.join(format!(
            ".~sbd-draft-0a1b2c3e {} (from backup).sbd",
            stored.trim_end_matches(".sbd")
        ));
        let rebuilt = SbdFile::copy(&backups.join(&stored), &partly)
            .unwrap()
            .unwrap();
        assert_eq!(rebuilt.not_found.len(), 2);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_mark_is_in_the_partial_before_the_check_and_gone_after_a_failed_one() {
        let dir = temp_dir("failed");
        let path = write_project(&dir);
        let files = OpenFiles::default();
        let handle = open(&files, &path);
        let earlier = name("2026-12-17 09-00");
        back_up_now(&files, handle, &earlier);
        assert_eq!(form(&dir, &earlier), Form::Marked);
        // The project's own stored file is damaged (its bytes no longer its name), while it was closed: its copy is too.
        files.close(handle).unwrap();
        Connection::open(&path)
            .unwrap()
            .execute(
                "UPDATE media_files SET bytes = zeroblob(byte_size) WHERE id = 'f2'",
                [],
            )
            .unwrap();
        let handle = open(&files, &path);
        let seen: Rc<RefCell<Vec<(i64, bool)>>> = Rc::default();
        let saw = Rc::clone(&seen);
        backup::BEFORE_CHECK.with(|hook| {
            *hook.borrow_mut() = Some(Box::new(move |partial: &Path| {
                let journal = PathBuf::from(format!("{}-journal", partial.display()));
                saw.borrow_mut().push((marks(partial), journal.exists()));
            }))
        });
        let today = name("2026-12-18 09-00");
        back_up_now(&files, handle, &today);
        assert_eq!(*seen.borrow(), vec![(1, false)], "marked before its check");
        // Named all the same, as an ordinary backup: as it is, a complete backup's form (no store step), no mark.
        let backups = dir.join("Backups");
        assert_eq!(form(&dir, &today), Form::Complete);
        assert_eq!(marks(&backups.join(&today)), 0);
        assert!(journals(&dir).is_empty());
        assert!(whole_failed(&files, handle));
        // The earlier complete copy is still the complete copy, and kept.
        assert_eq!(
            complete_listed(&files, handle, "2026-12-18 12-00"),
            Some(earlier.clone())
        );
        assert_eq!(
            files.delete_backup(handle, &earlier),
            Err(COMPLETE_KEPT.to_string())
        );
        // No second whole attempt that day in this run.
        let again = name("2026-12-18 09-05");
        back_up_now(&files, handle, &again);
        assert_eq!(seen.borrow().len(), 1);
        assert_eq!(form(&dir, &again), Form::Store);
        unhook();
        files.close(handle).unwrap();

        // After a restart the run's memory is gone: one more attempt that day, which fails the same way.
        let restarted = OpenFiles::default();
        let handle = open(&restarted, &path);
        assert!(!whole_failed(&restarted, handle));
        let checks = count_checks(None);
        let after = name("2026-12-18 09-10");
        back_up_now(&restarted, handle, &after);
        assert_eq!(checks.get(), 1);
        assert_eq!(form(&dir, &after), Form::Complete);
        assert!(whole_failed(&restarted, handle));
        back_up_now(&restarted, handle, &name("2026-12-18 09-15"));
        assert_eq!(checks.get(), 1);
        unhook();
        assert!(journals(&dir).is_empty());
        // As many backups as without whole copies: none lost to a failed check.
        assert_eq!(restarted.list_backups(handle, None).unwrap().len(), 5);
        restarted.close(handle).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    /// Damage `quick_check` finds (an index's page): the copy fails its check and is still made, as an ordinary backup.
    /// The project holds nothing to store by then, so it is named as it is: the store step's VACUUM copies indexes
    /// whole and would meet the damage too, as it would without whole copies.
    #[test]
    fn a_damaged_index_fails_the_check_and_the_backup_is_still_made() {
        use std::io::{Seek, SeekFrom, Write};
        let dir = temp_dir("index");
        let path = write_project(&dir);
        let files = OpenFiles::default();
        let handle = open(&files, &path);
        let earlier = name("2026-12-17 09-00");
        back_up_now(&files, handle, &earlier);
        files.close(handle).unwrap();
        Connection::open(&path)
            .unwrap()
            .execute_batch("DELETE FROM thumbnails; DELETE FROM media_files;")
            .unwrap();
        let handle = open(&files, &path);
        backup::BEFORE_CHECK.with(|hook| {
            *hook.borrow_mut() = Some(Box::new(|partial: &Path| {
                let conn =
                    Connection::open_with_flags(partial, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
                let root: i64 = conn
                    .query_row(
                        "SELECT rootpage FROM sqlite_master WHERE name = 'shots_name'",
                        [],
                        |row| row.get(0),
                    )
                    .unwrap();
                let page: i64 = conn
                    .query_row("PRAGMA page_size", [], |row| row.get(0))
                    .unwrap();
                drop(conn);
                let mut file = fs::OpenOptions::new().write(true).open(partial).unwrap();
                file.seek(SeekFrom::Start(((root - 1) * page) as u64))
                    .unwrap();
                file.write_all(&[0]).unwrap();
            }))
        });
        let today = name("2026-12-18 09-00");
        let made = back_up(&files, handle, BackupKind::Scheduled, &today, false);
        unhook();
        assert_eq!(made, Ok(false));
        assert_eq!(form(&dir, &today), Form::Complete);
        assert_eq!(marks(&dir.join("Backups").join(&today)), 0);
        assert!(whole_failed(&files, handle));
        assert_eq!(
            complete_listed(&files, handle, "2026-12-18 12-00"),
            Some(earlier)
        );
        assert!(journals(&dir).is_empty());
        assert_eq!(files.list_backups(handle, None).unwrap().len(), 2);
        files.close(handle).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    /// The same damage with files to store (Kevin, Dec 18): a copy whose check found damage never takes the store step,
    /// which could fail on the same damage, so it is named as it is, complete and unmarked, every stored file's bytes
    /// still in it and nothing written to `files/`. The failed check is remembered, so no later backup that day is whole
    /// and Settings says so.
    #[test]
    fn a_failed_check_with_files_to_store_is_named_as_it_is() {
        use std::io::{Seek, SeekFrom, Write};
        let dir = temp_dir("index-stored");
        let files = OpenFiles::default();
        let handle = open(&files, &write_project(&dir));
        backup::BEFORE_CHECK.with(|hook| {
            *hook.borrow_mut() = Some(Box::new(|partial: &Path| {
                let conn =
                    Connection::open_with_flags(partial, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
                let root: i64 = conn
                    .query_row(
                        "SELECT rootpage FROM sqlite_master WHERE name = 'shots_name'",
                        [],
                        |row| row.get(0),
                    )
                    .unwrap();
                let page: i64 = conn
                    .query_row("PRAGMA page_size", [], |row| row.get(0))
                    .unwrap();
                drop(conn);
                let mut file = fs::OpenOptions::new().write(true).open(partial).unwrap();
                file.seek(SeekFrom::Start(((root - 1) * page) as u64))
                    .unwrap();
                file.write_all(&[0]).unwrap();
            }))
        });
        let today = name("2026-12-18 09-00");
        let made = back_up(&files, handle, BackupKind::Scheduled, &today, false);
        unhook();
        assert_eq!(made, Ok(false));
        let backups = dir.join("Backups");
        assert_eq!(form(&dir, &today), Form::Complete);
        assert_eq!(marks(&backups.join(&today)), 0);
        let (rows, inline): (i64, i64) = Connection::open_with_flags(
            backups.join(&today),
            OpenFlags::SQLITE_OPEN_READ_ONLY,
        )
        .unwrap()
        .query_row(
            "SELECT count(*), count(CASE WHEN length(bytes) = byte_size THEN 1 END) FROM media_files",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
        assert_eq!((rows, inline), (2, 2), "no stored file's bytes emptied");
        assert!(
            !backups.join(store::FOLDER).exists(),
            "nothing written to files/"
        );
        assert!(whole_failed(&files, handle));
        assert_eq!(
            files
                .store_status(handle)
                .unwrap()
                .whole_failed_day
                .as_deref(),
            Some("2026-12-18")
        );
        let checks = count_checks(None);
        let next = name("2026-12-18 09-05");
        back_up_now(&files, handle, &next);
        assert_eq!(checks.get(), 0, "no second whole attempt that day");
        assert_eq!(form(&dir, &next), Form::Store);
        unhook();
        assert!(journals(&dir).is_empty());
        files.close(handle).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    /// Damages the partial's `shots_name` index page just before the whole check, which `quick_check` then finds.
    fn damage_index_before_check() {
        use std::io::{Seek, SeekFrom, Write};
        backup::BEFORE_CHECK.with(|hook| {
            *hook.borrow_mut() = Some(Box::new(|partial: &Path| {
                let conn =
                    Connection::open_with_flags(partial, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
                let root: i64 = conn
                    .query_row(
                        "SELECT rootpage FROM sqlite_master WHERE name = 'shots_name'",
                        [],
                        |row| row.get(0),
                    )
                    .unwrap();
                let page: i64 = conn
                    .query_row("PRAGMA page_size", [], |row| row.get(0))
                    .unwrap();
                drop(conn);
                let mut file = fs::OpenOptions::new().write(true).open(partial).unwrap();
                file.seek(SeekFrom::Start(((root - 1) * page) as u64))
                    .unwrap();
                file.write_all(&[0]).unwrap();
            }))
        });
    }

    /// A backup that fails after its check found damage (here its rename, refused by a file already at its name) still
    /// counts as the day's failed attempt: the check was remembered as it ended. Nothing of the copy is named or left.
    #[test]
    fn a_failed_check_is_remembered_when_the_backup_then_fails() {
        let dir = temp_dir("index-rename");
        let files = OpenFiles::default();
        let handle = open(&files, &write_project(&dir));
        let backups = dir.join("Backups");
        let today = name("2026-12-18 09-00");
        let in_the_way = b"Harbor Lights: not a backup".to_vec();
        damage_index_before_check();
        let (target, placed) = (backups.join(&today), in_the_way.clone());
        backup::BEFORE_RENAME.with(|hook| {
            *hook.borrow_mut() = Some(Box::new(move |_: &Path| {
                fs::write(&target, &placed).unwrap();
            }))
        });
        let made = back_up(&files, handle, BackupKind::Scheduled, &today, false);
        unhook();
        assert!(made.is_err(), "{made:?}");
        assert!(whole_failed(&files, handle));
        assert_eq!(
            files
                .store_status(handle)
                .unwrap()
                .whole_failed_day
                .as_deref(),
            Some("2026-12-18")
        );
        // Only the file that was in the way has the name: never the damaged copy's bytes.
        assert_eq!(fs::read(backups.join(&today)).unwrap(), in_the_way);
        assert!(!backup::partial_path(&backups.join(&today)).exists());
        assert!(journals(&dir).is_empty());
        let left: Vec<String> = fs::read_dir(&backups)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .filter(|entry| entry.contains(".partial"))
            .collect();
        assert!(left.is_empty(), "{left:?}");
        files.close(handle).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    /// A panic in a whole attempt (here as its check is about to run) never leaves the day claimed: the claim's guard
    /// ends it, so the next backup that day is a whole attempt again.
    #[test]
    fn a_panic_in_a_whole_attempt_ends_its_claim_on_the_day() {
        let dir = temp_dir("panic");
        let files = OpenFiles::default();
        let handle = open(&files, &write_project(&dir));
        backup::BEFORE_CHECK.with(|hook| {
            *hook.borrow_mut() = Some(Box::new(|_: &Path| panic!("Harbor Lights test panic")))
        });
        let today = name("2026-12-18 09-00");
        let caught = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            back_up(&files, handle, BackupKind::Scheduled, &today, false)
        }));
        unhook();
        assert!(caught.is_err());
        assert!(!whole_failed(&files, handle));
        let checks = count_checks(None);
        let next = name("2026-12-18 09-05");
        back_up_now(&files, handle, &next);
        assert_eq!(checks.get(), 1, "a whole attempt again");
        assert_eq!(form(&dir, &next), Form::Marked);
        unhook();
        assert!(!backup::partial_path(&dir.join("Backups").join(&today)).exists());
        files.close(handle).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    /// The claim's guard is disarmed once `remember_whole` has ended the claim, before `remember_to_convert` reads the
    /// forms: a panic there (here a form's read, just after another attempt claimed the same day) never ends that other
    /// attempt's claim.
    #[test]
    fn a_panic_after_the_claim_ended_never_ends_a_later_claim_on_the_same_day() {
        let dir = temp_dir("panic-disarmed");
        let files = Arc::new(OpenFiles::default());
        let handle = open(&files, &write_project(&dir));
        back_up_now(&files, handle, &name("2026-12-17 09-00"));
        let (backups, stem) = files
            .with(handle, |file| {
                Ok((file.backups_dir()?, file.stem()?.to_owned()))
            })
            .unwrap();
        let key = (backups.clone(), stem.clone());
        let (claimer, claimed) = (Arc::clone(&files), key.clone());
        // Only `remember_to_convert` reads a form in day two's backup: day one's, not yet cached.
        backup::READ_FORM.with(|hook| {
            *hook.borrow_mut() = Some(Box::new(move |_: &Path| {
                claimer
                    .1
                    .lock()
                    .unwrap()
                    .entry(claimed.clone())
                    .or_default()
                    .attempting
                    .insert("2026-12-18".to_owned());
                panic!("Harbor Lights test panic")
            }))
        });
        let caught = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            back_up(
                &files,
                handle,
                BackupKind::Scheduled,
                &name("2026-12-18 09-00"),
                false,
            )
        }));
        unhook();
        assert!(caught.is_err());
        assert!(files
            .whole_run(&backups, &stem)
            .attempting
            .contains("2026-12-18"));
        files.close(handle).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    /// After a restart the copy kept as it is still reads complete and unmarked, and is never the complete copy: the
    /// earlier marked one still is.
    #[test]
    fn a_copy_kept_after_a_failed_check_is_never_the_complete_copy_after_a_restart() {
        let dir = temp_dir("kept-restart");
        let path = write_project(&dir);
        let files = OpenFiles::default();
        let handle = open(&files, &path);
        let earlier = name("2026-12-17 09-00");
        back_up_now(&files, handle, &earlier);
        damage_index_before_check();
        let today = name("2026-12-18 09-00");
        back_up_now(&files, handle, &today);
        unhook();
        files.close(handle).unwrap();

        let restarted = OpenFiles::default();
        let handle = open(&restarted, &path);
        assert_eq!(form(&dir, &today), Form::Complete);
        assert_eq!(marks(&dir.join("Backups").join(&today)), 0);
        assert_eq!(
            complete_listed(&restarted, handle, "2026-12-18 12-00"),
            Some(earlier)
        );
        restarted.close(handle).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    /// A share that refuses to set a file's time costs nothing: the touch before the check is best effort, and the copy
    /// is still made whole and marked.
    #[test]
    fn a_refused_touch_never_costs_the_backup() {
        let dir = temp_dir("touch");
        let files = OpenFiles::default();
        let handle = open(&files, &write_project(&dir));
        backup::TOUCH_REFUSED.with(|refused| refused.set(true));
        let checks = count_checks(None);
        let today = name("2026-12-18 09-00");
        back_up_now(&files, handle, &today);
        assert_eq!(checks.get(), 1);
        unhook();
        assert_eq!(form(&dir, &today), Form::Marked);
        assert_eq!(marks(&dir.join("Backups").join(&today)), 1);
        assert!(!whole_failed(&files, handle));
        files.close(handle).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    /// The partial reopened to take its mark out never gets a journal: `journal_mode` is `off` on that connection.
    #[test]
    fn the_partial_reopened_after_a_check_has_no_journal() {
        let dir = temp_dir("reopen-journal");
        let files = OpenFiles::default();
        let handle = open(&files, &write_project(&dir));
        let modes: Rc<RefCell<Vec<String>>> = Rc::default();
        let saw = Rc::clone(&modes);
        backup::AFTER_REOPEN.with(|hook| {
            *hook.borrow_mut() = Some(Box::new(move |conn: &Connection| {
                let mode: String = conn
                    .query_row("PRAGMA journal_mode", [], |row| row.get(0))
                    .unwrap();
                saw.borrow_mut().push(mode);
            }))
        });
        let checks = count_checks(Some(Checked::Failed("damaged".into())));
        let today = name("2026-12-18 09-00");
        back_up_now(&files, handle, &today);
        unhook();
        assert_eq!(checks.get(), 1);
        assert_eq!(*modes.borrow(), vec!["off".to_string()]);
        assert_eq!(marks(&dir.join("Backups").join(&today)), 0);
        assert!(journals(&dir).is_empty());
        files.close(handle).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    /// A partial gone between the check and the reopen (an antivirus, a cleanup) fails that backup: the reopen never
    /// makes a file, so nothing is named and nothing is left. The attempt's claim on the day ends all the same, so the
    /// next backup that day is whole.
    #[test]
    fn a_partial_gone_before_the_reopen_fails_that_backup_and_names_nothing() {
        let dir = temp_dir("gone");
        let files = OpenFiles::default();
        let handle = open(&files, &write_project(&dir));
        let backups = dir.join("Backups");
        backup::CHECK_WHOLE.with(|hook| {
            *hook.borrow_mut() = Some(Box::new(|partial: &Path| {
                fs::remove_file(partial).unwrap();
                Some(Checked::Unread("refused".into()))
            }))
        });
        let today = name("2026-12-18 09-00");
        let made = back_up(&files, handle, BackupKind::Scheduled, &today, false);
        unhook();
        assert!(made.is_err(), "{made:?}");
        assert!(!backups.join(&today).exists());
        assert!(!backup::partial_path(&backups.join(&today)).exists());
        let left: Vec<String> = fs::read_dir(&backups)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .filter(|entry| entry.ends_with(".sbd") || entry.contains(".partial"))
            .collect();
        assert!(left.is_empty(), "{left:?}");
        assert!(files.list_backups(handle, None).unwrap().is_empty());
        assert!(!whole_failed(&files, handle));
        let checks = count_checks(None);
        let next = name("2026-12-18 09-05");
        back_up_now(&files, handle, &next);
        assert_eq!(checks.get(), 1);
        assert_eq!(form(&dir, &next), Form::Marked);
        unhook();
        files.close(handle).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    /// One whole attempt at a time per project and day: a second decision for a day whose attempt is still in progress
    /// is not whole, and once that attempt is remembered (a failed backup included) the day may be decided again.
    #[test]
    fn one_whole_attempt_at_a_time_per_project_and_day() {
        let dir = temp_dir("one-at-a-time");
        let backups = dir.join("Backups");
        fs::create_dir_all(&backups).unwrap();
        let files = OpenFiles::default();
        let basis = backup::WholeBasis {
            stem: "Harbor Lights".into(),
            schema_version: "17".into(),
            tables: vec!["meta".into()],
        };
        let (first, second) = (name("2026-12-18 09-00"), name("2026-12-18 09-05"));
        assert!(files.decide_whole(&backups, &basis, &first).is_some());
        assert!(files.decide_whole(&backups, &basis, &second).is_none());
        // Another day's decision isn't held by it.
        let other_day = name("2026-12-19 09-00");
        assert!(files.decide_whole(&backups, &basis, &other_day).is_some());
        assert!(files.decide_whole(&backups, &basis, &second).is_none());
        files.remember_whole(&backups, &basis.stem, &first, None);
        assert!(files.decide_whole(&backups, &basis, &second).is_some());
        // The other day's attempt is still in progress.
        assert!(files
            .decide_whole(&backups, &basis, &name("2026-12-19 09-05"))
            .is_none());
        files.remember_whole(&backups, &basis.stem, &second, None);
        files.remember_whole(&backups, &basis.stem, &other_day, None);
        assert!(files
            .decide_whole(&backups, &basis, &name("2026-12-19 09-05"))
            .is_some());
        let _ = fs::remove_dir_all(&dir);
    }

    /// The decision's form reads and the check run off the project's lock, through the app's own path (`back_up`).
    #[test]
    fn the_decision_and_the_check_run_off_the_projects_lock() {
        let dir = temp_dir("lock-watch");
        let path = write_project(&dir);
        let files = Arc::new(OpenFiles::default());
        let handle = open(&files, &path);
        let backups = dir.join("Backups");
        fs::create_dir_all(&backups).unwrap();
        // An earlier backup that day, never read yet: the decision reads its form.
        let earlier = name("2026-12-18 08-00");
        fs::copy(&path, backups.join(&earlier)).unwrap();
        let reads = Rc::new(Cell::new(0));
        let (counted, watched) = (Rc::clone(&reads), Arc::clone(&files));
        backup::READ_FORM.with(|hook| {
            *hook.borrow_mut() = Some(Box::new(move |_: &Path| {
                counted.set(counted.get() + 1);
                let entry = watched.entry(handle).unwrap();
                assert!(
                    entry.try_lock().is_ok(),
                    "a form read under the project's lock"
                );
                None
            }))
        });
        let checks = Rc::new(Cell::new(0));
        let (counted, watched) = (Rc::clone(&checks), Arc::clone(&files));
        backup::CHECK_WHOLE.with(|hook| {
            *hook.borrow_mut() = Some(Box::new(move |_: &Path| {
                counted.set(counted.get() + 1);
                let entry = watched.entry(handle).unwrap();
                assert!(
                    entry.try_lock().is_ok(),
                    "the check under the project's lock"
                );
                None
            }))
        });
        let today = name("2026-12-18 09-00");
        back_up_now(&files, handle, &today);
        unhook();
        assert!(reads.get() >= 1);
        assert_eq!(checks.get(), 1);
        assert_eq!(form(&dir, &today), Form::Marked);
        files.close(handle).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_check_that_couldnt_read_is_no_failure_and_the_next_backup_tries_again() {
        let dir = temp_dir("unread");
        let files = OpenFiles::default();
        let handle = open(&files, &write_project(&dir));
        let checks = count_checks(Some(Checked::Unread("refused".into())));
        let first = name("2026-12-18 09-00");
        back_up_now(&files, handle, &first);
        assert_eq!(checks.get(), 1);
        assert_eq!(form(&dir, &first), Form::Store);
        assert_eq!(marks(&dir.join("Backups").join(&first)), 0);
        assert!(!whole_failed(&files, handle), "never the failed line");
        // The next backup that day tries a whole copy again, which passes.
        let checks = count_checks(None);
        let second = name("2026-12-18 09-05");
        back_up_now(&files, handle, &second);
        assert_eq!(checks.get(), 1);
        assert_eq!(form(&dir, &second), Form::Marked);
        unhook();
        assert!(journals(&dir).is_empty());
        files.close(handle).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    /// What a kill just before the whole copy's rename would leave, its partial marked and checked but never named, put
    /// back by hand from the bytes it held at that moment (the hook can't stop the save there: returning early drops the
    /// partial, which deletes it): nothing reads it, the earlier complete copy is untouched, and it is deleted once
    /// untouched for 10 minutes.
    #[test]
    fn a_marked_partial_as_a_kill_before_the_rename_leaves_it_is_never_named() {
        let dir = temp_dir("kill");
        let files = OpenFiles::default();
        let handle = open(&files, &write_project(&dir));
        let backups = dir.join("Backups");
        let earlier = name("2026-12-17 09-00");
        back_up_now(&files, handle, &earlier);
        let earlier_bytes = fs::read(backups.join(&earlier)).unwrap();
        // What the partial held at the moment of the kill, taken just before its rename.
        let left: Rc<RefCell<Option<Vec<u8>>>> = Rc::default();
        let keep = Rc::clone(&left);
        backup::BEFORE_RENAME.with(|hook| {
            *hook.borrow_mut() = Some(Box::new(move |partial: &Path| {
                *keep.borrow_mut() = Some(fs::read(partial).unwrap());
            }))
        });
        let today = name("2026-12-18 09-00");
        back_up_now(&files, handle, &today);
        unhook();
        // As the kill left it: no backup of that name, its partial there, freshly written.
        fs::remove_file(backups.join(&today)).unwrap();
        let partial = backup::partial_path(&backups.join(&today));
        fs::write(&partial, left.borrow().as_ref().unwrap()).unwrap();
        assert_eq!(marks(&partial), 1);
        let listed = files
            .list_backups(handle, Some("2026-12-18 12-00"))
            .unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(
            complete_listed(&files, handle, "2026-12-18 12-00"),
            Some(earlier.clone())
        );
        assert_eq!(fs::read(backups.join(&earlier)).unwrap(), earlier_bytes);
        // The next backup leaves a partial written in the last 10 minutes, and is itself the day's whole copy.
        let next = name("2026-12-18 09-05");
        back_up_now(&files, handle, &next);
        assert!(partial.exists());
        assert_eq!(form(&dir, &next), Form::Marked);
        // Untouched for 10 minutes: the next backup deletes it.
        fs::OpenOptions::new()
            .write(true)
            .open(&partial)
            .unwrap()
            .set_modified(SystemTime::now() - Duration::from_secs(11 * 60))
            .unwrap();
        back_up_now(&files, handle, &name("2026-12-18 09-10"));
        assert!(!partial.exists());
        files.close(handle).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    /// Rust's delete guard keeps the marked copy this run last named while it reads as marked, even with a newer marked
    /// one beside it; after a restart that memory is gone.
    #[test]
    fn the_delete_guard_keeps_the_marked_copy_this_run_last_named() {
        let dir = temp_dir("last-named");
        let path = write_project(&dir);
        let files = OpenFiles::default();
        let handle = open(&files, &path);
        let today = name("2026-12-18 09-00");
        back_up_now(&files, handle, &today);
        // A newer marked backup put there by hand (another computer's, say), which the listing picks.
        let newer = name("2026-12-18 10-00");
        let backups = dir.join("Backups");
        fs::copy(backups.join(&today), backups.join(&newer)).unwrap();
        let conn = Connection::open(backups.join(&newer)).unwrap();
        conn.execute("DELETE FROM meta WHERE key = ?1", [backup::MARK_KEY])
            .unwrap();
        backup::mark(&conn, &newer).unwrap();
        drop(conn);
        assert_eq!(
            complete_listed(&files, handle, "2026-12-18 12-00"),
            Some(newer.clone())
        );
        assert_eq!(
            files.delete_backup(handle, &today),
            Err(COMPLETE_KEPT.to_string())
        );
        files.close(handle).unwrap();
        let restarted = OpenFiles::default();
        let handle = open(&restarted, &path);
        complete_listed(&restarted, handle, "2026-12-18 12-00");
        restarted.delete_backup(handle, &today).unwrap();
        restarted.close(handle).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    /// A marked name dated in the future, or an older version's complete backup dated after the marked one, takes nothing
    /// from today's copy: it is still whole.
    #[test]
    fn a_future_mark_or_an_older_complete_backup_never_stops_todays_whole_copy() {
        let dir = temp_dir("future");
        let files = OpenFiles::default();
        let handle = open(&files, &write_project(&dir));
        let backups = dir.join("Backups");
        fs::create_dir_all(&backups).unwrap();
        let ahead = name("2026-12-20 09-00");
        let older_version = name("2026-12-18 08-00");
        for (backup, schema, marked) in [(&ahead, "17", true), (&older_version, "16", false)] {
            let conn = Connection::open(backups.join(backup)).unwrap();
            conn.execute_batch(
                "CREATE TABLE meta (id TEXT PRIMARY KEY, key TEXT NOT NULL UNIQUE, value TEXT, created_at TEXT, updated_at TEXT);
                 INSERT INTO meta VALUES ('2', 'file_id', 'id-harbor', '', ''), ('3', 'app_version', '0.9.0', '', '');",
            )
            .unwrap();
            conn.execute(
                "INSERT INTO meta VALUES ('1', 'schema_version', ?1, '', '')",
                [schema],
            )
            .unwrap();
            if marked {
                backup::mark(&conn, backup).unwrap();
            }
        }
        let today = name("2026-12-18 09-00");
        back_up_now(&files, handle, &today);
        assert_eq!(form(&dir, &today), Form::Marked);
        assert_eq!(
            complete_listed(&files, handle, "2026-12-18 12-00"),
            Some(today)
        );
        files.close(handle).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    /// A whole copy that fails its check where the store's lock is held is named as it is: complete, unmarked, and
    /// still unmarked read again later.
    #[test]
    fn a_failed_whole_copy_with_the_store_held_is_named_as_it_is() {
        let dir = temp_dir("held");
        let mut file = SbdFile::open(&write_project(&dir)).unwrap();
        file.set_store(true);
        let backups = dir.join("Backups");
        fs::create_dir_all(&backups).unwrap();
        let held =
            store::StoreLock::take(&store::prepare_folder(&backups).unwrap(), Duration::ZERO)
                .unwrap();
        let today = name("2026-12-18 09-00");
        assert!(file
            .start_backup(BackupKind::Scheduled, &today, false)
            .unwrap()
            .is_none());
        assert_eq!(file.last_full_by, Some(backup::FullBy::Rule));
        file.copying
            .as_mut()
            .unwrap()
            .set_store_lock_wait(Duration::from_millis(100));
        let partial = loop {
            if let Some(partial) = file.step_backup().unwrap() {
                break partial;
            }
        };
        let basis = partial
            .basis()
            .cloned()
            .expect("a scheduled full copy by rule may be whole");
        let checks = count_checks(Some(Checked::Failed("damaged".into())));
        let saved = partial
            .save_as(
                Some(backup::Whole {
                    name: today.clone(),
                    schema_version: basis.schema_version,
                    tables: basis.tables,
                }),
                &mut || {},
                &mut |sha| file.stored_bytes(sha),
            )
            .unwrap();
        unhook();
        assert_eq!(checks.get(), 1);
        assert_eq!(
            saved,
            Saved::WholeFailed(backups.join(&today), "damaged".into())
        );
        for _ in 0..2 {
            assert_eq!(form(&dir, &today), Form::Complete);
        }
        assert_eq!(marks(&backups.join(&today)), 0);
        assert!(journals(&dir).is_empty());
        drop(held);
        drop(file);
        let _ = fs::remove_dir_all(&dir);
    }

    /// A migration backup, and a backup where the store isn't allowed (a synced folder's), are never whole: nothing is
    /// decided or read for them.
    #[test]
    fn only_a_scheduled_backup_where_the_store_may_be_used_may_be_whole() {
        let dir = temp_dir("not-whole");
        let files = OpenFiles::default();
        let path = write_project(&dir);
        let handle = files.add_for_test(SbdFile::open(&path).unwrap());
        let checks = count_checks(None);
        back_up_now(&files, handle, &name("2026-12-18 09-00"));
        assert!(!back_up(
            &files,
            handle,
            BackupKind::Migration,
            "Harbor Lights.sbd.bak-v16-2026-12-18 09-01",
            false
        )
        .unwrap());
        assert_eq!(checks.get(), 0);
        unhook();
        assert_eq!(form(&dir, &name("2026-12-18 09-00")), Form::Complete);
        files.close(handle).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    /// On a Mac a clone decides nothing and reads nothing, and a full copy made only because the clone couldn't be used
    /// this once (a journal beside the project) is never whole.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_mac_clone_or_fallback_is_never_whole() {
        let dir = temp_dir("mac");
        let path = write_project(&dir);
        let files = OpenFiles::default();
        let handle = open(&files, &path);
        let checks = count_checks(None);
        let reads = Rc::new(Cell::new(0));
        let counted = Rc::clone(&reads);
        backup::READ_FORM.with(|hook| {
            *hook.borrow_mut() = Some(Box::new(move |_: &Path| {
                counted.set(counted.get() + 1);
                None
            }))
        });
        let cloned = name("2026-12-18 09-00");
        assert!(back_up(&files, handle, BackupKind::Scheduled, &cloned, true).unwrap());
        assert_eq!((checks.get(), reads.get()), (0, 0));
        // A journal beside the project: the clone is skipped and a full copy made, by fallback.
        let journal = dir.join("Harbor Lights.sbd-journal");
        fs::write(&journal, b"").unwrap();
        let fallback = name("2026-12-18 09-05");
        assert!(!back_up(&files, handle, BackupKind::Scheduled, &fallback, true).unwrap());
        let _ = fs::remove_file(&journal);
        assert_eq!(
            files.with(handle, |file| Ok(file.last_full_by)).unwrap(),
            Some(backup::FullBy::Fallback)
        );
        assert_eq!((checks.get(), reads.get()), (0, 0));
        backup::READ_FORM.with(|hook| *hook.borrow_mut() = None);
        unhook();
        assert_ne!(form(&dir, &fallback), Form::Marked);
        files.close(handle).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    // The conversion of the earlier whole copy into the store's form (docs/SBD_FORMAT.md, "Backups: the one complete
    // copy", To build: the conversion and its gates).

    /// Short waits, so a test needn't wait ten seconds for a held lock or a minute for a touch.
    const FAST: store::Waits = store::Waits {
        lock: Duration::from_millis(100),
        touch: Duration::from_millis(50),
    };

    fn convert_now(files: &OpenFiles, handle: u32) -> bool {
        files.convert_backup(handle, FAST).unwrap()
    }

    /// Day one's whole copy, then day two's, both through `back_up`: both marked, day one remembered to convert.
    fn two_days(files: &OpenFiles, handle: u32, dir: &Path) -> (String, String) {
        let (one, two) = (name("2026-12-17 09-00"), name("2026-12-18 09-00"));
        back_up_now(files, handle, &one);
        back_up_now(files, handle, &two);
        assert_eq!(form(dir, &one), Form::Marked);
        assert_eq!(form(dir, &two), Form::Marked);
        assert_eq!(to_convert(files, handle), Some((one.clone(), 0)));
        (one, two)
    }

    fn to_convert(files: &OpenFiles, handle: u32) -> Option<(String, u8)> {
        let (dir, stem) = files
            .with(handle, |file| {
                Ok((file.backups_dir()?, file.stem()?.to_owned()))
            })
            .unwrap();
        files.whole_run(&dir, &stem).to_convert
    }

    /// Runs `hook` at each step of a conversion on this thread; true stops it there.
    fn on_steps(hook: impl FnMut(store::Step, &Path) -> bool + 'static) {
        store::CONVERT_STEP.with(|slot| *slot.borrow_mut() = Some(Box::new(hook)));
    }

    /// Counts the conversions begun on this thread (`store::convert` called at all).
    fn count_conversions() -> Rc<Cell<usize>> {
        let count = Rc::new(Cell::new(0));
        let counted = Rc::clone(&count);
        on_steps(move |step, _| {
            if step == store::Step::Begin {
                counted.set(counted.get() + 1);
            }
            false
        });
        count
    }

    /// Counts the forms read on this thread.
    fn count_form_reads() -> Rc<Cell<usize>> {
        let count = Rc::new(Cell::new(0));
        let counted = Rc::clone(&count);
        backup::READ_FORM.with(|hook| {
            *hook.borrow_mut() = Some(Box::new(move |_: &Path| {
                counted.set(counted.get() + 1);
                None
            }))
        });
        count
    }

    fn unhook_conversion() {
        store::CONVERT_STEP.with(|slot| *slot.borrow_mut() = None);
        store::SHARED.with(|shared| shared.set(false));
        unhook();
    }

    /// Every `.partial` in the backups folder.
    fn partials(dir: &Path) -> Vec<String> {
        fs::read_dir(dir.join("Backups"))
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .filter(|name| name.ends_with(".partial"))
            .collect()
    }

    /// A backup's own `file_id`, from `meta` or `backup_meta`.
    fn file_id(path: &Path) -> String {
        let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        let table = if store::has_table(&conn, "meta").unwrap() {
            "meta"
        } else {
            "backup_meta"
        };
        conn.query_row(
            &format!("SELECT value FROM {table} WHERE key = 'file_id'"),
            [],
            |row| row.get(0),
        )
        .unwrap()
    }

    /// Open backup of `name`: the copy it makes holds every stored file, byte for byte, and passes an integrity check.
    /// `rebuilt` says whether it was in the store's form (the files read back from `files/`).
    fn opens_with_every_file(dir: &Path, name: &str, rebuilt: bool) {
        let draft = dir.join(format!(
            ".~sbd-draft-0a1b2c3f {} (from backup).sbd",
            name.trim_end_matches(".sbd")
        ));
        let _ = fs::remove_file(&draft);
        let made = SbdFile::copy(&dir.join("Backups").join(name), &draft).unwrap();
        match made {
            Some(made) => {
                assert!(rebuilt, "{name} was in the store's form");
                assert_eq!(made.stored_files, 2);
                assert!(made.not_found.is_empty(), "{:?}", made.not_found);
            }
            None => assert!(!rebuilt, "{name} was complete"),
        }
        let opened = SbdFile::open(&draft).unwrap();
        for bytes in [CONTRACT, NOTES] {
            let sha = sha256_hex(bytes).unwrap();
            assert_eq!(opened.stored_bytes(&sha).unwrap().as_deref(), Some(bytes));
        }
        assert_eq!(
            opened.query("PRAGMA integrity_check", &[]).unwrap()[0]["integrity_check"],
            "ok"
        );
        drop(opened);
        let _ = fs::remove_file(&draft);
    }

    #[test]
    fn the_earlier_whole_copy_is_converted_once_a_newer_one_is_named() {
        let dir = temp_dir("convert");
        let files = OpenFiles::default();
        let handle = open(&files, &write_project(&dir));
        let (one, two) = two_days(&files, handle, &dir);
        let backups = dir.join("Backups");
        let own_id = file_id(&backups.join(&one));
        // At every step: no `-journal` beside the partial, and the partial is there from the copy on.
        let steps = Rc::new(RefCell::new(Vec::new()));
        let (seen, watched) = (Rc::clone(&steps), dir.clone());
        on_steps(move |step, path| {
            assert!(journals(&watched).is_empty(), "a journal at {step:?}");
            if !matches!(
                step,
                store::Step::Begin | store::Step::Gated | store::Step::Renamed
            ) {
                assert!(path.is_file(), "the partial at {step:?}");
            }
            seen.borrow_mut().push(step);
            false
        });
        assert!(convert_now(&files, handle));
        use store::Step::*;
        assert_eq!(
            *steps.borrow(),
            [
                Begin,
                Gated,
                Copied,
                Unmarked,
                FilesPut,
                FormTaken,
                Synced,
                BeforeRename,
                Renamed
            ]
        );
        unhook_conversion();
        // In the store's form, no mark, its own file id kept, and Open backup gives every file back byte for byte.
        assert_eq!(form(&dir, &one), Form::Store);
        assert_eq!(marks(&backups.join(&one)), 0);
        assert_eq!(file_id(&backups.join(&one)), own_id);
        let named = store::named_by(&backups.join(&one)).unwrap();
        assert_eq!(named.len(), 2);
        for file in &named {
            assert!(backups.join(store::FOLDER).join(&file.sha256).is_file());
        }
        opens_with_every_file(&dir, &one, true);
        // The newer copy is still marked, and is what the listing calls complete.
        assert_eq!(form(&dir, &two), Form::Marked);
        assert_eq!(
            complete_listed(&files, handle, "2026-12-18 12-00"),
            Some(two.clone())
        );
        assert!(journals(&dir).is_empty());
        assert!(partials(&dir).is_empty());
        // Nothing left to convert: a third call converts nothing and opens nothing.
        assert_eq!(to_convert(&files, handle), None);
        let begun = count_conversions();
        assert!(!convert_now(&files, handle));
        assert_eq!(begun.get(), 0);
        unhook_conversion();
        files.close(handle).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_conversion_stopped_before_its_rename_leaves_the_earlier_copy_complete_and_marked() {
        use store::Step::*;
        for stop in [
            Gated,
            Copied,
            Unmarked,
            FilesPut,
            FormTaken,
            Synced,
            BeforeRename,
        ] {
            let dir = temp_dir("convert-stop");
            let files = OpenFiles::default();
            let handle = open(&files, &write_project(&dir));
            let (one, _) = two_days(&files, handle, &dir);
            let watched = dir.clone();
            on_steps(move |step, _| {
                assert!(journals(&watched).is_empty(), "a journal at {step:?}");
                step == stop
            });
            assert!(!convert_now(&files, handle), "{stop:?}");
            unhook_conversion();
            assert_eq!(form(&dir, &one), Form::Marked, "{stop:?}");
            assert!(partials(&dir).is_empty(), "{stop:?}");
            assert!(journals(&dir).is_empty(), "{stop:?}");
            // An error on the way is a try: it stays remembered.
            assert_eq!(
                to_convert(&files, handle),
                Some((one.clone(), 1)),
                "{stop:?}"
            );
            opens_with_every_file(&dir, &one, false);
            files.close(handle).unwrap();
            let _ = fs::remove_dir_all(&dir);
        }
    }

    #[test]
    fn a_conversion_stopped_after_its_rename_is_in_the_stores_form_and_opens_whole() {
        let dir = temp_dir("convert-renamed");
        let files = OpenFiles::default();
        let handle = open(&files, &write_project(&dir));
        let (one, two) = two_days(&files, handle, &dir);
        on_steps(|step, _| step == store::Step::Renamed);
        assert!(!convert_now(&files, handle));
        unhook_conversion();
        assert_eq!(form(&dir, &one), Form::Store);
        assert_eq!(marks(&dir.join("Backups").join(&one)), 0);
        assert!(partials(&dir).is_empty());
        opens_with_every_file(&dir, &one, true);
        assert_eq!(form(&dir, &two), Form::Marked);
        // The next call finds it already in the store's form: dropped, never converted again.
        assert!(!convert_now(&files, handle));
        assert_eq!(to_convert(&files, handle), None);
        files.close(handle).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_lock_held_three_times_leaves_the_backup_complete_and_marked_for_good() {
        let dir = temp_dir("convert-held");
        let files = OpenFiles::default();
        let handle = open(&files, &write_project(&dir));
        let (one, _) = two_days(&files, handle, &dir);
        let store_folder = store::prepare_folder(&dir.join("Backups")).unwrap();
        let held = store::StoreLock::take(&store_folder, Duration::ZERO).unwrap();
        let begun = count_conversions();
        for tries in 1..=3u8 {
            assert!(!convert_now(&files, handle));
            assert_eq!(form(&dir, &one), Form::Marked);
            assert!(partials(&dir).is_empty());
            let left = (tries < 3).then(|| (one.clone(), tries));
            assert_eq!(to_convert(&files, handle), left);
        }
        assert_eq!(begun.get(), 3);
        drop(held);
        // A fourth call does nothing, the lock free or not: the backup stays complete and marked, an ordinary backup.
        assert!(!convert_now(&files, handle));
        assert_eq!(begun.get(), 3);
        unhook_conversion();
        assert_eq!(form(&dir, &one), Form::Marked);
        files.close(handle).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_source_changed_or_gone_before_the_rename_is_refused_and_never_recreated() {
        for gone in [false, true] {
            let dir = temp_dir("convert-refused");
            let files = OpenFiles::default();
            let handle = open(&files, &write_project(&dir));
            let (one, _) = two_days(&files, handle, &dir);
            let source = dir.join("Backups").join(&one);
            let changed = source.clone();
            on_steps(move |step, _| {
                if step == store::Step::BeforeRename {
                    if gone {
                        fs::remove_file(&changed).unwrap();
                    } else {
                        fs::File::options()
                            .write(true)
                            .open(&changed)
                            .unwrap()
                            .set_modified(SystemTime::now() - Duration::from_secs(3600))
                            .unwrap();
                    }
                }
                false
            });
            assert!(!convert_now(&files, handle));
            unhook_conversion();
            assert!(partials(&dir).is_empty());
            if gone {
                assert!(!source.exists(), "never recreated");
            } else {
                assert_eq!(form(&dir, &one), Form::Marked);
                opens_with_every_file(&dir, &one, false);
            }
            // A refused replace is a try.
            assert_eq!(to_convert(&files, handle), Some((one.clone(), 1)));
            files.close(handle).unwrap();
            let _ = fs::remove_dir_all(&dir);
        }
    }

    #[test]
    fn a_named_file_missing_before_the_rename_stops_the_conversion() {
        let dir = temp_dir("convert-missing");
        let files = OpenFiles::default();
        let handle = open(&files, &write_project(&dir));
        let (one, _) = two_days(&files, handle, &dir);
        let gone = dir
            .join("Backups")
            .join(store::FOLDER)
            .join(sha256_hex(NOTES).unwrap());
        let removed = gone.clone();
        on_steps(move |step, _| {
            if step == store::Step::Synced {
                fs::remove_file(&removed).unwrap();
            }
            false
        });
        assert!(!convert_now(&files, handle));
        unhook_conversion();
        assert!(!gone.exists(), "no refill before the rename");
        assert_eq!(form(&dir, &one), Form::Marked);
        assert!(partials(&dir).is_empty());
        assert_eq!(to_convert(&files, handle), Some((one.clone(), 1)));
        opens_with_every_file(&dir, &one, false);
        files.close(handle).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_newer_copy_gone_or_unmarked_drops_the_source_which_stays_complete() {
        // 0: the newer copy deleted before a conversion; 1: unmarked between the copy and the rename; 2: deleted there.
        for case in 0..3 {
            let dir = temp_dir("convert-superseded");
            let files = OpenFiles::default();
            let handle = open(&files, &write_project(&dir));
            let (one, two) = two_days(&files, handle, &dir);
            let newer = dir.join("Backups").join(&two);
            if case == 0 {
                fs::remove_file(&newer).unwrap();
            }
            let touched = newer.clone();
            on_steps(move |step, _| {
                if step == store::Step::Synced {
                    match case {
                        // Opened in place: its app version rewritten, as any open does, so it unmarks itself.
                        1 => {
                            Connection::open(&touched)
                                .unwrap()
                                .execute(
                                    "UPDATE meta SET value = '0.9.1' WHERE key = 'app_version'",
                                    [],
                                )
                                .unwrap();
                        }
                        2 => fs::remove_file(&touched).unwrap(),
                        _ => {}
                    }
                }
                false
            });
            assert!(!convert_now(&files, handle), "case {case}");
            unhook_conversion();
            assert_eq!(form(&dir, &one), Form::Marked, "case {case}");
            assert!(partials(&dir).is_empty(), "case {case}");
            assert_eq!(to_convert(&files, handle), None, "case {case}");
            // The source is the complete copy again, by the ordinary rule, and protected.
            assert_eq!(
                complete_listed(&files, handle, "2026-12-18 12-00"),
                Some(one.clone()),
                "case {case}"
            );
            assert_eq!(
                files.delete_backup(handle, &one),
                Err(COMPLETE_KEPT.to_string())
            );
            files.close(handle).unwrap();
            let _ = fs::remove_dir_all(&dir);
        }
    }

    #[test]
    fn nothing_to_store_or_a_mac_clone_is_never_converted_and_dropped_at_once() {
        for clone in [false, true] {
            let dir = temp_dir("convert-refuse");
            let path = write_project(&dir);
            if !clone {
                let conn = Connection::open(&path).unwrap();
                conn.execute_batch("DELETE FROM thumbnails; DELETE FROM media_files;")
                    .unwrap();
            }
            let files = OpenFiles::default();
            let handle = open(&files, &path);
            let (one, _) = two_days(&files, handle, &dir);
            store::SHARED.with(|shared| shared.set(clone));
            assert!(!convert_now(&files, handle));
            unhook_conversion();
            assert_eq!(form(&dir, &one), Form::Marked);
            assert!(partials(&dir).is_empty());
            assert_eq!(to_convert(&files, handle), None);
            // Nothing to store: no `files/` was made for it.
            if !clone {
                assert!(!dir.join("Backups").join(store::FOLDER).exists());
            }
            files.close(handle).unwrap();
            let _ = fs::remove_dir_all(&dir);
        }
    }

    #[test]
    fn a_source_whose_form_cant_be_read_is_never_converted_in_that_pass() {
        let dir = temp_dir("convert-unread");
        let files = OpenFiles::default();
        let handle = open(&files, &write_project(&dir));
        let (one, _) = two_days(&files, handle, &dir);
        let unread = one.clone();
        let begun = count_conversions();
        backup::READ_FORM.with(|hook| {
            *hook.borrow_mut() = Some(Box::new(move |path: &Path| {
                (path.file_name().and_then(|name| name.to_str()) == Some(unread.as_str()))
                    .then_some(Form::Unknown)
            }))
        });
        assert!(!convert_now(&files, handle));
        assert_eq!(begun.get(), 1);
        backup::READ_FORM.with(|hook| *hook.borrow_mut() = None);
        assert_eq!(form(&dir, &one), Form::Marked);
        assert!(partials(&dir).is_empty());
        assert!(!dir.join("Backups").join(store::FOLDER).exists());
        assert_eq!(to_convert(&files, handle), Some((one.clone(), 1)));
        // Read at the next pass, it is converted.
        assert!(convert_now(&files, handle));
        unhook_conversion();
        assert_eq!(form(&dir, &one), Form::Store);
        files.close(handle).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn nothing_remembered_or_store_off_opens_and_writes_nothing() {
        let dir = temp_dir("convert-none");
        let files = OpenFiles::default();
        let handle = open(&files, &write_project(&dir));
        let begun = count_conversions();
        let reads = count_form_reads();
        // No backup at all, then a first whole copy with none before it: nothing remembered.
        assert!(!convert_now(&files, handle));
        let one = name("2026-12-17 09-00");
        back_up_now(&files, handle, &one);
        assert_eq!(to_convert(&files, handle), None);
        let read_by_backups = reads.get();
        assert!(!convert_now(&files, handle));
        assert_eq!((begun.get(), reads.get()), (0, read_by_backups));
        // Remembered, but the store may not be used here (a synced folder's backups): nothing.
        let two = name("2026-12-18 09-00");
        back_up_now(&files, handle, &two);
        assert_eq!(to_convert(&files, handle), Some((one.clone(), 0)));
        files
            .with(handle, |file| {
                file.set_store(false);
                Ok(())
            })
            .unwrap();
        let read_by_backups = reads.get();
        assert!(!convert_now(&files, handle));
        assert_eq!((begun.get(), reads.get()), (0, read_by_backups));
        unhook_conversion();
        assert_eq!(form(&dir, &one), Form::Marked);
        assert!(!dir.join("Backups").join(store::FOLDER).exists());
        files.close(handle).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_new_marked_copy_with_none_before_it_or_an_unknown_after_it_remembers_nothing() {
        let dir = temp_dir("convert-remember");
        let files = OpenFiles::default();
        let handle = open(&files, &write_project(&dir));
        let (one, two) = two_days(&files, handle, &dir);
        // The complete copy deleted by hand (it is the newest marked one, so the guard keeps it: by the file system):
        // the next whole copy has day one's before it again.
        fs::remove_file(dir.join("Backups").join(&two)).unwrap();
        let three = name("2026-12-19 09-00");
        back_up_now(&files, handle, &three);
        assert_eq!(to_convert(&files, handle), Some((one.clone(), 0)));
        // Every marked copy before it gone: none is remembered, and the older one is dropped.
        fs::remove_file(dir.join("Backups").join(&one)).unwrap();
        fs::remove_file(dir.join("Backups").join(&three)).unwrap();
        let four = name("2026-12-20 09-00");
        back_up_now(&files, handle, &four);
        assert_eq!(to_convert(&files, handle), None);
        // An ordinary backup after the complete copy that reads as unknown could be a newer complete copy: nothing set.
        let ordinary = name("2026-12-20 09-05");
        back_up_now(&files, handle, &ordinary);
        assert_eq!(form(&dir, &ordinary), Form::Store);
        let unknown = ordinary.clone();
        backup::READ_FORM.with(|hook| {
            *hook.borrow_mut() = Some(Box::new(move |path: &Path| {
                (path.file_name().and_then(|name| name.to_str()) == Some(unknown.as_str()))
                    .then_some(Form::Unknown)
            }))
        });
        // Its cached form dropped, as a changed file's would be.
        files.0.lock().unwrap().forms.clear();
        let five = name("2026-12-21 09-00");
        back_up_now(&files, handle, &five);
        unhook_conversion();
        assert_eq!(form(&dir, &five), Form::Marked);
        assert_eq!(to_convert(&files, handle), None);
        files.close(handle).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_leftover_cleanup_never_deletes_a_partial_a_conversion_is_writing() {
        let dir = temp_dir("convert-cleanup");
        let files = Rc::new(OpenFiles::default());
        let handle = open(&files, &write_project(&dir));
        let (one, _) = two_days(&files, handle, &dir);
        let survived = Rc::new(Cell::new(false));
        let (cleaner, seen) = (Rc::clone(&files), Rc::clone(&survived));
        on_steps(move |step, path| {
            // Held at Synced: the partial's own connection is closed, so on Windows nothing SQLite holds meets the
            // test's writes to the file, and the keep-fresh thread still runs until just before the rename.
            if step == store::Step::Synced {
                // As if the store step had run for twenty minutes with no write to the partial.
                fs::File::options()
                    .write(true)
                    .open(path)
                    .unwrap()
                    .set_modified(SystemTime::now() - Duration::from_secs(20 * 60))
                    .unwrap();
                assert!(!backup::recently_written(path));
                // The keep-fresh thread touches it again within its period.
                std::thread::sleep(FAST.touch * 6);
                cleaner
                    .with(handle, |file| {
                        file.remove_leftover_copies(BackupKind::Scheduled)
                    })
                    .unwrap();
                seen.set(path.is_file());
            }
            false
        });
        assert!(convert_now(&files, handle));
        unhook_conversion();
        assert!(
            survived.get(),
            "the cleanup deleted the conversion's partial"
        );
        assert_eq!(form(&dir, &one), Form::Store);
        files.close(handle).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_sweep_meanwhile_waits_and_every_file_the_converted_copy_names_is_kept() {
        let dir = temp_dir("convert-sweep");
        let files = OpenFiles::default();
        let handle = open(&files, &write_project(&dir));
        let (one, _) = two_days(&files, handle, &dir);
        let backups = dir.join("Backups");
        let swept = backups.clone();
        on_steps(move |step, _| {
            if step == store::Step::FormTaken {
                assert_eq!(store::sweep(&swept).unwrap(), store::Swept::Held);
            }
            false
        });
        assert!(convert_now(&files, handle));
        unhook_conversion();
        assert!(matches!(
            store::sweep(&backups).unwrap(),
            store::Swept::Done { .. }
        ));
        for file in store::named_by(&backups.join(&one)).unwrap() {
            assert!(backups.join(store::FOLDER).join(&file.sha256).is_file());
        }
        opens_with_every_file(&dir, &one, true);
        files.close(handle).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_failed_check_after_the_rename_keeps_the_converted_backup_and_never_tries_again() {
        let dir = temp_dir("convert-check");
        let files = OpenFiles::default();
        let handle = open(&files, &write_project(&dir));
        let (one, _) = two_days(&files, handle, &dir);
        let taken = dir
            .join("Backups")
            .join(store::FOLDER)
            .join(sha256_hex(NOTES).unwrap());
        let blocked = taken.clone();
        on_steps(move |step, _| {
            if step == store::Step::Renamed {
                // A folder at a stored file's name: the check after naming can't count on it.
                fs::remove_file(&blocked).unwrap();
                fs::create_dir(&blocked).unwrap();
            }
            false
        });
        assert!(!convert_now(&files, handle));
        unhook_conversion();
        assert_eq!(form(&dir, &one), Form::Store, "never deleted");
        assert_eq!(to_convert(&files, handle), None);
        let (backups, stem) = files
            .with(handle, |file| {
                Ok((file.backups_dir()?, file.stem()?.to_owned()))
            })
            .unwrap();
        assert!(files
            .whole_run(&backups, &stem)
            .convert_failed
            .contains(&one));
        let _ = fs::remove_dir(&taken);
        files.close(handle).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn two_projects_in_one_folder_convert_only_their_own() {
        let dir = temp_dir("convert-two");
        let elsewhere = temp_dir("convert-two-pier");
        let harbor = write_project(&dir);
        let pier = dir.join("Harbor Pier.sbd");
        fs::copy(write_project(&elsewhere), &pier).unwrap();
        let files = OpenFiles::default();
        let (harbor, pier) = (open(&files, &harbor), open(&files, &pier));
        let (one, _) = two_days(&files, harbor, &dir);
        let pier_one = "Harbor Pier 2026-12-17 09-00.sbd".to_string();
        back_up_now(&files, pier, &pier_one);
        // Harbor Pier has nothing remembered of its own, and never converts Harbor Lights' backup.
        let begun = count_conversions();
        assert!(!convert_now(&files, pier));
        assert_eq!(begun.get(), 0);
        unhook_conversion();
        assert_eq!(form(&dir, &one), Form::Marked);
        back_up_now(&files, pier, "Harbor Pier 2026-12-18 09-00.sbd");
        assert!(convert_now(&files, harbor));
        assert_eq!(form(&dir, &one), Form::Store);
        assert_eq!(form(&dir, &pier_one), Form::Marked);
        assert!(convert_now(&files, pier));
        assert_eq!(form(&dir, &pier_one), Form::Store);
        // Both share the store's files, and each opens whole.
        opens_with_every_file(&dir, &one, true);
        opens_with_every_file(&dir, &pier_one, true);
        files.close(harbor).unwrap();
        files.close(pier).unwrap();
        let _ = fs::remove_dir_all(&dir);
        let _ = fs::remove_dir_all(&elsewhere);
    }

    #[test]
    fn convert_ends_gone_for_a_store_form_backup_or_another_projects_newer_copy() {
        let dir = temp_dir("convert-gone");
        let files = OpenFiles::default();
        let handle = open(&files, &write_project(&dir));
        let (one, two) = two_days(&files, handle, &dir);
        let backups = dir.join("Backups");
        let mut refill = |_: &str| -> Result<Option<Vec<u8>>, String> { Ok(None) };
        // A newer copy of another project, or a source that isn't a backup name of this one.
        assert_eq!(
            store::convert(
                &backups.join(&one),
                &backups.join("Harbor Pier 2026-12-18 09-00.sbd"),
                "Harbor Lights",
                FAST,
                &|| false,
                &mut refill
            ),
            store::Converted::Gone
        );
        assert_eq!(
            store::convert(
                &backups.join(&one),
                &backups.join(&two),
                "Harbor Pier",
                FAST,
                &|| false,
                &mut refill
            ),
            store::Converted::Gone
        );
        // The newer one older by name than the source: superseded, nothing written.
        assert_eq!(
            store::convert(
                &backups.join(&two),
                &backups.join(&one),
                "Harbor Lights",
                FAST,
                &|| false,
                &mut refill
            ),
            store::Converted::Superseded
        );
        assert_eq!(form(&dir, &one), Form::Marked);
        assert!(convert_now(&files, handle));
        // Already in the store's form: gone, never converted again.
        assert_eq!(
            store::convert(
                &backups.join(&one),
                &backups.join(&two),
                "Harbor Lights",
                FAST,
                &|| false,
                &mut refill
            ),
            store::Converted::Gone
        );
        assert!(partials(&dir).is_empty());
        files.close(handle).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_backup_holding_a_trigger_is_never_converted() {
        // A backup is a file in the backups folder, which someone could drop there or a synced folder carry: the
        // conversion's writes to its partial must never run a trigger it holds.
        let dir = temp_dir("convert-trigger");
        let files = OpenFiles::default();
        let handle = open(&files, &write_project(&dir));
        let (one, _two) = two_days(&files, handle, &dir);
        let source = dir.join("Backups").join(&one);
        {
            let conn = Connection::open(&source).unwrap();
            conn.execute_batch(
                "CREATE TABLE fired (at TEXT);
                 CREATE TRIGGER on_delete AFTER DELETE ON meta BEGIN INSERT INTO fired VALUES ('meta'); END;",
            )
            .unwrap();
        }
        let before = fs::read(&source).unwrap();
        assert!(!convert_now(&files, handle));
        unhook_conversion();
        assert_eq!(fs::read(&source).unwrap(), before);
        assert_eq!(form(&dir, &one), Form::Marked);
        let conn = Connection::open_with_flags(&source, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        let fired: i64 = conn
            .query_row("SELECT count(*) FROM fired", [], |row| row.get(0))
            .unwrap();
        assert_eq!(fired, 0);
        drop(conn);
        assert!(partials(&dir).is_empty());
        assert_eq!(to_convert(&files, handle), None);
        files.close(handle).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_trigger_planted_after_the_check_never_reaches_a_converted_backup() {
        // The source's check runs before the store's lock is taken: a trigger planted between it and the copy reaches
        // only the partial, which is checked again and dropped before any write could run it.
        let dir = temp_dir("convert-trigger-late");
        let files = OpenFiles::default();
        let handle = open(&files, &write_project(&dir));
        let (one, two) = two_days(&files, handle, &dir);
        let backups = dir.join("Backups");
        let source = backups.join(&one);
        let planted = Rc::new(RefCell::new(None::<Vec<u8>>));
        let kept = Rc::clone(&planted);
        on_steps(move |step, path| {
            if step == store::Step::Gated {
                let conn = Connection::open(path).unwrap();
                conn.execute_batch(
                    "CREATE TABLE fired (at TEXT);
                     CREATE TRIGGER on_delete AFTER DELETE ON meta BEGIN INSERT INTO fired VALUES ('meta'); END;",
                )
                .unwrap();
                drop(conn);
                *kept.borrow_mut() = Some(fs::read(path).unwrap());
            }
            false
        });
        let mut refill = |_: &str| -> Result<Option<Vec<u8>>, String> { Ok(None) };
        let converted = store::convert(
            &source,
            &backups.join(&two),
            "Harbor Lights",
            FAST,
            &|| false,
            &mut refill,
        );
        unhook_conversion();
        assert_eq!(
            converted,
            store::Converted::Failed("the backup holds a trigger or a view".into())
        );
        let planted = planted
            .borrow_mut()
            .take()
            .expect("the trigger was planted at Gated");
        assert_eq!(fs::read(&source).unwrap(), planted);
        assert_eq!(form(&dir, &one), Form::Marked);
        let conn = Connection::open_with_flags(&source, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        let fired: i64 = conn
            .query_row("SELECT count(*) FROM fired", [], |row| row.get(0))
            .unwrap();
        assert_eq!(fired, 0);
        drop(conn);
        assert!(partials(&dir).is_empty());
        assert!(!backup::partial_path(&source).exists());
        files.close(handle).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    /// Makes `READ_FORM` read the backup named `newer` as unknown (a read the system refused) while `when` is set.
    fn newer_unread_while(newer: &str, when: Rc<Cell<bool>>) {
        let newer = newer.to_owned();
        backup::READ_FORM.with(|hook| {
            *hook.borrow_mut() = Some(Box::new(move |path: &Path| {
                (when.get()
                    && path.file_name().and_then(|name| name.to_str()) == Some(newer.as_str()))
                .then_some(Form::Unknown)
            }))
        });
    }

    #[test]
    fn a_newer_copy_that_cant_be_read_just_now_is_a_try_never_superseded() {
        let dir = temp_dir("convert-newer-unread");
        let files = OpenFiles::default();
        let handle = open(&files, &write_project(&dir));
        let (one, two) = two_days(&files, handle, &dir);
        // At the first gate, before anything is written.
        newer_unread_while(&two, Rc::new(Cell::new(true)));
        assert!(!convert_now(&files, handle));
        unhook_conversion();
        assert_eq!(form(&dir, &one), Form::Marked);
        assert!(partials(&dir).is_empty());
        assert!(!dir.join("Backups").join(store::FOLDER).exists());
        assert_eq!(to_convert(&files, handle), Some((one.clone(), 1)));
        // At the gate read again just before the rename.
        let unread = Rc::new(Cell::new(false));
        newer_unread_while(&two, Rc::clone(&unread));
        let steps = Rc::new(RefCell::new(Vec::new()));
        let seen = Rc::clone(&steps);
        on_steps(move |step, _| {
            if step == store::Step::Synced {
                unread.set(true);
            }
            seen.borrow_mut().push(step);
            false
        });
        assert!(!convert_now(&files, handle));
        unhook_conversion();
        assert!(steps.borrow().contains(&store::Step::Synced));
        assert!(!steps.borrow().contains(&store::Step::BeforeRename));
        assert_eq!(form(&dir, &one), Form::Marked);
        assert!(partials(&dir).is_empty());
        assert_eq!(to_convert(&files, handle), Some((one.clone(), 2)));
        // Read at the next pass, it is converted.
        assert!(convert_now(&files, handle));
        assert_eq!(form(&dir, &one), Form::Store);
        files.close(handle).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn quitting_stops_a_conversion_between_its_steps_as_a_try() {
        use store::Step::*;
        for at in [Copied, FilesPut, Synced] {
            let dir = temp_dir("convert-quit");
            let files = OpenFiles::default();
            let handle = open(&files, &write_project(&dir));
            let (one, two) = two_days(&files, handle, &dir);
            let backups = dir.join("Backups");
            // Called directly with a stop of its own: it ends Held at the step the stop was set.
            let stop = Rc::new(Cell::new(false));
            let set = Rc::clone(&stop);
            on_steps(move |step, _| {
                if step == at {
                    set.set(true);
                }
                false
            });
            let mut refill = |_: &str| -> Result<Option<Vec<u8>>, String> { Ok(None) };
            assert_eq!(
                store::convert(
                    &backups.join(&one),
                    &backups.join(&two),
                    "Harbor Lights",
                    FAST,
                    &|| stop.get(),
                    &mut refill
                ),
                store::Converted::Held,
                "{at:?}"
            );
            unhook_conversion();
            assert_eq!(form(&dir, &one), Form::Marked, "{at:?}");
            assert!(partials(&dir).is_empty(), "{at:?}");
            assert!(journals(&dir).is_empty(), "{at:?}");
            // Through the app's own flag, the one a backup's step reads as the app quits.
            let stopping = files
                .with(handle, |file| Ok(Arc::clone(&file.stopping)))
                .unwrap();
            let (flag, steps) = (Arc::clone(&stopping), Rc::new(RefCell::new(Vec::new())));
            let seen = Rc::clone(&steps);
            on_steps(move |step, _| {
                if step == at {
                    flag.store(true, Ordering::SeqCst);
                }
                seen.borrow_mut().push(step);
                false
            });
            assert!(!convert_now(&files, handle), "{at:?}");
            unhook_conversion();
            stopping.store(false, Ordering::SeqCst);
            assert_eq!(steps.borrow().last(), Some(&at), "{at:?}");
            assert_eq!(form(&dir, &one), Form::Marked, "{at:?}");
            assert_eq!(marks(&backups.join(&one)), 1, "{at:?}");
            assert!(partials(&dir).is_empty(), "{at:?}");
            assert!(journals(&dir).is_empty(), "{at:?}");
            assert_eq!(to_convert(&files, handle), Some((one.clone(), 1)), "{at:?}");
            opens_with_every_file(&dir, &one, false);
            files.close(handle).unwrap();
            let _ = fs::remove_dir_all(&dir);
        }
    }

    /// A close (a project switch among them) stops a conversion under way between its steps, as a quit does: the close
    /// never waits for the whole conversion.
    #[test]
    fn closing_the_project_stops_its_conversion_as_a_try() {
        let dir = temp_dir("convert-close");
        let files = Arc::new(OpenFiles::default());
        let handle = open(&files, &write_project(&dir));
        let (one, two) = two_days(&files, handle, &dir);
        let backups = dir.join("Backups");
        // The stop the app hands the conversion (`convert_backup`): the project's own flag.
        let stopping = files
            .with(handle, |file| Ok(Arc::clone(&file.stopping)))
            .unwrap();
        let (closer, steps) = (Arc::clone(&files), Rc::new(RefCell::new(Vec::new())));
        let seen = Rc::clone(&steps);
        on_steps(move |step, _| {
            seen.borrow_mut().push(step);
            if step == store::Step::Copied {
                let closer = Arc::clone(&closer);
                std::thread::spawn(move || closer.close(handle))
                    .join()
                    .unwrap()
                    .unwrap();
            }
            false
        });
        let mut refill = |_: &str| -> Result<Option<Vec<u8>>, String> { Ok(None) };
        let converted = store::convert(
            &backups.join(&one),
            &backups.join(&two),
            "Harbor Lights",
            FAST,
            &|| stopping.load(Ordering::SeqCst),
            &mut refill,
        );
        unhook_conversion();
        assert_eq!(converted, store::Converted::Held);
        assert_eq!(steps.borrow().last(), Some(&store::Step::Copied));
        assert!(files.with(handle, |_| Ok(())).is_err(), "closed");
        assert_eq!(form(&dir, &one), Form::Marked);
        assert_eq!(marks(&backups.join(&one)), 1);
        assert!(partials(&dir).is_empty());
        assert!(journals(&dir).is_empty());
        opens_with_every_file(&dir, &one, false);
        let _ = fs::remove_dir_all(&dir);
    }

    /// A store file another project in the folder already wrote, refused just now (a sharing violation, an antivirus):
    /// nothing is stored, and that is a try, never `Nothing`; once it can be read, the next call converts.
    #[test]
    fn a_store_file_refused_just_now_is_a_try() {
        let dir = temp_dir("convert-refused");
        let path = write_project(&dir);
        // Another project in the same folder, holding the same files: its backups share `Backups/files/`.
        let other = dir.join("Pier Nine.sbd");
        fs::copy(&path, &other).unwrap();
        let files = OpenFiles::default();
        let handle = open(&files, &path);
        let (one, _) = two_days(&files, handle, &dir);
        let pier = open(&files, &other);
        back_up_now(&files, pier, "Pier Nine 2026-12-18 09-00.sbd");
        back_up_now(&files, pier, "Pier Nine 2026-12-18 09-05.sbd");
        let stored = dir
            .join("Backups")
            .join("files")
            .join(sha256_hex(CONTRACT).unwrap());
        assert!(stored.is_file());
        store::OPEN_REFUSED.with(|refused| refused.set(true));
        let refused = convert_now(&files, handle);
        store::OPEN_REFUSED.with(|refused| refused.set(false));
        assert!(!refused);
        assert_eq!(form(&dir, &one), Form::Marked);
        assert!(partials(&dir).is_empty());
        assert_eq!(to_convert(&files, handle), Some((one.clone(), 1)));
        let steps = Rc::new(RefCell::new(Vec::new()));
        let seen = Rc::clone(&steps);
        on_steps(move |step, _| {
            seen.borrow_mut().push(step);
            false
        });
        assert!(convert_now(&files, handle));
        unhook_conversion();
        assert_eq!(steps.borrow().last(), Some(&store::Step::Renamed));
        assert_eq!(form(&dir, &one), Form::Store);
        assert_eq!(to_convert(&files, handle), None);
        opens_with_every_file(&dir, &one, true);
        files.close(pier).unwrap();
        files.close(handle).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_second_call_while_a_conversion_is_under_way_does_nothing() {
        let dir = temp_dir("convert-twice");
        let files = Arc::new(OpenFiles::default());
        let handle = open(&files, &write_project(&dir));
        let (one, _) = two_days(&files, handle, &dir);
        let begun = Rc::new(Cell::new(0));
        for tries in 1..=3u8 {
            let meanwhile = Rc::new(Cell::new(None));
            let (second, counted, seen) =
                (Arc::clone(&files), Rc::clone(&begun), Rc::clone(&meanwhile));
            on_steps(move |step, _| {
                if step == store::Step::Begin {
                    counted.set(counted.get() + 1);
                }
                if step != store::Step::Copied {
                    return false;
                }
                // Another call, from another thread, while this one holds the store's lock mid-way.
                let second = Arc::clone(&second);
                let answer = std::thread::spawn(move || {
                    let (begun, reads) = (count_conversions(), count_form_reads());
                    let converted = second.convert_backup(handle, FAST).unwrap();
                    let opened = (begun.get(), reads.get());
                    unhook_conversion();
                    (converted, opened)
                })
                .join()
                .unwrap();
                seen.set(Some(answer));
                // The first then ends here, a try.
                true
            });
            assert!(!convert_now(&files, handle));
            unhook_conversion();
            assert_eq!(meanwhile.get(), Some((false, (0, 0))), "try {tries}");
            assert_eq!(form(&dir, &one), Form::Marked);
            assert!(partials(&dir).is_empty());
            let left = (tries < 3).then(|| (one.clone(), tries));
            assert_eq!(to_convert(&files, handle), left, "try {tries}");
        }
        assert_eq!(begun.get(), 3);
        files.close(handle).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_read_that_fails_or_store_writes_that_all_fail_are_tries_never_nothing() {
        for writes in [false, true] {
            let dir = temp_dir("convert-transient");
            let files = OpenFiles::default();
            let handle = open(&files, &write_project(&dir));
            let (one, _) = two_days(&files, handle, &dir);
            if writes {
                store::WRITES_FAIL.with(|fail| fail.set(true));
            } else {
                store::READ_FAILS.with(|fail| fail.set(true));
            }
            assert!(!convert_now(&files, handle), "writes {writes}");
            store::WRITES_FAIL.with(|fail| fail.set(false));
            store::READ_FAILS.with(|fail| fail.set(false));
            assert_eq!(form(&dir, &one), Form::Marked, "writes {writes}");
            assert!(partials(&dir).is_empty(), "writes {writes}");
            assert!(journals(&dir).is_empty(), "writes {writes}");
            assert_eq!(
                to_convert(&files, handle),
                Some((one.clone(), 1)),
                "writes {writes}"
            );
            if !writes {
                assert!(!dir.join("Backups").join(store::FOLDER).exists());
            }
            // The next pass, the read or the writes going through, converts it.
            assert!(convert_now(&files, handle), "writes {writes}");
            assert_eq!(form(&dir, &one), Form::Store, "writes {writes}");
            opens_with_every_file(&dir, &one, true);
            files.close(handle).unwrap();
            let _ = fs::remove_dir_all(&dir);
        }
    }

    /// Writes over the first byte of an index's root page (its page type), so quick_check finds the b-tree damaged.
    fn damage_an_index(path: &Path) {
        use std::io::{Seek, SeekFrom, Write};
        let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        let root: i64 = conn
            .query_row(
                "SELECT rootpage FROM sqlite_master WHERE type = 'index' AND rootpage > 1 ORDER BY rootpage LIMIT 1",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let page: i64 = conn
            .query_row("PRAGMA page_size", [], |row| row.get(0))
            .unwrap();
        drop(conn);
        let mut file = fs::OpenOptions::new().write(true).open(path).unwrap();
        file.seek(SeekFrom::Start(((root - 1) * page) as u64))
            .unwrap();
        file.write_all(&[0]).unwrap();
        file.sync_all().unwrap();
    }

    #[test]
    fn a_converted_copy_damaged_before_its_rename_never_replaces_the_backup() {
        let dir = temp_dir("convert-damaged");
        let files = OpenFiles::default();
        let handle = open(&files, &write_project(&dir));
        let (one, two) = two_days(&files, handle, &dir);
        let backups = dir.join("Backups");
        let steps = Rc::new(RefCell::new(Vec::new()));
        let seen = Rc::clone(&steps);
        on_steps(move |step, path| {
            if step == store::Step::Synced {
                damage_an_index(path);
            }
            seen.borrow_mut().push(step);
            false
        });
        let mut refill = |_: &str| -> Result<Option<Vec<u8>>, String> { Ok(None) };
        let ended = store::convert(
            &backups.join(&one),
            &backups.join(&two),
            "Harbor Lights",
            FAST,
            &|| false,
            &mut refill,
        );
        assert!(matches!(ended, store::Converted::Failed(_)), "{ended:?}");
        assert!(!steps.borrow().contains(&store::Step::BeforeRename));
        assert_eq!(form(&dir, &one), Form::Marked);
        assert!(partials(&dir).is_empty());
        // Through the app: a try, the backup left complete and marked.
        assert!(!convert_now(&files, handle));
        unhook_conversion();
        assert_eq!(form(&dir, &one), Form::Marked);
        assert!(partials(&dir).is_empty());
        assert!(journals(&dir).is_empty());
        assert_eq!(to_convert(&files, handle), Some((one.clone(), 1)));
        opens_with_every_file(&dir, &one, false);
        files.close(handle).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }
}
