"use client";

import { useState } from "react";
import { api, type AttendanceEntry, type TimesheetPeriod } from "@/lib/api";

type ToastFn = (text: string, tone?: "info" | "success" | "warning" | "error") => void;

interface UseAttendanceActionsParams {
  selectedId: string;
  selectedPeriod: TimesheetPeriod | null;
  toast: ToastFn;
  loadPeriodDetail: (pid: string) => Promise<void>;
  prependPeriod: (created: TimesheetPeriod) => void;
  updatePeriodInState: (updated: TimesheetPeriod) => void;
  setPeriods: (periods: TimesheetPeriod[]) => void;
}

export function useAttendanceActions({
  selectedId,
  selectedPeriod,
  toast,
  loadPeriodDetail,
  prependPeriod,
  updatePeriodInState,
  setPeriods,
}: UseAttendanceActionsParams) {
  const [busy, setBusy] = useState(false);
  const [returnReasonInput, setReturnReasonInput] = useState("");
  const [adjNotes, setAdjNotes] = useState<Record<string, string>>({});
  const [entryNotes, setEntryNotes] = useState<Record<string, string>>({});
  const [newMonth, setNewMonth] = useState(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  });

  const clearEntryNotes = (ids: string[]) => {
    if (ids.length === 0) return;
    setEntryNotes((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const id of ids) {
        if (id in next) {
          delete next[id];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  };

  const clearAdjNote = (adjId: string) => {
    setAdjNotes((prev) => {
      if (!(adjId in prev)) return prev;
      const next = { ...prev };
      delete next[adjId];
      return next;
    });
  };

  const createPeriod = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const p = await api.createTimesheetPeriod(`${newMonth}-01`);
      prependPeriod(p);
      toast(`Đã mở kỳ bảng công tháng ${newMonth}.`, "success");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const bulkConfirmFiltered = async (filteredEntries: AttendanceEntry[], approveOt: boolean) => {
    const targets = filteredEntries.filter(
      (e) => !e.anomaly_resolved || (approveOt && e.pending_ot_minutes > 0 && !e.ot_approved),
    );
    if (targets.length === 0 || busy) return;
    setBusy(true);
    const confirmedIds: string[] = [];
    try {
      for (const e of targets) {
        await api.confirmAttendanceEntry(e.id, {
          note: entryNotes[e.id]?.trim() || "Xác nhận hàng loạt theo bộ lọc",
          approve_ot: approveOt && e.pending_ot_minutes > 0 && !e.ot_approved,
        });
        confirmedIds.push(e.id);
      }
      toast(`Đã xác nhận ${targets.length} dòng chấm công.`, "success");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      clearEntryNotes(confirmedIds);
      if (confirmedIds.length > 0 && selectedId) {
        await loadPeriodDetail(selectedId);
      }
      setBusy(false);
    }
  };

  const reconcile = async () => {
    if (!selectedPeriod || busy) return;
    setBusy(true);
    try {
      await api.reconcileTimesheetPeriod(selectedPeriod.id);
      const updatedPeriods = await api.listTimesheetPeriods();
      setPeriods(updatedPeriods);
      toast("Đã chạy đối soát bảng công từ lịch công bố & sự kiện chấm công.", "success");
      await loadPeriodDetail(selectedPeriod.id);
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const submitReview = async () => {
    if (!selectedPeriod || busy) return;
    setBusy(true);
    try {
      const updated = await api.submitTimesheetReview(selectedPeriod.id, selectedPeriod.revision);
      updatePeriodInState(updated);
      toast("Đã gửi bảng công lên Chờ HR duyệt (REVIEW).", "success");
      await loadPeriodDetail(selectedPeriod.id);
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const returnPeriod = async () => {
    if (!selectedPeriod) return;
    if (!returnReasonInput.trim()) {
      toast("Vui lòng nhập lý do trả lại kỳ bảng công.", "error");
      return;
    }
    if (busy) return;
    setBusy(true);
    try {
      const updated = await api.returnTimesheetPeriod(
        selectedPeriod.id,
        selectedPeriod.revision,
        returnReasonInput.trim(),
      );
      updatePeriodInState(updated);
      setReturnReasonInput("");
      toast("Đã trả lại bảng công về trạng thái Nháp (OPEN).", "info");
      await loadPeriodDetail(selectedPeriod.id);
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const approvePeriod = async () => {
    if (!selectedPeriod || busy) return;
    setBusy(true);
    try {
      const updated = await api.approveTimesheetPeriod(selectedPeriod.id, selectedPeriod.revision);
      updatePeriodInState(updated);
      toast("Đã duyệt bảng công (APPROVED).", "success");
      await loadPeriodDetail(selectedPeriod.id);
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const lockPeriod = async () => {
    if (!selectedPeriod || busy) return;
    setBusy(true);
    try {
      const updated = await api.lockTimesheetPeriod(selectedPeriod.id, selectedPeriod.revision);
      updatePeriodInState(updated);
      toast("Đã khóa bảng công (LOCKED). Có thể chuyển sang tính lương tháng.", "success");
      await loadPeriodDetail(selectedPeriod.id);
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const confirmEntry = async (entryId: string, approveOt = false) => {
    if (busy) return;
    setBusy(true);
    try {
      const note = entryNotes[entryId]?.trim();
      await api.confirmAttendanceEntry(entryId, { note: note || undefined, approve_ot: approveOt });
      clearEntryNotes([entryId]);
      toast(approveOt ? "Đã xác nhận OT thực tế." : "Đã xác nhận dòng chấm công.", "success");
      if (selectedId) await loadPeriodDetail(selectedId);
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const decideAdj = async (adjId: string, approved: boolean) => {
    const note = adjNotes[adjId]?.trim();
    if (!approved && !note) {
      toast("Vui lòng nhập lý do khi từ chối giải trình.", "error");
      return;
    }
    if (busy) return;
    setBusy(true);
    try {
      await api.decideAttendanceAdjustment(adjId, approved, note || undefined);
      clearAdjNote(adjId);
      toast(approved ? "Đã duyệt giải trình & cập nhật công." : "Đã từ chối giải trình.", "info");
      if (selectedId) await loadPeriodDetail(selectedId);
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  return {
    busy,
    newMonth,
    setNewMonth,
    returnReasonInput,
    setReturnReasonInput,
    entryNotes,
    setEntryNotes,
    adjNotes,
    setAdjNotes,
    createPeriod,
    bulkConfirmFiltered,
    reconcile,
    submitReview,
    returnPeriod,
    approvePeriod,
    lockPeriod,
    confirmEntry,
    decideAdj,
  };
}
