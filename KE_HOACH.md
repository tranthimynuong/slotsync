# SlotSync — Hệ thống tối ưu và tái lập lịch ca làm việc cho nhà máy 24/7

*Mô phỏng lịch ca với Intel Products Vietnam làm doanh nghiệp tham chiếu.*

## Mục tiêu

Xây dựng web app lập lịch tuần cho một bộ phận sản xuất hoạt động 24/7, với hai vị trí mẫu là **vận hành máy** và **kỹ thuật bảo trì**. Hệ thống phân công theo kỹ năng, định biên, chu kỳ của tổ, thời gian nghỉ và nguyện vọng của nhân viên. Khi có người nghỉ đột xuất hoặc định biên thay đổi, hệ thống đề xuất phương án tái lập lịch để quản lý xác nhận và công bố.

Khung ca mẫu lấy từ tin tuyển dụng cho hai vị trí tại Intel Products Vietnam. Dữ liệu nhân sự, cách chia tổ, điều chuyển và phê duyệt do đồ án mô phỏng. [SHTP – Vận hành máy](https://shtp-training.edu.vn/tuyen-nhan-vien-van-hanh-may.html) · [SHTP – Kỹ thuật viên bảo trì](https://www.shtp-training.edu.vn/tuyen-ky-thuat-vien-bao-tri-sua-chua.html)

## Phạm vi và quy trình

1. **Chuẩn bị lịch tuần.** Quản lý cập nhật kỹ năng, chứng nhận, tổ gốc của nhân viên, ngày làm việc và mốc bắt đầu chu kỳ của từng tổ. Dữ liệu mẫu dùng ca ngày 07:00–19:00 và ca đêm 19:00–07:00 hôm sau, luân phiên 3 tuần ngày và 3 tuần đêm. Các tổ có lịch lệch nhau để phủ cả 7 ngày. Giờ ca có thể cấu hình. Quản lý nhập định biên theo ca và vị trí. Ca thuộc tuần chứa thời điểm bắt đầu, tính từ thứ Hai theo giờ Việt Nam.
2. **Ghi nhận nguyện vọng và nghỉ phép.** Nhân viên chọn ca mong muốn, mỗi ca được tính một lần, và gửi yêu cầu nghỉ theo khoảng ngày giờ. Quản lý duyệt hoặc từ chối yêu cầu. Lịch mới kiểm tra xung đột với các khoảng nghỉ đã duyệt.
3. **Tạo và chỉnh lịch nháp.** Quản lý chạy thuật toán cho tuần đã chọn, xem số người thiếu theo từng ca và vị trí, rồi chỉnh phân công khi cần. Khi thiếu người, hệ thống ưu tiên người cùng tổ và xét hỗ trợ chéo tổ hoặc chéo ca nếu hợp lệ. Phương án hỗ trợ phải giữ đủ định biên cho các vị trí đang được lấp ở ca nguồn và giữ nguyên tổ gốc, chu kỳ của nhân viên.
4. **Tái lập lịch.** Khi có đơn nghỉ xung đột với lịch đã công bố hoặc thay đổi định biên, hệ thống tạo bản nháp từ lịch hiện hành và khóa các ca đã bắt đầu. Khi chạy cho một đơn nghỉ chờ duyệt, hệ thống coi nhân viên không thể làm trong khoảng nghỉ đó. Quản lý xem phần thay đổi và xác nhận phương án, bao gồm điều chuyển nếu có.
5. **Công bố lịch.** Backend kiểm tra lại định biên và các ràng buộc. Nếu còn thiếu người hoặc có vi phạm, lịch giữ ở trạng thái nháp. Khi phương án thay thế hợp lệ, quản lý có thể duyệt đơn nghỉ và công bố lịch mới trong cùng một giao dịch. Nhân viên thấy lịch hiện hành cho đến khi giao dịch thành công.

## Chia ca và làm thêm khi tái lập lịch

- Với mỗi vị trí thiếu người, ưu tiên tìm người có thể nhận cả ca. Nếu không có phương án hợp lệ, cho phép chia vị trí đó thành hai đoạn tại điểm giữa ca. Ví dụ, ca đêm 19:00–07:00 được chia thành 19:00–01:00 và 01:00–07:00 cho hai người khác nhau. Hai đoạn phải phủ kín thời lượng cần người. Bản nháp hiển thị chính xác đoạn còn thiếu và chặn công bố nếu độ phủ chưa đủ.
- Kiểm tra riêng cho từng người nhận đoạn ca về kỹ năng, trùng giờ, nghỉ đã duyệt, khoảng nghỉ tối thiểu 12 giờ với lượt phân công liền trước và liền sau, và định biên ca nguồn. Người vừa làm xong lúc 19:00 không đủ thời gian nghỉ để nhận đoạn bắt đầu lúc 01:00.
- Phân loại từng phân công là điều chuyển trong lịch hoặc làm thêm dựa trên lịch làm việc bình thường. Với phần làm thêm, hệ thống kiểm tra hạn mức ngày, tháng và năm theo cấu hình mô phỏng, cộng với số phút làm thêm đã tích lũy trong dữ liệu mẫu. Cần ghi nhận sự đồng ý của từng nhân viên nhận làm thêm trước khi quản lý công bố.
- Lưu thời điểm bắt đầu, kết thúc và số phút làm thêm của từng phân công, kể cả khi qua nửa đêm. Giới hạn 4 ca/tuần áp dụng cho lịch mẫu. Phương án bù ca và chia ca được kiểm tra theo thời lượng và hạn mức cấu hình.

Intel công khai yêu cầu linh hoạt làm thêm ở một số vị trí và có chính sách giới hạn giờ làm toàn cầu. Quy tắc chia ca tại điểm giữa là thiết kế mô phỏng của SlotSync. [Tin tuyển dụng Intel](https://intel.wd1.myworkdayjobs.com/en-US/External/job/Manufacturing-Technician-Module-Technician-Level-2--K-Thut-Vin-Sn-Xut-Bc-2-_JR0276795) · [Chính sách nhân quyền Intel](https://www.intel.com/content/www/us/en/corporate-responsibility/human-rights.html) · [Hướng dẫn về làm thêm giờ của Bộ Tư pháp](https://htpldn.moj.gov.vn/Pages/chi-tiet-tin.aspx?ItemID=207&l=Tuvanphapluat)

## Thiết kế kỹ thuật

- **Frontend Next.js App Router và TypeScript.** Chia phân khu & Dashboard theo 5 vai trò:
  - **Quản trị viên (`ADMIN` · `/admin`)**: Dashboard thống kê tài khoản (Tổng, Admin, Quản lý, Tổ trưởng, HR, Nhân viên, Đã khóa), quản lý người dùng (tạo tài khoản, phân vai trò, khóa/mở khóa, đặt lại mật khẩu), nhật ký kiểm toán và quyền truy cập khu vực điều hành khi cần hỗ trợ.
  - **Quản lý ca (`MANAGER` · `/manager`)**: Dashboard tổng quan tuần (Lịch công bố, Ca thiếu người, Đơn nghỉ chờ duyệt, Độ phủ định biên), biểu đồ phân bổ nhân sự 7 ngày & tỷ lệ phủ ca, hàng đợi việc cần xử lý (thiếu người, nháp cũ, chờ OT, đơn nghỉ), thẻ quy tắc xếp lịch CP-SAT đang áp dụng, cùng lịch tuần, thiết lập ca/định biên và công bố lịch.
  - **Tổ trưởng (`TEAM_LEAD` · `/manager`)**: Dashboard điều hành ca theo tuần, theo dõi ca thiếu người/xung đột đơn nghỉ trong ca trực, rà soát phân công và đề xuất điều chuyển/nháp.
  - **Nhân sự / C&B (`HR` · `/manager/people`)**: Quản lý hồ sơ nhân viên, tổ gốc, kỹ năng & chứng chỉ còn hạn, kế hoạch làm việc (`work_plan`) và theo dõi tích lũy giờ làm thêm (`overtime_history`).
  - **Nhân viên (`EMPLOYEE` · `/employee`)**: Dashboard lịch cá nhân đã công bố (số ca tuần, tổng giờ dự kiến & OT, ca sắp tới), hiển thị rõ ca ngày/đêm và đoạn chia ca, cùng đăng ký nguyện vọng ca, gửi đơn nghỉ và xác nhận làm thêm.
- **Kiến trúc Backend theo mô hình MVVM (`backend/app/`):**
  - **Model (`app/models/`)**: Thực thể SQLAlchemy 2.0 ánh xạ trực tiếp schema `slotsync` trên PostgreSQL/Supabase.
  - **ViewModel (`app/viewmodels/` + `app/services/`)**: Tầng xử lý nghiệp vụ, ràng buộc CP-SAT và tổng hợp dữ liệu sẵn sàng cho giao diện (`AdminViewModel`, `DashboardViewModel`, `constraints`, `optimizer`, `scheduler`).
  - **View / Router (`app/api/`)**: FastAPI router mỏng, chỉ xác thực đầu vào, kiểm tra phân quyền vai trò và ủy quyền cho ViewModel.
- **Chế độ quy tắc ca mở rộng (`SHIFT_RULE_MODE` trong CP-SAT):** Hỗ trợ 3 chế độ cấu hình: `default` (ca 12h, tối đa 4 ca/tuần, nghỉ ≥ 12h), `shift_8h_4crew` (ca 8h · 3 ca 4 kíp, tối đa 4 ngày làm liên tiếp, kết thúc Ca 1 & Ca 3 nghỉ 2 ngày, Ca 2 nghỉ 1 ngày), và `shift_12h_alt_sat` (ca 12h, nghỉ Chủ nhật và Thứ 7 cách tuần).
- **Backend Python với FastAPI.** Cung cấp REST API dưới `/api/v1` cho đăng nhập, nhân viên, kỹ năng, ca và định biên, nguyện vọng, yêu cầu nghỉ, tạo lịch nháp, sửa phân công và công bố. Backend kiểm tra vai trò và quyền sở hữu trên mọi thao tác. API tạo lịch trả về trạng thái giải, danh sách phân công, số người thiếu theo từng ca và vị trí, số nguyện vọng được đáp ứng và thời gian chạy. [Tài liệu FastAPI về OpenAPI](https://fastapi.tiangolo.com/tutorial/first-steps/)
- **PostgreSQL với SQLAlchemy và Alembic.** Lưu tài khoản và vai trò, hồ sơ nhân viên, tổ và chu kỳ, kỹ năng và chứng nhận, ca, định biên, nguyện vọng, yêu cầu nghỉ, phiên bản lịch tuần và phân công. Lưu thời điểm có múi giờ và hiển thị theo `Asia/Ho_Chi_Minh`. Nếu dữ liệu thay đổi trong lúc chạy tối ưu, API báo cần chạy lại trước khi ghi kết quả.
- **OR-Tools CP-SAT.** Dùng biến nhị phân cho từng phương án phân công nhân viên vào một vị trí trong ca. Ràng buộc cứng gồm đủ kỹ năng hoặc chứng nhận, tối đa một vị trí mỗi ca, không trùng giờ, không giao với khoảng nghỉ áp dụng, đủ ít nhất 12 giờ nghỉ giữa hai ca và không vượt định biên. Kiểm tra ca ở tuần liền kề khi tính xung đột và khoảng nghỉ. Với bộ ca mẫu 12 giờ, giới hạn mỗi nhân viên tối đa 4 ca bắt đầu trong cùng tuần. Cho phép ghi nhận chỗ thiếu ở bản nháp. [Ví dụ xếp lịch nhân viên của OR-Tools](https://developers.google.com/optimization/scheduling/employee_scheduling)
- **Thứ tự tối ưu.** Lập lịch tuần ưu tiên giảm số chỗ thiếu, tiếp đến giảm phân công lệch tổ hoặc chu kỳ, rồi tăng số nguyện vọng được đáp ứng. Tái lập lịch cũng ưu tiên độ phủ trước, sau đó giảm số phân công đã công bố bị thay đổi, rồi xét lệch tổ hoặc chu kỳ và nguyện vọng. Giới hạn tìm nghiệm 10 giây cho demo. Nếu có lịch khả thi, lưu nháp và hiển thị trạng thái giải. Chỉ ghi nhận đã chứng minh tối ưu khi bộ giải trả `OPTIMAL`. Nếu chưa có phương án hợp lệ, giữ bản nháp hiện có. [Trạng thái bộ giải CP-SAT](https://developers.google.com/optimization/cp/cp_solver/)

## Nghiệm thu và trình diễn

Phạm vi lập lịch thông thường là một tuần. Khi tái lập theo đơn nghỉ ảnh hưởng nhiều tuần, tối ưu các tuần bị ảnh hưởng cùng nhau và kiểm tra các tuần còn lại ở chế độ chỉ đọc. Khóa các ca đã bắt đầu. Phương án có làm thêm nhưng đang chờ đồng ý vẫn có thể lưu nháp. Xác nhận làm thêm là điều kiện công bố.

| Kịch bản | Kết quả cần đạt |
|---|---|
| Đủ người và đủ kỹ năng | Lịch lấp đủ định biên, không vi phạm ràng buộc và công bố được |
| Thiếu người ở một vị trí | Lịch nháp hiển thị đúng ca, vị trí và số người thiếu. API từ chối công bố |
| Ca qua đêm, ca sát giờ và ca giao giữa hai tuần | Chặn phân công trùng ca hoặc nghỉ dưới 12 giờ, kể cả khi hai ca thuộc hai tuần liền kề |
| Hai lịch cùng độ phủ | Ưu tiên ít lệch tổ hoặc chu kỳ hơn khi lập lịch. Khi tái lập, ưu tiên ít thay đổi lịch đã công bố hơn |
| Kỹ thuật viên xin nghỉ trùng ca đêm đã công bố | Đề xuất người đủ điều kiện, giữ đủ định biên ca nguồn và cho phép duyệt nghỉ cùng lúc công bố lịch thay thế |
| Không có người đủ điều kiện nhận cả ca | Đề xuất hai người phủ đủ hai đoạn. Khi chỉ lấp được một đoạn, báo thời gian còn thiếu và chặn công bố |
| Điều chuyển không khả thi | Loại người thay chưa nghỉ đủ 12 giờ hoặc sẽ làm ca nguồn thiếu người. Giữ bản nháp nếu vẫn thiếu người |
| Làm thêm vượt hạn mức hoặc chưa được đồng ý | Loại phân công vượt hạn mức. Chặn công bố khi phương án còn phân công làm thêm chưa có sự đồng ý |
| Bản nháp hoặc dữ liệu nguồn thay đổi | Chặn cập nhật hoặc công bố dựa trên dữ liệu cũ và chỉ rõ bước cần thực hiện lại |
| Đơn nghỉ ảnh hưởng nhiều tuần | Công bố tất cả lịch thay thế và duyệt đơn trong cùng giao dịch. Lỗi ở một tuần khiến toàn bộ thay đổi được hoàn tác |
| Chỉnh lịch hoặc duyệt nghỉ | Từ chối phân công sai kỹ năng, trùng ca hoặc giao với thời gian nghỉ đã duyệt. Báo ca bị ảnh hưởng khi duyệt nghỉ xung đột với lịch đã công bố |
| Kiểm tra quyền truy cập | Nhân viên xem được lịch cá nhân đã công bố, gửi được nguyện vọng và yêu cầu nghỉ của mình. API từ chối thao tác dành cho quản lý |

Dùng một bộ dữ liệu khoảng **30 nhân viên trong 7 ngày** để trình diễn. So sánh CP-SAT với cách tham lam trên cùng dữ liệu, phạm vi, điều kiện hợp lệ và khả năng chia ca. Cách tham lam duyệt theo giờ bắt đầu, mã vị trí rồi mã tổ. Chọn người đủ điều kiện theo thứ tự ưu tiên nguyện vọng rồi mã nhân viên, không quay lui. Báo cáo **phút-người thiếu** (số người thiếu nhân số phút của từng đoạn rồi cộng lại), số dòng định biên còn thiếu, nguyện vọng được đáp ứng, số phân công lệch tổ hoặc chu kỳ, số phân công thay đổi khi tái lập và thời gian chạy. Lưu trạng thái bộ giải và các số đo để tái hiện kết quả demo.

## Giả định và thứ tự triển khai

- Bản đồ án dùng một bộ phận sản xuất, hai vai trò và nhân sự trưởng thành giả lập. Ca 12 giờ là khung phân công. MVP kiểm tra số phút làm thêm theo cấu hình và dữ liệu tích lũy giả lập. Chấm công thực tế, tính lương, kiểm tra tuân thủ pháp luật đầy đủ và dự báo nhu cầu nằm ngoài phạm vi.
- **Tuần 1** chốt yêu cầu, tiêu chí nghiệm thu và thiết kế. **Tuần 2** hoàn thành dữ liệu, phân quyền, thiết lập ca, nguyện vọng và nghỉ phép. **Tuần 3** hoàn thành lập lịch tuần, tái lập lịch, chỉnh sửa và công bố. **Tuần 4** kiểm thử, tổng hợp kết quả so sánh và chạy demo. Dùng Docker Compose để chạy Next.js, FastAPI và PostgreSQL với dữ liệu mẫu có thể nạp lại.
- Ưu tiên sinh ca từ mẫu, kiểm tra bản nháp trước công bố và ghi nhật ký cho công bố lịch. Thông báo trong ứng dụng, xem trước chu kỳ và màn hình lịch sử các lần tối ưu thực hiện sau luồng chính nếu còn thời gian. Phân tích nâng cao, chấm công và tổng hợp lương theo kỳ thuộc giai đoạn sau.
