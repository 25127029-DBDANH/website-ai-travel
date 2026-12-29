# 📋 01. Đặc Tả Dự Án, Phạm Vi & Luồng Người Dùng (Project Specification)

> **Tài liệu hợp nhất:** Đặc tả sản phẩm, đối tượng người dùng, phạm vi chức năng và luồng trải nghiệm cho **Sài Gòn Guide** (`https://website-ai-travel.vercel.app/`), đồng bộ 100% với mã nguồn `main`.
> *(Phân công sở hữu mã nguồn xem tại [`README.md`](../README.md)).*

## Mục lục
1. [Tổng quan Dự án & Lý do lựa chọn](#1-tổng-quan-dự-án--lý-do-lựa-chọn)
2. [Nguyên tắc Sản phẩm Cốt lõi](#2-nguyên-tắc-sản-phẩm-cốt-lõi)
3. [Phạm vi Tính năng (Scope)](#3-phạm-vi-tính-năng-scope)
4. [Đặc tả chi tiết các Chức năng chính](#4-đặc-tả-chi-tiết-các-chức-năng-chính)
5. [Luồng Trải nghiệm Người dùng (User Flow)](#5-luồng-trải-nghiệm-người-dùng-user-flow)

---

## 📌 1. Tổng quan Dự án & Lý do lựa chọn

- **Tên sản phẩm:** **Sài Gòn Guide** — Trợ lý AI Lập Kế Hoạch & Đồng Hành Du Lịch TP. Hồ Chí Minh (`https://website-ai-travel.vercel.app/`).
- **Vấn đề giải quyết:** Người đi du lịch tự túc hoặc dạo chơi cuối tuần tại TP.HCM thường mất hàng giờ mở nhiều ứng dụng (Google Maps, blog review, bảng tính chi phí) nhưng vẫn dễ chọn nhầm quán đóng cửa, xếp lộ trình chồng chéo trái tuyến giữa các quận, vượt ngân sách hoặc bị động khi gặp mưa bất chợt và kẹt xe giờ cao điểm.
- **Giải pháp:** Ứng dụng web toàn trình kết hợp **AI (GPT / OpenAI-compatible chính + Gemini dự phòng + fallback tất định)** với dữ liệu thực tế đã xác minh để sinh lịch trình hợp khung giờ mở cửa, gom cụm theo quận, trực quan hóa trên bản đồ định tuyến thực **OSRM**, theo dõi chi tiêu — hành lý đồng bộ backend và tự thích nghi khi trời mưa / giờ cao điểm / vượt ngân sách.
- **Phạm vi dữ liệu & Ngôn ngữ:**
  - **1.212 địa điểm TP.HCM** thuộc **7 quận trọng điểm** (Quận 1, Quận 3, Quận 5, Quận 10, Quận 11, Bình Thạnh, Thủ Đức) cùng phân loại 2 trục (loại hình & ẩm thực/món ăn).
  - **5 ngôn ngữ giao diện:** Tiếng Việt, English, 简体中文, 한국어, 日本語; quy đổi **10 đơn vị tiền tệ** sang VND qua `/api/v1/fx/rates`.
- **4 nhóm đối tượng người dùng mục tiêu:**
  1. Du khách trẻ, cặp đôi, nhóm bạn hoặc gia đình (1–20 người) lên kế hoạch tham quan 1–14 ngày tại TP.HCM.
  2. Du khách quốc tế cần giao diện đa ngôn ngữ và quy đổi ngân sách ngoại tệ sang VND.
  3. Người dùng chú trọng kiểm soát chi phí, cần tách rõ vé tham quan, ăn uống và cước di chuyển từng chặng.
  4. Quản trị viên vận hành hệ thống qua cổng Admin CRM chỉ đọc `/admin/*` (giám sát người dùng, chuyến đi, gói cước, nhật ký kiểm toán và phát thông báo).

---

## 🧭 2. Nguyên tắc Sản phẩm Cốt lõi

1. **Trải nghiệm ngay không rào cản & Gộp chuyến liền mạch (Guest-first + Claim):** Khách vãng lai tạo lịch trình trực tiếp qua `x-session-id`, xem chuyến mẫu `/trip/demo` không cần tài khoản; khi đăng ký hoặc đăng nhập (`httpOnly` Cookie / Google GIS), hệ thống tự động gộp toàn bộ chuyến đi, thông báo và lịch sử đa dạng hoá (`PlaceExposure`) vào tài khoản mới.
2. **Dữ liệu thực tế chống bịa đặt (100% Grounding):** AI chỉ được chọn điểm dừng từ **1.212 địa điểm đã kiểm chứng** bằng cơ chế ánh xạ mã ngắn `P1..Pn` → UUID thật trong DB và ghi đè lại toàn bộ tọa độ, địa chỉ, giờ mở cửa, chi phí ước tính từ catalog.
3. **Lập kế hoạch trực quan có duyệt từng bước (`/plan`):** Hỗ trợ 3 chế độ khởi tạo trên trang lập lịch riêng biệt — mô tả 1 câu tiếng Việt/Anh, **Tạo nhanh** không cần nhập, hoặc tự chọn 6 bước — nhưng luôn cho phép người dùng rà soát lại thời gian, điểm xuất phát, hoạt động từng buổi, ngân sách và tuỳ chọn trước khi AI gợi ý Concept.
4. **Thích nghi thời gian thực (Adaptive by Default):** Sẵn sàng chuyển điểm ngoài trời sang điểm trong nhà khi trời mưa (`is_indoor=True`, nâng GrabBike → GrabCar), cộng đệm +20 phút khi kẹt giờ cao điểm (17:00–19:00), hoặc tối ưu điểm tiết kiệm khi vượt ngân sách.
5. **Khép kín Trước → Trong → Sau chuyến đi:** Tích hợp chỉ đường Google Maps, gọi xe 3 hãng (Grab, Xanh SM, Be), nhắc giờ + GPS cục bộ trên thiết bị, check-in ảnh (nén tối đa 1080p), sổ chi tiêu & hành lý đồng bộ Backend, xuất lịch `.ics` (RFC 5545) và chia sẻ công khai bảo vệ quyền riêng tư (`/s/:token`).
6. **Chuyên nghiệp hoá vai trò AI (Không Persona):** Loại bỏ hoàn toàn chọn giọng điệu giả lập; AI giữ vai trò cố vấn du lịch bản địa TP.HCM ngắn gọn, thực tế và nhất quán.

---

## 🎯 3. Phạm vi Tính năng (Scope)

| Nhóm | Tính năng | Trạng thái & Chi tiết thực tế trên `main` |
|---|---|---|
| **Cốt lõi** | **Khách (`x-session-id`), `httpOnly` Cookie Auth, Google GIS & Recovery** | Hoàn thiện. Hỗ trợ username/password (`bcrypt` rounds=12), Google Identity Services One-Tap, phiên cookie `__Host-sg_session` qua proxy `/api` + `CookieCSRFMiddleware`, mã khôi phục 12 ký tự Crockford, OTP xác thực/đổi email và reset mật khẩu qua email. |
| **Cốt lõi** | **Trang lập lịch riêng `/plan` — Wizard 6 bước + Nhập 1 câu + Tạo nhanh** | Hoàn thiện. 6 bước: *(1) Khởi đầu / Tạo nhanh / Mô tả 1 câu*, *(2) Ngày giờ & Điểm xuất phát Photon*, *(3) Bữa ăn & 9 loại hoạt động theo 3 buổi*, *(4) Thông tin đoàn & Phương tiện*, *(5) Ngân sách 10 ngoại tệ (tách bước riêng)*, *(6) Điểm bắt buộc / Tránh quận / Ăn kiêng / Ghi chú (tách bước riêng)*. Lưu nháp `DRAFT_VERSION=7`. |
| **Cốt lõi** | **AI Engine (GPT chính + Gemini dự phòng + Fallback) & Concept Dialog** | Hoàn thiện. Gọi `/api/v1/ai/concept` → người dùng duyệt trên `ConceptDialog` gọn tối giản (khoá cuộn nền, huỷ ngang qua `AbortController`) → gọi `/api/v1/ai/generate` kèm backtracking (`meal_planning.py`) và tự ép vừa ngân sách (`_fit_budget`). |
| **Cốt lõi** | **Không gian làm việc 3 Chế độ `/trip/:id` & Bản đồ OSRM nâng cấp** | Hoàn thiện. Gồm 3 tab: **Lịch trình**, **Đi thực tế**, **Chi tiêu** + menu `⋯` (*Kỷ niệm ảnh Photobook & Story Card*, *Chia sẻ*, *Nhân bản*). Bản đồ Leaflet hiển thị 8 màu ghim giọt nước riêng từng điểm, ghim vuông bo góc đầu/cuối, tuyến OSRM nét liền xanh ngọc (đã đi) / đỏ nét đứt động (đang đi) / xanh dương mảnh (kế tiếp), thẻ chữ nhật `→N`/`✓N` và legend ngoài bản đồ. |
| **Cốt lõi** | **Neo điểm xuất phát & Chặng quay về từng ngày (`DayAnchorModal`)** | Hoàn thiện. Tự động nối điểm kết thúc/khách sạn ngày `N` thành điểm xuất phát ngày `N+1`, tính cước & thời gian chặng đầu/chặng cuối và đồng bộ backend. |
| **Cốt lõi** | **Smart Swap + Tìm sẵn nền (`Swap Prefetch`)** | Hoàn thiện. Nền tự tìm sẵn ứng viên thay thế qua `POST /api/v1/ai/swap-prefetch` để mở modal có ngay lựa chọn; đổi tuỳ chỉnh qua `/api/v1/ai/swap` và khoá điểm đã `visited=true` (`HTTP 409`). |
| **Nâng cao** | **Thích nghi Mưa / Giờ cao điểm / Tối ưu ngân sách** | Hoàn thiện (`POST /api/v1/transit/adapt` & `/alternatives`). Chọn phương án thay thế thực từ catalog 1.212 địa điểm, hoàn nguyên chính xác khi tắt chế độ mưa. |
| **Nâng cao** | **Đi thực tế, Check-in ảnh 1080p & Chi tiêu/Hành lý Backend** | Hoàn thiện. Nhắc giờ & cảnh báo gần điểm bằng GPS cục bộ (không gửi tọa độ lên server), đặt xe Grab/Xanh SM/Be, upload ảnh tối đa 20 MB nén 1080p, lưu chi tiêu & hành lý tại `GET/PATCH /trips/{id}/companion`. |
| **Nâng cao** | **Chia sẻ `/s/:token` & Xuất lịch `.ics` / Google Calendar** | Hoàn thiện. Lọc bỏ mọi thông tin riêng tư (ngân sách, thực chi, check-in, tọa độ bắt đầu) trên link công khai; xuất `.ics` chuẩn RFC 5545 + mở trang nhập Google Calendar. |
| **Vận hành** | **Gói cước Free/Plus (`/pricing`), Thông báo & Admin CRM (`/admin/*`)** | Hoàn thiện. Hạn mức nguyên tử (`HTTP 402`), Mock Checkout có `Idempotency-Key`, chuông thông báo + banner trạng thái AI, 8 trang Admin CRM chỉ đọc + Broadcast + xuất CSV an toàn (`ADMIN_EMAILS`). |

---

## 📋 4. Đặc Tả Chi Tiết Các Chức Năng Chính

### 4.1. Xác thực, Phiên `httpOnly` Cookie & Phục hồi tài khoản
- **Đăng ký / Đăng nhập:** Hỗ trợ tài khoản nội bộ (`username`, `password` đạt chuẩn NIST tra từ điển 10.001 mật khẩu phổ biến, băm `bcrypt` rounds=12) và Google Sign-In (`POST /api/v1/auth/google` kiểm định ID Token qua thư viện Google).
- **Bảo vệ phiên:** Server đặt JWT HS256 (hạn 7 ngày) vào cookie `HttpOnly` (`__Host-sg_session` trên HTTPS production, `sg_session` ở localhost). Mọi request ghi có cookie đều bị `CookieCSRFMiddleware` kiểm tra header `X-Requested-With: saigonguide` và `Origin` hợp lệ. Đăng xuất gọi `POST /api/v1/auth/logout` xoá cookie.
- **Khôi phục & Bảo mật tài khoản:** Cấp mã khôi phục **12 ký tự Crockford Base32** (xoay vòng sau khi dùng), xác thực/đổi email qua **OTP 6 số** (khóa sau 5 lần sai), đặt lại mật khẩu qua link email (client xoá token trên URL bằng `history.replaceState`), vô hiệu mọi JWT cũ qua dấu thời gian `password_changed_at`, và cho phép xoá vĩnh viễn tài khoản sau khi xác thực lại.

### 4.2. Wizard Lập Lịch 6 Bước (`/plan`) & Bộ Phân Tích Câu Tiếng Việt
- **Bước 1 (`start`):** Cho phép gõ mô tả tự nhiên (`sentenceParser.js` tách số ngày, ngày khởi hành, ngân sách `k/tr/triệu/m`, đoàn người, quận có xử lý phủ định *"trừ quận..."*, phương tiện, ăn kiêng) hoặc nhấn **Tạo nhanh** nạp bộ tham số mẫu hợp lệ ngay lập tức — cả hai đều chuyển sang **Bước 2** để người dùng rà từng bước.
- **Bước 2 (`when_where`):** Thiết lập số ngày (1–7 ngày Free, tối đa 14 ngày Plus), ngày đi, giờ đi/về chung hoặc riêng từng ngày (`>= 240 phút`/ngày), tìm kiếm điểm xuất phát qua Photon (`StartAddressMap`) và chọn quận ưu tiên.
- **Bước 3 (`day_plan`):** Bật/tắt Sáng–Trưa–Tối (gần tuyến hay theo quận/món) và chọn **9 loại hoạt động** cho 3 buổi (tối đa 2 loại/buổi; hoạt động đêm chỉ mở ở buổi tối), hiển thị số điểm phù hợp theo thời gian thực qua `/api/v1/places/activity-availability`.
- **Bước 4–6 (`who`, `budget`, `options`):** Chọn đoàn người & phương tiện (đi bộ, xe máy/GrabBike, ô tô/GrabCar, xe buýt, tự lái); nhập ngân sách bằng 10 ngoại tệ quy đổi về VND (`budget` tách riêng); chọn tối đa 5 điểm bắt buộc ghé, 3 quận muốn tránh, ăn kiêng, ưu tiên trong nhà và ghi chú (`options` tách riêng mở thẳng).

### 4.3. Động cơ AI & Quản trị Đổi điểm
- **Concept & Lập lịch:** Frontend gọi `POST /api/v1/ai/concept` hiện modal gọn gàng cho người dùng duyệt (hoặc quay lại sửa), sau đó gọi `POST /api/v1/ai/generate` sinh lịch trình từng ngày đã điền sẵn khoảng cách và cước xe từng chặng.
- **Đảm bảo chất lượng lịch trình:** Backend lọc địa điểm từ 1.212 địa điểm TP.HCM theo rating, tránh trùng thương hiệu (`brand`), cân bằng đa dạng dựa trên lịch sử `place_exposures`, kiểm tra khung giờ mở cửa/bữa ăn bằng thuật toán backtracking (`meal_planning.py`) và tự điều chỉnh giảm điểm đắt khi vượt ngân sách.
- **Tìm sẵn & Đổi điểm:** Ngay khi mở `/trip/:id`, nền gọi `POST /api/v1/ai/swap-prefetch` chuẩn bị sẵn phương án thay thế cho từng điểm dừng; người dùng có thể chọn ngay hoặc nhập lý do riêng gọi `POST /api/v1/ai/swap`.

### 4.4. Không gian `/trip/:id` (3 Chế độ + Bản đồ + Companion + Chia sẻ + Lịch)
- **Tab 1 — Lịch trình & Bản đồ Leaflet:**
  - Bản đồ hiển thị 8 màu ghim giọt nước phân biệt rõ từng điểm dừng, ghim vuông bo góc cho điểm xuất phát/quay về; tuyến đường phân biệt chặng **đã đi** (xanh ngọc nét liền), **đang đi** (đỏ nét đứt động nổi bật) và **kế tiếp** (xanh dương mảnh), thanh chú thích đặt gọn ngoài khung bản đồ.
  - Quản lý điểm xuất phát & chặng về/khách sạn cuối mỗi ngày (`DayAnchorModal`), mở tuyến Google Maps, xuất `.ics`, bật 3 chế độ thích nghi (*Trời mưa / Giờ cao điểm / Tối ưu chi phí*).
- **Tab 2 — Đi thực tế (`Live Companion`):** Theo dõi chặng tiếp theo, nhắc giờ tự động, cảnh báo khi tới gần qua GPS trình duyệt (không gửi lên server), bảng so sánh cước 3 hãng Grab / Xanh SM / Be (`RidePickerModal`), và check-in chụp/tải ảnh (nén ≤ 1080p) kèm khóa chặng ở server.
- **Tab 3 — Chi tiêu & Hành lý:** Tổng hợp tiền vé, ăn uống, cước xe từng chặng & chặng về theo số thành viên; chỉnh sửa số tiền thực chi, thêm chi tiêu ngoài lịch, đánh dấu checklist hành lý và đồng bộ tức thì lên Backend (`/companion`).
- **Menu mở rộng (`⋯`):** Mở **Kỷ niệm ảnh (Photobook & Story Card)** xuất ảnh kỷ niệm từ album check-in, tạo/huỷ link **Chia sẻ `/s/:token`** ẩn thông tin riêng tư, và **Nhân bản** chuyến đi.

### 4.5. Gói cước, Thông báo & Admin CRM (`/admin/*`)
- **Hạn mức & Gói cước:** Theo dõi quota tháng (`ai_trips_per_month`) ở server; gói **Đại Trà (Free)** miễn phí 30 chuyến/tháng cho mỗi tài khoản hoặc phiên khách, tối đa 90 chuyến/tháng cho mỗi IP khách, tối đa 7 ngày; gói **Chất lượng cao (Plus)** mở rộng tới 100 chuyến/tháng, tối đa 14 ngày mỗi chuyến.
- **Cổng Admin CRM:** Tài khoản có email đã xác minh trong `ADMIN_EMAILS` được mở `/admin/*` gồm 8 màn hình theo dõi chỉ số tăng trưởng, người dùng, chuyến đi, đăng ký, thanh toán, lịch sử audit, phát thông báo broadcast và tải CSV (đã xử lý chống chèn công thức Excel).

---

## 🗺️ 5. Luồng Trải Nghiệm Người Dùng (User Flow)

```mermaid
flowchart TD
    Start(["Người dùng mở Website /"]) --> Choice{"Xem mẫu hay Lập lịch mới?"}
    Choice -- "Xem chuyến mẫu" --> DemoTrip["Mở /trip/demo (chỉ đọc, không cần đăng nhập)"]
    Choice -- "Tạo lịch trình" --> PlanPage["Mở trang /plan — Wizard 6 bước"]

    PlanPage --> Step1{"Chọn cách bắt đầu ở Bước 1"}
    Step1 -- "Gõ 1 câu mô tả" --> Parse1["sentenceParser điền sẵn -> Nhảy về Bước 2 duyệt"]
    Step1 -- "Bấm Tạo nhanh" --> Quick1["Nạp lịch mẫu đầy đủ -> Nhảy về Bước 2 duyệt"]
    Step1 -- "Tự chọn từng bước" --> Step26["Duyệt Bước 2 -> 6 (Ngày/Giờ/Điểm đi -> Bữa ăn/Hoạt động -> Đoàn -> Ngân sách -> Tùy chọn)"]
    Parse1 --> Step26
    Quick1 --> Step26

    Step26 --> ConceptCall["POST /api/v1/ai/concept -> ConceptDialog"]
    ConceptCall -- "Quay lại chỉnh" --> Step26
    ConceptCall -- "Đồng ý (không huỷ)" --> GenCall["POST /api/v1/ai/generate -> Lưu & mở /trip/:id"]

    GenCall --> AuthHint{"Đã đăng nhập chưa?"}
    AuthHint -- "Đang là Khách (x-session-id)" --> SaveBanner["Hiện banner gợi ý Đăng nhập/Google GIS -> Gộp chuyến vào tài khoản"]
    AuthHint -- "Đã có Cookie JWT" --> Workspace

    GenCall --> Workspace["Workspace 3 Chế độ (/trip/:id)"]
    Workspace --> Tab1["Tab 1: Lịch trình + Bản đồ OSRM (8 màu pin, Neo đầu/cuối ngày, Swap Prefetch, Mưa/Cao điểm/Tiết kiệm, .ICS)"]
    Workspace --> Tab2["Tab 2: Đi thực tế (GPS cục bộ, Grab/Xanh SM/Be, Check-in ảnh ≤1080p -> Khoá 409 & Đổi nét liền ✓)"]
    Workspace --> Tab3["Tab 3: Chi tiêu & Hành lý (Sửa thực chi, phát sinh, checklist -> Sync Backend /companion)"]
    Workspace --> Overflow["Menu ⋯: Photobook/Story Card · Chia sẻ /s/:token · Nhân bản"]
```
