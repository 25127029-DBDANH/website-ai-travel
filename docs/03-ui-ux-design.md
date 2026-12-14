# 🎨 03. Hệ Thống Thiết Kế Giao Diện & Trải Nghiệm (UI/UX Design System)

> Đồng bộ 100% với mã nguồn Frontend hiện tại trên `main` (`client/src/`): thống nhất font **Be Vietnam Pro**, trang lập lịch riêng `/plan`, modal `ConceptDialog` tối giản và Workspace 3 chế độ `/trip/:id` với bản đồ đa sắc lộ trình OSRM.

## Mục lục
1. [Design System (Màu sắc, Typography & Spacing)](#1-design-system-màu-sắc-typography--spacing)
2. [Hệ thống Trang & Wireframes Hiện hành](#2-hệ-thống-trang--wireframes-hiện-hành)
3. [Tương tác Chi tiết & Thiết kế Bản đồ Nâng cấp](#3-tương-tác-chi-tiết--thiết-kế-bản-đồ-nâng-cấp)

---

## 1. Design System (Màu sắc, Typography & Spacing)

### 1.1. Bảng màu & Ngôn ngữ thị giác Sài Gòn
Giao diện mang tông giấy ấm và sơn mài đặc trưng kết hợp phân màu rõ ràng cho trạng thái di chuyển:

| Nhóm Token | Giá trị chủ đạo | Mục đích sử dụng |
| --- | --- | --- |
| **Saigon Paper / Cream** | `#FAF6EE` / `#FFFFFF` (`vn-paper`) | Nền trang và bề mặt thẻ đọc thoáng dịu mắt ngoài trời |
| **Saigon Lacquer / Crimson** | `#C83E2B` (`vn-lacquer`) | Nút hành động chính (CTA *Tạo lịch trình*, *Đồng ý tạo lịch*), chặng đang di chuyển |
| **Saigon Ink** | `#1E1B18` / `#5C554E` (`vn-ink`) | Tiêu đề, văn bản chính & mô tả phụ tương phản cao |
| **Emerald Success** | `#059669` / `#ECFDF5` | Điểm đã check-in (`✓`), chặng đường nét liền đã đi, trạng thái trong ngân sách |
| **Upcoming Route Blue** | `#3B82F6` | Đường nét đứt mảnh của các chặng kế tiếp chưa đi |
| **Amber / Warning** | `#D97706` / `#FFFBEB` | Cảnh báo giờ cao điểm, gần chạm ngân sách, món ăn địa phương |

### 1.2. Bảng 8 màu Ghim Bản Đồ (`STOP_PIN_COLORS`)
Từ bản nâng cấp giao diện PR #141 & #156, thay vì dùng chung một màu gây nhầm lẫn trên bản đồ nhiều điểm, mỗi điểm dừng theo thứ tự được gán **một màu riêng biệt** từ bảng 8 màu tương phản cao, đồng bộ trực tiếp với số thứ tự/nhãn trên danh sách Timeline bên phải.

### 1.3. Typography đồng nhất (`Be Vietnam Pro`)
- Toàn bộ website (Landing Page, Wizard `/plan`, `ConceptDialog`, `/trip/:id`, `/settings`, `/pricing`, `/admin/*`) sử dụng **duy nhất bộ font cơ bản `Be Vietnam Pro`** (nạp từ Google Fonts trong `client/index.html`, khai báo qua `sans` và `display` trong `client/tailwind.config.js`), loại bỏ các font chữ bay/trang trí gây rối mắt và đảm bảo dấu tiếng Việt rõ nét ở mọi kích thước.
- Trọng số chuẩn: Heading `700–800`, Label/Badge `500–600`, Body/Mô tả `400` (`line-height: 1.5–1.6`), Số tiền & Cự ly dùng `tabular-nums` để căn thẳng hàng khi so sánh chi phí.

### 1.4. Đa ngôn ngữ & Responsive
- Hỗ trợ tức thì **5 ngôn ngữ** qua `I18nContext`: Tiếng Việt (`vi`), English (`en`), 简体中文 (`zh`), 한국어 (`ko`), 日本語 (`ja`), kiểm chứng khớp 100% key bằng unit test tự động.
- Bố cục responsive từ mobile (`375px`) đến desktop (`1280px+`), thanh header co giãn sạch sẽ giữ nút Đăng xuất hiển thị ở mọi độ rộng desktop (PR #157).

---

## 2. Hệ thống Trang & Wireframes Hiện hành

### 2.1. Trang chủ (`/` — `LandingPage.jsx`)
- **Thanh điều hướng:** Logo sơn mài *Sài Gòn Guide*, *Chuyến đi của tôi* (`/trips`), *Bảng giá* (`/pricing`), nút đỏ nổi bật **`Tạo lịch trình ->`** (điều hướng hẳn sang trang riêng `/plan`), chọn **5 ngôn ngữ**, chuông thông báo, cài đặt, hồ sơ người dùng & nút đăng xuất.
- **Hero & Landmark 81 3D:** 4 khung ảnh xoay vòng từ 50 ảnh TP.HCM (`heroPhotoPool.js`) + tháp Landmark 81 3D tương tác (`Three.js / R3F`, kèm `CanvasErrorBoundary` và SVG fallback).
- **Trải nghiệm mẫu & Dữ liệu thực:** Câu chuyện tương tác *"Một ngày ở Sài Gòn"* (7 điểm, chọn 8 loại phương tiện so sánh cước 3 hãng), thống kê **1.212 địa điểm tại 7 quận** (`ZonesSection`), và FAQ.

### 2.2. Trang Lập lịch Riêng (`/plan` — `PlanTripPage.jsx` & `TripForm.jsx`)
Khi nhấn **Tạo lịch trình**, ứng dụng mở trang mới hoàn toàn `/plan` thay vì cuộn xuống giữa trang chủ. Wizard gồm **6 bước** liên hoàn:
1. **Bước 1 (`start` — Mô tả chuyến đi):** Ô gõ 1 câu tự nhiên (*"2 ngày ở Quận 1 với gia đình 4 người, 3 triệu..."*) + nút **`Tự điền từ mô tả`**, nút **`Tạo nhanh`** nằm cùng hàng giúp tạo ngay bộ thông số mẫu không cần nhập câu, và nút **`Tự chọn từng bước`**. Mọi lựa chọn nhanh đều nhảy về Bước 2 để người dùng duyệt lại từng bước.
2. **Bước 2 (`when_where` — Thời gian & Điểm xuất phát):** Số ngày (1–7 Free / 14 Plus), ngày khởi hành, giờ mặc định hoặc chỉnh riêng từng ngày, tìm địa chỉ xuất phát Photon + ghim bản đồ mini, chọn quận muốn đi.
3. **Bước 3 (`day_plan` — Bữa ăn & Lịch từng buổi):** Bật/tắt Sáng–Trưa–Tối và chọn 9 loại hoạt động theo từng buổi Sáng/Chiều/Tối, hiển thị số địa điểm khả dụng theo thời gian thực.
4. **Bước 4 (`who` — Thông tin đoàn):** Kiểu đoàn (`solo`/`couple`/`friends`/`family`), số thành viên (1–20), cờ trẻ em/người lớn tuổi, phương tiện chính.
5. **Bước 5 (`budget` — Ngân sách riêng biệt):** Tách thành bước độc lập hỗ trợ chọn **10 đơn vị tiền tệ** tự quy đổi VND + nút chọn nhanh.
6. **Bước 6 (`options` — Tùy chọn riêng biệt):** Tách riêng và mở thẳng gồm tìm tối đa 5 điểm bắt buộc ghé, tối đa 3 quận tránh, ăn kiêng, ưu tiên trong nhà và ghi chú đặc biệt.

### 2.3. Modal Duyệt Concept (`ConceptDialog.jsx`)
- Thiết kế tối giản, tách rõ phần **Điểm nổi bật**, chip **Các quận dự kiến**, và **Lộ trình gợi ý** dạng thẻ theo từng ngày có nút *Xem chi tiết / Thu gọn*.
- Khoá cuộn mượt `Lenis` của trang nền (`hcmc-scroll-lock`) để thao tác cuộn bên trong modal chính xác, nút huỷ ngang (`AbortController`) và nút **`Đồng ý, tạo lịch trình ->`**.

### 2.4. Không gian Làm việc Chuyến đi (`/trip/:id` — `TripPage.jsx`)
```
┌────────────────────────────────────────────────────────────────────────────┐
│  [Ngày 1] [Ngày 2] ...       [Lịch trình] [Đi thực tế] [Chi tiêu] [⋯]      │
├──────────────────────────────────────┬─────────────────────────────────────┤
│  🗺️ BẢN ĐỒ NGÀY 1                    │ 📋 1.250.000đ / 3.000.000đ          │
│  [Ghim vuông đầu/cuối]               │  • Xuất phát Ngày 1 [Dùng GPS|Đổi] │
│  [Ghim giọt nước 8 màu: 1, 2, 3...]  │  • Chặng →1: GrabCar · 4.2km · 48k  │
│  • Xanh ngọc nét liền = Đã đi        │  • [Card 3 tầng: Điểm 1] [Đổi điểm] │
│  • Đỏ nét đứt động   = Đang đi       │  • ...                              │
│  • Xanh dương mảnh   = Kế tiếp       │  • Chặng về / Khách sạn [Đổi điểm]  │
│  [Chú thích + Chip giờ cao điểm]     │  [🌧️ Trời mưa] [⏰ Cao điểm] [.ICS] │
└──────────────────────────────────────┴─────────────────────────────────────┘
```
*(Tab `Tổng kết` cũ đã loại bỏ khỏi thanh chính; `Kỷ niệm ảnh Photobook`, `Chia sẻ`, `Nhân bản` đặt gọn trong nút menu `⋯`.)*

---

## 3. Tương tác Chi tiết & Thiết kế Bản đồ Nâng cấp

- **Phân biệt hình học & màu sắc trên `TripMap.jsx`:**
  - **Điểm dừng:** Ghim giọt nước đánh số `1..N`, mỗi điểm một màu riêng (`STOP_PIN_COLORS`), chuyển thành dấu tích `✓` khi đã check-in.
  - **Điểm xuất phát & Điểm quay về/khách sạn:** Ghim **hình vuông bo góc** màu tối để không lẫn với các điểm tham quan.
  - **Thẻ đánh dấu tuyến đi (`→1`, `→2`, `✓1`):** Dùng **hình chữ nhật bo góc** đồng màu với điểm đến thay cho hình tròn, gắn `z-index` nổi rõ phía trên đường đi để tránh nhầm với điểm dừng.
  - **Đường nối lộ trình OSRM có viền trắng:** Chặng đã đi tô **xanh ngọc nét liền**, chặng đang di chuyển tô **đỏ nét đứt động đậm ngang tuyến đã đi**, chặng kế tiếp tô **xanh dương nét đứt mảnh hơn**. Toàn bộ chú thích màu và chip giờ cao điểm đặt gọn **bên ngoài khung bản đồ** để không che khuất đường phố.
- **Tự động chuyển nguồn bản đồ nền (`mapTiles.js`):** Tự failover tuần tự qua Esri World Street Map → OpenStreetMap → OSM France khi tile gặp lỗi mạng tại Việt Nam.
- **Trang Cài đặt (`/settings`) & Admin CRM (`/admin/*`):** `/settings` hiển thị thông tin gói cước, giải thích quyền riêng tư Cookie, quản lý mã khôi phục 12 ký tự, xác thực email OTP, đổi mật khẩu và xóa tài khoản; `/admin/*` cung cấp 8 màn hình CRM tối giản chuẩn bảng điều khiển chỉ đọc + xuất CSV + broadcast.
