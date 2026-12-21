# Tổng hợp luồng người dùng (AGY Control)

Tài liệu tóm gọn các yêu cầu và luồng trải nghiệm người dùng đã thống nhất cho **AGY Control**.

## 1. Quản lý dự án & Explorer
- **Tạo / Mở dự án:** Không dùng clone từ GitHub; cho phép mở thư mục có sẵn hoặc tạo thư mục mới trực tiếp cho dự án mới.
- **Tự động cập nhật (Auto-refresh):** Explorer tự làm mới các thư mục đang mở khi có thay đổi từ agent (tool call / kết thúc lượt), khi quay lại tab hoặc định kỳ khi tab đang hiển thị.
- **File ẩn:** Mặc định ẩn các file/thư mục ẩn, có nút bật/tắt (con mắt) trên thanh công cụ **Files** để xem khi cần.

## 2. Chat, Model, Usage & Đa phương tiện
- **Chọn Model & Mức suy luận gọn:** Gộp vào 1 ô chọn duy nhất, liệt kê model của Gemini, ChatGPT/Codex (và local nếu có).
- **Danh sách Model:** Hiển thị tối đa 5 dòng cùng lúc và cho phép cuộn; rê chuột hoặc bấm mũi tên bên phải từng model để chọn thẳng mức suy luận (`Low`, `Medium`, `High`, `Extra`).
- **View Usage (Quota):** Hiển thị dạng popup nổi ngay trên danh sách model; hiển thị ngay giá trị gần nhất trong lúc vẫn xoay cập nhật giá trị mới.
- **Chế độ & Đa phương tiện:** Có ô chọn chế độ `Turbo` / `Request Review` và hỗ trợ đính kèm file, ảnh, âm thanh (chọn file, kéo-thả, dán).
- **Hiển thị hội thoại gọn:** Các tool call liên tiếp được gom vào một nhóm thu gọn mặc định; người dùng bấm mở khi cần xem chi tiết.

## 3. Lịch sử & Phiên làm việc (Session)
- **History ở thanh bên phải:** Danh sách lịch sử hội thoại nằm ở right sidebar (trên màn hình nhỏ mở dạng màn hình riêng), không chiếm chỗ phía trên khung chat.
- **Giữ trạng thái qua Reload (F5) & đồng bộ URL:**
  - Đồng bộ `project` và `session` lên URL (`?project=...&session=...`) để F5 vẫn giữ đúng dự án và cuộc trò chuyện.
  - Khi WebSocket kết nối lại vào session đang chạy, server gửi lại snapshot lượt hiện tại (`stream`, `activity`, `tools`, `permissions`) để tiếp tục theo dõi liền mạch.

## 4. Tài khoản & Bảo mật
- **Đổi mật khẩu trực tiếp:** Trong **Settings → Accounts → Workspace account**, bấm **Change password** sẽ mở rộng form ngay bên dưới nút (không tách thành tab Password riêng).

## 5. Vận hành trên VPS
- **Quyền ghi của systemd:** Khi bật `ProtectSystem=strict`, service chỉ ghi được vào các thư mục khai báo trong `ReadWritePaths` (ví dụ `/srv/projects`).
- **Cập nhật giao diện:** Nếu chỉ sửa frontend (`client/`), chỉ cần build lại client và F5 trình duyệt mà không cần restart service backend.
