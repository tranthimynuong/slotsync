"use client";

import { useState } from "react";
import AnnualPage from "@/app/manager/annual/page";
import MonthlyPage from "@/app/manager/monthly/page";
import WeeklyPage from "@/app/manager/schedule/page";
import { Segmented } from "@/components/ui";

type View = "year" | "month" | "week";

export default function SchedulingCenterPage() {
  const [view, setView] = useState<View>("year");
  return (
    <>
      <nav aria-label="Chế độ xem lịch" style={{ display: "flex", alignItems: "center" }}>
        <Segmented
          value={view}
          onChange={setView}
          options={[
            { value: "year", label: "Năm" },
            { value: "month", label: "Tháng" },
            { value: "week", label: "Tuần" },
          ]}
        />
      </nav>
      {view === "year" ? <AnnualPage /> : view === "month" ? <MonthlyPage /> : <WeeklyPage />}
    </>
  );
}
