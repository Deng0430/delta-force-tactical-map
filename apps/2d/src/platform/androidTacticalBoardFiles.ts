import { registerPlugin, type PluginListenerHandle } from '@capacitor/core'
import { useEffect, useEffectEvent } from 'react'
import { platform } from './index'

const tacticalBoardFiles = registerPlugin<{
  addListener(event: 'sharedBoardAvailable', callback: () => void): Promise<PluginListenerHandle>
  takeSharedBoard(): Promise<{ content?: string; error?: string }>
  openChatApp(options: { source: 'wechat' | 'qq' }): Promise<void>
}>('TacticalBoardFiles')

export function openTacticalBoardChat(source: 'wechat' | 'qq') {
  return tacticalBoardFiles.openChatApp({ source })
}

export function useAndroidTacticalBoardShare(onImport: (content: string) => void, enabled: boolean) {
  const importBoard = useEffectEvent(onImport)

  useEffect(() => {
    if (platform.kind !== 'android' || !enabled) return
    let active = true
    let draining = false
    let requested = false

    async function drain() {
      requested = true
      if (draining || !active) return
      draining = true
      try {
        while (active && requested) {
          requested = false
          const { content, error } = await tacticalBoardFiles.takeSharedBoard()
          if (!active) return
          if (error) window.alert(error)
          else if (content !== undefined) importBoard(content.replace(/^\uFEFF/, ''))
          if (error || content !== undefined) requested = true
        }
      } catch (error) {
        if (active) console.error('无法接收安卓分享文件', error)
      } finally {
        draining = false
      }
    }

    const listener = tacticalBoardFiles.addListener('sharedBoardAvailable', () => { void drain() })
    void listener.then(() => drain()).catch((error) => console.error('无法监听安卓分享文件', error))
    return () => {
      active = false
      void listener.then((handle) => handle.remove()).catch(() => {})
    }
  }, [enabled])
}
