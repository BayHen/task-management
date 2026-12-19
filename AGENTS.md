# TaskFlow — Agent rules

Tooling enforces types, lint, format, lockfile, migration drift, test registration and secret-file access. This file keeps only safety boundaries tooling cannot check.

## Authority

- The owner holds requirements and release authority. Without explicit owner authorization: no commit, push, merge, image publication or deployment; no edits to documentation or agent instructions; no credential regeneration.
- Code in English; communicate with the owner in Vietnamese.
- Never print, log or commit credentials, tokens, private keys or environment values, and never read them through a shell or another tool when a file rule denies it.
- Codex is the independent reviewer, read-only unless the owner authorizes otherwise. It never edits application source or migrations, fixes its own findings, commits, deploys, touches remote infrastructure or production secrets, or approves its own work. It runs as a single agent.

## Invariants

- Scope every query, export, attachment and realtime event to the workspace, the caller's current membership and private-project visibility, through `PermissionService`. Re-validate after any `await` that can race with revocation or a newer request.
- Keep server-side session checks, refresh rotation with replay detection and Origin checks. An in-memory access token never proves a session.
- Keep optimistic `version` checks, transactions with `lockWorkspace`/`lockProject`, outbox rows in the same transaction, and idempotent, retry-safe workers.
- Migrations stay reviewable. Never reset a live database or run `docker compose down -v`. Tests use synthetic data and databases ending in `_test`; real email or provider calls need owner authorization.
- UI changes keep VI and EN strings together, accessibility, light/dark and honest loading/error/empty states.

## Evidence and review

- Report every check as PASS, FAIL, NOT RUN or UNAVAILABLE, exactly as observed. Never claim unverified completion.
- Task specs, plans and review notes are temporary: they live in `.ai/temp/<task>/` (gitignored) and are removed after owner acceptance, once durable rules are in code, tests or `docs/`. Never treat an old spec as current requirements.
- Reviews check the actual diff and run tests. Findings are P0–P3 with file:line, evidence, impact and fix. The verdict is APPROVED, CHANGES REQUIRED or BLOCKED for the reviewed SHA or working-tree state, and never authorizes deployment.

## Environments

- Branches: `develop` integration, `staging` immutable STG candidates, `production`. Do not repurpose `main` or switch branches outside the task.
- DEV, STG and production deployments need explicit owner authorization for that environment and candidate, through the existing signature, provenance, backup, rollback and smoke gates. On a failed first deploy keep volumes and logs and never auto-reverse migrations.
- Never modify or restart NRO services, or change SSH, firewall or credentials, unless specifically authorized.
