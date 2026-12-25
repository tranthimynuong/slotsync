import type { AttendanceEventImportItem } from "@/lib/api";
import type { Employee } from "@/lib/types";

export interface ParsedFingerprintRow {
  lineNumber: number;
  item?: AttendanceEventImportItem;
  raw: {
    empCode: string;
    employeeId: string;
    eventType: string;
    occurredAt: string;
    deviceCode: string;
    externalEventId: string;
    note: string;
  };
  error?: string;
}

export interface FingerprintCsvParseResult {
  rows: ParsedFingerprintRow[];
  validRows: ParsedFingerprintRow[];
  invalidRows: ParsedFingerprintRow[];
  headerError?: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const SAMPLE_CSV_HEADERS = [
  "emp_code",
  "event_type",
  "occurred_at",
  "device_code",
  "external_event_id",
];

function parseCsvRecords(text: string): { lineNumber: number; cells: string[] }[] {
  const clean = text.replace(/^\uFEFF/, "");
  const records: { lineNumber: number; cells: string[] }[] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let line = 1;
  let recordStartLine = 1;

  const pushRecord = () => {
    row.push(field);
    field = "";
    const hasContent = row.some((cell) => cell.trim() !== "");
    if (hasContent) {
      records.push({ lineNumber: recordStartLine, cells: row });
    }
    row = [];
  };

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        if (ch === "\n") line++;
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      if (field === "") {
        inQuotes = true;
      } else {
        field += ch;
      }
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && clean[i + 1] === "\n") {
        i++;
      }
      pushRecord();
      line++;
      recordStartLine = line;
    } else {
      field += ch;
    }
  }

  if (field !== "" || row.length > 0) {
    pushRecord();
  }
  return records;
}

function isValidYmd(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() + 1 === month && d.getUTCDate() === day;
}

export function normalizeOccurredAt(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const match =
    /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})?$/.exec(
      trimmed,
    );
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hh = Number(match[4]);
  const mm = Number(match[5]);
  const ss = match[6] !== undefined ? Number(match[6]) : 0;
  if (!isValidYmd(year, month, day) || hh > 23 || mm > 59 || ss > 59) return null;

  const base = trimmed.replace(" ", "T");
  const hasSeconds = match[6] !== undefined;
  const tz = match[7] ?? "+07:00";
  const withoutTz = match[7] ? base.slice(0, -match[7].length) : base;
  const normalized = `${hasSeconds ? withoutTz : `${withoutTz}:00`}${tz}`;
  if (!Number.isFinite(Date.parse(normalized))) return null;
  return normalized;
}

export function parseFingerprintCsv(
  rawText: string,
  defaultDeviceCode: string,
): FingerprintCsvParseResult {
  if (!rawText.trim()) {
    return { rows: [], validRows: [], invalidRows: [] };
  }

  const records = parseCsvRecords(rawText);
  if (records.length === 0) {
    return { rows: [], validRows: [], invalidRows: [] };
  }

  const headerCells = records[0].cells.map((c) => c.trim().toLowerCase());
  const colIndex = new Map<string, number>();
  headerCells.forEach((name, idx) => {
    if (name && !colIndex.has(name)) colIndex.set(name, idx);
  });

  const hasEmpIdentity = colIndex.has("emp_code") || colIndex.has("employee_id");
  if (!hasEmpIdentity || !colIndex.has("event_type") || !colIndex.has("occurred_at")) {
    return {
      rows: [],
      validRows: [],
      invalidRows: [],
      headerError:
        "Thiếu cột bắt buộc trong tiêu đề CSV. Cần có: emp_code (hoặc employee_id), event_type, occurred_at.",
    };
  }

  const readCell = (cells: string[], col: string) => {
    const idx = colIndex.get(col);
    return idx === undefined ? "" : (cells[idx] ?? "").trim();
  };

  const fallbackDevice = defaultDeviceCode.trim();
  const rows: ParsedFingerprintRow[] = [];
  const validRows: ParsedFingerprintRow[] = [];
  const invalidRows: ParsedFingerprintRow[] = [];

  for (const rec of records.slice(1)) {
    const empCode = readCell(rec.cells, "emp_code").toUpperCase();
    const employeeId = readCell(rec.cells, "employee_id");
    const eventTypeRaw = readCell(rec.cells, "event_type").toUpperCase();
    const occurredAtRaw = readCell(rec.cells, "occurred_at");
    const rowDeviceCode = readCell(rec.cells, "device_code");
    const effectiveDeviceCode = (rowDeviceCode || fallbackDevice).trim();
    const externalEventId = readCell(rec.cells, "external_event_id");
    const note = readCell(rec.cells, "note");

    const raw = {
      empCode,
      employeeId,
      eventType: eventTypeRaw,
      occurredAt: occurredAtRaw,
      deviceCode: effectiveDeviceCode,
      externalEventId,
      note,
    };

    const errors: string[] = [];
    if (!empCode && !employeeId) {
      errors.push("Thiếu emp_code hoặc employee_id");
    }
    if (empCode && empCode.length > 32) {
      errors.push("emp_code tối đa 32 ký tự");
    }
    if (employeeId && !UUID_RE.test(employeeId)) {
      errors.push("employee_id phải là UUID hợp lệ");
    }

    if (eventTypeRaw !== "CHECK_IN" && eventTypeRaw !== "CHECK_OUT") {
      errors.push("event_type phải là CHECK_IN hoặc CHECK_OUT");
    }

    const normalizedOccurredAt = normalizeOccurredAt(occurredAtRaw);
    if (!normalizedOccurredAt) {
      errors.push("occurred_at không đúng định dạng ISO-8601 (YYYY-MM-DDTHH:mm:ss+07:00)");
    }

    if (!effectiveDeviceCode) {
      errors.push("Thiếu device_code (và chưa nhập mã máy mặc định)");
    } else if (effectiveDeviceCode.length > 64) {
      errors.push("device_code tối đa 64 ký tự");
    }

    if (externalEventId.length > 128) {
      errors.push("external_event_id tối đa 128 ký tự");
    }

    if (note.length > 500) {
      errors.push("note tối đa 500 ký tự");
    }

    if (errors.length > 0) {
      const invalid: ParsedFingerprintRow = {
        lineNumber: rec.lineNumber,
        raw,
        error: errors.join("; "),
      };
      rows.push(invalid);
      invalidRows.push(invalid);
      continue;
    }

    const item: AttendanceEventImportItem = {
      emp_code: empCode || undefined,
      employee_id: employeeId || undefined,
      event_type: eventTypeRaw as "CHECK_IN" | "CHECK_OUT",
      occurred_at: normalizedOccurredAt!,
      device_code: effectiveDeviceCode,
      external_event_id: externalEventId || undefined,
      note: note || undefined,
    };

    const valid: ParsedFingerprintRow = {
      lineNumber: rec.lineNumber,
      raw: { ...raw, occurredAt: normalizedOccurredAt! },
      item,
    };
    rows.push(valid);
    validRows.push(valid);
  }

  return { rows, validRows, invalidRows };
}

export function buildSampleFingerprintRows(
  employees: Employee[],
  defaultMonth?: string,
  defaultDeviceCode = "FP-GATE-01",
): string[][] {
  const ym =
    defaultMonth && /^\d{4}-\d{2}$/.test(defaultMonth)
      ? defaultMonth
      : (() => {
          const d = new Date();
          return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
        })();
  const device = defaultDeviceCode.trim() || "FP-GATE-01";
  const codes = employees.length > 0 ? employees.slice(0, 2).map((e) => e.code) : ["EMP001", "EMP002"];

  const sampleRows: string[][] = [];
  codes.forEach((code, idx) => {
    const day = String(idx + 1).padStart(2, "0");
    sampleRows.push([
      code,
      "CHECK_IN",
      `${ym}-${day}T05:55:00+07:00`,
      device,
      `${device}-${code}-${ym}${day}-IN`,
    ]);
    sampleRows.push([
      code,
      "CHECK_OUT",
      `${ym}-${day}T14:05:00+07:00`,
      device,
      `${device}-${code}-${ym}${day}-OUT`,
    ]);
  });
  return sampleRows;
}
