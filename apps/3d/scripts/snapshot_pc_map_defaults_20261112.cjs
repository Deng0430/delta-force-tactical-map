const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { APP_2D: app } = require('../../../scripts/workspace-paths.cjs')
const out = path.resolve(__dirname, '../resources/pc-1.101.37119.18/map-audits-20261112/pc')
const { createConfigLoader } = require(path.join(app, 'scripts/lib/load-config-module.cjs'))
globalThis.localStorage = { getItem: () => null, setItem: () => {} }
const load = createConfigLoader(app)
const storage = load('src/utils/modeConfigStorage.ts')
const store = storage.loadModeConfigStore()
const maps = ['ascent', 'flashpoint', 'stormeye']
const results = {}
for (const map of maps) {
  results[map] = {}
  for (const mode of ['attack-defense', 'winner-takes-all']) {
    const profile = store.profiles.find(p => p.id === mode)
    const official = storage.buildOfficialModeData(profile, 'pc', map)
    const runtime = storage.buildRuntimeModeData(profile, 'pc', map)
    results[map][mode] = {
      mode, gameDataPlatform: 'pc',
      config: profile.platformMaps.pc[map],
      runtime: runtime.map, issues: runtime.issues,
      official: official.maps[map],
    }
  }
}
const files = ['src/config/winnerTakesAllOfficial.json','src/config/mobileWinnerTakesAllOfficial.json',
  'src/config/pcAttackDefenseOfficial.json','src/config/gameDataPlatform.ts','src/utils/modeConfigStorage.ts']
const sources = Object.fromEntries(files.map(f=>[f,crypto.createHash('sha256').update(fs.readFileSync(path.join(app,f))).digest('hex')]))
fs.mkdirSync(out,{recursive:true})
fs.writeFileSync(path.join(out,'app-pc-current-defaults.json'),JSON.stringify({
  application: app,scope:'source-builtins-without-saved-user-store',savedBrowserOrElectronDataRead:false,
  modesAreIndependentFromExecutionPlatform:true,sourceHashes:sources,maps:results,
},null,2))
console.log('PC_APP_SNAPSHOT',Object.fromEntries(maps.map(m=>[m,Object.fromEntries(Object.entries(results[m]).map(([mode,d])=>[mode,{
  stages:d.official.stages.length,objectives:d.config.objectives.length,zones:d.config.zones.length,
  spawns:d.config.spawns.length,refreshRules:d.config.vehicleRefreshRules.length,props:d.config.props.length,
}]))])))
