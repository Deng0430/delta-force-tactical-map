const path=require('node:path'),fs=require('node:fs')
async function main(){
  const {build}=await import('rolldown'),root=path.resolve(__dirname,'..'),out=path.join(root,'tmp/gpu-fixture.mjs')
  fs.mkdirSync(path.dirname(out),{recursive:true})
  await build({input:path.join(__dirname,'source-scene-smoke.ts'),output:{file:out,format:'esm'},logLevel:'silent'})
  console.log('Prepared frozen full-source GPU fixture (no Vite/HMR or user browser profile)')
}
main().catch(e=>{console.error(e);process.exitCode=1})
