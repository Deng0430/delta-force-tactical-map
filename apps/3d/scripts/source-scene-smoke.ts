// Non-interactive test fixture: no app state, user browser profile, UI control,
// persistence migration or tactical data. Uses the actual full scene/renderer.
import * as THREE from 'three'
import { TrenchScene } from '../src/three/TrenchScene'
import { createMapRenderer,releaseMapRenderer } from '../src/three/MapRendererLifecycle'
import { AdaptiveQuality } from '../src/three/AdaptiveQuality'
import { TrenchColorBootstrap, setupBootstrapSampling } from '../src/three/TrenchColorBootstrap'
const wait=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms))
const assert=(value:unknown,message:string)=>{if(!value)throw new Error(message)}
const results:{cycles:unknown[];errors:string[];backend?:string;completed?:boolean;lastFrame?:unknown;quality?:string;resolution?:number[];alphaShaderPassed?:boolean}={cycles:[],errors:[]}

function checkBootstrapShader(renderer:THREE.WebGLRenderer){
  const width=68,height=34,bytes=new Uint8Array(width*height*4)
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const i=(y*width+x)*4;bytes[i+(x<34?0:1)]=255;bytes[i+3]=x<17?0:255
  }
  const pages=new TrenchColorBootstrap({version:1,sourceManifestSha256:'',streamingManifestSha256:'',payloadUrl:'',payloadSha256:'',rawBytes:bytes.length,
    pages:[{width,height}],tiles:{cutout:{page:0,x:1,y:1,size:32,repeat:true},next:{page:0,x:35,y:1,size:32,repeat:true}}},bytes.buffer)
  const geometry=new THREE.PlaneGeometry(1,2),target=new THREE.WebGLRenderTarget(64,32),scene=new THREE.Scene(),camera=new THREE.OrthographicCamera(-1,1,1,-1,.1,10)
  const detailed=new THREE.DataTexture(Uint8Array.of(0,0,255,255),1,1);detailed.needsUpdate=true;detailed.colorSpace=THREE.SRGBColorSpace
  const materials=[new THREE.MeshStandardMaterial({alphaTest:.333}),new THREE.MeshStandardMaterial({alphaTest:.333})]
  const regions=materials.map((material,i)=>{
    const view=pages.view(i===0?'cutout':'next',i===0?[2,1,-1,0]:[1,1,0,0])!
    material.map=view.texture;const region=setupBootstrapSampling(material);region.copy(view.region)
    const object=new THREE.Mesh(geometry,material);object.position.x=i===0?-.5:.5;scene.add(object);return region
  })
  camera.position.z=2;scene.background=new THREE.Color(0);scene.add(new THREE.AmbientLight('#fff',3))
  const pixel=(x:number)=>{const out=new Uint8Array(4);renderer.readRenderTargetPixels(target,x,16,1,1,out);return out}
  try{
    renderer.setRenderTarget(target);renderer.render(scene,camera)
    assert(pixel(4)[0]<10&&pixel(20)[0]<10,'Bootstrap cutout holes must stay clear even for negative and repeating UVs')
    assert(pixel(12)[0]>100&&pixel(28)[0]>100,'Repeated UVs must sample the same source color')
    assert(pixel(48)[1]>100&&pixel(48)[0]<10,'Adjacent materials must not sample the wrong atlas region')
    materials[0].map=detailed;regions[0].set(0,0,0,0);renderer.render(scene,camera)
    assert(pixel(4)[2]>100&&pixel(4)[0]<10&&pixel(48)[1]>100,'A detail swap must preserve the adjacent bootstrap material')
  }finally{renderer.setRenderTarget(null);target.dispose();detailed.dispose();geometry.dispose();materials.forEach(m=>m.dispose());pages.dispose()}
}

function checkVisibleAlbedos(terrain:TrenchScene){
  if(!terrain.manifest?.geometry.textureBootstrapUrl)return
  for(const object of terrain.root.children)if(object.visible&&(object as THREE.InstancedMesh).isInstancedMesh&&object.name.startsWith('original:')){
    const materials=(object as THREE.InstancedMesh<THREE.BufferGeometry,THREE.MeshStandardMaterial[]>).material
    for(const material of materials)if(material.userData.sourceRestoration!=='source-constant')assert(material.map,'Visible source material temporarily lost its albedo: '+material.name)
  }
}
async function run(){
  const selected=new URLSearchParams(location.search).get('quality')??'light'
  const mode=selected==='balanced'||selected==='sharp'?selected:'light'
  const [width,height]=mode==='sharp'?[1600,1000]:mode==='balanced'?[1300,1000]:[1000,750]
  results.quality=mode;results.resolution=[width,height]
  if(new URLSearchParams(location.search).get('probe')==='clear'){
    const canvas=document.querySelector('canvas')!,renderer=createMapRenderer(canvas),scene=new THREE.Scene(),camera=new THREE.PerspectiveCamera(43,1,1,8000)
    renderer.setSize(512,512,false);scene.background=new THREE.Color('#537d65')
    try{
      const gl=renderer.getContext(),debug=gl.getExtension('WEBGL_debug_renderer_info');results.backend=debug?String(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)):gl.getParameter(gl.RENDERER)
      for(let i=0;i<30;i++){renderer.render(scene,camera);assert(!gl.isContextLost(),'Minimal empty renderer lost context');await wait(50)}
      results.cycles.push({minimalClearFrames:30});results.completed=true
    }finally{releaseMapRenderer(renderer)}
    return
  }
  for(let cycle=0;cycle<3;cycle++){
    const canvas=document.createElement('canvas');document.body.replaceChildren(canvas)
    const renderer=createMapRenderer(canvas),controller=new AbortController(),terrain=new TrenchScene('trench','archive'),scene=new THREE.Scene()
    const quality=new AdaptiveQuality(mode,()=>{}),profile=quality.profile
    renderer.setPixelRatio(1);renderer.setSize(width,height,false);renderer.outputColorSpace=THREE.SRGBColorSpace
    scene.background=new THREE.Color('#0e1112');scene.add(new THREE.HemisphereLight('#e5edf4','#84837b',1.45));scene.add(terrain.root)
    const sun=new THREE.DirectionalLight('#fff7ef',2.45);sun.position.set(-600,1200,-500);scene.add(sun)
    const camera=new THREE.PerspectiveCamera(43,width/height,1,8000)
    let lost=false,simulated=false
    const loss=(e:Event)=>{e.preventDefault();lost=true;if(!simulated)results.errors.push('Unexpected context loss')}
    canvas.addEventListener('webglcontextlost',loss)
    const gl=renderer.getContext(),debug=gl.getExtension('WEBGL_debug_renderer_info')
    results.backend=debug?String(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)):gl.getParameter(gl.RENDERER)
    const views:unknown[]=[]
    try{
      if(cycle===0){checkBootstrapShader(renderer);results.alphaShaderPassed=true}
      await terrain.load(()=>{},controller.signal)
      assert(terrain.renderStats.instances===16805,'Full restored source placement count changed')
      for(const [x,y,z,tx,ty,tz] of [[720,1050,1050,0,0,0],[-220,80,180,-200,0,150],[100,65,-250,110,0,-260],[300,20,300,320,10,320]]){
        camera.position.set(x,y,z);camera.lookAt(tx,ty,tz);camera.updateMatrixWorld()
        const start=performance.now();let frames=0
        // Cold overview gets a longer real-GPU run. Later views exercise culling
        // and cache displacement without waiting to fill the entire texture set.
        const duration=cycle===0&&views.length===0?15000:1500
        do{
          const elapsed=performance.now()-start,motion=elapsed<Math.min(800,duration/3)?Math.sin(elapsed/120)*20:0
          camera.position.set(x+motion,y,z);camera.lookAt(tx,ty,tz);camera.updateMatrixWorld()
          results.lastFrame={cycle,camera:[x,y,z],frames,stage:'update'}
          terrain.update(camera,profile.sharp,()=>{},{enabled:false,smallTextures:profile.smallTextures,budget:profile.budget,sourceBudget:profile.source,viewportHeight:height,uploadTexture:t=>renderer.initTexture(t)})
          results.lastFrame={cycle,camera:[x,y,z],frames,stage:'render',source:{...terrain.sourceDisplayStats},terrain:{...terrain.terrainDisplayStats},textures:{...terrain.sourceTextureStats}}
          if(frames<2)checkVisibleAlbedos(terrain)
          renderer.render(scene,camera);frames++
          results.lastFrame={...(results.lastFrame as object),drawCalls:renderer.info.render.calls,triangles:renderer.info.render.triangles,glError:gl.getError()}
          assert(!gl.isContextLost(),'GPU context lost while rendering')
          assert((results.lastFrame as {glError:number}).glError===gl.NO_ERROR,'Unexpected WebGL error')
          assert(renderer.info.render.triangles<=profile.source.triangles,'Actual draw exceeds triangle budget')
          const s=terrain.sourceTextureStats!
          assert(s.fullBytes<=profile.source.fullBytes&&s.previewBytes<=profile.source.previewBytes,'Texture reservations exceed budget')
          assert(s.frameUploadBytes<=profile.source.textureUploadBytes,'Per-frame texture upload exceeds the byte limit')
          assert(s.largestDimension<=profile.source.textureMaxSize,'An oversized original texture was uploaded')
          assert((terrain.sourceDisplayStats?.geometryBytes??0)+(terrain.terrainDisplayStats?.geometryBytes??0)<=profile.source.geometryBytes,'Geometry residency exceeds budget')
          await wait(20)
        }while(performance.now()-start<duration||terrain.pendingResources)
        assert(terrain.sourceTextureStats?.failed===0,'Source texture request/decode/upload failed in cycle '+cycle+' at '+[x,y,z].join(','))
        checkVisibleAlbedos(terrain)
        views.push({camera:[x,y,z],frames,elapsedMs:Math.round(performance.now()-start),drawCalls:renderer.info.render.calls,triangles:renderer.info.render.triangles,
          textures:{...terrain.sourceTextureStats},geometryBytes:terrain.sourceDisplayStats?.geometryBytes,visible:terrain.sourceVisibleInstances,lodInstances:terrain.sourceDisplayStats?.lodInstances})
      }
      if(cycle===1){simulated=true;renderer.forceContextLoss();await wait(100);assert(lost,'Simulated loss not delivered')}
      results.cycles.push({cycle,views,simulatedLoss:simulated})
    }finally{
      controller.abort();canvas.removeEventListener('webglcontextlost',loss);terrain.dispose();scene.clear();releaseMapRenderer(renderer)
      assert(terrain.root.children.length===0,'3D scene not released')
      await wait(100)
    }
  }
  assert(results.errors.length===0,results.errors.join('; '));results.completed=true
}
void run().then(()=>console.log('SOURCE_SCENE_RESULT '+JSON.stringify(results))).catch(error=>{
  results.errors.push(error instanceof Error?error.stack??error.message:String(error));console.log('SOURCE_SCENE_RESULT '+JSON.stringify(results))
})
