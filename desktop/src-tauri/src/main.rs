#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // `Monolith hook <event> --agent <id>`: headless agent-hook mode. Must run before anything
    // Tauri (single-instance, windows, tray) and must never start the GUI.
    if monolith_lib::hook::run_from_args() {
        return;
    }
    monolith_lib::run()
}
