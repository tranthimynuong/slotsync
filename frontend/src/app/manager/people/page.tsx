"use client";

import React, { useCallback, useEffect, useState } from "react";
import { Plus, Save, Search, ShieldCheck, Users } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import type { Employee, Position, Qualification, Team, WorkPlanInterval } from "@/lib/types";
import { addDays, dowShort, fmtMinutes, fmtRange, fmtYmd, weekStartOf } from "@/lib/time";
import { Badge, Drawer, ErrorPanel, LoadingPanel, Segmented, WeekNavigator } from "@/components/ui";

export default function ManagerPeoplePage() {
  const { toast } = useAuth();
  const [tab, setTab] = useState<"employees" | "positions" | "teams">("employees");

  const [employees, setEmployees] = useState<Employee[]>([]);
  const [teams, setTeams] = useState<Team[]>([]);
  const [positions, setPositions] = useState<Position[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Filters
  const [q, setQ] = useState("");
  const [teamFilter, setTeamFilter] = useState("");
  const [posFilter, setPosFilter] = useState("");
  const [activeFilter, setActiveFilter] = useState("");

  // Employee drawer
  const [selectedEmp, setSelectedEmp] = useState<Employee | null>(null);
  const [empQuals, setEmpQuals] = useState<Qualification[]>([]);
  const [planWeek, setPlanWeek] = useState(() => addDays(weekStartOf(new Date()), 7));
  const [workPlan, setWorkPlan] = useState<WorkPlanInterval[]>([]);
  const [busy, setBusy] = useState(false);

  // New position form
  const [newPosCode, setNewPosCode] = useState("");
  const [newPosName, setNewPosName] = useState("");
  const [newPosCert, setNewPosCert] = useState("");

  // Edit team drawer
  const [editTeam, setEditTeam] = useState<Team | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [em, tm, ps] = await Promise.all([
        api.employees({ q, team_id: teamFilter, position_id: posFilter, active: activeFilter }),
        api.teams(),
        api.positions(),
      ]);
      setEmployees(em.items);
      setTeams(tm.items);
      setPositions(ps.items);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [q, teamFilter, posFilter, activeFilter]);

  useEffect(() => {
    load();
  }, [load]);

  const openEmployee = async (e: Employee) => {
    setSelectedEmp(e);
    setEmpQuals(e.qualifications);
    try {
      const wp = await api.workPlan(e.id, planWeek);
      setWorkPlan(wp.items);
    } catch {
      setWorkPlan([]);
    }
  };

  useEffect(() => {
    if (!selectedEmp) return;
    api
      .workPlan(selectedEmp.id, planWeek)
      .then((wp) => setWorkPlan(wp.items))
      .catch(() => setWorkPlan([]));
  }, [selectedEmp, planWeek]);

  const saveEmployeeProfile = async () => {
    if (!selectedEmp) return;
    setBusy(true);
    try {
      await api.updateEmployee(selectedEmp.id, {
        name: selectedEmp.name,
        team_id: selectedEmp.team_id,
        active: selectedEmp.active,
      });
      await api.putQualifications(selectedEmp.id, empQuals);
      toast("Đã cập nhật hồ sơ nhân viên", "success");
      setSelectedEmp(null);
      await load();
    } catch (e) {
      toast(e instanceof ApiError ? e.message : (e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const handleCreatePos = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.createPosition({
        code: newPosCode.trim().toUpperCase(),
        name: newPosName.trim(),
        required_certs: newPosCert.split(",").map((s) => s.trim()).filter(Boolean),
      });
      setNewPosCode("");
      setNewPosName("");
      setNewPosCert("");
      toast("Đã thêm vị trí mới", "success");
      await load();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : (err as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const handleSaveTeam = async () => {
    if (!editTeam) return;
    setBusy(true);
    try {
      await api.updateTeam(editTeam.id, {
        name: editTeam.name,
        cycle_start: editTeam.cycle_start,
        first_phase: editTeam.first_phase,
        work_days: editTeam.work_days,
      });
      toast(`Đã cập nhật ${editTeam.name}`, "success");
      setEditTeam(null);
      await load();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : (err as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const teamName = (id: string) => teams.find((t) => t.id === id)?.name ?? id;
  const posName = (id: string) => positions.find((p) => p.id === id)?.name ?? id;

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-eyebrow">Danh mục nguồn lực</div>
          <h1 className="page-title">Nhân viên, tổ và vị trí</h1>
          <p className="page-sub">
            Điều chuyển tạm thời khi tái lập lịch luôn giữ nguyên tổ gốc và chu kỳ của nhân viên.
          </p>
        </div>
        <div className="page-actions">
          <Segmented
            value={tab}
            onChange={setTab}
            dark
            options={[
              { value: "employees", label: "Nhân viên", count: employees.length },
              { value: "positions", label: "Vị trí", count: positions.length },
              { value: "teams", label: "Tổ & Chu kỳ", count: teams.length },
            ]}
          />
        </div>
      </div>

      {error && <ErrorPanel message={error} onRetry={load} />}

      {tab === "employees" && (
        <section className="panel">
          <div className="panel-head">
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", flex: 1 }}>
              <div style={{ position: "relative", minWidth: 220, flex: "1 1 220px", maxWidth: 320 }}>
                <Search size={15} style={{ position: "absolute", left: 12, top: "50%", transform: "translateY(-50%)", color: "var(--text-3)" }} />
                <input
                  className="input"
                  style={{ paddingLeft: 34, minHeight: 36 }}
                  placeholder="Tìm theo tên hoặc mã NV..."
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                />
              </div>
              <select className="select" style={{ width: 130, minHeight: 36 }} value={teamFilter} onChange={(e) => setTeamFilter(e.target.value)}>
                <option value="">Tất cả tổ</option>
                {teams.map((t) => (
                  <option key={t.id} value={t.id}>{t.name}</option>
                ))}
              </select>
              <select className="select" style={{ width: 165, minHeight: 36 }} value={posFilter} onChange={(e) => setPosFilter(e.target.value)}>
                <option value="">Tất cả vị trí</option>
                {positions.map((p) => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </select>
              <select className="select" style={{ width: 145, minHeight: 36 }} value={activeFilter} onChange={(e) => setActiveFilter(e.target.value)}>
                <option value="">Mọi trạng thái</option>
                <option value="true">Đang hoạt động</option>
                <option value="false">Ngừng hoạt động</option>
              </select>
            </div>
          </div>

          {loading ? (
            <div className="panel-body"><LoadingPanel rows={5} /></div>
          ) : employees.length === 0 ? (
            <div className="panel-body" style={{ padding: "32px 22px", textAlign: "center", color: "var(--text-2)" }}>
              Không có nhân viên nào khớp bộ lọc hiện tại.
            </div>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Mã</th>
                    <th>Nhân viên</th>
                    <th>Tổ gốc</th>
                    <th>Kỹ năng & Chứng nhận</th>
                    <th>Làm thêm tích lũy</th>
                    <th>Trạng thái</th>
                  </tr>
                </thead>
                <tbody>
                  {employees.map((e) => (
                    <tr key={e.id} style={{ cursor: "pointer" }} onClick={() => openEmployee(e)}>
                      <td className="mono" style={{ fontWeight: 600 }}>{e.code}</td>
                      <td>
                        <div style={{ fontWeight: 600 }}>{e.name}</div>
                        <div style={{ fontSize: 12, color: "var(--text-3)" }}>{e.email}</div>
                      </td>
                      <td><Badge tone="neutral">{teamName(e.team_id)}</Badge></td>
                      <td>
                        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                          {e.qualifications.map((qItem, i) => {
                            const expired = qItem.valid_to && qItem.valid_to < new Date().toISOString().slice(0, 10);
                            return (
                              <Badge key={i} tone={expired ? "danger" : "accent"}>
                                {posName(qItem.position_id)} · {qItem.cert_name}
                                {expired ? " (hết hạn)" : ""}
                              </Badge>
                            );
                          })}
                        </div>
                      </td>
                      <td className="tabular" style={{ fontSize: 13, color: "var(--text-2)" }}>
                        Tháng: {fmtMinutes(e.overtime_month_minutes)} · Năm: {fmtMinutes(e.overtime_year_minutes)}
                      </td>
                      <td>
                        <Badge tone={e.active ? "ok" : "neutral"}>
                          {e.active ? "Hoạt động" : "Ngừng"}
                        </Badge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {tab === "positions" && (
        <div className="grid-split">
          <section className="panel">
            <div className="panel-head">
              <div>
                <h2 className="panel-title">Danh mục vị trí</h2>
                <p className="panel-sub">Yêu cầu chứng nhận bắt buộc khi hệ thống kiểm tra phân công.</p>
              </div>
            </div>
            {positions.map((p) => (
              <div key={p.id} className="panel-row">
                <div>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <span className="mono" style={{ fontWeight: 700, fontSize: 12.5 }}>{p.code}</span>
                    <strong>{p.name}</strong>
                  </div>
                  <p style={{ fontSize: 13, color: "var(--text-2)", marginTop: 2 }}>{p.description || "Vị trí sản xuất"}</p>
                </div>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  {p.required_certs.map((c) => (
                    <Badge key={c} tone="accent">
                      <ShieldCheck size={12} /> {c}
                    </Badge>
                  ))}
                </div>
              </div>
            ))}
          </section>

          <section className="panel">
            <div className="panel-head">
              <h2 className="panel-title">Thêm vị trí mới</h2>
            </div>
            <form onSubmit={handleCreatePos} className="panel-body" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              <label className="field">
                <span className="field__label">Mã vị trí</span>
                <input className="input" value={newPosCode} onChange={(e) => setNewPosCode(e.target.value)} placeholder="VD: QC" required />
              </label>
              <label className="field">
                <span className="field__label">Tên vị trí</span>
                <input className="input" value={newPosName} onChange={(e) => setNewPosName(e.target.value)} placeholder="VD: Kiểm soát chất lượng" required />
              </label>
              <label className="field">
                <span className="field__label">Chứng nhận yêu cầu (phân tách bằng dấu phẩy)</span>
                <input className="input" value={newPosCert} onChange={(e) => setNewPosCert(e.target.value)} placeholder="VD: QC-ISO" />
              </label>
              <button type="submit" className="btn btn--primary" disabled={busy}>
                <Plus size={15} /> Thêm vị trí
              </button>
            </form>
          </section>
        </div>
      )}

      {tab === "teams" && (
        <section className="panel">
          <div className="panel-head">
            <div>
              <h2 className="panel-title">Danh sách tổ và chu kỳ luân phiên</h2>
              <p className="panel-sub">Chu kỳ mẫu: 3 tuần ca ngày, 3 tuần ca đêm. Nhấn vào tổ để chỉnh ngày làm và mốc chu kỳ.</p>
            </div>
          </div>
          {teams.map((t) => (
            <div key={t.id} className="panel-row panel-row--interactive" onClick={() => setEditTeam({ ...t })}>
              <div>
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <strong>{t.name}</strong>
                  <Badge tone="neutral">
                    <Users size={12} /> {t.member_count ?? 0} nhân sự
                  </Badge>
                  <Badge tone={t.first_phase === "day" ? "ok" : "accent"}>
                    3 tuần đầu: {t.first_phase === "day" ? "Ca ngày" : "Ca đêm"}
                  </Badge>
                </div>
                <div style={{ fontSize: 13, color: "var(--text-2)", marginTop: 4 }}>
                  Bắt đầu chu kỳ (thứ Hai): <span className="tabular">{fmtYmd(t.cycle_start)}</span> · Ngày làm mặc định:{" "}
                  <strong>{t.work_days.map(dowShort).join(", ")}</strong>
                </div>
              </div>
              <button type="button" className="btn btn--secondary btn--sm">
                Cấu hình
              </button>
            </div>
          ))}
        </section>
      )}

      {/* Drawer hồ sơ nhân viên */}
      <Drawer
        open={!!selectedEmp}
        onClose={() => setSelectedEmp(null)}
        title={selectedEmp ? `${selectedEmp.name} (${selectedEmp.code})` : ""}
        subtitle="Hồ sơ nhân viên, chứng nhận hiệu lực và khoảng làm việc bình thường theo tuần."
        footer={
          selectedEmp && (
            <>
              <button type="button" className="btn btn--secondary btn--sm" onClick={() => setSelectedEmp(null)}>
                Đóng
              </button>
              <button type="button" className="btn btn--primary btn--sm" disabled={busy} onClick={saveEmployeeProfile}>
                <Save size={14} /> Lưu hồ sơ
              </button>
            </>
          )
        }
      >
        {selectedEmp && (
          <>
            <div className="grid-2">
              <label className="field">
                <span className="field__label">Họ tên</span>
                <input
                  className="input"
                  value={selectedEmp.name}
                  onChange={(e) => setSelectedEmp({ ...selectedEmp, name: e.target.value })}
                />
              </label>
              <label className="field">
                <span className="field__label">Tổ gốc</span>
                <select
                  className="select"
                  value={selectedEmp.team_id}
                  onChange={(e) => setSelectedEmp({ ...selectedEmp, team_id: e.target.value })}
                >
                  {teams.map((t) => (
                    <option key={t.id} value={t.id}>{t.name}</option>
                  ))}
                </select>
              </label>
            </div>

            <label style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 13.5, cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={selectedEmp.active}
                onChange={(e) => setSelectedEmp({ ...selectedEmp, active: e.target.checked })}
              />
              <span>Nhân viên đang hoạt động (cho phép phân công ca)</span>
            </label>

            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <span className="field__label">Kỹ năng & Chứng nhận</span>
                <button
                  type="button"
                  className="btn btn--ghost btn--sm"
                  onClick={() =>
                    setEmpQuals((prev) => [
                      ...prev,
                      { position_id: positions[0]?.id ?? "", cert_name: "CHỨNG-CHỈ", valid_from: "2026-01-01", valid_to: "2027-12-31" },
                    ])
                  }
                >
                  <Plus size={14} /> Thêm chứng nhận
                </button>
              </div>
              {empQuals.map((qItem, idx) => (
                <div key={idx} className="panel" style={{ boxShadow: "none", border: "1px solid var(--hairline-strong)", padding: 12, display: "flex", flexDirection: "column", gap: 8 }}>
                  <div className="grid-2">
                    <select
                      className="select"
                      value={qItem.position_id}
                      onChange={(e) =>
                        setEmpQuals((prev) => prev.map((x, i) => (i === idx ? { ...x, position_id: e.target.value } : x)))
                      }
                    >
                      {positions.map((p) => (
                        <option key={p.id} value={p.id}>{p.name}</option>
                      ))}
                    </select>
                    <input
                      className="input"
                      value={qItem.cert_name}
                      onChange={(e) =>
                        setEmpQuals((prev) => prev.map((x, i) => (i === idx ? { ...x, cert_name: e.target.value } : x)))
                      }
                    />
                  </div>
                  <div className="grid-2">
                    <input
                      type="date"
                      className="input tabular"
                      value={qItem.valid_from}
                      onChange={(e) =>
                        setEmpQuals((prev) => prev.map((x, i) => (i === idx ? { ...x, valid_from: e.target.value } : x)))
                      }
                    />
                    <input
                      type="date"
                      className="input tabular"
                      value={qItem.valid_to ?? ""}
                      onChange={(e) =>
                        setEmpQuals((prev) => prev.map((x, i) => (i === idx ? { ...x, valid_to: e.target.value || null } : x)))
                      }
                    />
                  </div>
                </div>
              ))}
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                <span className="field__label">Khoảng làm việc bình thường theo tuần</span>
                <WeekNavigator weekStart={planWeek} onChange={setPlanWeek} />
              </div>
              {selectedEmp.work_plan_note && (
                <div className="banner banner--info">{selectedEmp.work_plan_note}</div>
              )}
              <div className="panel" style={{ boxShadow: "none", border: "1px solid var(--hairline-strong)" }}>
                {workPlan.length === 0 ? (
                  <div className="panel-body" style={{ fontSize: 13, color: "var(--text-2)" }}>
                    Không có khoảng làm việc bình thường trong tuần này (mọi ca phân công sẽ tính làm thêm).
                  </div>
                ) : (
                  workPlan.map((iv, i) => (
                    <div key={i} className="panel-row" style={{ padding: "10px 14px" }}>
                      <span className="tabular" style={{ fontSize: 13 }}>{fmtRange(iv.starts_at, iv.ends_at)}</span>
                      <Badge tone="neutral">Trong kế hoạch</Badge>
                    </div>
                  ))
                )}
              </div>
            </div>
          </>
        )}
      </Drawer>

      {/* Drawer sửa tổ */}
      <Drawer
        open={!!editTeam}
        onClose={() => setEditTeam(null)}
        title={editTeam ? `Cấu hình ${editTeam.name}` : ""}
        subtitle="Chu kỳ 3 tuần ca ngày / 3 tuần ca đêm và các ngày làm mặc định trong tuần."
        footer={
          editTeam && (
            <>
              <button type="button" className="btn btn--secondary btn--sm" onClick={() => setEditTeam(null)}>Hủy</button>
              <button type="button" className="btn btn--primary btn--sm" disabled={busy} onClick={handleSaveTeam}>
                <Save size={14} /> Lưu cấu hình tổ
              </button>
            </>
          )
        }
      >
        {editTeam && (
          <>
            <label className="field">
              <span className="field__label">Tên tổ</span>
              <input className="input" value={editTeam.name} onChange={(e) => setEditTeam({ ...editTeam, name: e.target.value })} />
            </label>
            <label className="field">
              <span className="field__label">Ngày bắt đầu chu kỳ (phải là thứ Hai)</span>
              <input
                type="date"
                className="input tabular"
                value={editTeam.cycle_start}
                onChange={(e) => setEditTeam({ ...editTeam, cycle_start: e.target.value })}
              />
            </label>
            <label className="field">
              <span className="field__label">Loại ca của ba tuần đầu</span>
              <select
                className="select"
                value={editTeam.first_phase}
                onChange={(e) => setEditTeam({ ...editTeam, first_phase: e.target.value as "day" | "night" })}
              >
                <option value="day">3 tuần đầu ca ngày → 3 tuần sau ca đêm</option>
                <option value="night">3 tuần đầu ca đêm → 3 tuần sau ca ngày</option>
              </select>
            </label>
            <div className="field">
              <span className="field__label">Ngày làm mặc định trong tuần</span>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                {[1, 2, 3, 4, 5, 6, 7].map((d) => {
                  const on = editTeam.work_days.includes(d);
                  return (
                    <button
                      key={d}
                      type="button"
                      className={`btn btn--sm ${on ? "btn--dark" : "btn--secondary"}`}
                      onClick={() =>
                        setEditTeam({
                          ...editTeam,
                          work_days: on
                            ? editTeam.work_days.filter((x) => x !== d)
                            : [...editTeam.work_days, d].sort((a, b) => a - b),
                        })
                      }
                    >
                      {dowShort(d)}
                    </button>
                  );
                })}
              </div>
            </div>
          </>
        )}
      </Drawer>
    </>
  );
}
