"use client";

import { useEffect, useMemo, useState } from "react";
import { AnnualWorkspace } from "@/components/AnnualWorkspace";
import { MonthlyWorkspace } from "@/components/MonthlyWorkspace";
import WeeklyPage from "@/app/manager/schedule/page";
import { Segmented } from "@/components/ui";
import { useAuth } from "@/lib/auth";
import { hasPermission } from "@/lib/rbac";

type View = "year" | "month" | "week";

export default function SchedulingCenterPage() {
  const { user } = useAuth();
  const options = useMemo(() => {
    const items: Array<{ value: View; label: string }> = [];
    if (hasPermission(user, "planning.annual.read")) items.push({ value: "year", label: "Năm" });
    if (hasPermission(user, "planning.monthly.read")) items.push({ value: "month", label: "Tháng" });
    if (hasPermission(user, "schedule.read")) items.push({ value: "week", label: "Tuần" });
    return items;
  }, [user]);

  const [view, setView] = useState<View>(() => options[0]?.value ?? "week");
  const [monthlyTarget, setMonthlyTarget] = useState<{ month: string; moduleId?: string } | null>(null);

  useEffect(() => {
    if (options.length > 0 && !options.some((opt) => opt.value === view)) {
      setView(options[0].value);
    }
  }, [options, view]);

  const handleOpenMonth = (month: string, moduleId?: string) => {
    setMonthlyTarget({ month, moduleId });
    if (options.some((opt) => opt.value === "month")) {
      setView("month");
    }
  };

  return (
    <>
      {options.length > 1 && (
        <nav aria-label="Chế độ xem lịch" style={{ display: "flex", alignItems: "center" }}>
          <Segmented value={view} onChange={setView} options={options} />
        </nav>
      )}
      {view === "year" ? (
        <AnnualWorkspace onOpenMonth={options.some((opt) => opt.value === "month") ? handleOpenMonth : undefined} />
      ) : view === "month" ? (
        <MonthlyWorkspace initialMonth={monthlyTarget?.month} initialModuleId={monthlyTarget?.moduleId} />
      ) : (
        <WeeklyPage />
      )}
    </>
  );
}
