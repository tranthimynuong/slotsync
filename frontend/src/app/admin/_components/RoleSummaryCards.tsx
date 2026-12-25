"use client";

import { ROLE_BADGE_TONE } from "@/lib/rbac";
import type { CoreRole } from "@/lib/types";
import { Badge } from "@/components/ui";
import { type CoreRoleDefinition, ROLE_SCOPE_TAG } from "../_hooks/usePermissionMatrix";

interface RoleSummaryCardsProps {
  roles: CoreRoleDefinition[];
  totalPermissions: number;
  permissionSetsByRole: Record<CoreRole, Set<string>>;
  focusedRole: CoreRole | null;
  onToggleFocusRole: (role: CoreRole) => void;
}

export function RoleSummaryCards({
  roles,
  totalPermissions,
  permissionSetsByRole,
  focusedRole,
  onToggleFocusRole,
}: RoleSummaryCardsProps) {
  const safeTotal = Math.max(1, totalPermissions);

  return (
    <section
      style={{
        display: "grid",
        gridTemplateColumns: "repeat(auto-fit, minmax(195px, 1fr))",
        gap: 12,
      }}
      aria-label="Tổng quan quyền theo vai trò"
    >
      {roles.map((r) => {
        const grantedCount = permissionSetsByRole[r.key]?.size ?? 0;
        const pct = Math.round((grantedCount / safeTotal) * 100);
        const isFocused = focusedRole === r.key;
        return (
          <button
            key={r.key}
            type="button"
            aria-pressed={isFocused}
            onClick={() => onToggleFocusRole(r.key)}
            className="kpi-card"
            style={{
              gap: 10,
              textAlign: "left",
              cursor: "pointer",
              border: isFocused ? "2px solid var(--primary)" : undefined,
              background: isFocused ? "var(--surface-muted)" : undefined,
              transition: "border-color 140ms ease, background 140ms ease",
            }}
          >
            <div className="kpi-label" style={{ width: "100%" }}>
              <Badge tone={ROLE_BADGE_TONE[r.key]}>{r.label}</Badge>
              <span className="mono" style={{ fontSize: 12, fontWeight: 700, color: "var(--text)" }}>
                {grantedCount}/{totalPermissions}
              </span>
            </div>

            <div style={{ width: "100%" }}>
              <div
                style={{
                  height: 6,
                  width: "100%",
                  borderRadius: 999,
                  background: "var(--hairline)",
                  overflow: "hidden",
                }}
              >
                <div
                  style={{
                    height: "100%",
                    width: `${pct}%`,
                    borderRadius: 999,
                    background: r.key === "manager" ? "var(--primary)" : "var(--ok-bright)",
                    transition: "width 200ms ease",
                  }}
                />
              </div>
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  marginTop: 4,
                  fontSize: 11,
                  color: "var(--text-3)",
                }}
              >
                <span>Phạm vi: {ROLE_SCOPE_TAG[r.key]}</span>
                <span className="mono">{pct}%</span>
              </div>
            </div>

            <p style={{ fontSize: 12, color: "var(--text-2)", lineHeight: 1.45, margin: 0 }}>
              {r.description}
            </p>
            <div style={{ fontSize: 11, color: "var(--text-3)", marginTop: "auto" }}>
              Trang mặc định: <span className="mono">{r.default_route}</span>
            </div>
          </button>
        );
      })}
    </section>
  );
}
