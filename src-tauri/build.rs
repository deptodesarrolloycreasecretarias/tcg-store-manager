fn main() {
    // Recompila cuando cambian las migraciones embebidas con sqlx::migrate!
    println!("cargo:rerun-if-changed=migrations");
    tauri_build::build()
}
