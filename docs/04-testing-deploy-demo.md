# 🚀 04. Kiểm Thử, Triển Khai, Quản Trị Rủi Ro & Kịch Bản Demo Bảo Vệ

> Tài liệu tổng hợp chiến lược kiểm thử tự động & thủ công, cấu hình deploy hiện hành, ma trận rủi ro và kịch bản thuyết trình demo ≤ 5 phút của nhóm 7 — đồng bộ với nhánh `main`.

## Mục lục
1. [Chiến lược & Hạ tầng Kiểm thử Tự động](#1-chiến-lược--hạ-tầng-kiểm-thử-tự-động)
2. [Ma trận Test Case Cốt lõi](#2-ma-trận-test-case-cốt-lõi)
3. [Tóm tắt Kiến trúc Deploy & Kiểm soát Quota](#3-tóm-tắt-kiến-trúc-deploy--kiểm-soát-quota)
4. [Quản lý Rủi ro & Kế hoạch Dự phòng](#4-quản-lý-rủi-ro--kế-hoạch-dự-phòng)
5. [Kịch bản Video Demo ≤ 5 Phút & Câu hỏi Phản biện](#5-kịch-bản-video-demo--5-phút--câu-hỏi-phản-biện)
6. [Checklist Tài liệu & Nộp bài Cuối kỳ](#6-checklist-tài-liệu--nộp-bài-cuối-kỳ)

---

## 1. Chiến lược & Hạ tầng Kiểm thử Tự động

| Tầng kiểm thử | Công cụ & Vị trí | Quy mô thực tế trên `main` | Phạm vi xác minh chính |
| --- | --- | --- | --- |
| **Backend Unit & Integration** | `pytest` (`server/app/tests/`) + `ruff` | **51 file (`676` hàm `test_*`)** | Auth/Cookie/CSRF, Password NIST & Recovery Code, Google GIS, OpenAPI contracts (74 paths), 17 bảng ORM, 1.212 địa điểm, GPT/Gemini Grounding & Fallback, Meal Backtracking, Swap Prefetch, OSRM/Photon/FX, Adaptive Rain/Rush/Budget, ICS RFC 5545, Billing Quota (`402`), Admin RBAC & CSV injection. |
| **Frontend Unit Tests** | `node --test` (`client/test/`) | **71 file (`530` lệnh `test()`)** | Bộ phân tích câu tiếng Việt (`sentenceParser`), logic Wizard 6 bước, Neo ngày & chặng về, thuật toán style bản đồ, nén ảnh 1080p, bảo mật header/proxy, đồng bộ 5 ngôn ngữ (`vi/en/zh/ko/ja`). |
| **End-to-End (E2E)** | Playwright Chromium (`e2e/tests/`) | **30 file spec (`83` test case tĩnh)** | Chạy thực trên Vite preview + FastAPI: luồng Landing → `/plan` → Concept → `/trip/:id`, check-in ảnh, sửa chi tiêu/hành lý, chia sẻ `/s/:token`, đăng nhập/đăng xuất, Paywall `402`. |
| **CI/CD Pipelines** | GitHub Actions (`.github/workflows/`) | **6 workflows** | `ci.yml` (Frontend build & bundle `<=155 kB`, Backend `ruff` + `pytest`, Postgres 16 startup smoke, Docker build, Gitleaks 8.30.0, `npm/pip audit`, Semgrep), `api-smoke.yml`, `e2e.yml`, `deploy.yml`, `post-deploy.yml`, `preview.yml`. |

**Lệnh chạy nhanh tại máy local:**
```bash
# 1. Backend
cd server && .venv/bin/pytest

# 2. Frontend
cd client && npm test && npm run build && node scripts/check-bundle.mjs dist

# 3. Preflight đầy đủ (bao gồm Gitleaks & E2E khi truyền --e2e)
bash tools/preflight.sh --fast
```

---

## 2. Ma trận Test Case Cốt lõi

| ID | Nhóm | Tên Test Case | Đầu vào / Thao tác | Kết quả kỳ vọng (Đã xác minh) |
| --- | --- | --- | --- | --- |
| `TC-01` | Auth / Cookie | Đăng nhập đặt `httpOnly` Cookie & CSRF | `POST /auth/login` hợp lệ; sau đó gửi `POST /trips/` có/không header `X-Requested-With: saigonguide` | Có header & Origin hợp lệ -> `201`; thiếu header hoặc sai Origin -> `403 CSRF_REJECTED`. |
| `TC-02` | Auth / Guest Claim | Khách tạo chuyến -> đăng ký gộp chuyến | Tạo trip kèm `x-session-id`, sau đó `POST /auth/register` kèm cùng `x-session-id` | `claimed_trips >= 1`; toàn bộ trip, thông báo và `PlaceExposure` chuyển sang `user_id` mới. |
| `TC-03` | Auth / Revocation | Đổi/Reset mật khẩu vô hiệu JWT cũ | Đổi mật khẩu qua `/auth/change-password` hoặc OTP, rồi dùng token cũ gọi `/auth/me` | Trả `401 AUTH_TOKEN_EXPIRED` do kiểm tra `password_changed_at`. |
| `TC-04` | Wizard `/plan` | Phân tích câu & Tạo nhanh luôn qua Bước 2 | Nhấn *Tạo nhanh* hoặc gõ 1 câu + *Tự điền* | Tự điền dữ liệu hợp lệ và nhảy tới Bước 2 để người dùng duyệt trước khi tạo. |
| `TC-05` | AI Grounding | Concept & Generate từ GPT/Fallback trên 1.212 điểm | `POST /ai/concept` -> `POST /ai/generate` (cả khi ngắt API key ngoài) | 100% `place_id` khớp catalog DB; nếu fallback không trừ quota tháng người dùng. |
| `TC-06` | AI Repair & Budget | Backtracking & ép ngân sách khi thiếu hoặc vượt | Budget rất thấp hoặc khung giờ hẹp | `meal_planning.schedule` sửa trùng/giờ đóng cửa; `_fit_budget` tối ưu giữ tổng dưới ngân sách. |
| `TC-07` | Swap Prefetch | Tải sẵn phương án đổi & khóa điểm đã đi | Mở `/trip/:id` gọi `/ai/swap-prefetch`; thử đổi điểm đã `visited=true` | Gợi ý đổi mở tức thì; điểm đã check-in bị chặn sửa bằng `409 ITEM_VISITED_LOCKED`. |
| `TC-08` | Geo & Day Anchor | Nối điểm về ngày `N` sang đầu ngày `N+1` + OSRM fallback | Đổi khách sạn cuối Ngày 1 trong `DayAnchorModal`; giả lập OSRM timeout | Chặng về Ngày 1 và chặng đầu Ngày 2 tự cập nhật; OSRM lỗi tự rơi về `Haversine × 1.3`. |
| `TC-09` | Adaptive | Chế độ Trời mưa & Giờ cao điểm | Bật *Trời mưa* (`POST /transit/adapt`) rồi tắt lại | Điểm ngoài trời đổi sang trong nhà cùng quận, `grab_bike -> grab_car` (1.5x), tắt trả về nguyên bản. |
| `TC-10` | Companion & Photo | Check-in ảnh ≤ 20 MB & lưu Chi tiêu/Hành lý Backend | Tải ảnh 15 MB ở Tab *Đi thực tế*; sửa thực chi ở Tab *Chi tiêu* rồi F5 | Ảnh nén về ≤ 1080p JPEG/WebP; `PATCH /trips/{id}/companion` giữ nguyên sau F5. |
| `TC-11` | Share & Privacy | Link `/s/:token` ẩn dữ liệu riêng tư & thu hồi | Tạo share link, mở không đăng nhập, rồi `DELETE /share` | Mở công khai bỏ sạch ngân sách, thực chi, check-in, tọa độ đầu; sau thu hồi trả `404`. |
| `TC-12` | Billing & Admin | Chặn vượt quota (`402`) & Admin RBAC (`ADMIN_EMAILS`) | User thường vượt 10 chuyến/tháng; user thường gọi `/api/v1/admin/overview` | Quota vượt mức trả `402 PLAN_LIMIT_REACHED`; `/admin/*` trả `404` với user không thuộc `ADMIN_EMAILS`. |

---

## 3. Tóm tắt Kiến trúc Deploy & Kiểm soát Quota

| Thành phần | Nền tảng | Chi tiết vận hành thực tế |
| --- | --- | --- |
| **Frontend & Proxy** | **Vercel** | Build từ `client/` qua GitHub Actions (`deploy.yml`); kiểm trần gzip bundle `<= 155 kB`; proxy `/api/*` sang Render gắn `x-origin-secret` kèm headers bảo mật (`HSTS`, `DENY`, `nosniff`, `CSP-Report-Only`). |
| **Backend Container** | **Render** (Oregon `us-west-2`) | Chạy từ `server/Dockerfile` qua `deploy.yml` Deploy Hook; kiểm `/health/ready` sau deploy. Gói Free tự sleep sau 15 phút (client gọi ấm `/api/v1/auth/config` ngay lúc người dùng bắt đầu điền `/plan`). |
| **Database** | **Neon PostgreSQL 16** (cùng vùng Oregon) | Tránh độ trễ xuyên lục địa (~200 ms/SQL khi khác vùng), SSL `sslmode=require`, checksum SHA-256 trong `app_meta` bỏ qua seed lại 1.212 dòng lúc cold start. |
| **AI Quota & Bảo vệ chi phí** | **GPT (OpenAI-compatible) + Gemini backup** | `DailyTokenBudget` (3M token/ngày), khóa model nếu phát sinh phí vượt `AI_MAX_COST_PER_CALL=0`, giới hạn token đầu ra `AI_MAX_OUTPUT_TOKENS=6000`, tối đa 2 request đồng thời, tự chuyển model dự phòng / fallback catalog. |
| **Bản đồ & Định tuyến** | **Esri / OSM / OSM France + OSRM / Photon** | Failover 3 nguồn tile nếu nhà mạng chặn; cache địa điểm/tuyến OSRM 7 ngày giảm tải API công cộng. |

---

## 4. Quản lý Rủi ro & Kế hoạch Dự phòng

| Rủi ro | Mức độ | Biện pháp đã triển khai trong hệ thống |
| --- | :---: | :--- |
| **API AI (GPT/Gemini) timeout hoặc chạm hạn mức** | Cao | Đa tầng failover (`OpenAICompatibleProvider` chuỗi model -> Gemini SDK -> Fallback catalog tất định 1.212 điểm), có `AbortController` phía client và không trừ quota tháng khi rơi về fallback. |
| **Render Free Tier "ngủ đông" khi mở web** | Trung bình | Trang web tự đánh thức backend ngầm qua `GET /api/v1/auth/config` ngay khi người dùng bắt đầu thao tác trên `/plan`; khi quay video hoặc bảo vệ mở sẵn `/health/ready` trước 2 phút và có `docker compose` local dự phòng offline. |
| **Chặn cookie chéo domain trên Safari / Trình duyệt chặt** | Cao | Đã xử lý triệt để bằng proxy `/api/*` cùng origin trên Vercel đặt cookie `__Host-sg_session` + `CookieCSRFMiddleware`. |
| **Rò rỉ PII gửi sang AI ngoài hoặc lộ link chia sẻ** | Cao | `_sanitize_user_text` gỡ SĐT/email, gói trong `<untrusted_user_input>`, không gửi email/username/GPS thật lên GPT; link chia sẻ lọc sạch thông tin cá nhân qua `_public_trip_projection`. |
| **Mất dữ liệu hoặc chưa có auto-backup DB ngoài Neon** | Trung bình | Khuyến nghị chạy `pg_dump` định kỳ trước mỗi cột mốc phát hành lớn (bổ sung vào quy trình vận hành Mục 4.4 báo cáo cuối kỳ). |

---

## 5. Kịch bản Video Demo ≤ 5 Phút & Câu hỏi Phản biện

### 5.1. Bố cục Video Demo ghép 5 clip ngắn (Tổng ≤ 4:50, 1080p)
1. **Clip 1 — Trang chủ & Định vị bài toán (~0:35):** Mở `/` trên production, xoay Landmark 81 3D, xem nhanh *Một ngày ở Sài Gòn* (1.212 điểm ở 7 quận) và nhấn nút đỏ **`Tạo lịch trình`**.
2. **Clip 2 — Trang `/plan` 6 bước & Concept GPT (~1:10):** Gõ 1 câu hoặc bấm **Tạo nhanh** -> chứng minh bước duyệt lại ngày/giờ, điểm xuất phát, bữa ăn/hoạt động, ngân sách tách riêng 10 ngoại tệ -> duyệt `ConceptDialog` -> AI GPT sinh lịch chi tiết.
3. **Clip 3 — Bản đồ 8 màu, Neo đầu/cuối ngày & Thích nghi (~1:05):** Chỉ rõ ghim vuông đầu/cuối vs ghim giọt nước 8 màu vs thẻ `→N`, đổi điểm quay về cuối ngày, bật *Trời mưa* (tự đổi sang điểm trong nhà & GrabCar) và bấm *Đổi địa điểm* (hiện ngay phương án Swap Prefetch).
4. **Clip 4 — Đi thực tế, Check-in ảnh & Chi tiêu/Hành lý (~0:55):** Sang tab *Đi thực tế* chọn gọi xe / check-in tải ảnh -> bản đồ chuyển chặng **nét liền xanh ngọc + `✓`** & khóa đổi điểm; sang tab *Chi tiêu* sửa thực chi & tích hành lý, tải lại trang xác nhận lưu ở Backend.
5. **Clip 5 — Bảo mật, Chia sẻ `/s/:token`, Lịch `.ics` & Admin CRM (~0:55):** Mở link chia sẻ công khai ở cửa sổ ẩn danh (chỉ rõ việc ẩn ngân sách & thông tin cá nhân), xuất `.ics` sang Google Calendar, lướt nhanh `/admin` chứng minh kiểm soát quyền `ADMIN_EMAILS` và `AdminAuditLog`.

### 5.2. Câu hỏi Phản biện Trọng tâm
- **Vì sao chọn kiến trúc Proxy `/api/*` cùng origin thay vì gọi thẳng backend?** -> Trình duyệt hiện đại (nhất là Safari) chặn cookie cross-site giữa `*.vercel.app` và `*.onrender.com`. Đặt proxy cùng origin giúp dùng `HttpOnly` Cookie (`__Host-sg_session`) an toàn tuyệt đối trước XSS thay vì lưu JWT trong `localStorage`.
- **Làm sao ngăn AI GPT/Gemini tự bịa địa điểm TP.HCM?** -> Prompt nén 1.212 điểm thực từ DB thành mã `P1..Pn`; bước grounding kiểm tra UUID thật, giờ mở cửa (backtracking `meal_planning.py`), chống trùng thương hiệu và ghi đè lại toàn bộ tọa độ/giá từ DB.
- **Chuyển đổi JSON/UTF-8 gửi lên server có phải là mã hoá không?** -> Không; đó chỉ là *encoding/serialization* định dạng dữ liệu. Việc mã hóa bảo mật trên đường truyền được đảm bảo bằng **HTTPS/TLS**, kết hợp `bcrypt` (rounds=12) cho mật khẩu và `sslmode=require` khi kết nối PostgreSQL.

---

## 6. Checklist Tài liệu & Nộp bài Cuối kỳ

- [x] Đồng bộ toàn bộ tài liệu (`README.md`, `docs/01`–`05`, `docs/openapi.yaml`) với nhánh `main`.
- [ ] Đóng băng 1 commit cố định trên `main` cho toàn bộ đo đạc (Eval Set 25 câu, Latency 50 request p50/p95, Red-Team 20 câu, Pilot 6–8 người + SUS 10 câu) và quay Video Demo.
- [ ] Hoàn thiện Báo cáo Kỹ thuật cuối kỳ PDF (Mục 4.1 → 4.5 + Pilot Report 2 trang + Phụ lục).
- [ ] Hoàn thiện bộ 9 Slide thuyết trình PDF (20 phút) và Video Demo MP4 `≤ 5 phút`.
- [ ] Kiểm tra link Google Drive công khai bằng tài khoản Gmail/tab ẩn danh khác, nộp đủ trên Moodle (`Slide PDF`, `link_video_demo.txt`, `BaoCao PDF`).
