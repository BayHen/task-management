# Xóa vĩnh viễn project: người tạo phải còn quyền quản lý (F2)

Cỡ: lớn — Trạng thái: xong (owner duyệt 2026-12-18)

Lý do "lớn": thay đổi phân quyền thao tác phá hủy dữ liệu; sửa thêm script cổng QA.

## Mục tiêu

1. Xóa vĩnh viễn project (`POST /workspaces/:wid/projects/:pid/purge`) chỉ được phép khi người gọi **vừa là người tạo gốc** (actor của `project.created`) **vừa còn quyền quản lý hiện tại**: Workspace OWNER/MANAGER, hoặc Project Owner không phải VIEWER. Danh tính người tạo trong lịch sử không đủ để có quyền phá hủy.
2. Sửa lỗi change audit của `codex-qa` do `next build` sinh lại `apps/web/next-env.d.ts`, không nới lỏng kiểm tra.

## Phạm vi và phần không làm

- `apps/api/src/permission.service.ts`: thêm `canPurge(membership, project, creatorId)` làm quy tắc duy nhất.
- `apps/api/src/project.service.ts`: `purge()` và `canDelete` trong `get()` cùng gọi `canPurge`. Giữ nguyên khóa `lockProject`, kiểm tra version, xác nhận tên, dọn attachment/notification/outbox, audit `project.deleted`.
- `apps/api/test/project.integration.ts`: thêm test hồi quy.
- `scripts/codex-qa.ps1` (đang có thay đổi chưa commit của owner — giữ nguyên phần đó): khôi phục file sinh tự động `apps/web/next-env.d.ts` về đúng byte trước lần chạy.
- Web không đổi: `sidebar-projects.tsx` chỉ dùng `canDelete` từ API, nên tự nhất quán.
- Không đổi schema/migration, không đổi luật tạo/chuyển project, không đổi F1.

## Tiêu chí nghiệm thu

Người tạo = user tạo project khi đang là MANAGER (user test riêng).

1. **Chuyển quyền sở hữu:** sau khi người tạo chuyển project cho người khác và vẫn là MANAGER → `canDelete=true`; sau khi bị hạ xuống MEMBER (không còn là Project Owner) → `canDelete=false`, purge 403, project còn nguyên.
2. **Hạ quyền nhưng vẫn là Project Owner:** người tạo là MEMBER và vẫn là Project Owner → `canDelete=true`.
3. **VIEWER:** người tạo bị hạ xuống VIEWER → `canDelete=false`, purge 403.
4. **Bị xóa khỏi workspace:** purge 404, project còn nguyên.
5. **Xóa hợp lệ:** người tạo là MEMBER + Project Owner purge thành công (201), project bị xóa.
6. Các khẳng định cũ vẫn PASS: Workspace OWNER không phải người tạo bị 403, sai tên 400, sai version 409, replay 404, dọn attachment khi storage lỗi.
7. Chạy `codex-qa` mà `next build` sinh lại `next-env.d.ts` thì change audit không còn báo vi phạm; file trở về đúng byte cũ và được ghi rõ trong output. Mọi thay đổi khác ngoài đường dẫn test vẫn là vi phạm (exit 2).
8. `project.integration` cùng các suite integration liên quan, `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build` PASS; Codex QA final: `QA: PASS`, `REVIEW: APPROVED`, change audit sạch.

## Cách làm

- `canPurge`: `creatorId === m.userId && m.role !== "VIEWER" && (m.role === "OWNER" || m.role === "MANAGER" || project.ownerId === m.userId)`.
- `purge()`: thay điều kiện `membership.role === "VIEWER" || creation?.actorId !== uid` bằng `!canPurge(...)` → 403.
- `codex-qa.ps1`: danh sách `$GeneratedFiles = @('apps/web/next-env.d.ts')`; đọc byte trước khi chạy Codex, sau khi chạy nếu khác thì ghi lại byte cũ và in `Restored generated files: ...`, rồi mới chụp trạng thái để audit. File này luôn bị trả về nguyên trạng nên không có thay đổi nào lọt qua.

## Rủi ro

- Người tạo đã mất quyền quản lý sẽ không xóa được project nữa (đúng chủ đích); cần Workspace OWNER/MANAGER chuyển lại quyền hoặc dùng archive.
- Nếu Codex cố ý sửa `next-env.d.ts`, thay đổi đó bị hoàn tác chứ không được báo là vi phạm; chấp nhận vì file do Next.js sinh và không chứa logic.

## Kết quả

1–5. PASS — block test mới trong `project.integration.ts` (user `creator` riêng). Trên code cũ test FAIL tại "Transferred ownership plus demotion removes purge authority"; trên code mới PASS. 6. PASS — các khẳng định purge cũ trong cùng suite vẫn PASS. 7. PASS — tự kiểm bằng `CODEX_BIN` giả: chỉ đổi `next-env.d.ts` → khôi phục đúng byte, audit sạch; thêm file nguồn → `UNAUTHORIZED CHANGES`, exit 2. Codex phát hiện so sánh Base64 dùng `-ne` (không phân biệt hoa/thường, P2) → đổi `-cne`, kiểm lại với thay đổi chỉ khác hoa/thường → khôi phục đúng. 8. PASS — `pnpm lint`, `pnpm typecheck`, `pnpm test` (133 API + 60 web) PASS; Codex final (sau 1 vòng sửa): `QA: PASS`, `REVIEW: APPROVED`, không finding; project/workspace/task/realtime integration và `pnpm build` PASS; change audit sạch.

Giới hạn: chưa có test đồng thời purge/hạ quyền (cả hai cùng khóa dòng `Workspace` nên tuần tự); script `codex-qa.ps1` được Codex review tĩnh, không tự chạy.
