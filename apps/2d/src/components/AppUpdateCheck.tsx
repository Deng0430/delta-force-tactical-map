import { useCallback, useEffect, useRef, useState } from 'react'
import { version as currentVersion } from '../../package.json'
import { checkAppUpdate, isUpdateDeferred, RELEASES_URL, type AppUpdate, type UpdatePlatform } from '../utils/appUpdates'
import { useInstallerDownload } from './useInstallerDownload'
import './AppUpdateCheck.css'

type CheckState =
  | { status: 'idle' | 'checking' | 'current' | 'error' }
  | { status: 'available'; update: AppUpdate; wasDeferred: boolean }
  | { status: 'deferred'; version: string }

export default function AppUpdateCheck({ platform }: { platform: UpdatePlatform }) {
  const [result, setResult] = useState<CheckState>({ status: 'idle' })
  const activeRequest = useRef<AbortController | null>(null)
  const deferredInSession = useRef<string | null>(null)
  const deferKey = 'deltaforce-update-deferred-' + platform
  const installer = useInstallerDownload(platform)
  const { download, downloading, opening, openNotice } = installer
  const activeTransfer = download.phase === 'downloading' || download.phase === 'cancelling' ? download : undefined
  const installerBusy = downloading || opening

  function manualCheck() {
    installer.reset()
    void check(true)
  }

  const check = useCallback(async (manual: boolean) => {
    if (activeRequest.current) return
    const controller = new AbortController()
    activeRequest.current = controller
    setResult({ status: 'checking' })
    try {
      const update = await checkAppUpdate(currentVersion, platform, controller.signal)
      if (activeRequest.current !== controller) return
      if (!update) {
        setResult({ status: manual ? 'current' : 'idle' })
        return
      }
      let deferred = deferredInSession.current
      try { deferred ??= localStorage.getItem(deferKey) } catch { /* storage can be disabled */ }
      const wasDeferred = isUpdateDeferred(update.version, deferred)
      setResult(!manual && wasDeferred ? { status: 'idle' } : { status: 'available', update, wasDeferred })
    } catch {
      if (activeRequest.current === controller) setResult({ status: manual ? 'error' : 'idle' })
    } finally {
      if (activeRequest.current === controller) activeRequest.current = null
    }
  }, [deferKey, platform])

  useEffect(() => {
    // A cold start may surface an update in the existing welcome window; it never blocks entry.
    const start = window.setTimeout(() => void check(false), 0)
    return () => {
      window.clearTimeout(start)
      activeRequest.current?.abort()
      activeRequest.current = null
    }
  }, [check])

  function defer(version: string) {
    deferredInSession.current = version
    try { localStorage.setItem(deferKey, version) } catch { /* leave the in-memory preference usable */ }
    setResult({ status: 'deferred', version })
  }

  return (
    <div className="app-update-check">
      <div className="app-update-check-row">
        <span>当前版本 <b>v{currentVersion}</b></span>
        <button type="button" disabled={result.status === 'checking' || installerBusy} onClick={manualCheck}>
          {result.status === 'checking' ? '检查中…' : '检查更新'}
        </button>
      </div>
      <div className="app-update-check-status" role="status">
        {result.status === 'current' && '没有适用于此设备的更新。'}
        {result.status === 'deferred' && <>已暂缓 v{result.version}，仍可手动检查。</>}
        {result.status === 'error' && (
          <>暂时无法检查更新，请确认网络后重试，或<a href={RELEASES_URL} rel="noopener noreferrer">查看发布页</a>。</>
        )}
        {result.status === 'available' && (
          <div className="app-update-offer">
            <div className="app-update-offer-title">
              <span>发现新版本 <b>v{result.update.version}</b></span>
              {result.update.isPreview && <span className="app-update-preview">测试版</span>}
              {result.wasDeferred && <span>已暂缓</span>}
            </div>
            {downloading && (
              <div className="app-update-transfer">
                <div className="app-update-check-row">
                  <span>{!activeTransfer ? '正在连接下载服务器…' : activeTransfer.phase === 'cancelling' ? '正在取消…' :
                    activeTransfer.received >= activeTransfer.total ? '正在校验安装包…' : '正在下载安装包…'}</span>
                  {activeTransfer && (
                    <span className="app-update-transfer-size" aria-live="off">
                      {(activeTransfer.received / (1024 * 1024)).toFixed(1)} / {(activeTransfer.total / (1024 * 1024)).toFixed(1)} MiB
                    </span>
                  )}
                </div>
                <progress aria-label="安装包下载进度" max={activeTransfer?.total ?? 1} value={activeTransfer?.received} />
                <span className="app-update-transfer-hint">关闭此弹窗将取消下载。</span>
              </div>
            )}
            {download.phase === 'failed' && <p className="app-update-transfer-warning">{download.error || '下载失败，请重试。'}</p>}
            {download.phase === 'cancelled' && <p className="app-update-transfer-hint">已取消下载。</p>}
            {download.phase === 'ready' && <p className="app-update-transfer-ready">安装包已下载并通过校验。</p>}
            {openNotice && <p className={openNotice.failed ? 'app-update-transfer-warning' : 'app-update-transfer-hint'}>{openNotice.text}</p>}
            <div className="app-update-offer-actions">
              {downloading ? (
                <button type="button" disabled={download.phase === 'cancelling'} onClick={installer.cancel}>取消下载</button>
              ) : download.phase === 'ready' ? (
                <button type="button" className="app-update-download" disabled={opening} onClick={() => void installer.open()}>
                  {opening ? '正在打开…' : '打开安装包'}
                </button>
              ) : null}
              {!installerBusy && result.update.installer && (download.phase !== 'ready' || openNotice?.failed) && (
                <button type="button" className="app-update-download" onClick={() => {
                  if (result.update.installer) void installer.start(result.update.installer)
                }}>{download.phase === 'idle' ? '下载更新' : '重新下载'}</button>
              )}
              {(!result.update.installer || download.phase === 'failed' || openNotice?.failed) && (
                <a className="app-update-download" href={result.update.downloadUrl} rel="noopener noreferrer">用浏览器下载</a>
              )}
              {!installerBusy && download.phase !== 'ready' && <button type="button" onClick={() => defer(result.update.version)}>暂缓此版本</button>}
              <a href={result.update.releaseUrl} rel="noopener noreferrer">更新说明</a>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
