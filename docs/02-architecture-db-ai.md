# 🏗️ 02. Kiến Trúc Hệ Thống, Cơ Sở Dữ Liệu, Dịch Vụ Lõi & AI

> **Phạm vi tài liệu:** Đặc tả kiến trúc toàn trình của **Sài Gòn Guide** trên nhánh `main` (Frontend Proxy → Middlewares → FastAPI Routers → Services/Engines → 17 bảng SQLAlchemy ORM → AI GPT/Gemini & External APIs).
> *(Đặc tả OpenAPI chi tiết cho toàn bộ **74 path** nằm tại [`docs/openapi.yaml`](./openapi.yaml)).*

## Mục lục
1. [Sơ đồ Kiến trúc Tổng thể (System Blueprint)](#1-sơ-đồ-kiến-trúc-tổng-thể-system-blueprint)
2. [Kiến trúc Hybrid & Các Class Cốt lõi Quan trọng nhất](#2-kiến-trúc-hybrid--các-class-cốt-lõi-quan-trọng-nhất)
3. [Danh tính, Xác thực & Bảo mật Phiên (Auth & Cookie/CSRF)](#3-danh-tính-xác-thực--bảo-mật-phiên-auth--cookiecsrf)
4. [Hợp đồng REST API (~80 Route Bindings)](#4-hợp-đồng-rest-api-80-route-bindings)
5. [Lược đồ Cơ sở Dữ liệu (17 Bảng ORM)](#5-lược-đồ-cơ-sở-dữ-liệu-17-bảng-orm)
6. [Động cơ AI (GPT Chính + Gemini Dự phòng + Fallback)](#6-động-cơ-ai-gpt-chính--gemini-dự-phòng--fallback)
7. [Geo/OSRM, Transit, Thích nghi, Lịch `.ics`, Billing & Admin CRM](#7-geoosrm-transit-thích-nghi-lịch-ics-billing--admin-crm)
8. [Xử lý Lỗi & Tổng quan Bảo mật](#8-xử-lý-lỗi--tổng-quan-bảo-mật)

---

## 1. Sơ đồ Kiến trúc Tổng thể (System Blueprint)

```mermaid
flowchart LR
    Browser["Trình duyệt người dùng<br/>React 18 + Vite + Leaflet + Three.js"] -- "HTTPS /api/*<br/>(Same-origin Cookie + X-Requested-With)" --> Vercel["Vercel Edge & CDN<br/>SPA static + Proxy Rewrite /api/*<br/>(gắn x-origin-secret)"]
    Vercel -- "HTTPS Reverse Proxy" --> Render["Render Container (FastAPI + Uvicorn)"]

    subgraph BE["Backend FastAPI (server/)"]
        MW["ASGI Middlewares<br/>SecurityHeaders -> CORSMiddleware -> CookieCSRFMiddleware"]
        Routers["12 FastAPI Routers (/api/v1/*)<br/>auth, trips, ai, places, geo, fx,<br/>transit, calendar, billing, notifications, system, admin"]
        Core["Services & Engines<br/>GeminiService/OpenAICompatibleProvider, meal_planning,<br/>GeoService, FxService, contingency_service, billing_service"]
        MW --> Routers --> Core
    end

    Render --> MW
    Core -- "SQLAlchemy Async (SSL)" --> DB[("Neon PostgreSQL 16 (Prod)<br/>hoặc SQLite (Dev) — 17 bảng")]
    Core -- "HTTPS JSON" --> AI["AI Ngoài: OpenAI-compatible GPT (chính)<br/>& Google Gemini (dự phòng)"]
    Core -- "HTTPS Geo/FX" --> Ext["Photon Geocoder · OSRM Routing · Open ER FX"]
    Core -- "STARTTLS" --> SMTP["SMTP (Email OTP / Reset Password)"]
```

- **Vòng đời khởi động (`lifespan` trong `server/main.py`):**
  1. Kiểm tra cấu hình production (`settings.validate_runtime_config()` — chặn khởi động nếu `JWT_SECRET` yếu/mặc định).
  2. Khởi tạo singleton `GeminiService` (đồng thời bọc `OpenAICompatibleProvider` cho GPT khi cấu hình `AI_API_KEY`) lưu vào `app.state.gemini_service`.
  3. Tạo bảng ORM nếu chưa có (`Base.metadata.create_all`) và đối chiếu checksum SHA-256 của `places_catalog.json` trong bảng `app_meta` để chỉ seed lại **1.212 địa điểm** & **taxonomy 2 trục** khi dữ liệu thay đổi (tối ưu cold start).
  4. Khi tắt server, đóng HTTP client của AI/Geo/FX và giải phóng `engine.dispose()`.

---

## 2. Kiến trúc Hybrid & Các Class Cốt lõi Quan trọng nhất

Hệ thống Backend áp dụng thiết kế **Hybrid**: sử dụng **Class** cho tầng mô hình dữ liệu (`ORM`), cầu nối dịch vụ ngoài có trạng thái (`Service/Provider/Cache`), kiểm soát truy cập (`Middleware/Dependency`), chiến lược thanh toán (`PaymentProvider`) và nhóm ngoại lệ nghiệp vụ; còn các dịch vụ nghiệp vụ thuần logic (`trips`, `auth`, `places`, `calendar`, `billing`, `admin`, `notification`) tổ chức theo module hàm async gọn nhẹ để router FastAPI gọi trực tiếp.

Dưới đây là **các class quan trọng nhất** tạo nên xương sống hệ thống *(không liệt kê hàng trăm Pydantic DTO phụ trợ)*:

| Tầng | Class cốt lõi | File | Vai trò & Mối quan hệ chính |
| :--- | :--- | :--- | :--- |
| **Config** | `Settings(BaseSettings)` | `server/app/core/config.py` | Nạp & kiểm chứng `.env`, chọn provider AI chính/dự phòng, cấu hình CORS, Cookie, Billing, Admin. |
| **ORM Lõi** | `User`, `Trip`, `Place`, `Subscription`, `Payment`, `Notification`, `UsageCounter`, `AdminAuditLog` *(kế thừa `Base`)* | `server/app/db/models.py` | Đại diện các thực thể trung tâm trong 17 bảng CSDL; quan hệ `1-N` từ `User` sang `Trip`/`Subscription`/`PasswordResetToken` (`CASCADE`) và `Payment`/`AdminAuditLog` (`SET NULL`). |
| **Middleware** | `SecurityHeadersMiddleware`, `CookieCSRFMiddleware` | `server/main.py`, `app/core/csrf.py` | Lớp chặn ASGI: gắn HSTS/`nosniff`/`DENY`, và chặn request ghi qua cookie khi thiếu `X-Requested-With: saigonguide` hoặc sai `Origin`. |
| **Auth/DI** | `TripOwner` | `server/app/core/dependencies.py` | Đóng gói chủ thể sở hữu chuyến đi (`user_id` từ Cookie/Bearer JWT hoặc `session_id` khách) tiêm qua `FastAPI Depends`. |
| **AI Engine** | `GeminiService`, `OpenAICompatibleProvider`, `DailyTokenBudget` | `services/gemini_service.py`, `llm_provider.py` | `GeminiService` sở hữu (`Composition`) `OpenAICompatibleProvider` + `google.genai.Client` + `DailyTokenBudget` (chặn ngưỡng 3M token/ngày & cost cap). |
| **AI Planner** | `SlotPlan`, `Slot`, `Stop`, `SwapTarget` | `server/app/services/meal_planning.py` | Cấu trúc miền phục vụ thuật toán xếp khung giờ, ăn uống theo tuyến và sửa lịch backtracking. |
| **Geo & FX** | `GeoService`, `FxService`, `TTLCache(Generic[K, V])` | `services/geo_service.py`, `fx_service.py` | Gọi Photon/OSRM/Open ER FX kèm `TTLCache` + `asyncio.Lock` chống thundering herd và cắt ngưỡng API ngoài. |
| **Thanh toán** | `PaymentProvider(ABC)` ◁— `MockProvider` | `services/payments/base.py`, `mock.py` | Áp dụng Strategy Pattern để tách giao diện cổng thanh toán khỏi triển khai cụ thể (`MockProvider`). |
| **Ngoại lệ** | `BillingError`, `PlanLimitReachedError`, `GeminiServiceError`, `AIProviderError`, `TransitError` | `services/billing_service.py`, `gemini_service.py`, `transit_calculator.py` | Phân cấp ngoại lệ chuẩn hóa ánh xạ sang HTTP `402`, `403`, `404`, `409`, `503`. |
| **Frontend** | `ApiError`, `CheckinPhotoError`, `CanvasErrorBoundary` | `client/src/lib/api.js`, `checkinPhoto.js`, `Landmark81Tower.jsx` | Chuẩn hóa lỗi HTTP/ảnh ở client và chặn lỗi dựng 3D Three.js làm trắng toàn trang (`React.Component`). |

---

## 3. Danh tính, Xác thực & Bảo mật Phiên (Auth & Cookie/CSRF)

- **Đa phương thức xác thực:**
  1. **Username/Email + Password:** Băm bằng `bcrypt.gensalt(rounds=12)`, chuẩn hóa NFC Unicode, chặn mật khẩu > 72 bytes, bắt buộc đạt NIST 8–64 ký tự và tra từ điển 10.001 mật khẩu phổ biến (`common-passwords.txt`). Chống lộ tài khoản qua `DUMMY_HASH` khi kiểm tra sai user.
  2. **Google Sign-In (GIS):** Client gửi ID Token lên `POST /api/v1/auth/google`; Backend gọi `verify_oauth2_token` trong thread pool xác minh chữ ký Google, `iss`, và `email_verified=True`, gộp hoặc tạo user theo `google_sub`.
  3. **Phiên khách (`x-session-id`):** Khách chưa đăng nhập vẫn tạo và chỉnh sửa chuyến đi bình thường; khi đăng ký/đăng nhập, hệ thống chuyển toàn bộ `Trip`, `Notification`, `PlaceExposure` khớp `session_id` sang tài khoản mới (`claimed_trips`).
- **`httpOnly` Cookie & Proxy `/api/*`:**
  - Server cấp JWT HS256 (hạn 7 ngày) vào cookie `HttpOnly` (`__Host-sg_session` với `Secure; HttpOnly; SameSite=Lax; Path=/` trên production). Frontend không còn lưu token trong `localStorage` (chỉ giữ `hcmc_session_hint="1"` và tự đổi token cũ 1 lần qua `POST /api/v1/auth/session`).
  - Trình duyệt gọi tương đối `/api/v1/*` cùng origin tới Vercel; Vercel proxy chuyển tiếp sang Render kèm bí mật `x-origin-secret` để backend tin cậy `x-real-ip` phục vụ rate limit.
  - `CookieCSRFMiddleware` bảo vệ mọi method ghi có cookie bằng cách bắt buộc `X-Requested-With: saigonguide` và đối chiếu `Origin`/`Referer` với `CORS_ORIGINS` / `CORS_ORIGIN_REGEX`.
- **Thu hồi & Khôi phục:** Đổi hoặc reset mật khẩu cập nhật `password_changed_at`, lập tức vô hiệu hóa các JWT phát hành trước thời điểm đó. Hỗ trợ mã khôi phục 12 ký tự Crockford Base32 (bcrypt hash, tự xoay vòng) và OTP/token email SHA-256 (`TTL 15–30 phút`).

---

## 4. Hợp đồng REST API (~80 Route Bindings)

Toàn bộ API nghiệp vụ gắn tiền tố `/api/v1` (kèm 3 endpoint sức khỏe ở root: `GET /`, `GET /health`, `GET /health/ready`), đặc tả đầy đủ tại [`docs/openapi.yaml`](./openapi.yaml):

| Router Module | Số route | Nhóm chức năng chính |
| :--- | :---: | :--- |
| **`auth.py`** (`/api/v1/auth/*`) | 15 | `register`, `login`, `google`, `logout`, `session`, `me` (GET/DELETE), `change-password`, `config`, `recovery-code`, `reset-password/recovery-code`, `email`, `email/verify`, `forgot-password`, `reset-password` |
| **`trips.py`** (`/api/v1/trips/*`) | 14 | CRUD chuyến đi, `demo`, `me`, `PATCH .../items/{day}/{order}`, `GET/PATCH .../companion`, `clone`, `share` (POST/DELETE), `shared/{token}`, `shared/{token}/clone` |
| **`ai.py`** (`/api/v1/ai/*`) | 4 | `POST /concept`, `POST /generate`, `POST /swap`, `POST /swap-prefetch` |
| **`places.py`** (`/api/v1/places/*`) | 7 | `search`, `stats`, `nearby`, `districts`, `match-count`, `activity-availability`, `{place_id}` |
| **`geo.py` & `fx.py`** | 4 | `/geo/search`, `/geo/reverse`, `/geo/route` (OSRM), `/fx/rates` (10 ngoại tệ) |
| **`transit.py`** (`/api/v1/transit/*`) | 3 | `POST /estimate`, `POST /adapt`, `POST /alternatives` |
| **`calendar.py`** (`/api/v1/calendar/*`) | 5 | `GET /ics/{trip_id}`, `GET /preview/{trip_id}`, `GET /shared/{token}/ics`, `GET /shared/{token}/preview`, `POST /export-ics` |
| **`billing.py`** (`/api/v1/billing/*`) | 7 | `plans`, `me`, `checkout`, `payments`, `payments/{id}`, `mock/{id}/complete`, `webhook/{provider}` |
| **`notifications.py` & `system.py`** | 5 | `notifications` (GET, `read-all`, `{id}/read`), `GET /system/status` |
| **`admin/*.py`** (`/api/v1/admin/*`) | 13 | `me`, `overview`, `users`, `users/{id}`, `trips`, `subscriptions`, `payments`, `notifications`, `notifications/broadcast`, `audit-log`, `export/{users,trips,payments}.csv` |

---

## 5. Lược đồ Cơ sở Dữ liệu (17 Bảng ORM)

Lược đồ SQL chuẩn hóa được xuất tự động tại [`server/app/db/schema.sql`](../server/app/db/schema.sql) và vận hành đồng nhất trên cả **SQLite** (dev) lẫn **Neon PostgreSQL 16** (prod, pool async + `sslmode=require`):

| Nhóm bảng | Các bảng (`17` bảng) | Thông tin lưu trữ & Ràng buộc chính |
| :--- | :--- | :--- |
| **Tài khoản & Khôi phục** | `users`, `password_reset_tokens` | Thông tin tài khoản, `UNIQUE lower(username)` & `lower(email)`, `google_sub`, `hashed_password`, `recovery_code_hash`, `password_changed_at`; token reset/OTP SHA-256 (`FK users.id ON DELETE CASCADE`). |
| **Chuyến đi** | `trips` | Cấu hình chuyến đi, `user_id` (`FK users.id ON DELETE CASCADE`) hoặc `session_id` (CHECK ít nhất 1 cột khác NULL), `itinerary_json` (mảng chặng), `companion_json` (chi tiêu thực tế, hành lý, neo đầu/cuối ngày), `swap_options_json`, `share_token` (`UNIQUE`). |
| **Địa điểm & Taxonomy 2 trục** | `places`, `place_types`, `cuisines`, `dishes`, `place_dishes`, `places_cache` | **1.212 địa điểm** ở **7 quận** (`places_catalog.json`), kèm `is_indoor`, giờ mở/đóng cửa, giá vé, `type_code`, `cuisine_code`, `meal_roles`, `best_times`; cây phân cấp `place_types` & `cuisines`, bảng trung gian `place_dishes` (`FK CASCADE`), và `places_cache`. |
| **Thanh toán & Hạn mức** | `subscriptions`, `payments`, `usage_counters` | Gói `free`/`plus` (`FK users.id CASCADE`), lịch sử giao dịch kèm `idempotency_key` (`UNIQUE`, `FK users.id SET NULL` giữ sổ kế toán), bộ đếm `ai_trips_per_month` nguyên tử theo `(owner_key, metric, period)`. Free: 30 chuyến AI/tháng cho mỗi tài khoản hoặc phiên khách, 90 chuyến/tháng cho mỗi IP khách. |
| **Thông báo & Vận hành** | `notifications`, `notification_reads`, `place_exposures`, `app_meta`, `admin_audit_log` | Thông báo cá nhân/broadcast (`uq_notifications_recipient_dedupe`), trạng thái đã đọc (`FK notifications.id CASCADE`), tần suất gợi ý/check-in `(owner_key, place_id)`, checksum catalog `app_meta`, và nhật ký kiểm toán admin (`FK admin_user_id SET NULL`). |

---

## 6. Động cơ AI (GPT Chính + Gemini Dự phòng + Fallback)

Phụ trách: **Lê Hữu Lam** (`gemini_service.py`, `llm_provider.py`, `meal_planning.py`, `swap_service.py`).

1. **Lựa chọn Provider & Bảo vệ chi phí (`OpenAICompatibleProvider`):**
   - Khi cấu hình `AI_API_KEY`, hệ thống chạy qua **OpenAI-compatible GPT** (`AI_PROVIDER`, `AI_BASE_URL`, `AI_MODEL`, chuỗi `AI_FALLBACK_MODELS`). Hỗ trợ tự động hạ chế độ cấu trúc JSON (`json_schema` → `json_object` → JSON thuần trong prompt) nếu model không hỗ trợ strict schema.
   - Bảo vệ chi phí & quota bằng `DailyTokenBudget` (**3.000.000 token/ngày**), khóa tạm model đến 0h giờ VN nếu một lần gọi vượt quá `AI_MAX_COST_PER_CALL`, giới hạn tối đa 2 request song song (`Semaphore(2)`) và deadline tổng `39.5s`.
   - Nếu provider chính lỗi hoặc hết hạn mức, chuyển sang **Google Gemini** (`google-genai`), và cuối cùng là bộ sinh **fallback tất định** trên catalog thực (không trừ quota tháng khi phải fallback).
2. **Chống bịa đặt & Sửa lịch Backtracking:**
   - Rút gọn danh sách ứng viên chất lượng cao bằng mã ngắn `P1..Pn` giữ độ dài prompt `<= 30.000` ký tự; kết hợp điểm sở thích, yêu cầu bắt buộc và điểm `PlaceExposure` (`shown_count + 2 * visited_count`) để giảm lặp lại quán cũ.
   - `_ground_itinerary` kiểm chứng 100% mã `P` về UUID thật, ghi đè metadata chuẩn từ DB, chống trùng thương hiệu (`brand`), kiểm tra giờ mở cửa/bữa ăn bằng bộ lập lịch backtracking `meal_planning.schedule` (tối đa 400 bước), sau đó `_fit_budget` & `_drop_districts_for_budget` điều chỉnh các điểm đắt để nằm trong ngân sách.
3. **Swap Prefetch (`swap_service.py`):** Sau khi tạo/mở chuyến đi, frontend gọi ngầm `POST /api/v1/ai/swap-prefetch` chuẩn bị sẵn ứng viên thay thế cùng loại/quận gần điểm hiện tại.

---

## 7. Geo/OSRM, Transit, Thích nghi, Lịch `.ics`, Billing & Admin CRM

- **Geo & OSRM (`GeoService`):** Proxy tìm địa chỉ và reverse geocoding qua Photon; định tuyến đường bộ qua OSRM (cache 7 ngày, pacing 1 req/s, tự cắt polyline từng chặng; fallback `Haversine × 1.3` khi OSRM timeout). Quy đổi 10 ngoại tệ qua `FxService` (cache 24h).
- **Transit & Thích nghi (`transit_calculator.py`, `contingency_service.py`, `adaptive_alternatives.py`):** Tính cước Grab / Xanh SM / Be theo cự ly thực tế; khi bật *Trời mưa* tìm điểm trong nhà thay thế từ DB và chuyển `grab_bike` → `grab_car` (nhân 1.5x, sàn 35.000đ); khi *Giờ cao điểm* cộng `+20 phút` hoặc gợi ý điểm cùng quận; bỏ qua mọi điểm đã `visited=true` (`HTTP 409`).
- **Lịch `.ics` (`calendar_service.py`):** Xuất chuỗi iCalendar chuẩn RFC 5545 kèm `VTIMEZONE` (`Asia/Ho_Chi_Minh`) và `VALARM -PT30M` theo đúng `travel_date`.
- **Hạn mức & Thanh toán (`billing_service.py`):** Áp dụng `INSERT ON CONFLICT` + `UPDATE WHERE count < limit` nguyên tử tránh race condition; vượt ngưỡng ném `PlanLimitReachedError` (`HTTP 402`).
- **Admin CRM (`admin_service.py`, `admin/*.py`):** Bắt buộc `email_verified=True` và email nằm trong `ADMIN_EMAILS`, ghi `AdminAuditLog` mọi thao tác xem/broadcast/xuất CSV (tự thêm nháy đơn chống CSV Formula Injection).

---

## 8. Xử lý Lỗi & Tổng quan Bảo mật

| Mã HTTP | Tình huống tiêu biểu | Hành vi xử lý chuẩn |
| :---: | :--- | :--- |
| `400 / 422` | Dữ liệu form sai ràng buộc, mật khẩu yếu, token reset sai | Trả chi tiết mã lỗi nghiệp vụ hoặc `HTTPValidationError` của Pydantic v2 |
| `401` | Thiếu hoặc JWT hết hạn / bị thu hồi sau đổi mật khẩu | `"AUTH_REQUIRED"` / `"AUTH_TOKEN_EXPIRED"` / `"AUTH_INVALID_CREDENTIALS"` |
| `402` | Vượt hạn mức số chuyến AI tháng hoặc số ngày/người theo gói | `PLAN_LIMIT_REACHED` (Frontend tự mở `PaywallModal`) |
| `403` | Cookie write thiếu `X-Requested-With` hoặc sai `Origin`, tắt mock billing | `"CSRF_REJECTED"`, `"MOCK_PAYMENT_DISABLED"` |
| `404` | Truy cập `trip_id` người khác, token chia sẻ đã thu hồi, `/admin` không đủ quyền | Trả `404 NOT_FOUND` đồng nhất để chống dò ID (IDOR prevention) |
| `409` | Đổi/sửa chặng đã `visited=true`, trùng username/email, xung đột ghi đồng thời | `"ITEM_VISITED_LOCKED"`, `"AUTH_USERNAME_TAKEN"`, `"RESOURCE_CONFLICT"` |
| `429` | Vượt rate limit đăng nhập, khôi phục, `/ai/concept`, `/ai/swap`, `/geo` | Trả `429 Too Many Requests` kèm thời gian chờ |
| `500 / 503` | Lỗi ngoài dự kiến hoặc hết hoàn toàn AI lẫn catalog | Trả JSON chung `INTERNAL_ERROR`, không bao giờ lộ stack trace hay secret |

### Checklist Bảo mật Thực tế
- [x] `httpOnly` Cookie (`__Host-sg_session`) + `CookieCSRFMiddleware` + Proxy Vercel `x-origin-secret`.
- [x] Băm mật khẩu & recovery code bằng `bcrypt` rounds=12; chính sách NIST + từ điển 10.001 mật khẩu phổ biến.
- [x] Xác minh chữ ký Google ID Token ở Backend; vô hiệu JWT cũ bằng `password_changed_at`.
- [x] Truy vấn 100% qua SQLAlchemy ORM tham số hoá; kiểm tra sở hữu tại server (`404`); lọc dữ liệu nhạy cảm trên link chia sẻ công khai.
- [x] Làm sạch input gửi sang AI (`_sanitize_user_text`, tách tag `<untrusted_user_input>`, mask PII, tuyệt đối không gửi email/username/GPS thật).
- [x] Quét bí mật tự động bằng Gitleaks 8.30.0 và kiểm thử bảo mật tự động trong CI.
- [ ] *Giới hạn đã ghi nhận:* Rate limiting hiện lưu trong RAM từng tiến trình (cần Redis nếu chạy đa worker); backup PostgreSQL đang phụ thuộc snapshot của Neon và cần bổ sung quy trình chạy `pg_dump` định kỳ.
