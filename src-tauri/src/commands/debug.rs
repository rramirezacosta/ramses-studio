/// Forward renderer diagnostics to the terminal running `tauri dev`.
/// WebView console output is otherwise invisible to CLI users.
#[tauri::command]
pub fn debug_log(message: String) {
    eprintln!("[webview] {message}");
}
