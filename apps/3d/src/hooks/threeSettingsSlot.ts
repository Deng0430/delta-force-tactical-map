import { useSyncExternalStore } from 'react'

// The lazy 3D view supplies controls to the active map shell. Collapsing the
// toolbar or switching to 2D removes the button slot and closes the panel.
let triggerSlot: HTMLSpanElement | null = null
let panelSlot: HTMLDivElement | null = null
const subscribers = new Set<() => void>()

export function setThreeSettingsSlot(next: HTMLSpanElement | null): void {
  if (next === triggerSlot) return
  triggerSlot = next
  subscribers.forEach(notify => notify())
}

export function setThreeSettingsPanelSlot(next: HTMLDivElement | null): void {
  if (next === panelSlot) return
  panelSlot = next
  subscribers.forEach(notify => notify())
}

function subscribe(notify: () => void) {
  subscribers.add(notify)
  return () => { subscribers.delete(notify) }
}

export function useThreeSettingsSlots() {
  const trigger = useSyncExternalStore(subscribe, () => triggerSlot, () => null)
  const panel = useSyncExternalStore(subscribe, () => panelSlot, () => null)
  return { trigger, panel }
}
