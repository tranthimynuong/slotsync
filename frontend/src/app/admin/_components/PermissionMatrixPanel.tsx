"use client";

import React from "react";
import { Check, Lock, Minus, Search, ShieldCheck } from "lucide-react";
import { ROLE_LABELS } from "@/lib/rbac";
import type { CoreRole, PermissionDefinition } from "@/lib/types";
import { Badge } from "@/components/ui";
import {
  type CoreRoleDefinition,
  getScopeLabel,
  type GroupedPermissionModule,
} from "../_hooks/usePermissionMatrix";

interface PermissionMatrixPanelProps {
  visibleRoles: CoreRoleDefinition[];
  allPermissions: PermissionDefinition[];
  groupedPermissions: GroupedPermissionModule[];
  permissionSetsByRole: Record<CoreRole, Set<string>>;
  moduleOptions: [string, string][];
  moduleFilter: string;
  matrixSearch: string;
  focusedRole: CoreRole | null;
  onModuleFilterChange: (mod: string) => void;
  onMatrixSearchChange: (q: string) => void;
  onClearFocusedRole: () => void;
  onClearMatrixFilters: () => void;
}

export function PermissionMatrixPanel({
  visibleRoles,
  allPermissions,
  groupedPermissions,
  permissionSetsByRole,
  moduleOptions,
  moduleFilter,
  matrixSearch,
  focusedRole,
  onModuleFilterChange,
  onMatrixSearchChange,
  onClearFocusedRole,
  onClearMatrixFilters,
}: PermissionMatrixPanelProps) {
  return (
    <section className="panel">
      <div className="panel-head" style={{ flexWrap: "wrap", gap: 12 }}>
        <div>
          <h2 className="panel-title" style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <ShieldCheck size={17} aria-hidden="true" /> Ma trận phân quyền chi tiết ({allPermissions.length} quyền)
          </h2>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <div style={{ position: "relative" }}>
            <Search
              size={14}
              aria-hidden="true"
              style={{
                position: "absolute",
                left: 10,
                top: "50%",
                transform: "translateY(-50%)",
                color: "var(--text-3)",
              }}
            />
            <input
              type="search"
              className="input"
              aria-label="Tìm quyền hoặc endpoint API"
              style={{ paddingLeft: 32, minWidth: 220, minHeight: 34, fontSize: 12.5 }}
              placeholder="Tìm tên quyền, endpoint API..."
              value={matrixSearch}
              onChange={(e) => onMatrixSearchChange(e.target.value)}
            />
          </div>
          {focusedRole && (
            <button type="button" className="btn btn--secondary btn--sm" onClick={onClearFocusedRole}>
              Bỏ lọc cột ({ROLE_LABELS[focusedRole]})
            </button>
          )}
          <Badge tone="neutral">
            <Lock size={12} aria-hidden="true" /> Chính sách cố định
          </Badge>
        </div>
      </div>

      <div
        style={{
          display: "flex",
          gap: 6,
          flexWrap: "wrap",
          padding: "10px 18px",
          borderBottom: "1px solid var(--hairline)",
          background: "var(--surface-muted)",
        }}
      >
        <button
          type="button"
          className={`btn btn--sm ${moduleFilter === "" ? "btn--dark" : "btn--secondary"}`}
          onClick={() => onModuleFilterChange("")}
        >
          Tất cả ({allPermissions.length})
        </button>
        {moduleOptions.map(([mod, label]) => {
          const cnt = allPermissions.filter((p) => p.module === mod).length;
          return (
            <button
              key={mod}
              type="button"
              className={`btn btn--sm ${moduleFilter === mod ? "btn--dark" : "btn--secondary"}`}
              onClick={() => onModuleFilterChange(mod)}
            >
              {label} ({cnt})
            </button>
          );
        })}
      </div>

      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th style={{ minWidth: 300 }}>Chức năng & Quyền hạn</th>
              {visibleRoles.map((r) => (
                <th key={r.key} style={{ textAlign: "center", minWidth: 112 }}>
                  <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 4 }}>
                    <span>{r.label}</span>
                    <span className="mono" style={{ fontSize: 10.5, fontWeight: 500, color: "var(--text-3)" }}>
                      {r.key}
                    </span>
                  </div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {groupedPermissions.length === 0 ? (
              <tr>
                <td
                  colSpan={visibleRoles.length + 1}
                  style={{ textAlign: "center", padding: "28px 16px", color: "var(--text-2)" }}
                >
                  <div style={{ display: "grid", gap: 10, justifyItems: "center" }}>
                    <span>Không có quyền nào khớp với bộ lọc hiện tại.</span>
                    <button type="button" className="btn btn--secondary btn--sm" onClick={onClearMatrixFilters}>
                      Xóa bộ lọc
                    </button>
                  </div>
                </td>
              </tr>
            ) : (
              groupedPermissions.map((grp) => (
                <React.Fragment key={grp.module}>
                  <tr style={{ background: "var(--surface-muted)" }}>
                    <td
                      colSpan={visibleRoles.length + 1}
                      style={{
                        fontSize: 11.5,
                        fontWeight: 700,
                        textTransform: "uppercase",
                        letterSpacing: "0.04em",
                        color: "var(--text-2)",
                        padding: "8px 16px",
                      }}
                    >
                      {grp.module_label}
                    </td>
                  </tr>
                  {grp.items.map((perm) => (
                    <tr key={perm.key}>
                      <td>
                        <div style={{ fontWeight: 600, fontSize: 13.5, color: "var(--text)" }}>
                          {perm.label}
                        </div>
                        <div style={{ fontSize: 12, color: "var(--text-2)", marginTop: 2, lineHeight: 1.45 }}>
                          {perm.description}
                        </div>
                        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 5 }}>
                          <span
                            className="mono"
                            style={{
                              fontSize: 11,
                              padding: "1px 6px",
                              borderRadius: 6,
                              background: "var(--surface-muted)",
                              border: "1px solid var(--hairline)",
                              color: "var(--text-2)",
                            }}
                          >
                            {perm.key}
                          </span>
                          {perm.endpoints.slice(0, 2).map((ep) => (
                            <span key={ep} className="mono" style={{ fontSize: 10.5, color: "var(--text-3)" }}>
                              {ep}
                            </span>
                          ))}
                        </div>
                      </td>
                      {visibleRoles.map((r) => {
                        const granted = permissionSetsByRole[r.key]?.has(perm.key) ?? false;
                        const isColFocused = focusedRole === r.key;
                        const dimmed = focusedRole !== null && !isColFocused;
                        const scopeLabel = getScopeLabel(r.key, perm.key);
                        return (
                          <td
                            key={r.key}
                            style={{
                              textAlign: "center",
                              verticalAlign: "middle",
                              background: isColFocused ? "var(--surface-muted)" : undefined,
                              opacity: dimmed ? 0.35 : 1,
                              transition: "opacity 140ms ease, background 140ms ease",
                            }}
                          >
                            <span
                              aria-label={
                                granted
                                  ? `${r.label}: có quyền ${perm.label} (${scopeLabel})`
                                  : `${r.label}: không có quyền ${perm.label}`
                              }
                              title={
                                granted
                                  ? `Đã cấp (${scopeLabel}) cho ${r.label}`
                                  : `Không cấp quyền cho ${r.label}`
                              }
                              style={{
                                minWidth: 96,
                                height: 30,
                                padding: "0 10px",
                                borderRadius: 999,
                                display: "inline-flex",
                                alignItems: "center",
                                justifyContent: "center",
                                gap: 5,
                                fontSize: 11.5,
                                fontWeight: 600,
                                border: granted ? "1px solid var(--ok)" : "1px solid var(--hairline)",
                                background: granted ? "var(--ok-bg)" : "transparent",
                                color: granted ? "var(--ok)" : "var(--text-3)",
                              }}
                            >
                              {granted ? (
                                <>
                                  <Check size={12} strokeWidth={2.6} aria-hidden="true" />
                                  <span>{scopeLabel}</span>
                                </>
                              ) : (
                                <Minus size={13} strokeWidth={2} aria-hidden="true" />
                              )}
                            </span>
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </React.Fragment>
              ))
            )}
          </tbody>
        </table>
      </div>

      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: 12,
          padding: "12px 18px",
          borderTop: "1px solid var(--hairline)",
          background: "var(--surface-muted)",
          fontSize: 12,
          color: "var(--text-2)",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <span
              style={{
                width: 18,
                height: 18,
                borderRadius: 5,
                background: "var(--ok-bright)",
                color: "#fff",
                display: "inline-grid",
                placeItems: "center",
              }}
            >
              <Check size={11} strokeWidth={2.5} aria-hidden="true" />
            </span>
            Được cấp quyền
          </span>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <span
              style={{
                width: 18,
                height: 18,
                borderRadius: 5,
                background: "var(--surface)",
                border: "1px solid var(--hairline-strong)",
                color: "var(--text-3)",
                display: "inline-grid",
                placeItems: "center",
              }}
            >
              <Minus size={11} aria-hidden="true" />
            </span>
            Không có quyền
          </span>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <Lock size={12} aria-hidden="true" /> Chỉ xem — chính sách từ Backend
          </span>
        </div>
      </div>
    </section>
  );
}
