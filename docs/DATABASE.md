# TaskFlow Database

PostgreSQL is the source of truth. Prisma schema and committed SQL migrations are authoritative for implemented entities. All primary IDs are UUIDs; timestamps are UTC, formatted to the user's locale/timezone in UI.

## Foundation baseline (historical)

| Entity     | Purpose and constraints                                                                                               |
| ---------- | --------------------------------------------------------------------------------------------------------------------- |
| User       | Unique normalized email, name, Argon2id password hash; never serialize passwordHash                                   |
| Workspace  | Tenant root, name, creation timestamp                                                                                 |
| Membership | Composite userId/workspaceId key, OWNER/MANAGER/MEMBER/VIEWER                                                         |
| Session    | Unique refresh hash, family, user, absolute expiry, revocation and refresh-consumption timestamp; indexed user/family |
| Project    | Tenant-scoped minimal record, name, archive timestamp; composite id/workspaceId unique                                |
| Task       | Minimal canonical record, project/workspace composite FK, completion and due timestamps                               |
| AuditLog   | Tenant, actor UUID, action, timestamp; scoped indexed reads                                                           |

The original Foundation Project and Task were minimal storage for dashboard counts; Phase 2 extends these models in forward migrations. The Foundation baseline itself had no public project/task mutations. Task composite foreign key enforces project/tenant consistency. Membership checks are mandatory before scoped API reads. No public unscoped database endpoint exists. Session families are locked during refresh transactions. Registration's user/workspace/membership/audit creation is atomic.

## Planned schema evolution

Phase 2 adds project description/owner/priority/status/deadline/members/milestones and workspace invitations with hashed, expiring, single-use tokens; task statuses, priorities, assignees and labels. Phase 3 adds checklist/subtask/dependency tables with tenant-aware relations and cycle checks. Phase 4 adds comments, mentions, attachments (metadata only, private object storage), notification preferences, outbox/delivery attempts, recurring rules, and audit metadata with a retention policy. Phase 5 adds import jobs and report projections. AI remains separate and optional.

## Migration workflow

Set DATABASE_URL, run pnpm db:generate, then pnpm db:migrate (prisma migrate deploy). For future schema changes create a named reviewed migration against a disposable development database; inspect generated SQL, test upgrade paths, and back up production. Do not use db push as a production deployment shortcut. No destructive reset is required by this project. Integration tests create uniquely named users/workspaces and remove only their own test records; run against a dedicated test database.

## Implemented Phase 2 workspace and project data

Workspace now has a description and OWNER/MANAGER/MEMBER/VIEWER roles (ADMIN was renamed without recreating membership rows). Invitation stores only a unique token hash, expiration, issuer, acceptance/revocation and delivery acknowledgment metadata. At most one Owner is enforced by a PostgreSQL partial unique index; service transactions preserve exactly one Owner on create/transfer.

Project now includes description, ownerId, priority, status, visibility, dates, archive timestamp, updatedAt and optimistic version. The owner references a current Membership through (ownerId, workspaceId). A project owner cannot be removed or demoted to Viewer until ownership transfer. ProjectMember references both Project and Membership using workspace-scoped composite foreign keys. Milestone references its parent Project/workspace and has description, due date, completion time and independent version. AuditLog optionally references a scoped project, permitting visibility-safe activity queries. No separate progress column: progress is derived from canonical Task rows. Existing Foundation tasks are preserved.

Project DELETE is recoverable archive, preserving tasks and milestones. There is no workspace deletion API. Milestone deletion requires version checking and explicit UI confirmation. Project/task FK continues to enforce tenant consistency. API mutations take Workspace then Project locks and re-check current membership/roles before writing. Read/search/count policies share project visibility, and all queries retain workspace scope.
