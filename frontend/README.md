# SlotSync Frontend

Giao diện Next.js App Router + TypeScript cho hệ thống lập lịch và tái lập lịch ca 24/7 **SlotSync**.

## Chạy cục bộ

```bash
cd frontend
npm install
npm run dev
```

Mở `http://localhost:3000`. Mặc định chạy ở chế độ `mock` (dữ liệu mẫu 30 nhân viên, 4 tổ, 2 vị trí, chạy hoàn toàn trong trình duyệt qua hợp đồng `/api/v1`).

Để kết nối FastAPI thật, tạo `.env.local` từ `.env.example`:

```env
NEXT_PUBLIC_API_MODE=live
NEXT_PUBLIC_API_BASE=http://localhost:8000
```

## Tài khoản demo (mật khẩu: `slotsync`)

- **Quản lý**: `quanly@slotsync.vn`
- **Nhân viên xin nghỉ ca đêm thứ Tư**: `khoa@slotsync.vn` (Trần Minh Khoa – NV015)
- **Nhân viên nhận làm thêm 01:00–07:00**: `hung@slotsync.vn` (Lê Văn Hùng – NV024)
- **Nhân viên nhận nửa ca 19:00–01:00**: `ha@slotsync.vn` (Đặng Thu Hà – NV018)
- **Nhân viên thay trọn ca (Nhánh 1)**: `bao@slotsync.vn` (Phạm Quốc Bảo – NV017)

## Kiểm thử nhanh 4 nhánh tình huống

Dùng nút **Kịch bản: Nhánh X** trên thanh trên cùng để chuyển nhanh giữa 4 nhánh tình huống ca bảo trì đêm thứ Tư (19:00–07:00), đổi vai trò mà không cần nhập lại mật khẩu, hoặc bật mô phỏng lỗi mạng / hết hạn phiên.
