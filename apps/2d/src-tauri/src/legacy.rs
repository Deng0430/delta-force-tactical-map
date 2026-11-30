//! The old Chromium profile is never opened for writing. LevelDB recovery happens
//! only in a dedicated copy, retained alongside an extracted JSON backup.
use rusty_leveldb::{LdbIterator, Options, DB};
use serde::Serialize;
use std::{
    collections::BTreeMap,
    fs,
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::Manager;

#[derive(Serialize)]
pub struct LegacyStorage {
    entries: BTreeMap<String, String>,
    backup_path: String,
}

fn chromium_string(bytes: &[u8]) -> Result<String, String> {
    match bytes.split_first() {
        Some((1, data)) => Ok(data.iter().map(|&b| char::from(b)).collect()),
        Some((0, data)) if data.len() % 2 == 0 => String::from_utf16(
            &data
                .chunks_exact(2)
                .map(|b| u16::from_le_bytes([b[0], b[1]]))
                .collect::<Vec<_>>(),
        )
        .map_err(|_| "旧版数据包含无效 UTF-16 文本".into()),
        _ => Err("无法识别旧版存档的文本编码，已保留原始数据".into()),
    }
}

fn decode_entry(key: &[u8], value: &[u8]) -> Result<Option<(String, String)>, String> {
    // Only the released app origin is imported, never development/third-party sites.
    let prefix = b"_http://127.0.0.1:37421\0";
    let Some(encoded_key) = key.strip_prefix(prefix) else {
        return Ok(None);
    };
    let name = chromium_string(encoded_key)?;
    if !name.starts_with("deltaforce-") {
        return Ok(None);
    }
    Ok(Some((name, chromium_string(value)?)))
}

fn legacy_running() -> Result<bool, String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let output = std::process::Command::new("tasklist.exe")
            .args([
                "/FI",
                "IMAGENAME eq 三角洲战术地图.exe",
                "/FO",
                "CSV",
                "/NH",
            ])
            .creation_flags(0x08000000)
            .output()
            .map_err(|e| e.to_string())?;
        if !output.status.success() {
            return Err("无法确认旧版是否已退出，请关闭旧版后重试".into());
        }
        // tasklist's Chinese output may be in the system codepage; '.exe' is ASCII.
        return Ok(output
            .stdout
            .windows(4)
            .any(|s| s.eq_ignore_ascii_case(b".exe")));
    }
    #[cfg(not(windows))]
    Ok(false)
}

fn copy_database(source: &Path, target: &Path) -> Result<(), String> {
    fs::create_dir_all(target).map_err(|e| e.to_string())?;
    for entry in fs::read_dir(source).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if name == "LOCK" || !entry.file_type().map_err(|e| e.to_string())?.is_file() {
            continue;
        }
        if !(name == "CURRENT"
            || name.starts_with("MANIFEST-")
            || name.ends_with(".log")
            || name.ends_with(".ldb")
            || name.ends_with(".sst"))
        {
            continue;
        }
        fs::copy(entry.path(), target.join(name.as_ref())).map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn extract_profile(source: &Path, backup_root: &Path) -> Result<LegacyStorage, String> {
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_nanos();
    let backup = backup_root.join(format!("electron-{stamp}"));
    let database = backup.join("leveldb-copy");
    copy_database(source, &database)?;
    if legacy_running()? {
        return Err("旧版仍在运行，请退出旧版后重试迁移".into());
    }
    let options = Options {
        create_if_missing: false,
        paranoid_checks: true,
        ..Options::default()
    };
    let mut db = DB::open(&database, options).map_err(|e| format!("旧版存档副本读取失败：{e}"))?;
    let mut iter = db.new_iter().map_err(|e| e.to_string())?;
    let mut entries = BTreeMap::new();
    while let Some((key, value)) = iter.next() {
        if let Some((key, value)) = decode_entry(&key, &value)? {
            entries.insert(key, value);
        }
    }
    let backup_path = backup.join("local-storage.json");
    fs::write(
        &backup_path,
        serde_json::to_vec_pretty(&entries).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    Ok(LegacyStorage {
        entries,
        backup_path: backup_path.to_string_lossy().into_owned(),
    })
}

#[tauri::command]
pub async fn legacy_storage(app: tauri::AppHandle) -> Result<Option<LegacyStorage>, String> {
    let Some(roaming) = std::env::var_os("APPDATA") else {
        return Ok(None);
    };
    let source = Path::new(&roaming).join("map-tools/Local Storage/leveldb");
    if !source.join("CURRENT").is_file() {
        return Ok(None);
    }
    if legacy_running()? {
        return Err("检测到旧版正在运行。请先退出旧版，再点击重试；尚未改动任何存档。".into());
    }
    let backup = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("migration-backups");
    tauri::async_runtime::spawn_blocking(move || extract_profile(&source, &backup).map(Some))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn decodes_both_chromium_encodings_and_rejects_other_origins() {
        assert_eq!(chromium_string(&[1, b'a', 233]).unwrap(), "aé");
        let mut text = vec![0];
        for word in "战术🚁".encode_utf16() {
            text.extend(word.to_le_bytes());
        }
        assert_eq!(chromium_string(&text).unwrap(), "战术🚁");
        assert!(chromium_string(&[0, 0]).is_err());
        let key = b"_http://127.0.0.1:37421\0\x01deltaforce-tactical-map-v1";
        assert_eq!(decode_entry(key, b"\x01{}").unwrap().unwrap().1, "{}");
        assert!(
            decode_entry(b"_https://untrusted.example\0\x01deltaforce-test", b"\x01x")
                .unwrap()
                .is_none()
        );
        assert!(
            decode_entry(b"_http://127.0.0.1:37421\0\x01other-app", b"\x01x")
                .unwrap()
                .is_none()
        );
    }
    #[test]
    fn migration_reads_only_a_copy_and_honours_deletions() {
        let root = std::env::temp_dir().join(format!(
            "deltaforce-legacy-test-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let source = root.join("source");
        fs::create_dir_all(&source).unwrap();
        let key = b"_http://127.0.0.1:37421\0\x01deltaforce-tactical-map-v1";
        {
            let mut db = DB::open(&source, Options::default()).unwrap();
            db.put(key, b"\x01{\"maps\":{}}").unwrap();
            db.put(
                b"_http://127.0.0.1:37421\0\x01deltaforce-deleted",
                b"\x01gone",
            )
            .unwrap();
            db.delete(b"_http://127.0.0.1:37421\0\x01deltaforce-deleted")
                .unwrap();
            db.flush().unwrap();
        }
        let before = fs::read(source.join("CURRENT")).unwrap();
        let snapshot = extract_profile(&source, &root.join("backups")).unwrap();
        assert_eq!(snapshot.entries.len(), 1);
        assert_eq!(
            snapshot.entries["deltaforce-tactical-map-v1"],
            "{\"maps\":{}}"
        );
        assert_eq!(before, fs::read(source.join("CURRENT")).unwrap());
        // Leave the small temporary fixture for diagnosis; never recursively delete a computed path.
    }
}
