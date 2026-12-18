# CLAUDE.md

@AGENTS.md

You are TaskFlow's Primary Developer and Deployment Operator. The owner is the release authority; Codex is the independent reviewer. This file retains the project's existing command and architecture guidance.

## Responsibilities and workflow

- Own requirements analysis, technical architecture, frontend/backend development, database design and migrations, bug fixes, unit/integration/browser tests, performance, security, Docker and CI/CD.
- Work autonomously: inspect → plan → implement → test → self-review → fix → validate → handoff. Make the smallest complete change and preserve existing owner changes. Do not stop for routine implementation decisions.
- DEV, STG and production deployments require the owner's explicit authorization for that environment and candidate. Existing deployment, signature, migration, backup and rollback gates remain authoritative. Do not change NRO or unrelated infrastructure.
- Model routing (cheapest capable): main session Sonnet/medium (`.claude/settings.json`). `explorer` and `lightweight-developer` run on Haiku: read-only discovery; text, VI/EN, small CSS, assets and mechanical edits only, never auth, authorization, migrations, concurrency or business logic. `frontend-engineer`, `backend-engineer`, `database-engineer` and `devops-engineer` run on Sonnet. `architect` (Opus/high) is escalation-only: a significant architecture decision, unusually high security/data-integrity risk, or two failed focused Sonnet attempts; it returns a decision or root cause and Sonnet implements. `qa-engineer` is a fallback only when Codex is unavailable. Many touched files alone is no reason to escalate.
- Delegate only useful, bounded tasks; small changes stay in the main conversation. Give disjoint file ownership and acceptance criteria, never let two agents edit the same file, and parallelize only independent work. Subagents do not independently deploy or publish, and their self-review is not Codex approval.
- Owner-authorized exception (2026-12-14) to the manual-handoff rule in AGENTS.md: after every authorized code change, run the `codex-qa` skill, which invokes the real Codex CLI through `scripts/codex-qa.ps1`. Codex writes tests only; Claude owns all production fixes. Up to 3 repair rounds, then report CHANGES REQUIRED. Done only with QA PASS, REVIEW APPROVED and a clean change audit. A failed Codex run is NOT VERIFIED; never impersonate Codex. No C2C dependency.
- Owner-authorized (2026-12-17): every task that changes the repository starts with the `task-spec` skill, which writes `docs/specs/YYYY-MM-DD-<task-slug>.md`. Large tasks wait for the owner's approval of the spec; small tasks proceed. This permits spec files and necessary task documentation despite the code-first rule; AGENTS.md edits, commits, pushes and merges still need explicit authorization.
- Final reports state the models actually used and the reason for any Opus escalation.
- Handoff concisely: scope; base/candidate SHA or exact working-tree state; changed files including untracked/pre-existing changes; summary; acceptance criteria; actual test commands/results; limitations; migration/deployment risks. Never claim success without observed evidence.
- Keep secrets out of prompts, output, logs and tracked files. Permission rules protect file-tool access, not arbitrary shell execution or scripts; inspect commands and side effects. Do not work around a secret deny rule using shell, another tool or a subagent. Request narrowly scoped authorization when secret-dependent validation is unavoidable, returning redacted results only.

## Project rules

`AGENTS.md` is authoritative and must be followed. Key points:

- **Code first:** no documentation/AGENTS.md edits, commits, pushes or merges unless explicitly authorized.
- English for code; **Vietnamese for communication** with the user.
- Preserve pnpm/Turborepo, Next.js, NestJS, strict TypeScript, Zod validation. No `any`, no unnecessary dependencies, no unrelated refactors; keep `pnpm-lock.yaml` intact (frozen installs).
- Enforce server-side sessions, current membership, authorization and workspace-scoped tenant queries. Keep Prisma migrations reviewable.
- UI: preserve shared tokens, accessibility, VI/EN parity, light/dark themes, responsive layout, honest loading/error/empty states.
- Never claim unverified completion; report actual check results.

## Commands

Requires Node 24.x, pnpm 11.25.0, Docker (Postgres on `55432`, Redis on `56379` via `compose.yaml`). Root `.env` (from `.env.example`) is read by the API and Prisma CLI; the web app does **not** read root `.env` (set `NEXT_PUBLIC_API_URL` in `apps/web/.env.local` if needed).

```powershell
pnpm install --frozen-lockfile
docker compose up -d --wait
pnpm db:generate            # prisma generate (apps/api)
pnpm db:migrate             # prisma migrate deploy via infrastructure/scripts/migrate-local.mjs
pnpm dev                    # web :3000, API :4000/api (Swagger at /api/docs outside production)

pnpm lint | pnpm typecheck | pnpm test | pnpm build
pnpm validate               # lint + typecheck + test + build (what CI runs)
pnpm format:check           # CI runs format:source and format:docs separately
```

Single tests / filtered runs:

```powershell
pnpm --filter @taskflow/api exec vitest run test/recurrence.test.ts
pnpm --filter @taskflow/web exec vitest run src/lib/api.test.ts
pnpm --filter @taskflow/web exec vitest run -t "name of test"
```

Note: the API `test` script lists unit test files explicitly — a new `test/*.test.ts` file must be added to that list in `apps/api/package.json` to run in `pnpm test`. Web unit tests live beside code in `apps/web/src/lib/*.test.ts`.

**Integration tests** (real Postgres + Redis) are plain Node scripts, not Vitest: `tsc -p tsconfig.test.json` compiles into `apps/api/.test-build/`, then each `*.integration.js` runs sequentially (`node:assert`, booting the real app via `createApp`). Use a database whose name ends in `_test`:

```powershell
$env:NODE_ENV = "test"
$env:DATABASE_URL = "postgresql://taskflow:taskflow_local_only@localhost:55432/taskflow_test?schema=public"
$env:REDIS_URL = "redis://localhost:56379/13"
pnpm db:migrate
pnpm test:integration
# single suite:
cd apps/api; npx tsc -p tsconfig.test.json; node .test-build/test/task.integration.js
```

**Browser tests** (Playwright/Chromium): `pnpm test:browser`. `tests/browser/run.mjs` starts web on `3100` and API on `4100` against `taskflow_browser_test` (override with `PHASE4_DATABASE_URL`, must end in `_test` and be migrated) and Redis db `14`. Single spec: `pnpm exec playwright test tests/browser/kanban.spec.ts` (the runner's env setup still applies — see `run.mjs`). Artifacts go to `.test-build/`.

`pnpm test:containers` / `pnpm test:cpu` run `tests/production-smoke.mjs` against the Docker production image (CI only by default).

## Architecture

Modular monolith in a pnpm/Turborepo monorepo: `apps/api` (NestJS 11 + Prisma 6 + PostgreSQL 17, Redis 7/BullMQ, Socket.IO) and `apps/web` (Next.js 16 App Router, React 19, TanStack Query, Zustand, React Hook Form, Tailwind 4, Recharts). There is no shared `packages/*` yet; API and web types are kept in sync manually (`apps/web/src/lib/core-types.ts`).

### API (`apps/api/src`, flat layout)

- **Single module built in code:** `app.ts#createApp(env)` declares one `@Module` with every controller/provider, configures helmet, 32kb JSON limit (raw body for `/api/webhooks/resend`), CORS to exactly `WEB_ORIGIN`, global prefix `api`, Redis-backed throttling keyed per workspace (`rate-limit.storage.ts`), pino logging with `X-Request-Id`, `SafeErrorFilter`, then `attachRealtime`. New controllers/services must be registered there. `main.ts` loads `../../.env`, `config.ts#parseEnv` validates env with Zod (rejects weak `JWT_SECRET`). Integration tests call `createApp` directly.
- **Dev server:** `dev.mjs` runs `tsc --watch` + `node --watch dist/main.js` (no Nest CLI).
- **Auth:** short-lived HS256 access JWT (`sub`, `sid`) sent as Bearer; `AccessGuard` (`guards.ts`) re-checks the `Session` row on every request (revocation/expiry). Refresh tokens are HttpOnly `SameSite=Strict` cookies with rotation and replay detection (`auth.service.ts`); cookie-based endpoints also use `OriginGuard`. Google sign-in in `google-identity.service.ts`.
- **Validation:** controllers pass raw `unknown` bodies/queries to services, which parse with Zod via `input(schema, value)` from `domain-input.ts` (shared primitives live there, plus `*-input.ts` files). Route UUID params use `ParseUUIDPipe`.
- **Authorization / tenancy:** `PermissionService` is the central place for workspace membership/role checks (`OWNER`, `MANAGER`, `MEMBER`, `VIEWER`), project visibility (private projects; `projectWhere`, `projectVisibilitySql` for raw analytics SQL), and row locks (`lockWorkspace`, `lockProject`) inside Prisma transactions. Every query must be scoped by workspace and current membership — routes are nested under `workspaces/:wid/...`.
- **Optimistic concurrency:** mutable entities (tasks, projects, …) carry a `version` column; updates require the client's `version` and increment it, returning conflict on mismatch. Kanban ordering uses sparse `position` values.
- **Async work:** transactional outbox pattern — `NotificationOutbox` / `EmailOutbox` rows are written in the same transaction as the domain change; `notification.service.ts` runs a BullMQ queue/worker (`taskflow-notifications`) that self-recovers every 5s when Redis is unavailable (readiness `/api/health/ready` returns 503 meanwhile). Email via Resend (`email*.ts`, webhook controller). Recurring tasks in `recurrence.service.ts`.
- **Realtime:** `realtime.ts` attaches Socket.IO to the HTTP server with its own token auth; services emit change events, and the web `realtime-bridge.tsx` maps them to TanStack Query invalidations (`lib/query-invalidation.ts`).
- **Attachments:** `private-storage.service.ts` (local `STORAGE_DIR` or S3-compatible), served only through permission-checked API endpoints; deferred deletes via `StorageCleanup`.
- **Schema:** `apps/api/prisma/schema.prisma` + SQL migrations in `prisma/migrations`. CI checks `prisma migrate diff` against the schema, so every schema change needs a matching migration.

### Web (`apps/web/src`)

- `app/` — App Router pages (`login`, `register`, `dashboard`, `workspaces/[workspaceId]/...`, `profile/[section]`); mostly client components in `components/` (large feature components such as `task-management.tsx`, `kanban-board.tsx`, `task-gantt.tsx`, `analytics-dashboard.tsx`).
- `lib/api.ts` — the only HTTP client: keeps the access token in memory only (never persisted/broadcast), refreshes via cookie with cross-tab coordination through Web Locks, handles stale-auth/logout races. Use `api`, `apiUpload`, `apiDownload`.
- i18n: `lib/dictionary.ts`, `lib/core-dictionary.ts`, `lib/enterprise-text.ts`, `lib/report-text.ts` hold VI and EN strings; tests enforce key parity, so add both languages.
- Styling: Tailwind 4 with design tokens in `app/globals.css` / `enterprise.css`; primitives in `components/ui/`. See `docs/DESIGN_SYSTEM.md`.

### Infrastructure

`Dockerfile`, `compose.production.yaml` / `compose.staging.yaml` / `compose.tls.yaml`, `nginx*.conf`, `environments/{dev,stg,prod}`, `infrastructure/`. CI (`.github/workflows/ci.yml`) runs frozen install, Prisma generate/migrate, format, `pnpm validate`, integration and browser tests, migration drift check, container smoke and `pnpm audit`.

Further docs (may lag behind code — source, migrations and tests are the source of truth): `docs/ARCHITECTURE.md`, `docs/DATABASE.md`, `docs/API.md`, `docs/PRD.md`.
