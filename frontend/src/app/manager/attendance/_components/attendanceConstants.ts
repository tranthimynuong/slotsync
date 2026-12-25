import type { TimesheetPeriod } from "@/lib/api";

export const PERIOD_STATUS_LABEL: Record<TimesheetPeriod["status"], string> = {
  OPEN: "Nháp (OPEN)",
  REVIEW: "Chờ HR duyệt (REVIEW)",
  APPROVED: "Đã duyệt (APPROVED)",
  LOCKED: "Đã khóa (LOCKED)",
};

export type AnomalyFilter = "ALL" | "ANOMALY" | "PENDING_OT" | "UNRESOLVED";
