from collections import Counter, defaultdict
from datetime import datetime
from uuid import UUID

from app.core.time import overlap_minutes, week_bounds_utc
from app.models.enums import PreferenceType
from app.scheduling.domain import AssignmentSpec, RuleViolation, SchedulingSnapshot, ShiftSpec
from app.scheduling.validator import RuleValidator, compute_ot_slices


def _violation_key(v: RuleViolation) -> tuple[str, str, tuple[tuple[str, str], ...]]:
    return (v.code, v.message, tuple(sorted((k, str(val)) for k, val in v.details.items())))


def evaluate_candidates(
    snapshot: SchedulingSnapshot,
    kept_specs: list[AssignmentSpec],
    shift: ShiftSpec,
    position_id: UUID,
    requested_segments: list[tuple[int, datetime, datetime]],
    validator: RuleValidator,
    *,
    exclude_employee_ids: set[UUID] | None = None,
    include_ineligible: bool = True,
) -> list[dict]:
    """Pure-domain candidate scorer & explainability engine shared by Draft Editor and Shift Swap.

    When ``include_ineligible=False`` (NFR03 employee privacy), ineligible employees, their
    violation details (which may reveal colleague approved leave), and colleague shift
    preferences are omitted from the output.
    """
    required = next(
        (d.required_count for d in snapshot.demands if d.shift_id == shift.id and d.position_id == position_id),
        0,
    )
    occupied = {
        (a.slot_no, a.segment_no)
        for a in kept_specs
        if a.shift_id == shift.id and a.position_id == position_id
    }
    slot = next(
        (n for n in range(1, required + 1) if all((n, p) not in occupied for p, _, _ in requested_segments)),
        None,
    )
    if slot is None:
        return []

    week_start_utc, week_end_utc = week_bounds_utc(snapshot.week_start)
    weekly_mins_by_emp: dict[UUID, int] = defaultdict(int)
    for emp in snapshot.employees:
        for b_s, b_e in emp.boundary_assignments:
            weekly_mins_by_emp[emp.id] += overlap_minutes(b_s, b_e, week_start_utc, week_end_utc)
    for a in kept_specs:
        weekly_mins_by_emp[a.employee_id] += overlap_minutes(a.start_at, a.end_at, week_start_utc, week_end_utc)

    # Compute baseline violations once so diffing catches ALL newly introduced violations,
    # even violations whose details do not contain employee_id (e.g., BR05, BR06).
    baseline_report = validator.validate(snapshot, kept_specs)
    baseline_counts = Counter(_violation_key(v) for v in baseline_report.violations)

    max_week_mins = max(1, snapshot.rules.max_hours_week * 60)
    seg_start = requested_segments[0][1]
    seg_end = requested_segments[-1][2]
    excluded = exclude_employee_ids or set()
    candidates: list[dict] = []

    for emp in snapshot.employees:
        if emp.id in excluded:
            continue

        ot_mins, _ = compute_ot_slices(emp, seg_start, seg_end)
        trials = [
            AssignmentSpec(
                employee_id=emp.id,
                shift_id=shift.id,
                position_id=position_id,
                slot_no=slot,
                segment_no=p,
                start_at=s,
                end_at=e,
                home_team_id=emp.team_id,
                assigned_team_id=shift.expected_team_id or emp.team_id,
                overtime_minutes=compute_ot_slices(emp, s, e)[0],
                is_split=len(requested_segments) == 1,
                is_locked=False,
            )
            for p, s, e in requested_segments
        ]
        report = validator.validate(snapshot, [*kept_specs, *trials])
        trial_counts = Counter(_violation_key(v) for v in report.violations)
        added_counts = trial_counts - baseline_counts

        emp_violations: list[dict[str, str]] = []
        seen_keys: set[tuple[str, str, tuple[tuple[str, str], ...]]] = set()
        for v in report.violations:
            vkey = _violation_key(v)
            is_new = added_counts.get(vkey, 0) > 0
            is_for_emp = str(emp.id) == str(v.details.get("employee_id", ""))
            if (is_new or is_for_emp) and vkey not in seen_keys:
                seen_keys.add(vkey)
                emp_violations.append({"code": v.code, "message": v.message})

        eligible = len(emp_violations) == 0
        if not eligible and not include_ineligible:
            continue

        same_team = shift.expected_team_id is None or emp.team_id == shift.expected_team_id
        pref = snapshot.preferences.get((emp.id, shift.id))
        preferred = pref == PreferenceType.PREFER
        avoid = pref == PreferenceType.AVOID
        weekly_mins = weekly_mins_by_emp.get(emp.id, 0)

        score = 0
        reasons: list[str] = []
        if eligible:
            if same_team:
                score += 30
                reasons.append("Đúng tổ trực")
            if ot_mins == 0:
                score += 30
                reasons.append("Không phát sinh OT")
            else:
                ot_pts = max(0, 30 - int(round(ot_mins / 24)))
                score += ot_pts
                reasons.append(f"Phát sinh +{ot_mins / 60:.1f}h OT")
            if preferred:
                score += 15
                if include_ineligible:
                    reasons.append("Có nguyện vọng ưu tiên")
            elif avoid:
                score -= 20
                if include_ineligible:
                    reasons.append("Có nguyện vọng tránh ca")
            remaining_ratio = max(0.0, min(1.0, (max_week_mins - weekly_mins) / max_week_mins))
            score += int(round(25 * remaining_ratio))
            remaining_h = max(0.0, (max_week_mins - weekly_mins) / 60)
            reasons.append(f"Còn dư {remaining_h:.1f}h/tuần")
            score = max(0, min(100, score))

        candidates.append(
            {
                "employee_id": emp.id,
                "eligible": eligible,
                "score": score,
                "overtime_minutes": ot_mins,
                "weekly_minutes": weekly_mins,
                "same_team": same_team,
                "preferred": preferred if include_ineligible else False,
                "avoid": avoid if include_ineligible else False,
                "reasons": reasons,
                "violations": emp_violations if include_ineligible else [],
            }
        )

    candidates.sort(
        key=lambda c: (
            not c["eligible"],
            -c["score"],
            c["overtime_minutes"],
            c["weekly_minutes"],
            not c["same_team"],
            not c["preferred"],
        )
    )
    return candidates
