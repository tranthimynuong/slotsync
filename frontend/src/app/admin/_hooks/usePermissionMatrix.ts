"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "@/lib/api";
import {
  CORE_ROLES,
  type CoreRole,
  type PermissionDefinition,
  type PermissionMatrix,
  type RoleDefinition,
} from "@/lib/types";

export type CoreRoleDefinition = RoleDefinition & { key: CoreRole };

export interface GroupedPermissionModule {
  module: string;
  module_label: string;
  items: PermissionDefinition[];
}

export const isCoreRole = (role: string): role is CoreRole =>
  (CORE_ROLES as readonly string[]).includes(role);

export const ROLE_SCOPE_TAG: Record<CoreRole, string> = {
  admin: "Toàn hệ thống",
  manager: "Toàn bộ phận",
  team_lead: "Tổ được giao",
  hr: "Nhân sự / Công / Lương",
  employee: "Cá nhân",
};

export function getScopeLabel(role: CoreRole, permKey: string): string {
  if (permKey === "audit.read") {
    if (role === "admin") return "Nhật ký kỹ thuật";
    if (role === "manager") return "Nhật ký lịch";
    if (role === "hr") return "Nhật ký nhân sự";
  }
  if (role === "team_lead") return "Theo tổ";
  if (role === "employee") return "Cá nhân";
  if (permKey.endsWith(".read")) return "Chỉ xem";
  return "Toàn quyền";
}

export function usePermissionMatrix(canManageRbac: boolean) {
  const [matrixData, setMatrixData] = useState<PermissionMatrix | null>(null);
  const [matrixLoading, setMatrixLoading] = useState(canManageRbac);
  const [matrixError, setMatrixError] = useState<string | null>(null);
  const [moduleFilter, setModuleFilter] = useState("");
  const [matrixSearch, setMatrixSearch] = useState("");
  const [focusedRole, setFocusedRole] = useState<CoreRole | null>(null);

  const mountedRef = useRef(true);
  const requestSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadMatrix = useCallback(async () => {
    if (!canManageRbac) {
      if (mountedRef.current) setMatrixLoading(false);
      return;
    }
    const seq = ++requestSeqRef.current;
    setMatrixLoading(true);
    setMatrixError(null);
    try {
      const data = await api.adminPermissions();
      if (!mountedRef.current || seq !== requestSeqRef.current) return;
      setMatrixData(data);
    } catch (e) {
      if (!mountedRef.current || seq !== requestSeqRef.current) return;
      setMatrixError((e as Error).message);
    } finally {
      if (mountedRef.current && seq === requestSeqRef.current) {
        setMatrixLoading(false);
      }
    }
  }, [canManageRbac]);

  useEffect(() => {
    void loadMatrix();
  }, [loadMatrix]);

  const visibleRoles = useMemo<CoreRoleDefinition[]>(
    () => (matrixData?.roles ?? []).filter((role): role is CoreRoleDefinition => isCoreRole(role.key)),
    [matrixData],
  );

  const permissionSetsByRole = useMemo<Record<CoreRole, Set<string>>>(() => {
    const sets: Record<CoreRole, Set<string>> = {
      admin: new Set(),
      manager: new Set(),
      team_lead: new Set(),
      hr: new Set(),
      employee: new Set(),
    };
    if (!matrixData) return sets;
    for (const role of CORE_ROLES) {
      sets[role] = new Set(matrixData.matrix[role] ?? []);
    }
    return sets;
  }, [matrixData]);

  const moduleOptions = useMemo<[string, string][]>(() => {
    if (!matrixData) return [];
    const seen = new Map<string, string>();
    for (const p of matrixData.permissions) {
      if (!seen.has(p.module)) seen.set(p.module, p.module_label);
    }
    return Array.from(seen.entries());
  }, [matrixData]);

  const groupedPermissions = useMemo<GroupedPermissionModule[]>(() => {
    if (!matrixData) return [];
    const term = matrixSearch.trim().toLowerCase();
    const groups: GroupedPermissionModule[] = [];
    const byMod = new Map<string, GroupedPermissionModule>();
    for (const p of matrixData.permissions) {
      if (moduleFilter && p.module !== moduleFilter) continue;
      if (
        term &&
        !p.label.toLowerCase().includes(term) &&
        !p.description.toLowerCase().includes(term) &&
        !p.key.toLowerCase().includes(term) &&
        !p.endpoints.some((ep) => ep.toLowerCase().includes(term))
      ) {
        continue;
      }
      let g = byMod.get(p.module);
      if (!g) {
        g = { module: p.module, module_label: p.module_label, items: [] };
        byMod.set(p.module, g);
        groups.push(g);
      }
      g.items.push(p);
    }
    return groups;
  }, [matrixData, moduleFilter, matrixSearch]);

  const toggleFocusRole = useCallback((role: CoreRole) => {
    setFocusedRole((prev) => (prev === role ? null : role));
  }, []);

  const clearMatrixFilters = useCallback(() => {
    setModuleFilter("");
    setMatrixSearch("");
    setFocusedRole(null);
  }, []);

  return {
    matrixData,
    matrixLoading,
    matrixError,
    visibleRoles,
    permissionSetsByRole,
    moduleOptions,
    groupedPermissions,
    moduleFilter,
    setModuleFilter,
    matrixSearch,
    setMatrixSearch,
    focusedRole,
    setFocusedRole,
    toggleFocusRole,
    clearMatrixFilters,
    loadMatrix,
  };
}
