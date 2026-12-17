//! Opening outside the app (3.12; Kevin, Nov 9): a web link in the browser, and a PDF attachment in the computer's PDF
//! reader, through Tauri's opener plugin, and one thing more (below). The page is given no opener permission
//! (capabilities/default.json), so these commands are the only way to it:
//! - `open_link` takes only an http or https address;
//! - `open_pdf` takes a PDF the project holds, by its SHA-256: Rust reads its bytes from the open .sbd itself, checks
//!   they are a PDF, writes a read-only copy named `<name>.pdf` into a folder of the app's own, and opens that copy.
//!   The page never names a path, so it can't have anything else opened, an executable least of all;
//! - `original_shown` and `reveal_original` (5.9; Kevin, Nov 11) show a board picture's recorded original in its folder,
//!   selected, in Finder or Explorer: the opener's reveal only, never an open, and only when the file exists. The page
//!   names the picture's media record and its SHA-256; the path comes from that record in the open .sbd
//!   (src-tauri/src/originals.rs, with its path rules), the file is looked at by its metadata and name alone (never
//!   opened or read, so an online-only file isn't downloaded; whether macOS prompts for a protected folder is checked by
//!   hand), only a picture's name is let through, and no error here holds a path or a file name;
//! - `beside_shown` and `reveal_beside` (Kevin, Dec 13) do the same for a file Assets keeps beside the project (D.7 part
//!   3b), by the opener's reveal only, never an open. The page names the project's handle and the record's id, nothing
//!   else: Rust reads the record itself (a live `file` with no stored `file`), and shows only a file inside the project's
//!   own folder by a relative path (no `..`, no absolute, drive or UNC form, no backslash, no 8.3 short name or device's
//!   name in any part, no folder named like a program), named as Save a copy can give back, with no link or junction on
//!   the way or as the file, checked just before the reveal (sbd.rs's `no_link_below`, `links_inside`'s own walk), and a
//!   plain file there now by its metadata alone. A beside file anywhere else is never shown, even one this computer
//!   reaches. The reveal checks it all again, and every refusal has one message. `beside_shown` takes a list of record
//!   ids (at most 2,000) and reads their records once;
//! - every reveal goes through one function, `reveal`: on Windows the opener's reveal falls back to opening the parent
//!   folder with its default verb when Explorer can't find the item, so a parent named like a program (`Tools.exe`,
//!   `STARTS_BY_ITSELF`) is refused, on every system, before the plugin is asked;
//! - `show_backups` (B5, 6.15), behind sbd.rs's `sbd_show_backups`: the open project's own backups folder, shown
//!   selected in its parent folder in Finder, Explorer or the Linux file manager: the opener's reveal, never an open,
//!   through `reveal` as the others. The page names only the open project's handle; the folder is the one sbd.rs keeps for it,
//!   shown only when it is that project's backups folder (`Backups` next to it, or its own under the app's local backups
//!   folder). A `Backups` that is a link or a Windows junction to a folder elsewhere (backups moved to another disk,
//!   which they still write through) is followed, and the folder it resolves to is shown, as long as that is a folder.

use std::{
    fs,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use reqwest::Url;
use serde_json::Value as Json;
use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_opener::OpenerExt;

use crate::{
    originals::{self, Pointers},
    sbd::{on_files, OpenFiles, BESIDE_KIND},
};

const NOT_A_LINK: &str = "Storiiboard opens only web links (http or https).";
const NOT_A_PDF: &str = "That attachment isn't a PDF, so Storiiboard won't open it.";
const PDF_GONE: &str = "That PDF isn't in this project any more.";
const ORIGINAL_GONE: &str = "That picture's original isn't where it was.";
const COULD_NOT_OPEN: &str = "Storiiboard couldn't open it. Save a copy and open that instead.";
const BACKUPS_NOT_SHOWN: &str = "Storiiboard couldn't show this project's backups folder.";
const BESIDE_NOT_SHOWN: &str = "Storiiboard can't show that file in its folder.";

/// The longest link opened: longer is no address a person typed.
const MAX_LINK: usize = 2048;
/// Copies opened longer ago than this are tidied away as the app starts and whenever a PDF is opened.
const KEEP_OPENED: Duration = Duration::from_secs(24 * 60 * 60);
/// The folder the copies go in, inside the app's cache folder, and the start of each copy's own folder in it.
const OPENED: &str = "Opened PDFs";
const COPY_PREFIX: &str = "sbd-";

/// A web address that may be opened: http or https, with a host, and no name or password in it.
fn web_link(text: &str) -> Option<Url> {
    let text = text.trim();
    if text.len() > MAX_LINK {
        return None;
    }
    let url = Url::parse(text).ok()?;
    (matches!(url.scheme(), "http" | "https")
        && url.host_str().is_some_and(|host| !host.is_empty())
        && url.username().is_empty()
        && url.password().is_none())
    .then_some(url)
}

/// Opens a web link in the browser.
#[tauri::command]
pub async fn open_link<R: Runtime>(app: AppHandle<R>, url: String) -> Result<(), String> {
    let url = web_link(&url).ok_or_else(|| NOT_A_LINK.to_owned())?;
    app.opener()
        .open_url(url.as_str(), None::<&str>)
        .map_err(|_| COULD_NOT_OPEN.to_owned())
}

/// Names Windows keeps for devices: a file can't be called one, whatever follows the dot.
const DEVICE_NAMES: &[&str] = &[
    "con",
    "prn",
    "aux",
    "nul",
    "conin$",
    "conout$",
    "com0",
    "com1",
    "com2",
    "com3",
    "com4",
    "com5",
    "com6",
    "com7",
    "com8",
    "com9",
    "com\u{b9}",
    "com\u{b2}",
    "com\u{b3}",
    "lpt0",
    "lpt1",
    "lpt2",
    "lpt3",
    "lpt4",
    "lpt5",
    "lpt6",
    "lpt7",
    "lpt8",
    "lpt9",
    "lpt\u{b9}",
    "lpt\u{b2}",
    "lpt\u{b3}",
];

/// The longest name before `.pdf`, in UTF-16 units (as Windows counts): well inside its path limit with the folder.
const MAX_STEM: usize = 100;

/// Characters a file name never keeps: folders, drives, streams (`:`), wildcards and quotes; control characters; and
/// the invisible ones that change how a name reads (bidi overrides such as U+202E, which can make `fdp.exe` look like
/// a PDF's name, zero-width characters, the byte-order mark).
fn unsafe_in_name(c: char) -> bool {
    c.is_control()
        || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
        || matches!(c, '\u{200B}'..='\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2060}'..='\u{2069}' | '\u{FEFF}' | '\u{061C}')
}

/// The copy's file name: the attachment's name made plain (no folder, drive, control, invisible or reserved
/// character, no dot at the start), ending in exactly one `.pdf`; `attachment.pdf` when nothing usable is left.
fn copy_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| if unsafe_in_name(c) { '_' } else { c })
        .collect();
    let stem = without_pdf(cleaned.trim());
    // No dot at the start (a hidden file on a Mac), however it's spaced.
    let stem = stem.trim_start_matches(|c: char| c == '.' || c.is_whitespace());
    let mut kept = String::new();
    let mut units = 0;
    for c in stem.chars() {
        units += c.len_utf16();
        if units > MAX_STEM {
            break;
        }
        kept.push(c);
    }
    // Cut short, it may end in .pdf again; and Windows drops a name's trailing dots and spaces, which would leave it
    // without its .pdf.
    let stem = without_pdf(&kept);
    let stem = stem.trim_end_matches(|c: char| c == '.' || c.is_whitespace());
    let base = stem.split('.').next().unwrap_or("").trim().to_lowercase();
    if stem.is_empty() || DEVICE_NAMES.contains(&base.as_str()) {
        return "attachment.pdf".to_owned();
    }
    format!("{stem}.pdf")
}

/// A name without any `.pdf` endings (and the spaces before them), so the copy's own is its only one.
fn without_pdf(name: &str) -> String {
    let mut stem = name.trim_end().to_owned();
    while stem.to_ascii_lowercase().ends_with(".pdf") {
        stem.truncate(stem.len() - 4);
        stem = stem.trim_end().to_owned();
    }
    stem
}

fn is_sha256(text: &str) -> bool {
    text.len() == 64 && text.bytes().all(|b| b.is_ascii_hexdigit())
}

/// Takes away copies opened more than a day ago; only folders this module made, and only inside its own folder.
fn tidy(folder: &Path, now: SystemTime) {
    let Ok(entries) = fs::read_dir(folder) else {
        return;
    };
    for entry in entries.flatten() {
        let ours = entry.file_name().to_string_lossy().starts_with(COPY_PREFIX);
        let is_folder = entry.file_type().is_ok_and(|kind| kind.is_dir());
        let old = entry
            .metadata()
            .and_then(|meta| meta.modified())
            .is_ok_and(|at| now.duration_since(at).unwrap_or_default() > KEEP_OPENED);
        if ours && is_folder && old {
            // The copies are read-only, which Windows won't delete: writable again first (elsewhere a folder's own
            // permission is what counts, so the copies are left as they are).
            #[cfg(windows)]
            if let Ok(inside) = fs::read_dir(entry.path()) {
                for file in inside.flatten() {
                    if let Ok(meta) = file.metadata() {
                        let mut permissions = meta.permissions();
                        #[allow(clippy::permissions_set_readonly_false)]
                        permissions.set_readonly(false);
                        let _ = fs::set_permissions(file.path(), permissions);
                    }
                }
            }
            let _ = fs::remove_dir_all(entry.path());
        }
    }
}

/// Writes the copy into a folder of its own (so two PDFs of one name never meet) and makes it read-only, since a
/// change made there would never reach the project. Returns its path.
fn write_copy(folder: &Path, name: &str, bytes: &[u8]) -> Result<PathBuf, String> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let own = folder.join(format!(
        "{COPY_PREFIX}{stamp}-{}",
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    fs::create_dir_all(&own).map_err(|_| COULD_NOT_OPEN.to_owned())?;
    let path = own.join(copy_name(name));
    fs::write(&path, bytes).map_err(|_| COULD_NOT_OPEN.to_owned())?;
    // Marked as from the internet, as a download would be: a PDF from someone else's project then opens in the
    // reader's protected view. Best effort; the copy opens either way.
    #[cfg(windows)]
    {
        let mut stream = path.clone().into_os_string();
        stream.push(":Zone.Identifier");
        let _ = fs::write(stream, "[ZoneTransfer]\r\nZoneId=3\r\n");
    }
    if let Ok(meta) = fs::metadata(&path) {
        let mut permissions = meta.permissions();
        permissions.set_readonly(true);
        let _ = fs::set_permissions(&path, permissions);
    }
    Ok(path)
}

/// Where the copies go: a folder of the app's own, in its cache folder.
fn opened_folder<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_cache_dir()
        .map_err(|_| COULD_NOT_OPEN.to_owned())?
        .join(OPENED))
}

/// Tidies the copies once as the app starts too, so one opened once doesn't stay for good.
pub(crate) fn tidy_at_start<R: Runtime>(app: &AppHandle<R>) {
    if let Ok(folder) = opened_folder(app) {
        tidy(&folder, SystemTime::now());
    }
}

/// The copy to open, from the bytes the project holds under the hash (none when it holds none): a PDF only, written
/// into `folder`, its path checked once more, as this is the one place a file is opened.
fn pdf_copy(bytes: Option<Vec<u8>>, folder: &Path, name: &str) -> Result<PathBuf, String> {
    let bytes = bytes.ok_or_else(|| PDF_GONE.to_owned())?;
    if !bytes.starts_with(b"%PDF-") {
        return Err(NOT_A_PDF.to_owned());
    }
    tidy(folder, SystemTime::now());
    let path = write_copy(folder, name, &bytes)?;
    if !path.starts_with(folder) || path.extension().and_then(|e| e.to_str()) != Some("pdf") {
        return Err(COULD_NOT_OPEN.to_owned());
    }
    Ok(path)
}

/// Opens a PDF the open project holds, by its SHA-256, in the computer's PDF reader, as a read-only copy.
#[tauri::command]
pub async fn open_pdf<R: Runtime>(
    app: AppHandle<R>,
    handle: u32,
    sha256: String,
    name: String,
) -> Result<(), String> {
    if !is_sha256(&sha256) {
        return Err(PDF_GONE.to_owned());
    }
    let bytes = on_files(app.clone(), move |files| {
        files.with(handle, |file| {
            file.read_blob(
                "SELECT bytes FROM media_files WHERE sha256 = ?",
                &[Json::String(sha256.to_ascii_lowercase())],
            )
        })
    })
    .await
    .map_err(|_| COULD_NOT_OPEN.to_owned())??;
    let path = pdf_copy(bytes, &opened_folder(&app)?, &name)?;
    app.opener()
        .open_path(path.to_string_lossy(), None::<&str>)
        .map_err(|_| COULD_NOT_OPEN.to_owned())
}

/// Endings Windows starts or opens by itself when a name carrying one is opened with its default verb: programs,
/// scripts, installers, shortcuts and shell links, and the shell's own files. The opener's reveal, on Windows, falls
/// back to opening the PARENT folder that way when Explorer can't find the item (tauri-plugin-opener 2.7.2), so a
/// folder named `Tools.exe`, swapped for a program between our look and that call, would run. A folder named so is
/// never revealed into, on every system alike (so the tests run everywhere).
const STARTS_BY_ITSELF: &[&str] = &[
    "exe",
    "com",
    "bat",
    "cmd",
    "scr",
    "pif",
    "cpl",
    "msi",
    "msp",
    "mst",
    "lnk",
    "url",
    "appref-ms",
    "application",
    "jar",
    "js",
    "jse",
    "vbs",
    "vbe",
    "wsf",
    "wsh",
    "hta",
    "ps1",
    "psm1",
    "reg",
    "inf",
    "scf",
    "msc",
    "gadget",
    "library-ms",
    "search-ms",
    "searchconnector-ms",
    "settingcontent-ms",
];

/// A name as Windows reads it: trailing dots and spaces dropped, any case.
fn as_windows_reads(name: &str) -> String {
    name.trim_end_matches(['.', ' ']).to_lowercase()
}

/// Whether Windows would start or open something named `name` by itself: it ends in one of `STARTS_BY_ITSELF`, or in
/// `.{…}` (a shell class id, which makes a folder a shell object). `v1.2` or `Shoot 2026.11` is a plain name.
fn names_a_program(name: &str) -> bool {
    let name = as_windows_reads(name);
    match name.rsplit_once('.') {
        Some((_, ending)) => {
            STARTS_BY_ITSELF.contains(&ending) || (ending.starts_with('{') && ending.ends_with('}'))
        }
        None => false,
    }
}

/// Whether `name` is one Windows reads otherwise than it is written, held to on every system: an 8.3 short name (`~`
/// and a digit, which can stand for another, longer name) or a device's name, with or without an ending.
fn names_otherwise(name: &str) -> bool {
    let short = name
        .char_indices()
        .any(|(i, c)| c == '~' && name[i + 1..].starts_with(|next: char| next.is_ascii_digit()));
    let device = as_windows_reads(name.split('.').next().unwrap_or_default());
    short || DEVICE_NAMES.contains(&device.as_str())
}

/// The path, when the opener's reveal may be asked to show it: its parent folder's own name isn't one Windows would
/// start (`names_a_program`). `refusal` is the reveal's own words. Everything before the plugin call, so the tests can
/// reach it.
fn revealable(path: PathBuf, refusal: &str) -> Result<PathBuf, String> {
    let parent_named = path
        .parent()
        .and_then(Path::file_name)
        .is_some_and(|name| names_a_program(&name.to_string_lossy()));
    if parent_named {
        return Err(refusal.to_owned());
    }
    Ok(path)
}

/// The one place the opener's reveal is called (a test holds every other file and function to that): shows `path`
/// selected in its folder, or answers `refusal` when its parent is named like a program, or when the reveal fails.
fn reveal<R: Runtime>(app: &AppHandle<R>, path: PathBuf, refusal: &str) -> Result<(), String> {
    let path = revealable(path, refusal)?;
    app.opener()
        .reveal_item_in_dir(path)
        .map_err(|_| refusal.to_owned())
}

/// The path to show for a picture's pointer: a plain file that is there now, refused or missing alike with one message
/// whatever the reason. Everything before the plugin call, so the tests can reach it.
fn original_to_show(found: Option<Pointers>) -> Result<PathBuf, String> {
    match found.map(|found| originals::existing_path(&found)) {
        Some(Ok(Some(path))) => Ok(path),
        _ => Err(ORIGINAL_GONE.to_owned()),
    }
}

/// Whether the picture's recorded original can be shown in its folder now (false for anything else, a refusal included).
/// `record_id` is the picture's own `media` record: only that one's recorded path is looked at.
#[tauri::command]
pub async fn original_shown<R: Runtime>(
    app: AppHandle<R>,
    handle: u32,
    record_id: String,
    sha256: String,
) -> Result<bool, String> {
    // Only the lookup under the lock; the disk is asked once it is let go, all off the async runtime.
    on_files(app, move |files| {
        files
            .with(handle, |file| {
                originals::record_pointer(file, &record_id, &sha256)
            })
            .is_ok_and(|found| {
                original_to_show(found)
                    .and_then(|path| revealable(path, ORIGINAL_GONE))
                    .is_ok()
            })
    })
    .await
    .map_err(|_| COULD_NOT_OPEN.to_owned())
}

/// Shows the picture's recorded original in its folder, selected: the opener's reveal, never an open.
#[tauri::command]
pub async fn reveal_original<R: Runtime>(
    app: AppHandle<R>,
    handle: u32,
    record_id: String,
    sha256: String,
) -> Result<(), String> {
    let revealing = app.clone();
    on_files(app, move |files| {
        let found = files
            .with(handle, |file| {
                originals::record_pointer(file, &record_id, &sha256)
            })
            .map_err(|_| ORIGINAL_GONE.to_owned())?;
        let path = original_to_show(found)?;
        reveal(&revealing, path, ORIGINAL_GONE)
    })
    .await
    .map_err(|_| COULD_NOT_OPEN.to_owned())?
}

/// The parts of a beside file's stored path when it stays inside the project's folder: relative, `/` between parts, no
/// empty, `.` or `..` part, and no backslash or colon anywhere (so no drive, UNC, `\\?\`, stream or Windows-only form on
/// any system). Path text alone: the disk is not asked.
fn beside_parts(stored: &str) -> Option<Vec<&str>> {
    if stored.is_empty() || stored.starts_with('/') || stored.contains(['\\', ':', '\0']) {
        return None;
    }
    let parts: Vec<&str> = stored.split('/').collect();
    if parts
        .iter()
        .any(|part| part.is_empty() || *part == "." || *part == "..")
    {
        return None;
    }
    Some(parts)
}

/// The most record ids `beside_shown` takes in one ask: more is refused whole (the page asks in lists this long).
const MAX_SHOWN_ASKED: usize = 2000;

/// The project's folder, and the stored path of each asked record (None for one that isn't a live beside file).
type BesideRecords = (PathBuf, Vec<Option<String>>);

/// The stored path of each of `record_ids` (same order) that is a live beside file record of the open project
/// `handle`, None for any other, and the project's folder: one hold of the file and one query, however many are asked.
/// None for a project with no folder to read against.
fn beside_records(
    files: &OpenFiles,
    handle: u32,
    record_ids: &[String],
) -> Result<Option<BesideRecords>, String> {
    files.with(handle, |file| {
        let Some(folder) = file.folder().map(Path::to_path_buf) else {
            return Ok(None);
        };
        let asked = Json::Array(record_ids.iter().cloned().map(Json::String).collect());
        let rows = file.query(
            &format!(
                "SELECT id, json_extract(props, '$.source_path') AS path FROM records
                  WHERE id IN (SELECT value FROM json_each(?)) AND type = 'media' AND trashed_at IS NULL
                  AND {BESIDE_KIND}"
            ),
            &[Json::String(asked.to_string())],
        )?;
        let stored: std::collections::HashMap<String, String> = rows
            .into_iter()
            .filter_map(|row| match (row.get("id"), row.get("path")) {
                (Some(Json::String(id)), Some(Json::String(path))) => Some((id.clone(), path.clone())),
                _ => None,
            })
            .collect();
        Ok(Some((
            folder,
            record_ids.iter().map(|id| stored.get(id).cloned()).collect(),
        )))
    })
}

/// The path to show for a beside file record's stored path inside the project's `folder`, or None. Path text first:
/// relative (`beside_parts`), no part Windows reads otherwise (an 8.3 short name, a device's name), no folder on the
/// way named like a program (`names_a_program`, as the reveal holds its parent to), a kind Save a copy can give back
/// (as a beside file is reached, video.rs's `Linked::Beside`: never a program). Then the disk, inside the folder only:
/// no link or junction from the folder down, the file's own name included (sbd.rs's `no_link_below`, `links_inside`'s
/// own walk), and a plain file there now by its metadata alone (nothing read, so a file online only isn't downloaded).
fn beside_path(folder: &Path, stored: &str) -> Option<PathBuf> {
    let parts = beside_parts(stored)?;
    let (_, folders) = parts.split_last()?;
    if parts.iter().any(|part| names_otherwise(part))
        || folders.iter().any(|part| names_a_program(part))
    {
        return None;
    }
    let mut path = folder.to_path_buf();
    for part in &parts {
        path.push(part);
    }
    if !crate::export::is_copy_kind(&path) {
        return None;
    }
    if !crate::sbd::no_link_below(folder, &path).unwrap_or(false) {
        return None;
    }
    match fs::symlink_metadata(&path) {
        Ok(meta) if meta.is_file() && !meta.file_type().is_symlink() => Some(path),
        _ => None,
    }
}

/// The path to show for each of `record_ids` of the open project `handle` (same order), or the one refusal whatever
/// the reason. The records are read once, under one hold of the file's lock, and the disk asked only after, path by
/// path (`beside_path`). A handle that isn't open refuses every one; more than `MAX_SHOWN_ASKED` ids is refused whole.
/// Everything before the plugin call, so the tests can reach it.
fn beside_to_show_all(
    files: &OpenFiles,
    handle: u32,
    record_ids: &[String],
) -> Result<Vec<Result<PathBuf, String>>, String> {
    let refused = || BESIDE_NOT_SHOWN.to_owned();
    if record_ids.len() > MAX_SHOWN_ASKED {
        return Err(refused());
    }
    let Ok(Some((folder, stored))) = beside_records(files, handle, record_ids) else {
        return Ok(record_ids.iter().map(|_| Err(refused())).collect());
    };
    Ok(stored
        .iter()
        .map(|stored| {
            stored
                .as_deref()
                .and_then(|stored| beside_path(&folder, stored))
                .ok_or_else(refused)
        })
        .collect())
}

/// The path to show for the one beside file record `record_id` of the open project `handle`, or the one refusal.
fn beside_to_show(files: &OpenFiles, handle: u32, record_id: &str) -> Result<PathBuf, String> {
    beside_to_show_all(files, handle, &[record_id.to_owned()])?
        .pop()
        .unwrap_or_else(|| Err(BESIDE_NOT_SHOWN.to_owned()))
}

/// Whether each beside file record of `record_ids` can be shown in its folder now, in the same order (false for
/// anything else, a refusal included): one read of the records for the whole list, at most `MAX_SHOWN_ASKED` ids.
#[tauri::command]
pub async fn beside_shown<R: Runtime>(
    app: AppHandle<R>,
    handle: u32,
    record_ids: Vec<String>,
) -> Result<Vec<bool>, String> {
    on_files(app, move |files| {
        beside_to_show_all(files, handle, &record_ids)
            .map(|answers| answers.iter().map(Result::is_ok).collect())
    })
    .await
    .map_err(|_| BESIDE_NOT_SHOWN.to_owned())?
}

/// Shows the beside file in its folder, selected: the opener's reveal, never an open. `beside_shown`'s answer is never
/// trusted here: everything is checked again.
#[tauri::command]
pub async fn reveal_beside<R: Runtime>(
    app: AppHandle<R>,
    handle: u32,
    record_id: String,
) -> Result<(), String> {
    let revealing = app.clone();
    on_files(app, move |files| {
        let path = beside_to_show(files, handle, &record_id)?;
        reveal(&revealing, path, BESIDE_NOT_SHOWN)
    })
    .await
    .map_err(|_| BESIDE_NOT_SHOWN.to_owned())?
}

/// Whether `name` is a local backups folder's name for the project `stem`: `<stem> <8 hex digits>`, as sbd.rs's
/// place_backups makes it.
fn local_backups_name(stem: &str, name: &str) -> bool {
    name.strip_prefix(stem)
        .and_then(|rest| rest.strip_prefix(' '))
        .is_some_and(|key| key.len() == 8 && key.bytes().all(|b| b.is_ascii_hexdigit()))
}

/// The folder Show backups may show for the project at `project`: `dir` only when it is that project's backups folder
/// (`Backups` beside it, or its own folder directly under `local_root`), made first if no backup has been made yet,
/// resolved through any link or junction in its place (6.15 review: backups write through one) to the real folder it
/// is, which must be a folder. Everything before the plugin call, so the tests can reach it.
fn backups_folder_to_open(
    project: &Path,
    dir: &Path,
    local_root: &Path,
) -> Result<PathBuf, String> {
    let refused = || BACKUPS_NOT_SHOWN.to_owned();
    let stem = project
        .file_stem()
        .and_then(|stem| stem.to_str())
        .ok_or_else(refused)?;
    let beside = project.parent().map(|folder| folder.join("Backups"));
    let local = dir.parent() == Some(local_root)
        && dir
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| local_backups_name(stem, name));
    if !(dir.is_absolute() && (beside.as_deref() == Some(dir) || local)) {
        return Err(refused());
    }
    fs::create_dir_all(dir).map_err(|_| refused())?;
    // The folder backups really go to: a link or a junction in its place followed, as writing a backup follows it. A
    // link to a file, or to nothing, is refused.
    let resolved = fs::canonicalize(dir).map_err(|_| refused())?;
    if !resolved.is_dir() {
        return Err(refused());
    }
    Ok(resolved)
}

/// Show backups: the open project's backups folder (sbd.rs keeps where it is), shown selected in its parent folder by
/// the opener's reveal (Finder on a Mac, Explorer on Windows, the file manager's ShowItems or the desktop portal on
/// Linux), never opened, through `reveal`: refused when the folder it sits in is named like a program.
pub(crate) fn show_backups<R: Runtime>(
    app: &AppHandle<R>,
    files: &OpenFiles,
    handle: u32,
) -> Result<(), String> {
    let (project, dir) = files.with(handle, |file| {
        Ok((file.file_path().to_path_buf(), file.backups_dir()?))
    })?;
    let local_root =
        crate::sbd::local_backups_root(app).map_err(|_| BACKUPS_NOT_SHOWN.to_owned())?;
    let dir = backups_folder_to_open(&project, &dir, &local_root)?;
    // Looked at again just before: still a folder.
    if !dir.is_dir() {
        return Err(BACKUPS_NOT_SHOWN.to_owned());
    }
    reveal(app, dir, BACKUPS_NOT_SHOWN)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sbd::{SbdFile, Statement};
    use std::ops::Deref;

    const SHA: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    const JPEG: &[u8] = &[
        0xFF, 0xD8, 0xFF, 0xE0, 0, 16, b'J', b'F', b'I', b'F', 0, 1, 2, 3,
    ];

    /// A folder in the system's temp folder that goes when the test ends, a failed one too.
    struct Temp(PathBuf);
    impl Deref for Temp {
        type Target = PathBuf;
        fn deref(&self) -> &PathBuf {
            &self.0
        }
    }
    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn temp_dir(tag: &str) -> Temp {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!(
            "sbd-show-{tag}-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        Temp(dir)
    }

    /// A project in `dir` with these media records (id, props).
    fn project_with(dir: &Path, records: &[(&str, Json)]) -> SbdFile {
        let mut file = SbdFile::create(&dir.join("Bey County.sbd")).unwrap();
        let mut statements = vec![Statement {
            sql: "CREATE TABLE records (id TEXT PRIMARY KEY, type TEXT NOT NULL, props TEXT NOT NULL, trashed_at TEXT)".into(),
            params: vec![],
        }];
        for (id, props) in records {
            statements.push(Statement {
                sql: "INSERT INTO records (id, type, props) VALUES (?, 'media', ?)".into(),
                params: vec![Json::String((*id).into()), Json::String(props.to_string())],
            });
        }
        file.tx(&statements).unwrap();
        file
    }

    /// A project whose record m1 points at `stored`.
    fn project(dir: &Path, stored: &str) -> SbdFile {
        project_with(
            dir,
            &[(
                "m1",
                serde_json::json!({ "kind": "image", "file": SHA, "source_path": stored }),
            )],
        )
    }

    /// What the disk says about record m1: `Ok(None)` not there, `Err` refused.
    fn looked_at(file: &SbdFile) -> Result<Option<PathBuf>, String> {
        let found = originals::record_pointer(file, "m1", SHA).unwrap();
        originals::existing_path(&found.expect("a recorded path"))
    }

    fn shown(file: &SbdFile) -> Result<PathBuf, String> {
        original_to_show(originals::record_pointer(file, "m1", SHA).unwrap())
    }

    #[test]
    fn a_real_file_is_found_and_a_missing_one_is_not_there() {
        let dir = temp_dir("real");
        fs::create_dir_all(dir.join("refs")).unwrap();
        fs::write(dir.join("refs").join("still.jpg"), JPEG).unwrap();
        let found = shown(&project(&dir, "refs/still.jpg")).unwrap();
        assert!(found.ends_with("still.jpg"));
        let absolute = temp_dir("absolute");
        fs::write(absolute.join("still.jpg"), JPEG).unwrap();
        let elsewhere = temp_dir("absolute-project");
        let file = project(&elsewhere, absolute.join("still.jpg").to_str().unwrap());
        assert_eq!(shown(&file).unwrap(), absolute.join("still.jpg"));
        // Gone: not there (not a refusal), and shown refuses with the constant message, which names no path.
        let gone = temp_dir("gone");
        let file = project(&gone, "refs/gone.jpg");
        assert_eq!(looked_at(&file), Ok(None));
        assert_eq!(shown(&file).unwrap_err(), ORIGINAL_GONE);
    }

    #[test]
    fn a_file_over_the_reading_limit_is_still_shown() {
        let dir = temp_dir("large");
        let path = dir.join("huge.jpg");
        fs::write(&path, JPEG).unwrap();
        fs::OpenOptions::new()
            .write(true)
            .open(&path)
            .unwrap()
            .set_len(201 * 1024 * 1024)
            .unwrap();
        assert!(shown(&project(&dir, "huge.jpg")).is_ok());
    }

    #[test]
    fn only_a_pictures_name_is_shown_whatever_the_case_and_nothing_is_read() {
        for name in ["setup.exe", "README", "still.jpg.exe"] {
            let own = temp_dir("name");
            fs::write(own.join(name), JPEG).unwrap();
            assert!(looked_at(&project(&own, name)).is_err(), "{name}");
        }
        // Not a picture inside, and shown all the same: it is only revealed, never opened.
        for name in ["STILL.JPG", "ref.HEIC", "a.tiff"] {
            let own = temp_dir("name");
            fs::write(own.join(name), b"MZ\x90\x00 not a picture at all").unwrap();
            assert!(shown(&project(&own, name)).is_ok(), "{name}");
        }
    }

    #[test]
    fn a_directory_is_refused_not_missing() {
        let dir = temp_dir("directory");
        fs::create_dir_all(dir.join("still.jpg")).unwrap();
        assert!(looked_at(&project(&dir, "still.jpg")).is_err());
    }

    #[test]
    fn a_path_climbing_out_of_the_project_is_refused_whatever_is_at_the_target() {
        let outer = temp_dir("climb");
        let inner = outer.join("inner");
        fs::create_dir_all(&inner).unwrap();
        fs::write(outer.join("secret.jpg"), JPEG).unwrap();
        assert!(looked_at(&project(&inner, "../secret.jpg")).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn an_extended_path_to_a_real_file_is_refused() {
        let dir = temp_dir("extended");
        let real = dir.join("still.jpg");
        fs::write(&real, JPEG).unwrap();
        let other = temp_dir("extended-project");
        let stored = format!(r"\\?\{}", real.display());
        assert!(looked_at(&project(&other, &stored)).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn a_junction_and_a_folder_reached_through_one_are_refused() {
        let dir = temp_dir("junction");
        let target = temp_dir("junction-target");
        fs::write(target.join("still.jpg"), JPEG).unwrap();
        let made = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(dir.join("refs"))
            .arg(&**target)
            .output()
            .unwrap();
        assert!(made.status.success(), "mklink /J didn't make the junction");
        assert!(looked_at(&project(&dir, "refs/still.jpg")).is_err());
        // Cleared first: removing the folder must not be able to follow the junction into the target.
        let _ = fs::remove_dir(dir.join("refs"));
    }

    #[cfg(unix)]
    #[test]
    fn a_link_to_a_picture_is_refused() {
        let dir = temp_dir("link");
        fs::write(dir.join("real.jpg"), JPEG).unwrap();
        std::os::unix::fs::symlink(dir.join("real.jpg"), dir.join("link.jpg")).unwrap();
        assert!(looked_at(&project(&dir, "link.jpg")).is_err());
    }

    #[test]
    fn only_the_pictures_own_record_counts() {
        let dir = temp_dir("records");
        fs::write(dir.join("a.jpg"), JPEG).unwrap();
        let file = project_with(
            &dir,
            &[
                (
                    "m1",
                    serde_json::json!({ "kind": "image", "file": SHA, "source_path": "a.jpg" }),
                ),
                // A pasted copy of the same bytes: no recorded original, and so none to show, whatever the other says.
                ("m2", serde_json::json!({ "kind": "image", "file": SHA })),
                (
                    "m3",
                    serde_json::json!({ "kind": "image", "file": SHA, "source_path": "" }),
                ),
                (
                    "m4",
                    serde_json::json!({ "kind": "video", "file": SHA, "source_path": "a.jpg" }),
                ),
                (
                    "m5",
                    serde_json::json!({ "kind": "image", "file": SHA, "source_path": "a.jpg" }),
                ),
                (
                    "m6",
                    serde_json::json!({ "kind": "image", "file": SHA, "source_path": "a.jpg" }),
                ),
            ],
        );
        // A record of another type with an image's props, and one in the Trash.
        let mut file = file;
        file.tx(&[
            Statement {
                sql: "UPDATE records SET type = 'board_item' WHERE id = 'm5'".into(),
                params: vec![],
            },
            Statement {
                sql: "UPDATE records SET trashed_at = '2026-01-01' WHERE id = 'm6'".into(),
                params: vec![],
            },
        ])
        .unwrap();
        assert!(original_to_show(originals::record_pointer(&file, "m1", SHA).unwrap()).is_ok());
        for id in ["m2", "m3", "m4", "m5", "m6", "nothing"] {
            let found = originals::record_pointer(&file, id, SHA).unwrap();
            assert_eq!(original_to_show(found).unwrap_err(), ORIGINAL_GONE, "{id}");
        }
        // The record's hash must be the one asked for.
        let other = "f".repeat(64);
        assert!(originals::record_pointer(&file, "m1", &other)
            .unwrap()
            .is_none());
    }

    #[test]
    fn a_picture_the_project_has_no_record_of_is_refused() {
        assert_eq!(original_to_show(None).unwrap_err(), ORIGINAL_GONE);
    }

    #[test]
    fn opens_only_web_links() {
        assert!(web_link("https://vimeo.com/1").is_some());
        assert!(web_link(" http://example.com/a b ").is_some());
        for refused in [
            "file:///C:/Windows/System32/calc.exe",
            "C:\\Windows\\System32\\calc.exe",
            "javascript:alert(1)",
            "mailto:a@b.c",
            "ftp://example.com/x",
            "https://user:pass@example.com/",
            "smb://server/share",
            "ms-settings:privacy",
            "https://",
            "",
        ] {
            assert!(web_link(refused).is_none(), "{refused}");
        }
        assert!(web_link(&format!("https://x.com/{}", "a".repeat(MAX_LINK))).is_none());
    }

    #[test]
    fn a_copy_is_always_a_plain_pdf_name() {
        assert_eq!(copy_name("Contract.pdf"), "Contract.pdf");
        assert_eq!(copy_name("Release"), "Release.pdf");
        assert_eq!(copy_name("x.PDF.pdf"), "x.pdf");
        assert_eq!(copy_name("tool.exe"), "tool.exe.pdf");
        assert_eq!(copy_name("..\\..\\evil.exe"), "_.._evil.exe.pdf");
        assert_eq!(copy_name("a/b:c*?.pdf"), "a_b_c__.pdf");
        assert_eq!(copy_name(".hidden"), "hidden.pdf");
        assert_eq!(copy_name("CON"), "attachment.pdf");
        assert_eq!(copy_name("nul.txt"), "attachment.pdf");
        assert_eq!(copy_name("Notes. "), "Notes.pdf");
        assert_eq!(copy_name("   "), "attachment.pdf");
        assert_eq!(copy_name(".pdf"), "attachment.pdf");
        assert!(copy_name(&"a".repeat(500)).len() <= MAX_STEM + 4);
        // Review lows: a dot after a space, bidi overrides, the other device names, and length in UTF-16 units.
        assert_eq!(copy_name(". .x"), "x.pdf");
        assert_eq!(copy_name("Invoice\u{202E}fdp.exe"), "Invoice_fdp.exe.pdf");
        assert_eq!(copy_name("a\u{200B}b"), "a_b.pdf");
        assert_eq!(copy_name("COM\u{b9}"), "attachment.pdf");
        assert_eq!(copy_name("conout$.txt"), "attachment.pdf");
        let cut = copy_name(&format!("{}x.pdf and more", "a".repeat(95)));
        assert!(
            cut.ends_with("x.pdf") && !cut.ends_with(".pdf.pdf"),
            "{cut}"
        );
        let wide = copy_name(&"\u{1F3AC}".repeat(100));
        assert!(wide.encode_utf16().count() <= MAX_STEM + 4);
    }

    #[test]
    fn opens_only_a_pdf_the_project_holds() {
        let root = std::env::temp_dir().join(format!("sbd-open-pdf-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        assert_eq!(pdf_copy(None, &root, "x"), Err(PDF_GONE.to_owned()));
        assert_eq!(
            pdf_copy(Some(b"MZ\x90\x00 an executable".to_vec()), &root, "x.pdf"),
            Err(NOT_A_PDF.to_owned())
        );
        let made = pdf_copy(Some(b"%PDF-1.7".to_vec()), &root, "tool.exe").expect("copy");
        assert!(made.starts_with(&root) && made.ends_with("tool.exe.pdf"));
        // Marked as from the internet, so the reader opens it in its protected view.
        #[cfg(windows)]
        {
            let mut stream = made.clone().into_os_string();
            stream.push(":Zone.Identifier");
            assert!(fs::read_to_string(stream)
                .expect("mark")
                .contains("ZoneId=3"));
        }
        if let Ok(meta) = fs::metadata(&made) {
            let mut permissions = meta.permissions();
            #[allow(clippy::permissions_set_readonly_false)]
            permissions.set_readonly(false);
            let _ = fs::set_permissions(&made, permissions);
        }
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn the_page_has_no_opener_permission() {
        // The page may never call the opener plugin itself. Every permission the page holds is on this list, so a new
        // grant of any kind (the opener's, or a set of our own that holds it) fails here until it's looked at.
        const GRANTED: &[&str] = &[
            "core:default",
            "dialog:allow-open",
            "dialog:allow-save",
            "core:window:allow-set-background-color",
            "core:webview:allow-set-webview-background-color",
        ];
        let root = Path::new(env!("CARGO_MANIFEST_DIR"));
        let mut read = 0;
        for entry in fs::read_dir(root.join("capabilities"))
            .expect("capabilities")
            .flatten()
        {
            let text = fs::read_to_string(entry.path()).expect("capability");
            let capability: Json = serde_json::from_str(&text).expect("JSON");
            for permission in capability["permissions"].as_array().expect("permissions") {
                let name = permission
                    .as_str()
                    .or_else(|| permission["identifier"].as_str())
                    .unwrap_or_default();
                assert!(
                    GRANTED.contains(&name),
                    "{} grants {name}",
                    entry.path().display()
                );
            }
            read += 1;
        }
        assert!(read > 0);
        // No capability given anywhere else: in the config, a platform's config, or a permission set of our own.
        for entry in fs::read_dir(root).expect("crate").flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with("tauri.") && name.ends_with(".json") {
                let text = fs::read_to_string(entry.path()).expect("config");
                assert!(
                    !text.contains("opener:") && !text.contains("\"capabilities\""),
                    "{name}"
                );
            }
        }
        assert!(!root.join("permissions").exists());
    }

    #[test]
    fn writes_a_read_only_copy_in_a_folder_of_its_own_and_tidies_only_old_ones_of_its_own() {
        let root = std::env::temp_dir().join(format!("sbd-open-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).expect("folder");
        let first = write_copy(&root, "Release", b"%PDF-1.7").expect("copy");
        let second = write_copy(&root, "Release", b"%PDF-1.7").expect("copy");
        assert_ne!(first, second);
        assert!(first.starts_with(&root) && first.ends_with("Release.pdf"));
        assert!(fs::metadata(&first).expect("meta").permissions().readonly());
        // Someone else's folder in there is never touched.
        fs::create_dir_all(root.join("keep")).expect("folder");
        tidy(&root, SystemTime::now() + KEEP_OPENED * 2);
        assert!(!first.exists() && !second.exists());
        assert!(root.join("keep").exists());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn shows_only_the_open_projects_own_backups_folder() {
        let dir = temp_dir("backups");
        let local_root = dir.join("app data").join("Backups");
        let project = dir.join("Bey County.sbd");
        let mut file = SbdFile::create(&project).unwrap();
        // Next to the project, as sbd.rs keeps it: made first, since no backup has been made yet.
        let beside = file.backups_dir().unwrap();
        let shown = backups_folder_to_open(file.file_path(), &beside, &local_root);
        assert!(beside.is_dir());
        assert_eq!(shown, Ok(fs::canonicalize(&beside).unwrap()));
        // A synced project's own folder under the app's local backups folder.
        let local = file.place_backups(Some(&local_root)).unwrap();
        let shown = backups_folder_to_open(file.file_path(), &local, &local_root);
        assert!(local.is_dir());
        assert_eq!(shown, Ok(fs::canonicalize(&local).unwrap()));
        // Anything else is refused, and made nowhere.
        let elsewhere = [
            dir.join("Other"),
            dir.join("Backups").join("inner"),
            dir.clone(),
            local_root.clone(),
            local_root.join("Bey County"),
            local_root.join("Bey County 0123abcd").join("x"),
            local_root.join("Other 0123abcd"),
            local_root.join("Bey County 0123abcg"),
            dir.join("elsewhere").join("Bey County 0123abcd"),
            PathBuf::from("Backups"),
        ];
        for path in elsewhere {
            assert_eq!(
                backups_folder_to_open(file.file_path(), &path, &local_root),
                Err(BACKUPS_NOT_SHOWN.to_owned()),
                "{}",
                path.display()
            );
        }
        assert!(!dir.join("Other").exists() && !dir.join("elsewhere").exists());
        // A file where the folder should be is refused too.
        let other = temp_dir("backups-file");
        fs::write(other.join("Backups"), b"not a folder").unwrap();
        assert!(backups_folder_to_open(
            &other.join("Bey County.sbd"),
            &other.join("Backups"),
            &local_root
        )
        .is_err());
    }

    #[cfg(unix)]
    #[test]
    fn a_link_in_place_of_the_backups_folder_shows_the_folder_it_leads_to() {
        // Backups moved to another disk, with a link left in their place (6.15 review): they still write through it,
        // so Show backups follows it to the real folder.
        let dir = temp_dir("backups-link");
        let target = temp_dir("backups-link-target");
        std::os::unix::fs::symlink(&**target, dir.join("Backups")).unwrap();
        let project = dir.join("Bey County.sbd");
        assert_eq!(
            backups_folder_to_open(&project, &dir.join("Backups"), &dir.join("local")),
            Ok(fs::canonicalize(&**target).unwrap())
        );
        // A local backups folder reached through a link in the app's own folder: the same.
        let root = temp_dir("backups-link-root");
        let elsewhere = temp_dir("backups-link-elsewhere");
        std::os::unix::fs::symlink(&**elsewhere, root.join("Bey County 0123abcd")).unwrap();
        assert_eq!(
            backups_folder_to_open(&project, &root.join("Bey County 0123abcd"), &root),
            Ok(fs::canonicalize(&**elsewhere).unwrap())
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_link_to_a_file_or_to_nothing_in_place_of_the_backups_folder_is_refused() {
        let project = |dir: &Path| dir.join("Bey County.sbd");
        // To a file.
        let dir = temp_dir("backups-link-file");
        fs::write(dir.join("a file"), b"not a folder").unwrap();
        std::os::unix::fs::symlink(dir.join("a file"), dir.join("Backups")).unwrap();
        assert_eq!(
            backups_folder_to_open(&project(&dir), &dir.join("Backups"), &dir.join("local")),
            Err(BACKUPS_NOT_SHOWN.to_owned())
        );
        // To nothing: refused, and nothing made where it points.
        let dangling = temp_dir("backups-link-dangling");
        std::os::unix::fs::symlink(dangling.join("gone"), dangling.join("Backups")).unwrap();
        assert_eq!(
            backups_folder_to_open(
                &project(&dangling),
                &dangling.join("Backups"),
                &dangling.join("local")
            ),
            Err(BACKUPS_NOT_SHOWN.to_owned())
        );
        assert!(!dangling.join("gone").exists());
        // The right name in the wrong place is refused before any link is followed.
        let other = temp_dir("backups-link-other");
        let target = temp_dir("backups-link-other-target");
        std::os::unix::fs::symlink(&**target, other.join("Other")).unwrap();
        assert_eq!(
            backups_folder_to_open(&project(&other), &other.join("Other"), &other.join("local")),
            Err(BACKUPS_NOT_SHOWN.to_owned())
        );
    }

    #[test]
    fn a_pdf_is_named_by_its_hash() {
        assert!(is_sha256(&"a".repeat(64)));
        assert!(!is_sha256("../../etc"));
        assert!(!is_sha256(&"g".repeat(64)));
    }

    /// A beside file record (D.7 part 3b) pointing at `stored`.
    fn beside(stored: &str) -> Json {
        serde_json::json!({ "kind": "file", "source_name": "Fittings.mov", "source_path": stored })
    }

    /// The project in `dir` with these media records, open in `files`; its handle.
    fn open_with(files: &OpenFiles, dir: &Path, records: &[(&str, Json)]) -> u32 {
        files.add_for_test(project_with(dir, records))
    }

    /// What Rust says for each record: shown (the path), or the one refusal, which names no path.
    fn beside_answer(files: &OpenFiles, handle: u32, id: &str) -> Result<PathBuf, String> {
        let answer = beside_to_show(files, handle, id);
        if let Err(message) = &answer {
            assert_eq!(message, BESIDE_NOT_SHOWN, "{id}");
        }
        answer
    }

    #[test]
    fn a_beside_file_in_the_projects_folder_or_below_it_is_shown() {
        let dir = temp_dir("beside");
        fs::create_dir_all(dir.join("Wardrobe").join("Day 1")).unwrap();
        fs::write(dir.join("Fittings.mov"), b"not read").unwrap();
        fs::write(
            dir.join("Wardrobe").join("Day 1").join("Fittings.mov"),
            b"not read",
        )
        .unwrap();
        let files = OpenFiles::default();
        let handle = open_with(
            &files,
            &dir,
            &[
                ("top", beside("Fittings.mov")),
                ("below", beside("Wardrobe/Day 1/Fittings.mov")),
            ],
        );
        assert_eq!(
            beside_answer(&files, handle, "top").unwrap(),
            dir.join("Fittings.mov")
        );
        assert_eq!(
            beside_answer(&files, handle, "below").unwrap(),
            dir.join("Wardrobe").join("Day 1").join("Fittings.mov")
        );
    }

    #[test]
    fn a_beside_path_that_leaves_the_folder_or_is_spelled_otherwise_is_refused_by_its_text() {
        let outer = temp_dir("beside-climb");
        let dir = outer.join("Harbor Lights");
        fs::create_dir_all(dir.join("Wardrobe")).unwrap();
        fs::write(outer.join("Fittings.mov"), b"x").unwrap();
        fs::write(dir.join("Fittings.mov"), b"x").unwrap();
        fs::write(dir.join("Wardrobe").join("Fittings.mov"), b"x").unwrap();
        let absolute = dir.join("Fittings.mov").to_string_lossy().into_owned();
        let stored = [
            absolute.clone(),
            absolute.replace('\\', "/"),
            "../Fittings.mov".to_owned(),
            "Wardrobe/../Fittings.mov".to_owned(),
            "./Fittings.mov".to_owned(),
            "Wardrobe/./Fittings.mov".to_owned(),
            "Wardrobe//Fittings.mov".to_owned(),
            "Wardrobe/Fittings.mov/..".to_owned(),
            "/Fittings.mov".to_owned(),
            "C:/Fittings.mov".to_owned(),
            "C:Fittings.mov".to_owned(),
            r"C:\Fittings.mov".to_owned(),
            "//server/share/Fittings.mov".to_owned(),
            r"\\server\share\Fittings.mov".to_owned(),
            r"\\?\C:\Fittings.mov".to_owned(),
            r"Wardrobe\Fittings.mov".to_owned(),
            r"..\Fittings.mov".to_owned(),
            "Fittings.mov:stream".to_owned(),
            String::new(),
        ];
        let records: Vec<(String, Json)> = stored
            .iter()
            .enumerate()
            .map(|(i, path)| (format!("r{i}"), beside(path)))
            .collect();
        let as_refs: Vec<(&str, Json)> = records
            .iter()
            .map(|(id, props)| (id.as_str(), props.clone()))
            .collect();
        let files = OpenFiles::default();
        let handle = open_with(&files, &dir, &as_refs);
        for (id, _) in &records {
            assert!(
                beside_answer(&files, handle, id).is_err(),
                "{id}: {:?}",
                stored[id[1..].parse::<usize>().unwrap()]
            );
        }
    }

    #[test]
    fn only_a_live_beside_records_plain_file_of_a_kind_save_a_copy_gives_back_is_shown() {
        let dir = temp_dir("beside-records");
        fs::write(dir.join("Fittings.mov"), b"x").unwrap();
        fs::write(dir.join("still.jpg"), JPEG).unwrap();
        fs::write(dir.join("Release.pdf"), b"%PDF-1.7").unwrap();
        fs::write(dir.join("setup.exe"), b"MZ").unwrap();
        fs::write(dir.join("Fittings.lnk"), b"L").unwrap();
        fs::write(dir.join("Fittings.mov.exe"), b"MZ").unwrap();
        fs::create_dir_all(dir.join("Folder.mov")).unwrap();
        let files = OpenFiles::default();
        let mut project = project_with(
            &dir,
            &[
                ("live", beside("Fittings.mov")),
                ("trashed", beside("Fittings.mov")),
                (
                    "stored",
                    serde_json::json!({ "kind": "file", "file": SHA, "source_path": "Fittings.mov" }),
                ),
                (
                    "pdf",
                    serde_json::json!({ "kind": "pdf", "source_path": "Release.pdf" }),
                ),
                (
                    "video",
                    serde_json::json!({ "kind": "video", "source_path": "Fittings.mov" }),
                ),
                (
                    "original",
                    serde_json::json!({ "kind": "image", "file": SHA, "source_path": "still.jpg" }),
                ),
                ("other_type", beside("Fittings.mov")),
                ("exe", beside("setup.exe")),
                ("lnk", beside("Fittings.lnk")),
                ("double", beside("Fittings.mov.exe")),
                ("folder", beside("Folder.mov")),
                ("missing", beside("Gone.mov")),
                ("no_path", serde_json::json!({ "kind": "file" })),
            ],
        );
        project
            .tx(&[
                Statement {
                    sql: "UPDATE records SET trashed_at = '2026-12-13' WHERE id = 'trashed'".into(),
                    params: vec![],
                },
                Statement {
                    sql: "UPDATE records SET type = 'board_item' WHERE id = 'other_type'".into(),
                    params: vec![],
                },
            ])
            .unwrap();
        let handle = files.add_for_test(project);
        assert!(beside_answer(&files, handle, "live").is_ok());
        for id in [
            "trashed",
            "stored",
            "pdf",
            "video",
            "original",
            "other_type",
            "exe",
            "lnk",
            "double",
            "folder",
            "missing",
            "no_path",
            "nothing",
        ] {
            assert!(beside_answer(&files, handle, id).is_err(), "{id}");
        }
        // A handle that isn't open.
        assert!(beside_answer(&files, handle + 1000, "live").is_err());
    }

    #[cfg(windows)]
    #[test]
    fn a_junction_on_the_way_or_as_the_beside_file_is_refused() {
        let dir = temp_dir("beside-junction");
        let target = temp_dir("beside-junction-target");
        fs::write(target.join("Fittings.mov"), b"x").unwrap();
        for (name, to) in [("Wardrobe", &**target), ("Fittings.mov", &**target)] {
            let made = std::process::Command::new("cmd")
                .args(["/C", "mklink", "/J"])
                .arg(dir.join(name))
                .arg(to)
                .output()
                .unwrap();
            assert!(made.status.success(), "mklink /J didn't make the junction");
        }
        let files = OpenFiles::default();
        let handle = open_with(
            &files,
            &dir,
            &[
                ("through", beside("Wardrobe/Fittings.mov")),
                ("itself", beside("Fittings.mov")),
            ],
        );
        assert!(beside_answer(&files, handle, "through").is_err());
        assert!(beside_answer(&files, handle, "itself").is_err());
        // Cleared first: removing the folder must not be able to follow a junction into the target.
        let _ = fs::remove_dir(dir.join("Wardrobe"));
        let _ = fs::remove_dir(dir.join("Fittings.mov"));
    }

    #[cfg(unix)]
    #[test]
    fn a_link_on_the_way_or_as_the_beside_file_is_refused() {
        let dir = temp_dir("beside-link");
        let target = temp_dir("beside-link-target");
        fs::write(target.join("Fittings.mov"), b"x").unwrap();
        std::os::unix::fs::symlink(&**target, dir.join("Wardrobe")).unwrap();
        std::os::unix::fs::symlink(target.join("Fittings.mov"), dir.join("Fittings.mov")).unwrap();
        let files = OpenFiles::default();
        let handle = open_with(
            &files,
            &dir,
            &[
                ("through", beside("Wardrobe/Fittings.mov")),
                ("itself", beside("Fittings.mov")),
            ],
        );
        assert!(beside_answer(&files, handle, "through").is_err());
        assert!(beside_answer(&files, handle, "itself").is_err());
    }

    #[test]
    fn a_beside_paths_text_is_split_only_when_it_stays_inside() {
        assert_eq!(
            beside_parts("Wardrobe/Day 1/Fittings.mov"),
            Some(vec!["Wardrobe", "Day 1", "Fittings.mov"])
        );
        assert_eq!(beside_parts("Fittings.mov"), Some(vec!["Fittings.mov"]));
        // A backslash is a separator on Windows and a letter on a Mac: refused on both.
        for refused in [
            r"Wardrobe\Fittings.mov",
            "a/../b.mov",
            "..",
            "/a.mov",
            "C:a.mov",
            "a\0.mov",
        ] {
            assert_eq!(beside_parts(refused), None, "{refused:?}");
        }
    }

    #[test]
    fn a_name_windows_would_start_is_named_like_a_program_and_a_plain_one_is_not() {
        for ending in STARTS_BY_ITSELF {
            assert!(names_a_program(&format!("Tools.{ending}")), "{ending}");
            assert!(
                names_a_program(&format!("TOOLS.{}", ending.to_uppercase())),
                "{ending}"
            );
        }
        for named in [
            "Tools.exe",
            "Tools.Exe",
            "Tools.exe.",
            "Tools.exe . .",
            "Tools.exe   ",
            "Day 1.tar.lnk",
            ".exe",
            "Control.{21EC2020-3AEA-1069-A2DD-08002B30309D}",
            "Panel.{21ec2020-3aea-1069-a2dd-08002b30309d}. ",
            "Saved.search-ms",
            "Shares.searchConnector-ms",
        ] {
            assert!(names_a_program(named), "{named:?}");
        }
        for plain in [
            "v1.2",
            "Shoot 2026.11",
            "Wardrobe",
            "Day 1",
            "exe",
            "Tools.exe2",
            "Tools.exe-old",
            "Tools.exes",
            "Tools.ex",
            "Fittings.mov",
            "Set.{not closed",
            "",
        ] {
            assert!(!names_a_program(plain), "{plain:?}");
        }
    }

    #[test]
    fn a_short_name_or_a_devices_name_is_read_otherwise() {
        for otherwise in [
            "PROGRA~1",
            "FITTIN~2.MOV",
            "a~0b",
            "con",
            "CON",
            "CON.mov",
            "Con .mov",
            "nul.tar.gz",
            "Aux ",
            "prn.",
            "conin$",
            "CONOUT$.txt",
            "COM0",
            "com9.mov",
            "LPT1",
            "lpt9.mov",
            "com\u{b9}.mov",
            "LPT\u{b2}",
            "lpt\u{b3}",
        ] {
            assert!(names_otherwise(otherwise), "{otherwise:?}");
        }
        for plain in [
            "Wardrobe",
            "Wardrobe~",
            "a~b.mov",
            "~x",
            "console.mov",
            "com10",
            "lpt",
            "Contracts",
            "nullable.mov",
            "v1.2",
            "Shoot 2026.11",
            "Fittings.mov",
        ] {
            assert!(!names_otherwise(plain), "{plain:?}");
        }
    }

    #[test]
    fn a_reveal_into_a_folder_named_like_a_program_is_refused_in_its_own_words() {
        let words = "Those words.";
        for parent in [
            "Tools.exe",
            "TOOLS.LNK. ",
            "Panel.{21ec2020-3aea-1069-a2dd-08002b30309d}",
        ] {
            let path = PathBuf::from("Harbor Lights")
                .join(parent)
                .join("Fittings.mov");
            assert_eq!(revealable(path, words), Err(words.to_owned()), "{parent:?}");
        }
        // Only the parent's own name counts: a folder further up, or the item's own name, is the item's business.
        for shown in [
            PathBuf::from("Tools.exe")
                .join("Wardrobe")
                .join("Fittings.mov"),
            PathBuf::from("Harbor Lights")
                .join("v1.2")
                .join("Fittings.mov"),
            PathBuf::from("Harbor Lights")
                .join("Shoot 2026.11")
                .join("Backups"),
            PathBuf::from("Harbor Lights").join("setup.exe"),
            PathBuf::from("Fittings.mov"),
        ] {
            assert_eq!(revealable(shown.clone(), words), Ok(shown));
        }
    }

    #[test]
    fn a_pictures_original_in_a_folder_named_like_a_program_is_not_revealed() {
        let named = temp_dir("original-program");
        let plain = temp_dir("original-plain");
        for (dir, folder) in [(&named, "Tools.exe"), (&plain, "v1.2")] {
            fs::create_dir_all(dir.join(folder)).unwrap();
            fs::write(dir.join(folder).join("still.jpg"), JPEG).unwrap();
        }
        // Found as before: only the reveal (and so whether the button shows) refuses it.
        let found = shown(&project(&named, "Tools.exe/still.jpg")).unwrap();
        assert_eq!(
            revealable(found, ORIGINAL_GONE),
            Err(ORIGINAL_GONE.to_owned())
        );
        let found = shown(&project(&plain, "v1.2/still.jpg")).unwrap();
        assert_eq!(
            revealable(found, ORIGINAL_GONE),
            Ok(plain.join("v1.2").join("still.jpg"))
        );
    }

    #[test]
    fn the_backups_folder_of_a_project_in_a_folder_named_like_a_program_is_not_revealed() {
        let outer = temp_dir("backups-program");
        let local_root = outer.join("app data").join("Backups");
        for (folder, refused) in [("Tools.exe", true), ("Shoot 2026.11", false)] {
            fs::create_dir_all(outer.join(folder)).unwrap();
            let file = SbdFile::create(&outer.join(folder).join("Harbor Lights.sbd")).unwrap();
            let dir =
                backups_folder_to_open(file.file_path(), &file.backups_dir().unwrap(), &local_root)
                    .unwrap();
            let answer = revealable(dir.clone(), BACKUPS_NOT_SHOWN);
            if refused {
                assert_eq!(answer, Err(BACKUPS_NOT_SHOWN.to_owned()), "{folder}");
            } else {
                assert_eq!(answer, Ok(dir), "{folder}");
            }
        }
    }

    #[test]
    fn every_reveal_goes_through_the_one_function() {
        // The opener's reveal falls back to opening the parent on Windows, so only `reveal`, which holds the parent's
        // name first, may call it. Spelled in two halves so this test doesn't count itself.
        let needle = concat!("reveal_item", "_in_dir");
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut folders = vec![root.clone()];
        let mut read = 0;
        while let Some(folder) = folders.pop() {
            for entry in fs::read_dir(&folder).expect("source folder").flatten() {
                let path = entry.path();
                if path.is_dir() {
                    folders.push(path);
                    continue;
                }
                if path.extension().and_then(|e| e.to_str()) != Some("rs") {
                    continue;
                }
                read += 1;
                let text = fs::read_to_string(&path).expect("source");
                let found = text.matches(needle).count();
                if path == root.join("open.rs") {
                    assert_eq!(found, 1, "open.rs calls the reveal {found} times");
                    let start = text.find("\nfn reveal<").expect("fn reveal");
                    let end = start + text[start..].find("\n}\n").expect("end of fn reveal");
                    let at = text.find(needle).unwrap();
                    assert!(
                        start < at && at < end,
                        "the reveal is called outside `reveal`"
                    );
                } else {
                    assert_eq!(found, 0, "{} calls the reveal", path.display());
                }
            }
        }
        assert!(read > 10);
    }

    #[test]
    fn a_beside_path_with_a_name_windows_reads_otherwise_or_a_folder_named_like_a_program_is_refused(
    ) {
        let dir = temp_dir("beside-names");
        for folder in [
            "Tools.exe",
            "Wardrobe/v1.2",
            "Shoot 2026.11",
            "Wardrobe/PROGRA~1",
        ] {
            fs::create_dir_all(dir.join(folder)).unwrap();
            fs::write(dir.join(folder).join("Fittings.mov"), b"x").unwrap();
        }
        fs::write(dir.join("FITTIN~1.MOV"), b"x").unwrap();
        let files = OpenFiles::default();
        let handle = open_with(
            &files,
            &dir,
            &[
                ("v12", beside("Wardrobe/v1.2/Fittings.mov")),
                ("shoot", beside("Shoot 2026.11/Fittings.mov")),
                ("program", beside("Tools.exe/Fittings.mov")),
                ("program_up", beside("Tools.exe/Wardrobe/Fittings.mov")),
                ("program_case", beside("Wardrobe/TOOLS.LNK. /Fittings.mov")),
                (
                    "class_id",
                    beside("Panel.{21ec2020-3aea-1069-a2dd-08002b30309d}/Fittings.mov"),
                ),
                ("short_folder", beside("Wardrobe/PROGRA~1/Fittings.mov")),
                ("short_file", beside("FITTIN~1.MOV")),
                ("device_file", beside("CON.mov")),
                ("device_folder", beside("nul/Fittings.mov")),
                ("device_upper", beside("Wardrobe/COM1.d/Fittings.mov")),
                ("device_super", beside("lpt\u{b9}/Fittings.mov")),
            ],
        );
        assert!(beside_answer(&files, handle, "v12").is_ok());
        assert!(beside_answer(&files, handle, "shoot").is_ok());
        let refused = [
            "program",
            "program_up",
            "program_case",
            "class_id",
            "short_folder",
            "short_file",
            "device_file",
            "device_folder",
            "device_upper",
            "device_super",
        ];
        for id in refused {
            assert!(beside_answer(&files, handle, id).is_err(), "{id}");
        }
        // The yes/no answer alike, so no button shows.
        let ids: Vec<String> = ["v12", "shoot"]
            .iter()
            .chain(refused.iter())
            .map(|id| id.to_string())
            .collect();
        let answers: Vec<bool> = beside_to_show_all(&files, handle, &ids)
            .unwrap()
            .iter()
            .map(Result::is_ok)
            .collect();
        let mut expected = vec![true, true];
        expected.extend(refused.iter().map(|_| false));
        assert_eq!(answers, expected);
    }

    #[test]
    fn many_beside_files_are_answered_in_order_by_one_read() {
        let dir = temp_dir("beside-many");
        fs::create_dir_all(dir.join("Wardrobe")).unwrap();
        let mut records = Vec::new();
        for i in 0..1000_usize {
            let name = format!("Fittings {i}.mov");
            // Every third one missing.
            if !i.is_multiple_of(3) {
                fs::write(dir.join("Wardrobe").join(&name), b"x").unwrap();
            }
            records.push((format!("f{i}"), beside(&format!("Wardrobe/{name}"))));
        }
        let as_refs: Vec<(&str, Json)> = records
            .iter()
            .map(|(id, props)| (id.as_str(), props.clone()))
            .collect();
        let files = OpenFiles::default();
        let handle = open_with(&files, &dir, &as_refs);
        let ids: Vec<String> = records.iter().rev().map(|(id, _)| id.clone()).collect();
        crate::sbd::QUERIES.with(|count| count.set(0));
        crate::sbd::HOLDS.with(|count| count.set(0));
        let answers = beside_to_show_all(&files, handle, &ids).unwrap();
        assert_eq!(
            crate::sbd::QUERIES.with(|count| count.get()),
            1,
            "one query for 1,000 files"
        );
        assert_eq!(
            crate::sbd::HOLDS.with(|count| count.get()),
            1,
            "one hold of the file for 1,000 files"
        );
        assert_eq!(answers.len(), 1000);
        for (id, answer) in ids.iter().zip(&answers) {
            let i: usize = id[1..].parse().unwrap();
            assert_eq!(answer.is_ok(), !i.is_multiple_of(3), "{id}");
            if let Ok(path) = answer {
                assert_eq!(
                    path,
                    &dir.join("Wardrobe").join(format!("Fittings {i}.mov"))
                );
            }
        }
    }

    #[test]
    fn the_list_keeps_its_order_answers_no_for_an_unknown_id_or_a_closed_handle_and_has_a_cap() {
        let dir = temp_dir("beside-list");
        fs::write(dir.join("Fittings.mov"), b"x").unwrap();
        let files = OpenFiles::default();
        let handle = open_with(
            &files,
            &dir,
            &[
                ("here", beside("Fittings.mov")),
                ("gone", beside("Gone.mov")),
            ],
        );
        let ask = |ids: &[&str]| -> Vec<bool> {
            let ids: Vec<String> = ids.iter().map(|id| id.to_string()).collect();
            beside_to_show_all(&files, handle, &ids)
                .unwrap()
                .iter()
                .map(Result::is_ok)
                .collect()
        };
        assert_eq!(ask(&["here", "gone", "nothing"]), [true, false, false]);
        assert_eq!(
            ask(&["nothing", "here", "here", "gone"]),
            [false, true, true, false]
        );
        assert_eq!(ask(&[]), Vec::<bool>::new());
        // Every refusal is the one message.
        for answer in
            beside_to_show_all(&files, handle, &["gone".into(), "nothing".into()]).unwrap()
        {
            assert_eq!(answer, Err(BESIDE_NOT_SHOWN.to_owned()));
        }
        // A handle that isn't open: no to every one.
        let closed: Vec<bool> =
            beside_to_show_all(&files, handle + 1000, &["here".into(), "gone".into()])
                .unwrap()
                .iter()
                .map(Result::is_ok)
                .collect();
        assert_eq!(closed, [false, false]);
        // At most 2,000 ids: one more is refused whole, before the file is held.
        let at_cap = vec!["here".to_owned(); MAX_SHOWN_ASKED];
        assert!(beside_to_show_all(&files, handle, &at_cap)
            .unwrap()
            .iter()
            .all(Result::is_ok));
        let over = vec!["here".to_owned(); MAX_SHOWN_ASKED + 1];
        crate::sbd::HOLDS.with(|count| count.set(0));
        assert_eq!(
            beside_to_show_all(&files, handle, &over),
            Err(BESIDE_NOT_SHOWN.to_owned())
        );
        assert_eq!(crate::sbd::HOLDS.with(|count| count.get()), 0);
    }
}
