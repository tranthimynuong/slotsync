# SlotSync Frontend

Giao diện **Next.js (App Router) + React + TypeScript** tổ chức theo mô hình MVVM cho hệ thống quản lý lịch làm việc 24/7, chấm công, đổi ca và bảng lương **SlotSync (v6.0)**.

## Kết nối Live API

Toàn bộ giao diện kết nối trực tiếp tới Backend FastAPI (`/api/v1/*`, không có chế độ mock). Tạo tệp `.env.local` từ `frontend/.env.example`:

```env
NEXT_PUBLIC_API_BASE=http://127.0.0.1:8000
```

## Chạy cục bộ & Kiểm tra kiểu dữ liệu

```powershell
cd frontend
npm install
npm run dev
```

Mở `http://localhost:3000`. Kiểm tra TypeScript trước khi commit:

```powershell
npm run typecheck
```

## Phân khu giao diện theo 6 vai trò RBAC

- **Chung:** `/login`, `/profile`, `/privacy`
- **Quản trị (`/admin`):** Quản lý tài khoản, phân quyền 6 vai trò, nhật ký kỹ thuật, thông báo.
- **Điều phối & Vận hành (`/manager`):** Tổng quan xưởng & bản đồ khu vực (`FactoryMap`), kế hoạch năm/tháng/tuần (`/manager/schedule`, `/manager/scheduling`), chỉnh sửa bản nháp & gợi ý ứng viên (`/manager/drafts/[id]`), lịch sử phiên bản (`/manager/versions`), duyệt đơn nghỉ/OT/đổi ca (`/manager/leave`, `/manager/requests`), sự cố (`/manager/incidents`), nhân sự (`/manager/people`), chấm công & geofence (`/manager/attendance`), bảng lương (`/manager/payroll`).
- **Nhân viên (`/employee`):** Lịch công bố cá nhân & chấm công GPS, gửi nguyện vọng (kèm AI phân tích tiếng Việt `/employee/preferences`), đơn nghỉ phép (`/employee/leave`), xác nhận OT (`/employee/overtime`), đổi ca 1-1 / nhượng ca mở (`/employee/swaps`), phiếu lương cá nhân (`/employee/payslips`).
- **Tích hợp AI Copilot:** Nút trợ lý AI trên thanh điều hướng hỗ trợ hỏi đáp quy tắc ca và phân tích nguyện vọng tiếng Việt.

## Tài khoản demo (sau khi chạy `seed.load_baseline`)

Mật khẩu mẫu (chỉ dùng cho môi trường dev/demo cục bộ): `SlotSync@2027`

- **ADMIN:** `admin@slotsync.vn`
- **MANAGER:** `manager@slotsync.vn` (hoặc `quanly@slotsync.vn` tùy kịch bản seed)
- **TEAM_LEAD:** `team_lead@slotsync.vn`
- **HR:** `hr@slotsync.vn`
- **EMPLOYEE:** `employee@slotsync.vn`
