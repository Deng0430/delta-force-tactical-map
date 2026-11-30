import { useEffect, useId, useRef, useState } from 'react'
import { finiteMapNumber, type MapCoordinates, type ZiplinePlacement } from '../../core/src/mode-map-authoring'
import { publicPath } from './public-path'

export type ZiplineOrientation = ZiplinePlacement['orientation']

const LABELS = { span: '倾斜滑索', vertical: '垂直滑索' }

export function ZiplineToolIcon({ orientation }: { orientation: ZiplineOrientation }) {
  return <span className="mode-zipline-tool-icon" aria-hidden="true">
    <img src={publicPath('/icons/map-props/q_hs.png')} width={20} height={20} alt="" draggable={false} />
    {orientation === 'vertical' && <span className="prop-zipline-vertical">⊥</span>}
  </span>
}

export function ZiplinePaletteTools({ matches, selected, onSelect }: {
  matches: (label: string) => boolean
  selected?: ZiplineOrientation
  onSelect: (orientation: ZiplineOrientation) => void
}) {
  return (['span', 'vertical'] as const).filter((type) => matches(LABELS[type])).map((type) =>
    <button key={type} type="button" className={selected === type ? 'active' : ''} aria-pressed={selected === type} onClick={() => onSelect(type)}>
      <ZiplineToolIcon orientation={type} />
      <span><strong>{LABELS[type]}</strong><small>{type === 'span' ? '标记 A、B 两端' : '标记位置和上下高度'}</small></span>
      <em aria-hidden="true">＋</em>
    </button>)
}

export function useModeZiplinePlacement(
  request: { orientation: ZiplineOrientation } | null,
  context: string,
  commit: (placement: ZiplinePlacement) => string | undefined,
) {
  const [draft, setDraft] = useState<{ request: object; context: string; start: MapCoordinates; error?: string } | null>(null)
  const active = request != null && draft?.request === request && draft.context === context ? draft : null
  const start = active?.start
  function place(point: MapCoordinates) {
    if (!request) return
    if (!start) {
      setDraft({ request, context, start: point })
    } else if (request.orientation === 'span') {
      const error = commit({ orientation: 'span', start, end: point })
      setDraft(error ? { request, context, start, error } : null)
    }
  }
  const finishVertical = (lower: number, upper: number) => {
    if (!start || request?.orientation !== 'vertical') return
    const error = commit({ orientation: 'vertical', anchor: start, lower, upper })
    if (!error) setDraft(null)
    return error
  }
  const hint = request?.orientation === 'vertical'
    ? '点击地图标记垂直滑索位置'
    : start ? '点击地图标定 B 端（终点）' : '点击地图标定 A 端（起点）'
  return { start, place, finishVertical, hint, error: active?.error }
}

export function ZiplinePlacementBar({ orientation, hint, error, onCancel }: {
  orientation: ZiplineOrientation
  hint: string
  error?: string
  onCancel: () => void
}) {
  return <div className="mode-zipline-map-actions" role="toolbar" aria-label="滑索标定">
    <ZiplineToolIcon orientation={orientation} />
    <div aria-live="polite"><strong>{LABELS[orientation]}</strong><small>{error ?? hint}</small></div>
    <button type="button" onClick={onCancel}>取消</button>
  </div>
}

export function VerticalZiplineDialog({ onSave, onCancel }: {
  onSave: (lower: number, upper: number) => string | undefined
  onCancel: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const [lower, setLower] = useState('')
  const [upper, setUpper] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    const node = dialog.current
    node?.showModal()
    return () => node?.close()
  }, [])
  return <dialog ref={dialog} className="mode-zipline-dialog" aria-labelledby={titleId} onCancel={(event) => { event.preventDefault(); onCancel() }}>
    <form onSubmit={(event) => {
      event.preventDefault()
      const min = finiteMapNumber(lower)
      const max = finiteMapNumber(upper)
      if (min == null || max == null || max <= min) {
        setError('请输入有效的上下高度，顶部须高于底部。')
        return
      }
      setError(onSave(min, max) ?? '')
    }}>
      <header><ZiplineToolIcon orientation="vertical" /><h2 id={titleId}>垂直滑索高度</h2></header>
      <p>上下端共用选定的地图位置。高度请使用同一基准，单位为米。</p>
      <div className="mode-zipline-height-fields">
        <label>底部高度<input autoFocus type="number" step="any" value={lower} onChange={(event) => { setLower(event.target.value); setError('') }} /></label>
        <label>顶部高度<input type="number" step="any" value={upper} onChange={(event) => { setUpper(event.target.value); setError('') }} /></label>
      </div>
      {error ? <small role="alert">{error}</small> : null}
      <footer><button type="button" onClick={onCancel}>取消</button><button type="submit" className="primary">保存滑索</button></footer>
    </form>
  </dialog>
}
