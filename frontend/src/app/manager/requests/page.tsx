"use client";

import React, { Suspense, useEffect, useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { api, type OvertimeRegistration, type TransferProposal } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { hasPermission } from "@/lib/rbac";
import { Badge, EmptyPanel, ErrorPanel, LoadingPanel, Segmented } from "@/components/ui";
import { addDays, fmtDateTime, fmtMinutes, weekStartOf } from "@/lib/time";
import type { Employee, Position, Shift, ShiftSwap } from "@/lib/types";
import { LeaveRequestsTab } from "./_components/LeaveRequestsTab";

type Tab = "leave" | "overtime" | "transfer" | "swap";
type StatusFilter = "ALL" | "PENDING" | "APPROVED" | "REJECTED";
const statusFilters: Array<{ value: StatusFilter; label: string }> = [
  { value: "ALL", label: "Tất cả" },
  { value: "PENDING", label: "Chờ duyệt" },
  { value: "APPROVED", label: "Đã duyệt" },
  { value: "REJECTED", label: "Từ chối" },
];
const matchesStatus = (status: string, filter: StatusFilter) =>
  filter === "ALL" ||
  status === filter ||
  (filter === "PENDING" && ["EXCEPTION", "PENDING_APPROVAL", "PENDING_PEER", "OPEN"].includes(status));

function WorkforceRequestsContent() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { user } = useAuth();
  const canDecideOt = hasPermission(user, "overtime.decide");
  const canReadTransfer = hasPermission(user, "transfer.read");
  const canDecideTransfer = hasPermission(user, "transfer.decide");
  const canProposeTransfer = hasPermission(user, "transfer.propose");
  const canReadSwap = hasPermission(user, "swap.read");
  const canDecideSwap = hasPermission(user, "swap.decide");

  const tabs = useMemo(() => {
    const items: Array<[Tab, string]> = [];
    if (hasPermission(user, "leave.read")) items.push(["leave", "Nghỉ phép"]);
    if (canDecideOt) items.push(["overtime", "Tăng ca"]);
    if (canReadTransfer) items.push(["transfer", "Điều chuyển"]);
    if (canReadSwap) items.push(["swap", "Đổi ca"]);
    return items;
  }, [user, canDecideOt, canReadTransfer, canReadSwap]);

  const urlTab = searchParams.get("tab") as Tab | null;
  const [tab, setTab] = useState<Tab>(() => {
    if (urlTab && tabs.some(([key]) => key === urlTab)) return urlTab;
    return tabs[0]?.[0] ?? "leave";
  });
  const [ot, setOt] = useState<OvertimeRegistration[]>([]);
  const [transfers, setTransfers] = useState<TransferProposal[]>([]);
  const [swaps, setSwaps] = useState<ShiftSwap[]>([]);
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
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("ALL");
  const [selectedIds, setSelectedIds] = useState({ overtime: "", transfer: "", swap: "" });

  useEffect(() => {
    if (urlTab && tabs.some(([key]) => key === urlTab)) {
      setTab(urlTab);
    } else if (tabs.length > 0 && !tabs.some(([key]) => key === tab)) {
      setTab(tabs[0][0]);
    }
  }, [urlTab, tabs, tab]);

  const handleTabChange = (nextTab: Tab) => {
    setTab(nextTab);
    const nextParams = new URLSearchParams(searchParams.toString());
    nextParams.set("tab", nextTab);
    if (nextTab !== "leave") {
      nextParams.delete("id");
    }
    router.replace(`${pathname}?${nextParams.toString()}`, { scroll: false });
  };

  useEffect(() => {
    let alive = true;
    Promise.all([api.employees(), api.positions()])
      .then(([e, p]) => {
        if (!alive) return;
        setEmployees(e.items);
        setPositions(p.items);
      })
      .catch((e) => {
        if (alive) setError((e as Error).message);
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!canProposeTransfer) return;
    let alive = true;
    api
      .shifts(proposalWeek)
      .then((result) => {
        if (alive) setProposalShifts(result.items);
      })
      .catch((e) => {
        if (alive) setError((e as Error).message);
      });
    return () => {
      alive = false;
    };
  }, [canProposeTransfer, proposalWeek]);

  useEffect(() => {
    if (tab === "leave") return;
    let active = true;
    setLoading(true);
    setError("");
    const request =
      tab === "overtime"
        ? api.overtimeRegistrations()
        : tab === "transfer"
          ? api.transferProposals()
          : api.shiftSwaps();
    request
      .then((rows) => {
        if (!active) return;
        if (tab === "overtime") setOt(rows as OvertimeRegistration[]);
        else if (tab === "transfer") setTransfers(rows as TransferProposal[]);
        else setSwaps(rows as ShiftSwap[]);
      })
      .catch((e) => active && setError((e as Error).message))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [tab]);

  const decideOt = async (id: string, approved: boolean) => {
    if (busy) return;
    setBusy(id);
    setError("");
    try {
      const row = await api.decideOvertimeRegistration(id, approved);
      setOt((current) => current.map((item) => (item.id === id ? row : item)));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  };

  const decideTransfer = async (id: string, approved: boolean) => {
    if (busy) return;
    setBusy(id);
    setError("");
    try {
      const row = await api.decideTransferProposal(id, approved);
      setTransfers((current) => current.map((item) => (item.id === id ? row : item)));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  };

  const decideSwap = async (id: string, approved: boolean) => {
    if (busy) return;
    setBusy(id);
    setError("");
    try {
      const row = await api.decideShiftSwap(id, approved);
      setSwaps((current) => current.map((item) => (item.id === id ? row : item)));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  };

  const createProposal = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!proposalEmployee || !proposalShift || !proposalPosition) return;
    if (busy) return;
    setBusy("create-transfer");
    setError("");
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
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  };

  const employeeName = (id: string) => employees.find((item) => item.id === id)?.name ?? "Nhân viên";
  const positionName = (id: string) => positions.find((item) => item.id === id)?.name ?? "Vị trí";

  const filteredOt = ot.filter((item) => matchesStatus(item.status, statusFilter));
  const filteredTransfers = transfers.filter((item) => matchesStatus(item.status, statusFilter));
  const filteredSwaps = swaps.filter((item) => matchesStatus(item.status, statusFilter));
  const selectedOt = filteredOt.find((item) => item.id === selectedIds.overtime) ?? filteredOt[0];
  const selectedTransfer = filteredTransfers.find((item) => item.id === selectedIds.transfer) ?? filteredTransfers[0];
  const selectedSwap = filteredSwaps.find((item) => item.id === selectedIds.swap) ?? filteredSwaps[0];
  const selected = tab === "overtime" ? selectedOt : tab === "transfer" ? selectedTransfer : selectedSwap;
  const selectedEmployeeId =
    tab === "swap"
      ? selectedSwap?.requester_employee_id
      : (selected as OvertimeRegistration | TransferProposal | undefined)?.employee_id;
  const selectedEmployee = employees.find((item) => item.id === selectedEmployeeId);
  const rows = tab === "overtime" ? ot : tab === "transfer" ? transfers : swaps;
  const visibleCount = tab === "overtime" ? filteredOt.length : tab === "transfer" ? filteredTransfers.length : filteredSwaps.length;
  const canDecideSelected =
    tab === "overtime"
      ? canDecideOt && !!selectedOt && ["PENDING", "EXCEPTION"].includes(selectedOt.status)
      : tab === "transfer"
        ? canDecideTransfer && selectedTransfer?.status === "PENDING"
        : canDecideSwap && selectedSwap?.status === "PENDING_APPROVAL";
  const shiftLabel = (id: string) => {
    const shift = proposalShifts.find((item) => item.id === id);
    return shift ? `${shift.code} · ${fmtDateTime(shift.starts_at)} · ${fmtDateTime(shift.ends_at)}` : id;
  };

  const statusBadge = (status: string) => {
    if (status === "APPROVED") return <Badge tone="ok">Đã duyệt</Badge>;
    if (status === "REJECTED") return <Badge tone="danger">Từ chối</Badge>;
    if (status === "EXCEPTION") return <Badge tone="warn">Ngoại lệ sau hạn</Badge>;
    if (status === "CANCELLED") return <Badge tone="neutral">Đã hủy</Badge>;
    if (status === "PENDING" || status === "PENDING_APPROVAL") return <Badge tone="accent">Chờ duyệt</Badge>;
    if (status === "PENDING_PEER") return <Badge tone="warn">Chờ đồng nghiệp</Badge>;
    if (status === "OPEN") return <Badge tone="accent">Đang mở nhận</Badge>;
    return <Badge tone="neutral">{status}</Badge>;
  };

  return (
    <>
      {tabs.length > 1 && (
        <nav aria-label="Loại yêu cầu" style={{ display: "flex", alignItems: "center" }}>
          <Segmented
            value={tab}
            onChange={handleTabChange}
            options={tabs.map(([key, label]) => ({ value: key, label }))}
          />
        </nav>
      )}
      {tab === "leave" ? (
        <LeaveRequestsTab />
      ) : (
        <>
          <div className="page-head">
            <div>
              <div className="page-eyebrow">Yêu cầu nhân sự</div>
              <h1 className="page-title">
                {tab === "overtime" ? "Đăng ký tăng ca" : tab === "transfer" ? "Đề xuất điều chuyển" : "Yêu cầu đổi / nhượng ca"}
              </h1>
            </div>
          </div>
          {tab === "transfer" && canProposeTransfer && (
            <form className="panel" onSubmit={createProposal} style={{ padding: 18, marginBottom: 18, display: "grid", gap: 12 }}>
              <h2 className="panel-title">Gửi đề xuất hỗ trợ</h2>
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <button type="button" className="btn btn--secondary btn--sm" onClick={() => setProposalWeek(addDays(proposalWeek, -7))}>
                  Tuần trước
                </button>
                <strong className="tabular">{proposalWeek}</strong>
                <button type="button" className="btn btn--secondary btn--sm" onClick={() => setProposalWeek(addDays(proposalWeek, 7))}>
                  Tuần sau
                </button>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))", gap: 10 }}>
                <label className="field">
                  <span className="field__label">Nhân viên trong tổ</span>
                  <select className="select" required value={proposalEmployee} onChange={(e) => setProposalEmployee(e.target.value)}>
                    <option value="">Chọn nhân viên</option>
                    {employees
                      .filter((e) => e.active)
                      .map((e) => (
                        <option key={e.id} value={e.id}>
                          {e.name} · {e.code}
                        </option>
                      ))}
                  </select>
                </label>
                <label className="field">
                  <span className="field__label">Ca cần hỗ trợ</span>
                  <select className="select" required value={proposalShift} onChange={(e) => setProposalShift(e.target.value)}>
                    <option value="">Chọn ca</option>
                    {proposalShifts.map((s) => (
                      <option key={s.id} value={s.id}>
                        {fmtDateTime(s.starts_at)} · {s.code}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span className="field__label">Vị trí</span>
                  <select className="select" required value={proposalPosition} onChange={(e) => setProposalPosition(e.target.value)}>
                    <option value="">Chọn vị trí</option>
                    {positions.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span className="field__label">Đoạn ca</span>
                  <select className="select" value={proposalSegment} onChange={(e) => setProposalSegment(e.target.value)}>
                    <option value="">Cả ca</option>
                    <option value="1">Đoạn 1</option>
                    <option value="2">Đoạn 2</option>
                  </select>
                </label>
                <label className="field">
                  <span className="field__label">Ca nguồn (nếu có)</span>
                  <select className="select" value={proposalSource} onChange={(e) => setProposalSource(e.target.value)}>
                    <option value="">Không rút từ ca khác</option>
                    {proposalShifts
                      .filter((s) => s.id !== proposalShift)
                      .map((s) => (
                        <option key={s.id} value={s.id}>
                          {fmtDateTime(s.starts_at)} · {s.code}
                        </option>
                      ))}
                  </select>
                </label>
              </div>
              <label className="field">
                <span className="field__label">Lý do</span>
                <textarea className="textarea" maxLength={500} value={proposalReason} onChange={(e) => setProposalReason(e.target.value)} />
              </label>
              <div>
                <button className="btn btn--primary" type="submit" disabled={Boolean(busy) || !proposalEmployee || !proposalShift || !proposalPosition}>
                  Gửi đề xuất
                </button>
              </div>
            </form>
          )}
          {error && <ErrorPanel message={error} />}
          <nav className="request-filters" aria-label="Lọc trạng thái yêu cầu">
            {statusFilters.map(({ value, label }) => (
              <button
                key={value}
                type="button"
                aria-pressed={statusFilter === value}
                className={`btn btn--sm ${statusFilter === value ? "btn--primary" : "btn--secondary"}`}
                onClick={() => setStatusFilter(value)}
              >
                {label}
                <span className="tabular">{rows.filter((item) => matchesStatus(item.status, value)).length}</span>
              </button>
            ))}
          </nav>
          {loading ? (
            <LoadingPanel rows={4} />
          ) : !visibleCount ? (
            <EmptyPanel
              title={rows.length ? "Không có yêu cầu khớp trạng thái" : "Chưa có yêu cầu"}
              description={rows.length ? "Chọn trạng thái khác để xem yêu cầu." : "Các yêu cầu mới sẽ xuất hiện tại đây."}
            />
          ) : (
            <div className="request-queue">
              <section className="panel" aria-label="Danh sách yêu cầu">
                <div className="panel-head">
                  <h2 className="panel-title">
                    Yêu cầu <span className="tabular">({visibleCount})</span>
                  </h2>
                </div>
                <div className="request-list-scroll">
                  {tab === "overtime"
                    ? filteredOt.map((item) => (
                        <button
                          type="button"
                          key={item.id}
                          className={`request-row ${selectedOt?.id === item.id ? "is-selected" : ""}`}
                          aria-pressed={selectedOt?.id === item.id}
                          aria-controls="request-inspector"
                          onClick={() => setSelectedIds((current) => ({ ...current, overtime: item.id }))}
                        >
                          <span className="request-row-head">
                            <strong>{employeeName(item.employee_id)}</strong>
                            {statusBadge(item.status)}
                          </span>
                          <span className="tabular">{fmtDateTime(item.start_at)}</span>
                          <span>
                            Đoạn {item.segment_no} · {positionName(item.position_id)}
                          </span>
                        </button>
                      ))
                    : tab === "transfer"
                      ? filteredTransfers.map((item) => (
                          <button
                            type="button"
                            key={item.id}
                            className={`request-row ${selectedTransfer?.id === item.id ? "is-selected" : ""}`}
                            aria-pressed={selectedTransfer?.id === item.id}
                            aria-controls="request-inspector"
                            onClick={() => setSelectedIds((current) => ({ ...current, transfer: item.id }))}
                          >
                            <span className="request-row-head">
                              <strong>{employeeName(item.employee_id)}</strong>
                              {statusBadge(item.status)}
                            </span>
                            <span className="tabular">{item.target_start_at ? fmtDateTime(item.target_start_at) : "Ca đã thay đổi"}</span>
                            <span>{positionName(item.position_id)}</span>
                          </button>
                        ))
                      : filteredSwaps.map((item) => (
                          <button
                            type="button"
                            key={item.id}
                            className={`request-row ${selectedSwap?.id === item.id ? "is-selected" : ""}`}
                            aria-pressed={selectedSwap?.id === item.id}
                            aria-controls="request-inspector"
                            onClick={() => setSelectedIds((current) => ({ ...current, swap: item.id }))}
                          >
                            <span className="request-row-head">
                              <strong>
                                {item.requester_employee_name ?? employeeName(item.requester_employee_id)} → {item.target_employee_name ?? "(Mở)"}
                              </strong>
                              {statusBadge(item.status)}
                            </span>
                            <span className="tabular">{item.shift_start_at ? fmtDateTime(item.shift_start_at) : item.week_start}</span>
                            <span>
                              {item.position_name ?? positionName(item.position_id)} · {item.mode === "DIRECT" ? "1-1" : "Mở"}
                              {item.target_overtime_minutes > 0 ? ` · +${fmtMinutes(item.target_overtime_minutes)} OT` : ""}
                            </span>
                          </button>
                        ))}
                </div>
              </section>
              {selected && (
                <section className="panel request-inspector" id="request-inspector" aria-labelledby="request-inspector-title" aria-busy={busy === selected.id}>
                  <div className="panel-head">
                    <div>
                      <h2 className="panel-title" id="request-inspector-title">
                        Chi tiết yêu cầu
                      </h2>
                      <p className="panel-sub">
                        {tab === "overtime" ? "Đăng ký tăng ca" : tab === "transfer" ? "Đề xuất điều chuyển" : "Đổi / Nhượng ca ngang hàng"}
                      </p>
                    </div>
                    {statusBadge(selected.status)}
                  </div>
                  <div className="panel-body">
                    <h3 className="request-employee">
                      {tab === "swap" && selectedSwap
                        ? `${selectedSwap.requester_employee_name ?? employeeName(selectedSwap.requester_employee_id)} → ${selectedSwap.target_employee_name ?? "(Đang mở nhận)"}`
                        : employeeName(selectedEmployeeId ?? "")}
                    </h3>
                    <dl className="request-details">
                      <div>
                        <dt>Mã nhân viên</dt>
                        <dd className="tabular">{selectedEmployee?.code ?? selectedEmployeeId ?? "Chưa có thông tin"}</dd>
                      </div>
                      <div>
                        <dt>Email</dt>
                        <dd>{selectedEmployee?.email || "Chưa có thông tin"}</dd>
                      </div>
                      <div>
                        <dt>Tổ nhân viên (ID)</dt>
                        <dd className="tabular">{selectedEmployee?.team_id || "Chưa có thông tin"}</dd>
                      </div>
                      <div>
                        <dt>Tình trạng nhân viên</dt>
                        <dd>{selectedEmployee ? (selectedEmployee.active ? "Đang hoạt động" : "Ngừng hoạt động") : "Chưa có thông tin"}</dd>
                      </div>
                      <div>
                        <dt>Vị trí</dt>
                        <dd>{positionName(selected.position_id)}</dd>
                      </div>
                      {tab === "overtime" && selectedOt && (
                        <>
                          <div>
                            <dt>Ca tăng ca</dt>
                            <dd>{shiftLabel(selectedOt.shift_id)}</dd>
                          </div>
                          <div>
                            <dt>Đoạn ca</dt>
                            <dd className="tabular">Đoạn {selectedOt.segment_no}</dd>
                          </div>
                          <div>
                            <dt>Bắt đầu</dt>
                            <dd className="tabular">{fmtDateTime(selectedOt.start_at)}</dd>
                          </div>
                          <div>
                            <dt>Kết thúc</dt>
                            <dd className="tabular">{fmtDateTime(selectedOt.end_at)}</dd>
                          </div>
                          <div>
                            <dt>Tuần đăng ký</dt>
                            <dd className="tabular">{selectedOt.week_start}</dd>
                          </div>
                          <div className="request-detail-wide">
                            <dt>Lý do đăng ký</dt>
                            <dd>Chưa có thông tin trong yêu cầu.</dd>
                          </div>
                          <div className="request-detail-wide">
                            <dt>Ghi chú xử lý</dt>
                            <dd>{selectedOt.review_note || "Chưa có ghi chú"}</dd>
                          </div>
                        </>
                      )}
                      {tab === "transfer" && selectedTransfer && (
                        <>
                          <div>
                            <dt>Ca cần hỗ trợ</dt>
                            <dd>{shiftLabel(selectedTransfer.target_shift_id)}</dd>
                          </div>
                          <div>
                            <dt>Thời gian ca đích</dt>
                            <dd className="tabular">{selectedTransfer.target_start_at ? fmtDateTime(selectedTransfer.target_start_at) : "Ca đã thay đổi"}</dd>
                          </div>
                          <div>
                            <dt>Ca nguồn</dt>
                            <dd>{selectedTransfer.source_shift_id ? shiftLabel(selectedTransfer.source_shift_id) : "Không rút từ ca khác"}</dd>
                          </div>
                          <div>
                            <dt>Đoạn ca</dt>
                            <dd>Chưa có thông tin trong yêu cầu.</dd>
                          </div>
                          <div>
                            <dt>Tổ đề xuất (ID)</dt>
                            <dd className="tabular">{selectedTransfer.team_id}</dd>
                          </div>
                          <div>
                            <dt>Ngày gửi</dt>
                            <dd className="tabular">{fmtDateTime(selectedTransfer.created_at)}</dd>
                          </div>
                          <div className="request-detail-wide">
                            <dt>Lý do</dt>
                            <dd>{selectedTransfer.reason || "Không có lý do kèm theo"}</dd>
                          </div>
                        </>
                      )}
                      {tab === "swap" && selectedSwap && (
                        <>
                          <div>
                            <dt>Chế độ</dt>
                            <dd>{selectedSwap.mode === "DIRECT" ? "Đổi trực tiếp 1-1" : "Nhượng ca mở"}</dd>
                          </div>
                          <div>
                            <dt>Người nhận ca</dt>
                            <dd>{selectedSwap.target_employee_name ?? "Chưa có người nhận"}</dd>
                          </div>
                          <div>
                            <dt>Thời gian ca</dt>
                            <dd className="tabular">{selectedSwap.shift_start_at ? fmtDateTime(selectedSwap.shift_start_at) : selectedSwap.week_start}</dd>
                          </div>
                          <div>
                            <dt>Phát sinh OT người nhận</dt>
                            <dd>
                              {selectedSwap.target_overtime_minutes > 0 ? (
                                <Badge tone="warn">+{fmtMinutes(selectedSwap.target_overtime_minutes)} OT (đã đồng ý BR07)</Badge>
                              ) : (
                                "Không phát sinh OT"
                              )}
                            </dd>
                          </div>
                          <div>
                            <dt>Tuần lịch</dt>
                            <dd className="tabular">{selectedSwap.week_start}</dd>
                          </div>
                          <div>
                            <dt>Ngày gửi</dt>
                            <dd className="tabular">{fmtDateTime(selectedSwap.created_at)}</dd>
                          </div>
                          <div className="request-detail-wide">
                            <dt>Lý do</dt>
                            <dd>{selectedSwap.reason || "Không có lý do kèm theo"}</dd>
                          </div>
                          {selectedSwap.resulting_version_id && (
                            <div className="request-detail-wide">
                              <dt>Phiên bản lịch công bố mới</dt>
                              <dd className="tabular">{selectedSwap.resulting_version_id}</dd>
                            </div>
                          )}
                        </>
                      )}
                      <div className="request-detail-wide">
                        <dt>Mã yêu cầu</dt>
                        <dd className="tabular">{selected.id}</dd>
                      </div>
                    </dl>
                    {canDecideSelected && (
                      <div className="request-actions">
                        <button
                          type="button"
                          className="btn btn--primary"
                          disabled={Boolean(busy)}
                          onClick={() =>
                            tab === "overtime" ? decideOt(selected.id, true) : tab === "transfer" ? decideTransfer(selected.id, true) : decideSwap(selected.id, true)
                          }
                        >
                          {busy === selected.id ? "Đang xử lý…" : tab === "swap" ? "Duyệt & Công bố bản mới" : "Chấp nhận"}
                        </button>
                        <button
                          type="button"
                          className="btn btn--danger"
                          disabled={Boolean(busy)}
                          onClick={() =>
                            tab === "overtime" ? decideOt(selected.id, false) : tab === "transfer" ? decideTransfer(selected.id, false) : decideSwap(selected.id, false)
                          }
                        >
                          Từ chối
                        </button>
                      </div>
                    )}
                  </div>
                </section>
              )}
            </div>
          )}
        </>
      )}
      <style jsx>{`
        .request-filters{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:16px}
        .request-filters button{border-radius:var(--r-pill);gap:8px}
        .request-queue{display:grid;grid-template-columns:minmax(260px,0.85fr) minmax(0,1.6fr);gap:18px;align-items:start}
        .request-list-scroll{max-height:65vh;overflow-y:auto}
        .request-row{display:flex;flex-direction:column;gap:6px;width:100%;padding:16px;text-align:left;border:0;border-bottom:1px solid var(--hairline);border-left:3px solid transparent;background:var(--surface);color:var(--text-2);font:inherit;font-size:12px;cursor:pointer;transition:background-color .15s}
        .request-row:hover{background:var(--hover)}
        .request-row.is-selected{background:var(--primary-tint);border-left-color:var(--primary)}
        .request-row:focus-visible{outline:2px solid var(--primary);outline-offset:-3px}
        .request-row-head{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap}
        .request-row-head strong{font-size:14px;color:var(--text)}
        .request-inspector .panel-head{flex-wrap:wrap;gap:10px}
        .request-employee{font-size:20px;margin-bottom:18px}
        .request-details{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:18px}
        .request-details dt{font-size:12px;color:var(--text-3);margin-bottom:4px}
        .request-details dd{font-size:13px;overflow-wrap:anywhere;white-space:pre-wrap}
        .request-detail-wide{grid-column:1/-1}
        .request-actions{display:flex;flex-wrap:wrap;gap:8px;border-top:1px solid var(--hairline);padding-top:18px;margin-top:20px}
        @media(max-width:767px){.request-queue{grid-template-columns:minmax(0,1fr)}.request-list-scroll{max-height:340px}.request-details{grid-template-columns:minmax(0,1fr)}}
      `}</style>
    </>
  );
}

export default function WorkforceRequestsPage() {
  return (
    <Suspense fallback={<LoadingPanel rows={5} />}>
      <WorkforceRequestsContent />
    </Suspense>
  );
}
