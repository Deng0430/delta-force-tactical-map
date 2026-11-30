// Read-only snapshot of built-in 2D map data. No browser/localStorage writes.
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { createRequire } = require('node:module')
const Module = require('node:module')
const root = path.resolve(__dirname, '..')
const { APP_2D: app } = require('../../../scripts/workspace-paths.cjs')
const out = path.join(root, 'resources/pc-1.101.37119.18/map-audits-20261112/mobile')
const req = createRequire(path.join(app, 'package.json'))
const ts = req('typescript')
const compiled = new Map()
function loadTs(file) {
  file=path.resolve(file)
  if (compiled.has(file)) return compiled.get(file).exports
  if (file.endsWith('.json')) return JSON.parse(fs.readFileSync(file,'utf8'))
  let source=fs.readFileSync(file,'utf8').replaceAll('import.meta.env.BASE_URL',JSON.stringify('/')).replaceAll('import.meta.env.DEV','false')
  const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,
    esModuleInterop:true,resolveJsonModule:true,jsx:ts.JsxEmit.ReactJSX}}).outputText
  const mod=new Module(file,module);mod.filename=file;mod.paths=Module._nodeModulePaths(path.dirname(file));compiled.set(file,mod)
  const baseReq=createRequire(file)
  mod.require=function(spec) {
    if (spec.startsWith('.') || path.isAbsolute(spec)) {
      const raw=path.resolve(path.dirname(file),spec)
      const resolved=[raw,raw+'.ts',raw+'.tsx',raw+'.js',raw+'.json',path.join(raw,'index.ts')].find(p=>fs.existsSync(p)&&fs.statSync(p).isFile())
      if (!resolved) throw new Error('Cannot resolve '+spec+' from '+file)
      return loadTs(resolved)
    }
    return baseReq(spec)
  }
  mod._compile(code,file);return mod.exports
}

async function main() {
  globalThis.localStorage = { getItem() { return null }, setItem() { throw new Error('Snapshot must not write storage') } }
  const api = {...loadTs(path.join(app,'src/config/gameDataPlatform.ts')),...loadTs(path.join(app,'src/utils/modeConfigStorage.ts'))}
  const store = api.loadModeConfigStore()
  const snapshot = {
    source: app, read_only: true, browser_storage_read: false,
    scope: 'Current built-in defaults under empty storage; actual user browser/editor overrides not accessed',
    storage_key: 'deltaforce-mode-configs-v1', storage_version: store.version,
    platform: 'mobile', maps: {}, source_files: {},
  }
  for (const name of ['gameDataPlatform.ts','mobileOfficialData.ts','mobileDeploySnapshot.json','mobilePcParitySnapshot.json',
    'mobileWinnerTakesAllOfficial.json','winnerTakesAllOfficial.json']) {
    const file = path.join(app, 'src/config', name)
    snapshot.source_files[name] = { bytes: fs.statSync(file).size, sha256: crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') }
  }
  snapshot.source_files['modeConfigStorage.ts'] = {
    sha256: crypto.createHash('sha256').update(fs.readFileSync(path.join(app,'src/utils/modeConfigStorage.ts'))).digest('hex'),
  }
  for (const mapId of ['ascent','flashpoint','stormeye']) {
    snapshot.maps[mapId] = {
      routed_attack_defense: { stages: api.stagesForPlatform('mobile')[mapId], props: api.propsForPlatform('mobile')[mapId],
        deploy: api.deployForPlatform('mobile')[mapId] },
      modes: {},
    }
    for (const modeId of ['attack-defense','winner-takes-all']) {
      const profile = store.profiles.find(p => p.id === modeId)
      snapshot.maps[mapId].modes[modeId] = {
        override: api.modeMapsForPlatform(profile,'mobile')[mapId],
        runtime: api.buildRuntimeModeData(profile,'mobile',mapId),
      }
    }
  }
  fs.mkdirSync(out, { recursive: true })
  fs.writeFileSync(path.join(out,'app-route-snapshot.json'),JSON.stringify(snapshot,null,2),'utf8')
  for (const [id,map] of Object.entries(snapshot.maps)) {
    const summary = {}
    for (const [modeId, mode] of Object.entries(map.modes)) {
      const m=mode.runtime.map
      summary[modeId]={stages:m.stages.length,objectives:m.stages.reduce((n,s)=>n+s.points.length,0),
        props:m.props.length,deploy_entries:Object.values(m.deploy).reduce((n,s)=>n+s.attack.length+s.defense.length,0),
        refresh_points:m.vehicleRefreshPoints.length,refresh_rules:m.vehicleRefreshRules.length,
        issues:mode.runtime.issues,
      }
    }
    console.log(id,JSON.stringify(summary))
  }
}
main().catch(e=>{console.error(e);process.exit(1)})
