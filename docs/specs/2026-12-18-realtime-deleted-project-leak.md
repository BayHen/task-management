# Chặn lộ ID project private đã xóa qua realtime (F1)

Cỡ: lớn — Trạng thái: xong (owner duyệt 2026-12-18)

Lý do "lớn": chạm cô lập tenant / quyền xem project private.

## Mục tiêu

Event realtime `project.deleted` (ghi `AuditLog` không có `projectId`) hiện bỏ qua bước kiểm tra quyền xem project và gửi `entityId` = UUID của project private vừa xóa tới mọi socket đang subscribe cấp workspace. Sửa để người không có quyền không nhận được ID đó.

## Phạm vi và phần không làm

- Sửa `apps/api/src/realtime.ts`: event không có `projectId` không gửi `entityId`.
- Thêm assertion vào `apps/api/test/realtime.integration.ts`.
- Không đổi schema, migration, `project.service.ts`, web client (web không đọc `entityId`), quy tắc xóa project (F2).

## Tiêu chí nghiệm thu

1. Khi có `AuditLog` `project.deleted` (entityType `project`, không `projectId`) của project private, socket subscribe workspace của MEMBER không thuộc project nhận event `change` có `action: "project.deleted"` nhưng không có `entityId`.
2. Event có `projectId` (vd. `task.created`) vẫn gửi `entityId` đúng như trước (assertion hiện có tại dòng 141 vẫn PASS).
3. `realtime.integration`, `realtime-race.test`, lint và typecheck của `@taskflow/api` PASS.
4. Codex QA: QA PASS + REVIEW APPROVED.

## Cách làm

Trong vòng poll của `attachRealtime`, đổi `entityId: event.entityId` thành `...(event.projectId ? { entityId: event.entityId } : {})`. Web vẫn invalidate danh sách project vì `entityType !== "task"`.

## Rủi ro

- Client bên ngoài (nếu có) dựa vào `entityId` của `project.deleted` sẽ không còn nhận. Trong repo không có nơi nào dùng.
- Việc biết "có một project bị xóa" vẫn còn (chấp nhận, không có dữ liệu nhạy cảm).

## Kết quả

1. PASS — assertion mới trong `realtime.integration.ts`; với code cũ test FAIL (`AssertionError`), với code mới PASS.
2. PASS — assertion `entityId === task.id` hiện có vẫn PASS.
3. PASS — `realtime.integration` exit 0, `realtime-race.test` 5/5, `pnpm lint`, `pnpm typecheck`, prettier check PASS.
4. PASS — Codex QA (final): `QA: PASS`, `REVIEW: APPROVED`, không có finding; Codex chạy thêm `pnpm test` (133 API, 60 web) và `pnpm build` PASS. Change audit báo `apps/web/next-env.d.ts` do `next build` sinh lại; đã khôi phục bằng `git checkout`.

Giới hạn: không chạy browser test và migration drift (không liên quan). Biết "có một project bị xóa" vẫn còn, đã chấp nhận trong spec.
