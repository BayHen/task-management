---
name: codex-qa
description: Run the real Codex CLI as independent tester and reviewer for Medium- and High-risk changes (risk tiers in CLAUDE.md), before reporting completion. Covers the brief, run, change audit and up to 3 repair rounds.
---

# Codex QA gate

Use after Claude finishes implementing an authorized code change. Owner-authorized automated invocation (2026-12-14). Never impersonate Codex or write its verdict yourself.

## 1. Brief

Write a short English brief to a file **outside the repo** (the session scratchpad), containing only:

- Original requirement and concise acceptance criteria.
- Gate: `targeted` (repair rounds) or `final`.
- Changed files for this task and the diff scope (base SHA plus paths; tell Codex to run `git diff -- <paths>` itself). Name pre-existing owner changes that are out of scope.
- Relevant constraints (tenancy, permissions, version checks, outbox, migrations, VI/EN parity) and which test suites apply.
- Previous Codex findings and what Claude changed for each (repair rounds only).

No secrets, no conversation history, no unrelated files.

## 2. Run

Run in the background (it can take many minutes) and wait for the notification:

```
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/codex-qa.ps1 -Mode qa -Brief <brief-path> [-AllowNetwork]
```

- `-Mode qa`: Codex may write tests only, runs validation and reviews. Default.
- `-Mode review`: read-only review, no file writes.
- `-AllowNetwork`: only when integration/browser tests need the local Postgres/Redis (start them with `docker compose up -d --wait` first).

## 3. Interpret

- Exit 0: QA PASS and REVIEW APPROVED; read the findings.
- Exit 1: Codex returned FAIL or CHANGES REQUIRED; go to the repair loop.
- Exit 2: Codex changed non-test files. Inspect `git diff` on the listed paths, restore only what Codex changed (preserve pre-existing owner changes), and record it in the report.
- Exit 4: bad arguments (missing brief).
- Exit 3: Codex failed, timed out, or did not give exactly one valid verdict per field (including NOT VERIFIED). That is NOT VERIFIED, never approval. Retry once if the cause is transient; otherwise report it.
- A new `apps/api/test/*.integration.ts` suite Codex added must be added by Claude to `test:integration` in `apps/api/package.json` (`test/registration.test.ts` fails otherwise).

## 4. Repair loop (max 3 rounds)

1. Verify each finding against the code before acting; push back in the next brief on findings that are wrong.
2. Claude fixes confirmed P0-P2 production defects with the appropriate model (see CLAUDE.md routing). Codex never fixes production code.
3. Rerun with a `targeted` brief listing previous findings and the fixes.
4. After fixes settle, run one `final` gate.

After 3 repair rounds with blocking findings still open, stop and report **CHANGES REQUIRED**.

## 5. Done only when

QA PASS, REVIEW APPROVED, change audit clean, and no open P0/P1. Report in Vietnamese: Codex verdicts, tests added, commands and results, residual findings, models actually used and any Opus escalation reason.
