# TaskFlow Product Requirements

## Vision and users

An original project and task management SaaS for individuals, team members, project leads, and workspace administrators. Support Vietnamese and English. Prioritize professional daily work, clear progress, collaboration, and a portfolio-quality implementation inspired by established products without copying their identities.

## Product requirements and phase allocation

| Module         | Required behavior                                                                                                                                             | Phase                                      |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| Authentication | Registration, login, logout, protected routes, rotating refresh tokens, sessions; password reset via verified email provider                                  | Foundation; reset in 2                     |
| Workspace      | Multiple workspaces, invitations, roles, server tenant isolation                                                                                              | Foundation read/isolation; management in 2 |
| Projects       | Description, owner, members, deadline, status, priority, progress, milestones, archive                                                                        | 2                                          |
| Tasks          | CRUD, subtasks, multiple assignees, due dates, priorities, custom statuses, labels, checklists, attachments, dependencies, recurring tasks, comments, history | 2–4                                        |
| Views          | Spreadsheet table, list, Kanban, calendar, Gantt, My Tasks; one canonical task dataset                                                                        | 3                                          |
| Dashboard      | Project progress, completion, overdue, deadlines, workload, activity                                                                                          | Foundation shell; analytics in 4           |
| Collaboration  | Socket.IO updates, mentions, comments, notifications, audit logs                                                                                              | 4                                          |
| Notifications  | In-app, email, official Zalo provider; assignments, deadline reminders, overdue, status changes                                                               | 4                                          |
| Reports        | Projects, employee workload, completion, overdue analysis, Excel import/export                                                                                | 5                                          |
| Optional AI    | Natural-language task creation, summaries, breakdown, prioritization, reports                                                                                 | 6, separate module                         |

## Foundation acceptance criteria

- Fresh locked installation, generation, migration, lint, strict typecheck, unit tests, integration tests, and production build have documented commands.
- Registration atomically creates a user, owner membership, workspace, and audit entry. Passwords use Argon2id.
- Login produces a short-lived JWT and opaque HttpOnly refresh cookie. Rotation consumes the old refresh credential; reuse revokes its family. Logout and session revocation invalidate API access.
- Protected endpoints reject missing/invalid tokens. Workspace reads verify current membership; nonmembers cannot observe another workspace.
- Login, registration, and dashboard provide responsive, light/dark, Vietnamese/English experiences with accessible controls and loading, error, and empty states.
- Dashboard counters come from PostgreSQL. Future modules are explicitly described as planned; no fake productivity metrics.
- PostgreSQL and Redis have a local Docker Compose environment. CI validates source and integration behavior.

## Quality and security

Validate every request and every protected operation. Rate-limit requests, isolate workspace data on the server, protect secrets, and maintain audit trails. Future uploads require permission checks, size and content allowlists, private storage, signed short-lived downloads, and malware scanning. Zalo must use officially supported APIs; no personal account automation or success claims without permissions, real credentials, and successful integration tests.

## UI experience

Collapsible navigation, global search and command palette (Foundation searches existing pages), notification center (Foundation empty shell), responsive layouts, consistent typography/spacing, accessible keyboard interactions, skeletons, errors, and empty states. Task drag-and-drop and charts arrive with the corresponding data modules. No excessive gradients or decorative animation.

## Out of Foundation scope

Project/task mutation, invitations, password reset delivery, uploads, email/Zalo delivery, queues, realtime events, reports, billing, production deployment, and AI. This foundation is production-oriented, not certified production-ready. Never advance to Phase 2 until validation results and unresolved limits are reported.
