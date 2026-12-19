# Thứ tự khóa của worker tạo task định kỳ

Cỡ: nhỏ (một service trong `apps/api`, không đổi schema/API/auth; rủi ro CLAUDE.md: Cao vì đồng thời) — Trạng thái: xong

## Mục tiêu

Audit đồng thời và toàn vẹn dữ liệu trên `fix/regression`; sửa tối thiểu lỗi đã tái hiện được.

Kết quả kiểm tra bảo vệ hiện có:

- Mọi thao tác ghi task/project/comment/attachment/nhãn/workflow/thành viên đều chạy trong transaction và gọi `lockProject` (khóa `Workspace` rồi `Project`) hoặc `lockWorkspace` trước khi đọc-kiểm tra-ghi, kèm kiểm tra `version` → không mất cập nhật; test race có sẵn trong `task`, `project`, `workspace`, `recurrence` integration.
- Di chuyển task giữa project: FK tổng hợp `ON UPDATE CASCADE` kéo theo comment/attachment; nhãn chặn bằng 409; assignee được kiểm tra lại. Subtask, dependency, checklist không tồn tại (đã bỏ ở migration `20261205010000_remove_task_relations`).
- Occurrence định kỳ chống trùng bằng `@@unique([recurrenceId, date])` và `FOR UPDATE SKIP LOCKED`.

Lỗi xác nhận: `RecurrenceService.processDue` khóa dòng `TaskRecurrence` trước, rồi INSERT `Task` (FK cần `FOR KEY SHARE` trên `Project`). `save()`/`pause()`/purge giữ `Workspace`+`Project` `FOR UPDATE` rồi mới ghi `TaskRecurrence` → thứ tự khóa ngược → Postgres báo `deadlock detected`, một bên bị hủy (lượt worker mất hoặc request người dùng lỗi 500).

## Phạm vi và phần không làm

- Sửa: `apps/api/src/recurrence.service.ts` (`processDue`), test trong `apps/api/test/recurrence.integration.ts`.
- Không làm: idempotency key cho tạo task (spec riêng `2026-12-18-task-create-idempotency.md`, chờ duyệt), refactor khác.
- Bổ sung theo yêu cầu chủ dự án: occurrence dùng bước vị trí `+1024` như `TaskService.position` (bỏ qua task trong thùng rác); hết dung lượng thứ tự thì tạm dừng rule với `lastError = "Ordering capacity reached"` thay vì thử lại mãi.

## Tiêu chí nghiệm thu

1. Giao dịch giữ khóa project rồi cập nhật `TaskRecurrence` trong lúc worker đang chạy: cả hai hoàn tất, không deadlock, worker tạo đúng 1 occurrence (test xác định, chờ qua `pg_blocking_pids`, không dựa vào sleep cố định).
2. Các assertion cũ trong `recurrence.integration.ts` (chống trùng khi 2 worker chạy song song, deadline) vẫn PASS.
3. `pnpm lint`, `pnpm typecheck`, `pnpm test` PASS.
4. Các occurrence liên tiếp cách nhau đúng 1024; khi vị trí vượt `2147483647` thì rule bị tạm dừng, `lastError = "Ordering capacity reached"`, không tạo occurrence.

## Cách làm

Trong mỗi transaction của worker: đọc `workspaceId/projectId` của task nguồn, gọi `policy.lockProject` (cùng thứ tự với request người dùng), sau đó mới `FOR UPDATE SKIP LOCKED` dòng `TaskRecurrence`; nếu task nguồn đã chuyển project trước khi khóa thì bỏ qua, lượt sau thử lại.

## Rủi ro

- Worker giữ khóa workspace trong lúc sinh tối đa 30 occurrence → request ghi cùng workspace chờ lâu hơn (giống mọi thao tác ghi khác).
- Còn lại (không sửa): tạo task gửi trùng (double-submit) tạo 2 task vì không có idempotency key; occurrence dùng bước vị trí `+1` nên dễ kích hoạt rebalance.

## Kết quả

1. PASS — trước khi sửa test FAIL (`0 !== 1`), log Postgres ghi `deadlock detected` (INSERT `Task` chờ `Project`, UPDATE `TaskRecurrence` chờ worker); sau khi sửa PASS 3/3 lần (Claude) + 2 lần (Codex).
2. PASS — `recurrence.integration` toàn bộ; Codex cũng chạy `task.integration` và `project.integration` PASS.
3. PASS — `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build` (Codex), không lệch migration.

Codex QA (final): QA PASS, REVIEW APPROVED, không phát hiện, change audit sạch. Lượt đầu bị script đánh NOT VERIFIED vì dòng verdict có thêm chữ; Codex đã thêm bước tạm dừng các rule cũ trong test để worker chắc chắn đi tới rule đích (đã giữ lại).

4. PASS — bổ sung vị trí `+1024` và tạm dừng khi hết dung lượng: Codex QA (final) QA PASS, REVIEW APPROVED, không phát hiện, change audit sạch; `recurrence.integration`, `task.integration`, lint/typecheck/test/build, migration diff PASS.

Hạn chế: một lần `task.integration` lỗi `PrismaClientUnknownRequestError` trong lượt Codex, Postgres không ghi lỗi, các lần chạy lại PASS (Codex 2, Claude 2); tôi chạy thêm 5/5 PASS. Nghi do `localhost` trong mẫu lệnh của `scripts/codex-qa.ps1` (máy này nên dùng `127.0.0.1`), chưa chứng minh. Browser test NOT RUN (chỉ đổi backend).
