// Read-only checks through each project's real production height loader.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),crypto=require('node:crypto')
const ts=require('typescript')
const workspace=path.resolve(__dirname,'..')
const { APP_2D, APP_3D } = require('../../../scripts/workspace-paths.cjs')
async function checkApp(root){
  const compile=file=>ts.transpileModule(fs.readFileSync(path.join(root,file),'utf8'),
    {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
  const config={exports:{}}
  vm.runInNewContext(compile('src/config/mapSurfaceModels.ts'),{module:config,exports:config.exports,
    require:()=>({__esModule:true,default:JSON.parse(fs.readFileSync(path.join(root,'src/config/mapMetricCalibration.json'),'utf8'))})})
  const loader={exports:{}},requests=[]
  vm.runInNewContext(compile('src/utils/mapSurfaceHeights.ts'),{
    module:loader,exports:loader.exports,Response,DecompressionStream,atob,crypto:crypto.webcrypto,require:()=>config.exports,
    fetch:async url=>{requests.push(url);return new Response(fs.readFileSync(path.join(root,'public',url.slice(1))),
      {headers:{'Content-Type':'application/json'}})},
  })
  const url='/maps/skyport-surfaces-v1/manifest.json'
  const outside=[[-100,3.327],[-209.153,128],[.001,100],[-100,256.001]]
  for(const[lat,lng]of outside){
    const value=await loader.exports.sampleMapSurfaces(url,lat,lng)
    if(value!==null)throw new Error('Out-of-coverage point was fabricated')
  }
  if(requests.length!==1)throw new Error('Outside points fetched a height tile')
  const inside=[]
  for(const[lat,lng]of [[0,3.328],[-209.152,256],[-100,128],[-79.68,104.64]]){
    const sample=await loader.exports.sampleMapSurfaces(url,lat,lng)
    if(!sample||!Number.isFinite(sample.groundMeters)||!sample.sourceNote.includes('仅覆盖原生地形有效范围'))
      throw new Error('Valid covered endpoint failed')
    inside.push({lat,lng,ground:sample.groundMeters,candidates:sample.candidates.length,sourceNote:sample.sourceNote})
  }
  return{app:root,status:'pass',outsidePoints:outside,outsideAllNull:true,
    onlyManifestRequestedForOutside:true,inside,JSONRequests:requests.length}
}
;(async()=>{
  const results=[]
  for(const root of [APP_3D, APP_2D])results.push(await checkApp(root))
  const report={date:'2026-11-12',status:'pass',applicationModified:false,
    realProductionLoader:true,browserOrUserStorageRead:false,results}
  const out=path.join(workspace,'resources/pc-1.101.37119.18/map-basemaps-20261112/skyport/runtime-sampling-validation.json')
  fs.writeFileSync(out,JSON.stringify(report,null,2)+'\n')
  console.log('SKYPORT_REAL_LOADER_QA pass',out)
})().catch(error=>{console.error(error);process.exitCode=1})

