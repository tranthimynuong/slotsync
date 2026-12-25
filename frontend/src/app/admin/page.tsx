"use client";

import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Plus } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { hasPermission } from "@/lib/rbac";
import { ErrorPanel, LoadingPanel, Segmented } from "@/components/ui";
import { useAdminUsers } from "./_hooks/useAdminUsers";
import { usePermissionMatrix } from "./_hooks/usePermissionMatrix";
import { AdminKpiGrid } from "./_components/AdminKpiGrid";
import { CreateUserPanel } from "./_components/CreateUserPanel";
import { UsersTablePanel } from "./_components/UsersTablePanel";
import { RoleSummaryCards } from "./_components/RoleSummaryCards";
import { PermissionMatrixPanel } from "./_components/PermissionMatrixPanel";

type AdminTab = "users" | "matrix";

function AdminConsoleContent() {
  const { user: currentUser, toast } = useAuth();
  const router = useRouter();
  const searchParams = useSearchParams();
  const tabParam = searchParams.get("tab") === "matrix" ? "matrix" : "users";

  const canManageUsers = hasPermission(currentUser, "admin.users");
  const canManageRbac = hasPermission(currentUser, "admin.rbac");
  const [tab, setTab] = useState<AdminTab>(
    tabParam === "matrix" && canManageRbac ? "matrix" : canManageUsers ? "users" : "matrix",
  );
  const [showCreate, setShowCreate] = useState(false);

  useEffect(() => {
    if (tabParam === "matrix" && canManageRbac) setTab("matrix");
    else if (tabParam === "users" && canManageUsers) setTab("users");
  }, [tabParam, canManageUsers, canManageRbac]);

  const usersState = useAdminUsers(canManageUsers, toast);
  const matrixState = usePermissionMatrix(canManageRbac);

  const switchTab = (next: AdminTab) => {
    setTab(next);
    router.replace(next === "matrix" ? "/admin?tab=matrix" : "/admin", { scroll: false });
  };

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-eyebrow">Quản trị hệ thống</div>
          <h1 className="page-title">
            {tab === "matrix" ? "Ma trận phân quyền theo vai trò" : "Quản lý người dùng & tài khoản"}
          </h1>
        </div>
        <div className="page-actions">
          <Segmented
            value={tab}
            onChange={switchTab}
            dark
            options={[
              ...(canManageUsers
                ? [{ value: "users" as const, label: "Người dùng", count: usersState.summary?.total_users }]
                : []),
              ...(canManageRbac
                ? [
                    {
                      value: "matrix" as const,
                      label: "Ma trận phân quyền",
                      count: matrixState.matrixData?.permissions.length,
                    },
                  ]
                : []),
            ]}
          />
          {tab === "users" && canManageUsers && (
            <button type="button" className="btn btn--primary" onClick={() => setShowCreate((v) => !v)}>
              <Plus size={15} aria-hidden="true" /> {showCreate ? "Đóng form" : "Tạo tài khoản"}
            </button>
          )}
        </div>
      </div>

      {tab === "users" && canManageUsers && (
        <>
          {usersState.usersError && (
            <ErrorPanel message={usersState.usersError} onRetry={usersState.reloadUsers} />
          )}

          {usersState.summary && <AdminKpiGrid summary={usersState.summary} />}

          {showCreate && (
            <CreateUserPanel
              submitting={usersState.submitting}
              onCreateUser={usersState.createUser}
              onCreated={() => setShowCreate(false)}
            />
          )}

          <UsersTablePanel
            users={usersState.users}
            currentUserId={currentUser?.user_id}
            loading={usersState.usersLoading}
            q={usersState.q}
            roleFilter={usersState.roleFilter}
            userActionBusy={usersState.userActionBusy}
            onSearchChange={usersState.setQ}
            onRoleFilterChange={usersState.setRoleFilter}
            onClearFilters={usersState.clearFilters}
            onRoleChange={usersState.changeUserRole}
            onToggleActive={usersState.toggleUserActive}
            onResetPassword={usersState.resetUserPassword}
          />
        </>
      )}

      {tab === "matrix" && canManageRbac && (
        <>
          {matrixState.matrixError && (
            <ErrorPanel message={matrixState.matrixError} onRetry={() => void matrixState.loadMatrix()} />
          )}

          {matrixState.matrixLoading || !matrixState.matrixData ? (
            <LoadingPanel rows={7} />
          ) : (
            <>
              <RoleSummaryCards
                roles={matrixState.visibleRoles}
                totalPermissions={matrixState.matrixData.permissions.length}
                permissionSetsByRole={matrixState.permissionSetsByRole}
                focusedRole={matrixState.focusedRole}
                onToggleFocusRole={matrixState.toggleFocusRole}
              />

              <PermissionMatrixPanel
                visibleRoles={matrixState.visibleRoles}
                allPermissions={matrixState.matrixData.permissions}
                groupedPermissions={matrixState.groupedPermissions}
                permissionSetsByRole={matrixState.permissionSetsByRole}
                moduleOptions={matrixState.moduleOptions}
                moduleFilter={matrixState.moduleFilter}
                matrixSearch={matrixState.matrixSearch}
                focusedRole={matrixState.focusedRole}
                onModuleFilterChange={matrixState.setModuleFilter}
                onMatrixSearchChange={matrixState.setMatrixSearch}
                onClearFocusedRole={() => matrixState.setFocusedRole(null)}
                onClearMatrixFilters={matrixState.clearMatrixFilters}
              />
            </>
          )}
        </>
      )}
    </>
  );
}

export default function AdminUsersPage() {
  return (
    <Suspense fallback={<LoadingPanel rows={6} />}>
      <AdminConsoleContent />
    </Suspense>
  );
}
