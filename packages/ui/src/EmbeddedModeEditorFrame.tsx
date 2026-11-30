import { Component, Suspense, useEffect, useRef, type ReactNode } from 'react'
import type { GameDataPlatform } from '../../core/src/contracts'
import type { Side } from '../../core/src/tactical-controls'
import './embedded-mode-editor.css'

export interface ModeEditorContext {
  mapId: string
  profileId: string
  gameDataPlatform: GameDataPlatform
  stageId: string
  view: Side
}

export type ModeEditorReturnAction = 'return' | 'apply'

export interface EmbeddedModeEditor<Store> {
  context: ModeEditorContext
  initialStore: Store
  onReturn: (store: Store, action: ModeEditorReturnAction) => void
}

class EditorLoadBoundary extends Component<{ children: ReactNode; onReturn: () => void }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  render() {
    if (!this.state.failed) return this.props.children
    return (
      <div className="mode-editor-entry-status" role="alert">
        <p>暂时无法打开地图编辑器。</p>
        <button type="button" onClick={this.props.onReturn}>返回战术地图</button>
      </div>
    )
  }
}

/** The entering surface animates without keeping a second live canvas underneath it. */
export default function EmbeddedModeEditorFrame({ children, onReturn }: { children: ReactNode; onReturn: () => void }) {
  const frame = useRef<HTMLDivElement | null>(null)
  useEffect(() => { frame.current?.focus({ preventScroll: true }) }, [])
  return (
    <div className="mode-editor-entry" tabIndex={-1} ref={frame}>
      <EditorLoadBoundary onReturn={onReturn}>
        <Suspense fallback={
          <div className="mode-editor-entry-status" role="status">
            <p>正在打开地图编辑器…</p>
            <button type="button" onClick={onReturn}>返回战术地图</button>
          </div>
        }>
          {children}
        </Suspense>
      </EditorLoadBoundary>
    </div>
  )
}
