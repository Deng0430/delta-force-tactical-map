import { useEffect, useId, useState } from 'react'
import { compileRefreshRule, type RefreshRuleDraft, type RefreshRuleFields, type RefreshStageTarget, type RefreshTriggerKind } from '../../core/src/mode-map-authoring'

interface VehicleOption { icon: string; name: string }
interface EditableRule extends RefreshRuleFields {
  uid: string
  vehicle: VehicleOption
  verification: 'draft' | 'confirmed'
}

interface Props {
  mapName: string
  stageId: string
  stages: readonly RefreshStageTarget[]
  vehicles: readonly VehicleOption[]
  rules: readonly EditableRule[]
  onSave: (fields: RefreshRuleFields, vehicleIcon: string, ruleUid: string) => string | null
  onUnlock: (ruleUid: string) => void
}

const CONDITIONS: { type: RefreshTriggerKind; title: string; example: string }[] = [
  { type: 'tickets', title: '进攻方兵力', example: '例如 125' },
  { type: 'match-time', title: '比赛时间', example: '例如 18:00，或秒数' },
  { type: 'objective-countdown', title: '据点倒计时', example: '剩余秒数，例如 10' },
  { type: 'objective-captured', title: '据点占领', example: '需占领的据点，例如 B1' },
  { type: 'map-event', title: '地图事件', example: '填写对局状态中使用的事件名称' },
]

function draftFor(rule: EditableRule | undefined, stageId: string): RefreshRuleDraft {
  return rule ? {
    objective: rule.objective,
    side: rule.side,
    action: rule.action,
    trigger: { type: rule.trigger.type, value: String(rule.trigger.value) },
    quantity: String(rule.quantity),
    note: rule.note,
  } : {
    objective: stageId,
    side: 'attack',
    action: 'refresh',
    trigger: { type: 'match-time', value: '' },
    quantity: '1',
    note: '',
  }
}

export default function ModeRefreshRuleEditor({ mapName, stageId, stages, vehicles, rules, onSave, onUnlock }: Props) {
  const listId = useId()
  const [ruleUid, setRuleUid] = useState('')
  const selected = rules.find((rule) => rule.uid === ruleUid)
  const firstVehicle = vehicles[0]?.icon ?? ''
  const [draft, setDraft] = useState(() => draftFor(undefined, stageId))
  const [vehicleIcon, setVehicleIcon] = useState(firstVehicle)
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'error'; text: string } | null>(null)

  useEffect(() => {
    setDraft(draftFor(selected, stageId))
    setVehicleIcon(selected?.vehicle.icon ?? firstVehicle)
    if (ruleUid && !selected) setRuleUid('')
  }, [firstVehicle, ruleUid, selected, stageId])

  const update = (patch: Partial<RefreshRuleDraft>) => {
    setDraft((previous) => ({ ...previous, ...patch }))
    setFeedback(null)
  }
  const save = () => {
    if (selected?.verification === 'confirmed') return
    const result = compileRefreshRule(draft, stages, selected)
    if (!result.ok) { setFeedback({ type: 'error', text: result.error }); return }
    const error = onSave(result.value, vehicleIcon, selected?.uid ?? '')
    setFeedback(error ? { type: 'error', text: error } : { type: 'ok', text: selected ? '规则已保存。' : '已新增规则，可在下方标注。' })
    if (!error && !selected) setDraft(draftFor(undefined, stageId))
  }

  const condition = CONDITIONS.find(({ type }) => type === draft.trigger.type)
  const locked = selected?.verification === 'confirmed'
  const includesVehicle = !selected || vehicles.some((vehicle) => vehicle.icon === selected.vehicle.icon)
  return (
    <div className="mode-vehicle-rule-editor">
      <label className="mode-config-field"><span>当前地图</span><strong>{mapName}</strong></label>
      <label className="mode-config-field"><span>要编辑的规则</span><select value={selected?.uid ?? ''}
        onChange={(event) => { setRuleUid(event.target.value); setFeedback(null) }}>
        <option value="">新建规则</option>
        {rules.map((rule) => <option key={rule.uid} value={rule.uid}>
          {rule.objective} · {rule.side === 'attack' ? '进攻方' : '防守方'} · {rule.vehicle.name} · {rule.action === 'disable' ? '停止部署' : String(rule.trigger.value)}
        </option>)}
      </select></label>
      {locked && selected ? <div className="mode-config-actions">
        <small>已确认的规则需先设为草稿。</small>
        <button type="button" onClick={() => { onUnlock(selected.uid); setFeedback(null) }}>设为草稿</button>
      </div> : null}
      <fieldset disabled={locked}>
        <label className="mode-config-field"><span>适用据点或阶段</span>
          <input list={listId} value={draft.objective} placeholder="S2、B1，或 ?（全局）"
            onChange={(event) => update({ objective: event.target.value })} />
          <datalist id={listId}>{[...new Set(['?', ...stages.flatMap((stage) => [stage.id, ...stage.points])])]
            .map((value) => <option key={value} value={value} />)}</datalist>
        </label>
        <label className="mode-config-field"><span>阵营</span><select value={draft.side} onChange={(event) => update({ side: event.target.value === 'defense' ? 'defense' : 'attack' })}>
          <option value="attack">进攻方</option><option value="defense">防守方</option>
        </select></label>
        <label className="mode-config-field"><span>规则类型</span><select value={draft.action} onChange={(event) => update({ action: event.target.value === 'disable' ? 'disable' : 'refresh' })}>
          <option value="refresh">刷新载具</option><option value="disable">停止部署说明（不生成图标）</option>
        </select></label>
        <label className="mode-config-field"><span>触发条件</span><select value={draft.trigger.type} onChange={(event) => update({ trigger: { type: event.target.value as RefreshTriggerKind, value: '' } })}>
          {CONDITIONS.map(({ type, title }) => <option key={type} value={type}>{title}</option>)}
        </select></label>
        <label className="mode-config-field"><span>条件值</span><input value={draft.trigger.value} placeholder={condition?.example}
          onChange={(event) => update({ trigger: { ...draft.trigger, value: event.target.value } })} /></label>
        <label className="mode-config-field"><span>载具</span><select value={vehicleIcon} onChange={(event) => { setVehicleIcon(event.target.value); setFeedback(null) }}>
          {includesVehicle ? null : <option value={selected.vehicle.icon}>{selected.vehicle.name}</option>}
          {vehicles.map((vehicle) => <option key={vehicle.icon} value={vehicle.icon}>{vehicle.name}</option>)}
        </select></label>
        <label className="mode-config-field"><span>数量</span><input type="number" min={1} step={1} value={draft.quantity} onChange={(event) => update({ quantity: event.target.value })} /></label>
        <label className="mode-config-field"><span>备注</span><textarea rows={2} value={draft.note} onChange={(event) => update({ note: event.target.value })} /></label>
        <div className="mode-config-actions"><button className="primary" type="button" onClick={save}>{selected ? '保存规则' : '新增规则'}</button></div>
      </fieldset>
      {feedback ? <small role={feedback.type === 'error' ? 'alert' : 'status'}>{feedback.text}</small> : null}
    </div>
  )
}
