# SlotSync Backend

Backend API và engine tối ưu hóa lập lịch / tái lập lịch ca làm việc 24/7 cho hệ thống **SlotSync** (`v6.0.0`), xây dựng trên **FastAPI**, **SQLAlchemy 2.0**, **PostgreSQL 16+ (Supabase)** và **Google OR-Tools CP-SAT**.

---

## 1. Công nghệ sử dụng

- **Ngôn ngữ & Runtime:** Python `>= 3.11` (Docker sử dụng `python:3.12-slim`), quản lý gói bằng [`uv`](https://docs.astral.sh/uv/)
- **Web Framework & Validation:** FastAPI, Uvicorn, Pydantic v2, `pydantic-settings`
- **Database & Migration:** PostgreSQL 16+ (schema `slotsync`, 55 bảng, 100% bật `FORCE ROW LEVEL SECURITY`), SQLAlchemy 2.0, `psycopg` v3, Alembic (16 SQL migrations tại `backend/migrations/sql/`)
- **Scheduling & Optimization Engine:** Google OR-Tools (`cp_model` / CP-SAT Lexicographic Solver kèm tầng Fairness & Warm-start hints), Greedy Solver, `RuleValidator` độc lập (`BR01–BR13`), `recommender.py` (gợi ý ứng viên có chấm điểm 0–100 & giải thích `BRxx`)
- **Chấm công, Lương & AI:** `attendance_engine.py`, `geofence.py`, `attendance_antifraud.py`, `payroll_engine.py`, Gemini AI Copilot (`/api/v1/ai/*` kèm bộ phân tích rule-based dự phòng)
- **Bảo mật & Xác thực:** JWT (`PyJWT`, HS256 Access/Refresh Token), hash mật khẩu Argon2 (`argon2-cffi`), RBAC **6 vai trò** (`ADMIN`, `MANAGER`, `SHIFT_LEAD`, `TEAM_LEAD`, `HR`, `EMPLOYEE`) kết hợp PostgreSQL runtime RLS (`slotsync_api` / `slotsync_worker`)
- **Kiểm thử & Chất lượng mã:** `pytest` (29 test tự động), `httpx`, `ruff`

---

## 2. Kiến trúc & Cấu trúc thư mục

Backend tuân thủ kiến trúc **MVVM 4 lớp** kết hợp Worker bất đồng bộ (`SKIP LOCKED`):

```text
backend/
├── app/
│   ├── main.py                 # Khởi tạo FastAPI (v6.0.0), CORS, error handlers, /health, /ready
│   ├── worker.py               # Worker chạy nền xử lý hàng đợi optimization_runs (SKIP LOCKED)
│   ├── api/                    # Presentation / Thin Routers (10 router, 139 endpoints dưới /api/v1)
│   │   ├── router.py           # Gom 10 router con dưới prefix /api/v1
│   │   ├── auth.py             # Đăng nhập, refresh, logout, /me, quản lý users (ADMIN)
│   │   ├── hr.py               # Tổ, vị trí, năng lực, nhân viên, work plans, quỹ OT
│   │   ├── shifts.py           # Mẫu ca, sinh ca tuần, nhu cầu nhân sự (demands)
│   │   ├── planning.py         # Lập kế hoạch phân cấp (Annual -> Monthly -> Weekly, OT registration)
│   │   ├── requests.py         # Nguyện vọng (preferences), đơn nghỉ (leave-requests) & đổi ca (shift-swaps)
│   │   ├── scheduling.py       # Job tối ưu, phiên bản lịch, diff, patch, candidates, validate, publish
│   │   ├── ops.py              # Xác nhận OT, sự cố, đề xuất điều chuyển, rule versions, thông báo, dashboard, audit logs
│   │   ├── attendance.py       # Chấm công, geofence GPS, QR cổng, chống gian lận, giải trình, khóa bảng công
│   │   ├── payroll.py          # Chính sách lương, kỳ lương, tính/chốt lương, phiếu lương cá nhân
│   │   └── ai.py               # Trợ lý AI Copilot & phân tích nguyện vọng tiếng Việt
│   ├── viewmodels/             # Business Orchestration, ACID Transactions, RBAC Data Scope, Audit & Notifications
│   │   └── (auth_vm, hr_vm, shift_vm, planning_vm, request_vm, swap_vm, schedule_vm, ops_vm, attendance_vm, payroll_vm)
│   ├── scheduling/             # Pure Domain Engine (không phụ thuộc DB)
│   │   ├── domain.py           # Immutable snapshot specs & validation/solver models
│   │   ├── validator.py        # RuleValidator kiểm tra BR01–BR12
│   │   ├── cpsat_solver.py     # OR-Tools CP-SAT (INITIAL 7 tầng / REPLAN 9 tầng + Fairness + Warm-start + BR06)
│   │   ├── greedy_solver.py    # Heuristic Greedy Solver đối chứng
│   │   ├── recommender.py      # Chấm điểm ứng viên (0..100) & giải thích mã BRxx (dùng chung Draft Editor & Shift Swap)
│   │   ├── fingerprint.py      # Băm SHA-256 SchedulingSnapshot chống stale data
│   │   ├── plan_calendar.py    # Tính ngày vận hành cho kế hoạch năm/tháng
│   │   ├── attendance_engine.py / geofence.py / attendance_antifraud.py
│   │   └── payroll_engine.py   # Động cơ tính lương & khấu trừ theo bảng công LOCKED
│   ├── repositories/           # Truy xuất dữ liệu SQLAlchemy (ORM queries, locks)
│   ├── models/                 # SQLAlchemy ORM models & Enums (schema slotsync)
│   ├── schemas/                # Pydantic request/response schemas
│   └── core/                   # Cấu hình, DB session & RLS context, JWT/Argon2, RBAC 6 vai trò, error handlers
├── migrations/
│   └── sql/                    # 16 file SQL migration chuẩn (20261128000100 -> 20261220000100_shift_swaps.sql)
├── seed/
│   ├── apply_schema.py         # Áp toàn bộ SQL migrations từ backend/migrations/sql/
│   ├── load_baseline.py        # Nạp dữ liệu nền chuẩn (6 vai trò RBAC, 30 nhân viên, ca & work plan)
│   ├── load_demo.py            # Nạp kịch bản demo đầy đủ (lịch, chấm công, đổi ca, lương)
│   └── load_clean_v7.py        # Nạp bộ dữ liệu sạch theo cấu hình mới
├── scripts/
│   ├── benchmark_solvers.py    # Benchmark CP-SAT vs Greedy trên DS01–DS06 (30/60/100 nhân viên)
│   └── test_live_api.py        # Kiểm thử E2E API trực tiếp trên server đang chạy
├── tests/                      # 29 test tự động (test_api_rbac, test_rule_validator, test_solvers, test_solver_fairness, test_recommender, test_shift_swaps)
├── .env.example                # Mẫu biến môi trường
├── alembic.ini                 # Cấu hình Alembic
├── Dockerfile                  # Container image cho API và Worker
├── pyproject.toml              # Khai báo dependencies, Ruff, Pytest
└── start-dev.ps1               # Script PowerShell khởi chạy nhanh trên Windows
```

---

## 3. Cấu hình môi trường & Khởi chạy

Sao chép `.env.example` thành `.env` (ở thư mục gốc hoặc `backend/.env`), cấu hình `DATABASE_URL`, `JWT_SECRET_KEY`, `CORS_ORIGINS` (và tùy chọn `AI_ENABLED=true`, `GEMINI_API_KEY` cho AI Copilot).

### Chạy bằng Docker Compose
```powershell
docker compose up -d --build
```

### Chạy trực tiếp trên máy cục bộ (`uv` hoặc `.venv`)
```powershell
cd backend
uv sync
uv run python -m seed.apply_schema
uv run python -m seed.load_baseline
.\start-dev.ps1
# Terminal khác cho worker tối ưu:
uv run python -m app.worker
```

---

## 4. Tài liệu API & Health Check

Khi server chạy tại `http://127.0.0.1:8000`:
- **Swagger UI:** `http://127.0.0.1:8000/docs`
- **ReDoc:** `http://127.0.0.1:8000/redoc`
- **Health / Ready:** `GET /health`, `GET /ready`

10 nhóm router (139 endpoints dưới `/api/v1`):

| Nhóm router | Tệp nguồn | Số endpoint | Chức năng chính |
| :--- | :--- | :---: | :--- |
| **Auth & Users** | `app/api/auth.py` | 9 | `/auth/login`, `/auth/refresh`, `/auth/logout`, `/me`, `/me/schedule`, `/users` |
| **HR & Master Data** | `app/api/hr.py` | 13 | `/teams`, `/positions`, `/capabilities`, `/employees`, `/work-plans`, `/overtime-balances` |
| **Shifts & Demands** | `app/api/shifts.py` | 5 | `/shift-templates`, `/shifts`, `/shifts/generate-week`, `/demands` |
| **Hierarchical Planning** | `app/api/planning.py` | 28 | `/planning/modules`, `/rotations`, `/annual`, `/monthly`, `/weekly/generate`, `/overtime-registrations` |
| **Preferences, Leave & Swaps** | `app/api/requests.py` | 13 | `/preferences`, `/leave-requests`, `/shift-swaps` (đổi ca 1-1 & mở) |
| **Optimization & Schedules** | `app/api/scheduling.py` | 14 | `/optimization-runs`, `/schedules`, `/diff`, `/assignments`, `/candidates`, `/validate`, `/review`, `/publish` |
| **OT, Incidents & System** | `app/api/ops.py` | 15 | `/overtime-requests`, `/incidents`, `/transfer-proposals`, `/rule-versions`, `/notifications`, `/dashboard`, `/audit-logs`, `/rbac/permissions` |
| **Attendance & Timesheets** | `app/api/attendance.py` | 29 | `/attendance/periods`, `/entries`, `/events`, `/adjustments`, `/gates`, `/geofence`, `/me/punch`, `/me/gps-consent` |
| **Payroll & Payslips** | `app/api/payroll.py` | 11 | `/payroll/policies`, `/compensation-terms`, `/periods`, `/calculate`, `/finalize`, `/payslips`, `/me/accrual` |
| **AI Copilot** | `app/api/ai.py` | 2 | `/ai/copilot`, `/ai/parse-preference` |

---

## 5. Kiểm thử & Benchmark

```powershell
cd backend
.\.venv\Scripts\python.exe -m pytest -v
.\.venv\Scripts\python.exe -m ruff check .
.\.venv\Scripts\python.exe -m scripts.benchmark_solvers --week 2027-01-04
```
