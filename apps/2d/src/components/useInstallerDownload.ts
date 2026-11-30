import { useEffect, useRef, useState } from 'react'
import { cancelInstallerDownload, getInstallerProgress, openVerifiedInstaller, startInstallerDownload, type InstallerProgress } from '../platform/updateInstaller'
import type { UpdateInstaller, UpdatePlatform } from '../utils/appUpdates'

interface Transfer { id?: number; cancelled: boolean }

type DownloadState = InstallerProgress | { phase: 'idle' | 'starting' } | { phase: 'failed'; error: string }

function message(error: unknown, fallback: string) {
  if (typeof error === 'string' && error) return error
  if (error instanceof Error && error.message) return error.message
  return fallback
}

export function useInstallerDownload(platform: UpdatePlatform) {
  const [download, setDownload] = useState<DownloadState>({ phase: 'idle' })
  const [opening, setOpening] = useState(false)
  const [openNotice, setOpenNotice] = useState<{ text: string; failed: boolean }>()
  const transfer = useRef<Transfer | null>(null)
  const alive = useRef(false)
  const openPending = useRef(false)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      const active = transfer.current
      transfer.current = null
      if (active?.id !== undefined) void cancelInstallerDownload(platform, active.id).catch(() => {})
    }
  }, [platform])

  function reset() {
    setDownload({ phase: 'idle' })
    setOpenNotice(undefined)
  }

  async function start(installer: UpdateInstaller) {
    if (transfer.current || openPending.current) return
    const operation: Transfer = { cancelled: false }
    transfer.current = operation
    setOpenNotice(undefined)
    setDownload({ phase: 'starting' })
    try {
      const id = await startInstallerDownload(platform, installer)
      operation.id = id
      if (transfer.current !== operation || operation.cancelled) await cancelInstallerDownload(platform, id)
      while (transfer.current === operation) {
        const progress = await getInstallerProgress(platform, id)
        if (transfer.current !== operation) return
        setDownload(progress)
        if (progress.phase !== 'downloading' && progress.phase !== 'cancelling') break
        await new Promise<void>((resolve) => window.setTimeout(resolve, 250))
      }
    } catch (error) {
      if (operation.id !== undefined) void cancelInstallerDownload(platform, operation.id).catch(() => {})
      if (transfer.current === operation) setDownload({ phase: 'failed', error: message(error, '无法下载，请重试。') })
    } finally {
      if (transfer.current === operation) transfer.current = null
    }
  }

  function cancel() {
    const active = transfer.current
    if (!active) return
    active.cancelled = true
    if (active.id !== undefined) void cancelInstallerDownload(platform, active.id).catch(() => {})
  }

  async function open() {
    if (download.phase !== 'ready' || openPending.current) return
    openPending.current = true
    setOpening(true)
    setOpenNotice(undefined)
    try {
      const outcome = await openVerifiedInstaller(platform, download.id)
      if (alive.current) setOpenNotice({ failed: false, text: outcome === 'permission_required'
        ? '请在系统设置中允许安装，返回应用后再点「打开安装包」。'
        : '已打开系统安装程序，请按系统提示完成安装。' })
    } catch (error) {
      if (alive.current) setOpenNotice({ failed: true, text: message(error, '未能打开安装包，请重试。') })
    } finally {
      openPending.current = false
      if (alive.current) setOpening(false)
    }
  }

  const downloading = download.phase === 'starting' || download.phase === 'downloading' || download.phase === 'cancelling'
  return { download, downloading, opening, openNotice, start, cancel, open, reset }
}
