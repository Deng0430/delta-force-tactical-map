import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'

export type ToolbarInteraction = 'standard' | 'android'

export interface ToolbarSelectOption {
  value: string
  label: string
  disabled?: boolean
}

export interface ToolbarSelectProps<TMenu extends string> {
  menu: TMenu
  label: string
  value: string
  options: ToolbarSelectOption[]
  openMenu: TMenu | null
  onOpenMenu: (menu: TMenu | null) => void
  onSelect?: (value: string) => void
  align?: 'left' | 'right'
  floating?: boolean
  interaction: ToolbarInteraction
}

export default function ToolbarSelect<TMenu extends string>({
  menu, label, value, options, openMenu, onOpenMenu, onSelect, align = 'left', floating = false, interaction,
}: ToolbarSelectProps<TMenu>) {
  const open = openMenu === menu
  const menuId = `toolbar-${menu}-menu`
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const [menuPosition, setMenuPosition] = useState<CSSProperties>({})

  useLayoutEffect(() => {
    if (!open) return
    const updatePosition = () => {
      const rect = buttonRef.current?.getBoundingClientRect()
      if (!rect) return
      const touchMenu = interaction === 'android' || window.matchMedia('(pointer: coarse)').matches
      const limitMapHeight = menu === 'map' && touchMenu
      if (!floating && interaction !== 'android' && !limitMapHeight) return
      const viewport = window.visualViewport
      const viewportLeft = viewport?.offsetLeft ?? 0
      const viewportTop = viewport?.offsetTop ?? 0
      const viewportWidth = viewport?.width ?? window.innerWidth
      const viewportHeight = viewport?.height ?? window.innerHeight
      const triggerWidth = Math.max(1, Math.round(rect.width))
      const contentWidth = Math.max(...options.map((option) => Array.from(option.label).length), 1) * 14 + 28
      const menuWidth = Math.min(Math.max(triggerWidth, contentWidth), Math.max(1, viewportWidth - 12))
      const preferredLeft = align === 'right' ? rect.right - menuWidth : rect.left
      const left = Math.min(Math.max(viewportLeft + 6, preferredLeft), viewportLeft + viewportWidth - menuWidth - 6)
      const below = viewportTop + viewportHeight - rect.bottom - 12
      const above = rect.top - viewportTop - 12
      const openAbove = floating && below < 130 && above > below
      setMenuPosition({
        position: 'fixed',
        ...(openAbove ? { bottom: window.innerHeight - rect.top + 4 } : { top: rect.bottom + 4 }),
        left,
        width: menuWidth,
        minWidth: menuWidth,
        maxWidth: menuWidth,
        ...(floating || limitMapHeight ? {
          // 与实际展开位置一起约束，避免依赖布局类名或 WebView 对 dvh 的支持。
          maxHeight: Math.max(0, Math.min(limitMapHeight ? 210 : 360, openAbove ? above : below)),
          overflowY: 'auto' as const,
          touchAction: 'pan-y',
          overscrollBehaviorY: 'contain' as const,
        } : {}),
      })
    }
    updatePosition()
    window.addEventListener('resize', updatePosition)
    window.addEventListener('scroll', updatePosition, true)
    window.visualViewport?.addEventListener('resize', updatePosition)
    window.visualViewport?.addEventListener('scroll', updatePosition)
    return () => {
      window.removeEventListener('resize', updatePosition)
      window.removeEventListener('scroll', updatePosition, true)
      window.visualViewport?.removeEventListener('resize', updatePosition)
      window.visualViewport?.removeEventListener('scroll', updatePosition)
    }
  }, [align, floating, interaction, menu, open, options])

  const dropdown = open ? <div id={menuId} className={`map-select-menu align-${align}${floating ? ' topbar-select-portal' : ''}`} role="listbox" aria-label={label} style={menuPosition}>
        {options.map((option) => <button key={option.value} role="option" aria-selected={value === option.label} className={`map-select-item ${value === option.label ? 'active' : ''}`} style={menuPosition.maxHeight !== undefined ? { flexShrink: 0 } : undefined} disabled={option.disabled} onClick={() => {
          if (option.disabled) return
          onSelect?.(option.value)
          onOpenMenu(null)
        }}>{option.label}</button>)}
      </div> : null
  return (
    <div className={`map-select topbar-select menu-${menu} ${open ? 'open' : ''}`}>
      <button ref={buttonRef} type="button" className="map-select-btn" title={`${label}：${value}`} onClick={() => onOpenMenu(open ? null : menu)} aria-haspopup="listbox" aria-expanded={open} aria-controls={menuId}>
        <span className="map-select-label">{label}</span>
        <span className="map-select-value">{value}</span>
        <i className="fa-solid fa-chevron-down" aria-hidden="true" />
      </button>
      {dropdown && floating && typeof document !== 'undefined' ? createPortal(dropdown, document.fullscreenElement ?? document.body) : dropdown}
    </div>
  )
}
