import { useCallback, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useThreeSettingsSlots } from '../hooks/threeSettingsSlot'

const gap = 8
const panelWidth = 276
const minPanelWidth = 128
const comfortableHeight = 248
const controlSelector = '.leaflet-top, .leaflet-bottom, .explorer-minimap, .map-bearing-column, .collapse-float, .point-detail, .zone-legend, .runtime-data-notice, .skill-action-hint, .wg-notes-dock'
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))

function placeSettings(panel: HTMLElement, frame: DOMRect, anchor: DOMRect,
  leftSidebar: DOMRect | undefined, rightSidebar: DOMRect | undefined, controls: DOMRect[]) {
  let left = leftSidebar?.width ? Math.max(frame.left, leftSidebar.right + gap) : frame.left
  let right = rightSidebar?.width ? Math.min(frame.right, rightSidebar.left - gap) : frame.right
  const minWidth = Math.min(minPanelWidth, frame.width)
  if (right - left < minWidth) {
    // Keep a readable narrow panel if opened sidebars consume the entire lane.
    // Use only the space it needs, instead of covering the viewport.
    left = clamp((left + right - minWidth) / 2, frame.left, frame.right - minWidth)
    right = left + minWidth
  }
  const width = Math.min(panelWidth, right - left)
  const blocks = controls.filter(rect => rect.width && rect.height).sort((a, b) => a.top - b.top)
  const aligned = clamp(anchor.left, left, right - width)
  const candidates = [aligned, left, right - width]
  for (const rect of blocks) candidates.push(clamp(rect.left - gap - width, left, right - width), clamp(rect.right + gap, left, right - width))
  let best = { x: aligned, y: frame.top, height: 0, usable: 0 }
  const consider = (x: number, y: number, end: number) => {
    const height = Math.min(frame.bottom, end) - y
    const usable = Math.min(comfortableHeight, height)
    if (usable > best.usable || usable === best.usable &&
      (y < best.y || y === best.y && Math.abs(x - aligned) < Math.abs(best.x - aligned))) best = { x, y, height, usable }
  }
  for (const x of new Set(candidates)) {
    let y = frame.top
    for (const rect of blocks) {
      if (rect.right + gap <= x || rect.left - gap >= x + width || rect.bottom + gap <= y) continue
      consider(x, y, rect.top - gap)
      y = rect.bottom + gap
    }
    consider(x, y, frame.bottom)
  }
  if (best.height < Math.min(64, frame.height)) best = { x: aligned, y: frame.top, height: frame.height, usable: frame.height }
  Object.assign(panel.style, { left: `${best.x - frame.left}px`, top: `${best.y - frame.top}px`,
    width: `${width}px`, maxHeight: `${best.height}px` })
}

export default function ThreeSettingsDock({ children }: { children: ReactNode }) {
  const { trigger, panel } = useThreeSettingsSlots()
  return trigger && panel ? <SettingsPopup triggerSlot={trigger} panelSlot={panel}>{children}</SettingsPopup> : null
}

function SettingsPopup({ triggerSlot, panelSlot, children }: { triggerSlot: HTMLSpanElement; panelSlot: HTMLDivElement; children: ReactNode }) {
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null), popup = useRef<HTMLElement>(null), closeButton = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const close = useCallback(() => { setOpen(false); trigger.current?.focus({ preventScroll: true }) }, [])

  useLayoutEffect(() => {
    const panel = popup.current, button = trigger.current, main = panelSlot.parentElement
    if (!open || !panel || !button || !main) return
    const left = main.querySelector(':scope > .left-panel'), right = main.querySelector(':scope > .point-panel')
    const controls = main.querySelectorAll(controlSelector)
    const layout = () => placeSettings(panel, panelSlot.getBoundingClientRect(), button.getBoundingClientRect(),
      left?.getBoundingClientRect(), right?.getBoundingClientRect(), Array.from(controls, node => node.getBoundingClientRect()))
    layout()
    const observer = new ResizeObserver(layout)
    for (const node of [panelSlot, button, left, right, ...controls]) if (node) observer.observe(node)
    closeButton.current?.focus({ preventScroll: true })
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || document.pointerLockElement) return
      event.stopPropagation()
      close()
    }
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !panel.contains(event.target) && !button.contains(event.target)) setOpen(false)
    }
    document.addEventListener('keydown', escape)
    document.addEventListener('pointerdown', dismiss, true)
    return () => {
      observer.disconnect()
      document.removeEventListener('keydown', escape)
      document.removeEventListener('pointerdown', dismiss, true)
    }
  }, [close, open, panelSlot])

  return <>
    {createPortal(<button ref={trigger} type="button" className={`mode-btn three-settings-trigger${open ? ' active' : ''}`}
      onClick={() => setOpen(value => !value)} aria-label="3D 设置" title="3D 设置" aria-expanded={open} aria-controls={open ? id : undefined}>
      <i className="fa-solid fa-sliders" aria-hidden="true" />
    </button>, triggerSlot)}
    {open ? createPortal(<section ref={popup} id={id} className="three-settings-panel" aria-label="3D 设置">
      <header><strong>3D 设置</strong><button ref={closeButton} type="button" className="three-settings-close" onClick={close} aria-label="收起 3D 设置" title="收起"><i className="fa-solid fa-chevron-up" aria-hidden="true" /></button></header>
      {children}
    </section>, panelSlot) : null}
  </>
}
