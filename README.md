# 3xhaustDesktop

3xhaustDesktop는 3xhaustPi coding runtime을 그대로 사용하는 local-first Electron
agent workspace입니다. Electron 전용 actuator를 만들지 않고 CLI/TUI와 같은
`3xhaustpi/runtime`의 Intent → Recipe → Capability → Policy → Executor 경계를
utility process와 MessagePort로 호출합니다.

소스 저장소는 [3x-haust/3xhaustdesktop](https://github.com/3x-haust/3xhaustdesktop)입니다.
데스크톱 설치 파일은 npm이 아니라 이 저장소의 GitHub Releases에서만 배포합니다.

## 사용자 경험

- 좌측 sidebar: project별 현재/이전 대화, 검색, 새 작업, 접기/펼치기
- Agent: Codex형 대화 흐름, 실행 중 Intent/Recipe/capability, approval,
  완료 뒤 압축 summary와 필요할 때 펼치는 previous messages
- Code: project file 탐색, 검색, range 선택, 선택한 line을 Agent 후속 요청으로
  전송
- 우측 sidebar: Agents, Changes, Browser, Performance를 한 연결된 panel에서
  전환하고 전체 sidebar를 접기/펼치기
- Browser: embedded web과 macOS 외부 앱의 accessibility role/name 기반
  observation과 semantic action 우선. 좌표 fallback은 main host가 발급한
  현재 observation 전용 approval과 일치할 때만 허용
- Connections: provider/model/account, measured availability, sticky lease,
  cooldown
- Extensions: bounded Skill, opaque read-only MCP, user/project Memory, disabled
  Git candidate

renderer는 `styled-components`, Zustand, Zod를 사용합니다. Node integration은
끄고 context isolation과 sandbox를 유지하며, privileged operation은 좁은
preload API와 main-process Zod validation을 통과해야 합니다.

## 실제 coding runtime

```text
사용자 요청
→ 실제 LLM
→ Intent
→ Recipe
→ Capability
→ Policy
→ Executor
→ Observation
→ PatchProposal
→ diff 승인
→ 코드 수정
→ 진단·검증
```

모델은 실제 tool 이름, 파일 경로, shell command, permission, timeout을
생성하지 않습니다. host가 제공하는 capability는 `searchText`,
`searchSymbol`, `readRanges`, `applyPatch`, `getDiagnostics`이며 raw provider
tool call, stale revision, patch conflict는 fail-closed로 차단합니다.

project, chat, request queue, checkpoint, provider outbox, Observation, approval,
patch journal과 cache는 SQLite에 저장됩니다. 실행 중 follow-up은 FIFO이며
utility process를 `SIGKILL`한 실제 Electron E2E에서 checkpoint resume와 다음
요청 처리까지 검증했습니다.

## Provider와 credential

catalog에는 OpenAI, OpenAI Codex, Anthropic, Google, OpenRouter가 포함됩니다.
실제 OAuth E2E는 OpenAI Codex에서 검증했습니다.

CLI OAuth credential은 macOS Keychain, Windows Credential Manager 또는 Linux
Secret Service에 저장합니다. Electron main process는 짧은 수명의 Node
credential broker로 같은 OS store를 읽고, 검증된 credential을 내부
MessagePort로 utility runtime에만 전달합니다. secret은 renderer, model
prompt, application SQLite에 노출하거나 저장하지 않습니다.

같은 provider의 여러 account는 measured usage, availability, priority,
sticky session lease와 cooldown으로 선택합니다. 429/quota/5xx/auth 오류와
`Retry-After` 분류는 통합 테스트로 검증했으며 실제 외부 quota 고갈
failover는 아직 재현하지 않았습니다.

## 실제 benchmark

2026-07-31 `openai-codex/gpt-5.6-terra`로 동일 fixture, validator, prompt
budget과 교차 순서를 사용해 semantic-only 3xhaustDesktop와 direct-tool 방식을 각각
50개의 paired success까지 측정했습니다.

| Metric | Semantic-only 3xhaustDesktop | Direct-tool |
| --- | ---: | ---: |
| Paired successes | 50/50 | 50/50 |
| Warm cache-hit requests | 98% | 100% |
| Output validity | 100% | 100% |
| Tool/capability success | 100% | 100% |
| Tool latency p50 / p95 | 0.0055 / 0.0177 ms | 0.0048 / 0.0144 ms |
| End-to-end p50 / p95 | 3,184.7 / 5,949.5 ms | 1,591.3 / 2,937.7 ms |
| Maximum input tokens | 4,663 | 4,327 |

semantic-only 방식은 actuator authority를 분리하지만 이 표본의 model-side
latency와 throughput은 direct-tool보다 느렸습니다. 합성 수치를 실제
provider 성능처럼 표시하지 않습니다.

증거:

- `../3xhaustpi/artifacts/real-llm/paired-1785484534806.json`
- `artifacts/performance-comparison.json`
- `artifacts/electron-real-llm.json`
- `artifacts/g035-real-benchmark-gui.png`

최신 GUI 5-run median은 ready 666.7 ms, idle CPU
median-of-means/max 0.0345%/0.0803%, whole working set mean/max
346.6/350.3 MiB, renderer mean 90.2 MiB입니다. measured previous GUI
baseline 대비 ready 60.78%, whole working set 20.31% 감소했습니다. Pi TUI는
coding runtime을 첫 작업 때만 별도 worker로 올리도록 분리했습니다. 5회 독립
측정 중앙값은 idle CPU 0%, RSS mean/max 58.41/58.45 MiB로, 분리 전
94.55/94.55 MiB보다 평균 RSS가 38.23% 낮습니다. 실제
`openai-codex/gpt-5.6-terra` 조사 작업도 이 worker 경계에서 완료했습니다.

UI와 runtime 증거:

- `artifacts/g039-codex-summary-sidebar.png`
- `artifacts/g040-codex-previous-messages.png`
- `artifacts/g041-accessibility-computer-use.png`
- `artifacts/g044-native-desktop-computer-use.png`
- `artifacts/g045-tui-computer-use.png`
- `artifacts/native-desktop-computer-use.json`
- `artifacts/g042-tui-durable-queue.png`
- `artifacts/g043-tui-project-chat-navigation.png`

## Development

### Requirements

- Node.js 22.19 or newer
- npm 10 or newer
- this repository and `3xhaustPi` checked out as sibling directories:
  `3xhaustdesktop` and `3xhaustpi`
- macOS, Windows, or Linux supported by Electron

### Run locally

```bash
npm install
npm run dev
```

For a lockfile-clean install, use `npm ci`. npm is the only package manager for
this repository.

### Validate

```bash
npm run test:packaging
npm run typecheck
npm test
npm run build:smoke
npm run test:e2e
npm run test:e2e:perf
npm run test:tui:visual
```

Real-provider test launchers use cross-platform `cross-env` commands and the
`X3HAUSTDESKTOP_REAL_LLM` and `X3HAUSTDESKTOP_REAL_BENCHMARK_UI` variables.

### Build a local package

```bash
npm run package:smoke
```

This builds an unpacked application in `release/`, checks `app.asar` and the
canonical executable, and never publishes it. `npm run package` creates the
host platform's distributable artifacts. `npm run checksums` writes a sorted
`release/SHA256SUMS` file.

### Preview the production build

```bash
npm start
```

## Distribution and signing

Tags matching `v*` trigger `.github/workflows/release.yml`. The workflow uses a
pinned Node/npm toolchain, `npm ci`, a pinned 3xhaustPi revision, and separate
macOS arm64/x64, Windows arm64/x64, and Linux arm64/x64 jobs. It publishes only
to GitHub Releases and includes SHA-256 checksums.

Unsigned local packages require no credentials. Release signing uses
Electron Builder's standard hooks when repository secrets provide
`MACOS_CSC_LINK`, `MACOS_CSC_KEY_PASSWORD`, `APPLE_ID`,
`APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`, `WINDOWS_CSC_LINK`, and
`WINDOWS_CSC_KEY_PASSWORD`. No secret values are stored in the repository.

## Security

The renderer runs with Node.js integration disabled, context isolation enabled, and sandboxing enabled. Privileged operations are exposed through a narrow preload API and validated in the main process.

Please report vulnerabilities according to [SECURITY.md](SECURITY.md).

## 정확한 미지원·미검증 범위

- npm 배포(의도적으로 지원하지 않으며 GitHub Releases만 사용)
- windows-arm64, windows-x64 native archive의 실제 대상 OS/architecture smoke
- Windows UI Automation host는 구현·protocol 검증됐으나 실제 대상 desktop
  action smoke는 미검증. Linux AT-SPI는 arm64/x64 actual action 통과
- 실제 외부 provider quota를 고갈시킨 multi-account failover
- provider transport가 제공하지 않는 subscription OAuth

## Contributing

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request.

## License

3xhaustDesktop is available under the [MIT License](LICENSE).
