import type { KeyboardShortcutAction } from '../../../shared/types'

export const shortcutLabels: Record<KeyboardShortcutAction, string> = {
  newTask: 'New task',
  toggleSidebar: 'Toggle workspace sidebar',
  toggleInspector: 'Toggle inspector',
  toggleAgentCode: 'Switch Agent / Code',
  quickOpen: 'Quick open file',
  workspaceSearch: 'Search workspace',
  toggleTerminal: 'Toggle terminal',
  openSettings: 'Open settings',
}

export function shortcutMatches(event: KeyboardEvent, value: string): boolean {
  const parts = value.split('+').map((part) => part.trim().toLowerCase())
  const key = parts.at(-1)
  if (!key) return false
  const mod = event.metaKey || event.ctrlKey
  if (parts.includes('mod') !== mod) return false
  if (parts.includes('shift') !== event.shiftKey) return false
  if (parts.includes('alt') !== event.altKey) return false
  return event.key.toLowerCase() === key.toLowerCase()
}

export function shortcutFromEvent(event: React.KeyboardEvent): string | undefined {
  const key = event.key
  if (['Meta', 'Control', 'Shift', 'Alt'].includes(key)) return undefined
  const parts: string[] = []
  if (event.metaKey || event.ctrlKey) parts.push('Mod')
  if (event.shiftKey) parts.push('Shift')
  if (event.altKey) parts.push('Alt')
  const normalized = key === ' ' ? 'Space' : key.length === 1 ? key.toUpperCase() : key
  parts.push(normalized)
  return parts.join('+')
}

export function shortcutDisplay(value: string): string {
  return value.replace('Mod', navigator.platform.toLowerCase().includes('mac') ? '⌘' : 'Ctrl').replaceAll('+', ' ')
}
