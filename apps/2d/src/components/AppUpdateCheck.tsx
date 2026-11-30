import { useCallback, useEffect, useRef, useState } from 'react'
import { version as currentVersion } from '../../package.json'
import { checkAppUpdate, isUpdateDeferred, RELEASES_URL, type AppUpdate, type UpdatePlatform } from '../utils/appUpdates'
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

  const check = useCallback(async (manual: boolean) => {
    if (activeRequest.current) return
    const controller = new AbortController()
    activeRequest.current = controller
    setResult({ status: 'checking' })
    const timeout = window.setTimeout(() => controller.abort(), 8_000)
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
      window.clearTimeout(timeout)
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
        <button type="button" disabled={result.status === 'checking'} onClick={() => void check(true)}>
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
            <div className="app-update-offer-actions">
              <a className="app-update-download" href={result.update.downloadUrl} rel="noopener noreferrer">{platform === 'desktop' ? '下载 Windows 版' : '下载 Android 版'}</a>
              <button type="button" onClick={() => defer(result.update.version)}>暂缓此版本</button>
              <a href={result.update.releaseUrl} rel="noopener noreferrer">更新说明</a>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
