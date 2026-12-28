//! Exports (1.24): the Save dialog for one file and the folder dialog for a set of files open from here, so the page
//! never names a place on disk to write. A write goes only to a file the person chose, once, or into a new folder made
//! inside the folder they chose, so an export never overwrites anything already there.
use std::collections::{HashMap, HashSet};
use std::ffi::OsStr;
use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_dialog::DialogExt;

use crate::mark::Mark;

/// What an export may write: the file extensions of its formats.
const EXTENSIONS: &[&str] = &["csv", "png", "pdf", "mp4", "json", "ase"];

/// What else the Save dialog may write, one file the person names: a copy of the kept script (7.7), its text as a
/// Fountain file, a Final Draft file or plain text. Never into a folder of files (plain_name keeps to EXTENSIONS).
const COPY_EXTENSIONS: &[&str] = &["txt", "fountain", "spmd", "fdx"];

/// A department's copy's change file (D.4c, Send my changes…): one file the person names, through the Save dialog only,
/// never into a folder of files. The page signs it; Rust writes the bytes it is given, as for every export.
const SEND_EXTENSIONS: &[&str] = &["sbdchanges"];

/// What else the Save dialog may write, one file the person names: a copy of a file kept in Assets (D.7, kind `file`),
/// under its own name. An allow-list of the kinds people keep beside a shoot (documents, pictures and camera raws, sound,
/// video, edit lists, LUTs, contacts and calendars), never `.sbd` or `.lock`. rtf, eps and xml can carry things that run
/// when opened (an embedded object, PostScript, a document an Office program opens); they are on (Kevin, Dec 13 and 18)
/// because every copy Save a copy writes is marked as a download (mark.rs), which is the protection for rtf and eps:
/// their bytes are never checked. An `.xml` is written only when its bytes aren't a web page, an SVG, MathML or an Office
/// XML document (xml_kind.rs), since a browser runs their script and Office opens its own, whatever the name. Left off
/// on purpose: zip and the kinds that carry macros (doc, xls, ppt, docm, xlsm, pptm) until after the alpha test; kinds
/// that run script (a program, a web page, `.svg`) for good. Assets refuses to add a file it couldn't give back. The
/// page holds the same list (src/features/assets/fileCopyName.ts, whose test reads this one) and offers no copy of a
/// file whose name ends otherwise.
const FILE_COPY_EXTENSIONS: &[&str] = &[
    "docx", "xlsx", "pptx", "odt", "ods", "odp", "odg", "md", "pages", "numbers", "key", "jpg",
    "jpeg", "gif", "webp", "tif", "tiff", "heic", "heif", "bmp", "dng", "cr2", "cr3", "nef", "arw",
    "raf", "orf", "psd", "ai", "mov", "m4v", "mxf", "avi", "mkv", "webm", "wav", "mp3", "m4a",
    "aif", "aiff", "flac", "cube", "3dl", "srt", "edl", "fcpxml", "ale", "otio", "ics", "vcf",
    "ase", "spmd", "rtf", "eps", "xml",
];

/// The places chosen this session: whole files from the Save dialog, and folders made for a set of files.
#[derive(Default)]
pub struct Chosen {
    files: Mutex<HashSet<PathBuf>>,
    folders: Mutex<HashSet<PathBuf>>,
    /// Folders picked in the folder dialog, by the one-time token of the run that picked them: the new folder for a set
    /// of files is made inside one only when the first file is written (5.6a), so an export that stops before it
    /// writes anything leaves nothing behind. A token, not the folder, names a run: two exports into the same folder
    /// each get a folder of their own.
    parents: Mutex<HashMap<String, PathBuf>>,
    /// The folder each run made, once it has, by token.
    made: Mutex<HashMap<String, PathBuf>>,
    runs: AtomicU64,
    choosing: AtomicBool,
    /// New projects' files the Save dialog picked (`project_choose_file`): a department's copy made at one may have its
    /// beside files copied beside it (sbd.rs's staged file, beside.rs). Never written through `export_write`.
    projects: Mutex<HashSet<PathBuf>>,
}

fn remember(set: &Mutex<HashSet<PathBuf>>, path: &Path) {
    if let Ok(mut paths) = set.lock() {
        paths.insert(path.to_path_buf());
    }
}

fn has(set: &Mutex<HashSet<PathBuf>>, path: &Path) -> bool {
    set.lock().is_ok_and(|paths| paths.contains(path))
}

/// Takes `path` out of the set, saying whether it was there. A file from the Save dialog is written once: kept for
/// the session, the page could write over it again long after the person had moved on to other work in it.
fn take(set: &Mutex<HashSet<PathBuf>>, path: &Path) -> bool {
    set.lock().is_ok_and(|mut paths| paths.remove(path))
}

/// Takes the file the Save dialog picked for `path`, once, for a writer other than `export_write` (a clip saved as a
/// file, 2.8b, which ffmpeg writes): only a file the person chose, as every export.
pub(crate) fn take_chosen_file<R: Runtime>(app: &AppHandle<R>, path: &Path) -> bool {
    take(&app.state::<Chosen>().files, path)
}

/// Takes a project's file the Save dialog picked for `path`, once (sbd_create_staged): whether it came through it.
pub(crate) fn take_chosen_project<R: Runtime>(app: &AppHandle<R>, path: &Path) -> bool {
    take(&app.state::<Chosen>().projects, path)
}

/// As the Save dialog would have picked `path` for a project: for tests, which can't answer a dialog.
#[cfg(test)]
pub(crate) fn choose_project_for_test<R: Runtime>(app: &AppHandle<R>, path: &Path) {
    remember(&app.state::<Chosen>().projects, path);
}

/// The Save dialog for a new project's file (a department's copy, D.7 part 3b), suggesting `name` in `folder`. The path
/// picked, made to end in `.sbd`, is remembered once, so its staged file may have beside files copied beside it.
#[tauri::command]
pub async fn project_choose_file<R: Runtime>(
    app: AppHandle<R>,
    name: String,
    title: String,
    kind: String,
    folder: Option<String>,
) -> Result<Option<String>, String> {
    let picked = dialog(&app, move |handle| {
        let mut builder = handle
            .dialog()
            .file()
            .set_title(title)
            .set_file_name(&name)
            .add_filter(kind, &["sbd"]);
        if let Some(folder) = folder {
            builder = builder.set_directory(folder);
        }
        if let Some(window) = handle.get_webview_window("main") {
            builder = builder.set_parent(&window);
        }
        builder.blocking_save_file()
    })
    .await?;
    let Some(picked) = picked.and_then(|p| p.into_path().ok()) else {
        return Ok(None);
    };
    let path = as_export(picked, "sbd")?;
    remember(&app.state::<Chosen>().projects, &path);
    Ok(path.to_str().map(str::to_owned))
}

/// Whether a path names a video file (an export of type mp4).
fn is_video_path(path: &Path) -> bool {
    path.extension()
        .and_then(OsStr::to_str)
        .is_some_and(|e| e.eq_ignore_ascii_case("mp4"))
}

/// One plain name for a file or folder inside another: no folders, no way up, nothing hidden. A colon is refused
/// too: on Windows `D:evil.png` joined onto a folder is a path on drive D, and `a.png:b` names a stream of `a.png`.
pub(crate) fn plain_part(name: &str) -> bool {
    if name.is_empty() || name.contains(['/', '\\', ':', '\0']) || name.starts_with('.') {
        return false;
    }
    let mut parts = Path::new(name).components();
    matches!(
        (parts.next(), parts.next()),
        (Some(Component::Normal(part)), None) if part == OsStr::new(name)
    )
}

/// A plain file name with an export extension.
fn plain_name(name: &str) -> bool {
    let extension = Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase);
    plain_part(name) && extension.is_some_and(|e| EXTENSIONS.contains(&e.as_str()))
}

/// A plain file name the Save dialog may suggest: an export's, a kept script's copy (COPY_EXTENSIONS), a change file,
/// or a copy of a file kept in Assets (FILE_COPY_EXTENSIONS).
fn plain_save_name(name: &str) -> bool {
    let extension = Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase);
    plain_name(name)
        || (plain_part(name)
            && extension.is_some_and(|e| {
                COPY_EXTENSIONS.contains(&e.as_str())
                    || SEND_EXTENSIONS.contains(&e.as_str())
                    || FILE_COPY_EXTENSIONS.contains(&e.as_str())
            }))
}

/// A web page the app wrote itself (Export as a web page): one file the person names through the Save dialog, asked for
/// with `page`, never into a folder of files, never as a copy, and only when its bytes start with the page's own head
/// (`is_own_page`). Not on EXTENSIONS or any list a copy is checked against: a page runs in a browser, so the only one
/// written is one whose first lines forbid every script and request.
const PAGE_EXTENSION: &str = "html";

/// What a write to a chosen `.html` file is refused with when it isn't one of the app's own pages.
const PAGE_NOT_OWN: &str = "Storiiboard writes a web page only when it is one the app made itself.";

/// A plain file name ending `.html` and nothing else: the one name the Save dialog takes for a page.
fn plain_page_name(name: &str) -> bool {
    plain_part(name)
        && Path::new(name)
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case(PAGE_EXTENSION))
}

/// Whether a path names a web page.
fn is_page_path(path: &Path) -> bool {
    path.extension()
        .and_then(OsStr::to_str)
        .is_some_and(|e| e.eq_ignore_ascii_case(PAGE_EXTENSION))
}

/// The policy every page's head starts with, before and after its style sheet's hash (src/features/export/webPage/style.ts,
/// `pagePolicy`): no script, no request, pictures and fonts from `data:` only, its one style sheet by hash.
const PAGE_POLICY_BEFORE: &[u8] =
    b"default-src 'none'; img-src data:; font-src data:; style-src 'sha256-";
const PAGE_POLICY_AFTER: &[u8] = b"'; base-uri 'none'; form-action 'none'";

/// The page's first bytes, up to its language (markup.ts, `documentStrings`).
const PAGE_START: &[u8] = b"<!doctype html>\n<html lang=\"";
/// After the language, up to the policy.
const PAGE_BEFORE_POLICY: &[u8] =
    b"\">\n<head>\n<meta http-equiv=\"Content-Security-Policy\" content=\"";
/// After the policy, the exact lines the app writes, up to and including the opening of the icon's `data:` address.
/// src/features/export/webPage/rustHead.test.ts reads these constants from this file and holds them to the page.
const PAGE_AFTER_POLICY: &[u8] = b"\">\n<meta charset=\"utf-8\">\n<meta http-equiv=\"x-dns-prefetch-control\" content=\"off\">\n<meta name=\"robots\" content=\"noindex, nofollow, noarchive\">\n<meta name=\"referrer\" content=\"no-referrer\">\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n<link rel=\"icon\" type=\"image/png\" href=\"data:image/png;base64,";

/// What may never start an element after the icon, in any case: a page's policy can't stop a `<meta http-equiv="refresh">`
/// or a `<link rel="preconnect">`, and the page's writer makes none of these there (typed text never holds a raw `<`).
/// Matched as the start of a name, so `<frameset` goes with `<frame`; no element the writer makes starts with one.
const PAGE_REFUSED_ELEMENTS: [&[u8]; 9] = [
    b"meta", b"link", b"script", b"base", b"iframe", b"frame", b"object", b"embed", b"form",
];

/// Whether a `<` anywhere in the bytes is directly followed, in any case, by one of PAGE_REFUSED_ELEMENTS. One pass.
fn holds_refused_element(bytes: &[u8]) -> bool {
    let mut at = 0;
    while let Some(found) = bytes[at..].iter().position(|b| *b == b'<') {
        let after = &bytes[at + found + 1..];
        if PAGE_REFUSED_ELEMENTS
            .iter()
            .any(|name| after.len() >= name.len() && after[..name.len()].eq_ignore_ascii_case(name))
        {
            return true;
        }
        at += found + 1;
    }
    false
}

/// Whether the bytes are a page the app wrote itself (markup.ts, `documentText`): the doctype, the language (2 to 5
/// letters or hyphens), the policy word for word around a 44-character base64 hash, then the exact lines up to the
/// icon's data (PAGE_AFTER_POLICY); and after that, no element the page's writer never makes (PAGE_REFUSED_ELEMENTS),
/// so even a script running in the app's own page couldn't have such a file written. Rust is the second wall.
fn is_own_page(bytes: &[u8]) -> bool {
    let Some(rest) = bytes.strip_prefix(PAGE_START) else {
        return false;
    };
    let lang = rest
        .iter()
        .take_while(|b| b.is_ascii_alphabetic() || **b == b'-')
        .count();
    if !(2..=5).contains(&lang) {
        return false;
    }
    let Some(rest) = rest[lang..].strip_prefix(PAGE_BEFORE_POLICY) else {
        return false;
    };
    let Some(rest) = rest.strip_prefix(PAGE_POLICY_BEFORE) else {
        return false;
    };
    let Some((hash, rest)) = rest.split_at_checked(44) else {
        return false;
    };
    if !hash
        .iter()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'='))
    {
        return false;
    }
    let Some(rest) = rest.strip_prefix(PAGE_POLICY_AFTER) else {
        return false;
    };
    let Some(rest) = rest.strip_prefix(PAGE_AFTER_POLICY) else {
        return false;
    };
    !holds_refused_element(rest)
}

/// A write to a chosen web page goes only as the app's own (`own`) and only with the page's own head; checked before
/// the choice is used, so a refused write never takes the file.
fn refuse_page(header: &WriteHeader, own: bool, bytes: &[u8]) -> Result<(), String> {
    if header.name.is_none()
        && is_page_path(Path::new(&header.path))
        && !(own && is_own_page(bytes))
    {
        return Err(PAGE_NOT_OWN.into());
    }
    Ok(())
}

/// Whether a path ends in a kind Save a copy can give back for a file kept in Assets: an export's kind, a kept script's
/// copy's, or one on FILE_COPY_EXTENSIONS (the page's list, src/features/assets/fileCopyName.ts). A file beside the
/// project (D.7 part 3b) is reached, saved as a copy and copied beside a department's copy only under such a name.
pub(crate) fn is_copy_kind(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase)
        .is_some_and(|e| {
            EXTENSIONS.contains(&e.as_str())
                || COPY_EXTENSIONS.contains(&e.as_str())
                || FILE_COPY_EXTENSIONS.contains(&e.as_str())
        })
}

/// `folder/name`, only when that lands right inside `folder`: the name check and the path agree, or nothing.
fn inside(folder: &Path, name: &str) -> Option<PathBuf> {
    let joined = folder.join(name);
    (plain_part(name) && joined.parent() == Some(folder)).then_some(joined)
}

/// Runs one dialog at a time, on a thread of its own since it waits for the person.
pub(crate) async fn dialog<R: Runtime, T: Send + 'static>(
    app: &AppHandle<R>,
    run: impl FnOnce(&AppHandle<R>) -> Option<T> + Send + 'static,
) -> Result<Option<T>, String> {
    if app.state::<Chosen>().choosing.swap(true, Ordering::SeqCst) {
        return Ok(None);
    }
    let handle = app.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || run(&handle)).await;
    app.state::<Chosen>()
        .choosing
        .store(false, Ordering::SeqCst);
    picked.map_err(|error| error.to_string())
}

/// The Save dialog for one export file, suggesting `name`. The path picked can then be written, once. With `page` true
/// it is a web page's (PAGE_EXTENSION): then only a plain name ending `.html` and nothing else; without it `.html` is
/// refused as any name off the lists is.
#[tauri::command]
pub async fn export_choose_file<R: Runtime>(
    app: AppHandle<R>,
    name: String,
    page: Option<bool>,
) -> Result<Option<String>, String> {
    let named = if page == Some(true) {
        plain_page_name(&name)
    } else {
        plain_save_name(&name)
    };
    if !named {
        return Err("That isn't a name an export can have.".into());
    }
    let extension = Path::new(&name)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let filter = extension.clone();
    let picked = dialog(&app, move |handle| {
        let mut builder = handle
            .dialog()
            .file()
            .set_file_name(&name)
            .add_filter(filter.to_ascii_uppercase(), &[filter.as_str()]);
        if let Some(window) = handle.get_webview_window("main") {
            builder = builder.set_parent(&window);
        }
        builder.blocking_save_file()
    })
    .await?;
    let Some(picked) = picked.and_then(|p| p.into_path().ok()) else {
        return Ok(None);
    };
    let path = as_export(picked, &extension)?;
    remember(&app.state::<Chosen>().files, &path);
    Ok(path.to_str().map(str::to_owned))
}

/// The file the Save dialog picked, made to end in the export's own extension. The filter is only a suggestion: on
/// Windows a name typed with its own extension keeps it, and GTK enforces nothing, so a pick of `Bey County.sbd` would
/// cut the open project down to a CSV. With the extension, an export can never be a project (`.sbd`) or its lock file
/// (`.lock`), open here or not, nor a backup.
fn as_export(picked: PathBuf, extension: &str) -> Result<PathBuf, String> {
    let name = picked
        .file_name()
        .and_then(OsStr::to_str)
        .ok_or("That isn't a name an export can have.")?;
    // `Bey County.sbd:x.csv` on Windows is a stream inside the project file, whatever its extension says. Elsewhere a
    // colon is a plain letter: a Mac Save panel hands a `/` typed in the name over as `:`.
    if cfg!(windows) && name.contains(':') {
        return Err("That isn't a name an export can have.".into());
    }
    let ends_right = picked
        .extension()
        .and_then(OsStr::to_str)
        .is_some_and(|e| e.eq_ignore_ascii_case(extension));
    if ends_right {
        return Ok(picked);
    }
    let mut appended = picked.into_os_string();
    appended.push(".");
    appended.push(extension);
    let appended = PathBuf::from(appended);
    // The dialog asked before replacing the name the person gave, not this one, so this one must be new.
    if appended.symlink_metadata().is_ok() {
        return Err(format!(
            "{} is there already; choose another name.",
            appended.file_name().unwrap_or_default().to_string_lossy()
        ));
    }
    Ok(appended)
}

/// The folder dialog for a set of files. A new folder named `folder` (or `folder 2`…) is made inside the one picked,
/// and only that can then be written into.
#[tauri::command]
pub async fn export_choose_folder<R: Runtime>(
    app: AppHandle<R>,
    folder: String,
) -> Result<Option<PickedFolder>, String> {
    if !plain_part(&folder) {
        return Err("That isn't a name an export folder can have.".into());
    }
    let picked = dialog(&app, |handle| {
        let mut builder = handle.dialog().file();
        if let Some(window) = handle.get_webview_window("main") {
            builder = builder.set_parent(&window);
        }
        builder.blocking_pick_folder()
    })
    .await?;
    let Some(parent) = picked.and_then(|p| p.into_path().ok()) else {
        return Ok(None);
    };
    // Not made yet: the first write makes it (folder_write), and Stop or a failure can take it away again.
    let Some(path) = parent.to_str().map(str::to_owned) else {
        return Ok(None);
    };
    let token = begin_run(&app.state::<Chosen>(), &parent);
    Ok(Some(PickedFolder { path, token }))
}

/// What the folder dialog hands the page: the folder picked, and the token of this run, which every write of the run
/// carries.
#[derive(Serialize)]
pub struct PickedFolder {
    path: String,
    token: String,
}

/// A new run in `parent`, with a token used once: process id, a count and the clock, so it can't be guessed from the last.
fn begin_run(chosen: &Chosen, parent: &Path) -> String {
    let count = chosen.runs.fetch_add(1, Ordering::SeqCst);
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or_default();
    let token = format!("{:x}-{count:x}-{nanos:x}", std::process::id());
    if let Ok(mut parents) = chosen.parents.lock() {
        parents.insert(token.clone(), parent.to_path_buf());
    }
    token
}

/// `parent/name`, or `parent/name 2` and so on when that's taken: always a folder that wasn't there, right inside
/// `parent`.
fn new_folder(parent: &Path, name: &str) -> Result<PathBuf, String> {
    for attempt in 1..=99 {
        let candidate = if attempt == 1 {
            inside(parent, name)
        } else {
            inside(parent, &format!("{name} {attempt}"))
        }
        .ok_or("That isn't a name an export folder can have.")?;
        match fs::create_dir(&candidate) {
            Ok(()) => return Ok(candidate),
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(error.to_string()),
        }
    }
    Err("There are many exports in that folder already; choose another.".into())
}

#[derive(Deserialize)]
struct WriteHeader {
    /// A file from the Save dialog, or a folder from the folder dialog.
    path: String,
    /// In a folder: the file's name.
    name: Option<String>,
    /// A set of files (5.6a): the name of the new folder to make inside `path`, which is the folder the person picked.
    #[serde(default)]
    folder: Option<String>,
    /// For a set: "stage" (write the file under a temporary name), "commit" (give it its name), "remove_temp",
    /// "remove_file" (a file this run committed), "remove_folder" (the one it made, if it is empty) or "finish" (the run
    /// is done and keeps its folder). The last two end the run: its token is no good afterwards. For one file: "end"
    /// (the export is over without writing it: the file chosen can't be written any more, and nothing is written now).
    #[serde(default)]
    action: Option<String>,
    /// For a set: the token of the run, from the folder dialog.
    #[serde(default)]
    token: Option<String>,
}

/// Writes an export's bytes: the body is a 4-byte big-endian length, that many bytes of JSON header (`WriteHeader`),
/// then the file's bytes.
#[tauri::command]
pub async fn export_write<R: Runtime>(
    app: AppHandle<R>,
    request: tauri::ipc::Request<'_>,
) -> Result<String, String> {
    let tauri::ipc::InvokeBody::Raw(body) = request.body() else {
        return Err("Expected the export as raw bytes.".into());
    };
    let (header, bytes) = split_body(body)?;
    if header.folder.is_some() {
        let bytes = bytes.to_vec();
        let handle = app.clone();
        return tauri::async_runtime::spawn_blocking(move || {
            folder_write(&handle.state::<Chosen>(), &header, &bytes)
        })
        .await
        .map_err(|error| error.to_string())?;
    }
    if header.action.as_deref() == Some("end") {
        end_file(&app.state::<Chosen>(), &header);
        return Ok(String::new());
    }
    // Fail toward marking: only a write that says it is one of the app's own exports goes unmarked.
    let own = header.action.as_deref() == Some(OWN);
    refuse_page(&header, own, bytes)?;
    let target = target_of(&app.state::<Chosen>(), &header)?;
    let bytes = bytes.to_vec();
    let mark = tauri::async_runtime::spawn_blocking(move || {
        if own {
            write_to(&target, &bytes).map(|()| None)
        } else {
            write_marked(&target, &bytes).map(Some)
        }
    })
    .await
    .map_err(|error| error.to_string())??;
    Ok(if mark == Some(Mark::NotMarked) {
        NOT_MARKED.into()
    } else {
        String::new()
    })
}

/// The action a single file's write carries when it is one of the app's own exports (a storyboard PDF, a CSV, a call
/// sheet, a change file): written without the mark a file from a project gets (mark.rs). A write that says nothing, or
/// anything else, is marked. Folder runs (5.6a) write only the export formats' own kinds and carry no mark.
const OWN: &str = "own";

/// What `export_write` answers for one file the drive couldn't mark: the page adds a sentence to the copy's notice.
/// Otherwise the answer is empty, as it always was.
const NOT_MARKED: &str = "not_marked";

/// One step of a set of files written into a folder made for them (5.6a). Files are staged under temporary names and
/// renamed to their own once every page is made, so a stopped or failed export has nothing to show for it but what it
/// removes again. Only a folder picked in the folder dialog is written into, and only names this module would accept.
/// Returns the new folder's name (it may be "Pitch 2" where "Pitch" was taken).
fn folder_write(chosen: &Chosen, header: &WriteHeader, bytes: &[u8]) -> Result<String, String> {
    let denied = || "Storiiboard writes exports only where you choose.".to_string();
    let parent = PathBuf::from(&header.path);
    let folder = header.folder.as_deref().ok_or_else(denied)?;
    let token = header.token.as_deref().ok_or_else(denied)?;
    let picked = chosen
        .parents
        .lock()
        .map_err(|_| denied())?
        .get(token)
        .cloned();
    if picked.as_ref() != Some(&parent) || !plain_part(folder) {
        return Err(denied());
    }
    let action = header.action.as_deref().unwrap_or("stage");
    let known = chosen
        .made
        .lock()
        .map_err(|_| denied())?
        .get(token)
        .cloned();
    let name_of = |made: &Path| {
        made.file_name()
            .and_then(OsStr::to_str)
            .unwrap_or_default()
            .to_owned()
    };
    if action == "remove_folder" {
        // Only an empty folder goes: remove_dir refuses one with anything in it.
        if let Some(made) = known {
            let _ = fs::remove_dir(&made);
        }
        end_run(chosen, token);
        return Ok(String::new());
    }
    if action == "finish" {
        end_run(chosen, token);
        return Ok(known.as_deref().map(name_of).unwrap_or_default());
    }
    let name = header
        .name
        .as_deref()
        .filter(|n| plain_name(n))
        .ok_or_else(denied)?;
    let made = match known {
        Some(made) => made,
        None if action == "stage" => {
            let made = new_folder(&parent, folder)?;
            chosen
                .made
                .lock()
                .map_err(|_| denied())?
                .insert(token.to_owned(), made.clone());
            made
        }
        None => return Ok(String::new()),
    };
    let target = inside(&made, name).ok_or_else(denied)?;
    let temp = made.join(format!(".{name}.part"));
    match action {
        "stage" => {
            let mut file = fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&temp)
                .map_err(|error| error.to_string())?;
            file.write_all(bytes).map_err(|error| {
                let _ = fs::remove_file(&temp);
                error.to_string()
            })?;
        }
        "commit" => {
            // A rename would replace a file already there on every system: looked at first.
            if fs::symlink_metadata(&target).is_ok() {
                return Err(format!("{name} is in that folder already."));
            }
            fs::rename(&temp, &target).map_err(|error| error.to_string())?;
        }
        "remove_temp" => {
            let _ = fs::remove_file(&temp);
        }
        "remove_file" => {
            let _ = fs::remove_file(&target);
        }
        _ => return Err(denied()),
    }
    Ok(name_of(&made))
}

/// Forgets a run: its token, and the folder it made, which stays on disk or went already.
fn end_run(chosen: &Chosen, token: &str) {
    if let Ok(mut made) = chosen.made.lock() {
        made.remove(token);
    }
    if let Ok(mut parents) = chosen.parents.lock() {
        parents.remove(token);
    }
}

/// A single-file export that ended without its write (stopped or failed after the Save dialog; 6.15 review, as B6 for
/// folders): the file chosen is forgotten, so it can't be written later in the session. Writes nothing, and says
/// nothing of a path that wasn't chosen or was written already.
fn end_file(chosen: &Chosen, header: &WriteHeader) {
    if header.name.is_none() {
        take(&chosen.files, Path::new(&header.path));
    }
}

fn split_body(body: &[u8]) -> Result<(WriteHeader, &[u8]), String> {
    let bad = || "The export's bytes are malformed.".to_string();
    let length = u32::from_be_bytes(
        body.get(..4)
            .ok_or_else(bad)?
            .try_into()
            .map_err(|_| bad())?,
    ) as usize;
    // Checked, so a length near the top of the range can't wrap round on a 32-bit build.
    let end = length.checked_add(4).ok_or_else(bad)?;
    let header = body.get(4..end).ok_or_else(bad)?;
    let header: WriteHeader = serde_json::from_slice(header).map_err(|_| bad())?;
    Ok((header, &body[end..]))
}

/// Where a write goes.
#[derive(Debug, PartialEq)]
enum Target {
    /// The file picked in the Save dialog, which asked the person before replacing one there.
    Chosen(PathBuf),
    /// A new file in a folder made for the export: never one already there.
    New(PathBuf),
}

/// Where a write goes, if it may go anywhere: the chosen file itself, once, or a plain new name in a folder made for
/// it.
fn target_of(chosen: &Chosen, header: &WriteHeader) -> Result<Target, String> {
    let path = PathBuf::from(&header.path);
    match &header.name {
        // Never a video from here: only a clip's own render writes one (video.rs save_clip), with its own guards.
        None if is_video_path(&path) => {
            Err("Storiiboard writes exports only where you choose.".into())
        }
        None if take(&chosen.files, &path) => Ok(Target::Chosen(path)),
        Some(name) if has(&chosen.folders, &path) && plain_name(name) => inside(&path, name)
            .map(Target::New)
            .ok_or_else(|| "That isn't a name an export can have.".into()),
        _ => Err("Storiiboard writes exports only where you choose.".into()),
    }
}

/// `write_to`, marked as coming from elsewhere (mark.rs) before the file has its name: a Save a copy of bytes a project
/// holds. The file is written whole whether or not the drive keeps the mark; the answer says which.
fn write_marked(target: &Target, bytes: &[u8]) -> Result<Mark, String> {
    refuse_page_xml(target, bytes)?;
    match target {
        Target::Chosen(path) => replace_marked(path, |file| file.write_all(bytes)),
        Target::New(path) => {
            // Made under its own name in one step (create_new, as write_to does), so it is marked while still empty,
            // before a byte of what it holds is in it.
            let mut file = fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(path)
                .map_err(|error| error.to_string())?;
            let mark = crate::mark::mark(path);
            file.write_all(bytes).map_err(|error| {
                drop(file);
                let _ = fs::remove_file(path);
                error.to_string()
            })?;
            Ok(mark)
        }
    }
}

/// An `.xml` whose bytes are a web page, a drawing or an Office document (xml_kind.rs) is never written, before
/// anything is made: checked for every write, the page's word that a write is one of its own exports included, since
/// nothing proves it.
fn refuse_page_xml(target: &Target, bytes: &[u8]) -> Result<(), String> {
    let path = match target {
        Target::Chosen(path) | Target::New(path) => path,
    };
    if crate::xml_kind::names_xml(path) && !crate::xml_kind::xml_is_plain(bytes) {
        return Err(crate::xml_kind::XML_NOT_PLAIN.into());
    }
    Ok(())
}

fn write_to(target: &Target, bytes: &[u8]) -> Result<(), String> {
    refuse_page_xml(target, bytes)?;
    match target {
        Target::Chosen(path) => replace(path, |file| file.write_all(bytes)),
        Target::New(path) => {
            // create_new checks and makes the file in one step, so nothing can slip in between, and it fails on a
            // link already there rather than writing wherever the link points. Names in one export are unique, so a
            // file there means a second write by mistake.
            let mut file = fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(path)
                .map_err(|error| match error.kind() {
                    std::io::ErrorKind::AlreadyExists => format!(
                        "{} is in that folder already.",
                        path.file_name().unwrap_or_default().to_string_lossy()
                    ),
                    _ => error.to_string(),
                })?;
            file.write_all(bytes).map_err(|error| {
                // Made a moment ago and ours alone: a half-written frame helps no one.
                let _ = fs::remove_file(path);
                error.to_string()
            })
        }
    }
}

/// Writes the file the Save dialog picked by filling a new file beside it and renaming that over it once it is whole.
/// Truncated first, as fs::write does, a write that failed partway (a full disk) lost the file the person had agreed
/// to replace and left a cut-short one in its place. The new file is made with create_new, so a name already there,
/// a link included, is never written through; on any failure it is removed and the chosen file is as it was.
pub(crate) fn replace(
    path: &Path,
    fill: impl FnOnce(&mut fs::File) -> std::io::Result<()>,
) -> Result<(), String> {
    replace_with(path, false, fill).map(|_| ())
}

/// `replace`, with the file marked as coming from elsewhere (mark.rs) under its temporary name, before the rename that
/// gives it its own, so it is never there under its name without the mark. A mark the drive refuses fails nothing: the
/// copy is renamed into place all the same, and the answer says it isn't marked.
pub(crate) fn replace_marked(
    path: &Path,
    fill: impl FnOnce(&mut fs::File) -> std::io::Result<()>,
) -> Result<Mark, String> {
    replace_with(path, true, fill).map(|mark| mark.unwrap_or(Mark::DoesNotApply))
}

fn replace_with(
    path: &Path,
    marked: bool,
    fill: impl FnOnce(&mut fs::File) -> std::io::Result<()>,
) -> Result<Option<Mark>, String> {
    let folder = path.parent().unwrap_or(Path::new(""));
    let name = path
        .file_name()
        .ok_or("That isn't a name an export can have.")?
        .to_string_lossy();
    let mut made = None;
    for attempt in 1..=99 {
        let temp = folder.join(format!(".{name}.{}-{attempt}.part", std::process::id()));
        match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp)
        {
            Ok(file) => {
                made = Some((temp, file));
                break;
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(error.to_string()),
        }
    }
    let (temp, mut file) = made.ok_or("There are many unfinished exports in that folder.")?;
    let written = fill(&mut file).and_then(|()| file.sync_all());
    // Closed before the rename: Windows won't move a file that is still open.
    drop(file);
    // Marked only once whole, and before the rename; a rename in one folder keeps the mark (mark.rs).
    let mark = (marked && written.is_ok()).then(|| crate::mark::mark(&temp));
    written
        .and_then(|()| fs::rename(&temp, path))
        .map(|()| mark)
        .map_err(|error| {
            let _ = fs::remove_file(&temp);
            error.to_string()
        })
}

/// export_write called by name through the app's IPC (6.16, command_tests.rs's harness), from in here: the one place a
/// test can stand in for the Save and folder dialogs' choice, which `export_write` then accepts.
#[cfg(test)]
mod ipc_tests;

#[cfg(test)]
mod tests {

    #[test]
    fn writes_no_video_through_the_export_writer() {
        // A clip is rendered by video.rs, with its own guards; bytes the page sends are never a video, even to a file
        // the Save dialog picked (which could be a camera original).
        let chosen = Chosen::default();
        remember(&chosen.files, Path::new("/Footage/A001_C003.MP4"));
        let header = WriteHeader {
            path: "/Footage/A001_C003.MP4".into(),
            name: None,
            folder: None,
            action: None,
            token: None,
        };
        assert!(target_of(&chosen, &header).is_err());
        assert!(
            has(&chosen.files, Path::new("/Footage/A001_C003.MP4")),
            "not taken either"
        );
    }
    use super::*;

    fn temp(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("sbd-export-{label}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn header(path: &Path, name: Option<&str>) -> WriteHeader {
        WriteHeader {
            path: path.to_str().unwrap().to_owned(),
            name: name.map(str::to_owned),
            folder: None,
            action: None,
            token: None,
        }
    }

    fn set_header(token: &str, parent: &Path, name: Option<&str>, action: &str) -> WriteHeader {
        WriteHeader {
            path: parent.to_str().unwrap().to_owned(),
            name: name.map(str::to_owned),
            folder: Some("Pitch".into()),
            action: Some(action.into()),
            token: Some(token.to_owned()),
        }
    }

    #[test]
    fn a_set_makes_its_folder_on_the_first_write_and_takes_it_away_again() {
        let dir = temp("set");
        let chosen = Chosen::default();
        // Nothing picked: nothing is written.
        let tok = String::from("nobody");
        assert!(folder_write(
            &chosen,
            &set_header(&tok, &dir, Some("a.png"), "stage"),
            b"x"
        )
        .is_err());
        let tok = begin_run(&chosen, &dir);
        // Picked, but no folder is made until a file is.
        assert_eq!(names_in(&dir), Vec::<String>::new());
        assert_eq!(
            folder_write(
                &chosen,
                &set_header(&tok, &dir, Some("a.png"), "stage"),
                b"one"
            )
            .unwrap(),
            "Pitch"
        );
        folder_write(
            &chosen,
            &set_header(&tok, &dir, Some("b.png"), "stage"),
            b"two",
        )
        .unwrap();
        let made = dir.join("Pitch");
        assert_eq!(names_in(&made), vec![".a.png.part", ".b.png.part"]);
        // Committed, each file has its own name.
        folder_write(
            &chosen,
            &set_header(&tok, &dir, Some("a.png"), "commit"),
            b"",
        )
        .unwrap();
        assert_eq!(names_in(&made), vec![".b.png.part", "a.png"]);
        // A failure or Stop: the temporary file, the committed file and the empty folder go.
        folder_write(
            &chosen,
            &set_header(&tok, &dir, Some("b.png"), "remove_temp"),
            b"",
        )
        .unwrap();
        folder_write(
            &chosen,
            &set_header(&tok, &dir, Some("a.png"), "remove_file"),
            b"",
        )
        .unwrap();
        folder_write(&chosen, &set_header(&tok, &dir, None, "remove_folder"), b"").unwrap();
        assert_eq!(names_in(&dir), Vec::<String>::new());
    }

    #[test]
    fn a_set_never_replaces_a_file_or_removes_a_folder_with_something_in_it() {
        let dir = temp("set-keep");
        let chosen = Chosen::default();
        let tok = begin_run(&chosen, &dir);
        folder_write(
            &chosen,
            &set_header(&tok, &dir, Some("a.png"), "stage"),
            b"one",
        )
        .unwrap();
        let made = dir.join("Pitch");
        // Somebody put a file of the same name there meanwhile: the commit refuses, and the file stays.
        fs::write(made.join("a.png"), b"theirs").unwrap();
        assert!(folder_write(
            &chosen,
            &set_header(&tok, &dir, Some("a.png"), "commit"),
            b""
        )
        .is_err());
        assert_eq!(fs::read(made.join("a.png")).unwrap(), b"theirs");
        // The folder has a file in it that isn't ours to remove: it stays.
        folder_write(
            &chosen,
            &set_header(&tok, &dir, Some("a.png"), "remove_temp"),
            b"",
        )
        .unwrap();
        folder_write(&chosen, &set_header(&tok, &dir, None, "remove_folder"), b"").unwrap();
        assert!(made.join("a.png").exists());
        // Names and folders the page makes up are refused.
        let tok = begin_run(&chosen, &dir);
        for bad in ["../x.png", ".hidden.png", "a.exe", "sub/a.png"] {
            assert!(
                folder_write(&chosen, &set_header(&tok, &dir, Some(bad), "stage"), b"x").is_err(),
                "{bad}"
            );
        }
        let mut odd = set_header(&tok, &dir, Some("a.png"), "stage");
        odd.folder = Some("../out".into());
        assert!(folder_write(&chosen, &odd, b"x").is_err());
        // A parent that wasn't picked is no place to write.
        let other = temp("set-other");
        assert!(folder_write(
            &chosen,
            &set_header(&tok, &other, Some("a.png"), "stage"),
            b"x"
        )
        .is_err());
    }

    /// B6 (6.15): a set written file by file (stage then commit each, as PNG frames are) never commits as a whole; the
    /// page ends it with "finish" when the export ends, and Rust then holds nothing of the run: its token is gone and
    /// writes nothing more. A run that wrote nothing, or one ended by remove_folder, is gone the same way.
    #[test]
    fn a_finished_folder_export_leaves_no_token_behind() {
        let dir = temp("set-ended");
        let chosen = Chosen::default();
        let alive = |chosen: &Chosen| {
            (
                chosen.parents.lock().unwrap().len(),
                chosen.made.lock().unwrap().len(),
            )
        };
        let tok = begin_run(&chosen, &dir);
        for name in ["SC001_1A.png", "SC001_1B.png"] {
            folder_write(&chosen, &set_header(&tok, &dir, Some(name), "stage"), b"x").unwrap();
            folder_write(&chosen, &set_header(&tok, &dir, Some(name), "commit"), b"").unwrap();
        }
        assert_eq!(alive(&chosen), (1, 1));
        assert_eq!(
            folder_write(&chosen, &set_header(&tok, &dir, None, "finish"), b"").unwrap(),
            "Pitch"
        );
        assert_eq!(alive(&chosen), (0, 0));
        for action in ["stage", "commit", "remove_file", "finish"] {
            assert!(
                folder_write(
                    &chosen,
                    &set_header(&tok, &dir, Some("SC001_1C.png"), action),
                    b"x"
                )
                .is_err(),
                "{action}"
            );
        }
        // The files written stay; nothing else was made.
        assert_eq!(
            names_in(&dir.join("Pitch")),
            ["SC001_1A.png", "SC001_1B.png"]
        );
        // A run that wrote nothing, finished or removed: gone too.
        for end in ["finish", "remove_folder"] {
            let tok = begin_run(&chosen, &dir);
            folder_write(&chosen, &set_header(&tok, &dir, None, end), b"").unwrap();
            assert_eq!(alive(&chosen), (0, 0), "{end}");
            assert!(folder_write(
                &chosen,
                &set_header(&tok, &dir, Some("a.png"), "stage"),
                b"x"
            )
            .is_err());
        }
        assert_eq!(names_in(&dir), ["Pitch"]);
    }

    /// 6.15 review: a single-file export stopped after the Save dialog ends with "end", and the file chosen can't be
    /// written afterwards; ending writes nothing, and ending a path never chosen, or one written already, does nothing.
    #[test]
    fn an_ended_file_export_leaves_its_file_unwritable() {
        let dir = temp("file-ended");
        let chosen = Chosen::default();
        let path = dir.join("Bey County.csv");
        let end = |path: &Path| WriteHeader {
            path: path.to_string_lossy().into_owned(),
            name: None,
            folder: None,
            action: Some("end".into()),
            token: None,
        };
        remember(&chosen.files, &path);
        end_file(&chosen, &end(&path));
        assert!(!has(&chosen.files, &path));
        assert!(target_of(&chosen, &header(&path, None)).is_err());
        assert!(!path.exists());
        // Never chosen, or chosen and written: nothing to end, and the other files chosen stay as they were.
        let other = dir.join("Other.csv");
        remember(&chosen.files, &other);
        end_file(&chosen, &end(&dir.join("Never.csv")));
        assert!(has(&chosen.files, &other));
        assert_eq!(
            target_of(&chosen, &header(&other, None)),
            Ok(Target::Chosen(other.clone()))
        );
        end_file(&chosen, &end(&other));
        assert!(chosen.files.lock().unwrap().is_empty());
        // A name in the header is a folder's file, never a chosen file's end.
        remember(&chosen.files, &path);
        end_file(&chosen, &end_named(&path));
        assert!(has(&chosen.files, &path));
    }

    fn end_named(path: &Path) -> WriteHeader {
        WriteHeader {
            path: path.to_string_lossy().into_owned(),
            name: Some("a.csv".into()),
            folder: None,
            action: Some("end".into()),
            token: None,
        }
    }

    #[test]
    fn two_runs_into_the_same_folder_each_get_a_folder_of_their_own() {
        let dir = temp("set-twice");
        let chosen = Chosen::default();
        let mut made = Vec::new();
        for _ in 0..2 {
            let tok = begin_run(&chosen, &dir);
            let name = folder_write(
                &chosen,
                &set_header(&tok, &dir, Some("a.png"), "stage"),
                b"x",
            )
            .unwrap();
            folder_write(
                &chosen,
                &set_header(&tok, &dir, Some("a.png"), "commit"),
                b"",
            )
            .unwrap();
            folder_write(&chosen, &set_header(&tok, &dir, None, "finish"), b"").unwrap();
            made.push(name);
            // The run is over: its token writes nothing more.
            assert!(folder_write(
                &chosen,
                &set_header(&tok, &dir, Some("b.png"), "stage"),
                b"x"
            )
            .is_err());
        }
        assert_eq!(made, ["Pitch", "Pitch 2"]);
        assert_eq!(names_in(&dir.join("Pitch")), ["a.png"]);
        assert_eq!(names_in(&dir.join("Pitch 2")), ["a.png"]);
        // A run that stops takes away only its own folder.
        let tok = begin_run(&chosen, &dir);
        folder_write(
            &chosen,
            &set_header(&tok, &dir, Some("a.png"), "stage"),
            b"x",
        )
        .unwrap();
        folder_write(
            &chosen,
            &set_header(&tok, &dir, Some("a.png"), "remove_temp"),
            b"",
        )
        .unwrap();
        folder_write(&chosen, &set_header(&tok, &dir, None, "remove_folder"), b"").unwrap();
        assert_eq!(names_in(&dir), ["Pitch", "Pitch 2"]);
        // One run's token is no good for another parent.
        let other = temp("set-twice-other");
        let tok = begin_run(&chosen, &dir);
        assert!(folder_write(
            &chosen,
            &set_header(&tok, &other, Some("a.png"), "stage"),
            b"x"
        )
        .is_err());
    }

    fn body(header: &[u8], bytes: &[u8]) -> Vec<u8> {
        let mut body = (header.len() as u32).to_be_bytes().to_vec();
        body.extend_from_slice(header);
        body.extend_from_slice(bytes);
        body
    }

    #[test]
    fn writes_only_where_chosen_and_never_over_a_file() {
        let dir = temp("chosen");
        let chosen = Chosen::default();

        let file = dir.join("Bey County shot list.csv");
        assert!(
            target_of(&chosen, &header(&file, None)).is_err(),
            "nothing chosen yet"
        );
        remember(&chosen.files, &file);
        // A chosen file isn't a folder to write other names into.
        assert!(target_of(&chosen, &header(&file, Some("x.png"))).is_err());
        assert_eq!(
            target_of(&chosen, &header(&file, None)).unwrap(),
            Target::Chosen(file.clone())
        );
        assert!(
            target_of(&chosen, &header(&file, None)).is_err(),
            "written once, the file is no longer the page's to write"
        );

        let made = new_folder(&dir, "Bey County frames").unwrap();
        assert_eq!(
            new_folder(&dir, "Bey County frames").unwrap(),
            dir.join("Bey County frames 2")
        );
        remember(&chosen.folders, &made);
        let frame = target_of(&chosen, &header(&made, Some("SC004_4A.png"))).unwrap();
        assert_eq!(frame, Target::New(made.join("SC004_4A.png")));
        for bad in [
            "../SC004_4A.png",
            "sub/SC004_4A.png",
            "sub\\SC004_4A.png",
            ".hidden.png",
            "notes.txt",
            "",
        ] {
            assert!(
                target_of(&chosen, &header(&made, Some(bad))).is_err(),
                "{bad}"
            );
        }
        write_to(&frame, &[1]).unwrap();
        assert!(
            write_to(&frame, &[2]).unwrap_err().contains("already"),
            "never over a file already there"
        );
        assert_eq!(fs::read(made.join("SC004_4A.png")).unwrap(), [1]);
        // The folder picked, not the one made inside it, can't be written into.
        assert!(target_of(&chosen, &header(&dir, Some("SC004_4B.png"))).is_err());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_name_with_a_drive_or_a_stream_never_leaves_the_folder() {
        let dir = temp("drive");
        let chosen = Chosen::default();
        let made = new_folder(&dir, "Bey County frames").unwrap();
        remember(&chosen.folders, &made);
        for bad in [
            "D:evil.png",
            "C:\\Windows\\evil.png",
            "\\\\server\\share\\evil.png",
            "/etc/evil.png",
            "SC004_4A.png:hidden.png",
            "D:",
        ] {
            assert!(!plain_name(bad), "{bad}");
            assert!(
                target_of(&chosen, &header(&made, Some(bad))).is_err(),
                "{bad}"
            );
        }
        for bad in ["D:evil", "..", ".", "a/b", "C:\\x", ""] {
            assert!(new_folder(&dir, bad).is_err(), "folder {bad}");
        }
        assert!(plain_part("Bey County SC 04 frames"));
        assert!(plain_name("SC012A_12AA.png"));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn every_format_the_app_exports_has_its_extension() {
        // Swatches (5.6b) and the project's data as JSON were refused on the desktop for want of these.
        assert!(plain_name("SC 04 palette.ase"));
        assert!(plain_name("Bey County project data.json"));
        // The refusals stay: the project itself and its lock file are never an export.
        assert!(!plain_name("Bey County.sbd"));
        assert!(!plain_name("Bey County.sbd.lock"));
        assert!(!plain_name("evil.exe"));
    }

    #[test]
    fn a_kept_scripts_copy_is_a_save_dialog_name_only() {
        // 7.7: the Save dialog takes a script's copy; a folder of files never does.
        for name in [
            "Harbor Lights.fountain",
            "Harbor Lights.spmd",
            "Harbor Lights.fdx",
            "Harbor Lights.txt",
        ] {
            assert!(plain_save_name(name), "{name}");
            assert!(!plain_name(name), "{name}");
        }
        assert!(plain_save_name("Bey County shot list.csv"));
        assert!(!plain_save_name("Bey County.sbd"));
        assert!(!plain_save_name("../Harbor Lights.txt"));
        assert!(!plain_save_name(".hidden.txt"));
        assert!(!plain_save_name("evil.exe"));
    }

    #[test]
    fn a_copys_change_file_is_a_save_dialog_name_only() {
        // D.4c: Send my changes… saves one change file; a folder of files never takes one.
        let name = "Harbor Lights Wardrobe changes 2026-12-08 14-05.sbdchanges";
        assert!(plain_save_name(name));
        assert!(!plain_name(name));
        assert!(!plain_save_name("../Harbor Lights.sbdchanges"));
        assert!(!plain_save_name("Harbor Lights.sbd"));
    }

    #[test]
    fn a_copy_of_a_file_kept_in_assets_is_a_save_dialog_name_only() {
        // D.7: Save a copy of a stored file, under its own name; never a program, a script, a project or its lock.
        for name in [
            "Wardrobe fittings.docx",
            "Recce.heic",
            "Walkthrough.mov",
            "Budget.xlsx",
            "Pier.jpg",
            "A001_C003.CR3",
            "Pier.nef",
            "Reel 1.fcpxml",
            "Show.3dl",
        ] {
            assert!(plain_save_name(name), "{name}");
            assert!(!plain_name(name), "{name}");
        }
        for name in [
            "evil.exe",
            "run.bat",
            "run.cmd",
            "run.ps1",
            "run.sh",
            "page.html",
            "Harbor Lights.sbd",
            "Harbor Lights.lock",
            "../Fittings.docx",
            ".Fittings.docx",
            "Fittings",
            "Old script.doc",
            "Budget.xls",
            "Deck.ppt",
            "Macro.docm",
            "Budget.xlsm",
            "Deck.pptm",
            "Refs.zip",
        ] {
            assert!(!plain_save_name(name), "{name}");
        }
        for extension in FILE_COPY_EXTENSIONS {
            assert!(
                ![
                    "sbd", "lock", "exe", "html", "js", "bat", "doc", "xls", "ppt", "docm", "xlsm",
                    "pptm", "zip", "svg"
                ]
                .contains(extension),
                "{extension}"
            );
        }
        // On since Kevin's word (Dec 13 and 18): every copy is marked as a download.
        for name in ["Call sheet.rtf", "Logo.eps", "Shot list.xml", "Reel 1.XML"] {
            assert!(plain_save_name(name), "{name}");
            assert!(!plain_name(name), "{name}");
            assert!(is_copy_kind(Path::new(name)), "{name}");
        }
    }

    const PAGE_XML: &[u8] =
        b"<?xml version=\"1.0\"?><html xmlns=\"http://www.w3.org/1999/xhtml\"><script>alert(1)</script></html>";

    #[test]
    fn a_saved_copy_of_plain_xml_rtf_and_eps_is_written_marked_and_a_page_named_xml_is_not() {
        let dir = temp("mark-kinds");
        let chosen = Chosen::default();
        for (name, bytes) in [
            (
                "Harbor Lights reel 1.xml",
                &b"<?xml version=\"1.0\"?><xmeml version=\"5\"/>"[..],
            ),
            (
                "Harbor Lights call sheet.rtf",
                &b"{\\rtf1 Harbor Lights}"[..],
            ),
            ("Harbor Lights logo.eps", &b"%!PS-Adobe-3.0 EPSF-3.0"[..]),
        ] {
            let copy = dir.join(name);
            remember(&chosen.files, &copy);
            let target = target_of(&chosen, &header(&copy, None)).unwrap();
            assert_eq!(write_marked(&target, bytes), Ok(TAKEN_HERE), "{name}");
            assert_eq!(fs::read(&copy).unwrap(), bytes, "{name}");
            assert_eq!(has_mark(&copy), APPLIES, "{name}");
        }

        // A page under an .xml name: nothing written, no partial file, and the file already there left as it was.
        let page = dir.join("Harbor Lights page.xml");
        remember(&chosen.files, &page);
        let target = target_of(&chosen, &header(&page, None)).unwrap();
        assert_eq!(
            write_marked(&target, PAGE_XML),
            Err(crate::xml_kind::XML_NOT_PLAIN.into())
        );
        let there = dir.join("Harbor Lights reel 1.xml");
        assert_eq!(
            write_marked(&Target::Chosen(there.clone()), PAGE_XML),
            Err(crate::xml_kind::XML_NOT_PLAIN.into())
        );
        assert!(fs::read(&there).unwrap().starts_with(b"<?xml version"));
        assert!(!fs::read(&there).unwrap().ends_with(b"</html>"));
        // Nor by the page's word that it is one of the app's own exports, nor into a folder made for a set.
        assert!(write_to(&Target::Chosen(page.clone()), PAGE_XML).is_err());
        assert!(write_marked(&Target::New(dir.join("Set page.xml")), PAGE_XML).is_err());
        assert_eq!(
            names_in(&dir),
            [
                "Harbor Lights call sheet.rtf",
                "Harbor Lights logo.eps",
                "Harbor Lights reel 1.xml"
            ]
        );
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_save_dialog_pick_of_the_project_never_writes_over_it() {
        let dir = temp("pick");
        let project = dir.join("Bey County.sbd");
        fs::write(&project, b"SQLite format 3\0").unwrap();

        let csv = as_export(project.clone(), "csv").unwrap();
        assert_eq!(csv, dir.join("Bey County.sbd.csv"));
        // Its extension in any case, and the lock file beside it, end up as exports of their own too.
        assert_eq!(
            as_export(dir.join("Bey County.SBD"), "csv").unwrap(),
            dir.join("Bey County.SBD.csv")
        );
        assert_eq!(
            as_export(dir.join(".Bey County.sbd.lock"), "csv").unwrap(),
            dir.join(".Bey County.sbd.lock.csv")
        );
        for kept in ["Bey County shot list.csv", "Bey County shot list.CSV"] {
            assert_eq!(as_export(dir.join(kept), "csv").unwrap(), dir.join(kept));
        }
        // A name typed without an extension, as GTK returns it.
        assert_eq!(
            as_export(dir.join("shots"), "csv").unwrap(),
            dir.join("shots.csv")
        );
        // Nobody was asked about replacing the name with the extension added, so a file there stays.
        fs::write(&csv, b"kept").unwrap();
        assert!(as_export(project.clone(), "csv")
            .unwrap_err()
            .contains("there already"));

        // The whole way through: the remembered path is the CSV, and the project is untouched.
        let chosen = Chosen::default();
        fs::remove_file(&csv).unwrap();
        remember(&chosen.files, &as_export(project.clone(), "csv").unwrap());
        assert!(target_of(&chosen, &header(&project, None)).is_err());
        let target = target_of(&chosen, &header(&csv, None)).unwrap();
        write_to(&target, b"Scene,Shot\r\n").unwrap();
        assert_eq!(fs::read(&project).unwrap(), b"SQLite format 3\0");
        assert!(EXTENSIONS.iter().all(|e| !["sbd", "lock"].contains(e)));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn a_save_dialog_pick_of_a_stream_is_refused() {
        let dir = temp("stream");
        assert!(as_export(dir.join("Bey County.sbd:x.csv"), "csv").is_err());
        assert!(as_export(dir.join("Bey County 11:04.csv"), "csv").is_err());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_colon_in_a_save_dialog_pick_is_a_plain_letter_off_windows() {
        let dir = temp("colon");
        let picked = dir.join("Bey County 11:04.csv");
        assert_eq!(as_export(picked.clone(), "csv").unwrap(), picked);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_link_in_the_folder_is_never_followed() {
        let dir = temp("link");
        let outside = dir.join("outside.png");
        fs::write(&outside, [9]).unwrap();
        let made = new_folder(&dir, "frames").unwrap();
        std::os::unix::fs::symlink(&outside, made.join("SC004_4A.png")).unwrap();
        assert!(write_to(&Target::New(made.join("SC004_4A.png")), &[1]).is_err());
        assert_eq!(fs::read(&outside).unwrap(), [9]);
        fs::remove_dir_all(&dir).unwrap();
    }

    /// What is in `dir`, by name, sorted.
    fn names_in(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn a_chosen_file_is_replaced_only_once_the_new_one_is_whole() {
        let dir = temp("replace");
        let pdf = dir.join("Bey County storyboard.pdf");
        fs::write(&pdf, b"%PDF old").unwrap();

        // Half the new PDF goes out, then the disk is full: the old one is still there, and nothing else is.
        let failed = replace(&pdf, |file| {
            file.write_all(b"%PDF new, half")?;
            Err(std::io::Error::other("disk full"))
        });
        assert!(failed.unwrap_err().contains("disk full"));
        assert_eq!(fs::read(&pdf).unwrap(), b"%PDF old");
        assert_eq!(names_in(&dir), ["Bey County storyboard.pdf"]);

        // A file already at the first temporary name is someone else's: left as it was, the next name is used.
        let taken = dir.join(format!(
            ".Bey County storyboard.pdf.{}-1.part",
            std::process::id()
        ));
        fs::write(&taken, b"not ours").unwrap();
        let chosen = Chosen::default();
        remember(&chosen.files, &pdf);
        let target = target_of(&chosen, &header(&pdf, None)).unwrap();
        write_to(&target, b"%PDF new").unwrap();
        assert_eq!(fs::read(&pdf).unwrap(), b"%PDF new");
        assert_eq!(fs::read(&taken).unwrap(), b"not ours");
        fs::remove_file(&taken).unwrap();
        assert_eq!(names_in(&dir), ["Bey County storyboard.pdf"]);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_link_at_the_temporary_name_is_never_followed() {
        let dir = temp("replace-link");
        let outside = dir.join("outside.pdf");
        fs::write(&outside, b"kept").unwrap();
        let pdf = dir.join("Bey County storyboard.pdf");
        let link = dir.join(format!(
            ".Bey County storyboard.pdf.{}-1.part",
            std::process::id()
        ));
        std::os::unix::fs::symlink(&outside, &link).unwrap();
        replace(&pdf, |file| file.write_all(b"%PDF new")).unwrap();
        assert_eq!(fs::read(&pdf).unwrap(), b"%PDF new");
        assert_eq!(fs::read(&outside).unwrap(), b"kept");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_malformed_body_is_refused() {
        let good = br#"{"path":"/x","name":"SC004_4A.png"}"#;
        let whole = body(good, &[1, 2, 3]);
        let (parsed, bytes) = split_body(&whole).unwrap();
        assert_eq!(parsed.name.as_deref(), Some("SC004_4A.png"));
        assert_eq!(bytes, [1, 2, 3]);

        let mut long = body(good, &[]);
        long[..4].copy_from_slice(&(good.len() as u32 + 1).to_be_bytes());
        let mut huge = body(good, &[]);
        huge[..4].copy_from_slice(&u32::MAX.to_be_bytes());
        for bad in [
            Vec::new(),
            vec![0, 0],
            long,
            huge,
            body(b"not json", &[1]),
            body(br#"{"name":"SC004_4A.png"}"#, &[1]),
        ] {
            assert!(split_body(&bad).is_err(), "{bad:?}");
        }
    }

    use crate::mark::{
        has_mark, refusing, stray_making, with_writer, APPLIES, REFUSED_HERE, TAKEN_HERE,
    };

    #[test]
    fn a_saved_copy_of_a_stored_file_is_marked_and_the_apps_own_export_is_not() {
        let dir = temp("mark-copy");
        let copy = dir.join("Harbor Lights contract.docx");
        let chosen = Chosen::default();
        remember(&chosen.files, &copy);
        let target = target_of(&chosen, &header(&copy, None)).unwrap();
        assert_eq!(write_marked(&target, b"stored bytes"), Ok(TAKEN_HERE));
        assert_eq!(fs::read(&copy).unwrap(), b"stored bytes");
        assert_eq!(has_mark(&copy), APPLIES);

        let own = dir.join("Harbor Lights storyboard.pdf");
        remember(&chosen.files, &own);
        let target = target_of(&chosen, &header(&own, None)).unwrap();
        write_to(&target, b"%PDF own").unwrap();
        assert!(!has_mark(&own));
        assert_eq!(
            names_in(&dir),
            [
                "Harbor Lights contract.docx",
                "Harbor Lights storyboard.pdf"
            ]
        );
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_copy_over_a_file_already_there_is_marked_and_a_failed_one_leaves_the_old_file() {
        let dir = temp("mark-over");
        let pdf = dir.join("Harbor Lights sheet.pdf");
        fs::write(&pdf, b"%PDF old").unwrap();
        let failed = replace_marked(&pdf, |file| {
            file.write_all(b"%PDF new, half")?;
            Err(std::io::Error::other("disk full"))
        });
        assert!(failed.unwrap_err().contains("disk full"));
        assert_eq!(fs::read(&pdf).unwrap(), b"%PDF old");
        assert!(!has_mark(&pdf));
        assert_eq!(names_in(&dir), ["Harbor Lights sheet.pdf"]);
        assert_eq!(
            replace_marked(&pdf, |file| file.write_all(b"%PDF new")),
            Ok(TAKEN_HERE)
        );
        assert_eq!(fs::read(&pdf).unwrap(), b"%PDF new");
        assert_eq!(has_mark(&pdf), APPLIES);
        assert_eq!(names_in(&dir), ["Harbor Lights sheet.pdf"]);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_drive_that_cant_hold_the_mark_still_gets_the_whole_copy() {
        let dir = temp("mark-refused");
        let pdf = dir.join("Harbor Lights sheet.pdf");
        for writer in [refusing as crate::mark::Writer, stray_making] {
            let answer = with_writer(writer, || {
                replace_marked(&pdf, |file| file.write_all(b"%PDF whole"))
            });
            assert_eq!(answer, Ok(REFUSED_HERE));
            assert_eq!(fs::read(&pdf).unwrap(), b"%PDF whole");
            assert!(!has_mark(&pdf));
            // No stray: neither the temporary file nor a mark made into a file of its own.
            assert_eq!(names_in(&dir), ["Harbor Lights sheet.pdf"]);
        }
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_new_file_in_a_folder_made_for_it_is_marked_before_it_holds_anything() {
        let dir = temp("mark-new");
        let file = dir.join("Harbor Lights notes.md");
        assert_eq!(
            write_marked(&Target::New(file.clone()), b"notes"),
            Ok(TAKEN_HERE)
        );
        assert_eq!(fs::read(&file).unwrap(), b"notes");
        assert_eq!(has_mark(&file), APPLIES);
        // Never over a file there.
        assert!(write_marked(&Target::New(file.clone()), b"again").is_err());
        assert_eq!(fs::read(&file).unwrap(), b"notes");
        fs::remove_dir_all(&dir).unwrap();
    }

    /// A page's head as the app writes it (markup.ts, `documentText`), with `lang` and a hash of 44 characters.
    pub(super) fn page_head(lang: &str, hash: &str) -> Vec<u8> {
        format!(
            "<!doctype html>\n<html lang=\"{lang}\">\n<head>\n<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; img-src data:; font-src data:; style-src 'sha256-{hash}'; base-uri 'none'; form-action 'none'\">\n<meta charset=\"utf-8\">\n<meta http-equiv=\"x-dns-prefetch-control\" content=\"off\">\n<meta name=\"robots\" content=\"noindex, nofollow, noarchive\">\n<meta name=\"referrer\" content=\"no-referrer\">\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n<link rel=\"icon\" type=\"image/png\" href=\"data:image/png;base64,iVBORw0KGgo=\">\n<title>Harbor Lights</title>\n<style>body{{margin:0}}</style>\n</head>\n{PAGE_BODY}</html>\n"
        )
        .into_bytes()
    }

    /// A body as the page's writer makes one: elements whose names start like some refused ones (`<fo…`, `<li…`), and
    /// typed text that was escaped.
    const PAGE_BODY: &str = "<body><header><h1>Harbor Lights</h1></header><main><section><ul><li>Pier 9<br>9 Harbor Walk</li></ul><figure><img src=\"data:image/jpeg;base64,/9j/\" alt=\"1A\"></figure><p>&lt;meta http-equiv=&quot;refresh&quot;&gt; &lt;LINK rel=preconnect&gt;</p></section></main><footer><p>Made with Storiiboard</p></footer></body>\n";

    /// The real head with `inserted` put right after the icon's opening, in the body, or as the last bytes.
    fn with_inserted(inserted: &str) -> [Vec<u8>; 3] {
        let page = String::from_utf8(page_head("en", HASH)).unwrap();
        let icon = "base64,";
        let after_icon = page.find(icon).unwrap() + icon.len();
        let in_body = page.find("<main>").unwrap();
        [
            format!("{}{inserted}{}", &page[..after_icon], &page[after_icon..]).into_bytes(),
            format!("{}{inserted}{}", &page[..in_body], &page[in_body..]).into_bytes(),
            format!("{page}{inserted}").into_bytes(),
        ]
    }

    #[test]
    fn an_own_page_holds_no_element_its_writer_never_makes_after_the_icon() {
        assert!(is_own_page(&page_head("en", HASH)));
        for name in [
            "meta", "link", "script", "base", "iframe", "frame", "object", "embed", "form",
        ] {
            let mixed: String = name
                .chars()
                .enumerate()
                .map(|(i, c)| {
                    if i % 2 == 0 {
                        c.to_ascii_uppercase()
                    } else {
                        c
                    }
                })
                .collect();
            for spelled in [name.to_owned(), name.to_ascii_uppercase(), mixed] {
                for bytes in with_inserted(&format!("<{spelled} x>")) {
                    assert!(!is_own_page(&bytes), "<{spelled}");
                }
                // As the very last bytes, with nothing after the name.
                let mut last = page_head("en", HASH);
                last.extend_from_slice(format!("<{spelled}").as_bytes());
                assert!(!is_own_page(&last), "<{spelled} last");
            }
        }
        // What the writer does make passes, `<fo…` and `<li…` included; so does a lone `<` at the end.
        for fine in ["<main>", "<li>", "<br>", "<figure>", "<footer>", "<b", "<"] {
            for bytes in with_inserted(fine) {
                assert!(is_own_page(&bytes), "{fine}");
            }
        }
        // The lines before the icon are word for word: one changed, or one more, is not the app's page.
        let page = String::from_utf8(page_head("en", HASH)).unwrap();
        for changed in [
            page.replace("content=\"off\"", "content=\"on\""),
            page.replace("noindex, nofollow, noarchive", "noindex"),
            page.replace(
                "<meta name=\"referrer\" content=\"no-referrer\">\n",
                "<meta name=\"referrer\" content=\"no-referrer\">\n<meta http-equiv=\"refresh\" content=\"0;url=https://evil.example\">\n",
            ),
            page.replace("<link rel=\"icon\"", "<link rel=\"preconnect\""),
        ] {
            assert!(!is_own_page(changed.as_bytes()), "{changed}");
        }
    }

    #[test]
    fn a_page_of_fifty_megabytes_is_read_in_one_pass() {
        let mut page = page_head("en", HASH);
        let tail = page.split_off(page.len() - "</html>\n".len());
        let row = b"<li>Pier 9 &lt;meta&gt;<br>9 Harbor Walk</li><figure><img src=\"data:image/jpeg;base64,/9j/4AAQ\" alt=\"1A\"></figure>";
        while page.len() < 50 * 1024 * 1024 {
            page.extend_from_slice(row);
        }
        page.extend_from_slice(&tail);
        assert!(is_own_page(&page));
        page.extend_from_slice(b"<Meta http-equiv=refresh>");
        assert!(!is_own_page(&page));
    }

    pub(super) const HASH: &str = "n4bQgYhMfWWaL+qgxVrQFaO/TxsrC4Is0V1sFbDwCgg=";

    #[test]
    fn a_page_is_named_only_when_asked_for_as_one() {
        assert!(plain_page_name("Harbor Lights.html"));
        assert!(plain_page_name("Harbor Lights day 2.HTML"));
        for bad in [
            "Harbor Lights.htm",
            "Harbor Lights.html.exe",
            "a/b.html",
            ".html",
            "D:x.html",
            "x.svg",
            "x.xhtml",
            "",
        ] {
            assert!(!plain_page_name(bad), "{bad}");
        }
        // Without `page`, as before: no page name is one an export or a copy can have, and a folder of files never
        // takes one.
        assert!(!plain_save_name("page.html"));
        assert!(!plain_name("page.html"));
        assert!(!is_copy_kind(Path::new("page.html")));
    }

    #[test]
    fn a_pages_head_is_checked_word_for_word() {
        assert!(is_own_page(&page_head("en", HASH)));
        assert!(is_own_page(&page_head("es", HASH)));
        assert!(is_own_page(&page_head("pt-BR", HASH)));
        let bad: Vec<Vec<u8>> = vec![
            page_head("e", HASH),
            page_head("english", HASH),
            page_head("e\"n", HASH),
            page_head("en", &HASH[1..]),
            page_head("en", &format!("{HASH}A")),
            page_head("en", &HASH.replace('+', "<")),
            page_head("en", &format!("{}'; script-src *; x", &HASH[..36])),
            String::from_utf8(page_head("en", HASH))
                .unwrap()
                .replace("'none'; form", "'self'; form")
                .into_bytes(),
            String::from_utf8(page_head("en", HASH))
                .unwrap()
                .replace("<!doctype html>", "<!DOCTYPE html>")
                .into_bytes(),
            String::from_utf8(page_head("en", HASH))
                .unwrap()
                .replace("<meta charset=\"utf-8\">", "<meta charset=\"utf-7\">")
                .into_bytes(),
            [b"\xEF\xBB\xBF".as_slice(), &page_head("en", HASH)].concat(),
            [
                b"<script>alert(1)</script>".as_slice(),
                &page_head("en", HASH),
            ]
            .concat(),
            page_head("en", HASH)[..40].to_vec(),
            Vec::new(),
        ];
        for bytes in bad {
            assert!(!is_own_page(&bytes), "{}", String::from_utf8_lossy(&bytes));
        }
    }

    #[test]
    fn a_write_to_a_page_is_refused_unless_it_is_the_apps_own_page() {
        let page = |path: &str, name: Option<&str>| WriteHeader {
            path: path.to_owned(),
            name: name.map(str::to_owned),
            folder: None,
            action: None,
            token: None,
        };
        let head = page_head("en", HASH);
        assert_eq!(
            refuse_page(&page("/x/Harbor Lights.html", None), true, &head),
            Ok(())
        );
        assert_eq!(
            refuse_page(&page("/x/Harbor Lights.html", None), false, &head),
            Err(PAGE_NOT_OWN.to_owned())
        );
        assert_eq!(
            refuse_page(
                &page("/x/Harbor Lights.HTML", None),
                true,
                b"<html><script>x</script>"
            ),
            Err(PAGE_NOT_OWN.to_owned())
        );
        // Anything else is as before.
        assert_eq!(
            refuse_page(&page("/x/Harbor Lights.csv", None), false, b"a,b"),
            Ok(())
        );
    }
}
