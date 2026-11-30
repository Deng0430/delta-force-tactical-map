/** The web/Android bundles never load Tauri APIs unless the native bridge exists. */
export function isDesktopShell(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

export async function desktopInvoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core')
  return invoke<T>(command, args)
}

export async function desktopSaveBlob(filename: string, blob: Blob): Promise<void> {
  const { invoke } = await import('@tauri-apps/api/core')
  await invoke<boolean>('save_export', new Uint8Array(await blob.arrayBuffer()), {
    headers: { 'x-export-filename': encodeURIComponent(filename) },
  })
}

export function desktopFailure(error: unknown): void {
  console.error('[desktop]', error)
  window.alert(`桌面操作失败：${String(error)}`)
}

export const DESKTOP_MIGRATION_KEY = 'deltaforce-desktop-migration-v1'

/** Transactional localStorage import: no overwrites, and undo every new key on quota failure. */
export function importLegacyEntries(storage: Storage, entries: Record<string, string>): number {
  const pending = Object.entries(entries).filter(([key]) => key.startsWith('deltaforce-')
    && key !== DESKTOP_MIGRATION_KEY && storage.getItem(key) === null)
  for (const [key, value] of pending) {
    if (typeof value !== 'string') throw new Error(`无效旧版存档：${key}`)
    if (key === 'deltaforce-tactical-map-v1' || key === 'deltaforce-mode-configs-v1') JSON.parse(value)
  }
  const written: string[] = []
  try {
    for (const [key, value] of pending) { storage.setItem(key, value); written.push(key) }
    storage.setItem(DESKTOP_MIGRATION_KEY, 'imported')
  } catch (error) {
    for (const key of written) storage.removeItem(key)
    throw error
  }
  return written.length
}

export async function initializeDesktop(): Promise<void> {
  if (!isDesktopShell()) return
  // target=_blank must open in the default browser, not a privileged embedded window.
  document.addEventListener('click', (event) => {
    const anchor = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null
    if (!anchor || !/^https?:/.test(anchor.href) || new URL(anchor.href).origin === window.location.origin) return
    event.preventDefault()
    void desktopInvoke('open_external', { url: anchor.href }).catch(desktopFailure)
  }, true)
  if (localStorage.getItem(DESKTOP_MIGRATION_KEY)) return
  if (localStorage.getItem('deltaforce-tactical-map-v1') || localStorage.getItem('deltaforce-mode-configs-v1')) {
    localStorage.setItem(DESKTOP_MIGRATION_KEY, 'existing')
    return
  }
  const old = await desktopInvoke<{ entries: Record<string, string>; backup_path: string } | null>('legacy_storage')
  if (!old || Object.keys(old.entries).length === 0) {
    localStorage.setItem(DESKTOP_MIGRATION_KEY, 'none')
    return
  }
  if (window.confirm('检测到旧版桌面端存档。是否导入战术部署、模式配置与偏好？\n\n旧版文件不会修改，已另存迁移备份。取消将从空白开始。')) {
    importLegacyEntries(localStorage, old.entries)
  } else localStorage.setItem(DESKTOP_MIGRATION_KEY, 'skipped')
}

/** On migration failure do not mount React: default auto-save must not mask old data. */
export function showDesktopBootError(error: unknown): void {
  const root = document.getElementById('app')!
  root.replaceChildren()
  root.style.cssText = 'display:grid;place-content:center;gap:20px;padding:40px;box-sizing:border-box;color:#eee;font:16px/1.7 system-ui;background:#080b0c'
  const heading = document.createElement('h2')
  heading.textContent = '旧版存档迁移尚未完成'
  const detail = document.createElement('p')
  detail.textContent = String(error)
  const retry = document.createElement('button')
  retry.textContent = '重试迁移'
  retry.onclick = () => window.location.reload()
  const skip = document.createElement('button')
  skip.textContent = '暂不迁移，从空白开始'
  skip.onclick = () => {
    if (window.confirm('旧版数据仍会保留，但本次将从空白开始。确定继续？')) {
      localStorage.setItem(DESKTOP_MIGRATION_KEY, 'skipped')
      window.location.reload()
    }
  }
  root.append(heading, detail, retry, skip)
}
