# Tenuis

Tenuis is a local-first desktop workspace for AI-assisted coding. It connects multiple model providers and accounts, routes work around quota and cost constraints, keeps project context on your machine, and turns every AI change into a reviewable diff.

## Highlights

- Connect OpenAI, Anthropic, Google, OpenRouter, compatible APIs, local endpoints, and official CLI subscriptions.
- Group accounts into pools with priority, remaining-quota, latency, cost, or balanced routing.
- Keep sessions pinned to an account for cache continuity and fall back when a connection is unavailable.
- Browse, search, edit, and validate local projects without exposing Node.js to the renderer.
- Review file changes, attach comments to individual lines, and send selected feedback back for revision.
- Track model, account, project, and task usage in one local workspace.
- Keep the shared agent harness below 5,000 tokens.

## Screens

Tenuis is organized around seven work areas:

- **Tasks** — start work, choose a model or automatic routing, inspect activity, and approve pending changes.
- **Code** — browse files, search text, edit with Monaco, inspect Git changes, and run project commands.
- **Review** — compare revisions and attach actionable line comments.
- **Connections** — manage providers, accounts, models, and routing pools.
- **Usage** — inspect token, cost, and quota signals.
- **History** — revisit completed and failed work.
- **Settings** — set defaults, permissions, budgets, and prompt limits.

## Development

### Requirements

- Node.js 22.12 or newer
- npm 10 or newer
- macOS, Windows, or Linux supported by Electron

### Run locally

```bash
npm install
npm run dev
```

### Validate

```bash
npm run typecheck
npm test
npm run build
```

### Preview the production build

```bash
npm start
```

## Provider connections

API credentials are encrypted through Electron `safeStorage` and stored separately from application state. Tenuis also supports user-configured CLI bridges for official subscription clients.

Only connect accounts you own or are authorized to use. Provider authentication methods and subscription terms can change; check the current terms for each service before enabling a bridge or account pool.

## Security

The renderer runs with Node.js integration disabled, context isolation enabled, and sandboxing enabled. Privileged operations are exposed through a narrow preload API and validated in the main process.

Please report vulnerabilities according to [SECURITY.md](SECURITY.md).

## Contributing

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request.

## License

Tenuis is available under the [MIT License](LICENSE).
