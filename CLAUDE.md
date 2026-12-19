# CLAUDE.md

@AGENTS.md

## Claude

- Checks: `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build` (`pnpm validate` runs all four). Local Postgres/Redis: `docker compose up -d --wait`. Integration (`pnpm test:integration`) and browser (`pnpm test:browser`) tests need a migrated `_test` database.
- Owner-authorized risk tiers. Classify before editing; if unsure, take the higher tier.
  - Low (text, styles, docs, tests or tooling with no runtime effect): implement, run the relevant checks.
  - Medium (other behavior changes): concise acceptance criteria, then the `codex-qa` skill.
  - High (auth/session, authorization, tenant isolation, migrations/schema, concurrency, data integrity, security, deployment, CI/CD, Docker; edits to `permission.service.ts` or `realtime.ts`): `task-spec` skill, then `codex-qa`, regression tests and the final gate.
  - Never impersonate Codex. QA PASS only when `scripts/codex-qa.ps1` exited 0; any other result is NOT VERIFIED or failed.
- Model routing: main session Sonnet. Haiku agents (`explorer`, `lightweight-developer`) only for read-only discovery and mechanical edits, never auth, migrations, concurrency or business logic. Opus `architect` only for escalation; Sonnet implements. Report the models used.
- Handoff: scope, base/candidate SHA or working-tree state, changed files (owner changes listed separately), commands with real results, limitations and deployment risks.
