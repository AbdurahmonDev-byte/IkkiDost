mod db;
mod printer;

use std::sync::Mutex;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // Opening the exe again (e.g. from Telegram) shows the running till
        // instead of starting a second copy.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            use tauri::Manager;
            if let Some(w) = app.webview_windows().values().next() {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
        }))
        .manage(db::Db(Mutex::new(None)))
        .setup(|app| {
            // 0.8.x unpacked a PostgreSQL/Node server (~280 MB) here; it is no longer used.
            use tauri::Manager;
            if let Ok(dir) = app.path().app_local_data_dir() {
                if let Ok(entries) = std::fs::read_dir(&dir) {
                    for e in entries.flatten() {
                        if e.file_name().to_string_lossy().starts_with("server-") {
                            let _ = std::fs::remove_dir_all(e.path());
                        }
                    }
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            printer::list_printers,
            printer::print_receipt_raster,
            db::db_select,
            db::db_execute,
            db::db_batch
        ])
        .run(tauri::generate_context!())
        .expect("error while running Tauri application");
}
