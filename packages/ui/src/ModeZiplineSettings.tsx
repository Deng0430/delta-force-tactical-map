import { useEffect, useState } from 'react'
import {
  bindZipline, createZipline, finiteMapNumber, pairedZipline, unbindZipline, ziplinePeers,
  type EditableMapProp,
} from '../../core/src/mode-map-authoring'
import { ZiplineToolIcon, type ZiplineOrientation } from './ModeZiplinePlacement'

export default function ModeZiplineSettings<T extends EditableMapProp>({ selected, props, newUid, onSave }: {
  selected: T
  props: T[]
  newUid: (prefix: string) => string
  onSave: (props: T[]) => void
}) {
  const paired = pairedZipline(props, selected)
  const currentType = selected.zipline?.orientation ?? 'span'
  const selectedHeight = selected.zipline?.elevationMeters
  const pairedHeight = paired?.zipline?.elevationMeters
  const reverse = paired && (currentType === 'vertical'
    ? (selectedHeight ?? Infinity) > (pairedHeight ?? Infinity) : selected.zipline?.endpoint === 'red')
  const first = reverse ? paired : selected
  const second = reverse ? selected : paired
  const firstHeight = first.zipline?.elevationMeters
  const secondHeight = second?.zipline?.elevationMeters
  const [type, setType] = useState<ZiplineOrientation>(currentType)
  const [peerUid, setPeerUid] = useState('')
  const [a, setA] = useState(firstHeight == null ? '' : String(firstHeight))
  const [b, setB] = useState(secondHeight == null ? '' : String(secondHeight))
  const [error, setError] = useState('')
  useEffect(() => {
    setType(currentType)
    setA(firstHeight == null ? '' : String(firstHeight))
    setB(secondHeight == null ? '' : String(secondHeight))
    setPeerUid('')
    setError('')
  }, [selected.uid, currentType, firstHeight, secondHeight, paired?.uid])

  const save = () => {
    const lineId = selected.zipline?.lineId ?? newUid('mode_zipline')
    if (type === 'vertical') {
      const lower = finiteMapNumber(a)
      const upper = finiteMapNumber(b)
      if (lower == null || upper == null || upper <= lower) {
        setError('请输入有效的上下高度，顶部须高于底部。')
        return
      }
      if (!selected.zipline) {
        const result = createZipline({
          orientation: 'vertical', anchor: [selected.lat, selected.lng], lower, upper,
        }, selected.stageId, lineId, [selected.uid, newUid('mode_prop')])
        if (!result.ok) return setError(result.error)
        // Preserve any other runtime fields of the legacy point.
        const lowerEnd = { ...selected, ...result.value[0] }
        const upperEnd = { ...selected, ...result.value[1] }
        onSave([...props.map((prop) => prop.uid === selected.uid ? lowerEnd : prop), upperEnd])
        return
      }
    }
    const result = bindZipline(props, first.uid, second?.uid ?? peerUid, type, a, b, lineId)
    if (result.ok) onSave(result.value)
    else setError(result.error)
  }
  const unbind = () => {
    const result = unbindZipline(props, selected.uid)
    if (result.ok) onSave(result.value)
    else setError(result.error)
  }
  const broken = Boolean(selected.zipline && !paired)
  const options = !selected.zipline && type === 'span' ? ziplinePeers(props, selected) : []

  return <section className="mode-zipline-settings" aria-label="滑索标定属性">
    <header><ZiplineToolIcon orientation={type} /><strong>{selected.zipline ? type === 'span' ? '倾斜滑索' : '垂直滑索' : '标定已有滑索'}</strong></header>
    {!selected.zipline && <label className="mode-config-field"><span>滑索类型</span>
      <select value={type} onChange={(event) => { setType(event.target.value as ZiplineOrientation); setError('') }}>
        <option value="span">倾斜滑索</option><option value="vertical">垂直滑索</option>
      </select>
    </label>}
    {broken ? <small role="status">缺少可识别的另一端，请解除原绑定后重新标定。</small> : <>
      {type === 'span' && !paired ? <label className="mode-config-field"><span>B 端（仅限同阶段草稿）</span>
        <select value={peerUid} onChange={(event) => { setPeerUid(event.target.value); setError('') }}>
          <option value="">选择另一处未绑定的滑索</option>
          {options.map((prop) => <option key={prop.uid} value={prop.uid}>{prop.lat.toFixed(3)}, {prop.lng.toFixed(3)}</option>)}
        </select>
      </label> : null}
      <div className="mode-zipline-height-fields">
        <label className="mode-config-field"><span>{type === 'span' ? 'A 端高度（可留空）' : '底部高度（米）'}</span>
          <input type="number" step="any" value={a} onChange={(event) => { setA(event.target.value); setError('') }} /></label>
        <label className="mode-config-field"><span>{type === 'span' ? 'B 端高度（可留空）' : '顶部高度（米）'}</span>
          <input type="number" step="any" value={b} onChange={(event) => { setB(event.target.value); setError('') }} /></label>
      </div>
      <small>{type === 'span' ? '两端坐标可分别拖动。两端高度可按同一基准填写，单位为米。' : '地图上只显示一个带角标的图标，拖动时上下端一起移动。'}</small>
    </>}
    {error ? <small role="alert">{error}</small> : null}
    <div className="mode-config-actions">
      {selected.zipline && (type === 'span' || broken) ? <button type="button" onClick={unbind}>解除绑定</button> : null}
      {!broken ? <button className="primary" type="button" disabled={type === 'span' && !(paired || peerUid)} onClick={save}>保存滑索</button> : null}
    </div>
  </section>
}
