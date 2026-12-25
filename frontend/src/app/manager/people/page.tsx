"use client";

import type React from "react";
import { useMemo, useState } from "react";
import { Plus } from "lucide-react";
import { ErrorPanel, Segmented } from "@/components/ui";
import { api, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { hasPermission } from "@/lib/rbac";
import { addDays } from "@/lib/time";
import { ContractsTab } from "./_components/ContractsTab";
import { CreateEmployeeDrawer } from "./_components/CreateEmployeeDrawer";
import { EmployeeProfileDrawer } from "./_components/EmployeeProfileDrawer";
import { EmployeesDirectoryTab } from "./_components/EmployeesDirectoryTab";
import { PeopleOverviewTab } from "./_components/PeopleOverviewTab";
import { PositionsTab } from "./_components/PositionsTab";
import { TeamsCycleTab } from "./_components/TeamsCycleTab";
import { useContractsTab } from "./_hooks/useContractsTab";
import { useEmployeeDrawer } from "./_hooks/useEmployeeDrawer";
import { usePeopleDirectory } from "./_hooks/usePeopleDirectory";
import type { PeopleTab } from "./_types";

export default function ManagerPeoplePage() {
  const { user, toast } = useAuth();
  const canManageHr = hasPermission(user, "hr.manage");
  const canManagePayroll = hasPermission(user, "payroll.manage");
  const [tab, setTab] = useState<PeopleTab>("overview");

  const directory = usePeopleDirectory(setTab);

  const drawer = useEmployeeDrawer({
    canManageHr,
    positions: directory.positions,
    onSaved: directory.load,
    toast,
  });

  const contracts = useContractsTab({
    tab,
    canManagePayroll,
    employees: directory.employees,
    today: directory.today,
    toast,
  });

  const [showCreateEmp, setShowCreateEmp] = useState(false);
  const [newEmpCode, setNewEmpCode] = useState("");
  const [newEmpName, setNewEmpName] = useState("");
  const [newEmpTeamId, setNewEmpTeamId] = useState("");
  const [createBusy, setCreateBusy] = useState(false);

  const defaultCertDates = useMemo(
    () => ({
      validFrom: directory.today,
      validTo: addDays(directory.today, 730),
    }),
    [directory.today],
  );

  const handleCreateEmployee = async (e: React.FormEvent) => {
    e.preventDefault();
    const teamId = newEmpTeamId || directory.teams[0]?.id;
    if (!teamId || createBusy) return;
    setCreateBusy(true);
    try {
      await api.createEmployee({
        code: newEmpCode.trim().toUpperCase(),
        name: newEmpName.trim(),
        team_id: teamId,
        active: true,
      });
      setNewEmpCode("");
      setNewEmpName("");
      setShowCreateEmp(false);
      toast("Đã tạo hồ sơ nhân viên mới.", "success");
      await directory.load();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : (err as Error).message, "error");
    } finally {
      setCreateBusy(false);
    }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-eyebrow">Danh mục nguồn lực</div>
          <h1 className="page-title">Nhân sự, tổ và vị trí</h1>
        </div>
        <div className="page-actions">
          <Segmented
            value={tab}
            onChange={setTab}
            dark
            options={[
              { value: "overview", label: "Tổng quan" },
              { value: "employees", label: "Nhân viên", count: directory.employees.length },
              { value: "positions", label: "Vị trí", count: directory.positions.length },
              { value: "teams", label: "Tổ & Chu kỳ", count: directory.teams.length },
              ...(canManagePayroll ? [{ value: "contracts" as const, label: "Hợp đồng & lương" }] : []),
            ]}
          />
          {canManageHr && (
            <button
              type="button"
              className="btn btn--primary btn--sm"
              onClick={() => {
                setNewEmpTeamId((prev) => prev || directory.teams[0]?.id || "");
                setShowCreateEmp(true);
              }}
            >
              <Plus size={15} /> Thêm nhân viên
            </button>
          )}
        </div>
      </div>

      {directory.error && <ErrorPanel message={directory.error} onRetry={() => void directory.load()} />}

      {tab === "overview" && (
        <PeopleOverviewTab
          loading={directory.loading}
          employeesCount={directory.employees.length}
          teams={directory.teams}
          positionsCount={directory.positions.length}
          overview={directory.overview}
          teamName={directory.teamName}
          onSelectTab={setTab}
          onDrillTeam={directory.drillToTeam}
          onDrillPosition={directory.drillToPosition}
          onOpenEmployee={drawer.openEmployee}
          onResetToEmployees={() => {
            directory.clearFilters();
            setTab("employees");
          }}
        />
      )}

      {tab === "employees" && (
        <EmployeesDirectoryTab
          loading={directory.loading}
          employees={directory.filteredEmployees}
          teams={directory.teams}
          positions={directory.positions}
          q={directory.q}
          teamFilter={directory.teamFilter}
          posFilter={directory.posFilter}
          activeFilter={directory.activeFilter}
          hasFilters={directory.hasFilters}
          groupByTeam={directory.groupByTeam}
          expandedTeams={directory.expandedTeams}
          groupedEmployees={directory.groupedEmployees}
          teamName={directory.teamName}
          groupQuals={directory.groupQuals}
          onChangeQ={directory.setQ}
          onChangeTeamFilter={directory.setTeamFilter}
          onChangePosFilter={directory.setPosFilter}
          onChangeActiveFilter={directory.setActiveFilter}
          onClearFilters={directory.clearFilters}
          onToggleGroupByTeam={() => directory.setGroupByTeam((v) => !v)}
          onToggleTeamExpand={directory.toggleTeamExpand}
          onOpenEmployee={drawer.openEmployee}
        />
      )}

      {tab === "positions" && <PositionsTab positions={directory.positions} />}

      {tab === "teams" && <TeamsCycleTab teams={directory.teams} onDrillTeam={directory.drillToTeam} />}

      {tab === "contracts" && canManagePayroll && (
        <ContractsTab
          employees={directory.employees}
          contractEmpId={contracts.contractEmpId}
          onSelectEmployee={contracts.setSelectedEmpId}
          contractsLoading={contracts.contractsLoading}
          empTerms={contracts.empTerms}
          compTerms={contracts.compTerms}
          empTermForm={contracts.empTermForm}
          compTermForm={contracts.compTermForm}
          otBalDate={contracts.otBalDate}
          otBalMinutes={contracts.otBalMinutes}
          saving={contracts.saving}
          onChangeEmpTermForm={contracts.setEmpTermForm}
          onChangeCompTermForm={contracts.setCompTermForm}
          onChangeOtBalDate={contracts.setOtBalDate}
          onChangeOtBalMinutes={contracts.setOtBalMinutes}
          onSubmitEmpTerm={contracts.handleCreateEmpTerm}
          onSubmitCompTerm={contracts.handleCreateCompTerm}
          onSubmitOtBalance={contracts.handleRecordOtBalance}
        />
      )}

      <EmployeeProfileDrawer
        employee={drawer.profileDraft}
        canManageHr={canManageHr}
        teams={directory.teams}
        positions={directory.positions}
        empQuals={drawer.empQuals}
        planWeek={drawer.planWeek}
        workPlan={drawer.workPlan}
        workPlanLoading={drawer.workPlanLoading}
        busy={drawer.busy}
        defaultCertDates={defaultCertDates}
        onClose={drawer.closeEmployee}
        onChangeEmployee={drawer.setProfileDraft}
        onChangeEmpQuals={drawer.setEmpQuals}
        onChangePlanWeek={drawer.setPlanWeek}
        onSave={() => void drawer.saveEmployeeProfile()}
      />

      <CreateEmployeeDrawer
        open={showCreateEmp}
        teams={directory.teams}
        code={newEmpCode}
        name={newEmpName}
        teamId={newEmpTeamId}
        busy={createBusy}
        onClose={() => setShowCreateEmp(false)}
        onChangeCode={setNewEmpCode}
        onChangeName={setNewEmpName}
        onChangeTeamId={setNewEmpTeamId}
        onSubmit={handleCreateEmployee}
      />
    </>
  );
}
