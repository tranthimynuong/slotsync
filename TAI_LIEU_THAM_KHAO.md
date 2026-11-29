# Tài liệu tham khảo — Báo cáo đồ án SlotSync

> **Mục đích:** Tập hợp, phân loại và chuẩn hóa **36 nguồn tài liệu tham khảo** phục vụ viết báo cáo đồ án Công nghệ Phần mềm **SlotSync** (Hệ thống lập lịch và tái lập lịch ca sản xuất 24/7 sử dụng Google OR-Tools CP-SAT).
> **Ghi chú học thuật:** Toàn bộ 35 liên kết gốc và 01 giáo trình PDF nền tảng (`[36]`) đều được giữ nguyên. Riêng **03 nguồn PDF trực tuyến** chưa có dữ liệu mục lục tự động trên công cụ tìm kiếm (`[13]`, `[14]`, `[21]`) được gắn nhãn `[Cần kiểm tra tiêu đề/tác giả trực tiếp từ PDF]` để đảm bảo tính trung thực khoa học trước khi nộp báo cáo.

---

## 1. Bảng ánh xạ nguồn theo cấu trúc báo cáo SlotSync

| Chương / Mục trong báo cáo | Nội dung cần dẫn chứng | Mã nguồn đề xuất |
| --- | --- | --- |
| **Chương 1 — Đặt vấn đề & Ý nghĩa thực tiễn** | Tác động tiêu cực của lịch ca bất ổn lên sức khỏe, giấc ngủ, phúc lợi nhân viên; cơ sở của cơ chế lịch ổn định (`work_plan`), nghỉ tối thiểu 12h (`BR03`) và OT tự nguyện (`BR07`). | `[1]`, `[2]`, `[3]`, `[4]` |
| **Chương 2 — Cơ sở lý thuyết CNPM & Tổng quan bài toán** | Khái niệm CNPM, yếu tố chất lượng bên ngoài/bên trong, chu kỳ sống phần mềm, phương pháp đặc tả (phi hình thức/hình thức/hỗn hợp); tổng quan *Personnel Scheduling / Shift Rostering*. | `[36]`, `[5]`, `[6]`, `[7]`, `[8]`, `[12]` |
| **Chương 2 — Biến động nhu cầu, đa kỹ năng & tái lập lịch** | Xử lý thiếu hụt kỹ năng, đa kỹ năng (*multiskilling*), biến động đột xuất (*demand perturbations*), kéo dài/chia ca và cân bằng nguyện vọng cá nhân. | `[9]`, `[10]`, `[11]`, `[13]`, `[14]`, `[15]` |
| **Chương 2 — Khảo sát hệ thống tương đương (Học thuật & Mã nguồn mở)** | Phân tích ưu/nhược điểm các đồ án, luận văn và dự án GitHub hiện có để làm rõ khoảng trống mà SlotSync giải quyết (tái lập lịch giữ ca đã chạy, chia ca 6h+6h, OT consent, RBAC 5 vai trò). | `[19]`, `[20]`, `[21]`, `[22]`, `[23]`, `[24]`, `[25]`, `[26]` |
| **Chương 2 — Khảo sát phần mềm thương mại & Thực tiễn ngành** | Đối chiếu tính năng tiêu chuẩn của các nền tảng WFM thương mại (tự phát hiện xung đột, quản lý ca, phân quyền, báo cáo thiếu hụt). | `[27]`, `[28]`, `[29]`, `[30]`, `[31]`, `[32]`, `[33]`, `[34]`, `[35]` |
| **Chương 3 — Đặc tả yêu cầu & Thiết kế phần mềm** | Phân rã đơn thể (*modularization*), thiết kế từ trên xuống (*top-down*), đặc tả hỗn hợp (`BR01–BR12`, bất biến hệ thống, điều kiện trước/sau), kiến trúc 4 lớp và CSDL PostgreSQL. | `[36]` |
| **Chương 4 — Mô hình toán học & Cài đặt thuật toán CP-SAT** | Cơ sở lập trình ràng buộc (*Constraint Programming*), kiến trúc bộ giải OR-Tools CP-SAT, biểu diễn biến nhị phân và hàm mục tiêu phân tầng. | `[16]`, `[17]`, `[18]` |
| **Chương 5 — Xác minh, Hợp thức hóa (V&V), Kiểm thử & Thực nghiệm** | Khái niệm V&V (*Verification* vs *Validation*), kỹ thuật tĩnh (*Inspection/Review*) & động (*Testing*), kiểm thử đơn thể/tích hợp/hệ thống/hồi quy, phân hoạch lớp tương đương & giá trị biên. | `[36]`, `[16]`, `[18]` |

---

## 2. Danh mục chi tiết 36 nguồn tài liệu (Phân nhóm theo chủ đề)

### Nhóm 1: Sức khỏe người lao động, lịch làm việc ổn định & lập lịch có sự tham gia (Chương 1)

* **`[1]`** L. Golden, R. R. Valente, A. Okulicz-Kozaryn, and E. Mikhaeil, *"Do Unpredictable and Unstable Work Hours Reduce Subjective Wellbeing?"*, *Social Indicators Research*, 2026. DOI: `10.1007/s11205-026-03853-5`.
  * **Link:** https://link.springer.com/article/10.1007/s11205-026-03853-5
  * **Ứng dụng vào báo cáo:** Dẫn chứng thực nghiệm cho thấy giờ làm việc bất ổn và thông báo muộn làm giảm phúc lợi chủ quan của người lao động — biện minh cho mục tiêu tối thiểu hóa thay đổi phân công khi tái lập lịch của SlotSync.

* **`[2]`** The Shift Project (Harvard Kennedy School), *"Secure Scheduling"*, Harvard University.
  * **Link:** https://shift.hks.harvard.edu/secure-scheduling/
  * **Ứng dụng vào báo cáo:** Cơ sở chính sách (*Fair Workweek / Secure Scheduling*) về tính dự báo được của lịch ca, thông báo trước và chống ép buộc thay đổi ca phút chót — liên hệ trực tiếp với `work_plan` và quy trình xác nhận OT tự nguyện (`BR07`).

* **`[3]`** D. Schneider and K. Harknett, *"Consequences of Routine Work-Schedule Instability for Worker Health and Well-Being"*, *American Sociological Review*, vol. 84, no. 1, pp. 82–114, 2019 (PMCID: `PMC7730535`).
  * **Link:** https://pmc.ncbi.nlm.nih.gov/articles/PMC7730535/
  * **Ứng dụng vào báo cáo:** Minh chứng tác hại của lịch ca thất thường đối với chất lượng giấc ngủ và căng thẳng tâm lý — củng cố lý do đặt ràng buộc cứng thời gian nghỉ tối thiểu 12 giờ (`BR03`) và trần giờ tuần 48 giờ (`BR04`).

* **`[4]`** K. Karhula, T. Hakola, A. Koskinen, T. Lallukka, A. Ojajärvi, S. Puttonen, A. Oksanen, O. Rahkonen, A. Ropponen, and M. Härmä, *"The effects of using participatory working time scheduling software on working hour characteristics and wellbeing: A quasi-experimental study of irregular shift work"*, *International Journal of Nursing Studies*, vol. 112, Art. no. 103696, Dec. 2020. DOI: `10.1016/j.ijnurstu.2020.103696`.
  * **Link:** https://psycnet.apa.org/doi/10.1016/j.ijnurstu.2020.103696
  * **Ứng dụng vào báo cáo:** Bằng chứng thực nghiệm về lợi ích của phần mềm lập lịch có sự tham gia của nhân viên (*participatory scheduling*) — tương ứng trực tiếp với cổng đăng ký nguyện vọng `PREFER`/`AVOID` (`FR03`, `BR12`) và quyền phản hồi OT của vai trò `EMPLOYEE`.

---

### Nhóm 2: Nền tảng khoa học, tổng quan & mô hình tối ưu hóa lập lịch nhân sự (Chương 2 & 3)

* **`[5]`** A. T. Ernst, H. Jiang, M. Krishnamoorthy, and D. Sier, *"Staff scheduling and rostering: A review of applications, methods and models"*, *European Journal of Operational Research*, vol. 153, no. 1, pp. 3–27, 2004. DOI: `10.1016/S0377-2217(03)00095-X`.
  * **Link:** https://pubsonline.informs.org/servlet/linkout?suffix=B12&dbid=16&doi=10.1287/inte.2015.0839&key=10.1016/S0377-2217(03)00095-X
  * **Ứng dụng vào báo cáo:** Bài tổng quan kinh điển về phân loại bài toán lập lịch nhân sự (xác định nhu cầu, chia ca, phân bổ tổ/ca, tối ưu ràng buộc cứng và mềm). Rất thích hợp trích dẫn ở đầu Chương 2.

* **`[6]`** Nature Index, *"Optimization models for personnel scheduling"*, Topic Research Overview.
  * **Link:** https://www.nature.com/nature-index/topics/l4/optimization-models-for-personnel-scheduling
  * **Ứng dụng vào báo cáo:** Nguồn tổng quan xu hướng nghiên cứu hiện đại về các mô hình tối ưu hóa nhân sự trên thế giới.

* **`[7]`** P. Koukaras, C. Koukaras, A. Mystakidis, G. D. Mantzavinis, S. G. Stavrinides, and C. Tjortjis, *"Operations research: a comprehensive literature review on nurse rostering optimisation"*, *Operational Research*, 2026. DOI: `10.1007/s12351-026-01090-9`.
  * **Link:** https://link.springer.com/article/10.1007/s12351-026-01090-9
  * **Ứng dụng vào báo cáo:** Tổng quan mới nhất (2026) so sánh các phương pháp giải chính xác (*exact methods*: ILP/CP-SAT), heuristic, metaheuristic và phương pháp lai trong bài toán xếp ca 24/7.

* **`[8]`** S. L. Goh, S. N. Sze, N. R. Sabar, S. Abdullah, and G. Kendall, *"A 2-Stage Approach for the Nurse Rostering Problem"*, *IEEE Access*, 2022 (Bản lưu trữ của tác giả tại `graham-kendall.com`).
  * **Link:** https://www.graham-kendall.com/papers/ngssak2022a.pdf
  * **Ứng dụng vào báo cáo:** Tham khảo kiến trúc giải 2 giai đoạn (tìm nghiệm khả thi thỏa mãn ràng buộc cứng trước, sau đó tối ưu ràng buộc mềm) — tương đồng về tư duy phân tầng với chiến lược lập lịch và tái lập lịch mở chia ca 2 bước của SlotSync (`BR06`).

* **`[9]`** A. İşeri, H. Güner, and A. R. Güner, *"Pareto-optimal workforce scheduling with worker skills and preferences"*, *Operational Research*, 2025. DOI: `10.1007/s12351-025-00903-7`.
  * **Link:** https://link.springer.com/article/10.1007/s12351-025-00903-7
  * **Ứng dụng vào báo cáo:** Cơ sở khoa học cho bài toán tối ưu đa mục tiêu kết hợp kỹ năng nhân viên (*worker skills*) và nguyện vọng cá nhân (*preferences*) — trực tiếp hỗ trợ mô hình 5 tầng và 7 tầng mục tiêu của SlotSync.

* **`[10]`** S. A. Herazo, A. F. Porto, and C. A. Henao, *"Improving Workforce Management Through Flexible Labor Strategies in Uncertain Demand Environments"*, in *Sustainable Systems in an Internetworked Digital World (ICPR 2025)*, Lecture Notes in Production Engineering, Springer, pp. 409–417. DOI: `10.1007/978-3-032-19656-9_46`.
  * **Link:** https://link.springer.com/chapter/10.1007/978-3-032-19656-9_46
  * **Ứng dụng vào báo cáo:** Dẫn chứng về vai trò của nhân sự đa kỹ năng (*multiskilling*) và chiến lược lao động linh hoạt khi định biên biến động — gắn liền với kịch bản `DS02` (nhân viên bảo trì kiêm vận hành) và điều chuyển chéo tổ (`BR05`).

* **`[11]`** R. Bürgy, H. Michon-Lacaze, and G. Desaulniers, *"Employee scheduling with short demand perturbations and extensible shifts"*, *Omega*, vol. 89, pp. 177–192, Dec. 2019. DOI: `10.1016/j.omega.2018.10.009` (PII: `S0305048318302858`).
  * **Link:** https://www.sciencedirect.com/science/article/abs/pii/S0305048318302858
  * **Ứng dụng vào báo cáo:** Tài liệu nền tảng về xử lý nhiễu động ngắn hạn và linh hoạt khung ca (kéo dài/chia ca và OT) — liên hệ chặt chẽ với cơ chế tái lập lịch (`FR07`) và chia ca 6h+6h (`FR08`, `BR06`).

* **`[12]`** Y. Fang and B. Shen, *"Dynamic staff scheduling optimization algorithm for hotel management"*, *Scientific Reports*, vol. 16, Art. no. 25152, 2026. DOI: `10.1038/s41598-026-54487-z`.
  * **Link:** https://www.nature.com/articles/s41598-026-54487-z
  * **Ứng dụng vào báo cáo:** Ví dụ nghiên cứu gần đây (2026) về thuật toán tối ưu hóa lập lịch nhân sự động (*dynamic staff scheduling*) trước biến động vận hành.

* **`[13]`** Springer Conference Proceedings Chapter, in *Advances in Soft Computing*, ISBN `978-3-032-44179-9`, Chapter 36, Springer. *(Cần kiểm tra tiêu đề & danh sách tác giả trực tiếp từ file PDF trước khi đưa vào mục Tài liệu tham khảo cuối cùng).*
  * **Link:** https://link.springer.com/content/pdf/10.1007/978-3-032-44179-9_36.pdf
  * **Ứng dụng vào báo cáo:** Tài liệu tham khảo về ứng dụng kỹ thuật tính toán mềm / tối ưu hóa trong lập lịch.

* **`[14]`** Open-Access Research Paper (CORE Repository, ID `157583371`). *(Cần kiểm tra tiêu đề, tác giả & năm xuất bản trực tiếp từ file PDF).*
  * **Link:** https://core.ac.uk/download/pdf/157583371.pdf
  * **Ứng dụng vào báo cáo:** Tài liệu học thuật truy cập mở về bài toán lập lịch/tối ưu hóa nhân sự.

* **`[15]`** R. R. Love and J. M. Hoey, *"Management Science Improves Fast-Food Operations"*, *Interfaces* (INFORMS), vol. 20, no. 2, pp. 21–29, 1990. DOI: `10.1287/inte.20.2.21`.
  * **Link:** http://dl.acm.org/doi/10.1287/inte.20.2.21
  * **Ứng dụng vào báo cáo:** Nghiên cứu điển hình kinh điển chứng minh giá trị kinh tế và hiệu quả vận hành khi chuyển từ xếp lịch thủ công sang hệ thống lập lịch tối ưu hóa bằng máy tính.

---

### Nhóm 3: Tài liệu kỹ thuật Google OR-Tools & CP-SAT Solver (Chương 3)

* **`[16]`** Google Developers, *"Employee Scheduling — Google OR-Tools"*, Official Documentation.
  * **Link:** https://developers.google.com/optimization/scheduling/employee_scheduling
  * **Ứng dụng vào báo cáo:** Tài liệu mẫu chính thức về mô hình hóa bài toán lập lịch nhân viên với biến nhị phân $x_{n,d,s}$ và bộ giải CP-SAT; làm nền tảng trực tiếp cho mô hình toán học của SlotSync ở Mục 3.2.

* **`[17]`** Google Developers, *"Constraint Optimization (CP-SAT Solver) — Google OR-Tools"*, Official Documentation.
  * **Link:** https://developers.google.com/optimization/cp/
  * **Ứng dụng vào báo cáo:** Trình bày nguyên lý Lập trình ràng buộc (*Constraint Programming*) và lý do lựa chọn CP-SAT thay vì chỉ dùng Heuristic thuần túy.

* **`[18]`** Google OR-Tools Team, *"CP-SAT Solver Documentation (`ortools/sat/docs`)"*, GitHub Repository.
  * **Link:** https://github.com/google/or-tools/tree/main/ortools/sat/docs
  * **Ứng dụng vào báo cáo:** Tài liệu kỹ thuật chuyên sâu về cấu hình tham số solver (`max_time_in_seconds`, `random_seed`, `OPTIMAL` / `FEASIBLE` / `INFEASIBLE`), phục vụ thiết kế thực nghiệm tái lập kết quả (`NFR10`) và so sánh CP-SAT vs. Greedy.

---

### Nhóm 4: Luận văn & Đồ án học thuật về hệ thống lập lịch ca (Chương 2)

* **`[19]`** A. Hurbych, *"Design and Implementation of an Employee Shift Scheduling System for Restaurants"* (*Návrh a implementace systému pro plánování směn v provozovnách stravovacích služeb*), Master's Thesis, Faculty of Electrical Engineering, Czech Technical University in Prague (ČVUT), 2024.
  * **Link:** https://dspace.cvut.cz/bitstream/handle/10467/115675/F3-DP-2024-Hurbych-Artem-Artem_Hurbych_Design_and_implementation_of_an_employee_shift_scheduling_system_for_restaurants.pdf
  * **Ứng dụng vào báo cáo:** Tham khảo kiến trúc phần mềm web tích hợp thuật toán xếp lịch tự động; đối chiếu sự khác biệt giữa môi trường nhà hàng (ca linh hoạt) và sản xuất 24/7 (chu kỳ 42 ngày, chứng nhận an toàn, chia ca 6h+6h).

* **`[20]`** S. Acharya, *"Rostergrid Application"*, Bachelor's Thesis, Metropolia University of Applied Sciences, Finland (Theseus Repository, Handle `10024/336851`).
  * **Link:** https://www.theseus.fi/bitstream/handle/10024/336851/Acharya_Sagar.pdf?sequence=2
  * **Ứng dụng vào báo cáo:** Tham khảo thiết kế ứng dụng web quản lý lịch trực với PostgreSQL, TypeScript và Docker — chỉ ra hạn chế của các hệ thống CRUD thuần không có bộ giải tối ưu toán học và kiểm tra ràng buộc độc lập.

* **`[21]`** University of Wisconsin System (MINDS@UW), *Academic Thesis / Technical Report* (Bitstream UUID `44b56a9a-79ef-4f32-b357-88c5d6f86938`). *(Cần kiểm tra tiêu đề, tác giả & năm xuất bản trực tiếp từ file PDF).*
  * **Link:** https://minds.wisc.edu/server/api/core/bitstreams/44b56a9a-79ef-4f32-b357-88c5d6f86938/content
  * **Ứng dụng vào báo cáo:** Tài liệu học thuật tham khảo bổ sung về thiết kế hệ thống / bài toán lập lịch.

---

### Nhóm 5: Dự án mã nguồn mở trên GitHub (Chương 2 — Khảo sát giải pháp tương đương)

* **`[22]`** Ishaaa-30, *"Employee Time Management System"*, GitHub Repository.
  * **Link:** https://github.com/Ishaaa-30/employee-time-management-system/blob/main/README.md
  * **Ứng dụng vào báo cáo:** Ví dụ hệ thống quản lý thời gian làm việc cơ bản (chủ yếu theo dõi chấm công/thời gian, chưa hỗ trợ lập lịch tối ưu theo ràng buộc cứng).

* **`[23]`** I. Dutta (`ishandutta2007`), *"Awesome Shift Scheduling Platform"*, GitHub Curated Repository.
  * **Link:** https://github.com/ishandutta2007/Awesome-Shift-Scheduling-Platform/blob/main/README.md
  * **Ứng dụng vào báo cáo:** Danh mục tổng hợp hệ sinh thái nền tảng lập lịch ca và công cụ tối ưu hóa mã nguồn mở, dùng để định vị kiến trúc của SlotSync.

* **`[24]`** `shift-happens-daily`, *"ShiftPlanner"*, GitHub Repository.
  * **Link:** https://github.com/shift-happens-daily/ShiftPlanner
  * **Ứng dụng vào báo cáo:** Dự án mã nguồn mở lập kế hoạch ca làm việc — tham khảo mô hình dữ liệu ca và luồng người dùng.

* **`[25]`** A. Mesh (`AlonMesh`), *"EasyShifts"*, GitHub Repository (React + Python + MySQL).
  * **Link:** https://github.com/AlonMesh/EasyShifts
  * **Ứng dụng vào báo cáo:** Tham khảo kiến trúc tách Frontend/Backend (React + Python) cho quản lý bảng ca và yêu cầu của nhân viên; làm rõ điểm vượt trội của SlotSync về CP-SAT, `RuleValidator` độc lập, Optimistic Locking và PostgreSQL `EXCLUDE USING gist`.

* **`[26]`** `NaphtaliO`, *"ShiftWizard"*, GitHub Repository.
  * **Link:** https://github.com/NaphtaliO/ShiftWizard
  * **Ứng dụng vào báo cáo:** Dự án mã nguồn mở hỗ trợ tạo lịch ca tự động — dùng trong bảng so sánh các giải pháp mã nguồn mở ở Chương 2.

---

### Nhóm 6: Phần mềm thương mại & Tài liệu thực tiễn ngành (Chương 2 — Khảo sát thị trường)

* **`[27]`** DotCube Technologies, *"Event Staff Scheduling & Workforce Management Platform"*, Industry Blog.
  * **Link:** https://www.dotcubetechnologies.com/blogs/event-staff-scheduling-workforce-management-platform
  * **Ứng dụng vào báo cáo:** Tham khảo kiến trúc và bộ tính năng lõi của nền tảng quản lý lực lượng lao động theo ca.

* **`[28]`** Five.co, *"Shift Scheduling Software — Use Cases"*.
  * **Link:** https://five.co/use-cases/shift-scheduling-software/
  * **Ứng dụng vào báo cáo:** Tổng hợp các tình huống nghiệp vụ phổ biến của phần mềm xếp ca (tránh trùng ca, quản lý khả dụng, giao diện nhân viên).

* **`[29]`** Reenbit, *"Workforce Scheduling Software Development"*.
  * **Link:** https://reenbit.com/workforce-scheduling-software-development/
  * **Ứng dụng vào báo cáo:** Tham khảo quy trình phân tích yêu cầu, kiến trúc kỹ thuật và các thách thức khi xây dựng phần mềm lập lịch nhân sự từ đầu.

* **`[30]`** Business Management Systems (BMS Central), *"Snap Schedule 365 — Employee Scheduling Software Features"*.
  * **Link:** https://www.bmscentral.com/products/schedule/features.aspx
  * **Ứng dụng vào báo cáo:** Đối chiếu tính năng của sản phẩm thương mại chuyên sâu về ca 24/7 (quản lý kỹ năng, chứng nhận, định biên, quy tắc làm thêm giờ).

* **`[31]`** Business Management Systems (BMS Central), *"Snap Schedule — Auto-Detect Scheduling Conflicts"*.
  * **Link:** https://www.bmscentral.com/learn-employee-scheduling/snap-schedule-auto-detect-scheduling-conflicts-video/
  * **Ứng dụng vào báo cáo:** Minh họa cơ chế tự động phát hiện xung đột lịch làm việc — liên hệ trực tiếp với module `RuleValidator` (`BR01–BR12`) và cảnh báo lỗi mã `BRxx` khi chỉnh tay trong SlotSync (`FR06`, `NFR13`).

* **`[32]`** Infor, *"Workforce Management — Employee Scheduling"*.
  * **Link:** https://www.infor.com/solutions/human-capital-management/workforce-management/scheduling
  * **Ứng dụng vào báo cáo:** Tham khảo chuẩn giải pháp doanh nghiệp lớn (Enterprise WFM) trong môi trường sản xuất/công nghiệp, làm rõ định vị phạm vi MVP của SlotSync (không thay thế toàn bộ ERP/HRM/chấm công).

* **`[33]`** Rocket.new, *"How to Build a Shift Scheduling App for Small Business with No-Code"*.
  * **Link:** https://www.rocket.new/blog/how-to-build-a-shift-scheduling-app-for-small-business-with-no-code
  * **Ứng dụng vào báo cáo:** So sánh giữa công cụ no-code (phù hợp doanh nghiệp nhỏ, quy tắc đơn giản) với hệ thống thiết kế riêng tích hợp CP-SAT (cần thiết cho sản xuất 24/7 có ràng buộc phức tạp và tính toàn vẹn cao).

* **`[34]`** Agendrix, *"Best Shift Scheduling Apps"*, Product Comparison Guide.
  * **Link:** https://www.agendrix.com/blog/best-shift-scheduling-apps
  * **Ứng dụng vào báo cáo:** Nguồn tổng hợp so sánh các ứng dụng xếp ca phổ biến trên thị trường (UX, mobile responsive, thông báo, xin nghỉ) để lập bảng so sánh sản phẩm tương đương.

* **`[35]`** SutiSoft, *"SutiHR — Employee Scheduling Software"*.
  * **Link:** https://www.sutisoft.com/hr-software/employee-scheduling-software.html
  * **Ứng dụng vào báo cáo:** Tham khảo cách tích hợp phân hệ xếp ca trong hệ thống HR (quản lý hồ sơ, ca làm việc, nghỉ phép và phê duyệt).

---

### Nhóm 7: Giáo trình nền tảng Công nghệ Phần mềm (Xuyên suốt Chương 2, 3, 5)

* **`[36]`** Phan Huy Khánh (TS.), *Giáo trình Công nghệ Phần mềm*, 154 trang (5 chương: Đại cương về CNPM, Thiết kế phần mềm, Hợp thức hóa phần mềm, Thử nghiệm chương trình, Đặc tả phần mềm).
  * **Nguồn:** Tài liệu giáo trình PDF đính kèm môn học Công nghệ Phần mềm.
  * **Ứng dụng vào báo cáo:**
    * *Chương 1 giáo trình (tr. 5–17):* Cơ sở lý thuyết về yếu tố chất lượng bên ngoài/bên trong (tính đúng đắn, bền vững, mở rộng, bảo trì — ánh xạ sang `NFR01–NFR14`) và mô hình tiến trình/chu kỳ sống phần mềm áp dụng cho dự án SlotSync.
    * *Chương 2 giáo trình (tr. 18–56):* Nguyên lý thiết kế phân cấp từ trên xuống (*top-down*), lập trình đơn thể (*modularization*: tính đơn thuần, chuyên biệt, độc lập) — biện minh cho kiến trúc 4 lớp (`api` → `viewmodels` → `scheduling` → `repositories`) và tách độc lập `RuleValidator`.
    * *Chương 3 giáo trình (tr. 57–89):* Khung lý thuyết Xác minh và Hợp thức hóa (**V&V — Verification & Validation** theo Boehm), điều kiện trước/sau (*precondition/postcondition*) và bất biến (*invariant*) của hệ thống (`BR01–BR12`, `data_fingerprint`).
    * *Chương 4 giáo trình (tr. 90–104):* Cơ sở phương pháp luận kiểm thử: kỹ thuật tĩnh (*Inspection/Review*) và kỹ thuật động (*Testing*), 4 cấp độ kiểm thử (*Đơn thể, Tích hợp, Hệ thống, Hồi quy*), kiểm thử hộp trắng/hộp đen (phân hoạch lớp tương đương, giá trị biên — cơ sở thiết kế bộ 24 kịch bản `T01–T24`).
    * *Chương 5 giáo trình (tr. 105–152):* Khái niệm đặc tả phi hình thức, đặc tả hình thức và **đặc tả hỗn hợp** (*Mixing Specification*) — giải thích cách SlotSync kết hợp mô tả nghiệp vụ tiếng Việt với công thức toán học chặt chẽ cho quy tắc ca, khoảng thời gian nửa mở `[start_at, end_at)` và hàm mục tiêu CP-SAT.

---

## 3. Lưu ý nhanh trước khi trích dẫn vào báo cáo chính thức

1. **Xác minh 03 file PDF (`[13]`, `[14]`, `[21]`):** Mở trực tiếp 3 đường dẫn PDF để chép chính xác *Tên bài báo/luận văn*, *Tác giả* và *Năm xuất bản* trước khi nộp bản cuối.
2. **Thống nhất chuẩn trích dẫn:** Danh mục trên đang định dạng theo **chuẩn IEEE** (phổ biến cho báo cáo ngành Công nghệ Thông tin / Công nghệ Phần mềm). Nếu trường yêu cầu chuẩn **APA 7th**, chỉ cần chuyển tên tác giả sang dạng `Họ, T. (Năm).` và sắp xếp theo thứ tự bảng chữ cái A–Z.
3. **Liên kết chặt với SlotSync:** Khi viết Chương 1–3, ưu tiên trích dẫn nhóm `[1]–[4]` cho tính cấp thiết, `[5]–[12]` cho cơ sở khoa học bài toán, `[16]–[18]` cho CP-SAT và `[19]–[35]` cho bảng so sánh giải pháp hiện có.
