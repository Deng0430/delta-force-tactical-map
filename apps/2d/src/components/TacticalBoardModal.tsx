import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Side, TacticalPlan } from '../types'
import { platform } from '../platform'
import { openTacticalBoardChat } from '../platform/androidTacticalBoardFiles'

interface TacticalBoardModalProps {
  open: boolean
  mapId: string
  modeId: string
  gameDataPlatform: TacticalPlan['gameDataPlatform']
  /** 地图 id → 名称（方案列表展示） */
  mapNameOf: (id: string) => string
  mapName: string
  view: Side
  stageId: string
  /** 当前地图全部阶段（用于范围选择展示） */
  stageLabel: string
  stageOptions: Array<{ id: string; label: string }>
  round: number
  roundOptions: number[]
  roundOptionsByStage: Record<string, number[]>
  plans: TacticalPlan[]
  /** 导出战术板：stageMode 为 'current' 当前阶段 / 'all' 全部阶段 */
  onExport: (stageMode: 'current' | 'all' | 'overview', stageId: string, round: number) => void | Promise<unknown>
  onExportImage: () => Promise<void>
  onExportNative: (scope: 'all' | 'stage' | 'current') => void
  onImportNative: (file: File) => Promise<void>
  /** 保存当前战术为方案（自定义名称） */
  onSavePlan: (name: string) => void
  /** 应用方案到当前地图/阶段/视角 */
  onApplyPlan: (plan: TacticalPlan) => void
  /** 删除方案 */
  onDeletePlan: (id: string) => void
  onClose: () => void
}

export default function TacticalBoardModal({
  open,
  mapId,
  modeId,
  gameDataPlatform,
  mapNameOf,
  mapName,
  view,
  stageId,
  stageLabel,
  stageOptions,
  round,
  roundOptions,
  roundOptionsByStage,
  plans,
  onExport,
  onExportImage,
  onExportNative,
  onImportNative,
  onSavePlan,
  onApplyPlan,
  onDeletePlan,
  onClose,
}: TacticalBoardModalProps) {
  const [tab, setTab] = useState<'export' | 'plans'>('export')
  const [stageMode, setStageMode] = useState<'current' | 'all' | 'overview'>('current')
  const [exportStage, setExportStage] = useState(stageId)
  const [exportRound, setExportRound] = useState(round)
  const [name, setName] = useState('')
  const [exporting, setExporting] = useState(false)
  const [exportingImage, setExportingImage] = useState(false)
  const [imageError, setImageError] = useState('')
  const [nativeMenu, setNativeMenu] = useState<'export' | 'import' | null>(null)
  const importRef = useRef<HTMLInputElement>(null)
  const nativeActionsRef = useRef<HTMLDivElement>(null)
  const importMenuRef = useRef<HTMLDivElement>(null)
  const android = platform.kind === 'android'
  const exportMenuOpen = nativeMenu === 'export'
  const importMenuOpen = nativeMenu === 'import'

  useEffect(() => {
    if (!open || nativeMenu === null) return
    const close = (event: PointerEvent) => {
      if (!nativeActionsRef.current?.contains(event.target as Node)) setNativeMenu(null)
    }
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [nativeMenu, open])

  useLayoutEffect(() => {
    if (open && importMenuOpen) importMenuRef.current?.scrollIntoView({ block: 'nearest' })
  }, [importMenuOpen, open])

  // 打开时重置状态
  useEffect(() => {
    if (open) {
      setTab('export')
      setStageMode('current')
      setExportStage(stageId)
      setExportRound(round)
      setName('')
      setExporting(false)
      setImageError('')
      setNativeMenu(null)
    }
  }, [open])

  if (!open) return null

  const viewLabel = view === 'attack' ? '攻方' : '守方'
  const importLocal = () => {
    setNativeMenu(null)
    importRef.current?.click()
  }
  const openChat = async (source: 'wechat' | 'qq') => {
    setNativeMenu(null)
    try { await openTacticalBoardChat(source) }
    catch { window.alert(`无法打开${source === 'wechat' ? '微信' : 'QQ'}，请确认已安装，或从手机桌面打开。`) }
  }
  // 可应用的方案优先，其次按是否来自当前阶段和创建时间排序。
  const relatedPlans = plans
    .map((plan) => {
      const mismatches: string[] = []
      if (plan.modeId !== modeId) mismatches.push('模式')
      if (plan.mapId !== mapId) mismatches.push('地图')
      if (plan.gameDataPlatform !== gameDataPlatform) mismatches.push('数据端')
      const rank = mismatches.length ? 2 : plan.stageId === stageId ? 0 : 1
      return { plan, rank, mismatchHint: mismatches.length ? `${mismatches.join('、')}不符` : '' }
    })
    .sort((a, b) => a.rank - b.rank || b.plan.createdAt - a.plan.createdAt)

  const handleSave = () => {
    const n = name.trim()
    if (!n) return
    onSavePlan(n)
    setName('')
  }

  const handleExport = async () => {
    setExporting(true)
    try {
      await onExport(stageMode, exportStage, exportRound)
    } finally {
      setExporting(false)
    }
  }

  const stageRounds = roundOptionsByStage[exportStage] ?? roundOptions
  const handleExportImage = async () => {
    if (exportingImage) return
    setExportingImage(true)
    setImageError('')
    try { await onExportImage() }
    catch (error) { setImageError(error instanceof Error ? error.message : '图片导出失败，请稍后重试') }
    finally { setExportingImage(false) }
  }

  return (
    <div className="tb-overlay" onMouseDown={(e) => {
      if (!exportingImage && e.target === e.currentTarget) onClose()
    }}>
      <div className="tb-modal">
        <div className="tb-head">
          <span className="tb-title">战术板</span>
          <button className="tb-close" onClick={onClose} disabled={exportingImage} title="关闭" aria-label="关闭">×</button>
        </div>

        {/* 标签页 */}
        <div className="tb-tabs">
          <button
            className={`tb-tab ${tab === 'export' ? 'active' : ''}`}
            onClick={() => setTab('export')}
          >
            导出战术板
          </button>
          <button
            className={`tb-tab ${tab === 'plans' ? 'active' : ''}`}
            onClick={() => { setNativeMenu(null); setTab('plans') }}
          >
            战术方案（{plans.length}）
          </button>
        </div>

        {/* 导出 */}
        {tab === 'export' && (
          <div className="tb-body">
            <div className="tb-image-export">
              <button className="tb-primary tb-image-export-button" type="button" disabled={exportingImage || exporting} onClick={() => void handleExportImage()}>
                <i className="fa-solid fa-image" aria-hidden="true" />{exportingImage ? '正在生成图片…' : '导出当前画面 PNG'}
              </button>
              <small>当前显示：{stageId} · 回合 {round}。保留地图视野、旋转和已显示图层，不包含工具面板；不受下方 HTML 导出范围影响。</small>
              {imageError ? <span className="tb-image-export-error" role="alert">{imageError}</span> : null}
            </div>
            <div className="tb-row">
              <span className="tb-label">地图</span>
              <span className="tb-value">{mapName} · {stageLabel}</span>
            </div>
            <div className="tb-row">
              <span className="tb-label">视角</span>
              <span className="tb-value">{viewLabel}</span>
            </div>
            <div className="tb-row">
              <span className="tb-label">导出范围</span>
              <div className="tb-seg">
                <button
                  className={`tb-seg-btn ${stageMode === 'current' ? 'active' : ''}`}
                  onClick={() => setStageMode('current')}
                >
                  指定阶段回合
                </button>
                <button
                  className={`tb-seg-btn ${stageMode === 'all' ? 'active' : ''}`}
                  onClick={() => setStageMode('all')}
                >
                  全部导出
                </button>
                <button className={`tb-seg-btn ${stageMode === 'overview' ? 'active' : ''}`} onClick={() => setStageMode('overview')}>总览导出</button>
              </div>
            </div>
            {stageMode === 'current' && <div className="tb-row tb-wargame-row">
              <span className="tb-label">推演位置</span>
              <div className="tb-wargame-selectors">
                <label><span>阶段</span><select className="tb-select" value={exportStage} onChange={(event) => { const next = event.target.value; setExportStage(next); setExportRound(roundOptionsByStage[next]?.[0] ?? 1) }}>{stageOptions.map((stage) => <option key={stage.id} value={stage.id}>{stage.id} · {stage.label}</option>)}</select></label>
                <label><span>回合</span><select className="tb-select tb-round-select" value={stageRounds.includes(exportRound) ? exportRound : (stageRounds[0] ?? 1)} onChange={(event) => setExportRound(Number(event.target.value))}>{stageRounds.map((value) => <option key={value} value={value}>{value}</option>)}</select></label>
              </div>
            </div>}
            <div className="tb-tip">
              {stageMode === 'current'
                ? `导出所选阶段与回合的单页战术板，包含${viewLabel}视角的兵棋、路线、绘制、阵地支援、单兵技能和阶段备注。`
                : stageMode === 'all'
                  ? '导出全部阶段和回合。打开文件后可切换阶段与回合，每次查看一个推演位置，并可在阶段备注与备注总览之间切换。'
                  : '导出全部阶段总览。地图同时呈现各阶段选定回合的战术数据，可分别调整各阶段回合，并在阶段备注与备注总览之间切换。'}
              {' '}导出文件支持缩放、全屏和当前画面 PNG 导出；图标已内嵌，底图与地图引擎仍需联网加载。
            </div>
            <button className="tb-primary" onClick={() => void handleExport()} disabled={exporting || exportingImage}>
              {exporting ? '生成中…' : '导出 HTML 战术板'}
            </button>
            <div className="tb-native-actions" ref={nativeActionsRef}>
              <div className="tb-native-export-menu">
                <button className={`tb-mini tb-native-trigger${exportMenuOpen ? ' active' : ''}`} type="button" aria-haspopup="menu" aria-expanded={exportMenuOpen} onClick={() => setNativeMenu(exportMenuOpen ? null : 'export')}><i className="fa-solid fa-box-archive" aria-hidden="true" /><span>导出原生战术包</span><i className={`fa-solid fa-chevron-${exportMenuOpen ? 'up' : 'down'} tb-native-chevron`} aria-hidden="true" /></button>
                {exportMenuOpen && <div className="tb-native-submenu">
                  <button type="button" role="menuitem" onClick={() => { setNativeMenu(null); onExportNative('current') }}><i className="fa-solid fa-location-dot" aria-hidden="true" /><span><b>当前回合数据</b><small>仅当前阶段与当前回合</small></span></button>
                  <button type="button" role="menuitem" onClick={() => { setNativeMenu(null); onExportNative('stage') }}><i className="fa-solid fa-layer-group" aria-hidden="true" /><span><b>当前阶段数据</b><small>当前阶段的全部回合</small></span></button>
                  <button type="button" role="menuitem" onClick={() => { setNativeMenu(null); onExportNative('all') }}><i className="fa-solid fa-database" aria-hidden="true" /><span><b>全部数据</b><small>所有阶段与全部回合</small></span></button>
                </div>}
              </div>
              {android ? <div className="tb-native-import-menu">
                <button
                  className={`tb-mini tb-native-trigger${importMenuOpen ? ' active' : ''}`}
                  type="button"
                  aria-expanded={importMenuOpen}
                  aria-controls="tb-native-import-sources"
                  onClick={() => setNativeMenu(importMenuOpen ? null : 'import')}
                >
                  <i className="fa-solid fa-file-import" aria-hidden="true" />
                  <span>导入原生战术包</span>
                  <i className={`fa-solid fa-chevron-${importMenuOpen ? 'up' : 'down'} tb-native-chevron`} aria-hidden="true" />
                </button>
                {importMenuOpen && <div id="tb-native-import-sources" className="tb-native-submenu" ref={importMenuRef} role="group" aria-label="战术包导入来源">
                  <button type="button" onClick={() => void openChat('wechat')}><i className="fa-brands fa-weixin" aria-hidden="true" /><span><b>从微信导入</b><small>打开微信，选择从本应用打开</small></span></button>
                  <button type="button" onClick={() => void openChat('qq')}><i className="fa-brands fa-qq" aria-hidden="true" /><span><b>从 QQ 导入</b><small>打开 QQ，选择从本应用打开</small></span></button>
                  <button type="button" onClick={importLocal}><i className="fa-solid fa-folder-open" aria-hidden="true" /><span><b>从本地导入</b><small>选择已保存的战术包</small></span></button>
                </div>}
              </div> : <button className="tb-mini tb-native-import" type="button" onClick={importLocal}><i className="fa-solid fa-file-import" aria-hidden="true" /><span>导入原生战术包</span></button>}
              <input ref={importRef} type="file" accept={android ? undefined : 'application/json,.json,.dfboard'} hidden onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void onImportNative(file) }} />
            </div>
            <div className="tb-tip">原生战术包可在 2D 和 3D 间互导，按选定范围携带兵棋、路线、绘制、阵地支援、单兵技能及阶段备注。只有“全部数据”包含对局状态。</div>
          </div>
        )}

        {/* 方案管理 */}
        {tab === 'plans' && (
          <div className="tb-body">
            <div className="tb-save-row">
              <input
                className="tb-input"
                value={name}
                maxLength={20}
                placeholder={`为当前战术命名（${mapName} · ${stageLabel} · ${viewLabel}）`}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleSave()
                }}
              />
              <button className="tb-primary" onClick={handleSave} disabled={!name.trim()}>
                保存当前战术
              </button>
            </div>
            <div className="tb-tip">
              保存当前{viewLabel}视角的载具部署、绘制、兵棋和协同关系。模式、地图与游戏数据端一致时，可将方案应用到当前阶段与回合。
            </div>

            {relatedPlans.length === 0 ? (
              <div className="tb-empty">暂无已保存的战术方案。部署好战术布局后，输入名称点击「保存当前战术」。</div>
            ) : (
              <div className="tb-plan-list">
                {relatedPlans.map(({ plan: p, rank, mismatchHint }) => (
                  <div key={p.id} className="tb-plan-item">
                    <div className="tb-plan-info">
                      <div className="tb-plan-name">
                        {p.name}
                        <span className="tb-plan-badge">{p.view === 'attack' ? '攻方' : '守方'}</span>
                        {rank === 0 && (
                          <span className="tb-plan-badge cur">当前</span>
                        )}
                      </div>
                      <div className="tb-plan-meta">
                        {mapNameOf(p.mapId)} · {p.stageId} · {new Date(p.createdAt).toLocaleString('zh-CN')}
                      </div>
                    </div>
                    <div className="tb-plan-actions">
                      <button
                        type="button"
                        className="tb-mini tb-plan-apply"
                        disabled={Boolean(mismatchHint)}
                        title={mismatchHint || '应用此方案到当前阶段、回合和视角'}
                        onClick={() => onApplyPlan(p)}
                      >
                        {mismatchHint || '应用'}
                      </button>
                      <button
                        className="tb-mini danger"
                        title="删除方案"
                        onClick={() => onDeletePlan(p.id)}
                      >
                        删除
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

      </div>
    </div>
  )
}
