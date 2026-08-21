# Contributing to 3xhaustDesktop

Thank you for contributing.

## Before you start

1. Search existing issues and pull requests.
2. Open an issue before making a large product or architecture change.
3. Keep changes focused on one user-facing outcome.
4. Never commit provider credentials, local application state, or project data.

## Local setup

Check out `3xhaustdesktop` and `3xhaustpi` as sibling directories, then use npm:

```bash
npm ci
npm run dev
```

## Development workflow

1. Create a branch from the current `main`.
2. Use a separate Git worktree when working on concurrent changes.
3. Make the smallest implementation that completes the requested behavior.
4. Add focused tests for routing, persistence, or behavior with meaningful regression risk.
5. Run the validation commands before opening a pull request.

```bash
npm run test:packaging
npm run typecheck
npm test
npm run build:smoke
npm run package:smoke
```

Desktop binaries are released only through GitHub Releases. Do not run or add
an npm publish path. Signing and notarization credentials belong in repository
secrets, never source files.

## Pull requests

A pull request should include:

- the user-facing problem and outcome;
- screenshots for visible changes;
- the commands used to validate the change;
- provider or platform limitations that remain;
- security implications for IPC, filesystem, shell, or credential changes.

Avoid unrelated cleanup, generated artifacts, lockfile churn without dependency changes, and large snapshot tests.

## Commit messages

Use short imperative messages with a conventional prefix:

- `feat:` new user-facing behavior
- `fix:` bug fixes
- `docs:` documentation
- `test:` focused test changes
- `refactor:` internal changes with no behavior change
- `chore:` tooling and dependency maintenance

## UI contributions

3xhaustDesktop favors restrained desktop UI, clear hierarchy, keyboard access, and information density appropriate for code work. Keep product copy direct and avoid decorative AI conventions that do not improve comprehension.

## Licensing

By contributing, you agree that your contribution is licensed under the MIT License.
