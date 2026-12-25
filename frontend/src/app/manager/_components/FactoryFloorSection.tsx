"use client";

import { PanelRightOpen, Pause, Play } from "lucide-react";
import { LoadingPanel } from "@/components/ui";
import type { Employee, Shift, Team } from "@/lib/types";
import { FactoryMap, type Zone } from "../FactoryMap";
import styles from "../overview.module.css";
import { ZoneDetailPanel } from "./ZoneDetailPanel";

interface FactoryFloorSectionProps {
  activeShiftLabel: string;
  hasPublishedWeek: boolean;
  motion: boolean;
  onToggleMotion: () => void;
  detailOpen: boolean;
  onToggleDetail: () => void;
  onCloseDetail: () => void;
  scheduleLoading: boolean;
  hasWeek: boolean;
  zones: Zone[];
  zone: Zone | undefined;
  teams: Team[];
  selectedZoneId: string;
  onSelectZone: (id: string) => void;
  onSelectZoneAndOpenDetail: (id: string) => void;
  shift: Shift | undefined;
  segment: number;
  onChangeSegment: (seg: number) => void;
  teamFilter: string;
  teamName: (id: string) => string;
  visiblePeople: Employee[];
  weekStart: string;
  canDraft: boolean;
}

export function FactoryFloorSection({
  activeShiftLabel,
  hasPublishedWeek,
  motion,
  onToggleMotion,
  detailOpen,
  onToggleDetail,
  onCloseDetail,
  scheduleLoading,
  hasWeek,
  zones,
  zone,
  teams,
  selectedZoneId,
  onSelectZone,
  onSelectZoneAndOpenDetail,
  shift,
  segment,
  onChangeSegment,
  teamFilter,
  teamName,
  visiblePeople,
  weekStart,
  canDraft,
}: FactoryFloorSectionProps) {
  return (
    <section className="panel" aria-label="Sơ đồ khu vực sản xuất">
      <div className="panel-head">
        <div>
          <h2 className="panel-title">Sơ đồ khu vực sản xuất</h2>
          <p className="panel-sub">
            Đang xem: <strong>{activeShiftLabel}</strong> · Chọn khu vực trên sơ đồ để mở bảng chi tiết.
          </p>
        </div>
        <div className={styles.mapControls}>
          <div className={styles.legendInline}>
            <span>
              <i className={styles.green} />
              Đủ định biên
            </span>
            <span>
              <i className={styles.red} />
              Thiếu nhân sự
            </span>
            <span>
              <i className={styles.grey} />
              {hasPublishedWeek ? "Không định biên ca này" : "Chưa công bố"}
            </span>
          </div>
          <button
            type="button"
            className="btn btn--secondary btn--sm"
            aria-pressed={motion}
            onClick={onToggleMotion}
            aria-label={motion ? "Tạm dừng chuyển động" : "Bật chuyển động"}
          >
            {motion ? <Pause size={13} /> : <Play size={13} />}
            <span>{motion ? "Tạm dừng" : "Chuyển động"}</span>
          </button>
          <button
            type="button"
            className="btn btn--secondary btn--sm"
            aria-expanded={detailOpen}
            onClick={onToggleDetail}
          >
            <PanelRightOpen size={14} />
            <span>{detailOpen ? "Ẩn chi tiết" : "Xem chi tiết"}</span>
          </button>
        </div>
      </div>

      <div className={`${styles.boardLayout} ${detailOpen ? styles.boardLayoutWithDetail : ""}`}>
        <div className={styles.scene}>
          {scheduleLoading && !hasWeek ? (
            <div style={{ padding: 24 }}>
              <LoadingPanel rows={4} />
            </div>
          ) : (
            <FactoryMap
              zones={zones}
              teams={teams}
              selected={detailOpen ? selectedZoneId : ""}
              onSelect={onSelectZoneAndOpenDetail}
              motion={motion}
            />
          )}
        </div>

        {detailOpen && (
          <ZoneDetailPanel
            zones={zones}
            zone={zone}
            selectedZoneId={selectedZoneId}
            onSelectZone={onSelectZone}
            shift={shift}
            scheduleLoading={scheduleLoading}
            hasPublishedWeek={hasPublishedWeek}
            segment={segment}
            onChangeSegment={onChangeSegment}
            teamFilter={teamFilter}
            teamName={teamName}
            visiblePeople={visiblePeople}
            weekStart={weekStart}
            canDraft={canDraft}
            onClose={onCloseDetail}
          />
        )}
      </div>
    </section>
  );
}
