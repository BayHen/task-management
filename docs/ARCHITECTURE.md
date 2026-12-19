# TaskFlow Architecture

## Decisions

pnpm 11 + Turborepo monorepo. Node 24 LTS. apps/web uses Next.js App Router, React, strict TypeScript, Tailwind 4, shadcn-style composable UI primitives, Lucide, TanStack Query, Zustand, React Hook Form, and Zod. apps/api uses NestJS 11, Prisma 6, PostgreSQL 17, JWT, Argon2id, OpenAPI, structured Pino logging, and throttling. Redis 7 is provisioned for the later BullMQ notification workers. Socket.IO, dnd-kit, Recharts, and BullMQ are intentionally added when their feature phase needs them rather than presenting unused integrations as complete.

## Compatibility selection

Registry engine/peer metadata was checked before selection. Next 16.4.6 supports Node >=20.9 and React 19. Nest 11.2.12 supports Node >=20. Prisma 6.19.3 is retained as a deliberate CommonJS-compatible baseline instead of mixing the Prisma 7 adapter migration into Foundation. pnpm 11.25 requires Node >=22.13; Vitest 5.1.2 accepts Node 24. TypeScript 5.9.3 is shared. Exact resolved transitive versions are recorded in pnpm-lock.yaml, strict peer checks are enabled, and executable validation decides compatibility. Transitive deepmerge-ts >=8 and effect >=3.22.1 overrides address audit advisories; generation/migration/build/integration are revalidated with the patched graph. ESLint 10 replaces the unsupported ESLint 9 baseline. Revisit supported versions and security advisories before production.

## Request flow

Browser -> Nest REST API -> current session validation -> workspace membership check -> workspace-scoped Prisma query -> PostgreSQL. TanStack Query owns server cache; Zustand owns UI preferences only. Access JWT stays in module memory, never localStorage. An HttpOnly, SameSite=Strict refresh cookie restores sessions; production enables Secure. All cookie-authenticated mutations validate an exact configured Origin. Deploy web/API under the same site with HTTPS; cross-site deployment requires a deliberate cookie/CSRF review.

## Session and concurrency model

Access JWT: HS256, fixed issuer/audience, 15 minutes. Refresh: random 48 bytes, SHA-256 hash only at rest, absolute family lifetime 7 days. PostgreSQL row locks serialize family rotation, replay revocation, logout, and explicit session revocation, with bounded transaction waits. Rotation marks the refresh credential consumed with rotatedAt; its existing access JWT keeps its original 15-minute expiry and still requires an unrevoked database session. Old rows remain for reuse detection; a future retention job can purge expired families after the security retention window. Every bearer request also checks active database session state, so logout/revocation is immediate. Browser refresh is single-flight per tab and uses the shared same-origin Web Lock taskflow-auth-cookie across tabs. Login/logout use the same lock; refresh reuse still revokes the entire family. Web Locks require a supported browser and secure context (HTTPS or localhost); unsupported environments fail closed with a retriable availability error rather than rotate unsafely. A non-secret localStorage revision and logout-intent marker coordinate transitions. Storage event handlers read the latest committed revision, so delayed events cannot invalidate newer transitions; BroadcastChannel is not required. No credential is persisted or broadcast. Auth epochs cancel stale responses, and private query caches clear on account/expiry/logout transitions.

## Trust boundaries

No client-provided role grants permissions. Membership is loaded from the database for every workspace request. Project/task relation includes workspaceId so a task cannot reference a project from another tenant. Unknown body fields are rejected for auth; path IDs are UUID-validated. Swagger is disabled in production. JSON bodies are limited to 32 KiB; Helmet supplies API security headers. Pino redacts auth/cookie headers and never logs request bodies. Authentication endpoints are limited to 10 requests/minute and ordinary endpoints to 300 requests/minute per source IP and route. The rate limiter is process-local: production horizontal scaling must use a Redis-backed limiter and deliberate trusted-proxy configuration.

## Permission matrix

| Operation                     | OWNER | MANAGER             | MEMBER             | VIEWER             | Foundation |
| ----------------------------- | ----- | ------------------- | ------------------ | ------------------ | ---------- |
| Read own profile/sessions     | Self  | Self                | Self               | Self               | Yes        |
| Revoke own session            | Self  | Self                | Self               | Self               | Yes        |
| Read workspace dashboard      | Yes   | Yes                 | Yes                | Yes                | Yes        |
| Edit workspace/invite members | Yes   | Yes, except owner   | No                 | No                 | Planned    |
| Transfer/delete workspace     | Yes   | No                  | No                 | No                 | Planned    |
| Manage projects/tasks         | Yes   | Yes                 | Project permission | No                 | Planned    |
| Read permitted projects/tasks | Yes   | Yes                 | Project permission | Project permission | Planned    |
| Manage providers/secrets      | Yes   | Explicit permission | No                 | No                 | Planned    |

Nonmembers are denied. Future project membership adds restrictions; workspace membership alone must not bypass private project policy. Only implemented operations are exposed.

## Notifications and realtime (planned)

Domain transaction -> outbox -> BullMQ worker -> NotificationProvider interface (in-app/email/official Zalo). Use idempotency keys, bounded retries, exponential backoff, dead-letter handling, timezone-aware scheduling, user preferences, and credential-safe logging. Authenticate Socket.IO connections and authorize workspace rooms; invalidate clients from canonical persisted events. No providers or socket endpoints are claimed working in Foundation.

## Operations

Docker Compose runs development PostgreSQL/Redis bound to loopback with persistent volumes and healthchecks; local pnpm runs web/API. CI runs generation, migrations, lint/typecheck/unit/build and database-backed integration checks. Production requires TLS, secrets management, backups/restore drills, migrations release procedure, distributed rate limiting, monitoring, dependency/security review, and provider integration verification.

## Sources

- https://nextjs.org/docs/app/getting-started/installation
- https://docs.nestjs.com/faq/versions
- https://www.prisma.io/docs/orm/reference/system-requirements
- npm registry engine and peer metadata; lockfile and local validation evidence.

## External planning/review status

The configured C2C workspace connector remains read-only. ChatGPT completed an independent source review for the final Foundation audit; Codex executes fixes and records actual command output for independent re-review. The final Foundation review is in Git history (`docs/FOUNDATION_REVIEW.md` before its removal).

## Phase 2 workspace/project implementation

WorkspaceService and PermissionService implement current database role checks and transactional membership/ownership operations. ProjectService/ProjectController extend the same Nest application without changing authentication architecture or introducing a generic repository layer. Strict request schemas are in domain-input.ts; partial updates have no create defaults. Mutation lock order is Workspace → Project; optimistic versions return 409 for stale edits. Workspace management and project mutations create scoped audit entries atomically. Row lock waits/runtimes are bounded.

Current project policy: workspace Owner/Manager create projects and transfer project ownership; Owner/Manager or current project owner with write membership manage metadata/members/milestones/archive. Member/Viewer can read WORKSPACE projects; PRIVATE projects require explicit project membership, except Owner/Manager administration. Viewer never writes. Workspace owner and project owner are distinct responsibilities. Project owner removal/leave/Viewer demotion requires transfer first. The shared visibility predicate applies to list/detail/search, dashboard task/project counts and project-linked audit events. Task mutations and recovery are not implemented in milestone 2.2.

The browser API client now accepts explicit PATCH/DELETE methods and preserves them through a single authentication-boundary retry. It rereads non-secret auth revision/logout intent before protected operations, serializes mutation dispatch with the existing auth Web Lock, and checks auth epochs before retrying. It never retries an ambiguous network mutation or replays an old operation under a newly logged-in identity. Invitation landing retains its token only in parent component memory while inline login/register completes; no persistent token storage or token redirect query string.
