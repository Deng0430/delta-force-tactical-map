import { useEffect } from 'react'
import { useMap } from 'react-leaflet'
import * as L from 'leaflet'
import 'leaflet-rotate'
import { platform } from '../platform'

export default function MapRotationControl({ initiallyCollapsed = false }: { initiallyCollapsed?: boolean }) {
  const map = useMap()
  useEffect(() => {
    const control = new L.Control({ position: 'topleft' })
    control.onAdd = () => {
      const startsCollapsed = platform.kind === 'android' || initiallyCollapsed
      const container = L.DomUtil.create('div', `leaflet-control leaflet-bar map-rotation-control${startsCollapsed ? ' collapsed' : ''}`)
      L.DomEvent.disableClickPropagation(container)
      L.DomEvent.disableScrollPropagation(container)
      const makeButton = (label: string, title: string, onClick: () => void, parent: HTMLElement = container) => {
        const button = L.DomUtil.create('button', '', parent) as HTMLButtonElement
        button.type = 'button'
        button.textContent = label
        button.title = title
        button.setAttribute('aria-label', title)
        L.DomEvent.disableClickPropagation(button)
        L.DomEvent.on(button, 'click', (event) => {
          L.DomEvent.stop(event)
          onClick()
        })
        return button
      }
      // 平滑旋转动画：步进按钮/正北复位走 rAF 缓动插值（最短路径），拖动与输入保持即时
      let rotateAnimId = 0
      let rotateAnimRaf = 0
      let requestedBearing = map.getBearing()
      const nearestBearingDelta = (delta: number) => ((delta % 360) + 540) % 360 - 180
      const cancelBearingAnimation = (syncRequestedBearing = true) => {
        rotateAnimId += 1
        window.cancelAnimationFrame(rotateAnimRaf)
        rotateAnimRaf = 0
        map.getContainer().classList.remove('map-bearing-animating')
        if (syncRequestedBearing) requestedBearing = map.getBearing()
      }
      const animateBearing = (target: number, duration = 320, shortestPath = true) => {
        cancelBearingAnimation(false)
        const animId = rotateAnimId
        const from = map.getBearing()
        const delta = shortestPath
          ? nearestBearingDelta(target - from)
          : target - from
        requestedBearing = from + delta
        if (Math.abs(delta) < 0.01) return
        map.getContainer().classList.add('map-bearing-animating')
        const start = performance.now()
        const tick = (now: number) => {
          if (animId !== rotateAnimId) return
          const progress = Math.min(1, (now - start) / duration)
          const eased = 1 - Math.pow(1 - progress, 3)
          map.setBearing(from + delta * eased)
          if (progress < 1) rotateAnimRaf = window.requestAnimationFrame(tick)
          else {
            rotateAnimRaf = 0
            map.getContainer().classList.remove('map-bearing-animating')
          }
        }
        rotateAnimRaf = window.requestAnimationFrame(tick)
      }
      const stepBearing = (step: number) => {
        const current = map.getBearing()
        const pendingDelta = rotateAnimRaf ? nearestBearingDelta(requestedBearing - current) : 0
        animateBearing(current + pendingDelta + step, 320, false)
      }
      const rotateLeft = makeButton('↶', '地图逆时针旋转 15°', () => stepBearing(-15))
      rotateLeft.className = 'map-rotation-step'
      rotateLeft.innerHTML = '<svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><path d="M5 8a6 6 0 1 1-1 5M5 3v5h5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>'
      const compassColumn = L.DomUtil.create('div', 'map-bearing-column', container)
      const reset = makeButton('N', '恢复正北朝上', () => animateBearing(0), compassColumn)
      reset.className = 'map-bearing-reset'
      const compass = L.DomUtil.create('button', 'map-bearing-compass', compassColumn) as HTMLButtonElement
      compass.type = 'button'
      compass.title = '按住并拖动指南针，无级调整地图角度'
      compass.innerHTML = '<i class="map-bearing-dial"><span class="north">N</span><span class="east">E</span><span class="south">S</span><span class="west">W</span></i><span class="map-bearing-needle"><b></b><em></em></span><span class="map-bearing-pivot"></span>'

      const inputWrap = L.DomUtil.create('label', 'map-bearing-input', compassColumn)
      inputWrap.title = '直接输入地图旋转角度（0–359.9）'
      const input = L.DomUtil.create('input', '', inputWrap) as HTMLInputElement
      input.type = 'number'
      input.min = '0'
      input.max = '359.9'
      input.step = '0.1'
      input.setAttribute('aria-label', '地图旋转角度')
      const degree = L.DomUtil.create('span', '', inputWrap)
      degree.textContent = '°'
      const rotateRight = makeButton('↷', '地图顺时针旋转 15°', () => stepBearing(15))
      rotateRight.className = 'map-rotation-step'
      rotateRight.innerHTML = '<svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><path d="M15 8a6 6 0 1 0 1 5M15 3v5h-5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>'
      const collapse = makeButton('', '收起地图旋转控件', () => {
        const collapsed = container.classList.toggle('collapsed')
        collapse.innerHTML = collapsed
          ? '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="m6 3 5 5-5 5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>'
          : '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="m10 3-5 5 5 5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>'
        collapse.title = collapsed ? '展开地图旋转控件' : '收起地图旋转控件'
        collapse.setAttribute('aria-label', collapse.title)
        collapse.setAttribute('aria-expanded', String(!collapsed))
      })
      collapse.className = 'map-rotation-collapse'
      collapse.innerHTML = startsCollapsed
        ? '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="m6 3 5 5-5 5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>'
        : '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="m10 3-5 5 5 5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>'
      collapse.title = startsCollapsed ? '展开地图旋转控件' : '收起地图旋转控件'
      collapse.setAttribute('aria-label', collapse.title)
      collapse.setAttribute('aria-expanded', String(!startsCollapsed))

      let dragging = false
      const setBearingFromPointer = (event: PointerEvent) => {
        const rect = compass.getBoundingClientRect()
        const x = event.clientX - (rect.left + rect.width / 2)
        const y = event.clientY - (rect.top + rect.height / 2)
        map.setBearing(Math.atan2(x, -y) * 180 / Math.PI)
      }
      const onPointerMove = (event: PointerEvent) => {
        if (!dragging) return
        event.preventDefault()
        setBearingFromPointer(event)
      }
      const finishPointer = () => {
        dragging = false
        document.removeEventListener('pointermove', onPointerMove)
        document.removeEventListener('pointerup', finishPointer)
        document.removeEventListener('pointercancel', finishPointer)
      }
      compass.addEventListener('pointerdown', (event) => {
        event.preventDefault()
        event.stopPropagation()
        cancelBearingAnimation()
        dragging = true
        setBearingFromPointer(event)
        document.addEventListener('pointermove', onPointerMove, { passive: false })
        document.addEventListener('pointerup', finishPointer)
        document.addEventListener('pointercancel', finishPointer)
      })
      input.addEventListener('input', () => {
        cancelBearingAnimation()
        const value = Number(input.value)
        if (Number.isFinite(value)) map.setBearing(value)
        fitInputWidth()
      })
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') input.blur()
      })

      // 度数输入框按内容自动伸缩（等宽字体按 ch 计），最大 6ch 防止过度撑开
      function fitInputWidth() {
        input.style.width = `${Math.min(Math.max(input.value.length + 1, 4), 6)}ch`
      }

      const onRotate = () => {
        const bearing = ((map.getBearing() % 360) + 360) % 360
        if (document.activeElement !== input) input.value = bearing.toFixed(1).replace(/\.0$/, '')
        fitInputWidth()
        const needle = compass.querySelector<HTMLElement>('.map-bearing-needle')
        if (needle) needle.style.transform = `rotate(${bearing}deg)`
        compass.setAttribute('aria-label', `地图当前旋转 ${bearing.toFixed(1)} 度`)
      }
      map.on('rotate', onRotate)
      ;(container as HTMLElement & { _rotationCleanup?: () => void })._rotationCleanup = () => {
        cancelBearingAnimation()
        finishPointer()
        map.off('rotate', onRotate)
      }
      onRotate()
      return container
    }
    control.onRemove = () => {
      const container = control.getContainer() as (HTMLElement & { _rotationCleanup?: () => void }) | undefined
      container?._rotationCleanup?.()
    }
    control.addTo(map)
    return () => {
      control.remove()
    }
  }, [initiallyCollapsed, map])
  return null
}
