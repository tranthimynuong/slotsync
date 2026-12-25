"use client";

import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError, type CompensationTerm, type EmploymentTerm } from "@/lib/api";
import type { Employee } from "@/lib/types";
import {
  createDefaultCompTermForm,
  createDefaultEmpTermForm,
  type CompTermFormState,
  type EmpTermFormState,
  type PeopleTab,
} from "../_types";

interface UseContractsTabOptions {
  tab: PeopleTab;
  canManagePayroll: boolean;
  employees: Employee[];
  today: string;
  toast: (text: string, tone?: "info" | "success" | "warning" | "error") => void;
}

export function useContractsTab({
  tab,
  canManagePayroll,
  employees,
  today,
  toast,
}: UseContractsTabOptions) {
  const [selectedEmpId, setSelectedEmpId] = useState("");
  const [empTerms, setEmpTerms] = useState<EmploymentTerm[]>([]);
  const [compTerms, setCompTerms] = useState<CompensationTerm[]>([]);
  const [contractsLoading, setContractsLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);

  const [empTermForm, setEmpTermForm] = useState<EmpTermFormState>(() =>
    createDefaultEmpTermForm(today),
  );
  const [compTermForm, setCompTermForm] = useState<CompTermFormState>(() =>
    createDefaultCompTermForm(today),
  );
  const [otBalDate, setOtBalDate] = useState(() => today);
  const [otBalMinutes, setOtBalMinutes] = useState(60);

  const toastRef = useRef(toast);
  toastRef.current = toast;

  const contractEmpId = useMemo(
    () =>
      selectedEmpId && employees.some((e) => e.id === selectedEmpId)
        ? selectedEmpId
        : (employees[0]?.id ?? ""),
    [selectedEmpId, employees],
  );

  useEffect(() => {
    if (tab !== "contracts" || !canManagePayroll || !contractEmpId) {
      setEmpTerms([]);
      setCompTerms([]);
      setContractsLoading(false);
      return;
    }

    let alive = true;
    setContractsLoading(true);
    Promise.all([
      api.listEmploymentTerms(contractEmpId),
      api.listCompensationTerms(contractEmpId),
    ])
      .then(([et, ct]) => {
        if (!alive) return;
        setEmpTerms(et);
        setCompTerms(ct);
      })
      .catch((e) => {
        if (!alive) return;
        toastRef.current(e instanceof ApiError ? e.message : (e as Error).message, "error");
      })
      .finally(() => {
        if (alive) setContractsLoading(false);
      });

    return () => {
      alive = false;
    };
  }, [tab, canManagePayroll, contractEmpId, refreshTick]);

  const handleCreateEmpTerm = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      if (!contractEmpId || saving) return;
      setSaving(true);
      try {
        await api.createEmploymentTerm({
          employee_id: contractEmpId,
          ...empTermForm,
          effective_to: empTermForm.effective_to || null,
          note: empTermForm.note?.trim() || null,
        });
        toastRef.current("Đã lưu điều khoản hợp đồng & chế độ ca.", "success");
        setRefreshTick((n) => n + 1);
      } catch (err) {
        toastRef.current(err instanceof ApiError ? err.message : (err as Error).message, "error");
      } finally {
        setSaving(false);
      }
    },
    [contractEmpId, empTermForm, saving],
  );

  const handleCreateCompTerm = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      if (!contractEmpId || saving) return;
      setSaving(true);
      try {
        await api.createCompensationTerm({
          employee_id: contractEmpId,
          ...compTermForm,
          effective_to: compTermForm.effective_to || null,
          note: compTermForm.note?.trim() || null,
        });
        toastRef.current("Đã lưu điều khoản lương & phụ cấp.", "success");
        setRefreshTick((n) => n + 1);
      } catch (err) {
        toastRef.current(err instanceof ApiError ? err.message : (err as Error).message, "error");
      } finally {
        setSaving(false);
      }
    },
    [compTermForm, contractEmpId, saving],
  );

  const handleRecordOtBalance = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      if (!contractEmpId || saving) return;
      if (!Number.isFinite(otBalMinutes) || otBalMinutes < 1 || otBalMinutes > 1440) {
        toastRef.current("Số phút OT đầu kỳ phải trong khoảng 1–1440 phút.", "error");
        return;
      }
      setSaving(true);
      try {
        await api.recordInitialOtBalance({
          employee_id: contractEmpId,
          calendar_date: otBalDate,
          ot_minutes: otBalMinutes,
        });
        toastRef.current("Đã ghi nhận quỹ OT đầu kỳ cho nhân viên.", "success");
      } catch (err) {
        toastRef.current(err instanceof ApiError ? err.message : (err as Error).message, "error");
      } finally {
        setSaving(false);
      }
    },
    [contractEmpId, otBalDate, otBalMinutes, saving],
  );

  return {
    contractEmpId,
    setSelectedEmpId,
    empTerms,
    compTerms,
    contractsLoading,
    saving,
    empTermForm,
    setEmpTermForm,
    compTermForm,
    setCompTermForm,
    otBalDate,
    setOtBalDate,
    otBalMinutes,
    setOtBalMinutes,
    handleCreateEmpTerm,
    handleCreateCompTerm,
    handleRecordOtBalance,
  };
}
