import type * as Leaflet from 'leaflet'

export type MarkerStyle = Readonly<Record<string, string | number>>
export type MarkerStyles = Readonly<Record<string, MarkerStyle>>
export type MarkerUnitKind = 'operator' | 'team' | 'vehicle' | 'building' | 'support' | 'skill'
export interface MarkerUnit { kind: MarkerUnitKind; uid: string; mobile: boolean }

/** Private module registry, not a window API and never executable HTML. Existing
 * component effects own these callbacks and remove them when a unit unmounts. */
export const markerActions: Record<string, unknown> = Object.create(null)

const roots = new WeakMap<HTMLElement, AbortController>()

function bindMarkerButtons(root: HTMLElement, unit: MarkerUnit): void {
  roots.get(root)?.abort()
  const controller = new AbortController()
  roots.set(root, controller)
  const options = { signal: controller.signal, passive: false }
  const prefixes = { operator: 'op', team: 'tm', vehicle: 'veh', building: 'building', support: 'fieldSupport', skill: '' }
  const clicks = { route: 'Route', side: 'Side', fireline: 'FireLine', delete: 'Delete', source: 'RefreshSource' }
  for (const button of root.querySelectorAll<HTMLElement>('[data-map-click]')) {
    const action = button.dataset.mapClick as keyof typeof clicks
    if (!Object.hasOwn(clicks, action)) continue
    const name = `__${prefixes[unit.kind]}${clicks[action]}`
    button.addEventListener('click', (event) => {
      event.preventDefault(); event.stopPropagation()
      const callback = markerActions[name]
      if (typeof callback === 'function') callback(unit.uid)
    }, options)
  }
  for (const button of root.querySelectorAll<HTMLElement>('[data-map-wheel="fireline"]')) {
    button.addEventListener('wheel', (event) => {
      event.preventDefault(); event.stopPropagation()
      window.dispatchEvent(new CustomEvent('unit-fireline-length', {
        detail: { kind: unit.kind, uid: unit.uid, delta: event.deltaY > 0 ? -4 : 4 },
      }))
    }, options)
  }
  for (const button of root.querySelectorAll<HTMLElement>('[data-map-pointer]')) {
    const action = button.dataset.mapPointer
    if (action !== 'rotate' && action !== 'fireline') continue
    button.addEventListener('pointerdown', (event) => {
      const callback = markerActions[action === 'rotate' ? `__${prefixes[unit.kind]}RotateStart` : '__unitFireLineDragStart']
      if (typeof callback !== 'function') return
      if (action === 'rotate') callback(event, unit.uid)
      else callback(event, unit.kind, unit.uid)
    }, options)
  }
  for (const name of ['mousedown', 'touchstart'] as const) {
    for (const button of root.querySelectorAll(`[data-map-stop-${name}]`)) {
      button.addEventListener(name, (event) => { event.preventDefault(); event.stopPropagation() }, options)
    }
  }
  const skillActions = new Set(['add-control', 'remove-control', 'delete', 'toggle-actions'])
  for (const button of root.querySelectorAll<HTMLElement>('[data-map-skill]')) {
    const action = button.dataset.mapSkill ?? ''
    if (!skillActions.has(action)) continue
    button.addEventListener('click', (event) => {
      event.stopPropagation()
      window.dispatchEvent(new CustomEvent('mobile-skill-action', { detail: { uid: unit.uid, action } }))
    }, options)
  }
}

/** Self-contained so the standalone HTML exporter can embed this exact function.
 * Style values are passed as data to CSSOM, never interpolated into HTML/CSS text.
 * Leaflet calls createIcon again on setIcon; no MutationObserver or global listener
 * is needed, and cached icons can still be shared by many waypoint markers. */
export function styledDivIcon(
  leaflet: Pick<typeof Leaflet, 'divIcon'>,
  options: Leaflet.DivIconOptions,
  styles: MarkerStyles = {},
  onCreate?: (root: HTMLElement) => void,
): Leaflet.DivIcon {
  const icon = leaflet.divIcon(options)
  const create = icon.createIcon
  icon.createIcon = function (oldIcon?: HTMLElement) {
    const root = create.call(this, oldIcon)
    for (const [selector, declarations] of Object.entries(styles)) {
      const elements = selector === ':root' ? [root] : Array.from(root.querySelectorAll<HTMLElement | SVGElement>(selector))
      for (const element of elements) {
        for (const [property, value] of Object.entries(declarations)) {
          if (!/^(?:--)?[a-z][a-z0-9-]*$/i.test(property)) continue
          if (typeof value === 'number' && !Number.isFinite(value)) continue
          const text = String(value)
          if (/[\0<>]/.test(text) || /(?:expression\s*\(|javascript\s*:)/i.test(text)) continue
          element.style.setProperty(property, text)
        }
      }
    }
    onCreate?.(root)
    return root
  }
  return icon
}

export function markerDivIcon(
  leaflet: Pick<typeof Leaflet, 'divIcon'>,
  options: Leaflet.DivIconOptions & { styles?: MarkerStyles; unit?: MarkerUnit },
): Leaflet.DivIcon {
  const { styles, unit, ...plainOptions } = options
  return styledDivIcon(leaflet, plainOptions, styles, unit ? (root) => bindMarkerButtons(root, unit) : undefined)
}
