# SlotSync

Ứng dụng web hỗ trợ lập lịch và tái lập lịch nhân sự 24/7 theo module cho bộ phận sản xuất vận hành liên tục (**SlotSync v6.0**). Hệ thống tích hợp tối ưu hóa ràng buộc bằng Google OR-Tools CP-SAT (kèm tầng cân bằng tải Fairness & Warm-start), kiểm tra quy tắc độc lập `RuleValidator` (`BR01–BR13`), lập kế hoạch phân cấp Năm/Tháng/Tuần, đổi ca ngang hàng (`Shift Swaps`), chấm công GPS Geofencing chống gian lận, tính lương/phiếu lương tháng, trợ lý AI Copilot và phân quyền RBAC 6 vai trò kết hợp PostgreSQL RLS.

## Tài liệu dự án

- [Kế hoạch và đặc tả nghiệp vụ](kehoach.md) — nguồn chuẩn cho quy tắc nghiệp vụ, 6 vai trò, kiến trúc và hợp đồng API.
- [Quy tắc làm việc](AGENTS.md) — hướng dẫn khi chỉnh sửa dự án.
- [Hướng dẫn frontend](frontend/README.md) — thông tin riêng về giao diện.

## Cấu trúc

| Thư mục                   | Nội dung                                                      |
| --------------------------- | -------------------------------------------------------------- |
| `frontend/`               | Next.js App Router và TypeScript                              |
| `backend/`                | FastAPI, lập lịch, truy cập dữ liệu và seed chính thức |
| `backend/migrations/sql/` | Migration SQL của schema `slotsync`                         |

## Chạy và kiểm tra

Xem cấu hình môi trường trong `backend/.env.example` và `frontend/.env.example`. Frontend gọi Live API tại `/api/v1/*`; cần backend và PostgreSQL hoạt động với cấu hình phù hợp. Dự án có `docker-compose.yml` cho môi trường container.

```powershell
docker compose up --build
```

Kiểm tra kiểu dữ liệu frontend sau khi sửa giao diện:

```powershell
cd frontend
npm run typecheck
```

Các thay đổi nghiệp vụ được ghi trực tiếp trong `kehoach.md` và migration SQL tương ứng; file này chỉ là điểm bắt đầu để đọc dự án.
