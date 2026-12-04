"use client";

import { useEffect, useMemo, useState } from "react";
import LeavePage from "@/app/manager/leave/page";
import { api, type OvertimeRegistration, type TransferProposal } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { hasPermission } from "@/lib/rbac";
import { ErrorPanel, LoadingPanel } from "@/components/ui";
import type { Employee, Position } from "@/lib/types";

type Tab = "leave" | "overtime" | "transfer";

export default function WorkforceRequestsPage() {
  const { user } = useAuth();
  const canDecideOt = hasPermission(user, "overtime.decide");
  const canReadTransfer = hasPermission(user, "transfer.read");
  const canDecideTransfer = hasPermission(user, "transfer.decide");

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

  const employeeName = (id: string) => employees.find((item) => item.id === id)?.name ?? "Nhân viên";
  const positionName = (id: string) => positions.find((item) => item.id === id)?.name ?? "Vị trí";

  const showActionCol = tab === "overtime" ? canDecideOt : canDecideTransfer;

  return <>
    {tabs.length > 1 && <nav className="requests-tabs" aria-label="Loại yêu cầu">{tabs.map(([key, label]) => <button key={key} className={tab === key ? "active" : ""} aria-current={tab === key ? "page" : undefined} onClick={() => setTab(key)}>{label}</button>)}</nav>}
    {tab === "leave" ? <LeavePage /> : <>
      <div className="page-head"><div><div className="page-eyebrow">Yêu cầu nhân sự</div><h1 className="page-title">{tab === "overtime" ? "Đăng ký tăng ca" : "Đề xuất điều chuyển"}</h1></div></div>
      {error && <ErrorPanel message={error} />}
      {loading ? <LoadingPanel rows={4} /> : <div className="panel"><table className="requests-table"><thead><tr><th>Thời điểm</th><th>Nhân viên</th><th>Ca</th><th>Trạng thái</th>{showActionCol && <th>Xử lý</th>}</tr></thead><tbody>
        {tab === "overtime" ? ot.map((item) => <tr key={item.id}><td>{new Date(item.start_at).toLocaleString("vi-VN")}</td><td>{employeeName(item.employee_id)}</td><td>Nửa {item.segment_no} · {positionName(item.position_id)}</td><td>{item.status === "EXCEPTION" ? "Ngoại lệ sau hạn" : item.status}</td>{showActionCol && <td>{["PENDING", "EXCEPTION"].includes(item.status) && <><button disabled={busy === item.id} onClick={() => decideOt(item.id, true)}>Duyệt</button><button disabled={busy === item.id} onClick={() => decideOt(item.id, false)}>Từ chối</button></>}</td>}</tr>) : transfers.map((item) => <tr key={item.id}><td>{new Date(item.created_at).toLocaleString("vi-VN")}</td><td>{employeeName(item.employee_id)}</td><td>{item.target_start_at ? new Date(item.target_start_at).toLocaleString("vi-VN") : "Ca đã thay đổi"} · {positionName(item.position_id)}</td><td>{item.status}</td>{showActionCol && <td>{item.status === "PENDING" && <><button disabled={busy === item.id} onClick={() => decideTransfer(item.id, true)}>Duyệt</button><button disabled={busy === item.id} onClick={() => decideTransfer(item.id, false)}>Từ chối</button></>}</td>}</tr>)}
      </tbody></table>{(tab === "overtime" ? ot.length : transfers.length) === 0 && <p style={{ padding: 16 }}>Không có yêu cầu nào.</p>}</div>}
    </>}
    <style jsx>{`.requests-tabs{display:flex;gap:4px;margin-bottom:18px;border-bottom:1px solid var(--border,#ddd)}.requests-tabs button{border:0;background:transparent;padding:11px 16px;cursor:pointer}.requests-tabs button.active{border-bottom:3px solid #0b58d4;color:#0b58d4;font-weight:700}.requests-table{width:100%;border-collapse:collapse}.requests-table th,.requests-table td{text-align:left;padding:12px;border-bottom:1px solid var(--border,#ddd)}.requests-table td button{margin-right:8px;cursor:pointer}`}</style>
  </>;
}
