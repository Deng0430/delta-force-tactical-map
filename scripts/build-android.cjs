// One Android app and signing identity. Build exactly the same web entry as Windows.
const { spawnSync } = require('node:child_process')
const path = require('node:path')
const fs = require('node:fs')
const root = path.resolve(__dirname,'..'), app = path.join(root,'apps/2d')
const native = path.join(app,'android')
const {version} = require('../package.json')
const env = {...process.env, DELTAFORCE_UNIFIED:'1', RAYON_NUM_THREADS:'2'}
function run(command,args,cwd) {
  const result = spawnSync(command,args,{cwd,env,stdio:'inherit',windowsHide:true})
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}
run(process.execPath,[path.join(root,'scripts/run-app.cjs'),'3d','build:unified'],root)
run(process.execPath,[path.join(app,'node_modules/@capacitor/cli/bin/capacitor'),'sync','android'],app)
if (process.argv.includes('--sync')) process.exit(0)
const java = process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME,'bin','java') : 'java'
run(java,['-classpath','gradle/wrapper/gradle-wrapper.jar','org.gradle.wrapper.GradleWrapperMain',
  '--no-daemon','--max-workers=1','-Dorg.gradle.jvmargs=-Xmx896m -XX:ActiveProcessorCount=2 -Dfile.encoding=UTF-8',
  ...(process.argv.includes('--offline')?['--offline']:[]), ':app:assembleDebug'],native)
const folder=path.join(native,'app/build/outputs/apk/debug')
const metadata=JSON.parse(fs.readFileSync(path.join(folder,'output-metadata.json'),'utf8'))
const [apk]=metadata.elements
if(metadata.applicationId!=='com.d4820.deltaforce.tacticalmap'||apk.versionName!==version||apk.versionCode<=20||apk.outputFile!=='app-debug.apk')
  throw Error('Android 包标识或版本不匹配')
const output=path.join(root,'release',version,'deltaforce-tactical-map-'+version+'-android-debug.apk')
fs.mkdirSync(path.dirname(output),{recursive:true})
fs.copyFileSync(path.join(folder,apk.outputFile),output)
console.log('Android APK: '+output)
