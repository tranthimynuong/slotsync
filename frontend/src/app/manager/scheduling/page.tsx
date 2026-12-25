"use client";

import { Suspense, useCallback, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { AnnualTeamShiftMatrix } from "@/components/AnnualTeamShiftMatrix";
import { LoadingPanel, Segmented } from "@/components/ui";
import { useAuth } from "@/lib/auth";
import { hasPermission } from "@/lib/rbac";
import { WeeklyScheduleView } from "./_components/WeeklyScheduleView";

type View = "year" | "week";

function SchedulingCenterContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { user, loading: authLoading } = useAuth();
  const isManager = user?.role === "manager";

  const paramView = searchParams.get("view");
  const paramWeek = searchParams.get("week");
  const paramShift = searchParams.get("shift");
  const paramDraft = searchParams.get("draft");
  const hasWeekContext = Boolean(paramWeek || paramShift || paramDraft);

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

  const [userPickedView, setUserPickedView] = useState<View | null>(null);

  const preferredView: View = useMemo(() => {
    if (paramView === "week" || (hasWeekContext && paramView !== "year")) return "week";
    if (paramView === "year") return "year";
    if (userPickedView) return userPickedView;
    return isManager ? "year" : "week";
  }, [paramView, hasWeekContext, userPickedView, isManager]);

  const view: View = useMemo(() => {
    if (options.length === 0) return preferredView;
    return options.some((opt) => opt.value === preferredView) ? preferredView : options[0].value;
  }, [options, preferredView]);

  const handleViewChange = useCallback(
    (nextView: View) => {
      setUserPickedView(nextView);
      const next = new URLSearchParams(searchParams.toString());
      next.set("view", nextView);
      if (nextView === "year") {
        next.delete("week");
        next.delete("shift");
        next.delete("draft");
      }
      router.replace(`/manager/scheduling?${next.toString()}`, { scroll: false });
    },
    [router, searchParams],
  );

  const handleSelectWeek = useCallback(
    (weekStart: string) => {
      setUserPickedView("week");
      router.replace(`/manager/scheduling?view=week&week=${encodeURIComponent(weekStart)}`, {
        scroll: false,
      });
    },
    [router],
  );

  const handleWeekUrlChange = useCallback(
    (weekStart: string) => {
      const next = new URLSearchParams(searchParams.toString());
      next.set("view", "week");
      next.set("week", weekStart);
      router.replace(`/manager/scheduling?${next.toString()}`, { scroll: false });
    },
    [router, searchParams],
  );

  if (authLoading && !user) {
    return <LoadingPanel rows={4} />;
  }

  return (
    <>
      {options.length > 1 && (
        <nav aria-label="Chế độ xem lịch" className="no-print" style={{ display: "flex", alignItems: "center" }}>
          <Segmented value={view} onChange={handleViewChange} options={options} />
        </nav>
      )}
      {view === "year" ? (
        <AnnualTeamShiftMatrix onSelectWeek={handleSelectWeek} />
      ) : (
        <WeeklyScheduleView
          weekFromUrl={paramWeek}
          shiftFromUrl={paramShift}
          draftFromUrl={paramDraft}
          onWeekUrlChange={handleWeekUrlChange}
        />
      )}
    </>
  );
}

export default function SchedulingCenterPage() {
  return (
    <Suspense fallback={<LoadingPanel rows={4} />}>
      <SchedulingCenterContent />
    </Suspense>
  );
}
