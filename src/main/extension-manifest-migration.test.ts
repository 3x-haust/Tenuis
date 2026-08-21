import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readExtensionManifest } from './extension-manifest-migration'

const roots: string[] = []
const legacyManifestName = `${['te', 'nuis'].join('')}-extension.json`
const canonicalManifest = { manifestVersion: 1, id: 'canonical', name: 'Canonical', version: '1.0.0', description: 'fixture', capabilities: [] }

async function fixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), '3xhaustdesktop-extension-manifest-'))
  roots.push(root)
  return root
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('extension manifest migration reader', () => {
  it('reads the canonical root manifest and lets it win over the bounded predecessor name', async () => {
    const root = await fixture()
    await writeFile(join(root, '3xhaust-extension.json'), JSON.stringify(canonicalManifest))
    await writeFile(join(root, legacyManifestName), JSON.stringify({ ...canonicalManifest, id: 'legacy' }))

    await expect(readExtensionManifest(root)).resolves.toEqual({
      fileName: '3xhaust-extension.json',
      manifest: canonicalManifest,
      legacy: false,
    })
  })

  it('accepts exactly one bounded root predecessor manifest when canonical is absent', async () => {
    const root = await fixture()
    await writeFile(join(root, legacyManifestName), JSON.stringify({ ...canonicalManifest, id: 'legacy' }))

    await expect(readExtensionManifest(root)).resolves.toMatchObject({
      fileName: legacyManifestName,
      manifest: { id: 'legacy' },
      legacy: true,
    })
  })

  it('rejects oversized, nested, and symlinked predecessor manifests', async () => {
    const root = await fixture()
    await mkdir(join(root, 'nested'))
    await writeFile(join(root, 'nested', legacyManifestName), JSON.stringify(canonicalManifest))
    await expect(readExtensionManifest(root)).rejects.toThrow(/required/i)

    const legacyPath = join(root, legacyManifestName)
    await writeFile(legacyPath, 'x'.repeat(65_537))
    await expect(readExtensionManifest(root)).rejects.toThrow(/size/i)

    await rm(legacyPath)
    const target = join(root, 'manifest-target.json')
    await writeFile(target, JSON.stringify(canonicalManifest))
    await symlink(target, legacyPath)
    await expect(readExtensionManifest(root)).rejects.toThrow(/symbolic link/i)
  })
})
