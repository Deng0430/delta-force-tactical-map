import { useEffect, useState } from 'react'

const SHORTCUTS = [
  ['W / A / S / D', '向上 / 左 / 下 / 右平移地图（按住连续移动）'],
  ['Shift + W / A / S / D', '快速平移地图'],
  ['Shift + 滚轮', '旋转地图（正式地图）'],
  ['Backspace', '删除当前选中内容'],
  ['Ctrl + C', '复制当前选中对象'],
  ['Ctrl + V', '粘贴已复制对象'],
  ['Ctrl + Z', '撤回上一步'],
  ['Ctrl + Y', '恢复上一步'],
  ['Ctrl + 单击', '增选或取消单个对象'],
  ['Shift + 单击', '在对象列表中连续多选'],
] as const
const THREE_SHORTCUTS = [
  ['Shift + 左键拖动', '绕按下时的鼠标落点旋转 3D 地图（战术视角）'],
  ['Ctrl + 左键拖动', '同样绕鼠标落点旋转（战术视角）'],
  ['按住 Ctrl', '降低 3D 摄像头（战术视角）'],
  ['空格', '升高 3D 摄像头（战术视角）'],
  ['右键 / Esc', '释放鼠标，保留步行或飞行视角'],
  ['单按空格', '跳跃（步行）'],
  ['双击空格', '切换步行 / 飞行'],
  ['空格 / E、Ctrl / Q', '上升、下降（飞行）'],
] as const

export default function ShortcutHelp({ compact = false, showThreeShortcuts = false }: { compact?: boolean; showThreeShortcuts?: boolean }) {
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!open) return
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('keydown', closeOnEscape)
    return () => document.removeEventListener('keydown', closeOnEscape)
  }, [open])

  return (
    <div className={`shortcut-help${compact ? ' compact' : ''}`}>
      <button type="button" className="shortcut-help-trigger" onClick={() => setOpen((value) => !value)} aria-expanded={open} aria-haspopup="dialog" title="查看快捷键">
        <i className="fa-regular fa-keyboard" aria-hidden="true" /><span>快捷键</span>
      </button>
      {open ? (
        <div className={`shortcut-help-popover${showThreeShortcuts ? ' with-three-shortcuts' : ''}`} role="dialog" aria-label="快捷键列表">
          <header><strong>快捷键</strong><button type="button" onClick={() => setOpen(false)} aria-label="关闭快捷键列表">×</button></header>
          <dl>
            {SHORTCUTS.map(([keys, label]) => <div key={keys}><dt>{keys}</dt><dd>{label}</dd></div>)}
            {showThreeShortcuts ? THREE_SHORTCUTS.map(([keys, label]) => <div key={keys}><dt>{keys}</dt><dd>{label}</dd></div>) : null}
          </dl>
          <small>输入框聚焦时保留系统文字编辑行为。</small>
        </div>
      ) : null}
    </div>
  )
}
