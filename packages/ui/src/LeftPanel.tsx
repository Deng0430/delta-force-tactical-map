import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import type { LayerVisibility, PropVisibility } from '../../core/src/tactical-controls'
import { Checkbox, IconChevronLeft, IconChevronRight } from './icons'
import PanelScrollBody from './PanelScrollBody'
import { rangeProgressStyle } from './rangeStyle'

const LAYER_ITEMS: { key: keyof LayerVisibility; label: string; parent?: keyof LayerVisibility }[] = [
  { key: 'spawns', label: '复活点' },
  { key: 'spawnAnnotations', label: '复活点文字注释', parent: 'spawns' },
  { key: 'vehicleRefresh', label: '载具刷新' },
]

const POINT_LAYER_ITEMS: { key: keyof LayerVisibility; label: string }[] = [
  { key: 'pointsLabels', label: '据点标识' },
  { key: 'pointAnnotations', label: '据点文字注释' },
  { key: 'pointsCapture', label: '据点占领区域' },
  { key: 'pointsFrontline', label: '据点所在防线' },
  { key: 'zones', label: '活动区域' },
]

/** 道具类型清单（问题2：按类型独立开关，与 MAP_PROPS 名称一致） */
const PROP_TYPES = ['载具补给站', '空中载具补给站', '固定防空炮', '密集阵', '火神炮', '固定机枪', '岸防炮', '滑索', '电梯', '固定弹药箱']

/** 左侧面板折叠区块 key（展开状态持久化，收缩侧栏不重置） */
type PanelSectionKey = 'layers' | 'props' | 'points' | 'wargame'

const LEFT_PANEL_MIN_WIDTH = 300
const LEFT_PANEL_DEFAULT_WIDTH = 300
const LEFT_PANEL_MAX_WIDTH = 440

function clampLeftPanelWidth(value: number): number {
  const viewportMax = Math.max(LEFT_PANEL_MIN_WIDTH, window.innerWidth - 80)
  return Math.round(Math.min(LEFT_PANEL_MAX_WIDTH, viewportMax, Math.max(LEFT_PANEL_MIN_WIDTH, value)))
}

interface LeftPanelProps {
  open: boolean
  onToggle: () => void
  width: number
  onWidthChange: (width: number) => void
  layers: LayerVisibility
  onLayerChange: (key: keyof LayerVisibility, value: boolean) => void
  vehicleRefreshAvailable: boolean
  /** 道具按类型显示开关（问题2） */
  propVis: PropVisibility
  onPropVisChange: (name: string, value: boolean) => void
  /** Android 官方地图图标视觉比例；触控热区始终保持原尺寸。 */
  mapMarkerScale: number
  onMapMarkerScaleChange: (scale: number) => void
  /** Fold state is still persisted by the host application. */
  sections: Record<PanelSectionKey, boolean>
  onSectionChange: (key: PanelSectionKey, value: boolean) => void
  /** Optional controls for renderer/map-specific layers. */
  layerExtensions?: ReactNode
  /** Host's tactical simulation panel. */
  children: ReactNode
}

/**
 * 左侧综合面板（重构：绘制工具已拆分为 DrawBar 悬浮框）：
 * 地图分层控制（道具/据点/复活点/区域开关 + 道具按类型开关，SVG 勾选框）
 * + 自定义载具栏（官网图例图标）。
 * 完全复刻官网左侧面板布局，暗色军事风。
 * 折叠区块展开状态为受控组件（App 持久化），收缩/展开侧栏不会重置。
 */
export default function LeftPanel({
  open,
  onToggle,
  width,
  onWidthChange,
  layers,
  onLayerChange,
  vehicleRefreshAvailable,
  propVis,
  onPropVisChange,
  mapMarkerScale,
  onMapMarkerScaleChange,
  sections,
  onSectionChange,
  layerExtensions,
  children,
}: LeftPanelProps) {
  const [liveWidth, setLiveWidth] = useState(() => clampLeftPanelWidth(width))
  const [resizing, setResizing] = useState(false)
  const [liveMarkerScale, setLiveMarkerScale] = useState(mapMarkerScale)
  const propFlags = PROP_TYPES.map((name) => propVis[name] ?? true)
  const propsAllVisible = layers.props && propFlags.every(Boolean)
  const propsPartiallyVisible = layers.props && propFlags.some(Boolean) && !propsAllVisible
  // 旧存档中活动区域可以在据点总开关关闭时单独开启。
  const pointFlags = POINT_LAYER_ITEMS.map(({ key }) => layers[key] && (layers.points || key === 'zones'))
  const pointsAllVisible = pointFlags.every(Boolean)
  const pointsPartiallyVisible = pointFlags.some(Boolean) && !pointsAllVisible

  useEffect(() => setLiveMarkerScale(mapMarkerScale), [mapMarkerScale])

  const previewMarkerScale = (scale: number, element: HTMLElement) => {
    const next = Math.max(0.65, Math.min(1.1, scale))
    setLiveMarkerScale(next)
    const app = element.closest('.app') as HTMLElement | null
    app?.style.setProperty('--mobile-map-marker-scale', String(next))
    app?.style.setProperty('--mobile-spawn-link-left', `${54.6 * next}px`)
    app?.style.setProperty('--mobile-spawn-connector-left', `${22 + 21 * next}px`)
    app?.style.setProperty('--mobile-spawn-connector-width', `${17.64 * next}px`)
  }

  const commitMarkerScale = () => onMapMarkerScaleChange(liveMarkerScale)
  const resizeSession = useRef<{
    pointerId: number
    startX: number
    startWidth: number
    lastWidth: number
    app: HTMLElement | null
  } | null>(null)

  const applyLiveWidth = (nextWidth: number, app: HTMLElement | null) => {
    setLiveWidth(nextWidth)
    app?.style.setProperty('--left-panel-width', `${nextWidth}px`)
  }

  const beginResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    event.currentTarget.setPointerCapture(event.pointerId)
    resizeSession.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth: liveWidth,
      lastWidth: liveWidth,
      app: event.currentTarget.closest('.app'),
    }
    setResizing(true)
  }

  const resize = (event: ReactPointerEvent<HTMLDivElement>) => {
    const session = resizeSession.current
    if (!session || session.pointerId !== event.pointerId) return
    const nextWidth = clampLeftPanelWidth(session.startWidth + event.clientX - session.startX)
    if (nextWidth === session.lastWidth) return
    session.lastWidth = nextWidth
    applyLiveWidth(nextWidth, session.app)
  }

  const finishResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    const session = resizeSession.current
    if (!session || session.pointerId !== event.pointerId) return
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    resizeSession.current = null
    setResizing(false)
    onWidthChange(session.lastWidth)
  }

  const resizeWithKeyboard = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    let nextWidth = liveWidth
    if (event.key === 'ArrowLeft') nextWidth -= 10
    else if (event.key === 'ArrowRight') nextWidth += 10
    else if (event.key === 'Home') nextWidth = LEFT_PANEL_MIN_WIDTH
    else if (event.key === 'End') nextWidth = LEFT_PANEL_MAX_WIDTH
    else return
    event.preventDefault()
    nextWidth = clampLeftPanelWidth(nextWidth)
    applyLiveWidth(nextWidth, event.currentTarget.closest('.app'))
    onWidthChange(nextWidth)
  }

  return (
    <>
    {!open && <button className="collapse-float left" onClick={onToggle} title="展开战术面板" aria-label="展开战术面板">
      <IconChevronRight size={16} />
    </button>}
    <aside className={`left-panel ${open ? '' : 'collapsed'} ${resizing ? 'resizing' : ''}`} style={{ width: open ? liveWidth : 0 }} aria-hidden={!open}>
      <div
        className="left-panel-resizer"
        role="separator"
        aria-label="调整左侧栏宽度"
        aria-orientation="vertical"
        aria-valuemin={LEFT_PANEL_MIN_WIDTH}
        aria-valuemax={LEFT_PANEL_MAX_WIDTH}
        aria-valuenow={liveWidth}
        tabIndex={0}
        title="拖动调整侧栏宽度 · 双击恢复默认宽度"
        onPointerDown={beginResize}
        onPointerMove={resize}
        onPointerUp={finishResize}
        onPointerCancel={finishResize}
        onDoubleClick={(event) => {
          const nextWidth = clampLeftPanelWidth(LEFT_PANEL_DEFAULT_WIDTH)
          applyLiveWidth(nextWidth, event.currentTarget.closest('.app'))
          onWidthChange(nextWidth)
        }}
        onKeyDown={resizeWithKeyboard}
      />
      <div className="panel-head">
        <span className="panel-title">战术面板</span>
        <button className="collapse-btn small" onClick={onToggle} title="收起面板">
          <IconChevronLeft size={16} />
        </button>
      </div>

      {/* 面板主体（问题5：独立滚动容器，所有模块都可访问） */}
      <PanelScrollBody enabled={open}>
        {/* 地图分层（下拉栏：折叠区块 + 道具总开关子列表） */}
        <details
          className="panel-sec collapsible"
          open={sections.layers}
          onToggle={(e) => {
            // 阻断内层 <details> toggle 事件冒泡：仅处理自身切换
            if (e.target !== e.currentTarget) return
            onSectionChange('layers', e.currentTarget.open)
          }}
        >
          <summary className="sec-title">
            <span className="caret" aria-hidden="true" />
            地图分层
          </summary>
          <div className="layer-list">
            {/* 地图道具总开关：勾选联动子项，右侧箭头展开/收起道具类型列表 */}
            <div className="layer-group">
              <div className="layer-group-head">
                <Checkbox
                  checked={propsAllVisible}
                  indeterminate={propsPartiallyVisible}
                  onChange={(v) => onLayerChange('props', v)}
                  label="地图道具"
                />
                <button
                  type="button"
                  className={`layer-group-toggle ${sections.props ? 'open' : ''}`}
                  onClick={() => onSectionChange('props', !sections.props)}
                  title={sections.props ? '收起道具类型' : '展开道具类型'}
                  aria-expanded={sections.props}
                >
                  <span className="caret" aria-hidden="true" />
                </button>
              </div>
              {sections.props && (
                <div className="prop-type-list">
                  {PROP_TYPES.map((name) => (
                    <Checkbox
                      key={name}
                      className="prop-type"
                      checked={propVis[name] ?? true}
                      onChange={(v) => onPropVisChange(name, v)}
                      label={name}
                    />
                  ))}
                </div>
              )}
            </div>
            {/* 据点与防线：总开关 + 可独立控制的子图层。 */}
            <div className="layer-group">
              <div className="layer-group-head">
                <Checkbox
                  checked={pointsAllVisible}
                  indeterminate={pointsPartiallyVisible}
                  onChange={(v) => onLayerChange('points', v)}
                  label="据点与防线"
                />
                <button
                  type="button"
                  className={`layer-group-toggle ${sections.points ? 'open' : ''}`}
                  onClick={() => onSectionChange('points', !sections.points)}
                  title={sections.points ? '收起据点与防线子图层' : '展开据点与防线子图层'}
                  aria-expanded={sections.points}
                >
                  <span className="caret" aria-hidden="true" />
                </button>
              </div>
              {sections.points && (
                <div className="prop-type-list point-type-list">
                  {POINT_LAYER_ITEMS.map((item) => (
                    <Checkbox
                      key={item.key}
                      className="prop-type"
                      checked={layers[item.key]}
                      onChange={(v) => onLayerChange(item.key, v)}
                      label={item.label}
                    />
                  ))}
                </div>
              )}
            </div>
            {LAYER_ITEMS.filter((item) => item.key !== 'vehicleRefresh' || vehicleRefreshAvailable).map((it) => (
              <Checkbox
                key={it.key}
                checked={layers[it.key]}
                disabled={it.parent ? !layers[it.parent] : false}
                onChange={(v) => onLayerChange(it.key, v)}
                label={it.label}
                className={it.parent ? 'indent' : ''}
              />
            ))}
            {layerExtensions}
            <div
              className="mobile-marker-scale-control"
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => event.stopPropagation()}
            >
              <div className="mobile-marker-scale-head">
                <span>地图图标大小</span>
                <output>{Math.round(liveMarkerScale * 100)}%</output>
              </div>
              <div className="mobile-marker-scale-row">
                <input
                  type="range"
                  min="65"
                  max="110"
                  step="5"
                  value={Math.round(liveMarkerScale * 100)}
                  style={rangeProgressStyle(Math.round(liveMarkerScale * 100), 65, 110)}
                  aria-label="调整地图图标视觉大小"
                  onInput={(event) => previewMarkerScale(Number(event.currentTarget.value) / 100, event.currentTarget)}
                  onPointerUp={commitMarkerScale}
                  onPointerCancel={commitMarkerScale}
                  onKeyUp={commitMarkerScale}
                  onBlur={commitMarkerScale}
                />
                <button
                  type="button"
                  onClick={(event) => {
                    previewMarkerScale(0.9, event.currentTarget)
                    onMapMarkerScaleChange(0.9)
                  }}
                  title="恢复推荐大小"
                >
                  重置
                </button>
              </div>
              <small>仅调整显示，点击范围保持不变</small>
            </div>
          </div>
        </details>

      {/* 兵棋推演（干员队伍 + 联线控制） */}
      <details
        className="panel-sec collapsible"
        open={sections.wargame}
        onToggle={(e) => {
          // 阻断内部 toggle 冒泡：仅处理自身
          if (e.target !== e.currentTarget) return
          onSectionChange('wargame', e.currentTarget.open)
        }}
      >
        <summary className="sec-title">
          <span className="caret" aria-hidden="true" />
          兵棋推演
        </summary>
        {children}
      </details>
      </PanelScrollBody>
    </aside>
    </>
  )
}
