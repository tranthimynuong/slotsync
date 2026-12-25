import type { Draft } from "@/lib/types";

export type BadgeTone = "neutral" | "accent" | "ok" | "warn" | "danger";

export const CONSENT_BADGE: Record<string, { label: string; tone: BadgeTone }> = {
  not_required: { label: "Không làm thêm", tone: "neutral" },
  not_requested: { label: "Chưa gửi yêu cầu", tone: "warn" },
  pending: { label: "Đang chờ đồng ý", tone: "warn" },
  approved: { label: "Đã đồng ý", tone: "ok" },
  rejected: { label: "Đã từ chối", tone: "danger" },
};

export const SOLVER_BADGE: Record<string, { label: string; tone: BadgeTone }> = {
  OPTIMAL: { label: "Đã chứng minh tối ưu (OPTIMAL)", tone: "ok" },
  FEASIBLE: { label: "Đã có phương án khả thi (FEASIBLE)", tone: "accent" },
  INFEASIBLE: { label: "Chưa tìm được phương án", tone: "danger" },
  UNKNOWN: { label: "Hết thời gian tìm nghiệm", tone: "warn" },
};

export const DRAFT_STATUS_BADGE: Record<NonNullable<Draft["status"]>, { label: string; tone: BadgeTone }> = {
  DRAFT: { label: "Bản nháp (DRAFT)", tone: "neutral" },
  OPTIMIZING: { label: "Đang tối ưu (OPTIMIZING)", tone: "accent" },
  REVIEW: { label: "Chờ duyệt (REVIEW)", tone: "accent" },
  PUBLISHED: { label: "Đã công bố (PUBLISHED)", tone: "ok" },
  SUPERSEDED: { label: "Đã thay thế (SUPERSEDED)", tone: "warn" },
  ARCHIVED: { label: "Đã lưu trữ (ARCHIVED)", tone: "neutral" },
};
