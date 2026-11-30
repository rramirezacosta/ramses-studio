use std::path::{Path, PathBuf};

use serde::Serialize;
use sysinfo::{Disks, System};
use tauri::{AppHandle, Manager, WebviewWindow};

const WINDOW_BUTTONS: [&str; 3] = ["minimize", "maximize", "close"];

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowButtonLayout {
    pub left: Vec<String>,
    pub right: Vec<String>,
}

fn default_layout() -> WindowButtonLayout {
    WindowButtonLayout {
        left: Vec::new(),
        right: WINDOW_BUTTONS.iter().map(|button| button.to_string()).collect(),
    }
}

#[tauri::command]
pub fn get_system_ram() -> u64 {
    let mut system = System::new();
    system.refresh_memory();
    system.total_memory()
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageEstimate {
    pub usage: u64,
    pub quota: u64,
}

/// Sum file sizes under a directory without following symlinks.
fn directory_size(path: &Path) -> u64 {
    let mut total = 0;
    if let Ok(entries) = std::fs::read_dir(path) {
        for entry in entries.flatten() {
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if kind.is_dir() {
                total += directory_size(&entry.path());
            } else if kind.is_file() {
                if let Ok(metadata) = entry.metadata() {
                    total += metadata.len();
                }
            }
        }
    }
    total
}

/// Fallback for `navigator.storage.estimate()`, which WebKit does not expose
/// reliably: report the app-data footprint and the capacity of its disk.
#[tauri::command]
pub fn get_storage_estimate(app: AppHandle) -> StorageEstimate {
    let mut roots: Vec<PathBuf> = Vec::new();
    for path in [app.path().app_data_dir(), app.path().app_local_data_dir()] {
        if let Ok(path) = path {
            if !roots.contains(&path) {
                roots.push(path);
            }
        }
    }
    let usage = roots.iter().map(|root| directory_size(root)).sum();
    let quota = roots
        .first()
        .map(|root| {
            Disks::new_with_refreshed_list()
                .iter()
                .filter(|disk| root.starts_with(disk.mount_point()))
                .max_by_key(|disk| disk.mount_point().components().count())
                .map(|disk| disk.total_space())
                .unwrap_or(0)
        })
        .unwrap_or(0);
    StorageEstimate { usage, quota }
}

/// Read the GNOME window-button layout via gsettings, matching the legacy window's
/// old `window:button-layout` handler so the custom title bar stays aligned.
#[tauri::command]
pub fn get_window_button_layout() -> WindowButtonLayout {
    if std::env::consts::OS != "linux" {
        return default_layout();
    }
    let desktop = format!(
        "{}:{}",
        std::env::var("XDG_CURRENT_DESKTOP").unwrap_or_default(),
        std::env::var("DESKTOP_SESSION").unwrap_or_default()
    )
    .to_lowercase();
    if !desktop.contains("gnome") {
        return default_layout();
    }

    let output = match std::process::Command::new("gsettings")
        .args([
            "get",
            "org.gnome.desktop.wm.preferences",
            "button-layout",
        ])
        .output()
    {
        Ok(output) if output.status.success() => output,
        _ => return default_layout(),
    };

    let raw = String::from_utf8_lossy(&output.stdout);
    let raw = raw.trim().trim_matches('\'');
    let mut sides = raw.split(':');
    let parse = |side: Option<&str>| -> Vec<String> {
        side.unwrap_or("")
            .split(',')
            .map(str::trim)
            .filter(|button| WINDOW_BUTTONS.contains(button))
            .map(str::to_string)
            .collect()
    };
    WindowButtonLayout {
        left: parse(sides.next()),
        right: parse(sides.next()),
    }
}

#[tauri::command]
pub fn minimize_window(window: WebviewWindow) -> Result<(), String> {
    window.minimize().map_err(|error| error.to_string())
}

#[tauri::command]
pub fn toggle_window_maximize(window: WebviewWindow) -> Result<bool, String> {
    let maximized = window.is_maximized().map_err(|error| error.to_string())?;
    if maximized {
        window.unmaximize().map_err(|error| error.to_string())?;
    } else {
        window.maximize().map_err(|error| error.to_string())?;
    }
    Ok(!maximized)
}

#[tauri::command]
pub fn close_window(window: WebviewWindow) -> Result<(), String> {
    window.close().map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn directory_size_counts_nested_files_without_following_symlinks() {
        let root = std::env::temp_dir().join(format!("ramses-storage-{}", super::super::unique_id()));
        let nested = root.join("nested");
        std::fs::create_dir_all(&nested).unwrap();
        std::fs::write(root.join("a.bin"), vec![0u8; 10]).unwrap();
        std::fs::write(nested.join("b.bin"), vec![0u8; 25]).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&root, root.join("loop")).unwrap();
        assert_eq!(directory_size(&root), 35);
        let _ = std::fs::remove_dir_all(&root);
    }
}
