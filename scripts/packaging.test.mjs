import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

const json = (path) => JSON.parse(readFileSync(path, 'utf8'))
const packageJson = json('package.json')
const packageLock = json('package-lock.json')

const expectedArtifacts = [
  '3xhaustDesktop-${version}-${os}-${arch}.${ext}',
]

function bytes(path, count) {
  return readFileSync(path).subarray(0, count)
}

test('package manifest carries the canonical private desktop identity', () => {
  assert.equal(packageJson.name, '3xhaustdesktop')
  assert.equal(packageJson.private, true)
  assert.equal(packageJson.productName, '3xhaustDesktop')
  assert.equal(packageJson.dependencies['3xhaustpi'], 'file:../3xhaustpi/packages/3xhaustpi')
  assert.equal(packageJson.repository.url, 'git+https://github.com/3x-haust/3xhaustdesktop.git')
  assert.equal(packageJson.homepage, 'https://github.com/3x-haust/3xhaustdesktop#readme')
  assert.equal(packageJson.bugs.url, 'https://github.com/3x-haust/3xhaustdesktop/issues')
  assert.equal(packageJson.build.appId, 'io.github.3x-haust.3xhaustdesktop')
  assert.equal(packageJson.build.productName, '3xhaustDesktop')
  assert.equal(packageJson.build.executableName, '3xhaustdesktop')
  assert.ok(expectedArtifacts.includes(packageJson.build.artifactName))
  assert.deepEqual(packageJson.build.publish, [{ provider: 'github', owner: '3x-haust', repo: '3xhaustdesktop' }])
  assert.equal(packageJson.build.mac.icon, 'resources/3xhaustdesktop.icns')
  assert.equal(packageJson.build.win.icon, 'resources/3xhaustdesktop.ico')
  assert.equal(packageJson.build.linux.icon, 'resources/3xhaustdesktop.png')
  assert.equal(packageLock.name, '3xhaustdesktop')
  assert.equal(packageLock.packages[''].name, '3xhaustdesktop')
  assert.equal(packageLock.packages['node_modules/3xhaustpi'].resolved, 'file:../3xhaustpi/packages/3xhaustpi')
})

test('scripts expose packaging, smoke, checksum, and cross-platform env entry points', () => {
  for (const name of ['build:smoke', 'package', 'package:dir', 'package:smoke', 'checksums', 'test:packaging']) {
    assert.equal(typeof packageJson.scripts[name], 'string', `${name} script is required`)
  }
  assert.match(packageJson.scripts['test:e2e:real'], /^cross-env X3HAUSTDESKTOP_REAL_LLM=1 /)
  assert.match(packageJson.scripts['test:e2e:benchmark-real'], /^cross-env X3HAUSTDESKTOP_REAL_BENCHMARK_UI=1 /)
  assert.equal(packageJson.scripts.prepublishOnly, undefined)
  assert.equal(packageJson.scripts.publish, undefined)
  assert.equal(readFileSync('.npmrc', 'utf8').trim(), 'install-links=true')
  assert.equal(existsSync('bun.lock'), false)
})

test('canonical native icon files have the expected formats', () => {
  assert.deepEqual([...bytes('resources/3xhaustdesktop.png', 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  assert.equal(bytes('resources/3xhaustdesktop.icns', 4).toString('ascii'), 'icns')
  assert.deepEqual([...bytes('resources/3xhaustdesktop.ico', 4)], [0x00, 0x00, 0x01, 0x00])
  assert.deepEqual(
    ['resources/3xhaustdesktop.icns', 'resources/3xhaustdesktop.ico', 'resources/3xhaustdesktop.png'].map(existsSync),
    [true, true, true],
  )
})

test('checksum generator emits sorted sha256 entries', () => {
  const directory = mkdtempSync(join(tmpdir(), '3xhaustdesktop-checksums-'))
  writeFileSync(join(directory, 'z.zip'), 'last')
  writeFileSync(join(directory, 'a.dmg'), 'first')
  execFileSync(process.execPath, ['scripts/checksums.mjs', directory])
  const digest = (value) => createHash('sha256').update(value).digest('hex')
  assert.equal(
    readFileSync(join(directory, 'SHA256SUMS'), 'utf8'),
    `${digest('first')}  a.dmg\n${digest('last')}  z.zip\n`,
  )
})

test('tag release workflow covers each supported OS and architecture and only GitHub Releases', () => {
  const workflow = readFileSync('.github/workflows/release.yml', 'utf8')
  assert.match(workflow, /tags:\s*\n\s*- ['"]v\*['"]/)
  for (const pair of ['macos-15, arm64', 'macos-15, x64', 'windows-2025, x64', 'windows-2025, arm64', 'ubuntu-24.04, x64', 'ubuntu-24.04-arm, arm64']) {
    const [os, arch] = pair.split(', ')
    assert.match(workflow, new RegExp(`os: ${os}\\s+arch: ${arch}`))
  }
  assert.match(workflow, /npm_config_arch: \$\{\{ matrix\.arch \}\}/)
  assert.match(workflow, /working-directory: 3xhaustpi\s+run: npm ci --ignore-scripts/)
  assert.match(workflow, /working-directory: 3xhaustpi\s+run: npm run build/)
  assert.match(workflow, /working-directory: 3xhaustdesktop\s+run: npm ci --ignore-scripts/)
  assert.match(workflow, /run: npm rebuild electron/)
  assert.match(workflow, /run: npm run verify:3xhaustpi-source/)
  assert.match(workflow, /npm run package -- --\$\{\{ matrix\.arch \}\} --publish never/)
  assert.match(workflow, /npm .*run checksums/)
  for (const secret of ['MACOS_CSC_LINK', 'MACOS_CSC_KEY_PASSWORD', 'APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID', 'WINDOWS_CSC_LINK', 'WINDOWS_CSC_KEY_PASSWORD']) {
    assert.match(workflow, new RegExp(`secrets\\.${secret}`))
  }
  assert.match(workflow, /gh release (create|upload)/)
  assert.doesNotMatch(workflow, /npm publish/)
  assert.match(workflow, /permissions:\s*\n\s+contents: read/)
  assert.match(workflow, /release:\s*\n(?:.|\n)*?permissions:\s*\n\s+contents: write/)
  assert.doesNotMatch(workflow, /uses: [^\s]+@v\d/)
  assert.ok(
    workflow.indexOf('secrets.MACOS_CSC_LINK') > workflow.indexOf('- name: Build and package without publishing'),
    'signing secrets must be scoped to the packaging step',
  )
  const smoke = readFileSync('scripts/package-smoke.mjs', 'utf8')
  assert.match(smoke, /electron\.launch/)
  assert.match(smoke, /firstWindow/)
  const workflowCommit = /X3HAUSTPI_REF:\s*([a-f0-9]{40})/u.exec(workflow)?.[1]
  assert.equal(workflowCommit, packageJson.threeXhaustPiSource.commit)
  const integrationLock = readFileSync('src/shared/three-xhaust-pi-lock.ts', 'utf8')
  const integrationCommit = /repository:\s*\{[\s\S]*?commit:\s*'([a-f0-9]{40})'/u.exec(integrationLock)?.[1]
  assert.equal(integrationCommit, workflowCommit)
  assert.match(readFileSync('scripts/verify-3xhaustpi-source.mjs', 'utf8'), /git[\s\S]*rev-parse[\s\S]*diff[\s\S]*dist\/runtime\.js/u)
})
