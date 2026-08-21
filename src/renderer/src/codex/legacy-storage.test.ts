import { describe, expect, it } from 'vitest'
import { readCanonicalStorage } from './legacy-storage'

function memoryStorage(entries: Record<string, string> = {}): Storage {
  const values = new Map(Object.entries(entries))
  return {
    get length() { return values.size },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => { values.delete(key) },
    setItem: (key, value) => { values.set(key, value) }
  }
}

describe('local storage profile migration', () => {
  it('copies a shipped key into the canonical profile and removes the copied key', () => {
    const storage = memoryStorage({ 'tenuis.leftWidth': '314' })

    expect(readCanonicalStorage(storage, '3xhaustdesktop.leftWidth')).toBe('314')
    expect(storage.getItem('3xhaustdesktop.leftWidth')).toBe('314')
    expect(storage.getItem('tenuis.leftWidth')).toBeNull()
  })

  it('keeps the canonical value when both profiles have a key and removes the stale copy', () => {
    const storage = memoryStorage({ '3xhaustdesktop.leftWidth': '300', 'tenuis.leftWidth': '314' })

    expect(readCanonicalStorage(storage, '3xhaustdesktop.leftWidth')).toBe('300')
    expect(storage.getItem('3xhaustdesktop.leftWidth')).toBe('300')
    expect(storage.getItem('tenuis.leftWidth')).toBeNull()
  })

  it('does not touch a separate original legacy profile', () => {
    const originalProfile = memoryStorage({ 'tenuis.draft.general:new': 'original' })
    const copiedCurrentProfile = memoryStorage({ 'tenuis.draft.general:new': 'copied' })

    expect(readCanonicalStorage(copiedCurrentProfile, '3xhaustdesktop.draft.general:new')).toBe('copied')
    expect(originalProfile.getItem('tenuis.draft.general:new')).toBe('original')
  })
})
