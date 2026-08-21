import assert from 'node:assert/strict'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'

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
console.log(`Package smoke passed: ${executable}`)
