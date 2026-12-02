# SlotSync Backend

Backend API và engine tối ưu hóa lập lịch / tái lập lịch ca làm việc 24/7 cho hệ thống **SlotSync** (`slotsync-backend` v5.1.0), xây dựng trên **FastAPI**, **SQLAlchemy 2.0**, **PostgreSQL 16+ (Supabase)** và **Google OR-Tools CP-SAT**.

---

## 1. Công nghệ sử dụng

- **Ngôn ngữ & Runtime:** Python `>= 3.11` (Docker sử dụng `python:3.12-slim`), quản lý gói bằng [`uv`](https://docs.astral.sh/uv/)
- **Web Framework & Validation:** FastAPI, Uvicorn, Pydantic v2, `pydantic-settings`
- **Database & Migration:** PostgreSQL 16+ (schema `slotsync` với RLS), SQLAlchemy 2.0, `psycopg` v3, Alembic
- **Scheduling & Optimization Engine:** Google OR-Tools (`cp_model` / CP-SAT Lexicographic Solver) và Greedy Solver
- **Bảo mật & Xác thực:** JWT (`PyJWT`, HS256 Access/Refresh Token), hash mật khẩu Argon2 (`argon2-cffi`), RBAC 5 vai trò (`ADMIN`, `MANAGER`, `TEAM_LEAD`, `HR`, `EMPLOYEE`)
- **Kiểm thử & Chất lượng mã:** `pytest`, `httpx`, `ruff`

---

## 2. Kiến trúc & Cấu trúc thư mục

Backend tuân thủ kiến trúc **MVVM 4 lớp** kết hợp Worker bất đồng bộ (`SKIP LOCKED`):

```text
backend/
├── app/
│   ├── main.py                 # Khởi tạo FastAPI, CORS, error handlers, /health, /ready
│   ├── worker.py               # Worker chạy nền xử lý hàng đợi optimization_runs (SKIP LOCKED)
│   ├── api/                    # Presentation / Thin Routers (/api/v1/*)
│   │   ├── router.py           # Gom các router con dưới prefix /api/v1
│   │   ├── auth.py             # Đăng nhập, refresh, logout, /me, quản lý users (ADMIN)
│   │   ├── hr.py               # Tổ, vị trí, năng lực, nhân viên, work plans, quỹ OT
│   │   ├── shifts.py           # Mẫu ca, sinh ca tuần, nhu cầu nhân sự (demands)
│   │   ├── planning.py         # Lập kế hoạch phân cấp (Annual -> Monthly -> Weekly, OT registration)
│   │   ├── requests.py         # Nguyện vọng ca (preferences) & đơn nghỉ phép (leave-requests)
│   │   ├── scheduling.py       # Job tối ưu, phiên bản lịch, diff, patch, validate, publish
│   │   └── ops.py              # Xác nhận OT, sự cố, đề xuất điều chuyển, rule versions, thông báo, dashboard, audit logs
│   ├── viewmodels/             # Business Orchestration, ACID Transactions, RBAC Data Scope, Audit & Notifications
│   ├── scheduling/             # Pure Domain Engine (không phụ thuộc DB)
│   │   ├── domain.py           # Immutable snapshot specs & validation/solver models
│   │   ├── validator.py        # RuleValidator kiểm tra BR01–BR12
│   │   ├── cpsat_solver.py     # OR-Tools CP-SAT (INITIAL 5 tầng / REPLAN 7 tầng + tách ca BR06)
│   │   ├── greedy_solver.py    # Heuristic Greedy Solver
│   │   ├── fingerprint.py      # Băm & serialize SchedulingSnapshot chống stale data
│   │   └── plan_calendar.py    # Tính ngày vận hành cho kế hoạch năm/tháng
│   ├── repositories/           # Truy xuất dữ liệu SQLAlchemy (ORM queries, locks)
│   ├── models/                 # SQLAlchemy ORM models & Enums (schema slotsync)
│   ├── schemas/                # Pydantic request/response schemas
│   └── core/                   # Cấu hình, DB session, JWT/Argon2, dependencies RBAC, error handlers, timezones
├── migrations/                 # Alembic migrations (0001_slotsync_v5 -> 0003_monthly_rebase)
├── seed/
│   ├── apply_schema.py         # Áp trực tiếp file SQL migration gốc từ supabase/migrations/
│   └── load_baseline.py        # Nạp dữ liệu chuẩn: 5 tài khoản RBAC, 30 nhân viên, ca & work plan tuần 2027-01-04
├── scripts/
│   ├── benchmark_solvers.py    # Benchmark offline Greedy vs CP-SAT (30/60/100 nhân viên)
│   └── test_live_api.py        # Kiểm thử E2E API trực tiếp trên server đang chạy
├── tests/                      # Unit tests & integration tests (pytest)
├── .env.example                # Mẫu biến môi trường
├── alembic.ini                 # Cấu hình Alembic
├── Dockerfile                  # Container image cho API và Worker
├── pyproject.toml              # Khai báo dependencies, Ruff, Pytest
├── requirements.txt            # Danh sách gói phụ thuộc cho pip
└── start-dev.ps1               # Script PowerShell khởi chạy nhanh trên Windows
```

---

## 3. Cấu hình môi trường

Sao chép `.env.example` thành `.env` trong thư mục `backend/`:

```bash
cp .env.example .env
```

Các biến môi trường chính trong `backend/.env`:

| Biến | Mặc định (dev) | Mô tả |
| :--- | :--- | :--- |
| `APP_NAME` | `SlotSync API` | Tên dịch vụ hiển thị trên OpenAPI |
| `APP_ENV` | `development` | Môi trường chạy |
| `APP_TIMEZONE` | `Asia/Ho_Chi_Minh` | Múi giờ nghiệp vụ |
| `DATABASE_URL` | `postgresql+psycopg://postgres:postgres@localhost:5432/slotsync` | Chuỗi kết nối PostgreSQL / Supabase (tự chuẩn hóa `postgres://` hoặc `postgresql://`) |
| `JWT_SECRET_KEY` | `change-me-...` | Khóa bí mật ký JWT (cần thay đổi trên production) |
| `JWT_ALGORITHM` | `HS256` | Thuật toán ký JWT |
| `ACCESS_TOKEN_EXPIRE_MINUTES` | `60` | Thời hạn Access Token (phút) |
| `REFRESH_TOKEN_EXPIRE_DAYS` | `7` | Thời hạn Refresh Token (ngày) |
| `MAX_FAILED_LOGIN_ATTEMPTS` | `5` | Số lần sai mật khẩu tối đa trước khi khóa tạm |
| `LOGIN_LOCKOUT_MINUTES` | `15` | Thời gian khóa đăng nhập (phút) |
| `SOLVER_TIME_LIMIT_SECONDS` | `10.0` | Giới hạn thời gian chạy solver mặc định (giây) |
| `SOLVER_DEFAULT_SEED` | `42` | Random seed mặc định cho solver |
| `CORS_ORIGINS` | `http://localhost:3000,http://127.0.0.1:3000` | Danh sách origin được phép gọi API (phân tách bằng dấu phẩy) |

---

## 4. Cài đặt & Khởi tạo cơ sở dữ liệu

### Cách 1: Chạy bằng Docker Compose (khuyên dùng khi phát triển cục bộ)

Tại thư mục gốc của repository (`slotsync/`):

```bash
docker compose up -d --build
```

Lệnh trên khởi động 3 dịch vụ:
- `db`: PostgreSQL 16 (port `5432`, tự động nạp `supabase/migrations/20261128000100_slotsync_v5.sql` khi khởi tạo volume mới)
- `backend`: FastAPI server tại `http://localhost:8000`
- `worker`: Background optimization worker (`uv run python -m app.worker`)

### Cách 2: Cài đặt trực tiếp (`uv` hoặc `pip`)

Trong thư mục `backend/`:

**Dùng `uv` (khuyên dùng — đồng bộ đúng phiên bản từ `uv.lock`):**

```bash
uv sync
```

**Hoặc dùng `pip` + `venv` với `requirements.txt`:**

```bash
python -m venv .venv
# Windows (PowerShell):
.\.venv\Scripts\Activate.ps1
# macOS / Linux:
# source .venv/bin/activate

 .\.venv\Scripts\python.exe -m pip install -r requirements.txt
```

> Nếu cần chạy `pytest`, `ruff` hoặc `scripts/test_live_api.py` bằng `pip`, cài thêm: `pip install pytest httpx ruff`.

#### Áp schema & migration vào PostgreSQL / Supabase

Sử dụng Alembic (áp toàn bộ migration `0001_slotsync_v5` -> `0003_monthly_rebase` từ `supabase/migrations/`):

```bash
uv run alembic upgrade head
```

Hoặc dùng script khởi tạo schema gốc (hỗ trợ `--reset` để xóa và tạo lại schema `slotsync`):

```bash
uv run python -m seed.apply_schema
# Hoặc reset toàn bộ schema slotsync:
uv run python -m seed.apply_schema --reset
```

> Lưu ý: Nếu chạy `seed.apply_schema` trên DB trống và cần dùng tiếp tính năng lập kế hoạch năm/tháng (`0002`, `0003`), hãy ưu tiên `uv run alembic upgrade head` để đảm bảo đầy đủ cả 3 revision.

#### Nạp dữ liệu mẫu chuẩn (Baseline Seed)

```bash
uv run python -m seed.load_baseline
```

Script sẽ nạp:
- **5 tài khoản RBAC mẫu** (mật khẩu chung: `SlotSync@2027`):
  - `admin@slotsync.vn` (`ADMIN`)
  - `quanly@slotsync.vn` (`MANAGER`)
  - `totruong@slotsync.vn` (`TEAM_LEAD` — phụ trách `TEAM_A`)
  - `hr@slotsync.vn` (`HR`)
  - `khoa@slotsync.vn` (`EMPLOYEE` — `NV001` Nguyễn Minh Khoa)
- **30 nhân viên** chia 4 tổ (`TEAM_A`, `TEAM_B`, `TEAM_C`, `TEAM_D` — gồm 22 nhân viên vận hành, 8 kỹ thuật bảo trì trong đó 4 nhân viên đa kỹ năng)
- **Ca làm việc & Work plans 42 ngày** cho tuần `2027-01-04`

---

## 5. Khởi chạy API Server & Worker

### Chạy API Server

```bash
uv run uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

Hoặc trên Windows PowerShell (chạy chế độ không reload dùng `.venv`):

```powershell
.\start-dev.ps1
```

### Chạy Optimization Worker (xử lý job tối ưu lịch bất đồng bộ)

Mở một terminal khác trong `backend/`:

```bash
uv run python -m app.worker
```

Worker liên tục polling bảng `optimization_runs` bằng `FOR UPDATE SKIP LOCKED`, tự động khôi phục các job bị gián đoạn quá 5 phút và thực thi `CPSATSolver` / `GreedySolver`.

---

## 6. Tài liệu API & Health Check

Khi server đang chạy tại `http://127.0.0.1:8000`:

- **Swagger UI:** `http://127.0.0.1:8000/docs`
- **ReDoc:** `http://127.0.0.1:8000/redoc`
- **Service Info:** `GET /`
- **Liveness:** `GET /health`
- **Readiness (kiểm tra kết nối DB):** `GET /ready`

Tất cả endpoint nghiệp vụ nằm dưới prefix `/api/v1`, chia theo 7 nhóm router:

| Nhóm router | Tệp nguồn | Chức năng chính |
| :--- | :--- | :--- |
| **Auth & Users** | `app/api/auth.py` | `/auth/login`, `/auth/refresh`, `/auth/logout`, `/me`, `/me/password`, `/me/schedule`, `/users` |
| **HR & Master Data** | `app/api/hr.py` | `/teams`, `/positions`, `/capabilities`, `/employees`, `/work-plans`, `/overtime-balances` |
| **Shifts & Demands** | `app/api/shifts.py` | `/shift-templates`, `/shifts`, `/shifts/generate-week`, `/demands` |
| **Hierarchical Planning** | `app/api/planning.py` | `/planning/modules`, `/planning/rotations`, `/planning/annual`, `/planning/monthly`, `/planning/weekly/generate`, `/planning/overtime-registrations` |
| **Preferences & Leave** | `app/api/requests.py` | `/preferences`, `/leave-requests` (tạo, hủy, duyệt) |
| **Optimization & Schedules** | `app/api/scheduling.py` | `/optimization-runs`, `/schedules`, `/schedules/{id}/diff`, `/assignments`, `/validate`, `/review`, `/publish`, `/publish-batch`, `/candidates`, `/overtime-requests` |
| **OT, Incidents, Rules & System** | `app/api/ops.py` | `/overtime-requests`, `/incidents`, `/transfer-proposals`, `/rule-versions`, `/notifications`, `/dashboard`, `/audit-logs`, `/rbac/permissions` |

---

## 7. Kiểm thử, Lint & Công cụ phụ trợ

### Chạy bộ test (`pytest`)

```bash
uv run pytest
```

> Lưu ý: `tests/test_planning_flow.py` kết nối trực tiếp PostgreSQL qua `DATABASE_URL` (sử dụng savepoint rollback để không làm bẩn dữ liệu), nên cần database đã chạy và áp migration + dữ liệu nền. Các test còn lại (`test_api_rbac.py`, `test_plan_calendar.py`, `test_rule_validator.py`, `test_solvers.py`) chạy độc lập không cần DB.

### Kiểm tra lint & format (`ruff`)

```bash
uv run ruff check .
```

### Benchmark hiệu năng Solver (offline, không ghi DB)

```bash
uv run python -m scripts.benchmark_solvers
```

### Kiểm thử E2E Live API

Đảm bảo API server và worker (nếu test chạy optimization run) đang hoạt động tại `http://127.0.0.1:8000` và đã chạy `seed.load_baseline`, sau đó thực thi:

```bash
uv run python scripts/test_live_api.py
```
