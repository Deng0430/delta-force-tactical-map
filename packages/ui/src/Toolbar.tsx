import { useEffect, useMemo, useState, type ReactNode } from 'react'
import type { GameDataPlatform, Side } from '../../core/src/contracts'
import DrawBar, { type DrawBarProps } from './DrawBar'
import { IconFullscreen } from './icons'
import ShortcutHelp from './ShortcutHelp'
import ToolbarSelect, { type ToolbarSelectOption } from './ToolbarSelect'
import { FactionViewControl, WorkspaceLogo } from './WorkspaceToolbarControls'

type ToolbarMenu = 'map' | 'mode' | 'device'

const DEVICE_OPTIONS: ToolbarSelectOption[] = [
  { value: 'pc', label: 'PC端' },
  { value: 'mobile', label: '移动端' },
]

interface ToolbarProps extends DrawBarProps {
  maps: readonly { id: string; name: string }[]
  mapId: string
  onMapId: (id: string) => void
  gameDataPlatform: GameDataPlatform
  onGameDataPlatform: (platform: GameDataPlatform) => void
  gameModeName: string
  gameModeOptions: { id: string; name: string }[]
  onGameMode: (id: string) => void
  onOpenModeEditor: () => void
  view: Side
  onView: (v: Side) => void
  onFullscreen: () => void
  showThreeShortcuts?: boolean
  /** Map-view controls supplied by the host, before the drawing buttons. */
  children?: ReactNode
  /** 打开战术板弹窗（导出 HTML / 方案管理） */
  onOpenTactical: () => void
  cinematicModeSwitch?: boolean
  cinematicInitiallyCollapsed?: boolean
}

/**
 * 顶部工具栏（官网风格）：
 * 左上角官网图标 → 地图选择栏 → 绘制工具（内嵌） → 模式切换区。
 */
export default function Toolbar({
  maps,
  mapId,
  onMapId,
  gameDataPlatform,
  onGameDataPlatform,
  gameModeName,
  gameModeOptions,
  onGameMode,
  onOpenModeEditor,
  view,
  onView,
  tool,
  onTool,
  draw,
  onDrawChange,
  dirty,
  canUndo,
  onUndo,
  canRedo,
  onRedo,
  canDeleteSel,
  onDeleteSelected,
  onClearDraw,
  onClearVehicles,
  onClearAll,
  onOpenTactical,
  onFullscreen,
  interaction,
  showThreeShortcuts,
  children,
  cinematicModeSwitch = false,
  cinematicInitiallyCollapsed = false,
}: ToolbarProps) {
  const [openMenu, setOpenMenu] = useState<ToolbarMenu | null>(null)
  const [collapsed, setCollapsed] = useState(cinematicInitiallyCollapsed)
  const mapOptions = useMemo(() => maps.map((map) => ({ value: map.id, label: map.name })), [maps])
  const currentMap = mapOptions.find((map) => map.value === mapId) ?? mapOptions[0]
  const attackDefenseMode = gameModeOptions.find((mode) => mode.id === 'attack-defense')
  const selectableModeOptions = [
    { value: 'attack-defense', label: attackDefenseMode?.name ?? '攻防模式' },
    ...gameModeOptions
      .filter((mode) => mode.id !== 'attack-defense')
      .map((mode) => ({ value: mode.id, label: mode.name })),
  ]

  useEffect(() => {
    if (!cinematicModeSwitch) return
    const openTimer = window.setTimeout(() => setOpenMenu('mode'), 1100)
    const selectTimer = window.setTimeout(() => {
      onGameMode('winner-takes-all')
      setOpenMenu(null)
    }, 3100)
    const openDataTimer = window.setTimeout(() => {
      document.querySelector<HTMLButtonElement>('.topbar-select.menu-device .map-select-btn')?.click()
    }, 4300)
    const selectDataTimer = window.setTimeout(() => {
      const mobileOption = [...document.querySelectorAll<HTMLButtonElement>('.topbar-select.menu-device .map-select-item')]
        .find((option) => option.textContent?.trim() === '移动端')
      mobileOption?.click()
    }, 5900)
    return () => {
      window.clearTimeout(openTimer)
      window.clearTimeout(selectTimer)
      window.clearTimeout(openDataTimer)
      window.clearTimeout(selectDataTimer)
    }
  }, [cinematicModeSwitch, onGameMode])

  // 三个下拉栏共用一个打开状态，保证同一时间只展开一项。
  useEffect(() => {
    if (!openMenu) return
    const onDocDown = (e: PointerEvent) => {
      const t = e.target as HTMLElement
      if (!t.closest('.topbar-select')) setOpenMenu(null)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenu(null)
    }
    document.addEventListener('pointerdown', onDocDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onDocDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [openMenu])

  if (collapsed) {
    return (
      <header className="toolbar collapsed">
        <button className="toolbar-expand-btn" type="button" onClick={() => setCollapsed(false)} title="展开顶部栏" aria-label="展开顶部栏">
          <i className="fa-solid fa-chevron-down" aria-hidden="true" />
          <span>展开工具栏</span>
        </button>
      </header>
    )
  }

  return (
    <header className="toolbar">
      {/* 左上角官网图标（与左侧工具栏同宽） */}
      <div className="logo-area">
        <WorkspaceLogo />
      </div>
      <button className="map-editor-entry" type="button" onClick={onOpenModeEditor} data-open-mode-editor
        aria-label="地图编辑器" title="打开地图编辑器">
        <i className="fa-solid fa-map-location-dot" aria-hidden="true" />
        <span className="map-editor-entry-label">地图编辑器</span>
        <span className="map-editor-entry-short" aria-hidden="true">编辑</span>
      </button>

      {/* 地图选择（下拉栏） */}
      <ToolbarSelect
        menu="map"
        label="全面战场"
        value={currentMap?.label ?? '未选择地图'}
        options={mapOptions}
        interaction={interaction}
        openMenu={openMenu}
        onOpenMenu={setOpenMenu}
        onSelect={onMapId}
      />

      {/* 绘制工具（固定于顶部栏） */}
      {children}
      <DrawBar
        interaction={interaction}
        tool={tool}
        onTool={onTool}
        draw={draw}
        onDrawChange={onDrawChange}
        dirty={dirty}
        canUndo={canUndo}
        onUndo={onUndo}
        canRedo={canRedo}
        onRedo={onRedo}
        canDeleteSel={canDeleteSel}
        onDeleteSelected={onDeleteSelected}
        onClearDraw={onClearDraw}
        onClearVehicles={onClearVehicles}
        onClearAll={onClearAll}
      />

      {/* 右侧模式切换区 */}
      <div className="mode-area">
        <ToolbarSelect
          menu="mode"
          label="模式"
          value={gameModeName}
          options={[
            ...selectableModeOptions,
            { value: 'occupation', label: '占领模式', disabled: true },
          ]}
          interaction={interaction}
          openMenu={openMenu}
          onOpenMenu={setOpenMenu}
          onSelect={onGameMode}
          align="right"
        />
        <ToolbarSelect
          menu="device"
          label="游戏数据"
          value={gameDataPlatform === 'mobile' ? '移动端' : 'PC端'}
          options={DEVICE_OPTIONS}
          interaction={interaction}
          openMenu={openMenu}
          onOpenMenu={setOpenMenu}
          onSelect={(value) => onGameDataPlatform(value as GameDataPlatform)}
          align="right"
        />
        <div className="mode-divider" />
        <FactionViewControl view={view} onView={onView} />
        <button className="fullscreen-btn" onClick={onFullscreen} title="全屏 / 退出全屏">
          <IconFullscreen size={16} />
        </button>
        <ShortcutHelp compact showThreeShortcuts={showThreeShortcuts} />
        <button className="tactical-btn" onClick={onOpenTactical} title="导出战术板 / 保存阶段战术">
          <span className="tactical-label-long">导出</span>
          <span className="tactical-label-short" aria-hidden="true">导</span>
        </button>
      </div>
      <button className="toolbar-collapse-btn" type="button" onClick={() => { setOpenMenu(null); setCollapsed(true) }} title="收起顶部栏" aria-label="收起顶部栏">
        <i className="fa-solid fa-chevron-up" aria-hidden="true" />
      </button>
    </header>
  )
}
