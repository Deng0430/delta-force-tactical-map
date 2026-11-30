import type { OpenPathOptions, PlatformAdapter, PlatformKind } from './types'
import { desktopFailure, desktopInvoke, desktopSaveBlob, isDesktopShell } from './desktop'
import { publicPath } from '../utils/publicPath'

interface CapacitorBridge {
  getPlatform?: () => string
  isNativePlatform?: () => boolean
}

function capacitorBridge(): CapacitorBridge | undefined {
  return (globalThis as typeof globalThis & { Capacitor?: CapacitorBridge }).Capacitor
}

function detectPlatformKind(): PlatformKind {
  const demoParams = new URLSearchParams(window.location.search)
  if (import.meta.env.DEV && demoParams.get('platformDemo') === 'android') return 'android'
  if (demoParams.get('cinematicDemoFrame') === '1' && demoParams.get('platformDemo') === 'android') return 'android'
  const capacitor = capacitorBridge()
  if (capacitor?.getPlatform?.() === 'android') return 'android'
  if (isDesktopShell()) return 'desktop'
  return 'web'
}

const kind = detectPlatformKind()
let desktopFullscreen = false

function openPath(path: string, options: OpenPathOptions = {}): Window | null {
  if (kind === 'desktop' && !options.replaceCurrent) {
    void desktopInvoke('open_view', { path }).catch(desktopFailure)
    return null
  }
  if (options.replaceCurrent || kind === 'android') {
    window.location.assign(publicPath(path))
    return window
  }
  return window.open(publicPath(path), options.target, options.features)
}

async function toggleFullscreen(): Promise<void> {
  if (kind === 'desktop') {
    desktopFullscreen = await desktopInvoke<boolean>('toggle_fullscreen')
    document.dispatchEvent(new Event('fullscreenchange'))
    return
  }
  if (document.fullscreenElement) {
    await document.exitFullscreen?.()
    return
  }
  await document.documentElement.requestFullscreen?.()
}

if (kind === 'desktop') {
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && desktopFullscreen) void toggleFullscreen().catch(desktopFailure)
  })
}

async function downloadText(filename: string, text: string, mime?: string): Promise<void> {
  if (kind === 'android' && capacitorBridge()?.isNativePlatform?.() === true) {
    try {
      const [{ Directory, Encoding, Filesystem }, { Share }] = await Promise.all([
        import('@capacitor/filesystem'),
        import('@capacitor/share'),
      ])
      const result = await Filesystem.writeFile({
        path: `exports/${Date.now()}_${filename}`,
        data: text,
        directory: Directory.Cache,
        encoding: Encoding.UTF8,
        recursive: true,
      })
      await Share.share({
        title: filename,
        url: result.uri,
        dialogTitle: '导出到',
      })
    } catch (error) {
      // 用户关闭系统分享面板属于正常操作。
      if (!/cancel/i.test(String(error))) console.error('Android 文件导出失败', error)
    }
    return
  }

  const contentType = mime ?? (filename.toLowerCase().endsWith('.json') ? 'application/json' : 'text/html')
  const blob = new Blob([text], { type: `${contentType};charset=utf-8` })
  await downloadBlob(filename, blob)
}

async function downloadBlob(filename: string, blob: Blob): Promise<void> {
  if (kind === 'desktop') return desktopSaveBlob(filename, blob)
  if (kind === 'android' && capacitorBridge()?.isNativePlatform?.() === true) {
    const [{ Directory, Filesystem }, { Share }] = await Promise.all([
      import('@capacitor/filesystem'), import('@capacitor/share'),
    ])
    const base64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onerror = () => reject(reader.error ?? new Error('图片读取失败'))
      reader.onload = () => resolve(String(reader.result).split(',')[1])
      reader.readAsDataURL(blob)
    })
    const result = await Filesystem.writeFile({
      path: `exports/${Date.now()}_${filename}`, data: base64, directory: Directory.Cache, recursive: true,
    })
    // 不指定 UTF8 编码：PNG 必须作为 base64 二进制写入。
    try {
      await Share.share({ title: filename, url: result.uri, dialogTitle: '导出图片到' })
    } catch (error) {
      if (!/cancel/i.test(String(error))) throw error
    }
    return
  }
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  window.setTimeout(() => {
    anchor.remove()
    URL.revokeObjectURL(url)
  }, 30_000)
}

export const platform: PlatformAdapter = {
  kind,
  isNative: kind === 'desktop' || capacitorBridge()?.isNativePlatform?.() === true,
  openPath,
  focusParentOrOpen(path, options) {
    if (kind !== 'android' && window.opener && !window.opener.closed) {
      window.opener.focus()
      return window.opener
    }
    return openPath(path, options)
  },
  closeCurrentView() {
    if (kind === 'desktop') void desktopInvoke('close_view').catch(desktopFailure)
    else if (kind === 'android' && window.history.length > 1) window.history.back()
    else window.close()
  },
  isFullscreen: () => kind === 'desktop' ? desktopFullscreen : Boolean(document.fullscreenElement),
  toggleFullscreen,
  downloadText,
  downloadBlob,
}

export type { OpenPathOptions, PlatformAdapter, PlatformKind } from './types'
