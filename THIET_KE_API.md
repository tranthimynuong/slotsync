# SlotSync — Hợp đồng API FastAPI

Thiết kế này dựa trên [kế hoạch MVP](KE_HOACH.md), [mô hình dữ liệu PostgreSQL](THIET_KE_DU_LIEU.md) và [sơ đồ tái lập lịch](diagram/tai-lap-lich.light.svg). Đây là tài liệu để frontend và backend thống nhất cách trao đổi dữ liệu trước khi viết mã.

## Quy ước

- Tiền tố `/api/v1`. Request và response dùng JSON. ID là chuỗi UUID. Tuần dùng `week_start` dạng `YYYY-MM-DD`, là thứ Hai theo giờ Việt Nam.
- Timestamp dùng RFC 3339, có múi giờ. Các khoảng thời gian gồm đầu và loại trừ cuối. Giờ làm thêm lưu theo phút.
- MVP dùng `Authorization: Bearer <token>` sau đăng nhập. Backend xác định nhân viên từ tài khoản đăng nhập cho mọi thao tác cá nhân.
- Các endpoint danh sách trả `{"items":[]}`. Các endpoint trả một đối tượng dùng JSON trực tiếp.

## Endpoint và phân quyền

| Method và route sau `/api/v1` | Quyền | Nội dung |
|---|---|---|
| `POST /auth/login` | Công khai | Nhận `email`, `password`. Trả `access_token`, `token_type`, `expires_in` và thông tin vai trò (`admin` / `manager` / `team_lead` / `hr` / `employee`) |
| `GET /auth/me` | Đã đăng nhập | Trả `user_id`, `role`, `employee_id` nếu có |
| `GET /admin/summary` | Admin | Thống kê tổng tài khoản, đang hoạt động, đã khóa và phân bố theo 5 vai trò |
| `GET, POST /admin/users` | Admin | Danh sách (lọc `q`, `role`, `active`) hoặc tạo tài khoản mới kèm mật khẩu băm Argon2 |
| `PATCH /admin/users/{id}` | Admin | Đổi vai trò (`admin` / `manager` / `team_lead` / `hr` / `employee`), khóa/mở khóa hoặc đặt lại mật khẩu (chặn tự khóa/tự hạ quyền) |
| `GET /dashboard?week_start=...` | Quản lý / Tổ trưởng / Admin | Tổng quan tuần: phiên bản công bố, bản nháp, số ca thiếu, đơn nghỉ/OT chờ, danh sách `tasks` cần xử lý và `active_rules` CP-SAT |
| `GET, POST /teams`, `/employees`, `/positions` | HR / Quản lý / Admin | Đọc danh sách hoặc tạo tổ, hồ sơ nhân viên và vị trí |
| `PATCH /teams/{id}`, `/employees/{id}`, `/positions/{id}` | Quản lý | Sửa cấu hình tổ, hồ sơ hoặc vị trí |
| `PUT /employees/{id}/qualifications`, `/work-plan` | Quản lý | Thay danh sách năng lực hoặc khoảng làm việc bình thường. Với `work-plan`, truyền `week_start` và chỉ thay dữ liệu trong tuần đó |
| `GET, POST /shifts` | Quản lý | Danh sách theo tuần hoặc tạo ca với `shift_type`, `starts_at`, `ends_at` |
| `GET, POST /shift-templates` | Quản lý | Đọc hoặc tạo mẫu với `name`, `shift_type`, `start_time` và `end_time` địa phương. Giờ kết thúc nhỏ hơn giờ bắt đầu nghĩa là kết thúc hôm sau |
| `POST /shifts/generate` | Quản lý | Nhận `week_start`, `template_ids`. Sinh ca cho 7 ngày và dùng lại ca trùng loại, giờ bắt đầu và giờ kết thúc |
| `GET /me/shifts?week_start=...` | Nhân viên | Ca có thể chọn nguyện vọng trong tuần, kèm trạng thái đã chọn |
| `PUT, DELETE /me/shift-preferences/{shift_id}` | Nhân viên | Thêm hoặc bỏ nguyện vọng của mình, gọi lặp vẫn cho cùng kết quả |
| `GET /me/schedule?week_start=...` | Nhân viên | Phân công của mình từ lịch đang công bố. Nếu tuần chưa có lịch, trả `version_id: null` và `assignments: []` |
| `GET, POST /me/leave-requests` | Nhân viên | Xem đơn của mình hoặc gửi đơn với `starts_at`, `ends_at` |
| `GET /leave-requests?status=pending` | Quản lý | Danh sách đơn nghỉ và các ca đã công bố bị ảnh hưởng |
| `POST /leave-requests/{id}/decision` | Quản lý | Nhận `decision: approve|reject`. Nếu duyệt sẽ xung đột lịch hiện hành, trả `409 LEAVE_REQUIRES_RESCHEDULING` |
| `POST /schedule-weeks/{week_start}/drafts` | Quản lý | Tạo nháp từ lịch đang công bố nếu có. Có thể gắn `leave_request_id` cho lần tái lập |
| `GET /schedule-weeks/{week_start}` | Quản lý | Trả phiên bản hiện hành và danh sách bản nháp |
| `GET /schedule-drafts/{id}` | Quản lý | Chi tiết nháp, phân công, đoạn thiếu, thay đổi so với lịch gốc và xác nhận làm thêm |
| `PUT /schedule-drafts/{id}/requirements` | Quản lý | Thay danh sách định biên bằng các dòng `shift_id`, `position_id`, `team_id`, `required_count` |
| `POST /schedule-drafts/{id}/optimize` | Quản lý | Chạy CP-SAT cho nháp. Trả trạng thái giải và bản nháp mới nhất |
| `POST /schedule-drafts/optimize` | Quản lý | Tối ưu đồng thời các bản nháp của một đơn nghỉ ảnh hưởng nhiều tuần |
| `POST /schedule-drafts/{id}/validate` | Quản lý | Nhận `expected_revision`, trả `valid`, `revision`, `errors` và `warnings`, không cập nhật bản nháp |
| `PUT /schedule-drafts/{id}/assignments` | Quản lý | Lưu danh sách phân công từ giao diện. Backend kiểm tra ràng buộc và tính lại giờ làm thêm |
| `POST /schedule-drafts/{id}/overtime-consents` | Quản lý | Tạo yêu cầu xác nhận cho các `assignment_ids` có làm thêm trong nháp |
| `GET /me/overtime-consents?status=pending` | Nhân viên | Danh sách yêu cầu của mình, kèm giờ, vị trí và số phút làm thêm |
| `PUT /me/overtime-consents/{id}` | Nhân viên | Nhận `decision: approve|reject` cho đúng phân công được hỏi |
| `POST /schedule-publications` | Quản lý | Công bố một lịch hoặc công bố đồng thời các tuần liên quan đến một đơn nghỉ |

Tạo mới trả `201`, cập nhật và truy vấn trả `200`, xóa nguyện vọng trả `204`. Các thao tác truy cập ID ngoài phạm vi của nhân viên trả `404`.

## Dữ liệu giao diện dùng chung

| Đối tượng | Trường bắt buộc |
|---|---|
| `Draft` | `id`, `week_start`, `revision`, `base_version_id`, `leave_request_id`, `requirements`, `assignments`, `shortages`, `changes` |
| `Assignment` | `id`, `requirement_id`, `employee_id`, `starts_at`, `ends_at`, `overtime_minutes`, `consent_status`, `locked` |
| `Shortage` | `requirement_id`, `shift_id`, `position_id`, `starts_at`, `ends_at`, `missing_count` |
| `Change` | `type: added|removed|modified`, `before` và `after` chứa phân công tương ứng hoặc `null` |
| `OptimizeResult` | `solver_status`, `elapsed_ms`, `draft_updated`, `draft`, `objective_metrics` |

`consent_status` có các giá trị `not_required`, `not_requested`, `pending`, `approved`, `rejected`. Backend tự tính trường này và số phút làm thêm. Khi sửa phân công, frontend gửi `id` nếu cập nhật dòng hiện có, cùng `requirement_id`, `employee_id`, `starts_at` và `ends_at`. Nếu thay đổi người, khoảng giờ hoặc số phút làm thêm, xác nhận cũ hết hiệu lực.

Hai endpoint `PUT` cho định biên và phân công thay toàn bộ danh sách của nháp. Phân công đã khóa phải vẫn có mặt và giữ nguyên. Các thao tác sửa hoặc chạy tối ưu nhận `expected_revision`. Backend kiểm tra revision trước khi chạy và trước khi ghi kết quả. Nếu dữ liệu đầu vào đổi trong lúc tính hoặc khác dữ liệu đã dùng để tạo phương án khi công bố, trả `INPUT_STALE`. Chạy lại với revision hiện tại lấy dữ liệu đầu vào mới. Việc phản hồi xác nhận làm thêm không sửa nội dung phân công và được kiểm tra riêng lúc công bố.

`objective_metrics` gồm `shortage_person_minutes`, `preferences_satisfied`, `off_team_or_rotation_assignments` và `changed_assignments`. Số phút-người thiếu bằng tổng `missing_count × số phút` theo từng đoạn thiếu. Khi lần chạy chưa có nghiệm, `objective_metrics` là `null`.

Hai endpoint sinh ca và công bố nhận header `Idempotency-Key`. Gửi lại cùng khóa và cùng nội dung cho cùng tài khoản và route trả kết quả thành công đã ghi. Cùng khóa với nội dung khác trả `409 IDEMPOTENCY_KEY_REUSED`.

## Luồng tái lập và công bố

1. Nhân viên gửi đơn. Quản lý mở đơn để xem các ca bị ảnh hưởng. Nếu có xung đột, tạo nháp cho các tuần liên quan với cùng `leave_request_id`.
2. Quản lý chạy tối ưu. Với một tuần, dùng endpoint theo ID nháp. Với nhiều tuần, gọi `POST /schedule-drafts/optimize` với `leave_request_id` và `drafts: [{"id": "...", "expected_revision": 3}]`, mỗi tuần bị ảnh hưởng có một nháp. Response giống `OptimizeResult` nhưng dùng `drafts` thay cho `draft`. Backend xét các nháp như một lịch ứng viên và đọc lịch công bố ngoài phạm vi để kiểm tra ràng buộc. Khóa các ca đã bắt đầu. Kết quả `OPTIMAL` hoặc `FEASIBLE` có thể cập nhật nháp, kể cả khi còn thiếu người hoặc chờ xác nhận làm thêm. Nếu chưa có nghiệm hợp lệ, trả `draft_updated: false` và giữ nháp. Với nhiều tuần, ghi kết quả cho tất cả nháp trong một giao dịch.
3. Quản lý tạo yêu cầu làm thêm cho từng phân công cần xác nhận. Nhân viên đồng ý hoặc từ chối. Giao diện nạp lại nháp để lấy trạng thái mới.
4. Quản lý gọi `POST /schedule-publications` với `drafts: [{"id": "...", "expected_revision": 3}]` và `leave_request_id` nếu công bố kèm duyệt nghỉ. Trả `201` với danh sách `published_versions` và `leave_status` nếu có. Backend kiểm tra tất cả bản nháp, lịch gốc, độ phủ, ràng buộc và xác nhận trước khi ghi lịch mới và duyệt nghỉ trong cùng một giao dịch.

## Lỗi nghiệp vụ và nghiệm thu

Lỗi nghiệp vụ có dạng `{"error":{"code":"DRAFT_STALE","message":"Bản nháp đã thay đổi","details":{}}}`. Frontend điều hướng theo `code`.

| HTTP | Mã | Điều kiện |
|---|---|---|
| 401 / 403 | `UNAUTHENTICATED` / `FORBIDDEN` | Thiếu xác thực hoặc vai trò không có quyền |
| 404 | `NOT_FOUND` | Không tìm thấy đối tượng trong phạm vi truy cập |
| 409 | `DRAFT_STALE` | Revision hoặc phiên bản lịch gốc đã đổi. Trả revision hiện tại nếu nháp vẫn tồn tại |
| 409 | `INPUT_STALE` | Dữ liệu nguồn đã đổi. Chạy tối ưu lại để cập nhật phương án |
| 409 | `IDEMPOTENCY_KEY_REUSED` | Khóa đã được dùng cho một request khác nội dung |
| 409 | `LEAVE_REQUIRES_RESCHEDULING` | Đơn nghỉ cần lịch thay thế trước khi duyệt |
| 409 | `INCOMPLETE_COVERAGE` | Lịch còn thiếu người. `details.shortages` liệt kê các đoạn thiếu |
| 409 | `OVERTIME_CONSENT_REQUIRED` | Có phân công làm thêm chưa được đồng ý. `details.assignment_ids` liệt kê các phân công bị chặn |
| 409 | `INCOMPLETE_LEAVE_WEEKS` | Thiếu bản nháp cho tuần có ca bị ảnh hưởng bởi đơn nghỉ |
| 422 | `INVALID_INPUT` / `INVALID_ASSIGNMENT` | Dữ liệu không hợp lệ hoặc vi phạm điều kiện phân công |

Kiểm thử trước khi nối frontend với backend bằng bốn trường hợp. Công bố thành công với hai người phủ hai nửa ca. Chặn công bố khi thiếu xác nhận làm thêm hoặc còn thiếu đoạn 01:00–07:00. Chặn cập nhật khi revision đã cũ. Với đơn nghỉ ảnh hưởng hai tuần, kiểm tra lỗi ở một tuần khiến cả hai lịch và trạng thái đơn giữ nguyên.
