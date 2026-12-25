"use client";

import Link from "next/link";
import { ArrowRight, Layers, Plus } from "lucide-react";
import { hasPermission } from "@/lib/rbac";
import { ErrorPanel, LoadingPanel, WeekNavigator } from "@/components/ui";
import { useWeeklySchedule } from "../_hooks/useWeeklySchedule";
import { ScheduleControlsBar } from "./ScheduleControlsBar";
import { ScheduleGridView } from "./ScheduleGridView";
import { ScheduleTimelineView } from "./ScheduleTimelineView";
import { ShiftDetailDrawer } from "./ShiftDetailDrawer";

export interface WeeklyScheduleViewProps {
  weekFromUrl?: string | null;
  shiftFromUrl?: string | null;
  draftFromUrl?: string | null;
  onWeekUrlChange?: (weekStart: string) => void;
}

export function WeeklyScheduleView({
  weekFromUrl,
  shiftFromUrl,
  draftFromUrl,
  onWeekUrlChange,
}: WeeklyScheduleViewProps) {
  const vm = useWeeklySchedule({ weekFromUrl, shiftFromUrl, draftFromUrl, onWeekUrlChange });
  const canGenerateWeek = hasPermission(vm.user, "planning.monthly");
  const canDraft = hasPermission(vm.user, "schedule.draft");

  return (
    <>
      <div className="page-head">
        <div>
          <h1 className="page-title">Lịch tuần</h1>
          <p className="page-sub">Theo dõi phân công, xử lý thiếu người và chuẩn bị công bố</p>
        </div>
        <div className="page-actions">
          <WeekNavigator weekStart={vm.weekStart} onChange={vm.setWeekStart} />
          {canGenerateWeek && (
            <details className="schedule-generation no-print">
              <summary className="btn btn--secondary btn--sm">Sinh ca từ kế hoạch</summary>
              <div className="schedule-generation__body">
              <label className="field-label" htmlFor="schedule-module">Module kế hoạch</label>
              <select
                id="schedule-module"
                className="select"
                style={{ width: "auto", minWidth: 164, minHeight: 32, padding: "4px 32px 4px 12px", fontSize: 12.5 }}
                aria-label="Module lập lịch"
                value={vm.annualId}
                onChange={(e) => vm.setAnnualId(e.target.value)}
              >
                <option value="">Chọn module</option>
                {vm.yearAnnualPlans.map((plan) => (
                  <option key={plan.id} value={plan.id}>
                    {vm.moduleNames.get(plan.module_id ?? "") ?? "Module"}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="btn btn--secondary btn--sm"
                disabled={vm.busy || !vm.annualId}
                onClick={vm.handleGenerateDefault}
              >
                Sinh lịch từ tháng
              </button>
              </div>
            </details>
          )}
          {canDraft &&
            (vm.activeDraft ? (
              <Link href={`/manager/drafts/${vm.activeDraft.id}`} className="btn btn--primary btn--sm">
                Mở bản nháp <ArrowRight size={14} />
              </Link>
            ) : (
              <button
                type="button"
                className="btn btn--primary btn--sm"
                disabled={vm.busy || !vm.weekData?.shifts.length}
                onClick={vm.handleCreateDraft}
              >
                <Layers size={14} /> Tạo bản nháp
              </button>
            ))}
        </div>
      </div>

      <section className="panel">
        <ScheduleControlsBar
          mode={vm.mode}
          onModeChange={vm.setMode}
          weekData={vm.weekData}
          selectedDraftId={vm.selectedDraftId}
          onSelectDraft={vm.selectDraft}
          viewMode={vm.viewMode}
          onViewModeChange={vm.setViewMode}
          searchQuery={vm.searchQuery}
          onSearchChange={vm.setSearchQuery}
          teamFilter={vm.teamFilter}
          onTeamFilterChange={vm.setTeamFilter}
          posFilter={vm.posFilter}
          onPosFilterChange={vm.setPosFilter}
          typeFilter={vm.typeFilter}
          onTypeFilterChange={vm.setTypeFilter}
          teams={vm.teams}
          positions={vm.positions}
        />

        {vm.error ? (
          <div className="panel-body">
            <ErrorPanel message={vm.error} onRetry={vm.reload} />
          </div>
        ) : vm.loading ? (
          <div className="panel-body">
            <LoadingPanel rows={4} />
          </div>
        ) : !vm.weekData?.shifts.length ? (
          <div className="panel-body" style={{ padding: "36px 22px", textAlign: "center" }}>
            <div style={{ fontWeight: 650, fontSize: 15.5 }}>Tuần này chưa có ca làm việc</div>
            <p style={{ color: "var(--text-2)", fontSize: 13.5, marginTop: 4 }}>
              {canGenerateWeek
                ? "Chọn module và sinh ca từ kế hoạch tháng để bắt đầu lập lịch tuần."
                : "Quản lý bộ phận chưa sinh ca cho tuần này."}
            </p>
            {canGenerateWeek && (
              <div style={{ marginTop: 14, display: "inline-flex", gap: 8 }}>
                <button
                  type="button"
                  className="btn btn--primary btn--sm"
                  disabled={vm.busy || !vm.annualId}
                  onClick={vm.handleGenerateDefault}
                >
                  <Plus size={14} /> Sinh lịch tuần
                </button>
              </div>
            )}
          </div>
        ) : vm.mode === "published" && !vm.weekData.current_version ? (
          <div className="panel-body" style={{ padding: "36px 22px", textAlign: "center" }}>
            <div style={{ fontWeight: 650, fontSize: 15.5 }}>Tuần này chưa có lịch công bố</div>
            <p style={{ color: "var(--text-2)", fontSize: 13.5, marginTop: 4 }}>
              {canDraft
                ? `Tuần đã có ${vm.weekData.shifts.length} ca. Chuyển sang Bản nháp hoặc tạo bản nháp mới để chạy tối ưu và công bố.`
                : `Tuần đã có ${vm.weekData.shifts.length} ca nhưng chưa có phiên bản công bố chính thức.`}
            </p>
            {canDraft && (
              <div style={{ marginTop: 14 }}>
                <button
                  type="button"
                  className="btn btn--primary btn--sm"
                  disabled={vm.busy}
                  onClick={vm.handleCreateDraft}
                >
                  <Layers size={14} /> Tạo bản nháp mới
                </button>
              </div>
            )}
          </div>
        ) : vm.mode === "draft" && !vm.activeDraft ? (
          <div className="panel-body" style={{ padding: "36px 22px", textAlign: "center" }}>
            <div style={{ fontWeight: 650, fontSize: 15.5 }}>Tuần này chưa có bản nháp nào đang mở</div>
            <p style={{ color: "var(--text-2)", fontSize: 13.5, marginTop: 4 }}>
              {canDraft
                ? "Tạo bản nháp từ lịch hiện hành để chỉnh định biên, tái lập lịch hoặc chạy tối ưu."
                : "Hiện chưa có bản nháp mở cho tuần này."}
            </p>
            {canDraft && (
              <div style={{ marginTop: 14 }}>
                <button
                  type="button"
                  className="btn btn--primary btn--sm"
                  disabled={vm.busy}
                  onClick={vm.handleCreateDraft}
                >
                  <Layers size={14} /> Tạo bản nháp
                </button>
              </div>
            )}
          </div>
        ) : vm.viewMode === "grid" ? (
          <ScheduleGridView
            days={vm.days}
            shiftsByDay={vm.shiftsByDay}
            source={vm.source}
            teamFilter={vm.teamFilter}
            posFilter={vm.posFilter}
            teamMap={vm.teamMap}
            empMap={vm.empMap}
            moduleNames={vm.moduleNames}
            shiftLeaves={vm.shiftLeaves}
            onOpenShift={vm.setOpenShiftId}
          />
        ) : (
          <ScheduleTimelineView
            viewMode={vm.viewMode}
            days={vm.days}
            peopleRows={vm.peopleRows}
            positionRows={vm.positionRows}
            dailyCoverage={vm.dailyCoverage}
            totalWeekRequired={vm.totalWeekRequired}
            totalWeekMissing={vm.totalWeekMissing}
            weekCoveragePct={vm.weekCoveragePct}
            onOpenShift={vm.setOpenShiftId}
          />
        )}
      </section>

      <ShiftDetailDrawer
        openShift={vm.openShift}
        source={vm.source}
        activeDraft={vm.activeDraft}
        canDraft={canDraft}
        busy={vm.busy}
        posMap={vm.posMap}
        teamMap={vm.teamMap}
        empMap={vm.empMap}
        leaves={vm.openShift ? vm.shiftLeaves(vm.openShift) : []}
        onClose={() => vm.setOpenShiftId(null)}
        onCreateDraft={vm.handleCreateDraft}
      />
    </>
  );
}
