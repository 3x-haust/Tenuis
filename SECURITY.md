# Security Policy

## Reporting a vulnerability

Do not open a public issue for a vulnerability that could expose credentials, local files, shell access, or provider traffic.

Use GitHub's private vulnerability reporting at
https://github.com/3x-haust/3xhaustdesktop/security/advisories/new. Include:

- affected versions or commit;
- operating system;
- a minimal reproduction;
- expected and observed behavior;
- potential impact;
- any suggested mitigation.

Reports will be acknowledged as soon as practical. A fix and disclosure timeline will be coordinated with the reporter.

## Security boundaries

3xhaustDesktop handles sensitive local capabilities:

- provider credentials;
- local project files;
- shell commands;
- Git operations;
- model prompts and responses.

Changes in these areas must preserve renderer sandboxing, context isolation, IPC sender validation, path containment, and encrypted credential storage.

## Supported versions

Security fixes are provided for the latest released version.
