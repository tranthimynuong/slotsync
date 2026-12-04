# SlotSync

Ứng dụng web hỗ trợ lập lịch nhân sự theo module cho bộ phận sản xuất hoạt động liên tục. Hệ thống quản lý kế hoạch năm, tháng, tuần; đơn nghỉ, đăng ký tăng ca, điều phối nhân sự và các nghiệp vụ nhân sự liên quan.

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
