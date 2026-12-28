import * as THREE from 'three'
import type { SourceImage } from './SourceTextureResidency'
import { readSceneJson } from './TrenchSceneAssets'

interface ColorTile {page:number;x:number;y:number;size:number;repeat:boolean}
interface ColorCatalog {
  version:number;sourceManifestSha256:string;streamingManifestSha256:string
  payloadUrl:string;payloadSha256:string;rawBytes:number
  pages:{width:number;height:number}[];tiles:Record<string,ColorTile>
}
export interface BootstrapView {texture:THREE.Texture;region:THREE.Vector4}

/** The shader only changes albedo UVs while a shared bootstrap page is bound. */
export function setupBootstrapSampling(material:THREE.MeshStandardMaterial):THREE.Vector4 {
  const region=new THREE.Vector4(0,0,0,0)
  material.onBeforeCompile=shader=>{
    shader.uniforms.trenchColorRegion={value:region}
    const map=THREE.ShaderChunk.map_fragment.replace('texture2D( map, vMapUv )',`texture2D( map,
      trenchColorRegion.z == 0.0 ? vMapUv : trenchColorRegion.xy + abs(trenchColorRegion.zw) *
      (trenchColorRegion.z > 0.0 ? fract(vMapUv) : clamp(vMapUv, 0.0, 1.0)) )`)
    shader.fragmentShader='uniform vec4 trenchColorRegion;\n'+shader.fragmentShader.replace('#include <map_fragment>',map)
  }
  material.customProgramCacheKey=()=> 'trench-color-bootstrap-v1'
  return region
}

/** Several small shared RGBA pages, not hundreds of uploads on the first frame. */
export class TrenchColorBootstrap {
  private readonly views=new Map<string,THREE.Texture>()
  private readonly pages:THREE.DataTexture[]
  readonly bytes:number

  constructor(private readonly catalog:ColorCatalog,rgba:ArrayBuffer){
    let offset=0
    this.pages=catalog.pages.map(({width,height})=>{
      const bytes=width*height*4
      const texture=new THREE.DataTexture(new Uint8Array(rgba,offset,bytes),width,height)
      texture.name='trench-bootstrap-color';texture.colorSpace=THREE.SRGBColorSpace
      texture.minFilter=texture.magFilter=THREE.LinearFilter;texture.needsUpdate=true
      offset+=bytes;return texture
    })
    this.bytes=rgba.byteLength
  }

  get count(){return Object.keys(this.catalog.tiles).length}
  has(id:string):boolean{return Object.hasOwn(this.catalog.tiles,id)}

  view(id:string,uv:number[]):BootstrapView|undefined {
    if(!this.has(id))return
    const tile=this.catalog.tiles[id], page=this.catalog.pages[tile.page]
    const key=`${tile.page}:${uv.join(',')}`
    let texture=this.views.get(key)
    if(!texture){
      texture=this.pages[tile.page].clone();texture.repeat.set(uv[0],uv[1]);texture.offset.set(uv[2],uv[3]);texture.updateMatrix()
      this.views.set(key,texture)
    }
    return {texture,region:new THREE.Vector4(tile.x/page.width,tile.y/page.height,(tile.repeat?1:-1)*tile.size/page.width,tile.size/page.height)}
  }

  dispose():void {
    for(const view of this.views.values())view.dispose()
    this.views.clear()
    for(const page of this.pages){page.dispose();page.source.data=null}
  }
}

const sha256=async(bytes:ArrayBuffer)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),v=>v.toString(16).padStart(2,'0')).join('')

export async function loadTrenchColorBootstrap(url:string,images:Record<string,SourceImage>,nativeSha:string,streamSha:string,
  read:(url:string,signal?:AbortSignal)=>Promise<ArrayBuffer>,signal:AbortSignal):Promise<TrenchColorBootstrap> {
  if(!/^texture-bootstrap\/[a-f0-9]{20}\/manifest\.json$/.test(url))throw new Error('底色资源路径异常')
  const catalog=await readSceneJson<ColorCatalog>(url,signal)
  if(catalog.version!==1||catalog.sourceManifestSha256!==nativeSha||catalog.streamingManifestSha256!==streamSha)throw new Error('常驻底色与源场景版本不一致')
  if(!Array.isArray(catalog.pages)||!catalog.pages.length||catalog.pages.length>8||
    catalog.pages.some(p=>!Number.isInteger(p.width)||!Number.isInteger(p.height)||p.width<1||p.height<1||p.width>544||p.height>544))throw new Error('常驻底色页面尺寸无效')
  const bytes=catalog.pages.reduce((sum,p)=>sum+p.width*p.height*4,0)
  if(bytes!==catalog.rawBytes||bytes>7*1024**2||catalog.payloadUrl!==url.replace('manifest.json','color.json'))throw new Error('常驻底色超过加载预算或路径无效')
  const albedo=Object.keys(images).filter(id=>images[id].role==='albedo')
  if(!catalog.tiles||Object.keys(catalog.tiles).length!==albedo.length)throw new Error('常驻底色清单不完整')
  for(const id of albedo){
    const tile=Object.hasOwn(catalog.tiles,id)?catalog.tiles[id]:undefined,page=tile&&catalog.pages[tile.page]
    if(!tile||!page||![32,64].includes(tile.size)||typeof tile.repeat!=='boolean'||!Number.isInteger(tile.x)||!Number.isInteger(tile.y)||
      tile.x<1||tile.y<1||tile.x+tile.size>=page.width||tile.y+tile.size>=page.height)throw new Error('常驻底色瓦片无效：'+id)
  }
  const rgba=await read(catalog.payloadUrl,signal)
  if(rgba.byteLength!==bytes||await sha256(rgba)!==catalog.payloadSha256)throw new Error('常驻底色内容校验失败')
  signal.throwIfAborted()
  return new TrenchColorBootstrap(catalog,rgba)
}
