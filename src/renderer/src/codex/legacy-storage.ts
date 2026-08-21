const CANONICAL_PREFIX = '3xhaustdesktop.'
const SHIPPED_PREFIX = 'tenuis.'

/** Migrates one key in the current profile. A separately retained legacy profile is never opened or changed. */
export function readCanonicalStorage(storage: Storage, canonicalKey: string): string | null {
  if (!canonicalKey.startsWith(CANONICAL_PREFIX)) return storage.getItem(canonicalKey)

  const legacyKey = `${SHIPPED_PREFIX}${canonicalKey.slice(CANONICAL_PREFIX.length)}`
  const canonicalValue = storage.getItem(canonicalKey)
  const legacyValue = storage.getItem(legacyKey)

  if (canonicalValue === null && legacyValue !== null) storage.setItem(canonicalKey, legacyValue)
  if (legacyValue !== null) storage.removeItem(legacyKey)

  return canonicalValue ?? legacyValue
}
