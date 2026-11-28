fn main() {
    // Declaring the command creates an `allow-now-playing` permission, which
    // capabilities/default.json grants to the bæs site (and only that).
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(&["now_playing"])),
    )
    .expect("failed to run tauri-build");
}
