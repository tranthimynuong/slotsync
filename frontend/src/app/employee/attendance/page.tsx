"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { AlertTriangle, Camera, MapPin, QrCode, RefreshCw, Send, ShieldAlert, Wifi, X } from "lucide-react";
import {
  api,
  type AttendanceAdjustment,
  type AttendanceEntry,
  type AttendanceGeofence,
  type AttendancePunchEvent,
  type GpsConsentStatus,
  type GpsSamplePayload,
  type LocationCheckResult,
  type TimesheetLine,
  type TimesheetPeriod,
} from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { addDays, fmtDateTime, fmtMinutes, fmtTime, vnIso, ymdOf } from "@/lib/time";
import { Badge, EmptyPanel, ErrorPanel, LoadingPanel } from "@/components/ui";

const PERIOD_STATUS_LABEL: Record<TimesheetPeriod["status"], string> = {
  OPEN: "Nháp",
  REVIEW: "Chờ HR duyệt",
  APPROVED: "Đã duyệt",
  LOCKED: "Đã khóa",
};

const ADJUSTMENT_STATUS_LABEL: Record<AttendanceAdjustment["status"], string> = {
  PENDING: "Chờ duyệt",
  APPROVED: "Đã duyệt",
  REJECTED: "Bị từ chối / Trả lại",
  CANCELLED: "Đã hủy",
};

const LOCATION_SAMPLE_WINDOW_MS = 10_000;
const LOCATION_MAX_AGE_MS = 15_000;
const DEVICE_ID_STORAGE_KEY = "slotsync_device_id";
const GPS_POLICY_VERSION = "2026-12-v1";
const GPS_CONSENT_TEXT =
  "Tôi đã đọc Chính sách bảo vệ dữ liệu cá nhân và đồng ý cho SlotSync thu thập, đối chiếu dữ liệu vị trí GPS (dữ liệu cá nhân nhạy cảm theo Điều 4 Nghị định 356/2025/NĐ-CP) tại thời điểm tôi bấm Chấm vào/Chấm ra nhằm xác thực sự hiện diện tại khuôn viên xưởng. Hệ thống không lưu tọa độ GPS thô mà chỉ lưu khoảng cách, sai số và mã băm một chiều (coord_hash). Tôi hiểu mình có thể rút lại sự đồng ý bất cứ lúc nào.";

function getOrCreateDeviceId(): string {
  try {
    const existing = window.localStorage.getItem(DEVICE_ID_STORAGE_KEY);
    if (existing && existing.length >= 8) return existing;
    const generated =
      typeof crypto.randomUUID === "function"
        ? `dev-${crypto.randomUUID()}`
        : `dev-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
    window.localStorage.setItem(DEVICE_ID_STORAGE_KEY, generated);
    return generated;
  } catch {
    return `dev-ephemeral-${Date.now()}`;
  }
}

interface SampledLocation {
  best: GeolocationPosition;
  samples: GpsSamplePayload[];
}

function sampleLocation(
  maxAccuracy: number,
  signal: AbortSignal,
  reportAccuracy: (accuracy: number) => void,
): Promise<SampledLocation> {
  return new Promise((resolve, reject) => {
    let best: GeolocationPosition | undefined;
    const collected: GpsSamplePayload[] = [];
    let watchId: number | undefined;
    let settled = false;
    let settleEarlyTimer: number | undefined;

    const finish = (position?: GeolocationPosition, message?: string) => {
      if (settled) return;
      settled = true;
      if (watchId !== undefined) navigator.geolocation.clearWatch(watchId);
      window.clearTimeout(timer);
      if (settleEarlyTimer !== undefined) window.clearTimeout(settleEarlyTimer);
      signal.removeEventListener("abort", cancel);
      if (position) resolve({ best: position, samples: collected.slice(-5) });
      else reject(new Error(message));
    };

    const cancel = () => finish(undefined, "Đã dừng kiểm tra vị trí.");
    const timer = window.setTimeout(() => {
      finish(
        best,
        "Trình duyệt chưa lấy được tín hiệu GPS hợp lệ. Hãy bật dịch vụ vị trí chính xác và thử lại gần khu vực thoáng hoặc kết nối Wi-Fi xưởng.",
      );
    }, LOCATION_SAMPLE_WINDOW_MS);

    signal.addEventListener("abort", cancel, { once: true });
    watchId = navigator.geolocation.watchPosition(
      (position) => {
        const { latitude, longitude, accuracy, altitude, speed } = position.coords;
        if (settled || !Number.isFinite(accuracy) || accuracy <= 0) return;
        const fixAge = Date.now() - position.timestamp;
        if (Number.isFinite(fixAge) && fixAge > LOCATION_MAX_AGE_MS && best) return;

        collected.push({
          latitude,
          longitude,
          accuracy_m: accuracy,
          timestamp_ms: Math.round(position.timestamp || Date.now()),
          altitude_m: altitude ?? null,
          speed_mps: speed ?? null,
        });

        if (!best || accuracy < best.coords.accuracy) {
          best = position;
          reportAccuracy(accuracy);
        }

        if (best.coords.accuracy <= maxAccuracy) {
          if (collected.length >= 2) {
            finish(best);
          } else if (settleEarlyTimer === undefined) {
            // Wait up to 2.5s for a second corroborating sample; finish if device emits single fix.
            settleEarlyTimer = window.setTimeout(() => finish(best), 2500);
          }
        }
      },
      (geoErr) => {
        if (geoErr.code === 1) {
          finish(undefined, "Trình duyệt chưa được cấp quyền truy cập vị trí cho trang này.");
        } else if (geoErr.code === 2 && !best) {
          finish(undefined, "Không xác định được vị trí thiết bị. Hãy kiểm tra GPS/Wi-Fi trên điện thoại.");
        } else if (geoErr.code === 3 && !best) {
          finish(undefined, "Hết thời gian chờ tín hiệu GPS. Vui lòng thử lại.");
        }
      },
      { enableHighAccuracy: true, timeout: LOCATION_SAMPLE_WINDOW_MS, maximumAge: 0 },
    );
  });
}

export default function EmployeeAttendancePage() {
  const { toast } = useAuth();
  const [periods, setPeriods] = useState<TimesheetPeriod[]>([]);
  const [selectedPeriod, setSelectedPeriod] = useState("");
  const [entries, setEntries] = useState<AttendanceEntry[]>([]);
  const [lines, setLines] = useState<TimesheetLine[]>([]);
  const [adjustments, setAdjustments] = useState<AttendanceAdjustment[]>([]);
  const [workDate, setWorkDate] = useState(() => ymdOf(new Date()));
  const [selectedEntryId, setSelectedEntryId] = useState("");
  const [reqInTime, setReqInTime] = useState("");
  const [reqOutTime, setReqOutTime] = useState("");
  const [outNextDay, setOutNextDay] = useState(false);
  const [explanationOnly, setExplanationOnly] = useState(false);
  const [reason, setReason] = useState("");
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fence, setFence] = useState<AttendanceGeofence | null>(null);
  const [punches, setPunches] = useState<AttendancePunchEvent[]>([]);
  const [punchBusy, setPunchBusy] = useState(false);
  const [locationAccuracy, setLocationAccuracy] = useState<number | null>(null);
  const [locationSampling, setLocationSampling] = useState(false);
  const [locationError, setLocationError] = useState<string | null>(null);
  const [locationCheck, setLocationCheck] = useState<LocationCheckResult | null>(null);
  const [qrToken, setQrToken] = useState("");
  const [gpsConsent, setGpsConsent] = useState<GpsConsentStatus | null>(null);
  const [consentChecked, setConsentChecked] = useState(false);
  const [consentBusy, setConsentBusy] = useState(false);
  const [scanningQr, setScanningQr] = useState(false);
  const qrVideoRef = useRef<HTMLVideoElement | null>(null);
  const qrStreamRef = useRef<MediaStream | null>(null);
  const locationRequest = useRef<AbortController | null>(null);

  const stopQrCamera = useCallback(() => {
    if (qrStreamRef.current) {
      qrStreamRef.current.getTracks().forEach((t) => t.stop());
      qrStreamRef.current = null;
    }
    setScanningQr(false);
  }, []);

  useEffect(() => () => {
    locationRequest.current?.abort();
    stopQrCamera();
  }, [stopQrCamera]);

  const startQrCamera = async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      toast("Trình duyệt chưa hỗ trợ truy cập camera; vui lòng nhập/dán mã QR cổng.", "info");
      return;
    }
    const Detector = (
      window as unknown as {
        BarcodeDetector?: new (opts: { formats: string[] }) => { detect: (src: HTMLVideoElement) => Promise<{ rawValue?: string }[]> };
      }
    ).BarcodeDetector;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
      qrStreamRef.current = stream;
      setScanningQr(true);
      const nativeDetector = Detector ? new Detector({ formats: ["qr_code"] }) : null;
      const jsQrFn = nativeDetector ? null : (await import("jsqr")).default;
      const canvas = nativeDetector ? null : document.createElement("canvas");
      const ctx = canvas ? canvas.getContext("2d", { willReadFrequently: true }) : null;

      window.setTimeout(() => {
        if (qrVideoRef.current) {
          qrVideoRef.current.srcObject = stream;
          void qrVideoRef.current.play();
        }
      }, 60);

      const poll = async () => {
        if (!qrStreamRef.current) return;
        const video = qrVideoRef.current;
        if (video && video.readyState >= 2 && video.videoWidth > 0) {
          try {
            let value = "";
            if (nativeDetector) {
              const codes = await nativeDetector.detect(video);
              value = codes[0]?.rawValue?.trim() ?? "";
            } else if (jsQrFn && canvas && ctx) {
              canvas.width = video.videoWidth;
              canvas.height = video.videoHeight;
              ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
              const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
              value = jsQrFn(img.data, img.width, img.height)?.data?.trim() ?? "";
            }
            if (value) {
              setQrToken(value);
              stopQrCamera();
              toast("Đã quét mã QR cổng thành công.", "success");
              return;
            }
          } catch {
            // ignore transient frame decode errors
          }
        }
        window.setTimeout(() => void poll(), 350);
      };
      window.setTimeout(() => void poll(), 400);
    } catch {
      stopQrCamera();
      toast("Không mở được camera. Hãy cấp quyền camera hoặc nhập mã QR thủ công.", "error");
    }
  };

  // 1. Load static catalog ONCE (periods, geofence, recent punches)
  const loadCatalog = useCallback(async () => {
    setCatalogLoading(true);
    setError(null);
    try {
      const [ps, geo, events, consent] = await Promise.all([
        api.listTimesheetPeriods(),
        api.attendanceGeofence(),
        api.myAttendanceEvents(),
        api.getGpsConsent().catch(() => null),
      ]);
      setFence(geo);
      setPunches(events.filter((event) => event.source === "EMPLOYEE_GEOFENCE"));
      setGpsConsent(consent);
      setPeriods(ps);
      setSelectedPeriod((prev) => (prev && ps.some((p) => p.id === prev) ? prev : ps[0]?.id ?? ""));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCatalogLoading(false);
    }
  }, []);

  // 2. Load ONLY selected period detail when switching period
  const loadPeriodDetail = useCallback(async (pid: string) => {
    if (!pid) {
      setEntries([]);
      setLines([]);
      setAdjustments([]);
      return;
    }
    setDetailLoading(true);
    setError(null);
    try {
      const [es, ls, adjs] = await Promise.all([
        api.listAttendanceEntries(pid),
        api.listTimesheetLines(pid),
        api.listAttendanceAdjustments(pid),
      ]);
      setEntries(es);
      setLines(ls);
      setAdjustments(adjs);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

  useEffect(() => {
    if (selectedPeriod) {
      void loadPeriodDetail(selectedPeriod);
    }
  }, [selectedPeriod, loadPeriodDetail]);

  const loading = catalogLoading || detailLoading;
  const currentPeriod = useMemo(() => periods.find((p) => p.id === selectedPeriod) ?? null, [periods, selectedPeriod]);
  const latestAdjByEntry = useMemo(() => {
    const map = new Map<string, AttendanceAdjustment>();
    for (const a of adjustments) {
      if (a.entry_id && !map.has(a.entry_id)) map.set(a.entry_id, a);
    }
    return map;
  }, [adjustments]);
  const adjSummary = useMemo(
    () => ({
      pending: adjustments.filter((a) => a.status === "PENDING").length,
      approved: adjustments.filter((a) => a.status === "APPROVED").length,
      rejected: adjustments.filter((a) => a.status === "REJECTED").length,
    }),
    [adjustments],
  );

  const handleSelectEntry = (entryId: string) => {
    setSelectedEntryId(entryId);
    setReqInTime("");
    setReqOutTime("");
    setOutNextDay(false);
    const entry = entries.find((item) => item.id === entryId);
    if (entry) {
      setWorkDate(entry.work_date);
      if (entry.check_in_at) setReqInTime(fmtTime(entry.check_in_at));
      if (entry.check_out_at) {
        setReqOutTime(fmtTime(entry.check_out_at));
        setOutNextDay(ymdOf(entry.check_out_at) > entry.work_date);
      }
    }
  };

  const submitAdjustment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reason.trim()) return;
    if (!explanationOnly && !reqInTime && !reqOutTime) {
      toast("Vui lòng nhập giờ vào hoặc giờ ra đề nghị sửa (hoặc chọn Chỉ giải trình).", "error");
      return;
    }
    setBusy(true);
    try {
      const outDate = outNextDay ? addDays(workDate, 1) : workDate;
      const row = await api.createAttendanceAdjustment({
        entry_id: selectedEntryId || undefined,
        work_date: workDate,
        requested_check_in: !explanationOnly && reqInTime ? vnIso(workDate, reqInTime) : undefined,
        requested_check_out: !explanationOnly && reqOutTime ? vnIso(outDate, reqOutTime) : undefined,
        explanation_only: explanationOnly,
        reason: reason.trim(),
      });
      setAdjustments((prev) => [row, ...prev]);
      setReason("");
      setReqInTime("");
      setReqOutTime("");
      setSelectedEntryId("");
      toast(
        row.is_post_lock
          ? "Đã gửi yêu cầu điều chỉnh sau khóa (tham chiếu kỳ gốc) tới HR/Quản lý."
          : "Đã gửi yêu cầu giải trình chấm công tới HR/Quản lý.",
        "success",
      );
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const myLine = lines[0];

  const handleGpsConsent = async (granted: boolean) => {
    setConsentBusy(true);
    try {
      const updated = await api.recordGpsConsent({
        granted,
        policy_version: GPS_POLICY_VERSION,
        consent_text_snapshot: GPS_CONSENT_TEXT,
      });
      setGpsConsent(updated);
      if (!granted) setConsentChecked(false);
      toast(
        granted
          ? "Đã ghi nhận sự đồng ý xử lý dữ liệu vị trí GPS."
          : "Đã rút lại sự đồng ý dữ liệu vị trí GPS. Bạn vẫn có thể gửi giải trình chấm công nếu cần.",
        "info",
      );
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      setConsentBusy(false);
    }
  };

  const gpsConsentGranted = Boolean(gpsConsent?.granted);

  const checkLocation = async (event_type?: "CHECK_IN" | "CHECK_OUT") => {
    if (!fence || locationRequest.current) return;
    if (!gpsConsentGranted) {
      setLocationError("Vui lòng xác nhận đồng ý xử lý dữ liệu vị trí (dữ liệu nhạy cảm) trước khi định vị hoặc chấm công.");
      return;
    }
    if (!navigator.geolocation) {
      setLocationError("Thiết bị hoặc trình duyệt này không hỗ trợ định vị trên trang.");
      return;
    }
    if (event_type && fence.require_gate_qr && !qrToken.trim()) {
      setLocationError("Xưởng yêu cầu nhập/quét mã QR động tại cổng trước khi chấm công.");
      toast("Vui lòng nhập hoặc quét mã QR động tại cổng xưởng.", "error");
      return;
    }
    const request = new AbortController();
    locationRequest.current = request;
    setPunchBusy(true);
    setLocationSampling(true);
    setLocationAccuracy(null);
    setLocationError(null);
    setLocationCheck(null);

    try {
      const { best, samples } = await sampleLocation(fence.max_accuracy_m, request.signal, setLocationAccuracy);
      if (request.signal.aborted) return;
      setLocationSampling(false);
      const { coords, timestamp } = best;

      if (!event_type) {
        const result = await api.checkAttendanceLocation({
          latitude: coords.latitude,
          longitude: coords.longitude,
          accuracy_m: coords.accuracy,
          gps_timestamp_ms: Math.round(timestamp || Date.now()),
        });
        if (request.signal.aborted) return;
        setLocationCheck(result);
        return;
      }

      if (coords.accuracy > fence.max_accuracy_m) {
        setLocationError(
          `Sai số GPS (${Math.ceil(coords.accuracy)} m) vượt ngưỡng cho phép (≤ ${fence.max_accuracy_m} m). Hãy di chuyển ra nơi thoáng hoặc bật Wi-Fi xưởng.`,
        );
        return;
      }

      const idempotencyKey =
        typeof crypto.randomUUID === "function"
          ? "punch-" + event_type + "-" + crypto.randomUUID()
          : "punch-" + event_type + "-" + Date.now() + "-" + Math.random().toString(36).slice(2, 10);
      const event = await api.attendancePunch({
        event_type,
        latitude: coords.latitude,
        longitude: coords.longitude,
        accuracy_m: coords.accuracy,
        idempotency_key: idempotencyKey,
        qr_token: qrToken.trim() || undefined,
        device_id: getOrCreateDeviceId(),
        gps_timestamp_ms: Math.round(timestamp || Date.now()),
        samples,
      });
      if (request.signal.aborted) return;
      setPunches((prev) => (prev.some((p) => p.id === event.id) ? prev : [event, ...prev]));
      if (fence.require_gate_qr) setQrToken("");
      toast(
        event.risk_level && event.risk_level !== "LOW"
          ? `${event_type === "CHECK_IN" ? "Đã chấm vào" : "Đã chấm ra"} (có cờ rà soát: ${event.risk_level}).`
          : event_type === "CHECK_IN"
            ? "Đã chấm vào."
            : "Đã chấm ra.",
        event.risk_level === "HIGH" ? "info" : "success",
      );
    } catch (e) {
      if (!request.signal.aborted) setLocationError((e as Error).message);
    } finally {
      if (locationRequest.current === request) locationRequest.current = null;
      if (!request.signal.aborted) {
        setLocationSampling(false);
        setPunchBusy(false);
      }
    }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-eyebrow">Chấm công cá nhân</div>
          <h1 className="page-title">Chấm công & bảng công của tôi</h1>
        </div>
        <div className="page-actions">
          <select
            className="select"
            style={{ width: "auto" }}
            aria-label="Kỳ bảng công"
            value={selectedPeriod}
            onChange={(e) => setSelectedPeriod(e.target.value)}
          >
            {periods.map((p) => (
              <option key={p.id} value={p.id}>
                Tháng {p.period_month.slice(0, 7)} ({PERIOD_STATUS_LABEL[p.status] ?? p.status})
              </option>
            ))}
          </select>
          <button type="button" className="btn btn--secondary btn--sm" onClick={() => selectedPeriod && void loadPeriodDetail(selectedPeriod)}>
            <RefreshCw size={14} /> Làm mới kỳ
          </button>
        </div>
      </div>

      {error && <ErrorPanel message={error} onRetry={() => void loadCatalog()} />}

      {currentPeriod?.return_reason && (
        <section className="panel" style={{ marginBottom: 14, borderColor: "rgba(239, 68, 68, 0.4)" }}>
          <div className="panel-body" style={{ display: "flex", gap: 8, alignItems: "center", color: "var(--danger, #dc2626)", fontSize: 13.5 }}>
            <AlertTriangle size={16} />
            <span>
              <strong>Kỳ công tháng {currentPeriod.period_month.slice(0, 7)} vừa được HR trả lại để bổ sung:</strong> {currentPeriod.return_reason}
            </span>
          </div>
        </section>
      )}

      <section className="panel employee-punch" aria-label="Chấm công tại khuôn viên">
        <div className="panel-body">
          <div className="employee-punch__heading">
            <MapPin size={20} />
            <div>
              <h2>Chấm công tại xưởng</h2>
              <p>{fence ? `Khu vực: ${fence.name}. Bật vị trí chính xác trước khi bấm.` : "HR chưa thiết lập khuôn viên chấm công."}</p>
            </div>
          </div>
          {!gpsConsentGranted ? (
            <div
              style={{
                padding: 12,
                borderRadius: 8,
                border: "1px solid rgba(245, 158, 11, 0.45)",
                background: "rgba(245, 158, 11, 0.08)",
                marginBottom: 12,
                display: "grid",
                gap: 8,
                fontSize: 13,
              }}
            >
              <div>
                <strong>Thông báo dữ liệu cá nhân nhạy cảm (NĐ 356/2025/NĐ-CP):</strong> Chức năng chấm công GPS sử dụng{" "}
                <strong>dữ liệu vị trí</strong> của thiết bị tại thời điểm bấm nút để xác thực hiện diện tại khuôn viên xưởng. Hệ thống không lưu tọa
                độ GPS thô. Xem chi tiết tại{" "}
                <Link href="/privacy" style={{ textDecoration: "underline", fontWeight: 600 }}>
                  Chính sách bảo vệ dữ liệu cá nhân
                </Link>
                .
              </div>
              <label style={{ display: "flex", gap: 8, alignItems: "flex-start", cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={consentChecked}
                  onChange={(e) => setConsentChecked(e.target.checked)}
                  style={{ marginTop: 3 }}
                />
                <span>{GPS_CONSENT_TEXT}</span>
              </label>
              <div>
                <button
                  type="button"
                  className="btn btn--primary btn--sm"
                  disabled={!consentChecked || consentBusy}
                  onClick={() => void handleGpsConsent(true)}
                >
                  Xác nhận đồng ý chấm công GPS
                </button>
              </div>
            </div>
          ) : (
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                flexWrap: "wrap",
                gap: 8,
                fontSize: 12.5,
                color: "var(--ink-muted)",
                marginBottom: 10,
              }}
            >
              <span>
                Đã đồng ý xử lý dữ liệu vị trí (nhạy cảm · phiên bản {gpsConsent?.policy_version ?? GPS_POLICY_VERSION}).{" "}
                <Link href="/privacy" style={{ textDecoration: "underline" }}>
                  Xem chính sách
                </Link>
              </span>
              <button
                type="button"
                className="btn btn--secondary btn--sm"
                disabled={consentBusy}
                onClick={() => void handleGpsConsent(false)}
              >
                Rút lại đồng ý GPS
              </button>
            </div>
          )}
          {fence?.require_gate_qr && (
            <div style={{ display: "grid", gap: 8, marginBottom: 10 }}>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                <QrCode size={16} />
                <input
                  className="input"
                  style={{ flex: "1 1 220px", fontFamily: "var(--font-mono)" }}
                  placeholder="Nhập hoặc quét mã QR động tại cổng xưởng (v1.GATE-...)"
                  value={qrToken}
                  onChange={(e) => setQrToken(e.target.value)}
                  aria-label="Mã QR động tại cổng xưởng"
                />
                <button
                  type="button"
                  className="btn btn--secondary btn--sm"
                  onClick={() => (scanningQr ? stopQrCamera() : void startQrCamera())}
                >
                  {scanningQr ? <><X size={14} /> Đóng camera</> : <><Camera size={14} /> Quét QR</>}
                </button>
              </div>
              {scanningQr && (
                <video
                  ref={qrVideoRef}
                  muted
                  playsInline
                  style={{ width: "100%", maxWidth: 320, borderRadius: 8, border: "1px solid var(--line)" }}
                />
              )}
            </div>
          )}
          <div className="employee-punch__actions">
            <button className="btn btn--primary" type="button" disabled={!fence || !gpsConsentGranted || punchBusy} onClick={() => checkLocation("CHECK_IN")}>
              Chấm vào (Check-in)
            </button>
            <button className="btn btn--secondary" type="button" disabled={!fence || !gpsConsentGranted || punchBusy} onClick={() => checkLocation("CHECK_OUT")}>
              Chấm ra (Check-out)
            </button>
            <button className="btn btn--secondary" type="button" disabled={!fence || !gpsConsentGranted || punchBusy} onClick={() => checkLocation()}>
              Kiểm tra vị trí
            </button>
          </div>
          {(locationSampling || locationAccuracy !== null || locationCheck || locationError) && (
            <div className="employee-punch__note" role="status" style={{ display: "grid", gap: 6 }}>
              <div>
                {locationSampling && "Đang thu mẫu GPS đa điểm… "}
                {locationAccuracy !== null && fence && (
                  <>
                    Sai số tốt nhất: <strong>{Math.ceil(locationAccuracy)} m</strong>
                    {" · "}Ngưỡng: <strong>≤ {fence.max_accuracy_m} m</strong>
                    {fence.edge_tolerance_m > 0 && (
                      <>
                        {" · "}Dung sai biên: <strong>{fence.edge_tolerance_m} m</strong>
                      </>
                    )}
                    .
                  </>
                )}
              </div>
              {locationCheck && (
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                  <Badge tone={locationCheck.allowed ? (locationCheck.near_boundary ? "warn" : "ok") : "danger"}>
                    {locationCheck.allowed
                      ? locationCheck.near_boundary
                        ? "Gần ranh giới (hợp lệ)"
                        : "Trong khuôn viên"
                      : "Chưa đạt điều kiện"}
                  </Badge>
                  {locationCheck.on_factory_network !== null && (
                    <Badge tone={locationCheck.on_factory_network ? "ok" : "warn"}>
                      <Wifi size={12} style={{ marginRight: 4 }} />
                      {locationCheck.on_factory_network ? "Wi-Fi xưởng" : "Ngoài Wi-Fi xưởng"}
                    </Badge>
                  )}
                  <span>{locationCheck.message}</span>
                </div>
              )}
              {locationError && <div style={{ color: "var(--danger, #dc2626)" }}>{locationError}</div>}
            </div>
          )}
          {punches[0] && (
            <p className="employee-punch__last" style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              <span>
                Trạng thái gần nhất: <strong>{punches[0].event_type === "CHECK_IN" ? "Đang trong ca (Đã vào)" : "Đã ra ca"}</strong> ·{" "}
                {fmtDateTime(punches[0].occurred_at)}
              </span>
              {punches[0].risk_level && punches[0].risk_level !== "LOW" && (
                <Badge tone={punches[0].risk_level === "HIGH" ? "danger" : "warn"}>
                  <ShieldAlert size={12} style={{ marginRight: 4 }} />
                  Rà soát ({punches[0].risk_level})
                </Badge>
              )}
            </p>
          )}
          <p className="employee-punch__note">
            Mỗi lượt chấm gắn khóa chống ghi trùng tự động. Lượt chấm ngoài lịch vẫn được ghi nhận và đánh dấu ngoại lệ để quản lý xác nhận.
          </p>
        </div>
      </section>

      {myLine && (
        <div className="kpi-grid" style={{ marginBottom: 16 }}>
          <div className="kpi-card">
            <div className="kpi-label">Giờ chuẩn tháng</div>
            <div className="kpi-value tabular">{fmtMinutes(myLine.standard_minutes)}</div>
          </div>
          <div className="kpi-card">
            <div className="kpi-label">Công thường thực tế</div>
            <div className="kpi-value tabular">{fmtMinutes(myLine.regular_minutes)}</div>
          </div>
          <div className="kpi-card">
            <div className="kpi-label">Giờ đêm (22h–06h)</div>
            <div className="kpi-value tabular">{fmtMinutes(myLine.night_minutes)}</div>
          </div>
          <div className="kpi-card">
            <div className="kpi-label">OT đã xác nhận / Chờ duyệt</div>
            <div className="kpi-value tabular">
              {fmtMinutes(
                myLine.ot_weekday_minutes +
                  myLine.ot_weekend_minutes +
                  myLine.ot_holiday_minutes +
                  myLine.ot_night_weekday_minutes +
                  myLine.ot_night_weekend_minutes +
                  myLine.ot_night_holiday_minutes,
              )}
              {myLine.pending_ot_minutes > 0 ? ` (+${fmtMinutes(myLine.pending_ot_minutes)} chờ)` : ""}
            </div>
          </div>
        </div>
      )}

      <section className="panel" style={{ marginBottom: 16 }}>
        <div className="panel-head">
          <div>
            <h2 className="panel-title">Gửi yêu cầu giải trình / điều chỉnh chấm công</h2>
            <p className="panel-sub">Chọn ca cần sửa để điền sẵn ngày và giờ, hoặc nhập giờ vào/ra đề nghị.</p>
          </div>
        </div>
        <form onSubmit={submitAdjustment} className="panel-body" style={{ display: "grid", gap: 10 }}>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <select
              className="select"
              style={{ minWidth: 220, width: "auto" }}
              value={selectedEntryId}
              onChange={(e) => handleSelectEntry(e.target.value)}
            >
              <option value="">-- Chọn ca cần giải trình (tuỳ chọn) --</option>
              {entries.map((en) => (
                <option key={en.id} value={en.id}>
                  {en.work_date} · {en.anomaly_code ?? "Bình thường"} ({fmtMinutes(en.actual_worked_minutes)})
                </option>
              ))}
            </select>
            <input type="date" className="input" style={{ width: "auto" }} value={workDate} onChange={(e) => setWorkDate(e.target.value)} required />
            <label style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 13 }}>
              <input type="checkbox" checked={explanationOnly} onChange={(e) => setExplanationOnly(e.target.checked)} />
              Chỉ giải trình (không đổi giờ)
            </label>
          </div>
          {!explanationOnly && (
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              <label style={{ fontSize: 13 }}>
                Giờ vào đề nghị{" "}
                <input type="time" className="input" style={{ width: 130 }} value={reqInTime} onChange={(e) => setReqInTime(e.target.value)} />
              </label>
              <label style={{ fontSize: 13 }}>
                Giờ ra đề nghị{" "}
                <input type="time" className="input" style={{ width: 130 }} value={reqOutTime} onChange={(e) => setReqOutTime(e.target.value)} />
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 13 }}>
                <input type="checkbox" checked={outNextDay} onChange={(e) => setOutNextDay(e.target.checked)} />
                Giờ ra qua ngày hôm sau (ca đêm)
              </label>
            </div>
          )}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <input
              type="text"
              className="input"
              style={{ flex: 1, minWidth: 240 }}
              placeholder="Lý do giải trình (VD: Quên bấm thẻ ra ca đêm 07:00)"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              required
            />
            <button type="submit" className="btn btn--primary btn--sm" disabled={busy || !reason.trim()}>
              <Send size={14} /> Gửi giải trình
            </button>
          </div>
        </form>
      </section>

      {loading ? (
        <LoadingPanel rows={4} />
      ) : entries.length === 0 ? (
        <EmptyPanel title="Chưa có dữ liệu chấm công trong kỳ" description="Dữ liệu sẽ xuất hiện sau khi HR chạy đối soát bảng công." />
      ) : (
        <section className="panel" style={{ marginBottom: 16 }}>
          <div className="panel-head">
            <h2 className="panel-title">Chi tiết công theo ca ({entries.length})</h2>
          </div>
          <div style={{ overflowX: "auto" }}>
            <table className="table">
              <thead>
                <tr>
                  <th>Ngày</th>
                  <th>Giờ theo lịch</th>
                  <th>Giờ chấm thực tế</th>
                  <th>Nghỉ</th>
                  <th>Công ghi nhận</th>
                  <th>OT chờ / duyệt</th>
                  <th>Trạng thái</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((en) => {
                  const approvedOt =
                    en.ot_weekday_minutes +
                    en.ot_weekend_minutes +
                    en.ot_holiday_minutes +
                    en.ot_night_weekday_minutes +
                    en.ot_night_weekend_minutes +
                    en.ot_night_holiday_minutes;
                  return (
                    <tr key={en.id}>
                      <td className="tabular">{en.work_date}</td>
                      <td className="tabular">
                        {en.scheduled_start_at && en.scheduled_end_at
                          ? `${fmtDateTime(en.scheduled_start_at)} → ${fmtDateTime(en.scheduled_end_at)}`
                          : "Ngoài lịch"}
                      </td>
                      <td className="tabular">
                        Vào: {en.check_in_at ? fmtDateTime(en.check_in_at) : "—"}
                        <br />
                        Ra: {en.check_out_at ? fmtDateTime(en.check_out_at) : "—"}
                      </td>
                      <td className="tabular">{en.break_minutes}p</td>
                      <td className="tabular">
                        <strong>{fmtMinutes(en.actual_worked_minutes)}</strong>
                        {en.paid_leave_minutes > 0 && <div style={{ fontSize: 12 }}>Nghỉ hưởng lương: {fmtMinutes(en.paid_leave_minutes)}</div>}
                        {en.unpaid_leave_minutes > 0 && <div style={{ fontSize: 12 }}>Nghỉ không lương: {fmtMinutes(en.unpaid_leave_minutes)}</div>}
                      </td>
                      <td className="tabular">
                        {approvedOt > 0 ? <Badge tone="ok">{fmtMinutes(approvedOt)}</Badge> : null}
                        {en.pending_ot_minutes > 0 ? <Badge tone="warn">Chờ: {fmtMinutes(en.pending_ot_minutes)}</Badge> : null}
                        {approvedOt === 0 && en.pending_ot_minutes === 0 ? "—" : null}
                      </td>
                      <td>
                        <div style={{ display: "grid", gap: 4 }}>
                          {en.anomaly_code ? (
                            <Badge tone={en.anomaly_resolved ? "ok" : "warn"}>
                              {en.anomaly_code} {en.anomaly_resolved ? "(Đã xử lý)" : "(Cần giải trình)"}
                            </Badge>
                          ) : (
                            <Badge tone="ok">Hợp lệ</Badge>
                          )}
                          {(() => {
                            const linkedAdj = latestAdjByEntry.get(en.id);
                            if (!linkedAdj) return null;
                            return (
                              <div style={{ fontSize: 12, display: "grid", gap: 2 }}>
                                <Badge tone={linkedAdj.status === "APPROVED" ? "ok" : linkedAdj.status === "REJECTED" ? "danger" : "warn"}>
                                  Giải trình: {ADJUSTMENT_STATUS_LABEL[linkedAdj.status]}
                                </Badge>
                                {linkedAdj.status === "REJECTED" && linkedAdj.review_note && (
                                  <span style={{ color: "var(--danger, #dc2626)" }}>Lý do trả lại: {linkedAdj.review_note}</span>
                                )}
                              </div>
                            );
                          })()}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {punches.length > 0 && (
        <section className="panel" style={{ marginBottom: 16 }}>
          <div className="panel-head">
            <h2 className="panel-title">Lịch sử bấm chấm công gốc ({punches.length})</h2>
          </div>
          {punches.slice(0, 15).map((p) => (
            <div key={p.id} className="panel-row">
              <span className="tabular">{fmtDateTime(p.occurred_at)}</span>
              <Badge tone={p.event_type === "CHECK_IN" ? "ok" : "neutral"}>
                {p.event_type === "CHECK_IN" ? "CHECK_IN" : "CHECK_OUT"}
              </Badge>
            </div>
          ))}
        </section>
      )}

      {adjustments.length > 0 && (
        <section className="panel">
          <div className="panel-head" style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
            <h2 className="panel-title">Yêu cầu giải trình đã gửi ({adjustments.length})</h2>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              <Badge tone="warn">Chờ duyệt: {adjSummary.pending}</Badge>
              <Badge tone="ok">Đã duyệt: {adjSummary.approved}</Badge>
              {adjSummary.rejected > 0 && <Badge tone="danger">Bị trả lại: {adjSummary.rejected}</Badge>}
            </div>
          </div>
          {adjustments.map((a) => (
            <div key={a.id} className="panel-row" style={{ flexWrap: "wrap", gap: 10 }}>
              <div>
                <strong>{a.work_date}</strong> — {a.reason}
                {(a.requested_check_in || a.requested_check_out) && (
                  <div className="tabular" style={{ fontSize: 12, color: "var(--text-2)" }}>
                    Đề nghị: Vào {a.requested_check_in ? fmtDateTime(a.requested_check_in) : "—"} · Ra{" "}
                    {a.requested_check_out ? fmtDateTime(a.requested_check_out) : "—"}
                  </div>
                )}
                {a.is_post_lock && (
                  <div style={{ fontSize: 12, color: "var(--text-3)" }}>
                    Điều chỉnh sau khóa · Chênh lệch: {a.delta_regular_minutes}p thường / {a.delta_ot_minutes}p OT
                  </div>
                )}
                {a.status === "REJECTED" && a.review_note && (
                  <div style={{ fontSize: 12.5, color: "var(--danger, #dc2626)", fontWeight: 500 }}>
                    Lý do trả lại / từ chối: {a.review_note}
                  </div>
                )}
                {a.status !== "REJECTED" && a.review_note && (
                  <div style={{ fontSize: 12, color: "var(--text-3)" }}>Phản hồi duyệt: {a.review_note}</div>
                )}
              </div>
              <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                <Badge tone={a.status === "APPROVED" ? "ok" : a.status === "REJECTED" ? "danger" : "warn"}>
                  {ADJUSTMENT_STATUS_LABEL[a.status]}
                </Badge>
                {a.status === "REJECTED" && a.entry_id && (
                  <button
                    type="button"
                    className="btn btn--secondary btn--sm"
                    onClick={() => handleSelectEntry(a.entry_id!)}
                  >
                    Gửi lại giải trình
                  </button>
                )}
              </div>
            </div>
          ))}
        </section>
      )}
    </>
  );
}
