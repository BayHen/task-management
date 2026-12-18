# Chống tạo task trùng khi gửi lại (idempotency)

Cỡ: lớn (thêm bảng + migration, thêm header vào hợp đồng API, sửa cả `apps/api` và `apps/web`) — Trạng thái: xong (chủ dự án duyệt 2026-12-18)

## Mục tiêu

Bấm gửi hai lần, mạng chập chờn hoặc client thử lại `POST .../tasks` không được tạo hai task. Hiện server không có cơ chế nào; web chỉ khóa nút bằng state `busy` (`task-management.tsx` form tạo task và hàm `run`), không chặn được request gửi lại sau timeout.

## Phạm vi và phần không làm

- Làm: `POST /workspaces/:wid/projects/:pid/tasks` nhận header tùy chọn `Idempotency-Key` (UUID). Web sinh key khi mở form, gửi lại đúng key khi thử lại; thêm chặn `busy` ngay đầu submit.
- Không làm: comment, attachment, project, các API khác (đề xuất làm sau nếu cần); không bắt buộc header (client cũ vẫn chạy như trước).

## Tiêu chí nghiệm thu

1. Hai request song song cùng key, cùng user, cùng project → đúng 1 task, cả hai nhận cùng `id` (integration test, `Promise.all`).
2. Cùng key nhưng body khác → 409 `Idempotency key reused`, không tạo task.
3. Cùng key ở user khác hoặc workspace khác → không thấy task của người kia (tenant isolation).
4. Không gửi header → hành vi cũ, test hiện có PASS.
5. Task tạo bằng key bị xóa vĩnh viễn → bản ghi key bị xóa theo (FK cascade), không mồ côi.
6. Web: gửi lại sau lỗi mạng dùng cùng key; bấm đôi chỉ gửi 1 request (browser test).
7. Migration có thể review, `prisma migrate diff` không lệch; lint/typecheck/test/build PASS.

## Cách làm

- Bảng `TaskCreateRequest(workspaceId, userId, key, projectId, taskId, bodyHash, createdAt)`, `@@unique([workspaceId, userId, key])`, FK tới `Task` cascade.
- Trong transaction `TaskService.create` (đã giữ `lockProject`): tìm key → có thì so `bodyHash` và trả task cũ; chưa có thì tạo task + ghi key cùng transaction. Ràng buộc unique là lớp chặn cuối.
- Dọn key quá 24 giờ ngay trong `create` (xóa key hết hạn của chính user trong workspace, dùng index `workspaceId, userId, createdAt`) thay vì thêm vào worker: không cần timer mới. Key cũng tự mất theo task (kể cả khi task chuyển project, `ON UPDATE CASCADE`) và theo membership.
- Web (cả form tạo task trong project và nút tạo nhanh ở shell): key sinh khi submit lần đầu, giữ lại qua mọi lỗi (một response bị mất trước đó có thể đã commit — phát hiện P1 của Codex vòng 1), chỉ bỏ khi tạo thành công hoặc đóng dialog; chặn submit thứ hai bằng `useRef`. CORS cho phép header `Idempotency-Key`.

## Rủi ro

- Migration mới trên DB thật: chỉ thêm bảng, không đụng dữ liệu cũ.
- Thay đổi hợp đồng API (thêm header tùy chọn, tương thích ngược).

## Kết quả

Codex QA vòng 1: QA FAIL / CHANGES REQUIRED (P1: web bỏ key sau 4xx → mất response rồi 429 rồi thử lại tạo 2 task; Codex thêm test tái hiện). Đã sửa: giữ key qua mọi lỗi. Codex vòng sửa 1 (`scripts/codex-qa.ps1` exit 0): QA PASS / REVIEW APPROVED, không có phát hiện, change audit sạch. Áp dụng cho working tree trên base `72342b9`.

1. PASS — `task.integration`: hai request song song cùng key → 201 cùng `id`, đếm 1 task.
2. PASS — body khác → 409; cùng key ở project khác → 409.
3. PASS — user khác dùng cùng key → 201, task riêng.
4. PASS — các suite `task`, `advanced-task`, `project`, `recurrence` không đổi hành vi; key sai định dạng → 400.
5. PASS — xóa task → số key về 0; key quá 24 giờ bị dọn, gửi lại tạo task mới.
6. PASS — `task-create-idempotency.spec.ts` (bấm đôi 1 request; mất response → thử lại cùng key; mất response → 429 → thử lại vẫn 1 task) và `phase6.spec.ts`.
7. PASS — migration chỉ thêm bảng/index/FK; `prisma migrate diff` không lệch; lint, typecheck, unit (193), build PASS; prettier PASS.

Giới hạn: sau khi mất response, sửa form rồi gửi lại cùng key sẽ nhận 409 cho tới khi đóng và mở lại dialog. Chưa áp dụng cho comment/attachment/project. Chưa commit, chưa deploy.
