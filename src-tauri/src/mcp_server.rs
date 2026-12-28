//! Where the MCP server the app ships is (Connect Claude Code): its one file among the app's resources, so the page can
//! show the command that starts it with the person's own Node. This only says where the file is: it opens, reads and
//! starts nothing, and the page is given the path as text.
//!
//! The file is `mcp/server.mjs` in the bundle though the build writes `mcp/dist/server.js` (tauri.conf.json's
//! resources): Node reads a `.js` file as CommonJS when the nearest `package.json` above it says `"type": "commonjs"`,
//! and a person's home folder may hold one above wherever the app is installed, so the ES module would fail to start.
//! `.mjs` is always an ES module.

use std::fs;
use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager, Runtime};

/// The server's file under the resources folder, as `bundle.resources` names it.
pub const SERVER: &str = "mcp/server.mjs";

const MISSING: &str =
    "The assistant's server isn't in this copy of Storiiboard. Reinstalling Storiiboard puts it back.";

/// A path as text with no Windows verbatim prefix, which `node` and a shell don't need: `\\?\C:\…` is `C:\…` and
/// `\\?\UNC\server\share\…` is `\\server\share\…`. Any other text comes back as it is, a volume's own path
/// (`\\?\Volume{…}\…`) too, which names nothing without its prefix.
fn without_verbatim(path: &str) -> String {
    if let Some(rest) = path.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{rest}");
    }
    match path.strip_prefix(r"\\?\") {
        Some(rest) if starts_with_a_drive(rest) => rest.to_owned(),
        _ => path.to_owned(),
    }
}

/// Whether a path starts `C:\`, with any drive's letter.
fn starts_with_a_drive(path: &str) -> bool {
    matches!(path.as_bytes(), [letter, b':', b'\\', ..] if letter.is_ascii_alphabetic())
}

/// The server's full path under the resources folder `dir`, when it is there as a plain file (the path's own metadata,
/// not followed through a link) and its path is Unicode.
fn server_path(dir: &Path) -> Result<String, String> {
    let path: PathBuf = dir.join(SERVER);
    match fs::symlink_metadata(&path) {
        Ok(meta) if meta.file_type().is_file() => {}
        _ => return Err(MISSING.into()),
    }
    path.to_str()
        .map(without_verbatim)
        .ok_or_else(|| MISSING.to_string())
}

/// The MCP server's full path, as text.
#[tauri::command]
pub async fn mcp_server_path<R: Runtime>(app: AppHandle<R>) -> Result<String, String> {
    let dir = app.path().resource_dir().map_err(|_| MISSING.to_string())?;
    tauri::async_runtime::spawn_blocking(move || server_path(&dir))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn takes_off_the_verbatim_prefix_only() {
        assert_eq!(
            without_verbatim(r"\\?\C:\Program Files\Storiiboard\mcp\server.mjs"),
            r"C:\Program Files\Storiiboard\mcp\server.mjs"
        );
        assert_eq!(
            without_verbatim(r"\\?\UNC\studio\apps\Storiiboard\mcp\server.mjs"),
            r"\\studio\apps\Storiiboard\mcp\server.mjs"
        );
        for plain in [
            r"C:\Program Files\Storiiboard\mcp\server.mjs",
            r"\\studio\apps\Storiiboard\mcp\server.mjs",
            "/Applications/Storiiboard.app/Contents/Resources/mcp/server.mjs",
            // The prefix alone, and a volume's own path, name nothing without it.
            r"\\?\",
            r"\\?\Volume{0a1b2c3d-0000-0000-0000-100000000000}\Storiiboard\mcp\server.mjs",
        ] {
            assert_eq!(without_verbatim(plain), plain);
        }
    }

    /// A resources folder of the test's own, removed by the caller.
    fn resources(tag: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("sbd-mcp-server-{tag}-{}", crate::lock::random_id()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn answers_the_servers_path_only_when_it_is_a_file() {
        let dir = resources("there");
        fs::create_dir_all(dir.join("mcp")).unwrap();
        fs::write(dir.join(SERVER), "// the server").unwrap();
        let path = server_path(&dir).unwrap();
        assert!(!path.starts_with(r"\\?\"), "{path}");
        assert!(Path::new(&path).ends_with("mcp/server.mjs"), "{path}");
        // The file is only named: nothing in the folder changed.
        assert_eq!(
            fs::read_to_string(dir.join(SERVER)).unwrap(),
            "// the server"
        );
        let _ = fs::remove_dir_all(&dir);

        // Not there, or a folder in its place.
        let dir = resources("missing");
        assert_eq!(server_path(&dir).unwrap_err(), MISSING);
        fs::create_dir_all(dir.join("mcp")).unwrap();
        assert_eq!(server_path(&dir).unwrap_err(), MISSING);
        fs::create_dir_all(dir.join(SERVER)).unwrap();
        assert_eq!(server_path(&dir).unwrap_err(), MISSING);
        let _ = fs::remove_dir_all(&dir);
    }

    /// A link in the file's place is not the file, even to a real one: its own metadata is read, never its target's.
    #[cfg(unix)]
    #[test]
    fn a_link_in_its_place_is_missing() {
        let dir = resources("link");
        fs::create_dir_all(dir.join("mcp")).unwrap();
        fs::write(dir.join("elsewhere.mjs"), "// not the server").unwrap();
        std::os::unix::fs::symlink(dir.join("elsewhere.mjs"), dir.join(SERVER)).unwrap();
        assert_eq!(server_path(&dir).unwrap_err(), MISSING);
        let _ = fs::remove_dir_all(&dir);
    }
}
