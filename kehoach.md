# SlotSync — Kế hoạch phát triển phần mềm và đặc tả yêu cầu

**Phiên bản:** 7.0 — Tinh gọn kiến trúc theo mô hình **4 Tổ (A, B, C, D) / 3 Ca 8 tiếng / 24 giờ** (`M 06:00–14:00`, `A 14:00–22:00`, `N 22:00–06:00`, chu kỳ `2M–2A–2N–2O`), **5 Vị trí chuyên môn** (`Vận hành máy`, `Lắp ráp`, `Kiểm tra QC`, `Kỹ thuật bảo trì`, `Đóng gói`), lập lịch **2 tầng (Lịch Năm `年間シフト表` → Lịch Tuần)**, **5 vai trò cốt lõi** (`ADMIN`, `MANAGER`, `TEAM_LEAD`, `HR`, `EMPLOYEE`), Chấm công cơ bản & Bảng lương tháng, và chính sách RLS theo vai trò trên PostgreSQL 16+
**Doanh nghiệp tham chiếu:** Intel Products Vietnam (mô hình giả lập phục vụ nghiên cứu & phát triển)
**Phạm vi:** Một bộ phận sản xuất liên tục 24/7, 5 vị trí chuyên môn, 4 tổ xoay ca, dữ liệu nhân sự giả lập (~40–60 nhân viên).

---

# Nguyên tắc và quy chuẩn thực hiện dự án

* **Nguồn đặc tả duy nhất:** `kehoach.md` quản lý nghiệp vụ, `BR01–BR12`, RBAC 6 vai trò (`ADMIN`, `MANAGER`, `SHIFT_LEAD`, `TEAM_LEAD`, `HR`, `EMPLOYEE`), kiến trúc và thiết kế DB/API. Khi thay đổi nghiệp vụ hoặc hợp đồng API, cập nhật tại đây; thay đổi lược đồ được triển khai bằng migration SQL chuẩn trong `backend/migrations/sql/`. `AGENTS.md` là quy tắc làm việc; `README.md` ở gốc chỉ hướng dẫn sử dụng và trỏ đến đặc tả, không sao chép đặc tả.
* **Tài liệu:** Không tự tạo các file đặc tả, thiết kế, ghi chú hoặc báo cáo nghiệp vụ rời rạc nếu không có yêu cầu rõ ràng.
* **Dữ liệu và tích hợp:** Frontend chỉ sử dụng Live API FastAPI `/api/v1/*` và dữ liệu PostgreSQL trong schema `slotsync`; không tạo mock API, chế độ mock, file seed phía frontend hoặc dữ liệu giả lập hardcode trong UI. Dữ liệu kiểm thử, nếu cần, nạp qua `backend/seed/load_baseline.py` vào cơ sở dữ liệu.
* **Backend MVVM 4 lớp:** `app/api/` chỉ xử lý HTTP → `app/viewmodels/` điều phối giao dịch ACID, phạm vi RBAC, audit và thông báo → `app/scheduling/` chứa `RuleValidator`, `CPSATSolver`, `GreedySolver` thuần miền cùng `app/repositories/` truy cập dữ liệu → `app/models/`. Không đưa quy tắc nghiệp vụ vào router hoặc component UI.
* **Bảo mật:** FastAPI kiểm tra cả vai trò và phạm vi dữ liệu trên mỗi API; mọi bảng thuộc schema `slotsync` phải bật RLS và có chính sách phù hợp. Kiểm chứng migration và quyền thực tế trước khi coi là đạt yêu cầu.
* **Frontend và kiểm chứng:** Next.js App Router + TypeScript; `Be Vietnam Pro` và `JetBrains Mono` được nạp bằng `next/font/google`. Chạy `tsc --noEmit` và xử lý hết lỗi TypeScript trước khi kết thúc thay đổi frontend; kiểm tra thêm API, migration hoặc test liên quan theo phạm vi thay đổi.
* **Kỹ năng thực hiện:** Trước tác vụ chuyên môn, rà soát kỹ năng sẵn có và đọc `SKILL.md` phù hợp: FastAPI/kiến trúc, PostgreSQL/RLS, thiết kế frontend hoặc debug/review/kiểm chứng. Nếu kỹ năng được nêu tên chưa có trong môi trường, tiếp tục theo quy chuẩn dự án và báo rõ giới hạn khi cần.

---

# Giai đoạn 1 — Xác định dự án

## 1.1. Bối cảnh và vấn đề

Bộ phận sản xuất vận hành 24/7 cần bố trí đủ nhân sự vận hành máy và kỹ thuật bảo trì cho hai ca liên tục mỗi ngày. Việc lập lịch phải đồng thời thỏa mãn kỹ năng, chứng nhận còn hiệu lực, tổ làm việc, chu kỳ ca, thời gian nghỉ tối thiểu, đơn nghỉ phép, nguyện vọng cá nhân và biến động nhân sự đột xuất. Khi phát sinh nghỉ đột xuất hoặc thay đổi định biên, hệ thống phải tái phân bổ nhân sự mà không làm thiếu người ở các ca khác đã phân công.

Các điểm nghẽn của quy trình thủ công (giả định):

* Khó kiểm soát xung đột giờ làm và thời gian nghỉ 12 giờ tại ranh giới giữa hai tuần (đặc biệt với ca đêm vắt qua 00:00).
* Mất nhiều thời gian tìm người thay thế đủ điều kiện kỹ năng/chứng nhận khi có biến động.
* Thiếu cơ chế theo dõi trạng thái đồng ý OT, lịch sử thay đổi phiên bản và độ phủ thiếu hụt theo từng đoạn ca.

## 1.2. Mục đích và mục tiêu

**Mục đích:** Cung cấp công cụ hỗ trợ quản lý ra quyết định lập lịch và tái lập lịch ca sản xuất, bảo đảm tính minh bạch, toàn vẹn dữ liệu và duy trì độ phủ nhân sự theo các ràng buộc đã cấu hình.

**Mục tiêu cụ thể:**

* Tự động sinh lịch tuần nháp dựa trên dữ liệu nhân sự, định biên, chu kỳ và quy tắc nghiệp vụ.
* Phát hiện chính xác thiếu hụt nhân sự theo từng đoạn ca và đề xuất phương án tái lập lịch (bao gồm điều chuyển hoặc chia ca) khi có biến động.
* Kiểm soát quy trình phê duyệt chặt chẽ: Quản lý kiểm tra, chỉnh sửa, gửi đề nghị OT và chỉ công bố khi mọi ràng buộc cứng được thỏa mãn; tuyệt đối không tự động áp đặt OT.
* Cung cấp cổng tra cứu lịch cá nhân, đăng ký nguyện vọng, gửi đơn nghỉ và phản hồi OT cho nhân viên.
* Thực nghiệm đánh giá khách quan giữa hai thuật toán **CP-SAT** và **Greedy** trên cùng bộ dữ liệu chuẩn có thể tái lập.

## 1.3. Người dùng và các bên liên quan

| Vai trò hệ thống  | Đối tượng                                   | Nhu cầu chính                                                                      | Trách nhiệm & Phạm vi sở hữu trong hệ thống                                                                                        |
| -------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| `MANAGER` (Chính) | Quản lý bộ phận / Quản lý sản xuất        | Ban hành lịch năm, điều phối tổng thể và công bố lịch tuần minh bạch   | Ban hành Lịch phân ca năm (`年間シフト表` 4 Tổ × WW01–WW52), duyệt & công bố lịch tuần (`PUBLISHED`), duyệt đơn nghỉ/OT/điều chuyển, xử lý sự cố trong ca |
| `TEAM_LEAD`        | Tổ trưởng (4 tổ A, B, C, D)                 | Theo dõi quân số tổ mình, xác nhận chấm công và đề xuất người hỗ trợ | Xem lịch và quân số tổ được giao (`teams.lead_user_id`), xác nhận ngoại lệ chấm công trong tổ, tạo đề xuất điều chuyển (`transfer_proposals`), báo sự cố trong ca; không tự sửa hoặc công bố lịch chính thức |
| `HR`               | Nhân sự / C&B                                 | Dữ liệu nhân sự, chứng nhận, bảng công và bảng lương luôn chính xác   | Quản lý hồ sơ nhân viên, tổ, kỹ năng, chứng nhận, điều khoản hợp đồng/lương, đối soát & khóa bảng công cơ bản, tính và chốt bảng lương tháng |
| `EMPLOYEE`         | Nhân viên sản xuất (5 vị trí KV-01..KV-05) | Nắm rõ lịch cá nhân, đăng ký nguyện vọng/OT/nghỉ, xem phiếu lương | Xem lịch công bố cá nhân, gửi nguyện vọng ca, đăng ký tăng ca OT, tạo/hủy đơn nghỉ, xem phiếu lương cá nhân (Thu nhập / Khấu trừ) |
| `ADMIN`            | Quản trị hệ thống                           | Vận hành hệ thống ổn định, kiểm soát truy cập                              | Quản lý tài khoản, gán vai trò (5 role), khóa/mở tài khoản, đặt lại mật khẩu, xem ma trận phân quyền & nhật ký kỹ thuật; tuyệt đối không xem dữ liệu lương/khấu trừ |

*Lưu ý phân tách khái niệm:* **Vận hành máy** và **Kỹ thuật bảo trì** là hai vị trí chuyên môn (`positions`), không phải vai trò phân quyền (`roles`). Các bên liên quan gián tiếp gồm Lãnh đạo bộ phận, Bộ phận An toàn/Tuân thủ và Hội đồng nghiệm thu đồ án.

### 1.3.1. Bối cảnh sử dụng

| Vai trò      | Thời điểm sử dụng                                                                          | Thiết bị & Kết quả đầu ra                                                                     |
| ------------- | ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `MANAGER`   | Trước tuần mới; khi duyệt nghỉ; khi phát sinh nghỉ đột xuất hoặc đổi định biên | Desktop; lịch nháp, báo cáo thiếu hụt, bảng so sánh chênh lệch (diff) và lịch công bố |
| `TEAM_LEAD` | Trước và trong ca làm việc                                                                 | Desktop / Mobile responsive; lịch theo tổ và danh sách đề xuất hỗ trợ                      |
| `HR`        | Khi tiếp nhận nhân sự, gia hạn chứng nhận hoặc cập nhật *work plan*                 | Desktop; hồ sơ nhân sự và *work plan* hợp lệ                                               |
| `EMPLOYEE`  | Trước tuần mới; khi cần xin nghỉ; khi nhận thông báo OT                                | Mobile responsive / Desktop; lịch cá nhân và trạng thái xử lý yêu cầu                     |
| `ADMIN`     | Khi cấp/thu hồi tài khoản hoặc điều tra lỗi hệ thống                                  | Desktop; danh sách người dùng và nhật ký hệ thống                                          |

### 1.3.2. Định vị giá trị phần mềm

SlotSync là **Workforce Scheduling System (Hệ thống lập lịch nhân sự theo ca)**, không thay thế hệ thống HRM tổng thể, máy chấm công hay MES điều độ sản xuất. Hệ thống đóng vai trò **đề xuất tối ưu và kiểm soát ràng buộc**, còn quyền quyết định và chịu trách nhiệm công bố thuộc về Quản lý.

## 1.4. Phạm vi dự án

* **Trong phạm vi MVP 1.0:**
  * Mô hình 1 bộ phận sản xuất 24/7, 30 nhân viên giả lập chia thành 4 tổ (A, B, C, D), 2 vị trí chuyên môn (Vận hành máy, Kỹ thuật bảo trì).
  * Hai khung ca 12 giờ cố định: **Ca ngày (`07:00–19:00`)** và **Ca đêm (`19:00–07:00` ngày hôm sau)**, vận hành theo chu kỳ chuẩn 42 ngày (6 tuần).
  * Quản lý nhân sự, kỹ năng, chứng nhận có thời hạn, *work plan*; lập lịch tuần tự động; tái lập lịch khi có biến động; hỗ trợ chia ca tại điểm giữa; quản lý đơn nghỉ (theo kế hoạch và khẩn cấp); quy trình đề nghị & xác nhận OT tự nguyện; kiểm tra độc lập & công bố lịch theo giao dịch nguyên tử; phân quyền RBAC; nhật ký kiểm toán (`audit_logs`); thông báo trong ứng dụng; báo cáo thực nghiệm so sánh CP-SAT và Greedy.
* **Ngoài phạm vi MVP 1.0:**
  * Tích hợp máy chấm công và tính lương tháng được đặc tả tại mục 3.7 để triển khai ở giai đoạn mở rộng sau baseline lập lịch; dự báo sản lượng, tích hợp ERP, quản lý đa nhà máy, ứng dụng mobile native (iOS/Android), tự động ép buộc OT, thông báo Email/SMS. Các chế độ ca 8h hoặc 12h nghỉ thứ Bảy cách tuần được giữ ở mức định hướng mở rộng.

### 1.4.1. Lộ trình phiên bản

| Hạng mục               | MVP 1.0 (Baseline hiện tại)                                              | V1.1 (Mở rộng ngắn hạn)                                   | V2.0 (Định hướng dài hạn)               |
| ------------------------ | -------------------------------------------------------------------------- | ------------------------------------------------------------- | --------------------------------------------- |
| Quy mô & Ca             | 1 bộ phận, 4 tổ, 2 vị trí, ca 12h (chu kỳ 42 ngày)                  | Bổ sung mẫu ca 8h/ca gãy sau khi kiểm tra phủ 24/7       | Đa bộ phận, đa nhà máy                  |
| Nghiệp vụ              | Nhân sự, định biên, nguyện vọng, nghỉ, OT, lập/tái lập, chia ca | Xuất báo cáo Excel, mẫu lịch định kỳ nâng cao        | Dự báo nhu cầu nhân sự tự động        |
| Thuật toán & Báo cáo | CP-SAT vs Greedy, kiểm tra độc lập, benchmark                          | Lưu lịch sử so sánh đa kịch bản, tùy biến trọng số | Tối ưu đa mục tiêu theo chi phí lương |
| Kỹ thuật               | Web responsive, Auth/RBAC, Audit, In-app Notification                      | Hàng đợi tác vụ phân tán, tối ưu hiệu năng lớn    | Tích hợp HRM, Chấm công, ERP              |

## 1.5. Tiêu chí thành công đề xuất

| Chỉ tiêu                 | Ngưỡng nghiệm thu                                                                                                                       | Cách đo kiểm                                                                                        |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| Tính hợp lệ             | **100%** lịch `PUBLISHED` vượt qua bộ kiểm tra độc lập (`RuleValidator`)                                                 | Chạy module `RuleValidator` tách biệt hoàn toàn với code solver trước khi commit             |
| Độ phủ định biên     | **100%** định biên đối với lịch `PUBLISHED`; báo chính xác phút-người thiếu ở bản `DRAFT`                        | Kiểm tra từng đoạn ca (nửa đầu và nửa sau) không có `shortage > 0` khi công bố          |
| Hiệu năng thực thi      | Ngân sách solver **$\le 10$ giây** cho bộ 30 người / 7 ngày; API đọc $p95 \le 1\text{s}$, API ghi $p95 \le 2\text{s}$ | Đo riêng thời gian giải của solver và tổng thời gian vòng đời request API                   |
| Tính ổn định tái lập | Không sửa bất kỳ ca nào đã bắt đầu; tối thiểu hóa số phân công thay đổi                                                  | Đối chiếu tập phân công chuẩn hóa trước và sau tái lập bằng hiệu đối xứng            |
| Thực nghiệm thuật toán | Báo cáo đầy đủ CP-SAT và Greedy trên cùng tập snapshot dữ liệu                                                                 | Chạy lặp tối thiểu 5 lần với `seed` cố định, ghi nhận đầy đủ chỉ số và trạng thái |
| Chất lượng bàn giao    | Đạt **100%** kịch bản kiểm thử `Must` (`T01–T24`), 0 lỗi nghiêm trọng (Critical/Blocker)                               | Biên bản kiểm thử tự động (Pytest/Playwright) và kiểm thử chấp nhận UAT                    |

---

# Giai đoạn 2 — Phân tích yêu cầu

## 2.1. Quy trình nghiệp vụ

### AS-IS — Quy trình thủ công (Mô phỏng hiện trạng)

1. HR gửi danh sách nhân viên, kỹ năng, tổ và hạn chứng nhận qua file rời rạc.
2. Quản lý tổng hợp định biên, đơn nghỉ và nguyện vọng thủ công trên bảng tính.
3. Xếp ca và tự kiểm tra bằng mắt các lỗi trùng ca, thiếu nghỉ 12h hoặc chứng nhận hết hạn.
4. Gửi lịch qua nhóm chat; khi có người nghỉ đột xuất phải gọi điện tìm người thay và cập nhật thủ công, dễ gây thiếu hụt dây chuyền ở ca khác.

### TO-BE — Quy trình chuẩn hóa trên SlotSync

1. **Chuẩn bị dữ liệu:** HR duy trì hồ sơ, kỹ năng, chứng nhận và *work plan* hiệu lực; Manager cấu hình mẫu ca, chu kỳ và định biên tuần.
2. **Thu thập yêu cầu:** Employee gửi nguyện vọng ca và đơn xin nghỉ; Manager duyệt các đơn nghỉ hợp lệ.
3. **Lập lịch tự động:** Manager chọn tuần cần lập lịch và kích hoạt tối ưu; hệ thống sinh bản `DRAFT`, tính toán độ phủ và chỉ rõ điểm thiếu hụt (nếu có).
4. **Hoàn thiện & Xác nhận OT:** Manager tinh chỉnh thủ công (nếu cần), hệ thống tự động nhận diện các suất phân công ngoài *work plan* là OT và gửi đề nghị OT tới Employee. Employee xác nhận (`ACCEPTED`) hoặc từ chối (`REJECTED`).
5. **Kiểm tra & Công bố:** Khi bản nháp đạt 100% định biên, không vi phạm quy tắc và mọi đề nghị OT liên quan đã được chấp nhận, Manager thực hiện công bố (`PUBLISHED`). Hệ thống gửi thông báo trong ứng dụng.
6. **Xử lý biến động (Tái lập lịch):** Khi có nghỉ khẩn cấp, nghỉ kế hoạch mới hoặc đổi định biên, Manager tạo sự cố/yêu cầu tái lập. Hệ thống khóa toàn bộ ca đã bắt đầu, giữ nguyên lịch sử, tạo bản `DRAFT` mới từ lịch đang công bố và chạy tối ưu tái lập (có thể mở chia ca nếu thiếu người).

## 2.2. Yêu cầu chức năng chính (Core Functional Requirements)

| ID   | Tên chức năng                                                | Tác nhân                 | Tiêu chí nghiệm thu (Acceptance Criteria)                                                                                                                                                                             | Ưu tiên |
| ---- | --------------------------------------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------- |
| FR01 | Quản lý hồ sơ, tổ, kỹ năng, chứng nhận & *work plan* | `HR`                     | Lưu hiệu lực thời gian (`valid_from/to`); tự động loại nhân viên có chứng nhận hết hạn tại bất kỳ phút nào của ca                                                                                 | Must      |
| FR02 | Cấu hình ca, chu kỳ và định biên tuần                   | `MANAGER`                | Sinh tự động các ca trong tuần theo múi giờ `Asia/Ho_Chi_Minh`, hỗ trợ ca đêm qua ngày mới, chặn trùng khung ca                                                                                         | Must      |
| FR03 | Đăng ký nguyện vọng ca làm việc                          | `EMPLOYEE`               | Nhân viên chỉ thao tác trên nguyện vọng của mình trước thời điểm chốt tuần; mỗi cặp `(employee_id, shift_id)` chỉ có 1 bản ghi                                                                    | Must      |
| FR04 | Gửi, hủy và phê duyệt đơn nghỉ phép                    | `EMPLOYEE`, `MANAGER`  | Phân biệt nghỉ kế hoạch và nghỉ khẩn cấp; nghỉ kế hoạch trùng lịch công bố bắt buộc phải có phương án thay thế đạt 100% định biên trước khi duyệt                                        | Must      |
| FR05 | Lập lịch tuần tự động (CP-SAT / Greedy)                   | `MANAGER`                | Chạy bất đồng bộ trên snapshot bất biến; trả về bản nháp, số phút-người thiếu theo đoạn, trạng thái solver (`OPTIMAL`/`FEASIBLE`...) và thời gian chạy                                       | Must      |
| FR06 | Chỉnh sửa phân công trực tiếp trên bản nháp            | `MANAGER`                | Cho phép thêm/đổi/xóa người trên từng đoạn ca; kiểm tra tức thì bằng bộ quy tắc chuẩn và hiển thị mã lỗi cụ thể nếu vi phạm                                                                   | Must      |
| FR07 | Tái lập lịch khi có biến động                            | `MANAGER`                | Khóa cứng các ca có `start_at <= now()`; tối thiểu hóa số phân công thay đổi so với lịch đang công bố; bảo toàn 100% độ phủ của các ca nguồn không bị ảnh hưởng                          | Must      |
| FR08 | Điều chuyển chéo tổ & Chia ca (Split-shift)                | `MANAGER`, `TEAM_LEAD` | Chỉ mở chia ca tại điểm giữa (6h đầu / 6h sau) khi tái lập mà không đủ người nhận cả ca; hai đoạn phải do 2 nhân viên khác nhau đảm nhiệm và đủ kỹ năng                                  | Must      |
| FR09 | Đề nghị và phản hồi làm thêm giờ (OT)                  | `MANAGER`, `EMPLOYEE`  | Tự động xác định phút OT theo *work plan*; chỉ nhân viên được đề nghị mới có quyền phản hồi; lịch không thể công bố nếu còn OT ở trạng thái `PENDING`, `REJECTED` hoặc `EXPIRED` | Must      |
| FR10 | Kiểm tra độc lập và Công bố lịch                        | `MANAGER`                | Chạy lại toàn bộ ràng buộc và kiểm tra `revision` trong một transaction nguyên tử; bảo đảm tại mỗi tuần chỉ có tối đa 1 lịch `PUBLISHED`                                                       | Must      |
| FR11 | Tra cứu lịch làm việc cá nhân                             | `EMPLOYEE`               | Chỉ hiển thị lịch đã `PUBLISHED` của chính nhân viên đó; thể hiện rõ giờ bắt đầu, giờ kết thúc (kèm ngày hôm sau nếu là ca đêm), vị trí và đoạn ca                                   | Must      |
| FR12 | Theo dõi lịch tổ và Đề xuất hỗ trợ                     | `TEAM_LEAD`              | Chỉ xem dữ liệu thuộc tổ mình quản lý; tạo đề xuất điều chuyển nhân sự hỗ trợ gửi Manager phê duyệt; không sửa trực tiếp lịch chính thức                                                    | Must      |

## 2.3. Yêu cầu chức năng hỗ trợ (Supporting Functional Requirements)

| ID   | Tên chức năng                                  | Tác nhân                         | Đặc tả chi tiết                                                                                                                                                                                        | Ưu tiên     |
| ---- | ------------------------------------------------- | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| FR13 | Xác thực và quản lý phiên đăng nhập      | Tất cả                           | Đăng nhập, đăng xuất, kiểm tra phiên hợp lệ, tự động hết hạn phiên không hoạt động                                                                                                     | Must          |
| FR14 | Quản lý tài khoản và phân quyền            | `ADMIN`                          | Tạo/sửa tài khoản, gán đúng 1 vai trò/tài khoản, khóa/mở khóa tài khoản, đặt lại mật khẩu                                                                                              | Must          |
| FR15 | Dashboard tổng quan theo vai trò                | Tất cả                           | Hiển thị lịch hiện hành, cảnh báo thiếu người, danh sách đơn nghỉ/OT/đề xuất chờ xử lý đúng phạm vi quyền                                                                          | Must          |
| FR16 | Nhật ký kiểm toán (Audit Log)                 | `ADMIN`, `MANAGER`, `HR`     | Ghi nhận bất biến mọi hành động công bố, duyệt nghỉ, phản hồi OT, đổi quyền, đổi cấu hình quy tắc (kèm dữ liệu trước/sau)                                                        | Must          |
| FR17 | Tìm kiếm và lọc đa tiêu chí                | `MANAGER`, `HR`, `TEAM_LEAD` | Lọc nhân viên theo tổ, kỹ năng, chứng nhận còn hạn; lọc lịch và yêu cầu theo trạng thái/tuần                                                                                             | Should        |
| FR18 | Thông báo trong ứng dụng (In-app)             | Tất cả                           | Phát sinh thông báo khi có lịch công bố mới, lịch cá nhân thay đổi, nhận đề nghị OT hoặc đơn nghỉ được duyệt; hỗ trợ đánh dấu đã đọc                                     | Must          |
| FR19 | Xem trước chu kỳ 42 ngày & Lịch sử tối ưu | `MANAGER`, `HR`                | Hiển thị lịch chu kỳ gốc của 4 tổ để đối chiếu *work plan* và xem lại thông số các lần chạy solver                                                                                    | Could         |
| FR20 | Xuất dữ liệu & Báo cáo thực nghiệm         | `MANAGER`                        | Báo cáo so sánh thuật toán xuất từ kịch bản thực nghiệm trong MVP; tính năng xuất lịch Excel thuộc V1.1                                                                                    | Won't (Excel) |
| FR21 | Quản lý hồ sơ cá nhân                       | Tất cả                           | Xem thông tin tài khoản, đổi mật khẩu; nhân viên không được tự chỉnh sửa tổ, kỹ năng hoặc chứng nhận                                                                                 | Must          |
| FR22 | Quản lý phiên bản quy tắc nghiệp vụ        | `MANAGER`                        | Cấu hình tham số (giờ nghỉ tối thiểu, hạn mức giờ tuần/OT, thời hạn hết hạn OT); thay đổi chỉ áp dụng cho bản nháp mới và làm mất hiệu lực các bản nháp cũ chưa công bố | Must          |

## 2.4. Yêu cầu phi chức năng (Non-Functional Requirements)

| ID    | Nhóm                      | Chỉ tiêu định lượng & Cách kiểm chứng                                                                                                                                                                                           |
| ----- | -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| NFR01 | Hiệu năng                | Solver chạy tối đa $10.0\text{s}$ cho quy mô 30 nhân viên/7 ngày; API đọc $p95 \le 1.0\text{s}$, API ghi thường $p95 \le 2.0\text{s}$ với 10 người dùng đồng thời trên cấu hình demo chuẩn (4 vCPU, 8GB RAM) |
| NFR02 | Bảo mật                  | Mật khẩu băm bằng `Argon2id` (hoặc `bcrypt` cost $\ge 12$); xác thực bằng HttpOnly Secure Cookie / JWT ngắn hạn; kiểm tra quyền RBAC ở tầng API; tuyệt đối không ghi mật khẩu/token vào log                   |
| NFR03 | Riêng tư                 | Kiểm soát truy cập theo sở hữu dữ liệu (Row-level check); nhân viên không thể truy vấn lịch hoặc lý do nghỉ chi tiết của đồng nghiệp                                                                                |
| NFR04 | Toàn vẹn dữ liệu       | Kiểm tra độc lập 100% ràng buộc trước khi công bố; giao dịch ACID rollback toàn bộ nếu có bất kỳ lỗi nào; sử dụng Optimistic Locking (`revision`) chống ghi đè                                                 |
| NFR05 | Khả dụng & An toàn lỗi | Lỗi timeout hoặc lỗi bất thường của worker solver không làm hỏng lịch `PUBLISHED` hoặc bản `DRAFT` trước đó; trả thông báo rõ ràng để chạy lại                                                             |
| NFR06 | Trải nghiệm sử dụng    | Giao diện tiếng Việt thống nhất; ca đêm hiển thị rõ nhãn `Ca đêm` và mốc ngày `T -> T+1`; thông báo lỗi chỉ rõ nguyên nhân và cách khắc phục                                                              |
| NFR07 | Tương thích             | Hoạt động ổn định trên Chrome, Edge, Firefox phiên bản mới nhất; bố cục desktop cho Manager/HR/Admin và responsive trên màn hình mobile ($\ge 360\text{px}$) cho Employee/Team Lead                                   |
| NFR08 | Khả năng bảo trì       | Phân tách rõ kiến trúc 4 lớp (API Router $\rightarrow$ Service/ViewModel $\rightarrow$ Domain Rules & Solver $\rightarrow$ Repository); migration database có phiên bản (Alembic); tài liệu OpenAPI đầy đủ          |
| NFR09 | Sao lưu & Khôi phục     | Cung cấp script `pg_dump` / `pg_restore` và tài liệu quy trình phục hồi dữ liệu demo thành công trong $< 5$ phút                                                                                                       |
| NFR10 | Khả năng truy vết       | Mọi lần chạy tối ưu lưu lại `snapshot` dữ liệu đầu vào, cấu hình quy tắc, `seed`, trạng thái solver và `run_id` để tái lập chính xác kết quả                                                             |
| NFR11 | Khả năng mở rộng       | Thực hiện benchmark đo thời gian và chất lượng nghiệm ở 3 mức tải giả lập: **30, 60 và 100 nhân viên**                                                                                                            |
| NFR12 | Kiểm soát đồng thời   | Hai yêu cầu cùng chỉnh sửa hoặc công bố cùng một `revision` lịch chỉ có 1 yêu cầu thành công (`200 OK`), yêu cầu đến sau nhận mã lỗi `409 Conflict`                                                        |
| NFR13 | Tính giải thích         | Bản nháp hiển thị chi tiết thiếu hụt theo từng `[Ca - Vị trí - Đoạn ca]`; lỗi chỉnh sửa tay trả về mã lỗi quy tắc (`BRxx`) cụ thể                                                                              |
| NFR14 | Khả năng truy cập       | Không chỉ dùng màu sắc để phân biệt trạng thái (luôn kèm nhãn chữ/biểu tượng); hỗ trợ điều hướng form và luồng chính bằng bàn phím                                                                         |

---

## 2.5. Hệ thống quy tắc nghiệp vụ chuẩn hóa (Business Rules)

Toàn bộ các quy tắc dưới đây đã được chuẩn hóa toán học để loại bỏ mọi xung đột khi lập trình:

* **BR01 — Quy ước thời gian, tuần và phân đoạn ca:**
  * Múi giờ chuẩn của toàn hệ thống là `Asia/Ho_Chi_Minh` (UTC+7). Mọi khoảng thời gian biểu diễn theo nửa khoảng `[start_at, end_at)`.
  * Tuần làm việc bắt đầu từ **00:00 Thứ Hai** đến **00:00 Thứ Hai tuần kế tiếp**. Một ca thuộc về tuần chứa thời điểm `start_at` của ca đó (ví dụ: ca đêm bắt đầu `19:00 Chủ Nhật` và kết thúc `07:00 Thứ Hai` thuộc về tuần của ngày Chủ Nhật).
  * Mỗi ca chuẩn 12 giờ được chia thành 2 đoạn bằng nhau (mỗi đoạn 6 giờ):
    * **Ca ngày (`DAY`):** Đoạn 1 `[07:00, 13:00)`, Đoạn 2 `[13:00, 19:00)`.
    * **Ca đêm (`NIGHT`):** Đoạn 1 `[19:00, 01:00+1)`, Đoạn 2 `[01:00+1, 07:00+1)`.
* **BR02 — Điều kiện năng lực và tính khả dụng:**
  * Nhân viên chỉ được phân công vào một đoạn ca `[p_start, p_end)` nếu có kỹ năng phù hợp với vị trí và **toàn bộ chứng nhận yêu cầu của vị trí đó còn hiệu lực trong suốt khoảng `[p_start, p_end)`** (`valid_from <= p_start` và `valid_to >= p_end`).
  * Nhân viên không được có hai phân công giao nhau về thời gian và không được trùng với bất kỳ đơn nghỉ phép nào đã ở trạng thái `APPROVED`.
* **BR03 — Thời gian nghỉ tối thiểu giữa hai lượt làm việc:**
  * Giữa hai lượt làm việc độc lập của cùng một nhân viên (bao gồm cả ranh giới nối tiếp từ tuần trước sang tuần hiện tại và tuần kế tiếp), khoảng cách thời gian nghỉ bắt buộc tối thiểu là **12 giờ** ($\text{next\_start} - \text{prev\_end} \ge 12\text{h}$).
  * *Ngoại lệ liên tục:* Hai đoạn liên tiếp của cùng một ca đầy đủ (ví dụ Đoạn 1 `[07:00, 13:00)` và Đoạn 2 `[13:00, 19:00)`) được gộp thành **một lượt làm việc liên tục**, không áp dụng quy tắc nghỉ 12 giờ ở điểm nối giữa ca.
* **BR04 — Giới hạn số ca, tổng giờ tuần và hạn mức OT mô phỏng:**
  * **Số ca tối đa/tuần:** Một nhân viên được phân công tối đa **4 ca khác nhau** có thời điểm bắt đầu nằm trong tuần đó (dù nhận cả ca 12h hay chỉ nhận một đoạn 6h thì đều tính là 1 ca; nếu nhận cả 2 đoạn của cùng một ca thì tính là 1 ca).
  * **Tổng thời lượng tối đa/tuần:** Tổng số giờ làm việc thực tế của một nhân viên phát sinh trong khung `[00:00 Thứ Hai, 00:00 Thứ Hai kế tiếp)` không vượt quá **48 giờ** ($2.880$ phút, tính chính xác theo số phút giao cắt với khung tuần địa phương, bao gồm cả phần `00:00–07:00` sáng Thứ Hai của ca đêm Chủ Nhật tuần trước).
  * **Hạn mức OT mô phỏng:** Tối đa **6 giờ/ngày** ($360$ phút), **24 giờ/tháng** ($1.440$ phút) và **120 giờ/năm** ($7.200$ phút). Hạn mức ngày/tháng/năm được tính chính xác theo **số phút OT thực tế nằm trong từng ngày/tháng/năm dương lịch địa phương** (ví dụ: một ca OT đêm `19:00–07:00` sẽ phân bổ $300$ phút vào ngày $T$ và $420$ phút vào ngày $T+1$ — nếu toàn bộ ca là OT thì vượt mức $360$ phút/ngày ở ngày $T+1$, qua đó kiểm soát chặt việc không xếp OT trọn ca đêm nếu đã chạm trần ngày).
  * **Phân biệt chính sách dự án với giới hạn pháp luật:** Mức **24 giờ/tháng và 120 giờ/năm** trên là trần nội bộ của bộ dữ liệu mô phỏng, chặt hơn giới hạn thông thường theo Điều 107 Bộ luật Lao động 2019 (**40 giờ/tháng, 200 giờ/năm**). Mức đến **300 giờ/năm** chỉ dành cho trường hợp đủ điều kiện và thủ tục pháp luật tương ứng; MVP không tự bật ngoại lệ này. Kiểm tra ngưỡng hiệu lực chặt hơn giữa chính sách nội bộ và pháp luật; không gọi 24/120 là mức tối đa do luật quy định.
* **BR05 — Ưu tiên tổ/chu kỳ và bảo vệ ca nguồn:**
  * Hệ thống ưu tiên phân công nhân viên thuộc đúng tổ đang trực theo chu kỳ 42 ngày (`work_plan`).
  * Khi điều chuyển hỗ trợ chéo tổ/chéo ca, không làm thay đổi tổ gốc của nhân viên và **tuyệt đối không được rút người từ một ca đã có phân công hợp lệ nếu việc rút người đó làm ca nguồn bị thiếu định biên**.
* **BR06 — Quy tắc tái lập lịch và chia ca (Split-shift):**
  * Khi tái lập lịch, bước 1 giải mô hình ở chế độ **nguyên ca** (mỗi người nhận trọn cả 2 đoạn của ca).
  * Chỉ khi kết thúc bước 1 vẫn còn thiếu định biên và ngân sách thời gian solver còn tối thiểu $3$ giây, hệ thống mới mở khóa **chia ca** tại điểm giữa (6h) cho các ca còn thiếu.
  * Một phương án chia ca chỉ hợp lệ khi: (1) cả hai đoạn của ca đều được phủ đủ định biên (hoặc giảm tổng phút thiếu so với không chia), và (2) **hai người nhận hai đoạn của cùng một suất định biên phải là hai nhân viên khác nhau**.
* **BR07 — Định nghĩa OT và điều kiện xác nhận tự nguyện:**
  * Số phút OT của một phân công bằng tổng thời lượng của phân công đó **nằm ngoài phần hợp (union) các khoảng thời gian trong `work_plan` có hiệu lực** của nhân viên. Không lấy giờ nghỉ ở ngày khác để bù trừ cho giờ OT.
  * Mọi phân công phát sinh `overtime_minutes > 0` đều tự động tạo bản ghi `overtime_requests` ở trạng thái `PENDING` với thời hạn phản hồi mặc định là **24 giờ** (hoặc tối thiểu 2 giờ trước giờ bắt đầu ca, tùy mốc nào đến trước).
  * Chấp thuận OT gắn chặt với `(assignment_id, shift_id, start_at, end_at, position_id)`. Nếu bất kỳ thông tin nào trong bộ này thay đổi sau khi tái lập/chỉnh tay, bản ghi OT cũ tự động chuyển thành `CANCELLED` và hệ thống phát hành yêu cầu xác nhận OT mới.
* **BR08 — Điều kiện tiên quyết để công bố lịch (`PUBLISHED`):**
  * Bản nháp (`DRAFT`) có thể lưu khi còn thiếu người hoặc chưa duyệt OT.
  * Hệ thống **chặn tuyệt đối** thao tác chuyển trạng thái sang `PUBLISHED` nếu vi phạm bất kỳ điều kiện nào sau đây: (1) còn bất kỳ đoạn ca nào thiếu định biên (`shortage > 0`); (2) vi phạm bất kỳ quy tắc cứng `BR01–BR07`; (3) còn bất kỳ đề nghị OT nào thuộc bản nháp ở trạng thái khác `ACCEPTED`; hoặc (4) `source_revision` của bản nháp không còn khớp với dữ liệu hiện tại. Quản lý không có quyền bỏ qua (override) các ràng buộc cứng này.
* **BR09 — Khóa ca đã bắt đầu và xử lý sự cố trong ca:**
  * Tại thời điểm tái lập $T_{\text{replan}}$, mọi ca (hoặc đoạn ca) có `start_at <= T_replan` bị **khóa cứng (Immutable)**, không được xóa hoặc thay đổi phân công lịch sử.
  * Nếu nhân viên xin nghỉ giữa ca hoặc mất khả dụng khi ca đã bắt đầu, Manager ghi nhận vào bảng sự cố (`incidents`, trạng thái `OPEN`). Dashboard hiển thị cảnh báo thiếu hụt vận hành thực tế để Manager điều phối ngoại tuyến và cập nhật kết quả xử lý vào sự cố (`RESOLVED`), không sửa hồi tố lịch đã chạy.
* **BR10 — Xử lý đơn nghỉ theo kế hoạch và nghỉ khẩn cấp:**
  * **Nghỉ theo kế hoạch:** Nếu đơn nghỉ nằm trên nhiều tuần, hệ thống gom các tuần bị ảnh hưởng vào một phiên xử lý chung. Nếu đơn nghỉ trùng với lịch `PUBLISHED`, Manager bắt buộc phải chạy tái lập và có bản nháp thay thế đạt 100% định biên (và đã xác nhận OT nếu có) thì hệ thống mới cho phép bấm duyệt đơn nghỉ và công bố lịch mới trong cùng một giao dịch nguyên tử.
  * **Nghỉ khẩn cấp:** Khi nhân viên báo nghỉ khẩn cấp, hệ thống ghi nhận trạng thái mất khả dụng ngay lập tức mà không chờ tìm người thay thế. Các ca đã bắt đầu chuyển sang `incidents`; các ca chưa bắt đầu tự động tạo bản nháp tái lập và gắn cờ cảnh báo trên Dashboard.
* **BR11 — Tính mất hiệu lực của bản nháp (`STALE`):**
  * Mọi thay đổi đối với hồ sơ năng lực/chứng nhận, định biên, *work plan*, đơn nghỉ đã duyệt hoặc phiên bản quy tắc (`rule_versions`) đều tự động đánh dấu các bản `DRAFT` liên quan sang trạng thái `STALE`. Bản nháp `STALE` không thể công bố trực tiếp mà phải chạy kiểm tra lại (`validate`) hoặc chạy lại tối ưu.
* **BR12 — Nguyện vọng cá nhân & Lịch chốt tuần thống nhất (Múi giờ `Asia/Ho_Chi_Minh`):**
  * Nguyện vọng ca (`PREFER` / `AVOID`) là ràng buộc mềm (soft constraint), được tối ưu hóa ở tầng ưu tiên cuối cùng và không bảo đảm cam kết tuyệt đối.
  * **Mốc chốt tuần thống nhất cho tuần `W` (bắt đầu 00:00 Thứ Hai của tuần `W`):**
    1. **Hạn chót nhân viên gửi yêu cầu (Nguyện vọng ca, Đăng ký OT, Đơn nghỉ kế hoạch cho tuần `W`):** hết ngày **Thứ Năm (`23:59 Thứ Năm` tuần `W-1`, tức mốc cắt độc quyền `00:00 Thứ Sáu` giờ Việt Nam)**. Sau mốc này, hệ thống khóa cập nhật nguyện vọng ca; đăng ký OT nộp muộn tự động gắn trạng thái `EXCEPTION` (luồng ngoại lệ cần `MANAGER`/`SHIFT_LEAD` xét duyệt riêng); đơn nghỉ kế hoạch nộp muộn được đánh dấu `is_late_exception = TRUE`.
    2. **Khung xử lý của Trưởng ca / Tổ trưởng (`SHIFT_LEAD` / `TEAM_LEAD`):** `00:00 – 12:00 Thứ Sáu` tuần `W-1` (duyệt đăng ký OT, sinh ca tuần từ kế hoạch tháng, chạy tối ưu, tinh chỉnh nháp và gửi duyệt `DRAFT -> REVIEW`).
    3. **Khung kiểm tra của Quản lý (`MANAGER`):** `12:00 – 16:00 Thứ Sáu` tuần `W-1` (rà soát diff, kết quả `RuleValidator` và xác nhận OT từ nhân viên).
    4. **Mốc công bố lịch tuần (`PUBLISHED`):** `17:00 Thứ Sáu` tuần `W-1`.
  * Thay đổi nguyện vọng trước hạn làm bộ dữ liệu tối ưu của tuần mất hiệu lực (`STALE`).
* **BR13 — Đổi ca ngang hàng (Shift Swap) & Gợi ý ứng viên giải thích được (Candidate Recommender):**
  * Hỗ trợ hai chế độ đổi/nhượng ca trên lịch `PUBLISHED`: **Đổi trực tiếp 1-1 (`DIRECT`)** và **Đăng nhượng ca mở (`OPEN`)**.
  * **Cắt giờ an toàn (`BR09`):** Chỉ cho phép tạo, nhận và duyệt yêu cầu đổi ca khi thời điểm bắt đầu ca còn tối thiểu **2 giờ** (`shift.start_at - now() >= 2h`).
  * **OT tự nguyện (`BR07` & `BR04`):** Cho phép đồng nghiệp nhận ca phát sinh OT trong trần `BR04`; hệ thống tính và hiển thị rõ `+X giờ OT` trước khi đồng nghiệp xác nhận nhận ca (xem như đồng ý OT tự nguyện).
  * **Phê duyệt nguyên tử (`BR08` & `NFR04`):** Sau khi đồng nghiệp xác nhận (`PENDING_APPROVAL`), `MANAGER` (hoặc `SHIFT_LEAD` trong phạm vi module) duyệt sẽ thực thi trong **1 giao dịch ACID**: khóa tuần (`lock_week`), chạy lại `RuleValidator` 100%, sinh phiên bản `PUBLISHED` mới (`version_no + 1`, đánh dấu bản cũ `SUPERSEDED`), cập nhật `overtime_ledger`, ghi `audit_logs` và gửi thông báo.
  * **Bảo mật riêng tư (`NFR03`) cho Candidate Recommender:** Dùng chung 1 engine thuần miền (`app/scheduling/recommender.py`) chấm điểm (`0..100`) và giải thích mã quy tắc (`BR02`/`BR03`/`BR04`). Ở màn hình `MANAGER`/`SHIFT_LEAD` (`/manager/drafts/[id]`) hiển thị cả 2 tab **Hợp lệ** và **Bị loại (kèm mã BRxx)**; ở cổng `EMPLOYEE` (`/employee/swaps`) chỉ hiển thị danh sách đồng nghiệp **Hợp lệ** (ẩn danh sách bị loại và lý do nghỉ của đồng nghiệp).
  * **Bảo vệ dữ liệu:** Bảng `slotsync.shift_swap_requests` bật `FORCE ROW LEVEL SECURITY` với chính sách phân tách theo 6 vai trò và ràng buộc unique partial index chống tạo trùng yêu cầu đang mở trên cùng phân công.
* **Thứ tự ưu tiên nguồn dữ liệu khi hợp nhất mô hình (Precedence Rules):**
  * Luồng chính duy nhất của SlotSync là **Lịch vận hành Năm theo Module (`annual_operating_plans`) $\rightarrow$ Kế hoạch Tháng theo Module (`monthly_workforce_plans`) $\rightarrow$ Lịch phân công Tuần có tên nhân viên (`schedule_versions`)**.
  * **Chu kỳ 42 ngày (`rotation_configs`)** chỉ đóng vai trò **quy tắc hỗ trợ** để sinh *work plan* gốc (`work_plans`, làm căn cứ tính phút OT ngoài kế hoạch ở `BR07`) và xác định tổ trực ưu tiên (`expected_team_id` ở `BR05`). Khi có xung đột giữa chu kỳ 42 ngày với Kế hoạch Năm/Tháng hoặc chỉnh sửa thủ công (`is_manual = TRUE`), **Kế hoạch Tháng đã công bố (`ACTIVE`) luôn là nguồn ưu tiên cao nhất** cho ngày làm việc và định biên ca; lịch tuần `PUBLISHED` là nguồn bất biến cho phân công nhân viên; và bảng công `LOCKED` là nguồn duy nhất cho bảng lương.

## 2.6. Ma trận phân quyền đề xuất (RBAC 6 vai trò)

Mỗi tài khoản chỉ sở hữu **01 vai trò duy nhất**. Mọi endpoint API đều kiểm tra đồng thời **Vai trò (Role)** và **Phạm vi dữ liệu (Data Scope)** (kết hợp chính sách PostgreSQL RLS theo session context `app.current_user_id` / `app.current_role`).
Ma trận quyền của hệ thống là chính sách cố định tại Backend; Admin có thể xem ma trận và gán vai trò cho tài khoản, không chỉnh sửa từng quyền hoặc tạo cơ chế override động.

| Nhóm chức năng                                         | `ADMIN`                  | `MANAGER`           | `SHIFT_LEAD` (Module)    | `TEAM_LEAD` (Tổ)        | `HR`                | `EMPLOYEE`    |
| --------------------------------------------------------- | -------------------------- | --------------------- | ------------------------ | ------------------------ | --------------------- | --------------- |
| Quản lý tài khoản & gán vai trò                     | Toàn quyền               | —                    | —                       | —                       | —                    | —              |
| Quản lý hồ sơ, kỹ năng, chứng nhận, *work plan* | —                         | Xem toàn bộ phận   | Xem module quản lý     | Xem tổ mình            | Toàn quyền          | Xem của mình  |
| Quản lý Module & Lịch Năm (`DRAFT/REVIEW/ACTIVE`)  | —                         | Toàn quyền & Công bố | Xem & Đề xuất sửa      | Xem                      | Xem                   | —              |
| Kế hoạch Tháng (`DRAFT/REVIEW/ACTIVE`)             | —                         | Toàn quyền & Công bố | Lập, sửa & Gửi duyệt (module mình) | Xem tổ mình | Xem             | —              |
| Sinh lịch tuần, chạy tối ưu, sửa nháp & gửi duyệt | —                         | Toàn quyền          | Trong phạm vi module (`DRAFT -> REVIEW`) | Tạo đề xuất hỗ trợ | —            | —              |
| Công bố lịch tuần (`PUBLISHED`)                     | —                         | Toàn quyền          | —                       | —                       | —                    | —              |
| Đăng ký nguyện vọng ca, đăng ký OT & đơn nghỉ      | —                         | —                    | —                       | —                       | —                    | Của mình      |
| Xét duyệt đăng ký OT tuần sau                       | —                         | Toàn quyền          | Trong phạm vi module    | —                       | Xem                   | —              |
| Phê duyệt đơn nghỉ phép                             | —                         | Toàn quyền          | Xem module mình        | Xem tổ mình            | Xem                   | —              |
| Phản hồi đề nghị OT (`ACCEPTED`/`REJECTED`)      | —                         | —                    | —                       | —                       | —                    | Của mình      |
| Ghi nhận & xử lý sự cố (`incidents`)                | —                         | Toàn quyền          | Ghi nhận & Xử lý (module mình) | Đề xuất hỗ trợ | —               | —              |
| Chấm công & Đối soát bảng công (`OPEN/REVIEW/LOCKED`) | —                       | Xác nhận công/OT    | Xác nhận công module   | Xác nhận hiện diện tổ | Toàn quyền & Khóa kỳ | Xem công & Gửi giải trình |
| Điều khoản lương, Chính sách & Bảng lương (`PAYROLL`) | — (Cấm đọc lương)   | — (Cấm đọc lương)  | — (Cấm đọc lương)       | — (Cấm đọc lương)       | Toàn quyền & Chốt lương | Xem phiếu lương của mình |
| Cấu hình phiên bản quy tắc (`rule_versions`)       | —                         | Toàn quyền          | Xem                      | Xem                      | Xem                   | —              |
| Xem nhật ký kiểm toán (`audit_logs`)                | Log kỹ thuật/tài khoản | Log nghiệp vụ lịch | —                       | —                       | Log nhân sự/công/lương | —            |

### 2.6.1. Quyền và phạm vi đã bổ sung ngày 06/12/2026

Ma trận sáu vai trò tại §2.6 tiếp tục là chính sách chuẩn; các quy định dưới đây làm rõ quyền đọc, quyền ghi và giới hạn của phiên bản lịch tuần hiện tại. Frontend nhận capability từ `/me`; capability chỉ điều khiển giao diện, FastAPI vẫn kiểm tra role và phạm vi cho từng tài nguyên.

| Chức năng | ADMIN | MANAGER | SHIFT_LEAD | TEAM_LEAD | HR | EMPLOYEE |
| --- | --- | --- | --- | --- | --- | --- |
| Đọc kế hoạch năm/tháng và định biên | Cấm | Toàn bộ | Module được giao | Module có nhân viên tổ mình trong năm hiệu lực | Toàn bộ | Cấm |
| Tạo/sửa kế hoạch tháng, sinh ca tuần | Cấm | Toàn bộ | Module được giao | Cấm | Cấm | Cấm |
| Công bố năm/tháng/tuần | Cấm | Toàn bộ | Cấm | Cấm | Cấm | Cấm |
| Đọc sự kiện công, công theo ngày và giải trình | Cấm | Toàn bộ | Nhân viên thuộc module vào ngày công; dòng có ca phải thuộc module quản lý | Nhân viên tổ mình | Toàn bộ | Của mình |
| Đọc tổng hợp công tháng (`/attendance/periods/{id}/lines`) | Cấm | Toàn bộ | Cấm | Cấm | Toàn bộ | Của mình |
| Xác nhận dòng công (`/attendance/entries/{id}/confirm`) | Cấm | Xác nhận quản lý và xử lý ngoại lệ | Xác nhận trưởng ca trong module | Xác nhận hiện diện tổ mình | Cấm | Cấm |
| Tạo giải trình công | Cấm | Cấm | Cấm | Cấm | Cho nhân viên được chỉ định | Của mình |
| Duyệt/từ chối giải trình | Cấm | Có, không tự duyệt | Cấm | Cấm | Có, không tự duyệt | Cấm |
| Mở kỳ, đối soát, chuyển REVIEW, khóa công | Cấm | Cấm | Cấm | Cấm | Toàn quyền | Cấm |
| Điều khoản lương/chính sách/bảng lương | Cấm | Cấm | Cấm | Cấm | Toàn quyền | Chỉ phiếu lương đã chốt/đã trả và ước tính cơ bản của mình |

* **Tách quyền đọc và ghi kế hoạch:** `planning.annual.read` và `planning.monthly.read` dành cho Manager, Shift Lead, Team Lead và HR theo phạm vi trên. `planning.annual` vẫn là quyền quản lý năm của Manager; `planning.monthly` dành cho Manager/Shift Lead; `planning.publish` chỉ dành cho Manager. Quyền đọc không cho phép tạo, sửa hoặc công bố.
* **Công theo ngày và tổng hợp tháng:** kiểm tra cùng một phạm vi trên danh sách sự kiện, dòng công và giải trình; không dùng ID tùy ý để xác nhận người ngoài tổ/module. Hiệu lực `employee_modules.valid_from/to` được so với ngày công, không so riêng ngày hiện tại. Tổng hợp tháng bao gồm dữ liệu cả kỳ nên không cấp cho Shift Lead/Team Lead; hai vai trò xem dòng theo ngày trong phạm vi. Danh sách hồ sơ nhân sự của Shift Lead chỉ gồm nhân viên có liên kết module còn hiệu lực tại ngày truy cập.
* **Tuần liên module:** phiên bản lịch và job tối ưu hiện là đơn vị nguyên tử theo tuần. Shift Lead chỉ được chạy tối ưu, sửa/xóa nháp, kiểm tra, gửi REVIEW, xem job/snapshot và gửi đề nghị OT khi **mọi ca của tuần có module và tất cả module đó thuộc quyền quản lý của mình**. Tuần có ca chưa gắn module hoặc có module của trưởng ca khác phải do Manager xử lý; không cho thao tác toàn tuần rồi lọc kết quả sau. Danh sách/chi tiết lịch và chênh lệch của Shift Lead được lọc theo module; Team Lead được lọc theo phân công tổ mình. Đây là giới hạn triển khai của phân quyền ghi lịch tuần, không cấp quyền công bố cho Shift Lead.
* **Nguồn sinh tuần:** kế hoạch năm và mọi kế hoạch tháng chạm tuần phải `ACTIVE`, đúng revision nguồn; kiểm tra module trước khi ghi ca/định biên. Không được ghi đè tuần đã công bố.
* **Bất biến sau khóa:** API khóa bản ghi kỳ công trước khi xác nhận hoặc duyệt giải trình; từ chối sửa dòng, duyệt giải trình vào kỳ `LOCKED`, nhập công trực tiếp vào kỳ đã khóa hoặc tham chiếu dòng công của người/ngày khác. Migration `0008_attendance_scope_and_lock` bổ sung trigger chặn INSERT/UPDATE/DELETE dòng công/tổng hợp của kỳ khóa và chặn sửa/xóa chính kỳ khóa, kể cả tài khoản DB có quyền bỏ qua RLS. Thay đổi sau khóa phải qua quy trình điều chỉnh riêng tại §3.7.1; endpoint hiện tại không sửa lại kỳ gốc.
* **RLS và kết nối thực tế (07/12/2026):** migration 0009–0010 hoàn thiện policy cho API, xác thực và worker. Backend hiện dùng `slotsync_api`, worker dùng `slotsync_worker`; cả hai là `NOBYPASSRLS`, không sở hữu schema/bảng, không có quyền superuser/tạo role/tạo database hoặc membership kế thừa. Owner chỉ dùng cho migration/seed/backup. Startup và `/ready` từ chối runtime có đặc quyền hoặc bảng thiếu RLS. FastAPI vẫn kiểm tra cả quyền và phạm vi dữ liệu.

### 2.6.2. Role PostgreSQL và ngữ cảnh RLS — 07/12/2026

Sáu vai trò nghiệp vụ giữ nguyên. Role PostgreSQL là tài khoản kỹ thuật, không bổ sung vai trò nghiệp vụ thứ bảy.

| Role/kết nối | Phạm vi |
| --- | --- |
| `slotsync_api` / `DATABASE_URL` | Policy theo người dùng đã xác thực và sáu vai trò nghiệp vụ. Chưa có ngữ cảnh thì không đọc được nhân viên. Người dùng thường chỉ đọc tài khoản mình; Manager kiểm tra người phụ trách module qua hàm hẹp, không đọc hash mật khẩu người khác. |
| `slotsync_worker` / `WORKER_DATABASE_URL` | Đọc dữ liệu vận hành cần cho solver; ghi job và kết quả lịch nháp. Không đọc hợp đồng, lương, công, phiên đăng nhập hoặc hộp thông báo; thông báo chỉ được INSERT. Không ghi lịch đã công bố. Audit chỉ thuộc scheduling/system. |
| Owner / `DATABASE_ADMIN_URL` | Chỉ migration, cấp quyền runtime, seed chính thức, backup/restore và thiết lập fixture kiểm thử có rollback; không dùng phục vụ request hoặc worker. |

Ngữ cảnh `user_id`, `employee_id`, `token_version` dùng biến giao dịch cục bộ và được gắn lại khi Session mở giao dịch mới sau commit. Quyền được đối chiếu với tài khoản hoạt động và phiên bản token trong DB, không tin nhãn role do client tự gửi. Kiểm thử xác nhận không rò ngữ cảnh qua pool và không nâng quyền bằng nhãn GUC. Thay đổi nguyện vọng/nghỉ/OT vô hiệu hóa độ sẵn sàng bản nháp qua trigger phạm vi hẹp, không cấp quyền nhân viên sửa toàn bộ lịch nháp. Manager giữ quyền công bố. Fingerprint chuẩn hóa thứ tự module đa kỹ năng để API và worker không báo `STALE` chỉ vì thứ tự truy vấn khác nhau.

## 2.7. Use Case và User Story trọng tâm

| Mã UC | Tên Use Case                        | Tác nhân                  | Luồng chính                                                                                                                                                         | Ngoại lệ & Hậu điều kiện                                                                                          |
| ------ | ------------------------------------ | --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| UC01   | Lập lịch tuần tự động          | `MANAGER`                 | Chọn tuần $\rightarrow$ hệ thống chụp snapshot $\rightarrow$ chạy solver (CP-SAT/Greedy) $\rightarrow$ hiển thị nháp & báo cáo độ phủ             | Thiếu nhân sự: lưu nháp kèm danh sách đoạn thiếu; lỗi/timeout solver: giữ nguyên trạng thái cũ          |
| UC02   | Tái lập lịch khi biến động     | `MANAGER`                 | Chọn sự kiện biến động $\rightarrow$ khóa ca đã bắt đầu $\rightarrow$ chạy tái lập (mở chia ca nếu cần) $\rightarrow$ xem bảng so sánh diff | Không tìm đủ người: lưu nháp cảnh báo, không ghi đè lịch đang công bố                                  |
| UC03   | Xin nghỉ phép                      | `EMPLOYEE`, `MANAGER`   | Nhân viên gửi khoảng thời gian nghỉ $\rightarrow$ Manager kiểm tra ảnh hưởng $\rightarrow$ duyệt (hoặc tái lập trước khi duyệt)                  | Nghỉ khẩn cấp: ghi nhận mất khả dụng ngay, tách ca đã chạy sang `incidents`                                |
| UC04   | Đề nghị & Xác nhận OT           | `MANAGER`, `EMPLOYEE`   | Hệ thống phát hiện phân công ngoài *work plan* $\rightarrow$ gửi thông báo OT $\rightarrow$ nhân viên xác nhận hoặc từ chối                    | Từ chối hoặc hết hạn: nháp chuyển trạng thái `WAITING_OT`/`INVALID`, Manager chạy lại phương án khác |
| UC05   | Kiểm tra & Công bố lịch          | `MANAGER`                 | Bấm công bố $\rightarrow$ kiểm tra `revision`, chạy `RuleValidator` độc lập, xác nhận 100% OT `ACCEPTED` $\rightarrow$ commit `PUBLISHED`       | Xung đột `revision` (`409`) hoặc vi phạm quy tắc (`422`): rollback toàn bộ, lịch cũ giữ nguyên         |
| UC06   | Tra cứu lịch & Đề xuất hỗ trợ | `EMPLOYEE`, `TEAM_LEAD` | Employee xem lịch cá nhân tuần; Team Lead xem lịch tổ và gửi đề xuất điều chuyển người hỗ trợ                                                       | Chưa có lịch công bố: hiển thị trạng thái trống rõ ràng                                                     |

---

# Giai đoạn 3 — Thiết kế phần mềm

## 3.1. Kiến trúc hệ thống và công nghệ

* **Frontend:** Next.js (App Router) + TypeScript + Tailwind CSS. Tổ chức theo mô hình MVVM: `View` (Components/Pages) $\leftrightarrow$ `ViewModel` (Custom Hooks quản lý state, gọi API, ánh xạ DTO) $\leftrightarrow$ `Model` (TypeScript Interfaces).
* **Backend:** Python 3.11+ + FastAPI + SQLAlchemy 2.0 + Alembic. Phân tách 4 lớp nghiêm ngặt:
  1. `api/` (REST Routers, xác thực JWT/Session, kiểm tra RBAC).
  2. `viewmodels/` (Orchestration Service điều phối giao dịch, quản lý `revision`).
  3. `scheduling/` (Core Domain Rules, `RuleValidator` độc lập, `CPSATSolver`, `GreedySolver`).
  4. `repositories/` & `models/` (Truy xuất PostgreSQL).
* **Cơ sở dữ liệu & Hạ tầng:** PostgreSQL 15+ (schema `slotsync`), hàng đợi tác vụ tối ưu sử dụng cơ chế `SELECT ... FOR UPDATE SKIP LOCKED` ngay trên bảng `optimization_runs` của PostgreSQL (loại bỏ phụ thuộc Redis trong MVP), đóng gói bằng Docker Compose.

```text
slotsync/
├── frontend/
│   └── src/{app, features, components, viewmodels, lib}
├── backend/
│   ├── app/{api, core, models, schemas, viewmodels, repositories, scheduling}
│   ├── migrations/
│   ├── seed/
│   └── tests/{unit, integration, benchmark}
└── docker-compose.yml
```

## 3.2. Mô hình hóa toán học và thuật toán tối ưu

### 3.2.1. Biến quyết định và tham số

* Tập nhân viên khả dụng $E$, tập ca trong tuần $S$, tập vị trí $R$ (`OPERATOR`, `MAINTENANCE`), tập phân đoạn $P = \{1, 2\}$ (mỗi đoạn dài $360$ phút).
* Biến nhị phân $x_{e,s,r,p} \in \{0, 1\}$: bằng $1$ nếu nhân viên $e$ đảm nhận vị trí $r$ tại đoạn $p$ của ca $s$.
* Biến thiếu hụt nguyên không âm $u_{s,r,p} \in \mathbb{Z}_{\ge 0}$: số suất thiếu tại đoạn $p$, vị trí $r$ của ca $s$.
* Ràng buộc phủ định biên từng đoạn:
  $$
  \sum_{e \in E} x_{e,s,r,p} + u_{s,r,p} = D_{s,r}, \quad \forall s \in S, r \in R, p \in P
  $$
* **Ràng buộc nguyên ca vs. Chia ca:**
  * Khi lập lịch tuần mới (hoặc Bước 1 của tái lập): $x_{e,s,r,1} = x_{e,s,r,2}, \forall e,s,r$.
  * Khi mở chia ca (Bước 2 của tái lập theo BR06): gỡ bỏ $x_{e,s,r,1} = x_{e,s,r,2}$ chỉ tại các ca còn thiếu, đồng thời bổ sung biến chỉ thị chia ca $y_{s,r} \in \{0,1\}$ sao cho nếu tổng số người làm đoạn 1 khác đoạn 2 thì hai người nhận hai đoạn không được trùng nhau (tức không có chuyện 1 người làm cả 2 đoạn dưới danh nghĩa "chia ca" mà đã được tính ở chế độ nguyên ca).

### 3.2.2. Hệ thống ràng buộc cứng (Hard Constraints)

1. **Năng lực & Nghỉ phép (`BR02`):** $x_{e,s,r,p} = 0$ nếu $e$ không đủ kỹ năng/chứng nhận hiệu lực trọn đoạn $p$, hoặc đoạn $p$ giao cắt với đơn nghỉ `APPROVED` của $e$.
2. **Đơn vị vị trí (`BR02`):** Mỗi nhân viên làm tối đa 1 vị trí trong cùng một đoạn ca: $\sum_{r \in R} x_{e,s,r,p} \le 1$.
3. **Nghỉ tối thiểu 12 giờ (`BR03`):** Nếu hai đoạn $(s_1, p_1)$ và $(s_2, p_2)$ không phải là hai đoạn nối tiếp của cùng một ca $s$ và khoảng cách thời gian giữa chúng nhỏ hơn $12$ giờ, thì:
   $$
   \sum_{r \in R} x_{e,s_1,r,p_1} + \sum_{r \in R} x_{e,s_2,r,p_2} \le 1
   $$
4. **Giới hạn 4 ca/tuần (`BR04`):** Đặt biến nhị phân $w_{e,s} = \max_{r,p} x_{e,s,r,p}$ cho các ca $s$ bắt đầu trong tuần. Ràng buộc: $\sum_{s \in S_{\text{week}}} w_{e,s} \le 4$.
5. **Trần 48 giờ/tuần (`BR04`):** Gọi $M^{\text{week}}_{s,p}$ là số phút của đoạn $(s,p)$ rơi vào khung tuần địa phương. Tổng thời lượng cộng với phút đã làm từ ca giao tuần trước không vượt quá $2.880$ phút ($48\text{h}$).
6. **Trần hạn mức OT (`BR04`, `BR07`):** Gọi $O_{e,s,p}$ là số phút của đoạn $(s,p)$ nằm ngoài hợp các khoảng `work_plan` của nhân viên $e$. Tổng phút OT tích lũy sau khi cộng thêm phân công mới phải thỏa mãn đồng thời:
   * $\text{OT}_{\text{ngày}}(e, d) \le 360$ phút với mọi ngày dương lịch $d$.
   * $\text{OT}_{\text{tháng}}(e, m) \le 1.440$ phút với mọi tháng dương lịch $m$.
   * $\text{OT}_{\text{năm}}(e, y) \le 7.200$ phút với mọi năm dương lịch $y$.
   * CP-SAT, Greedy và `RuleValidator` kiểm tra trần nội bộ và trần pháp luật theo ngày/tháng/năm, kể cả OT đã có từ lịch trước. Nguyện vọng đăng ký OT chưa phải sự đồng ý cho một ca cụ thể: phân công nháp có OT phải tạo yêu cầu xác nhận; `BR08` chỉ cho công bố khi yêu cầu tương ứng còn hiệu lực và đã `ACCEPTED`.
7. **Khóa ca đã bắt đầu & Bảo vệ ca nguồn (`BR05`, `BR09`):** Cố định $x_{e,s,r,p} = x^{\text{old}}_{e,s,r,p}$ với mọi ca có `start_at <= T_replan`; bảo toàn tổng số người được phủ tại các ca nguồn không thuộc phạm vi biến động.

### 3.2.3. Hàm mục tiêu phân tầng (Lexicographic Optimization)

Sử dụng phương pháp tối ưu tuần tự theo thứ tự ưu tiên trong tổng ngân sách **10 giây**. Mỗi tầng được cấp một phần ngân sách thời gian; nếu đạt `OPTIMAL`, khóa giá trị mục tiêu của tầng đó (cho phép sai số $0\%$) rồi giải tiếp tầng dưới; nếu chạm giới hạn thời gian (`FEASIBLE`), giữ nghiệm tốt nhất hiện có và trả kết quả.

* **Chế độ Lập lịch mới (7 tầng ưu tiên):**
  1. **Tối thiểu hóa tổng phút-người thiếu hụt:** $\min \sum_{s,r,p} 360 \cdot u_{s,r,p}$.
  2. **Tối thiểu hóa tổng số phút OT phát sinh:** $\min \sum_{e,s,r,p} O_{e,s,p} \cdot x_{e,s,r,p}$.
  3. **Ưu tiên nhân sự đã đăng ký OT tự nguyện** (tối thiểu hóa OT chưa đăng ký).
  4. **Tối thiểu hóa độ lệch tổ/chu kỳ:** $\min \sum_{e,s,r,p} \mathbb{I}(s \notin \text{TeamCycle}(e)) \cdot x_{e,s,r,p}$.
  5. **Cân bằng khối lượng giờ làm so với *work plan*:** $\min \sum_{e \in E} \left| \text{AssignedMinutes}(e) - \text{WorkPlanMinutes}(e) \right|$.
  6. **Tối đa hóa số nguyện vọng được đáp ứng:** $\max \sum_{e,s,r,p} \text{PrefScore}(e, s) \cdot x_{e,s,r,p}$.
  7. **Cân bằng công bằng tải (Workload Fairness):** $\min (\max_{e \in E_{\text{active}}} \text{AssignedMinutes}(e) - \min_{e \in E_{\text{active}}} \text{AssignedMinutes}(e))$.
* **Chế độ Tái lập lịch (9 tầng ưu tiên + Warm-start hints `AddHint` giữ phân công hợp lệ từ lịch gốc):**
  1. **Tối thiểu hóa tổng phút-người thiếu hụt:** $\min \sum_{s,r,p} 360 \cdot u_{s,r,p}$.
  2. **Tối thiểu hóa số phân công thay đổi so với lịch đang công bố:** $\min \sum_{e,s,r,p} |x_{e,s,r,p} - x^{\text{old}}_{e,s,r,p}|$.
  3. **Tối thiểu hóa tổng số phút OT phát sinh.**
  4. **Ưu tiên nhân sự đã đăng ký OT tự nguyện.**
  5. **Tối thiểu hóa số ca phải chia đôi (Split-shifts):** $\min \sum_{s,r} y_{s,r}$.
  6. **Tối thiểu hóa độ lệch tổ/chu kỳ.**
  7. **Cân bằng khối lượng giờ làm so với *work plan*.**
  8. **Tối đa hóa số nguyện vọng được đáp ứng.**
  9. **Cân bằng công bằng tải (Workload Fairness):** thu hẹp biên độ chênh lệch giờ làm giữa các nhân viên khả dụng.

### 3.2.4. Thuật toán đối chứng Greedy

* Duyệt tuần tự các đoạn ca theo thứ tự tăng dần của: `start_at` $\rightarrow$ `segment_index` $\rightarrow$ `position_code` (`MAINTENANCE` trước vì khan hiếm kỹ năng hơn, sau đó đến `OPERATOR`).
* Tại mỗi suất định biên cần lấp đầy, lọc danh sách nhân viên thỏa mãn 100% ràng buộc cứng hiện tại, sau đó sắp xếp ứng viên theo tiêu chí ưu tiên: (1) không phát sinh OT, (2) đúng tổ theo chu kỳ, (3) có nguyện vọng `PREFER`, (4) tổng số giờ đã xếp trong tuần thấp nhất, (5) `employee_code` tăng dần để bảo đảm tính tất định (deterministic). Không thực hiện quay lui (backtracking).

## 3.3. Thiết kế cơ sở dữ liệu (PostgreSQL 16+ — Schema `slotsync`, RBAC 6 vai trò)

> **Lưu ý chuẩn hóa v6.0:** Thiết kế CSDL hiện hành dùng RBAC 6 vai trò (`ADMIN`, `MANAGER`, `SHIFT_LEAD`, `TEAM_LEAD`, `HR`, `EMPLOYEE`) với 55 bảng trên schema `slotsync` (100% bật RLS), phủ đủ lập lịch, tái lập lịch, đổi ca (`shift_swap_requests`), chấm công/geofence chống gian lận GPS, bảng lương/phiếu lương và hàng đợi PostgreSQL (`SKIP LOCKED`). Toàn bộ 16 tệp DDL migration chuẩn nằm tại `backend/migrations/sql/`.

### 3.3.1. Nhóm định danh, RBAC 5 vai trò & Phiên đăng nhập

| Bảng | Các cột chính & Khóa | Ràng buộc & Ghi chú thiết kế |
| --- | --- | --- |
| `users` | `id (PK)`, `email (UQ lower)`, `username (UQ lower, NULL)`, `password_hash`, `role`, `is_active`, `locked_at`, `locked_by (FK -> users)`, `lock_reason`, `failed_attempts`, `locked_until`, `token_version`, `last_login_at`, `created_at`, `updated_at` | `role` thuộc enum `slotsync.user_role ('ADMIN','MANAGER','TEAM_LEAD','HR','EMPLOYEE')`; `CHECK` nhất quán `(locked_at IS NULL AND locked_by IS NULL) OR (locked_at IS NOT NULL AND locked_by IS NOT NULL)`; tăng `token_version` khi khóa/đổi role/reset mật khẩu để thu hồi phiên ngay lập tức; trigger `trg_users_protect_last_admin` dùng `pg_advisory_xact_lock` chặn khóa/hạ quyền `ADMIN` hoạt động cuối cùng |
| `user_sessions` | `id (PK)`, `user_id (FK -> users)`, `refresh_token_hash (UQ)`, `token_version`, `ip_address (INET)`, `user_agent`, `expires_at`, `revoked_at`, `created_at` | Quản lý phiên đăng nhập/refresh token dạng băm (tuyệt đối không lưu token plaintext); hỗ trợ thu hồi tức thì khi đăng xuất, khóa tài khoản hoặc đổi role |

*Quy ước liên kết 1 chiều `users ↔ employees`:* Chỉ đặt FK một chiều `employees.user_id (UQ, NULLABLE) -> users(id)` để tránh vòng lặp khóa ngoại (circular FK). Tài khoản `ADMIN`, `HR` hoặc `MANAGER` không nhất thiết phải có hồ sơ nhân viên sản xuất.

### 3.3.2. Nhóm nhân sự, tổ làm việc & năng lực (Chuẩn 3NF)

| Bảng | Các cột chính & Khóa | Ràng buộc & Ghi chú thiết kế |
| --- | --- | --- |
| `teams` | `id (PK)`, `code (UQ)`, `name`, `lead_user_id (FK -> users)`, `is_active`, `created_at`, `updated_at` | 4 tổ chuẩn: `TEAM_A`, `TEAM_B`, `TEAM_C`, `TEAM_D`; dùng `lead_user_id` để kiểm soát phạm vi dữ liệu của `TEAM_LEAD` ở tầng Backend |
| `employees` | `id (PK)`, `user_id (UQ, NULL, FK -> users)`, `emp_code (UQ)`, `full_name`, `team_id (FK -> teams)`, `status`, `effective_from`, `effective_to`, `created_at`, `updated_at` | `CHECK (effective_to IS NULL OR effective_to > effective_from)` |
| `capabilities` | `id (PK)`, `code (UQ)`, `name`, `type ('SKILL'\|'CERT')`, `is_active`, `created_at` | Danh mục kỹ năng & chứng nhận (`OP_MACHINE`, `MAINT_TECH`, `CERT_OP`) |
| `employee_capabilities` | `id (PK)`, `employee_id (FK)`, `capability_id (FK)`, `valid_from (timestamptz)`, `valid_to (timestamptz, NULL)`, `note`, `created_at`, `updated_at` | Dùng `TIMESTAMPTZ` (không dùng `DATE`) để kiểm soát chính xác chứng nhận hết hạn giữa ca (VD `12:00` ở `T16`); `EXCLUDE USING gist` chặn chồng lấn khoảng hiệu lực của cùng `(employee_id, capability_id)` |
| `positions` | `id (PK)`, `code (UQ)`, `name`, `is_active`, `created_at` | 2 vị trí: `OPERATOR`, `MAINTENANCE` |
| `position_capabilities` | `position_id (PK, FK -> positions)`, `capability_id (PK, FK -> capabilities)`, `is_required` | Thay thế mảng `JSONB` bằng bảng quan hệ 3NF để bảo đảm toàn vẹn tham chiếu FK khi truy vấn và xóa/sửa danh mục |

### 3.3.3. Nhóm ca làm việc, chu kỳ 42 ngày, định biên & Work Plan

| Bảng | Các cột chính & Khóa | Ràng buộc & Ghi chú thiết kế |
| --- | --- | --- |
| `shift_templates` | `id (PK)`, `code (UQ)`, `name`, `shift_type ('DAY'\|'NIGHT')`, `start_time`, `duration_minutes (720)`, `split_minutes (360)`, `is_active` | `DAY_12H` (`07:00`), `NIGHT_12H` (`19:00`); `CHECK (split_minutes > 0 AND split_minutes < duration_minutes)` |
| `rotation_configs` | `id (PK)`, `code (UQ)`, `name`, `cycle_days (42)`, `anchor_date (DATE)`, `phase_rules (JSONB)`, `is_active` | Lưu cấu hình chu kỳ 42 ngày (mốc Ngày 0 = Thứ Hai `2027-01-04`, quy tắc đảo pha 4 tổ) phục vụ `FR19` và `POST /work-plans/generate` |
| `shift_instances` | `id (PK)`, `template_id (FK)`, `week_start (DATE)`, `start_at (timestamptz)`, `end_at (timestamptz)`, `revision`, `created_at`, `updated_at` | `UNIQUE (template_id, start_at)`; `CHECK (end_at > start_at)`; `CHECK (week_start = date_trunc('week', start_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date)` thực thi `BR01` ngay tại DB |
| `staffing_demands` | `id (PK)`, `shift_id (FK)`, `position_id (FK)`, `required_count`, `revision`, `created_at`, `updated_at` | `UNIQUE (shift_id, position_id)`; `CHECK (required_count >= 0)`; mặc định `4` (`OPERATOR`) và `1` (`MAINTENANCE`) |
| `work_plans` | `id (PK)`, `employee_id (FK)`, `shift_id (FK, NULL)`, `week_start (DATE)`, `start_at (timestamptz)`, `end_at (timestamptz)`, `source ('CYCLE_42D'\|'HR_MANUAL')`, `revision`, `created_by (FK)` | Sinh từ chu kỳ 42 ngày hoặc HR điều chỉnh; `EXCLUDE USING gist` chặn chồng lấn giờ `work_plan` của cùng 1 nhân viên; làm mốc tính OT (`BR07`) |

### 3.3.4. Nhóm nguyện vọng, nghỉ phép, quy tắc & phiên bản lịch

| Bảng | Các cột chính & Khóa | Ràng buộc & Ghi chú thiết kế |
| --- | --- | --- |
| `preferences` | `id (PK)`, `employee_id (FK)`, `shift_id (FK)`, `preference_type ('PREFER'\|'AVOID')`, `created_at`, `updated_at` | `UNIQUE (employee_id, shift_id)` |
| `leave_requests` | `id (PK)`, `employee_id (FK)`, `leave_type ('PLANNED'\|'EMERGENCY')`, `start_at`, `end_at`, `reason`, `status`, `reviewer_id (FK)`, `reviewed_at`, `review_note` | `status`: `PENDING`, `APPROVED`, `REJECTED`, `CANCELLED`; `EXCLUDE USING gist` chặn chồng lấn giữa các đơn `PENDING`/`APPROVED` của cùng nhân viên |
| `rule_versions` | `id (PK)`, `version_no (UQ)`, `min_rest_hours (12)`, `max_shifts_week (4)`, `max_hours_week (48)`, `ot_daily_limit_minutes (360)`, `ot_monthly_limit_minutes (1440)`, `ot_yearly_limit_minutes (7200)`, `ot_response_ttl_hours (24)`, `ot_min_lead_hours (2)`, `extra_config (JSONB)`, `effective_from`, `is_active`, `created_by (FK)` | Phiên bản hóa quy tắc theo `FR22`; partial unique index `UNIQUE (is_active) WHERE is_active = TRUE` bảo đảm luôn có đúng 1 phiên bản quy tắc hiệu lực |
| `publication_batches` | `id (PK)`, `leave_request_id (FK, NULL)`, `published_by (FK)`, `published_at`, `validation_summary (JSONB)` | Gom nhóm các `schedule_versions` được công bố nguyên tử cùng nhau (hỗ trợ duyệt đơn nghỉ vắt qua nhiều tuần theo `BR10`, `T06`) |
| `schedule_versions` | `id (PK)`, `week_start (DATE)`, `version_no`, `parent_version_id (FK)`, `rule_version_id (FK)`, `publication_batch_id (FK, NULL)`, `leave_request_id (FK, NULL)`, `status`, `readiness`, `data_fingerprint (CHAR(64))`, `revision`, `published_by (FK)`, `published_at` | `UNIQUE (week_start, version_no)`; partial unique index `UNIQUE (week_start) WHERE status = 'PUBLISHED'`; lưu `rule_version_id` để phát hiện bản nháp `STALE` khi đổi quy tắc (`T18`) |
| `assignments` | `id (PK)`, `version_id (FK)`, `employee_id (FK)`, `shift_id (FK)`, `position_id (FK)`, `slot_no`, `segment_no (1\|2)`, `is_split`, `home_team_id (FK)`, `assigned_team_id (FK)`, `start_at`, `end_at`, `overtime_minutes`, `is_locked` | `UNIQUE (version_id, employee_id, shift_id, segment_no)`; `UNIQUE (version_id, shift_id, position_id, slot_no, segment_no)` định danh từng suất chia ca (`T09`, `T10`); `EXCLUDE USING gist` chặn 1 nhân viên bị xếp trùng giờ trong cùng `version_id`; lưu `home_team_id` snapshot để kiểm soát điều chuyển chéo tổ (`BR05`) |
| `schedule_shortages` | `id (PK)`, `version_id (FK)`, `shift_id (FK)`, `position_id (FK)`, `segment_no (1\|2)`, `missing_count`, `missing_minutes`, `reason_code` | `UNIQUE (version_id, shift_id, position_id, segment_no)`; lưu chi tiết thiếu hụt theo từng `[Ca - Vị trí - Đoạn ca]` phục vụ giải thích bản nháp (`FR05`, `NFR13`, `T02`) |
| `optimization_runs` | `id (PK)`, `week_start (DATE)`, `target_version_id (FK, NULL)`, `base_version_id (FK, NULL)`, `rule_version_id (FK)`, `algorithm ('CP_SAT'\|'GREEDY')`, `mode ('INITIAL'\|'REPLAN')`, `status`, `solver_outcome`, `seed`, `snapshot_hash`, `input_snapshot (JSONB)`, `metrics (JSONB)`, `runtime_ms`, `error_message`, `locked_at`, `locked_by`, `started_at`, `finished_at`, `requested_by (FK)` | Hàng đợi PostgreSQL `SELECT ... FOR UPDATE SKIP LOCKED` với partial index `WHERE status = 'QUEUED'`; lưu đầy đủ `input_snapshot`, `rule_version_id` và `seed` để tái lập thực nghiệm (`NFR10`) |

### 3.3.5. Nhóm OT, sự cố, điều chuyển, thông báo & kiểm toán

| Bảng | Các cột chính & Khóa | Ràng buộc & Ghi chú thiết kế |
| --- | --- | --- |
| `overtime_requests` | `id (PK)`, `version_id (FK)`, `assignment_id (FK)`, `employee_id (FK)`, `ot_minutes`, `assignment_signature_hash (CHAR(64))`, `status`, `expires_at`, `responded_at`, `response_note` | `status`: `PENDING`, `ACCEPTED`, `REJECTED`, `EXPIRED`, `CANCELLED`; `assignment_signature_hash` băm `(assignment_id, shift_id, start_at, end_at, position_id)` để tự động vô hiệu hóa OT nếu phân công đổi (`BR07`, `T14`); partial unique index `UNIQUE (assignment_id) WHERE status IN ('PENDING', 'ACCEPTED')` |
| `overtime_ledger` | `id (PK)`, `employee_id (FK)`, `source ('INITIAL_BALANCE'\|'SCHEDULE_ASSIGNMENT')`, `version_id (FK, NULL)`, `assignment_id (FK, NULL)`, `calendar_date (DATE)`, `ot_minutes`, `status ('PROJECTED'\|'COMMITTED')` | Hỗ trợ đồng thời quỹ OT đầu kỳ do HR nạp (`INITIAL_BALANCE`, `COMMITTED` — phục vụ `DS05`/`T15`) và phút OT tách theo ngày dương lịch từ các phiên bản lịch; gắn `version_id` để tuyệt đối không đếm trùng OT giữa nhiều bản `DRAFT` song song |
| `incidents` | `id (PK)`, `shift_id (FK)`, `employee_id (FK)`, `leave_request_id (FK, NULL)`, `reported_by (FK)`, `unavailable_from`, `status ('OPEN'\|'RESOLVED')`, `resolution_note`, `resolved_by (FK)`, `resolved_at` | Ghi nhận sự cố nghỉ giữa ca hoặc mất khả dụng khi ca đã bắt đầu (`BR09`, `T08`) |
| `transfer_proposals` | `id (PK)`, `team_id (FK)`, `proposer_id (FK)`, `target_shift_id (FK)`, `source_shift_id (FK, NULL)`, `position_id (FK)`, `segment_no (NULL\|1\|2)`, `employee_id (FK)`, `reason`, `status`, `reviewed_by (FK)`, `reviewed_at`, `review_note` | Đề xuất hỗ trợ từ `TEAM_LEAD` gửi `MANAGER`, có đủ vị trí, đoạn ca và ca nguồn để kiểm tra `BR05` |
| `notifications` | `id (PK)`, `user_id (FK)`, `type`, `title`, `body`, `payload (JSONB)`, `read_at`, `created_at` | Thông báo trong ứng dụng, index `(user_id, read_at, created_at DESC)` |
| `audit_logs` | `id (PK)`, `actor_user_id (FK -> users)`, `audit_scope ('AUTH_ADMIN'\|'SCHEDULING'\|'HR_MASTER'\|'SYSTEM')`, `action`, `entity_type`, `entity_id`, `description`, `before_state (JSONB)`, `after_state (JSONB)`, `metadata (JSONB)`, `request_id`, `ip_address (INET)`, `user_agent`, `created_at` | Bảng **Append-only** được bảo vệ bằng trigger `trg_audit_logs_immutable` (chặn tuyệt đối `UPDATE`/`DELETE`); dùng `audit_scope` để phân lọc sạch theo vai trò `ADMIN`/`MANAGER`/`HR`; tuyệt đối không ghi mật khẩu hoặc token vào log |
| `idempotency_keys` | `user_id (PK, FK)`, `route (PK)`, `idempotency_key (PK)`, `request_hash`, `response_status`, `response_body (JSONB)`, `created_at`, `expires_at` | Chống xử lý trùng lặp khi client retry các API ghi quan trọng (publish, duyệt nghỉ, phản hồi OT) |

*Cơ chế phát hiện thay đổi dữ liệu (`data_fingerprint`):* Thay vì dùng một số `revision` đơn lẻ dễ bỏ sót, hệ thống tính mã băm SHA-256 từ trạng thái hiện hành của 5 nguồn dữ liệu tuần (`employees/capabilities`, `staffing_demands`, `work_plans`, `approved_leaves`, `active_rule_version`). Khi bất kỳ nguồn nào đổi, `data_fingerprint` thay đổi và lập tức đánh dấu các bản nháp cũ sang `STALE`.

*Nguyên tắc bảo mật DB, RBAC & Chính sách PostgreSQL RLS:*
* Mọi kiểm tra phân quyền (Role 6 vai trò + Data Scope theo Module/Tổ/Cá nhân) được thực thi tại tầng FastAPI; frontend route guard chỉ phục vụ UX.
* Ở tầng CSDL PostgreSQL (`slotsync.*`), **100% bảng nghiệp vụ bật Row Level Security (RLS)** đi kèm **chính sách RLS thực sự theo từng vai trò** (migration 0008–0010 bổ sung cho baseline). FastAPI thiết lập biến giao dịch cục bộ (`app.current_user_id`, `app.current_role`, `app.current_employee_id`, `app.token_version`) trên mỗi request đã xác thực và bắt buộc dùng runtime role không có `BYPASSRLS`, không sở hữu bảng; xem §2.6.2:
  * Bảng dữ liệu nhạy cảm (`compensation_terms`, `employment_terms`, `payroll_periods`, `payroll_runs`, `payslips`, `payslip_lines`): chỉ `HR` đọc/ghi toàn bộ; `EMPLOYEE` chỉ đọc dòng của chính `employee_id` mình; **`ADMIN`, `MANAGER`, `SHIFT_LEAD`, `TEAM_LEAD` bị chặn hoàn toàn**.
  * Bảng chấm công (`attendance_events`, `attendance_adjustments`, `attendance_entries`, `timesheet_lines`): `HR` toàn quyền; `EMPLOYEE` chỉ đọc/gửi giải trình cho chính mình; `MANAGER`/`SHIFT_LEAD`/`TEAM_LEAD` chỉ đọc phạm vi vận hành.
  * Không expose bảng trực tiếp qua Supabase Data API cho `anon` và không đưa `service_role` key vào Frontend.

## 3.4. Đặc tả API Contract (Prefix `/api/v1`)

Mọi phản hồi lỗi tuân theo cấu trúc chuẩn: `{"error": {"code": "ERR_...", "message": "...", "details": [...]}}`.

| Nhóm                      | Method & Endpoint                                                                             | Mục đích                                                                           | Quyền truy cập                                              |
| -------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| **Auth & Me**        | `POST /auth/login`, `POST /auth/logout`                                                   | Đăng nhập, cấp phiên và đăng xuất                                            | Public / Authenticated                                        |
|                            | `GET /me`, `POST /me/password`                                                            | Xem thông tin cá nhân và đổi mật khẩu                                         | Tất cả vai trò                                             |
|                            | `GET /me/schedule?week_start=...`                                                           | Xem lịch `PUBLISHED` cá nhân theo tuần                                          | `EMPLOYEE`                                                  |
| **Users (Admin)**    | `GET /users`, `POST /users`, `PATCH /users/{id}`                                        | Quản lý tài khoản, vai trò, khóa/mở khóa, reset mật khẩu                    | `ADMIN`                                                     |
| **HR & Master Data** | `GET /employees`, `POST /employees`, `PATCH /employees/{id}`                            | Quản lý hồ sơ nhân viên và tổ làm việc                                      | `HR` (ghi), `MANAGER`/`TEAM_LEAD` (đọc theo phạm vi) |
|                            | `POST /employees/{id}/capabilities`, `PATCH /capabilities/{id}`                           | Cấp và cập nhật thời hạn kỹ năng/chứng nhận                                 | `HR`                                                        |
|                            | `GET /work-plans`, `POST /work-plans/generate`, `PATCH /work-plans/{id}`                | Sinh *work plan* từ chu kỳ 42 ngày hoặc điều chỉnh thủ công                | `HR` (ghi), `MANAGER` (đọc)                             |
| **Shifts & Demands** | `GET /shift-templates`, `POST /shifts/generate-week`                                      | Khởi tạo danh sách ca trong tuần từ mẫu ca                                      | `MANAGER`                                                   |
|                            | `GET /demands`, `PATCH /demands/{id}`                                                     | Cấu hình định biên theo ca và vị trí                                          | `MANAGER`                                                   |
| **Requests**         | `GET /preferences`, `PUT /preferences`                                                    | Xem và cập nhật nguyện vọng ca trong tuần                                       | `EMPLOYEE` (của mình), `MANAGER` (đọc)                |
|                            | `GET /leave-requests`, `POST /leave-requests`, `POST /leave-requests/{id}/cancel`       | Tạo và hủy đơn nghỉ (khi chưa qua thời điểm nghỉ)                          | `EMPLOYEE` (của mình), `MANAGER` (đọc tất cả)       |
|                            | `POST /leave-requests/{id}/decision`                                                        | Phê duyệt (`APPROVED`) hoặc từ chối (`REJECTED`) đơn nghỉ                 | `MANAGER`                                                   |
| **Optimization**     | `POST /optimization-runs`                                                                   | Tạo job lập lịch hoặc tái lập lịch (trả về `202 Accepted` + `run_id`)    | `MANAGER`                                                   |
|                            | `GET /optimization-runs/{id}`                                                               | Kiểm tra tiến độ, trạng thái solver và các chỉ số benchmark                 | `MANAGER`                                                   |
| **Schedules**        | `GET /schedules?week_start=...`, `GET /schedules/{id}`                                    | Lấy danh sách phiên bản lịch và chi tiết phân công                           | `MANAGER`, `HR`, `TEAM_LEAD` (theo phạm vi)            |
|                            | `GET /schedules/{id}/diff?compare_to={other_id}`                                            | So sánh chênh lệch phân công giữa bản nháp và lịch công bố                | `MANAGER`, `TEAM_LEAD`                                    |
|                            | `PATCH /schedules/{id}/assignments`                                                         | Chỉnh sửa phân công trên bản nháp (kèm `revision`, trả `409` nếu lệch) | `MANAGER`                                                   |
|                            | `POST /schedules/{id}/validate`                                                             | Chạy `RuleValidator` độc lập kiểm tra toàn bộ ràng buộc & trạng thái OT  | `MANAGER`                                                   |
|                            | `POST /schedules/{id}/publish`                                                              | Công bố lịch (`PUBLISHED`) theo giao dịch nguyên tử                           | `MANAGER`                                                   |
| **OT & Incidents**   | `GET /overtime-requests`, `POST /overtime-requests/{id}/respond`                          | Xem danh sách OT và phản hồi `ACCEPTED` / `REJECTED`                          | `EMPLOYEE` (của mình), `MANAGER`/`HR` (đọc)         |
|                            | `GET /incidents`, `POST /incidents`, `PATCH /incidents/{id}/resolve`                    | Ghi nhận sự cố nghỉ giữa ca và cập nhật hướng xử lý                       | `MANAGER`                                                   |
|                            | `GET /transfer-proposals`, `POST /transfer-proposals`, `PATCH /transfer-proposals/{id}` | Đề xuất nhân sự hỗ trợ tổ và phê duyệt đề xuất                          | `TEAM_LEAD` (tạo), `MANAGER` (duyệt)                    |
| **Shift Swaps**      | `GET/POST /shift-swaps`, `GET /shift-swaps/eligible-peers`, `GET /shift-swaps/{id}/preview`, `POST /shift-swaps/{id}/respond`, `POST /shift-swaps/{id}/cancel`, `POST /shift-swaps/{id}/decision` | Đổi ca 1-1 (`DIRECT`) & nhượng ca mở (`OPEN`) theo `BR13`, gợi ý đồng nghiệp hợp lệ (`recommender.py`) và phê duyệt nguyên tử | `EMPLOYEE` (tạo/hủy/phản hồi), `MANAGER`/`SHIFT_LEAD` (duyệt theo phạm vi) |
| **Attendance & GPS** | `GET/POST /attendance/periods`, `/entries`, `/events`, `/adjustments`, `/gates`, `GET/PUT /attendance/geofence`, `POST /attendance/me/punch`, `/me/gps-consent`, `/me/location-check` | Chấm công ca, hàng rào địa lý GPS, chống gian lận vị trí, đối soát & khóa bảng công (29 endpoints) | `EMPLOYEE` (tự chấm công), `MANAGER`/`SHIFT_LEAD`/`TEAM_LEAD` (xác nhận), `HR` (quản trị & khóa) |
| **Payroll**          | `GET/POST /payroll/periods`, `/calculate`, `/runs/{id}/finalize`, `/mark-paid`, `GET /payroll/payslips`, `GET /payroll/me/accrual` | Tính lương từ bảng công `LOCKED`, chốt kỳ lương và xem phiếu lương cá nhân (11 endpoints) | `HR` (toàn quyền), `EMPLOYEE` (phiếu lương cá nhân) |
| **AI Copilot**       | `POST /ai/copilot`, `POST /ai/parse-preference`                                               | Trợ lý hỏi đáp nghiệp vụ xếp ca và phân tích nguyện vọng tiếng Việt sang JSON (Gemini + fallback rule) | Tất cả vai trò đã đăng nhập |
| **System & Audit**   | `GET /rule-versions`, `POST /rule-versions`                                               | Xem và ban hành phiên bản quy tắc nghiệp vụ mới                               | `MANAGER` (ghi), `HR` (đọc)                             |
|                            | `GET /notifications`, `PATCH /notifications/{id}/read`                                    | Xem thông báo và đánh dấu đã đọc                                            | Chủ sở hữu thông báo                                     |
|                            | `GET /dashboard`, `GET /audit-logs`                                                       | Thống kê Dashboard và truy vấn nhật ký kiểm toán                              | Phân lọc tự động theo RBAC                               |

## 3.5. Thiết kế UX/UI và Máy trạng thái (State Machines)

### Các màn hình chính theo phân khu

* **Khu vực chung (`/login`, `/profile`):** Đăng nhập, đổi mật khẩu, xem thông tin vai trò.
* **Phân khu Quản trị (`/admin/users`, `/admin/audit`):** Quản lý tài khoản, khóa/mở khóa, xem log kỹ thuật.
* **Phân khu Quản lý (`/manager/dashboard`, `/manager/schedule`, `/manager/requests`, `/manager/rules`):**
  * Bảng lịch tuần trực quan dạng lưới (Ma trận Ca $\times$ Vị trí), phân biệt rõ **Ca ngày (Nền sáng + Biểu tượng Mặt trời)** và **Ca đêm (Nền tối dịu + Biểu tượng Mặt trăng + Nhãn ngày `T -> T+1`)**.
  * Thanh trạng thái bản nháp hiển thị trực quan: Số phút thiếu hụt, số yêu cầu OT đang chờ duyệt và nút mở **Modal So sánh chênh lệch (Diff View)** trước khi bấm Công bố.
* **Phân khu Tổ trưởng (`/team-lead/schedule`, `/team-lead/proposals`):** Lịch nhân sự của tổ, cảnh báo ca thiếu và form gửi đề xuất hỗ trợ.
* **Phân khu Nhân sự (`/hr/employees`, `/hr/work-plans`):** Quản lý hồ sơ, hạn chứng nhận (cảnh báo màu vàng/đỏ khi sắp hết hạn) và bảng *work plan* chu kỳ 42 ngày.
* **Phân khu Nhân viên (`/employee/dashboard`, `/employee/schedule`, `/employee/requests`):** Giao diện tối ưu cho màn hình điện thoại; thẻ ca làm việc rõ giờ, thẻ phản hồi OT có hai nút `Đồng ý` và `Từ chối` kích thước ngang nhau, không gây thao tác nhầm.

### Máy trạng thái (State Machines)

* **Vòng đời phiên bản lịch (`schedule_versions.status`):**
  `DRAFT` $\rightarrow$ `PUBLISHED` $\rightarrow$ `SUPERSEDED` (khi có bản tái lập mới được công bố đè lên tuần đó) hoặc `ARCHIVED`.
* **Trạng thái sẵn sàng công bố (`schedule_versions.readiness` — tính động bởi Validator):**
  * `INVALID`: Còn thiếu định biên hoặc vi phạm quy tắc `BR01–BR07`.
  * `STALE`: Dữ liệu nguồn thay đổi sau thời điểm tạo/kiểm tra nháp.
  * `WAITING_OT`: Đã đủ định biên và hợp lệ quy tắc, nhưng còn đề nghị OT ở trạng thái `PENDING`.
  * `READY`: Đủ 100% điều kiện để bấm `Publish`.

---

## 3.6. Lập lịch phân cấp theo Module & Quy trình công bố Năm / Tháng / Tuần

Luồng nguồn dữ liệu chính duy nhất: **Lịch vận hành Năm theo Module $\rightarrow$ Kế hoạch Tháng theo Module $\rightarrow$ Lịch phân công Tuần có tên nhân viên $\rightarrow$ Phiên bản điều chỉnh phát sinh**. Trên sidebar chỉ có một mục **Lịch**; trang này hỗ trợ ba chế độ xem Năm / Tháng / Tuần. Lịch năm và tháng không hiển thị tên nhân viên; chỉ lịch tuần gắn người vào ca, vị trí và module. Tổng quan lịch năm ưu tiên ma trận module × 12 tháng (số ngày chạy, số ca dự kiến, ngày thiếu định biên, số lần điều chỉnh), sau đó chọn tháng/ngày để xem module vận hành hay nghỉ và định biên theo ca/vị trí lấy từ quy tắc năm. Lịch ngày dạng 12 × 31 là phần chi tiết có thể mở khi cần; chỉ lịch tuần đã công bố mới cho biết nhân viên cụ thể.

**Bộ dữ liệu mô phỏng vận hành 2026:** Nạp bằng `backend/seed/load_baseline.py --year-2026`, cùng một cơ sở dữ liệu cho Manager, Shift Lead, Team Lead, HR và Employee. Dữ liệu phải có lịch năm đã duyệt, 12 kế hoạch tháng đã duyệt, định biên và ca tuần, phân công được bộ kiểm tra quy tắc chấp nhận rồi mới công bố. Nhân viên được gắn module và chỉ thấy ca của chính mình. Các tháng đã qua và những ca đã kết thúc trong tháng hiện tại có sự kiện chấm công gắn nhãn `DEMO_SEED` và bảng công đối soát từ phân công; ca tương lai hoặc đang diễn ra không bị tính vắng mặt trong kỳ công đang mở; dữ liệu này không đại diện cho GPS hoặc lần chấm công thực tế. Không tự tạo phiếu lương thực nhận hay thuế khi thiếu chính sách HR. Script phải giữ nguyên lịch đã công bố và dừng khi gặp bản nháp chưa giải quyết; không thay dữ liệu sản xuất bằng dữ liệu giả qua giao diện. Tuần đầu năm bắt đầu 29/12/2025, ba ngày của năm 2025 là ngày nghỉ trong mô phỏng và có kế hoạch tháng 12/2025 làm nguồn; tuần cuối bắt đầu 28/12/2026 dùng kế hoạch tháng 01/2027. Không ghi lùi thời gian công bố thật.

**Chuẩn bị năm kế tiếp:** Khoảng 01/11 của năm trước, Shift Lead chuẩn bị quy tắc vận hành và định biên theo module để Manager duyệt, công bố lịch năm; đến tháng 12 phải xem được lịch năm 2027 và kế hoạch tháng 01/2027 trên các màn có thẩm quyền. Lịch năm là khung vận hành, chưa phải lịch phân công cá nhân. Script chính thức có chế độ `--year-2027` để bổ sung lịch năm 2027 và tháng 01/2027 cho module đang hoạt động, giữ nguyên phiên bản đã có. Thời điểm thực tế chạy seed được lưu làm thời gian công bố, không ghi lùi về 01/11 nếu chưa công bố vào ngày đó. Lịch tuần 04/01/2027 chỉ hiển thị cho nhân viên khi được lập, duyệt và công bố riêng.

* **Sở hữu Module & Thẩm quyền:**
  * `modules.shift_lead_user_id` xác định **Trưởng ca (`SHIFT_LEAD`)** sở hữu từng module (mỗi Shift Lead quản lý nhóm ~10 module).
  * `MANAGER` quản trị & công bố lịch Năm (`ACTIVE`) và kế hoạch Tháng (`ACTIVE`), đồng thời là cấp duy nhất có thẩm quyền công bố lịch Tuần (`PUBLISHED`).
  * `SHIFT_LEAD` lập/chỉnh sửa kế hoạch Tháng trong các module mình sở hữu, gửi duyệt (`DRAFT -> REVIEW`), sinh ca tuần từ kế hoạch Tháng, chạy tối ưu, duyệt đăng ký OT và gửi duyệt lịch Tuần (`DRAFT -> REVIEW`).
  * `TEAM_LEAD` theo dõi lịch tổ (`teams.lead_user_id`), tạo đề xuất điều chuyển hỗ trợ (`transfer_proposals`) và xác nhận hiện diện chấm công trong tổ.
* **Quy trình công bố Lịch Năm (`annual_operating_plans`) & Kế hoạch Tháng (`monthly_workforce_plans`):**
  * Vòng đời chuẩn: `DRAFT` $\rightarrow$ `REVIEW` $\rightarrow$ `ACTIVE` $\rightarrow$ `SUPERSEDED` / `ARCHIVED`.
  * **Kiểm tra trước công bố (Pre-publish Validation):**
    * Lịch Năm: phải có ít nhất 1 ngày làm việc trong `working_weekdays`, có ít nhất 1 `annual_staffing_rules` hiệu lực (`required_count > 0`), khoảng hiệu lực `effective_from <= effective_to` (nếu có) nằm trong `plan_year`.
    * Kế hoạch Tháng: kế hoạch Năm nguồn phải ở trạng thái `ACTIVE` và `source_annual_revision == annual.revision` (không `STALE`), đủ số ngày của tháng trong `monthly_plan_days`, và mọi ngày làm việc (`is_working = TRUE`) phải có ít nhất 1 định biên `monthly_staffing_requirements` (`required_count > 0`).
  * **Tác động khi công bố phiên bản mới:** Công bố bản `ACTIVE` mới tự động chuyển bản `ACTIVE` trước đó cùng phạm vi sang `SUPERSEDED`, ghi nhận `published_by`, `published_at`, `effective_from`, và đánh dấu toàn bộ bản nháp/review (`DRAFT`/`REVIEW`) của tháng/tuần chịu ảnh hưởng sang trạng thái `STALE` (không bao giờ ghi đè hồi tố tuần đã `PUBLISHED`).
* **Vòng xử lý đăng ký OT gắn với Solver & Xác nhận OT:**
  * `overtime_registrations` là nguyện vọng đăng ký OT của nhân viên cho tuần `W` (hạn chót **23:59 Thứ Năm** tuần `W-1`; nộp muộn vào trạng thái `EXCEPTION`).
  * Sau khi `SHIFT_LEAD` hoặc `MANAGER` duyệt (`APPROVED`), danh sách đăng ký OT được truyền tường minh vào `SchedulingSnapshot.approved_ot_registrations`. Cả `CPSATSolver` và `GreedySolver` đều **ưu tiên ứng viên đã đăng ký & được duyệt OT** khi cần phân bổ suất OT, nhưng **vẫn kiểm tra cứng 100% `BR02/BR03/BR04/BR07`** (kỹ năng, chứng nhận, quyền module, đơn nghỉ, nghỉ 12h, trần 48h/tuần, trần OT ngày/tháng/năm).
  * Mọi phân công phát sinh `overtime_minutes > 0` trong bản nháp tự động tạo đề nghị xác nhận cụ thể (`overtime_requests`, trạng thái `PENDING`). Nếu nhân viên `REJECTED` hoặc hết hạn `EXPIRED`, bản nháp chuyển `INVALID`, gửi thông báo cho `MANAGER`/`SHIFT_LEAD` để đổi người phân công (swap/reassign) và phát hành đề nghị OT mới trước khi công bố.

## 3.7. Quản lý nhân sự, Chấm công và Lương tháng (Triển khai v6.0)

**Trạng thái:** Đã chuẩn hóa và triển khai đầy đủ ở phiên bản 6.0 (CSDL `slotsync.*`, Engine thuần tính toán, FastAPI `/api/v1/attendance/*` & `/api/v1/payroll/*`, giao diện HR & Nhân viên). Phạm vi là một bộ phận sản xuất và người lao động Việt Nam hưởng lương tháng; chính sách pháp luật được phiên bản hóa theo ngày hiệu lực (`payroll_policies`), không cố định cứng trong mã nguồn. Chỉ bảng công đã khóa (`timesheet_periods.status = 'LOCKED'`) mới được phép dùng làm nguồn giờ trả lương.

### 3.7.1. Quy tắc Ca 12 giờ, Giờ nghỉ giữa ca & Dòng dữ liệu Chấm công – Lương

`Điều khoản nhân sự & lương (employment_terms, compensation_terms) + Chính sách (payroll_policies) → Lịch công bố (PUBLISHED) + Sự kiện chấm công (attendance_events) → Đối chiếu & Giải trình (attendance_entries, attendance_adjustments) → Bảng công chốt (timesheet_periods = LOCKED) → Kỳ lương nháp (payroll_runs) → Duyệt, Chốt & Phiếu lương (payslips, payslip_lines)`.

* **Chuẩn hóa Ca 12 giờ trước khi tính lương:**
  * Mỗi nhân viên có bản ghi `employment_terms` hiệu lực theo ngày quy định rõ: `standard_daily_minutes` (theo hợp đồng, lịch làm việc và giới hạn pháp luật), `shift_break_minutes` (số phút nghỉ được bố trí), `weekly_rest_weekday` (ngày nghỉ hàng tuần riêng của từng nhân viên, VD `7` = Chủ Nhật), và quy tắc `max_regular_shift_minutes` (phần vượt giờ chuẩn ngày/tuần được phân loại OT tường minh theo ngày thường / ngày nghỉ hàng tuần / ngày lễ / ban đêm trước khi nhân đơn giá). Với ca 12 giờ, lưu riêng 720 phút khung ca, phút thực làm, phút nghỉ và phút nghỉ **được tính vào thời giờ làm việc** theo điều kiện áp dụng của Bộ luật Lao động 2019 và Nghị định 145/2020/NĐ-CP; không mặc định 60 phút nghỉ đều không hưởng lương, cũng không mặc định ca luôn có 660 phút công. HR phải cấu hình và xác nhận loại ca, nội quy, thời gian nghỉ trước khi chốt công.
  * Tuyệt đối không mặc nhiên lấy 12 giờ phân công làm 12 giờ công chuẩn và không lấy nhãn `overtime_requests` của solver làm kết luận pháp lý trả lương.

* **Lương tháng:** lưu mức lương hợp đồng theo tháng, đơn giá và điều kiện phụ cấp, lương đóng bảo hiểm, ngày hiệu lực. Hỗ trợ thay đổi mức lương/chuyển tổ trong tháng bằng cách chia kỳ theo hiệu lực; không ghi đè lịch sử. Một tháng làm đủ số giờ chuẩn và nghỉ hưởng lương hợp lệ nhận đủ lương cơ bản tháng theo thỏa thuận, không bị giảm chỉ vì tháng có số ngày làm việc khác nhau. Thiếu công không hưởng lương được trừ theo đơn giá giờ/ngày chuẩn của **chính tháng đó** và quy tắc hợp đồng; không mặc định 26 ngày/tháng.
* **Mức lương tối thiểu:** kiểm tra mức lương theo công việc/chức danh của người làm đủ thời giờ bình thường so với mức tối thiểu **theo địa bàn nơi làm việc, loại tháng/giờ và ngày hiệu lực**. Nghị định 293/2025/NĐ-CP áp dụng từ 01/01/2026: vùng I/II/III/IV tương ứng `5.310.000 / 4.730.000 / 4.140.000 / 3.700.000` đồng/tháng và `25.500 / 22.700 / 20.000 / 17.800` đồng/giờ. Nghị định 399/2026/NĐ-CP áp dụng **từ 01/01/2027**: `5.700.000 / 5.080.000 / 4.450.000 / 4.040.000` đồng/tháng và `27.400 / 24.400 / 21.400 / 19.400` đồng/giờ. Phiên bản chính sách 2027 không được tính ngược cho kỳ năm 2026; địa bàn vùng theo phụ lục nghị định tương ứng, không suy ra từ địa chỉ cư trú của nhân viên.
* **Giờ chuẩn:** HR định nghĩa số giờ chuẩn theo lịch làm việc hợp lệ và nội quy; lưu snapshot `standard_minutes`, `paid_minutes`, `unpaid_minutes`, `actual_minutes` theo ngày/kỳ. Tách rõ giờ làm bình thường, giờ tăng ca, nghỉ hưởng lương, nghỉ không lương, nghỉ bù. Mọi điều chỉnh chỉ tác động kỳ lương khi bảng công được duyệt/chốt.
* **Ca 12 giờ:** kế hoạch 12 giờ không mặc nhiên là 12 giờ làm bình thường. Phải xác định giờ làm bình thường theo ngày/tuần, giờ nghỉ giữa ca được tính lương và phần OT theo quy định; kiểm tra lại BR04/BR07 và thực tế tổ chức ca trước khi dùng để trả lương. Không lấy nhãn `overtime_requests` của solver làm kết luận pháp lý về OT. Khi vượt giới hạn hoặc chưa xác định cách phân loại, chặn chốt công/lương và báo HR xử lý.
* **Nguồn chấm công:** giai đoạn đầu nhập sự kiện vào/ra qua giao diện HR hoặc import có nguồn gốc; có thể tích hợp máy sau. Mỗi sự kiện lưu `occurred_at` UTC, múi giờ `Asia/Ho_Chi_Minh`, nguồn, mã sự kiện ngoài để chống nhập trùng, người tạo và bản gốc bất biến. Không suy diễn có mặt từ lịch phân công. Thiếu một đầu chấm công, chấm trùng, lệch ca, nghỉ giữa ca, đi muộn/về sớm đều vào danh sách ngoại lệ; không tự điền đủ giờ.
* **Nhân viên tự check-in/out tại xưởng & Nguyên tắc chống gian lận chấm công (Đa lớp):**
  * **Cấu hình khuôn viên & dung sai trong xưởng (`attendance_geofences`):** HR cấu hình một khuôn viên đang hoạt động (tâm tọa độ hoặc đa giác `boundary` tự đồng bộ tâm centroid, bán kính `radius_m`, ngưỡng sai số GPS tối đa `max_accuracy_m`, dung sai biên trong nhà xưởng `edge_tolerance_m`, dải IP Wi-Fi xưởng `allowed_cidrs`, chế độ mạng `OFF | SIGNAL | STRICT`, cờ bắt buộc QR cổng `require_gate_qr` và chu kỳ đổi QR `qr_window_seconds`).
  * **Bảo mật tọa độ khuôn viên theo RBAC:** API `GET /api/v1/attendance/geofence` chỉ trả tọa độ tâm, bán kính, đa giác `boundary` và `allowed_cidrs` cho `HR`; với `EMPLOYEE` chỉ trả metadata cần thiết (`name`, `max_accuracy_m`, `edge_tolerance_m`, `network_mode`, `require_gate_qr`) để ngăn đọc tọa độ mục tiêu nhằm giả lập GPS trực tiếp qua API.
  * **Thu mẫu đa điểm & kiểm tra vị trí không chặn oan:** Frontend thu 2–3 mẫu GPS tươi (`timestamp <= 15s`, loại bỏ mẫu giả lập `accuracy_m <= 0`) và cung cấp endpoint pre-check `POST /api/v1/attendance/me/location-check`. Backend đánh giá vùng với dung sai biên hiệu dụng `min(edge_tolerance_m, accuracy_m * 0.5)`: điểm trong vùng hoặc trong vùng dung sai gần biên được ghi nhận (gắn cờ `NEAR_BOUNDARY` để rà soát), tránh từ chối oan công nhân đứng dưới mái tôn/cổng xưởng; điểm ngoài dung sai bị chặn (`ERR_OUTSIDE_GEOFENCE`).
  * **Chống giả lập GPS & chấm công hộ đa lớp (`attendance_gates` + `attendance_antifraud.py`):**
    1. *Mã QR động tại cổng xưởng (Dynamic Gate QR):* bảng `slotsync.attendance_gates` (bật RLS; chỉ `HR` quản lý, `HR`/`MANAGER`/`SHIFT_LEAD` mở Kiosk hiển thị QR, xác thực phía `EMPLOYEE` qua hàm `SECURITY DEFINER` không lộ `secret_key`) phát mã HMAC-SHA256 tự đổi mỗi `15–120` giây (mặc định `30s`, chấp nhận lệch tối đa ±1 cửa sổ). Khi bật `require_gate_qr`, mọi lượt chấm thiếu/sai/hết hạn QR đều bị chặn (`ERR_GATE_QR_REQUIRED` / `ERR_INVALID_GATE_QR`).
    2. *Đối chiếu mạng Wi-Fi nội bộ xưởng (IP/CIDR Allowlist):* kiểm tra IP thực của thiết bị với `allowed_cidrs` ở chế độ `STRICT` (chặn `ERR_OUTSIDE_FACTORY_NETWORK`) hoặc `SIGNAL` (cộng điểm rủi ro `OFF_NETWORK`).
    3. *Chống chấm công hộ (Anti-Buddy Punching):* băm mã định danh thiết bị (`device_hash`) kết hợp kiểm tra chéo ẩn danh qua `SECURITY DEFINER` (`count_other_employees_on_device`) để gắn cờ `SHARED_DEVICE` khi một thiết bị chấm công cho nhiều tài khoản nhân viên khác nhau trong vòng 12 giờ.
    4. *Chấm điểm rủi ro & bảo vệ quyền riêng tư (`risk_score 0–100`, `risk_level: LOW | MEDIUM | HIGH`, `fraud_flags[]`):* không lưu tọa độ GPS thô trong `attendance_events`; chỉ lưu `coord_hash` (SHA-256 tọa độ làm tròn 6 chữ số) để phát hiện `EXACT_COORD_REPLAY`, cùng các tín hiệu `ZERO_OR_SYNTHETIC_ACCURACY`, `SAMPLE_STATIC_FREEZE`, `SAMPLE_TELEPORT_JUMP`, `STALE_GPS_FIX`, `NEAR_BOUNDARY`, `OFF_NETWORK`, `SHARED_DEVICE`, `EXCESSIVE_ADJUSTMENTS` (≥ 3 đơn giải trình/tháng). Giới hạn tốc độ `5 lượt/phút/tài khoản` (`ERR_RATE_LIMITED`).
  * **Khớp ca chính xác khi giao ca:** khi `CHECK_OUT`, backend ưu tiên khớp ca đã có sự kiện `CHECK_IN` mở gần nhất (không phân biệt nguồn `EMPLOYEE_GEOFENCE`, `HR_MANUAL` hay `DEVICE`) để tránh khớp nhầm sang ca kế tiếp tại thời điểm giao ca đêm → ngày. Khi cần độ tin cậy vật lý tuyệt đối, kết hợp máy chấm công (`source = 'DEVICE'`).
* **Cổng nhân viên trên điện thoại:** ca gần nhất hiển thị đầu màn cùng **tên vị trí công việc**, ngày/giờ và hành động chấm công; lịch tuần và mục yêu cầu ở phía dưới. Nút vào/ra ca đủ lớn để thao tác một tay; hiển thị trạng thái định vị, lỗi rõ ràng và sự kiện chấm công gần nhất. Dùng Live API, không giả lập vị trí/giờ hay dữ liệu nhân viên.
* **Lịch theo ngày và tổng quan cá nhân:** hiển thị bảy ngày của tuần với trạng thái có ca/không có ca theo lịch `PUBLISHED`; gộp hai đoạn 6 giờ liền nhau của cùng ca và cùng vị trí thành một thẻ 12 giờ, không tính thành hai ca. Đưa giờ ca kế tiếp và module lên đầu màn; không lặp tên vị trí cố định trong nhiều thẻ tổng quan. Hiển thị giờ đã đối soát, OT, giờ đêm, ngoại lệ công và phiếu lương mới nhất chỉ theo phạm vi tài khoản nhân viên. Nếu có bảng công và điều khoản lương ổn định, có thể hiển thị **lương cơ bản theo công đã ghi nhận** như một ước tính riêng, không gọi là lương thực nhận và không cộng OT/phụ cấp hay trừ BH/thuế khi chưa đủ dữ liệu; nếu thiếu dữ liệu thì hiển thị trạng thái chờ HR.
* **Đối chiếu:** phân bổ từng khoảng làm việc thực tế vào suất phân công đã công bố, ca đêm qua 00:00, ngày nghỉ hàng tuần của **nhân viên**, ngày lễ và ranh giới tháng. Cắt tại 00:00, 06:00, 22:00, đầu/cuối kỳ, đầu/cuối ngày lễ và ranh giới phiên bản điều khoản lương; không đếm một phút hai lần. Tính giờ đêm trong khung 22:00–06:00. Công làm ngoài lịch, OT thực tế vượt phê duyệt hoặc làm trong nghỉ phép phải được xác minh riêng; không tự xóa giờ đã ghi.
* **Quy trình duyệt:** Employee xem bảng công và gửi yêu cầu sửa kèm lý do; TEAM_LEAD chỉ xác nhận sự hiện diện trong tổ, không được tự sửa sự kiện gốc; MANAGER xác nhận công/OT theo lịch sản xuất; HR quyết định ngoại lệ và chốt kỳ. HR không được tự duyệt yêu cầu sửa công do chính mình tạo nếu có xung đột vai trò: MANAGER duyệt thay. ADMIN vận hành tài khoản, không xem chi tiết lương. Chỉ HR xem toàn bộ lương; Employee xem phiếu lương của mình; Manager/Team Lead chỉ xem công cần xử lý trong phạm vi, không xem lương hợp đồng hoặc khấu trừ.
* **Khóa kỳ:** `OPEN → REVIEW → LOCKED` cho bảng công; `DRAFT → REVIEW → FINALIZED → PAID` cho lương. Cấm sửa trực tiếp dữ liệu đã khóa. Sửa sau khóa bằng phiên bản điều chỉnh có tham chiếu kỳ gốc, lý do, người duyệt và khoản chênh lệch ghi vào kỳ sau hoặc phát hành lại theo quy trình; không xóa/sửa phiếu cũ. Chốt lương cần bảng công `LOCKED`, không còn ngoại lệ chưa giải quyết, chính sách lương hợp lệ và bản tính không lỗi. Không tự đánh dấu `PAID` khi chưa có xác nhận thanh toán.

### 3.7.2. Công thức và cấu phần phiếu lương

`Thu nhập trước khấu trừ = lương cơ bản theo công hưởng lương + phần lương OT + phần cộng thêm giờ đêm + phụ cấp/thưởng chịu hoặc không chịu thuế theo phân loại + điều chỉnh hợp lệ`. `Thực lĩnh = thu nhập trước khấu trừ − phần bảo hiểm NLĐ − thuế TNCN khấu trừ − tạm ứng và các khoản trừ hợp lệ`. Tách phần doanh nghiệp đóng bảo hiểm thành chi phí doanh nghiệp, **không** trừ lần hai vào thực lĩnh. Tính tiền bằng `NUMERIC`/`Decimal`, thời lượng bằng phút nguyên; chỉ làm tròn tiền tại cấp dòng theo chính sách phiên bản và lưu số chưa làm tròn để đối soát.

* Đơn giá lương tháng quy đổi theo số giờ/ngày làm việc bình thường của tháng tương ứng; đơn giá trả OT thực tế theo Điều 55 Nghị định 145/2020/NĐ-CP, loại trừ các khoản không thuộc căn cứ theo quy định. Không dùng chung một mẫu số cố định cho mọi kỳ.
* **Kỳ trả và bằng chứng thanh toán:** lưu lịch trả lương đã thỏa thuận, ngày đến hạn, ngày thực trả, số tiền đã trả và chứng từ/đối soát; mỗi lần trả có bảng kê thể hiện lương, OT, lương đêm và các khoản khấu trừ. Trường hợp chậm trả phải gắn lý do, số ngày chậm và khoản đền bù nếu đủ điều kiện theo Điều 97 Bộ luật Lao động 2019; trạng thái `FINALIZED` không được tự chuyển thành `PAID` trước khi xác nhận thanh toán. Khi chấm dứt hợp đồng, đưa các khoản còn phải thanh toán và ngày nghỉ năm chưa sử dụng vào luồng quyết toán riêng theo Điều 48 và Điều 113 Bộ luật Lao động 2019.
* OT vào ngày thường/nghỉ hàng tuần/ngày lễ hoặc ngày nghỉ có hưởng lương: mức tối thiểu lần lượt **150%/200%/300%** tiền lương giờ theo căn cứ pháp luật. Giờ làm đêm trả thêm ít nhất **30%**. OT ban đêm còn có khoản cộng thêm **20%** theo căn cứ làm việc ban ngày tương ứng; công thức kết hợp và căn cứ phải theo Điều 57 Nghị định 145/2020/NĐ-CP, không cộng gộp máy móc các tỷ lệ thành một hằng số cho mọi trường hợp. Ngày lễ hưởng lương phải được thể hiện riêng để tránh bỏ sót hoặc trả trùng lương ngày lễ.
* Bảo hiểm là các dòng riêng theo loại, đối tượng, căn cứ đóng, trần/sàn và ngày hiệu lực; tỷ lệ tham chiếu với lao động Việt Nam là BHXH **8%**, BHYT **1,5%**, BHTN tối đa **1%** theo quy định tương ứng, nhưng phải kiểm tra chính sách hiệu lực và nhóm tham gia trước khi chốt. Thuế TNCN theo tình trạng cư trú, thu nhập chịu thuế, khoản miễn/giảm, người phụ thuộc và biểu thuế có hiệu lực tại kỳ chi trả; từ năm tính thuế 2026 mức giảm trừ bản thân **15,5 triệu/tháng**, mỗi người phụ thuộc **6,2 triệu/tháng**. Khoản OT, phụ cấp và các khoản giảm trừ phải có mã phân loại thuế rõ ràng; thiếu dữ liệu thuế thì báo lỗi, không tự gán thuế bằng 0.
* Biểu thuế lũy tiến cho thu nhập tiền lương của cá nhân cư trú áp dụng từ kỳ tính thuế 2026 gồm **5 bậc** theo Luật Thuế TNCN 109/2025/QH15; phải phiên bản hóa biểu thuế và phân biệt **tháng phát sinh công**, **ngày chi trả** và **kỳ tính thuế** khi tính/điều chỉnh. Bảo hiểm người lao động và phần doanh nghiệp đóng phải có hai nhóm dòng riêng; không lấy tổng thu nhập làm căn cứ bảo hiểm nếu các cấu phần không thuộc diện đóng.
* Phụ cấp ca/ăn/đi lại, thưởng, tạm ứng, bồi thường và các khoản khác có cấu hình công thức, giới hạn, hiệu lực, chứng từ và phân loại bảo hiểm/thuế riêng. Cấm dùng một trường `deduction` tùy ý để trừ tiền mà không có căn cứ, người phê duyệt và giải thích trên phiếu. Nếu là khấu trừ bồi thường thiệt hại, kiểm tra giới hạn theo Điều 102 Bộ luật Lao động 2019.

**Nguồn pháp lý để kiểm tra phiên bản chính sách:** [Bộ luật Lao động 2019 (văn bản hợp nhất)](https://vanban.chinhphu.vn/?docid=217002&pageid=27160), [Nghị định 145/2020/NĐ-CP](https://vanban.chinhphu.vn/default.aspx?docid=201967&pageid=27160), [Nghị định 293/2025/NĐ-CP](https://xaydungchinhsach.chinhphu.vn/nghi-dinh-so-293-2025-nd-cp-quy-dinh-muc-luong-toi-thieu-doi-voi-nguoi-lao-dong-lam-viec-theo-hop-dong-lao-dong-119251110172808433.htm), [Nghị định 399/2026/NĐ-CP](https://vanban.chinhphu.vn/?docid=220166&pageid=27160&typegroupid=4), [Luật BHXH 2024](https://baohiemxahoi.gov.vn/tintuc/Pages/linh-vuc-bao-hiem-y-te.aspx?CateID=0&ItemID=23352), [Luật Thuế TNCN 109/2025/QH15](https://vanban.chinhphu.vn/?docid=216495&pageid=27160) và [Nghị quyết 110/2025/UBTVQH15](https://xaydungchinhsach.chinhphu.vn/nghi-quyet-110-2025-ubtvqh15-dieu-chinh-muc-giam-tru-gia-canh-cua-thue-thu-nhap-ca-nhan-119251110101313787.htm). Khi phát hành chính sách mới, HR xác nhận căn cứ pháp lý, phạm vi đối tượng và ngày hiệu lực trước khi kích hoạt trong `payroll_policies`.

### 3.7.3. Dữ liệu, API và màn hình đề xuất

* Bảng mới trong schema `slotsync`: `employment_terms` (phiên bản hợp đồng, loại lương tháng, thời hạn, giờ chuẩn, ngày nghỉ), `compensation_terms` (lương, phụ cấp, căn cứ BH có hiệu lực), `attendance_geofences` (khuôn viên, dung sai biên, dải IP Wi-Fi xưởng, cấu hình QR cổng), `attendance_gates` (cổng chấm công QR động HMAC, bật RLS), `attendance_events` (bản gốc bất biến kèm `risk_score`, `risk_level`, `fraud_flags`, `device_hash`, `coord_hash`, `gate_id`), `attendance_adjustments` (yêu cầu, quyết định), `attendance_entries` (khoảng công đối chiếu có nguồn), `timesheet_periods` và `timesheet_lines` (snapshot & khóa công), `payroll_policies` (phiên bản hiệu lực, luật/tỷ lệ/qui tắc làm tròn), `payroll_periods`, `payroll_runs`, `payslips`, `payslip_lines` (snapshot nguồn, công thức, tiền và trạng thái). FK nhân viên/kỳ; unique nhân viên-kỳ-phiên bản; không cho hai khoảng hiệu lực điều khoản lương chồng nhau; ràng buộc tránh sự kiện nhập trùng, kiểm tra khoảng thời gian hợp lệ, RLS cho **mọi bảng**. Dữ liệu nhạy cảm (lương, mã số thuế, tài khoản nhận lương) tách quyền, không đưa vào API danh sách nhân viên của Manager/Team Lead.
* API `/api/v1`: HR quản lý `employment-terms`, `compensation-terms`, `payroll-policies`; Employee `GET /me/attendance`, `POST /me/attendance-adjustments`, `GET /me/payslips`; Team Lead/Manager đọc và xác nhận `attendance-exceptions` trong phạm vi; HR import `attendance-events`, duyệt `attendance-adjustments`, chạy/khóa `timesheets/{period}`, tạo/tính lại/chốt `payroll/{period}` và đọc phiếu. Mọi lệnh chốt dùng transaction, kiểm tra revision/idempotency key và audit trước/sau; API tính lại chỉ tạo phiên bản nháp, không thay phiếu đã chốt.
* FE: `/hr/employees` thêm tab **Hợp đồng & lương** chỉ HR thấy; `/hr/attendance` có bảng theo ngày/ca, cảnh báo thiếu chấm và luồng duyệt; `/hr/payroll` có các bước **Kiểm tra dữ liệu → Xem bảng công → Tính nháp → Đối soát → Chốt** và bảng giải thích từng dòng; `/employee/attendance` và `/employee/payslips` tối ưu mobile. Cảnh báo cụ thể theo người/ngày trước khi cho chốt, không che lỗi bằng tổng tiền cuối kỳ.

### 3.7.4. Thứ tự thực hiện và tiêu chí nghiệm thu

1. **Chốt quy chế doanh nghiệp:** ngày trả lương, giờ chuẩn/nghỉ giữa ca của ca 12h, ngày nghỉ hàng tuần theo người, công hưởng lương, chính sách ca đêm/phụ cấp, quy trình sửa công, mức lương và loại tham gia bảo hiểm/thuế; ghi thành chính sách có hiệu lực. Những mục này là dữ liệu cần HR cấu hình, không được tự suy đoán từ lịch năm.
2. **Nhân sự & công:** migration + model/repository/viewmodel/API; giao diện HR/Employee; nhập sự kiện thật hoặc seed chính thức để thử nghiệm; đối chiếu ca và ngoại lệ, duyệt và khóa bảng công.
3. **Lương tháng:** engine thuần tính toán có phiên bản chính sách và snapshot đầu vào; phiếu lương nháp/đối soát; phân quyền; khóa kỳ, điều chỉnh kỳ đã chốt và xuất bảng/phiếu.
4. **Kiểm chứng bắt buộc:** đủ công được đủ lương tháng; nghỉ không lương/đi muộn; phép có lương; đổi lương giữa tháng; ca 19:00–07:00 qua ngày lễ/đầu tháng; OT ngày thường/nghỉ tuần/lễ, OT đêm; nghỉ giữa ca; thiếu/đúp chấm; người nghỉ việc giữa tháng; người phụ thuộc, trần bảo hiểm; sửa công sau khóa; chạy lại cùng dữ liệu ra cùng kết quả; Manager/Team Lead/Admin không truy cập lương trái quyền; `tsc --noEmit` và kiểm thử Backend đạt.

**Căn cứ nghiên cứu (tra cứu 02/12/2026):** [Bộ luật Lao động 2019, văn bản hợp nhất 18/VBHN-VPQH](https://vanban.chinhphu.vn/?docid=217002&pageid=27160) (Điều 94, 96, 98, 104–113); [Nghị định 145/2020/NĐ-CP](https://vanban.chinhphu.vn/?docid=201967&pageid=27160) (Điều 55–57); [BHXH Việt Nam về tỷ lệ đóng](https://baohiemxahoi.gov.vn/tintuc/Pages/chinh-sach-ho-tro-nguoi-lao-dong-tu-quy-bhtn.aspx?CateID=0&ItemID=24900); [Luật Việc làm 2025 về BHTN](https://baohiemxahoi.gov.vn/tintuc/Pages/hoat-dong-bhxh-viet-nam.aspx?CateID=0&ItemID=25520&OtItem=date); [Luật Thuế TNCN 109/2025/QH15](https://congbao.chinhphu.vn/van-ban/luat-so-109-2025-qh15-468671.htm); [mức giảm trừ gia cảnh 2026](https://xaydungchinhsach.chinhphu.vn/quy-dinh-giam-tru-gia-canh-trong-thue-thu-nhap-ca-nhan-119260327071750084.htm). Trước khi vận hành trả lương thật, HR/C&B cần xác nhận quy chế nội bộ và chính sách hiệu lực tại kỳ tính.

### 3.7.5. Tuân thủ pháp luật Việt Nam về Bảo vệ dữ liệu cá nhân, An ninh mạng & Giao dịch điện tử

Rà soát theo khung **Luật Bảo vệ dữ liệu cá nhân số 91/2025/QH15** (hiệu lực 01/01/2026), **Nghị định 356/2025/NĐ-CP** (thay thế NĐ 13/2023 đã hết hiệu lực), **Luật An ninh mạng số 116/2025/QH15** (hiệu lực 01/07/2026), **Nghị định 333/2026/NĐ-CP** và **Luật Giao dịch điện tử số 20/2023/QH15**:

* **Minh bạch & phân loại dữ liệu cá nhân nhạy cảm:** cung cấp trang công khai `/privacy` (gắn liên kết tại màn hình đăng nhập và màn hình chấm công), phân biệt rõ dữ liệu cơ bản (hồ sơ ca, kỹ năng) với **dữ liệu cá nhân nhạy cảm** theo Điều 4 NĐ 356/2025/NĐ-CP gồm: dữ liệu vị trí chấm công GPS (không lưu tọa độ thô, chỉ lưu `coord_hash`), thông tin lương/tài khoản ngân hàng và thông tin xác thực điện tử (mật khẩu băm Argon2).
* **Sự đồng ý kiểm chứng được & quyền rút lại đồng ý:** trước khi sử dụng chấm công GPS, nhân viên được thông báo rõ đây là dữ liệu cá nhân nhạy cảm (khoản 4 Điều 6 NĐ 356/2025), tự nguyện đánh dấu ô **không tích sẵn** (khoản 3 Điều 6 NĐ 356/2025, Điều 9 Luật 91/2025). Hệ thống lưu bằng chứng đồng ý bất biến tại bảng `slotsync.data_privacy_consents` (bật RLS; lưu `user_id`, thời điểm, `policy_version`, `consent_text_snapshot`, `ip_address`) thông qua API `GET/POST /api/v1/attendance/me/gps-consent`. Nhân viên có thể **rút lại đồng ý** bất cứ lúc nào (Điều 10 Luật 91/2025); khi đã rút đồng ý, backend chặn chấm công GPS (`ERR_GPS_CONSENT_WITHDRAWN`) và nhân viên vẫn sử dụng được luồng giải trình chấm công.
* **Thời hạn giải quyết quyền của chủ thể dữ liệu (Điều 4 Luật 91/2025 & Điều 5 NĐ 356/2025):** phản hồi/hướng dẫn trong **02 ngày làm việc**; xem/chỉnh sửa/cung cấp trong **10 ngày** (15 ngày nếu cần bên thứ ba); rút đồng ý/hạn chế/phản đối trong **15 ngày** (20 ngày nếu cần bên thứ ba); xóa dữ liệu trong **20 ngày** (30 ngày nếu cần bên thứ ba).
* **Lưu trữ đám mây & ứng phó sự cố 72 giờ:**
  * Lưu trữ dữ liệu **người lao động của chính tổ chức** trên điện toán đám mây thuộc trường hợp miễn lập hồ sơ chuyển dữ liệu xuyên biên giới theo khoản 6 Điều 20 Luật 91/2025/QH15 (nếu mở rộng xử lý dữ liệu khách hàng bên ngoài phải lập hồ sơ theo khoản 2 Điều 20).
  * Quy trình ứng phó vi phạm bảo vệ dữ liệu: thông báo cơ quan chuyên trách (Bộ Công an) chậm nhất **72 giờ** kể từ khi phát hiện (khoản 1 Điều 23 Luật 91/2025, Mẫu 08 theo khoản 2 Điều 28 NĐ 356/2025); riêng sự cố liên quan **dữ liệu vị trí** phải thông báo đồng thời cho người lao động bị ảnh hưởng trong vòng **72 giờ** (điểm a khoản 1 Điều 29 NĐ 356/2025).
  * Nhật ký hệ thống (`audit_logs`) duy trì tối thiểu **12 tháng** (tham chiếu Điều 20 khoản 3 NĐ 333/2026) và sẵn sàng phối hợp xử lý sự cố an ninh mạng (Điều 40–41 Luật 116/2025).
* **Ranh giới giao dịch điện tử (Luật 20/2023/QH15 & NĐ 23/2025/NĐ-CP):** bản ghi `employment_terms` chỉ là tham số tính công/lương nội bộ, **không thay thế hợp đồng lao động điện tử có chữ ký số**; các bước xác nhận OT, giải trình công và khóa kỳ công đều lưu thông điệp dữ liệu + người duyệt + thời điểm làm chứng cứ đối soát.
* **Không gắn mã theo dõi quảng cáo:** hệ thống không tích hợp Google Analytics, Facebook Pixel hay SDK quảng cáo bên thứ ba.



---

# Giai đoạn 4 — Kế hoạch triển khai, dữ liệu chuẩn và nghiệm thu

## 4.1. Bộ dữ liệu chuẩn và Chứng minh tính khả thi công suất (Đã hiệu chỉnh)

Để khắc phục lỗ hổng thiếu hụt công suất ở phiên bản cũ, bộ dữ liệu chuẩn 30 nhân viên được thiết kế lại bảo đảm **dư công suất tự nhiên $\sim 25\%$**, giúp CP-SAT có không gian tối ưu nguyện vọng và dự phòng tái lập:

* **Cơ cấu 30 nhân viên giả lập (4 tổ):**
  * **Tổ A (8 người):** 6 Vận hành + 2 Bảo trì (trong đó 1 Bảo trì có thêm chứng nhận Vận hành).
  * **Tổ B (8 người):** 6 Vận hành + 2 Bảo trì (trong đó 1 Bảo trì có thêm chứng nhận Vận hành).
  * **Tổ C (7 người):** 5 Vận hành + 2 Bảo trì (trong đó 1 Bảo trì có thêm chứng nhận Vận hành).
  * **Tổ D (7 người):** 5 Vận hành + 2 Bảo trì (trong đó 1 Bảo trì có thêm chứng nhận Vận hành).
  * *Tổng cộng:* **22 Vận hành** và **8 Bảo trì** (4 người đa kỹ năng).
* **Định biên tiêu chuẩn mỗi ca (12 giờ):** **4 Vận hành + 1 Bảo trì = 5 người/ca**.
  * Nhu cầu mỗi ngày (2 ca): $8\text{ Vận hành} + 2\text{ Bảo trì} = 10\text{ người/ngày}$.
  * Nhu cầu cả tuần (14 ca): **$56\text{ suất Vận hành} + 14\text{ suất Bảo trì} = 70\text{ suất ca/tuần}$ ($840\text{ giờ công/tuần}$)**.
* **Chứng minh tính khả thi công suất tuần:**
  * Công suất tối đa theo luật mô phỏng ($4\text{ ca/tuần} = 48\text{h/tuần}$):
    * Vận hành: $22\text{ người} \times 4\text{ ca} = 88\text{ suất/tuần} \ge 56\text{ suất cần thiết}$ (**dư 32 suất**).
    * Bảo trì: $8\text{ người} \times 4\text{ ca} = 32\text{ suất/tuần} \ge 14\text{ suất cần thiết}$ (**dư 18 suất**).
  * Công suất theo chu kỳ luân phiên 42 ngày (Mốc Ngày 0 = Thứ Hai `04/01/2027`):
    * **Khối 1 (Ngày 0–20 — 3 tuần):** Tổ A & B trực **Ca ngày**; Tổ C & D trực **Ca đêm**.
      * Trong mỗi khối 21 ngày, tổ thứ nhất (A cho ngày, C cho đêm) phụ trách các ngày chẵn (`0, 2, 4, ..., 20` — 3 hoặc 4 ngày/tuần); tổ thứ hai (B cho ngày, D cho đêm) phụ trách các ngày lẻ (`1, 3, 5, ..., 19` — 3 hoặc 4 ngày/tuần).
      * Mỗi ngày trực, tổ phụ trách có 7–8 nhân sự (5–6 Vận hành, 2 Bảo trì), hoàn toàn đủ đáp ứng định biên `4 Vận hành + 1 Bảo trì` của ca đó mà **không phát sinh OT** trong điều kiện bình thường, đồng thời mỗi nhân viên chỉ làm $3\text{--}4\text{ ca/tuần}$ ($36\text{--}48\text{ giờ/tuần}$).
    * **Khối 2 (Ngày 21–41 — 3 tuần):** Đảo pha ca: Tổ C & D chuyển sang **Ca ngày** (C ngày chẵn, D ngày lẻ); Tổ A & B chuyển sang **Ca đêm** (A ngày chẵn, B ngày lẻ).
    * *Kiểm tra chuyển pha tại ranh giới Ngày 20 $\rightarrow$ Ngày 21:* Tại ngày 20 (ngày chẵn), Tổ C trực ca đêm (`19:00 ngày 20` $\rightarrow$ `07:00 ngày 21`). Sang ngày 21 (ngày lẻ), Ca ngày do Tổ D đảm nhiệm, còn Tổ C được nghỉ trọn ngày 21 (nghỉ $36\text{ giờ}$, đến `07:00 ngày 22` mới vào ca ngày). Hoàn toàn thỏa mãn quy tắc nghỉ tối thiểu $12\text{ giờ}$ (`BR03`) tại mọi điểm chuyển pha và lặp chu kỳ.

### Bộ 6 kịch bản dữ liệu thực nghiệm (Benchmark Datasets)

1. **DS01 — Tiêu chuẩn (Normal):** 30 nhân viên đầy đủ, 3 đơn nghỉ phép rải rác, 40 nguyện vọng cá nhân.
2. **DS02 — Thiếu hụt kỹ năng (Skill Shortage):** 3 nhân viên bảo trì nghỉ phép cùng tuần, buộc hệ thống huy động người đa kỹ năng hoặc đề xuất OT.
3. **DS03 — Biến động khẩn cấp & Chia ca (Emergency & Split-shift):** Đang chạy tuần chuẩn, 2 nhân viên vận hành nghỉ khẩn cấp cùng lúc, không có người nhận trọn ca 12h, buộc solver kích hoạt chia ca $6\text{h}+6\text{h}$.
4. **DS04 — Giao tuần & Ca đêm (Week Boundary):** Kiểm tra áp lực tại ranh giới Chủ Nhật $\rightarrow$ Thứ Hai đối với trần $48\text{h/tuần}$ và nghỉ $12\text{h}$.
5. **DS05 — Áp lực trần OT (OT Cap Stress):** Nhân viên đã có sẵn $20\text{h OT}$ trong tháng và $114\text{h OT}$ trong năm, kiểm tra khả năng chặn vượt trần $24\text{h/tháng}$ và $120\text{h/năm}$.
6. **DS06 — Kiểm thử tải mở rộng (Scalability):** Nhân bản dữ liệu lên **60 nhân viên** (2 dây chuyền) và **100 nhân viên** (3 dây chuyền) để đo thời gian hội tụ của CP-SAT và Greedy.

## 4.2. Lộ trình triển khai 4 tuần (Nhóm 3 thành viên)

Để bảo đảm hoàn thành đúng hạn trong 4 tuần mà không vỡ tiến độ, phạm vi được phân chia theo nguyên tắc **Vertical Slice (Hoàn thiện luồng lõi end-to-end ngay từ Tuần 2–3)**:

| Tuần             | Thành viên A (PM/BA + Frontend)                                                                     | Thành viên B (Backend + DB + API)                                                                                           | Thành viên C (Solver + Validator + QA)                                                                                             | Mốc nghiệm thu tuần                                                                                   |
| ----------------- | ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| **Tuần 1** | Chốt SRS v5.0, thiết kế Wireframe UI các màn hình chính, dựng khung Next.js + Auth UI         | Thiết kế ERD, viết migration Alembic, dựng Auth/RBAC, CRUD Nhân sự, Tổ, Kỹ năng, Ca & Định biên                   | Xây dựng module `RuleValidator` độc lập (`BR01–BR12`), bộ sinh dữ liệu seed 42 ngày (`DS01–DS06`)                   | Chạy được seed 30 nhân viên; 100% unit test quy tắc nghiệp vụ xanh                              |
| **Tuần 2** | Hoàn thiện UI Quản lý nhân sự, Cấu hình ca/định biên, Form Nguyện vọng & Đơn nghỉ     | Hoàn thiện API Nguyện vọng, Đơn nghỉ (kế hoạch/khẩn cấp), *Work Plan*, Audit Log & Worker hàng đợi PostgreSQL | Cài đặt `GreedySolver` và khung mô hình `CPSATSolver` (chế độ lập lịch tuần mới, hàm mục tiêu 5 tầng)           | Chạy end-to-end luồng: Nhập liệu $\rightarrow$ Chạy lập lịch $\rightarrow$ Xem nháp trên UI |
| **Tuần 3** | Hoàn thiện UI Bảng lịch tuần, Diff View, Luồng phản hồi OT, Đề xuất Team Lead & Sự cố    | Hoàn thiện API Chỉnh sửa tay (`revision`), Đề nghị/Phản hồi OT, Công bố lịch (ACID) & Thông báo In-app        | Hoàn thiện chế độ Tái lập lịch (khóa ca đã chạy, chia ca $6\text{h}+6\text{h}$, bảo vệ ca nguồn) & tối ưu 7 tầng | Hoàn thiện toàn bộ 12 `FR` mức `Must` và quy trình công bố có OT                           |
| **Tuần 4** | Hoàn thiện Dashboard, Responsive Mobile, tối ưu UX thông báo lỗi, viết hướng dẫn sử dụng | Đóng gói Docker Compose, viết script Backup/Restore, rà soát bảo mật & kiểm thử tải API ($p95$)                  | Chạy toàn bộ 24 kịch bản test (`T01–T24`), chạy thực nghiệm so sánh CP-SAT vs Greedy (`DS01–DS06`)                    | Đóng gói bản bàn giao hoàn chỉnh, báo cáo thực nghiệm và demo trực tiếp                    |

*Kế hoạch cắt giảm dự phòng (Contingency Plan):* Nếu đến cuối Tuần 2 tiến độ chậm hơn 2 ngày, nhóm sẽ ưu tiên giữ nguyên 100% `RuleValidator`, `CP-SAT`, `Greedy`, quy trình OT và Công bố; tạm giản lược `FR17` (lọc nâng cao) và `FR19` (xem trước chu kỳ 42 ngày trên UI).

## 4.3. Kế hoạch kiểm thử và nghiệm thu (24 Kịch bản chuẩn)

| Mã | Kịch bản kiểm thử                            | Dữ liệu / Thao tác                                                                                                   | Kết quả mong đợi                                                                                           | Truy vết           |
| --- | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ------------------- |
| T01 | Lập lịch tuần chuẩn đủ người             | Chạy CP-SAT trên `DS01`                                                                                             | Đạt 100% định biên, 0 phút OT, công bố thành công                                                    | FR05, FR10          |
| T02 | Lập lịch khi thiếu nhân sự                  | Chạy solver trên `DS02` (thiếu bảo trì)                                                                          | Bản nháp báo chính xác số phút thiếu theo từng đoạn; nút Công bố bị vô hiệu hóa (`422`)    | FR05, BR08          |
| T03 | Xung đột ca đêm giao tuần                   | Xếp nhân viên làm ca đêm Chủ Nhật (`19:00–07:00 T2`) và ca ngày Thứ Hai (`07:00–19:00 T2`)             | Hệ thống chặn do vi phạm nghỉ tối thiểu 12h (`BR03`)                                                  | BR01, BR03          |
| T04 | Ranh giới trần 48h giao tuần                  | Nhân viên làm ca đêm Chủ Nhật (7h rơi vào T2) + 4 ca 12h trong tuần mới (48h) = 55h                          | Hệ thống chặn do tổng giờ thực tế trong tuần vượt 48h (`BR04`)                                     | BR04                |
| T05 | Nghỉ phép kế hoạch trùng lịch công bố    | Nhân viên xin nghỉ đè lên ca đã `PUBLISHED`; Manager bấm duyệt ngay khi chưa tái lập                     | Hệ thống từ chối duyệt (`422`), yêu cầu tạo phương án thay thế đủ định biên trước         | FR04, BR10          |
| T06 | Nghỉ phép kế hoạch nhiều tuần lỗi 1 tuần | Đơn nghỉ vắt qua Tuần 1 và Tuần 2; Tuần 1 đủ người thay nhưng Tuần 2 thiếu người                       | Rollback toàn bộ giao dịch, không duyệt đơn nghỉ và không công bố nửa vời                        | BR10, NFR04         |
| T07 | Nghỉ khẩn cấp trước giờ vào ca            | Báo nghỉ khẩn cấp cho ca bắt đầu sau 3 giờ                                                                      | Ghi nhận mất khả dụng ngay, tự động tạo nháp tái lập và cảnh báo trên Dashboard                 | BR10                |
| T08 | Nghỉ giữa ca khi ca đang chạy                | Ca bắt đầu lúc `07:00`, nhân viên báo nghỉ lúc `10:30`                                                     | Không sửa lịch sử phân công; tạo bản ghi `incidents` (`OPEN`) để Manager xử lý ngoại tuyến   | BR09                |
| T09 | Tái lập lịch mở chia ca 6h+6h                | Chạy tái lập trên `DS03` khi không có ai làm được trọn ca 12h                                              | Solver chia ca tại điểm giữa (`01:00` hoặc `13:00`), gán 2 nhân viên khác nhau phủ đủ 2 đoạn | FR08, BR06          |
| T10 | Chặn chia ca cho cùng 1 người                | Chỉnh tay gán cùng 1 nhân viên vào cả 2 đoạn dưới dạng chia ca                                              | Hệ thống từ chối hoặc hợp nhất thành ca nguyên vẹn theo quy tắc `BR06`                            | BR06                |
| T11 | Điều chuyển gây thiếu ca nguồn             | Chỉnh tay hoặc đề xuất rút nhân viên từ ca khác đang vừa đủ định biên sang bù ca thiếu               | Hệ thống loại phương án vì vi phạm bảo vệ ca nguồn (`BR05`)                                       | BR05                |
| T12 | Quy trình đề nghị & xác nhận OT            | Phân công ngoài *work plan* $\rightarrow$ gửi OT $\rightarrow$ Manager thử công bố khi OT còn `PENDING` | Chặn công bố (`WAITING_OT`); sau khi Employee bấm `ACCEPTED` mới cho phép công bố                  | FR09, BR07          |
| T13 | Nhân viên từ chối hoặc hết hạn OT         | Employee bấm `REJECTED` hoặc quá `expires_at`                                                                    | Nháp chuyển trạng thái `INVALID`, thông báo cho Manager chạy tái lập tìm người khác             | FR09, UC04          |
| T14 | Đổi giờ phân công sau khi đã đồng ý OT | OT đã `ACCEPTED`, Manager chỉnh lại giờ hoặc đổi ca của suất phân công đó                               | Bản ghi OT cũ tự động hủy (`CANCELLED`), phát sinh đề nghị OT mới buộc xác nhận lại           | BR07                |
| T15 | Chặn vượt trần OT ngày/tháng/năm          | Xếp OT trên tập `DS05` (đã tích lũy 20h/tháng, 114h/năm)                                                     | Hệ thống chặn mọi phân công làm vượt quá `6h/ngày`, `24h/tháng` hoặc `120h/năm`            | BR04                |
| T16 | Chứng nhận hết hạn giữa ca                  | Chứng nhận `CERT_OP` hết hạn lúc `12:00`, xếp nhân viên vào ca ngày `07:00–19:00`                      | Hệ thống loại nhân viên khỏi cả đoạn 1 (`07:00–13:00`) vì không đủ hiệu lực trọn đoạn     | BR02                |
| T17 | Dữ liệu nguồn đổi khi solver đang chạy    | HR thu hồi chứng nhận của nhân viên trong lúc job tối ưu đang chạy                                           | Worker phát hiện lệch `data_fingerprint`, không lưu đè kết quả lỗi thời                           | BR11, NFR04         |
| T18 | Đổi phiên bản quy tắc nghiệp vụ           | Manager tạo `rule_versions` mới (ví dụ đổi trần giờ tuần) khi đang có bản `DRAFT`                       | Bản `DRAFT` cũ tự động chuyển sang `STALE`, bắt buộc kiểm tra/chạy lại                          | FR22, BR11          |
| T19 | Công bố đồng thời (Concurrency)             | Hai tab/request của Manager cùng gửi `POST /schedules/{id}/publish` với cùng `revision`                        | Request đầu tiên trả `200 OK` (`PUBLISHED`), request thứ hai nhận `409 Conflict`                   | NFR04, NFR12        |
| T20 | Lỗi / Timeout của Solver                       | Giả lập solver vượt quá $10\text{s}$ hoặc gặp ngoại lệ                                                       | Job báo `FAILED`, lịch `PUBLISHED` hiện hành và bản nháp trước đó nguyên vẹn                  | NFR05               |
| T21 | Kiểm soát phân quyền & Bảo mật dữ liệu   | Employee gọi API xem lịch đồng nghiệp hoặc gọi API công bố lịch; Admin thử công bố lịch                   | Hệ thống trả về `403 Forbidden`, không rò rỉ dữ liệu nhạy cảm                                     | NFR02, NFR03        |
| T22 | Thông báo In-app & Audit Log                   | Thực hiện công bố lịch, duyệt nghỉ, phản hồi OT                                                                | Thông báo gửi đúng `user_id` nhận; `audit_logs` lưu đầy đủ `before_state` và `after_state` | FR16, FR18          |
| T23 | Sao lưu và khôi phục dữ liệu               | Chạy script backup PostgreSQL, xóa dữ liệu mẫu và thực hiện restore                                             | Khôi phục toàn vẹn 100% dữ liệu và lịch sử chạy thực nghiệm                                        | NFR09               |
| T24 | Khả năng sử dụng & Hiệu năng API           | Kiểm thử giao diện trên Chrome/Firefox/Mobile; đo tải 10 người dùng đồng thời                               | Ca đêm hiển thị rõ `T -> T+1`; API đọc $p95 \le 1\text{s}$, API ghi $p95 \le 2\text{s}$           | NFR01, NFR06, NFR07 |

### 4.3.1. Công cụ kiểm chứng bổ sung ngày 06/12/2026

Chạy từ thư mục `backend`, sau `alembic upgrade head` và nạp dữ liệu bằng seed chính thức. Test tích hợp dùng PostgreSQL thực với giao dịch ngoài và savepoint; bản ghi kiểm thử được rollback, không tạo file mock hoặc dữ liệu frontend giả.

```powershell
python -m pytest -q
python -m scripts.test_live_api --base-url http://127.0.0.1:8000
python -m scripts.benchmark_solvers --week 2027-01-04 --runs 5 --time-limit 10
python -m scripts.load_test_api --base-url http://127.0.0.1:8000 --workers 10 --samples 10
```

* **Phân quyền:** `tests/test_attendance_scope.py` kiểm tra sáu vai trò qua HTTP và ViewModel, đọc/xác nhận ngoài tổ/module, liên kết module hết hạn, tham chiếu dòng của người khác, duyệt giải trình sau khóa, trigger chống sửa trực tiếp, quyền đọc kế hoạch và chặn tối ưu tuần ngoài phạm vi. `tests/test_planning_flow.py` theo hợp đồng hàm hiện tại và công bố nguồn năm/tháng trước khi sinh tuần.
* **Live API:** `scripts/test_live_api.py` dùng sáu tài khoản của seed chính thức, kiểm tra đăng nhập, quyền tài khoản, cô lập lương, cấm công bố với năm vai trò khác Manager và quyền đọc công. Chỉ ghi phiên xác thực; không công bố/sửa lịch. Nếu database chưa có kỳ công, các vòng kiểm tra dòng công qua HTTP trực tiếp không có dữ liệu để chạy; test tích hợp có rollback vẫn kiểm tra trường hợp này. Có thể cấu hình mật khẩu qua `SLOTSYNC_TEST_PASSWORD`.
* **Benchmark:** `scripts/benchmark_solvers.py` lấy snapshot thực bằng `ScheduleViewModel.build_snapshot`, chỉ tạo biến thể thử nghiệm trong bộ nhớ. DS01 thêm 3 khoảng nghỉ ngắn và 40 nguyện vọng; DS02 cho 3 nhân viên bảo trì nghỉ; DS03 tách một ca để kiểm chứng hai nghỉ khẩn cấp và hai người nhận nửa ca; DS04 thêm ca biên trước tuần; DS05 dời sang tuần tháng 7 để tách đúng 20h OT trong tháng và 114h trong năm, phân bố ledger không vượt trần ngày; DS06 nhân bản nhân sự trong bộ nhớ lên 60/100 người. Xuất hash nguồn/biến thể, số phút thiếu/OT, số đoạn chia, vi phạm, trạng thái và thời gian. Thiếu người ở DS02/DS04/DS05 được báo đúng, không gọi bản nháp là đủ điều kiện công bố. Script trả mã lỗi khi vi phạm ràng buộc cứng, solver lỗi hoặc DS01/DS03/DS06 không phủ đủ.
* **Tải API:** `scripts/load_test_api.py` đo p95 đọc và refresh phiên đăng nhập với 10 phiên đồng thời, 100 mẫu mỗi loại; ngưỡng đọc 1s, ghi 2s. Đây là phép đo các endpoint được ghi trong kết quả, không thay cho tải công bố lịch/đối soát/lương hoặc kiểm tra trình duyệt Chrome/Firefox/Mobile. Đăng xuất thu hồi toàn bộ phiên của tài khoản nên chỉ chạy bằng tài khoản nghiệm thu trên môi trường kiểm chứng riêng.
* **Backup/restore T23:** `scripts/database_backup.py` dùng `pg_dump`/`pg_restore` PostgreSQL 16+; snapshot `REPEATABLE READ` dùng chung cho dump và checksum từng bảng, kèm checksum archive. Không đưa mật khẩu vào argv/log. Restore yêu cầu database đích rỗng và khác nguồn; không tự xóa hoặc ghi đè dữ liệu có sẵn. Sau restore so sánh số dòng và hash nội dung tất cả bảng `slotsync` với manifest của backup.

```powershell
python -m scripts.database_backup backup --archive C:\backups\slotsync.dump
# Đặt SLOTSYNC_RESTORE_DATABASE_URL bằng kết nối database kiểm chứng riêng, rỗng.
python -m scripts.database_backup verify --archive C:\backups\slotsync.dump --target-url-env SLOTSYNC_RESTORE_DATABASE_URL
```

Kết quả ngày 06/12/2026: 42 test backend đạt, Ruff trên các file Python được sửa đạt; frontend production build và typecheck đạt; Live API đăng nhập/kiểm tra quyền đủ sáu vai trò đạt. Benchmark 5 lần/thuật toán, giới hạn 10s, snapshot nguồn `735a55cc7b84bd7c8d37a8136a3ebb555daa925293bd584f4d3e7ec1049f7c7f`: không có vi phạm cứng; DS01/DS03/DS06 đủ người, DS03 có 2 đoạn chia; DS02 thiếu 2.880 phút ở cả hai thuật toán, DS04 Greedy thiếu 720 phút còn CP-SAT đủ, DS05 chặn OT và báo thiếu 50.400 phút. CP-SAT với 100 người có median 1.421ms, max 1.527ms; đây là kết quả máy/môi trường hiện tại, không cam kết hiệu năng triển khai khác. Lần đo tải cuối với 10 phiên, 100 mẫu/loại: p95 `GET /attendance/periods` 0,1886s và `POST /auth/refresh` 0,3459s; nguồn chưa có kỳ công nên phép đo đọc này có tập kết quả rỗng, không đại diện tải đối soát hay truy vấn công lớn. Docker, backup/restore đầu cuối và kiểm tra trình duyệt chưa được nghiệm thu tại môi trường này do chưa có Docker/PostgreSQL client tools, database restore riêng và lượt kiểm tra UI; không đánh dấu T23/T24 hoàn tất chỉ dựa vào các lệnh trên.

### 4.3.2. Kết quả nghiệm thu bổ sung ngày 07/12/2026

Kết quả này cập nhật trạng thái chờ của lần kiểm tra 06/12.

#### BYPASSRLS và phân quyền

Đã chuyển kết nối thực sang `slotsync_api`/`slotsync_worker`, tách owner bảo trì và áp dụng đến Alembic `0010_rls_personal_side_effects`. Kiểm tra bằng login API thật cho thấy `rolsuper=false`, `rolbypassrls=false`, không sở hữu bảng và không đọc được nhân viên khi thiếu ngữ cảnh. **60/60 test backend đạt** trên database restore, gồm sáu vai trò, phạm vi công/lương, khóa kỳ, ngữ cảnh sau commit/pool, giả nhãn role và giới hạn worker. Runtime không cho tắt yêu cầu RLS. Chuỗi `alembic upgrade head` từ database trống đạt trên PostgreSQL 18; đã sửa tham chiếu bảng legacy `role_permissions` để khởi tạo mới không lỗi. Chưa xác nhận chuỗi migration trên PostgreSQL 16 container.

#### Backup/restore — T23

**Đạt trên PostgreSQL 18.7 cục bộ biệt lập:** nguồn chỉ được đọc; backup dùng snapshot nhất quán, archive checksum và manifest. Restore vào database rỗng của cluster mới chỉ lắng nghe loopback, xác thực SCRAM; **51/51 bảng** khớp số dòng và hash nội dung. Role runtime/ACL được cấp lại sau restore. Tiếp đó 60 test backend và luồng API ghi thực đạt: đăng nhập, nguyện vọng, tạo/hủy nghỉ, tối ưu qua worker riêng, validate/review/publish, lịch cá nhân, thông báo/audit, cô lập lương và nghỉ khẩn cấp kích hoạt worker tái lập. Hai job cuối đều `SUCCEEDED/OPTIMAL`. Thao tác nghiệm thu ghi chỉ chạy trên bản restore dùng một lần; cluster đã dừng sau kiểm tra.

Bằng chứng cuối: `%TEMP%\slotsync-restore-au2dpbx5` (archive, manifest, cluster đã dừng); log `%TEMP%\slotsync-acceptance-final.log`. Đây là tệp tạm ngoài repository, có thể bị hệ điều hành dọn. Backup chứa dữ liệu nguồn, cần bảo vệ như dữ liệu thật. Script không xóa/ghi đè nguồn hoặc đích có dữ liệu.

```powershell
# Từ backend; công cụ PostgreSQL cùng hoặc mới hơn phiên bản nguồn.
python -m scripts.verify_backup_local --pg-bin C:\path\to\pgsql\bin
```

Script cũng kiểm tra migration trên database trống riêng. Workflow ghi từ chối chạy nếu không có cờ database dùng một lần và kết nối loopback đúng đích nghiệm thu.

#### Trình duyệt — phần UI của T24

Cypress 16.5 dùng Live API và login PostgreSQL thực với RLS: **Edge 158 đạt 7/7, Firefox 161 đạt 7/7**. Kiểm tra đăng nhập/định danh đủ sáu vai trò, ranh giới quyền lương, chặn trang không được phép; Employee xem lịch và công ở viewport 390×844, không tràn ngang. Chờ dữ liệu tải xong trước kiểm tra/chụp ảnh; không stub response hoặc dùng mock frontend. Ảnh ở `%TEMP%\slotsync-browser-evidence\roles.cy.js`.

Đây là Edge/Firefox desktop và viewport mobile; chưa nghiệm thu Chrome riêng, điện thoại vật lý, GPS/geofence thực hoặc toàn bộ luồng nghiệp vụ bằng UI. Không đánh dấu toàn bộ T24 hoàn tất từ 14 ca này. Frontend **`tsc --noEmit` và production build đạt** trong lần kiểm tra cuối.

```powershell
# Khởi động frontend/API nghiệm thu, cấu hình baseUrl/apiUrl trong cypress.config.cjs.
# Từ frontend:
npm run test:e2e
npx cypress run --browser firefox --headless
```

#### Docker — chờ khởi động lại Windows

Đã cài Docker Desktop (CLI 29.10.1), WSL 3.0.5 và bật tính năng Windows cần thiết với tùy chọn không tự reboot. `docker compose config --quiet` đạt. Compose tách credential owner/API/worker; API và worker không nhận URL owner. Mật khẩu DB/API/worker và JWT được sinh ngẫu nhiên vào `.env` gốc đã gitignore.

**Chưa đạt nghiệm thu container đầu cuối:** Windows còn cờ `RebootPending`, Docker Desktop chưa chạy engine. Người dùng cho phép cài đặt nhưng yêu cầu hỏi trước restart; chưa tự khởi động lại. Sau khi được phép restart cần build/up, kiểm tra migration một lần, health/readiness, seed chính thức, login/RBAC qua frontend proxy và worker trên PostgreSQL 16 container, rồi cập nhật kết quả tại đây. Không xóa volume cũ để làm kiểm tra xanh.

## 4.4. Quản trị rủi ro

| Rủi ro                                                                           | Mức độ   | Biện pháp phòng ngừa và giảm thiểu                                                                                                 |
| --------------------------------------------------------------------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Nhầm lẫn quy ước giả lập với quy định thật của Intel                   | Cao         | Ghi rõ tuyên bố phạm vi trên tài liệu, giao diện và báo cáo thực nghiệm                                                      |
| Sai lệch tính toán giờ giao tuần và OT qua đêm (`00:00`)                | Cao         | Chuẩn hóa hàm cắt khoảng thời gian theo phút dương lịch; viết bộ unit test phủ 100% ca biên                                 |
| Ghi đè dữ liệu khi nhiều thao tác diễn ra đồng thời                     | Cao         | Áp dụng `revision` (Optimistic Locking), `data_fingerprint` và khóa giao dịch theo thứ tự nhất quán                          |
| CP-SAT không tìm được nghiệm tối ưu trong 10 giây ở quy mô 100 người | Trung bình | Lọc chặt ứng viên không đủ điều kiện trước khi đưa vào mô hình; sử dụng tối ưu phân tầng có fallback `FEASIBLE` |
| Trễ tiến độ trong 4 tuần phát triển                                        | Cao         | Khóa cứng luồng lõi (Core MVP) xong trong Tuần 3; áp dụng Contingency Plan cắt giảm tính năng phụ nếu cần                   |

## 4.5. Triển khai, bàn giao và nhật ký quyết định

### Quy chuẩn triển khai & Bàn giao

* `docker-compose.yml` gồm bốn dịch vụ chạy dài hạn `frontend`, `backend` (API), `worker`, `db` (PostgreSQL 16), cùng dịch vụ khởi tạo một lần `migrate`. Database healthy → `migrate` chạy `scripts.bootstrap_database` (Alembic head và cấp login/ACL runtime) → API/worker khởi động → API `/ready` đạt thì frontend khởi động. Không gắn SQL rời vào initdb. Frontend dùng Next.js standalone, gọi `/api/v1/*` cùng origin và proxy nội bộ đến `backend:8000`; Docker context loại `.env`, `.venv`, `node_modules`, `.next`. Dependencies backend dùng `uv.lock --frozen`, frontend dùng `npm ci`. Từ gốc dự án chạy `backend\.venv\Scripts\python.exe backend\scripts\configure_compose.py` để tạo secret trước `docker compose up --build -d`.
* Database Docker cũ tạo bằng ba SQL initdb nhưng chưa có `alembic_version` phải kiểm tra schema/backup rồi stamp đúng revision thực tế trước nâng cấp; không tự stamp head hoặc xóa volume. Môi trường mới chạy từ database rỗng. Seed dùng dịch vụ bảo trì, là lệnh riêng sau migration: `docker compose run --rm migrate uv run --frozen --no-dev python -m seed.load_baseline`; các tùy chọn `--year-2026`/`--year-2027` chỉ dùng theo quy trình seed đã nêu, không tự chạy khi khởi động.
* Không dùng Docker: từ `backend`, đặt URL owner trong môi trường bảo trì, chạy `alembic upgrade head` và `python -m scripts.provision_runtime --write-env .env`. Script sinh credential runtime, ghi `.env` đã gitignore, không in mật khẩu. API dùng `DATABASE_URL`, worker dùng `WORKER_DATABASE_URL`; không phát URL owner cho tiến trình phục vụ API/worker trong triển khai thực tế.
* Cung cấp tệp `.env.example`, script khởi tạo database (`alembic upgrade head`), script nạp dữ liệu chuẩn (`python -m seed.load_baseline`) và script chạy benchmark tự động.
* Hồ sơ bàn giao gồm: Mã nguồn sạch, Tài liệu SRS v5.0, Sơ đồ ERD, Tài liệu OpenAPI (`/docs`), Báo cáo kiểm thử (`T01–T24`) và Báo cáo thực nghiệm so sánh CP-SAT vs. Greedy.

### Nhật ký quyết định thiết kế (Baseline Decisions)

| Mã | Quyết định kiến trúc / nghiệp vụ                                                                                     | Lý do và tác động                                                                                                            |
| --- | --------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| D01 | Chuẩn hóa bộ nhân sự 30 người (22 Vận hành, 8 Bảo trì, 4 người đa kỹ năng) cho định biên 4+1             | Bảo đảm dư công suất $\sim 25\%$ để chu kỳ 42 ngày vận hành không OT và đủ dư địa cho thuật toán tái lập |
| D02 | Chia ca chuẩn 12h thành 2 đoạn cố định 6h (`07:00–13:00` & `13:00–19:00`; `19:00–01:00` & `01:00–07:00`) | Đơn giản hóa biến nhị phân của CP-SAT, dễ kiểm soát ràng buộc nghỉ 12h và chia ca tại điểm giữa                |
| D03 | Tính giờ tuần và trần OT theo số phút giao cắt thực tế với lịch dương lịch địa phương                    | Xử lý triệt để ca đêm vắt qua 00:00 và ranh giới Chủ Nhật $\rightarrow$ Thứ Hai                                    |
| D04 | Dùng `data_fingerprint` (SHA-256) thay cho số `revision` đơn lẻ                                                    | Tự động vô hiệu hóa bản nháp cũ (`STALE`) khi bất kỳ dữ liệu nguồn nào thay đổi                                |
| D05 | Sử dụng hàng đợi PostgreSQL (`SKIP LOCKED`) cho job tối ưu thay vì thêm Redis                                    | Giảm độ phức tạp hạ tầng triển khai Docker trong 4 tuần mà vẫn bảo đảm xử lý bất đồng bộ an toàn             |
| D06 | Tách biệt `RuleValidator` độc lập khỏi code của CP-SAT và Greedy                                                  | Bảo đảm kiểm chứng khách quan 100% lịch công bố và công bằng khi chấm điểm thực nghiệm hai thuật toán          |

---

# Tài liệu tham chiếu

* [SHTP – Tuyển nhân viên vận hành máy](https://shtp-training.edu.vn/tuyen-nhan-vien-van-hanh-may.html)
* [SHTP – Tuyển kỹ thuật viên bảo trì sửa chữa](https://www.shtp-training.edu.vn/tuyen-ky-thuat-vien-bao-tri-sua-chua.html)
* [Intel Careers – Manufacturing / Module Technician](https://intel.wd1.myworkdayjobs.com/en-US/External/job/Manufacturing-Technician-Module-Technician-Level-2--K-Thut-Vin-Sn-Xut-Bc-2-_JR0276795)
* [Intel Global Human Rights Principles](https://www.intel.com/content/www/us/en/corporate-responsibility/human-rights.html)
* [Bộ Tư pháp – Quy định về thời giờ làm việc, làm thêm giờ](https://htpldn.moj.gov.vn/Pages/chi-tiet-tin.aspx?ItemID=207&l=Tuvanphapluat)
* [Google OR-Tools – Employee Scheduling](https://developers.google.com/optimization/scheduling/employee_scheduling)
* [Google OR-Tools – CP-SAT Solver](https://developers.google.com/optimization/cp/cp_solver/)
* [FastAPI Documentation](https://fastapi.tiangolo.com/tutorial/first-steps/)
