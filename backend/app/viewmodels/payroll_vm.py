from calendar import monthrange
from datetime import date
from decimal import Decimal
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, selectinload

from app.core.errors import BusinessRuleError, ConflictError, ForbiddenError, NotFoundError
from app.core.time import now_utc, to_vn
from app.models.enums import AuditScope, UserRole
from app.models.hr import Employee
from app.models.identity import User
from app.models.operations import AuditLog
from app.models.payroll import (
    AttendanceAdjustment,
    CompensationTerm,
    EmploymentTerm,
    PayrollPeriod,
    PayrollPolicy,
    PayrollRun,
    Payslip,
    PayslipLine,
    TimesheetLine,
    TimesheetPeriod,
)
from app.scheduling.payroll_engine import (
    CompensationSlice,
    PolicySpec,
    TimesheetInput,
    calculate_payslip,
)
from app.schemas.payroll import (
    CompensationTermCreate,
    EmployeeAccrualOut,
    PayrollPeriodCreate,
    PayrollRunAction,
)


class PayrollViewModel:
    def __init__(self, db: Session) -> None:
        self.db = db

    def my_accrual(self, actor: User) -> EmployeeAccrualOut:
        emp = self.db.scalar(select(Employee).where(Employee.user_id == actor.id))
        today = to_vn(now_utc()).date()
        month = today.replace(day=1)
        unavailable = "Chưa có bảng công đối soát trong tháng; HR cần cập nhật trước khi ước tính."
        if not emp:
            return EmployeeAccrualOut(month=month, timesheet_status=None, standard_minutes=None,
                recorded_minutes=None, paid_leave_minutes=None, night_minutes=None, overtime_minutes=None,
                unresolved_anomalies=None, base_accrued_vnd=None, estimate_note=unavailable)
        period = self.db.scalar(select(TimesheetPeriod).where(TimesheetPeriod.period_month == month))
        line = self.db.scalar(select(TimesheetLine).where(TimesheetLine.period_id == period.id,
            TimesheetLine.employee_id == emp.id)) if period else None
        if not line:
            return EmployeeAccrualOut(month=month, timesheet_status=period.status if period else None,
                standard_minutes=None, recorded_minutes=None, paid_leave_minutes=None,
                night_minutes=None, overtime_minutes=None, unresolved_anomalies=None,
                base_accrued_vnd=None, estimate_note=unavailable)
        overtime = sum((line.ot_weekday_minutes, line.ot_weekend_minutes, line.ot_holiday_minutes,
                        line.ot_night_weekday_minutes, line.ot_night_weekend_minutes, line.ot_night_holiday_minutes))
        terms = list(self.db.scalars(select(CompensationTerm).where(CompensationTerm.employee_id == emp.id,
            CompensationTerm.effective_from <= today,
            (CompensationTerm.effective_to.is_(None) | (CompensationTerm.effective_to >= month)))))
        stable_term = terms[0] if len(terms) == 1 and terms[0].effective_from <= month else None
        valid = bool(stable_term and line.standard_minutes > 0 and line.unresolved_anomalies == 0)
        accrued = (stable_term.base_monthly_salary * Decimal(min(line.standard_minutes,
            line.regular_minutes + line.paid_leave_minutes)) / Decimal(line.standard_minutes)).quantize(Decimal("1")) if valid and stable_term else None
        return EmployeeAccrualOut(month=month, timesheet_status=period.status,
            standard_minutes=line.standard_minutes, recorded_minutes=line.actual_worked_minutes,
            paid_leave_minutes=line.paid_leave_minutes, night_minutes=line.night_minutes,
            overtime_minutes=overtime, unresolved_anomalies=line.unresolved_anomalies,
            base_accrued_vnd=accrued,
            estimate_note=("Chỉ là lương cơ bản theo công HR đã đối soát; chưa gồm OT, phụ cấp, bảo hiểm và thuế."
                if accrued is not None else "Chưa thể ước tính: thiếu mức lương ổn định, giờ chuẩn hoặc còn ngoại lệ công."))

    def _require_hr(self, actor: User) -> None:
        if actor.role != UserRole.HR:
            raise ForbiddenError("Dữ liệu lương và bảng lương chỉ dành cho HR.")

    # ---- Compensation Terms (HR only) ----
    def list_compensation_terms(self, actor: User, employee_id: UUID | None = None) -> list[CompensationTerm]:
        self._require_hr(actor)
        query = select(CompensationTerm)
        if employee_id is not None:
            query = query.where(CompensationTerm.employee_id == employee_id)
        return list(self.db.scalars(query.order_by(CompensationTerm.effective_from.desc())))

    def create_compensation_term(self, actor: User, payload: CompensationTermCreate) -> CompensationTerm:
        self._require_hr(actor)
        if not self.db.get(Employee, payload.employee_id):
            raise NotFoundError("Không tìm thấy nhân viên.")
        row = CompensationTerm(**payload.model_dump(), created_by=actor.id)
        self.db.add(row)
        try:
            self.db.flush()
        except IntegrityError as exc:
            self.db.rollback()
            raise ConflictError("Khoảng hiệu lực điều khoản lương bị chồng lấn với bản ghi hiện có.") from exc
        self.db.add(AuditLog(
            actor_user_id=actor.id,
            audit_scope=AuditScope.PAYROLL,
            action="COMPENSATION_TERM_CREATED",
            entity_type="compensation_term",
            entity_id=row.id,
            after_state={"employee_id": str(row.employee_id), "effective_from": row.effective_from.isoformat()},
        ))
        self.db.commit()
        self.db.refresh(row)
        return row

    # ---- Payroll Policies (HR only) ----
    def list_policies(self, actor: User) -> list[PayrollPolicy]:
        self._require_hr(actor)
        return list(self.db.scalars(select(PayrollPolicy).order_by(PayrollPolicy.effective_from.desc())))

    # ---- Payroll Periods & Runs (HR only; requires LOCKED timesheet!) ----
    def list_periods(self, actor: User) -> list[PayrollPeriod]:
        self._require_hr(actor)
        return list(self.db.scalars(select(PayrollPeriod).order_by(PayrollPeriod.period_month.desc())))

    def create_period(self, actor: User, payload: PayrollPeriodCreate) -> PayrollPeriod:
        self._require_hr(actor)
        ts = self.db.get(TimesheetPeriod, payload.timesheet_period_id)
        if not ts:
            raise NotFoundError("Không tìm thấy kỳ bảng công nguồn.")
        if ts.period_month != payload.period_month:
            raise BusinessRuleError("ERR_PAYROLL_MONTH", "Kỳ lương phải trùng tháng với kỳ bảng công.")
        if ts.status != "LOCKED":
            raise BusinessRuleError(
                "ERR_TIMESHEET_NOT_LOCKED",
                "Chỉ được tạo kỳ lương từ bảng công đã khóa (LOCKED).",
            )
        policy = (
            self.db.get(PayrollPolicy, payload.policy_id)
            if payload.policy_id
            else self.db.scalar(select(PayrollPolicy).where(PayrollPolicy.is_active.is_(True)).order_by(PayrollPolicy.effective_from.desc()))
        )
        if not policy:
            raise BusinessRuleError("ERR_NO_PAYROLL_POLICY", "Chưa có chính sách lương hiệu lực.")
        existing = self.db.scalar(select(PayrollPeriod).where(PayrollPeriod.period_month == payload.period_month))
        if existing:
            raise ConflictError("Kỳ lương của tháng này đã tồn tại.")
        row = PayrollPeriod(
            period_month=payload.period_month,
            timesheet_period_id=ts.id,
            policy_id=policy.id,
            note=payload.note,
            created_by=actor.id,
        )
        self.db.add(row)
        self.db.commit()
        self.db.refresh(row)
        return row

    def calculate_draft_run(self, actor: User, period_id: UUID, run_kind: str = "REGULAR") -> PayrollRun:
        self._require_hr(actor)
        period = self.db.get(PayrollPeriod, period_id, with_for_update=True)
        if not period:
            raise NotFoundError("Không tìm thấy kỳ lương.")
        if period.status in {"FINALIZED", "PAID"} and run_kind == "REGULAR":
            raise BusinessRuleError(
                "ERR_PAYROLL_LOCKED",
                "Kỳ lương đã chốt; không thể tính đè. Hãy tạo phiên bản điều chỉnh (ADJUSTMENT).",
            )
        ts = self.db.get(TimesheetPeriod, period.timesheet_period_id)
        if not ts or ts.status != "LOCKED":
            raise BusinessRuleError("ERR_TIMESHEET_NOT_LOCKED", "Bảng công nguồn phải ở trạng thái LOCKED.")
        policy = self.db.get(PayrollPolicy, period.policy_id)
        if not policy:
            raise NotFoundError("Không tìm thấy chính sách lương.")

        ts_lines = list(self.db.scalars(select(TimesheetLine).where(TimesheetLine.period_id == ts.id)))
        if not ts_lines:
            raise BusinessRuleError("ERR_EMPTY_TIMESHEET", "Bảng công nguồn chưa có dòng nhân viên nào.")
        if any(ln.unresolved_anomalies > 0 for ln in ts_lines):
            raise BusinessRuleError("ERR_UNRESOLVED_ANOMALIES", "Bảng công vẫn còn ngoại lệ chưa giải quyết.")

        m_first = period.period_month
        total_days = monthrange(m_first.year, m_first.month)[1]
        m_last = date(m_first.year, m_first.month, total_days)

        policy_spec = PolicySpec(
            ot_weekday_rate=policy.ot_weekday_rate,
            ot_weekend_rate=policy.ot_weekend_rate,
            ot_holiday_rate=policy.ot_holiday_rate,
            night_premium_rate=policy.night_premium_rate,
            night_ot_extra_rate=policy.night_ot_extra_rate,
            bhxh_employee_rate=policy.bhxh_employee_rate,
            bhyt_employee_rate=policy.bhyt_employee_rate,
            bhtn_employee_rate=policy.bhtn_employee_rate,
            bhxh_employer_rate=policy.bhxh_employer_rate,
            bhyt_employer_rate=policy.bhyt_employer_rate,
            bhtn_employer_rate=policy.bhtn_employer_rate,
            insurance_salary_cap=policy.insurance_salary_cap,
            personal_tax_deduction=policy.personal_tax_deduction,
            dependent_tax_deduction=policy.dependent_tax_deduction,
            rounding_unit=policy.rounding_unit,
            tax_brackets=tuple(policy.tax_brackets) if policy.tax_brackets else PolicySpec.tax_brackets,
        )

        # Determine next run_no
        max_no = self.db.scalar(select(func.coalesce(func.max(PayrollRun.run_no), 0)).where(
            PayrollRun.payroll_period_id == period.id
        ))
        prev_final = self.db.scalar(select(PayrollRun).where(
            PayrollRun.payroll_period_id == period.id,
            PayrollRun.status.in_(("FINALIZED", "PAID")),
        ).order_by(PayrollRun.run_no.desc()))

        post_lock_by_emp: dict[UUID, list[AttendanceAdjustment]] = {}
        applied_adj_ids: list[str] = []
        if run_kind == "ADJUSTMENT":
            approved_adjs = list(
                self.db.scalars(
                    select(AttendanceAdjustment).where(
                        AttendanceAdjustment.period_id == ts.id,
                        AttendanceAdjustment.is_post_lock.is_(True),
                        AttendanceAdjustment.status == "APPROVED",
                    )
                )
            )
            for adj in approved_adjs:
                post_lock_by_emp.setdefault(adj.employee_id, []).append(adj)
                if adj.applied_period_id is None:
                    applied_adj_ids.append(str(adj.id))

        run = PayrollRun(
            payroll_period_id=period.id,
            run_no=int(max_no or 0) + 1,
            run_kind=run_kind,
            reference_run_id=prev_final.id if (run_kind == "ADJUSTMENT" and prev_final) else None,
            status="DRAFT",
            input_snapshot={
                "timesheet_period_id": str(ts.id),
                "timesheet_revision": ts.revision,
                "policy_code": policy.code,
                "post_lock_adjustment_ids": applied_adj_ids,
                "calculated_at": now_utc().isoformat(),
            },
            created_by=actor.id,
        )
        self.db.add(run)
        self.db.flush()

        total_gross = Decimal("0")
        total_net = Decimal("0")
        total_empr_ins = Decimal("0")

        for ln in ts_lines:
            comp_rows = list(self.db.scalars(select(CompensationTerm).where(
                CompensationTerm.employee_id == ln.employee_id,
                CompensationTerm.effective_from <= m_last,
                (CompensationTerm.effective_to.is_(None) | (CompensationTerm.effective_to >= m_first)),
            ).order_by(CompensationTerm.effective_from.asc())))
            if not comp_rows:
                raise BusinessRuleError(
                    "ERR_MISSING_COMPENSATION",
                    f"Nhân viên {ln.employee_id} chưa có điều khoản lương (compensation_terms) hiệu lực trong tháng {m_first.strftime('%m/%Y')}.",
                )

            slices: list[CompensationSlice] = []
            for cr in comp_rows:
                s_d = max(cr.effective_from, m_first)
                e_d = min(cr.effective_to or m_last, m_last)
                active_d = (e_d - s_d).days + 1
                if active_d > 0:
                    slices.append(CompensationSlice(
                        active_days=active_d,
                        total_month_days=total_days,
                        base_monthly_salary=cr.base_monthly_salary,
                        insurance_salary_base=cr.insurance_salary_base,
                        shift_allowance=cr.shift_allowance,
                        meal_allowance=cr.meal_allowance,
                        transport_allowance=cr.transport_allowance,
                        other_taxable_allowance=cr.other_taxable_allowance,
                        other_nontaxable_allowance=cr.other_nontaxable_allowance,
                    ))

            emp_term = self.db.scalar(select(EmploymentTerm).where(
                EmploymentTerm.employee_id == ln.employee_id,
                EmploymentTerm.effective_from <= m_last,
                (EmploymentTerm.effective_to.is_(None) | (EmploymentTerm.effective_to >= m_first)),
            ).order_by(EmploymentTerm.effective_from.desc()))

            emp_adjs = post_lock_by_emp.get(ln.employee_id, [])
            def _sum_delta(key: str, fallback: int = 0, emp_adjs=emp_adjs) -> int:
                total = 0
                for adj in emp_adjs:
                    bd = adj.delta_breakdown or {}
                    if key in bd:
                        total += int(bd.get(key, 0) or 0)
                    elif fallback and key == "regular":
                        total += adj.delta_regular_minutes
                return total

            ts_input = TimesheetInput(
                standard_minutes=ln.standard_minutes,
                regular_minutes=max(0, ln.regular_minutes + _sum_delta("regular", 1)),
                paid_leave_minutes=ln.paid_leave_minutes,
                unpaid_leave_minutes=ln.unpaid_leave_minutes,
                night_minutes=max(0, ln.night_minutes + _sum_delta("night")),
                ot_weekday_minutes=max(0, ln.ot_weekday_minutes + _sum_delta("ot_weekday")),
                ot_weekend_minutes=max(0, ln.ot_weekend_minutes + _sum_delta("ot_weekend")),
                ot_holiday_minutes=max(0, ln.ot_holiday_minutes + _sum_delta("ot_holiday")),
                ot_night_weekday_minutes=max(0, ln.ot_night_weekday_minutes + _sum_delta("ot_night_weekday")),
                ot_night_weekend_minutes=max(0, ln.ot_night_weekend_minutes + _sum_delta("ot_night_weekend")),
                ot_night_holiday_minutes=max(0, ln.ot_night_holiday_minutes + _sum_delta("ot_night_holiday")),
                dependents_count=emp_term.dependents_count if emp_term else 0,
                tax_residency=emp_term.tax_residency if emp_term else "RESIDENT",
                social_insurance_eligible=emp_term.social_insurance_eligible if emp_term else True,
                health_insurance_eligible=emp_term.health_insurance_eligible if emp_term else True,
                unemployment_insurance_eligible=emp_term.unemployment_insurance_eligible if emp_term else True,
            )

            calc = calculate_payslip(timesheet=ts_input, comp_slices=slices, policy=policy_spec)
            ps = Payslip(
                payroll_run_id=run.id,
                payroll_period_id=period.id,
                employee_id=ln.employee_id,
                status="DRAFT",
                base_salary_amount=calc.base_salary_amount,
                ot_amount=calc.ot_amount,
                night_premium_amount=calc.night_premium_amount,
                allowance_amount=calc.allowance_amount,
                gross_income=calc.gross_income,
                employee_insurance_total=calc.employee_insurance_total,
                employer_insurance_total=calc.employer_insurance_total,
                taxable_income=calc.taxable_income,
                pit_amount=calc.pit_amount,
                other_deductions=calc.other_deductions,
                net_pay=calc.net_pay,
                unrounded_net_pay=calc.unrounded_net_pay,
                calculation_snapshot={
                    "standard_minutes": ln.standard_minutes,
                    "regular_minutes": ln.regular_minutes,
                    "paid_leave_minutes": ln.paid_leave_minutes,
                    "policy_code": policy.code,
                },
            )
            self.db.add(ps)
            self.db.flush()
            for line_spec in calc.lines:
                self.db.add(PayslipLine(
                    payslip_id=ps.id,
                    line_order=line_spec.line_order,
                    category=line_spec.category,
                    code=line_spec.code,
                    label=line_spec.label,
                    quantity=line_spec.quantity,
                    unit=line_spec.unit,
                    rate=line_spec.rate,
                    amount=line_spec.amount,
                    unrounded_amount=line_spec.unrounded_amount,
                    is_taxable=line_spec.is_taxable,
                    formula_note=line_spec.formula_note,
                ))

            total_gross += calc.gross_income
            total_net += calc.net_pay
            total_empr_ins += calc.employer_insurance_total

        run.total_gross = total_gross
        run.total_net = total_net
        run.total_employer_insurance = total_empr_ins
        period.revision += 1

        self.db.add(AuditLog(
            actor_user_id=actor.id,
            audit_scope=AuditScope.PAYROLL,
            action="PAYROLL_DRAFT_CALCULATED",
            entity_type="payroll_run",
            entity_id=run.id,
            after_state={"run_no": run.run_no, "total_gross": str(total_gross), "total_net": str(total_net)},
        ))
        self.db.commit()
        self.db.refresh(run)
        return run

    def list_runs(self, actor: User, period_id: UUID) -> list[PayrollRun]:
        self._require_hr(actor)
        return list(self.db.scalars(
            select(PayrollRun).where(PayrollRun.payroll_period_id == period_id).order_by(PayrollRun.run_no.desc())
        ))

    def finalize_run(self, actor: User, run_id: UUID, payload: PayrollRunAction) -> PayrollRun:
        self._require_hr(actor)
        run = self.db.get(PayrollRun, run_id, with_for_update=True)
        if not run:
            raise NotFoundError("Không tìm thấy đợt tính lương.")
        period = self.db.get(PayrollPeriod, run.payroll_period_id, with_for_update=True)
        if not period:
            raise NotFoundError("Không tìm thấy kỳ lương.")
        if period.revision != payload.revision:
            raise ConflictError("Kỳ lương đã thay đổi; vui lòng tải lại.")
        if run.status not in {"DRAFT", "REVIEW"}:
            raise BusinessRuleError("ERR_PAYROLL_STATE", f"Không thể chốt đợt lương từ trạng thái {run.status}.")

        now = now_utc()
        run.status = "FINALIZED"
        run.approved_by = actor.id
        run.approved_at = now
        run.note = payload.note or run.note

        period.status = "FINALIZED"
        period.finalized_by = actor.id
        period.finalized_at = now
        period.revision += 1

        payslips = list(self.db.scalars(select(Payslip).where(Payslip.payroll_run_id == run.id)))
        for ps in payslips:
            ps.status = "FINALIZED"

        # Mark post-lock adjustments included in this ADJUSTMENT run as applied exactly once (#10)
        adj_ids = (run.input_snapshot or {}).get("post_lock_adjustment_ids") or []
        if run.run_kind == "ADJUSTMENT" and adj_ids:
            adjs = list(
                self.db.scalars(
                    select(AttendanceAdjustment).where(
                        AttendanceAdjustment.id.in_([UUID(x) for x in adj_ids]),
                        AttendanceAdjustment.applied_period_id.is_(None),
                    )
                )
            )
            for adj in adjs:
                adj.applied_period_id = period.timesheet_period_id

        self.db.add(AuditLog(
            actor_user_id=actor.id,
            audit_scope=AuditScope.PAYROLL,
            action="PAYROLL_FINALIZED",
            entity_type="payroll_run",
            entity_id=run.id,
            after_state={"status": "FINALIZED", "total_net": str(run.total_net)},
        ))
        self.db.commit()
        self.db.refresh(run)
        return run

    def mark_paid(self, actor: User, period_id: UUID, payload: PayrollRunAction) -> PayrollPeriod:
        self._require_hr(actor)
        period = self.db.get(PayrollPeriod, period_id, with_for_update=True)
        if not period:
            raise NotFoundError("Không tìm thấy kỳ lương.")
        if period.status != "FINALIZED":
            raise BusinessRuleError("ERR_PAYROLL_STATE", "Chỉ kỳ lương đã FINALIZED mới được đánh dấu đã chi trả (PAID).")
        if period.revision != payload.revision:
            raise ConflictError("Kỳ lương đã thay đổi; vui lòng tải lại.")
        if not payload.payment_reference or not payload.payment_reference.strip():
            raise BusinessRuleError("ERR_PAYMENT_REF", "Cần mã xác nhận thanh toán (payment_reference) trước khi đánh dấu PAID.")

        now = now_utc()
        period.status = "PAID"
        period.paid_by = actor.id
        period.paid_at = now
        period.payment_reference = payload.payment_reference.strip()
        period.revision += 1

        for run in self.db.scalars(select(PayrollRun).where(
            PayrollRun.payroll_period_id == period.id, PayrollRun.status == "FINALIZED"
        )):
            run.status = "PAID"
            for ps in self.db.scalars(select(Payslip).where(Payslip.payroll_run_id == run.id)):
                ps.status = "PAID"

        self.db.add(AuditLog(
            actor_user_id=actor.id,
            audit_scope=AuditScope.PAYROLL,
            action="PAYROLL_MARKED_PAID",
            entity_type="payroll_period",
            entity_id=period.id,
            after_state={"status": "PAID", "payment_reference": period.payment_reference},
        ))
        self.db.commit()
        self.db.refresh(period)
        return period

    # ---- Payslips (HR sees all; EMPLOYEE sees ONLY own FINALIZED/PAID payslips; others 403) ----
    def list_payslips(self, actor: User, run_id: UUID | None = None) -> list[Payslip]:
        query = select(Payslip).options(selectinload(Payslip.lines))
        if actor.role == UserRole.HR:
            if run_id is not None:
                query = query.where(Payslip.payroll_run_id == run_id)
        elif actor.role == UserRole.EMPLOYEE:
            emp = self.db.scalar(select(Employee).where(Employee.user_id == actor.id))
            if not emp:
                return []
            query = query.where(
                Payslip.employee_id == emp.id,
                Payslip.status.in_(("FINALIZED", "PAID")),
            )
            if run_id is not None:
                query = query.where(Payslip.payroll_run_id == run_id)
        else:
            raise ForbiddenError("Vai trò hiện tại không có quyền xem phiếu lương.")
        return list(self.db.scalars(query.order_by(Payslip.created_at.desc())))
