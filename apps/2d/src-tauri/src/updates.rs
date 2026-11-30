use reqwest::{header, redirect, Client, StatusCode};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    io::Read,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{Manager, Url};
use tempfile::TempDir;
use tokio::io::AsyncWriteExt;
use tokio_util::sync::CancellationToken;

const MAX_BYTES: u64 = 512 * 1024 * 1024;
const INVALID_INSTALLER: &str = "安装包校验失败，请重新下载。";
const FILE_ERROR: &str = "无法保存安装包，请确认磁盘空间后重试。";

#[derive(Deserialize)]
pub struct UpdateInstaller {
    tag: String,
    installer: String,
    size: u64,
    sha256: String,
}

impl UpdateInstaller {
    fn validate(&self) -> Result<semver::Version, String> {
        let label = self.tag.strip_prefix('v').unwrap_or(&self.tag);
        if label.len() > 100
            || self.installer != format!("deltaforce-tactical-map-{label}-webview2-setup.exe")
            || !(1..=MAX_BYTES).contains(&self.size)
            || self.sha256.len() != 64
            || !self.sha256.bytes().all(|b| b.is_ascii_hexdigit())
        {
            return Err("无效的 Windows 安装包信息。".into());
        }
        semver::Version::parse(label).map_err(|_| "无效的安装包版本。".into())
    }

    fn url(&self) -> Url {
        let mut url =
            Url::parse("https://github.com/Deng0430/delta-force-tactical-map/releases/download")
                .unwrap();
        url.path_segments_mut()
            .unwrap()
            .extend([&self.tag, &self.installer]);
        url
    }
}

fn trusted_asset_redirect(url: &Url) -> bool {
    url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && matches!(
            url.host_str(),
            Some("release-assets.githubusercontent.com" | "objects.githubusercontent.com")
        )
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Phase {
    Downloading,
    Cancelling,
    Cancelled,
    Failed,
    Ready,
}

impl Phase {
    fn active(self) -> bool {
        matches!(self, Self::Downloading | Self::Cancelling)
    }
}

#[derive(Clone, Serialize)]
struct Snapshot {
    id: u32,
    phase: Phase,
    received: u64,
    total: u64,
    error: Option<String>,
}

struct VerifiedInstaller {
    _directory: TempDir,
    path: PathBuf,
    size: u64,
    sha256: String,
}

struct JobData {
    snapshot: Snapshot,
    file: Option<Arc<VerifiedInstaller>>,
}

struct Job {
    id: u32,
    cancellation: CancellationToken,
    data: Mutex<JobData>,
}

#[derive(Default)]
pub struct UpdateDownloads(Mutex<(u32, Option<Arc<Job>>)>);

impl UpdateDownloads {
    fn job(&self, id: u32) -> Result<Arc<Job>, String> {
        self.0
            .lock()
            .unwrap()
            .1
            .as_ref()
            .filter(|job| job.id == id)
            .cloned()
            .ok_or_else(|| "这次下载已结束，请重新下载。".into())
    }
}

#[tauri::command]
pub fn update_download_start(
    app: tauri::AppHandle,
    downloads: tauri::State<UpdateDownloads>,
    installer: UpdateInstaller,
) -> Result<u32, String> {
    let version = installer.validate()?;
    let current = semver::Version::parse(env!("CARGO_PKG_VERSION")).unwrap();
    if !version.cmp_precedence(&current).is_gt() {
        return Err("安装包版本没有高于当前版本。".into());
    }
    let cache = app
        .path()
        .app_cache_dir()
        .map_err(|_| FILE_ERROR)?
        .join("app-updates");
    let mut state = downloads.0.lock().unwrap();
    if state
        .1
        .as_ref()
        .is_some_and(|job| job.data.lock().unwrap().snapshot.phase.active())
    {
        return Err("已有安装包正在下载。".into());
    }
    state.0 = state.0.wrapping_add(1);
    let id = state.0;
    let job = Arc::new(Job {
        id,
        cancellation: CancellationToken::new(),
        data: Mutex::new(JobData {
            snapshot: Snapshot {
                id,
                phase: Phase::Downloading,
                received: 0,
                total: installer.size,
                error: None,
            },
            file: None,
        }),
    });
    state.1 = Some(job.clone());
    tauri::async_runtime::spawn(async move {
        let result = tokio::select! {
            biased;
            _ = job.cancellation.cancelled() => None,
            result = download(&cache, installer, &job) => Some(result),
        };
        let mut data = job.data.lock().unwrap();
        data.snapshot.phase = match result {
            _ if job.cancellation.is_cancelled() => Phase::Cancelled,
            None => Phase::Cancelled,
            Some(Ok(file)) => {
                data.file = Some(Arc::new(file));
                Phase::Ready
            }
            Some(Err(error)) => {
                data.snapshot.error = Some(error);
                Phase::Failed
            }
        };
    });
    Ok(id)
}

#[tauri::command]
pub fn update_download_status(
    downloads: tauri::State<UpdateDownloads>,
    id: u32,
) -> Result<impl Serialize, String> {
    let job = downloads.job(id)?;
    let snapshot = job.data.lock().unwrap().snapshot.clone();
    Ok(snapshot)
}

#[tauri::command]
pub fn update_download_cancel(
    downloads: tauri::State<UpdateDownloads>,
    id: u32,
) -> Result<(), String> {
    let job = downloads.job(id)?;
    let mut data = job.data.lock().unwrap();
    if data.snapshot.phase.active() {
        data.snapshot.phase = Phase::Cancelling;
        job.cancellation.cancel();
    }
    Ok(())
}

#[tauri::command]
pub async fn update_download_open(
    downloads: tauri::State<'_, UpdateDownloads>,
    id: u32,
) -> Result<&'static str, String> {
    let job = downloads.job(id)?;
    let file = job
        .data
        .lock()
        .unwrap()
        .file
        .clone()
        .ok_or("请先完成下载和校验。")?;
    tauri::async_runtime::spawn_blocking(move || {
        // Keep the validated file read-locked until Windows has opened the installer.
        let mut options = std::fs::OpenOptions::new();
        options.read(true);
        #[cfg(windows)]
        std::os::windows::fs::OpenOptionsExt::share_mode(&mut options, 1); // FILE_SHARE_READ
        let mut input = options
            .open(&file.path)
            .map_err(|_| "找不到安装包，请重新下载。")?;
        if !verify_file(&mut input, file.size, &file.sha256) {
            return Err(INVALID_INSTALLER.to_owned());
        }
        open::that_detached(&file.path).map_err(|_| "未能打开系统安装程序。".to_owned())?;
        Ok("opened")
    })
    .await
    .map_err(|_| "未能打开系统安装程序。")?
}

fn verify_file(input: &mut impl Read, expected: u64, sha256: &str) -> bool {
    let mut hasher = Sha256::new();
    let Ok(count) = std::io::copy(&mut input.take(expected + 1), &mut hasher) else {
        return false;
    };
    count == expected && format!("{:x}", hasher.finalize()).eq_ignore_ascii_case(sha256)
}

async fn download(
    cache: &Path,
    installer: UpdateInstaller,
    job: &Job,
) -> Result<VerifiedInstaller, String> {
    let client = Client::builder()
        .https_only(true)
        .redirect(redirect::Policy::custom(|attempt| {
            if attempt.previous().len() <= 4 && trusted_asset_redirect(attempt.url()) {
                attempt.follow()
            } else {
                attempt.error("untrusted installer redirect")
            }
        }))
        .connect_timeout(Duration::from_secs(15))
        .read_timeout(Duration::from_secs(25))
        .build()
        .map_err(|_| "无法启动下载。")?;
    let mut response = client
        .get(installer.url())
        .header(header::ACCEPT_ENCODING, "identity")
        .send()
        .await
        .map_err(|_| "未能连接下载服务器，请检查网络后重试。")?;
    if response.status() != StatusCode::OK {
        return Err(format!(
            "无法下载安装包（HTTP {}）。",
            response.status().as_u16()
        ));
    }
    if response
        .content_length()
        .is_some_and(|size| size != installer.size)
    {
        return Err(INVALID_INSTALLER.into());
    }

    std::fs::create_dir_all(cache).map_err(|_| FILE_ERROR)?;
    let directory = tempfile::Builder::new()
        .prefix("download-")
        .tempdir_in(cache)
        .map_err(|_| FILE_ERROR)?;
    let partial = directory.path().join("installer.part");
    let mut file = tokio::fs::File::create(&partial)
        .await
        .map_err(|_| FILE_ERROR)?;
    let mut hasher = Sha256::new();
    let mut bytes = 0;
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "下载中断，请检查网络后重试。")?
    {
        bytes += chunk.len() as u64;
        if bytes > installer.size {
            return Err(INVALID_INSTALLER.into());
        }
        file.write_all(&chunk).await.map_err(|_| FILE_ERROR)?;
        hasher.update(chunk);
        job.data.lock().unwrap().snapshot.received = bytes;
    }
    if bytes != installer.size
        || !format!("{:x}", hasher.finalize()).eq_ignore_ascii_case(&installer.sha256)
    {
        return Err(INVALID_INSTALLER.into());
    }
    file.sync_all().await.map_err(|_| FILE_ERROR)?;
    drop(file);
    let path = directory.path().join(&installer.installer);
    tokio::fs::rename(partial, &path)
        .await
        .map_err(|_| FILE_ERROR)?;
    #[cfg(windows)]
    {
        // Preserve Windows' normal SmartScreen/Internet-origin handling for browserless downloads.
        let mut zone = path.as_os_str().to_os_string();
        zone.push(":Zone.Identifier");
        tokio::fs::write(PathBuf::from(zone), b"[ZoneTransfer]\r\nZoneId=3\r\n")
            .await
            .map_err(|_| "无法标记安装包的网络来源，请用浏览器下载。")?;
    }
    Ok(VerifiedInstaller {
        _directory: directory,
        path,
        size: installer.size,
        sha256: installer.sha256,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restricts_installers_and_redirects_to_the_official_windows_asset() {
        let mut installer = UpdateInstaller {
            tag: "v0.2.1-beta.2".into(),
            installer: "deltaforce-tactical-map-0.2.1-beta.2-webview2-setup.exe".into(),
            size: 10,
            sha256: "a".repeat(64),
        };
        assert!(installer.validate().is_ok());
        assert_eq!(installer.url().as_str(), "https://github.com/Deng0430/delta-force-tactical-map/releases/download/v0.2.1-beta.2/deltaforce-tactical-map-0.2.1-beta.2-webview2-setup.exe");
        installer.installer = "../setup.exe".into();
        assert!(installer.validate().is_err());
        for (url, allowed) in [
            ("https://release-assets.githubusercontent.com/file", true),
            (
                "https://release-assets.githubusercontent.com.evil.example/file",
                false,
            ),
            ("http://release-assets.githubusercontent.com/file", false),
            (
                "https://release-assets.githubusercontent.com:8443/file",
                false,
            ),
        ] {
            assert_eq!(trusted_asset_redirect(&Url::parse(url).unwrap()), allowed);
        }
    }

    #[test]
    fn rejects_truncated_oversized_and_changed_installers() {
        let bytes = b"verified payload";
        let sha = format!("{:x}", Sha256::digest(bytes));
        assert!(verify_file(&mut &bytes[..], bytes.len() as u64, &sha));
        assert!(!verify_file(&mut &bytes[..5], bytes.len() as u64, &sha));
        assert!(!verify_file(&mut &bytes[..], 5, &sha));
        let changed = b"verified payloac";
        assert_eq!(bytes.len(), changed.len());
        assert!(!verify_file(&mut &changed[..], bytes.len() as u64, &sha));
    }

    #[tokio::test]
    #[ignore = "requires a live release asset; set DF_UPDATE_SMOKE_TAG, DF_UPDATE_SMOKE_SIZE and DF_UPDATE_SMOKE_SHA256"]
    async fn downloads_and_verifies_a_live_windows_release_asset() {
        let tag = std::env::var("DF_UPDATE_SMOKE_TAG").unwrap();
        let version = tag.strip_prefix('v').unwrap_or(&tag);
        let installer = UpdateInstaller {
            installer: format!("deltaforce-tactical-map-{version}-webview2-setup.exe"),
            size: std::env::var("DF_UPDATE_SMOKE_SIZE")
                .unwrap()
                .parse()
                .unwrap(),
            sha256: std::env::var("DF_UPDATE_SMOKE_SHA256").unwrap(),
            tag,
        };
        installer.validate().unwrap();
        let expected_bytes = installer.size;
        let job = Job {
            id: 1,
            cancellation: CancellationToken::new(),
            data: Mutex::new(JobData {
                snapshot: Snapshot {
                    id: 1,
                    phase: Phase::Downloading,
                    received: 0,
                    total: expected_bytes,
                    error: None,
                },
                file: None,
            }),
        };
        let cache = tempfile::tempdir().unwrap();
        let verified = download(cache.path(), installer, &job).await.unwrap();
        assert_eq!(job.data.lock().unwrap().snapshot.received, expected_bytes);
        let mut input = std::fs::File::open(&verified.path).unwrap();
        assert!(verify_file(&mut input, verified.size, &verified.sha256));
    }
}
