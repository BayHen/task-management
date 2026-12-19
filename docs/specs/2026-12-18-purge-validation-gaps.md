# Đóng các khoảng trống kiểm chứng của F2 (purge) và codex-qa.ps1

Cỡ: nhỏ — Trạng thái: xong (QA PASS, REVIEW APPROVED, change audit sạch ở vòng 3)

Lý do "nhỏ": chỉ thêm test và kiểm chứng; không đổi code sản phẩm, schema hay CI. Nếu phát hiện lỗi cần sửa code phân quyền thì nâng lên "lớn" và hỏi lại owner.

## Mục tiêu

Đóng 4 giới hạn còn ghi trong `2026-12-18-project-purge-current-authority.md`, giữ nguyên F1/F2 đã xong.

## Phạm vi và phần không làm

- `apps/api/test/project.integration.ts`: test purge đồng thời với hạ quyền, cả hai thứ tự.
- `tests/browser/sidebar-projects.spec.ts`: test `canDelete` trên trình duyệt.
- Kiểm `scripts/codex-qa.ps1` bằng fixture Git tạm (harness trong `.test-build/`, gitignored, không commit).
- Cổng cuối chạy không dùng Turbo cache (`--force`).
- Không sửa code sản phẩm trừ khi test lộ lỗi; không audit/refactor ngoài phạm vi.

## Tiêu chí nghiệm thu

1. **Purge trước, hạ quyền sau** (cả hai chờ khóa dòng `Workspace`, thứ tự xếp hàng được ép): purge 201, hạ quyền 200, project bị xóa, vai trò mới là MEMBER.
2. **Hạ quyền trước, purge sau:** hạ quyền 200, purge 403, project còn nguyên.
3. **Trình duyệt:** người tạo (MANAGER) thấy "Delete project"; sau khi chuyển quyền sở hữu vẫn thấy; bị hạ xuống MEMBER khi đang mở hộp xác nhận → gửi bị từ chối (thông báo lỗi, project còn); mở lại menu (refetch, không reload) và sau reload → không còn nút; được chuyển lại quyền sở hữu → nút xuất hiện lại và xóa thành công.
4. **codex-qa.ps1 với fixture:** (a) đổi/xóa/đổi hoa-thường `next-env.d.ts` → khôi phục đúng byte, exit 0; (b) thay đổi sẵn có của owner (file tracked đã sửa + file untracked) giữ nguyên byte, thay đổi file test được chấp nhận, exit 0; (c) sửa file nguồn, tạo file nguồn mới, hoặc sửa file owner đang sửa → `UNAUTHORIZED CHANGES`, exit 2 (kể cả khi kèm `next-env.d.ts`, file này vẫn được khôi phục); (d) mode review mọi thay đổi → exit 2; (e) Codex giả lỗi → exit 3.
5. Cổng cuối không cache: `pnpm turbo run lint typecheck test build --force`, integration liên quan, `pnpm test:browser` cho sidebar PASS.
6. Codex: `QA: PASS`, `REVIEW: APPROVED`, change audit sạch.

## Cách làm

- Đồng thời: một transaction test giữ `SELECT ... FOR UPDATE` trên `Workspace`; gửi request A, chờ `pg_stat_activity` thấy 1 phiên chờ khóa; gửi B, chờ 2 phiên; nhả khóa. Hàng đợi khóa dòng của Postgres là FIFO nên A chạy trước B.
- Trình duyệt: test riêng trong `sidebar-projects.spec.ts`, đổi vai trò qua API `PATCH /workspaces/:id/members/:userId` bằng token Workspace OWNER.
- Fixture: repo Git tạm, `CODEX_BIN` trỏ tới Codex giả (`.cmd` → PowerShell) làm thay đổi theo kịch bản và ghi file `-o`.

## Rủi ro

- Test đồng thời đếm phiên chờ khóa trên toàn database test; suite integration chạy tuần tự nên không nhiễu.

## Kết quả

1–2. PASS — block mới trong `project.integration.ts`: `[201, 200]` và `[200, 403]`. Mutation tạm (đọc membership trước `lockProject` trong `purge`) làm test FAIL (`[200, 201]`); file nguồn đã khôi phục đúng byte. 3. PASS — test thứ 2 trong `sidebar-projects.spec.ts` (3 lần liên tiếp 2/2). Codex vòng 1 nêu P2 (assert phủ định có thể chạy trước khi detail tải) → chờ response detail (`canDelete === false`) và hết `role="status"`; Codex vòng 2 xác nhận đã sửa. Kiểm tra thủ công bằng Playwright MCP (cổng 3200/4200, dữ liệu synthetic đã xóa) cho cùng kết quả. 4. PASS — harness `.test-build/codex-qa-fixture/run.ps1`: 12/12 kịch bản trên cả hai bản script (SHA 19C94034… và 406118BB…). 5. PASS — `turbo run lint typecheck test build --force --env-mode=loose` 8/8, 0 cached (193 unit test); project/workspace/realtime integration PASS; Prettier `--end-of-line auto` (source và docs) PASS. 6. Codex vòng 2: `QA: PASS`, `REVIEW: APPROVED`, không finding. Change audit: exit 2 ở cả hai vòng do `AGENTS.md`, `CLAUDE.md`, `scripts/codex-qa.ps1`, `apps/api/test/registration.test.ts` bị sửa trong lúc chạy bởi tài khoản `ADMIN\Admin` (không phải sandbox Codex; log Codex không có thao tác ghi). Không hoàn tác. Vòng 3 (theo yêu cầu owner, khi cây làm việc đã yên): `QA: PASS`, `REVIEW: APPROVED`, không finding, fixture 12/12 trên script SHA `AC62FAF0…`, browser 2/2, gate không cache 8/8; change audit: không thay đổi, `Unauthorized changes: none`, exit 0.

Giới hạn: `pnpm format:check` nguyên bản FAIL trên checkout Windows do CRLF (87–89 file, kể cả file không đụng tới). `apps/web/.next` và `apps/web/.test-build/next` do sandbox Codex sở hữu, nên build và test thường phải dùng `NEXT_BUILD_DIR` mới. Phiên Playwright khác (`ablation`) dùng chung cổng 3100/4100.
