# Sửa P2-001 (nhắc hạn ngày cũ) và P2-002 (race đăng ký WebSocket)

Cỡ: lớn — Trạng thái: xong (owner duyệt 2026-12-18; chưa commit)

Lý do "lớn": P2-002 chạm vào phân quyền realtime và cách ly tenant; P2-001 chạm vào kiểm tra đủ điều kiện người nhận.

Base: `develop` = `d055b0e` (nhánh làm việc `fix/regression`, cùng SHA, working tree sạch).

## Mục tiêu

- **P2-001** — `NotificationService.deadlineCurrent()` (`apps/api/src/notification.service.ts`): nhánh nhắc hạn chỉ-ngày (`deadlineAt` NULL, do `queueReminders()` tạo) hiện chỉ kiểm tra task còn tồn tại, chưa xong, chưa xoá và chưa có hạn giờ. Nó **không** kiểm tra:
  - `dueAt` đã bị xoá hoặc dời lịch;
  - người nhận còn là assignee;
  - project đã archive;
  - giai đoạn còn hợp lệ (`DEADLINE_APPROACHING` khi hạn đã qua, `TASK_OVERDUE` khi hạn bị dời ra tương lai);
  - `projectId` của event có khớp với task hiện tại.

  Hệ quả: thông báo in-app (`deliver()`) và email (`dispatchEmail()`) cũ vẫn được gửi.

- **P2-002** — `attachRealtime()` (`apps/api/src/realtime.ts`):
  - Handler `subscribe` gọi `clients.set(socket, …)` sau `await valid(...)`. Nếu socket ngắt kết nối trong lúc chờ, nó được thêm lại vào `clients` (rò rỉ bộ nhớ và vòng poll tiếp tục kiểm tra socket chết).
  - Hai lần `subscribe` liên tiếp có thể hoàn tất không theo thứ tự, nên kết quả cũ ghi đè đăng ký mới hơn.
  - Vòng poll gọi `clients.set(socket, { identity })` (thu hồi) sau `await`. Lệnh này có thể khôi phục một socket đã ngắt hoặc xoá một đăng ký mới vừa được xác thực. Sau `await valid` vòng poll cũng có thể emit theo trạng thái đã cũ.

## Phạm vi và phần không làm

- Chỉ sửa `deadlineCurrent()` (nhánh chỉ-ngày) và `realtime.ts`, kèm test hồi quy.
- Không làm:
  - không đổi schema, migration hay API contract;
  - không đổi web client;
  - không đổi nhánh hạn có giờ (timed);
  - không đổi dedupe key, retry hay backoff;
  - không thu hồi thông báo đã giao.

## Tiêu chí nghiệm thu

1. Event chỉ-ngày bị đánh dấu `processedAt` + `lastError = "Deadline superseded"`, và không tạo `Notification` hay `NotificationDelivery`, khi:
   - `dueAt` bị xoá;
   - `DEADLINE_APPROACHING` mà `dueAt` bị dời khác với kỳ trong dedupe key;
   - người nhận bị gỡ khỏi assignee;
   - project bị archive;
   - `DEADLINE_APPROACHING` mà `dueAt` đã qua;
   - `TASK_OVERDUE` mà `dueAt` bị dời ra tương lai.
2. Với email đã claim, các trường hợp trên chuyển delivery sang `CANCELLED` ("Deadline superseded") và không gọi provider.
3. Không hồi quy:
   - nhắc chỉ-ngày còn hợp lệ vẫn được giao;
   - dedupe key cũ (định dạng khác hoặc NULL) vẫn được xử lý theo khung thời gian;
   - nhánh hạn có giờ, revision, dedupe và retry giữ nguyên;
   - các thông báo không phải nhắc hạn không bị ảnh hưởng.
4. Realtime:
   - socket ngắt kết nối trong lúc `subscribe` đang chờ không bị thêm lại vào `clients`;
   - phản hồi `subscribe` cũ hoàn tất sau không ghi đè đăng ký mới hơn (reply `false`);
   - thu hồi trong vòng poll không khôi phục socket đã ngắt và không xoá đăng ký mới hơn;
   - không emit theo trạng thái đã bị thay thế.
5. Test `realtime.integration.ts` hiện có (phân quyền, cách ly private project, thu hồi khi mất membership) vẫn PASS.
6. `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build` và integration `notification` + `realtime` PASS. Codex QA PASS và REVIEW APPROVED.

## Cách làm

- **P2-001:** nhánh chỉ-ngày dùng một `tx.task.findFirst` với điều kiện như nhánh có giờ:
  - workspace và project khớp;
  - `deletedAt: null`, `completedAt: null`, `deadlineAt: null`;
  - `project.archivedAt: null`;
  - người nhận nằm trong assignee.

  Sau đó lấy `dueAt` và kiểm tra:
  - không có `dueAt` → hết hiệu lực;
  - `TASK_OVERDUE` cần `dueAt < now`;
  - `DEADLINE_APPROACHING` cần `now ≤ dueAt ≤ now + 24h`;
  - nếu dedupe key có dạng `${taskId}:${recipientId}:DEADLINE_APPROACHING:<iso>` thì `<iso>` phải bằng `dueAt.toISOString()`. Dedupe key cũ bỏ qua bước này, giữ tương thích.

- **P2-002:** dùng bộ đếm thế hệ cho mỗi socket trong handler `subscribe`. Sau `await`, chỉ ghi khi `socket.connected` và yêu cầu vẫn là mới nhất; nếu không thì reply `false`. Trong vòng poll, chỉ thu hồi, emit hoặc ngắt kết nối khi `clients.get(socket) === state`, tức trạng thái không bị thay thế hay xoá trong lúc chờ.
- **Test:** Codex viết test hồi quy theo `codex-qa`, gồm integration `notification` và test realtime. Có thể dùng unit test với Prisma/Permission giả và độ trễ điều khiển được để tái hiện race một cách tất định.

## Rủi ro

- Một số nhắc `DEADLINE_APPROACHING` chỉ-ngày đang chờ trong outbox sẽ bị huỷ nếu hạn đã qua. Đây là hành vi mong muốn, khớp với nhánh có giờ.
- Race realtime khó tái hiện qua mạng thật. Bản sửa dựa trên so sánh danh tính trạng thái, không thêm khoá.
- Chưa tái hiện động hai lỗi trước khi sửa. Bằng chứng hiện tại là truy vết mã (các dòng nêu ở trên). Test hồi quy sẽ là bằng chứng động.

## Kết quả

Working tree trên `d055b0e`, chưa commit.

1. **PASS.** `notification.integration.ts` (`checkDate`, do Codex viết) bao phủ các trường hợp:
   - xoá `dueAt`, hạn đã qua;
   - key ISO lệch `dueAt`, key cũ ngoài khung 24h;
   - `TASK_OVERDUE` với hạn ở tương lai;
   - `projectId` sai, người nhận không còn là assignee, project bị archive.
2. **PASS.** Email đã claim chuyển sang `CANCELLED` ("Deadline superseded") và không gọi provider.
3. **PASS.** Vẫn giao đúng khi key ISO khớp, key NULL, `TASK_OVERDUE` hợp lệ, và key cũ dạng `prefix + "legacy"`. Toàn bộ test hạn có giờ hiện có PASS.
4. **PASS.** `apps/api/test/realtime-race.test.ts` (5 test, Codex viết, đã đăng ký trong `scripts.test`).
5. **PASS.** `realtime.integration.ts` và `notification.integration.ts` exit 0.
6. **PASS** với API, có ngoại lệ về format:
   - `pnpm lint`, `pnpm typecheck` PASS; API unit 15 file / 131 test PASS; `pnpm --filter @taskflow/api build` PASS.
   - Codex QA: vòng 1 FAIL (P2 về key cũ, đã sửa); vòng final QA PASS, REVIEW APPROVED, change audit sạch.
   - `pnpm format:check` toàn repo FAIL ở 95 file sẵn có ngoài phạm vi (CRLF/format cũ). Các file của task này đều PASS `prettier --check`.

Hạn chế:

- Sau khi Codex duyệt, `realtime.ts` và `realtime-race.test.ts` được chạy `prettier --write`; thay đổi chỉ là khoảng trắng. Typecheck và test race chạy lại vẫn PASS.
- Chưa chạy browser test và `pnpm build` cho web, vì không đổi web.
- Các race được kiểm chứng bằng unit test tất định, không qua mạng thật.
