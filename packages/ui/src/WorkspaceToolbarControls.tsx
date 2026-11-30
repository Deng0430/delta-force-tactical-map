import type { Side } from '../../core/src/contracts'

export function WorkspaceLogo() {
  return <img className="logo-mark-img" src={publicPath('/nav_title.png')} alt="三角洲行动" draggable={false}
    onError={(event) => { event.currentTarget.style.display = 'none' }} />
}

export function FactionViewControl({ view, onView }: { view: Side; onView: (view: Side) => void }) {
  return <div className="mode-group seg workspace-faction-view" role="group" aria-label="攻守视角">
    {([['attack', '攻'], ['defense', '守']] as const).map(([side, name]) => (
      <button type="button" key={side} className={`mode-btn ${view === side ? 'active' : ''}`}
        onClick={() => onView(side)} aria-label={`${name}方视角`} aria-pressed={view === side}>
        <span className="mode-view-long">{name}方视角</span>
        <span className="mode-view-short" aria-hidden="true">{name}</span>
      </button>
    ))}
  </div>
}
import { publicPath } from './public-path'
