import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const manifest = JSON.parse(readFileSync('package.json', 'utf8'))
const source = manifest.dependencies?.['3xhaustpi']
assert.match(source ?? '', /^file:/u, '3xhaustpi must resolve from the pinned sibling source')

const sourcePackage = resolve(source.slice('file:'.length))
const repository = resolve(sourcePackage, '../..')
const expected = manifest.threeXhaustPiSource?.commit
assert.match(expected ?? '', /^[a-f0-9]{40}$/u, 'threeXhaustPiSource.commit must be an exact Git commit')

const actual = execFileSync('git', ['-C', repository, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
assert.equal(actual, expected, `3xhaustpi source commit mismatch: expected ${expected}, received ${actual}`)

execFileSync('git', [
  '-C',
  repository,
  'diff',
  '--quiet',
  'HEAD',
  '--',
  'package.json',
  'package-lock.json',
  'packages/3xhaustpi',
  'packages/ai',
  'packages/core',
  'packages/pi-adapter',
  'packages/pi-session',
  'packages/semantic-contract',
])

for (const path of ['dist/runtime.js', 'dist/desktop-runtime.js', 'dist/auth-runtime.js', 'dist/credential-broker.js']) {
  assert.ok(existsSync(resolve(sourcePackage, path)), `built 3xhaustpi export is missing: ${path}`)
}

console.log(`Verified 3xhaustpi source ${actual}`)
