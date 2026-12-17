//! The mark a downloaded file carries (Kevin, Dec 13): Mark-of-the-Web on Windows (`:Zone.Identifier`, zone 3, the
//! internet) and the quarantine flag on a Mac (`com.apple.quarantine`). A file that came inside someone else's project
//! then opens as a download does: with the system's warning, and in a reader's protected view. This module is the only
//! place that writes it; Linux has no such mark, so there it doesn't apply.
//!
//! What is marked (docs/SBD_FORMAT.md, "Open and Save a copy"): every Save a copy (stored PDFs, issued sheets, files kept
//! byte for byte, redrawn pictures, a file beside the project, the kept script) and the beside files copied into a
//! department's copy's `<Copy name> Files/`. Not marked: what the app makes itself (exports), an .sbd, a change file.
//!
//! A mark goes on the file under its temporary name, before the rename that gives it its own: a rename within one folder
//! keeps both marks (an NTFS stream belongs to the file, a Mac's extended attribute to its inode, and on a drive that keeps
//! it in an AppleDouble `._name` file macOS renames that with it), so the file is never there under its own name without
//! it. A source's own mark (a beside file that was downloaded) isn't carried: the copy is written through `std::io`, which
//! copies only the bytes, and gets ours.

use std::collections::HashSet;
use std::fs;
use std::path::Path;

use serde::Serialize;

/// Whether a mark was asked for and took, as the page reads it (`not_marked` alone says anything to the person).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Mark {
    /// On the file, read back.
    Marked,
    /// The drive couldn't hold it (exFAT, some shares): the file is saved all the same, and the notice says so.
    NotMarked,
    /// This system has no such mark (Linux): nothing to say.
    DoesNotApply,
}

/// Whether this system has a mark to write.
pub(crate) const APPLIES: bool = cfg!(any(windows, target_os = "macos"));

/// What writes the mark on one file; the tests stand in for a drive that can't hold it.
pub(crate) type Writer = fn(&Path) -> std::io::Result<()>;

/// Marks `path` and says whether it took, by reading it back. Never fails: the file is there whole either way.
pub(crate) fn mark(path: &Path) -> Mark {
    #[cfg(test)]
    if let Some(writer) = SEAM.with(std::cell::Cell::get) {
        return mark_with(path, writer);
    }
    mark_with(path, write_mark)
}

/// `mark` with the writer given. Anything new beside the file whose name starts with the file's own is what a drive made
/// of the mark (a share that turns `name:Zone.Identifier` into a file of its own): taken away again, and the mark counts
/// as not taken. The folder is looked at before and after, so nothing that was there already is touched.
pub(crate) fn mark_with(path: &Path, write: Writer) -> Mark {
    if !APPLIES {
        return Mark::DoesNotApply;
    }
    let before = beside(path);
    let wrote = write(path).is_ok();
    let mut stray = false;
    if let (Some(folder), Some(before)) = (path.parent(), before) {
        for name in beside(path).unwrap_or_default().difference(&before) {
            stray = true;
            let _ = fs::remove_file(folder.join(name));
        }
    }
    if wrote && !stray && has_mark(path) {
        Mark::Marked
    } else {
        Mark::NotMarked
    }
}

/// The names in `path`'s folder that start with its own name, the file itself left out; None when it can't be read.
fn beside(path: &Path) -> Option<HashSet<std::ffi::OsString>> {
    let own = path.file_name()?.to_string_lossy().into_owned();
    let entries = fs::read_dir(path.parent()?).ok()?;
    Some(
        entries
            .flatten()
            .map(|entry| entry.file_name())
            .filter(|name| {
                let name = name.to_string_lossy();
                name != own.as_str() && name.starts_with(own.as_str())
            })
            .collect(),
    )
}

#[cfg(windows)]
fn stream_of(path: &Path) -> std::ffi::OsString {
    let mut stream = path.as_os_str().to_owned();
    stream.push(":Zone.Identifier");
    stream
}

/// Zone 3, the internet, as a browser writes it for a download.
#[cfg(windows)]
fn write_mark(path: &Path) -> std::io::Result<()> {
    fs::write(stream_of(path), "[ZoneTransfer]\r\nZoneId=3\r\n")
}

/// The quarantine flag as a download carries it: flags, the time in seconds since 1970 as 8 hex digits, the agent's name.
#[cfg(target_os = "macos")]
fn write_mark(path: &Path) -> std::io::Result<()> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;
    let seconds = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|since| since.as_secs())
        .unwrap_or_default();
    let value = format!("0081;{:08x};Storiiboard;", seconds as u32);
    let c_path = CString::new(path.as_os_str().as_bytes()).map_err(std::io::Error::other)?;
    // SAFETY: both strings are NUL-terminated and the value is passed with its length.
    let set = unsafe {
        libc::setxattr(
            c_path.as_ptr(),
            QUARANTINE.as_ptr(),
            value.as_ptr().cast(),
            value.len(),
            0,
            0,
        )
    };
    if set == 0 {
        Ok(())
    } else {
        Err(std::io::Error::last_os_error())
    }
}

#[cfg(target_os = "macos")]
const QUARANTINE: &std::ffi::CStr = c"com.apple.quarantine";

#[cfg(not(any(windows, target_os = "macos")))]
fn write_mark(_: &Path) -> std::io::Result<()> {
    Ok(())
}

/// Whether `path` carries our mark, read from the drive: always false where there is none to carry.
pub(crate) fn has_mark(path: &Path) -> bool {
    #[cfg(windows)]
    {
        fs::read_to_string(stream_of(path)).is_ok_and(|text| text.contains("ZoneId=3"))
    }
    #[cfg(target_os = "macos")]
    {
        use std::ffi::CString;
        use std::os::unix::ffi::OsStrExt;
        let Ok(c_path) = CString::new(path.as_os_str().as_bytes()) else {
            return false;
        };
        let mut value = [0u8; 256];
        // SAFETY: both strings are NUL-terminated and the buffer is as long as the length passed with it.
        let read = unsafe {
            libc::getxattr(
                c_path.as_ptr(),
                QUARANTINE.as_ptr(),
                value.as_mut_ptr().cast(),
                value.len(),
                0,
                0,
            )
        };
        read > 0 && value[..read as usize].starts_with(b"0081;")
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = path;
        false
    }
}

/// What a test expects of a file that was marked, on the system it runs on.
#[cfg(test)]
pub(crate) const TAKEN_HERE: Mark = if APPLIES {
    Mark::Marked
} else {
    Mark::DoesNotApply
};

/// What a test expects of a file whose mark the drive refused, on the system it runs on.
#[cfg(test)]
pub(crate) const REFUSED_HERE: Mark = if APPLIES {
    Mark::NotMarked
} else {
    Mark::DoesNotApply
};

#[cfg(test)]
thread_local! {
    static SEAM: std::cell::Cell<Option<Writer>> = const { std::cell::Cell::new(None) };
}

/// Runs `body` with `writer` in place of the system's, on this thread only: a drive that can't hold the mark.
#[cfg(test)]
pub(crate) fn with_writer<T>(writer: Writer, body: impl FnOnce() -> T) -> T {
    SEAM.with(|seam| seam.set(Some(writer)));
    let out = body();
    SEAM.with(|seam| seam.set(None));
    out
}

/// A drive with no streams or attributes: the write is refused.
#[cfg(test)]
pub(crate) fn refusing(_: &Path) -> std::io::Result<()> {
    Err(std::io::Error::other("this drive keeps no marks"))
}

/// A share that turns the mark into a file of its own beside the file, and says nothing.
#[cfg(test)]
pub(crate) fn stray_making(path: &Path) -> std::io::Result<()> {
    let mut stray = path.as_os_str().to_owned();
    stray.push("_Zone.Identifier");
    fs::write(stray, "[ZoneTransfer]\r\nZoneId=3\r\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(label: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "sbd-mark-{label}-{}-{}",
            std::process::id(),
            crate::lock::random_id()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn names_in(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn marks_a_file_and_reads_it_back() {
        let dir = temp("plain");
        let file = dir.join("Harbor Lights notes.docx");
        fs::write(&file, b"notes").unwrap();
        assert!(!has_mark(&file));
        assert_eq!(mark(&file), TAKEN_HERE);
        assert_eq!(has_mark(&file), APPLIES);
        // Marked again: still one file, still marked.
        assert_eq!(mark(&file), TAKEN_HERE);
        assert_eq!(names_in(&dir), ["Harbor Lights notes.docx"]);
        assert_eq!(fs::read(&file).unwrap(), b"notes");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_rename_in_the_same_folder_keeps_the_mark() {
        let dir = temp("rename");
        let part = dir.join(".Harbor Lights.pdf.1-1.part");
        fs::write(&part, b"%PDF-1.7").unwrap();
        assert_eq!(mark(&part), TAKEN_HERE);
        let named = dir.join("Harbor Lights.pdf");
        fs::rename(&part, &named).unwrap();
        assert_eq!(has_mark(&named), APPLIES);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_drive_that_cant_hold_it_keeps_the_file_and_says_not_marked() {
        let dir = temp("refused");
        let file = dir.join("Harbor Lights.pdf");
        fs::write(&file, b"%PDF-1.7").unwrap();
        assert_eq!(with_writer(refusing, || mark(&file)), REFUSED_HERE);
        assert_eq!(fs::read(&file).unwrap(), b"%PDF-1.7");
        assert_eq!(names_in(&dir), ["Harbor Lights.pdf"]);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_mark_that_became_a_file_of_its_own_is_taken_away_and_not_counted() {
        let dir = temp("stray");
        let file = dir.join("Harbor Lights.pdf");
        fs::write(&file, b"%PDF-1.7").unwrap();
        // Something of the person's own that starts with the same name was there first: left as it is.
        let theirs = dir.join("Harbor Lights.pdf notes.txt");
        fs::write(&theirs, b"theirs").unwrap();
        assert_eq!(with_writer(stray_making, || mark(&file)), REFUSED_HERE);
        assert_eq!(
            names_in(&dir),
            ["Harbor Lights.pdf", "Harbor Lights.pdf notes.txt"]
        );
        assert_eq!(fs::read(&theirs).unwrap(), b"theirs");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_seam_is_this_threads_alone_and_ends_with_its_body() {
        let dir = temp("seam");
        let file = dir.join("Harbor Lights.pdf");
        fs::write(&file, b"%PDF-1.7").unwrap();
        with_writer(refusing, || {
            let elsewhere = file.clone();
            let other = std::thread::spawn(move || mark(&elsewhere)).join().unwrap();
            assert_eq!(other, TAKEN_HERE);
        });
        assert_eq!(mark(&file), TAKEN_HERE);
        fs::remove_dir_all(&dir).unwrap();
    }
}
