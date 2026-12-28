/// Forward renderer diagnostics to the terminal running `tauri dev`.
/// WebView console output is otherwise invisible to CLI users.
#[tauri::command]
pub fn debug_log(message: String) {
    #[cfg(debug_assertions)]
    {
        let sanitized: String = message
            .chars()
            .take(4096)
            .filter(|ch| !ch.is_control() || *ch == '\t' || *ch == '\n')
            .collect();
        eprintln!("[webview] {sanitized}");
    }
    #[cfg(not(debug_assertions))]
    let _ = message;
}
