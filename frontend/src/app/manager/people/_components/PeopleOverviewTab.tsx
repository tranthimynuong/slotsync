"use client";

import { AlertTriangle, ArrowRight, CheckCircle2, ChevronRight, Layers, ShieldCheck, Users } from "lucide-react";
import { Badge, LoadingPanel } from "@/components/ui";
import { dowShort } from "@/lib/time";
import type { Employee, Team } from "@/lib/types";
import type { OverviewSummary, PeopleTab } from "../_types";
import styles from "../people.module.css";

interface PeopleOverviewTabProps {
  loading: boolean;
  employeesCount: number;
  teams: Team[];
  positionsCount: number;
  overview: OverviewSummary;
  teamName: (id: string) => string;
  onSelectTab: (tab: PeopleTab) => void;
  onDrillTeam: (teamId: string) => void;
  onDrillPosition: (positionId: string) => void;
  onOpenEmployee: (emp: Employee) => void;
  onResetToEmployees: () => void;
}

export function PeopleOverviewTab({
  loading,
  employeesCount,
  teams,
  positionsCount,
  overview,
  teamName,
  onSelectTab,
  onDrillTeam,
  onDrillPosition,
  onOpenEmployee,
  onResetToEmployees,
}: PeopleOverviewTabProps) {
  return (
    <div className={styles.stack}>
      {loading ? (
        <section className="panel">
          <div className="panel-body">
            <LoadingPanel rows={5} />
          </div>
        </section>
      ) : (
        <>
          <div className="kpi-grid">
            <div className="kpi-card">
              <div className="kpi-label">
                <span>Nhân sự hoạt động</span>
                <Users size={15} />
              </div>
              <div className="kpi-bottom">
                <span className="kpi-value">
                  {overview.activeCount}
                  <span style={{ fontSize: 15, fontWeight: 500, color: "var(--text-3)" }}>
                    /{employeesCount}
                  </span>
                </span>
                <span className="kpi-meta">
                  {overview.inactiveCount === 0
                    ? "100% sẵn sàng"
                    : `${overview.inactiveCount} tạm ngừng`}
                </span>
              </div>
            </div>

            <div className="kpi-card">
              <div className="kpi-label">
                <span>Tổ sản xuất</span>
                <Layers size={15} />
              </div>
              <div className="kpi-bottom">
                <span className="kpi-value">{teams.length}</span>
                <span className="kpi-meta">Chu kỳ 8 ngày (2M–2A–2N–2O)</span>
              </div>
            </div>

            <div className="kpi-card">
              <div className="kpi-label">
                <span>Vị trí chuyên môn</span>
                <ShieldCheck size={15} />
              </div>
              <div className="kpi-bottom">
                <span className="kpi-value">{positionsCount}</span>
                <span className="kpi-meta">{overview.validCerts} chứng nhận hiệu lực</span>
              </div>
            </div>

            <div className="kpi-card">
              <div className="kpi-label">
                <span>Cảnh báo nguồn lực</span>
                {overview.alertCount > 0 ? (
                  <AlertTriangle size={15} style={{ color: "var(--heat)" }} />
                ) : (
                  <CheckCircle2 size={15} style={{ color: "var(--ok)" }} />
                )}
              </div>
              <div className="kpi-bottom">
                <span className="kpi-value">{overview.alertCount}</span>
                <span className="kpi-meta">
                  {overview.alertCount === 0
                    ? "Chứng nhận & OT ổn định"
                    : `${overview.expiredCerts} hết hạn · ${overview.highOtCount} OT cao`}
                </span>
              </div>
            </div>
          </div>

          <div className="grid-split">
            <section className="panel">
              <div className="panel-head">
                <div>
                  <h2 className="panel-title">Phân bổ theo tổ sản xuất</h2>
                  <p className="field__hint" style={{ marginTop: 2 }}>
                    Chọn một tổ để xem danh sách nhân sự thuộc tổ đó
                  </p>
                </div>
                <button
                  type="button"
                  className="btn btn--ghost btn--sm"
                  onClick={() => onSelectTab("teams")}
                >
                  Chu kỳ xoay ca
                </button>
              </div>
              <div>
                {overview.teamSummaries.map(({ team, total, active, posBreakdown }) => {
                  const pct = total ? Math.round((active / total) * 100) : 0;
                  return (
                    <div
                      key={team.id}
                      className={styles.orgRow}
                      onClick={() => onDrillTeam(team.id)}
                    >
                      <div className={styles.orgMain}>
                        <div className={styles.orgTitleRow}>
                          <span className={styles.orgTitle}>{team.name}</span>
                          <Badge tone={team.first_phase === "day" ? "ok" : "accent"}>
                            Chu kỳ 3 ca 8h (2M–2A–2N–2O)
                          </Badge>
                        </div>
                        <div className={styles.orgMeta}>
                          <span>Ngày làm: {team.work_days.map(dowShort).join(", ")}</span>
                          {posBreakdown.length > 0 && (
                            <>
                              <span>·</span>
                              <span>
                                {posBreakdown.map((p) => `${p.name}: ${p.count}`).join(" · ")}
                              </span>
                            </>
                          )}
                        </div>
                      </div>
                      <div className={styles.orgStat}>
                        <div className={styles.orgCount}>
                          <span>{active}</span>
                          <span className={styles.orgCountSub}>/ {total} NV</span>
                        </div>
                        <div className={styles.barTrack}>
                          <div
                            className={`${styles.barFill} ${pct === 100 ? styles.barFillOk : ""}`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>
                      <ChevronRight size={16} className={styles.arrowIcon} />
                    </div>
                  );
                })}
              </div>
            </section>

            <section className="panel">
              <div className="panel-head">
                <div>
                  <h2 className="panel-title">Năng lực theo vị trí</h2>
                  <p className="field__hint" style={{ marginTop: 2 }}>
                    Số nhân sự đang hoạt động có chứng nhận hợp lệ
                  </p>
                </div>
                <button
                  type="button"
                  className="btn btn--ghost btn--sm"
                  onClick={() => onSelectTab("positions")}
                >
                  Danh mục vị trí
                </button>
              </div>
              <div>
                {overview.positionSummaries.map(({ position, qualifiedCount, expiredCount, pct }) => (
                  <div
                    key={position.id}
                    className={styles.orgRow}
                    onClick={() => onDrillPosition(position.id)}
                  >
                    <div className={styles.orgMain}>
                      <div className={styles.orgTitleRow}>
                        <span
                          className="mono"
                          style={{ fontSize: 12, fontWeight: 700, color: "var(--text-3)" }}
                        >
                          {position.code}
                        </span>
                        <span className={styles.orgTitle}>{position.name}</span>
                        {expiredCount > 0 && <Badge tone="danger">{expiredCount} hết hạn</Badge>}
                      </div>
                      <div className={styles.orgMeta}>
                        <span>
                          Yêu cầu:{" "}
                          {position.required_certs.length > 0
                            ? position.required_certs.join(", ")
                            : "Không yêu cầu chứng chỉ riêng"}
                        </span>
                      </div>
                    </div>
                    <div className={styles.orgStat}>
                      <div className={styles.orgCount}>
                        <span>{qualifiedCount} NV</span>
                        <span className={styles.orgCountSub}>({pct}%)</span>
                      </div>
                      <div className={styles.barTrack}>
                        <div
                          className={`${styles.barFill} ${pct < 25 ? styles.barFillWarn : ""}`}
                          style={{ width: `${Math.min(100, pct)}%` }}
                        />
                      </div>
                    </div>
                    <ChevronRight size={16} className={styles.arrowIcon} />
                  </div>
                ))}
              </div>
            </section>
          </div>

          {overview.attentionList.length > 0 ? (
            <section className="panel">
              <div className="panel-head">
                <div>
                  <h2 className="panel-title">Nhân sự cần lưu ý</h2>
                  <p className="field__hint" style={{ marginTop: 2 }}>
                    Chứng nhận hết hạn, sắp hết hạn hoặc có giờ làm thêm tích lũy trong tháng
                  </p>
                </div>
                <button
                  type="button"
                  className="btn btn--secondary btn--sm"
                  onClick={onResetToEmployees}
                >
                  Xem toàn bộ {employeesCount} nhân viên <ArrowRight size={14} />
                </button>
              </div>
              {overview.attentionList.map(({ employee, tags }) => (
                <div
                  key={employee.id}
                  className="panel-row panel-row--interactive"
                  onClick={() => onOpenEmployee(employee)}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
                    <span className="mono" style={{ fontWeight: 600, fontSize: 12.5 }}>
                      {employee.code}
                    </span>
                    <strong>{employee.name}</strong>
                    <Badge tone="neutral">{teamName(employee.team_id)}</Badge>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                    {tags.map((t, idx) => (
                      <Badge key={idx} tone={t.tone}>
                        {t.label}
                      </Badge>
                    ))}
                  </div>
                </div>
              ))}
            </section>
          ) : (
            <section className="panel">
              <div className={styles.statusStrip}>
                <div className={styles.statusInfo}>
                  <CheckCircle2 size={17} style={{ color: "var(--ok)", flexShrink: 0 }} />
                  <span>
                    Toàn bộ <strong>{overview.activeCount} nhân sự</strong> đang có chứng nhận hợp lệ và chưa phát sinh làm thêm giờ trong tháng.
                  </span>
                </div>
                <button
                  type="button"
                  className="btn btn--secondary btn--sm"
                  onClick={onResetToEmployees}
                >
                  Mở danh sách nhân viên <ArrowRight size={14} />
                </button>
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
