# SlotSync — Thiết kế dữ liệu PostgreSQL

Tài liệu này triển khai mô hình dữ liệu từ [kế hoạch MVP](KE_HOACH.md) và [sơ đồ tuần tự tái lập lịch](diagram/tai-lap-lich.light.svg). Ba đối tượng chính là **ca**, **nhu cầu theo vị trí** và **phân công theo khoảng thời gian**.

Tên bảng bên dưới mô tả mô hình nghiệp vụ. Khi viết model SQLAlchemy hoặc migration, dùng tên và khóa vật lý trong [schema PostgreSQL trên Supabase](THIET_KE_DB_POSTGRESQL.md). Bản SQL tách bảng nháp khỏi bảng công bố và lưu slot định biên nội bộ để xử lý chia ca.

## Bảng và quan hệ

| Bảng | Dữ liệu chính |
|---|---|
| `users` | Tài khoản, email duy nhất, mật khẩu băm, vai trò quản lý hoặc nhân viên, trạng thái hoạt động |
| `employees` | Mã nhân viên duy nhất, tên, tài khoản, tổ gốc, trạng thái hoạt động |
| `teams` | Tên tổ, ngày thứ Hai bắt đầu chu kỳ, loại ca của ba tuần đầu, các ngày làm mặc định trong tuần |
| `positions` | Mã và tên vị trí, ví dụ vận hành máy hoặc kỹ thuật bảo trì |
| `employee_qualifications` | Nhân viên, vị trí được phép đảm nhiệm, thời điểm hiệu lực và hết hạn nếu có |
| `shift_templates` | Tên mẫu, loại ca và giờ bắt đầu/kết thúc địa phương. Giờ kết thúc nhỏ hơn giờ bắt đầu thuộc ngày kế tiếp. Hai giờ bằng nhau không hợp lệ |
| `shifts` | Mã ca, loại ca ngày hoặc đêm, thời điểm bắt đầu và kết thúc. Mốc thời gian của ca đã công bố được cố định |
| `shift_preferences` | Nhân viên và ca mong muốn. Mỗi cặp nhân viên–ca chỉ xuất hiện một lần |
| `leave_requests` | Nhân viên, khoảng nghỉ, trạng thái chờ duyệt, đã duyệt hoặc từ chối, người xử lý và thời điểm xử lý |
| `work_plan_intervals` | Các khoảng làm việc bình thường đã cấu hình cho từng nhân viên. Đây là dữ liệu đầu vào để xác định phần thời gian làm thêm trong bản mô phỏng |
| `schedule_weeks` | Ngày thứ Hai của tuần, phiên bản đang công bố và số lần sửa dữ liệu đầu vào của tuần |
| `schedule_versions` | Tuần, số phiên bản, trạng thái nháp, hiện hành hoặc đã thay thế, phiên bản gốc, đơn nghỉ gắn với lần tái lập nếu có, revision bản nháp và dấu vết dữ liệu dùng để tính lịch |
| `staffing_requirements` | Phiên bản lịch, ca, vị trí, tổ phụ trách và số người cần. Mỗi bộ ca–vị trí–tổ là duy nhất trong một phiên bản |
| `assignments` | Dòng định biên, nhân viên, giờ bắt đầu và kết thúc, số phút làm thêm. Mỗi dòng thể hiện một người làm trong một khoảng |
| `overtime_consents` | Phân công làm thêm, trạng thái chờ, đồng ý hoặc từ chối và thời điểm phản hồi. Người phản hồi là nhân viên của phân công |
| `overtime_history` | Số phút làm thêm lịch sử theo nhân viên và ngày địa phương. Dữ liệu giả lập này chỉ chứa phần lịch sử chưa có trong các phân công đã công bố |
| `solver_runs` | Bản nháp liên quan, revision đầu vào, trạng thái, thời gian chạy và số đo mục tiêu |
| `audit_logs` | Người thực hiện, hành động, đối tượng, thời điểm và các phiên bản được công bố |
| `idempotency_records` | Tài khoản, route, khóa gửi lại, dấu vết nội dung request và kết quả thành công. Lưu kết quả trong cùng giao dịch với thao tác |

## Ca chia đoạn và độ phủ

Ví dụ một ca bảo trì cần **một người từ 19:00 đến 07:00**. Cùng một dòng định biên có thể được phủ bằng một phân công 19:00–07:00 hoặc hai phân công nối tiếp nhau 19:00–01:00 và 01:00–07:00. Mỗi phân công có số phút làm thêm và xác nhận riêng nếu cần.

- Dùng `timestamptz` cho thời điểm thao tác và lịch làm việc. Hiển thị và tính ngày, tuần, tháng, năm theo `Asia/Ho_Chi_Minh`. Tuần của ca được xác định bằng ngày bắt đầu ca.
- Quy ước khoảng thời gian gồm đầu và loại trừ cuối, tức `[bắt đầu, kết thúc)`. Hai đoạn có thể bàn giao đúng 01:00 mà không trùng giờ. Quy tắc nghỉ 12 giờ vẫn được kiểm tra riêng khi **cùng một người** có hai lượt phân công.
- Tính độ phủ bằng số người đang được phân công tại từng đoạn giữa các mốc bắt đầu và kết thúc. Với định biên hai người, một người làm cả ca và hai người luân phiên có thể tạo độ phủ hai người xuyên suốt. Tổng số giờ bằng nhau vẫn có thể che khuất một đoạn thiếu người, nên kiểm tra từng đoạn trước khi công bố.
- Hai nửa của phương án chia ca dùng hai người khác nhau và chỉ dùng điểm giữa ca trong MVP. Xác nhận làm thêm gắn với đúng người và khoảng phân công. Khi đổi người, đổi giờ hoặc đổi phần thời gian làm thêm, tạo lại yêu cầu xác nhận cho phương án đã sửa.

## Ràng buộc và cách công bố

- **PostgreSQL** áp dụng khóa ngoại, tính duy nhất của các mã và cặp dữ liệu đã nêu, giờ kết thúc lớn hơn giờ bắt đầu, định biên không âm và số phút làm thêm trong phạm vi thời lượng phân công. Một tuần chỉ có một phiên bản hiện hành.
- **FastAPI và CP-SAT** kiểm tra kỹ năng còn hiệu lực cho cả lượt phân công, khoảng nghỉ, đơn nghỉ áp dụng, độ phủ ca nguồn và hạn mức theo cấu hình. Khi ca qua nửa đêm, chia số phút làm thêm theo các khoảng thực tế giao với từng ngày địa phương trước khi cộng vào hạn mức ngày, tháng và năm. Khi tính phương án, lịch nháp thay thế phần phân công của phiên bản gốc trong cùng tuần để tránh tính giờ hai lần.
- **Lịch đã công bố** lưu phiên bản định biên và phân công riêng. Khi tái lập lịch, tạo bản nháp từ phiên bản hiện hành, giữ nguyên những ca đã bắt đầu và so sánh các phân công tương lai với bản gốc. Nhân viên đọc lịch qua phiên bản hiện hành của tuần.
- **Giao dịch công bố** khóa tuần và các bản ghi dùng để kiểm tra xung đột, đối chiếu dữ liệu dùng khi tạo bản nháp với dữ liệu hiện tại, rồi kiểm tra lại các ràng buộc, độ phủ và xác nhận làm thêm. Nếu đơn nghỉ ảnh hưởng các ca đã công bố thuộc nhiều tuần, chỉ duyệt khi tất cả các tuần bị ảnh hưởng đã có phương án hợp lệ và được công bố trong cùng giao dịch. Nếu có lỗi, bản nháp được giữ lại và lịch hiện hành tiếp tục có hiệu lực.

## Kiểm tra trước khi viết migration

1. Một phân công cả ca và hai phân công chia đoạn đều phủ đủ một vị trí 19:00–07:00. Bỏ đoạn thứ hai phải cho ra đúng khoảng thiếu 01:00–07:00.
2. Đổi người hoặc giờ của phân công làm thêm phải yêu cầu xác nhận mới. Việc tính hạn mức phải cho cùng kết quả khi ca qua nửa đêm hoặc qua ngày đầu tháng.
3. Khi hai quản lý cùng mở một tuần, công bố từ bản nháp dựa trên phiên bản cũ phải bị chặn sau khi người kia đã công bố lịch khác.
4. Khi công bố lịch thế chỗ kèm đơn nghỉ, lịch mới và trạng thái duyệt phải cùng thành công. Nếu kiểm tra một trong hai thất bại, lịch hiện hành và trạng thái đơn giữ nguyên.
