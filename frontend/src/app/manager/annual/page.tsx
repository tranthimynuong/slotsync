"use client";

import { useEffect, useMemo, useState } from "react";
import { api, type AnnualPlan, type OperatingDay } from "@/lib/api";
import type { Position, ShiftTemplate } from "@/lib/types";
import { Drawer, EmptyPanel, ErrorPanel, LoadingPanel } from "@/components/ui";

export default function AnnualPage() {
  const [year, setYear] = useState(new Date().getFullYear());
  const [plans, setPlans] = useState<AnnualPlan[]>([]);
  const [modules, setModules] = useState<{ id: string; name: string; code: string }[]>([]);
  const [moduleId, setModuleId] = useState("");
  const [moduleForm, setModuleForm] = useState(false);
  const [moduleCode, setModuleCode] = useState("");
  const [moduleName, setModuleName] = useState("");
  const [templates, setTemplates] = useState<ShiftTemplate[]>([]);
  const [rotations, setRotations] = useState<{ id: string; name: string; cycle_days: number }[]>([]);
  const [patternForm, setPatternForm] = useState(false);
  const [rotationId, setRotationId] = useState("");
  const [patternTemplate, setPatternTemplate] = useState("");
  const [positions, setPositions] = useState<Position[]>([]);
  const [staffingForm, setStaffingForm] = useState(false);
  const [staffStart, setStaffStart] = useState("");
  const [staffEnd, setStaffEnd] = useState("");
  const [staffTemplate, setStaffTemplate] = useState("");
  const [staffPosition, setStaffPosition] = useState("");
  const [staffCount, setStaffCount] = useState(1);
  const [selectedId, setSelectedId] = useState("");
  const [days, setDays] = useState<OperatingDay[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState("");
  const [editingEnd, setEditingEnd] = useState("");
  const [working, setWorking] = useState(false);
  const [note, setNote] = useState("");

  useEffect(() => {
    let active = true;
    setLoading(true);
    Promise.all([api.annualPlans(), api.modules()]).then(([rows, moduleRows]) => {
      if (active) {
        setPlans(rows);
        setModules(moduleRows);
        const nextModule = moduleId || moduleRows[0]?.id || "";
        setModuleId(nextModule);
        setSelectedId(rows.find((row) => row.plan_year === year && row.module_id === nextModule)?.id ?? "");
      }
    }).catch((e) => active && setError((e as Error).message)).finally(() => active && setLoading(false));
    return () => { active = false; };
  }, [year, moduleId]);

  useEffect(() => {
    if (!selectedId) { setDays([]); return; }
    api.annualDays(selectedId, `${year}-01-01`, `${year}-12-31`)
      .then(setDays).catch((e) => setError((e as Error).message));
  }, [selectedId, year]);

  useEffect(() => {
    Promise.all([api.shiftTemplates(), api.positions(), api.rotations()]).then(([t, p, r]) => { setTemplates(t.items); setPositions(p.items); setRotations(r); })
      .catch((e) => setError((e as Error).message));
  }, []);

  const dayMap = useMemo(() => new Map(days.map((day) => [day.work_date, day])), [days]);

  const createPlan = async () => {
    setBusy(true); setError("");
    try {
      const plan = await api.createAnnualPlan({ plan_year: year, module_id: moduleId, working_weekdays: [1, 2, 3, 4, 5] });
      setPlans((current) => [...current, plan]);
      setSelectedId(plan.id);
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };

  const saveDay = async () => {
    if (!selectedId || !editing) return;
    setBusy(true); setError("");
    try {
      await api.addAnnualRule(selectedId, {
        start_date: editing, end_date: editingEnd || editing,
        kind: working ? "WORKDAY" : "FACTORY_OFF", is_working: working, note,
      });
      setDays(await api.annualDays(selectedId, `${year}-01-01`, `${year}-12-31`));
      setEditing(""); setNote("");
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };

  const createModule = async () => {
    setBusy(true); setError("");
    try {
      const row = await api.createModule(moduleCode.trim(), moduleName.trim());
      setModules((current) => [...current, row]); setModuleId(row.id); setSelectedId("");
      setModuleForm(false); setModuleCode(""); setModuleName("");
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };

  const saveStaffing = async () => {
    if (!selectedId) return;
    setBusy(true); setError("");
    try {
      await api.addAnnualStaffingRule(selectedId, {
        start_date: staffStart, end_date: staffEnd,
        shift_template_id: staffTemplate, position_id: staffPosition,
        required_count: staffCount,
      });
      setStaffingForm(false);
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };

  const savePattern = async () => {
    if (!selectedId || !rotationId) return;
    setBusy(true); setError("");
    try {
      await api.addAnnualRule(selectedId, {
        start_date: staffStart, end_date: staffEnd, kind: "PATTERN",
        rotation_config_id: rotationId, shift_template_id: patternTemplate || null,
      });
      setPatternForm(false);
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };

  const selectedPlan = plans.find((p) => p.id === selectedId) ?? null;

  const submitReview = async () => {
    if (!selectedPlan) return;
    setBusy(true); setError("");
    try {
      const updated = await api.submitAnnualReview(selectedPlan.id, selectedPlan.revision);
      setPlans((cur) => cur.map((p) => (p.id === updated.id ? updated : p)));
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };

  const publishPlan = async () => {
    if (!selectedPlan) return;
    setBusy(true); setError("");
    try {
      const updated = await api.publishAnnualPlan(selectedPlan.id, selectedPlan.revision);
      setPlans((cur) => cur.map((p) => (p.id === updated.id ? updated : p)));
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };

  return <>
    <div className="page-head">
      <div>
        <div className="page-eyebrow">Trung tâm lập lịch</div>
        <h1 className="page-title">Lịch vận hành năm</h1>
      </div>
      <div className="page-actions">
        <input
          className="input tabular"
          style={{ width: 96, textAlign: "center" }}
          aria-label="Năm"
          type="number"
          value={year}
          min={1900}
          max={2100}
          onChange={(e) => setYear(Number(e.target.value))}
        />
        <select
          className="select"
          style={{ width: "auto", minWidth: 180 }}
          aria-label="Module"
          value={moduleId}
          onChange={(e) => {
            const id = e.target.value;
            setModuleId(id);
            setSelectedId(plans.find((p) => p.plan_year === year && p.module_id === id)?.id ?? "");
          }}
        >
          <option value="">Chọn module</option>
          {modules.map((m) => <option value={m.id} key={m.id}>{m.name}</option>)}
        </select>
        <button type="button" className="btn btn--secondary" onClick={() => setModuleForm(true)}>Thêm module</button>
        <button type="button" className="btn btn--primary" disabled={busy || !moduleId || Boolean(selectedId)} onClick={createPlan}>Tạo lịch module</button>
      </div>
    </div>

    {selectedPlan && (
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <span style={{ fontSize: 13, fontWeight: 600 }}>
          Trạng thái: <code>{selectedPlan.status}</code> · Rev {selectedPlan.revision}
        </span>
        <button type="button" className="btn btn--secondary btn--sm" onClick={() => { setStaffStart(`${year}-01-01`); setStaffEnd(`${year}-12-31`); setStaffingForm(true); }}>
          Thiết lập định biên theo khoảng
        </button>
        <button type="button" className="btn btn--secondary btn--sm" onClick={() => { setStaffStart(`${year}-01-01`); setStaffEnd(`${year}-12-31`); setPatternForm(true); }}>
          Thiết lập chu kỳ ca
        </button>
        {selectedPlan.status === "DRAFT" && (
          <button type="button" className="btn btn--secondary btn--sm" disabled={busy} onClick={submitReview}>
            Gửi duyệt (REVIEW)
          </button>
        )}
        {(selectedPlan.status === "DRAFT" || selectedPlan.status === "REVIEW") && (
          <button type="button" className="btn btn--primary btn--sm" disabled={busy} onClick={publishPlan}>
            Công bố lịch năm (ACTIVE)
          </button>
        )}
      </div>
    )}

    {error && <ErrorPanel message={error} />}

    {loading ? (
      <LoadingPanel rows={5} />
    ) : !selectedId ? (
      <EmptyPanel
        title="Chưa có kế hoạch năm cho module này"
        description="Chọn module và nhấn Tạo lịch module để khởi tạo lịch vận hành 12 tháng."
      />
    ) : (
      <>
        <p style={{ color: "var(--text-2)", fontSize: 13.5 }}>
          Ngày làm việc và ngày nghỉ được tạo tự động từ quy tắc lặp. Chọn một ngày để điều chỉnh.
        </p>
        <div className="annual-grid">{Array.from({ length: 12 }, (_, m) => {
          const length = new Date(year, m + 1, 0).getDate();
          const firstWeekday = (new Date(year, m, 1).getDay() + 6) % 7;
          return <section className="panel" key={m}><h2>Tháng {m + 1}</h2><div className="annual-month">
            {["T2", "T3", "T4", "T5", "T6", "T7", "CN"].map((label) => <strong className="annual-weekday" key={label}>{label}</strong>)}
            {Array.from({ length: firstWeekday }, (_, i) => <span key={`blank-${i}`} aria-hidden="true" />)}
            {Array.from({ length }, (_, i) => {
              const key = `${year}-${String(m + 1).padStart(2, "0")}-${String(i + 1).padStart(2, "0")}`;
              const day = dayMap.get(key);
              return <button type="button" key={key} className={`annual-day ${day?.is_working ? "annual-day--work" : "annual-day--off"}`} title={`${key}: ${day?.is_working ? "Làm việc" : "Nghỉ"}${day?.source_rule_id ? ", có điều chỉnh" : ""}`} onClick={() => { setEditing(key); setEditingEnd(key); setWorking(!day?.is_working); }}><span>{i + 1}</span><small>{day?.source_rule_id ? "*" : day?.is_working ? "L" : "N"}</small></button>;
            })}</div></section>;
        })}</div>
      </>
    )}

    <Drawer
      open={Boolean(editing)}
      onClose={() => setEditing("")}
      title="Điều chỉnh vận hành"
      subtitle="Thiết lập ngày làm việc hoặc ngày nghỉ theo khoảng"
      footer={
        <>
          <button type="button" className="btn btn--secondary" onClick={() => setEditing("")}>Đóng</button>
          <button type="button" className="btn btn--primary" disabled={busy || !editingEnd || editingEnd < editing} onClick={saveDay}>Lưu khoảng</button>
        </>
      }
    >
      <label className="field">
        <span className="field__label">Từ ngày</span>
        <input className="input tabular" type="date" value={editing} onChange={(e) => setEditing(e.target.value)} />
      </label>
      <label className="field">
        <span className="field__label">Đến ngày</span>
        <input className="input tabular" type="date" min={editing} value={editingEnd} onChange={(e) => setEditingEnd(e.target.value)} />
      </label>
      <label style={{ display: "inline-flex", alignItems: "center", gap: 8, cursor: "pointer", fontSize: 13.5, fontWeight: 500 }}>
        <input type="checkbox" checked={working} onChange={(e) => setWorking(e.target.checked)} />
        Ngày làm việc
      </label>
      <label className="field">
        <span className="field__label">Ghi chú</span>
        <input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="VD: Nghỉ lễ, bảo trì định kỳ..." />
      </label>
    </Drawer>

    <Drawer
      open={moduleForm}
      onClose={() => setModuleForm(false)}
      title="Thêm module"
      subtitle="Khai báo module / dây chuyền sản xuất mới"
      footer={
        <>
          <button type="button" className="btn btn--secondary" onClick={() => setModuleForm(false)}>Đóng</button>
          <button type="button" className="btn btn--primary" disabled={busy || !moduleCode.trim() || !moduleName.trim()} onClick={createModule}>Tạo module</button>
        </>
      }
    >
      <label className="field">
        <span className="field__label">Mã module</span>
        <input className="input" value={moduleCode} onChange={(e) => setModuleCode(e.target.value)} placeholder="VD: MOD-A" />
      </label>
      <label className="field">
        <span className="field__label">Tên module</span>
        <input className="input" value={moduleName} onChange={(e) => setModuleName(e.target.value)} placeholder="VD: Dây chuyền lắp ráp A" />
      </label>
    </Drawer>

    <Drawer
      open={staffingForm}
      onClose={() => setStaffingForm(false)}
      title="Định biên lặp theo khoảng"
      subtitle="Áp dụng nhu cầu nhân sự theo ca và vị trí"
      footer={
        <>
          <button type="button" className="btn btn--secondary" onClick={() => setStaffingForm(false)}>Đóng</button>
          <button type="button" className="btn btn--primary" disabled={busy || !staffStart || !staffEnd || !staffTemplate || !staffPosition || staffCount < 0} onClick={saveStaffing}>Lưu quy tắc</button>
        </>
      }
    >
      <label className="field">
        <span className="field__label">Từ ngày</span>
        <input className="input tabular" type="date" value={staffStart} onChange={(e) => setStaffStart(e.target.value)} />
      </label>
      <label className="field">
        <span className="field__label">Đến ngày</span>
        <input className="input tabular" type="date" value={staffEnd} onChange={(e) => setStaffEnd(e.target.value)} />
      </label>
      <label className="field">
        <span className="field__label">Ca</span>
        <select className="select" value={staffTemplate} onChange={(e) => setStaffTemplate(e.target.value)}>
          <option value="">Chọn ca</option>
          {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
      </label>
      <label className="field">
        <span className="field__label">Vị trí</span>
        <select className="select" value={staffPosition} onChange={(e) => setStaffPosition(e.target.value)}>
          <option value="">Chọn vị trí</option>
          {positions.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </label>
      <label className="field">
        <span className="field__label">Số người cần</span>
        <input className="input tabular" type="number" min={0} value={staffCount} onChange={(e) => setStaffCount(Number(e.target.value))} />
      </label>
    </Drawer>

    <Drawer
      open={patternForm}
      onClose={() => setPatternForm(false)}
      title="Chu kỳ ca theo khoảng"
      subtitle="Gán mẫu xoay ca cho khoảng thời gian"
      footer={
        <>
          <button type="button" className="btn btn--secondary" onClick={() => setPatternForm(false)}>Đóng</button>
          <button type="button" className="btn btn--primary" disabled={busy || !rotationId || !staffStart || !staffEnd} onClick={savePattern}>Lưu chu kỳ</button>
        </>
      }
    >
      <label className="field">
        <span className="field__label">Từ ngày</span>
        <input className="input tabular" type="date" value={staffStart} onChange={(e) => setStaffStart(e.target.value)} />
      </label>
      <label className="field">
        <span className="field__label">Đến ngày</span>
        <input className="input tabular" type="date" value={staffEnd} onChange={(e) => setStaffEnd(e.target.value)} />
      </label>
      <label className="field">
        <span className="field__label">Chu kỳ</span>
        <select className="select" value={rotationId} onChange={(e) => setRotationId(e.target.value)}>
          <option value="">Chọn chu kỳ</option>
          {rotations.map((r) => <option key={r.id} value={r.id}>{r.name} · {r.cycle_days} ngày</option>)}
        </select>
      </label>
      <label className="field">
        <span className="field__label">Ca áp dụng</span>
        <select className="select" value={patternTemplate} onChange={(e) => setPatternTemplate(e.target.value)}>
          <option value="">Tất cả ca</option>
          {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
      </label>
    </Drawer>

    <style jsx>{`.annual-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px}.annual-grid .panel{padding:16px}.annual-grid h2{font-size:15.5px;font-weight:600;margin:0 0 12px;color:var(--text)}.annual-month{display:grid;grid-template-columns:repeat(7,1fr);gap:4px}.annual-weekday{text-align:center;font-size:11px;font-weight:600;color:var(--text-3);padding:3px 0}.annual-day{min-height:34px;border:1px solid var(--hairline);background:var(--surface);border-radius:var(--r-chip);display:flex;justify-content:space-between;align-items:center;padding:4px 5px;cursor:pointer;transition:border-color 0.15s,background-color 0.15s}.annual-day:hover{border-color:var(--primary)}.annual-day small{font-size:9.5px;font-weight:600;opacity:0.75}.annual-day--work{background:var(--ok-bg);color:var(--ok);border-color:rgba(22,163,74,0.18)}.annual-day--off{background:var(--surface-muted);color:var(--text-3)}@media(max-width:1000px){.annual-grid{grid-template-columns:repeat(2,1fr)}}@media(max-width:650px){.annual-grid{grid-template-columns:1fr}}`}</style>
  </>;
}
