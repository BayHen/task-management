# Rà nghiệp vụ vòng đời task: rule định kỳ, cách tính quá hạn và nhắc hạn

Cỡ: nhỏ (không đổi schema, auth hay API; sửa worker, cách tính quá hạn và nhắc hạn) — Trạng thái: xong

## Mục tiêu

1. Rule định kỳ đã qua `endDate` vẫn được worker chọn mỗi tick (`processDue` lấy 100 rule có `nextDate` sớm nhất). Khi có từ 100 rule đã kết thúc trở lên, các rule còn hoạt động không bao giờ được xử lý: task định kỳ ngừng sinh cho mọi workspace.
2. Task chỉ có ngày hết hạn (không có `deadlineAt`) bị tính quá hạn khác nhau giữa các màn hình: danh sách task, bộ lọc `overdue` và trang hồ sơ dùng `dueAt < now`, còn My Tasks, Dashboard, workload và báo cáo dùng `dueAt < đầu ngày hôm nay (giờ VN)`.
3. (Vòng 2) Thông báo nhắc hạn cho task chỉ có ngày (`queueReminders` và kiểm tra lúc gửi `deadlineCurrent`) vẫn dùng `dueAt < now`, nên gửi "quá hạn" ngay trong ngày hết hạn.
4. (Vòng 2, chủ dự án đổi quyết định 2026-12-18) Tiếp tục rule sau khi tạm dừng thì bỏ qua các lần đã lỡ, không sinh bù.

## Phạm vi và phần không làm

- Làm: các mục 1–4.
- Không làm: sinh bù sau khi worker/server ngừng chạy (rule không bị tạm dừng) vẫn giữ nguyên để không mất lần nào; cấu hình lại rule với `anchorDate` trong quá khứ vẫn sinh từ `anchorDate` như trước.

## Tiêu chí nghiệm thu

1. Có 100 rule đã kết thúc với `nextDate` sớm hơn, rule còn hoạt động vẫn sinh đúng 1 task trong một tick (`recurrence.integration`).
2. Task chỉ có ngày, hạn là hôm nay nhưng giờ đã qua: DTO `overdue=false`, bộ lọc `overdue=true` của project, My Tasks, Dashboard, workload, báo cáo và hồ sơ đều đếm 0 (`analytics.integration`).
3. Task hạn 07:00 VN, lúc 12:00 VN cùng ngày: `queueReminders` không tạo `TASK_OVERDUE`; khi gửi, nhắc "sắp hạn" của task hạn hôm nay vẫn hợp lệ, "quá hạn" bị bỏ; "quá hạn" của task hạn hôm qua vẫn được gửi (`notification.integration`).
4. Rule hằng ngày tạm dừng với `nextDate` 10 ngày trước, gọi `resume` rồi chạy worker: chỉ sinh đúng lần của hôm nay (`recurrence.integration`).
5. Các suite `task`, `advanced-task`, `notification`, `analytics`, `recurrence` PASS; lint/typecheck/test PASS.

## Cách làm

- `RecurrenceService.processDue`: thêm điều kiện `endDate IS NULL OR nextDate <= endDate` (field reference của Prisma).
- `TaskService.dto`, bộ lọc `overdue` trong `list`, `ProfileWorkService.summary`, `NotificationService.queueReminders` và `deadlineCurrent`: so `dueAt` với `vietnamDayStart(now)`.
- `RecurrenceService.pause(false)`: đẩy `nextDate` theo đúng chu kỳ (giữ ngày neo, cuối tháng) tới ngày đầu tiên ≥ hôm nay theo múi giờ của rule.

## Rủi ro

- Task do web tạo có `dueAt` là 23:59:59.999 giờ VN nên kết quả không đổi; chỉ task có giờ khác trong ngày đổi từ "quá hạn" sang "hôm nay".
- Người dùng tạm dừng rồi tiếp tục sẽ không nhận các task của những ngày đã lỡ (đúng quyết định mới).

## Kết quả

Vòng 1 — Codex QA (`scripts/codex-qa.ps1` exit 0): QA PASS / REVIEW APPROVED cho mục 1–2, không có phát hiện, change audit sạch.

1. PASS — rule còn hoạt động sinh 1 task dù có 100 rule đã kết thúc. Trước khi sửa: 0.
2. PASS — mọi màn hình đếm 0. Trước khi sửa: DTO `true`, bộ lọc project 1, hồ sơ 1.

Vòng 2 — Claude tái hiện trước khi sửa: tiêu chí 3 tạo 1 `TASK_OVERDUE` thay vì 0; tiêu chí 4 sinh cả các ngày đã lỡ. Codex lần 1: QA FAIL / CHANGES REQUIRED, P1: resume một rule không tạm dừng cũng bỏ qua phần sinh bù sau downtime. Đã sửa (chỉ bỏ qua khi rule đang tạm dừng) và thêm test hồi quy. Codex vòng sửa 1 (`scripts/codex-qa.ps1` exit 0): QA PASS / REVIEW APPROVED, không có phát hiện, change audit sạch.

3. PASS — `notification.integration`: không có `TASK_OVERDUE` trong ngày hết hạn; khi gửi, "sắp hạn" hôm nay hợp lệ, "quá hạn" hôm nay bị bỏ, "quá hạn" hôm qua được gửi.
4. PASS — `recurrence.integration`: resume sau tạm dừng chỉ sinh lần của hôm nay; resume rule đang chạy giữ nguyên `nextDate`.
5. PASS — integration `notification`, `recurrence`, `task`, `analytics`, `advanced-task`; lint, typecheck, unit test, build, prettier.

Chưa commit, chưa deploy.
