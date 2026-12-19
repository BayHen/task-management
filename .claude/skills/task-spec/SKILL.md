---
name: task-spec
description: Use before editing for High-risk tasks only (risk tiers in CLAUDE.md). Write the task spec, decide whether to wait for owner approval, and record the result.
---

# Task spec

One spec per assigned task, written after reading the relevant code and before editing.

This spec is the only design document for a task: it replaces the design doc and plan files of the superpowers brainstorming and writing-plans skills unless the owner asks for those.

## 1. Classify

**Large** if any applies:

- Touches auth, sessions, authorization or tenant isolation.
- Changes the database schema, migrations or existing data.
- Touches deployment, CI, Docker or secrets.
- Is a new feature, changes a public API contract, or spans both `apps/api` and `apps/web`.

Otherwise it is **small**. When unsure, it is large. Tell the owner which one and why in one line.

## 2. Write

File: `.ai/temp/YYYY-MM-DD-<task-slug>/task-spec.md` (gitignored, never committed by default), in Vietnamese (code identifiers in English). Normally under one page; a small task is a few lines per section.

```markdown
# <Tên task>

Cỡ: nhỏ | lớn — Trạng thái: chờ duyệt | đang làm | xong | dừng

## Mục tiêu

## Phạm vi và phần không làm

## Tiêu chí nghiệm thu

## Cách làm

## Rủi ro

## Kết quả
```

Acceptance criteria must be checkable by a test or an observable behavior. No secrets or personal data.

## 3. Gate

- **Large:** set `chờ duyệt`, link the spec, stop and wait for the owner's explicit approval. Edit nothing else until then.
- **Small:** set `đang làm` and continue without waiting.

If the task grows into a large one, or the scope or criteria change, update the spec, stop and ask again when it is large.

## 4. Close

After implementation and the `codex-qa` gate, fill `Kết quả`: each criterion as PASS, FAIL or NOT RUN with the evidence, plus limitations. Set the status honestly. The `codex-qa` brief takes its acceptance criteria from the spec.

A spec grants no permission to commit, push, merge or deploy.

## 5. Clean up

Keep the spec while the task is in progress, blocked, rejected, or awaiting owner acceptance or commit. Once the owner has accepted the work:

1. Move any durable rule the spec holds (business rule, invariant, architectural decision, public API contract) into code, types, validation, constraints or tests; only what cannot be enforced goes into `docs/` or `AGENTS.md`, briefly.
2. Delete the task folder. CI artifacts and Git history are the evidence; do not copy QA reports into the repository.
