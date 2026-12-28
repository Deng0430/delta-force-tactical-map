import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import vm from 'node:vm'

const root = path.resolve(import.meta.dirname, '..')
const read = filename => readFileSync(filename, 'utf8')

function element(tag = 'div') {
  return Object.assign(new EventTarget(), {
    tagName: tag.toUpperCase(), style: {}, className: '', setAttribute() {}, appendChild() {},
  })
}

// Exercise the installed Leaflet rotation and React-Leaflet update handlers without a browser.
function fixture(app) {
  const appDir = path.join(root, 'apps', app)
  const require = createRequire(path.join(appDir, 'package.json'))
  const ctx = {
    Element: EventTarget,
    setTimeout, clearTimeout, devicePixelRatio: 1,
    navigator: { userAgent: 'tactical drag test', platform: 'Win32' },
    document: { documentElement: element('html'), createElement: element },
    createLayerComponent: (create, update) => ({ create, update }),
  }
  ctx.window = ctx
  vm.createContext(ctx)
  vm.runInContext(read(require.resolve('leaflet')), ctx)
  vm.runInContext(read(require.resolve('leaflet-rotate')), ctx)
  const adapter = read(path.join(path.dirname(require.resolve('react-leaflet')), 'Marker.js'))
  vm.runInContext(adapter.replace(/^import .*;\r?$/gm, '').replace('export const Marker', 'globalThis.markerAdapter'),
    Object.assign(ctx, { LeafletMarker: ctx.L.Marker, createElementObject: marker => marker, extendContext: () => ({}) }))
  const L = ctx.L

  function mapAt(angle) {
    const rad = angle * Math.PI / 180
    const pivot = L.point(600, 400)
    return Object.assign(Object.create(L.Map.prototype), {
      options: { crs: L.CRS.Simple }, _targets: {}, _loaded: true, _zoom: 1,
      _rotate: true, _bearing: rad, _pixelOrigin: L.point(0, 0),
      _rotatePanePos: pivot.subtract(pivot.rotate(rad)), _panes: { markerPane: element() },
    })
  }

  function mount(map, props) {
    const marker = ctx.markerAdapter.create(props, {})
    marker._map = map
    marker._initIcon()
    marker.update()
    return marker
  }

  function drag(marker) {
    const map = marker._map
    const destination = L.DomUtil.getPosition(marker.getElement()).add(L.point(12, 0))
    const draggable = marker.dragging._draggable
    draggable.fire('dragstart')
    L.DomUtil.setPosition(marker.getElement(), destination.clone())
    draggable.fire('drag', {})
    return () => {
      let committed
      marker.once('dragend', () => { committed = marker.getLatLng() })
      draggable.fire('dragend', { distance: 12 })
      return map.rotatedPointToMapPanePoint(map.latLngToLayerPoint(committed)).distanceTo(destination)
    }
  }

  const ts = require('typescript')
  const code = ts.transpileModule(read(path.join(root, 'packages/ui/src/useTacticalMarkerPosition.ts')), {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText
  const exports = {}
  let lastDeps, value
  vm.runInNewContext(code, { exports, require: id => {
    assert.equal(id, 'react')
    return { useMemo: (get, deps) => {
      if (!lastDeps || deps.some((dep, index) => !Object.is(dep, lastDeps[index]))) {
        lastDeps = deps
        value = get()
      }
      return value
    } }
  } })
  return { appDir, L, mapAt, mount, drag, update: ctx.markerAdapter.update, position: exports.useTacticalMarkerPosition }
}

for (const app of ['2d', '3d']) {
  test(`${app}: tactical markers remount when the tool changes and commit correctly at 0°, 37°, 90°, and 180°`, () => {
    const { L, mapAt, mount, drag, position } = fixture(app)
    // Exercise each app's Leaflet dependencies against the one shared renderer.
    const appDir = path.join(root, 'apps', '2d')
    const view = read(path.join(appDir, 'src/components/MapView.tsx'))
    for (const [layer, kind] of [['Team', 'team'], ['Operator', 'operator'], ['Vehicle', 'vehicle'], ['Building', 'building']]) {
      assert.match(view, new RegExp('<' + layer + 'Layer\\s+key=\\{\x60' + kind + '-interaction-\\$\\{interactive\\}\\x60\\}'))
      const source = read(path.join(appDir, 'src/components', layer + 'Layer.tsx'))
      assert.match(source, /const position = useTacticalMarkerPosition\(/)
      assert.match(source, /position=\{position\}/)
    }
    for (const angle of [0, 37, 90, 180]) {
      const map = mapAt(angle)
      const disabled = mount(map, { position: position(-180, 260), interactive: false, draggable: false, icon: L.divIcon() })
      assert.ok(!disabled.dragging?.enabled())
      const marker = mount(map, { position: position(-180, 260), interactive: true, draggable: true, icon: L.divIcon() })
      assert.ok(marker.dragging.enabled())
      assert.ok(drag(marker)() < 1, `wrong drop at ${angle}°`)
    }
  })

  test(`${app}: re-rendering during an unrotated drag does not restore the old coordinates`, () => {
    const { L, mapAt, mount, drag, update, position } = fixture(app)
    const props = { position: position(-180, 260), interactive: true, draggable: true, icon: L.divIcon() }
    const oldMarker = mount(mapAt(0), props)
    const oldFinish = drag(oldMarker)
    update(oldMarker, { ...props, position: [...props.position] }, props)
    assert.equal(oldFinish(), 12, 'a fresh coordinate tuple restores the previous position')

    const marker = mount(mapAt(0), props)
    const finish = drag(marker)
    update(marker, { ...props, position: position(-180, 260) }, props)
    assert.ok(finish() < 1)
    const moved = position(-170, 260)
    assert.notEqual(moved, props.position)
    update(marker, { ...props, position: moved }, props)
    assert.equal(marker.getLatLng().lat, -170)
    assert.equal(position(null, 260), null)
  })
}
