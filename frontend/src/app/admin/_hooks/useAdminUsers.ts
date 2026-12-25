"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "@/lib/api";
import { ROLE_LABELS } from "@/lib/rbac";
import type { AdminSummary, AdminUser, CoreRole } from "@/lib/types";

export const DEFAULT_TEMP_PASSWORD = "SlotSync@2027";

type ToastFn = (text: string, tone?: "info" | "success" | "warning" | "error") => void;

export function useAdminUsers(canManageUsers: boolean, toast: ToastFn) {
  const [summary, setSummary] = useState<AdminSummary | null>(null);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [usersLoading, setUsersLoading] = useState(canManageUsers);
  const [usersError, setUsersError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const [roleFilter, setRoleFilter] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [userActionBusy, setUserActionBusy] = useState(false);

  const mountedRef = useRef(true);
  const requestSeqRef = useRef(0);
  const summaryLoadedRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQ(q.trim());
    }, 280);
    return () => window.clearTimeout(timer);
  }, [q]);

  const fetchUsers = useCallback(
    async (query: string, role: string, includeSummary: boolean) => {
      if (!canManageUsers) {
        if (mountedRef.current) setUsersLoading(false);
        return;
      }
      const seq = ++requestSeqRef.current;
      setUsersLoading(true);
      setUsersError(null);
      try {
        const [sum, list] = await Promise.all([
          includeSummary ? api.adminSummary() : Promise.resolve(null),
          api.adminUsers({ q: query || undefined, role: role || undefined }),
        ]);
        if (!mountedRef.current || seq !== requestSeqRef.current) return;
        if (sum) {
          setSummary(sum);
          summaryLoadedRef.current = true;
        }
        setUsers(list.items);
      } catch (e) {
        if (!mountedRef.current || seq !== requestSeqRef.current) return;
        setUsersError((e as Error).message);
      } finally {
        if (mountedRef.current && seq === requestSeqRef.current) {
          setUsersLoading(false);
        }
      }
    },
    [canManageUsers],
  );

  useEffect(() => {
    void fetchUsers(debouncedQ, roleFilter, !summaryLoadedRef.current);
  }, [debouncedQ, roleFilter, fetchUsers]);

  const reloadUsers = useCallback(() => {
    void fetchUsers(debouncedQ, roleFilter, true);
  }, [debouncedQ, roleFilter, fetchUsers]);

  const clearFilters = useCallback(() => {
    setQ("");
    setDebouncedQ("");
    setRoleFilter("");
  }, []);

  const createUser = useCallback(
    async ({ email, password, role }: { email: string; password: string; role: CoreRole }): Promise<boolean> => {
      if (submitting) return false;
      setSubmitting(true);
      try {
        const trimmedEmail = email.trim();
        await api.createAdminUser({ email: trimmedEmail, password, role });
        toast(`Đã tạo tài khoản ${trimmedEmail}`, "success");
        await fetchUsers(debouncedQ, roleFilter, true);
        return true;
      } catch (err) {
        toast(err instanceof ApiError ? err.message : "Không thể tạo người dùng.", "error");
        return false;
      } finally {
        if (mountedRef.current) setSubmitting(false);
      }
    },
    [submitting, toast, fetchUsers, debouncedQ, roleFilter],
  );

  const changeUserRole = useCallback(
    async (u: AdminUser, role: CoreRole) => {
      if (userActionBusy) return;
      setUserActionBusy(true);
      try {
        await api.updateAdminUser(u.id, { role });
        toast(`Đã đổi vai trò ${u.email} sang ${ROLE_LABELS[role]}`, "success");
        await fetchUsers(debouncedQ, roleFilter, true);
      } catch (err) {
        toast(err instanceof ApiError ? err.message : "Không thể đổi vai trò.", "error");
      } finally {
        if (mountedRef.current) setUserActionBusy(false);
      }
    },
    [userActionBusy, toast, fetchUsers, debouncedQ, roleFilter],
  );

  const toggleUserActive = useCallback(
    async (u: AdminUser) => {
      if (userActionBusy) return;
      setUserActionBusy(true);
      try {
        await api.updateAdminUser(u.id, { is_active: !u.is_active });
        toast(u.is_active ? `Đã khóa tài khoản ${u.email}` : `Đã mở khóa ${u.email}`, "info");
        await fetchUsers(debouncedQ, roleFilter, true);
      } catch (err) {
        toast(err instanceof ApiError ? err.message : "Không thể cập nhật trạng thái.", "error");
      } finally {
        if (mountedRef.current) setUserActionBusy(false);
      }
    },
    [userActionBusy, toast, fetchUsers, debouncedQ, roleFilter],
  );

  const resetUserPassword = useCallback(
    async (u: AdminUser) => {
      if (userActionBusy) return;
      setUserActionBusy(true);
      try {
        await api.updateAdminUser(u.id, { password: DEFAULT_TEMP_PASSWORD });
        toast(`Đã đặt lại mật khẩu ${u.email} về "${DEFAULT_TEMP_PASSWORD}"`, "success");
      } catch (err) {
        toast(err instanceof ApiError ? err.message : "Không thể đặt lại mật khẩu.", "error");
      } finally {
        if (mountedRef.current) setUserActionBusy(false);
      }
    },
    [userActionBusy, toast],
  );

  return {
    summary,
    users,
    usersLoading,
    usersError,
    q,
    setQ,
    roleFilter,
    setRoleFilter,
    submitting,
    userActionBusy,
    reloadUsers,
    clearFilters,
    createUser,
    changeUserRole,
    toggleUserActive,
    resetUserPassword,
  };
}
