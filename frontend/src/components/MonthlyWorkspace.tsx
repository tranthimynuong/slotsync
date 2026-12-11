"use client";

import { useEffect, useMemo, useState } from "react";
import { api, type AnnualPlan, type MonthlyDay, type MonthlyPlan, type MonthlyRequirement } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { hasPermission } from "@/lib/rbac";
import { Drawer, EmptyPanel, ErrorPanel, LoadingPanel } from "@/components/ui";
import type { Position, ShiftTemplate } from "@/lib/types";

type ModuleRow = { id: string; name: string };
type PlanData = { plan: MonthlyPlan; days: MonthlyDay[]; requirements: MonthlyRequirement[] };

export function MonthlyWorkspace({
  initialMonth,
  initialModuleId,
}: {
  initialMonth?: string;
  initialModuleId?: string;
} = {}) {
  const { user } = useAuth();
  const canReadAnnual = hasPermission(user, "planning.annual.read") || hasPermission(user, "planning.annual");
  const canManageMonthly = hasPermission(user, "planning.monthly");
  const canPublishMonthly = hasPermission(user, "planning.publish");
  const [month, setMonth] = useState(() => {
    if (initialMonth && /^\d{4}-\d{2}$/.test(initialMonth)) return initialMonth;
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  });
  const [modules, setModules] = useState<ModuleRow[]>([]);
  const [annualPlans, setAnnualPlans] = useState<AnnualPlan[]>([]);
  const [plans, setPlans] = useState<MonthlyPlan[]>([]);
  const [data, setData] = useState<PlanData[]>([]);
  const [moduleFilter, setModuleFilter] = useState(initialModuleId ?? "");

  useEffect(() => {
    if (initialMonth && /^\d{4}-\d{2}$/.test(initialMonth)) {
      setMonth(initialMonth);
    }
  }, [initialMonth]);

  useEffect(() => {
    if (initialModuleId !== undefined) {
      setModuleFilter(initialModuleId);
    }
  }, [initialModuleId]);
  const [annualId, setAnnualId] = useState("");
  const [templates, setTemplates] = useState<ShiftTemplate[]>([]);
  const [positions, setPositions] = useState<Position[]>([]);
  const [reqTemplate, setReqTemplate] = useState("");
  const [reqPosition, setReqPosition] = useState("");
  const [reqCount, setReqCount] = useState(1);
  const [dayWorking, setDayWorking] = useState(true);
  const [dayNote, setDayNote] = useState("");
  const [editing, setEditing] = useState<{ plan: MonthlyPlan; day: MonthlyDay; requirements: MonthlyRequirement[] } | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    setLoading(true);
    Promise.all([
      api.modules(),
      canReadAnnual ? api.annualPlans() : Promise.resolve([] as AnnualPlan[]),
      api.monthlyPlans(`${month}-01`),
    ])
      .then(([m, a, p]) => { if (active) { setModules(m); setAnnualPlans(a); setPlans(p); } })
      .catch((e) => active && setError((e as Error).message))
      .finally(() => active && setLoading(false));
    return () => { active = false; };
  }, [month, canReadAnnual]);

  useEffect(() => {
    Promise.all([api.shiftTemplates(), api.positions()]).then(([t, p]) => {
      setTemplates(t.items); setPositions(p.items);
    }).catch((e) => setError((e as Error).message));
  }, []);

  useEffect(() => {
    let active = true;
    Promise.all(plans.map(async (plan) => ({
      plan,
      days: await api.monthlyDays(plan.id),
      requirements: await api.monthlyRequirements(plan.id),
    }))).then((rows) => { if (active) setData(rows); })
      .catch((e) => active && setError((e as Error).message));
    return () => { active = false; };
  }, [plans]);

  const year = Number(month.slice(0, 4));
  const matchingAnnual = annualPlans.filter((plan) => plan.plan_year === year && (!moduleFilter || plan.module_id === moduleFilter));
  const visible = data.filter(({ plan }) => {
    const annual = annualPlans.find((row) => row.id === plan.annual_plan_id);
    return !moduleFilter || annual?.module_id === moduleFilter;
  });
  const dateColumns = useMemo(() => {
    const [y, m] = month.split("-").map(Number);
    const count = new Date(y, m, 0).getDate();
    return Array.from({ length: count }, (_, i) => `${month}-${String(i + 1).padStart(2, "0")}`);
  }, [month]);

  const create = async () => {
    if (!annualId) return;
    setBusy(true); setError("");
    try {
      const plan = await api.createMonthlyPlan(annualId, `${month}-01`);
      setPlans((current) => [...current, plan]);
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };

  const syncPlan = async (plan: MonthlyPlan) => {
    setBusy(true); setError("");
    try {
      await api.rebaseMonthlyPlan(plan.id, plan.revision);
      setPlans(await api.monthlyPlans(`${month}-01`));
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };

  const submitMonthlyReview = async (plan: MonthlyPlan) => {
    setBusy(true); setError("");
    try {
      await api.submitMonthlyReview(plan.id, plan.revision);
      setPlans(await api.monthlyPlans(`${month}-01`));
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };

  const publishMonthly = async (plan: MonthlyPlan) => {
    setBusy(true); setError("");
    try {
      await api.publishMonthlyPlan(plan.id, plan.revision);
      setPlans(await api.monthlyPlans(`${month}-01`));
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };

  const changeRequirement = async (item: MonthlyRequirement, count: number) => {
    if (!editing) return;
    setBusy(true); setError("");
    try {
      await api.patchMonthlyRequirement(editing.plan.id, item.id, editing.plan.revision, count);
      const updated = await Promise.all([api.monthlyPlans(`${month}-01`), api.monthlyRequirements(editing.plan.id)]);
      setPlans(updated[0]);
      setEditing(null);
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };

  const addRequirement = async () => {
    if (!editing || !reqTemplate || !reqPosition) return;
    setBusy(true); setError("");
    try {
      await api.addMonthlyRequirement(editing.plan.id, {
        revision: editing.plan.revision, work_date: editing.day.work_date,
        shift_template_id: reqTemplate, position_id: reqPosition, required_count: reqCount,
      });
      setPlans(await api.monthlyPlans(`${month}-01`));
      setEditing(null);
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };

  const saveDay = async () => {
    if (!editing) return;
    setBusy(true); setError("");
    try {
      await api.patchMonthlyDay(editing.plan.id, editing.day.id, editing.plan.revision, dayWorking, dayNote);
      setPlans(await api.monthlyPlans(`${month}-01`));
      setEditing(null);
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };

  return <>
    <div className="page-head">
      <div>
        <div className="page-eyebrow">Trung tâm lập lịch</div>
        <h1 className="page-title">Kế hoạch tháng theo module</h1>
      </div>
      <div className="page-actions">
        <input className="input tabular" style={{ width: 164 }} type="month" aria-label="Tháng" value={month} onChange={(e) => setMonth(e.target.value)} />
        <select className="select" style={{ width: "auto", minWidth: 168 }} aria-label="Lọc module" value={moduleFilter} onChange={(e) => { setModuleFilter(e.target.value); setAnnualId(""); }}>
          <option value="">Tất cả module</option>
          {modules.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
        {canManageMonthly && <select className="select" style={{ width: "auto", minWidth: 210 }} aria-label="Lịch năm nguồn" value={annualId} onChange={(e) => setAnnualId(e.target.value)}>
          <option value="">Chọn lịch năm để sinh tháng</option>
          {matchingAnnual.filter((plan) => !plans.some((p) => p.annual_plan_id === plan.id)).map((plan) => <option key={plan.id} value={plan.id}>{modules.find((m) => m.id === plan.module_id)?.name ?? "Toàn nhà máy"}</option>)}
        </select>}
        {canManageMonthly && <button type="button" className="btn btn--primary" disabled={!annualId || busy} onClick={create}>Sinh kế hoạch tháng</button>}
      </div>
    </div>

    {error && <ErrorPanel message={error} />}

    {loading ? (
      <LoadingPanel rows={6} />
    ) : visible.length === 0 ? (
      <EmptyPanel
        title="Chưa có kế hoạch tháng cho module đã chọn"
        description={canManageMonthly ? "Chọn lịch năm nguồn ở thanh công cụ phía trên và nhấn Sinh kế hoạch tháng." : "Chưa có kế hoạch tháng trong phạm vi được xem."}
      />
    ) : (
      <div className="month-table-scroll panel" role="region" aria-label="Lịch tháng theo module" tabIndex={0}>
        <table className="month-table"><thead><tr><th scope="col">Module</th>{dateColumns.map((date) => <th scope="col" key={date}>{date.slice(-2)}</th>)}</tr></thead><tbody>
          {visible.map(({ plan, days, requirements }) => {
            const annual = annualPlans.find((row) => row.id === plan.annual_plan_id);
            const name = modules.find((m) => m.id === annual?.module_id)?.name ?? "Toàn nhà máy";
            const stale = annual?.revision !== plan.source_annual_revision;
            return <tr key={plan.id}><th scope="row">{name}<small>{stale ? "Cần đồng bộ lịch năm" : `${plan.status} · Rev ${plan.revision}`}</small><div style={{ display: "flex", gap: 4, flexWrap: "wrap", marginTop: 6 }}>{canManageMonthly && stale && <button type="button" className="btn btn--secondary btn--sm" disabled={busy} onClick={() => syncPlan(plan)}>Đồng bộ</button>}{canManageMonthly && plan.status === "DRAFT" && !stale && <button type="button" className="btn btn--secondary btn--sm" disabled={busy} onClick={() => submitMonthlyReview(plan)}>Gửi duyệt</button>}{canPublishMonthly && (plan.status === "DRAFT" || plan.status === "REVIEW") && !stale && <button type="button" className="btn btn--primary btn--sm" disabled={busy} onClick={() => publishMonthly(plan)}>Công bố</button>}</div></th>{dateColumns.map((date) => {
              const day = days.find((d) => d.work_date === date);
              const items = requirements.filter((r) => r.work_date === date);
              const total = items.reduce((sum, r) => sum + r.required_count, 0);
              return <td key={date}><button type="button" disabled={!day} onClick={() => { if (day) { setEditing({ plan, day, requirements: items }); setDayWorking(day.is_working); setDayNote(day.note ?? ""); } }} aria-label={`${name}, ${date}: ${day?.is_working ? `${items.length} ca/vị trí, cần ${total} người` : "nghỉ"}`}>
                <strong>{day?.is_working ? `${total} người` : "Nghỉ"}</strong><small>{day?.is_working ? `${items.length} nhu cầu` : day?.note ?? ""}</small>
              </button></td>;
            })}</tr>;
          })}
        </tbody></table>
      </div>
    )}

    <Drawer
      open={Boolean(editing)}
      onClose={() => setEditing(null)}
      title={editing ? editing.day.work_date : "Chi tiết định biên ngày"}
      subtitle={editing ? `${modules.find((m) => m.id === annualPlans.find((a) => a.id === editing.plan.annual_plan_id)?.module_id)?.name ?? "Toàn nhà máy"} · ${editing.day.is_working ? "Ngày vận hành" : "Ngày nghỉ"}` : undefined}
      footer={<button type="button" className="btn btn--secondary" onClick={() => setEditing(null)}>Đóng</button>}
    >
      {editing && (
        <>
          {!canManageMonthly && <>
            <p style={{ fontSize: 13, color: "var(--text-2)" }}>Chế độ chỉ xem · thay đổi kế hoạch tháng cần quyền lập kế hoạch.</p>
            {editing.day.note && <p style={{ fontSize: 13 }}>{editing.day.note}</p>}
            <h3 style={{ fontSize: 14, fontWeight: 600 }}>Định biên trong ngày</h3>
            {editing.requirements.length ? editing.requirements.map((item) => <p key={item.id} style={{ fontSize: 13 }}>
              {templates.find((t) => t.id === item.shift_template_id)?.name ?? "Ca"} · {positions.find((p) => p.id === item.position_id)?.name ?? "Vị trí"}: <strong>{item.required_count} người</strong>
            </p>) : <p style={{ fontSize: 13, color: "var(--text-3)" }}>Chưa có nhu cầu nhân sự.</p>}
          </>}
          {canManageMonthly && <>
          <label style={{ display: "inline-flex", alignItems: "center", gap: 8, cursor: "pointer", fontSize: 13.5, fontWeight: 500 }}>
            <input type="checkbox" checked={dayWorking} onChange={(e) => setDayWorking(e.target.checked)} />
            Ngày vận hành
          </label>
          <label className="field">
            <span className="field__label">Ghi chú</span>
            <input className="input" value={dayNote} onChange={(e) => setDayNote(e.target.value)} placeholder="Ghi chú vận hành trong ngày..." />
          </label>
          <div>
            <button type="button" className="btn btn--secondary btn--sm" disabled={busy} onClick={saveDay}>Lưu ngày</button>
          </div>

          <div style={{ borderTop: "1px solid var(--hairline)", paddingTop: 14, display: "flex", flexDirection: "column", gap: 12 }}>
            <h3 style={{ fontSize: 14, fontWeight: 600 }}>Định biên hiện tại</h3>
            {editing.requirements.map((item) => (
              <RequirementEditor
                key={item.id}
                item={item}
                label={`${templates.find((t) => t.id === item.shift_template_id)?.name ?? "Ca"} · ${positions.find((p) => p.id === item.position_id)?.name ?? "Vị trí"}`}
                busy={busy}
                onSave={changeRequirement}
              />
            ))}
            {editing.requirements.length === 0 && <p style={{ fontSize: 13, color: "var(--text-3)" }}>Chưa có nhu cầu nhân sự cho ngày này.</p>}
          </div>

          {editing.day.is_working && (
            <div style={{ borderTop: "1px solid var(--hairline)", paddingTop: 14, display: "flex", flexDirection: "column", gap: 12 }}>
              <h3 style={{ fontSize: 14, fontWeight: 600 }}>Thêm nhu cầu</h3>
              <label className="field">
                <span className="field__label">Ca</span>
                <select className="select" value={reqTemplate} onChange={(e) => setReqTemplate(e.target.value)}>
                  <option value="">Chọn ca</option>
                  {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
              </label>
              <label className="field">
                <span className="field__label">Vị trí</span>
                <select className="select" value={reqPosition} onChange={(e) => setReqPosition(e.target.value)}>
                  <option value="">Chọn vị trí</option>
                  {positions.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </label>
              <label className="field">
                <span className="field__label">Số người</span>
                <input className="input tabular" type="number" min={0} value={reqCount} onChange={(e) => setReqCount(Number(e.target.value))} />
              </label>
              <div>
                <button type="button" className="btn btn--primary btn--sm" disabled={busy || !reqTemplate || !reqPosition || reqCount < 0} onClick={addRequirement}>Thêm nhu cầu</button>
              </div>
            </div>
          )}
          </>}
        </>
      )}
    </Drawer>

    <style jsx>{`.month-table-scroll{overflow-x:auto}.month-table{border-collapse:separate;border-spacing:0;min-width:max-content;width:100%}.month-table th,.month-table td{border-right:1px solid var(--hairline);border-bottom:1px solid var(--hairline);min-width:92px;padding:0}.month-table thead th{position:sticky;top:0;background:var(--surface-muted);color:var(--text-2);font-size:12px;font-weight:600;z-index:2;padding:10px 8px}.month-table th:first-child{position:sticky;left:0;min-width:176px;background:var(--surface);z-index:3;padding:10px 12px;text-align:left}.month-table th small{display:block;font-weight:400;color:var(--text-3);margin-top:2px}.month-table td button{width:100%;min-height:70px;border:0;background:transparent;text-align:left;padding:8px;cursor:pointer;transition:background-color 0.15s}.month-table td button:hover{background:var(--hover)}.month-table td small{display:block;color:var(--text-2);margin-top:2px}`}</style>
  </>;
}

function RequirementEditor({ item, label, busy, onSave }: { item: MonthlyRequirement; label: string; busy: boolean; onSave: (item: MonthlyRequirement, count: number) => void }) {
  const [count, setCount] = useState(item.required_count);
  return (
    <div style={{ padding: 12, borderRadius: "var(--r-thumb)", border: "1px solid var(--hairline)", background: "var(--surface-muted)", display: "flex", flexDirection: "column", gap: 8 }}>
      <strong style={{ fontSize: 13 }}>{label}</strong>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <input className="input tabular" style={{ width: 96 }} type="number" min={0} aria-label={`Số người cần cho ${label}`} value={count} onChange={(e) => setCount(Number(e.target.value))} />
        <button type="button" className="btn btn--primary btn--sm" disabled={busy || count < 0} onClick={() => onSave(item, count)}>Lưu định biên</button>
      </div>
    </div>
  );
}
