# TaskFlow Implementation Roadmap

## Phase 1 — Foundation (APPROVED)

Documentation, engineering rules, locked monorepo, database schema/migrations, Docker development services, auth and session rotation/revocation, membership-scoped dashboard, bilingual themeable UI shell, CI, automated validation. Exit: report actual lint/typecheck/unit/integration/build results and remaining risks. Stop before Phase 2.

## Phase 2 — Core workspace and projects (authorized, in progress)

Workspace management, invitations, permission policy service, project CRUD/membership/ownership/status/priority/deadline/archive/milestones, task CRUD/statuses/multiple assignees, basic My Tasks, password reset via verified email. Exit: cross-tenant negative tests for every operation, RBAC coverage, request validation and UI workflows.

## Phase 3 — Task depth and views

Canonical task API powering spreadsheet table, list, Kanban with dnd-kit, calendar, Gantt and My Tasks. Subtasks, labels, checklists, dependencies with cycle prevention, search/filter/sort. Exit: view consistency, keyboard drag alternatives, timezone and edge-case tests.

## Phase 4 — Collaboration and notifications

Socket.IO authorized rooms, comments, mentions, history/audit, safe private attachments, recurring tasks, Redis/BullMQ outbox workers, in-app/email/official Zalo providers, assignment/status/deadline/overdue events. Exit: concurrency, idempotency, retries, permissions, provider contract tests; real Zalo testing requires credentials and approved permissions. No unauthorized personal automation.

## Phase 5 — Reports and hardening

Recharts dashboards, team workload, completion/overdue trends, Excel import/export with formula-injection defenses and row limits. Production checklist: backup restoration, HTTPS, managed secrets, distributed rate limiting, load/accessibility/browser tests, security review and monitoring.

## Phase 6 — Optional AI

Separate module for natural-language creation, summaries, breakdown, prioritization and progress reports. Explicit user confirmation for mutations, tenant-scoped retrieval, evaluation and privacy controls. Core product must function without AI.

## Evidence

See VALIDATION.md for actual executed checks. Planned deliverables are not completed features. Independent ChatGPT review is documented in FOUNDATION_REVIEW.md.
