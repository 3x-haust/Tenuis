import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { join, resolve } from 'node:path'

export const EXTENSION_MANIFEST_NAME = '3xhaust-extension.json'
const LEGACY_EXTENSION_MANIFEST_NAME = 'tenuis-extension.json'
const MAX_EXTENSION_MANIFEST_BYTES = 65_536

export interface ThreeXhaustExtensionManifestRead {
  readonly fileName: string
  readonly manifest: Record<string, unknown>
  readonly legacy: boolean
}

async function readRootManifest(root: string, fileName: string): Promise<Record<string, unknown> | undefined> {
  const canonicalRoot = resolve(root)
  const path = join(canonicalRoot, fileName)
  if (resolve(path) !== path) throw new Error('Extension manifest path escapes its root.')
  let info: Awaited<ReturnType<typeof lstat>>
  try {
    info = await lstat(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
  if (info.isSymbolicLink()) throw new Error('Extension manifest must not be a symbolic link.')
  if (!info.isFile()) throw new Error('Extension manifest must be a regular file.')
  if (info.size > MAX_EXTENSION_MANIFEST_BYTES) throw new Error('Extension manifest exceeds its size limit.')
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const value: unknown = JSON.parse((await handle.readFile()).toString('utf8'))
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Extension manifest must be a JSON object.')
    return value as Record<string, unknown>
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error('Extension manifest is not valid JSON.')
    throw error
  } finally {
    await handle.close()
  }
}

export async function readExtensionManifest(root: string): Promise<ThreeXhaustExtensionManifestRead> {
  const canonical = await readRootManifest(root, EXTENSION_MANIFEST_NAME)
  if (canonical) return { fileName: EXTENSION_MANIFEST_NAME, manifest: canonical, legacy: false }
  const legacy = await readRootManifest(root, LEGACY_EXTENSION_MANIFEST_NAME)
  if (legacy) return { fileName: LEGACY_EXTENSION_MANIFEST_NAME, manifest: legacy, legacy: true }
  throw new Error(`Root package.json and ${EXTENSION_MANIFEST_NAME} are required.`)
}
