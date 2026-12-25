"use client";

import { useMemo, useRef, useState } from "react";
import { AlertCircle, CheckCircle2, Download, FileSpreadsheet, Upload } from "lucide-react";
import { api, type AttendanceEventImportError, type AttendanceEventImportResult } from "@/lib/api";
import { downloadCsv } from "@/lib/exportUtils";
import type { Employee } from "@/lib/types";
import { Badge, Drawer } from "@/components/ui";
import {
  buildSampleFingerprintRows,
  parseFingerprintCsv,
  SAMPLE_CSV_HEADERS,
} from "./fingerprintCsv";

const IMPORT_BATCH_SIZE = 5000;
const PREVIEW_LIMIT = 50;

export interface FingerprintImportModalProps {
  open: boolean;
  onClose: () => void;
  employees: Employee[];
  defaultMonth?: string;
  onImported: (result: AttendanceEventImportResult) => Promise<void> | void;
}

interface MappedImportError extends AttendanceEventImportError {
  lineNumber?: number;
}

interface AggregatedImportResult {
  imported_count: number;
  skipped_duplicates: number;
  errors: MappedImportError[];
}

export function FingerprintImportModal({
  open,
  onClose,
  employees,
  defaultMonth,
  onImported,
}: FingerprintImportModalProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [defaultDeviceCode, setDefaultDeviceCode] = useState("FP-GATE-01");
  const [fileName, setFileName] = useState("");
  const [rawCsvText, setRawCsvText] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitResult, setSubmitResult] = useState<AggregatedImportResult | null>(null);

  const parsed = useMemo(
    () => parseFingerprintCsv(rawCsvText, defaultDeviceCode),
    [rawCsvText, defaultDeviceCode],
  );

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    setSubmitError(null);
    setSubmitResult(null);
    if (!file) {
      setFileName("");
      setRawCsvText("");
      return;
    }
    try {
      const text = await file.text();
      setFileName(file.name);
      setRawCsvText(text);
    } catch {
      setFileName(file.name);
      setRawCsvText("");
      setSubmitError("Không thể đọc nội dung tệp CSV đã chọn.");
    }
  };

  const handleDownloadSample = () => {
    const rows = buildSampleFingerprintRows(employees, defaultMonth, defaultDeviceCode);
    downloadCsv("mau-cham-cong-van-tay.csv", SAMPLE_CSV_HEADERS, rows);
  };

  const handleResetFile = () => {
    setFileName("");
    setRawCsvText("");
    setSubmitError(null);
    setSubmitResult(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const handleSubmit = async () => {
    if (submitting || parsed.validRows.length === 0) return;
    setSubmitting(true);
    setSubmitError(null);
    setSubmitResult(null);

    let importedCount = 0;
    let skippedDuplicates = 0;
    const mappedErrors: MappedImportError[] = [];
    let batchError: string | null = null;

    try {
      try {
        for (let i = 0; i < parsed.validRows.length; i += IMPORT_BATCH_SIZE) {
          const batch = parsed.validRows.slice(i, i + IMPORT_BATCH_SIZE);
          const events = batch.map((row) => row.item!);
          const res = await api.importAttendanceEvents({
            source: "IMPORT_CSV",
            events,
          });
          importedCount += res.imported_count;
          skippedDuplicates += res.skipped_duplicates;
          for (const err of res.errors) {
            const lineNumber =
              err.row_index !== undefined ? batch[err.row_index]?.lineNumber : undefined;
            mappedErrors.push({ ...err, lineNumber });
          }
        }
      } catch (e) {
        batchError = (e as Error).message || "Không thể nhập dữ liệu chấm công vân tay.";
        setSubmitError(batchError);
      }

      const hasCommittedOrReported =
        batchError === null ||
        importedCount > 0 ||
        skippedDuplicates > 0 ||
        mappedErrors.length > 0;

      if (hasCommittedOrReported) {
        const aggregated: AggregatedImportResult = {
          imported_count: importedCount,
          skipped_duplicates: skippedDuplicates,
          errors: mappedErrors,
        };
        setSubmitResult(aggregated);
        try {
          await onImported(aggregated);
        } catch (refreshErr) {
          if (!batchError) {
            setSubmitError(
              (refreshErr as Error).message || "Đã nhập dữ liệu nhưng không thể làm mới bảng công.",
            );
          }
        }
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleClose = () => {
    if (!submitting) onClose();
  };

  const previewRows = parsed.rows.slice(0, PREVIEW_LIMIT);

  return (
    <Drawer
      open={open}
      onClose={handleClose}
      title="Nhập dữ liệu máy chấm công vân tay"
      subtitle="Tải lên tệp CSV log quẹt vân tay từ máy chấm công (dành riêng cho HR)"
      footer={
        <>
          <button type="button" className="btn btn--secondary" onClick={handleClose} disabled={submitting}>
            Đóng
          </button>
          <button
            type="button"
            className="btn btn--primary"
            disabled={submitting || parsed.validRows.length === 0 || Boolean(parsed.headerError)}
            onClick={() => void handleSubmit()}
          >
            <Upload size={14} aria-hidden="true" />{" "}
            {submitting
              ? "Đang nhập..."
              : `Nhập ${parsed.validRows.length.toLocaleString("vi-VN")} sự kiện hợp lệ`}
          </button>
        </>
      }
    >
      <div style={{ display: "grid", gap: 14 }}>
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 10,
            flexWrap: "wrap",
            padding: "10px 12px",
            borderRadius: 10,
            background: "var(--surface-muted)",
            border: "1px solid var(--hairline)",
          }}
        >
          <div style={{ fontSize: 12.5, color: "var(--text-2)" }}>
            Cột chuẩn: <span className="mono">emp_code, event_type, occurred_at, device_code, external_event_id</span>
          </div>
          <button type="button" className="btn btn--secondary btn--sm" onClick={handleDownloadSample}>
            <Download size={14} aria-hidden="true" /> Tải CSV mẫu
          </button>
        </div>

        <label className="field">
          <span className="field__label">Mã máy chấm công mặc định (device_code)</span>
          <input
            type="text"
            className="input"
            maxLength={64}
            value={defaultDeviceCode}
            onChange={(e) => setDefaultDeviceCode(e.target.value)}
            placeholder="FP-GATE-01"
          />
          <span className="field__hint">
            Bắt buộc không để trống (1–64 ký tự). Áp dụng tự động khi cột device_code trong CSV bị trống.
          </span>
        </label>

        <div className="field">
          <label htmlFor="fingerprint-csv-input" className="field__label">
            Chọn tệp CSV từ máy chấm công vân tay
          </label>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <input
              ref={fileInputRef}
              id="fingerprint-csv-input"
              type="file"
              accept=".csv,text/csv"
              className="input"
              style={{ flex: 1, minWidth: 200 }}
              onChange={(e) => void handleFileChange(e)}
            />
            {fileName && (
              <button type="button" className="btn btn--ghost btn--sm" onClick={handleResetFile}>
                Xóa tệp
              </button>
            )}
          </div>
          {fileName && (
            <span className="field__hint" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <FileSpreadsheet size={13} aria-hidden="true" /> {fileName}
            </span>
          )}
        </div>

        {parsed.headerError && (
          <div className="banner banner--danger" role="alert">
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <AlertCircle size={16} aria-hidden="true" />
              <span>{parsed.headerError}</span>
            </div>
          </div>
        )}

        {submitError && (
          <div className="banner banner--danger" role="alert">
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <AlertCircle size={16} aria-hidden="true" />
              <span>{submitError}</span>
            </div>
          </div>
        )}

        {submitResult && (
          <div
            className={`banner ${submitResult.errors.length > 0 ? "banner--warn" : "banner--ok"}`}
            role="status"
          >
            <div style={{ display: "grid", gap: 6, width: "100%" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 600 }}>
                <CheckCircle2 size={16} aria-hidden="true" />
                <span>
                  Đã nhập {submitResult.imported_count} sự kiện · Bỏ qua trùng lặp:{" "}
                  {submitResult.skipped_duplicates} · Lỗi máy chủ: {submitResult.errors.length}
                </span>
              </div>
              {submitResult.errors.length > 0 && (
                <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12.5, display: "grid", gap: 2 }}>
                  {submitResult.errors.slice(0, 20).map((err, idx) => (
                    <li key={`${err.row_index ?? idx}-${idx}`}>
                      {err.lineNumber !== undefined ? `Dòng ${err.lineNumber}` : `Bản ghi #${(err.row_index ?? idx) + 1}`}
                      {err.emp_code ? ` (${err.emp_code})` : ""}: {err.message}
                    </li>
                  ))}
                  {submitResult.errors.length > 20 && (
                    <li>...và {submitResult.errors.length - 20} lỗi khác.</li>
                  )}
                </ul>
              )}
            </div>
          </div>
        )}

        {parsed.rows.length > 0 && (
          <div style={{ display: "grid", gap: 10 }}>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              <Badge tone="neutral">Tổng dòng: {parsed.rows.length}</Badge>
              <Badge tone="ok">Hợp lệ: {parsed.validRows.length}</Badge>
              <Badge tone={parsed.invalidRows.length > 0 ? "danger" : "neutral"}>
                Lỗi định dạng: {parsed.invalidRows.length}
              </Badge>
              {parsed.validRows.length > IMPORT_BATCH_SIZE && (
                <Badge tone="accent">
                  Tự động chia {Math.ceil(parsed.validRows.length / IMPORT_BATCH_SIZE)} đợt (tối đa 5.000 dòng/đợt)
                </Badge>
              )}
            </div>

            <div className="table-wrap" style={{ maxHeight: 320, border: "1px solid var(--hairline)", borderRadius: 10 }}>
              <table className="table">
                <thead>
                  <tr>
                    <th>Dòng</th>
                    <th>Mã NV</th>
                    <th>Loại</th>
                    <th>Thời gian</th>
                    <th>Máy vân tay</th>
                    <th>Mã sự kiện</th>
                    <th>Trạng thái</th>
                  </tr>
                </thead>
                <tbody>
                  {previewRows.map((row) => (
                    <tr key={row.lineNumber}>
                      <td className="tabular">{row.lineNumber}</td>
                      <td className="mono" style={{ fontSize: 12 }}>
                        {row.raw.empCode || row.raw.employeeId || "—"}
                      </td>
                      <td>
                        <Badge tone={row.raw.eventType === "CHECK_IN" ? "ok" : row.raw.eventType === "CHECK_OUT" ? "accent" : "neutral"}>
                          {row.raw.eventType || "—"}
                        </Badge>
                      </td>
                      <td className="mono" style={{ fontSize: 11.5 }}>
                        {row.raw.occurredAt || "—"}
                      </td>
                      <td className="mono" style={{ fontSize: 12 }}>
                        {row.raw.deviceCode || "—"}
                      </td>
                      <td className="mono" style={{ fontSize: 11.5, color: "var(--text-3)" }}>
                        {row.raw.externalEventId || "Tự sinh"}
                      </td>
                      <td>
                        {row.error ? (
                          <span style={{ color: "var(--danger)", fontSize: 12 }}>{row.error}</span>
                        ) : (
                          <Badge tone="ok">Hợp lệ</Badge>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {parsed.rows.length > PREVIEW_LIMIT && (
              <div style={{ fontSize: 12, color: "var(--text-3)" }}>
                Đang xem trước {PREVIEW_LIMIT}/{parsed.rows.length} dòng đầu tiên. Toàn bộ{" "}
                {parsed.validRows.length} dòng hợp lệ sẽ được gửi lên máy chủ khi nhấn Nhập.
              </div>
            )}
          </div>
        )}
      </div>
    </Drawer>
  );
}
