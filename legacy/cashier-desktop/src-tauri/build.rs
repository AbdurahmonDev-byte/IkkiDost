fn main() {
    // Single-file till: when local-server/build.mjs produced server.tar.gz, it is
    // compiled into the exe (see src/local_server.rs) and unpacked on first run.
    println!("cargo::rustc-check-cfg=cfg(embedded_server)");
    println!("cargo:rerun-if-changed=server.tar.gz");
    if std::path::Path::new("server.tar.gz").exists() {
        println!("cargo:rustc-cfg=embedded_server");
    }
    tauri_build::build()
}
