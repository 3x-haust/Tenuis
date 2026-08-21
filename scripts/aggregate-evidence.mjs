import { createHash } from 'node:crypto'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'

const root = process.cwd()
const performancePath = resolve(root, 'artifacts/electron-performance.json')
const performanceFiles = Array.from({ length: 5 }, (_, index) =>
  resolve(root, `artifacts/electron-performance-final-${index + 1}.json`)
)
const pairedDirectory = resolve(root, '../3xhaustpi/artifacts/real-llm')
const guiPath = resolve(root, 'artifacts/electron-real-llm.json')
const tuiPath = resolve(root, 'artifacts/tui-performance.json')
const tuiPerformanceFiles = Array.from({ length: 5 }, (_, index) =>
  resolve(root, `artifacts/tui-performance-final-${index + 1}.json`)
)
const tuiBeforeWorkerPath = resolve(root, 'artifacts/tui-performance-before-worker.json')
const executorPath = resolve(root, 'artifacts/executor-comparison.json')
const nativeDesktopPath = resolve(root, 'artifacts/native-desktop-computer-use.json')
const nativeTuiPath = resolve(root, 'artifacts/native-tui-computer-use.txt')
const nativeLinuxDesktopPath = resolve(root, 'artifacts/native-linux-atspi-computer-use.json')
const nativeLinuxX64DesktopPath = resolve(root, 'artifacts/native-linux-x64-atspi-computer-use.json')
const nativeDarwinX64DesktopPath = resolve(root, 'artifacts/native-darwin-x64-computer-use.json')
const tuiWorkerActualModelPath = resolve(root, 'artifacts/tui-worker-real-llm.txt')
const crossPlatformComputerUsePath = resolve(root, 'artifacts/cross-platform-computer-use.json')
const screenshotPaths = [
  resolve(root, 'artifacts/g035-real-benchmark-gui.png'),
  resolve(root, 'artifacts/g039-codex-summary-sidebar.png'),
  resolve(root, 'artifacts/g040-codex-previous-messages.png'),
  resolve(root, 'artifacts/g024-tui-wide.png'),
  resolve(root, 'artifacts/g042-tui-durable-queue.png'),
  resolve(root, 'artifacts/g043-tui-project-chat-navigation.png'),
  resolve(root, 'artifacts/g044-native-desktop-computer-use.png'),
  resolve(root, 'artifacts/g045-tui-computer-use.png')
]

const parse = async (path) => JSON.parse(await readFile(path, 'utf8'))
const digest = async (path) => createHash('sha256').update(await readFile(path)).digest('hex')
const median = (values) => {
  const sorted = [...values].sort((left, right) => left - right)
  return sorted[Math.floor(sorted.length / 2)]
}
const pairedCandidates = (await readdir(pairedDirectory))
  .filter((name) => /^paired-\d+\.json$/u.test(name))
  .sort((left, right) => Number(right.slice(7, -5)) - Number(left.slice(7, -5)))
const pairedReceipts = await Promise.all(pairedCandidates.map(async (name) => ({
  name,
  report: await parse(resolve(pairedDirectory, name))
})))
const latestAccepted = pairedReceipts.find(({ report }) => report.accepted === true)
if (!latestAccepted) throw new Error('No accepted paired real-model benchmark artifact is available')
const pairedPath = resolve(pairedDirectory, latestAccepted.name)
const performance = await parse(performancePath)
const performanceRuns = await Promise.all(performanceFiles.map(parse))
const paired = await parse(pairedPath)
const gui = await parse(guiPath)
const tui = await parse(tuiPath)
const tuiPerformanceRuns = await Promise.all(tuiPerformanceFiles.map(parse))
const tuiBeforeWorker = await parse(tuiBeforeWorkerPath)
const executor = await parse(executorPath)
const nativeDesktop = await parse(nativeDesktopPath)
const nativeLinuxDesktop = await parse(nativeLinuxDesktopPath)
const nativeLinuxX64Desktop = await parse(nativeLinuxX64DesktopPath)
const nativeDarwinX64Desktop = await parse(nativeDarwinX64DesktopPath)
const crossPlatformComputerUse = await parse(crossPlatformComputerUsePath)

const previousGui = {
  provenance: 'Measured before the fresh renderer replacement in this development session',
  sampleCount: 10,
  readyMs: 1700,
  idleCpuMeanPercent: 0.03218,
  workingSetMeanMb: 434.96,
  workingSetMaxMb: 462.20
}
const freshGui = {
  independentRuns: performanceRuns.length,
  samplesPerRun: performanceRuns[0]?.sampleCount ?? 0,
  readyMedianMs: median(performanceRuns.map((run) => run.readyMs)),
  idleCpuMedianOfMeansPercent: median(performanceRuns.map((run) => run.idleCpuMeanPercent)),
  idleCpuMedianOfMaxPercent: median(performanceRuns.map((run) => run.idleCpuMaxPercent)),
  workingSetMedianOfMeansMb: median(performanceRuns.map((run) => run.workingSetMeanMb)),
  workingSetMedianOfMaxMb: median(performanceRuns.map((run) => run.workingSetMaxMb)),
  rendererWorkingSetMedianOfMeansMb: median(performanceRuns.map((run) => run.rendererWorkingSetMeanMb))
}
const freshTui = {
  independentRuns: tuiPerformanceRuns.length,
  samplesPerRun: tuiPerformanceRuns[0]?.samples.length ?? 0,
  idleCpuMedianOfMeansPercent: median(tuiPerformanceRuns.map((run) => run.idleCpuMeanPercent)),
  idleCpuMedianOfMaxPercent: median(tuiPerformanceRuns.map((run) => run.idleCpuMaxPercent)),
  rssMedianOfMeansMb: median(tuiPerformanceRuns.map((run) => run.rssMeanMb)),
  rssMedianOfMaxMb: median(tuiPerformanceRuns.map((run) => run.rssMaxMb))
}

const output = {
  schemaVersion: 2,
  capturedAt: new Date().toISOString(),
  comparison: {
    previousGui,
    freshGui,
    readyTimeReductionPercent: (1 - freshGui.readyMedianMs / previousGui.readyMs) * 100,
    totalWorkingSetReductionPercent:
      (1 - freshGui.workingSetMedianOfMeansMb / previousGui.workingSetMeanMb) * 100,
    note: 'Previous GUI is one measured run; current GUI is the median of five isolated runs. Electron total working set includes browser, renderer, GPU, and utility processes.'
  },
  actualModelBenchmark: {
    evidencePath: pairedPath,
    sha256: await digest(pairedPath),
    provider: paired.provider,
    model: paired.model,
    accepted: paired.accepted,
    pairedSuccesses: paired.pairedSuccesses,
    requiredPairedSuccesses: paired.requiredPairedSuccesses,
    semanticOnly: paired.semanticOnly,
    directTool: paired.directTool
  },
  actualGuiTask: {
    evidencePath: guiPath,
    sha256: await digest(guiPath),
    runtimeStatus: gui.runtimeStatus,
    status: gui.task?.status,
    metrics: gui.task?.metrics
  },
  executorComparison: {
    evidencePath: executorPath,
    sha256: await digest(executorPath),
    scope: executor.scope,
    providerCache: executor.providerCache,
    receipt: executor.receipt
  },
  nativeDesktopComputerUse: {
    evidencePath: nativeDesktopPath,
    sha256: await digest(nativeDesktopPath),
    platform: nativeDesktop.platform,
    architecture: nativeDesktop.architecture,
    fixture: nativeDesktop.fixture,
    trusted: nativeDesktop.trusted,
    observedElements: nativeDesktop.observedElements,
    observationMs: nativeDesktop.observationMs,
    semanticAction: nativeDesktop.action,
    digestChanged: nativeDesktop.digestChanged,
    unapprovedCoordinates: nativeDesktop.unapprovedCoordinates
  },
  nativeLinuxDesktopComputerUse: {
    evidencePath: nativeLinuxDesktopPath,
    sha256: await digest(nativeLinuxDesktopPath),
    platform: nativeLinuxDesktop.platform,
    architecture: nativeLinuxDesktop.architecture,
    environment: nativeLinuxDesktop.environment,
    archive: nativeLinuxDesktop.archive,
    result: nativeLinuxDesktop.result
  },
  nativeLinuxX64DesktopComputerUse: {
    evidencePath: nativeLinuxX64DesktopPath,
    sha256: await digest(nativeLinuxX64DesktopPath),
    platform: nativeLinuxX64Desktop.platform,
    architecture: nativeLinuxX64Desktop.architecture,
    environment: nativeLinuxX64Desktop.environment,
    archive: nativeLinuxX64Desktop.archive,
    result: nativeLinuxX64Desktop.result
  },
  nativeDarwinX64DesktopComputerUse: {
    evidencePath: nativeDarwinX64DesktopPath,
    sha256: await digest(nativeDarwinX64DesktopPath),
    platform: nativeDarwinX64Desktop.platform,
    architecture: nativeDarwinX64Desktop.architecture,
    hostExecution: nativeDarwinX64Desktop.hostExecution,
    archive: nativeDarwinX64Desktop.archive,
    doctor: nativeDarwinX64Desktop.doctor,
    observation: nativeDarwinX64Desktop.observation
  },
  crossPlatformComputerUse: {
    evidencePath: crossPlatformComputerUsePath,
    sha256: await digest(crossPlatformComputerUsePath),
    platforms: crossPlatformComputerUse.sharedHost.platforms,
    windows: crossPlatformComputerUse.windows,
    linux: crossPlatformComputerUse.linux,
    protocolTests: crossPlatformComputerUse.protocolTests,
    macosRegression: crossPlatformComputerUse.macosRegression
  },
  nativeTuiComputerUse: {
    evidencePath: nativeTuiPath,
    sha256: await digest(nativeTuiPath),
    archive: '3xhaustpi-darwin-arm64.tar.gz',
    command: '/computer',
    observedGuiApplications: 15
  },
  tuiRuntimeWorkerActualModel: {
    evidencePath: tuiWorkerActualModelPath,
    sha256: await digest(tuiWorkerActualModelPath),
    provider: 'openai-codex',
    model: 'gpt-5.6-terra',
    objective: 'calculator.js의 add 함수가 현재 무엇을 반환하는지 조사만 해',
    capability: 'searchSymbol',
    result: 'add 함수는 두 피연산자의 합을 반환합니다.',
    status: 'completed'
  },
  tui: {
    evidencePath: tuiPath,
    sha256: await digest(tuiPath),
    idleCpuMeanPercent: freshTui.idleCpuMedianOfMeansPercent,
    rssMeanMb: freshTui.rssMedianOfMeansMb,
    rssMaxMb: freshTui.rssMedianOfMaxMb,
    previous: {
      evidencePath: tuiBeforeWorkerPath,
      sha256: await digest(tuiBeforeWorkerPath),
      ...tuiBeforeWorker
    },
    current: freshTui,
    rssReductionPercent:
      (1 - freshTui.rssMedianOfMeansMb / tuiBeforeWorker.rssMedianOfMeansMb) * 100,
    runs: await Promise.all(tuiPerformanceFiles.map(async (path, index) => ({
      run: index + 1,
      evidencePath: path,
      sha256: await digest(path),
      ...tuiPerformanceRuns[index]
    })))
  },
  currentGuiPerformance: {
    evidencePath: performancePath,
    sha256: await digest(performancePath),
    ...performance
  },
  freshGuiRuns: await Promise.all(performanceFiles.map(async (path, index) => ({
    run: index + 1,
    evidencePath: path,
    sha256: await digest(path),
    ...performanceRuns[index]
  }))),
  uiEvidence: await Promise.all(screenshotPaths.map(async (path) => ({
    evidencePath: path,
    sha256: await digest(path)
  })))
}

await writeFile(
  resolve(root, 'artifacts/performance-comparison.json'),
  `${JSON.stringify(output, null, 2)}\n`,
  'utf8'
)
