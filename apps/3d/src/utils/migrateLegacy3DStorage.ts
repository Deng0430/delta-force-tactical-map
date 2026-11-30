const LEGACY_KEYS = [
  ['deltaforce-3d-tactical-map-v1', 'deltaforce-tactical-map-v1'],
  ['deltaforce-3d-mode-configs-v1', 'deltaforce-mode-configs-v1'],
  ['deltaforce-3d-game-data-platform', 'deltaforce-game-data-platform'],
  ['deltaforce-3d-mode-editor-panel-widths', 'deltaforce-mode-editor-panel-widths'],
  ['deltaforce-3d-mode-editor-game-data-platform', 'deltaforce-mode-editor-game-data-platform'],
] as const

/** Preserve existing 2D data; copy legacy experimental data only into empty keys.
 * Old keys remain as a backup. Browser origins still obey normal storage rules. */
export function migrateLegacy3DStorage(storage?: Pick<Storage, 'getItem' | 'setItem'>): string[] {
  const migrated: string[] = []
  try {
    const target = storage ?? localStorage
    for (const [oldKey, key] of LEGACY_KEYS) {
      if (target.getItem(key) !== null) continue
      const value = target.getItem(oldKey)
      if (value === null) continue
      if (key.endsWith('-v1') || key.endsWith('panel-widths')) {
        try { const parsed: unknown = JSON.parse(value); if (!parsed || typeof parsed !== 'object') continue } catch { continue }
      }
      target.setItem(key, value)
      migrated.push(key)
    }
  } catch (error) { console.warn('旧版 3D 本地数据迁移未完成，原数据保留。', error) }
  return migrated
}
