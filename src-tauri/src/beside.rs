//! Files Assets keeps beside the project (D.7 part 3b; docs/SBD_FORMAT.md, Files, Beside): a file over 50 MB stays where
//! it is, and its record points at it as a video's does. It follows the video's rule and nothing more: reached only
//! through video.rs's `Access` (a file dropped or chosen this session, one remembered on this computer, or one inside
//! the project's own folder by a relative path its live record names), never opened or revealed, saved as a copy only to
//! a file the Save dialog chose, and copied whole beside a department's copy into a folder made new for it, beside the
//! copy's own staged file (sbd.rs, `create_staged`), so the page never names where.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Manager, Runtime};

use crate::sbd::{name_fits, rename_no_replace, stable_identity, OpenFiles, Renamed};
use crate::video::{Access, FileStatus, Linked};

/// The most folders tried for a copy's files: `<Copy name> Files`, then ` Files 2` to ` Files 99`.
const MAX_FOLDERS: u32 = 99;

/// The reasons a copy's beside file can fail before or as it is copied, each word for word an `error.*` entry in en.ts,
/// so the page says it in the language in use.
const NAME_UNUSABLE: &str = "That file's name can't be used for a file beside a copy.";
const NAME_TOO_LONG: &str = "Its name is too long for this drive.";
const KIND_REFUSED: &str = "Files of this kind are never copied beside a copy.";
const STOPPED: &str = "The copy was stopped.";
const NO_ROOM: &str = "There isn't room on this drive for the files ticked, so no copy was made.";
const NOT_STAGED: &str = "That isn't a copy Storiiboard is making.";
const TARGET_TAKEN: &str = "A file already exists at that path.";

/// Why a beside file couldn't be copied, word for word what the page looks for (en.ts, `error.besideCopyFailed`): the
/// file's own name (never its folders), then the reason. With `left`, the folder's name where files that couldn't be
/// removed stayed (`error.besideCopyFailedLeft`).
fn copy_failed(name: &str, reason: impl std::fmt::Display, left: Option<&str>) -> String {
    match left {
        None => format!("Copying {name} failed, so no copy was made: {reason}"),
        Some(folder) => format!(
            "Copying {name} failed, so no copy was made: {reason} Files that couldn't be removed were left in {folder}."
        ),
    }
}

/// What one copy's run made beside the copy, each with the identity it had as it was made: only what still has it is
/// ever removed (as sbd.rs's `remove_if_made`), and the folder only once it is empty.
#[derive(Debug, Default)]
pub(crate) struct Made {
    folder: PathBuf,
    files: Vec<(PathBuf, Option<(u64, u64)>)>,
}

impl Made {
    /// Removes what was made: each file while it is still the one made, then the folder when nothing else is in it.
    /// A file on a volume with no identity to trust is left, and the folder with it: a leftover costs less than
    /// someone's file deleted. Answers whether nothing is left.
    fn remove(&self) -> bool {
        for (path, made) in &self.files {
            if made.is_some() && stable_identity(path) == *made {
                let _ = fs::remove_file(path);
            }
        }
        // remove_dir refuses a folder with anything in it.
        let _ = fs::remove_dir(&self.folder);
        self.folder.symlink_metadata().is_err()
    }

    /// The folder's own name, as messages say it (never its full path).
    fn folder_name(&self) -> String {
        self.folder
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default()
    }
}

/// The runs made and not yet kept or removed, by a token used once (the page never names a path to delete), and the
/// page's epoch: a reload or a quit moves it on, which stops every copy in flight and removes every run not kept, since
/// the page that would keep or remove them is gone.
#[derive(Default)]
pub struct BesideMade {
    runs: Mutex<HashMap<String, Made>>,
    count: AtomicU64,
    epoch: AtomicU64,
}

impl BesideMade {
    /// The page loaded again, or the app is quitting (lib.rs): copies in flight stop at their next read, and what every
    /// run not kept made is removed, by identity, as `beside_copy_remove` removes it.
    pub fn drop_all(&self) {
        self.epoch.fetch_add(1, Ordering::SeqCst);
        let runs: Vec<Made> = self
            .runs
            .lock()
            .map(|mut runs| runs.drain().map(|(_, made)| made).collect())
            .unwrap_or_default();
        for made in runs {
            made.remove();
        }
    }
}

/// What a copy's run answers the page: its token, the folder's own name beside the copy and each file's name in it, in
/// the order the files were given (a path given twice is copied once, and named the same both times).
#[derive(Debug, Serialize, PartialEq)]
pub struct BesideCopied {
    token: String,
    folder: String,
    names: Vec<String>,
}

/// `<parent>/<stem> Files`, or ` Files 2` and on when that is taken: always a folder made new now, so nothing is ever
/// written into a folder the app didn't just make.
fn new_files_folder(parent: &Path, stem: &str) -> Result<PathBuf, String> {
    for number in 1..=MAX_FOLDERS {
        let name = if number == 1 {
            format!("{stem} Files")
        } else {
            format!("{stem} Files {number}")
        };
        if !crate::export::plain_part(&name) || !name_fits(std::ffi::OsStr::new(&name)) {
            return Err("That name is too long for this drive. Choose a shorter name.".into());
        }
        let folder = parent.join(&name);
        match fs::create_dir(&folder) {
            Ok(()) => return Ok(folder),
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(error.to_string()),
        }
    }
    Err("There are many folders of that name beside the copy already; choose another name.".into())
}

/// `name`, or `name (2).ext` and on, for two files of one name in the folder: compared without case, as Windows and a
/// Mac's volumes compare names.
fn free_name(name: &str, used: &mut HashSet<String>) -> String {
    let (stem, extension) = match name.rfind('.') {
        Some(dot) if dot > 0 => (&name[..dot], &name[dot..]),
        _ => (name, ""),
    };
    let mut number = 1;
    loop {
        let candidate = if number == 1 {
            name.to_owned()
        } else {
            format!("{stem} ({number}){extension}")
        };
        if used.insert(candidate.to_lowercase()) {
            return candidate;
        }
        number += 1;
    }
}

/// A partial name of this run's own: short (so a long file name never makes it too long for the drive), hidden by its
/// dot, never the file's own name, random enough not to meet another.
fn partial_name() -> String {
    static COUNT: AtomicU64 = AtomicU64::new(0);
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|since| since.as_nanos())
        .unwrap_or_default();
    let seed = (nanos as u64)
        ^ (u64::from(std::process::id()) << 32)
        ^ COUNT
            .fetch_add(1, Ordering::SeqCst)
            .wrapping_mul(0x9E37_79B9_7F4A_7C15);
    format!(".partial-{seed:016x}")
}

/// A reader that stops when `stop` says so (a reload or a quit), so a long copy ends at its next read.
struct Stoppable<'a, R> {
    inner: R,
    stop: &'a dyn Fn() -> bool,
}

impl<R: Read> Read for Stoppable<'_, R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if (self.stop)() {
            return Err(std::io::Error::other(STOPPED));
        }
        self.inner.read(buf)
    }
}

/// Fills `<folder>/.partial-<hex>` from `source`, syncs it, and only then gives it `name` without replacing anything.
/// The partial is noted in `made` before a byte is written, and taken off again once it has its name (noted under that),
/// so a failure at any point leaves `made` naming exactly what is on disk. A rename that leaves the partial's name
/// beside the file (`Renamed::StagedNameLeft`, a second name of the same file) keeps it noted too, so it goes with the
/// rest if the copy fails.
fn copy_whole(
    source: impl Read,
    folder: &Path,
    name: &str,
    made: &mut Made,
) -> std::io::Result<()> {
    let partial = folder.join(partial_name());
    let mut out = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&partial)?;
    made.files
        .push((partial.clone(), stable_identity(&partial)));
    let mut source = source;
    let written = std::io::copy(&mut source, &mut out)
        .and_then(|_| out.flush())
        .and_then(|()| out.sync_all());
    // Closed before the rename: Windows won't move a file that is still open.
    drop(out);
    written?;
    let target = folder.join(name);
    let renamed = rename_no_replace(&partial, &target).map_err(std::io::Error::other)?;
    let identity = made.files.last().and_then(|(_, identity)| *identity);
    if renamed == Renamed::Whole {
        made.files.pop();
    }
    made.files.push((target, identity));
    Ok(())
}

/// What a copy's run is checked against and may be stopped by.
pub(crate) struct Run<'a> {
    /// Whether Rust may read a beside file at all (video.rs's `Access`), asked before anything is made and again just
    /// before each file is opened.
    pub reach: &'a dyn Fn(&Path) -> Result<(), String>,
    /// A reload or a quit: the copy stops and removes what it made.
    pub stop: &'a dyn Fn() -> bool,
    /// The bytes free on the drive that holds a folder, or None when it can't be told.
    pub free: &'a dyn Fn(&Path) -> Option<u64>,
}

/// A failure once something is made: what was made goes, and the message says so when anything had to stay.
fn failed(made: &Made, name: &str, reason: impl std::fmt::Display) -> String {
    let left = (!made.remove()).then(|| made.folder_name());
    copy_failed(name, reason, left.as_deref())
}

/// Copies each file whole into a folder made new beside `target` (the department's copy's staged target, not yet
/// named): each to a partial name, synced and renamed, before the copy's own file is named. Before anything is made:
/// the target is still free, every file is a kind Save a copy can give back, reachable, named so a drive takes it, and
/// all of them fit in the drive's free space. A failure stops at that file, says its name, and removes what this run
/// made. A path given twice is copied once.
pub(crate) fn copy_beside(
    target: &Path,
    sources: &[PathBuf],
    run: &Run,
) -> Result<(Made, Vec<String>), String> {
    let is_sbd = target
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("sbd"));
    let (Some(parent), Some(stem)) = (target.parent(), target.file_stem().and_then(|s| s.to_str()))
    else {
        return Err("A Storiiboard project file ends in .sbd.".into());
    };
    if !is_sbd {
        return Err("A Storiiboard project file ends in .sbd.".into());
    }
    if target.symlink_metadata().is_ok() {
        return Err(TARGET_TAKEN.into());
    }
    // Every file is checked before anything is made, so a refusal leaves nothing behind.
    let mut distinct: Vec<(&PathBuf, String)> = Vec::new();
    let mut needed: u64 = 0;
    let mut used = HashSet::new();
    let mut seen: HashMap<&PathBuf, usize> = HashMap::new();
    let mut order = Vec::with_capacity(sources.len());
    for source in sources {
        if let Some(&at) = seen.get(source) {
            order.push(at);
            continue;
        }
        let shown = source
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        let name = source
            .file_name()
            .and_then(|n| n.to_str())
            .filter(|n| crate::export::plain_part(n))
            .ok_or_else(|| copy_failed(&shown, NAME_UNUSABLE, None))?;
        if !crate::export::is_copy_kind(source) {
            return Err(copy_failed(name, KIND_REFUSED, None));
        }
        (run.reach)(source).map_err(|why| copy_failed(name, why, None))?;
        let free = free_name(name, &mut used);
        if !name_fits(std::ffi::OsStr::new(&free)) {
            return Err(copy_failed(name, NAME_TOO_LONG, None));
        }
        needed = needed.saturating_add(fs::metadata(source).map(|m| m.len()).unwrap_or(0));
        seen.insert(source, distinct.len());
        order.push(distinct.len());
        distinct.push((source, free));
    }
    if (run.free)(parent).is_some_and(|free| needed > free) {
        return Err(NO_ROOM.into());
    }
    let mut made = Made {
        folder: new_files_folder(parent, stem)?,
        files: Vec::new(),
    };
    let folder = made.folder.clone();
    for (source, free) in &distinct {
        let shown = source
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        // Checked again just before it is opened, so a file swapped since the first check is never read.
        if let Err(why) = (run.reach)(source) {
            return Err(failed(&made, &shown, why));
        }
        let copied = crate::changes::open_regular(source).and_then(|(file, _)| {
            copy_whole(
                Stoppable {
                    inner: file,
                    stop: run.stop,
                },
                &folder,
                free,
                &mut made,
            )
        });
        if let Err(error) = copied {
            return Err(failed(&made, &shown, error));
        }
    }
    sync_folder(&made.folder);
    let names = order.iter().map(|&at| distinct[at].1.clone()).collect();
    Ok((made, names))
}

/// The folder's own entries on disk too, where the system lets a folder be synced (not Windows, which syncs a rename
/// with the file system's own journal).
fn sync_folder(folder: &Path) {
    #[cfg(unix)]
    if let Ok(dir) = fs::File::open(folder) {
        let _ = dir.sync_all();
    }
    #[cfg(not(unix))]
    let _ = folder;
}

/// Each beside file's status, in order: null for one the page may not ask about (its row reads "Not checked").
#[tauri::command]
pub async fn beside_status<R: Runtime>(
    app: AppHandle<R>,
    paths: Vec<String>,
    handle: Option<u32>,
) -> Result<Vec<Option<FileStatus>>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let access = Access::of(&app, handle);
        paths
            .iter()
            .map(|path| access.status_of(Path::new(path), Linked::Beside))
            .collect()
    })
    .await
    .map_err(|error| error.to_string())
}

/// Whether a file's first bytes are a picture Assets redraws and stores inside (JPEG, PNG or HEIC, as the page's
/// `isRedrawnPicture` reads them): never a file beside the project, so never remembered as one.
fn is_redrawn_picture(head: &[u8]) -> bool {
    head.starts_with(&[0xff, 0xd8, 0xff])
        || head.starts_with(&[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
        || crate::exif::is_heif(head)
}

/// Whether a file handed over this session may be remembered as a beside file: an absolute path of a kind Save a copy
/// can give back, a regular file over the limit inside, and no picture Assets redraws.
fn may_remember(offered: &crate::pictures::Offered, path: &Path) -> bool {
    if !offered.has(path) || !path.is_absolute() || !crate::export::is_copy_kind(path) {
        return false;
    }
    let Ok((file, meta)) = crate::changes::open_regular(path) else {
        return false;
    };
    let mut head = Vec::new();
    if file
        .take(crate::pictures::HEAD_BYTES)
        .read_to_end(&mut head)
        .is_err()
    {
        return false;
    }
    meta.len() > crate::pictures::MAX_FILE_BYTES && !is_redrawn_picture(&head)
}

/// Remembers a file the page has just added as a beside file (D.7 part 3b), in the list a video handed over is kept in
/// (video.rs, KnownVideos), so the project reaches it again after a restart. Only one handed over this session that is
/// one (`may_remember`); answers whether it was remembered.
#[tauri::command]
pub async fn beside_remember<R: Runtime>(app: AppHandle<R>, path: String) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = Path::new(&path);
        let remember = may_remember(&app.state::<crate::pictures::Offered>(), path);
        if remember {
            app.state::<crate::video::KnownVideos>().remember(path);
        }
        remember
    })
    .await
    .map_err(|error| error.to_string())
}

/// Save a copy of a beside file: from where it is reached to the file the Save dialog chose (`export_choose_file`),
/// once, filled beside it and renamed over it only when whole (export.rs, `replace`). Never over the file itself.
#[tauri::command]
pub async fn beside_save_copy<R: Runtime>(
    app: AppHandle<R>,
    path: String,
    handle: Option<u32>,
    dest: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let source = PathBuf::from(&path);
        Access::of(&app, handle).reachable(&source, Linked::Beside)?;
        let dest = PathBuf::from(&dest);
        if !crate::export::take_chosen_file(&app, &dest) || !crate::export::is_copy_kind(&dest) {
            return Err("Storiiboard writes exports only where you choose.".into());
        }
        save_copy(&source, &dest)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// The copy itself, refused onto the file it copies (by path, and by identity where the volume keeps one).
fn save_copy(source: &Path, dest: &Path) -> Result<(), String> {
    let same = source == dest
        || matches!((stable_identity(source), stable_identity(dest)), (Some(a), Some(b)) if a == b);
    if same {
        return Err("A copy can't be saved over the file it copies.".into());
    }
    let (mut file, _) = crate::changes::open_regular(source).map_err(|error| error.to_string())?;
    crate::export::replace(dest, |out| std::io::copy(&mut file, out).map(|_| ()))
}

/// Where a staged copy goes once whole: the one place its beside files are copied beside. Refused for a handle that
/// isn't a staged file, so the page never names a place to write.
fn staged_target_of(files: &OpenFiles, staged: u32) -> Result<PathBuf, String> {
    files.staged_target(staged).ok_or_else(|| NOT_STAGED.into())
}

/// Copies the ticked beside files into a folder made new beside a department's copy, whose staged file `staged` is
/// (sbd_create_staged): Rust takes the place from it. Each is reached as any beside file is with the open project's
/// `handle`. Answers the run's token, which the page hands back to keep it (`beside_copy_keep`) once the copy is named,
/// or to remove what it made (`beside_copy_remove`). A reload or a quit meanwhile stops it and removes what it made.
#[tauri::command]
pub async fn beside_copy_files<R: Runtime>(
    app: AppHandle<R>,
    staged: u32,
    paths: Vec<String>,
    handle: Option<u32>,
) -> Result<BesideCopied, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let target = staged_target_of(&app.state::<OpenFiles>(), staged)?;
        let access = Access::of(&app, handle);
        let state = app.state::<BesideMade>();
        let epoch = state.epoch.load(Ordering::SeqCst);
        let stopped = || state.epoch.load(Ordering::SeqCst) != epoch;
        let reach = |source: &Path| access.reachable(source, Linked::Beside);
        let sources: Vec<PathBuf> = paths.iter().map(PathBuf::from).collect();
        let run = Run {
            reach: &reach,
            stop: &stopped,
            free: &crate::os::free_bytes,
        };
        let (made, names) = copy_beside(&target, &sources, &run)?;
        let token = format!(
            "{:x}-{:x}",
            std::process::id(),
            state.count.fetch_add(1, Ordering::SeqCst)
        );
        let folder = made.folder_name();
        let mut runs = match state.runs.lock() {
            Ok(runs) => runs,
            Err(_) => {
                made.remove();
                return Err("Project storage is unavailable.".into());
            }
        };
        // Checked under the lock `drop_all` takes: a reload or a quit since the copy ended leaves no run behind.
        if stopped() {
            drop(runs);
            made.remove();
            return Err(STOPPED.into());
        }
        runs.insert(token.clone(), made);
        Ok(BesideCopied {
            token,
            folder,
            names,
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

/// What removing a run left: null when everything went, else the folder's name where files that couldn't be removed
/// stayed (a volume with no identity to check them by).
#[tauri::command]
pub async fn beside_copy_remove<R: Runtime>(
    app: AppHandle<R>,
    token: String,
) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let made = app
            .state::<BesideMade>()
            .runs
            .lock()
            .ok()
            .and_then(|mut runs| runs.remove(&token));
        made.and_then(|made| (!made.remove()).then(|| made.folder_name()))
    })
    .await
    .map_err(|error| error.to_string())
}

/// Keeps what a run made (the copy is named): its token is forgotten, so nothing can remove the files any more.
#[tauri::command]
pub fn beside_copy_keep<R: Runtime>(app: AppHandle<R>, token: String) {
    if let Ok(mut runs) = app.state::<BesideMade>().runs.lock() {
        runs.remove(&token);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A folder of this test's own, deleted when the test ends, however it ends.
    struct TempDir(PathBuf);

    impl TempDir {
        fn new(name: &str) -> Self {
            let nanos = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let dir = std::env::temp_dir()
                .join(format!("sbd-beside-{name}-{}-{nanos}", std::process::id()));
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn names_in(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    fn reach_any(_: &Path) -> Result<(), String> {
        Ok(())
    }
    fn never() -> bool {
        false
    }
    fn unknown_room(_: &Path) -> Option<u64> {
        None
    }
    /// Every file reachable, never stopped, the drive's room unknown.
    const ANY: Run<'static> = Run {
        reach: &reach_any,
        stop: &never,
        free: &unknown_room,
    };

    #[test]
    fn copies_each_file_whole_into_a_folder_made_new_and_names_clashes() {
        let temp = TempDir::new("whole");
        // Three cards, two names that differ only in case (one file on Windows and a Mac, so in folders of their own).
        let (a, b, c) = (
            temp.0.join("Card A"),
            temp.0.join("Card B"),
            temp.0.join("Card C"),
        );
        for card in [&a, &b, &c] {
            fs::create_dir_all(card).unwrap();
        }
        fs::write(a.join("Fittings.mov"), b"take one").unwrap();
        fs::write(b.join("Fittings.mov"), b"take two").unwrap();
        fs::write(c.join("fittings.MOV"), b"take three").unwrap();
        let out = temp.0.join("Out");
        fs::create_dir_all(&out).unwrap();
        let target = out.join("Harbor Lights Wardrobe copy.sbd");
        let sources = [
            a.join("Fittings.mov"),
            b.join("Fittings.mov"),
            c.join("fittings.MOV"),
        ];
        let (made, names) = copy_beside(&target, &sources, &ANY).unwrap();
        assert_eq!(
            names,
            ["Fittings.mov", "Fittings (2).mov", "fittings (3).MOV"]
        );
        let folder = out.join("Harbor Lights Wardrobe copy Files");
        assert_eq!(made.folder, folder);
        // Only the files under their names: no partial left, and nothing beside the folder but it.
        assert_eq!(
            names_in(&folder),
            ["Fittings (2).mov", "Fittings.mov", "fittings (3).MOV"]
        );
        assert_eq!(fs::read(folder.join("Fittings.mov")).unwrap(), b"take one");
        assert_eq!(
            fs::read(folder.join("Fittings (2).mov")).unwrap(),
            b"take two"
        );
        assert_eq!(
            fs::read(folder.join("fittings (3).MOV")).unwrap(),
            b"take three"
        );
        assert_eq!(names_in(&out), ["Harbor Lights Wardrobe copy Files"]);
        // The sources are untouched.
        assert_eq!(fs::read(a.join("Fittings.mov")).unwrap(), b"take one");
    }

    #[test]
    fn makes_files_2_when_the_folder_is_taken_and_never_writes_into_it() {
        let temp = TempDir::new("taken");
        let source = temp.0.join("Fittings.mov");
        fs::write(&source, b"take one").unwrap();
        let taken = temp.0.join("Harbor Lights Wardrobe copy Files");
        fs::create_dir_all(&taken).unwrap();
        fs::write(taken.join("Fittings.mov"), b"someone else's").unwrap();
        let target = temp.0.join("Harbor Lights Wardrobe copy.sbd");
        let (made, names) = copy_beside(&target, &[source], &ANY).unwrap();
        assert_eq!(
            made.folder,
            temp.0.join("Harbor Lights Wardrobe copy Files 2")
        );
        assert_eq!(names, ["Fittings.mov"]);
        assert_eq!(
            fs::read(taken.join("Fittings.mov")).unwrap(),
            b"someone else's"
        );
        assert_eq!(names_in(&taken), ["Fittings.mov"]);
    }

    #[test]
    fn a_failure_in_the_middle_removes_exactly_what_was_made_and_nothing_else() {
        let temp = TempDir::new("failure");
        let first = temp.0.join("Fittings.mov");
        fs::write(&first, b"take one").unwrap();
        let gone = temp.0.join("Rushes.mov");
        // A pre-existing folder of the same name, with a file in it: it survives, untouched.
        let taken = temp.0.join("Harbor Lights Wardrobe copy Files");
        fs::create_dir_all(&taken).unwrap();
        fs::write(taken.join("Keep me.txt"), b"keep").unwrap();
        let target = temp.0.join("Harbor Lights Wardrobe copy.sbd");
        // The second file can be reached, but isn't there when it is read.
        let error = copy_beside(&target, &[first.clone(), gone], &ANY).unwrap_err();
        assert!(
            error.starts_with("Copying Rushes.mov failed, so no copy was made: "),
            "{error}"
        );
        assert!(!temp.0.join("Harbor Lights Wardrobe copy Files 2").exists());
        assert_eq!(names_in(&taken), ["Keep me.txt"]);
        assert_eq!(fs::read(taken.join("Keep me.txt")).unwrap(), b"keep");
        assert_eq!(fs::read(&first).unwrap(), b"take one");
        assert_eq!(
            names_in(&temp.0),
            ["Fittings.mov", "Harbor Lights Wardrobe copy Files"]
        );
    }

    #[test]
    fn a_refused_file_stops_before_anything_is_made() {
        let temp = TempDir::new("refused");
        let source = temp.0.join("Fittings.mov");
        fs::write(&source, b"take one").unwrap();
        let target = temp.0.join("Harbor Lights Wardrobe copy.sbd");
        let refuse = |_: &Path| -> Result<(), String> {
            Err("Storiiboard reads only the files you drop on it or choose.".into())
        };
        let error = copy_beside(
            &target,
            &[source],
            &Run {
                reach: &refuse,
                ..ANY
            },
        )
        .unwrap_err();
        assert_eq!(
            error,
            "Copying Fittings.mov failed, so no copy was made: Storiiboard reads only the files you drop on it or choose."
        );
        assert_eq!(names_in(&temp.0), ["Fittings.mov"]);
        // Never beside anything but a project's name.
        assert!(copy_beside(&temp.0.join("Harbor Lights.txt"), &[], &ANY).is_err());
    }

    /// A reader that gives some bytes, then fails, as a drive pulled out mid-copy.
    struct Breaks(usize);

    impl Read for Breaks {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            if self.0 == 0 {
                return Err(std::io::Error::other("the drive went away"));
            }
            let n = self.0.min(buf.len());
            buf[..n].fill(7);
            self.0 -= n;
            Ok(n)
        }
    }

    #[test]
    fn a_partial_is_renamed_only_when_whole() {
        let temp = TempDir::new("partial");
        let mut made = Made {
            folder: temp.0.clone(),
            files: Vec::new(),
        };
        assert!(copy_whole(Breaks(1000), &temp.0, "Fittings.mov", &mut made).is_err());
        // Never under its name; the partial is noted as made, and removing what was made leaves the folder empty.
        assert!(!temp.0.join("Fittings.mov").exists());
        assert_eq!(made.files.len(), 1);
        assert!(names_in(&temp.0)[0].starts_with(".partial-"));
        for (path, _) in &made.files {
            fs::remove_file(path).unwrap();
        }
        // Whole: under its name, and no partial left.
        copy_whole(&b"take one"[..], &temp.0, "Fittings.mov", &mut made).unwrap();
        assert_eq!(names_in(&temp.0), ["Fittings.mov"]);
        assert_eq!(
            made.files.last().map(|(p, _)| p.clone()),
            Some(temp.0.join("Fittings.mov"))
        );
        // A name taken is never replaced.
        fs::write(temp.0.join("Taken.mov"), b"someone else's").unwrap();
        assert!(copy_whole(&b"new"[..], &temp.0, "Taken.mov", &mut made).is_err());
        assert_eq!(
            fs::read(temp.0.join("Taken.mov")).unwrap(),
            b"someone else's"
        );
    }

    #[test]
    fn removing_a_run_spares_a_file_put_in_its_place() {
        let temp = TempDir::new("identity");
        let source = temp.0.join("Fittings.mov");
        fs::write(&source, b"take one").unwrap();
        let target = temp.0.join("Harbor Lights Wardrobe copy.sbd");
        let (made, _) = copy_beside(&target, &[source], &ANY).unwrap();
        let copied = made.folder.join("Fittings.mov");
        // Another file put at the name after the run made it, and a file of someone else's in the folder.
        fs::remove_file(&copied).unwrap();
        fs::write(&copied, b"someone else's, written since").unwrap();
        fs::write(made.folder.join("Notes.txt"), b"theirs").unwrap();
        made.remove();
        if stable_identity(&copied).is_some() {
            assert_eq!(fs::read(&copied).unwrap(), b"someone else's, written since");
        }
        assert_eq!(fs::read(made.folder.join("Notes.txt")).unwrap(), b"theirs");
    }

    #[test]
    fn saves_a_copy_whole_and_never_over_the_file_itself() {
        let temp = TempDir::new("save");
        let source = temp.0.join("Fittings.mov");
        fs::write(&source, b"take one").unwrap();
        let dest = temp.0.join("Fittings copy.mov");
        save_copy(&source, &dest).unwrap();
        assert_eq!(fs::read(&dest).unwrap(), b"take one");
        assert_eq!(
            save_copy(&source, &source).unwrap_err(),
            "A copy can't be saved over the file it copies."
        );
        assert_eq!(fs::read(&source).unwrap(), b"take one");
    }

    #[test]
    fn copies_beside_only_a_staged_copy_and_never_a_made_up_target() {
        let temp = TempDir::new("staged");
        let files = OpenFiles::default();
        assert_eq!(staged_target_of(&files, 7).unwrap_err(), NOT_STAGED);
        let target = temp.0.join("Harbor Lights Wardrobe copy.sbd");
        let (handle, _) = files.create_staged(&target).unwrap();
        assert_eq!(staged_target_of(&files, handle).unwrap(), target);
        assert_eq!(
            staged_target_of(&files, handle + 1).unwrap_err(),
            NOT_STAGED
        );
        files.abandon_staged(handle).unwrap();
        // Once abandoned, it is no copy being made.
        assert_eq!(staged_target_of(&files, handle).unwrap_err(), NOT_STAGED);
        // A target already there is never copied beside.
        fs::write(&target, b"someone else's").unwrap();
        let source = temp.0.join("Fittings.mov");
        fs::write(&source, b"take one").unwrap();
        assert_eq!(
            copy_beside(&target, &[source], &ANY).unwrap_err(),
            TARGET_TAKEN
        );
        assert!(!temp.0.join("Harbor Lights Wardrobe copy Files").exists());
    }

    #[test]
    fn never_copies_a_program_or_a_project_even_one_handed_over() {
        let temp = TempDir::new("kinds");
        let target = temp.0.join("Harbor Lights Wardrobe copy.sbd");
        for name in ["Setup.exe", "Harbor Lights.sbd", "Harbor Lights.sbd.lock"] {
            let source = temp.0.join(name);
            fs::write(&source, b"not a beside file").unwrap();
            let error = copy_beside(&target, &[source], &ANY).unwrap_err();
            assert_eq!(error, copy_failed(name, KIND_REFUSED, None), "{name}");
        }
        assert!(!temp.0.join("Harbor Lights Wardrobe copy Files").exists());
    }

    #[test]
    fn refuses_before_anything_is_made_when_the_files_dont_fit_or_a_name_is_too_long() {
        let temp = TempDir::new("room");
        let source = temp.0.join("Fittings.mov");
        fs::write(&source, vec![1u8; 1000]).unwrap();
        let target = temp.0.join("Harbor Lights Wardrobe copy.sbd");
        let tight = |_: &Path| Some(999);
        let run = Run {
            free: &tight,
            ..ANY
        };
        assert_eq!(
            copy_beside(&target, std::slice::from_ref(&source), &run).unwrap_err(),
            NO_ROOM
        );
        // A path given twice is counted, and copied, once.
        let roomy = |_: &Path| Some(1000);
        let run = Run {
            free: &roomy,
            ..ANY
        };
        let (made, names) = copy_beside(&target, &[source.clone(), source.clone()], &run).unwrap();
        assert_eq!(names, ["Fittings.mov", "Fittings.mov"]);
        assert_eq!(names_in(&made.folder), ["Fittings.mov"]);
        assert!(made.remove());
        // A name no drive takes: said before anything is made, by the file's own name and never its folders.
        let long = format!("{}.mov", "a".repeat(300));
        let error = copy_beside(&target, &[temp.0.join(&long)], &ANY).unwrap_err();
        assert_eq!(error, copy_failed(&long, NAME_TOO_LONG, None));
        assert!(!error.contains(&temp.0.to_string_lossy().into_owned()));
        assert_eq!(names_in(&temp.0), ["Fittings.mov"]);
    }

    #[test]
    fn a_reload_or_a_quit_stops_a_copy_and_removes_every_run_not_kept() {
        let temp = TempDir::new("stop");
        let source = temp.0.join("Fittings.mov");
        fs::write(&source, b"take one").unwrap();
        let target = temp.0.join("Harbor Lights Wardrobe copy.sbd");
        // Stopped mid-copy: it ends at its next read, says so, and leaves nothing.
        let stopped = || true;
        let run = Run {
            stop: &stopped,
            ..ANY
        };
        let error = copy_beside(&target, std::slice::from_ref(&source), &run).unwrap_err();
        assert_eq!(error, copy_failed("Fittings.mov", STOPPED, None));
        assert_eq!(names_in(&temp.0), ["Fittings.mov"]);
        // A run made and not yet kept or removed goes with drop_all, and the epoch moves on.
        let state = BesideMade::default();
        let (made, _) = copy_beside(&target, &[source], &ANY).unwrap();
        let folder = made.folder.clone();
        state.runs.lock().unwrap().insert("t".into(), made);
        state.drop_all();
        assert!(!folder.exists());
        assert!(state.runs.lock().unwrap().is_empty());
        assert_eq!(state.epoch.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn says_where_files_that_couldnt_be_removed_were_left_by_the_folders_name() {
        assert_eq!(
            copy_failed("Fittings.mov", "The copy was stopped.", Some("Harbor Lights Wardrobe copy Files")),
            "Copying Fittings.mov failed, so no copy was made: The copy was stopped. Files that couldn't be removed were left in Harbor Lights Wardrobe copy Files."
        );
    }

    /// A file of `size` bytes (sparse, so it takes no room) starting with `head`.
    fn sized(path: &Path, head: &[u8], size: u64) {
        let mut file = fs::File::create(path).unwrap();
        file.write_all(head).unwrap();
        file.set_len(size).unwrap();
    }

    #[test]
    fn remembers_only_a_file_handed_over_over_the_limit_and_never_a_picture() {
        let temp = TempDir::new("remember");
        let over = crate::pictures::MAX_FILE_BYTES + 1;
        let mov = temp.0.join("Fittings.mov");
        sized(&mov, b"\0\0\0\x14ftypqt  ", over);
        let small = temp.0.join("Notes.mov");
        sized(&small, b"\0\0\0\x14ftypqt  ", 1000);
        // A 60 MB JPEG, named as one and as something else: a picture redrawn and stored inside, never beside.
        let jpeg = temp.0.join("Pier.jpg");
        sized(&jpeg, &[0xff, 0xd8, 0xff, 0xe0], 60_000_000);
        let disguised = temp.0.join("Pier.tif");
        sized(&disguised, &[0xff, 0xd8, 0xff, 0xe0], 60_000_000);
        let not_offered = temp.0.join("Rushes.mov");
        sized(&not_offered, b"\0\0\0\x14ftypqt  ", over);
        let offered = crate::pictures::Offered::default();
        offered.offer(&[mov.clone(), small.clone(), jpeg.clone(), disguised.clone()]);
        assert!(may_remember(&offered, &mov));
        assert!(!may_remember(&offered, &small));
        assert!(!may_remember(&offered, &jpeg));
        assert!(!may_remember(&offered, &disguised));
        assert!(!may_remember(&offered, &not_offered));
        assert!(is_redrawn_picture(&[
            0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a
        ]));
    }
}
