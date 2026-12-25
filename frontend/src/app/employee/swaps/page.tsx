"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { api, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import type { MyAssignment, ShiftSwap, SwapMode, SwapPeerCandidate } from "@/lib/types";
import { fmtDateTime, fmtMinutes } from "@/lib/time";
import { Badge, EmptyPanel, ErrorPanel, LoadingPanel, Segmented } from "@/components/ui";

const SWAP_STATUS_META: Record<string, { label: string; tone: "neutral" | "accent" | "ok" | "warn" | "danger" }> = {
  OPEN: { label: "Đang mở nhận", tone: "accent" },
  PENDING_PEER: { label: "Chờ đồng nghiệp", tone: "warn" },
  PENDING_APPROVAL: { label: "Chờ Quản lý duyệt", tone: "accent" },
  APPROVED: { label: "Đã duyệt (công bố mới)", tone: "ok" },
  REJECTED: { label: "Từ chối", tone: "danger" },
  CANCELLED: { label: "Đã hủy", tone: "neutral" },
  EXPIRED: { label: "Hết hạn", tone: "neutral" },
};

export default function EmployeeSwapsPage() {
  const { user, toast } = useAuth();
  const [swaps, setSwaps] = useState<ShiftSwap[]>([]);
  const [upcoming, setUpcoming] = useState<MyAssignment[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState("");

  // Create form state
  const [mode, setMode] = useState<SwapMode>("DIRECT");
  const [selectedAssignmentId, setSelectedAssignmentId] = useState("");
  const [peers, setPeers] = useState<SwapPeerCandidate[]>([]);
  const [loadingPeers, setLoadingPeers] = useState(false);
  const [peerError, setPeerError] = useState<string | null>(null);
  const [targetEmployeeId, setTargetEmployeeId] = useState("");
  const [reason, setReason] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [swapRows, up] = await Promise.all([api.shiftSwaps(), api.myUpcoming()]);
      setSwaps(swapRows);
      // Deduplicate full-shift segments by shift+position so employee picks 1 shift cleanly
      const seen = new Set<string>();
      const dedup: MyAssignment[] = [];
      for (const item of up.items) {
        const key = `${item.shift?.id ?? item.assignment.id}:${item.position?.id ?? ""}`;
        if (!seen.has(key)) {
          seen.add(key);
          dedup.push(item);
        }
      }
      setUpcoming(dedup);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    setPeers([]);
    setTargetEmployeeId("");
    setPeerError(null);
    if (mode !== "DIRECT" || !selectedAssignmentId) {
      setLoadingPeers(false);
      return;
    }
    let active = true;
    setLoadingPeers(true);
    api
      .swapEligiblePeers(selectedAssignmentId)
      .then((rows) => {
        if (!active) return;
        setPeers(rows);
        setTargetEmployeeId(rows[0]?.employee_id ?? "");
      })
      .catch((e) => {
        if (!active) return;
        setPeers([]);
        setPeerError(e instanceof ApiError ? e.message : (e as Error).message);
      })
      .finally(() => {
        if (active) setLoadingPeers(false);
      });
    return () => {
      active = false;
    };
  }, [mode, selectedAssignmentId]);

  const myEmployeeId = user?.employee_id;
  const openBoard = useMemo(
    () => swaps.filter((s) => s.status === "OPEN" && s.requester_employee_id !== myEmployeeId),
    [swaps, myEmployeeId],
  );
  const incomingDirect = useMemo(
    () => swaps.filter((s) => s.status === "PENDING_PEER" && s.target_employee_id === myEmployeeId),
    [swaps, myEmployeeId],
  );
  const myRequests = useMemo(
    () => swaps.filter((s) => s.requester_employee_id === myEmployeeId || s.target_employee_id === myEmployeeId),
    [swaps, myEmployeeId],
  );

  const selectedPeer = peers.find((p) => p.employee_id === targetEmployeeId);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedAssignmentId || busy) return;
    if (mode === "DIRECT" && !targetEmployeeId) return;
    setBusy("create");
    try {
      const created = await api.createShiftSwap({
        requester_assignment_id: selectedAssignmentId,
        mode,
        target_employee_id: mode === "DIRECT" ? targetEmployeeId : null,
        reason: reason.trim() || undefined,
      });
      setSwaps((prev) => [created, ...prev]);
      setReason("");
      setSelectedAssignmentId("");
      setTargetEmployeeId("");
      toast(
        mode === "DIRECT"
          ? "Đã gửi lời mời đổi ca 1-1 tới đồng nghiệp."
          : "Đã đăng ca lên Bảng nhượng ca mở.",
        "success",
      );
    } catch (err) {
      toast(err instanceof ApiError ? err.message : (err as Error).message, "error");
    } finally {
      setBusy("");
    }
  };

  const handleRespond = async (swap: ShiftSwap, accept: boolean) => {
    if (busy) return;
    setBusy(swap.id);
    try {
      let acceptedOt: number | undefined;
      if (accept) {
        const preview = await api.previewShiftSwap(swap.id);
        if (!preview.eligible) {
          toast(preview.violations[0]?.message ?? "Bạn không đủ điều kiện nhận ca này.", "error");
          return;
        }
        acceptedOt = preview.target_overtime_minutes;
        if (acceptedOt > 0) {
          const ok = window.confirm(
            `Nhận ca này sẽ phát sinh +${(acceptedOt / 60).toFixed(1)} giờ OT theo BR07. Bạn xác nhận đồng ý tăng ca tự nguyện?`,
          );
          if (!ok) return;
        }
      }
      const updated = await api.respondShiftSwap(swap.id, accept, acceptedOt);
      setSwaps((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
      toast(
        accept
          ? "Đã xác nhận nhận ca. Yêu cầu đang chờ Quản lý phê duyệt."
          : "Đã từ chối lời mời đổi ca.",
        "success",
      );
    } catch (err) {
      toast(err instanceof ApiError ? err.message : (err as Error).message, "error");
    } finally {
      setBusy("");
    }
  };

  const handleCancel = async (swapId: string) => {
    if (busy) return;
    setBusy(swapId);
    try {
      const updated = await api.cancelShiftSwap(swapId);
      setSwaps((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
      toast("Đã hủy yêu cầu đổi ca.", "success");
    } catch (err) {
      toast(err instanceof ApiError ? err.message : (err as Error).message, "error");
    } finally {
      setBusy("");
    }
  };

  return (
    <div style={{ display: "grid", gap: 18 }}>
      <div className="page-head">
        <div>
          <div className="page-eyebrow">Cổng nhân viên</div>
          <h1 className="page-title">Đổi ca & Nhượng ca</h1>
          <p className="page-sub">
            Đổi ca trực tiếp 1-1 với đồng nghiệp đủ điều kiện hoặc đăng nhượng lên bảng mở (tối thiểu trước giờ vào ca 2 giờ).
          </p>
        </div>
      </div>

      {error && <ErrorPanel message={error} onRetry={load} />}

      {/* Form tạo yêu cầu */}
      <form className="panel" onSubmit={handleCreate} style={{ padding: 18, display: "grid", gap: 14 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
          <h2 className="panel-title">Tạo yêu cầu đổi / nhượng ca</h2>
          <Segmented
            value={mode}
            onChange={setMode}
            options={[
              { value: "DIRECT", label: "Đổi trực tiếp 1-1" },
              { value: "OPEN", label: "Đăng nhượng ca mở" },
            ]}
          />
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 12 }}>
          <label className="field">
            <span className="field__label">Ca đã công bố sắp tới của bạn</span>
            <select
              className="select"
              required
              value={selectedAssignmentId}
              onChange={(e) => setSelectedAssignmentId(e.target.value)}
            >
              <option value="">Chọn ca cần đổi / nhượng</option>
              {upcoming.map((item) => (
                <option key={item.assignment.id} value={item.assignment.id}>
                  {fmtDateTime(item.assignment.starts_at)} · {item.position?.name ?? "Vị trí"}
                </option>
              ))}
            </select>
          </label>

          {mode === "DIRECT" && (
            <label className="field">
              <span className="field__label">Đồng nghiệp đủ điều kiện (RuleValidator)</span>
              <select
                className="select"
                required
                disabled={!selectedAssignmentId || loadingPeers || peers.length === 0}
                value={targetEmployeeId}
                onChange={(e) => setTargetEmployeeId(e.target.value)}
              >
                <option value="">
                  {loadingPeers
                    ? "Đang tìm đồng nghiệp hợp lệ..."
                    : !selectedAssignmentId
                      ? "Chọn ca trước"
                      : peers.length === 0
                        ? "Không có đồng nghiệp hợp lệ"
                        : "Chọn đồng nghiệp"}
                </option>
                {peers.map((p) => (
                  <option key={p.employee_id} value={p.employee_id}>
                    {p.employee_name} ({p.employee_code}) · Điểm {p.score}/100
                    {p.overtime_minutes > 0 ? ` · +${fmtMinutes(p.overtime_minutes)} OT` : " · 0 OT"}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>

        {peerError && <div className="banner banner--danger">{peerError}</div>}
        {mode === "DIRECT" && selectedPeer && (
          <div className={`banner ${selectedPeer.overtime_minutes > 0 ? "banner--warn" : "banner--ok"}`}>
            <strong>{selectedPeer.employee_name}</strong> ({selectedPeer.team_name ?? "Tổ"}) · {selectedPeer.reasons.join(" · ")}
            {selectedPeer.overtime_minutes > 0
              ? ` — Lưu ý: Đồng nghiệp sẽ cần xác nhận tự nguyện +${fmtMinutes(selectedPeer.overtime_minutes)} OT (BR07).`
              : ""}
          </div>
        )}

        <label className="field">
          <span className="field__label">Lý do (tùy chọn)</span>
          <input
            className="input"
            maxLength={500}
            placeholder="Ví dụ: Có việc gia đình cần đổi ca sáng thứ Năm"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </label>

        <div>
          <button
            type="submit"
            className="btn btn--primary"
            disabled={Boolean(busy) || loadingPeers || !selectedAssignmentId || (mode === "DIRECT" && !targetEmployeeId)}
          >
            {busy === "create"
              ? "Đang gửi..."
              : mode === "DIRECT"
                ? "Gửi lời mời đổi ca 1-1"
                : "Đăng lên bảng nhượng ca mở"}
          </button>
        </div>
      </form>

      {loading ? (
        <LoadingPanel rows={4} />
      ) : (
        <>
          {/* Lời mời trực tiếp chờ bạn phản hồi */}
          {incomingDirect.length > 0 && (
            <section className="panel">
              <div className="panel-head">
                <h2 className="panel-title">Lời mời đổi ca gửi cho bạn ({incomingDirect.length})</h2>
              </div>
              {incomingDirect.map((s) => (
                <div key={s.id} className="panel-row" style={{ gap: 12 }}>
                  <div>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <strong>{s.requester_employee_name ?? "Đồng nghiệp"}</strong>
                      <Badge tone="accent">{s.position_name ?? "Vị trí"}</Badge>
                      {s.target_overtime_minutes > 0 && (
                        <Badge tone="warn">+{fmtMinutes(s.target_overtime_minutes)} OT tự nguyện</Badge>
                      )}
                    </div>
                    <div className="tabular" style={{ fontSize: 12.5, color: "var(--text-2)", marginTop: 4 }}>
                      {s.shift_start_at ? fmtDateTime(s.shift_start_at) : s.week_start}
                      {s.reason ? ` · "${s.reason}"` : ""}
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: 8 }}>
                    <button
                      type="button"
                      className="btn btn--primary btn--sm"
                      disabled={Boolean(busy)}
                      onClick={() => handleRespond(s, true)}
                    >
                      Đồng ý nhận ca
                    </button>
                    <button
                      type="button"
                      className="btn btn--secondary btn--sm"
                      disabled={Boolean(busy)}
                      onClick={() => handleRespond(s, false)}
                    >
                      Từ chối
                    </button>
                  </div>
                </div>
              ))}
            </section>
          )}

          {/* Bảng nhượng ca mở */}
          <section className="panel">
            <div className="panel-head">
              <div>
                <h2 className="panel-title">Bảng nhượng ca mở ({openBoard.length})</h2>
                <p className="panel-sub">Các ca đồng nghiệp đang nhượng — hệ thống sẽ kiểm tra lại RuleValidator khi bạn bấm nhận.</p>
              </div>
            </div>
            {openBoard.length === 0 ? (
              <EmptyPanel title="Chưa có ca mở nào" description="Khi đồng nghiệp đăng nhượng ca mở, ca sẽ xuất hiện tại đây." />
            ) : (
              openBoard.map((s) => (
                <div key={s.id} className="panel-row" style={{ gap: 12 }}>
                  <div>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <strong>{s.requester_employee_name ?? "Đồng nghiệp"}</strong>
                      <Badge tone="accent">{s.position_name ?? "Vị trí"}</Badge>
                      <Badge tone="neutral">{s.segment_no ? `Đoạn ${s.segment_no}` : "Nguyên ca"}</Badge>
                    </div>
                    <div className="tabular" style={{ fontSize: 12.5, color: "var(--text-2)", marginTop: 4 }}>
                      {s.shift_start_at ? fmtDateTime(s.shift_start_at) : s.week_start}
                      {s.reason ? ` · "${s.reason}"` : ""}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn--primary btn--sm"
                    disabled={Boolean(busy)}
                    onClick={() => handleRespond(s, true)}
                  >
                    {busy === s.id ? "Đang kiểm tra..." : "Nhận ca này"}
                  </button>
                </div>
              ))
            )}
          </section>

          {/* Lịch sử yêu cầu của tôi */}
          <section className="panel">
            <div className="panel-head">
              <h2 className="panel-title">Yêu cầu đổi ca của tôi ({myRequests.length})</h2>
            </div>
            {myRequests.length === 0 ? (
              <EmptyPanel title="Chưa có yêu cầu đổi ca" description="Bạn có thể tạo yêu cầu đổi ca 1-1 hoặc đăng nhượng ca mở ở biểu mẫu phía trên." />
            ) : (
              myRequests.map((s) => {
                const meta = SWAP_STATUS_META[s.status] ?? { label: s.status, tone: "neutral" as const };
                const canCancel =
                  s.requester_employee_id === myEmployeeId &&
                  ["OPEN", "PENDING_PEER", "PENDING_APPROVAL"].includes(s.status);
                return (
                  <div key={s.id} className="panel-row" style={{ gap: 12 }}>
                    <div>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                        <strong>
                          {s.requester_employee_name ?? "NV"} → {s.target_employee_name ?? "(Đang mở nhận)"}
                        </strong>
                        <Badge tone={meta.tone}>{meta.label}</Badge>
                        <Badge tone="neutral">{s.mode === "DIRECT" ? "1-1" : "Mở"}</Badge>
                        {s.target_overtime_minutes > 0 && (
                          <Badge tone="warn">+{fmtMinutes(s.target_overtime_minutes)} OT</Badge>
                        )}
                      </div>
                      <div className="tabular" style={{ fontSize: 12.5, color: "var(--text-2)", marginTop: 4 }}>
                        {s.shift_start_at ? fmtDateTime(s.shift_start_at) : s.week_start} · {s.position_name ?? "Vị trí"}
                        {s.review_note ? ` · Ghi chú: ${s.review_note}` : ""}
                      </div>
                    </div>
                    {canCancel && (
                      <button
                        type="button"
                        className="btn btn--secondary btn--sm"
                        disabled={Boolean(busy)}
                        onClick={() => handleCancel(s.id)}
                      >
                        Hủy
                      </button>
                    )}
                  </div>
                );
              })
            )}
          </section>
        </>
      )}
    </div>
  );
}
