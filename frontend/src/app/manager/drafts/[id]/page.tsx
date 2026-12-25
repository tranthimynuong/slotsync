"use client";

import { fmtSeconds } from "@/lib/format";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  GitCompare,
  Lock,
  Plus,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  UserPlus,
} from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { hasPermission } from "@/lib/rbac";
import type {
  Assignment,
  Candidate,
  Draft,
  Employee,
  Position,
  Requirement,
  Shift,
  Team,
  ValidateResult,
} from "@/lib/types";
import { fmtDateTime, fmtHourRange, fmtMinutes, fmtRange, shiftKindOf, weekLabel } from "@/lib/time";
import { Badge, Drawer, ErrorPanel, LoadingPanel, Segmented } from "@/components/ui";

const CONSENT_BADGE: Record<string, { label: string; tone: "neutral" | "accent" | "ok" | "warn" | "danger" }> = {
  not_required: { label: "Không làm thêm", tone: "neutral" },
  not_requested: { label: "Chưa gửi yêu cầu", tone: "warn" },
  pending: { label: "Đang chờ đồng ý", tone: "warn" },
  approved: { label: "Đã đồng ý", tone: "ok" },
  rejected: { label: "Đã từ chối", tone: "danger" },
};

const SOLVER_BADGE: Record<string, { label: string; tone: "neutral" | "accent" | "ok" | "warn" | "danger" }> = {
  OPTIMAL: { label: "Đã chứng minh tối ưu (OPTIMAL)", tone: "ok" },
  FEASIBLE: { label: "Đã có phương án khả thi (FEASIBLE)", tone: "accent" },
  INFEASIBLE: { label: "Chưa tìm được phương án", tone: "danger" },
  UNKNOWN: { label: "Hết thời gian tìm nghiệm", tone: "warn" },
};

export default function DraftDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { user, toast } = useAuth();

  const [draft, setDraft] = useState<Draft | null>(null);
  const [shifts, setShifts] = useState<Shift[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [positions, setPositions] = useState<Position[]>([]);
  const [teams, setTeams] = useState<Team[]>([]);
  const [validation, setValidation] = useState<ValidateResult | null>(null);
  const [rejectedCandidates, setRejectedCandidates] = useState<{ employee_id: string; reasons: string[] }[]>([]);

  const [view, setView] = useState<"assignments" | "diff" | "validate">("assignments");
  const [algorithm, setAlgorithm] = useState<"CP_SAT" | "GREEDY">("CP_SAT");
  const [onlyChangedOrShort, setOnlyChangedOrShort] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [optimizing, setOptimizing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [publishBlock, setPublishBlock] = useState<{ code: string; message: string } | null>(null);

  // Drawer chỉnh/thêm phân công
  const [editTarget, setEditTarget] = useState<{
    req: Requirement;
    shift: Shift;
    existing: Assignment | null;
    starts_at: string;
    ends_at: string;
  } | null>(null);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [candidateTab, setCandidateTab] = useState<"eligible" | "ineligible">("eligible");
  const [loadingCandidates, setLoadingCandidates] = useState(false);
  const [assignError, setAssignError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const d = await api.draft(id);
      const [sh, em, ps, tm] = await Promise.all([
        api.shifts(d.week_start),
        api.employees(),
        api.positions(),
        api.teams(),
      ]);
      setDraft(d);
      setShifts(sh.items);
      setEmployees(em.items);
      setPositions(ps.items);
      setTeams(tm.items);
      // Tự động gọi backend kiểm tra để hiển thị tách biệt độ phủ & điều kiện công bố
      const v = await api.validateDraft(d.id, d.revision);
      setValidation(v);
      setPublishBlock(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    load();
  }, [load]);

  const empMap = useMemo(() => new Map(employees.map((e) => [e.id, e])), [employees]);
  const posMap = useMemo(() => new Map(positions.map((p) => [p.id, p])), [positions]);
  const teamMap = useMemo(() => new Map(teams.map((t) => [t.id, t])), [teams]);
  const shiftMap = useMemo(() => new Map(shifts.map((s) => [s.id, s])), [shifts]);
  const weeklyHoursByEmployee = useMemo(() => {
    const hours = new Map<string, number>();
    for (const assignment of draft?.assignments ?? []) {
      const duration = Math.max(0, (Date.parse(assignment.ends_at) - Date.parse(assignment.starts_at)) / 3600000);
      if (!Number.isFinite(duration)) continue;
      hours.set(assignment.employee_id, (hours.get(assignment.employee_id) ?? 0) + duration);
    }
    return hours;
  }, [draft?.assignments]);
  const sortedCandidates = useMemo(
    () => [...candidates].sort((a, b) => {
      if (a.eligible !== b.eligible) return a.eligible ? -1 : 1;
      const scoreDiff = (b.score ?? 0) - (a.score ?? 0);
      if (scoreDiff !== 0) return scoreDiff;
      if (a.overtime_minutes !== b.overtime_minutes) return a.overtime_minutes - b.overtime_minutes;
      const aHours = a.weekly_minutes != null ? a.weekly_minutes / 60 : (weeklyHoursByEmployee.get(a.employee_id) ?? 0);
      const bHours = b.weekly_minutes != null ? b.weekly_minutes / 60 : (weeklyHoursByEmployee.get(b.employee_id) ?? 0);
      return aHours - bHours;
    }),
    [candidates, weeklyHoursByEmployee],
  );

  const handleOptimize = async () => {
    if (!draft) return;
    if (busy || optimizing) return;
    setOptimizing(true);
    setPublishBlock(null);
    try {
      const res = await api.optimizeDraft(draft.id, draft.revision, algorithm);
      if (res.draft) {
        setDraft(res.draft);
        const v = await api.validateDraft(res.draft.id, res.draft.revision);
        setValidation(v);
      }
      setRejectedCandidates(res.rejected_candidates ?? []);
      toast(
        `Tối ưu (${algorithm === "GREEDY" ? "Greedy" : "CP-SAT"}) hoàn tất: ${res.solver_status} (${fmtSeconds(res.elapsed_ms)})`,
        "success",
      );
    } catch (e) {
      const msg = e instanceof ApiError ? e.message : (e as Error).message;
      setPublishBlock({ code: e instanceof ApiError ? e.code : "ERROR", message: msg });
      toast(msg, "error");
    } finally {
      setOptimizing(false);
    }
  };

  const handleSubmitReview = async () => {
    if (!draft) return;
    if (busy || optimizing) return;
    setBusy(true);
    setPublishBlock(null);
    try {
      const updated = await api.submitDraftReview(draft.id, draft.revision);
      setDraft(updated);
      const v = await api.validateDraft(updated.id, updated.revision);
      setValidation(v);
      toast("Đã chuyển bản nháp sang trạng thái Chờ duyệt (REVIEW) để Quản lý rà soát và công bố.", "success");
    } catch (e) {
      const msg = e instanceof ApiError ? e.message : (e as Error).message;
      setPublishBlock({ code: e instanceof ApiError ? e.code : "ERROR", message: msg });
      toast(msg, "error");
    } finally {
      setBusy(false);
    }
  };

  const handleValidate = async () => {
    if (!draft) return;
    if (busy || optimizing) return;
    setBusy(true);
    try {
      const v = await api.validateDraft(draft.id, draft.revision);
      setValidation(v);
      setView("validate");
      toast(v.valid ? "Bản nháp hợp lệ, đủ điều kiện công bố." : `Còn ${v.errors.length} điều kiện cần xử lý trước công bố.`, v.valid ? "success" : "warning");
    } catch (e) {
      toast(e instanceof ApiError ? e.message : (e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const handleSendConsents = async (assignmentIds: string[]) => {
    if (!draft || assignmentIds.length === 0) return;
    if (busy || optimizing) return;
    setBusy(true);
    try {
      const res = await api.requestOvertimeConsents(draft.id, assignmentIds);
      setDraft(res.draft);
      const v = await api.validateDraft(res.draft.id, res.draft.revision);
      setValidation(v);
      toast(`Đã gửi ${res.items.length} yêu cầu đồng ý làm thêm đến nhân viên.`, "success");
    } catch (e) {
      toast(e instanceof ApiError ? e.message : (e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const handlePublish = async () => {
    if (!draft) return;
    if (busy || optimizing) return;
    setBusy(true);
    setPublishBlock(null);
    try {
      const res = await api.publish([{ id: draft.id, expected_revision: draft.revision }], draft.leave_request_id);
      toast(
        res.leave_status === "approved"
          ? `Đã công bố phiên bản ${res.published_versions[0]?.number} và duyệt đơn nghỉ.`
          : `Đã công bố lịch phiên bản ${res.published_versions[0]?.number}.`,
        "success",
      );
      router.push(`/manager/schedule?week=${draft.week_start}`);
    } catch (e) {
      if (e instanceof ApiError) {
        setPublishBlock({ code: e.code, message: e.message });
        toast(e.message, "error");
      } else {
        toast((e as Error).message, "error");
      }
    } finally {
      setBusy(false);
    }
  };

  const handleRecreateFromCurrent = async () => {
    if (!draft) return;
    if (busy || optimizing) return;
    setBusy(true);
    try {
      const fresh = await api.createDraft(draft.week_start, draft.leave_request_id);
      toast("Đã tạo bản nháp mới từ lịch hiện hành.", "success");
      router.push(`/manager/drafts/${fresh.id}`);
    } catch (e) {
      toast(e instanceof ApiError ? e.message : (e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const openEditor = async (req: Requirement, shift: Shift, existing: Assignment | null, starts_at: string, ends_at: string) => {
    if (!draft) return;
    setEditTarget({ req, shift, existing, starts_at, ends_at });
    setCandidateTab("eligible");
    setAssignError(null);
    setLoadingCandidates(true);
    try {
      const res = await api.candidates(draft.id, req.id, starts_at, ends_at, existing ? [existing.id] : []);
      setCandidates(res.items);
    } catch (e) {
      setAssignError((e as Error).message);
    } finally {
      setLoadingCandidates(false);
    }
  };

  const applyCandidate = async (employeeId: string) => {
    if (!draft || !editTarget) return;
    if (busy || optimizing) return;
    setBusy(true);
    setAssignError(null);
    try {
      const nextItems: Assignment[] = editTarget.existing
        ? draft.assignments.map((a) =>
            a.id === editTarget.existing!.id
              ? { ...a, employee_id: employeeId, starts_at: editTarget.starts_at, ends_at: editTarget.ends_at }
              : a,
          )
        : [
            ...draft.assignments,
            {
              id: `new-${Date.now()}`,
              requirement_id: editTarget.req.id,
              employee_id: employeeId,
              starts_at: editTarget.starts_at,
              ends_at: editTarget.ends_at,
              overtime_minutes: 0,
              consent_status: "not_required",
              locked: false,
            },
          ];
      const updated = await api.putAssignments(draft.id, draft.revision, nextItems);
      setDraft(updated);
      const v = await api.validateDraft(updated.id, updated.revision);
      setValidation(v);
      setEditTarget(null);
      toast("Đã cập nhật phân công. Nếu có làm thêm, xác nhận cũ đã được đặt lại.", "success");
    } catch (e) {
      setAssignError(e instanceof ApiError ? e.message : (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const removeAssignment = async (a: Assignment) => {
    if (!draft) return;
    if (busy || optimizing) return;
    setBusy(true);
    try {
      const updated = await api.putAssignments(
        draft.id,
        draft.revision,
        draft.assignments.filter((x) => x.id !== a.id),
      );
      setDraft(updated);
      const v = await api.validateDraft(updated.id, updated.revision);
      setValidation(v);
      toast("Đã bỏ phân công.", "info");
    } catch (e) {
      toast(e instanceof ApiError ? e.message : (e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const relevantReqs = useMemo(() => {
    if (!draft) return [];
    const changedReqIds = new Set(
      draft.changes.flatMap((c) => [c.before?.requirement_id, c.after?.requirement_id]).filter(Boolean),
    );
    const shortReqIds = new Set(draft.shortages.map((s) => s.requirement_id));
    const otReqIds = new Set(draft.assignments.filter((a) => a.overtime_minutes > 0).map((a) => a.requirement_id));
    const list = draft.requirements.filter((r) => {
      if (!onlyChangedOrShort) return true;
      if (changedReqIds.size === 0 && shortReqIds.size === 0 && otReqIds.size === 0) return true;
      return changedReqIds.has(r.id) || shortReqIds.has(r.id) || otReqIds.has(r.id);
    });
    return list.sort((a, b) => (shiftMap.get(a.shift_id)?.starts_at ?? "").localeCompare(shiftMap.get(b.shift_id)?.starts_at ?? ""));
  }, [draft, onlyChangedOrShort, shiftMap]);

  if (loading) return <LoadingPanel rows={6} />;
  if (error || !draft) return <ErrorPanel message={error ?? "Không tìm thấy bản nháp"} onRetry={load} />;

  const coverageOk = validation ? validation.coverage.complete : draft.shortages.length === 0;
  const notRequestedIds = draft.assignments.filter((a) => a.consent_status === "not_requested").map((a) => a.id);
  const pendingConsentIds = draft.assignments.filter((a) => a.consent_status === "pending").map((a) => a.id);
  const rejectedConsentIds = draft.assignments.filter((a) => a.consent_status === "rejected").map((a) => a.id);
  const canPublish = !!validation?.valid && !draft.stale;

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-eyebrow">
            <Link href="/manager/drafts" style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
              <ArrowLeft size={13} /> Bản nháp
            </Link>
            <span>·</span>
            <span className="mono">{draft.id}</span>
            <span>·</span>
            <span>Revision {draft.revision}</span>
            {draft.status && (
              <>
                <span>·</span>
                <Badge tone={draft.status === "REVIEW" ? "accent" : "neutral"}>
                  {draft.status === "REVIEW" ? "Chờ duyệt (REVIEW)" : "Bản nháp (DRAFT)"}
                </Badge>
              </>
            )}
          </div>
          <h1 className="page-title">
            {draft.leave_request_id ? "Tái lập lịch thay thế" : "Lập lịch tuần"} · {weekLabel(draft.week_start)}
          </h1>
          {draft.leave_request_id && (
            <p className="page-sub">Gắn đơn nghỉ {draft.leave_request_id}</p>
          )}
        </div>

        <div className="page-actions">
          <button type="button" className="btn btn--secondary btn--sm" disabled={busy || optimizing} onClick={load}>
            <RefreshCw size={14} /> Tải lại
          </button>
          <select
            className="select"
            aria-label="Thuật toán tối ưu"
            style={{ width: "auto", minWidth: 105, minHeight: 34, padding: "0 10px", fontSize: 13 }}
            value={algorithm}
            disabled={busy || optimizing}
            onChange={(e) => setAlgorithm(e.target.value as "CP_SAT" | "GREEDY")}
          >
            <option value="CP_SAT">CP-SAT</option>
            <option value="GREEDY">Greedy</option>
          </select>
          <button type="button" className="btn btn--secondary btn--sm" disabled={busy || optimizing || draft.stale} onClick={handleOptimize}>
            <Sparkles size={14} /> {optimizing ? "Đang tính toán..." : draft.solver ? "Chạy tối ưu lại" : "Chạy tối ưu"}
          </button>
          <button type="button" className="btn btn--secondary btn--sm" disabled={busy || optimizing} onClick={handleValidate}>
            <ShieldCheck size={14} /> Kiểm tra bản nháp
          </button>
          {hasPermission(user, "schedule.review") && draft.status === "DRAFT" && (
            <button
              type="button"
              className="btn btn--dark btn--sm"
              disabled={busy || optimizing || draft.stale}
              onClick={handleSubmitReview}
            >
              <Send size={14} /> Gửi duyệt
            </button>
          )}
          {hasPermission(user, "schedule.publish") && (
            <button
              type="button"
              className="btn btn--primary btn--sm"
              disabled={busy || optimizing}
              onClick={handlePublish}
            >
              <CheckCircle2 size={15} />
              {draft.leave_request_id ? "Duyệt nghỉ và công bố" : "Công bố lịch"}
            </button>
          )}
        </div>
      </div>

      {/* Banner bản nháp cũ (Nhánh 4) */}
      {draft.stale && (
        <div className="banner banner--danger" role="alert">
          <div style={{ display: "flex", gap: 10 }}>
            <AlertTriangle size={18} style={{ flexShrink: 0, marginTop: 2 }} />
            <div>
              <div style={{ fontWeight: 700 }}>Bản nháp dựa trên dữ liệu đã cũ — chặn công bố</div>
              <div style={{ marginTop: 2 }}>{draft.stale_reason}</div>
            </div>
          </div>
          <button type="button" className="btn btn--dark btn--sm" disabled={busy} onClick={handleRecreateFromCurrent}>
            Tạo lại từ lịch hiện hành
          </button>
        </div>
      )}

      {/* Banner lỗi chặn công bố từ backend */}
      {publishBlock && !draft.stale && (
        <div className="banner banner--danger" role="alert">
          <div style={{ display: "flex", gap: 10 }}>
            <AlertTriangle size={18} style={{ flexShrink: 0, marginTop: 2 }} />
            <div>
              <div style={{ fontWeight: 700 }}>Công bố bị chặn ({publishBlock.code})</div>
              <div style={{ marginTop: 2 }}>
                {publishBlock.message}. Lịch hiện hành và trạng thái đơn nghỉ vẫn được giữ nguyên.
              </div>
            </div>
          </div>
          <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
            {publishBlock.code === "OVERTIME_CONSENT_REQUIRED" && notRequestedIds.length > 0 && (
              <button type="button" className="btn btn--dark btn--sm" onClick={() => handleSendConsents(notRequestedIds)}>
                <Send size={13} /> Gửi xác nhận
              </button>
            )}
            <button type="button" className="btn btn--secondary btn--sm" onClick={load}>
              Tải lại
            </button>
          </div>
        </div>
      )}

      {/* Thanh trạng thái tách riêng: Độ phủ nhân sự vs Điều kiện công bố + Kết quả bộ giải */}
      <section className="metric-strip">
        <div className="metric-cell">
          <span className="metric-label">Độ phủ nhân sự</span>
          <span className="metric-value" style={{ fontSize: 20, color: coverageOk ? "var(--ok)" : "var(--danger)" }}>
            {coverageOk ? "Đủ người" : `Thiếu ${draft.shortages.length} đoạn`}
          </span>
          <span className="metric-meta">
            {coverageOk ? "Mọi ca đều phủ kín định biên" : "Cần bổ sung người cho đoạn thiếu"}
          </span>
        </div>

        <div className="metric-cell">
          <span className="metric-label">Điều kiện công bố</span>
          <span
            className="metric-value"
            style={{
              fontSize: 20,
              color: canPublish ? "var(--ok)" : "var(--heat)",
            }}
          >
            {draft.stale
              ? "Cần cập nhật bản nháp"
              : canPublish
                ? "Sẵn sàng công bố"
                : !coverageOk
                  ? "Thiếu người"
                  : notRequestedIds.length > 0
                    ? "Chưa gửi xác nhận OT"
                    : pendingConsentIds.length > 0
                      ? "Chờ đồng ý làm thêm"
                      : rejectedConsentIds.length > 0
                        ? "Có từ chối làm thêm"
                        : "Còn vi phạm"}
          </span>
          <span className="metric-meta">
            {coverageOk && !canPublish && (notRequestedIds.length > 0 || pendingConsentIds.length > 0)
              ? "Đủ người nhưng cần nhân viên xác nhận làm thêm"
              : `Kiểm tra lúc ${validation ? fmtDateTime(validation.checked_at) : "–"}`}
          </span>
        </div>

        <div className="metric-cell">
          <span className="metric-label">Trạng thái bộ giải</span>
          <div style={{ marginTop: 2 }}>
            {optimizing ? (
              <Badge tone="accent">Đang tính toán...</Badge>
            ) : draft.solver ? (
              <Badge tone={SOLVER_BADGE[draft.solver.solver_status]?.tone ?? "neutral"}>
                {SOLVER_BADGE[draft.solver.solver_status]?.label ?? draft.solver.solver_status}
              </Badge>
            ) : (
              <Badge tone="neutral">Chưa chạy tối ưu</Badge>
            )}
          </div>
          <span className="metric-meta tabular">
            {draft.solver ? `Thời gian chạy ${fmtSeconds(draft.solver.elapsed_ms)}` : "Nhấn Chạy tối ưu để tìm phương án"}
          </span>
        </div>

        <div className="metric-cell">
          <span className="metric-label">Thay đổi so với lịch gốc</span>
          <span className="metric-value">{draft.changes.length}</span>
          <span className="metric-meta">
            {draft.solver?.objective_metrics
              ? `Phút-người thiếu: ${draft.solver.objective_metrics.shortage_person_minutes} · Đáp ứng nguyện vọng: ${draft.solver.objective_metrics.preferences_satisfied}`
              : "So sánh với phiên bản đang công bố"}
          </span>
        </div>
      </section>

      {/* Thanh chuyển góc nhìn */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
        <Segmented
          value={view}
          onChange={setView}
          dark
          options={[
            { value: "assignments", label: "Phân công & Thiếu người" },
            { value: "diff", label: "Đối chiếu thay đổi", count: draft.changes.length },
            { value: "validate", label: "Kiểm tra trước công bố", count: validation?.errors.length ?? 0 },
          ]}
        />

        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          {view === "assignments" && (
            <label style={{ display: "inline-flex", alignItems: "center", gap: 7, fontSize: 13, color: "var(--text-2)", cursor: "pointer" }}>
              <input type="checkbox" checked={onlyChangedOrShort} onChange={(e) => setOnlyChangedOrShort(e.target.checked)} />
              Chỉ hiện ca có thay đổi / thiếu người / làm thêm
            </label>
          )}
          {notRequestedIds.length > 0 && (
            <button
              type="button"
              className="btn btn--primary btn--sm"
              disabled={busy}
              onClick={() => handleSendConsents(notRequestedIds)}
            >
              <Send size={14} /> Gửi tất cả yêu cầu làm thêm ({notRequestedIds.length})
            </button>
          )}
        </div>
      </div>

      {/* GÓC NHÌN 1: Phân công & Thiếu người */}
      {view === "assignments" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          {relevantReqs.map((req) => {
            const shift = shiftMap.get(req.shift_id);
            if (!shift) return null;
            const pos = posMap.get(req.position_id);
            const tm = teamMap.get(req.team_id);
            const asgs = draft.assignments
              .filter((a) => a.requirement_id === req.id)
              .sort((a, b) => a.starts_at.localeCompare(b.starts_at));
            const shs = draft.shortages.filter((s) => s.requirement_id === req.id);
            const locked = Date.parse(shift.starts_at) <= Date.now();

            return (
              <section key={req.id} className="panel">
                <div className="panel-head">
                  <div>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <strong>
                        {shiftKindOf(shift.starts_at, shift.shift_type).label} · {pos?.name}
                      </strong>
                      <span className="tabular" style={{ fontSize: 13, color: "var(--text-2)" }}>
                        {fmtRange(shift.starts_at, shift.ends_at)}
                      </span>
                      <Badge tone="neutral">{tm?.name} · Định biên {req.required_count}</Badge>
                      {locked && (
                        <Badge tone="neutral">
                          <Lock size={11} /> Đã khóa
                        </Badge>
                      )}
                      {shs.length === 0 ? (
                        <Badge tone="ok">Đủ người</Badge>
                      ) : (
                        <Badge tone="danger">Thiếu người</Badge>
                      )}
                    </div>
                  </div>

                  {!locked && (
                    <button
                      type="button"
                      className="btn btn--secondary btn--sm"
                      disabled={busy}
                      onClick={() => openEditor(req, shift, null, shift.starts_at, shift.ends_at)}
                    >
                      <Plus size={14} /> Thêm phân công
                    </button>
                  )}
                </div>

                {/* Các đoạn thiếu người */}
                {shs.map((s, idx) => (
                  <div
                    key={`sh-${idx}`}
                    className="panel-row"
                    style={{ background: "rgba(215, 0, 21, 0.04)" }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                      <AlertTriangle size={16} color="var(--danger)" />
                      <div>
                        <div style={{ fontWeight: 650, color: "var(--danger)" }}>
                          Thiếu {s.missing_count} {pos?.id === "pos-bt" ? "kỹ thuật viên" : pos?.name.toLowerCase()} từ{" "}
                          <span className="tabular">{fmtHourRange(s.starts_at, s.ends_at).replace("–", " đến ")}</span>
                        </div>
                        <div className="tabular" style={{ fontSize: 12.5, color: "var(--text-2)" }}>
                          {fmtRange(s.starts_at, s.ends_at)}
                        </div>
                      </div>
                    </div>
                    {!locked && (
                      <button
                        type="button"
                        className="btn btn--primary btn--sm"
                        disabled={busy}
                        onClick={() => openEditor(req, shift, null, s.starts_at, s.ends_at)}
                      >
                        <UserPlus size={14} /> Chọn người cho đoạn này
                      </button>
                    )}
                  </div>
                ))}

                {/* Các phân công hiện có */}
                {asgs.map((a) => {
                  const emp = empMap.get(a.employee_id);
                  const isSplit = a.starts_at !== shift.starts_at || a.ends_at !== shift.ends_at;
                  const consentMeta = CONSENT_BADGE[a.consent_status] ?? CONSENT_BADGE.not_required;
                  return (
                    <div key={a.id} className="panel-row">
                      <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                          <strong>{emp?.name ?? a.employee_id}</strong>
                          <span className="mono" style={{ fontSize: 12, color: "var(--text-3)" }}>
                            {emp?.code} · {teamMap.get(emp?.team_id ?? "")?.name}
                          </span>
                          {isSplit ? (
                            <Badge tone="accent">Chia ca: {fmtHourRange(a.starts_at, a.ends_at)}</Badge>
                          ) : (
                            <Badge tone="neutral">Nguyên ca</Badge>
                          )}
                          {a.kind === "transfer" && <Badge tone="accent">Điều chuyển tạm thời</Badge>}
                          {a.overtime_minutes > 0 && (
                            <>
                              <Badge tone="warn">Làm thêm {fmtMinutes(a.overtime_minutes)}</Badge>
                              <Badge tone={consentMeta.tone}>{consentMeta.label}</Badge>
                            </>
                          )}
                        </div>
                        <div className="tabular" style={{ fontSize: 12.5, color: "var(--text-2)" }}>
                          {fmtRange(a.starts_at, a.ends_at)}
                        </div>
                      </div>

                      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                        {a.overtime_minutes > 0 && (a.consent_status === "not_requested" || a.consent_status === "rejected") && (
                          <button
                            type="button"
                            className="btn btn--primary btn--sm"
                            disabled={busy}
                            onClick={() => handleSendConsents([a.id])}
                          >
                            <Send size={13} /> Gửi yêu cầu đồng ý
                          </button>
                        )}
                        {!a.locked && (
                          <>
                            <button
                              type="button"
                              className="btn btn--secondary btn--sm"
                              disabled={busy}
                              onClick={() => openEditor(req, shift, a, a.starts_at, a.ends_at)}
                            >
                              Đổi người
                            </button>
                            <button
                              type="button"
                              className="btn btn--ghost btn--sm"
                              disabled={busy}
                              onClick={() => removeAssignment(a)}
                              aria-label="Bỏ phân công"
                            >
                              <Trash2 size={14} />
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </section>
            );
          })}

          {rejectedCandidates.length > 0 && (
            <section className="panel">
              <div className="panel-head">
                <div>
                  <h2 className="panel-title">Ứng viên không phù hợp</h2>
                </div>
              </div>
              {rejectedCandidates.map((rc) => {
                const emp = empMap.get(rc.employee_id);
                return (
                  <div key={rc.employee_id} className="panel-row">
                    <div>
                      <strong>
                        {emp?.name ?? rc.employee_id}{" "}
                        <span className="mono" style={{ fontSize: 12, color: "var(--text-3)" }}>{emp?.code}</span>
                      </strong>
                      <div style={{ fontSize: 13, color: "var(--text-2)", marginTop: 2 }}>
                        {rc.reasons.join(" · ")}
                      </div>
                    </div>
                  </div>
                );
              })}
            </section>
          )}
        </div>
      )}

      {/* GÓC NHÌN 2: Đối chiếu thay đổi (Diff) */}
      {view === "diff" && (
        <section className="panel">
          <div className="panel-head">
            <div>
              <h2 className="panel-title">Đối chiếu lịch đã công bố và bản nháp</h2>
            </div>
            <Badge tone="accent">
              <GitCompare size={12} /> {draft.changes.length} thay đổi
            </Badge>
          </div>
          {draft.changes.length === 0 ? (
            <div className="panel-body" style={{ padding: "32px 22px", textAlign: "center", color: "var(--text-2)" }}>
              Chưa có thay đổi nào so với lịch đang công bố. Nhấn <strong>Chạy tối ưu</strong> hoặc chỉnh sửa phân công.
            </div>
          ) : (
            draft.changes.map((c, idx) => {
              const ref = c.after ?? c.before!;
              const req = draft.requirements.find((r) => r.id === ref.requirement_id);
              const pos = req ? posMap.get(req.position_id) : undefined;
              const empBefore = c.before ? empMap.get(c.before.employee_id) : undefined;
              const empAfter = c.after ? empMap.get(c.after.employee_id) : undefined;
              return (
                <div key={idx} className="panel-row">
                  <div>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <Badge tone={c.type === "added" ? "ok" : c.type === "removed" ? "danger" : "accent"}>
                        {c.type === "added" ? "Thêm mới" : c.type === "removed" ? "Gỡ phân công" : "Thay đổi"}
                      </Badge>
                      <strong>{pos?.name ?? "Vị trí"}</strong>
                      {c.after?.kind === "transfer" && <Badge tone="accent">Điều chuyển tạm thời</Badge>}
                      {c.after && c.after.overtime_minutes > 0 && (
                        <Badge tone="warn">Làm thêm {fmtMinutes(c.after.overtime_minutes)}</Badge>
                      )}
                    </div>
                    <div style={{ fontSize: 13.5, color: "var(--text-body)", marginTop: 4 }}>
                      {c.type === "removed" && (
                        <>
                          Gỡ <strong>{empBefore?.name}</strong> khỏi đoạn <span className="tabular">{fmtRange(c.before!.starts_at, c.before!.ends_at)}</span>
                        </>
                      )}
                      {c.type === "added" && (
                        <>
                          Phân công <strong>{empAfter?.name}</strong> (tổ gốc {teamMap.get(empAfter?.team_id ?? "")?.name}) đoạn{" "}
                          <span className="tabular">{fmtRange(c.after!.starts_at, c.after!.ends_at)}</span>
                        </>
                      )}
                      {c.type === "modified" && (
                        <>
                          <strong>{empBefore?.name}</strong> ({fmtHourRange(c.before!.starts_at, c.before!.ends_at)}) →{" "}
                          <strong>{empAfter?.name}</strong> ({fmtHourRange(c.after!.starts_at, c.after!.ends_at)})
                        </>
                      )}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </section>
      )}

      {/* GÓC NHÌN 3: Kiểm tra trước công bố */}
      {view === "validate" && validation && (
        <section className="panel">
          <div className="panel-head">
            <div>
              <h2 className="panel-title">Kết quả kiểm tra</h2>
            </div>
            <Badge tone={validation.valid ? "ok" : "danger"}>
              {validation.valid ? "Đủ điều kiện công bố" : `${validation.errors.length} lỗi chặn`}
            </Badge>
          </div>
          {validation.errors.length === 0 ? (
            <div className="panel-body">
              <div className="banner banner--ok">
                Tất cả điều kiện về độ phủ, kỹ năng, thời gian nghỉ 12 giờ, đơn nghỉ và xác nhận làm thêm đều hợp lệ.
              </div>
            </div>
          ) : (
            validation.errors.map((errItem, idx) => (
              <div key={idx} className="panel-row">
                <div>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <Badge tone="danger">{errItem.code}</Badge>
                    <span style={{ fontWeight: 600 }}>{errItem.message}</span>
                  </div>
                </div>
                <div>
                  {errItem.action === "send_consent" && notRequestedIds.length > 0 && (
                    <button type="button" className="btn btn--primary btn--sm" onClick={() => handleSendConsents(notRequestedIds)}>
                      Gửi xác nhận
                    </button>
                  )}
                  {errItem.action === "add_people" && (
                    <button type="button" className="btn btn--secondary btn--sm" onClick={() => setView("assignments")}>
                      Thêm người
                    </button>
                  )}
                  {errItem.action === "reoptimize" && (
                    <button type="button" className="btn btn--secondary btn--sm" onClick={handleOptimize}>
                      Chạy tối ưu lại
                    </button>
                  )}
                  {errItem.action === "reload" && (
                    <button type="button" className="btn btn--secondary btn--sm" onClick={draft.stale ? handleRecreateFromCurrent : load}>
                      {draft.stale ? "Tạo lại bản nháp" : "Tải lại"}
                    </button>
                  )}
                </div>
              </div>
            ))
          )}
        </section>
      )}

      {/* Drawer chọn ứng viên */}
      <Drawer
        open={!!editTarget}
        onClose={() => setEditTarget(null)}
        title={editTarget ? `Chọn nhân viên · ${posMap.get(editTarget.req.position_id)?.name}` : ""}
        subtitle={editTarget ? fmtRange(editTarget.starts_at, editTarget.ends_at) : ""}
      >
        {assignError && <div className="banner banner--danger">{assignError}</div>}
        {editTarget?.existing && editTarget.existing.overtime_minutes > 0 && (
          <div className="banner banner--warn">
            Khi thay đổi người nhận hoặc khung giờ làm thêm, xác nhận cũ sẽ hết hiệu lực và cần gửi xác nhận lại.
          </div>
        )}
        {loadingCandidates ? (
          <LoadingPanel rows={4} />
        ) : (() => {
          const eligibleList = sortedCandidates.filter((c) => c.eligible);
          const ineligibleList = sortedCandidates.filter((c) => !c.eligible);
          const visibleList = candidateTab === "eligible" ? eligibleList : ineligibleList;
          return (
            <div style={{ display: "grid", gap: 12 }}>
              <Segmented
                value={candidateTab}
                onChange={setCandidateTab}
                options={[
                  { value: "eligible", label: `Hợp lệ (${eligibleList.length})` },
                  { value: "ineligible", label: `Bị loại (${ineligibleList.length})` },
                ]}
              />
              {visibleList.length === 0 ? (
                <div className="banner banner--neutral">
                  {candidateTab === "eligible"
                    ? "Không có nhân viên hợp lệ nào cho đoạn ca này. Xem tab Bị loại để biết nguyên nhân BRxx."
                    : "Không có nhân viên nào bị loại cho đoạn ca này."}
                </div>
              ) : (
                <div className="panel" style={{ boxShadow: "none", border: "1px solid var(--hairline-strong)" }}>
                  {visibleList.map((c) => {
                    const emp = empMap.get(c.employee_id);
                    const weekH = c.weekly_minutes != null
                      ? c.weekly_minutes / 60
                      : (weeklyHoursByEmployee.get(c.employee_id) ?? 0);
                    return (
                      <div key={c.employee_id} className="panel-row" style={{ padding: "12px 14px", gap: 12 }}>
                        <div style={{ minWidth: 0 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                            <strong>{emp?.name ?? c.employee_id}</strong>
                            {c.eligible && typeof c.score === "number" && (
                              <Badge tone={c.score >= 70 ? "ok" : c.score >= 45 ? "accent" : "warn"}>
                                Điểm {c.score}/100
                              </Badge>
                            )}
                            <span className="mono" style={{ fontSize: 12, color: "var(--text-2)" }}>
                              · {weekH.toLocaleString("vi-VN", { maximumFractionDigits: 1 })}h/tuần
                            </span>
                            <span className="mono" style={{ fontSize: 11.5, color: "var(--text-3)" }}>
                              {emp?.code} · {teamMap.get(emp?.team_id ?? "")?.name}
                            </span>
                            {c.same_team && <Badge tone="ok">Cùng tổ</Badge>}
                            {c.preferred && <Badge tone="accent">Ưu tiên ca</Badge>}
                            {c.avoid && <Badge tone="warn">Tránh ca</Badge>}
                            {c.overtime_minutes > 0 && <Badge tone="warn">OT +{fmtMinutes(c.overtime_minutes)}</Badge>}
                          </div>
                          {c.eligible && c.reasons && c.reasons.length > 0 && (
                            <div style={{ fontSize: 12, color: "var(--text-2)", marginTop: 4 }}>
                              {c.reasons.join(" · ")}
                            </div>
                          )}
                          {!c.eligible && (
                            <div style={{ display: "flex", flexDirection: "column", gap: 4, marginTop: 6 }}>
                              {c.violations.map((v, idx) => (
                                <div key={`${v.code}-${idx}`} style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: "var(--danger)" }}>
                                  <Badge tone="danger">{v.code}</Badge>
                                  <span>{v.message}</span>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                        <button
                          type="button"
                          className={`btn btn--sm ${c.eligible ? "btn--primary" : "btn--secondary"}`}
                          disabled={busy}
                          onClick={() => applyCandidate(c.employee_id)}
                        >
                          {c.eligible ? "Chọn" : "Thử chọn"}
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })()}
      </Drawer>
    </>
  );
}
