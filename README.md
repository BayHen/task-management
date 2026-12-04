# TaskFlow

**Không gian quản lý dự án, công việc và cộng tác cho đội nhóm.**

TaskFlow kết nối kế hoạch dự án, công việc hằng ngày và tiến độ thực hiện trong một ứng dụng. Hệ thống hỗ trợ nhiều workspace, phân quyền theo vai trò, dự án riêng tư và giao diện tiếng Việt/tiếng Anh với chế độ sáng/tối.

[Bắt đầu](#bắt-đầu) · [Tính năng](#tính-năng) · [Kiến trúc](#kiến-trúc) · [Kiểm thử](#kiểm-thử) · [Tài liệu](#tài-liệu)

> **Trạng thái phát triển:** Đã triển khai các nhóm chức năng Phase 1–4 và phần dashboard, phân tích dự án, workload/capacity của Phase 5. Reports, nhập/xuất XLSX/CSV, global search mở rộng và phần production hardening còn lại chưa hoàn tất. Repository chưa được phê duyệt để triển khai production.

## Tính năng

| Nhóm chức năng              | Khả năng hiện có                                                                                                                             |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Tài khoản & phiên đăng nhập | Đăng ký, đăng nhập, khôi phục mật khẩu, refresh token rotation, phát hiện replay và thu hồi phiên                                            |
| Workspace & thành viên      | Quản lý workspace, lời mời, chuyển quyền sở hữu; các vai trò Owner, Manager, Member, Viewer                                                  |
| Dự án                       | Dự án trong workspace hoặc riêng tư, thành viên dự án, milestone, lưu trữ và khôi phục                                                       |
| Công việc                   | Nhiều người phụ trách, công việc con, checklist, nhãn, trạng thái tùy chỉnh, ước tính effort và quan hệ phụ thuộc                            |
| Chế độ xem                  | Danh sách, bảng công việc, Kanban, lịch, Gantt và My Tasks với cấu hình chế độ xem đã lưu                                                    |
| Cộng tác                    | Bình luận, trả lời, nhắc tên, lịch sử hoạt động, attachment riêng tư và cập nhật qua Socket.IO                                               |
| Thông báo & tự động hóa     | Trung tâm thông báo trong ứng dụng, công việc lặp lại, BullMQ workers và transactional outbox                                                |
| Phân tích                   | Dashboard từ dữ liệu được cấp quyền, tiến độ dự án, phân bố trạng thái/ưu tiên, xu hướng hoàn thành và workload/capacity cho vai trò quản lý |

Các chỉ số được tổng hợp trên server theo phạm vi truy cập của người dùng. Bộ lọc analytics sử dụng ngày đến hạn theo giờ Việt Nam; xu hướng hoàn thành dựa trên thời điểm hoàn thành đã lưu. Workload không phải điểm đánh giá năng suất nhân viên.

## Kiến trúc

TaskFlow sử dụng **modular monolith** trong monorepo pnpm/Turborepo, chia ứng dụng web và API thành các package riêng.

| Thành phần                     | Công nghệ                                        |
| ------------------------------ | ------------------------------------------------ |
| Web                            | Next.js 16, React 19, TypeScript, Tailwind CSS 4 |
| Trạng thái & dữ liệu giao diện | TanStack Query, Zustand, React Hook Form, Zod    |
| Biểu đồ                        | Recharts                                         |
| API                            | NestJS 11, Prisma 6, Zod                         |
| Dữ liệu                        | PostgreSQL 17                                    |
| Hàng đợi & realtime            | Redis 7, BullMQ, Socket.IO                       |
| Kiểm thử & chất lượng mã       | Vitest, Playwright, ESLint, Prettier             |
| Môi trường phát triển & CI     | Docker Compose, GitHub Actions                   |

```text
task-management/
├── apps/
│   ├── web/                  # Giao diện Next.js
│   └── api/
│       ├── src/              # REST API, phân quyền và background workers
│       ├── prisma/           # Schema và SQL migrations
│       └── test/             # Unit và integration tests
├── tests/browser/            # Kiểm thử Chromium bằng Playwright
├── docs/                     # Yêu cầu, kiến trúc và tài liệu kỹ thuật
├── .github/workflows/        # CI
├── compose.yaml              # PostgreSQL và Redis cho local development
└── turbo.json                # Pipeline monorepo
```

## Bắt đầu

### Yêu cầu

- **Node.js 24.x** và **pnpm 11.25.0** có trong `PATH`.
- **Docker** với Compose và Linux engine đang hoạt động.
- Các cổng `3000`, `4000`, `55432`, `56379` còn trống.

Các ví dụ dưới đây sử dụng **PowerShell**. Mở terminal mới dành cho development và chuyển vào thư mục dự án:

```powershell
Set-Location D:\task-management
```

### 1. Cấu hình môi trường

```powershell
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
node -e "console.log(require('node:crypto').randomBytes(48).toString('hex'))"
```

Nếu mới tạo `.env`, thay `JWT_SECRET` bằng chuỗi vừa tạo và giữ `NODE_ENV=development`. Nếu đã cấu hình trước đó, tiếp tục sử dụng `.env` hiện có. Các giá trị kết nối local trong `.env.example` dùng được với Compose đi kèm. Không đưa `.env` hoặc thông tin xác thực thật vào Git.

### 2. Cài đặt và khởi tạo database

```powershell
pnpm install --frozen-lockfile
docker compose up -d --wait
pnpm db:generate
pnpm db:migrate
```

`db:migrate` áp dụng các migration hiện có bằng Prisma Migrate Deploy. Kiểm tra `DATABASE_URL` trước khi chạy; không reset database để nâng cấp schema.

### 3. Khởi chạy chế độ dev

```powershell
$env:NODE_ENV = "development"
pnpm dev
```

| Địa chỉ                                                                   | Mục đích                                            |
| ------------------------------------------------------------------------- | --------------------------------------------------- |
| [localhost:3000/register](http://localhost:3000/register)                 | Tạo tài khoản và workspace đầu tiên                 |
| [localhost:3000](http://localhost:3000)                                   | Ứng dụng web                                        |
| [localhost:4000/api](http://localhost:4000/api)                           | REST API                                            |
| [localhost:4000/api/docs](http://localhost:4000/api/docs)                 | OpenAPI/Swagger, ngoài môi trường production        |
| [localhost:4000/api/health](http://localhost:4000/api/health)             | Kiểm tra API và kết nối database                    |
| [localhost:4000/api/health/ready](http://localhost:4000/api/health/ready) | Kiểm tra database và trạng thái notification worker |

Giữ terminal này mở. `pnpm dev` chạy đồng thời web và API qua Turborepo, đồng thời theo dõi thay đổi mã nguồn. Mở trang đăng ký để tạo tài khoản lần đầu; những lần sau có thể truy cập `/login`.

Compose chỉ khởi chạy PostgreSQL và Redis. Khi Redis hoặc worker chưa sẵn sàng, readiness có thể trả về `503` trong khi API vẫn hoạt động; các sự kiện outbox đang chờ được giữ lại.

### Những lần chạy dev tiếp theo

Sau khi đã hoàn tất cấu hình ban đầu:

```powershell
Set-Location D:\task-management
docker compose up -d --wait
$env:NODE_ENV = "development"
pnpm dev
```

Khi cập nhật repository có thay đổi dependency hoặc schema, chạy lại `pnpm install --frozen-lockfile`, `pnpm db:generate` và `pnpm db:migrate` trước khi khởi động dev.

### Dừng môi trường dev

Nhấn `Ctrl+C` trong terminal chạy `pnpm dev` để dừng web và API. Nếu muốn dừng cả PostgreSQL và Redis:

```powershell
docker compose stop
```

Lệnh này giữ lại dữ liệu trong các Docker volume để sử dụng ở lần chạy tiếp theo.

## Cấu hình

API và Prisma CLI đọc `.env` ở thư mục gốc qua cấu hình hiện có; biến môi trường đã đặt trong shell được ưu tiên. Khi cần thay URL API mặc định của web, đặt `NEXT_PUBLIC_API_URL` trong `apps/web/.env.local` hoặc shell trước khi chạy/build: Next.js không tự nạp `.env` ở gốc monorepo.

| Biến                                                                                | Ý nghĩa                                                                                 |
| ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `NODE_ENV`                                                                          | Môi trường `development`, `test` hoặc `production`                                      |
| `PORT`                                                                              | Cổng API; mặc định `4000`                                                               |
| `WEB_ORIGIN`                                                                        | Origin chính xác của web, dùng cho CORS và kiểm tra origin                              |
| `DATABASE_URL`                                                                      | Kết nối PostgreSQL                                                                      |
| `REDIS_URL`                                                                         | Kết nối Redis cho hàng đợi và workers                                                   |
| `JWT_SECRET`                                                                        | Secret ngẫu nhiên, ít nhất 32 ký tự; giá trị mẫu bị từ chối                             |
| `NEXT_PUBLIC_API_URL`                                                               | URL API cho trình duyệt; mặc định `http://localhost:4000/api`                           |
| `RESEND_API_KEY`, `EMAIL_FROM`                                                      | Cấu hình email tùy chọn; phải cung cấp cả hai                                           |
| `STORAGE_DIR`                                                                       | Thư mục attachment riêng tư; mặc định `.private-uploads` dưới working directory của API |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | Nhóm cấu hình tùy chọn cho S3-compatible storage; phải cung cấp đầy đủ                  |

Email chỉ khả dụng khi có cấu hình hợp lệ. Adapter Zalo hiện chưa được kết nối vào luồng gửi thực tế. Có adapter hoặc test với mock không đồng nghĩa đã xác minh tích hợp live.

Trong production, `WEB_ORIGIN` và S3 endpoint (nếu sử dụng) phải dùng HTTPS. Web và API cần cùng site để refresh cookie `SameSite=Strict` hoạt động đúng.

## Kiểm thử

### Kiểm tra mã nguồn

```powershell
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

Chạy `pnpm validate` để thực hiện lần lượt cả bốn bước.

| Lệnh bổ sung                           | Mục đích                               |
| -------------------------------------- | -------------------------------------- |
| `pnpm format:check`                    | Kiểm tra định dạng toàn repository     |
| `pnpm audit --prod --audit-level high` | Kiểm tra lỗ hổng dependency production |
| `docker compose config --quiet`        | Kiểm tra cấu hình Compose              |

<details>
<summary><strong>Integration tests — PostgreSQL và Redis thật</strong></summary>

Sử dụng database riêng có tên kết thúc bằng `_test` và Redis database riêng. Chạy trong terminal dành cho kiểm thử để tránh dùng cấu hình test cho phiên phát triển.

```powershell
# Tạo database một lần; bỏ qua nếu đã tồn tại.
docker compose exec -T postgres createdb -U taskflow taskflow_test

$env:NODE_ENV = "test"
$env:DATABASE_URL = "postgresql://taskflow:taskflow_local_only@localhost:55432/taskflow_test?schema=public"
$env:REDIS_URL = "redis://localhost:56379/13"

pnpm db:migrate
pnpm test:integration
```

Suite kiểm tra API/database, phiên đăng nhập, phân quyền, cô lập workspace/dự án, công việc, cộng tác, notification workers, recurring tasks và analytics. Các runner dùng fixture riêng và dọn dữ liệu do mình tạo; không chạy trên database người dùng hoặc production.

</details>

<details>
<summary><strong>Browser tests — Chromium và Playwright</strong></summary>

Playwright tự khởi chạy web ở cổng `3100` và API ở `4100`, mặc định sử dụng database `taskflow_browser_test` cùng Redis database `14`. Chuẩn bị schema trong terminal test riêng:

```powershell
# Bỏ qua bước tạo database nếu đã tồn tại.
docker compose exec -T postgres createdb -U taskflow taskflow_browser_test
$env:DATABASE_URL = "postgresql://taskflow:taskflow_local_only@localhost:55432/taskflow_browser_test?schema=public"
pnpm db:migrate

pnpm exec playwright install chromium
pnpm test:browser
```

Có thể đặt `PHASE4_DATABASE_URL` để thay database của browser suite; database thay thế cũng phải có hậu tố `_test` và được migrate trước. Kết quả, screenshot và trace được lưu trong `.test-build/`.

</details>

Workflow [CI](.github/workflows/ci.yml) hiện chạy frozen install, Prisma generation/migrations, formatting, lint, typecheck, unit tests, build và integration tests với PostgreSQL/Redis. Kết quả chạy local không thay thế bằng chứng hosted CI.

## Bảo mật & vận hành

- Mật khẩu được băm bằng Argon2id. Refresh token dùng cookie HttpOnly; phiên đăng nhập có rotation, phát hiện replay và cơ chế thu hồi phía server.
- Truy cập tài nguyên dựa trên membership hiện tại, vai trò và phạm vi workspace/dự án; dự án riêng tư được kiểm tra ở cả truy vấn danh sách và số liệu tổng hợp.
- Attachment nằm ngoài thư mục public và được truy cập qua API có kiểm tra quyền. Khi dùng local storage, cần lưu bền vững thư mục attachment cùng với database.
- Cookie coordination giữa các tab cần Web Locks trong secure context (`HTTPS` hoặc `localhost`). Bearer token không được lưu bền vững hoặc broadcast giữa các tab.
- Cổng PostgreSQL/Redis trong Compose được bind vào loopback. Thông tin xác thực đi kèm chỉ dành cho phát triển local.

Trước production, cần hoàn tất các hạng mục hardening còn lại, cấu hình HTTPS, proxy và secrets, lưu trữ bền vững, giám sát, backup/restore và xác minh container/CI cùng các provider thực tế. Compose hiện tại chưa phải bộ triển khai production đầy đủ.

## Tài liệu

| Tài liệu                               | Nội dung                                   |
| -------------------------------------- | ------------------------------------------ |
| [PRD](docs/PRD.md)                     | Yêu cầu sản phẩm và tiêu chí nghiệm thu    |
| [Architecture](docs/ARCHITECTURE.md)   | Kiến trúc, ranh giới tin cậy và phân quyền |
| [Database](docs/DATABASE.md)           | Mô hình dữ liệu, ràng buộc và migration    |
| [API](docs/API.md)                     | Tài liệu API trong repository              |
| [Roadmap](docs/ROADMAP.md)             | Các giai đoạn triển khai                   |
| [Design system](docs/DESIGN_SYSTEM.md) | Token giao diện và quy ước tương tác       |
| [Engineering guidelines](AGENTS.md)    | Quy tắc phát triển, bảo mật và xác minh    |

Các tài liệu theo giai đoạn có thể chưa phản ánh toàn bộ thay đổi mới. Khi cần đối chiếu hành vi hiện tại, xem source, Prisma migrations và các test tương ứng.
