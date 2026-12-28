#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod legacy;
mod updates;

use std::{fs, io::Write, path::PathBuf};
use tauri::{ipc::InvokeBody, Manager, WebviewUrl, WebviewWindowBuilder};

fn open_window(app: &tauri::AppHandle, editor: bool) -> Result<(), String> {
    let label = if editor { "editor" } else { "main" };
    if let Some(window) = app.get_webview_window(label) {
        window.unminimize().map_err(|e| e.to_string())?;
        window.show().map_err(|e| e.to_string())?;
        return window.set_focus().map_err(|e| e.to_string());
    }
    let path = if editor {
        "mode-config.html"
    } else {
        "index.html"
    };
    let data = app
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join("WebView2");
    fs::create_dir_all(&data).map_err(|e| e.to_string())?;
    WebviewWindowBuilder::new(app, label, WebviewUrl::App(path.into()))
        .title(if editor {
            "三角洲战术地图 · 模式配置器"
        } else {
            "三角洲战术地图"
        })
        .inner_size(1440.0, 900.0)
        .min_inner_size(1024.0, 700.0)
        .data_directory(data)
        .on_navigation(|url| {
            // Remote pages must never inherit the desktop bridge.
            (url.host_str() == Some("tauri.localhost") && url.scheme() == "http")
                || (cfg!(debug_assertions)
                    && url.host_str() == Some("127.0.0.1")
                    && url.scheme() == "http"
                    && matches!(url.port(), Some(5173 | 5174)))
        })
        .on_new_window(|url, _| {
            if matches!(url.scheme(), "https" | "http") && url.host_str() != Some("tauri.localhost")
            {
                let _ = open::that(url.as_str());
            }
            tauri::webview::NewWindowResponse::Deny
        })
        .build()
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
async fn open_view(app: tauri::AppHandle, path: String) -> Result<(), String> {
    match path.as_str() {
        "/" | "/index.html" => open_window(&app, false),
        "/mode-config.html" => open_window(&app, true),
        _ => Err("不支持的应用窗口".into()),
    }
}

#[tauri::command]
fn close_view(window: tauri::WebviewWindow) -> Result<(), String> {
    window.close().map_err(|e| e.to_string())
}

#[tauri::command]
fn toggle_fullscreen(window: tauri::WebviewWindow) -> Result<bool, String> {
    let next = !window.is_fullscreen().map_err(|e| e.to_string())?;
    window.set_fullscreen(next).map_err(|e| e.to_string())?;
    Ok(next)
}

#[tauri::command]
fn open_external(url: String) -> Result<(), String> {
    let url = tauri::Url::parse(&url).map_err(|e| e.to_string())?;
    if !matches!(url.scheme(), "https" | "http") || url.host_str().is_none() {
        return Err("仅允许打开 HTTP/HTTPS 网页".into());
    }
    open::that(url.as_str()).map_err(|e| e.to_string())
}

fn export_filename(header: &str) -> Result<String, String> {
    // The frontend supplies UTF-8 names as percent-encoded ASCII headers.
    let bytes = header.as_bytes();
    let mut decoded = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return Err("无效文件名".into());
            }
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).map_err(|_| "无效文件名")?;
            decoded.push(u8::from_str_radix(hex, 16).map_err(|_| "无效文件名")?);
            i += 3;
        } else {
            decoded.push(bytes[i]);
            i += 1;
        }
    }
    let name = String::from_utf8(decoded).map_err(|_| "无效文件名")?;
    if name.is_empty()
        || name.len() > 240
        || name.contains(['/', '\\', '\0', ':'])
        || name.starts_with('.')
    {
        return Err("无效文件名".into());
    }
    Ok(name)
}

#[tauri::command]
async fn save_export(
    app: tauri::AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<bool, String> {
    let header = request
        .headers()
        .get("x-export-filename")
        .and_then(|v| v.to_str().ok())
        .ok_or("缺少文件名")?;
    let filename = export_filename(header)?;
    let contents = match request.body() {
        InvokeBody::Raw(bytes) => bytes.clone(),
        _ => return Err("文件内容必须是二进制数据".into()),
    };
    let downloads = app.path().download_dir().ok();
    tauri::async_runtime::spawn_blocking(move || {
        let extension = PathBuf::from(&filename)
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("txt")
            .to_owned();
        let mut dialog = rfd::FileDialog::new()
            .set_title("导出文件")
            .set_file_name(&filename)
            .add_filter("导出文件", &[&extension]);
        if let Some(directory) = downloads {
            dialog = dialog.set_directory(directory);
        }
        let file = dialog.save_file();
        let Some(path) = file else {
            return Ok(false);
        };
        // Ask before overwriting via the OS save dialog; never accept a path from JS.
        let parent = path.parent().ok_or("保存路径无效")?;
        let mut temp = tempfile::NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
        temp.write_all(&contents)
            .map_err(|e| format!("文件保存失败：{e}"))?;
        temp.as_file().sync_all().map_err(|e| e.to_string())?;
        temp.persist(path)
            .map_err(|e| format!("文件保存失败：{e}"))?;
        Ok(true)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn main() {
    tauri::Builder::default()
        .manage(updates::UpdateDownloads::default())
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            let _ = open_window(app, false);
        }))
        .invoke_handler(tauri::generate_handler![
            open_view,
            close_view,
            toggle_fullscreen,
            open_external,
            save_export,
            updates::update_download_start,
            updates::update_download_status,
            updates::update_download_cancel,
            updates::update_download_open,
            legacy::legacy_storage
        ])
        .setup(|app| {
            open_window(app.handle(), false).map_err(std::io::Error::other)?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
                window.app_handle().exit(0);
            }
        })
        .run(tauri::generate_context!())
        .expect("无法启动三角洲战术地图");
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn export_names_cannot_escape_the_save_dialog() {
        assert_eq!(
            export_filename("%E6%88%98%E6%9C%AF.json").unwrap(),
            "战术.json"
        );
        for name in ["", "../a", "..%2Fa", "C%3Afile", "a%5Cb", "%00", "%ZZ"] {
            assert!(export_filename(name).is_err(), "{name}");
        }
    }
}
