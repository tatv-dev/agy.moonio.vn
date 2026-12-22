---
name: agy-control-web-ui
description: >-
  Detailed visual and interaction profile for the React web UI of AGY Control:
  a compact developer workspace with Lucide-only icons, flat themed surfaces,
  concise interface copy, and clearly distinguishable control states. Relevant
  to web UI design, implementation, and review under client/.
---

# Phong cách giao diện AGY Control

## Bản chất của giao diện

AGY Control là một workspace làm việc, gần với IDE hơn là trang giới thiệu sản phẩm. Sidebar, thanh công cụ và panel cài đặt có mật độ vừa đủ để hiển thị nhiều project, thư mục và tài khoản mà không lấn át vùng làm việc chính. Sự gọn gàng đến từ hàng nút thẳng nhau, khoảng cách đều và phân cấp rõ giữa tên đối tượng, thông tin phụ và các thao tác, chứ không phải từ việc thu nhỏ chữ hay vùng bấm đến mức khó sử dụng.

Trong danh sách project, tên project là điểm nhìn đầu tiên; đường dẫn là thông tin phụ có sắc độ nhẹ hơn; các thao tác nằm ở mép cuối hàng. Trong danh sách tài khoản, tên và trạng thái vẫn đọc được ngay cả khi nút hành động chỉ có icon. Tên hoặc đường dẫn dài có thể xuống dòng hoặc rút gọn tùy mật độ của panel, nhưng không đẩy cụm nút ra ngoài khung.

## Ngôn ngữ icon

Toàn bộ icon do giao diện tạo sử dụng `lucide-react`. Nét viền nhất quán, kích thước cân nhau và màu theo trạng thái của nút khiến toolbar, danh sách và cửa sổ nổi có cùng một ngôn ngữ thị giác. `Pencil` biểu thị sửa, `Trash2` biểu thị xóa, `FolderPlus` biểu thị tạo thư mục, `LogIn` biểu thị đăng nhập và `X` biểu thị đóng. Emoji, ký tự hình dùng thay icon, thư viện icon khác và SVG tự vẽ không thuộc ngôn ngữ này. Đây là đặc điểm của phần UI do dự án tạo, không phải giới hạn đối với nội dung người dùng nhập như tên tệp, tin nhắn hay nhật ký.

Icon đứng một mình phù hợp với thao tác phụ đã quen thuộc và lặp lại ở nhiều hàng. Chẳng hạn, trong **Workspace accounts**, Sửa và Xóa là hai nút icon cạnh nhau. Ở hàng admin không thể xóa, nút Xóa vẫn hiện tại cùng vị trí nhưng mờ và không bấm được. Cả hai hàng vì vậy giữ cùng bố cục, đồng thời sự khác biệt về quyền vẫn rõ. Tên truy cập và tooltip mô tả hành động, kèm đối tượng nếu cần (ví dụ `Delete profile Work`), để nút không phụ thuộc vào khả năng nhận ra hình vẽ. Icon chỉ là phần nhìn của nút; tên hành động, vùng bấm và trạng thái focus thuộc về chính điều khiển.

## Vai trò của chữ

UI ít chữ ở các nhóm thao tác quen thuộc, nhưng không biến mọi hành động thành biểu tượng. Chữ có giá trị nhất khi nó nói rõ người dùng đang chọn gì, việc gì sắp xảy ra hoặc vì sao một thao tác không thành công. Nhãn trường nhập, tên project, thông báo lỗi, trạng thái có ý nghĩa và nội dung xác nhận vẫn là chữ hiển thị. Những nút như **Open this folder** hay **Apply to selected projects** cũng có chữ vì người dùng cần biết kết quả của thao tác trước khi bấm. Ngược lại, viết thêm “Edit” ở mọi hàng bên cạnh icon bút chì chỉ làm danh sách dài và khó quét hơn.

Một icon thùng rác trong danh sách có thể đại diện cho thao tác xóa, nhưng hộp xác nhận vẫn nói rõ đối tượng và hậu quả. Ví dụ, bỏ project khỏi workspace khác với xóa thư mục trên máy chủ. Hai thao tác không trở nên giống nhau chỉ vì dùng biểu tượng tương tự.

## Màu sắc, bề mặt và trạng thái

Nền phẳng là mặc định: vùng làm việc, panel nổi và điều khiển được phân biệt bằng sắc độ của theme, viền nhẹ và khoảng cách, thay vì gradient trang trí hoặc bóng đổ mạnh. Các token như `--surface`, `--border`, `--text`, `--muted` và `--accent` tạo sự liên tục giữa các khu vực. Màu nhấn có vai trò cụ thể, chẳng hạn đánh dấu project được chọn, nút chính hoặc focus; nó không cần phủ lên toàn bộ panel. Gradient là ngoại lệ khi bản thân chuyển sắc mang thông tin hoặc có yêu cầu cụ thể, không phải dấu hiệu mặc định của nút chính, tiêu đề hay thẻ.

Hover, focus bằng bàn phím, mục đang chọn và trạng thái vô hiệu hóa nhìn khác nhau. Focus xác định điều khiển sẽ nhận thao tác bàn phím; mục đang chọn cho biết lựa chọn hiện tại; nút mờ báo không thể thao tác. Với trạng thái ảnh hưởng đến quyết định của người dùng, màu được hỗ trợ bằng nhãn, biểu tượng hoặc sự thay đổi hình dạng, thay vì là tín hiệu duy nhất.

## Panel hẹp và dropdown

Các panel vẫn giữ trật tự khi thiếu chiều ngang: nội dung dài có chỗ co lại, vùng bấm không bị cắt, và cụm icon còn đủ khoảng trống để phân biệt từng thao tác. Dropdown là ví dụ điển hình: mũi tên xuống nằm giữa theo chiều dọc và lùi khoảng 12 px khỏi mép cuối của điều khiển (mép phải trong giao diện trái sang phải). Giữa nhãn và mũi tên còn ít nhất 8 px để tên dài không đè lên icon. Chi tiết riêng của điều khiển này nằm trong [Dropdown chevron spacing](../dropdown-chevron-spacing/SKILL.md).
