import { cp, mkdir, copyFile } from 'node:fs/promises'
import { readFileSync, statSync, realpathSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { gunzipSync } from 'node:zlib'
import path from 'node:path'
import ziplines from '../src/config/trenchZiplines.json' with { type: 'json' }
import calibration from '../src/config/mapMetricCalibration.json' with { type: 'json' }
import { THREE_MAP_IDS } from '../src/config/mapSceneRegistry.ts'

export type Asset = { path: string; bytes: number; sha256: string }
const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex')
const vehicleIds = ['aav','ah64','assaultboat','attackboat','atv','f35','fsv','gtq35','ifv','lav-aa','littlebird','lsov','mbt','motorboat','orv','transport']

function checked(root:string, relative:string) {
  if (!/^(?:[a-z0-9_-]+\/)*[a-z0-9_-]+\.(json|webp)$/i.test(relative)) throw Error('资源路径无效：' + relative)
  const file = realpathSync(path.resolve(root,relative))
  if (!file.startsWith(realpathSync(root)+path.sep) || !statSync(file).isFile()) throw Error('资源不在场景目录中：'+relative)
  return file
}
function manifest(folder:string) {
  return JSON.parse(readFileSync(checked(folder, 'manifest.json'), 'utf8'))
}
function sceneNames(folder:string, prefix:string):Set<string> {
  const { terrain,geometry } = manifest(path.join(folder,prefix))
  const names = ['manifest.json', terrain.url, terrain.textureUrl, geometry.url, ...geometry.additionalUrls, geometry.colorAtlas.colorUrl]
  const result = new Set<string>()
  for (const name of names) {
    if (typeof name !== 'string' || !/^[a-z0-9_-]+\.(json|webp)$/i.test(name) || result.has(prefix+name)) throw Error('无效或重复的场景文件：'+name)
    checked(folder,prefix+name)
    result.add(prefix+name)
  }
  return result
}
export function trenchReleaseAssets(folder:string) {
  const assets = sceneNames(folder,'compact/')
  checked(folder,ziplines.url)
  assets.add(ziplines.url)
  return assets
}
function payloadLength(file:string, data:Buffer):number {
  const envelope = JSON.parse(data.toString())
  if (envelope.encoding !== 'gzip-base64' || !Number.isSafeInteger(envelope.rawBytes) || envelope.rawBytes <= 0) throw Error('资源封装异常：'+file)
  const raw = gunzipSync(Buffer.from(envelope.data,'base64'), { maxOutputLength: 256*1024*1024 })
  if (raw.length !== envelope.rawBytes || digest(raw) !== envelope.sha256) throw Error('模型校验失败：'+file)
  return raw.length
}

/** Exactly the resources selected by the interactive catalog. Never recurse into
 * evidence, unreferenced model parts or a development-only source archive. */
export function sceneInventory(root:string):Asset[] {
  const assets:Asset[] = []
  function include(relative:string) {
    const body=readFileSync(checked(root,relative))
    if (!body.length) throw Error('场景文件为空：'+relative)
    if (relative.endsWith('.webp') && (body.toString('ascii',0,4)!=='RIFF' || body.toString('ascii',8,12)!=='WEBP' || body.readUInt32LE(4)+8!==body.length))
      throw Error('纹理损坏：'+relative)
    assets.push({path:relative,bytes:body.length,sha256:digest(body)})
    return relative.endsWith('/manifest.json') || relative.endsWith('.webp') ? 0 : payloadLength(relative,body)
  }
  for (const id of THREE_MAP_IDS) {
    const folder=path.join(root,id), prefix=id==='trench'?'compact/':''
    const names=id==='trench'?trenchReleaseAssets(folder):sceneNames(folder,prefix)
    const m=manifest(path.join(folder,prefix)), t=m.terrain
    const scale=calibration.maps[id as keyof typeof calibration.maps]
    if (m.version!==1 || m.mapId!==id || m.registration!=='calibrated' || !(m.metersPerMapUnit>0) ||
        !m.geometry.meshes?.length || m.geometry.originalUrl || !scale || t.width!==t.height ||
        scale.worldExtentXYcm.some((v,i)=>Math.abs(v/50/scale.mapUnitsXY[i]-m.metersPerMapUnit)>1e-8) ||
        !(Math.abs((t.width-1)*t.step-256*m.metersPerMapUnit)<.001)) throw Error('场景版本或地图标定不匹配：'+id)
    let modelBytes=0
    for (const name of names) {
      const raw=include(id+'/'+name)
      if (name===prefix+t.url) {
        if (raw!==t.width*t.height*(t.componentType==='uint16-le'?2:4)) throw Error('地形高度文件不完整：'+id)
      } else if (name!==ziplines.url) modelBytes+=raw
    }
    if (modelBytes!==m.stats.rawBytes || !modelBytes) throw Error('模型分片总长度异常：'+id)
  }
  const vehicles=manifest(path.join(root,'vehicles'))
  if (vehicles.version!==1 || vehicleIds.some(id=>!vehicles.vehicles?.[id])) throw Error('载具模型清单不完整')
  include('vehicles/manifest.json')
  for (const {url,indexOffset,indexCount,indexType} of Object.values(vehicles.vehicles) as Array<{url:string; indexOffset:number;indexCount:number;indexType:string}>) {
    if (!/^[\w-]+\.json$/.test(url) || include('vehicles/'+url) < indexOffset+indexCount*(indexType==='uint32'?4:2))
      throw Error('载具模型数据不完整：'+url)
  }
  return assets
}

export async function copyScenes(root:string, dest:string, assets:Asset[]) {
  for (const asset of assets) {
    const target=path.join(dest,asset.path)
    await mkdir(path.dirname(target),{recursive:true})
    await copyFile(checked(root,asset.path),target)
    if (digest(readFileSync(target))!==asset.sha256) throw Error('复制时资源发生变化：'+asset.path)
  }
}

export async function copyTrenchReleasePublic(publicDir:string,outDir:string,flatPublicDir=publicDir,withScenes=true,sceneRoot=path.resolve(publicDir,'scene')):Promise<void>{
  const src=path.resolve(publicDir), dest=path.resolve(outDir), flat=path.resolve(flatPublicDir)
  for(const dir of [src,flat,path.resolve(sceneRoot)]){
    if(dest===dir||dest.startsWith(dir+path.sep)||dir.startsWith(dest+path.sep))throw new Error('3D 发布目录不能与 public 目录重叠')
  }
  const assets = withScenes ? sceneInventory(sceneRoot) : []
  // The archived 3D copy of maps/icons must never overwrite active 2D resources.
  await cp(flat,dest,{recursive:true,filter:file=>!['scene','demo'].includes(path.relative(flat,file))})
  if (withScenes) await copyScenes(sceneRoot,path.join(dest,'scene'),assets)
}
