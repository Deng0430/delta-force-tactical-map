import type { SourceImage, SourceMip } from './SourceTextureResidency'

export interface TextureDisplayCatalog {
  version:number;sourceManifestSha256:string;streamingManifestSha256:string
  textures:Record<string,{sourceSha256:string;levels:SourceMip[]}>
}

/** Apply display metadata only. Native manifests/PNG files remain immutable. */
export function applyTextureDisplayLods(catalog:TextureDisplayCatalog,images:Record<string,SourceImage>,nativeSha:string,streamSha:string):Record<string,SourceImage>{
  if(catalog.version!==1||catalog.sourceManifestSha256!==nativeSha||catalog.streamingManifestSha256!==streamSha)throw new Error('分级贴图与源场景版本不一致')
  if(!catalog.textures||Object.keys(catalog.textures).length!==Object.keys(images).length)throw new Error('分级贴图清单不完整')
  const result:Record<string,SourceImage>={}
  for(const [id,image] of Object.entries(images)){
    const row=Object.hasOwn(catalog.textures,id)?catalog.textures[id]:undefined
    if(!row||!image.sha256||row.sourceSha256!==image.sha256||!Array.isArray(row.levels)||!row.levels.length)throw new Error('分级贴图源绑定无效')
    const seen=new Set<number>(),maximum=image.role==='normal'?1024:2048
    for(const level of row.levels){
      const size=Math.max(level.width,level.height)
      if(!Number.isInteger(level.width)||!Number.isInteger(level.height)||level.width<1||level.height<1||level.width>image.width||level.height>image.height||size>maximum||seen.has(size))throw new Error('分级贴图尺寸异常')
      if(level.url!==image.url&&!/^texture-lods\/blobs\/[a-f0-9]{64}\.png$/.test(level.url))throw new Error('分级贴图路径异常')
      if(!/^[a-f0-9]{64}$/.test(level.sha256??'')||!Number.isSafeInteger(level.bytes)||(level.bytes??0)<=0)throw new Error('分级贴图校验信息缺失')
      seen.add(size)
    }
    result[id]={...image,levels:[...row.levels].sort((a,b)=>Math.max(a.width,a.height)-Math.max(b.width,b.height))}
  }
  return result
}
