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

fn server_dir(app: &AppHandle) -> Option<PathBuf> {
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
    cmd.arg(dir.join("launcher.cjs"))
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
