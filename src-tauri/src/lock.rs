//! The lock file: a small hidden file next to an open .sbd that says which computer has it open (docs/SBD_FORMAT.md,
//! Files next to a project). Sync services don't carry SQLite's own locks between computers, but they do sync this
//! file, so a second computer can warn before opening a project that's already open elsewhere.
//!
//! It's advice, not enforcement: a person can still choose Open anyway. A crashed app leaves its lock behind, so a
//! lock that hasn't been refreshed for a few minutes counts as stale, and this computer's own leftovers never block it.

use std::collections::hash_map::RandomState;
use std::fs;
use std::hash::{BuildHasher, Hasher};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

/// A lock this old belongs to a computer that crashed or lost power; it no longer means the project is open. The app
/// rewrites its lock every minute while a project is open (src/core/storage/project.ts), so five leaves room for a
/// slow sync.
pub const STALE: Duration = Duration::from_secs(5 * 60);

/// This computer, as the lock file names it.
#[derive(Debug, Clone)]
pub struct Machine {
    /// Random and kept in the app's data folder, so two computers with the same name still tell themselves apart.
    pub id: String,
    /// The name people gave the computer, such as "Kevin's MacBook Pro", shown on the other computer's warning.
    pub name: String,
}

impl Machine {
    /// Reads this install's id from the app data folder, making one the first time.
    pub fn load(data_dir: &Path) -> Self {
        let file = data_dir.join("machine-id");
        let id = fs::read_to_string(&file)
            .ok()
            .map(|text| text.trim().to_string())
            .filter(|text| !text.is_empty())
            .unwrap_or_else(|| {
                let id = random_id();
                let _ = fs::create_dir_all(data_dir);
                let _ = fs::write(&file, &id);
                id
            });
        Self {
            id,
            name: computer_name(),
        }
    }
}

/// A hard-to-guess id without a random-number crate: std's hasher is seeded randomly per process.
pub fn random_id() -> String {
    let mut hasher = RandomState::new().build_hasher();
    hasher.write_u128(now_ms() as u128);
    hasher.write_u32(std::process::id());
    let first = hasher.finish();
    let mut hasher = RandomState::new().build_hasher();
    hasher.write_u64(first);
    format!("{first:016x}{:016x}", hasher.finish())
}

#[cfg(target_os = "macos")]
fn computer_name() -> String {
    // The name in System Settings → General → Sharing, with spaces and apostrophes, rather than the network name.
    std::process::Command::new("/usr/sbin/scutil")
        .args(["--get", "ComputerName"])
        .output()
        .ok()
        .filter(|out| out.status.success())
        .and_then(|out| String::from_utf8(out.stdout).ok())
        .map(|name| name.trim().to_string())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| "another computer".into())
}

#[cfg(not(target_os = "macos"))]
fn computer_name() -> String {
    std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .ok()
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| "another computer".into())
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// What the lock file holds.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct LockInfo {
    pub app: String,
    pub computer: String,
    pub machine: String,
    pub session: String,
    pub opened_at: u64,
    pub refreshed_at: u64,
}

/// Who has a project open elsewhere, for the warning. Sent to the page as `{ computer, openedAt }`.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Holder {
    pub computer: String,
    pub opened_at: u64,
}

/// `Bey County.sbd` → `.Bey County.sbd.lock` beside it. The leading dot hides it on a Mac; Windows gets the hidden
/// attribute when it's written.
pub fn lock_path(project: &Path) -> Option<PathBuf> {
    let name = project.file_name()?.to_str()?;
    Some(project.with_file_name(format!(".{name}.lock")))
}

/// A lock is a few hundred bytes of JSON; anything longer isn't one.
const MOST: u64 = 4 * 1024;

/// The lock's info, read only from a plain file and only its first 4 KB: a lock file someone made into a link (to
/// /dev/zero, to another project), a FIFO that would hang the open, a device or a folder reads as no readable holder,
/// as a damaged lock does, and never blocks the open.
fn read(path: &Path) -> Option<LockInfo> {
    let (file, _) = crate::changes::open_regular(path).ok()?;
    let mut bytes = Vec::new();
    file.take(MOST + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() as u64 > MOST {
        return None;
    }
    serde_json::from_slice(&bytes).ok()
}

/// Another computer that has this project open now: its lock is fresh and isn't this computer's.
pub fn holder(project: &Path, machine: &Machine, now: u64) -> Option<Holder> {
    let info = read(&lock_path(project)?)?;
    let age = now.saturating_sub(info.refreshed_at);
    if info.machine == machine.id || age > STALE.as_millis() as u64 {
        return None;
    }
    Some(Holder {
        computer: info.computer,
        opened_at: info.opened_at,
    })
}

#[cfg(windows)]
fn create_new(path: &Path) -> std::io::Result<fs::File> {
    use std::os::windows::fs::OpenOptionsExt;
    const FILE_ATTRIBUTE_HIDDEN: u32 = 0x2;
    // Hidden from the start, so the lock the rename puts in place is hidden as it always was.
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .attributes(FILE_ATTRIBUTE_HIDDEN)
        .open(path)
}

#[cfg(not(windows))]
fn create_new(path: &Path) -> std::io::Result<fs::File> {
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
}

/// Gives each temporary lock file of this process its own name, the heartbeat's and the open's alike.
static NEXT_TEMP: AtomicU64 = AtomicU64::new(1);

/// A leftover temporary lock file older than this is from a crash, not a write in progress.
const LEFTOVER: Duration = Duration::from_secs(60);

/// `.Harbor Lights.sbd.lock` → `.Harbor Lights.sbd.lock.<pid>-<n>.tmp` beside it.
fn temp_path(lock: &Path) -> Option<PathBuf> {
    let name = lock.file_name()?.to_str()?;
    let n = NEXT_TEMP.fetch_add(1, Ordering::Relaxed);
    Some(lock.with_file_name(format!("{name}.{}-{n}.tmp", std::process::id())))
}

/// Whether a name in the lock's folder is one of its temporary files: exactly `<lock name>.<digits>-<digits>.tmp`.
fn is_temp_name(lock_name: &str, name: &str) -> bool {
    let Some(middle) = name
        .strip_prefix(lock_name)
        .and_then(|rest| rest.strip_prefix('.'))
        .and_then(|rest| rest.strip_suffix(".tmp"))
    else {
        return false;
    };
    let digits = |part: &str| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit());
    middle
        .split_once('-')
        .is_some_and(|(pid, n)| digits(pid) && digits(n))
}

/// Removes temporary lock files a crash left between their write and their rename: only names of the exact pattern,
/// only plain files (a link is never followed nor removed), only older than a minute, so another app's write in
/// progress is left alone.
fn clean_leftovers(lock: &Path) {
    let (Some(folder), Some(lock_name)) =
        (lock.parent(), lock.file_name().and_then(|n| n.to_str()))
    else {
        return;
    };
    let folder = if folder.as_os_str().is_empty() {
        Path::new(".")
    } else {
        folder
    };
    let Ok(entries) = fs::read_dir(folder) else {
        return;
    };
    let now = SystemTime::now();
    for entry in entries.flatten() {
        let name = entry.file_name();
        if !name
            .to_str()
            .is_some_and(|name| is_temp_name(lock_name, name))
        {
            continue;
        }
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        let old = meta
            .modified()
            .ok()
            .and_then(|modified| now.duration_since(modified).ok())
            .is_some_and(|age| age > LEFTOVER);
        if meta.file_type().is_file() && old {
            let _ = fs::remove_file(&path);
        }
    }
}

/// This app's lock on one open project. Dropping it removes the file, if it's still ours.
#[derive(Debug)]
pub struct Lock {
    path: PathBuf,
    info: LockInfo,
}

impl Lock {
    /// Writes the lock, taking over any older one. A folder that can't be written to (a read-only volume) simply
    /// gets no lock: the project still opens.
    pub fn take(project: &Path, machine: &Machine, now: u64) -> Option<Self> {
        let lock = Self {
            path: lock_path(project)?,
            info: LockInfo {
                app: "Storiiboard".into(),
                computer: machine.name.clone(),
                machine: machine.id.clone(),
                session: random_id(),
                opened_at: now,
                refreshed_at: now,
            },
        };
        clean_leftovers(&lock.path);
        lock.write().ok()?;
        Some(lock)
    }

    pub fn refresh(&mut self, now: u64) -> Result<(), String> {
        self.info.refreshed_at = now;
        self.write().map_err(|error| error.to_string())
    }

    fn write(&self) -> std::io::Result<()> {
        write_info(&self.path, &self.info)
    }

    /// Keeps the lock fresh from another thread, every `every`, until the heartbeat is dropped: for work that holds
    /// this thread longer than STALE, such as Compact project on a large file (1.27's low). Otherwise another computer
    /// would read the lock as stale and could open the project while it's half rewritten.
    pub fn heartbeat(&self, every: Duration) -> Heartbeat {
        let (stop, stopped) = mpsc::channel::<()>();
        let path = self.path.clone();
        let mut info = self.info.clone();
        // Builder rather than thread::spawn, which panics when the system can't make a thread: this runs under the open
        // file's own lock, and a panic there would poison it. No thread just means no heartbeat, as before.
        let thread = thread::Builder::new()
            .name("storiiboard-lock-heartbeat".into())
            .spawn(move || {
                while let Err(mpsc::RecvTimeoutError::Timeout) = stopped.recv_timeout(every) {
                    info.refreshed_at = now_ms();
                    let _ = write_info(&path, &info);
                }
            })
            .ok();
        Heartbeat {
            stop: Some(stop),
            thread,
        }
    }
}

/// Writes the lock whole into a new temporary file beside it, then renames that over the lock's name. A plain
/// create-and-truncate followed a link someone left at the lock's name and overwrote its target (another project) at
/// every refresh, and a crash or a sync between the truncate and the write left a torn lock. create_new never opens
/// through a link, and the rename replaces a link at the lock's name, never what it points to. On any failure the
/// temporary file goes and the lock stays as it was.
fn write_info(path: &Path, info: &LockInfo) -> std::io::Result<()> {
    let json = serde_json::to_string(info).map_err(std::io::Error::other)?;
    let mut made = None;
    for _ in 0..99 {
        let temp = temp_path(path).ok_or_else(|| std::io::Error::other("no lock name"))?;
        match create_new(&temp) {
            Ok(file) => {
                made = Some((temp, file));
                break;
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(error),
        }
    }
    let (temp, mut file) =
        made.ok_or_else(|| std::io::Error::other("no free temporary lock name"))?;
    let written = file
        .write_all(json.as_bytes())
        .and_then(|()| file.sync_all());
    // Closed before the rename: Windows won't move a file that is still open.
    drop(file);
    #[cfg(test)]
    if written.is_ok() {
        tests::before_rename(&temp, path);
    }
    // std's rename replaces the name on every system (MoveFileExW with MOVEFILE_REPLACE_EXISTING on Windows), as
    // export.rs's `replace` does.
    written
        .and_then(|()| fs::rename(&temp, path))
        .inspect_err(|_| {
            let _ = fs::remove_file(&temp);
        })
}

/// A lock being kept fresh in the background; dropping it stops the refreshing and waits for the thread.
pub struct Heartbeat {
    stop: Option<mpsc::Sender<()>>,
    thread: Option<thread::JoinHandle<()>>,
}

impl Drop for Heartbeat {
    fn drop(&mut self) {
        // Dropping the sender wakes the thread at once (the channel disconnects), whatever the interval.
        drop(self.stop.take());
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

impl Drop for Lock {
    fn drop(&mut self) {
        // Another computer may have taken the lock over with Open anyway; its lock isn't ours to remove. `read` takes only
        // a plain file, so a link someone put at the lock's name is never what this removes.
        let plain = fs::symlink_metadata(&self.path).is_ok_and(|meta| meta.file_type().is_file());
        if plain && read(&self.path).is_some_and(|info| info.session == self.info.session) {
            let _ = fs::remove_file(&self.path);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    type Hook = Box<dyn FnMut(&Path, &Path)>;

    thread_local! {
        // Per thread, so one test's hook never runs in another test's write (nor in a heartbeat's).
        static BEFORE_RENAME: RefCell<Option<Hook>> = RefCell::new(None);
    }

    /// Called by `write_info` with the whole temporary file and the lock's path, just before the rename.
    pub(super) fn before_rename(temp: &Path, lock: &Path) {
        let hook = BEFORE_RENAME.with(|cell| cell.borrow_mut().take());
        if let Some(mut hook) = hook {
            hook(temp, lock);
            BEFORE_RENAME.with(|cell| *cell.borrow_mut() = Some(hook));
        }
    }

    /// Runs `work` on its own thread and gives up waiting after `limit`: for reads that must not hang.
    #[cfg(unix)]
    fn within<T: Send + 'static>(
        limit: Duration,
        work: impl FnOnce() -> T + Send + 'static,
    ) -> Option<T> {
        let (done, result) = mpsc::channel();
        thread::spawn(move || {
            let _ = done.send(work());
        });
        result.recv_timeout(limit).ok()
    }

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("sbd-lock-{tag}-{}", random_id()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn machine(id: &str, name: &str) -> Machine {
        Machine {
            id: id.into(),
            name: name.into(),
        }
    }

    #[test]
    fn a_heartbeat_keeps_the_lock_fresh_until_it_is_dropped() {
        let dir = temp_dir("heartbeat");
        let project = dir.join("Bey County.sbd");
        let lock = Lock::take(&project, &machine("mine", "Studio Mac"), 1_000).unwrap();
        let beat = lock.heartbeat(Duration::from_millis(20));
        std::thread::sleep(Duration::from_millis(200));
        drop(beat);
        let refreshed = read(&lock_path(&project).unwrap()).unwrap().refreshed_at;
        assert!(
            refreshed > 1_000,
            "the lock was refreshed while the heartbeat ran"
        );
        // Stopped: nothing writes after the drop.
        std::thread::sleep(Duration::from_millis(80));
        assert_eq!(
            read(&lock_path(&project).unwrap()).unwrap().refreshed_at,
            refreshed
        );
        // Seen from another computer, still held.
        assert!(holder(&project, &machine("other", "Laptop"), now_ms()).is_some());
        drop(lock);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn names_the_lock_after_the_project_and_hides_it() {
        assert_eq!(
            lock_path(Path::new("/Films/Bey County.sbd")).unwrap(),
            PathBuf::from("/Films/.Bey County.sbd.lock")
        );
    }

    #[test]
    fn warns_about_another_computer_only_while_its_lock_is_fresh() {
        let dir = temp_dir("holder");
        let project = dir.join("Bey County.sbd");
        let studio = machine("studio", "Studio iMac");
        let laptop = machine("laptop", "Kevin's MacBook Pro");
        let lock = Lock::take(&project, &studio, 1_000_000).unwrap();

        assert_eq!(
            holder(&project, &laptop, 1_000_000 + 60_000),
            Some(Holder {
                computer: "Studio iMac".into(),
                opened_at: 1_000_000
            })
        );
        // This computer's own lock, or one left from a crash long ago, never blocks.
        assert_eq!(holder(&project, &studio, 1_000_000), None);
        let stale = 1_000_000 + STALE.as_millis() as u64 + 1;
        assert_eq!(holder(&project, &laptop, stale), None);
        drop(lock);
        assert!(!lock_path(&project).unwrap().exists());
    }

    #[test]
    fn refreshing_keeps_the_lock_fresh() {
        let dir = temp_dir("refresh");
        let project = dir.join("Pilot.sbd");
        let mut lock = Lock::take(&project, &machine("studio", "Studio"), 0).unwrap();
        let later = STALE.as_millis() as u64 * 2;
        lock.refresh(later).unwrap();
        assert!(holder(&project, &machine("laptop", "Laptop"), later + 1000).is_some());
    }

    #[test]
    fn leaves_a_lock_another_computer_took_over() {
        let dir = temp_dir("takeover");
        let project = dir.join("Pilot.sbd");
        let ours = Lock::take(&project, &machine("studio", "Studio"), 0).unwrap();
        let theirs = Lock::take(&project, &machine("laptop", "Laptop"), 10).unwrap();
        drop(ours);
        assert!(lock_path(&project).unwrap().exists());
        drop(theirs);
        assert!(!lock_path(&project).unwrap().exists());
    }

    #[cfg(unix)]
    #[test]
    fn never_writes_through_a_link_at_the_lock_path() {
        let dir = temp_dir("link");
        let project = dir.join("Harbor Lights.sbd");
        let victim = dir.join("victim.txt");
        fs::write(&victim, "keep me").unwrap();
        let path = lock_path(&project).unwrap();
        std::os::unix::fs::symlink(&victim, &path).unwrap();
        let lock = Lock::take(&project, &machine("studio", "Studio"), 1_000).unwrap();
        assert_eq!(fs::read_to_string(&victim).unwrap(), "keep me");
        let meta = fs::symlink_metadata(&path).unwrap();
        assert!(
            meta.file_type().is_file(),
            "the link was replaced by a plain lock file"
        );
        drop(lock);
        assert_eq!(fs::read_to_string(&victim).unwrap(), "keep me");
        assert!(
            fs::symlink_metadata(&path).is_err(),
            "our plain lock file is gone after the drop"
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn a_link_to_an_endless_file_reads_as_no_holder() {
        let dir = temp_dir("zero");
        let project = dir.join("Harbor Lights.sbd");
        let link = lock_path(&project).unwrap();
        std::os::unix::fs::symlink("/dev/zero", &link).unwrap();
        // The test's own look through the link is bounded, so the test itself never reads forever: the link really
        // gives more than a lock's worth of bytes.
        let mut seen = Vec::new();
        fs::File::open(&link)
            .unwrap()
            .take(MOST + 1)
            .read_to_end(&mut seen)
            .unwrap();
        assert_eq!(seen.len() as u64, MOST + 1);
        let asked = project.clone();
        let answer = within(Duration::from_secs(5), move || {
            holder(&asked, &machine("laptop", "Laptop"), now_ms())
        });
        assert_eq!(answer, Some(None), "answered at once, with no holder");
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn a_fifo_at_the_lock_path_reads_as_no_holder_without_blocking() {
        let dir = temp_dir("fifo");
        let project = dir.join("Harbor Lights.sbd");
        let made = std::process::Command::new("mkfifo")
            .arg(lock_path(&project).unwrap())
            .status()
            .unwrap();
        assert!(made.success());
        let asked = project.clone();
        let answer = within(Duration::from_secs(5), move || {
            holder(&asked, &machine("laptop", "Laptop"), now_ms())
        });
        assert_eq!(answer, Some(None), "answered at once, with no holder");
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(windows)]
    #[test]
    fn takes_and_refreshes_over_an_existing_hidden_lock() {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_HIDDEN: u32 = 0x2;
        let hidden = |path: &Path| {
            fs::metadata(path).unwrap().file_attributes() & FILE_ATTRIBUTE_HIDDEN != 0
        };
        let dir = temp_dir("hidden");
        let project = dir.join("Harbor Lights.sbd");
        let path = lock_path(&project).unwrap();
        let first = Lock::take(&project, &machine("studio", "Studio"), 1_000)
            .expect("the first take writes the lock");
        assert!(hidden(&path), "the first lock is hidden");
        // The rename replaces the hidden lock already there.
        let mut second = Lock::take(&project, &machine("laptop", "Laptop"), 2_000)
            .expect("a second take replaces the hidden lock");
        assert_eq!(read(&path).unwrap().session, second.info.session);
        assert!(
            hidden(&path),
            "the lock the second take put in place is hidden"
        );
        second
            .refresh(3_000)
            .expect("a refresh replaces the hidden lock");
        let info = read(&path).unwrap();
        assert_eq!(info.session, second.info.session);
        assert_eq!(info.refreshed_at, 3_000);
        assert!(hidden(&path), "the refreshed lock is hidden");
        // No temporary file is left beside it.
        let names: Vec<String> = fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names, vec![".Harbor Lights.sbd.lock".to_string()]);
        drop(first);
        assert!(path.exists(), "the first lock's drop leaves the second's");
        drop(second);
        assert!(!path.exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_lock_too_long_to_be_one_reads_as_no_holder() {
        let dir = temp_dir("long");
        let project = dir.join("Harbor Lights.sbd");
        let info = LockInfo {
            app: "Storiiboard".into(),
            computer: "x".repeat(5 * 1024),
            machine: "laptop".into(),
            session: "s".into(),
            opened_at: 1_000,
            refreshed_at: 1_000,
        };
        fs::write(
            lock_path(&project).unwrap(),
            serde_json::to_string(&info).unwrap(),
        )
        .unwrap();
        assert_eq!(holder(&project, &machine("studio", "Studio"), 2_000), None);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_refresh_leaves_no_torn_lock() {
        let dir = temp_dir("torn");
        let project = dir.join("Harbor Lights.sbd");
        let mut lock = Lock::take(&project, &machine("studio", "Studio"), 1_000).unwrap();
        let seen = std::rc::Rc::new(RefCell::new(Vec::new()));
        let record = seen.clone();
        BEFORE_RENAME.with(|cell| {
            *cell.borrow_mut() = Some(Box::new(move |temp: &Path, lock: &Path| {
                // Mid-write: the old lock still whole at its name, the new one whole under its temporary name.
                let old = read(lock).map(|info| info.refreshed_at);
                let new = serde_json::from_str::<LockInfo>(&fs::read_to_string(temp).unwrap())
                    .ok()
                    .map(|info| info.refreshed_at);
                record.borrow_mut().push((old, new));
            }));
        });
        lock.refresh(2_000).unwrap();
        BEFORE_RENAME.with(|cell| *cell.borrow_mut() = None);
        assert_eq!(*seen.borrow(), vec![(Some(1_000), Some(2_000))]);
        assert_eq!(
            read(&lock_path(&project).unwrap()).unwrap().refreshed_at,
            2_000
        );
        // No temporary file is left beside it.
        let names: Vec<String> = fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names, vec![".Harbor Lights.sbd.lock".to_string()]);
        drop(lock);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn cleans_only_old_leftover_temporary_locks_at_the_next_take() {
        let dir = temp_dir("leftover");
        let project = dir.join("Harbor Lights.sbd");
        let old = dir.join(".Harbor Lights.sbd.lock.4242-7.tmp");
        let new = dir.join(".Harbor Lights.sbd.lock.4242-8.tmp");
        let other = dir.join(".Harbor Lights.sbd.lock.notes.tmp");
        for path in [&old, &new, &other] {
            fs::write(path, "{}").unwrap();
        }
        let long_ago = SystemTime::now() - Duration::from_secs(10 * 60);
        for path in [&old, &other] {
            fs::File::options()
                .write(true)
                .open(path)
                .unwrap()
                .set_modified(long_ago)
                .unwrap();
        }
        let lock = Lock::take(&project, &machine("studio", "Studio"), 1_000).unwrap();
        assert!(!old.exists(), "a leftover older than a minute is cleaned");
        assert!(new.exists(), "a newer one may be a write in progress");
        assert!(other.exists(), "only names of the exact pattern");
        drop(lock);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn keeps_one_id_per_install() {
        let dir = temp_dir("machine");
        let first = Machine::load(&dir);
        assert_eq!(Machine::load(&dir).id, first.id);
        assert_eq!(first.id.len(), 32);
        assert!(!first.name.is_empty());
    }
}
