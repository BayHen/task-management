# TaskFlow Phase 2 API

Base `/api`; bearer access token required except auth register/login/refresh/logout and later recovery endpoints. Active sessions and current database memberships are checked on protected requests. JSON objects are strict; unknown fields and invalid UUIDs return 400. Missing/inaccessible tenant resources return 404; authenticated forbidden actions return 403. Infrastructure errors are sanitized. Do not log credentials or token bodies.

## Workspace management

| Method    | Path                                     | Input / result                                                                              |
| --------- | ---------------------------------------- | ------------------------------------------------------------------------------------------- |
| GET       | /workspaces                              | Own current memberships with workspace id/name and role                                     |
| POST      | /workspaces                              | name (1–120), description (max 5000, default empty); authenticated creator becomes Owner    |
| GET/PATCH | /workspaces/:wid                         | Read settings / replace name and description (Owner/Manager)                                |
| GET       | /workspaces/:wid/members                 | Current members, names, email, roles                                                        |
| PATCH     | /workspaces/:wid/members/:uid            | role MANAGER/MEMBER/VIEWER; Manager cannot manage Manager or Owner                          |
| DELETE    | /workspaces/:wid/members/:uid            | Remove member; cannot remove Owner                                                          |
| POST      | /workspaces/:wid/transfer-ownership      | userId of current writable member; Owner only, atomic transfer                              |
| POST      | /workspaces/:wid/leave                   | Non-Owner only                                                                              |
| GET       | /workspaces/:wid/invitations             | Owner/Manager; safe metadata only, latest 100                                               |
| POST      | /workspaces/:wid/invitations             | email, role, delivery MANUAL (default) or EMAIL; raw link returned only for manual creation |
| POST      | /workspaces/:wid/invitations/:iid/revoke | Revoke unaccepted invitation within actor's role policy                                     |
| POST      | /invitations/accept                      | token in body; authenticated email must match, unexpired/unrevoked/unused token required    |
| GET       | /workspaces/:wid/dashboard               | Scoped real database statistics                                                             |

Invitations expire after 72 hours. A revoked/expired invitation can be recreated. Email mode requires local RESEND_API_KEY and EMAIL_FROM configuration. An acknowledgment means the provider accepted the request; inbox delivery is not verified. Manual links use browser fragments to keep token values out of server URL logs. Invitation acceptance is a POST body, not a URL token.

## Projects

All paths below are under `/workspaces/:wid/projects`. Owner/Manager create projects; current project owner (writable member), Owner and Manager manage project metadata, members, milestones and archive. Only workspace Owner/Manager transfer project ownership. Workspace Viewer never gains write access from project membership. WORKSPACE visibility allows current members to read; PRIVATE requires project membership for Member/Viewer. The same predicate scopes dashboard counters and project-linked audit events. Every mutation takes the workspace then project row lock and checks current membership again.

| Method   | Suffix                       | Contract                                                                                                                                                           |
| -------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| GET      | /                            | search, page (default 1), pageSize (default 20, max 100), status, priority, archived=true/false (default false); items/total/page/pageSize                         |
| POST     | /                            | name, description, optional ownerId (default actor), priority LOW/MEDIUM/HIGH/URGENT, visibility WORKSPACE/PRIVATE, nullable ISO startAt/dueAt; new status PLANNED |
| GET      | /:pid                        | Metadata, owner, members, milestones, derived progress/task counts and permission flags                                                                            |
| PATCH    | /:pid                        | Required current version, optional metadata fields; ownerId is rejected (use transfer)                                                                             |
| DELETE   | /:pid                        | Required version; recoverable archive, never hard-delete                                                                                                           |
| POST     | /:pid/archive, /:pid/restore | Required version; preserve project status and tasks                                                                                                                |
| POST     | /:pid/transfer-ownership     | version, userId; target must be current writable workspace member                                                                                                  |
| GET/POST | /:pid/members                | Read members / add {version,userId}; increments project version                                                                                                    |
| DELETE   | /:pid/members/:uid           | {version}; owner cannot be removed; increments project version                                                                                                     |
| POST     | /:pid/milestones             | name, description, nullable ISO dueAt, completed boolean                                                                                                           |
| PATCH    | /:pid/milestones/:mid        | milestone version plus optional fields; omitted fields stay unchanged                                                                                              |
| DELETE   | /:pid/milestones/:mid        | milestone version; explicit UI confirmation                                                                                                                        |

Project status transitions: PLANNED → ACTIVE/CANCELLED; ACTIVE → ON_HOLD/COMPLETED/CANCELLED; ON_HOLD → ACTIVE/CANCELLED; COMPLETED → ACTIVE; CANCELLED → PLANNED. Same-state metadata updates are allowed. Invalid transitions/date ranges return 400; stale versions return 409; archived writes return 409 except restore. Project members and milestones use composite project/workspace foreign keys, and project owner references current workspace membership. Removing/leaving or demoting a project owner to Viewer requires project ownership transfer first, including archived projects.

Project progress is derived from actual canonical tasks, rounded completed/total ×100, zero tasks → 0%. No manually writable progress. List progress uses bounded group aggregates, not one query per row. The Phase 2 UI uses civil date inputs serialized as UTC day start/deadline end and formats those dates in UTC, avoiding a one-day shift for date-only values; API clients can send validated offset ISO timestamps. Start must be no later than deadline. Partial updates do not apply create defaults.
