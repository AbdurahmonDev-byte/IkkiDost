mod local_server;
mod printer;

use std::sync::Mutex;
use tauri::RunEvent;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // Opening the exe again (e.g. from Telegram) shows the running till
        // instead of starting a second copy of the app and its database.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            use tauri::Manager;
            if let Some(w) = app.webview_windows().values().next() {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
        }))
        .manage(local_server::LocalServer(Mutex::new(None)))
        .setup(|app| {
            // Offline till: database + API run on this computer.
            local_server::start_in_background(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![printer::list_printers, printer::print_receipt_raster, local_server::server_status])
        .build(tauri::generate_context!())
        .expect("error while building Tauri application")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                local_server::stop(app);
            }
        });
}
