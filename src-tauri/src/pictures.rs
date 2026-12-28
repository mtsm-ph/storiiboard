//! Pictures from files on disk, for frames (1.11), and scripts to import (1.17). The page never names a file for Rust
//! to read on its own: it can read only files the person dropped on the window or picked in an Open dialog shown from
//! here, so a bug or a script slipped into the page can't read anything else on the computer.

use std::collections::HashSet;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use serde::Serialize;
use tauri::{
    ipc::Response, AppHandle, DragDropEvent, Emitter, Manager, PhysicalPosition, Runtime, Window,
};
use tauri_plugin_dialog::DialogExt;

/// The largest file read as a picture. A 48 MP ProRAW photo is about 75 MB; a file far past that isn't for a board.
pub(crate) const MAX_BYTES: u64 = 200 * 1024 * 1024;

/// What the Open dialog offers. The webview decides what it can read (HEIC only on a Mac); the rest gets a message.
const EXTENSIONS: &[&str] = &[
    "jpg", "jpeg", "png", "webp", "heic", "heif", "tif", "tiff", "gif", "bmp",
];
/// What the Open dialog offers for a script: Fountain (and its older .spmd), plain text, Final Draft, PDF, Markdown and
/// Word (a .docx is read through `script_docx_read`, src/docx.rs, never as bytes here).
const SCRIPT_EXTENSIONS: &[&str] = &["fountain", "spmd", "txt", "fdx", "pdf", "md", "docx"];
/// The largest text script read: a feature script is well under 1 MB, and the page parses all of it at once.
const MAX_SCRIPT_BYTES: u64 = 10 * 1024 * 1024;
/// A script PDF may carry pictures (a title page, storyboards), so it may be larger.
const MAX_SCRIPT_PDF_BYTES: u64 = 50 * 1024 * 1024;

/// What the Open dialog offers for a LUT (2.5): Resolve's `.cube`, which cameras and colourists ship.
const LUT_EXTENSIONS: &[&str] = &["cube"];
/// PDFs attached to a project (3.11: a location contract, a release), stored inside the .sbd.
const PDF_EXTENSIONS: &[&str] = &["pdf"];
/// The largest LUT read: a 65-point cube, the largest in common use, is about 8 MB of text.
const MAX_LUT_BYTES: u64 = 16 * 1024 * 1024;

/// What the Open dialog offers for project data to import (2.9): the JSON a project exports.
const PROJECT_JSON_EXTENSIONS: &[&str] = &["json"];
/// The largest project JSON read, the page's own limit (src/core/storage/projectJson.ts, MAX_IMPORT_CHARS): it
/// parses it in one piece, and a webview's longest string is about 512 million characters.
const MAX_PROJECT_JSON_BYTES: u64 = 400_000_000;

/// The largest file Assets keeps inside a project (D.7, kind `file`): `MAX_PDF_BYTES`, 52,428,800 bytes, whatever the
/// file's name says (never the script, LUT or project data caps above).
pub(crate) const MAX_FILE_BYTES: u64 = 52_428_800;
/// How many first bytes `asset_file_head` hands over: enough for every signature the page reads (a HEIC's brands).
pub(crate) const HEAD_BYTES: u64 = 512;
/// The refusal of a file over its cap in Assets, word for word what the page looks for (src/app/pictures.ts,
/// ASSET_OVER_LIMIT), so it says its own line and never reads the file.
pub(crate) const ASSET_OVER_LIMIT: &str = "That file is over the limit for Assets.";

/// How large a file may be read, by what it is.
fn max_bytes(path: &Path) -> u64 {
    let extension = path
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase);
    match extension.as_deref() {
        Some("pdf") => MAX_SCRIPT_PDF_BYTES,
        Some(e) if SCRIPT_EXTENSIONS.contains(&e) => MAX_SCRIPT_BYTES,
        Some(e) if LUT_EXTENSIONS.contains(&e) => MAX_LUT_BYTES,
        Some(e) if PROJECT_JSON_EXTENSIONS.contains(&e) => MAX_PROJECT_JSON_BYTES,
        _ => MAX_BYTES,
    }
}

/// The files the person has handed the app this session, by drop or by the Open dialog, and whether the dialog is
/// open now.
#[derive(Default)]
pub struct Offered {
    paths: Mutex<HashSet<PathBuf>>,
    choosing: AtomicBool,
}

impl Offered {
    /// Makes the paths readable and returns them as text. A path that isn't valid text (rare, but possible on
    /// Windows) can't reach the page, so it isn't offered either.
    pub(crate) fn offer(&self, paths: &[PathBuf]) -> Vec<String> {
        let usable: Vec<(PathBuf, String)> = paths
            .iter()
            .filter_map(|path| Some((path.clone(), path.to_str()?.to_owned())))
            .collect();
        if let Ok(mut offered) = self.paths.lock() {
            offered.extend(usable.iter().map(|(path, _)| path.clone()));
        }
        usable.into_iter().map(|(_, text)| text).collect()
    }

    pub(crate) fn has(&self, path: &Path) -> bool {
        self.paths
            .lock()
            .is_ok_and(|offered| offered.contains(path))
    }

    /// Takes `path` out of the set, saying whether it was there: a change file is read once (changes.rs, 7.1 round 2),
    /// as export.rs takes a chosen file, so the page can't read it again long after the person brought it in.
    pub(crate) fn take(&self, path: &Path) -> bool {
        self.paths
            .lock()
            .is_ok_and(|mut offered| offered.remove(path))
    }
}

/// A point in the page, in CSS pixels.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct PagePoint {
    x: f64,
    y: f64,
}

/// Whether drag positions come in points rather than device pixels. Tauri labels them physical, but on a Mac wry
/// reports AppKit's window points, which are CSS pixels already; WebView2 on Windows reports device pixels.
const DRAG_IN_POINTS: bool = cfg!(target_os = "macos");

fn page_point(position: PhysicalPosition<f64>, scale: f64, in_points: bool) -> PagePoint {
    if in_points || scale <= 0.0 {
        PagePoint {
            x: position.x,
            y: position.y,
        }
    } else {
        PagePoint {
            x: position.x / scale,
            y: position.y / scale,
        }
    }
}

/// Where files were dropped, for the page to find the frame under them.
#[derive(Clone, Serialize)]
struct Dropped {
    paths: Vec<String>,
    at: PagePoint,
}

pub const DROPPED_EVENT: &str = "storiiboard://pictures-dropped";
/// Where a drag of files is over the page now, or null once it has left.
pub const DRAGGED_EVENT: &str = "storiiboard://pictures-dragged";

/// Called for every drag of files over the window (lib.rs). A drop's files become readable first, and only then does
/// the page hear of them, so it never asks for one it can't have yet.
pub fn dragged(window: &Window, event: &DragDropEvent) {
    let scale = window.scale_factor().unwrap_or(1.0);
    match event {
        DragDropEvent::Enter { position, .. } | DragDropEvent::Over { position } => {
            let _ = window.emit(
                DRAGGED_EVENT,
                Some(page_point(*position, scale, DRAG_IN_POINTS)),
            );
        }
        DragDropEvent::Drop { paths, position } => {
            let _ = window.emit(DRAGGED_EVENT, None::<PagePoint>);
            let paths = window.state::<Offered>().offer(paths);
            let at = page_point(*position, scale, DRAG_IN_POINTS);
            let _ = window.emit(DROPPED_EVENT, Dropped { paths, at });
        }
        _ => {
            let _ = window.emit(DRAGGED_EVENT, None::<PagePoint>);
        }
    }
}

/// Shows the Open dialog for pictures and returns what was picked, now readable; empty if the dialog was cancelled.
/// The title and the filter's name come from the app, in the person's language (polish 7).
#[tauri::command]
pub async fn pictures_choose<R: Runtime>(
    app: AppHandle<R>,
    multiple: bool,
    title: String,
    kind: String,
) -> Result<Vec<String>, String> {
    choose(app, title, (kind, EXTENSIONS), multiple).await
}

/// The Open dialog for a script to import; the file picked becomes readable through `pictures_read`.
#[tauri::command]
pub async fn script_choose<R: Runtime>(
    app: AppHandle<R>,
    title: String,
    kind: String,
) -> Result<Vec<String>, String> {
    choose(app, title, (kind, SCRIPT_EXTENSIONS), false).await
}

/// The Open dialog for a LUT to load for a video (2.5); the file picked becomes readable through `pictures_read`.
#[tauri::command]
pub async fn lut_choose<R: Runtime>(
    app: AppHandle<R>,
    title: String,
    kind: String,
) -> Result<Vec<String>, String> {
    choose(app, title, (kind, LUT_EXTENSIONS), false).await
}

/// The Open dialog for PDFs to attach (3.11); the files picked become readable through `pictures_read`.
#[tauri::command]
pub async fn pdf_choose<R: Runtime>(
    app: AppHandle<R>,
    title: String,
    kind: String,
) -> Result<Vec<String>, String> {
    choose(app, title, (kind, PDF_EXTENSIONS), true).await
}

/// The Open dialog for files to keep in Assets (D.7, kind `file`): any file, so no filter; the files picked become
/// readable through `pictures_read`, as a dropped file does. The page refuses one over its own limit (50 MB) by size.
#[tauri::command]
pub async fn files_choose<R: Runtime>(
    app: AppHandle<R>,
    title: String,
) -> Result<Vec<String>, String> {
    choose_any(app, title, None, true).await
}

/// The Open dialog for project data to import (2.9); the file picked becomes readable through `pictures_read`.
#[tauri::command]
pub async fn project_json_choose<R: Runtime>(
    app: AppHandle<R>,
    title: String,
    kind: String,
) -> Result<Vec<String>, String> {
    choose(app, title, (kind, PROJECT_JSON_EXTENSIONS), false).await
}

pub(crate) async fn choose<R: Runtime>(
    app: AppHandle<R>,
    title: String,
    filter: (String, &'static [&'static str]),
    multiple: bool,
) -> Result<Vec<String>, String> {
    choose_any(app, title, Some(filter), multiple).await
}

/// The Open dialog, with a filter or (Assets' files) none.
async fn choose_any<R: Runtime>(
    app: AppHandle<R>,
    title: String,
    filter: Option<(String, &'static [&'static str])>,
    multiple: bool,
) -> Result<Vec<String>, String> {
    // One dialog at a time: a second press while it's open does nothing.
    if app.state::<Offered>().choosing.swap(true, Ordering::SeqCst) {
        return Ok(Vec::new());
    }
    let dialog = app.clone();
    // The dialog waits for the person, so it waits on a thread of its own.
    let picked = tauri::async_runtime::spawn_blocking(move || {
        let mut builder = dialog.dialog().file().set_title(title);
        if let Some((kind, extensions)) = filter {
            builder = builder.add_filter(kind, extensions);
        }
        // Attached to the window, so it's a sheet on a Mac and modal on Windows.
        if let Some(window) = dialog.get_webview_window("main") {
            builder = builder.set_parent(&window);
        }
        if multiple {
            builder.blocking_pick_files()
        } else {
            builder.blocking_pick_file().map(|path| vec![path])
        }
    })
    .await;
    app.state::<Offered>()
        .choosing
        .store(false, Ordering::SeqCst);
    let paths: Vec<PathBuf> = picked
        .map_err(|error| error.to_string())?
        .unwrap_or_default()
        .into_iter()
        .filter_map(|path| path.into_path().ok())
        .collect();
    Ok(app.state::<Offered>().offer(&paths))
}

/// The bytes of a file the person dropped or picked: a picture, or a script to import.
#[tauri::command]
pub async fn pictures_read<R: Runtime>(
    app: AppHandle<R>,
    path: String,
) -> Result<Response, String> {
    // Off the async runtime: a 200 MB file takes a moment to read.
    tauri::async_runtime::spawn_blocking(move || {
        read(&app.state::<Offered>(), Path::new(&path)).map(Response::new)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// A picture's, a script's, a LUT's or project data's bytes, as before D.7: the path's metadata (following a link, as a
/// dropped alias is), its kind's cap, then the whole file.
fn read(offered: &Offered, path: &Path) -> Result<Vec<u8>, String> {
    if !offered.has(path) {
        return Err("Storiiboard reads only the files you drop on it or choose.".into());
    }
    let meta = fs::metadata(path).map_err(|_| "That file isn't there any more.".to_string())?;
    if !meta.is_file() {
        return Err("That's a folder, not a file.".into());
    }
    if meta.len() > max_bytes(path) {
        return Err("That file is too large to open.".into());
    }
    fs::read(path).map_err(|error| error.to_string())
}

/// An offered file's entry, looked at without opening it or following a link: there now, and a file, not a folder.
/// Its size comes from the entry alone, so an online-only file (OneDrive, iCloud Drive) isn't fetched to learn it.
fn offered_entry(offered: &Offered, path: &Path) -> Result<fs::Metadata, String> {
    if !offered.has(path) {
        return Err("Storiiboard reads only the files you drop on it or choose.".into());
    }
    let meta =
        fs::symlink_metadata(path).map_err(|_| "That file isn't there any more.".to_string())?;
    if meta.is_dir() {
        return Err("That's a folder, not a file.".into());
    }
    Ok(meta)
}

/// Opens an offered file as changes.rs's `open_regular` does (O_NOFOLLOW and O_NONBLOCK on a Mac, so a FIFO swapped in
/// can't hang the read), and checks what was opened on the handle, never the path again: a regular file, with its length.
fn open_offered(offered: &Offered, path: &Path) -> Result<(fs::File, fs::Metadata), String> {
    offered_entry(offered, path)?;
    let (file, meta) =
        crate::changes::open_regular(path).map_err(|_| "That file can't be read.".to_string())?;
    if !meta.is_file() {
        return Err("That file can't be read.".into());
    }
    Ok((file, meta))
}

/// At most `cap` bytes from `reader`, or None when it holds more: read through a limit of `cap + 1`, so a file that grew
/// after its size was checked is refused rather than read past its cap. `capacity` is what the bytes are expected to be.
fn read_capped(reader: impl Read, cap: u64, capacity: usize) -> std::io::Result<Option<Vec<u8>>> {
    let mut bytes = Vec::with_capacity(capacity);
    reader.take(cap.saturating_add(1)).read_to_end(&mut bytes)?;
    Ok((bytes.len() as u64 <= cap).then_some(bytes))
}

/// An offered file's bytes, refused with `over` when its size (on the opened handle, before any byte is read) passes
/// `cap`, or when it grows past it while it is read.
pub(crate) fn read_within(
    offered: &Offered,
    path: &Path,
    cap: u64,
    over: &str,
) -> Result<Vec<u8>, String> {
    let (file, meta) = open_offered(offered, path)?;
    if meta.len() > cap {
        return Err(over.into());
    }
    read_capped(file, cap, meta.len().min(cap) as usize)
        .map_err(|error| error.to_string())?
        .ok_or_else(|| over.to_owned())
}

/// An offered file's size, from its metadata, and its first bytes (at most HEAD_BYTES): what Assets decides by before
/// it reads a file (D.7 part 3a): its kind and whether it is over its cap.
#[derive(Debug, PartialEq, Serialize)]
pub struct FileHead {
    size: u64,
    head: Vec<u8>,
}

/// Over MAX_BYTES a file is refused whatever it is, so its head is left empty and the file never opened: an online-only
/// file isn't downloaded just to be refused (the page then reads it by its name and refuses it by its size).
fn file_head(offered: &Offered, path: &Path) -> Result<FileHead, String> {
    let size = offered_entry(offered, path)?.len();
    if size > MAX_BYTES {
        return Ok(FileHead {
            size,
            head: Vec::new(),
        });
    }
    let (file, meta) = open_offered(offered, path)?;
    let mut head = Vec::new();
    file.take(HEAD_BYTES)
        .read_to_end(&mut head)
        .map_err(|error| error.to_string())?;
    Ok(FileHead {
        size: meta.len(),
        head,
    })
}

/// A dropped or picked file's size and first bytes, for Assets (D.7).
#[tauri::command]
pub async fn asset_file_head<R: Runtime>(
    app: AppHandle<R>,
    path: String,
) -> Result<FileHead, String> {
    tauri::async_runtime::spawn_blocking(move || {
        file_head(&app.state::<Offered>(), Path::new(&path))
    })
    .await
    .map_err(|error| error.to_string())?
}

/// A dropped or picked file's bytes for Assets (D.7): a picture the page redraws (JPEG, PNG, HEIC, by its bytes) within
/// the pictures' own cap (MAX_BYTES; its decode limits do the rest), any other file within MAX_FILE_BYTES. Over it,
/// ASSET_OVER_LIMIT, and nothing is read.
#[tauri::command]
pub async fn asset_file_read<R: Runtime>(
    app: AppHandle<R>,
    path: String,
    picture: bool,
) -> Result<Response, String> {
    let cap = if picture { MAX_BYTES } else { MAX_FILE_BYTES };
    tauri::async_runtime::spawn_blocking(move || {
        read_within(
            &app.state::<Offered>(),
            Path::new(&path),
            cap,
            ASSET_OVER_LIMIT,
        )
        .map(Response::new)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn caps_a_script_well_below_a_picture() {
        assert_eq!(
            max_bytes(Path::new("/Films/Bey County.fountain")),
            MAX_SCRIPT_BYTES
        );
        assert_eq!(
            max_bytes(Path::new("/Films/Bey County.FDX")),
            MAX_SCRIPT_BYTES
        );
        assert_eq!(
            max_bytes(Path::new("/Films/Harbor Lights.MD")),
            MAX_SCRIPT_BYTES
        );
        assert_eq!(
            max_bytes(Path::new("/Films/Bey County.pdf")),
            MAX_SCRIPT_PDF_BYTES
        );
        // Project data (2.9) may hold every picture of a feature, so it's allowed far more than a script.
        assert_eq!(
            max_bytes(Path::new("/Films/Bey County project data.JSON")),
            MAX_PROJECT_JSON_BYTES
        );
        // A LUT: a 65-point cube is about 8 MB of text.
        assert_eq!(
            max_bytes(Path::new("/Luts/SLog3SGamut3.CineToLC-709.CUBE")),
            MAX_LUT_BYTES
        );
        assert_eq!(max_bytes(Path::new("/Films/still.jpg")), MAX_BYTES);
        assert_eq!(max_bytes(Path::new("/Films/no-extension")), MAX_BYTES);
    }

    #[test]
    fn caps_a_file_for_assets_by_its_size_before_reading_it() {
        let temp = TempDir::new("sbd-asset-files");
        let dir = temp.0.clone();
        // A text file well over the script cap but within Assets' own: its name's cap never applies here.
        let (notes, big, never) = (
            dir.join("notes.txt"),
            dir.join("Walkthrough.mov"),
            dir.join("other.mov"),
        );
        fs::write(&notes, vec![b'a'; (MAX_SCRIPT_BYTES + 1) as usize]).unwrap();
        fs::File::create(&big)
            .unwrap()
            .set_len(MAX_FILE_BYTES + 1)
            .unwrap();
        fs::write(&never, b"private").unwrap();
        let offered = Offered::default();
        offered.offer(&[notes.clone(), big.clone()]);

        let read = read_within(&offered, &notes, MAX_FILE_BYTES, ASSET_OVER_LIMIT).unwrap();
        assert_eq!(read.len() as u64, MAX_SCRIPT_BYTES + 1);
        assert_eq!(
            read_within(&offered, &big, MAX_FILE_BYTES, ASSET_OVER_LIMIT),
            Err(ASSET_OVER_LIMIT.to_owned())
        );
        // A picture's cap is the pictures' own.
        assert_eq!(
            read_within(&offered, &big, MAX_BYTES, ASSET_OVER_LIMIT)
                .unwrap()
                .len() as u64,
            MAX_FILE_BYTES + 1
        );
        // Its size and first bytes, from metadata and a short read.
        let head = file_head(&offered, &big).unwrap();
        assert_eq!(head.size, MAX_FILE_BYTES + 1);
        assert_eq!(head.head.len() as u64, HEAD_BYTES);
        assert_eq!(
            file_head(&offered, &notes).unwrap().head,
            vec![b'a'; HEAD_BYTES as usize]
        );
        // Only what was offered.
        assert!(file_head(&offered, &never).is_err());
        assert!(read_within(&offered, &never, MAX_FILE_BYTES, ASSET_OVER_LIMIT).is_err());
        assert_eq!(MAX_FILE_BYTES, 50 * 1024 * 1024);
    }

    /// A folder of this test's own, deleted when the test ends, however it ends.
    struct TempDir(PathBuf);

    impl TempDir {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn reads_up_to_its_cap_and_no_further() {
        let bytes = vec![7u8; 100];
        assert_eq!(
            read_capped(&bytes[..], 100, 100).unwrap(),
            Some(bytes.clone())
        );
        assert_eq!(read_capped(&bytes[..], 99, 99).unwrap(), None);
        // A reader that keeps growing past its cap after the size was checked: refused, read no further than cap + 1.
        assert_eq!(read_capped(std::io::repeat(1), 1000, 10).unwrap(), None);
        let mut endless = std::io::repeat(1).take(u64::MAX);
        assert_eq!(read_capped(&mut endless, 1000, 10).unwrap(), None);
        assert_eq!(endless.limit(), u64::MAX - 1001);
    }

    #[test]
    fn heads_no_file_over_the_pictures_cap_and_refuses_a_folder() {
        let temp = TempDir::new("sbd-asset-heads");
        let (huge, folder) = (temp.0.join("Rushes.mov"), temp.0.join("Fittings"));
        fs::File::create(&huge)
            .unwrap()
            .set_len(MAX_BYTES + 1)
            .unwrap();
        fs::create_dir_all(&folder).unwrap();
        let offered = Offered::default();
        offered.offer(&[huge.clone(), folder.clone()]);
        // Its size, from its entry; no byte of it, and never opened.
        assert_eq!(
            file_head(&offered, &huge).unwrap(),
            FileHead {
                size: MAX_BYTES + 1,
                head: Vec::new()
            }
        );
        assert_eq!(
            file_head(&offered, &folder),
            Err("That's a folder, not a file.".to_owned())
        );
        assert!(read_within(&offered, &folder, MAX_FILE_BYTES, ASSET_OVER_LIMIT).is_err());
    }

    #[test]
    fn reads_only_what_was_offered() {
        let dir = std::env::temp_dir().join(format!("sbd-pictures-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let (dropped, other) = (dir.join("still.jpg"), dir.join("secret.txt"));
        fs::write(&dropped, [0xff, 0xd8, 0xff, 0xd9]).unwrap();
        fs::write(&other, "private").unwrap();

        let offered = Offered::default();
        assert!(read(&offered, &dropped).is_err(), "nothing offered yet");
        assert_eq!(
            offered.offer(std::slice::from_ref(&dropped)),
            [dropped.to_str().unwrap()]
        );
        assert_eq!(read(&offered, &dropped).unwrap(), [0xff, 0xd8, 0xff, 0xd9]);
        assert!(read(&offered, &other).is_err());
        // The same file by another spelling of its path isn't the file that was offered.
        let name = dir.file_name().unwrap();
        assert!(read(&offered, &dir.join("..").join(name).join("still.jpg")).is_err());

        fs::remove_file(&dropped).unwrap();
        assert_eq!(
            read(&offered, &dropped).err().unwrap(),
            "That file isn't there any more."
        );
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn turns_a_drag_position_into_css_pixels() {
        let at = PhysicalPosition::new(600.0, 300.0);
        // A Mac reports points, the page's own pixels, even on a Retina screen.
        assert_eq!(page_point(at, 2.0, true), PagePoint { x: 600.0, y: 300.0 });
        // Windows reports device pixels: at 150% scaling, 600 of them are 400 in the page.
        assert_eq!(page_point(at, 1.5, false), PagePoint { x: 400.0, y: 200.0 });
        assert_eq!(page_point(at, 0.0, false), PagePoint { x: 600.0, y: 300.0 });
    }
}
