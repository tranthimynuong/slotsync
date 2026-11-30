# Cấu trúc Mục lục Báo cáo Đồ án Công nghệ Phần mềm — SlotSync

> **Tên đề tài đề xuất:** *Xây dựng hệ thống lập lịch và tái lập lịch ca sản xuất liên tục 24/7 tích hợp tối ưu hóa ràng buộc (SlotSync)*
> **Cơ sở xây dựng:** Kết hợp trực tiếp hiện trạng mã nguồn & đặc tả dự án **SlotSync v5.1** (`kehoach.md`, Backend FastAPI/OR-Tools/PostgreSQL 16+, Frontend Next.js MVVM, bộ test Pytest) với khung lý thuyết chuẩn của **TS. Phan Huy Khánh — *Giáo trình Công nghệ Phần mềm*** (`[36]`) và **35 nguồn học thuật/thực tiễn** (`[1]–[35]`) trong [TAI_LIEU_THAM_KHAO.md](TAI_LIEU_THAM_KHAO.md).

---

## PHẦN MỞ ĐẦU (Các trang đầu không đánh số chương)
- Trang bìa chính & Trang bìa phụ
- Lời cảm ơn
- Nhận xét của Giảng viên hướng dẫn
- Tóm tắt đồ án (Abstract — Tiếng Việt & Tiếng Anh)
- Mục lục
- Danh mục các từ viết tắt (RBAC, CP-SAT, MILP, SRS, ERD, ACID, MVVM, V&V, OT, WFM...)
- Danh mục hình vẽ & sơ đồ
- Danh mục bảng biểu

---

## CHƯƠNG 1. GIỚI THIỆU ĐỀ TÀI VÀ XÁC ĐỊNH DỰ ÁN
*(Ánh xạ Giai đoạn 1 — Xác định dự án trong `kehoach.md` & Giai đoạn xác định trong `[36, Ch.1]`, trích dẫn `[1]–[4]`, `[15]`)*

- **1.1. Bối cảnh thực tế và đặt vấn đề**
  - 1.1.1. Đặc thù vận hành sản xuất liên tục 24/7 (mô hình tham chiếu giả lập Intel Products Vietnam: 4 tổ A/B/C/D, ca 12h ngày/đêm, chu kỳ 42 ngày)
  - 1.1.2. Các điểm nghẽn của quy trình lập lịch thủ công (*AS-IS*) và rủi ro tại ranh giới ca đêm/giao tuần
  - 1.1.3. Cơ sở thực tiễn & xã hội: Tác động của lịch ca bất ổn đến sức khỏe người lao động và nhu cầu lập lịch có sự tham gia (`[1]–[4]`)
- **1.2. Mục đích và mục tiêu của đề tài**
  - 1.2.1. Mục đích tổng quát và định vị sản phẩm (Workforce Scheduling System, không thay thế ERP/HRM/MES)
  - 1.2.2. Các mục tiêu cụ thể của phiên bản MVP 1.0
- **1.3. Đối tượng sử dụng và các bên liên quan**
  - 1.3.1. Mô hình 5 vai trò phân quyền (`ADMIN`, `MANAGER`, `TEAM_LEAD`, `HR`, `EMPLOYEE`) và phân tách khái niệm *Vai trò* vs. *Vị trí chuyên môn* (`OPERATOR`, `MAINTENANCE`)
  - 1.3.2. Bối cảnh sử dụng theo thiết bị và đầu ra nghiệp vụ
- **1.4. Phạm vi đề tài và lộ trình phát triển**
  - 1.4.1. Phạm vi trong MVP 1.0 và các hạng mục ngoài phạm vi
  - 1.4.2. Lộ trình mở rộng phiên bản (MVP 1.0 → V1.1 → V2.0) và tiêu chí thành công định lượng
- **1.5. Tổ chức thực hiện và bố cục báo cáo**
  - 1.5.1. Tiến trình phát triển phần mềm áp dụng (Mô hình phát triển lặp kết hợp Vertical Slice & Bản mẫu theo `[36, Ch.1]`)
  - 1.5.2. Phân công công việc nhóm (lộ trình 4 tuần) và bố cục các chương

---

## CHƯƠNG 2. CƠ SỞ LÝ THUYẾT VÀ KHẢO SÁT CÁC HỆ THỐNG LIÊN QUAN
*(Ánh xạ khung lý thuyết CNPM `[36]` + Tổng quan nghiên cứu `[5]–[18]` + Khảo sát sản phẩm `[19]–[35]`)*

- **2.1. Cơ sở lý thuyết Công nghệ phần mềm (`[36]`)**
  - 2.1.1. Chất lượng phần mềm: Các yếu tố chất lượng bên ngoài và bên trong (`[36, Ch.1]`)
  - 2.1.2. Phương pháp đặc tả phần mềm (Phi hình thức, Hình thức và Đặc tả hỗn hợp — `[36, Ch.5]`)
  - 2.1.3. Nguyên lý thiết kế phân cấp từ trên xuống (*Top-Down*) và lập trình đơn thể (*Modularization* — `[36, Ch.2]`)
  - 2.1.4. Khung Xác minh và Hợp thức hóa phần mềm (*Verification & Validation — V&V* — `[36, Ch.3–4]`)
- **2.2. Cơ sở lý thuyết bài toán lập lịch nhân sự (Personnel / Shift Scheduling)**
  - 2.2.1. Phát biểu tổng quát, phân loại ràng buộc cứng/mềm và tổng quan nghiên cứu (`[5]–[7]`, `[12]`)
  - 2.2.2. Các bài toán mở rộng: Đa kỹ năng, nguyện vọng cá nhân, biến động nhu cầu và chia ca/kéo dài ca (`[8]–[11]`)
  - 2.2.3. Lập trình ràng buộc (*Constraint Programming*) và bộ giải Google OR-Tools CP-SAT (`[16]–[18]`)
- **2.3. Khảo sát và đánh giá các hệ thống tương đương**
  - 2.3.1. Các công trình học thuật và đồ án tương tự (`[19]–[21]`)
  - 2.3.2. Các dự án mã nguồn mở tiêu biểu trên GitHub (`[22]–[26]`)
  - 2.3.3. Các phần mềm thương mại và giải pháp thực tiễn ngành (`[27]–[35]`)
  - 2.3.4. Bảng so sánh tổng hợp và khoảng trống giải pháp mà SlotSync giải quyết
- **2.4. Cơ sở công nghệ lựa chọn triển khai**
  - 2.4.1. Backend: Python 3.11+, FastAPI, SQLAlchemy 2.0, Alembic, Google OR-Tools
  - 2.4.2. Cơ sở dữ liệu: PostgreSQL 16+ (ràng buộc `EXCLUDE USING gist`, hàng đợi `SKIP LOCKED`, RLS)
  - 2.4.3. Frontend: Next.js (App Router), TypeScript, Tailwind CSS và mô hình MVVM

---

## CHƯƠNG 3. PHÂN TÍCH VÀ ĐẶC TẢ YÊU CẦU HỆ THỐNG
*(Ánh xạ Giai đoạn 2 trong `kehoach.md` & Chương 5 — Đặc tả hỗn hợp trong `[36]`)*

- **3.1. Mô hình hóa quy trình nghiệp vụ (AS-IS và TO-BE)**
  - 3.1.1. Quy trình lập lịch và xử lý biến động hiện trạng (*AS-IS*)
  - 3.1.2. Quy trình chuẩn hóa trên SlotSync (*TO-BE*: Chuẩn bị dữ liệu → Thu thập yêu cầu → Tối ưu → Xác nhận OT → Kiểm tra độc lập & Công bố → Tái lập lịch)
- **3.2. Đặc tả yêu cầu chức năng (Functional Requirements)**
  - 3.2.1. Sơ đồ Use Case tổng quát và phân rã theo 5 vai trò
  - 3.2.2. Nhóm yêu cầu chức năng cốt lõi (`FR01–FR12`) và tiêu chí nghiệm thu
  - 3.2.3. Nhóm yêu cầu chức năng hỗ trợ (`FR13–FR22`)
  - 3.2.4. Đặc tả chi tiết 06 Use Case trọng tâm (`UC01–UC06`) kèm biểu đồ tuần tự/hoạt động (luồng lập lịch, tái lập lịch `diagram/tai-lap-lich.svg`, duyệt nghỉ đa tuần, đề nghị & phản hồi OT, công bố nguyên tử)
- **3.3. Đặc tả yêu cầu phi chức năng (Non-Functional Requirements)**
  - 3.3.1. Nhóm hiệu năng, khả năng mở rộng & an toàn lỗi (`NFR01`, `NFR05`, `NFR11`)
  - 3.3.2. Nhóm bảo mật, riêng tư & kiểm soát đồng thời (`NFR02`, `NFR03`, `NFR04`, `NFR12`)
  - 3.3.3. Nhóm bảo trì, truy vết, giải thích, sao lưu & trải nghiệm (`NFR06–NFR10`, `NFR13`, `NFR14`)
- **3.4. Đặc tả hỗn hợp hệ thống quy tắc nghiệp vụ (`BR01–BR12`)**
  - 3.4.1. Quy ước thời gian nửa mở `[start_at, end_at)`, múi giờ `Asia/Ho_Chi_Minh` và phân đoạn ca (`BR01`)
  - 3.4.2. Ràng buộc năng lực, chứng nhận hết hạn giữa ca và nghỉ tối thiểu 12 giờ (`BR02`, `BR03`)
  - 3.4.3. Ràng buộc số ca/tuần, trần 48h/tuần giao tuần và hạn mức OT ngày/tháng/năm (`BR04`)
  - 3.4.4. Quy tắc bảo vệ ca nguồn, tái lập lịch khóa ca đã chạy và chia ca 6h+6h (`BR05`, `BR06`, `BR09`)
  - 3.4.5. Định nghĩa OT theo `work_plan`, cơ chế chữ ký phân công và điều kiện công bố (`BR07`, `BR08`)
  - 3.4.6. Quy tắc nghỉ kế hoạch/khẩn cấp, trạng thái `STALE` và nguyện vọng mềm (`BR10–BR12`)
  - 3.4.7. Bất biến hệ thống (*System Invariants*) và điều kiện trước/sau (*Pre/Postconditions*) cho thao tác Công bố (`[36, Ch.3 & Ch.5]`)
- **3.5. Ma trận phân quyền RBAC 5 vai trò và kiểm soát phạm vi dữ liệu**

---

## CHƯƠNG 4. THIẾT KẾ HỆ THỐNG VÀ MÔ HÌNH HÓA THUẬT TOÁN
*(Ánh xạ Giai đoạn 3 trong `kehoach.md` & Chương 2 — Thiết kế đơn thể trong `[36]`)*

- **4.1. Thiết kế kiến trúc tổng thể và phân rã đơn thể (*Modular Design*)**
  - 4.1.1. Sơ đồ kiến trúc triển khai (Frontend Next.js, Backend API FastAPI, Backend Worker, PostgreSQL 16+)
  - 4.1.2. Kiến trúc Backend 4 lớp (`api/` → `viewmodels/` → `scheduling/` → `repositories/` & `models/`) và phân tách đơn thể độc lập
  - 4.1.3. Kiến trúc Frontend MVVM (`View` ↔ `ViewModel` ↔ `Model`) và kiểm soát tuyến theo vai trò (`rbac.ts`)
  - 4.1.4. Cơ chế hàng đợi bất đồng bộ trên PostgreSQL (`SELECT ... FOR UPDATE SKIP LOCKED`) và cơ chế phát hiện thay đổi `data_fingerprint` (SHA-256)
- **4.2. Mô hình hóa toán học và thiết kế thuật toán tối ưu (`backend/app/scheduling/`)**
  - 4.2.1. Tập hợp chỉ số, tham số đầu vào và biến quyết định ($x_{e,s,r,p}$, $u_{s,r,p}$, $y_{s,r}$)
  - 4.2.2. Hệ phương trình ràng buộc cứng (`BR01–BR09`)
  - 4.2.3. Hàm mục tiêu phân tầng (*Lexicographic / Weighted Hierarchy*): 5 tầng cho Lập lịch mới & 7 tầng cho Tái lập lịch
  - 4.2.4. Chiến lược tái lập lịch 2 bước (Nguyên ca 12h → Mở khóa chia ca 6h+6h khi còn thiếu định biên)
  - 4.2.5. Thiết kế thuật toán đối chứng **Greedy** tất định (*Deterministic Baseline*)
  - 4.2.6. Thiết kế module kiểm tra độc lập `RuleValidator` (tách biệt hoàn toàn với mã nguồn Solver để phục vụ V&V)
- **4.3. Thiết kế cơ sở dữ liệu quan hệ (PostgreSQL 16+ — Schema `slotsync`)**
  - 4.3.1. Sơ đồ thực thể kết hợp (ERD) chuẩn hóa 3NF
  - 4.3.2. Thiết kế chi tiết 5 nhóm bảng dữ liệu (Định danh/RBAC; Nhân sự/Năng lực; Ca/Chu kỳ 42 ngày/Work Plan; Lịch/Tối ưu hóa; OT/Sự cố/Audit Log/Idempotency)
  - 4.3.3. Thiết kế toàn vẹn dữ liệu mức DB: `EXCLUDE USING gist`, Partial Unique Index, Trigger bảo vệ `ADMIN` cuối cùng & tính bất biến của `audit_logs`, Optimistic Locking (`revision`)
- **4.4. Thiết kế giao diện lập trình ứng dụng (REST API Contract `/api/v1`)**
  - 4.4.1. Chuẩn hóa cấu trúc phản hồi, mã lỗi nghiệp vụ (`BRxx`, `409 Conflict`, `422 Unprocessable Entity`) và `Idempotency-Key`
  - 4.4.2. Đặc tả các nhóm endpoint chính (`auth`, `hr`, `shifts`, `requests`, `scheduling`, `ops`)
- **4.5. Thiết kế giao diện người dùng (UX/UI) và Máy trạng thái**
  - 4.5.1. Máy trạng thái vòng đời phiên bản lịch (`DRAFT` → `PUBLISHED` → `SUPERSEDED`/`ARCHIVED`) và trạng thái sẵn sàng (`INVALID`, `STALE`, `WAITING_OT`, `READY`)
  - 4.5.2. Thiết kế màn hình trọng tâm theo phân khu (`Manager`, `Employee`, `Admin` / `HR` / `Team Lead`), hiển thị trực quan Ca đêm (`T -> T+1`) và Diff View

---

## CHƯƠNG 5. TRIỂN KHAI, XÁC MINH, KIỂM THỬ VÀ THỰC NGHIỆM ĐÁNH GIÁ
*(Ánh xạ mã nguồn thực tế, Giai đoạn 4 trong `kehoach.md` & Chương 3–4 — V&V và Thử nghiệm trong `[36]`)*

- **5.1. Hiện thực hóa hệ thống và đóng gói triển khai**
  - 5.1.1. Cấu trúc mã nguồn dự án (`backend/`, `frontend/`, `supabase/migrations/`, `docker-compose.yml`)
  - 5.1.2. Hiện thực các phân hệ lõi: `CPSATSolver`, `GreedySolver`, `RuleValidator`, `fingerprint.py`, `worker.py` và giao dịch công bố ACID
  - 5.1.3. Kết quả giao diện ứng dụng thực tế (ảnh chụp các màn hình chính theo luồng nghiệp vụ)
  - 5.1.4. Đóng gói Docker Compose, migration CSDL và quy trình sao lưu/khôi phục (`pg_dump`/`pg_restore`)
- **5.2. Thiết kế bộ dữ liệu chuẩn và chứng minh tính khả thi công suất**
  - 5.2.1. Cơ cấu 30 nhân viên giả lập (4 tổ, 22 Vận hành + 8 Bảo trì, 4 nhân sự đa kỹ năng) và chứng minh công suất chu kỳ 42 ngày (dư ~25%, chuyển pha Ngày 20 → 21 đạt nghỉ 36h)
  - 5.2.2. Thiết kế 06 bộ kịch bản thực nghiệm chuẩn (`DS01–DS06`: Tiêu chuẩn, Thiếu kỹ năng, Khẩn cấp & Chia ca, Giao tuần, Áp lực trần OT, Mở rộng 60/100 nhân viên)
- **5.3. Chiến lược Xác minh, Hợp thức hóa (V&V) và Kiểm thử phần mềm (`[36, Ch.3–4]`)**
  - 5.3.1. Phân biệt Xác minh (*Verification* qua `RuleValidator` & code review) và Hợp thức hóa (*Validation* qua UAT & kịch bản nghiệp vụ)
  - 5.3.2. Kiểm thử đơn thể (*Unit Testing*): `test_rule_validator.py`, `test_solvers.py` (áp dụng phân hoạch lớp tương đương và giá trị biên cho ranh giới 00:00, 12h nghỉ, 48h/tuần, trần OT)
  - 5.3.3. Kiểm thử tích hợp & bảo mật RBAC (*Integration Testing*): `test_api_rbac.py`, `test_live_api.py` (403 Forbidden, 409 Conflict khi công bố đồng thời)
  - 5.3.4. Tổng hợp kết quả kiểm thử hệ thống trên 24 kịch bản nghiệm thu (`T01–T24`)
- **5.4. Thực nghiệm so sánh thuật toán CP-SAT và Greedy**
  - 5.4.1. Thiết lập môi trường đo kiểm, `seed` cố định và lặp 5 lần/kịch bản
  - 5.4.2. So sánh chất lượng nghiệm trên `DS01–DS05` (độ phủ định biên, tổng phút OT, số ca chia, độ ổn định tái lập, mức đáp ứng nguyện vọng)
  - 5.4.3. Đánh giá khả năng mở rộng (*Scalability*) trên `DS06` (30, 60 và 100 nhân viên) và hiệu năng API ($p95$)
  - 5.4.4. Nhận xét, phân tích đánh đổi (*Trade-off*) giữa thời gian giải và chất lượng nghiệm

---

## CHƯƠNG 6. KẾT LUẬN VÀ HƯỚNG PHÁT TRIỂN

- **6.1. Tổng kết các kết quả đạt được** (đối chiếu 100% tiêu chí thành công trong Mục 1.5 của `kehoach.md`)
- **6.2. Hạn chế còn tồn tại và quản trị rủi ro**
- **6.3. Hướng phát triển trong tương lai** (V1.1: Xuất Excel, ca 8h/ca gãy, hàng đợi phân tán; V2.0: Đa bộ phận/đa nhà máy, tích hợp HRM/Chấm công/ERP, tối ưu theo chi phí lương)

---

## TÀI LIỆU THAM KHẢO
- Danh mục **36 tài liệu tham khảo** chuẩn hóa theo định dạng IEEE (xem chi tiết tại [TAI_LIEU_THAM_KHAO.md](TAI_LIEU_THAM_KHAO.md)).

## PHỤ LỤC
- **Phụ lục A:** Kịch bản khởi tạo CSDL (`supabase/migrations/20261128000100_slotsync_v5.sql`)
- **Phụ lục B:** Bảng chi tiết 24 kịch bản kiểm thử nghiệm thu (`T01–T24`) và nhật ký chạy `pytest`
- **Phụ lục C:** Bảng số liệu thô thực nghiệm CP-SAT vs. Greedy (`DS01–DS06`)
- **Phụ lục D:** Hướng dẫn cài đặt, chạy hệ thống bằng Docker Compose và tài khoản demo 5 vai trò
