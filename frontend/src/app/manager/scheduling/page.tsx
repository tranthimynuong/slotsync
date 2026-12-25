"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { AnnualTeamShiftMatrix } from "@/components/AnnualTeamShiftMatrix";
import WeeklyPage from "@/app/manager/schedule/page";
import { Segmented } from "@/components/ui";
import { useAuth } from "@/lib/auth";
import { hasPermission } from "@/lib/rbac";

type View = "year" | "week";

export default function SchedulingCenterPage() {
  const router = useRouter();
  const { user } = useAuth();
  const isManager = user?.role === "manager";

  const options = useMemo(() => {
    const items: Array<{ value: View; label: string }> = [];
    if (isManager) {
      if (hasPermission(user, "planning.annual.read")) items.push({ value: "year", label: "Lịch năm" });
      if (hasPermission(user, "schedule.read")) items.push({ value: "week", label: "Lịch tuần" });
    } else {
      if (hasPermission(user, "schedule.read")) items.push({ value: "week", label: "Lịch tuần" });
      if (hasPermission(user, "planning.annual.read")) items.push({ value: "year", label: "Lịch năm" });
    }
    return items;
  }, [user, isManager]);

  const [view, setView] = useState<View>(() => (isManager ? "year" : "week"));

  useEffect(() => {
    if (options.length > 0 && !options.some((opt) => opt.value === view)) {
      setView(options[0].value);
    }
  }, [options, view]);

  return (
    <>
      {options.length > 1 && (
        <nav aria-label="Chế độ xem lịch" className="no-print" style={{ display: "flex", alignItems: "center" }}>
          <Segmented value={view} onChange={setView} options={options} />
        </nav>
      )}
      {view === "year" ? (
        <AnnualTeamShiftMatrix onSelectWeek={(weekStart) => router.push(`/manager/schedule?week=${weekStart}`)} />
      ) : (
        <WeeklyPage />
      )}
    </>
  );
}
