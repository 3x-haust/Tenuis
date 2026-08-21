import assert from 'node:assert/strict'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { _electron as electron } from '@playwright/test'

const release = resolve('release')
assert.ok(existsSync(release), 'release directory does not exist')

function find(root, predicate) {
  for (const name of readdirSync(root)) {
    const path = join(root, name)
    if (predicate(path)) return path
    if (statSync(path).isDirectory()) {
      const nested = find(path, predicate)
      if (nested) return nested
    }
  }
}

const asar = find(release, (path) => basename(path) === 'app.asar')
assert.ok(asar, 'packaged app.asar was not found')

const executableNames = process.platform === 'win32'
  ? ['3xhaustdesktop.exe']
  : ['3xhaustdesktop', '3xhaustDesktop']
const executable = find(release, (path) => executableNames.includes(basename(path)) && !statSync(path).isDirectory())
assert.ok(executable, `packaged executable was not found (${executableNames.join(', ')})`)

const profile = await mkdtemp(join(tmpdir(), '3xhaustdesktop-package-smoke-'))
const application = await electron.launch({
  executablePath: executable,
  args: [`--user-data-dir=${profile}`],
})
try {
  const window = await application.firstWindow({ timeout: 30_000 })
  assert.equal(await window.title(), '3xhaustDesktop')
} finally {
  await application.close()
  await rm(profile, { recursive: true, force: true })
}
console.log(`Package launch smoke passed: ${executable}`)
