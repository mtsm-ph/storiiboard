//! Local HTTP for the MCP server (7.10, Phase 7 decision 15): this computer's switch, never the project's. On, the page
//! hands over the port and the SHA-256 of a token it made and showed once; this keeps them in `mcp-http.json` in the
//! app's data folder (beside recent.json), where the server (mcp/src/http.ts) reads it before every request. The token
//! itself is never here: only its hash. Off writes `{ "on": false }`, so the server refuses every request from then on.
//! The app never starts the server and never serves anything itself: before writing on, it binds 127.0.0.1 at the
//! port for a moment, accepts nothing and lets it go, only to know the server could have it (round 3). The file is
//! its owner's alone on macOS and Linux (0600).

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::net::{Ipv4Addr, TcpListener};
use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::{json, Value as Json};
use tauri::{AppHandle, Manager, Runtime};

/// The file's name in the app's data folder; mcp/src/http.ts names it too.
pub const FILE: &str = "mcp-http.json";

/// The lowest port the page may choose: below it a port needs an administrator on some systems.
const LOWEST_PORT: u16 = 1024;

/// What Settings shows: on or off, and the port when on. Never the hash.
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct McpHttpState {
    pub on: bool,
    pub port: Option<u16>,
}

const OFF: McpHttpState = McpHttpState {
    on: false,
    port: None,
};

fn is_hash(text: &str) -> bool {
    text.len() == 64
        && text
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// The file's text for a change: on with a port and a hash, or off with neither. Anything else is refused.
pub fn contents(on: bool, port: Option<u16>, token_sha256: Option<&str>) -> Result<String, String> {
    match (on, port, token_sha256) {
        (false, None, None) => Ok(json!({ "on": false }).to_string()),
        (true, Some(port), Some(hash)) if port >= LOWEST_PORT && is_hash(hash) => {
            Ok(json!({ "on": true, "port": port, "token_sha256": hash }).to_string())
        }
        (true, Some(port), Some(_)) if port < LOWEST_PORT => {
            Err(format!("The port must be from {LOWEST_PORT} to 65535."))
        }
        (true, _, _) => Err("Local HTTP needs a port and the token's SHA-256 in hex.".to_owned()),
        (false, _, _) => Err("Off takes no port and no token.".to_owned()),
    }
}

/// What the file says, as Settings shows it: anything unreadable or of another shape reads as off, as the server reads it.
pub fn state(dir: &Path) -> McpHttpState {
    let Ok(text) = fs::read_to_string(dir.join(FILE)) else {
        return OFF;
    };
    let Ok(Json::Object(file)) = serde_json::from_str::<Json>(&text) else {
        return OFF;
    };
    let port = file
        .get("port")
        .and_then(Json::as_u64)
        .and_then(|p| u16::try_from(p).ok())
        .filter(|p| *p >= LOWEST_PORT);
    let hash_ok = file
        .get("token_sha256")
        .and_then(Json::as_str)
        .is_some_and(is_hash);
    match (file.get("on"), port) {
        (Some(Json::Bool(true)), Some(port)) if hash_ok => McpHttpState {
            on: true,
            port: Some(port),
        },
        _ => OFF,
    }
}

/// The refusal when the port can't be had on 127.0.0.1 right now (round 3), word for word as the page reads it
/// (src/app/mcpHttp.ts's PORT_IN_USE): a random port is drawn again, a typed one is said to be in use.
pub const PORT_IN_USE: &str = "mcp-http: the port is in use";

/// Whether 127.0.0.1 at this port can be listened on now: bound briefly and let go at once. Taken, or in a block Windows
/// reserves, it can't, and the server would fail at it anyway.
fn port_free(port: u16) -> bool {
    TcpListener::bind((Ipv4Addr::LOCALHOST, port)).is_ok()
}

/// The temporary file, made new, readable and writable by its owner only on macOS and Linux (round 3): the rename keeps
/// that mode, so no other account can read the hash or the port.
fn write_private(temp: &Path, text: &str) -> std::io::Result<()> {
    // A temporary file left by a write that stopped part-way is made again, so it never keeps an older mode.
    match fs::remove_file(temp) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => return Err(error),
        _ => {}
    }
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(temp)?;
    file.write_all(text.as_bytes())?;
    file.sync_all()
}

/// Writes a temporary file and renames it over the old one, so the server never reads half a file. On is written only
/// when the port is free on 127.0.0.1 (round 3); otherwise PORT_IN_USE and nothing is written.
pub fn write(
    dir: &Path,
    on: bool,
    port: Option<u16>,
    token_sha256: Option<&str>,
) -> Result<McpHttpState, String> {
    let text = contents(on, port, token_sha256)?;
    if let (true, Some(port)) = (on, port) {
        if !port_free(port) {
            return Err(PORT_IN_USE.to_owned());
        }
    }
    fs::create_dir_all(dir).map_err(|error| error.to_string())?;
    let temp = dir.join(format!("{FILE}.tmp"));
    write_private(&temp, &text).map_err(|error| error.to_string())?;
    fs::rename(&temp, dir.join(FILE)).map_err(|error| error.to_string())?;
    Ok(state(dir))
}

fn data_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    app.path().app_data_dir().map_err(|error| error.to_string())
}

/// Settings → AI assistant reads the switch: on or off, and the port.
#[tauri::command]
pub async fn mcp_http_read<R: Runtime>(app: AppHandle<R>) -> Result<McpHttpState, String> {
    Ok(state(&data_dir(&app)?))
}

/// Settings → AI assistant sets the switch: on with the port and the new token's hash, or off with neither.
#[tauri::command]
pub async fn mcp_http_write<R: Runtime>(
    app: AppHandle<R>,
    on: bool,
    port: Option<u16>,
    token_sha256: Option<String>,
) -> Result<McpHttpState, String> {
    write(&data_dir(&app)?, on, port, token_sha256.as_deref())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir() -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        std::env::temp_dir().join(format!("mcp-http-{}-{nanos}", std::process::id()))
    }

    const HASH: &str = "0f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f0";

    #[test]
    fn mcp_http_writes_on_with_its_hash_then_off() {
        let dir = temp_dir();
        assert_eq!(state(&dir), OFF);
        let on = write(&dir, true, Some(47821), Some(HASH)).unwrap();
        assert_eq!(
            on,
            McpHttpState {
                on: true,
                port: Some(47821)
            }
        );
        let file: Json =
            serde_json::from_str(&fs::read_to_string(dir.join(FILE)).unwrap()).unwrap();
        assert_eq!(
            file,
            json!({ "on": true, "port": 47821, "token_sha256": HASH })
        );
        assert_eq!(write(&dir, false, None, None).unwrap(), OFF);
        assert_eq!(
            serde_json::from_str::<Json>(&fs::read_to_string(dir.join(FILE)).unwrap()).unwrap(),
            json!({ "on": false })
        );
        assert!(!dir.join(format!("{FILE}.tmp")).exists());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn mcp_http_refuses_any_other_shape() {
        let dir = temp_dir();
        // No hash, a hash that isn't 64 lowercase hex, no port, a low port; off with a port or a hash.
        assert!(write(&dir, true, Some(47821), None).is_err());
        assert!(write(&dir, true, Some(47821), Some(&HASH.to_uppercase())).is_err());
        assert!(write(&dir, true, Some(47821), Some(&HASH[1..])).is_err());
        assert!(write(&dir, true, Some(47821), Some("the token itself")).is_err());
        assert!(write(&dir, true, None, Some(HASH)).is_err());
        assert_eq!(
            write(&dir, true, Some(80), Some(HASH)),
            Err("The port must be from 1024 to 65535.".to_owned())
        );
        assert!(write(&dir, false, Some(47821), None).is_err());
        assert!(write(&dir, false, None, Some(HASH)).is_err());
        // Nothing was written by any of them.
        assert!(!dir.join(FILE).exists());
    }

    #[test]
    fn mcp_http_refuses_on_at_a_port_in_use_and_writes_nothing() {
        let dir = temp_dir();
        // Something already listening on 127.0.0.1 at a port the system handed out.
        let taken = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = taken.local_addr().unwrap().port();
        assert_eq!(
            write(&dir, true, Some(port), Some(HASH)),
            Err(PORT_IN_USE.to_owned())
        );
        assert!(!dir.join(FILE).exists());
        // Let go, the same port is written.
        drop(taken);
        assert_eq!(
            write(&dir, true, Some(port), Some(HASH)),
            Ok(McpHttpState {
                on: true,
                port: Some(port)
            })
        );
        // Off never asks for a port.
        let held = TcpListener::bind((Ipv4Addr::LOCALHOST, port)).unwrap();
        assert_eq!(write(&dir, false, None, None), Ok(OFF));
        drop(held);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn mcp_http_file_is_its_owners_alone() {
        use std::os::unix::fs::PermissionsExt;
        let dir = temp_dir();
        fs::create_dir_all(&dir).unwrap();
        // An old file others could read, and a temporary one left behind: both end up 0600.
        fs::write(dir.join(FILE), r#"{"on":false}"#).unwrap();
        fs::set_permissions(dir.join(FILE), fs::Permissions::from_mode(0o644)).unwrap();
        fs::write(dir.join(format!("{FILE}.tmp")), "left").unwrap();
        fs::set_permissions(
            dir.join(format!("{FILE}.tmp")),
            fs::Permissions::from_mode(0o666),
        )
        .unwrap();
        write(&dir, true, Some(free_port()), Some(HASH)).unwrap();
        let mode = fs::metadata(dir.join(FILE)).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
        write(&dir, false, None, None).unwrap();
        let mode = fs::metadata(dir.join(FILE)).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
        fs::remove_dir_all(&dir).unwrap();
    }

    /// A port nobody is listening on right now: one the system hands out, let go of again.
    #[cfg(unix)]
    fn free_port() -> u16 {
        let probe = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        probe.local_addr().unwrap().port()
    }

    #[test]
    fn mcp_http_reads_a_file_of_another_shape_as_off() {
        let dir = temp_dir();
        fs::create_dir_all(&dir).unwrap();
        for text in [
            "not json",
            "[]",
            r#"{ "on": true }"#,
            r#"{ "on": "yes", "port": 47821, "token_sha256": "0f" }"#,
            r#"{ "on": true, "port": 47821, "token_sha256": "0f" }"#,
            r#"{ "on": true, "port": 70000, "token_sha256": "0f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f0" }"#,
        ] {
            fs::write(dir.join(FILE), text).unwrap();
            assert_eq!(state(&dir), OFF, "{text}");
        }
        fs::remove_dir_all(&dir).unwrap();
    }
}
