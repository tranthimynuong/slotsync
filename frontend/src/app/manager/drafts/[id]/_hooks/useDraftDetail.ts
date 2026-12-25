"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { api, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { fmtSeconds } from "@/lib/format";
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

export interface DraftEditTarget {
  req: Requirement;
  shift: Shift;
  existing: Assignment | null;
  starts_at: string;
  ends_at: string;
}

export type DraftViewTab = "assignments" | "diff" | "validate";
export type CandidateTab = "eligible" | "ineligible";

export function useDraftDetail(id: string) {
  const router = useRouter();
  const { user, toast } = useAuth();

  const [draft, setDraft] = useState<Draft | null>(null);
  const [shifts, setShifts] = useState<Shift[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [positions, setPositions] = useState<Position[]>([]);
  const [teams, setTeams] = useState<Team[]>([]);
  const [validation, setValidation] = useState<ValidateResult | null>(null);
  const [rejectedCandidates, setRejectedCandidates] = useState<{ employee_id: string; reasons: string[] }[]>([]);

  const [view, setView] = useState<DraftViewTab>("assignments");
  const [algorithm, setAlgorithm] = useState<"CP_SAT" | "GREEDY">("CP_SAT");
  const [onlyChangedOrShort, setOnlyChangedOrShort] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [optimizing, setOptimizing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [publishBlock, setPublishBlock] = useState<{ code: string; message: string } | null>(null);

  const [editTarget, setEditTarget] = useState<DraftEditTarget | null>(null);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [candidateTab, setCandidateTab] = useState<CandidateTab>("eligible");
  const [loadingCandidates, setLoadingCandidates] = useState(false);
  const [assignError, setAssignError] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const loadSeqRef = useRef(0);
  const candidateSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const [d, em, ps, tm] = await Promise.all([
        api.draft(id),
        api.employees(),
        api.positions(),
        api.teams(),
      ]);
      if (!mountedRef.current || seq !== loadSeqRef.current) return;
      const [sh, v] = await Promise.all([
        api.shifts(d.week_start),
        api.validateDraft(d.id, d.revision),
      ]);
      if (!mountedRef.current || seq !== loadSeqRef.current) return;
      setDraft(d);
      setEmployees(em.items);
      setPositions(ps.items);
      setTeams(tm.items);
      setShifts(sh.items);
      setValidation(v);
      setPublishBlock(null);
    } catch (e) {
      if (!mountedRef.current || seq !== loadSeqRef.current) return;
      setError((e as Error).message);
    } finally {
      if (mountedRef.current && seq === loadSeqRef.current) {
        setLoading(false);
      }
    }
  }, [id]);

  useEffect(() => {
    let alive = true;
    const run = async () => {
      const seq = ++loadSeqRef.current;
      setLoading(true);
      setError(null);
      try {
        const [d, em, ps, tm] = await Promise.all([
          api.draft(id),
          api.employees(),
          api.positions(),
          api.teams(),
        ]);
        if (!alive || !mountedRef.current || seq !== loadSeqRef.current) return;
        const [sh, v] = await Promise.all([
          api.shifts(d.week_start),
          api.validateDraft(d.id, d.revision),
        ]);
        if (!alive || !mountedRef.current || seq !== loadSeqRef.current) return;
        setDraft(d);
        setEmployees(em.items);
        setPositions(ps.items);
        setTeams(tm.items);
        setShifts(sh.items);
        setValidation(v);
        setPublishBlock(null);
      } catch (e) {
        if (!alive || !mountedRef.current || seq !== loadSeqRef.current) return;
        setError((e as Error).message);
      } finally {
        if (alive && mountedRef.current && seq === loadSeqRef.current) {
          setLoading(false);
        }
      }
    };
    void run();
    return () => {
      alive = false;
    };
  }, [id]);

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
    () =>
      [...candidates].sort((a, b) => {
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

  const handleOptimize = useCallback(async () => {
    if (!draft || busy || optimizing) return;
    setOptimizing(true);
    setPublishBlock(null);
    try {
      const res = await api.optimizeDraft(draft.id, draft.revision, algorithm);
      if (!mountedRef.current) return;
      if (res.draft) {
        setDraft(res.draft);
        const v = await api.validateDraft(res.draft.id, res.draft.revision);
        if (!mountedRef.current) return;
        setValidation(v);
      }
      setRejectedCandidates(res.rejected_candidates ?? []);
      toast(
        `Tối ưu (${algorithm === "GREEDY" ? "Greedy" : "CP-SAT"}) hoàn tất: ${res.solver_status} (${fmtSeconds(res.elapsed_ms)})`,
        "success",
      );
    } catch (e) {
      if (!mountedRef.current) return;
      const msg = e instanceof ApiError ? e.message : (e as Error).message;
      setPublishBlock({ code: e instanceof ApiError ? e.code : "ERROR", message: msg });
      toast(msg, "error");
    } finally {
      if (mountedRef.current) setOptimizing(false);
    }
  }, [draft, busy, optimizing, algorithm, toast]);

  const handleSubmitReview = useCallback(async () => {
    if (!draft || busy || optimizing) return;
    setBusy(true);
    setPublishBlock(null);
    try {
      const updated = await api.submitDraftReview(draft.id, draft.revision);
      if (!mountedRef.current) return;
      setDraft(updated);
      const v = await api.validateDraft(updated.id, updated.revision);
      if (!mountedRef.current) return;
      setValidation(v);
      toast("Đã chuyển bản nháp sang trạng thái Chờ duyệt (REVIEW) để Quản lý rà soát và công bố.", "success");
    } catch (e) {
      if (!mountedRef.current) return;
      const msg = e instanceof ApiError ? e.message : (e as Error).message;
      setPublishBlock({ code: e instanceof ApiError ? e.code : "ERROR", message: msg });
      toast(msg, "error");
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }, [draft, busy, optimizing, toast]);

  const handleValidate = useCallback(async () => {
    if (!draft || busy || optimizing) return;
    setBusy(true);
    try {
      const v = await api.validateDraft(draft.id, draft.revision);
      if (!mountedRef.current) return;
      setValidation(v);
      setView("validate");
      toast(
        v.valid ? "Bản nháp hợp lệ, đủ điều kiện công bố." : `Còn ${v.errors.length} điều kiện cần xử lý trước công bố.`,
        v.valid ? "success" : "warning",
      );
    } catch (e) {
      if (!mountedRef.current) return;
      toast(e instanceof ApiError ? e.message : (e as Error).message, "error");
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }, [draft, busy, optimizing, toast]);

  const handleSendConsents = useCallback(
    async (assignmentIds: string[]) => {
      if (!draft || assignmentIds.length === 0 || busy || optimizing) return;
      setBusy(true);
      try {
        const res = await api.requestOvertimeConsents(draft.id, assignmentIds);
        if (!mountedRef.current) return;
        setDraft(res.draft);
        const v = await api.validateDraft(res.draft.id, res.draft.revision);
        if (!mountedRef.current) return;
        setValidation(v);
        toast(`Đã gửi ${res.items.length} yêu cầu đồng ý làm thêm đến nhân viên.`, "success");
      } catch (e) {
        if (!mountedRef.current) return;
        toast(e instanceof ApiError ? e.message : (e as Error).message, "error");
      } finally {
        if (mountedRef.current) setBusy(false);
      }
    },
    [draft, busy, optimizing, toast],
  );

  const handlePublish = useCallback(async () => {
    if (!draft || busy || optimizing) return;
    setBusy(true);
    setPublishBlock(null);
    try {
      const res = await api.publish([{ id: draft.id, expected_revision: draft.revision }], draft.leave_request_id);
      if (!mountedRef.current) return;
      toast(
        res.leave_status === "approved"
          ? `Đã công bố phiên bản ${res.published_versions[0]?.number} và duyệt đơn nghỉ.`
          : `Đã công bố lịch phiên bản ${res.published_versions[0]?.number}.`,
        "success",
      );
      router.push(`/manager/scheduling?view=week&week=${encodeURIComponent(draft.week_start)}`);
    } catch (e) {
      if (!mountedRef.current) return;
      if (e instanceof ApiError) {
        setPublishBlock({ code: e.code, message: e.message });
        toast(e.message, "error");
      } else {
        toast((e as Error).message, "error");
      }
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }, [draft, busy, optimizing, toast, router]);

  const handleRecreateFromCurrent = useCallback(async () => {
    if (!draft || busy || optimizing) return;
    setBusy(true);
    try {
      const fresh = await api.createDraft(draft.week_start, draft.leave_request_id);
      if (!mountedRef.current) return;
      toast("Đã tạo bản nháp mới từ lịch hiện hành.", "success");
      router.push(`/manager/drafts/${fresh.id}`);
    } catch (e) {
      if (!mountedRef.current) return;
      toast(e instanceof ApiError ? e.message : (e as Error).message, "error");
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }, [draft, busy, optimizing, toast, router]);

  const openEditor = useCallback(
    async (req: Requirement, shift: Shift, existing: Assignment | null, starts_at: string, ends_at: string) => {
      if (!draft) return;
      const seq = ++candidateSeqRef.current;
      setEditTarget({ req, shift, existing, starts_at, ends_at });
      setCandidateTab("eligible");
      setAssignError(null);
      setCandidates([]);
      setLoadingCandidates(true);
      try {
        const res = await api.candidates(draft.id, req.id, starts_at, ends_at, existing ? [existing.id] : []);
        if (!mountedRef.current || seq !== candidateSeqRef.current) return;
        setCandidates(res.items);
      } catch (e) {
        if (!mountedRef.current || seq !== candidateSeqRef.current) return;
        setAssignError((e as Error).message);
      } finally {
        if (mountedRef.current && seq === candidateSeqRef.current) {
          setLoadingCandidates(false);
        }
      }
    },
    [draft],
  );

  const closeEditor = useCallback(() => {
    candidateSeqRef.current += 1;
    setEditTarget(null);
  }, []);

  const applyCandidate = useCallback(
    async (employeeId: string) => {
      if (!draft || !editTarget || busy || optimizing) return;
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
        if (!mountedRef.current) return;
        setDraft(updated);
        const v = await api.validateDraft(updated.id, updated.revision);
        if (!mountedRef.current) return;
        setValidation(v);
        setEditTarget(null);
        toast("Đã cập nhật phân công. Nếu có làm thêm, xác nhận cũ đã được đặt lại.", "success");
      } catch (e) {
        if (!mountedRef.current) return;
        setAssignError(e instanceof ApiError ? e.message : (e as Error).message);
      } finally {
        if (mountedRef.current) setBusy(false);
      }
    },
    [draft, editTarget, busy, optimizing, toast],
  );

  const removeAssignment = useCallback(
    async (a: Assignment) => {
      if (!draft || busy || optimizing) return;
      setBusy(true);
      try {
        const updated = await api.putAssignments(
          draft.id,
          draft.revision,
          draft.assignments.filter((x) => x.id !== a.id),
        );
        if (!mountedRef.current) return;
        setDraft(updated);
        const v = await api.validateDraft(updated.id, updated.revision);
        if (!mountedRef.current) return;
        setValidation(v);
        toast("Đã bỏ phân công.", "info");
      } catch (e) {
        if (!mountedRef.current) return;
        toast(e instanceof ApiError ? e.message : (e as Error).message, "error");
      } finally {
        if (mountedRef.current) setBusy(false);
      }
    },
    [draft, busy, optimizing, toast],
  );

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
    return list.sort((a, b) =>
      (shiftMap.get(a.shift_id)?.starts_at ?? "").localeCompare(shiftMap.get(b.shift_id)?.starts_at ?? ""),
    );
  }, [draft, onlyChangedOrShort, shiftMap]);

  return {
    user,
    draft,
    validation,
    rejectedCandidates,
    view,
    setView,
    algorithm,
    setAlgorithm,
    onlyChangedOrShort,
    setOnlyChangedOrShort,
    loading,
    error,
    optimizing,
    busy,
    publishBlock,
    editTarget,
    closeEditor,
    candidateTab,
    setCandidateTab,
    loadingCandidates,
    assignError,
    empMap,
    posMap,
    teamMap,
    shiftMap,
    weeklyHoursByEmployee,
    sortedCandidates,
    relevantReqs,
    load,
    handleOptimize,
    handleSubmitReview,
    handleValidate,
    handleSendConsents,
    handlePublish,
    handleRecreateFromCurrent,
    openEditor,
    applyCandidate,
    removeAssignment,
  };
}
