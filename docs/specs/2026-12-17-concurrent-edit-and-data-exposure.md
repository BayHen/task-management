# Xung đột khi nhiều người cùng sửa và dữ liệu lộ qua F12

Cỡ: lớn (bảo mật, đổi API, đụng cả `apps/api` và `apps/web`) — Trạng thái: xong

## Mục tiêu

- Hai người cùng thao tác thì không ai ghi đè người kia mà không biết, và người bị từ chối hiểu chuyện gì đã xảy ra, không mất nội dung đang nhập.
- API chỉ trả về dữ liệu người dùng được phép xem. F12 không thể chặn được; mọi thứ API trả về đều coi như đã lộ.

## Hiện trạng (đọc code, chưa chạy thử)

Ví dụ task "Đang duyệt", A kéo về "Đang làm", B kéo về "Bị chặn": API khóa project rồi so `version`. Người đến trước thành công, người sau nhận 409 và thẻ trên bảng được tải lại. Phần lõi này đúng. Các lỗ hổng còn lại:

| #   | Tình huống                                                                                                                                                                       | Mức        |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| C1  | B đang kéo thẻ thì bảng tự tải lại theo thay đổi của A. Lúc thả, `kanban-board.tsx` lấy `version` mới nên B có thể ghi đè A mà không có cảnh báo.                                | Cao        |
| C2  | Form thuộc tính trong chi tiết task dùng `key={item.version}`: người khác sửa task là form dựng lại, mất nội dung đang nhập.                                                     | Cao        |
| C3  | Sau 409, ô sửa nhanh, tiêu đề, sửa hàng loạt, form nội dung, giao việc, chuyển project và sửa project vẫn giữ `version` cũ: lưu lại luôn bị 409 cho tới khi hủy và nhập lại.     | Trung bình |
| C4  | Hai quản lý cùng sửa lịch lặp của task: `recurrence.save` không kiểm tra `version`, người sau ghi đè người trước.                                                                | Trung bình |
| C5  | Thả thẻ cạnh một thẻ vừa bị người khác chuyển cột: API trả 400 "dữ liệu không hợp lệ" thay vì 409.                                                                               | Thấp       |
| C6  | Thông báo 409 chung chung, không cho biết task hiện ở trạng thái nào.                                                                                                            | Trung bình |
| S1  | Mọi thành viên, kể cả `VIEWER`, nhận email của cả workspace (`GET .../members`) và của thành viên project (`GET .../projects/:pid`). Giao diện hiện cũng hiển thị các email này. | Cao        |
| S2  | API task trả cả cột nội bộ (`deadlineNotice`, `deadlineRevision`), thông báo trả `outboxId`.                                                                                     | Thấp       |
| S3  | Lịch sử của task đã chuyển project trả ID project nguồn, kể cả khi người xem không có quyền với project đó.                                                                      | Thấp       |

Đã kiểm tra và đạt: hash mật khẩu và hash token không có trong các response đã đọc; refresh token ở cookie HttpOnly; access token chỉ ở bộ nhớ; lỗi 5xx không lộ chi tiết; khóa lưu trữ và hash của tệp đính kèm không được trả về; email lời mời chỉ quản lý xem được.

## Phạm vi và phần không làm

Làm C1–C6 và S1–S3. Không làm:

- Chặn F12 hoặc chuột phải, mã hóa response: không có tác dụng bảo mật.
- Tự động trộn hai bản sửa, khóa task khi có người đang mở, hiện ai đang xem.
- Siết CSP `script-src`: cần nonce cho Next.js và Google login, nên là một task riêng.
- Đổi tên workspace và đổi vai trò thành viên vẫn là "người sau thắng".
- Migration, dependency mới.

## Tiêu chí nghiệm thu

1. Hai request `transition` đồng thời từ "Đang duyệt" với cùng `version`: đúng một thành công, một 409; trạng thái cuối và lịch sử khớp với người thắng.
2. B bắt đầu kéo, A đổi trạng thái, B thả: B nhận 409, task giữ trạng thái của A.
3. Sau 409 khi đổi trạng thái, người dùng thấy trạng thái hiện tại của task, có đủ VI/EN.
4. Form thuộc tính đang nhập dở không mất nội dung khi người khác sửa task; người dùng thấy cảnh báo và chỉ ghi đè khi chủ động lưu lại.
5. Với mọi form ở C3: sau 409, nội dung nhập còn nguyên và lưu lại có chủ đích thì thành công.
6. Hai lần lưu lịch lặp với cùng `version`: một thành công, một 409.
7. Thẻ mốc đã chuyển cột: API trả 409.
8. `MEMBER` và `VIEWER` không nhận email của người khác từ hai API ở S1; `OWNER` và `MANAGER` vẫn nhận. Giao diện không có chỗ trống hay lỗi khi thiếu email.
9. Response task không còn `deadlineNotice`, `deadlineRevision`; thông báo không còn `outboxId`; lịch sử không trả ID project mà người xem không có quyền.

## Cách làm

- **C1:** ghi `version` lúc bắt đầu kéo và gửi đúng giá trị đó khi thả.
- **C2, C3, C6:** sau 409, tải lại dữ liệu, giữ nội dung nhập, hiện cảnh báo kèm trạng thái mới; lần lưu tiếp theo dùng `version` mới. Không tự gửi lại.
- **C4:** `PUT recurrence` nhận thêm `version` của task và tăng `version` khi lưu, giống nhãn. Không cần migration.
- **C5:** đổi lỗi thẻ mốc không còn hợp lệ sang 409.
- **S1:** bỏ trường `email` ở server theo vai trò hiện tại; cập nhật type và ba nơi hiển thị trên web.
- **S2, S3:** loại trường ở lớp trả dữ liệu, không đổi DB.
- **Test:** mở rộng integration test của task, recurrence, workspace, project, notification; thêm kịch bản hai người dùng vào `tests/browser/kanban.spec.ts`. Sau đó chạy `pnpm validate` và `codex-qa`.

## Rủi ro

- S1 đổi hành vi đang thấy: thành viên thường không còn phân biệt được hai người trùng tên bằng email. Chủ project có vai trò `MEMBER` sẽ chọn người theo tên.
- C4 đổi hợp đồng API: tab web cũ chưa tải lại sẽ nhận 400 khi lưu lịch lặp. Cần deploy API và web cùng nhau.
- Integration test và browser test cần Docker; lúc viết spec Docker chưa chạy.

## Kết quả

Base `e04fa0d`, thay đổi chưa commit. Codex vòng 2: QA PASS, REVIEW APPROVED (vòng 1 có 1 P1 + 2 P2, đã sửa).

1. PASS: `task.integration.ts` (hai lần chuyển trạng thái đồng thời: một 200, một 409, lịch sử khớp bên thắng).
2. PASS: `task-conflict.spec.ts` bước 1; gỡ thử bản sửa Kanban thì test trả 201 thay vì 409.
3. PASS: `task-conflict.spec.ts` (thông báo trạng thái hiện tại); khóa VI/EN có trong cả hai ngôn ngữ, test parity qua.
4. PASS: `task-conflict.spec.ts` bước 2 (form thuộc tính giữ bản nháp, có cảnh báo, chỉ ghi khi bấm lưu lại).
5. PASS một phần có test tự động: tiêu đề, ô sửa trực tiếp, sửa hàng loạt, lịch lặp (`task-conflict.spec.ts` bước 3–6). Các form giao việc, chuyển project, project, milestone, thành viên: đã sửa nhưng chưa có test tự động riêng.
6. PASS: `recurrence.integration.ts` (hai lần lưu cùng `version`: một 200, một 409; GET trả `version` đi kèm lịch).
7. PASS: `advanced-task.integration.ts` (anchor đổi hoặc thuộc project khác trả 409).
8. PASS: `workspace.integration.ts`, `project.integration.ts`. Ngoài hai endpoint trong S1, đã sửa thêm `GET .../projects/:pid/members`.
9. PASS: `task.integration.ts`, `notification.integration.ts`, test lịch sử chuyển project.

Kiểm tra đã chạy: `pnpm validate`, `pnpm test:integration`, `pnpm test:browser` (24 + 1), prettier, `prisma migrate diff` (không lệch). Không chạy: `pnpm test:containers`, `pnpm test:cpu` (không đổi Docker/schema). `pnpm audit --prod --audit-level high`: không có lỗ hổng mức cao, còn 3 mức trung bình có sẵn.

Giới hạn: API và web phải triển khai cùng lúc (`PUT recurrence` bắt buộc `version`). Đổi tên workspace và vai trò thành viên vẫn là bên lưu sau thắng (ngoài phạm vi). Không thể chặn F12; chỉ bảo đảm API không trả dữ liệu người xem không được phép thấy.
