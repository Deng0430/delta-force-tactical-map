import * as THREE from 'three'

export class SurfaceDetail {
  private worker: Worker | null = null
  private texture: THREE.DataTexture | null = null
  private pending: Promise<THREE.DataTexture | null> | null = null
  private finish: ((texture: THREE.DataTexture | null) => void) | null = null
  private disposed = false

  load(): Promise<THREE.DataTexture | null> {
    if (this.pending) return this.pending
    if (this.disposed || typeof Worker === 'undefined') return Promise.resolve(null)
    this.pending = new Promise(resolve => {
      this.finish=resolve
      try {
        const worker=new Worker(new URL('./surface-detail.worker.ts',import.meta.url),{type:'module'})
        this.worker=worker
        worker.onmessage=event=>{
          const {data,width,height,size,gutter,cell}=event.data
          if (this.disposed) { resolve(null);return }
          const texture=new THREE.DataTexture(new Uint8Array(data),width,height,THREE.RGBAFormat)
          texture.generateMipmaps=true;texture.minFilter=THREE.LinearMipmapLinearFilter;texture.magFilter=THREE.LinearFilter
          texture.colorSpace=THREE.NoColorSpace;texture.needsUpdate=true;texture.name='shared-generated-surface-detail'
          texture.userData={size,gutter,cell,width,height};this.texture=texture
          worker.terminate();this.worker=null;this.finish=null;resolve(texture)
        }
        worker.onerror=()=>{ worker.terminate();this.worker=null;this.finish=null;resolve(null) }
        worker.postMessage({size:128})
      } catch { this.finish=null;resolve(null) }
    })
    return this.pending
  }
  dispose(): void { this.disposed=true;this.worker?.terminate();this.worker=null;this.finish?.(null);this.finish=null;this.texture?.dispose() }
}

/** One additional texture sample near the camera; the noise recipes never run
 * in the fragment shader. All objects of one category share the same result. */
export function applySurfaceDetail(material: THREE.MeshStandardMaterial,texture: THREE.DataTexture,category: number,worldVarying='vSourceWorld',enabled={value:1}): void {
  const previous=material.onBeforeCompile,previousKey=material.customProgramCacheKey()
  const {width,height,size,gutter,cell}=texture.userData as Record<string,number>
  const density = [1.25, 2.5, 6, 1, 4, 1.5, 5, .8][category] ?? 1.25
  const contrast = [.2, .14, .12, .18, .1, .22, .1, .15][category] ?? .15
  material.onBeforeCompile=(shader,renderer)=>{
    previous.call(material,shader,renderer)
    shader.uniforms.microSurface={value:texture}
    shader.uniforms.microSurfaceEnabled=enabled
    shader.fragmentShader='uniform sampler2D microSurface;\nuniform float microSurfaceEnabled;\n'+shader.fragmentShader
    shader.fragmentShader=shader.fragmentShader.replace('#include <color_fragment>',`#include <color_fragment>
float microFade=microSurfaceEnabled*(1.0-smoothstep(18.0,70.0,length(vViewPosition)));
vec3 microAxis=abs(normalize(cross(dFdx(${worldVarying}),dFdy(${worldVarying}))));
vec2 microUv=(microAxis.y>microAxis.x && microAxis.y>microAxis.z) ? ${worldVarying}.xz : (microAxis.x>microAxis.z ? ${worldVarying}.zy : ${worldVarying}.xy);
microUv *= ${density.toFixed(2)};
vec2 microDx=dFdx(microUv),microDy=dFdy(microUv);
float microFootprint=max(length(microDx),length(microDy))*${size}.0;
microFade*=1.0-smoothstep(1.5,4.0,microFootprint);
vec4 microPacked=vec4(0.5,0.5,roughness,0.5);
if (microFade>0.001) {
  vec2 coord=(vec2(${category%4*cell+gutter}.0,${Math.floor(category/4)*cell+gutter}.0)+fract(microUv)*${size}.0)/vec2(${width}.0,${height}.0);
  microPacked=textureGrad(microSurface,coord,microDx*${size}.0/vec2(${width}.0,${height}.0),microDy*${size}.0/vec2(${width}.0,${height}.0));
  diffuseColor.rgb*=mix(1.0,microPacked.a*(255.0/128.0),microFade*${contrast.toFixed(2)});
}
`)
    shader.fragmentShader=shader.fragmentShader.replace('#include <roughnessmap_fragment>',`#include <roughnessmap_fragment>
roughnessFactor=mix(roughnessFactor,microPacked.b,microFade*0.35);
`)
    shader.fragmentShader=shader.fragmentShader.replace('#include <normal_fragment_maps>',`#include <normal_fragment_maps>
if (microFade>0.001) {
  vec3 qx=dFdx(-vViewPosition),qy=dFdy(-vViewPosition);
  vec3 tx=qx*microDy.y-qy*microDx.y,bx=-qx*microDy.x+qy*microDx.x;
  float inv=inversesqrt(max(max(dot(tx,tx),dot(bx,bx)),1e-12));
  vec2 microN=(microPacked.rg*2.0-1.0)*microFade*0.28;
  normal=normalize(normal+tx*inv*microN.x+bx*inv*microN.y);
}
`)
  }
  material.customProgramCacheKey=()=>`${previousKey}:micro-surface-v2:${category}:${worldVarying}`
  material.needsUpdate=true
}
