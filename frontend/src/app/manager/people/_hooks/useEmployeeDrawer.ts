"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "@/lib/api";
import { addDays, weekStartOf } from "@/lib/time";
import type { Employee, Position, Qualification, WorkPlanInterval } from "@/lib/types";
import { resolveQualPositionId } from "../_types";

interface UseEmployeeDrawerOptions {
  canManageHr: boolean;
  positions: Position[];
  onSaved: () => Promise<void>;
  toast: (text: string, tone?: "info" | "success" | "warning" | "error") => void;
}

export function useEmployeeDrawer({
  canManageHr,
  positions,
  onSaved,
  toast,
}: UseEmployeeDrawerOptions) {
  const [selectedEmpId, setSelectedEmpId] = useState<string | null>(null);
  const [profileDraft, setProfileDraft] = useState<Employee | null>(null);
  const [empQuals, setEmpQuals] = useState<Qualification[]>([]);
  const [planWeek, setPlanWeek] = useState(() => addDays(weekStartOf(new Date()), 7));
  const [workPlan, setWorkPlan] = useState<WorkPlanInterval[]>([]);
  const [workPlanLoading, setWorkPlanLoading] = useState(false);
  const [busy, setBusy] = useState(false);

  const toastRef = useRef(toast);
  toastRef.current = toast;

  const openEmployee = useCallback(
    (emp: Employee) => {
      setSelectedEmpId(emp.id);
      setProfileDraft({ ...emp });
      setEmpQuals(
        emp.qualifications.map((q) => ({
          ...q,
          position_id: resolveQualPositionId(q, positions),
        })),
      );
      setWorkPlan([]);
    },
    [positions],
  );

  const closeEmployee = useCallback(() => {
    setSelectedEmpId(null);
    setProfileDraft(null);
    setWorkPlan([]);
    setWorkPlanLoading(false);
  }, []);

  useEffect(() => {
    if (!selectedEmpId) return;
    let alive = true;
    setWorkPlanLoading(true);
    api
      .workPlan(selectedEmpId, planWeek)
      .then((wp) => {
        if (alive) setWorkPlan(wp.items);
      })
      .catch(() => {
        if (alive) setWorkPlan([]);
      })
      .finally(() => {
        if (alive) setWorkPlanLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [selectedEmpId, planWeek]);

  const saveEmployeeProfile = useCallback(async () => {
    if (!profileDraft || !canManageHr || busy) return;
    setBusy(true);
    try {
      await api.updateEmployee(profileDraft.id, {
        name: profileDraft.name,
        team_id: profileDraft.team_id,
        active: profileDraft.active,
      });
      await api.putQualifications(profileDraft.id, empQuals);
      toastRef.current("Đã cập nhật hồ sơ nhân viên", "success");
      closeEmployee();
      await onSaved();
    } catch (e) {
      toastRef.current(e instanceof ApiError ? e.message : (e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  }, [busy, canManageHr, closeEmployee, empQuals, onSaved, profileDraft]);

  return {
    selectedEmpId,
    profileDraft,
    setProfileDraft,
    empQuals,
    setEmpQuals,
    planWeek,
    setPlanWeek,
    workPlan,
    workPlanLoading,
    busy,
    openEmployee,
    closeEmployee,
    saveEmployeeProfile,
  };
}
