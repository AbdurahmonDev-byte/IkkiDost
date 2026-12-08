mod local_server;
mod printer;

use std::sync::Mutex;
use tauri::RunEvent;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(local_server::LocalServer(Mutex::new(None)))
        .setup(|app| {
            // Offline till: database + API run on this computer.
            if let Err(e) = local_server::start(app.handle()) {
                eprintln!("[local] {e}");
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![printer::list_printers, printer::print_receipt_raster])
        .build(tauri::generate_context!())
        .expect("error while building Tauri application")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                local_server::stop(app);
            }
        });
}
