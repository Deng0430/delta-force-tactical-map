// Real toolbar, settings and responsive styles in a hidden Electron window.
// No WebGL context, game assets, app data, or existing browser are used.
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const root = path.resolve(__dirname, '..')
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'trench-chrome-check-')))
app.disableHardwareAcceleration()

const entry = `
import { createRoot } from 'react-dom/client'
import Toolbar from '../../packages/ui/src/Toolbar.tsx'
import MapViewSwitch from './src/components/MapViewSwitch.tsx'
import ThreeSettingsDock from './src/components/ThreeSettingsDock.tsx'
import { useMapPresentation } from './src/hooks/useMapPresentation.ts'
import { setThreeSettingsPanelSlot } from './src/hooks/threeSettingsSlot.ts'

const mobile = new URLSearchParams(location.search).has('mobile')
const noop = () => {}
function Fixture() {
  const { mode } = useMapPresentation('trench')
  return <div className={'app left-panel-open ' + (mobile ? 'mobile-layout' : 'desktop-layout')}
    style={mobile ? {'--safe-area-inset-left':'18px','--safe-area-inset-right':'18px','--safe-area-inset-top':'9px'} : {'--left-panel-width':'300px'}}>
    <Toolbar maps={[{id:'trench',name:'堑壕战'}]} mapId="trench" onMapId={noop} gameModeName="攻防模式" gameModeOptions={[]}
      gameDataPlatform="pc" onGameDataPlatform={noop} onGameMode={noop} onOpenModeEditor={noop} view="attack" onView={noop}
      onFullscreen={noop} onOpenTactical={noop} showThreeShortcuts interaction={mobile ? 'android' : 'standard'} tool="pan" onTool={noop}
      draw={{color:'#ff4d4f',weight:4,fillColor:'#ff4d4f',fillEnabled:false,dash:'solid',curve:'straight',arrowStyle:'solid',arrowSize:'medium',eraserSize:44,eraserMode:'shape'}}
      onDrawChange={noop} dirty={false} canUndo={false} onUndo={noop} canRedo={false} onRedo={noop}
      canDeleteSel={false} onDeleteSelected={noop} onClearDraw={noop} onClearVehicles={noop} onClearAll={noop}>
      <MapViewSwitch mapId="trench" />
    </Toolbar>
    <div className="main">
      <div className="three-settings-host" ref={setThreeSettingsPanelSlot} />
      <aside className="left-panel"><button>兵棋推演</button></aside>
      <aside className="point-panel"><button>点位</button></aside>
      <div className={'map-workspace mode-' + mode}>
        <div className="flat-map-engine"><div className="map-wrap" style={{'--left-panel-w': mobile ? '260px' : '300px'}}>
          <div className="leaflet-container three-projected-map" id="map" style={{position:'absolute',inset:0}}>
            <div className="leaflet-top leaflet-left"><div className="leaflet-control" style={{width:144,height:126}}><button id="compass">罗盘</button></div></div>
          </div>
        </div></div>
        <section className="three-map-view active"><canvas id="canvas" className="three-map-canvas" /></section>
        <ThreeSettingsDock>
          <div className="three-settings-view"><button>战术视角</button><button>步行探索</button></div>
          <div className="three-settings-camera"><button>全图视角</button><button>垂直俯视</button></div>
          <div className="three-settings-options">{['显示','高差','画质','近景'].map(text=><label key={text}>{text}<select><option>实景材质</option></select></label>)}</div>
        </ThreeSettingsDock>
      </div>
    </div>
  </div>
}
createRoot(document.querySelector('#app')).render(<Fixture />)
`

async function check() {
  const $ = selector => document.querySelector(selector)
  const assert = (result, detail) => { if (!result) throw new Error(detail) }
  const next = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  const click = async selector => {
    assert($(selector), 'missing ' + selector)
    $(selector).click()
    await next()
  }
  for (let count = 0; !$('.three-settings-trigger') && count < 20; count++) await next()
  const rect = selector => {
    const element = $(selector)
    assert(element, 'missing rectangle for ' + selector)
    return element.getBoundingClientRect()
  }
  const shape = () => ['.main', '#canvas', '#map'].map(selector => {
    const {x,y,width,height} = rect(selector)
    return [x,y,width,height]
  })
  const disjoint = (a,b) => a.right<=b.left || b.right<=a.left || a.bottom<=b.top || b.bottom<=a.top
  const base = JSON.stringify(shape())
  assert(rect('#canvas').top===0 && rect('#canvas').height===innerHeight, '3D canvas should cover the entire window')
  assert(getComputedStyle($('.toolbar')).position==='absolute', 'expanded 3D toolbar is not floating')
  const stable = name => assert(JSON.stringify(shape())===base, name + ' resized or shifted the map: ' + JSON.stringify(shape()) + ' vs ' + base)
  const closed = () => assert(!$('.three-settings-panel') && !$('.three-settings-host').getClientRects().length, 'closed settings retained a hitbox')
  const verifyChrome = () => {
    const bottom = rect('.toolbar').bottom
    for (const selector of ['.left-panel','.point-panel','.leaflet-top']) assert(rect(selector).top>=bottom, selector + ' overlapped toolbar')
  }
  verifyChrome()
  await click('.shortcut-help-trigger')
  const help=$('.shortcut-help-popover')
  for(const label of ['Shift + 左键拖动','Ctrl + 左键拖动','降低 3D 摄像头','升高 3D 摄像头'])assert(help?.textContent.includes(label),'missing shortcut: '+label)
  assert(rect('.shortcut-help-popover').bottom<=innerHeight,'expanded shortcut list is clipped')
  await click('[aria-label="关闭快捷键列表"]')
  stable('opening keyboard shortcuts')
  await click('.three-settings-trigger')
  stable('opening settings')
  const popup = rect('.three-settings-panel')
  assert(popup.top>=rect('.toolbar').bottom && popup.left>=0 && popup.right<=innerWidth && popup.bottom<=innerHeight, 'settings outside available screen')
  for (const selector of ['.left-panel','.point-panel','.leaflet-top']) assert(disjoint(popup,rect(selector)), 'settings blocked ' + selector)
  assert(getComputedStyle($('.three-settings-host')).pointerEvents==='none', 'settings host intercepted map input')
  await click('.three-settings-close')
  closed();stable('closing settings')
  await click('.three-settings-trigger')
  await click('.toolbar-collapse-btn')
  closed();stable('collapsing toolbar')
  assert(!$('.three-settings-trigger') && rect('.left-panel').top===0 && rect('.leaflet-top').top===0, 'toolbar did not give the overlay space back')
  await click('.toolbar-expand-btn')
  closed();stable('expanding toolbar');verifyChrome()
  await click('.three-settings-trigger')
  document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))
  await next()
  closed();stable('Escape')
  await click('.three-settings-trigger')
  $('#canvas').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}))
  await next()
  closed();stable('click outside')
  await click('[aria-label="切换到 2D 视图"]')
  assert(getComputedStyle($('.toolbar')).position!=='absolute' && rect('#map').top===rect('.toolbar').bottom, 'native 2D toolbar layout changed')
  return JSON.parse(base)[1]
}

let server
const timeout = setTimeout(() => { console.error('3D chrome test timed out'); app.exit(1) }, 30000)
app.whenReady().then(async () => {
  const { rolldown } = await import('rolldown')
  const id = path.join(root, 'chrome-fixture.tsx').replaceAll('\\','/')
  const bundle = await rolldown({ input:id, cwd:root, platform:'browser', transform:{jsx:'react-jsx', define:{'process.env.NODE_ENV':'"production"'}},
    plugins:[{ name:'chrome-fixture', resolveId(source) {
      if (source===id) return id
      if (/^react(?:-dom)?(?:\/|$)/.test(source)) return require.resolve(source,{paths:[root]}).replaceAll('\\','/')
    }, load:source=>source===id?entry:null }] })
  const { output } = await bundle.generate({format:'esm'})
  await bundle.close()
  const css = [path.join(root,'../../packages/ui/styles/tactical.css'),path.join(root,'../../packages/ui/styles/mobile.css'),
    path.join(root,'node_modules/leaflet/dist/leaflet.css'),path.join(root,'src/styles/three.css')].map(file=>fs.readFileSync(file,'utf8')).join('\n')
  const html = '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/styles.css"><div id="app"></div><script type="module" src="/fixture.js"></script>'
  const routes = {'/':['text/html',html],'/styles.css':['text/css',css],'/fixture.js':['text/javascript',output[0].code],'/nav_title.png':['image/png',fs.readFileSync(path.join(root,'public/nav_title.png'))]}
  server = http.createServer((request,response) => {
    const route = routes[request.url.split('?')[0]]
    if (!route) { response.writeHead(404).end(); return }
    response.setHeader('Content-Type',route[0]);response.end(route[1])
  })
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  const win = new BrowserWindow({show:false,useContentSize:true,webPreferences:{offscreen:true,backgroundThrottling:false,sandbox:true}})
  win.webContents.on('console-message', event => {
    if (event.level === 'error') console.error(event.message)
  })
  for (const [width,height,kind] of [[1240,740,'desktop'],[690,420,'mobile']]) {
    win.setContentSize(width,height)
    await win.loadURL('http://127.0.0.1:'+server.address().port+'/?view=3d'+(kind==='mobile'?'&mobile':''))
    const rect = await win.webContents.executeJavaScript('('+check.toString()+')()')
    console.log('PASS '+kind+' map rectangle unchanged through all settings and toolbar toggles: '+JSON.stringify(rect))
  }
  clearTimeout(timeout);win.destroy();server.close();app.exit(0)
}).catch(error=>{console.error(error);clearTimeout(timeout);server?.close();app.exit(1)})
