export const privacy = {
  "vi": {
    "title": "Chính sách quyền riêng tư",
    "intro": "Sài Gòn Guide là đồ án của nhóm sinh viên. Chính sách này giải thích cách nhóm xử lý dữ liệu khi bạn lên kế hoạch du lịch TP.HCM.",
    "revoke": "Gỡ quyền trong Tài khoản Google",
    "sections": {
      "account": [
        "Tài khoản và hoạt động",
        "Để đăng nhập, hệ thống lưu tên, email, mã tài khoản Google hoặc mật khẩu đã băm. Nhóm lưu góp ý để xử lý phản hồi, thông báo để bạn theo dõi chuyến, số lượt dùng và giao dịch để quản lý gói. Máy chủ dùng địa chỉ IP để giới hạn yêu cầu trong khoảng thời gian ngắn."
      ],
      "trip": [
        "Chuyến đi và vị trí",
        "Hệ thống lưu lịch trình và ảnh check-in bạn thêm. Nếu bạn cho phép dùng GPS hoặc nhập nơi ở, hệ thống dùng điểm xuất phát để tìm địa chỉ và sắp lộ trình. Bạn có thể bỏ ảnh hoặc xoá chuyến."
      ],
      "services": [
        "Dịch vụ nhận dữ liệu",
        [
          "Vercel phục vụ trang web, Render xử lý yêu cầu, Neon lưu dữ liệu.",
          "OpenAI nhận yêu cầu lập lịch, sở thích, ghi chú và các điểm gợi ý để soạn lịch trình. Google Gemini là dịch vụ dự phòng. Với điểm xuất phát, hệ thống chỉ gửi tên quận, không gửi địa chỉ đầy đủ.",
          "Photon nhận địa chỉ hoặc toạ độ cần tra.",
          "MET Norway cung cấp thời tiết theo toạ độ cố định của TP.HCM.",
          "Esri hoặc OpenStreetMap nhận vùng bản đồ bạn đang xem.",
          "Google nhận yêu cầu tải ảnh địa điểm.",
          "Dịch vụ email nhận địa chỉ và nội dung thư xác minh hoặc khôi phục tài khoản."
        ]
      ],
      "calendar": [
        "Google Calendar",
        "Chỉ khi bạn bấm “Thêm vào Google Calendar”, ứng dụng mới xin quyền calendar.app.created để tạo lịch riêng cho chuyến đi và cập nhật lịch do ứng dụng tạo. Ứng dụng không đọc lịch khác. Mã truy cập chỉ nằm trong bộ nhớ trình duyệt khi dùng và không được gửi tới hay lưu ở máy chủ của nhóm. Máy bạn lưu mã lịch để cập nhật lần sau. Nhóm không bán dữ liệu Calendar, dùng cho quảng cáo hay gửi cho AI. Nhóm tuân thủ Google API Services User Data Policy, gồm yêu cầu Limited Use."
      ],
      "device": [
        "Lưu trên máy và xoá dữ liệu",
        "Một cookie thiết yếu giữ phiên đăng nhập đến khi đăng xuất hoặc hết hạn. Mã phiên khách giúp tìm lại chuyến. Thiết bị có thể lưu tuỳ chọn, bản nháp và chuyến ngoại tuyến. Xoá dữ liệu trang web trong trình duyệt để bỏ các bản trên máy. Trong Cài đặt, chọn xoá tài khoản và xác nhận danh tính để xoá tài khoản, chuyến và thông báo cá nhân. Góp ý và lịch sử giao dịch được giữ lại nhưng không còn gắn với tài khoản."
      ]
    }
  },
  "en": {
    "title": "Privacy policy",
    "intro": "Sài Gòn Guide is a student project for planning visits to Ho Chi Minh City. This page explains how the team handles your information.",
    "revoke": "Disconnect in your Google Account",
    "sections": {
      "account": [
        "Account and activity",
        "We store your name, email, Google account ID or hashed password for sign-in. We keep feedback to respond to issues, notifications for trip updates, and usage counts and payment records to manage plans. The server uses IP addresses to limit repeated requests over short periods."
      ],
      "trip": [
        "Trips and location",
        "We save your itinerary and the check-in photos you add. If you allow GPS or enter your accommodation address, we use the starting point to look up the address and plan your route. You can remove a photo or delete a trip."
      ],
      "services": [
        "Services that receive information",
        [
          "Vercel serves the site, Render processes requests and Neon stores records.",
          "OpenAI receives your trip request, preferences, notes and candidate places to draft the itinerary. Google Gemini is the backup. For your starting point we send only the district, never the full address.",
          "Photon receives the address or coordinates you look up.",
          "MET Norway receives fixed city coordinates for the weather.",
          "Esri or OpenStreetMap receives the map area you view.",
          "Google receives requests for place photos.",
          "Our email service receives your address and the verification or recovery message."
        ]
      ],
      "calendar": [
        "Google Calendar",
        "Only when you choose “Add to Google Calendar” do we request calendar.app.created to create a separate trip calendar and update calendars created by the app. We cannot read other calendars. The access token stays in browser memory during use and never reaches our server. Your device keeps the calendar ID for updates. We do not sell Calendar data, use it for advertising or send it to AI. We follow the Google API Services User Data Policy, including Limited Use requirements."
      ],
      "device": [
        "Device storage and deletion",
        "One essential cookie keeps you signed in until logout or expiry. A guest identifier retrieves guest trips. Your browser may keep preferences, drafts and offline trips. Clear site data in your browser to remove local copies. In Settings, choose account deletion and verify your identity to remove your account, trips and personal notifications. Feedback and payment records are kept, but no longer linked to your account."
      ]
    }
  },
  "zh": {
    "title": "隐私政策",
    "intro": "西贡指南是学生团队为胡志明市游客开发的行程规划项目。以下说明我们如何处理您的信息。",
    "revoke": "前往 Google 账号撤销授权",
    "sections": {
      "account": [
        "账号与使用记录",
        "系统保存姓名、邮箱、Google 账号标识或密码哈希以供登录。我们保存反馈以处理问题，通过通知提供行程更新，并记录使用次数及付款信息以管理套餐。服务器使用 IP 地址限制短时间内的请求次数。"
      ],
      "trip": [
        "行程与位置",
        "系统保存您的行程和上传的打卡照片。如果您允许使用 GPS 或输入住宿地址，我们会用出发点查询地址并规划路线。您可以移除照片或删除行程。"
      ],
      "services": [
        "接收数据的服务",
        [
          "Vercel 提供网页，Render 处理请求，Neon 保存记录。",
          "OpenAI 接收您的行程需求、偏好、备注和候选地点，用于编排行程；Google Gemini 为备用服务。对于出发点，我们只发送所在的郡，不发送完整地址。",
          "Photon 接收待查询的地址或坐标。",
          "MET Norway 根据胡志明市的固定坐标提供天气。",
          "Esri 或 OpenStreetMap 接收您正在查看的地图区域。",
          "Google 接收地点图片的加载请求。",
          "邮件服务接收您的邮箱地址，以及验证或找回账号的邮件内容。"
        ]
      ],
      "calendar": [
        "Google 日历",
        "仅当您点击“添加到 Google 日历”时，应用才会申请 calendar.app.created 权限，创建独立的行程日历并更新应用创建的日历，无法读取其他日历。访问令牌仅在使用期间保存在浏览器内存中，不会发送到我们的服务器或在服务器上保存。设备保存日历标识以便更新。我们不会出售日历数据、用于广告或发送给 AI。我们遵守 Google API Services User Data Policy，包括 Limited Use 要求。"
      ],
      "device": [
        "设备存储与删除",
        "一个必要的 Cookie 维持登录状态，退出或到期后失效。访客标识用于找回行程。设备可保存偏好、草稿和离线行程。在浏览器中清除网站数据即可移除本地副本。在设置中选择删除账号并验证身份，即可删除账号、行程和个人通知。反馈和付款记录会保留，但不再与您的账号关联。"
      ]
    }
  },
  "ja": {
    "title": "プライバシーポリシー",
    "intro": "サイゴンガイドは、学生チームが運営するホーチミン市の旅行計画サービスです。ご利用時の情報の取り扱いをご案内します。",
    "revoke": "Google アカウントで連携を解除",
    "sections": {
      "account": [
        "アカウントと利用記録",
        "ログイン用に氏名、メールアドレス、Google の識別子またはパスワードのハッシュ値を保存します。お問い合わせへの対応にご意見を、旅行の更新に通知を、プラン管理に利用回数と決済記録を使います。サーバーは IP アドレスを使って短時間の連続リクエストを制限します。"
      ],
      "trip": [
        "旅程と位置情報",
        "旅程と追加したチェックイン写真を保存します。GPS の利用を許可した場合や宿泊先を入力した場合は、出発地点から住所を検索し、経路を作成します。写真や旅程は削除できます。"
      ],
      "services": [
        "情報の送信先",
        [
          "Vercel がサイトを配信し、Render がリクエストを処理し、Neon が記録を保存します。",
          "OpenAI には、旅程を作成するために旅行の希望、好み、メモ、候補地を送ります。Google Gemini は予備のサービスです。出発地点は区の名前だけを送り、詳しい住所は送りません。",
          "Photon は検索する住所や座標を受け取ります。",
          "MET Norway には天気予報用に市の固定座標を送ります。",
          "Esri または OpenStreetMap は、表示中の地図の範囲を受け取ります。",
          "Google はスポット写真の読み込みリクエストを受け取ります。",
          "メールサービスは、宛先と認証・復旧メールの内容を受け取ります。"
        ]
      ],
      "calendar": [
        "Google カレンダー",
        "「Google カレンダーに追加」を押したときだけ calendar.app.created 権限を求め、旅行専用のカレンダーを作成し、アプリが作成したカレンダーを更新します。他のカレンダーは読めません。アクセストークンは利用中のブラウザーのメモリ内に限って保持し、当チームのサーバーに送信・保存しません。端末には更新用のカレンダー ID が残ります。カレンダーデータを販売したり、広告に使ったり、AI に送ったりしません。Limited Use 要件を含む Google API Services User Data Policy に従います。"
      ],
      "device": [
        "端末への保存と削除",
        "必須 Cookie 一つでログアウトまたは期限までログイン状態を保ちます。ゲストの旅程は識別子で呼び出します。端末には設定、下書き、オフライン旅程が保存される場合があります。ブラウザーのサイトデータを消去すると端末のコピーが消えます。設定でアカウント削除を選び本人確認すると、アカウント、旅程、個人通知を削除できます。ご意見と決済記録は残りますが、アカウントとの関連は解除されます。"
      ]
    }
  },
  "ko": {
    "title": "개인정보 처리방침",
    "intro": "사이공 가이드는 호찌민시 여행 계획을 돕는 학생 프로젝트입니다. 운영팀이 여행자의 정보를 사용하는 방법을 안내합니다.",
    "revoke": "Google 계정에서 연결 해제",
    "sections": {
      "account": [
        "계정과 이용 기록",
        "로그인을 위해 이름, 이메일, Google 계정 식별자 또는 해시된 비밀번호를 저장합니다. 문의 대응을 위해 의견을, 여행 소식을 위해 알림을, 요금제 관리를 위해 사용 횟수와 결제 기록을 보관합니다. 서버는 IP 주소로 짧은 시간 안에 반복되는 요청을 제한합니다."
      ],
      "trip": [
        "여행과 위치",
        "일정과 직접 추가한 체크인 사진을 저장합니다. GPS 사용을 허용하거나 숙소 주소를 입력하면 출발지를 기준으로 주소를 검색하고 경로를 계획합니다. 사진이나 여행을 삭제할 수 있습니다."
      ],
      "services": [
        "정보를 받는 서비스",
        [
          "Vercel은 웹사이트를 제공하고 Render는 요청을 처리하며 Neon은 기록을 저장합니다.",
          "OpenAI는 일정을 만들기 위해 여행 요청, 선호 사항, 메모, 후보 장소를 받습니다. Google Gemini는 예비 서비스입니다. 출발지는 구 이름만 보내며 전체 주소는 보내지 않습니다.",
          "Photon은 검색할 주소나 좌표를 받습니다.",
          "MET Norway에는 날씨 조회용으로 호찌민시의 고정 좌표를 보냅니다.",
          "Esri 또는 OpenStreetMap은 보고 있는 지도 영역을 받습니다.",
          "Google은 장소 사진을 불러오는 요청을 받습니다.",
          "이메일 서비스는 수신 주소와 인증 또는 복구 메일 내용을 받습니다."
        ]
      ],
      "calendar": [
        "Google 캘린더",
        "“Google 캘린더에 추가”를 누를 때만 calendar.app.created 권한을 요청합니다. 여행 전용 캘린더를 만들고 앱이 만든 캘린더를 수정할 수 있으며 다른 캘린더는 읽을 수 없습니다. 액세스 토큰은 사용 중 브라우저 메모리에만 있고 운영팀 서버로 전송하거나 저장하지 않습니다. 다음 업데이트를 위해 기기에 캘린더 ID를 저장합니다. 캘린더 데이터를 판매하거나 광고에 사용하거나 AI에 보내지 않습니다. Limited Use 요건을 포함한 Google API Services User Data Policy를 준수합니다."
      ],
      "device": [
        "기기 저장 및 삭제",
        "필수 쿠키 하나가 로그아웃하거나 만료될 때까지 로그인 상태를 유지합니다. 게스트 식별자로 여행을 다시 불러옵니다. 기기에 설정, 초안, 오프라인 여행이 저장될 수 있습니다. 브라우저에서 사이트 데이터를 지우면 로컬 사본이 삭제됩니다. 설정에서 계정 삭제를 선택하고 본인 확인을 마치면 계정, 여행, 개인 알림이 삭제됩니다. 의견과 결제 기록은 남지만 계정과의 연결은 해제됩니다."
      ]
    }
  }
};
