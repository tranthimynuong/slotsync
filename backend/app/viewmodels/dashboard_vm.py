from datetime import date

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.time import ensure_monday
from app.models import (
    ConsentStatusEnum,
    DraftStatus,
    DraftWeekScope,
    LeaveRequest,
    LeaveStatus,
    OvertimeConsentRequest,
    ScheduleDraft,
    ScheduleVersion,
    Shift,
)
from app.services.constraints import ConstraintLimits
from app.services.scheduler import serialize_draft_summaries

MODE_LABELS = {
    "default": "Ca 12h tiêu chuẩn (tối đa 4 ca/tuần, nghỉ ≥12h)",
    "shift_8h_4crew": "Ca 8h · 3 ca 4 kíp (4 ngày nghỉ 1; Ca 1 & 3 nghỉ 2 ngày, Ca 2 nghỉ 1 ngày)",
    "shift_12h_alt_sat": "Ca 12h · Nghỉ Chủ nhật & Thứ 7 cách tuần (nghỉ ≥12h)",
}


class DashboardViewModel:
    """ViewModel for Manager / Team Lead operational dashboard."""

    def __init__(self, db: Session) -> None:
        self.db = db

    def get_weekly_overview(self, week_start: date) -> dict:
        ensure_monday(week_start)
        ver = self.db.execute(
            select(ScheduleVersion).where(
                ScheduleVersion.week_start == week_start,
                ScheduleVersion.is_current.is_(True),
            )
        ).scalar_one_or_none()
        shifts = self.db.execute(select(Shift.id).where(Shift.week_start == week_start)).scalars().all()
        drafts = self.db.execute(
            select(ScheduleDraft)
            .join(DraftWeekScope, DraftWeekScope.draft_id == ScheduleDraft.id)
            .where(
                DraftWeekScope.week_start == week_start,
                ScheduleDraft.status != DraftStatus.ARCHIVED,
            )
            .order_by(ScheduleDraft.updated_at.desc())
        ).scalars().all()
        summaries = serialize_draft_summaries(self.db, list(drafts))
        pending_leaves = self.db.execute(
            select(LeaveRequest)
            .where(LeaveRequest.status == LeaveStatus.PENDING)
            .order_by(LeaveRequest.submitted_at.desc())
        ).scalars().all()
        pending_consents = self.db.execute(
            select(OvertimeConsentRequest).where(OvertimeConsentRequest.status == ConsentStatusEnum.PENDING)
        ).scalars().all()

        tasks: list[dict] = []
        for s in summaries:
            if s.stale:
                tasks.append(
                    {
                        "kind": "draft_stale",
                        "severity": "high",
                        "title": f"Bản nháp Rev {s.revision} đã cũ",
                        "shift_id": None,
                        "starts_at": None,
                        "ends_at": None,
                        "position_id": None,
                        "reason": "Lịch công bố hoặc dữ liệu nguồn đã đổi; cần chạy tối ưu lại.",
                        "action_label": "Mở nháp",
                        "link": f"/manager/drafts/{s.id}",
                    }
                )
            if s.shortage_count > 0:
                tasks.append(
                    {
                        "kind": "shortage",
                        "severity": "high",
                        "title": f"Thiếu {s.shortage_count} vị trí trong bản nháp",
                        "shift_id": None,
                        "starts_at": None,
                        "ends_at": None,
                        "position_id": None,
                        "reason": "Cần chạy tối ưu CP-SAT hoặc chia ca bổ sung nhân sự trước khi công bố.",
                        "action_label": "Xử lý thiếu",
                        "link": f"/manager/drafts/{s.id}",
                    }
                )
            if s.pending_consents > 0:
                tasks.append(
                    {
                        "kind": "consent",
                        "severity": "medium",
                        "title": f"{s.pending_consents} phân công làm thêm chờ xác nhận",
                        "shift_id": None,
                        "starts_at": None,
                        "ends_at": None,
                        "position_id": None,
                        "reason": "Nhân viên cần đồng ý làm thêm trước khi quản lý công bố lịch.",
                        "action_label": "Xem OT",
                        "link": f"/manager/drafts/{s.id}",
                    }
                )
        for lv in pending_leaves[:5]:
            tasks.append(
                {
                    "kind": "leave_conflict",
                    "severity": "medium",
                    "title": "Đơn xin nghỉ chờ duyệt",
                    "shift_id": None,
                    "starts_at": lv.starts_at.isoformat(),
                    "ends_at": lv.ends_at.isoformat(),
                    "position_id": None,
                    "reason": lv.reason or "Kiểm tra xung đột lịch công bố trước khi phê duyệt.",
                    "action_label": "Duyệt đơn",
                    "link": "/manager/leave",
                }
            )

        lim = ConstraintLimits()
        return {
            "week_start": week_start.isoformat(),
            "published": (
                {"version_id": str(ver.id), "number": ver.version_number, "published_at": ver.published_at.isoformat()}
                if ver
                else None
            ),
            "has_shifts": len(shifts) > 0,
            "drafts": [s.model_dump(mode="json") for s in summaries],
            "shortage_count": sum(s.shortage_count for s in summaries),
            "pending_leaves": len(pending_leaves),
            "pending_consents": len(pending_consents),
            "tasks": tasks,
            "active_rules": {
                "rule_mode": lim.rule_mode,
                "mode_label": MODE_LABELS.get(lim.rule_mode, lim.rule_mode),
                "min_rest_hours": lim.min_rest_minutes // 60,
                "max_shifts_per_week": lim.max_shifts_per_week,
                "max_consecutive_work_days": lim.max_consecutive_work_days,
                "sunday_off": lim.sunday_off,
                "alternating_saturday_off": lim.alternating_saturday_off,
                "split_shift_enabled": True,
                "ot_daily_limit_hours": lim.ot_daily_limit_minutes // 60,
                "ot_monthly_limit_hours": lim.ot_monthly_limit_minutes // 60,
                "ot_yearly_limit_hours": lim.ot_yearly_limit_minutes // 60,
            },
        }
