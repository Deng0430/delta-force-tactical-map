import type { ModeMapOverride } from '../types'

export const FLASHPOINT_EVENT_PREFIX = 'flashpoint_S4:'

/** The warehouse changes after the event, not the two objectives. Give the
 * editor independent records and keep the source spawn UID for area lookups.
 * Deliberately do not copy any live tactical state, or touch map-wide props. */
export function withFlashpointStageFour(map: ModeMapOverride): ModeMapOverride {
  if (map.mapId !== 'flashpoint' || !map.stages.some(s => s.id === 'S3') || map.stages.some(s => s.id === 'S4')) return map
  const uid = (value: string) => value ? FLASHPOINT_EVENT_PREFIX + value : value
  const clone = <T extends { uid: string; stageId: string; name: string }>(items: T[]) =>
    items.filter(item => item.stageId === 'S3').map(item => ({
      ...structuredClone(item), uid: uid(item.uid), stageId: 'S4', name: item.name.replace(/\bS3\b/g, 'S4'),
    }))
  const zones = clone(map.zones)
  for (const zone of zones) if (zone.objectiveUid) zone.objectiveUid = uid(zone.objectiveUid)
  const objectives = clone(map.objectives)
  for (const point of objectives) point.captureZoneUid = uid(point.captureZoneUid)
  return {
    ...map, stages: [...map.stages, { id: 'S4', label: '阶段4 · 大事件后' }],
    objectives: [...map.objectives, ...objectives],
    zones: [...map.zones, ...zones],
    spawns: [...map.spawns, ...clone(map.spawns)],
    props: [...map.props, ...clone(map.props)],
    updatedAt: Date.now(),
  }
}
