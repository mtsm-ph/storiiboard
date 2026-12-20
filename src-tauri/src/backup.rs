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

/// Writes the mark (`MARK_KEY`) into a whole copy, on the copy's own connection, before its check: one `meta` row whose
/// value is `{"name", "file_id", "app_version", "at"}`, `name` the file name the copy will be given, `file_id` and
/// `app_version` the copy's own `meta` values (read here, after its own id was given), `at` the UTC time now; a fresh id,
/// and `created_at` = `updated_at` = `at`. A value the copy lacks is written empty: the check then finds the mark isn't
/// this file's, and the copy goes on as an ordinary backup.
pub fn mark(conn: &Connection, name: &str) -> Result<(), String> {
    use rusqlite::OptionalExtension;
    let own = |key: &str| -> Result<String, String> {
        conn.query_row("SELECT value FROM meta WHERE key = ?1", [key], |row| {
            row.get::<_, Option<String>>(0)
        })
        .optional()
        .map(|value| value.flatten().unwrap_or_default())
        .map_err(text)
    };
    let at: String = conn
        .query_row("SELECT strftime('%Y-%m-%dT%H:%M:%SZ', 'now')", [], |row| {
            row.get(0)
        })
        .map_err(text)?;
    let value = serde_json::json!({
        "name": name,
        "file_id": own("file_id")?,
        "app_version": own("app_version")?,
        "at": at,
    })
    .to_string();
    conn.execute(
        "INSERT INTO meta (id, key, value, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?4)",
        rusqlite::params![fresh_file_id()?, MARK_KEY, value, at],
    )
    .map_err(text)?;
    Ok(())
}

/// Deletes the mark from a copy, where it has a `meta` table: after a check that didn't pass, and on a conversion's
/// partial before its store step (store.rs, `convert`).
pub(crate) fn remove_mark(conn: &Connection) -> Result<(), String> {
    if store::has_table(conn, "meta").map_err(text)? {
        conn.execute("DELETE FROM meta WHERE key = ?1", [MARK_KEY])
            .map_err(text)?;
    }
    Ok(())
}

/// Opens a partial for writing as every writer of one does: no journal (a `-journal` beside it would be a file the
/// leftover cleanup doesn't know) and no syncs while it is written; the caller syncs it whole. Never creates one: a
/// partial gone meanwhile (an antivirus, a cleanup) fails the open, so no empty file is ever named as a backup. It
/// waits on a busy file as the check does.
fn open_partial(path: &Path) -> Result<Connection, String> {
    let flags = rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE
        | rusqlite::OpenFlags::SQLITE_OPEN_URI
        | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let conn = Connection::open_with_flags(path, flags).map_err(text)?;
    // Untrusted, as every connection to a project-shaped file (S1.2): no schema object may call an unsafe function.
    conn.pragma_update(None, "trusted_schema", "OFF")
        .map_err(text)?;
    conn.busy_timeout(CHECK_BUSY_WAIT).map_err(text)?;
    conn.pragma_update_and_check(None, "journal_mode", "OFF", |row| row.get::<_, String>(0))
        .map_err(text)?;
    conn.pragma_update(None, "synchronous", "OFF")
        .map_err(text)?;
    #[cfg(test)]
    AFTER_REOPEN.with(|hook| {
        if let Some(hook) = hook.borrow_mut().as_mut() {
            hook(&conn);
        }
    });
    Ok(conn)
}

/// What the read-back of a whole copy found (docs/SBD_FORMAT.md, "Backups: the one complete copy", The check). The text
/// is a short code (`schema_version`, `media_files: hash`) or SQLite's own words, for tests and diagnosis: never shown,
/// since Settings → Backups says only, of a failed check, that it didn't pass.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Checked {
    /// Every test passed: the copy may be named with its mark.
    Passed,
    /// Damage found: `quick_check` not `ok`, a length or a hash that doesn't match, another `schema_version`, a missing
    /// table, a mark that isn't this file's (docs/SBD_FORMAT.md, "A check that couldn't read is not a failed check"):
    /// remembered for the day as soon as it is found; the copy, its mark removed, is named as it is.
    Failed(String),
    /// It couldn't be read just now (the open refused, or a read busy, locked, refused, read-only, an I/O failure, out
    /// of memory or interrupted: `read_error`): never a failed check and never remembered; the copy, its mark removed,
    /// goes on as an ordinary backup.
    Unread(String),
}

/// Tests only: what `CHECK_WHOLE` runs.
#[cfg(test)]
pub(crate) type CheckHook = Box<dyn FnMut(&Path) -> Option<Checked>>;

#[cfg(test)]
thread_local! {
    /// Tests only: runs as `check_whole` begins, with the partial's path; an answer stands for the check's (a refused
    /// open is `Some(Checked::Unread(..))`), None checks the file.
    pub(crate) static CHECK_WHOLE: std::cell::RefCell<Option<CheckHook>> =
        const { std::cell::RefCell::new(None) };
    /// Tests only: runs in a whole copy's save after the mark is written, synced and touched, just before the check.
    pub(crate) static BEFORE_CHECK: std::cell::RefCell<Option<TestHook>> =
        const { std::cell::RefCell::new(None) };
    /// Tests only: runs as `open_partial` returns, with the partial's new connection.
    pub(crate) static AFTER_REOPEN: std::cell::RefCell<Option<MarkHook>> =
        const { std::cell::RefCell::new(None) };
    /// Tests only: set, the touch of a whole copy's partial before its check is refused, as a share may refuse it.
    pub(crate) static TOUCH_REFUSED: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

/// Sets a partial's modified time to now, on its open handle.
fn touch(file: &fs::File) -> std::io::Result<()> {
    #[cfg(test)]
    if TOUCH_REFUSED.with(std::cell::Cell::get) {
        return Err(std::io::Error::other("touch refused"));
    }
    file.set_modified(std::time::SystemTime::now())
}

/// How long the check waits for a copy another connection holds before it couldn't read it just now.
const CHECK_BUSY_WAIT: Duration = Duration::from_secs(1);

/// The read-back of a whole copy at `path`, on a new read-only connection closed before returning, strict, cheap tests
/// first: it reads as complete; its `schema_version` is `schema_version`; it has every table of `tables` (both read
/// from the project under its lock as the backup started); it is marked for `own_name`, the name it will be given. Then
/// `PRAGMA quick_check` is `ok`. Then every `media_files` row's bytes are its `byte_size` long and hash to its
/// `sha256`, and every `luts` row's `cube` the same way (its UTF-8 bytes). An open refused, or a read that couldn't be
/// made just now (`read_error`: busy, locked, refused, read-only, an I/O failure, out of memory, interrupted), is
/// `Unread`; anything else that doesn't hold is `Failed`.
pub fn check_whole(
    path: &Path,
    own_name: &str,
    schema_version: &str,
    tables: &[String],
) -> Checked {
    #[cfg(test)]
    if let Some(answer) =
        CHECK_WHOLE.with(|hook| hook.borrow_mut().as_mut().and_then(|hook| hook(path)))
    {
        return answer;
    }
    let flags =
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let conn = match Connection::open_with_flags(path, flags) {
        Ok(conn) => conn,
        Err(error) => return Checked::Unread(text(error)),
    };
    // Untrusted before the first read (S1.2): no schema object may call a function SQLite doesn't mark safe.
    if let Err(error) = conn
        .pragma_update(None, "trusted_schema", "OFF")
        .and_then(|()| conn.busy_timeout(CHECK_BUSY_WAIT))
        .and_then(|()| conn.execute_batch("BEGIN"))
    {
        return Checked::Unread(text(error));
    }
    let checked = match check_in(&conn, own_name, schema_version, tables) {
        Ok(None) => Checked::Passed,
        Ok(Some(why)) => Checked::Failed(why),
        Err(error) => read_error(error),
    };
    // Read only: nothing to keep. Closed here, before the caller renames the file (Windows won't rename an open file).
    let _ = conn.execute_batch("ROLLBACK");
    drop(conn);
    checked
}

/// An error met while checking: a read refused, busy, locked or read-only couldn't read just now; anything else is
/// damage.
fn read_error(error: rusqlite::Error) -> Checked {
    use rusqlite::ErrorCode;
    match error.sqlite_error_code() {
        Some(
            ErrorCode::DatabaseBusy
            | ErrorCode::DatabaseLocked
            | ErrorCode::CannotOpen
            | ErrorCode::PermissionDenied
            // A journal it can't roll back or recover on a read-only connection: unread, not damage.
            | ErrorCode::ReadOnly
            | ErrorCode::SystemIoFailure
            | ErrorCode::FileLockingProtocolFailed
            | ErrorCode::OutOfMemory
            | ErrorCode::OperationInterrupted,
        ) => Checked::Unread(text(error)),
        _ => Checked::Failed(text(error)),
    }
}

/// The check's tests in order; Some(why) at the first that doesn't hold.
fn check_in(
    conn: &Connection,
    own_name: &str,
    schema_version: &str,
    tables: &[String],
) -> rusqlite::Result<Option<String>> {
    if reads_as_complete(conn)?.is_some() {
        return Ok(Some("not complete".into()));
    }
    let version: Option<String> = conn.query_row(
        "SELECT CAST(value AS TEXT) FROM meta WHERE key = 'schema_version'",
        [],
        |row| row.get(0),
    )?;
    if version.as_deref() != Some(schema_version) {
        return Ok(Some("schema_version".into()));
    }
    let present: Vec<String> = conn
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")?
        .query_map([], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    if let Some(missing) = tables.iter().find(|table| !present.contains(table)) {
        return Ok(Some(format!("missing table {missing}")));
    }
    if !marked(conn, own_name)? {
        return Ok(Some("mark".into()));
    }
    let quick: Vec<String> = conn
        .prepare("PRAGMA quick_check")?
        .query_map([], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    if quick != ["ok"] {
        return Ok(Some(format!("quick_check: {}", quick.join("; "))));
    }
    let hashed = [
        (
            "media_files",
            "SELECT sha256, byte_size, bytes FROM media_files",
        ),
        (
            "luts",
            "SELECT sha256, byte_size, CAST(cube AS BLOB) FROM luts",
        ),
    ];
    for (table, sql) in hashed {
        if !present.iter().any(|name| name == table) {
            continue;
        }
        let mut statement = conn.prepare(sql)?;
        let mut rows = statement.query([])?;
        while let Some(row) = rows.next()? {
            let sha = match row.get_ref(0)? {
                rusqlite::types::ValueRef::Text(sha) => sha,
                _ => return Ok(Some(format!("{table}: sha256"))),
            };
            let size = row.get_ref(1)?.as_i64().ok();
            let bytes = match row.get_ref(2)? {
                rusqlite::types::ValueRef::Blob(bytes) | rusqlite::types::ValueRef::Text(bytes) => {
                    bytes
                }
                _ => return Ok(Some(format!("{table}: bytes"))),
            };
            if size != i64::try_from(bytes.len()).ok() {
                return Ok(Some(format!("{table}: byte_size")));
            }
            let digest = ring::digest::digest(&ring::digest::SHA256, bytes);
            let hex: String = digest.as_ref().iter().map(|b| format!("{b:02x}")).collect();
            if hex.as_bytes() != sha {
                return Ok(Some(format!("{table}: hash")));
            }
        }
    }
    Ok(None)
}

/// Why a scheduled backup was a full copy (docs/SBD_FORMAT.md, "Which backup is written whole"): by rule (no clone asked,
/// a system that never clones, or on macOS a volume that can't clone at all), or as a fallback a Mac that normally clones
/// took this once (a journal beside the project, a recent partial in the way, any other clone failure). Only a full copy
/// by rule may be the day's whole copy.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FullBy {
    Rule,
    Fallback,
}

/// What became of a clone a full copy was made instead of.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CloneTry {
    /// Not tried: a journal beside the project, or a recent partial in the way.
    Skipped,
    /// `clonefile` answered that cloning isn't supported, or that the backups folder is on another volume.
    CantClone,
    /// Any other failure.
    Failed,
}

/// Why a full copy was made (`FullBy`), from whether this is macOS, whether a clone was asked for, and what became of it.
/// Pure, so each case is tested on every system.
pub fn full_by(macos: bool, clone_asked: bool, tried: CloneTry) -> FullBy {
    if !macos || !clone_asked || tried == CloneTry::CantClone {
        FullBy::Rule
    } else {
        FullBy::Fallback
    }
}

/// Whether a clone's failure says the volume can't clone at all: ENOTSUP, or EXDEV (another volume).
pub fn cant_clone(error: &std::io::Error) -> bool {
    #[cfg(target_os = "macos")]
    {
        matches!(error.raw_os_error(), Some(libc::ENOTSUP | libc::EXDEV))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = error;
        true
    }
}

/// What the project held as a whole copy's backup started (read under its lock, `start_backup`): its file stem, its
/// `schema_version` and its tables' names. Only for a scheduled full copy by rule where the store may be used; whether
/// the copy is whole is decided after it ends, off the lock.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WholeBasis {
    pub stem: String,
    pub schema_version: String,
    pub tables: Vec<String>,
}

/// A copy to be written whole: the file name it will be given, and the project's schema version and tables to check it
/// against.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Whole {
    pub name: String,
    pub schema_version: String,
    pub tables: Vec<String>,
}

/// What `Partial::save_as` made: the backup's path, and what became of a whole copy.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Saved {
    /// An ordinary backup (no whole copy asked).
    Plain(PathBuf),
    /// The whole copy passed its check and is named with its mark.
    Marked(PathBuf),
    /// The whole copy's check found damage: the mark removed, named as it is (a complete backup's form, never the
    /// store's), an ordinary backup.
    WholeFailed(PathBuf, String),
    /// The check couldn't read the copy just now: the mark removed, then an ordinary backup (the store step, or as it
    /// is).
    WholeUnread(PathBuf, String),
}

impl Saved {
    #[cfg(test)]
    pub fn path(&self) -> &Path {
        match self {
            Saved::Plain(path)
            | Saved::Marked(path)
            | Saved::WholeFailed(path, _)
            | Saved::WholeUnread(path, _) => path,
        }
    }
}

/// Opens a backup copy at `path` (not yet under its name) and gives it its own file id, then closes it. Never creates
/// one, as `open_partial`: a clone gone meanwhile fails the open, so no empty file is ever named as a backup.
pub fn give_file_own_id(path: &Path) -> Result<(), String> {
    let flags = rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE
        | rusqlite::OpenFlags::SQLITE_OPEN_URI
        | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let conn = Connection::open_with_flags(path, flags).map_err(text)?;
    // A copy of the open project, which was refused at open had it held a trigger or a view (S1.2); untrusted all the
    // same, as every connection to a project-shaped file.
    conn.pragma_update(None, "trusted_schema", "OFF")
        .map_err(text)?;
    // Nothing reads the copy until it's named, so it needs no journal (as Copying::start's copy).
    conn.pragma_update_and_check(None, "journal_mode", "OFF", |row| row.get::<_, String>(0))
        .map_err(text)?;
    give_own_file_id(&conn)?;
    conn.close().map_err(|(_, error)| text(error))
}

/// What a backup is, as the listing, pruning and the delete guard read it (docs/SBD_FORMAT.md, "Backups: the one
/// complete copy", Reading forms). Read on a read-only connection, never under the project's lock.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Form {
    /// In the store's form (`backup_meta`): never marked, whatever it holds.
    Store,
    /// Reads as complete (no `backup_meta`, a `meta` with `schema_version`), not marked.
    Complete,
    /// Reads as complete and carries its own mark (`marked`).
    Marked,
    /// Answers that it isn't a project (0 bytes, not SQLite, no `meta` or no `schema_version`): an ordinary backup that
    /// doesn't read as complete.
    Other,
    /// Couldn't be read just now (the system refused to open or read it, or SQLite found it busy or locked): never
    /// deleted in the pass that couldn't read it, and read again at the next. Never cached.
    Unknown,
}

/// Tests only: what `READ_FORM` runs.
#[cfg(test)]
pub(crate) type FormHook = Box<dyn FnMut(&Path) -> Option<Form>>;

/// Tests only: what `MARK_READ` runs.
#[cfg(test)]
pub(crate) type MarkHook = Box<dyn FnMut(&Connection)>;

#[cfg(test)]
thread_local! {
    /// Tests only: runs as `read_form` begins, with the file's path; an answer stands for the file's form (a read the
    /// system refused is `Some(Form::Unknown)`), None reads it.
    pub(crate) static READ_FORM: std::cell::RefCell<Option<FormHook>> = const { std::cell::RefCell::new(None) };
    /// Tests only: runs on the read's own connection after the file reads as complete, just before its mark is read.
    pub(crate) static MARK_READ: std::cell::RefCell<Option<MarkHook>> = const { std::cell::RefCell::new(None) };
}

/// How long a form's read waits for a backup another connection holds before it is unknown for this pass.
const FORM_BUSY_WAIT: Duration = Duration::from_millis(200);

/// Reads one backup's form, `own_name` being its file name now, on a read-only connection closed before returning.
pub fn read_form(path: &Path, own_name: &str) -> Form {
    #[cfg(test)]
    if let Some(form) =
        READ_FORM.with(|hook| hook.borrow_mut().as_mut().and_then(|hook| hook(path)))
    {
        return form;
    }
    let flags =
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let Ok(conn) = Connection::open_with_flags(path, flags) else {
        return Form::Unknown;
    };
    // One read transaction for every statement: its first read takes the shared lock and holds it to the end, so no
    // writer slips in between the form's read and the mark's. Untrusted first (S1.2): a backup folder can hold a file
    // the app didn't make, and no schema object in it may call a function SQLite doesn't mark safe while it's read.
    if conn.pragma_update(None, "trusted_schema", "OFF").is_err()
        || conn.busy_timeout(FORM_BUSY_WAIT).is_err()
        || conn.execute_batch("BEGIN").is_err()
    {
        return Form::Unknown;
    }
    let read = form_in(&conn, own_name);
    // Read only: nothing to keep, and a failed end changes no answer.
    let _ = conn.execute_batch("ROLLBACK");
    let form = match read {
        Ok(form) => form,
        Err(error) => match error.sqlite_error_code() {
            // It opened, and says it isn't a database (or not one SQLite can read as one): not a project.
            Some(rusqlite::ErrorCode::NotADatabase | rusqlite::ErrorCode::DatabaseCorrupt) => {
                Form::Other
            }
            // Plain SQLITE_ERROR, its extended code the primary one: a `meta` table that isn't a project's (no `key`
            // column, say). A hot journal that can't be rolled back read-only says SQLITE_READONLY_ROLLBACK or
            // SQLITE_CANTOPEN instead, and stays unknown below.
            _ if matches!(&error,
                rusqlite::Error::SqliteFailure(failure, _) | rusqlite::Error::SqlInputError { error: failure, .. }
                    if failure.extended_code == rusqlite::ffi::SQLITE_ERROR) =>
            {
                Form::Other
            }
            // Busy, locked, refused, an I/O error: it couldn't be read just now.
            _ => Form::Unknown,
        },
    };
    drop(conn);
    form
}

/// The form, from the file's tables and then its mark. An error from either goes to `read_form`'s mapping.
fn form_in(conn: &Connection, own_name: &str) -> rusqlite::Result<Form> {
    if let Some(form) = reads_as_complete(conn)? {
        return Ok(form);
    }
    #[cfg(test)]
    MARK_READ.with(|hook| {
        if let Some(hook) = hook.borrow_mut().as_mut() {
            hook(conn);
        }
    });
    Ok(if marked(conn, own_name)? {
        Form::Marked
    } else {
        Form::Complete
    })
}

/// None when the file reads as complete; else its form (`Store` or `Other`).
fn reads_as_complete(conn: &Connection) -> rusqlite::Result<Option<Form>> {
    let mut statement = conn.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('meta', 'backup_meta')",
    )?;
    let tables = statement
        .query_map([], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    if tables.iter().any(|name| name == "backup_meta") {
        return Ok(Some(Form::Store));
    }
    if !tables.iter().any(|name| name == "meta") {
        return Ok(Some(Form::Other));
    }
    let versioned: bool = conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM meta WHERE key = 'schema_version')",
        [],
        |row| row.get(0),
    )?;
    Ok((!versioned).then_some(Form::Other))
}

/// Whether a backup carries its own mark: it reads as complete, and its `MARK_KEY` row is text holding one JSON object
/// whose string `name` is `own_name` (both compared as `same_name` does), and whose string `file_id` and `app_version`
/// equal the file's own `meta` rows. A row that's missing, or a value that isn't that, is not marked (never unknown).
/// An error from SQLite while reading (busy, locked, I/O) is returned, never read as "not marked": the caller treats
/// it as a moment's trouble, so the complete copy never loses its protection to a lock.
pub fn marked(conn: &Connection, own_name: &str) -> rusqlite::Result<bool> {
    use rusqlite::OptionalExtension;
    if reads_as_complete(conn)?.is_some() {
        return Ok(false);
    }
    let text = |key: &str| -> rusqlite::Result<Option<String>> {
        // Text that isn't UTF-8 is a value that isn't the design's, not an error.
        let value = conn
            .query_row("SELECT value FROM meta WHERE key = ?1", [key], |row| {
                Ok(match row.get_ref(0)? {
                    rusqlite::types::ValueRef::Text(bytes) => {
                        std::str::from_utf8(bytes).ok().map(str::to_owned)
                    }
                    _ => None,
                })
            })
            .optional()?;
        Ok(value.flatten())
    };
    let (Some(mark), Some(file_id), Some(app_version)) =
        (text(MARK_KEY)?, text("file_id")?, text("app_version")?)
    else {
        return Ok(false);
    };
    let Ok(serde_json::Value::Object(mark)) = serde_json::from_str::<serde_json::Value>(&mark)
    else {
        return Ok(false);
    };
    let field = |key: &str| mark.get(key).and_then(serde_json::Value::as_str);
    Ok(
        match (field("name"), field("file_id"), field("app_version")) {
            (Some(name), Some(id), Some(version)) => {
                same_name(name, own_name) && id == file_id && version == app_version
            }
            _ => false,
        },
    )
}

/// Whether two file names are one name, though one may hand an accented letter back as two code points (a decomposed
/// spelling, as some drives and copy tools do). The design compares both in NFC; the app has no Unicode normalisation
/// library (adding one is a dependency), so both are decomposed here by `DECOMPOSED`, the Latin letters with one accent
/// (U+00C0 to U+017F, Spanish's included). Equal after that means the same name; a name using other composed letters
/// compares exactly, so one handed back decomposed reads as another name: not marked, which protects nothing it
/// shouldn't (the next backup that day is then made whole).
pub fn same_name(a: &str, b: &str) -> bool {
    a == b || decomposed(a).eq(decomposed(b))
}

fn decomposed(name: &str) -> impl Iterator<Item = char> + '_ {
    name.chars().flat_map(|c| {
        let parts = DECOMPOSED
            .binary_search_by_key(&c, |(composed, _)| *composed)
            .map_or_else(|_| None, |at| Some(DECOMPOSED[at].1));
        let (one, rest) = match parts {
            Some(parts) => (None, parts.chars()),
            None => (Some(c), "".chars()),
        };
        one.into_iter().chain(rest)
    })
}

/// Each composed Latin letter of U+00C0 to U+017F and its canonical decomposition (Unicode's, as JavaScript's
/// `normalize('NFD')` gives it), in code point order for the binary search.
#[rustfmt::skip]
const DECOMPOSED: &[(char, &str)] = &[
    ('\u{00C0}', "A\u{0300}"), ('\u{00C1}', "A\u{0301}"), ('\u{00C2}', "A\u{0302}"), ('\u{00C3}', "A\u{0303}"),
    ('\u{00C4}', "A\u{0308}"), ('\u{00C5}', "A\u{030A}"), ('\u{00C7}', "C\u{0327}"), ('\u{00C8}', "E\u{0300}"),
    ('\u{00C9}', "E\u{0301}"), ('\u{00CA}', "E\u{0302}"), ('\u{00CB}', "E\u{0308}"), ('\u{00CC}', "I\u{0300}"),
    ('\u{00CD}', "I\u{0301}"), ('\u{00CE}', "I\u{0302}"), ('\u{00CF}', "I\u{0308}"), ('\u{00D1}', "N\u{0303}"),
    ('\u{00D2}', "O\u{0300}"), ('\u{00D3}', "O\u{0301}"), ('\u{00D4}', "O\u{0302}"), ('\u{00D5}', "O\u{0303}"),
    ('\u{00D6}', "O\u{0308}"), ('\u{00D9}', "U\u{0300}"), ('\u{00DA}', "U\u{0301}"), ('\u{00DB}', "U\u{0302}"),
    ('\u{00DC}', "U\u{0308}"), ('\u{00DD}', "Y\u{0301}"), ('\u{00E0}', "a\u{0300}"), ('\u{00E1}', "a\u{0301}"),
    ('\u{00E2}', "a\u{0302}"), ('\u{00E3}', "a\u{0303}"), ('\u{00E4}', "a\u{0308}"), ('\u{00E5}', "a\u{030A}"),
    ('\u{00E7}', "c\u{0327}"), ('\u{00E8}', "e\u{0300}"), ('\u{00E9}', "e\u{0301}"), ('\u{00EA}', "e\u{0302}"),
    ('\u{00EB}', "e\u{0308}"), ('\u{00EC}', "i\u{0300}"), ('\u{00ED}', "i\u{0301}"), ('\u{00EE}', "i\u{0302}"),
    ('\u{00EF}', "i\u{0308}"), ('\u{00F1}', "n\u{0303}"), ('\u{00F2}', "o\u{0300}"), ('\u{00F3}', "o\u{0301}"),
    ('\u{00F4}', "o\u{0302}"), ('\u{00F5}', "o\u{0303}"), ('\u{00F6}', "o\u{0308}"), ('\u{00F9}', "u\u{0300}"),
    ('\u{00FA}', "u\u{0301}"), ('\u{00FB}', "u\u{0302}"), ('\u{00FC}', "u\u{0308}"), ('\u{00FD}', "y\u{0301}"),
    ('\u{00FF}', "y\u{0308}"), ('\u{0100}', "A\u{0304}"), ('\u{0101}', "a\u{0304}"), ('\u{0102}', "A\u{0306}"),
    ('\u{0103}', "a\u{0306}"), ('\u{0104}', "A\u{0328}"), ('\u{0105}', "a\u{0328}"), ('\u{0106}', "C\u{0301}"),
    ('\u{0107}', "c\u{0301}"), ('\u{0108}', "C\u{0302}"), ('\u{0109}', "c\u{0302}"), ('\u{010A}', "C\u{0307}"),
    ('\u{010B}', "c\u{0307}"), ('\u{010C}', "C\u{030C}"), ('\u{010D}', "c\u{030C}"), ('\u{010E}', "D\u{030C}"),
    ('\u{010F}', "d\u{030C}"), ('\u{0112}', "E\u{0304}"), ('\u{0113}', "e\u{0304}"), ('\u{0114}', "E\u{0306}"),
    ('\u{0115}', "e\u{0306}"), ('\u{0116}', "E\u{0307}"), ('\u{0117}', "e\u{0307}"), ('\u{0118}', "E\u{0328}"),
    ('\u{0119}', "e\u{0328}"), ('\u{011A}', "E\u{030C}"), ('\u{011B}', "e\u{030C}"), ('\u{011C}', "G\u{0302}"),
    ('\u{011D}', "g\u{0302}"), ('\u{011E}', "G\u{0306}"), ('\u{011F}', "g\u{0306}"), ('\u{0120}', "G\u{0307}"),
    ('\u{0121}', "g\u{0307}"), ('\u{0122}', "G\u{0327}"), ('\u{0123}', "g\u{0327}"), ('\u{0124}', "H\u{0302}"),
    ('\u{0125}', "h\u{0302}"), ('\u{0128}', "I\u{0303}"), ('\u{0129}', "i\u{0303}"), ('\u{012A}', "I\u{0304}"),
    ('\u{012B}', "i\u{0304}"), ('\u{012C}', "I\u{0306}"), ('\u{012D}', "i\u{0306}"), ('\u{012E}', "I\u{0328}"),
    ('\u{012F}', "i\u{0328}"), ('\u{0130}', "I\u{0307}"), ('\u{0134}', "J\u{0302}"), ('\u{0135}', "j\u{0302}"),
    ('\u{0136}', "K\u{0327}"), ('\u{0137}', "k\u{0327}"), ('\u{0139}', "L\u{0301}"), ('\u{013A}', "l\u{0301}"),
    ('\u{013B}', "L\u{0327}"), ('\u{013C}', "l\u{0327}"), ('\u{013D}', "L\u{030C}"), ('\u{013E}', "l\u{030C}"),
    ('\u{0143}', "N\u{0301}"), ('\u{0144}', "n\u{0301}"), ('\u{0145}', "N\u{0327}"), ('\u{0146}', "n\u{0327}"),
    ('\u{0147}', "N\u{030C}"), ('\u{0148}', "n\u{030C}"), ('\u{014C}', "O\u{0304}"), ('\u{014D}', "o\u{0304}"),
    ('\u{014E}', "O\u{0306}"), ('\u{014F}', "o\u{0306}"), ('\u{0150}', "O\u{030B}"), ('\u{0151}', "o\u{030B}"),
    ('\u{0154}', "R\u{0301}"), ('\u{0155}', "r\u{0301}"), ('\u{0156}', "R\u{0327}"), ('\u{0157}', "r\u{0327}"),
    ('\u{0158}', "R\u{030C}"), ('\u{0159}', "r\u{030C}"), ('\u{015A}', "S\u{0301}"), ('\u{015B}', "s\u{0301}"),
    ('\u{015C}', "S\u{0302}"), ('\u{015D}', "s\u{0302}"), ('\u{015E}', "S\u{0327}"), ('\u{015F}', "s\u{0327}"),
    ('\u{0160}', "S\u{030C}"), ('\u{0161}', "s\u{030C}"), ('\u{0162}', "T\u{0327}"), ('\u{0163}', "t\u{0327}"),
    ('\u{0164}', "T\u{030C}"), ('\u{0165}', "t\u{030C}"), ('\u{0168}', "U\u{0303}"), ('\u{0169}', "u\u{0303}"),
    ('\u{016A}', "U\u{0304}"), ('\u{016B}', "u\u{0304}"), ('\u{016C}', "U\u{0306}"), ('\u{016D}', "u\u{0306}"),
    ('\u{016E}', "U\u{030A}"), ('\u{016F}', "u\u{030A}"), ('\u{0170}', "U\u{030B}"), ('\u{0171}', "u\u{030B}"),
    ('\u{0172}', "U\u{0328}"), ('\u{0173}', "u\u{0328}"), ('\u{0174}', "W\u{0302}"), ('\u{0175}', "w\u{0302}"),
    ('\u{0176}', "Y\u{0302}"), ('\u{0177}', "y\u{0302}"), ('\u{0178}', "Y\u{0308}"), ('\u{0179}', "Z\u{0301}"),
    ('\u{017A}', "z\u{0301}"), ('\u{017B}', "Z\u{0307}"), ('\u{017C}', "z\u{0307}"), ('\u{017D}', "Z\u{030C}"),
    ('\u{017E}', "z\u{030C}"),
];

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
            basis: None,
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

    /// Keeps what a whole copy is checked against: only a scheduled full copy by rule where the store may be used (the
    /// caller decides). Whether it is whole is decided once the copy ends (`Partial::basis`).
    pub fn may_be_whole(&mut self, basis: WholeBasis) {
        if let Some(partial) = self.partial.as_mut() {
            partial.basis = Some(basis);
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
    /// Set when this copy may be the day's whole copy (`Copying::may_be_whole`).
    basis: Option<WholeBasis>,
}

impl Partial {
    /// Writes the copy to disk and gives it the backup's name. Syncing hundreds of MB takes a while, so it's called
    /// after letting go of the project, and edits go on meanwhile. A store file the backup names that is gone once it is
    /// named can't be written again here: the backup fails (`save_with` asks the project). Tests only: the app saves
    /// through `save_as`.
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
    /// deletes the copy; store files already written stay for the next backup. Tests only: the app saves through
    /// `save_as`, which this is with no whole copy.
    #[cfg(test)]
    pub fn save_with(self, refill: &mut store::Refill<'_>) -> Result<PathBuf, String> {
        self.save_as(None, &mut || {}, refill)
            .map(|saved| saved.path().to_path_buf())
    }

    /// What a whole copy is checked against, when this copy may be one; the caller decides, off the project's lock.
    pub fn basis(&self) -> Option<&WholeBasis> {
        self.basis.as_ref()
    }

    /// The backups folder it will be named in.
    pub fn folder(&self) -> Option<&Path> {
        self.backup_path.parent()
    }

    /// The backup's file name.
    pub fn name(&self) -> Option<&str> {
        self.backup_path.file_name().and_then(|name| name.to_str())
    }

    /// `save_with`, as the day's whole copy when `whole` is given (docs/SBD_FORMAT.md, "Backups: the one complete copy",
    /// The order of work on its partial): no store step; its own `file_id` and the mark written in one transaction on
    /// the copy's own connection (no journal, so not atomic: safe only because a partial is never named unchecked), the
    /// connection closed, the partial synced and touched (the leftover cleanup deletes one untouched for 10 minutes, and
    /// a large copy's check takes a while), then the check on a new read-only connection, closed before the rename. Only
    /// a copy that passed is named with its mark. Either other way the mark is deleted on a new connection to the
    /// partial. One whose check found damage is then named as it is, in a complete backup's form, with no store step,
    /// so a store step that fails on the same damage can't lose it (Kevin, Dec 18); one that couldn't be read just now
    /// goes on as an ordinary backup (the store step, or as it is). So there are never fewer backups than without it. A
    /// failure to write, sync or delete the mark fails the backup, and the copy is deleted, as a cut-off copy is; a
    /// touch refused never does. `failed` runs as soon as the check finds damage, before anything after it, so the
    /// caller remembers a failed check even when the backup then fails.
    pub fn save_as(
        mut self,
        whole: Option<Whole>,
        failed: &mut dyn FnMut(),
        refill: &mut store::Refill<'_>,
    ) -> Result<Saved, String> {
        let Some(whole) = whole else {
            return self.save_ordinary(refill).map(Saved::Plain);
        };
        if let Some(dest) = self.dest.take() {
            dest.execute_batch("BEGIN").map_err(text)?;
            give_own_file_id(&dest)?;
            mark(&dest, &whole.name)?;
            dest.execute_batch("COMMIT").map_err(text)?;
            dest.close().map_err(|(_, error)| text(error))?;
        }
        // Opened for writing, as Windows needs to flush a file; touched on the same handle.
        fs::OpenOptions::new()
            .write(true)
            .open(&self.path)
            .and_then(|file| {
                file.sync_all()?;
                // Best effort: the mark's commit has just written the file, so its time is already recent; the touch
                // only keeps the leftover cleanup further away during a long check. A share that refuses to set a
                // file's time must not fail every backup of the project.
                let _ = touch(&file);
                Ok(())
            })
            .map_err(text)?;
        #[cfg(test)]
        BEFORE_CHECK.with(|hook| {
            if let Some(hook) = hook.borrow_mut().as_mut() {
                hook(&self.path);
            }
        });
        let (failed, why) = match check_whole(
            &self.path,
            &whole.name,
            &whole.schema_version,
            &whole.tables,
        ) {
            Checked::Passed => {
                #[cfg(test)]
                BEFORE_RENAME.with(|hook| {
                    if let Some(hook) = hook.borrow_mut().as_mut() {
                        hook(&self.path);
                    }
                });
                rename_new(&self.path, &self.backup_path)?;
                return Ok(Saved::Marked(self.backup_path.clone()));
            }
            Checked::Failed(why) => {
                failed();
                (true, why)
            }
            Checked::Unread(why) => (false, why),
        };
        // A copy with damage found is kept as it is (Kevin, Dec 18): no store step, so a store step that fails on the
        // same damage can't lose it. One that couldn't be read goes on as any ordinary backup.
        if failed {
            self.store = None;
        }
        let conn = open_partial(&self.path)?;
        remove_mark(&conn)?;
        self.dest = Some(conn);
        let path = self.save_ordinary(refill)?;
        Ok(if failed {
            Saved::WholeFailed(path, why)
        } else {
            Saved::WholeUnread(path, why)
        })
    }

    fn save_ordinary(mut self, refill: &mut store::Refill<'_>) -> Result<PathBuf, String> {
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
    /// Tests only: runs just before the rename, with the partial's path: in `save_ordinary` (`save_as` with no whole
    /// copy, or after a whole copy's check didn't pass) before the store lock's last check, and in `save_as` after a
    /// whole copy's check passed.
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

/// Said when `replace_with` refuses: the backup it would replace is gone, isn't a plain file, or changed since the
/// conversion started. Never shown: a conversion that ends this way leaves the backup as it was.
pub const NOT_CONVERTED: &str =
    "The backup changed while it was being converted, so it was left as it was.";

/// The one rename that replaces a backup (docs/SBD_FORMAT.md, "Backups: the one complete copy", the conversion): the
/// converted `partial` takes the name `named`, only while `named` is still the file the conversion started from. Just
/// before the rename `named` is looked at without following a link: missing, not a plain file (a link, a folder), or of
/// another `size` or `modified` time than were read as the conversion started, it is refused, and the partial is left
/// for its caller to delete. It never makes `named`: a target gone is refused, never recreated. Between the look and the
/// rename the target can still change (no system offers a rename that replaces only a file it names by identity); the
/// window is the length of one system call. Only `store::convert` calls it.
pub fn replace_with(
    partial: &Path,
    named: &Path,
    size: u64,
    modified: std::time::SystemTime,
) -> Result<(), String> {
    let meta = fs::symlink_metadata(named).map_err(|_| NOT_CONVERTED.to_string())?;
    if !meta.file_type().is_file() || meta.len() != size || meta.modified().ok() != Some(modified) {
        return Err(NOT_CONVERTED.into());
    }
    // A partial gone meanwhile fails here, and nothing is made at `named`: a rename moves a file, it never creates one.
    if !fs::symlink_metadata(partial).is_ok_and(|meta| meta.file_type().is_file()) {
        return Err(NOT_CONVERTED.into());
    }
    // Replaces on every system (Windows' MoveFileEx with replace, rename(2) elsewhere): atomic where the drive's renames
    // are (APFS, NTFS, ext4), not on exFAT or FAT, where a power cut here can lose the earlier copy (no longer the
    // complete one).
    fs::rename(partial, named).map_err(text)
}

/// Copies the whole of `source` into `dest` with SQLite's backup API, a few pages at a time (as `Copying` does): a
/// conversion's copy of an earlier backup (store.rs, `convert`). Nothing writes a backup, so a busy step only waits; one
/// busy for longer than `BUSY_LIMIT` fails. `dest` must already run with no journal.
pub(crate) fn copy_all(source: &Connection, dest: &Connection) -> Result<(), String> {
    // SAFETY: both connections are open and outlive the handle, which is finished below on every path; the names are
    // NUL-terminated.
    let handle = unsafe {
        ffi::sqlite3_backup_init(
            dest.handle(),
            c"main".as_ptr(),
            source.handle(),
            c"main".as_ptr(),
        )
    };
    let Some(handle) = NonNull::new(handle) else {
        // SAFETY: the connection is open; SQLite owns the message, which is copied at once.
        return Err(
            unsafe { CStr::from_ptr(ffi::sqlite3_errmsg(dest.handle())) }
                .to_string_lossy()
                .into_owned(),
        );
    };
    let mut busy_since: Option<Instant> = None;
    let stepped = loop {
        // SAFETY: the handle is live until it is finished below.
        match unsafe { ffi::sqlite3_backup_step(handle.as_ptr(), STEP_PAGES) } {
            ffi::SQLITE_DONE => break Ok(()),
            ffi::SQLITE_OK => busy_since = None,
            ffi::SQLITE_BUSY | ffi::SQLITE_LOCKED => {
                if busy_since.get_or_insert_with(Instant::now).elapsed() > BUSY_LIMIT {
                    break Err(error_text(ffi::SQLITE_BUSY));
                }
                std::thread::sleep(STEP_PAUSE);
            }
            code => break Err(error_text(code)),
        }
    };
    // SAFETY: finished exactly once, here; it reports any error a step met.
    let finished = match unsafe { ffi::sqlite3_backup_finish(handle.as_ptr()) } {
        ffi::SQLITE_OK => Ok(()),
        code => Err(error_text(code)),
    };
    stepped.and(finished)
}

/// How often a conversion's partial is touched while it is written: far inside the leftover cleanup's ten minutes
/// (`IN_USE`), so a long conversion never loses its partial to another backup's cleanup.
pub const KEEP_FRESH: Duration = Duration::from_secs(60);

/// Keeps a partial's modified time recent from a thread of its own, every `every`, until it is stopped (or dropped):
/// the leftover cleanup deletes a partial untouched for ten minutes, and a conversion's copy, store step and VACUUM of
/// a large backup can take longer than that with no write to the file in between. Best effort: a touch refused (a share
/// that won't set a file's time, the partial gone) is skipped. It opens the partial for writing only to set its time,
/// never creates one, and is stopped before the partial is renamed (Windows won't rename a file that's open).
pub struct KeepFresh {
    stop: Option<(std::sync::mpsc::Sender<()>, std::thread::JoinHandle<()>)>,
}

impl KeepFresh {
    pub fn start(path: &Path, every: Duration) -> Self {
        let (stop, stopped) = std::sync::mpsc::channel::<()>();
        let path = path.to_path_buf();
        // A thread the system won't start is no reason to stop a conversion: it goes on without touches.
        let thread = std::thread::Builder::new()
            .name("backup-keep-fresh".into())
            .spawn(move || {
                while let Err(std::sync::mpsc::RecvTimeoutError::Timeout) =
                    stopped.recv_timeout(every)
                {
                    if let Ok(file) = fs::OpenOptions::new().write(true).open(&path) {
                        let _ = touch(&file);
                    }
                }
            });
        Self {
            stop: thread.ok().map(|thread| (stop, thread)),
        }
    }

    /// Stops the thread and waits for it, so no touch holds the partial open after this returns.
    pub fn stop(&mut self) {
        if let Some((stop, thread)) = self.stop.take() {
            drop(stop);
            let _ = thread.join();
        }
    }
}

impl Drop for KeepFresh {
    fn drop(&mut self) {
        self.stop();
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

    fn form_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "sbd-form-{tag}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// A read-only connection that meets a hot journal it can't roll back or recover couldn't read the copy just now;
    /// it found no damage.
    #[test]
    fn a_read_only_journal_error_is_unread_not_damage() {
        for code in [
            ffi::SQLITE_READONLY,
            ffi::SQLITE_READONLY_ROLLBACK,
            ffi::SQLITE_READONLY_RECOVERY,
        ] {
            let error = rusqlite::Error::SqliteFailure(ffi::Error::new(code), None);
            assert!(matches!(read_error(error), Checked::Unread(_)), "{code}");
        }
        let corrupt = rusqlite::Error::SqliteFailure(ffi::Error::new(ffi::SQLITE_CORRUPT), None);
        assert!(matches!(read_error(corrupt), Checked::Failed(_)));
    }

    /// A clone gone before it is given its own file id fails the call, and no empty file is made in its place.
    #[test]
    fn giving_a_file_id_to_a_clone_gone_meanwhile_makes_no_file() {
        let dir = form_dir("gone-clone");
        let clone = dir.join("Harbor Lights 2026-12-18 09-00.sbd.partial");
        assert!(give_file_own_id(&clone).is_err());
        assert!(!clone.exists());
        let _ = fs::remove_dir_all(&dir);
    }

    /// A backup written by hand, its `meta` as a project's (file id `id-harbor`, app version 0.9.0), with `mark` as the
    /// mark's value when given: until brief 2's writer exists, tests put the row in themselves.
    fn write_backup(path: &Path, mark: Option<rusqlite::types::Value>) {
        let conn = Connection::open(path).unwrap();
        conn.execute_batch(
            "CREATE TABLE meta (id TEXT PRIMARY KEY, key TEXT NOT NULL UNIQUE, value TEXT, created_at TEXT, updated_at TEXT);
             INSERT INTO meta VALUES ('1', 'schema_version', '17', '', ''), ('2', 'file_id', 'id-harbor', '', ''),
               ('3', 'app_version', '0.9.0', '', '');",
        )
        .unwrap();
        if let Some(mark) = mark {
            conn.execute(
                "INSERT INTO meta VALUES ('4', ?1, ?2, '2026-12-18T14:05:31Z', '2026-12-18T14:05:31Z')",
                rusqlite::params![MARK_KEY, mark],
            )
            .unwrap();
        }
    }

    fn mark(name: &str, file_id: &str, app_version: &str) -> rusqlite::types::Value {
        rusqlite::types::Value::Text(
            serde_json::json!({ "name": name, "file_id": file_id, "app_version": app_version, "at": "2026-12-18T14:05:31Z" })
                .to_string(),
        )
    }

    #[test]
    fn reads_a_backups_form_and_its_own_mark() {
        let dir = form_dir("marked");
        let name = "Harbor Lights 2026-12-18 09-05.sbd";
        let path = dir.join(name);
        write_backup(&path, Some(mark(name, "id-harbor", "0.9.0")));
        assert_eq!(read_form(&path, name), Form::Marked);
        // The same file under another name (a copy or a rename) names another file: not marked, still complete.
        assert_eq!(
            read_form(&path, "Harbor Lights 2026-12-18 09-10.sbd"),
            Form::Complete
        );
        let plain = dir.join("Harbor Lights 2026-12-18 09-00.sbd");
        write_backup(&plain, None);
        assert_eq!(
            read_form(&plain, "Harbor Lights 2026-12-18 09-00.sbd"),
            Form::Complete
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_malformed_mark_is_not_marked_never_unknown() {
        use rusqlite::types::Value;
        let dir = form_dir("malformed");
        let name = "Harbor Lights 2026-12-18 09-05.sbd";
        let missing = Value::Text(
            r#"{"name": "Harbor Lights 2026-12-18 09-05.sbd", "file_id": "id-harbor"}"#.into(),
        );
        let number = Value::Text(
            r#"{"name": "Harbor Lights 2026-12-18 09-05.sbd", "file_id": "id-harbor", "app_version": 9}"#.into(),
        );
        let marks = [
            ("not JSON", Value::Text("Harbor Lights".into())),
            ("not an object", Value::Text(format!("[{:?}]", name))),
            ("a string", Value::Text(format!("{:?}", name))),
            ("a field missing", missing),
            ("a field a number", number),
            ("not text", Value::Integer(1)),
            ("bytes", Value::Blob(b"{}".to_vec())),
            ("null", Value::Null),
            ("another app version", mark(name, "id-harbor", "0.9.1")),
            ("another file id", mark(name, "id-robin-vale", "0.9.0")),
            (
                "another name",
                mark("Harbor Lights 2026-12-17 09-05.sbd", "id-harbor", "0.9.0"),
            ),
        ];
        for (index, (case, value)) in marks.into_iter().enumerate() {
            let path = dir.join(format!("{index}.sbd"));
            write_backup(&path, Some(value));
            assert_eq!(read_form(&path, name), Form::Complete, "{case}");
        }
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_app_version_rewritten_by_an_open_unmarks_it() {
        let dir = form_dir("reopened");
        let name = "Harbor Lights 2026-12-18 09-05.sbd";
        let path = dir.join(name);
        write_backup(&path, Some(mark(name, "id-harbor", "0.9.0")));
        assert_eq!(read_form(&path, name), Form::Marked);
        let conn = Connection::open(&path).unwrap();
        conn.execute(
            "UPDATE meta SET value = '0.9.1' WHERE key = 'app_version'",
            [],
        )
        .unwrap();
        drop(conn);
        assert_eq!(read_form(&path, name), Form::Complete);
        let conn = Connection::open(&path).unwrap();
        conn.execute(
            "UPDATE meta SET value = '0.9.0' WHERE key = 'app_version'",
            [],
        )
        .unwrap();
        conn.execute(
            "UPDATE meta SET value = 'id-robin-vale' WHERE key = 'file_id'",
            [],
        )
        .unwrap();
        drop(conn);
        assert_eq!(read_form(&path, name), Form::Complete);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_decomposed_file_name_matches_its_composed_mark() {
        let dir = form_dir("nfd");
        // "Canción" with ó as one code point in the mark, and as o and a combining acute in the name handed back.
        let composed = "Canci\u{00F3}n 2026-12-18 09-05.sbd";
        let decomposed = "Canci\u{006F}\u{0301}n 2026-12-18 09-05.sbd";
        let path = dir.join("nfd.sbd");
        write_backup(&path, Some(mark(composed, "id-harbor", "0.9.0")));
        assert_eq!(read_form(&path, decomposed), Form::Marked);
        assert_eq!(read_form(&path, composed), Form::Marked);
        // And the other way round; a different letter is another name.
        write_backup(
            &dir.join("nfd2.sbd"),
            Some(mark(decomposed, "id-harbor", "0.9.0")),
        );
        assert_eq!(read_form(&dir.join("nfd2.sbd"), composed), Form::Marked);
        assert_eq!(
            read_form(&path, "Canci\u{00F2}n 2026-12-18 09-05.sbd"),
            Form::Complete
        );
        assert!(same_name(
            "A\u{00D1}o \u{00FC}",
            "A\u{004E}\u{0303}o u\u{0308}"
        ));
        assert!(!same_name("A\u{00D1}o", "ANo"));
        // The table is in code point order, as the binary search needs, and each entry decomposes.
        assert!(DECOMPOSED.windows(2).all(|pair| pair[0].0 < pair[1].0));
        assert!(DECOMPOSED
            .iter()
            .all(|(_, parts)| parts.chars().count() == 2));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_store_form_backup_or_a_file_that_isnt_a_project_reads_as_ordinary() {
        let dir = form_dir("ordinary");
        let name = "Harbor Lights 2026-12-18 09-05.sbd";
        // The store's form, whatever its backup_meta holds: never marked.
        let store = dir.join("store.sbd");
        let conn = Connection::open(&store).unwrap();
        conn.execute_batch(
            "CREATE TABLE backup_meta (id TEXT PRIMARY KEY, key TEXT NOT NULL UNIQUE, value TEXT, created_at TEXT, updated_at TEXT);",
        )
        .unwrap();
        conn.execute(
            "INSERT INTO backup_meta VALUES ('4', ?1, ?2, '', '')",
            rusqlite::params![MARK_KEY, mark(name, "id-harbor", "0.9.0")],
        )
        .unwrap();
        drop(conn);
        assert_eq!(read_form(&store, name), Form::Store);
        let empty = dir.join("empty.sbd");
        fs::write(&empty, b"").unwrap();
        assert_eq!(read_form(&empty, name), Form::Other);
        let text = dir.join("text.sbd");
        fs::write(&text, vec![b'x'; 4096]).unwrap();
        assert_eq!(read_form(&text, name), Form::Other);
        let no_meta = dir.join("no-meta.sbd");
        Connection::open(&no_meta)
            .unwrap()
            .execute_batch("CREATE TABLE shots (id TEXT)")
            .unwrap();
        assert_eq!(read_form(&no_meta, name), Form::Other);
        let no_version = dir.join("no-version.sbd");
        write_backup(&no_version, Some(mark(name, "id-harbor", "0.9.0")));
        Connection::open(&no_version)
            .unwrap()
            .execute("DELETE FROM meta WHERE key = 'schema_version'", [])
            .unwrap();
        assert_eq!(read_form(&no_version, name), Form::Other);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_meta_table_that_isnt_a_projects_reads_as_not_a_project() {
        let dir = form_dir("foreign-meta");
        let name = "Harbor Lights 2026-12-18 09-05.sbd";
        let foreign = dir.join("foreign.sbd");
        Connection::open(&foreign)
            .unwrap()
            .execute_batch(
                "CREATE TABLE meta (label TEXT); INSERT INTO meta VALUES ('Robin Vale');",
            )
            .unwrap();
        assert_eq!(read_form(&foreign, name), Form::Other);
        // A backup left with a hot journal (a copy taken mid-write) can't be rolled back on a read-only connection: that
        // is a moment's trouble, unknown, never "not a project".
        let source = dir.join("source.sbd");
        write_backup(&source, Some(mark(name, "id-harbor", "0.9.0")));
        let writer = Connection::open(&source).unwrap();
        writer
            .execute_batch(
                "PRAGMA journal_mode = DELETE; PRAGMA cache_size = 1; CREATE TABLE filler (data BLOB);
                 BEGIN; INSERT INTO filler SELECT zeroblob(4000) FROM (WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 200) SELECT i FROM n);
                 UPDATE meta SET value = value;",
            )
            .unwrap();
        let journal = dir.join("source.sbd-journal");
        assert!(journal.exists(), "the write spilled to its journal");
        let hot = dir.join("hot.sbd");
        fs::copy(&source, &hot).unwrap();
        fs::copy(&journal, dir.join("hot.sbd-journal")).unwrap();
        writer.execute_batch("ROLLBACK").unwrap();
        drop(writer);
        assert_eq!(read_form(&hot, name), Form::Unknown);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_backup_that_cant_be_read_just_now_is_unknown() {
        let dir = form_dir("unknown");
        let name = "Harbor Lights 2026-12-18 09-05.sbd";
        // Gone, or never there: the system refuses the open.
        assert_eq!(read_form(&dir.join(name), name), Form::Unknown);
        assert!(!dir.join(name).exists(), "a read-only open makes no file");
        // Another connection holds it in a write: busy.
        let path = dir.join(name);
        write_backup(&path, Some(mark(name, "id-harbor", "0.9.0")));
        let holder = Connection::open(&path).unwrap();
        holder.execute_batch("BEGIN EXCLUSIVE").unwrap();
        assert_eq!(read_form(&path, name), Form::Unknown);
        holder.execute_batch("COMMIT").unwrap();
        drop(holder);
        assert_eq!(read_form(&path, name), Form::Marked);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_error_reading_the_mark_is_unknown_never_complete() {
        use std::{cell::RefCell, rc::Rc};
        let dir = form_dir("mark-error");
        let name = "Harbor Lights 2026-12-18 09-05.sbd";
        let path = dir.join(name);
        write_backup(&path, Some(mark(name, "id-harbor", "0.9.0")));
        let holder: Rc<RefCell<Option<Connection>>> = Rc::new(RefCell::new(None));
        let (held, at) = (Rc::clone(&holder), path.clone());
        MARK_READ.with(|hook| {
            *hook.borrow_mut() = Some(Box::new(move |conn: &Connection| {
                let other = Connection::open(&at).unwrap();
                other.busy_timeout(Duration::ZERO).unwrap();
                // The read's own transaction holds the file between the form's read and the mark's: no writer gets in.
                assert!(
                    other.execute_batch("BEGIN EXCLUSIVE").is_err(),
                    "a writer got in between the reads"
                );
                // Opened by hand, as the gap was before the transaction: the mark's query then meets a writer.
                conn.execute_batch("ROLLBACK").unwrap();
                other.execute_batch("BEGIN EXCLUSIVE").unwrap();
                *held.borrow_mut() = Some(other);
            }));
        });
        let form = read_form(&path, name);
        MARK_READ.with(|hook| *hook.borrow_mut() = None);
        assert!(holder.borrow().is_some(), "the hook ran");
        assert_eq!(form, Form::Unknown);
        if let Some(other) = holder.borrow_mut().take() {
            other.execute_batch("COMMIT").unwrap();
        }
        assert_eq!(read_form(&path, name), Form::Marked);
        let _ = fs::remove_dir_all(&dir);
    }

    const CONTRACT: &[u8] = b"%PDF-1.7 Harbor Lights location contract";
    const LUT: &str = "TITLE \"Harbor Lights day\"\nLUT_3D_SIZE 2\n";

    fn sha(bytes: &[u8]) -> String {
        let digest = ring::digest::digest(&ring::digest::SHA256, bytes);
        digest.as_ref().iter().map(|b| format!("{b:02x}")).collect()
    }

    /// A whole copy as the writer leaves it, before its check: a project's `meta` (schema 17, its own id, app version
    /// 0.9.0), one stored file, one LUT, a table with an index, and the mark for `name` written by `mark`.
    fn write_whole(path: &Path, name: &str) {
        let conn = Connection::open(path).unwrap();
        conn.execute_batch(
            "BEGIN;
             CREATE TABLE meta (id TEXT PRIMARY KEY, key TEXT NOT NULL UNIQUE, value TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL) STRICT;
             INSERT INTO meta VALUES ('1', 'schema_version', '17', '', ''), ('2', 'file_id', 'id-harbor', '', ''),
               ('3', 'app_version', '0.9.0', '', '');
             CREATE TABLE media_files (id TEXT PRIMARY KEY, sha256 TEXT NOT NULL UNIQUE, byte_size INTEGER NOT NULL, bytes BLOB NOT NULL) STRICT;
             CREATE TABLE luts (id TEXT PRIMARY KEY, sha256 TEXT NOT NULL UNIQUE, byte_size INTEGER NOT NULL, cube TEXT NOT NULL) STRICT;
             CREATE TABLE shots (id TEXT PRIMARY KEY, name TEXT NOT NULL);
             CREATE INDEX shots_name ON shots (name);",
        )
        .unwrap();
        conn.execute(
            "INSERT INTO media_files VALUES ('f1', ?1, ?2, ?3)",
            rusqlite::params![sha(CONTRACT), CONTRACT.len() as i64, CONTRACT],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO luts VALUES ('l1', ?1, ?2, ?3)",
            rusqlite::params![sha(LUT.as_bytes()), LUT.len() as i64, LUT],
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
        super::mark(&conn, name).unwrap();
        conn.execute_batch("COMMIT").unwrap();
    }

    fn tables() -> Vec<String> {
        ["meta", "media_files", "luts", "shots"]
            .map(str::to_owned)
            .to_vec()
    }

    fn check(path: &Path, name: &str) -> Checked {
        check_whole(path, name, "17", &tables())
    }

    fn failed(checked: &Checked) -> bool {
        matches!(checked, Checked::Failed(_))
    }

    /// A named way to damage a copy.
    type Damage<'a> = (&'a str, &'a dyn Fn(&Path));

    fn change(path: &Path, sql: &str) {
        Connection::open(path).unwrap().execute_batch(sql).unwrap();
    }

    /// Writes over the first byte of the index's root page (its page type), so the b-tree is damaged where quick_check
    /// looks and nothing that reads the tables alone does.
    fn damage_index(path: &Path) {
        use std::io::{Seek, SeekFrom, Write};
        let conn = Connection::open(path).unwrap();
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
        let mut file = fs::OpenOptions::new().write(true).open(path).unwrap();
        file.seek(SeekFrom::Start(((root - 1) * page) as u64))
            .unwrap();
        file.write_all(&[0]).unwrap();
    }

    #[test]
    fn the_mark_holds_its_four_fields_and_reads_as_this_files() {
        let dir = form_dir("mark-writer");
        let name = "Harbor Lights 2026-12-18 09-05.sbd";
        let path = dir.join(name);
        write_whole(&path, name);
        let conn = Connection::open(&path).unwrap();
        let (id, value, created, updated): (String, String, String, String) = conn
            .query_row(
                "SELECT id, value, created_at, updated_at FROM meta WHERE key = ?1",
                [MARK_KEY],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .unwrap();
        let mark: serde_json::Value = serde_json::from_str(&value).unwrap();
        assert_eq!(mark["name"], name);
        assert_eq!(mark["file_id"], "id-harbor");
        assert_eq!(mark["app_version"], "0.9.0");
        let at = mark["at"].as_str().unwrap();
        assert!(at.ends_with('Z') && at.len() == 20, "{at}");
        assert_eq!((created.as_str(), updated.as_str()), (at, at));
        assert_eq!(id.len(), 36);
        assert_eq!(mark.as_object().unwrap().len(), 4);
        drop(conn);
        assert_eq!(read_form(&path, name), Form::Marked);
        assert_eq!(check(&path, name), Checked::Passed);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_check_fails_a_copy_with_damage_of_every_kind() {
        let dir = form_dir("check-failed");
        let name = "Harbor Lights 2026-12-18 09-05.sbd";
        let cases: [Damage; 8] = [
            ("bytes cut short", &|path| {
                change(path, "UPDATE media_files SET bytes = substr(bytes, 1, 8)")
            }),
            ("a wrong hash", &|path| {
                change(path, "UPDATE media_files SET bytes = zeroblob(byte_size)")
            }),
            ("a damaged LUT", &|path| {
                change(path, "UPDATE luts SET cube = replace(cube, 'day', 'dusk')")
            }),
            ("quick_check damage", &damage_index),
            ("another schema version", &|path| {
                change(
                    path,
                    "UPDATE meta SET value = '16' WHERE key = 'schema_version'",
                )
            }),
            ("a missing table", &|path| change(path, "DROP TABLE luts")),
            ("a mark naming another file", &|path| {
                let conn = Connection::open(path).unwrap();
                conn.execute("DELETE FROM meta WHERE key = ?1", [MARK_KEY])
                    .unwrap();
                super::mark(&conn, "Harbor Lights 2026-12-18 09-10.sbd").unwrap();
            }),
            ("no meta", &|path| change(path, "DROP TABLE meta")),
        ];
        for (index, (case, damage)) in cases.into_iter().enumerate() {
            let path = dir.join(format!("{index}.sbd.partial"));
            write_whole(&path, name);
            assert_eq!(check(&path, name), Checked::Passed, "{case}: whole before");
            damage(&path);
            let checked = check(&path, name);
            assert!(failed(&checked), "{case}: {checked:?}");
        }
        // 0 bytes: no project at all.
        let empty = dir.join("empty.sbd.partial");
        fs::write(&empty, b"").unwrap();
        assert!(failed(&check(&empty, name)), "0 bytes");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_check_that_couldnt_read_is_unread_never_failed() {
        let dir = form_dir("check-unread");
        let name = "Harbor Lights 2026-12-18 09-05.sbd";
        // The open refused: no file there.
        assert!(matches!(
            check(&dir.join("gone.sbd.partial"), name),
            Checked::Unread(_)
        ));
        // Another connection holds it in a write: busy.
        let path = dir.join("held.sbd.partial");
        write_whole(&path, name);
        let holder = Connection::open(&path).unwrap();
        holder.execute_batch("BEGIN EXCLUSIVE").unwrap();
        assert!(matches!(check(&path, name), Checked::Unread(_)));
        holder.execute_batch("COMMIT").unwrap();
        drop(holder);
        assert_eq!(check(&path, name), Checked::Passed);
        // Closed before returning: the file can be renamed at once (Windows refuses an open one).
        fs::rename(&path, dir.join(name)).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_full_copy_is_whole_only_by_rule() {
        use CloneTry::{CantClone, Failed, Skipped};
        // Other systems never clone: every full copy may be whole.
        for tried in [Skipped, CantClone, Failed] {
            assert_eq!(full_by(false, true, tried), FullBy::Rule);
        }
        // On macOS: no clone asked, or a volume that can't clone at all (ENOTSUP, EXDEV).
        assert_eq!(full_by(true, false, Skipped), FullBy::Rule);
        assert_eq!(full_by(true, true, CantClone), FullBy::Rule);
        // A fallback a Mac that normally clones took this once: a journal beside the project or a recent partial
        // (skipped), or any other clone failure.
        assert_eq!(full_by(true, true, Skipped), FullBy::Fallback);
        assert_eq!(full_by(true, true, Failed), FullBy::Fallback);
        #[cfg(target_os = "macos")]
        {
            assert!(cant_clone(&std::io::Error::from_raw_os_error(
                libc::ENOTSUP
            )));
            assert!(cant_clone(&std::io::Error::from_raw_os_error(libc::EXDEV)));
            assert!(!cant_clone(&std::io::Error::from_raw_os_error(
                libc::EACCES
            )));
        }
    }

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

    /// The one rename that replaces a backup: only over the very file the conversion started from.
    #[test]
    fn replaces_a_backup_only_while_it_is_the_file_it_was() {
        let dir = form_dir("replace");
        let (partial, named) = (
            dir.join("Harbor Lights 2026-12-17 09-00.sbd.partial"),
            dir.join("Harbor Lights 2026-12-17 09-00.sbd"),
        );
        let seen = |path: &Path| {
            let meta = fs::metadata(path).unwrap();
            (meta.len(), meta.modified().unwrap())
        };
        // Gone: refused, never recreated, the partial left for its caller.
        fs::write(&partial, "converted").unwrap();
        fs::write(&named, "whole").unwrap();
        let (size, modified) = seen(&named);
        fs::remove_file(&named).unwrap();
        assert_eq!(
            replace_with(&partial, &named, size, modified),
            Err(NOT_CONVERTED.to_string())
        );
        assert!(!named.exists());
        assert!(partial.is_file());
        // Of another size.
        fs::write(&named, "whole").unwrap();
        let (size, modified) = seen(&named);
        fs::write(&named, "whole, and more").unwrap();
        fs::File::options()
            .write(true)
            .open(&named)
            .unwrap()
            .set_modified(modified)
            .unwrap();
        assert!(replace_with(&partial, &named, size, modified).is_err());
        assert_eq!(fs::read_to_string(&named).unwrap(), "whole, and more");
        assert!(partial.is_file());
        // Of another modified time, the same size.
        fs::write(&named, "whole").unwrap();
        let (size, modified) = seen(&named);
        fs::File::options()
            .write(true)
            .open(&named)
            .unwrap()
            .set_modified(modified - Duration::from_secs(3600))
            .unwrap();
        assert!(replace_with(&partial, &named, size, modified).is_err());
        assert_eq!(fs::read_to_string(&named).unwrap(), "whole");
        assert!(partial.is_file());
        // A link at the backup's name, though the file it points to is the one seen: never followed.
        #[cfg(unix)]
        {
            let target = dir.join("elsewhere.sbd");
            fs::rename(&named, &target).unwrap();
            let (size, modified) = seen(&target);
            std::os::unix::fs::symlink(&target, &named).unwrap();
            assert!(replace_with(&partial, &named, size, modified).is_err());
            assert!(fs::symlink_metadata(&named)
                .unwrap()
                .file_type()
                .is_symlink());
            assert_eq!(fs::read_to_string(&target).unwrap(), "whole");
            assert!(partial.is_file());
            fs::remove_file(&named).unwrap();
            fs::rename(&target, &named).unwrap();
        }
        // The very file: replaced, the partial's name gone.
        let (size, modified) = seen(&named);
        replace_with(&partial, &named, size, modified).unwrap();
        assert_eq!(fs::read_to_string(&named).unwrap(), "converted");
        assert!(!partial.exists());
        // A partial gone meanwhile: refused, and the backup left as it was.
        let (size, modified) = seen(&named);
        assert!(replace_with(&partial, &named, size, modified).is_err());
        assert_eq!(fs::read_to_string(&named).unwrap(), "converted");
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
