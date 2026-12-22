---
name: web-ui-style
description: >-
  A reusable visual and interaction profile for React web interfaces: Lucide-only
  UI icons, restrained gradients, concise visible copy, and accessible controls.
  Relevant to designing, implementing, or reviewing React web UI in any project.
---

# Phong cách giao diện web

## Tổng thể và phân cấp

Đây là phong cách giao diện React gọn, dễ đọc và ưu tiên nội dung. Độ gọn đến từ cách phân cấp thông tin và tổ chức thao tác, không phải từ việc thu nhỏ chữ hay vùng bấm. Trong bảng, danh sách hoặc thẻ, tên đối tượng là điểm nhìn chính, thông tin phụ có sắc độ nhẹ hơn và các thao tác lặp lại nằm cùng một vị trí. Một thanh công cụ có thể dùng nhiều icon mà vẫn dễ hiểu nếu nhóm thao tác rõ và mỗi icon có ý nghĩa nhất quán.

Mật độ thay đổi theo ngữ cảnh. Bảng quản trị và thanh công cụ có thể dày hơn trang đăng ký hoặc biểu mẫu dành cho người dùng mới. Trên màn hình hẹp, nhãn dài có thể xuống dòng hoặc rút gọn mà không đẩy nút ra ngoài vùng hiển thị; mật độ cao không đồng nghĩa với vùng chạm nhỏ.

## Ngôn ngữ icon

Tất cả icon giao diện đều là component từ `lucide-react`. Nét viền, kích thước và cách căn chỉnh nhất quán giúp icon trong menu, nút và trạng thái trông như cùng một hệ thống. `Pencil` biểu thị sửa, `Trash2` biểu thị xóa, `Search` biểu thị tìm kiếm và `X` biểu thị đóng. Emoji, ký tự hình, icon từ thư viện khác và SVG tự vẽ không thay thế icon UI. Quy ước này không giới hạn emoji trong nội dung người dùng và không biến logo hoặc hình minh họa thành icon chức năng.

Nút chỉ có icon phù hợp với thao tác phụ quen thuộc và thường xuyên, chẳng hạn Sửa và Xóa ở cuối một hàng. Nút dạng này vẫn có tên truy cập mô tả hành động, như “Sửa đơn hàng A12”, và tooltip để người chưa quen có thể nhận ra ý nghĩa. Icon có thể nhỏ hơn vùng bấm; trạng thái focus thuộc về nút, không chỉ nằm quanh nét vẽ. Một nút bị khóa có thể vẫn hiện ở cùng vị trí khi cần giữ bố cục hoặc giải thích rằng thao tác tồn tại nhưng không khả dụng.

## Chữ ngắn nhưng đủ nghĩa

Ít chữ nghĩa là bỏ phần diễn giải lặp, không phải bỏ mọi nhãn. Icon thay tốt cho chữ ở thao tác quen thuộc trong một ngữ cảnh rõ; tên đối tượng, nhãn trường nhập, lỗi, kết quả và quyết định quan trọng vẫn có chữ hiển thị. Nút **Lưu thay đổi** hay **Áp dụng cho mục đã chọn** cho biết kết quả chính xác hơn một dấu tích đứng riêng. Icon thùng rác có thể mở hộp xác nhận, nhưng nội dung xác nhận vẫn phân biệt được “Gỡ khỏi danh sách” và “Xóa vĩnh viễn”.

## Bề mặt, màu sắc và trạng thái

Giao diện ưu tiên nền màu phẳng. Màu nền, viền nhẹ, khoảng cách và kiểu chữ tạo phân cấp giữa trang, panel, thẻ và điều khiển. Màu nhấn có chức năng rõ, chẳng hạn chỉ ra hành động chính, mục đang chọn hoặc focus. Gradient là ngoại lệ thay vì cách trang trí mặc định cho nút, nền và tiêu đề; một thang màu trong biểu đồ nhiệt là ví dụ chuyển sắc có ý nghĩa. Palette và token màu tùy hệ thiết kế của từng dự án, không phụ thuộc vào tên biến hoặc mã màu cụ thể.

Hover, focus bằng bàn phím, trạng thái đang chọn, đang tải và vô hiệu hóa có cách thể hiện riêng. Trạng thái quan trọng không chỉ dựa vào màu: nhãn, icon hoặc viền có thể bổ sung thông tin. Chữ và điều khiển tương tác vẫn dễ phân biệt trong cả theme sáng lẫn tối nếu sản phẩm hỗ trợ hai chế độ.

## Dropdown và mật độ hiển thị

Mũi tên xuống của dropdown nằm giữa theo chiều dọc và lùi khoảng **12 px** khỏi mép cuối của điều khiển (mép phải với bố cục trái sang phải). Khoảng **ít nhất 8 px** giữa chữ và icon giúp nhãn dài không chạm vào mũi tên. Đây là đặc điểm của một dropdown gọn: vùng chọn vẫn rõ ràng, mũi tên không dính mép và chữ có đủ chỗ mà không đẩy icon lệch vị trí.
