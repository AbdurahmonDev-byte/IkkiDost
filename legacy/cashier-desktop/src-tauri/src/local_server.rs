//! Starts the bundled offline server (embedded PostgreSQL + API) when the till
//! opens and stops it when the till closes. Nothing runs on the internet.
//!
//! Layout next to the app (`server/`): `node(.exe)`, `launcher.cjs`, `dist/`,
//! `prisma/`, `node_modules/`. Data lives in the app data folder
//! (Windows: %APPDATA%\uz.ikkidost.cashier\data).

use std::fs::{self, File};
use std::io::Write;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

pub struct LocalServer(pub Mutex<Option<Child>>);

/// What the local server is doing, shown on the start screen.
static STAGE: Mutex<String> = Mutex::new(String::new());

fn set_stage(s: impl Into<String>) {
    *STAGE.lock().unwrap() = s.into();
}

#[derive(serde::Serialize)]
pub struct ServerStatus {
    stage: String,
    log: String,
}

/// Start-screen info: current stage and the end of data/server.log.
#[tauri::command]
pub fn server_status(app: AppHandle) -> ServerStatus {
    let log = app
        .path()
        .app_data_dir()
        .ok()
        .and_then(|d| fs::read(d.join("data").join("server.log")).ok())
        .map(|b| {
            let t = String::from_utf8_lossy(&b).to_string();
            let chars: Vec<char> = t.chars().collect();
            chars[chars.len().saturating_sub(3000)..].iter().collect()
        })
        .unwrap_or_default();
    // The launcher exiting means the database/API stopped: report it instead of waiting forever.
    if let Some(child) = app.state::<LocalServer>().0.lock().unwrap().as_mut() {
        if let Ok(Some(code)) = child.try_wait() {
            set_stage(format!("error: ichki jarayon to‘xtadi ({code})"));
        }
    }
    ServerStatus { stage: STAGE.lock().unwrap().clone(), log }
}

/// Unpacking can take a while on the first run, so it happens off the UI thread.
pub fn start_in_background(app: AppHandle) {
    set_stage("starting");
    std::thread::spawn(move || match start(&app) {
        Ok(()) => set_stage("running"),
        Err(e) => set_stage(format!("error: {e}")),
    });
}

/// The whole server (Node, PostgreSQL, API) is compiled into the exe as a
/// tar.gz and unpacked once per version into the app's local data folder.
#[cfg(embedded_server)]
static SERVER_ARCHIVE: &[u8] = include_bytes!(concat!(env!("CARGO_MANIFEST_DIR"), "/server.tar.gz"));

#[cfg(embedded_server)]
fn unpack_embedded(app: &AppHandle) -> Result<PathBuf, String> {
    let base = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    let name = format!("server-{}-{}", env!("CARGO_PKG_VERSION"), SERVER_ARCHIVE.len());
    let dir = base.join(&name);
    if dir.join(".ready").exists() {
        return Ok(dir);
    }
    set_stage("unpacking");
    fs::create_dir_all(&base).map_err(|e| e.to_string())?;
    let tmp = base.join(format!("{name}.tmp"));
    let _ = fs::remove_dir_all(&tmp);
    fs::create_dir_all(&tmp).map_err(|e| e.to_string())?;
    let mut archive = tar::Archive::new(flate2::read::GzDecoder::new(SERVER_ARCHIVE));
    archive.set_preserve_permissions(true);
    archive
        .unpack(&tmp)
        .map_err(|e| format!("serverni chiqarib bo‘lmadi: {e}"))?;
    File::create(tmp.join(".ready")).map_err(|e| e.to_string())?;
    let _ = fs::remove_dir_all(&dir);
    fs::rename(&tmp, &dir).map_err(|e| e.to_string())?;
    // Old versions are not needed any more.
    if let Ok(entries) = fs::read_dir(&base) {
        for e in entries.flatten() {
            let n = e.file_name().to_string_lossy().to_string();
            if n.starts_with("server-") && n != name {
                let _ = fs::remove_dir_all(e.path());
            }
        }
    }
    Ok(dir)
}

fn server_dir(app: &AppHandle) -> Option<PathBuf> {
    #[cfg(embedded_server)]
    match unpack_embedded(app) {
        Ok(dir) => {
            set_stage("starting");
            return Some(dir);
        }
        Err(e) => set_stage(format!("error: {e}")),
    }
    let mut candidates = Vec::new();
    if let Ok(res) = app.path().resource_dir() {
        candidates.push(res.join("server"));
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("server"));
        }
    }
    candidates.into_iter().find(|d| d.join("launcher.cjs").exists())
}

pub fn start(app: &AppHandle) -> Result<(), String> {
    let dir = server_dir(app).ok_or("server papkasi topilmadi")?;
    let node = dir.join(if cfg!(windows) { "node.exe" } else { "node" });
    let data = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("data");
    fs::create_dir_all(&data).map_err(|e| e.to_string())?;
    let log = File::create(data.join("server.log")).map_err(|e| e.to_string())?;
    let log_err = log.try_clone().map_err(|e| e.to_string())?;

    let mut cmd = Command::new(&node);
    // Cap Node memory: till PCs can have only 2–4 GB RAM.
    cmd.arg("--max-old-space-size=256")
        .arg(dir.join("launcher.cjs"))
        .current_dir(&dir)
        .env("IKKI_DATA_DIR", &data)
        .stdin(Stdio::piped())
        .stdout(Stdio::from(log))
        .stderr(Stdio::from(log_err));
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let child = cmd.spawn().map_err(|e| format!("serverni ishga tushirib bo‘lmadi: {e}"))?;
    *app.state::<LocalServer>().0.lock().unwrap() = Some(child);
    Ok(())
}

/// Closing stdin tells the launcher to stop PostgreSQL cleanly; kill as a last resort.
pub fn stop(app: &AppHandle) {
    let Some(mut child) = app.state::<LocalServer>().0.lock().unwrap().take() else {
        return;
    };
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(b"");
        drop(stdin);
    }
    let deadline = Instant::now() + Duration::from_secs(8);
    while Instant::now() < deadline {
        if let Ok(Some(_)) = child.try_wait() {
            return;
        }
        std::thread::sleep(Duration::from_millis(150));
    }
    let _ = child.kill();
    let _ = child.wait();
}
