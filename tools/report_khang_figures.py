"""Build high-resolution report diagrams for Khang's T-03 handoff."""

from __future__ import annotations

from pathlib import Path

from PIL import Image, ImageDraw, ImageFont
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen import canvas


ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "figures"
OUT.mkdir(exist_ok=True)
W, H = 1920, 1180
BG = "#F6F8FC"
INK = "#16243A"
MUTED = "#53647D"
BLUE = "#2457C5"
CYAN = "#168C9B"
PURPLE = "#7355BA"
GREEN = "#287A55"
ORANGE = "#B86718"
LINE = "#9AAAC0"
FONT_PATH = Path("C:/Windows/Fonts/segoeui.ttf")
FONT_BOLD_PATH = Path("C:/Windows/Fonts/segoeuib.ttf")


def font(size: int, bold: bool = False):
    path = FONT_BOLD_PATH if bold else FONT_PATH
    return ImageFont.truetype(str(path), size=size)


def base(title: str, subtitle: str):
    image = Image.new("RGB", (W, H), BG)
    draw = ImageDraw.Draw(image)
    draw.text((70, 45), title, fill=INK, font=font(48, True))
    draw.text((72, 108), subtitle, fill=MUTED, font=font(24))
    draw.line((70, 156, W - 70, 156), fill="#D9E1EC", width=2)
    return image, draw


def rounded(draw, box, fill, outline="#D1DBE8", radius=24, width=2):
    draw.rounded_rectangle(box, radius=radius, fill=fill, outline=outline, width=width)


def centered(draw, box, text, fnt, fill=INK, spacing=5):
    x1, y1, x2, y2 = box
    draw.multiline_text(
        ((x1 + x2) / 2, (y1 + y2) / 2), text, font=fnt, fill=fill,
        anchor="mm", align="center", spacing=spacing,
    )


def wrap(draw, text, fnt, width):
    words = text.split()
    rows, line = [], ""
    for word in words:
        candidate = f"{line} {word}".strip()
        if draw.textbbox((0, 0), candidate, font=fnt)[2] <= width:
            line = candidate
        else:
            if line:
                rows.append(line)
            line = word
    if line:
        rows.append(line)
    return "\n".join(rows)


def arrow(draw, start, end, color=LINE, width=5, dashed=False):
    x1, y1 = start
    x2, y2 = end
    if dashed:
        import math
        distance = math.hypot(x2 - x1, y2 - y1)
        steps = max(1, int(distance // 22))
        for i in range(0, steps, 2):
            a, b = i / steps, min((i + 1) / steps, 1)
            draw.line((x1 + (x2 - x1) * a, y1 + (y2 - y1) * a,
                       x1 + (x2 - x1) * b, y1 + (y2 - y1) * b), fill=color, width=width)
    else:
        draw.line((x1, y1, x2, y2), fill=color, width=width)
    import math
    angle = math.atan2(y2 - y1, x2 - x1)
    size = 18
    points = [(x2, y2),
              (x2 - size * math.cos(angle - .48), y2 - size * math.sin(angle - .48)),
              (x2 - size * math.cos(angle + .48), y2 - size * math.sin(angle + .48))]
    draw.polygon(points, fill=color)


def save(name: str, image: Image.Image):
    png = OUT / f"{name}.png"
    pdf = OUT / f"{name}.pdf"
    image.save(png, dpi=(180, 180), optimize=True)
    page = canvas.Canvas(str(pdf), pagesize=(960, 590), pageCompression=1)
    page.drawImage(ImageReader(image), 0, 0, width=960, height=590, preserveAspectRatio=False)
    page.showPage()
    page.save()


def use_case():
    image, d = base("Use Case Diagram", "Sài Gòn Guide · Tác nhân và phạm vi chức năng · build 6f92ddd")
    # System boundary
    rounded(d, (390, 205, 1585, 1070), "#FFFFFF", outline="#8EA3BF", radius=28, width=3)
    d.text((430, 222), "SÀI GÒN GUIDE", font=font(28, True), fill=BLUE)
    # Actors
    actors = [(190, 385, "Khách"), (190, 660, "Người dùng"), (190, 925, "Quản trị viên")]
    for x, y, label in actors:
        d.ellipse((x - 22, y - 36, x + 22, y + 8), outline=INK, width=5)
        d.line((x, y + 8, x, y + 78), fill=INK, width=5)
        d.line((x - 38, y + 35, x + 38, y + 35), fill=INK, width=5)
        d.line((x, y + 78, x - 33, y + 122), fill=INK, width=5)
        d.line((x, y + 78, x + 33, y + 122), fill=INK, width=5)
        centered(d, (80, y + 125, 300, y + 178), label, font(24, True))
    # Use case pills
    cases = [
        (470, 300, 800, 390, "Khám phá danh mục\nđiểm đến", BLUE),
        (870, 300, 1210, 390, "Tạo concept &\nlịch trình AI", BLUE),
        (1275, 300, 1510, 390, "Xem bản đồ &\nlịch trình", BLUE),
        (470, 490, 800, 580, "Đăng ký / đăng nhập\n(Google GIS hoặc mật khẩu)", CYAN),
        (870, 490, 1210, 580, "Lưu & quản lý\nchuyến đi", CYAN),
        (1275, 490, 1510, 580, "Check-in &\nchi tiêu", CYAN),
        (470, 680, 800, 770, "Chia sẻ / nhân bản\nchuyến đi", CYAN),
        (870, 680, 1210, 770, "Xác thực chủ sở hữu\nở backend", PURPLE),
        (1275, 680, 1510, 770, "Xuất lịch\n(iCalendar)", CYAN),
        (730, 875, 1050, 965, "Quản trị người dùng,\nchuyến đi và dữ liệu", ORANGE),
        (1100, 875, 1430, 965, "Audit & xuất báo cáo\nquản trị", ORANGE),
    ]
    for x1, y1, x2, y2, label, color in cases:
        rounded(d, (x1, y1, x2, y2), "#FFFFFF", outline=color, radius=44, width=3)
        centered(d, (x1 + 10, y1 + 8, x2 - 10, y2 - 8), label, font(21, True), color)
    # Associations (grouped so they remain legible)
    arrow(d, (235, 425), (470, 345), color="#93A2B7", width=3)
    d.line((235, 425, 350, 425, 350, 275, 845, 275), fill="#93A2B7", width=3)
    arrow(d, (845, 275), (870, 345), color="#93A2B7", width=3)
    arrow(d, (235, 700), (470, 535), color="#93A2B7", width=3)
    arrow(d, (235, 700), (470, 725), color="#93A2B7", width=3)
    arrow(d, (235, 985), (730, 920), color=ORANGE, width=3)
    d.text((440, 1010), "Mọi thao tác thay đổi dữ liệu được xác thực và phân quyền ở server.",
           font=font(20), fill=MUTED)
    save("use_case", image)


def system_blueprint():
    image, d = base("System Blueprint", "Triển khai Hybrid · Vercel proxy → FastAPI → Neon + dịch vụ tích hợp · build 6f92ddd")
    # Browser and cloud boundary bands
    rounded(d, (70, 230, 395, 890), "#EAF1FF", outline="#9CB8F2", radius=28, width=3)
    centered(d, (95, 255, 370, 340), "CLIENT", font(26, True), BLUE)
    centered(d, (100, 365, 365, 495), "React 18 + Vite\nSPA trên trình duyệt", font(27, True))
    centered(d, (102, 535, 363, 670), "Leaflet · Three.js\nBản đồ & tương tác UI", font(22), MUTED)
    centered(d, (102, 705, 363, 825), "HTTPS JSON\nCookie HttpOnly\nCSRF header", font(22, True), BLUE)

    rounded(d, (475, 230, 800, 890), "#EDF8F7", outline="#80C3B9", radius=28, width=3)
    centered(d, (500, 255, 775, 340), "EDGE / HOSTING", font(25, True), CYAN)
    rounded(d, (515, 370, 760, 555), "#FFFFFF", outline=CYAN, radius=18, width=3)
    centered(d, (530, 390, 745, 530), "Vercel\nSPA static + CDN\n/api/* rewrite / proxy\nx-origin-secret", font(23, True), CYAN)
    rounded(d, (515, 625, 760, 805), "#FFFFFF", outline=CYAN, radius=18, width=3)
    centered(d, (530, 645, 745, 785), "HTTPS reverse proxy\nSame-origin API route\nCORS allowlist / regex", font(21, True), CYAN)

    rounded(d, (875, 205, 1350, 915), "#F1EEFA", outline="#B6A5DF", radius=28, width=3)
    centered(d, (900, 225, 1325, 300), "APPLICATION · RENDER", font(26, True), PURPLE)
    rounded(d, (925, 330, 1300, 440), "#FFFFFF", outline=PURPLE, radius=18, width=3)
    centered(d, (940, 343, 1285, 427), "FastAPI + Uvicorn\nREST API /api/v1", font(25, True), PURPLE)
    rounded(d, (925, 480, 1300, 625), "#FFFFFF", outline="#7989A0", radius=18, width=3)
    centered(d, (940, 495, 1285, 610), "SecurityHeaders → CORS → CSRF\nAuth / TripOwner / DB dependencies\nAuth · Trips · AI · Billing · Admin", font(21, True))
    rounded(d, (925, 690, 1300, 835), "#FFFFFF", outline=PURPLE, radius=18, width=3)
    centered(d, (940, 705, 1285, 820), "Services\nGeminiService · GeoService · FxService\nMeal planning · Calendar", font(22, True), PURPLE)

    rounded(d, (1420, 230, 1845, 970), "#FFF5E9", outline="#E4B776", radius=28, width=3)
    centered(d, (1440, 252, 1825, 330), "DATA & EXTERNAL APIs", font(24, True), ORANGE)
    external = [
        (355, "Neon PostgreSQL", "Users · Trips · Places\nBilling · audit · notifications", GREEN),
        (510, "OpenAI-compatible GPT", "Provider AI chính\nJSON itinerary / concept", BLUE),
        (665, "Google Gemini", "Provider dự phòng\nqua cấu hình backend", PURPLE),
        (820, "Photon · OSRM · Open ER", "Geocoding · routing\nTỷ giá ngoại tệ", CYAN),
    ]
    for y, title, detail, color in external:
        rounded(d, (1460, y, 1805, y + 135), "#FFFFFF", outline=color, radius=18, width=3)
        centered(d, (1475, y + 10, 1790, y + 55), title, font(22, True), color)
        centered(d, (1475, y + 58, 1790, y + 125), detail, font(18), MUTED)
    arrow(d, (395, 575), (515, 465), BLUE, 5)
    arrow(d, (760, 465), (925, 385), CYAN, 5)
    arrow(d, (1300, 760), (1460, 440), GREEN, 4)
    arrow(d, (1300, 760), (1460, 620), BLUE, 4)
    arrow(d, (1300, 760), (1460, 785), PURPLE, 4)
    arrow(d, (1300, 760), (1460, 925), CYAN, 4)
    d.text((80, 1010), "Ranh giới tin cậy: dịch vụ bên ngoài nhận dữ liệu cần thiết qua HTTPS; DB chỉ được backend truy cập.",
           font=font(20), fill=MUTED)
    save("system_blueprint", image)


def class_diagram():
    image, d = base("Key Class Diagram", "20 lớp/kiểu đại diện · quan hệ lưu trữ, dependency và tích hợp · không liệt kê toàn bộ repository")
    groups = [
        ("ORM / PERSISTENCE", BLUE,
         ["Base", "User", "Trip", "Place", "Subscription", "Payment", "Notification", "AdminAuditLog"]),
        ("AI / PLANNING", PURPLE,
         ["GeminiService", "OpenAICompatibleProvider", "DailyTokenBudget", "SlotPlan"]),
        ("GEO / FX", CYAN, ["GeoService", "FxService", "TTLCache"]),
        ("SECURITY / DI", GREEN, ["Settings", "CookieCSRFMiddleware", "TripOwner"]),
        ("PAYMENT STRATEGY", ORANGE, ["PaymentProvider", "MockProvider"]),
    ]
    x0, xgap, cardw = 72, 14, 214
    y_positions = [195, 350, 505, 660, 815]
    centers = {}
    for row, (heading, color, names) in enumerate(groups):
        y = y_positions[row]
        d.text((75, y - 38), heading, font=font(22, True), fill=color)
        for i, name in enumerate(names):
            x = x0 + i * (cardw + xgap)
            rounded(d, (x, y, x + cardw, y + 112), "#FFFFFF", outline=color, radius=18, width=3)
            header_height = 44 if name == "OpenAICompatibleProvider" else 36
            d.rounded_rectangle((x, y, x + cardw, y + header_height), radius=16, fill=color)
            d.rectangle((x, y + 20, x + cardw, y + header_height), fill=color)
            header = "OpenAICompatible\nProvider" if name == "OpenAICompatibleProvider" else name
            centered(d, (x + 7, y + 2, x + cardw - 7, y + header_height - 2), header,
                     font(16 if "\n" in header else 18, True), "#FFFFFF")
            detail = {
                "Base": "SQLAlchemy declarative",
                "User": "identity / credentials",
                "Trip": "plan + owner keys",
                "Place": "verified HCMC catalog",
                "Subscription": "plan / entitlement",
                "Payment": "payment state",
                "Notification": "user / session notice",
                "AdminAuditLog": "admin action record",
                "GeminiService": "AI orchestration",
                "OpenAICompatibleProvider": "provider implementation",
                "DailyTokenBudget": "token reservation",
                "SlotPlan": "planning value type",
                "GeoService": "search / route",
                "FxService": "exchange rates",
                "TTLCache": "expiring cache",
                "Settings": "environment config",
                "CookieCSRFMiddleware": "write request guard",
                "TripOwner": "user or guest session",
                "PaymentProvider": "abstract interface",
                "MockProvider": "development adapter",
            }.get(name, "")
            centered(d, (x + 8, y + header_height + 2, x + cardw - 8, y + 105), detail, font(16), MUTED)
            centers[name] = (x + cardw / 2, y + 56)

    rounded(d, (75, 985, 1880, 1155), "#FFFFFF", outline="#D1DBE8", radius=16, width=2)
    centered(d, (95, 993, 1860, 1148),
             "KẾ THỪA & DỮ LIỆU: các model ORM kế thừa Base; Trip tham chiếu chủ qua user_id/session_id; Subscription, Payment và AdminAuditLog tham chiếu User.\n"
             "SỬ DỤNG: GeminiService dùng provider tương thích OpenAI và DailyTokenBudget; GeoService/FxService dùng TTLCache; MockProvider cài đặt PaymentProvider.\n"
             "FASTAPI DI: get_owner tạo TripOwner; endpoint nhận dependency auth và DB session. Client gọi REST/JSON tới FastAPI; đây không phải quan hệ kế thừa.",
             font(17, True), MUTED)
    save("key_class_diagram", image)


if __name__ == "__main__":
    use_case()
    system_blueprint()
    class_diagram()
    print("Generated:", ", ".join(p.name for p in sorted(OUT.glob("*.*"))))
