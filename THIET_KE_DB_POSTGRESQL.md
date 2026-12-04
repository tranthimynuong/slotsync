# SlotSync — PostgreSQL trên Supabase

[Migration nền của SlotSync](supabase/migrations/20261126000100_slotsync.sql) là nguồn schema dùng để triển khai. [Thiết kế dữ liệu](THIET_KE_DU_LIEU.md) mô tả nghiệp vụ, còn [hợp đồng API](THIET_KE_API.md) quy định dữ liệu trao đổi với frontend.

## Triển khai

1. Tạo dự án Supabase dành cho phát triển. Mở SQL Editor và chạy toàn bộ migration nền [20261126000100_slotsync.sql](supabase/migrations/20261126000100_slotsync.sql) và migration bổ sung vai trò Admin [20261127000100_add_admin_role.sql](supabase/migrations/20261127000100_add_admin_role.sql). Dùng một phương thức áp migration cho mỗi môi trường để tránh chạy lại cùng script.
2. Trong Dashboard, mở **Connect**. Dùng **Direct connection** cho migration hoặc FastAPI nếu môi trường hỗ trợ kết nối trực tiếp. Trên mạng chỉ có IPv4, dùng **Session pooler** cổng 5432. Với SQLAlchemy và psycopg 3, đặt `DATABASE_URL` ở backend, dùng tiền tố `postgresql+psycopg://` và thêm `sslmode=require` cho môi trường Supabase. [Hướng dẫn kết nối PostgreSQL của Supabase](https://supabase.com/docs/guides/database/connecting-to-postgres)
3. Khai báo schema `slotsync` trong model SQLAlchemy. Next.js gọi FastAPI. FastAPI tiếp tục xác thực bằng bảng `slotsync.users` và hợp đồng Bearer hiện tại. Giữ schema `slotsync` ngoài danh sách schema được Data API công khai. Connection string chỉ dùng phía backend. [Bảo vệ dữ liệu trên Supabase](https://supabase.com/docs/guides/database/secure-data)
4. Migration nạp hai mẫu ca, hai vị trí và danh mục kỹ năng mẫu. Script seed của backend sẽ tạo tài khoản đã băm mật khẩu, tổ, nhân viên, ca thực tế và lịch đã công bố để demo.

## Quy ước khi triển khai FastAPI

| Nghiệp vụ | Cách đọc và ghi |
|---|---|
| Draft theo tuần | Mỗi `schedule_draft` có một dòng `draft_week_scopes`. Backend tạo hai dòng trong cùng giao dịch. Nhiều draft có thể cùng xử lý một đơn nghỉ. |
| Định biên và slot | Mỗi `draft_requirement` có số slot bằng định biên. API tiếp tục dùng `requirement_id`. Backend ánh xạ các đoạn vào slot nội bộ, giữ slot của phân công đã khóa và kiểm tra độ phủ theo từng đoạn. |
| Công bố | Tạo một `schedule_publications` và một `schedule_publication_item` cho mỗi tuần. Sao chép định biên sang `published_requirements`, phân công sang `published_assignments` và lưu số slot tương ứng. Đọc định biên quản lý của lịch hiện hành từ snapshot công bố. |
| Khóa và phiên bản | Khóa các dòng `schedule_weeks` theo thứ tự ngày trước khi ghi, kể cả công bố lần đầu. Dùng cùng quy ước khóa cho các tuần liên quan đến kiểm tra xung đột. Kiểm tra lại revision, snapshot, ca khóa, đơn nghỉ và lịch ngoài phạm vi. Cập nhật lịch hiện hành và duyệt đơn trong cùng giao dịch. |
| Giờ làm thêm | Tính phút theo các đoạn thực tế ngoài work plan. Khi qua nửa đêm, phân bổ theo ngày địa phương. Cộng phần lịch sử trong `overtime_history` với các phân công đã công bố có liên quan. Dữ liệu lịch sử chỉ chứa số phút chưa được tính từ các phân công đó. |
| Xác nhận làm thêm | Băm định danh người nhận, khoảng phân công và các đoạn làm thêm đã chuẩn hóa. Đối chiếu chữ ký lúc trả lời và công bố. Khi thay đổi phân công, đánh dấu yêu cầu đang chờ hoặc đã đồng ý là `INVALIDATED` trước khi tạo yêu cầu mới. Nếu cần truy vết lần gửi trước, ghi sự kiện và tránh xóa vật lý phân công có lịch sử xác nhận. |
| Retry | Khóa yêu cầu theo tài khoản, route và `Idempotency-Key` khi thực hiện. Lưu hash request và kết quả thành công cùng giao dịch với thao tác. Cùng khóa và nội dung phát lại kết quả cũ, còn cùng khóa và nội dung khác trả `409 IDEMPOTENCY_KEY_REUSED`. |

Các kiểm tra về phủ người, nghỉ 12 giờ, hạn mức, kỹ năng còn hiệu lực và tính hợp lệ của cả nhóm draft do FastAPI và bộ tối ưu thực hiện. Khóa ngoại và chỉ mục duy nhất trong migration bảo vệ quan hệ dữ liệu khi lưu.
