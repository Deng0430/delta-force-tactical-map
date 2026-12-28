import { existsSync, lstatSync, mkdirSync, linkSync, statSync, copyFileSync, constants } from 'node:fs'
import path from 'node:path'
import { APP_3D, RESOURCE_ROOT } from './workspace-paths.cjs'
import { sceneInventory } from '../apps/3d/scripts/trenchReleaseAssets.ts'

const generated = path.join(APP_3D,'public/scene')
const runtime = path.join(RESOURCE_ROOT,'runtime/3d')
const source = path.resolve(process.env.DELTAFORCE_SCENE_DIR || (existsSync(generated) ? generated : runtime))
const assets = sceneInventory(source)
if (process.argv.includes('--prepare') && source !== runtime) {
  // Never overwrite a separately curated resource pack. Only generate new
  // links when the destination is absent; Windows mounts on D: share storage.
  for (const {path: relative} of assets) {
    const a=path.join(source,relative), b=path.join(runtime,relative)
    if (existsSync(b)) {
      const original=statSync(a,{bigint:true}), current=lstatSync(b,{bigint:true})
      if (!current.isFile() || current.ino!==original.ino || current.dev!==original.dev) throw Error('目标已存在，保留独立文件：'+b)
      continue
    }
    mkdirSync(path.dirname(b),{recursive:true})
    try { linkSync(a,b) }
    catch (e) { if (e.code!=='EXDEV') throw e; copyFileSync(a,b,constants.COPYFILE_EXCL) }
  }
  console.log('精简运行资源：'+runtime)
}
const totals = new Map()
for (const file of assets) {
  const name=file.path.split('/')[0]
  totals.set(name,(totals.get(name)||0)+file.bytes)
}
for (const [name,bytes] of totals) console.log(name,(bytes/1048576).toFixed(2)+' MiB')
console.log('已校验 '+ assets.length +' 个文件，合计 '+(assets.reduce((n,f)=>n+f.bytes,0)/1048576).toFixed(2)+' MiB')
