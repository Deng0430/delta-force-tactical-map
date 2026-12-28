import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {createHash} from 'node:crypto'
import {createReadStream,readdirSync,readFileSync,statSync,existsSync} from 'node:fs'
import {once} from 'node:events'
import {createRequire} from 'node:module'
import {brotliDecompressSync} from 'node:zlib'
import {join as j,extname} from 'node:path'
import {APP_2D,WORKSPACE_ROOT} from './workspace-paths.cjs'
import {sceneInventory} from '../apps/3d/scripts/trenchReleaseAssets.ts'

const require=createRequire(new URL('../apps/2d/package.json',import.meta.url))
const version=require('./package.json').version
const release=j(WORKSPACE_ROOT,'release',version)
const prefix='deltaforce-tactical-map-'+version
const web=j(APP_2D,'dist-unified')
const scenes=sceneInventory(j(web,'scene'))
const expected=new Map(scenes.map(f=>['scene/'+f.path,f.sha256]))
const hash=buf=>createHash('sha256').update(buf).digest('hex')
for (const name of readdirSync(j(web,'assets'))) {
  if (/\.(?:js|css)$/.test(name)) expected.set('assets/'+name,hash(readFileSync(j(web,'assets',name))))
}
assert([...expected.keys()].some(k=>k.startsWith('assets/ThreeMapView-')))
async function fileHash(file) {
  const h=createHash('sha256')
  for await (const chunk of createReadStream(file)) h.update(chunk)
  return h.digest('hex')
}
async function checkInstaller(file,binary){
  // Optional offline extraction to stdout. Never launch the installer.
  const tool=process.env.SEVEN_ZIP_EXE
  if(!tool)return
  const marker='__TAURI_BUNDLE_TYPE_VAR_UNK'
  const offset=binary.indexOf(marker)
  assert(offset>=0 && offset===binary.lastIndexOf(marker),'Tauri 安装类型标记不唯一')
  const expected=createHash('sha256').update(binary.subarray(0,offset))
    .update('__TAURI_BUNDLE_TYPE_VAR_NSS').update(binary.subarray(offset+marker.length)).digest('hex')
  const child=spawn(tool,['x','-so',file,'deltaforce-tactical-map.exe'],{stdio:['ignore','pipe','inherit'],windowsHide:true})
  const actual=createHash('sha256')
  child.stdout.on('data',chunk=>actual.update(chunk))
  const [exit]=await once(child,'close')
  assert.equal(exit,0,'无法解读安装包')
  assert.equal(actual.digest('hex'),expected,'NSIS 内嵌程序与本次编译结果不一致')
  console.log('Windows：安装包内的程序与编译产物逐字节匹配（已计入 Tauri 的 NSIS 标记）。')
}
async function checkWin(){
  const dir=j(APP_2D,'src-tauri/target/release')
  const binary=readFileSync(j(dir,'deltaforce-tactical-map.exe'))
  const nsis=j(release,prefix+'-webview2-setup.exe')
  assert.equal(binary.toString('ascii',0,2),'MZ')
  assert(statSync(nsis).size>1024**2)
  const bundle=j(dir,'bundle/nsis')
  const names=readdirSync(bundle).filter(name=>name.endsWith('_'+version+'_x64-setup.exe'))
  assert.equal(names.length,1,'未找到当前版本的唯一 NSIS 编译产物')
  assert.equal(await fileHash(nsis),await fileHash(j(bundle,names[0])),'Windows 安装包与发行目录不一致')
  await checkInstaller(nsis,binary)
  const needed=new Map()
  for (const [url,sha] of expected) {
    assert(binary.includes('/'+url),'Windows 缺少路径：'+url)
    if (url.startsWith('scene/')) needed.set(sha,url)
  }
  // Match the actual compressed byte ranges inside the PE, not merely
  // paths or the presence of a cached build intermediate.
  const folders=j(dir,'build/deltaforce-tactical-map')
  for(const name of readdirSync(folders)){
    const assets=j(folders,name,'out/tauri-codegen-assets')
    if(!existsSync(assets))continue
    for(const item of readdirSync(assets)){
      if(!['.json','.webp'].includes(extname(item)))continue
      const b=readFileSync(j(assets,item))
      let raw
      try { raw=brotliDecompressSync(b,{maxOutputLength:32*1024**2}) } catch { continue }
      const key=hash(raw)
      if(needed.has(key) && binary.includes(b)) needed.delete(key)
    }
  }
  assert.equal(needed.size,0,'Windows 缺少资源：'+[...needed.values()].join(', '))
  console.log('Windows：'+scenes.length+' 个场景路径、压缩内容和当前 JS/CSS 入口全部匹配。')
}

async function checkApk(){
  const file=j(release,prefix+'-android-debug.apk')
  const remaining=new Map(expected)
  await new Promise((resolve,reject)=>require('yauzl').open(file,{lazyEntries:true},(error,zip)=>{
    if(error)return reject(error)
    zip.on('error',reject).on('end',resolve).on('entry',entry=>{
      if (!entry.fileName.startsWith('assets/public/')) return zip.readEntry()
      const url=entry.fileName.slice('assets/public/'.length)
      if(!remaining.has(url)){
        if(url.startsWith('scene/')&&!url.endsWith('/')) return reject(Error('APK 非清单资源：'+url))
        return zip.readEntry()
      }
      zip.openReadStream(entry,(error,stream)=>{
        if(error)return reject(error)
        const sha=createHash('sha256')
        stream.on('error',reject).on('data',buf=>sha.update(buf)).on('end',()=>{
          if(sha.digest('hex')!==remaining.get(url))return reject(Error('APK 资源不一致：'+url))
          remaining.delete(url)
          zip.readEntry()
        })
      })
    })
    zip.readEntry()
  }))
  assert.equal(remaining.size,0,'APK 缺少资源：'+[...remaining.keys()].join(', '))
  console.log('Android：'+scenes.length+' 个场景文件及当前 JS/CSS 的 SHA-256 全部匹配。')
}
assert(!(process.argv.includes('--android') && process.argv.includes('--win')),'请指定一种平台，或不带参数检查双端')
if (!process.argv.includes('--android')) await checkWin()
if (!process.argv.includes('--win')) await checkApk()
