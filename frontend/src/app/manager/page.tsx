"use client";

import { useMemo, useRef, useState } from "react";
import { ErrorPanel, LoadingPanel } from "@/components/ui";
import { useAuth } from "@/lib/auth";
import { hasPermission } from "@/lib/rbac";
import { ActionQueuePanel } from "./_components/ActionQueuePanel";
import { FactoryFloorSection } from "./_components/FactoryFloorSection";
import { OverviewHeader } from "./_components/OverviewHeader";
import { OverviewKpiStrip } from "./_components/OverviewKpiStrip";
import { COMPACT_MATRIX_LIMIT, type OverviewActionItem } from "./_components/overviewUtils";
import { TeamShiftMatrixPanel } from "./_components/TeamShiftMatrixPanel";
import { TeamsPositionTable } from "./_components/TeamsPositionTable";
import { WeeklyCoverageMatrix } from "./_components/WeeklyCoverageMatrix";
import { useManagerOverview } from "./_hooks/useManagerOverview";

export default function ManagerOverviewPage() {
  const { user } = useAuth();
  const canDraft = hasPermission(user, "schedule.draft");

  const {
    weekStart,
    setWeekStart,
    fyYear,
    currentWw,
    wwLabel,
    yearWeeks,
    selectYearWeek,
    counts,
    week,
    employees,
    teams,
    indexedTeams,
    shiftId,
    setShiftId,
    selected,
    setSelected,
    segment,
    setSegment,
    countsLoading,
    scheduleLoading,
    error,
    hasPublishedWeek,
    shift,
    activeShiftLabel,
    weeklyStats,
    zones,
    zone,
    segmentRequired,
    segmentShortage,
    unscheduledZonesInShift,
    heatmapDays,
    heatmapCells,
    activeDayYmd,
    totalQualifiedForSelected,
    refreshAll,
  } = useManagerOverview();

  const [teamFilter, setTeamFilter] = useState("");
  const [teamSearch, setTeamSearch] = useState("");
  const [matrixSearch, setMatrixSearch] = useState("");
  const [matrixExpanded, setMatrixExpanded] = useState(false);
  const [motion, setMotion] = useState(false);
  const [detailOpen, setDetailOpen] = useState(false);
  const mapSectionRef = useRef<HTMLDetailsElement>(null);

  const activeTeamFilter = useMemo(
    () => (teams.some((t) => t.id === teamFilter) ? teamFilter : ""),
    [teams, teamFilter],
  );

  const visiblePeople = useMemo(
    () => zone?.people.filter((e) => !activeTeamFilter || zone.teamByEmployee.get(e.id) === activeTeamFilter) ?? [],
    [activeTeamFilter, zone],
  );

  const teamName = (id: string) => teams.find((t) => t.id === id)?.name ?? "Chưa rõ tổ";

  const filteredTableTeams = useMemo(() => {
    const q = teamSearch.trim().toLowerCase();
    if (!q) return indexedTeams;
    return indexedTeams.filter(
      ({ team }) => team.name.toLowerCase().includes(q) || team.code.toLowerCase().includes(q),
    );
  }, [indexedTeams, teamSearch]);

  const filteredMatrixTeams = useMemo(() => {
    const q = matrixSearch.trim().toLowerCase();
    if (!q) return indexedTeams;
    return indexedTeams.filter(
      ({ team }) => team.name.toLowerCase().includes(q) || team.code.toLowerCase().includes(q),
    );
  }, [indexedTeams, matrixSearch]);

  const visibleMatrixTeams = useMemo(() => {
    if (matrixExpanded || matrixSearch.trim().length > 0) return filteredMatrixTeams;
    return filteredMatrixTeams.slice(0, COMPACT_MATRIX_LIMIT);
  }, [filteredMatrixTeams, matrixExpanded, matrixSearch]);

  const actionItems = useMemo<OverviewActionItem[]>(() => {
    const list: OverviewActionItem[] = [];

    if ((counts?.pending_leaves ?? 0) > 0) {
      list.push({
        id: "leaves",
        tone: "warn",
        title: `${counts!.pending_leaves} đơn nghỉ chờ duyệt`,
        detail: "Cần phê duyệt hoặc từ chối để giữ ổn định định biên.",
        href: "/manager/requests",
        cta: "Xử lý ngay",
      });
    }

    if ((counts?.open_incidents ?? 0) > 0) {
      list.push({
        id: "incidents",
        tone: "danger",
        title: `${counts!.open_incidents} sự cố trong ca đang mở`,
        detail: "Kiểm tra sự cố đột xuất và phương án thay thế nhân sự.",
        href: "/manager/incidents",
        cta: "Xem sự cố",
      });
    }

    if ((counts?.pending_consents ?? 0) > 0) {
      list.push({
        id: "ot",
        tone: "warn",
        title: `${counts!.pending_consents} yêu cầu OT chờ phản hồi`,
        detail: "Theo dõi xác nhận đồng thuận tăng ca từ nhân viên.",
        href: "/manager/requests",
        cta: "Xem OT",
      });
    }

    if (!scheduleLoading && week && !hasPublishedWeek) {
      list.push({
        id: "unpublished",
        tone: "danger",
        title: `Tuần ${wwLabel} chưa công bố lịch`,
        detail: "Chưa có phiên bản lịch chính thức cho tuần đang chọn.",
        href: canDraft ? "/manager/drafts" : `/manager/scheduling?view=week&week=${weekStart}`,
        cta: canDraft ? "Công bố lịch" : "Xem lịch",
      });
    } else if (weeklyStats.shortage > 0) {
      list.push({
        id: "shortage",
        tone: "danger",
        title: `Thiếu ${weeklyStats.shortage} suất định biên trong ${wwLabel}`,
        detail: `Hiện mới phủ ${weeklyStats.covered}/${weeklyStats.required} suất toàn tuần.`,
        href: `/manager/scheduling?view=week&week=${weekStart}`,
        cta: "Bổ sung ca",
      });
    }

    if (hasPublishedWeek && unscheduledZonesInShift.length > 0) {
      const names = unscheduledZonesInShift.map((z) => z.position.name).join(", ");
      list.push({
        id: "unscheduled-zones",
        tone: "neutral",
        title: `${unscheduledZonesInShift.length} khu vực không có định biên ở ca đang chọn`,
        detail: `${names} không yêu cầu nhân sự ở ca này (không ảnh hưởng độ phủ tuần).`,
        onClick: () => {
          setSelected(unscheduledZonesInShift[0].position.id);
          setDetailOpen(true);
          if (mapSectionRef.current) {
            mapSectionRef.current.open = true;
            mapSectionRef.current.scrollIntoView({ block: "start" });
          }
        },
        cta: "Xem sơ đồ",
      });
    }

    return list;
  }, [
    canDraft,
    counts,
    hasPublishedWeek,
    scheduleLoading,
    setSelected,
    unscheduledZonesInShift,
    week,
    weekStart,
    weeklyStats,
    wwLabel,
  ]);

  const handleSelectZoneAndOpenDetail = (id: string) => {
    setSelected(id);
    setDetailOpen(true);
    if (mapSectionRef.current) {
      mapSectionRef.current.open = true;
      mapSectionRef.current.scrollIntoView({ block: "start" });
    }
  };

  return (
    <>
      <OverviewHeader
        wwLabel={wwLabel}
        weekStart={weekStart}
        fyYear={fyYear}
        currentWw={currentWw}
        yearWeeks={yearWeeks}
        publishedVersionNumber={week?.current_version?.number ?? null}
        onSelectYearWeek={selectYearWeek}
        onWeekChange={setWeekStart}
        onRefresh={refreshAll}
      />

      {error && <ErrorPanel message={error} onRetry={refreshAll} />}

      {countsLoading && !counts ? (
        <LoadingPanel rows={2} />
      ) : (
        !error && (
          <>
            <OverviewKpiStrip
              wwLabel={wwLabel}
              weekStart={weekStart}
              scheduleLoading={scheduleLoading}
              hasWeek={Boolean(week)}
              hasPublishedWeek={hasPublishedWeek}
              weeklyStats={weeklyStats}
              counts={counts}
            />

            <div className="ov-top-grid">
              <ActionQueuePanel wwLabel={wwLabel} items={actionItems} />
              <WeeklyCoverageMatrix
                weekStart={weekStart}
                heatmapDays={heatmapDays}
                heatmapCells={heatmapCells}
                selectedShiftId={shiftId}
                onSelectShift={setShiftId}
              />
            </div>

            <details className="disclosure-section" ref={mapSectionRef}>
              <summary><span><strong>Khu vực sản xuất</strong><small>Xem sơ đồ và nhân sự trong ca đang chọn</small></span></summary>
            <FactoryFloorSection
              activeShiftLabel={activeShiftLabel}
              hasPublishedWeek={hasPublishedWeek}
              motion={motion}
              onToggleMotion={() => setMotion((v) => !v)}
              detailOpen={detailOpen}
              onToggleDetail={() => setDetailOpen((v) => !v)}
              onCloseDetail={() => setDetailOpen(false)}
              scheduleLoading={scheduleLoading}
              hasWeek={Boolean(week)}
              zones={zones}
              zone={zone}
              teams={teams}
              selectedZoneId={selected}
              onSelectZone={setSelected}
              onSelectZoneAndOpenDetail={handleSelectZoneAndOpenDetail}
              shift={shift}
              segment={segment}
              onChangeSegment={setSegment}
              teamFilter={activeTeamFilter}
              teamName={teamName}
              visiblePeople={visiblePeople}
              weekStart={weekStart}
              canDraft={canDraft}
            />

            </details>

            <details className="disclosure-section">
              <summary><span><strong>Nhân sự theo tổ</strong><small>Tra cứu vị trí và người có thể bố trí trong ca</small></span></summary>
            <TeamsPositionTable
              teams={filteredTableTeams}
              totalTeamsCount={teams.length}
              zones={zones}
              selectedZone={zone}
              selectedZoneId={selected}
              onSelectZoneAndOpenDetail={handleSelectZoneAndOpenDetail}
              employees={employees}
              teamSearch={teamSearch}
              onTeamSearchChange={setTeamSearch}
              teamFilter={activeTeamFilter}
              onToggleTeamFilter={(teamId) => {
                setTeamFilter((old) => (old === teamId ? "" : teamId));
                setDetailOpen(true);
                if (mapSectionRef.current) {
                  mapSectionRef.current.open = true;
                  mapSectionRef.current.scrollIntoView({ block: "start" });
                }
              }}
              onClearTeamFilter={() => setTeamFilter("")}
              activeDayYmd={activeDayYmd}
              wwLabel={wwLabel}
              hasPublishedWeek={hasPublishedWeek}
              totalQualifiedForSelected={totalQualifiedForSelected}
            />

            </details>

            <details className="disclosure-section">
              <summary><span><strong>Lịch các tổ trong tuần</strong><small>Đối chiếu phân công giữa các tổ</small></span></summary>
            <TeamShiftMatrixPanel
              wwLabel={wwLabel}
              totalTeamsCount={teams.length}
              filteredTeams={filteredMatrixTeams}
              visibleTeams={visibleMatrixTeams}
              heatmapDays={heatmapDays}
              matrixSearch={matrixSearch}
              onMatrixSearchChange={setMatrixSearch}
              matrixExpanded={matrixExpanded}
              onToggleMatrixExpanded={() => setMatrixExpanded((v) => !v)}
            />
            </details>
          </>
        )
      )}

      <style jsx>{`
        .ov-top-grid {
          display: grid;
          grid-template-columns: minmax(280px, 0.85fr) minmax(0, 1.65fr);
          gap: 16px;
          align-items: stretch;
        }
        @media (max-width: 1120px) {
          .ov-top-grid {
            grid-template-columns: minmax(0, 1fr);
          }
        }
      `}</style>
    </>
  );
}
