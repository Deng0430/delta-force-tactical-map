import { Pane, Polygon } from 'react-leaflet'
import type { ModeEditorSelection, ModeMapOverride, Side } from '../types'
import type { GameDataPlatform } from '../config/gameDataPlatform'
import { infantrySpawnAreasForBase, infantrySpawnAreasForObjective, type InfantrySpawnGroup } from '../config/infantrySpawnAreas'
import { infantrySpawnColor } from '../utils/infantrySpawnSymbol'

export function readModeEditorInfantryReference(
  config: ModeMapOverride, platform: GameDataPlatform, modeId: string, stageId: string, selected: ModeEditorSelection,
): { groups: InfantrySpawnGroup[]; status: string } {
  if (selected?.kind === 'objective') {
    const point = config.objectives.find((item) => item.uid === selected.uid && item.stageId === stageId)
    const match = point ? infantrySpawnAreasForObjective(config.mapId, platform, modeId, stageId, point) : null
    if (match) {
      const count = match.groups.reduce((total, group) => total + group.areas.length, 0)
      const unresolved = match.groups.reduce((total, group) => total + group.unresolvedCount, 0)
      return { groups: match.groups, status: `${count} 处据点候选区${unresolved ? `，${unresolved} 处未解析` : ''}（只读）` }
    }
  } else if (selected?.kind === 'spawn') {
    const spawn = config.spawns.find((item) => item.uid === selected.uid && item.stageId === stageId)
    const match = spawn ? infantrySpawnAreasForBase(config.mapId, platform, modeId, stageId, spawn) : null
    if (match) return {
      groups: match.footSoldierDisabled ? [] : [{ side: match.side, kind: 'inner', areas: match.areas, unresolvedCount: match.unresolvedCount }],
      status: match.footSoldierDisabled ? '此入口仅部署载具' : `${match.areas.length} 处基地候选区${match.unresolvedCount ? `，${match.unresolvedCount} 处未解析` : ''}（只读）`,
    }
  } else {
    return { groups: [], status: '选择当前阶段的据点或基地入口' }
  }
  return { groups: [], status: '未匹配到该位置的步兵部署资料' }
}

/** PC client candidate polygons are a reference overlay, never written to mode configuration. */
export default function ModeEditorInfantryPreview({ groups, view }: { groups: InfantrySpawnGroup[]; view: Side }) {
  return <Pane name="mode-editor-infantry-preview" pane="rotatePane" style={{ zIndex: 480, pointerEvents: 'none' }}>
    {groups.flatMap((group) => group.areas.map((area) => {
      const color = infantrySpawnColor(group.side, view)
      return <Polygon key={`${group.side}:${group.kind}:${area.id}`} positions={area.points} interactive={false}
        pathOptions={{ color, fillColor: color, fillOpacity: 0.12, weight: 1.5, dashArray: group.kind === 'outer' ? '5 4' : undefined }} />
    }))}
  </Pane>
}
