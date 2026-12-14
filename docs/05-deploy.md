# 🚀 05. Hướng Dẫn Deploy Production (Neon + Render + Vercel + Google Sign-In)

> **Nguyên tắc bảo mật bắt buộc:** **KHÔNG** commit file `.env` hay bất kỳ secret thật nào (`DATABASE_URL`, `GEMINI_API_KEY`, `JWT_SECRET`, `GOOGLE_CLIENT_ID`) lên GitHub. Toàn bộ secret chỉ nhập trực tiếp trên dashboard của Neon, Google Cloud Console, Render và Vercel.

---

## Chạy preflight trước khi push

Chạy từ gốc repo hoặc worktree sau khi cài dependency cho `server` (gồm `requirements-dev.txt`), `client` và `e2e`. Chế độ E2E cần Chromium của Playwright.

```bash
tools/preflight.sh --fast   # Ruff, pytest, test frontend, build tạm và Gitleaks
tools/preflight.sh --e2e    # Thêm Playwright với backend SQLite tạm và Vite preview
```

Khi máy có Gitleaks, preflight quét cả thay đổi đã stage lẫn commit local chưa có trên các nhánh `origin` đã fetch. CI quét các commit của PR. Nếu Playwright lỗi, mở `e2e/playwright-report/index.html` hoặc xem trace trong `e2e/test-results/`. CI còn kiểm tra PostgreSQL và Docker.

---

## 1. Tạo Database trên Neon Postgres

- [ ] Đăng nhập [Neon Console](https://console.neon.tech) → **New Project**.
- [ ] Đặt tên project (ví dụ `saigon-guide-db`), chọn Postgres **16**, chọn Region **AWS US West 2 (Oregon) `us-west-2`**, cùng vùng với Render (`render.yaml`: `region: oregon`).
  - Lý do (đo T-214, 10/12/2026): Render Oregon ↔ Neon Singapore tốn ~200 ms **mỗi** câu SQL, cộng lại thêm khoảng **+1 s mỗi request** có DB (`/health/ready` 1,45 s so với `/health` 0,35–0,75 s; `POST /trips/` 5,1 s). Cùng vùng thì mỗi câu SQL còn vài ms.
  - Không chuyển Render sang Singapore: Gemini có thể trả `400 FAILED_PRECONDITION` theo vùng (ghi chú ở `render.yaml`).
- [ ] Trong hộp **Connect**, bật tùy chọn **Connection pooling** và sao chép chuỗi kết nối (có hậu tố `-pooler`):
  ```text
  postgresql://USER:PASS@ep-xxx-pooler.ap-southeast-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require
  ```
- [ ] Giữ chuỗi này để dán vào biến `DATABASE_URL` ở bước Render.

---

## 2. Tạo Google OAuth Client ID (Google Identity Services)

Backend xác thực ID token trả về từ nút **Google Sign-In (GIS)**, nên chỉ cần **Authorized JavaScript origins** (không cần điền *Authorized redirect URIs*).

- [ ] Mở [Google Cloud Console](https://console.cloud.google.com) → chọn/tạo project → **APIs & Services → OAuth consent screen** (hoặc **Google Auth Platform → Branding / Audience**).
- [ ] Chọn User Type **External**, điền tên ứng dụng & email hỗ trợ, để Publishing status ở chế độ **Testing**.
- [ ] Tại mục **Test users**, bấm **Add users** và thêm các email Gmail sẽ dùng để kiểm thử đăng nhập.
- [ ] Vào **APIs & Services → Credentials → Create Credentials → OAuth client ID** → Application type: **Web application**.
- [ ] Trong **Authorized JavaScript origins**, thêm (không có dấu `/` ở cuối):
  - `http://localhost` *(Google Identity Services yêu cầu thêm cả origin không cổng song song với origin có cổng khi test local)*
  - `http://localhost:5173`
  - `https://<ten-app>.vercel.app` *(có thể thêm ngay nếu đã chọn tên, hoặc bổ sung sau bước 4)*
- [ ] Lưu lại **Client ID** (`xxxxx.apps.googleusercontent.com`) để nhập cho cả `GOOGLE_CLIENT_ID` (Render) và `VITE_GOOGLE_CLIENT_ID` (Vercel).

> **Lưu ý local:** Khi chạy dev ở máy, luôn truy cập trình duyệt bằng `http://localhost:5173`. Google phân biệt `localhost` với `127.0.0.1` và tài liệu GIS khuyến nghị `http://localhost` + `http://localhost:<port>`; mở bằng `127.0.0.1` dễ gặp lỗi `origin_mismatch`.

---

## 3. Deploy Backend lên Render bằng Blueprint (`render.yaml`)

> **Thứ tự:** Render đọc `render.yaml` từ nhánh `main`, nên chỉ làm bước này **sau khi PR thêm `render.yaml` đã merge**. Bước 1 và 2 làm trước được.

- [ ] Mở [Render Dashboard](https://dashboard.render.com) → **New + → Blueprint**.
- [ ] Kết nối GitHub và chọn repository này (nhánh `main`). Render sẽ tự đọc file [`render.yaml`](../render.yaml) ở gốc repo (`saigon-guide-api`, runtime Docker, region Oregon, `autoDeployTrigger: "off"` — deploy do GitHub Actions gọi deploy hook).
- [ ] Nhập các biến môi trường `sync: false` được Render hỏi trên giao diện:
  - `DATABASE_URL`: chuỗi pooled Neon từ bước 1.
  - `AI_PROVIDER` (`openai_compatible`), `AI_BASE_URL`, `AI_API_KEY`, `AI_MODEL`, `AI_FALLBACK_MODELS` *(AI chính GPT / OpenAI-compatible; có `AI_DAILY_TOKEN_BUDGET=3000000` và `AI_MAX_COST_PER_CALL=0` bảo vệ chi phí)*.
  - `GEMINI_API_KEY`: API key Gemini từ Google AI Studio *(AI dự phòng khi provider chính lỗi hoặc hết hạn mức)*.
  - `GOOGLE_CLIENT_ID`: Client ID từ bước 2.
  - `CORS_ORIGINS`: tạm đặt `http://localhost:5173` (sẽ cập nhật domain Vercel ở bước 5).
- [ ] Để cấp quyền CRM, mở **saigon-guide-api → Environment** trên Render, đặt `ADMIN_EMAILS` thành danh sách email quản trị cách nhau bằng dấu phẩy, lưu và triển khai lại backend. Chỉ tài khoản đang hoạt động với email hiện tại đã xác minh trong danh sách mới có quyền. Để trống biến này để tắt quyền quản trị.
- [ ] Biến `JWT_SECRET` được Render tự sinh ngẫu nhiên (`generateValue: true`); `APP_ENV=production` đã cài sẵn.
- [ ] Bấm **Apply** → chờ build hoàn tất và kiểm tra `GET https://<service>.onrender.com/health` trả HTTP `200`.

---

## 4. Deploy Frontend lên Vercel

- [ ] Mở [Vercel Dashboard](https://vercel.com/new) → **Add New… → Project** → Import repository này.
- [ ] Cấu hình dự án:
  - **Root Directory**: `client` (Vercel sẽ tự nhận [`client/vercel.json`](../client/vercel.json)).
  - **Framework Preset**: `Vite` (Build Command `npm run build`, Output Directory `dist`).
- [ ] Mở mục **Environment Variables** và nhập 3 biến:
  - `VITE_USE_BACKEND` = `true`
  - `VITE_GOOGLE_CLIENT_ID` = `<client-id>.apps.googleusercontent.com` *(từ bước 2)*
  - `ORIGIN_SECRET` = chuỗi ngẫu nhiên *(xem mục "Đăng nhập bằng cookie và proxy `/api`" ngay dưới)*
- [ ] **Không cần `VITE_API_BASE` nữa (T-227).** Web gọi API bằng đường dẫn tương đối `/api/v1/...`; `client/vercel.json` chuyển tiếp `/api/*` sang Render. Biến `VITE_API_BASE` cũ còn trên dashboard thì bị bỏ qua, xoá đi cho gọn. Chỉ công cụ đặc biệt mới dùng `VITE_API_ORIGIN` (URL tuyệt đối) để gọi thẳng một origin khác.
- [ ] Nếu đổi tên service Render, sửa `dest` của route `/api/(.*)` trong `client/vercel.json`.
- [ ] Bấm **Deploy** và ghi lại domain Vercel production (ví dụ `https://saigon-guide.vercel.app`).

---

### Đăng nhập bằng cookie và proxy `/api` (T-225/T-227)

Phiên đăng nhập nằm trong cookie `HttpOnly` `__Host-sg_session` do backend đặt. Web `*.vercel.app` và API `*.onrender.com` khác site, nên trình duyệt (nhất là Safari) chặn cookie nếu gọi thẳng Render. Vì vậy web gọi `/api/*` **cùng origin**, Vercel chuyển tiếp sang Render (route trong `client/vercel.json`, timeout tối đa 120 s) và gắn header `x-origin-secret`. Frontend không còn lưu token trong `localStorage`; người đang đăng nhập bằng bản cũ được đổi sang cookie một lần (`POST /api/v1/auth/session`) khi mở web.

**Thứ tự triển khai (bắt buộc):**
1. Tạo một giá trị ngẫu nhiên dài, ví dụ `openssl rand -hex 32`. Không commit, không đặt tiền tố `VITE_`.
2. **Render** → `saigon-guide-api` → Environment: đặt `ORIGIN_SECRET` = giá trị trên, Save rồi deploy lại backend.
3. **Vercel** → Settings → Environment Variables: đặt `ORIGIN_SECRET` cùng giá trị cho **Production** và **Preview**.
4. Kiểm `CORS_ORIGINS` trên Render có đúng domain Vercel production (bước 5). Request ghi dữ liệu kèm cookie bị kiểm `Origin` theo danh sách này, thiếu domain sẽ bị `403 CSRF_REJECTED`.
5. Merge PR frontend rồi để workflow `Deploy production` deploy Vercel.

Thiếu `ORIGIN_SECRET` ở một phía thì đăng nhập vẫn chạy, nhưng backend không tin `x-real-ip`, nên mọi khách đi qua proxy bị tính hạn mức theo IP chung của Vercel. Backend so khớp secret theo kiểu timing-safe; Vercel dùng phép `set` nên khách không tự gửi header giả được.

**Chạy local:** `npm run dev` (cổng 5173) và `vite preview` chuyển tiếp `/api` sang `http://127.0.0.1:8000`. Backend ở cổng khác thì đặt `API_PROXY_TARGET=http://127.0.0.1:<cổng>` trước lệnh. Ở môi trường không phải production, cookie tên `sg_session` và không có cờ `Secure` nên chạy được trên `http://localhost`.

---

## 5. Cập Nhật `CORS_ORIGINS` trên Render & Origin trên Google

- [ ] Quay lại **Render Dashboard → `saigon-guide-api` → Environment**.
- [ ] Sửa `CORS_ORIGINS` thành domain Vercel (phân tách bằng dấu phẩy nếu cần thêm preview URL hoặc local, **không** có `/` ở cuối):
  ```text
  https://<ten-app>.vercel.app,http://localhost:5173
  ```
- [ ] Bấm **Save Changes** (hoặc **Manual Deploy → Deploy latest commit**) để backend áp dụng cấu hình CORS mới.
- [ ] Quay lại **Google Cloud Console → Credentials → OAuth Client ID** đảm bảo `https://<ten-app>.vercel.app` đã có trong **Authorized JavaScript origins** (chờ 5–10 phút để Google đồng bộ).

---

## 6. Bật Branch Protection trên GitHub cho `main`

Branch Protection chặn merge PR khi check CI chưa xanh; sau khi merge vào `main`, workflow `Deploy production` ([`.github/workflows/deploy.yml`](../.github/workflows/deploy.yml)) điều khiển toàn bộ quá trình kiểm tra và deploy Render → Vercel → Smoke.

- [ ] Vào GitHub repo → **Settings → Branches** (hoặc **Rules → Rulesets**) → tạo rule cho nhánh `main`.
- [ ] Bật **Require a pull request before merging** và **Require branches to be up to date before merging** (`strict_required_status_checks_policy`).
- [ ] Bật **Require status checks to pass before merging** và chọn đủ 6 check CI bắt buộc:
  - `Frontend build`
  - `Backend lint and tests`
  - `Postgres startup smoke`
  - `Docker build`
  - `API smoke (Postgres + uvicorn)`
  - `E2E (Playwright)`
- [ ] Lưu thay đổi.

---

## 7. Smoke Test Sau Deploy

- [ ] Mở `https://<service>.onrender.com/health` → thấy `{"status":"healthy", ...}`.
- [ ] Mở `https://<ten-app>.vercel.app` → giao diện tải đầy đủ, bấm F5 tại một route con (ví dụ `/trip/demo`) không bị lỗi 404.
- [ ] Mở `https://<ten-app>.vercel.app/api/v1/auth/config` → thấy JSON `{"email_recovery_enabled": ...}` (proxy `/api` tới Render), không phải trang HTML.
- [ ] Đăng nhập rồi F5 → vẫn đăng nhập. DevTools → Application → Cookies có `__Host-sg_session` (HttpOnly, Secure, SameSite=Lax); Local Storage **không** có `hcmc_auth_token`.
- [ ] Bấm **Đăng nhập với Google** → popup mở bình thường, đăng nhập thành công bằng email đã thêm vào *Test users*.
- [ ] Tạo mới một lịch trình TP.HCM bằng AI → nhận lịch trình đầy đủ, tải lại trang vẫn giữ chuyến đi trong tài khoản.

---

## 8. Xử Lý Sự Cố Thường Gặp

| Sự cố | Nguyên nhân | Cách khắc phục |
| --- | --- | --- |
| Request đầu tiên chậm ~50 giây rồi mới phản hồi | Gói **Render Free** tự đưa service vào trạng thái ngủ sau ~15 phút không có truy cập | Bình thường với gói Free. Trang web tự gọi `GET /api/v1/auth/config` (qua proxy `/api`) một lần khi người dùng bắt đầu điền form (T-221, T-227), nên phần khởi động chạy song song lúc gõ. Trước khi demo có thể tự mở `/health`. Không thêm cron giữ ấm (gói Free giới hạn 750 giờ/tháng). |
| Sửa tay bảng `places` (SQL console) mà API vẫn trả dữ liệu cũ | `/api/v1/places/*` được cache trong RAM của tiến trình (T-221); seed lúc khởi động bỏ qua khi `places_catalog.json` không đổi (hash trong bảng `app_meta`) | Restart service trên Render để xoá cache. Muốn ghi đè lại từ `places_catalog.json` thì chạy `seed_places(force=True)` hoặc xoá dòng `places_catalog_sha256` trong `app_meta` rồi restart. |
| Lỗi Google `origin_mismatch` / `The given origin is not allowed` | Origin đang mở chưa có trong *Authorized JavaScript origins*, có dấu `/` cuối, hoặc đang mở `127.0.0.1` | Kiểm tra đúng scheme + host + port (không `/` cuối), local mở `http://localhost:5173`, đợi 5–10 phút sau khi lưu, kiểm tra email có trong *Test users*. |
| Lỗi **CORS** trên trình duyệt (`Blocked by CORS policy`) | `CORS_ORIGINS` trên Render thiếu domain Vercel hoặc dư dấu `/` cuối | Cập nhật chính xác `CORS_ORIGINS` trên Render (dạng `https://app.vercel.app`) rồi redeploy backend. |
| Đã đăng nhập mà lưu, xoá chuyến… báo `403 CSRF_REJECTED` | Request ghi dữ liệu có cookie nhưng `Origin` không nằm trong `CORS_ORIGINS`/`CORS_ORIGIN_REGEX`, hoặc thiếu header `X-Requested-With: saigonguide` | Thêm đúng domain đang mở vào `CORS_ORIGINS` trên Render. Code gọi API mới phải đi qua `request()` trong `client/src/lib/api.js` hoặc dùng `withCsrfHeader()`. |
| `/api/...` trên Vercel trả trang HTML hoặc 404 | Route `/api/(.*)` trong `client/vercel.json` sai hoặc bị rewrite SPA bắt trước | Kiểm `routes[0]` trỏ đúng Render và rewrite SPA giữ `/((?!assets/|api/).*)`. Test `client/test/security-hardening.test.js` khoá cấu hình này. |
| Đăng nhập xong F5 lại thành khách | Trình duyệt không nhận cookie: web đang gọi thẳng Render (còn `VITE_API_ORIGIN` trỏ Render) | Xoá `VITE_API_ORIGIN` trên Vercel; web phải gọi `/api` cùng origin. |
| PostgreSQL không nhận `sslmode` / `channel_binding` | Driver URL hoặc tham số TLS không đúng định dạng | Backend chuẩn hóa URL sang Psycopg 3 async và giữ nguyên các tùy chọn libpq hợp lệ; với `channel_binding=require`, máy chủ cần hỗ trợ SCRAM qua TLS. |
| Backend thoát ngay khi khởi động do `JWT_SECRET` | Khi `APP_ENV=production`, app chặn khởi động nếu `JWT_SECRET` còn giữ giá trị mặc định | Giữ `generateValue: true` trong Blueprint hoặc đặt chuỗi bí mật ngẫu nhiên (≥ 32 ký tự) trực tiếp trên Render Dashboard. |

---

## 9. CI/CD bằng GitHub Actions

GitHub Actions điều khiển toàn bộ quá trình deploy production qua [`.github/workflows/deploy.yml`](../.github/workflows/deploy.yml). Render và Vercel **không** tự deploy theo Git nữa — chỉ deploy khi toàn bộ CI (`ci.yml`, `api-smoke.yml`, `e2e.yml`) trên `main` đã xanh, theo thứ tự **Backend → Frontend → Smoke production**.

### Sơ đồ luồng

```mermaid
flowchart LR
    Dev["Push / Merge vào main"] --> CD["deploy.yml (concurrency: deploy-production)"]
    CD --> CI["ci.yml (FE + BE + Postgres + Docker)"]
    CD --> API["api-smoke.yml (Postgres + uvicorn)"]
    CD --> E2E["e2e.yml (Playwright)"]
    CD --> Diff["changes (git diff server/** & render.yaml)"]
    CI --> Gate{"Tất cả CI pass?"}
    API --> Gate
    E2E --> Gate
    Diff --> Gate
    Gate -- "Fail" --> Stop["Chặn deploy production"]
    Gate -- "Pass & backend đổi" --> BE["deploy-backend: Render Deploy Hook (?ref=sha) + poll /health/ready"]
    Gate -- "Pass & chỉ đổi FE/docs" --> FE["deploy-frontend: Vercel CLI (pull → build --prod → deploy --prebuilt --prod)"]
    BE --> FE
    FE --> Smoke["post-deploy.yml: /health/ready + smoke_api --prod + Vercel SPA + CORS"]
    BE -.-> Neon[("Neon Postgres us-west-2 (Oregon)")]
```

### Secrets và Variables cần cấu hình trên GitHub

- **Nơi đặt:** GitHub repo → **Settings → Environments → New environment** tên `production` (nên đặt toàn bộ secret deploy trong environment `production`, hoặc trong **Settings → Secrets and variables → Actions → Secrets**). Các biến URL không nhạy cảm đặt tại **Settings → Secrets and variables → Actions → Variables**: `PROD_API_URL`, `PROD_WEB_URL`.
- Nếu thiếu bất kỳ secret nào dưới đây, job deploy sẽ **fail ngay với `::error::`** (không skip im lặng).

| Tên | Loại | Cách lấy |
| --- | --- | --- |
| `RENDER_DEPLOY_HOOK_URL` | Secret | Render Dashboard → service `saigon-guide-api` → **Settings → Deploy Hook** → copy URL (`https://api.render.com/deploy/srv-...?key=...`). Giữ bí mật, không in ra log. |
| `VERCEL_TOKEN` | Secret | Vercel Dashboard → **Account Settings → Tokens → Create Token** (chọn scope phù hợp với team/tài khoản chứa project). |
| `VERCEL_ORG_ID` | Secret | Chạy `npx vercel link` trong thư mục `client/` rồi mở `client/.vercel/project.json`, lấy giá trị `orgId` *(không commit thư mục `.vercel/`)*. |
| `VERCEL_PROJECT_ID` | Secret | Lấy giá trị `projectId` trong cùng file `client/.vercel/project.json` sau bước `vercel link`. |
| `PROD_API_URL` | Variable | URL backend Render, ví dụ `https://website-ai-travel.onrender.com` (không có `/` cuối). |
| `PROD_WEB_URL` | Variable | URL frontend Vercel, ví dụ `https://saigon-guide.vercel.app` (không có `/` cuối). |

> **Lưu ý về Root Directory = `client` khi chạy Vercel CLI:** Trong `deploy.yml`, các lệnh `vercel pull`, `vercel build --prod`, và `vercel deploy --prebuilt --prod` chạy ở **gốc repository** (không `cd client`), vì Vercel CLI đọc `rootDirectory: "client"` từ `.vercel/project.json` sau bước `vercel pull` và tự trỏ vào `client/` khi build.

### 2 việc bắt buộc tắt trên Dashboard

Để tránh Render hoặc Vercel tự deploy song song với GitHub Actions:

1. **Render:** `saigon-guide-api` → **Settings → Build & Deploy → Auto-Deploy = Off** *(đã đồng bộ trong [`render.yaml`](../render.yaml) với `autoDeployTrigger: "off"`).*
2. **Vercel:** Project → **Settings → Git** tắt tự động deploy theo Git *(đã đồng bộ trong [`client/vercel.json`](../client/vercel.json) với `"git": { "deploymentEnabled": false }`; preview deployment do workflow riêng quản lý).*

### Preview cho từng PR (`preview.yml`)

- Dùng chung 3 secrets `VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID`. Thiếu secret hoặc PR từ fork thì workflow **skip** (không fail).
- Preview gọi **API production**. Trên Render đặt `CORS_ORIGIN_REGEX` = `^https://website-ai-travel-[a-z0-9-]+-<team-slug>\.vercel\.app$` (thay `<team-slug>`). **Không** dùng `.*\.vercel\.app`.
- Trên Vercel đặt env `VITE_*` cho môi trường **Preview**. Nếu bật Deployment Protection cho Preview thì bước `curl` kiểm preview sẽ nhận 401.

### Cách Rollback khi production gặp sự cố

- **Backend (Render):** Mở **Render Dashboard → `saigon-guide-api` → Events** (hoặc **Deploys**) → chọn bản deploy ổn định gần nhất → bấm **Rollback to this deploy**.
- **Frontend (Vercel):** Chạy `vercel rollback` bằng Vercel CLI (hoặc mở **Vercel Dashboard → Project → Deployments** → chọn bản deploy ổn định trước đó → bấm **… → Promote to Production**).
