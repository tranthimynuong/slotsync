# SlotSync — Project Rules & Agent Guidelines

Mọi agent làm việc trong workspace `slotsync` bắt buộc tuân thủ các quy tắc dưới đây:

## 1. Không tự ý sinh file tài liệu nghiệp vụ rời rạc
- `kehoach.md` là **nguồn chân lý duy nhất (Single Source of Truth)** cho đặc tả nghiệp vụ, quy tắc `BR01–BR12`, RBAC 6 vai trò và thiết kế hệ thống.
- **Tuyệt đối không tự tạo thêm** các file tài liệu nghiệp vụ / đặc tả / thiết kế rời rạc (như `THIET_KE_*.md`, `SPEC_*.md`, `NOTES_*.md`, báo cáo tạm...) trong thư mục dự án, trừ khi người dùng yêu cầu rõ ràng.
- Khi cần cập nhật đặc tả hoặc thiết kế DB/API, chỉnh sửa trực tiếp vào `kehoach.md` hoặc file migration SQL chuẩn trong `backend/migrations/sql/`.

## 2. Không tạo file dữ liệu Mock / dữ liệu giả lập tạm thời
- **Tuyệt đối không tạo** thư mục/file data mock tạm thời (như `frontend/src/lib/mock/`, `seed.ts`, `mockFetch`, chế độ `API_MODE=mock`, hoặc dữ liệu hardcode giả lập trong component UI).
- Toàn bộ giao diện Frontend phải kết nối **100% Live API** tới Backend FastAPI (`/api/v1/*`) và dữ liệu thực trên PostgreSQL / Supabase (`slotsync.*`).
- Nếu một tính năng cần dữ liệu mẫu để kiểm thử hệ thống, chỉ nạp dữ liệu thông qua script seed chính thức ở Backend (`backend/seed/load_baseline.py`) vào PostgreSQL/Supabase.

## 3. Tự động chọn và áp dụng Skill phù hợp trong kho
- Trước khi triển khai bất kỳ tác vụ chuyên môn nào, luôn tự rà soát kho skill hiện có và đọc `SKILL.md` của skill phù hợp nhất để áp dụng chuẩn mực cao nhất:
  - **Backend FastAPI & API:** `fastapi`, `karpathy-guidelines`, `agency-software-architect`
  - **PostgreSQL & Supabase (Schema, RLS, Migration, Query):** `supabase`, `agency-database-optimizer`
  - **Frontend UI/UX & Thiết kế:** `design-taste-frontend`, `apple-liquid-glass`, `ui-styling`, `emil-design-eng`, `web-design-guidelines`
  - **Debug, Review & Kiểm chứng:** `systematic-debugging`, `agency-code-reviewer`, `verification-before-completion`

## 4. Quy chuẩn kiến trúc & chất lượng cố định của SlotSync
- **Backend (MVVM 4 lớp):** `app/api/` (thin routers) $\rightarrow$ `app/viewmodels/` (orchestration, ACID transactions, RBAC data scope, audit & notifications) $\rightarrow$ `app/scheduling/` (pure domain `RuleValidator`, `CPSATSolver`, `GreedySolver`) & `app/repositories/` $\rightarrow$ `app/models/`.
- **Bảo mật & RBAC 6 vai trò:** Mọi kiểm tra quyền (`ADMIN`, `MANAGER`, `SHIFT_LEAD`, `TEAM_LEAD`, `HR`, `EMPLOYEE`) và phạm vi dữ liệu đều phải thực thi tại tầng FastAPI; toàn bộ bảng trong schema `slotsync` luôn bật Row Level Security (RLS).
- **Frontend:** Next.js App Router + TypeScript, sử dụng bộ font không chân `Be Vietnam Pro` + `JetBrains Mono` qua `next/font/google`, kiểm tra `tsc --noEmit` đạt 0 lỗi trước khi kết thúc tác vụ.
