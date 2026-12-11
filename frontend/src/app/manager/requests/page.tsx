"use client";

import { useEffect, useMemo, useState } from "react";
import LeavePage from "@/app/manager/leave/page";
import { api, type OvertimeRegistration, type TransferProposal } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { hasPermission } from "@/lib/rbac";
import { ErrorPanel, LoadingPanel } from "@/components/ui";
import { addDays, weekStartOf } from "@/lib/time";
import type { Employee, Position, Shift } from "@/lib/types";

type Tab = "leave" | "overtime" | "transfer";

export default function WorkforceRequestsPage() {
  const { user } = useAuth();
  const canDecideOt = hasPermission(user, "overtime.decide");
  const canReadTransfer = hasPermission(user, "transfer.read");
  const canDecideTransfer = hasPermission(user, "transfer.decide");
  const canProposeTransfer = hasPermission(user, "transfer.propose");

  const tabs = useMemo(() => {
    const items: Array<[Tab, string]> = [];
    if (hasPermission(user, "leave.read")) items.push(["leave", "Nghỉ phép"]);
    if (canDecideOt) items.push(["overtime", "Tăng ca"]);
    if (canReadTransfer) items.push(["transfer", "Điều chuyển"]);
    return items;
  }, [user, canDecideOt, canReadTransfer]);

  const [tab, setTab] = useState<Tab>(() => tabs[0]?.[0] ?? "leave");
  const [ot, setOt] = useState<OvertimeRegistration[]>([]);
  const [transfers, setTransfers] = useState<TransferProposal[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [positions, setPositions] = useState<Position[]>([]);
  const [proposalWeek, setProposalWeek] = useState(() => weekStartOf(new Date()));
  const [proposalShifts, setProposalShifts] = useState<Shift[]>([]);
  const [proposalEmployee, setProposalEmployee] = useState("");
  const [proposalShift, setProposalShift] = useState("");
  const [proposalSource, setProposalSource] = useState("");
  const [proposalPosition, setProposalPosition] = useState("");
  const [proposalSegment, setProposalSegment] = useState("");
  const [proposalReason, setProposalReason] = useState("");
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (tabs.length > 0 && !tabs.some(([key]) => key === tab)) {
      setTab(tabs[0][0]);
    }
  }, [tabs, tab]);

  useEffect(() => {
    Promise.all([api.employees(), api.positions()]).then(([e, p]) => { setEmployees(e.items); setPositions(p.items); })
      .catch((e) => setError((e as Error).message));
  }, []);

  useEffect(() => {
    if (!canProposeTransfer) return;
    api.shifts(proposalWeek).then((result) => setProposalShifts(result.items))
      .catch((e) => setError((e as Error).message));
  }, [canProposeTransfer, proposalWeek]);

  useEffect(() => {
    if (tab === "leave") return;
    let active = true;
    setLoading(true); setError("");
    const request = tab === "overtime" ? api.overtimeRegistrations() : api.transferProposals();
    request.then((rows) => { if (active) { if (tab === "overtime") setOt(rows as OvertimeRegistration[]); else setTransfers(rows as TransferProposal[]); } })
      .catch((e) => active && setError((e as Error).message))
      .finally(() => active && setLoading(false));
    return () => { active = false; };
  }, [tab]);

  const decideOt = async (id: string, approved: boolean) => {
    setBusy(id); setError("");
    try { const row = await api.decideOvertimeRegistration(id, approved); setOt((current) => current.map((item) => item.id === id ? row : item)); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(""); }
  };

  const decideTransfer = async (id: string, approved: boolean) => {
    setBusy(id); setError("");
    try { const row = await api.decideTransferProposal(id, approved); setTransfers((current) => current.map((item) => item.id === id ? row : item)); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(""); }
  };

  const createProposal = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!proposalEmployee || !proposalShift || !proposalPosition) return;
    setBusy("create-transfer"); setError("");
    try {
      const row = await api.createTransferProposal({
        employee_id: proposalEmployee,
        target_shift_id: proposalShift,
        source_shift_id: proposalSource || null,
        position_id: proposalPosition,
        segment_no: proposalSegment ? Number(proposalSegment) : null,
        reason: proposalReason.trim() || undefined,
      });
      setTransfers((current) => [row, ...current]);
      setProposalReason("");
      setProposalSource("");
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(""); }
  };

  const employeeName = (id: string) => employees.find((item) => item.id === id)?.name ?? "Nhân viên";
  const positionName = (id: string) => positions.find((item) => item.id === id)?.name ?? "Vị trí";

  const showActionCol = tab === "overtime" ? canDecideOt : canDecideTransfer;

  return <>
    {tabs.length > 1 && <nav className="requests-tabs" aria-label="Loại yêu cầu">{tabs.map(([key, label]) => <button key={key} className={tab === key ? "active" : ""} aria-current={tab === key ? "page" : undefined} onClick={() => setTab(key)}>{label}</button>)}</nav>}
    {tab === "leave" ? <LeavePage /> : <>
      <div className="page-head"><div><div className="page-eyebrow">Yêu cầu nhân sự</div><h1 className="page-title">{tab === "overtime" ? "Đăng ký tăng ca" : "Đề xuất điều chuyển"}</h1></div></div>
      {tab === "transfer" && canProposeTransfer && <form className="panel" onSubmit={createProposal} style={{ padding: 18, marginBottom: 18, display: "grid", gap: 12 }}>
        <h2 className="panel-title">Gửi đề xuất hỗ trợ</h2>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}><button type="button" className="btn btn--secondary btn--sm" onClick={() => setProposalWeek(addDays(proposalWeek, -7))}>Tuần trước</button><strong>{proposalWeek}</strong><button type="button" className="btn btn--secondary btn--sm" onClick={() => setProposalWeek(addDays(proposalWeek, 7))}>Tuần sau</button></div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))", gap: 10 }}>
          <label className="field"><span className="field__label">Nhân viên trong tổ</span><select className="select" required value={proposalEmployee} onChange={(e) => setProposalEmployee(e.target.value)}><option value="">Chọn nhân viên</option>{employees.filter((e) => e.active).map((e) => <option key={e.id} value={e.id}>{e.name} · {e.code}</option>)}</select></label>
          <label className="field"><span className="field__label">Ca cần hỗ trợ</span><select className="select" required value={proposalShift} onChange={(e) => setProposalShift(e.target.value)}><option value="">Chọn ca</option>{proposalShifts.map((s) => <option key={s.id} value={s.id}>{new Date(s.starts_at).toLocaleString("vi-VN")} · {s.code}</option>)}</select></label>
          <label className="field"><span className="field__label">Vị trí</span><select className="select" required value={proposalPosition} onChange={(e) => setProposalPosition(e.target.value)}><option value="">Chọn vị trí</option>{positions.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
          <label className="field"><span className="field__label">Đoạn ca</span><select className="select" value={proposalSegment} onChange={(e) => setProposalSegment(e.target.value)}><option value="">Cả ca</option><option value="1">Đoạn 1</option><option value="2">Đoạn 2</option></select></label>
          <label className="field"><span className="field__label">Ca nguồn (nếu có)</span><select className="select" value={proposalSource} onChange={(e) => setProposalSource(e.target.value)}><option value="">Không rút từ ca khác</option>{proposalShifts.filter((s) => s.id !== proposalShift).map((s) => <option key={s.id} value={s.id}>{new Date(s.starts_at).toLocaleString("vi-VN")} · {s.code}</option>)}</select></label>
        </div>
        <label className="field"><span className="field__label">Lý do</span><textarea className="input" maxLength={500} value={proposalReason} onChange={(e) => setProposalReason(e.target.value)} /></label>
        <div><button className="btn btn--primary" type="submit" disabled={busy === "create-transfer" || !proposalEmployee || !proposalShift || !proposalPosition}>Gửi đề xuất</button></div>
      </form>}
      {error && <ErrorPanel message={error} />}
      {loading ? <LoadingPanel rows={4} /> : <div className="panel"><table className="requests-table"><thead><tr><th>Thời điểm</th><th>Nhân viên</th><th>Ca</th><th>Trạng thái</th>{showActionCol && <th>Xử lý</th>}</tr></thead><tbody>
        {tab === "overtime" ? ot.map((item) => <tr key={item.id}><td>{new Date(item.start_at).toLocaleString("vi-VN")}</td><td>{employeeName(item.employee_id)}</td><td>Nửa {item.segment_no} · {positionName(item.position_id)}</td><td>{item.status === "EXCEPTION" ? "Ngoại lệ sau hạn" : item.status}</td>{showActionCol && <td>{["PENDING", "EXCEPTION"].includes(item.status) && <><button disabled={busy === item.id} onClick={() => decideOt(item.id, true)}>Duyệt</button><button disabled={busy === item.id} onClick={() => decideOt(item.id, false)}>Từ chối</button></>}</td>}</tr>) : transfers.map((item) => <tr key={item.id}><td>{new Date(item.created_at).toLocaleString("vi-VN")}</td><td>{employeeName(item.employee_id)}</td><td>{item.target_start_at ? new Date(item.target_start_at).toLocaleString("vi-VN") : "Ca đã thay đổi"} · {positionName(item.position_id)}</td><td>{item.status}</td>{showActionCol && <td>{item.status === "PENDING" && <><button disabled={busy === item.id} onClick={() => decideTransfer(item.id, true)}>Duyệt</button><button disabled={busy === item.id} onClick={() => decideTransfer(item.id, false)}>Từ chối</button></>}</td>}</tr>)}
      </tbody></table>{(tab === "overtime" ? ot.length : transfers.length) === 0 && <p style={{ padding: 16 }}>Không có yêu cầu nào.</p>}</div>}
    </>}
    <style jsx>{`.requests-tabs{display:flex;gap:4px;margin-bottom:18px;border-bottom:1px solid var(--border,#ddd)}.requests-tabs button{border:0;background:transparent;padding:11px 16px;cursor:pointer}.requests-tabs button.active{border-bottom:3px solid #0b58d4;color:#0b58d4;font-weight:700}.requests-table{width:100%;border-collapse:collapse}.requests-table th,.requests-table td{text-align:left;padding:12px;border-bottom:1px solid var(--border,#ddd)}.requests-table td button{margin-right:8px;cursor:pointer}`}</style>
  </>;
}
