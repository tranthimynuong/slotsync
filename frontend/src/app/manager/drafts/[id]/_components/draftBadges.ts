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
  OPTIMAL: { label: "Đã có phương án xếp lịch", tone: "ok" },
  FEASIBLE: { label: "Đã có phương án xếp lịch", tone: "accent" },
  INFEASIBLE: { label: "Chưa tìm được phương án", tone: "danger" },
  UNKNOWN: { label: "Cần thử xếp lịch lại", tone: "warn" },
};

export const DRAFT_STATUS_BADGE: Record<NonNullable<Draft["status"]>, { label: string; tone: BadgeTone }> = {
  DRAFT: { label: "Bản nháp", tone: "neutral" },
  OPTIMIZING: { label: "Đang xếp lịch", tone: "accent" },
  REVIEW: { label: "Cần Quản lý quyết định", tone: "accent" },
  PUBLISHED: { label: "Đã công bố", tone: "ok" },
  SUPERSEDED: { label: "Đã thay thế", tone: "warn" },
  ARCHIVED: { label: "Đã lưu trữ", tone: "neutral" },
};
