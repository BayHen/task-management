# TaskFlow

Production-oriented project and task management SaaS — Phase 1 Foundation. This repository is not yet a complete or production-certified task manager.

## Requirements

Node.js 24 LTS, pnpm 11.25.0, Docker with Compose and a running Linux engine. PostgreSQL 17 / Redis 7 are provided for local development. Check ports 3000, 4000, 55432, and 56379 before starting.

## Local setup

1. Copy .env.example to .env at repository root. Replace JWT_SECRET with an independently generated random value of at least 32 characters; never commit .env. The Compose database password is a local-only development value.
2. Run pnpm install --frozen-lockfile.
3. Run docker compose up -d --wait.
4. Run pnpm db:generate then pnpm db:migrate.
5. Run pnpm dev. Open http://localhost:3000/register to create an account and workspace. API: http://localhost:4000/api; development OpenAPI: http://localhost:4000/api/docs.

Prisma CLI reads DATABASE_URL from the shell or apps/api/.env; root scripts load the root environment through the Prisma configuration. API startup reads the root .env. NEXT_PUBLIC_API_URL defaults to http://localhost:4000/api; set it in apps/web/.env.local or the shell before build when needed. Web/API should share the same site in production for Strict cookies.

## Validation

- pnpm db:generate — Prisma Client generation.
- pnpm db:migrate — apply reviewed migrations.
- pnpm lint / pnpm typecheck / pnpm test / pnpm build — source validation.
- pnpm validate — all four sequentially.
- pnpm test:integration — real database/API checks. Set DATABASE_URL to a dedicated database whose name ends in \_test, apply pnpm db:migrate there, then run the command. Production mode is refused; the runner creates unique records and cleans only those records.
- docker compose config --quiet — configuration validation.

CI runs frozen install, generation, migrations, validation and integration tests on PostgreSQL. See docs/VALIDATION.md and docs/FOUNDATION_REVIEW.md for the latest verified outcomes and independent review.

## Implemented Foundation

Nest REST authentication, Argon2id passwords, JWT access, rotating HttpOnly refresh sessions with reuse detection, logout and own-session revocation; workspace membership checks and scoped dashboard reads; minimal relational schema and SQL migration; bilingual light/dark responsive auth/dashboard shell; Docker PostgreSQL/Redis; CI and automated commands.

## Deliberate boundaries

Project/task CRUD, advanced views, password reset/email delivery, invitations, uploads, socket updates, BullMQ jobs, Zalo, reports/Excel, and optional AI are later phases. Redis is provisioned, not yet an active queue dependency. No successful external provider integration or production deployment is claimed. No commit or push is performed by setup.

## Documentation

- docs/PRD.md — requirements and acceptance criteria.
- docs/ARCHITECTURE.md — decisions, trust boundaries and permission matrix.
- docs/DATABASE.md — entities, constraints and migration practices.
- docs/ROADMAP.md — phased implementation and gates.
- docs/DESIGN_SYSTEM.md — visual tokens and interaction guidance.
- AGENTS.md — engineering/security/verification standards for contributors and coding agents.

## Operational limits before production

Distributed throttling, trusted proxy setup, TLS/secrets, backup restoration, monitoring, password reset/provider integration, broader browser/accessibility testing, dependency/security maintenance and external architecture/code review. Cross-tab cookie operations require Web Locks in a secure context (HTTPS or localhost); unsupported browsers fail closed. No bearer token is persisted or broadcast. Docker service credentials in Compose are development-only and loopback-bound.
