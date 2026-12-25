"use client";

import Link from "next/link";
import { ArrowRight, X } from "lucide-react";
import { Badge } from "@/components/ui";
import { fmtDateTime } from "@/lib/time";
import type { Employee, Shift } from "@/lib/types";
import type { Zone } from "../FactoryMap";
import styles from "../overview.module.css";

interface ZoneDetailPanelProps {
  zones: Zone[];
  zone: Zone | undefined;
  selectedZoneId: string;
  onSelectZone: (id: string) => void;
  shift: Shift | undefined;
  scheduleLoading: boolean;
  hasPublishedWeek: boolean;
  segment: number;
  onChangeSegment: (seg: number) => void;
  teamFilter: string;
  teamName: (id: string) => string;
  visiblePeople: Employee[];
  weekStart: string;
  canDraft: boolean;
  onClose: () => void;
}

export function ZoneDetailPanel({
  zones,
  zone,
  selectedZoneId,
  onSelectZone,
  shift,
  scheduleLoading,
  hasPublishedWeek,
  segment,
  onChangeSegment,
  teamFilter,
  teamName,
  visiblePeople,
  weekStart,
  canDraft,
  onClose,
}: ZoneDetailPanelProps) {
  return (
    <aside className={styles.detail} aria-label="Chi tiết khu vực">
      <div className={styles.detailHead}>
        <div className={styles.sceneTag}>CHI TIẾT KHU VỰC</div>
        <button
          type="button"
          className={styles.closeDetail}
          aria-label="Đóng chi tiết khu vực"
          title="Đóng bảng chi tiết"
          onClick={onClose}
        >
          <X size={16} />
        </button>
      </div>
      {zones.length > 1 && (
        <div className={styles.zoneTabs} role="tablist" aria-label="Chọn khu vực">
          {zones.map((z) => (
            <button
              key={z.position.id}
              type="button"
              role="tab"
              aria-selected={z.position.id === selectedZoneId}
              className={z.position.id === selectedZoneId ? styles.zoneTabActive : styles.zoneTab}
              onClick={() => onSelectZone(z.position.id)}
            >
              {z.position.name}
            </button>
          ))}
        </div>
      )}
      <h2>{zone?.position.name ?? "Chọn vị trí"}</h2>
      <p className={styles.subtitle}>
        {shift ? fmtDateTime(shift.starts_at) : scheduleLoading ? "Đang tải chi tiết lịch…" : "Chưa sinh ca"}
      </p>
      <div className={styles.segment} role="tablist" aria-label="Chọn đoạn ca">
        {[0, 1].map((i) => (
          <button
            key={i}
            type="button"
            role="tab"
            aria-selected={segment === i}
            className={segment === i ? styles.active : ""}
            onClick={() => onChangeSegment(i)}
          >
            Đoạn {i + 1}
          </button>
        ))}
      </div>
      <div className={styles.coverage}>
        <span>Định biên</span>
        <strong>{zone?.required ? `${zone.assigned} / ${zone.required}` : "—"}</strong>
        <div>
          <i
            style={{
              width: zone?.required ? `${Math.min(100, (zone.assigned / zone.required) * 100)}%` : "0%",
              background:
                zone?.status === "danger"
                  ? "var(--danger)"
                  : zone?.status === "ok"
                    ? "var(--ok)"
                    : "var(--text-4)",
            }}
          />
        </div>
      </div>
      {zone && (
        <Badge tone={zone.status === "ok" ? "ok" : zone.status === "danger" ? "danger" : "neutral"}>
          {zone.statusLabel}
        </Badge>
      )}
      <h3>Nhân viên được phân công{teamFilter ? ` · ${teamName(teamFilter)}` : ""}</h3>
      <div className={styles.people}>
        {visiblePeople.length ? (
          visiblePeople.map((e) => (
            <div key={e.id} className={styles.person}>
              <span>{e.name.slice(0, 1)}</span>
              <div>
                <b>{e.name}</b>
                <small>
                  {e.code} · {teamName(zone?.teamByEmployee.get(e.id) ?? e.team_id)}
                </small>
              </div>
            </div>
          ))
        ) : (
          <p className={styles.subtitle}>
            {!hasPublishedWeek
              ? "Tuần này chưa công bố lịch phân công."
              : zone?.required === 0
                ? "Vị trí này không có định biên ở ca đang chọn."
                : `Chưa có phân công ${teamFilter ? `của ${teamName(teamFilter)} ` : ""}trong đoạn ca này.`}
          </p>
        )}
      </div>
      <Link className="btn btn--primary" href={`/manager/scheduling?view=week&week=${weekStart}`}>
        Mở lịch phân công <ArrowRight size={16} />
      </Link>
      {canDraft && (
        <Link className="btn btn--secondary" href="/manager/drafts">
          Công bố lịch
        </Link>
      )}
    </aside>
  );
}
