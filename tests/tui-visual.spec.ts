import { _electron as electron, expect, test } from '@playwright/test'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

function escapeHtml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

function ansiColor(index: number): string {
  const basic = ['#000000', '#cd3131', '#0dbc79', '#e5e510', '#2472c8', '#bc3fbc', '#11a8cd', '#e5e5e5', '#666666', '#f14c4c', '#23d18b', '#f5f543', '#3b8eea', '#d670d6', '#29b8db', '#ffffff']
  if (index < 16) return basic[index] ?? '#d4d4d4'
  if (index >= 232) {
    const shade = 8 + (index - 232) * 10
    return `rgb(${shade},${shade},${shade})`
  }
  const offset = index - 16
  const channel = (value: number) => value === 0 ? 0 : 55 + value * 40
  return `rgb(${channel(Math.floor(offset / 36))},${channel(Math.floor((offset % 36) / 6))},${channel(offset % 6)})`
}

function ansiToHtml(input: string): string {
  let result = ''
  let cursor = 0
  let foreground = '#d4d4d4'
  let background = 'transparent'
  const pattern = /\u001b\[([0-9;]*)m/gu
  for (const match of input.matchAll(pattern)) {
    const index = match.index ?? 0
    result += `<span style="color:${foreground};background:${background}">${escapeHtml(input.slice(cursor, index))}</span>`
    const codes = (match[1] || '0').split(';').map(Number)
    if (codes.includes(0)) {
      foreground = '#d4d4d4'
      background = 'transparent'
    }
    const foregroundIndex = codes.findIndex((code, position) => code === 38 && codes[position + 1] === 5)
    if (foregroundIndex >= 0) foreground = ansiColor(codes[foregroundIndex + 2] ?? 7)
    const backgroundIndex = codes.findIndex((code, position) => code === 48 && codes[position + 1] === 5)
    if (backgroundIndex >= 0) background = ansiColor(codes[backgroundIndex + 2] ?? 0)
    cursor = index + match[0].length
  }
  result += `<span style="color:${foreground};background:${background}">${escapeHtml(input.slice(cursor))}</span>`
  return result
}

test('captures the real event-driven TUI in tmux and records idle resources', async () => {
  const session = `3xhaustpi-proof-${process.pid}`
  const cli = resolve('../3xhaustpi/packages/3xhaustpi/dist/cli.js')
  const project = resolve('../3xhaustpi/packages/3xhaustpi/test/fixtures/coding-task')
  await mkdir('artifacts', { recursive: true })
  await execFileAsync('tmux', ['new-session', '-d', '-s', session, '-x', '120', '-y', '34', `env NODE_NO_WARNINGS=1 ${process.execPath} ${cli} --project ${project}`])
  try {
    let captured = ''
    for (let attempt = 0; attempt < 50; attempt += 1) {
      captured = (await execFileAsync('tmux', ['capture-pane', '-t', session, '-p', '-e'])).stdout
      if (captured.includes('Ready')) break
      await new Promise((resolveWait) => setTimeout(resolveWait, 100))
    }
    expect(captured).toContain('Ready')
    await execFileAsync('tmux', ['send-keys', '-t', session, '-l', '로그인 오류를 조사하고 수정해'])
    await expect.poll(
      async () => (await execFileAsync('tmux', ['capture-pane', '-t', session, '-p', '-e'])).stdout,
      { timeout: 5_000 }
    ).toContain('로그인 오류를 조사하고 수정해')
    captured = (await execFileAsync('tmux', ['capture-pane', '-t', session, '-p', '-e'])).stdout

    const panePid = Number((await execFileAsync('tmux', ['display-message', '-p', '-t', session, '#{pane_pid}'])).stdout.trim())
    const childOutput = await execFileAsync('pgrep', ['-P', String(panePid)]).then((result) => result.stdout.trim()).catch(() => '')
    const childPid = Number(childOutput.split('\n')[0] || panePid)
    await new Promise((resolveWait) => setTimeout(resolveWait, 2_000))
    const samples: Array<{ cpuPercent: number; rssMb: number }> = []
    for (let index = 0; index < 10; index += 1) {
      const output = (await execFileAsync('ps', ['-o', '%cpu=,rss=', '-p', String(childPid)])).stdout.trim().split(/\s+/u)
      samples.push({ cpuPercent: Number(output[0]), rssMb: Number(output[1]) / 1024 })
      await new Promise((resolveWait) => setTimeout(resolveWait, 250))
    }
    const evidence = {
      capturedAt: new Date().toISOString(),
      terminal: { columns: 120, rows: 34, transport: 'tmux' },
      idleCpuMeanPercent: samples.reduce((sum, sample) => sum + sample.cpuPercent, 0) / samples.length,
      idleCpuMaxPercent: Math.max(...samples.map((sample) => sample.cpuPercent)),
      rssMeanMb: samples.reduce((sum, sample) => sum + sample.rssMb, 0) / samples.length,
      rssMaxMb: Math.max(...samples.map((sample) => sample.rssMb)),
      samples
    }
    await writeFile('artifacts/tui-performance.json', `${JSON.stringify(evidence, null, 2)}\n`, 'utf8')

    const profile = await mkdtemp(join(tmpdir(), '3xhaustpi-tui-render-'))
    const application = await electron.launch({
      args: ['out/main/index.js', `--user-data-dir=${profile}`],
      cwd: process.cwd()
    })
    try {
      const page = await application.firstWindow()
      await application.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0]?.setSize(1440, 900)
      })
      await page.setContent(`<style>html,body{margin:0;background:#08090b;color:#d4d4d4}body{padding:22px}pre{font:15px/1.35 "SFMono-Regular",Menlo,Consolas,monospace;margin:0;white-space:pre}</style><pre>${ansiToHtml(captured)}</pre>`)
      await page.screenshot({ path: 'artifacts/g024-tui-wide.png' })
    } finally {
      await application.close()
      await rm(profile, { recursive: true, force: true })
    }
    expect(evidence.idleCpuMeanPercent).toBeLessThan(1)
    expect(evidence.rssMaxMb).toBeLessThan(120)
  } finally {
    await execFileAsync('tmux', ['kill-session', '-t', session]).catch(() => undefined)
  }
})

test('restores a queued follow-up from SQLite after the TUI process is killed', async () => {
  const firstSession = `3xhaustpi-queue-first-${process.pid}`
  const secondSession = `3xhaustpi-queue-second-${process.pid}`
  const harness = resolve('../3xhaustpi/packages/3xhaustpi/test/fixtures/tui-queue-harness.ts')
  const project = resolve('../3xhaustpi/packages/3xhaustpi/test/fixtures/coding-task')
  const profile = await mkdtemp(join(tmpdir(), '3xhaustpi-tui-queue-'))
  const statePath = join(profile, 'state.sqlite')
  const start = (session: string) => execFileAsync('tmux', [
    'new-session',
    '-d',
    '-s',
    session,
    '-x',
    '120',
    '-y',
    '34',
    `env NODE_NO_WARNINGS=1 ${process.execPath} ${harness} ${statePath} ${project}`
  ])
  const capture = (session: string) => execFileAsync('tmux', ['capture-pane', '-t', session, '-p', '-e']).then((result) => result.stdout)
  try {
    await start(firstSession)
    await expect.poll(() => capture(firstSession), { timeout: 5_000 }).toContain('Ready')
    await execFileAsync('tmux', ['send-keys', '-t', firstSession, '-l', '첫 요청'])
    await execFileAsync('tmux', ['send-keys', '-t', firstSession, 'Enter'])
    await expect.poll(() => capture(firstSession), { timeout: 5_000 }).toContain('첫 요청')
    await execFileAsync('tmux', ['send-keys', '-t', firstSession, '-l', '두 번째 후속 요청'])
    await execFileAsync('tmux', ['send-keys', '-t', firstSession, 'Enter'])
    await expect.poll(() => capture(firstSession), { timeout: 5_000 }).toContain('두 번째 후속 요청')
    await execFileAsync('tmux', ['kill-session', '-t', firstSession])

    const database = new DatabaseSync(statePath, { readOnly: true })
    const beforeRestart = database.prepare(
      "SELECT objective, status FROM tui_request_queue WHERE status IN ('queued', 'running') ORDER BY position"
    ).all()
    database.close()
    expect(beforeRestart).toEqual([{ objective: '두 번째 후속 요청', status: 'queued' }])

    await start(secondSession)
    await expect.poll(() => capture(secondSession), { timeout: 7_000 }).toContain('Paused')
    await expect.poll(() => capture(secondSession), { timeout: 7_000 }).toContain('1 queued')
    await execFileAsync('tmux', ['send-keys', '-t', secondSession, '-l', '/resume'])
    await execFileAsync('tmux', ['send-keys', '-t', secondSession, 'Escape'])
    await new Promise((resolveWait) => setTimeout(resolveWait, 100))
    await execFileAsync('tmux', ['send-keys', '-t', secondSession, 'Enter'])
    await expect.poll(() => capture(secondSession), { timeout: 7_000 }).toContain('Recovered 첫 요청')
    await expect.poll(() => capture(secondSession), { timeout: 7_000 }).toContain('Completed 두 번째 후속 요청')
    const restored = await capture(secondSession)

    await mkdir('artifacts', { recursive: true })
    const application = await electron.launch({
      args: ['out/main/index.js', `--user-data-dir=${profile}-render`],
      cwd: process.cwd()
    })
    try {
      const page = await application.firstWindow()
      await application.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0]?.setSize(1440, 900)
      })
      await page.setContent(`<style>html,body{margin:0;background:#08090b;color:#d4d4d4}body{padding:22px}pre{font:15px/1.35 "SFMono-Regular",Menlo,Consolas,monospace;margin:0;white-space:pre}</style><pre>${ansiToHtml(restored)}</pre>`)
      await page.screenshot({ path: 'artifacts/g042-tui-durable-queue.png' })
    } finally {
      await application.close()
      await rm(`${profile}-render`, { recursive: true, force: true })
    }
  } finally {
    await execFileAsync('tmux', ['kill-session', '-t', firstSession]).catch(() => undefined)
    await execFileAsync('tmux', ['kill-session', '-t', secondSession]).catch(() => undefined)
    await rm(profile, { recursive: true, force: true })
  }
})

test('switches projects and inspects chats through Pi slash commands', async () => {
  const session = `3xhaustpi-navigation-${process.pid}`
  const harness = resolve('../3xhaustpi/packages/3xhaustpi/test/fixtures/tui-queue-harness.ts')
  const firstProject = resolve('../3xhaustpi/packages/3xhaustpi/test/fixtures/coding-task')
  const profile = await mkdtemp(join(tmpdir(), '3xhaustpi-tui-navigation-'))
  const secondProject = join(profile, 'second-project')
  const statePath = join(profile, 'state.sqlite')
  await mkdir(secondProject)
  const capture = () => execFileAsync('tmux', ['capture-pane', '-t', session, '-p', '-e']).then((result) => result.stdout)
  const capturePlain = () => execFileAsync('tmux', ['capture-pane', '-t', session, '-p']).then((result) => result.stdout)
  const submit = async (value: string) => {
    await execFileAsync('tmux', ['send-keys', '-t', session, '-l', value])
    if (value.startsWith('/')) {
      await execFileAsync('tmux', ['send-keys', '-t', session, 'Escape'])
      await new Promise((resolveWait) => setTimeout(resolveWait, 100))
    }
    await execFileAsync('tmux', ['send-keys', '-t', session, 'Enter'])
  }
  try {
    await execFileAsync('tmux', [
      'new-session',
      '-d',
      '-s',
      session,
      '-x',
      '120',
      '-y',
      '34',
      `env NODE_NO_WARNINGS=1 ${process.execPath} ${harness} ${statePath} ${firstProject} ${secondProject}`
    ])
    await expect.poll(capturePlain, { timeout: 5_000 }).toContain('Ready')

    await submit('/projects')
    await expect.poll(capturePlain).toContain('second-project')
    await submit('/project 2')
    await expect.poll(capturePlain).toContain('Switched to second-project')
    await submit('/chats')
    await expect.poll(capturePlain).toContain('Seeded secondary project chat')
    await submit('/chat 1')
    await expect.poll(capturePlain).toContain('session_fixture_secondary')
    const navigated = await capture()

    const application = await electron.launch({
      args: ['out/main/index.js', `--user-data-dir=${profile}-render`],
      cwd: process.cwd()
    })
    try {
      const page = await application.firstWindow()
      await application.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0]?.setSize(1440, 900)
      })
      await page.setContent(`<style>html,body{margin:0;background:#08090b;color:#d4d4d4}body{padding:22px}pre{font:15px/1.35 "SFMono-Regular",Menlo,Consolas,monospace;margin:0;white-space:pre}</style><pre>${ansiToHtml(navigated)}</pre>`)
      await page.screenshot({ path: 'artifacts/g043-tui-project-chat-navigation.png' })
    } finally {
      await application.close()
      await rm(`${profile}-render`, { recursive: true, force: true })
    }
  } finally {
    await execFileAsync('tmux', ['kill-session', '-t', session]).catch(() => undefined)
    await rm(profile, { recursive: true, force: true })
  }
})

test('observes and runs a reviewed semantic Computer Use action in the TUI', async () => {
  const session = `3xhaustpi-computer-${process.pid}`
  const harness = resolve('../3xhaustpi/packages/3xhaustpi/test/fixtures/tui-queue-harness.ts')
  const project = resolve('../3xhaustpi/packages/3xhaustpi/test/fixtures/coding-task')
  const profile = await mkdtemp(join(tmpdir(), '3xhaustpi-tui-computer-'))
  const statePath = join(profile, 'state.sqlite')
  const capture = () => execFileAsync('tmux', ['capture-pane', '-t', session, '-p', '-e']).then((result) => result.stdout)
  const capturePlain = () => execFileAsync('tmux', ['capture-pane', '-t', session, '-p']).then((result) => result.stdout)
  const submit = async (value: string) => {
    await execFileAsync('tmux', ['send-keys', '-t', session, '-l', value])
    await execFileAsync('tmux', ['send-keys', '-t', session, 'Escape'])
    await new Promise((resolveWait) => setTimeout(resolveWait, 100))
    await execFileAsync('tmux', ['send-keys', '-t', session, 'Enter'])
  }
  try {
    await execFileAsync('tmux', [
      'new-session',
      '-d',
      '-s',
      session,
      '-x',
      '120',
      '-y',
      '34',
      `env NODE_NO_WARNINGS=1 ${process.execPath} ${harness} ${statePath} ${project}`
    ])
    await expect.poll(capturePlain, { timeout: 5_000 }).toContain('Ready')

    await submit('/computer')
    await expect.poll(capturePlain).toContain('Fixture Desktop')
    await submit('/computer observe 1')
    await expect.poll(capturePlain).toContain('Toggle details')
    await submit('/computer click 2')
    await expect.poll(capturePlain).toContain('Computer action ready')
    await execFileAsync('tmux', ['send-keys', '-t', session, '-l', 'y'])
    await expect.poll(capturePlain).toContain('Computer action completed')
    const completed = await capture()

    const application = await electron.launch({
      args: ['out/main/index.js', `--user-data-dir=${profile}-render`],
      cwd: process.cwd()
    })
    try {
      const page = await application.firstWindow()
      await application.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0]?.setSize(1440, 900)
      })
      await page.setContent(`<style>html,body{margin:0;background:#08090b;color:#d4d4d4}body{padding:22px}pre{font:15px/1.35 "SFMono-Regular",Menlo,Consolas,monospace;margin:0;white-space:pre}</style><pre>${ansiToHtml(completed)}</pre>`)
      await page.screenshot({ path: 'artifacts/g045-tui-computer-use.png' })
    } finally {
      await application.close()
      await rm(`${profile}-render`, { recursive: true, force: true })
    }
  } finally {
    await execFileAsync('tmux', ['kill-session', '-t', session]).catch(() => undefined)
    await rm(profile, { recursive: true, force: true })
  }
})
