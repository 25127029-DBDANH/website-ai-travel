# 🧭 SÀI GÒN GUIDE — TRỢ LÝ AI LẬP KẾ HOẠCH DU LỊCH TP. HỒ CHÍ MINH
## ĐỒ ÁN MÔN HỌC: TƯ DUY TÍNH TOÁN (CSC10014) — HCMUS
> **Trường Đại học Khoa học Tự nhiên — ĐHQG-HCM | Khoa Công Nghệ Thông Tin**  
> **Nhóm thực hiện:** Nhóm 7 (7 thành viên)  
> **Kho mã nguồn chính thức:** [`https://github.com/25127029-DBDANH/website-ai-travel`](https://github.com/25127029-DBDANH/website-ai-travel)  
> **Sản phẩm live:** [`https://website-ai-travel.vercel.app/`](https://website-ai-travel.vercel.app/)  
> **Trạng thái:** Bản hoàn thiện trên `main` (đồng bộ 14/12/2026)

---

## 🌟 Tổng Quan Về Dự Án

**Sài Gòn Guide** là nền tảng web thông minh ứng dụng Trí tuệ nhân tạo (ưu tiên **GPT / OpenAI-compatible** qua `OpenAICompatibleProvider`, dự phòng **Google Gemini** qua `google-genai` và fallback tất định trên catalog nội bộ) chuyên sâu cho du lịch bản địa tại Thành phố Hồ Chí Minh.

- **Frontend (`client/`):** **React 18 + Vite 6 + Tailwind CSS + Leaflet** (3 nguồn bản đồ Esri / OSM / OSM France, **font chữ đồng nhất `Be Vietnam Pro`**, **5 ngôn ngữ** `vi / en / zh / ko / ja`, quy đổi **10 tiền tệ**), **Three.js / React Three Fiber** cho mô hình Landmark 81 3D, cùng cổng quản trị **Admin CRM (`/admin/*`)**.
- **Backend (`server/`):** **Python 3.12 + FastAPI + SQLAlchemy 2.0 Async ORM** (mặc định **SQLite** `aiosqlite` khi dev; **Neon PostgreSQL 16** trên production với **17 bảng ORM** trong `server/app/db/schema.sql`), tự động nạp **1.212 địa điểm TP.HCM** thuộc **7 quận trọng điểm** cùng phân loại 2 trục (loại hình & ẩm thực/món ăn).
- **Bảo mật & Triển khai:** Phiên đăng nhập **`httpOnly` Cookie** (`__Host-sg_session`) đi qua proxy `/api/*` của Vercel (`x-origin-secret`) + `CookieCSRFMiddleware`, đăng nhập Google (GIS), mã khôi phục 12 ký tự Crockford Base32, OTP email, định tuyến đường bộ OSRM và **6 workflow CI/CD GitHub Actions**.

```
┌─────────────────────────────────────────────────────────────────────────────────────────────────┐
│             KHÔNG GIAN LÀM VIỆC 3 CHẾ ĐỘ ĐỒNG BỘ + MENU MỞ RỘNG (/trip/:id)                     │
├───────────────────────────────┬───────────────────────────────┬─────────────────────────────────┤
│ 1. LỊCH TRÌNH (Tab 1)         │ 2. ĐI THỰC TẾ (Tab 2)         │ 3. CHI TIÊU & HÀNH LÝ (Tab 3)   │
├───────────────────────────────┼───────────────────────────────┼─────────────────────────────────┤
│ • Bản đồ Leaflet OSRM (8 màu  │ • Thẻ Hero điểm kế tiếp       │ • Vé, ẩm thực & cước xe từng    │
│   pin riêng, chặng nét liền/  │ • Nhắc giờ & GPS cục bộ       │   chặng (kể cả chặng về)        │
│   nét đứt động phân biệt rõ)  │ • Gọi xe 3 hãng (Grab/Xanh/Be)│ • Sửa thực chi trực tiếp        │
│ • Neo xuất phát & chặng về/ngày│ • Check-in ảnh (nén ≤ 1080p)  │ • Checklist hành lý             │
│ • Smart Swap + Tìm sẵn nền    │ • Khóa điểm đã đi (HTTP 409)  │ • Lưu bền vững Backend          │
│ • Thích nghi Mưa/Cao điểm/Tiền│ • Chỉ đường Google Maps       │   (GET/PATCH /trips/{id}/companion)
├───────────────────────────────┴───────────────────────────────┴─────────────────────────────────┤
│ Menu mở rộng (⋯): Kỷ niệm ảnh (Photobook & Story Card) · Chia sẻ công khai (/s/:token) · Nhân bản│
└─────────────────────────────────────────────────────────────────────────────────────────────────┘
```
*(Ghi chú: Từ bản cập nhật PR #139, tab `Tổng kết` cũ đã được gộp gọn thành mục `Kỷ niệm ảnh (Photobook)` trong menu `⋯` để giao diện 3 tab tập trung hơn.)*

---

## 🚀 Hướng Dẫn Khởi Chạy

### 1. Cấu hình `.env` (Bắt buộc trước khi chạy Backend)
Sao chép file mẫu `server/.env.example` thành `server/.env` và điền khóa cần thiết:

```bash
cp server/.env.example server/.env
```

Các nhóm biến chính trong `server/.env`:
- **AI chính (GPT / OpenAI-compatible):** `AI_PROVIDER=openai_compatible`, `AI_BASE_URL`, `AI_API_KEY`, `AI_MODEL`, `AI_FALLBACK_MODELS`, `AI_DAILY_TOKEN_BUDGET=3000000`, `AI_MAX_COST_PER_CALL=0`.
- **AI dự phòng (Google Gemini):** `GEMINI_API_KEY`, `GEMINI_MODEL=gemini-3.5-flash`. *(Khi thiếu cả hai khóa hoặc gặp giới hạn quota, backend tự chuyển sang thuật toán fallback trên catalog 1.212 địa điểm TP.HCM.)*
- **Cơ sở dữ liệu:** `DATABASE_URL=sqlite+aiosqlite:///./travel.db` (dev local) hoặc chuỗi `postgresql://...` (Neon PostgreSQL 16).
- **Bảo mật & OAuth:** `JWT_SECRET` (tối thiểu 32 byte ngẫu nhiên khi `APP_ENV=production`), `GOOGLE_CLIENT_ID`, `ORIGIN_SECRET`, `ADMIN_EMAILS`.
- **Email & Geo/FX:** `SMTP_*`, `PUBLIC_WEB_URL`, `GEO_PHOTON_URL`, `GEO_OSRM_URL`, `FX_API_URL`.

> [!CAUTION]
> **KHÔNG commit** file `server/.env` lên Git (file đã được khai báo trong `.gitignore` và được CI quét tự động bằng Gitleaks 8.30.0).

### 2. Chạy Backend (Python 3.12 + FastAPI — Cổng `8000`)
Mở terminal tại thư mục gốc dự án (macOS/Linux):

```bash
cd server && python -m venv .venv && .venv/bin/pip install -r requirements-dev.txt && .venv/bin/uvicorn main:app --reload --port 8000
```

- Tài liệu API tương tác (Swagger UI): **`http://localhost:8000/docs`**
- Kiểm tra trạng thái & độ sẵn sàng DB: **`http://localhost:8000/health`** và **`http://localhost:8000/health/ready`**
- **Ghi chú cho Windows PowerShell:** Kích hoạt môi trường ảo bằng `.\.venv\Scripts\Activate.ps1` rồi chạy `uvicorn main:app --reload --port 8000`.

### 3. Chạy Frontend (React 18 + Vite — Cổng `5173`)
Mở terminal thứ hai tại thư mục gốc dự án:

```bash
cd client && npm install && npm run dev
```

- **Ghi chú cho Windows PowerShell:** Nếu máy chặn `npm.ps1`, chạy `npm.cmd install` và `npm.cmd run dev`.
- Mở trình duyệt tại **`http://localhost:5173`** (tạo lịch trình tại **`/plan`**, xem chuyến mẫu tại **`/trip/demo`**).

### 4. Kiểm thử tự động (Backend, Frontend & Preflight)
```bash
# Backend (51 file / 676 test functions)
cd server && .venv/bin/pytest

# Frontend (71 file / 530 unit tests)
cd client && npm test

# Preflight đầy đủ (Linux/macOS/Git Bash)
bash tools/preflight.sh --fast
```

### 5. Cập nhật đặc tả OpenAPI (`docs/openapi.yaml`)
Đặc tả tại `docs/openapi.yaml` phản ánh **74 path** từ FastAPI `/openapi.json` cùng các schema hợp đồng bảo mật CSRF, hạn mức Billing và Smart Swap Prefetch. Khi thêm hoặc sửa endpoint ở backend, cần đồng bộ lại `docs/openapi.yaml` và chạy kiểm chứng:
```bash
cd server && pytest app/tests/test_cookie_auth.py app/tests/test_geo_fx_trip_t111.py app/tests/test_openapi_billing_contract.py app/tests/test_swap_prefetch.py
```

### 6. Khởi chạy Fullstack bằng Docker Compose (PostgreSQL 16 + FastAPI + Nginx)
1. Tạo `.env` ở thư mục gốc dự án (dựa theo `.env.example`, đặt `JWT_SECRET` ngẫu nhiên ≥ 32 byte).
2. Chạy toàn bộ 3 container (`db`, `server`, `client`):
   ```bash
   docker compose up --build -d
   ```
   - **Frontend (Nginx SPA + `/api/` & `/health` proxy):** `http://localhost:5173`
   - **Backend FastAPI & Swagger UI:** `http://localhost:8000/docs`
   - **PostgreSQL 16 Database:** cổng `5432` (tự tạo 17 bảng ORM và auto-seed **1.212 địa điểm TP.HCM**)
3. Kiểm tra `http://localhost:5173/health`, dừng container khi hoàn tất: `docker compose down`.

---

## 👥 PHÂN CÔNG SỞ HỮU MÃ NGUỒN 7 THÀNH VIÊN

> **Quy tắc phối hợp:** Các thành viên giữ quyền sở hữu rõ ràng theo phân hệ đã xây dựng trên `main`; mọi Pull Request vào `main` đều bắt buộc vượt qua 6 checks CI bắt buộc và quy tắc nhánh luôn được cập nhật mới nhất (*up to date*).

| Phân hệ / Hạng mục | Thành phần mã nguồn chính (`main`) | Thành viên phụ trách |
| :--- | :--- | :---: |
| **Điều phối Repo, Trip Workspace, Bản đồ OSRM & Live Companion** | `TripPage.jsx`, `TripMap.jsx`, `ItineraryPanel.jsx`, `LiveCompanionView.jsx`, `CheckinModal.jsx`, `DayAnchorModal.jsx`, `api.js`, `vite.config.js` | **Diệp Bảo Danh** |
| **Landing Page 3D, Wizard `/plan` 6 bước, Chi tiêu, Đa ngôn ngữ & UI/UX** | `LandingPage.jsx`, `PlanTripPage.jsx`, `TripForm.jsx`, `tripForm/*`, `ExpenseTrackerView.jsx`, `MyTripsPage.jsx`, `SettingsPage.jsx`, `i18n/*`, `admin/*` | **Phạm Gia Hưng** |
| **Backend Core, Auth (Cookie/CSRF/Google GIS/Recovery), Billing & Admin API** | `server/main.py`, `core/security.py`, `csrf.py`, `session_cookie.py`, `password_policy.py`, `admin_access.py`, `billing_service.py`, `endpoints/auth.py`, `trips.py`, `admin/*`, `SharedTripPage.jsx` | **Đỗ Nguyễn An Khang** |
| **CSDL 17 bảng, Catalog 1.212 địa điểm 7 quận & Taxonomy 2 trục** | `db/models.py`, `schema.sql`, `places_catalog.json`, `taxonomy.py`, `catalog_cache.py`, `places_service.py`, `exposure_service.py`, `PlaceDrawer.jsx` | **Ngô Tấn Đạt** |
| **AI Engine (GPT OpenAI-compatible + Gemini backup), Grounding & Swap Prefetch** | `gemini_service.py`, `llm_provider.py`, `meal_planning.py`, `swap_service.py`, `schemas/ai.py`, `endpoints/ai.py`, `SwapOptionsContext.jsx` | **Lê Hữu Lam** |
| **Geo/OSRM/FX, Cước xe 3 hãng, Thích nghi Mưa/Cao điểm & Lịch `.ICS`** | `geo_service.py`, `fx_service.py`, `transit_calculator.py`, `contingency_service.py`, `adaptive_alternatives.py`, `calendar_service.py`, `RidePickerModal.jsx` | **Đàng Minh Hạo** |
| **DevOps, Docker, CI/CD 6 Workflows & Bộ Kiểm thử E2E/Pytest** | `Dockerfile`, `docker-compose.yml`, `render.yaml`, `client/vercel.json`, `.github/workflows/*`, `tools/preflight.sh`, `e2e/*`, `server/app/tests/*` | **Đoàn Hải Đăng** |

---

## 📁 Cấu Trúc Thư Mục Dự Án

```
website-ai-travel/
├── .gitleaks.toml                 # Quy tắc quét rò rỉ bí mật trong CI
├── .gitignore
├── .env.example / docker-compose.yml / render.yaml
├── CHAY-DEMO.bat / run_*.bat / start-preview.*
├── README.md
│
├── .github/workflows/             # 6 workflows tự động hóa
│   ├── ci.yml                     # Frontend build/test/bundle, Backend ruff/pytest, Postgres smoke, Docker, Gitleaks/Audit/Semgrep
│   ├── api-smoke.yml              # Postgres + uvicorn API smoke
│   ├── e2e.yml                    # Playwright E2E (30 spec / 83 tests)
│   ├── deploy.yml                 # Điều phối deploy Render + Vercel + smoke
│   ├── post-deploy.yml            # Kiểm tra health/API/CORS trên production
│   └── preview.yml                # Preview Vercel cho PR
│
├── docs/                          # Hệ thống tài liệu đặc tả đồng bộ
│   ├── 01-project-spec.md         # Đặc tả sản phẩm, phạm vi & User Flow
│   ├── 02-architecture-db-ai.md   # Blueprint, Key Classes, 17 bảng DB, GPT/Gemini AI & Bảo mật
│   ├── 03-ui-ux-design.md         # Design System Be Vietnam Pro, Wireframes `/plan` & 3 tabs
│   ├── 04-testing-deploy-demo.md  # Chiến lược Test, Deploy, Rủi ro & Kịch bản Demo 5 phút
│   ├── 05-deploy.md               # Hướng dẫn triển khai Neon + Render + Vercel + GitHub Ruleset
│   └── openapi.yaml               # Đặc tả OpenAPI (74 paths)
│
├── client/                        # React 18 + Vite 6 + Tailwind + Leaflet + Three.js
│   ├── Dockerfile / nginx.conf / vercel.json / package.json / vite.config.js
│   ├── scripts/check-bundle.mjs   # Kiểm soát trần gzip entry <= 155 kB
│   ├── test/                      # 71 file kiểm thử đơn vị (530 test())
│   └── src/
│       ├── App.jsx                # 12 route chính + Admin CRM (/admin/*)
│       ├── admin/                 # 8 trang CRM chỉ đọc + Export CSV + Broadcast
│       ├── components/            # landing/, tripForm/, itinerary/, companion/, place/, common/
│       ├── context/               # AuthContext, EntitlementsContext, NotificationContext, PlaceDrawerContext, SwapOptionsContext, PreferencesContext
│       ├── i18n/                  # 5 ngôn ngữ (vi, en, zh, ko, ja)
│       ├── lib/                   # api.js, auth.js, sentenceParser.js, tripWizardLogic.js, dayAnchors.js, itineraryAdaptive.js, checkinPhoto.js...
│       └── pages/                 # Landing, PlanTrip, MyTrips, Trip, SharedTrip, Pricing, BillingCheckout, Settings, Forgot/ResetPassword, NotFound
│
├── e2e/                           # 30 file Playwright E2E spec (83 test())
└── server/                        # FastAPI + SQLAlchemy 2.0 Async
    ├── Dockerfile / main.py / pyproject.toml / requirements*.txt
    ├── scripts/                   # bench_ai.py, dump_schema.py, smoke_api.py, smoke_db.py
    └── app/
        ├── api/v1/                # api.py + 12 router endpoints (~80 route bindings)
        ├── core/                  # config, security, csrf, session_cookie, password_policy, admin_access, plans, rate_limit...
        ├── db/                    # models.py (17 bảng), schema.sql, places_catalog.json (1.212 điểm), taxonomy.py
        ├── schemas/               # 10 module Pydantic v2 DTO
        ├── services/              # llm_provider (GPT), gemini_service, meal_planning, swap_service, geo_service, fx_service, billing_service, admin_service...
        ├── tests/                 # 51 file pytest (676 test_*)
        └── utils/                 # transit_calculator.py, time.py
```

---

## 🌿 Quy Chuẩn Phối Hợp Nhóm Trên GitHub

1. **Nhánh `main`:** Được bảo vệ qua GitHub Ruleset (*Protect main branch*), bắt buộc tạo Pull Request, vượt qua **6 checks CI** (`Frontend build`, `Backend lint and tests`, `Postgres startup smoke`, `Docker build`, `API smoke (Postgres + uvicorn)`, `E2E (Playwright)`) và bắt buộc nhánh phải đồng bộ mới nhất với `main` trước khi merge (*Require branches to be up to date*).
2. **Quy trình làm việc:** Tách nhánh `feat/*` / `fix/*` / `docs/*` từ `main` → kiểm thử cục bộ (`pytest`, `npm test`, preflight) → mở Pull Request → đợi toàn bộ CI xanh → review và merge vào `main`.
