// Run with Electron, not Node. This owns only a hidden isolated test process.
const {app,BrowserWindow}=require('electron'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),http=require('node:http')
const root=path.resolve(__dirname,'..'),profile=fs.mkdtempSync(path.join(os.tmpdir(),'map-tool-gpu-test-'))
app.setPath('userData',profile)
let finished=false
const warnings=[]
function finish(result){
  if(finished)return;finished=true
  result.consoleWarnings=warnings
  const file=path.join(root,process.env.SOURCE_SCENE_REPORT||'tmp/source-scene-gpu-result.json');fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify(result,null,2))
  console.log(JSON.stringify(result));app.exit(result.completed?0:1)
}
app.whenReady().then(async()=>{
  const sceneRoot=process.env.SOURCE_SCENE_ROOT?path.resolve(process.env.SOURCE_SCENE_ROOT):path.join(root,'public/scene/trench'),probe=process.argv.find(a=>a.startsWith('--probe='))?.split('=')[1]||'',quality=process.env.SOURCE_SCENE_QUALITY||'light'
  const overlay=process.env.TRENCH_SCENE_OVERLAY?path.resolve(process.env.TRENCH_SCENE_OVERLAY):null
  const server=http.createServer((request,response)=>{
    const url=new URL(request.url,'http://127.0.0.1'),name=decodeURIComponent(url.pathname)
    if(name==='/fixture'){response.setHeader('Content-Type','text/html');response.end(fs.readFileSync(path.join(__dirname,'source-scene-smoke.html'),'utf8').replace('./source-scene-smoke.ts','/fixture.mjs'));return}
    const relative=name.replace(/^\/scene\/trench\//,'')
    let file=name==='/fixture.mjs'?path.join(root,'tmp/gpu-fixture.mjs'):path.resolve(sceneRoot,relative)
    if(name!=='/fixture.mjs'&&(!name.startsWith('/scene/trench/')||!file.startsWith(sceneRoot+path.sep))){response.statusCode=404;response.end();return}
    if(name!=='/fixture.mjs'&&overlay){const staged=path.resolve(overlay,relative);if(staged.startsWith(overlay+path.sep)&&fs.existsSync(staged))file=staged}
    response.setHeader('Content-Type',file.endsWith('.mjs')?'application/javascript':file.endsWith('.png')?'image/png':'application/json')
    const stream=fs.createReadStream(file);stream.on('error',()=>{response.statusCode=404;response.end()});stream.pipe(response)
  })
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  const port=server.address().port
  const window=new BrowserWindow({show:false,width:1600,height:1000,webPreferences:{offscreen:true,contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false}})
  window.webContents.setFrameRate(10)
  window.webContents.on('console-message',(...args)=>{
    const message=typeof args[0]==='object'&&args[0].message?args[0].message:args[2]
    if(typeof message==='string'&&message.startsWith('SOURCE_SCENE_RESULT ')){finish(JSON.parse(message.slice('SOURCE_SCENE_RESULT '.length)));return}
    if(typeof message==='string'&&/WebGL|THREE|context|GL_|ANGLE|源贴图.*失败/i.test(message)&&warnings.length<30)warnings.push(message)
  })
  window.webContents.on('render-process-gone',(_e,detail)=>finish({completed:false,errors:[detail]}))
  window.loadURL(`http://127.0.0.1:${port}/fixture?probe=${encodeURIComponent(probe)}&quality=${encodeURIComponent(quality)}`).catch(e=>finish({completed:false,errors:[e.message]}))
  setTimeout(()=>finish({completed:false,errors:['Full scene GPU test timed out after 180 seconds']}),180000)
})
