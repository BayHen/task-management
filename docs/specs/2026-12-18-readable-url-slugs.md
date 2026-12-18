# URL dễ đọc bằng slug cho workspace và dự án

Cỡ: lớn — Trạng thái: xong, chờ owner commit (owner duyệt 2026-12-18; codex-qa final PASS 2026-12-18)

Lý do "lớn": đổi schema (migration + backfill dữ liệu hiện có), thêm API tra cứu có kiểm quyền, sửa cả `apps/api` và `apps/web`.

## Mục tiêu

Thay URL `/workspaces/<uuid>/projects/<uuid>?view=board` bằng `/w/<workspace-slug>/p/<project-slug>?view=board`. Link cũ dạng UUID vẫn mở được.

## Phạm vi và phần không làm

Làm:

- Thêm cột `slug` cho `Workspace` (duy nhất toàn hệ thống) và `Project` (duy nhất trong workspace), backfill cho dữ liệu hiện có.
- Sinh slug khi tạo workspace/dự án: bỏ dấu tiếng Việt, chữ thường, `-` thay khoảng trắng, tối đa 48 ký tự, trùng thì thêm hậu tố `-2`, `-3`…
- Một endpoint API đổi slug → id, kiểm quyền qua `PermissionService`.
- Route web mới `/w/[workspaceSlug]/...`, `/w/[workspaceSlug]/p/[projectSlug]/...` cho mọi trang hiện nằm dưới `/workspaces/[workspaceId]`.
- Route cũ `/workspaces/<uuid>/...` chuyển hướng (redirect) sang route slug tương ứng.
- Mọi link điều hướng trong web dùng slug.

Không làm:

- API REST giữ nguyên tham số UUID; chỉ URL trên trình duyệt đổi.
- Task giữ UUID: `/w/<ws>/p/<proj>/tasks/<task-uuid>`.
- Đổi tên workspace/dự án không đổi slug (giữ link đã chia sẻ). Chưa có UI sửa slug.

## Tiêu chí nghiệm thu

1. Sau migration, mọi `Workspace` và `Project` hiện có đều có `slug` khác rỗng, đúng ràng buộc duy nhất; migration không xoá hay sửa cột khác.
2. Tạo workspace "Lucky Seven's workspace" → slug `lucky-sevens-workspace`; tạo dự án "STG Final Acceptance" hai lần trong cùng workspace → `stg-final-acceptance` và `stg-final-acceptance-2`; tên "Dự án Đổi mới" → `du-an-doi-moi`.
3. Endpoint resolve trả id cho thành viên có quyền; trả **cùng một** 404 cho slug không tồn tại, workspace không phải thành viên, và dự án private không được xem (không lộ sự tồn tại).
4. Mở `/w/<ws>/p/<proj>?view=board` hiển thị đúng bảng của dự án; điều hướng trong sidebar, tìm kiếm, thông báo, báo cáo đều sinh URL dạng slug.
5. Mở link cũ `/workspaces/<uuid>/projects/<uuid>?view=board` → redirect sang URL slug, giữ query string.
6. Đổi tên dự án → URL cũ (slug cũ) vẫn mở được.
7. `pnpm validate`, integration test và browser test liên quan PASS; có test mới cho sinh slug, resolve có kiểm quyền và redirect.

## Cách làm

0. (Cập nhật khi làm) Slug do Postgres sinh bằng trigger `BEFORE INSERT` (hàm `taskflow_next_slug`, khoá advisory theo workspace) nên mọi đường tạo workspace/dự án và fixture test không phải sửa; API không có `slugify` riêng. Resolve làm ở web: slug workspace từ danh sách membership của chính người dùng, slug dự án từ `GET /workspaces/:wid/projects/slugs` (lọc bằng `PermissionService.projectWhere`). Bản nháp SQL: `apps/api/prisma/migrations/20261218120000_readable_slugs/migration.sql`.
1. Migration mới (phương án ban đầu, thay bằng bước 0): thêm `slug` nullable → backfill bằng SQL (unaccent/translate + hậu tố khi trùng) → `NOT NULL` + unique (`Workspace.slug`, `Project(workspaceId, slug)`). Không reset DB.
2. API: hàm `slugify` + sinh slug duy nhất trong transaction tạo workspace/dự án (retry khi trùng unique). Endpoint `GET /resolve?workspace=<slug>&project=<slug>` dùng `PermissionService` như các endpoint đọc dự án hiện có. Endpoint trả thêm `slug` trong response workspace/project để web dựng link.
3. Web: chuyển các trang `app/workspaces/[workspaceId]/**` sang `app/w/[workspaceSlug]/**`; trang resolve slug → id rồi render component hiện có với id (component không đổi props). Gom việc dựng URL vào một helper trong `lib` thay cho ~76 chỗ nối chuỗi `/workspaces/${…}` (chỉ những chỗ là link trang, không đụng chỗ gọi API).
4. Route cũ: page/middleware ở `app/workspaces/[workspaceId]/**` gọi API lấy slug theo id rồi redirect.

## Rủi ro

- Backfill trên dữ liệu thật: tên trùng, tên toàn ký tự đặc biệt (fallback `workspace`/`project`). Cần chạy thử trên bản sao `_test` trước; triển khai STG cần owner duyệt riêng.
- Lộ thông tin qua slug: slug workspace duy nhất toàn hệ thống nên có thể dò tên; giảm thiểu bằng 404 đồng nhất (tiêu chí 3). Tên workspace hiện ra trên URL khi chia sẻ link.
- Thêm một request resolve mỗi lần vào trang → cache qua React Query.
- Sửa ~22 file web dựng link: dễ sót link; browser test phải phủ các điểm điều hướng chính.
- Race: dự án bị xoá/thu hồi quyền giữa lúc resolve và lúc tải dữ liệu → các API hiện có vẫn kiểm quyền theo id nên không lộ dữ liệu.

## Kết quả

Kết quả cuối (gate final `codex-qa`, exit 0: QA PASS, REVIEW APPROVED, không finding, change audit sạch):

| Tiêu chí                      | Kết quả | Bằng chứng                                                                                                                          |
| ----------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| 1 Backfill                    | PASS    | 4 migration áp DEV + `taskflow_test`, drift PASS; probe backfill trong ROLLBACK PASS                                                |
| 2 Sinh slug                   | PASS    | `project.integration.ts`: tiếng Việt, trùng, rỗng, 80 ký tự, trùng tên dài (48 / 46+`-2`), 3 insert đồng thời                       |
| 3 404 đồng nhất               | PASS    | Integration: outsider và workspace lạ → 404, member không thấy dự án private; browser: slug lạ/sai dạng → "missing"                 |
| 4 URL slug khi điều hướng     | PASS    | Browser URL sweep + profile/reports/sidebar-projects/kanban                                                                         |
| 5 Redirect link cũ, giữ query | PASS    | Browser URL sweep có `?view=board`                                                                                                  |
| 6 Đổi tên giữ slug            | PASS    | Integration `update name`                                                                                                           |
| 7 Checks                      | PASS    | lint, typecheck, test, build, integration PASS; browser 24 + 2 chạy lại riêng (429 giới hạn đăng ký) + Google synthetic 1 = 27 PASS |

Lịch sử các lần chạy:
Lần chạy 2 (sau khi owner chép migration): `prisma migrate deploy` PASS trên DEV `/taskflow` (áp cả `20261218090000_task_create_idempotency` đang chờ) và `taskflow_test`; drift (`migrate diff --exit-code`) PASS; integration FAIL ngay ở `email.integration`: trigger dùng chung đọc `NEW."workspaceId"` trong một `CASE` nên mọi insert `Workspace` lỗi P2022. Bản sửa (IF tách nhánh) đã thử đúng trong transaction ROLLBACK trên `taskflow_test`; bản nháp migration bổ sung: `apps/api/prisma/migrations/20261218130000_fix_slug_trigger/migration.sql`. Backfill dữ liệu cũ không bị ảnh hưởng (gọi thẳng `taskflow_next_slug`).

Lần chạy 3 (sau migration `20261218130000_fix_slug_trigger`): migrate DEV + `taskflow_test` PASS, drift PASS; `pnpm test:integration` PASS (toàn bộ); browser 24 PASS + 2 FAIL do 429 giới hạn đăng ký (chạy lại riêng: 2 PASS) + Google synthetic 1 PASS.

`codex-qa` vòng 1 (final): QA FAIL, REVIEW CHANGES REQUIRED, exit 2 (change audit: `.claude/settings.json` đổi lúc 23:14 trong khi chạy; log Codex không nhắc file này, trùng phiên "disableAutoMode configuration" của owner; không hoàn tác). Finding và xử lý:

- P1 `ProjectService.slugs` đọc membership rồi query riêng → sửa: một câu SQL dùng `projectVisibilitySql` (membership/role đọc trong cùng câu lệnh). Integration `project` PASS lại.
- P2 slug route sai dạng (`/w/BAD/settings`) rơi về workspace đang chọn → sửa: nhận mọi segment, không khớp slug thì "missing". Unit + browser `invitation-auth` (thêm 2 đường dẫn) PASS.
- P2 hậu tố làm slug vượt 48 ký tự → chờ owner: nháp `apps/api/prisma/migrations/20261218140000_slug_suffix_length/migration.sql` (đã thử đúng trong ROLLBACK, kết quả 48 ký tự). Slug đã lưu giữ nguyên.

`codex-qa` vòng 2 (targeted): QA FAIL, CHANGES REQUIRED, change audit sạch. P1 và P2 route đã chấp nhận. Còn:

- P2 backfill của migration đầu vẫn có thể ghi slug 50 ký tự khi deploy lên DB có tên dài trùng → nháp `apps/api/prisma/migrations/20261218150000_slug_backfill_length/migration.sql` cấp lại slug > 48 (thử đúng trong ROLLBACK: 48 và 46+`-2`). DEV và `taskflow_test` hiện có 0 slug > 48.
- P2 dự án mới tạo giữ link UUID → phản biện: form tạo `await invalidateQueries(["projects", wid])`, gồm cả key `["projects", wid, "slugs"]`, trước khi đóng dialog; chỉ dự án người khác tạo (realtime) có thể đi qua một lần redirect.

Sau migration `20261218150000_slug_backfill_length`: migrate DEV + `taskflow_test` PASS, drift PASS, integration PASS.

`codex-qa` vòng 3 (targeted): QA PASS, REVIEW APPROVED, không finding, exit 0.

`codex-qa` gate final: **QA FAIL, REVIEW APPROVED, không finding**, change audit sạch, exit 1. QA FAIL chỉ vì: `pnpm typecheck`/`pnpm build` web FAIL do cache `apps/web/.next/dev/types` cũ (thuộc user `CodexSandboxOnline`); `pnpm test:browser` 24 PASS + 2 FAIL do 429 giới hạn đăng ký, chạy lại riêng 2/2 PASS, Google synthetic 1/1 PASS. Theo CLAUDE.md đây **chưa phải QA PASS**: cần xoá cache bằng quyền admin rồi chạy lại gate final.

Giới hạn:

- 3 file route cũ không xoá được (Access denied): `app/workspaces/[workspaceId]/{members/[userId],projects/[projectId]/analytics,reports}/page.tsx`. Chúng không lộ dữ liệu vì shell chặn mọi đường dẫn id cũ và redirect, nhưng nên xoá.
- Link dựng khi bảng slug dự án chưa có (vừa tạo dự án) đi qua đường dẫn id rồi redirect một lần.

Gate final chạy lại (sau khi owner xoá `.next/dev/types`): QA PASS, REVIEW APPROVED, không finding, exit 0. 3 file route cũ vẫn không xoá được (thuộc user `CodexSandboxOffline`).
