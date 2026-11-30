// Optional asset import, not a build step. The ignored source dump stays local.
// node scripts/sync-mobile-vehicle-icons.cjs [extracted-resource-directory]
const fs = require('node:fs')
const path = require('node:path')
const { createConfigLoader } = require('./lib/load-config-module.cjs')

const root = path.resolve(__dirname, '..')
const sourceRoot = path.resolve(process.argv[2] || path.join(root, 'source/手游提取资源'))
const load = createConfigLoader(root)
const { MOBILE_VEHICLE_HUD_SPRITES } = load('src/config/vehicleLegendAssets.ts')
const legacyLegends = {
  aakfc: 'nav_fkc.png', cfz: 'nav_cfz.png', m1a4zztk: '主战坦克.png',
  tjzsj: 'nav_tjzsj.png', g1bzc: '步战车.png', orvtjc: 'nav_orvtjc.png',
  lstjp: 'nav_lstjp.png', xnzsj: 'nav_zczsj.png', qxtk: '轻型坦克.png',
  f45azdj: '固定翼.png', sxzjc: '两栖车.png', ymfg: 'V-22鱼鹰-透明.png',
}
const propAliases = { cfz: 'cfz', orvtjc: 'orvtjc', sxzjc: 'sxzjc', tjzsj: 'tjzsj', xnzsj: 'zczsj' }
const copies = []
for (const [key, sprite] of Object.entries(MOBILE_VEHICLE_HUD_SPRITES)) {
  const filename = `HUD_Screen_Icon_${sprite}.png`
  const source = path.join(sourceRoot, '通用图例/屏幕标记', filename)
  const destinations = [`icons/vehicles/mobile-hud/${filename}`]
  // Only retain deploy aliases already shipped by the project; don't create unused copies.
  const deployAlias = `icons/vehicles/deploy/deploy_${key}.png`
  if (fs.existsSync(path.join(root, 'public', deployAlias))) destinations.push(deployAlias)
  if (legacyLegends[key]) destinations.push(`icons/vehicles/legend/${legacyLegends[key]}`)
  if (propAliases[key]) destinations.push(`icons/map-props/q_${propAliases[key]}.png`)
  if (!fs.existsSync(source)) throw new Error(`Missing source icon: ${source}`)
  for (const destination of destinations) copies.push({ source, destination: path.join(root, 'public', destination) })
}
// Validate all source files before changing any asset. Copy bytes without resampling.
for (const { source, destination } of copies) {
  fs.mkdirSync(path.dirname(destination), { recursive: true })
  fs.copyFileSync(source, destination)
}
console.log(`Imported ${Object.keys(MOBILE_VEHICLE_HUD_SPRITES).length} HUD icons (${copies.length} current/legacy paths).`)
