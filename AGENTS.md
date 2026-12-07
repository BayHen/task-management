# TaskFlow — AGENTS.md

## Rules

- Follow authorized scope and permissions; preserve architecture, functionality and user changes.
- CODE FIRST: no documentation or AGENTS.md edits, commits, pushes or merges unless explicitly authorized.
- English for code; Vietnamese for communication.

## Execution

- Check repository root, Git status and relevant source. Implement the smallest complete solution.
- Work independently: inspect → plan → implement → test → self-review → fix → validate. Do not delegate to external agents or wait for routine approvals.
- Continue until acceptance criteria are verified, user input is genuinely required, or a system limit intervenes. Progress updates are not stopping points. Recover safely and resume from verified state.

## Context

- Search symbols first; read targeted files, callers and diffs. Avoid repeated reads, plans, checks, unnecessary MCP calls and subagents.
- Filter large outputs without hiding failures; reuse valid evidence. Keep reports concise.
- Use Context Mode and Ponytail when operational and relevant; use design-taste-frontend for UI/UX. Follow applicable skill instructions; fall back to normal execution if unavailable.

## Engineering

- Preserve pnpm/Turborepo, Next.js, NestJS, strict TypeScript and Zod DTO validation. Avoid `any`, unnecessary dependencies and unrelated refactoring; verify dependency compatibility and preserve lockfile integrity. Use frozen installs in CI.
- Protect secrets; enforce server-side sessions, current membership, authorization and workspace-scoped tenant queries. Keep migrations reviewable.
- Preserve shared UI tokens, accessibility, VI/EN parity, light/dark themes, responsive layouts and honest loading/error/empty states.

## Verification

- Run focused checks during development; run required lint, typecheck, unit tests, build and relevant integration/browser/database checks at milestone completion. Test auth, replay, authorization and tenant isolation when affected.
- Review actual diffs, fix blocking findings and rerun invalidated checks. Never weaken checks or sacrifice quality or security to save tokens.
- Verify final Git status. Report changes, actual check results (passed/failed/not run/unavailable), remaining risks and blockers. Never claim unverified completion.
