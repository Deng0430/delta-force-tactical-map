const assert = require('node:assert/strict')
const test = require('node:test')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')
function fixture() {
  const module = { exports: {} }, bus = new EventTarget()
  const source = fs.readFileSync('src/utils/markerDom.ts', 'utf8')
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText,
    { module, exports: module.exports, WeakMap, AbortController, window: bus, CustomEvent })
  const button = new EventTarget()
  button.dataset = { mapClick: 'route', mapWheel: 'fireline', mapPointer: 'rotate' }
  const properties = new Map()
  const node = { style: { setProperty: (name, value) => properties.set(name, value) } }
  const root = { querySelectorAll: selector => selector === '.symbol' ? [node]
    : selector === '[data-map-click]' || selector === '[data-map-wheel="fireline"]' || selector === '[data-map-pointer]' ? [button] : [] }
  const leaflet = { divIcon: options => ({ options, createIcon: () => root }) }
  return { ...module.exports, button, root, leaflet, properties, bus }
}
test('styles use CSSOM, accept safe data, reject invalid property/value injection', () => {
  const f = fixture()
  const icon = f.styledDivIcon(f.leaflet, { html: '<span class="symbol"></span>' }, { '.symbol': {
    '--team': '#ea5f5f', transform: 'rotate(15deg)', 'font-size': '16px',
    'bad; color': 'red', background: 'url(javascript:alert(1))', width: NaN, color: '<bad>',
  } })
  icon.createIcon()
  assert.deepEqual([...f.properties], [['--team', '#ea5f5f'], ['transform', 'rotate(15deg)'], ['font-size', '16px']])
})
test('cached icons apply to every created root without parsing executable attributes', () => {
  const f = fixture(), icon = f.markerDivIcon(f.leaflet, { html: '<button data-map-click="route">R</button>', unit: { kind:'vehicle',uid:'v1',mobile:false } })
  let clicks = 0
  f.markerActions.__vehRoute = uid => { assert.equal(uid,'v1');clicks++ }
  icon.createIcon();icon.createIcon()
  const event = new Event('click', { cancelable:true })
  f.button.dispatchEvent(event)
  assert.equal(clicks,1,'rebuilding the same DOM root must abort old listeners')
  assert.equal(event.defaultPrevented,true)
  f.markerActions.__vehRoute = () => { clicks += 10 }
  f.button.dispatchEvent(new Event('click'))
  assert.equal(clicks,11,'callback updates do not require rebinding the icon')
})
test('pointer handler receives the actual button; wheel dispatch is once and scoped to the unit', () => {
  const f = fixture(), icon = f.markerDivIcon(f.leaflet, { html:'',unit:{kind:'team',uid:'t1',mobile:true} })
  let pointerTarget, wheel
  f.markerActions.__tmRotateStart = (event, uid) => { pointerTarget=event.currentTarget;assert.equal(uid,'t1') }
  f.bus.addEventListener('unit-fireline-length',event=>{wheel=event.detail})
  icon.createIcon()
  f.button.dispatchEvent(new Event('pointerdown'))
  const event = new Event('wheel',{cancelable:true});event.deltaY=1
  f.button.dispatchEvent(event)
  assert.equal(pointerTarget,f.button)
  assert.equal(JSON.stringify(wheel),JSON.stringify({kind:'team',uid:'t1',delta:-4}))
})
test('production source contains no executable HTML handlers or string style attributes', () => {
  const files = []
  const visit = dir => fs.readdirSync(dir,{withFileTypes:true}).forEach(item=>{
    const file=path.join(dir,item.name)
    if(item.isDirectory()) visit(file)
    else if(/\.tsx?$/.test(file))files.push(file)
  })
  visit('src/components');visit('src/utils')
  for(const file of files) {
    const source = fs.readFileSync(file,'utf8')
    assert.doesNotMatch(source,/\bon(?:click|wheel|pointerdown|mousedown|touchstart)\s*=\s*["']/i,file)
    assert.doesNotMatch(source,/(?<![\w-])style\s*=\s*["']/i,file)
  }
})
