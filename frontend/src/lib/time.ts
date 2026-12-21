// Tiện ích thời gian theo Asia/Ho_Chi_Minh (UTC+7, không đổi giờ mùa hè).
const OFFSET_MS = 7 * 3600_000;
const DOW_SHORT = ["", "T2", "T3", "T4", "T5", "T6", "T7", "CN"];
const DOW_LONG = ["", "Thứ Hai", "Thứ Ba", "Thứ Tư", "Thứ Năm", "Thứ Sáu", "Thứ Bảy", "Chủ nhật"];

const validDate = (value: unknown): value is string | Date =>
  (typeof value === "string" && value.trim() !== "" && Number.isFinite(Date.parse(value))) ||
  (value instanceof Date && Number.isFinite(value.getTime()));

const pad = (n: number) => String(n).padStart(2, "0");

export function vnParts(iso: string | Date) {
  const t = typeof iso === "string" ? Date.parse(iso) : iso.getTime();
  const d = new Date(t + OFFSET_MS);
  const jsDow = d.getUTCDay();
  return {
    y: d.getUTCFullYear(),
    m: d.getUTCMonth() + 1,
    d: d.getUTCDate(),
    hh: d.getUTCHours(),
    mm: d.getUTCMinutes(),
    dow: jsDow === 0 ? 7 : jsDow,
  };
}

export const ymdOf = (iso: string | Date) => {
  if (!validDate(iso)) return "";
  const p = vnParts(iso);
  return `${p.y}-${pad(p.m)}-${pad(p.d)}`;
};

export const vnIso = (ymd: string, hhmm: string) => `${ymd}T${hhmm}:00+07:00`;

export function addDays(ymd: string, n: number): string {
  const t = Date.parse(`${ymd}T00:00:00+07:00`) + n * 86400_000;
  return ymdOf(new Date(t));
}

export function weekStartOf(date: string | Date = new Date()): string {
  const ymd = typeof date === "string" && date.length === 10 ? date : ymdOf(date);
  const dow = vnParts(`${ymd}T12:00:00+07:00`).dow;
  return addDays(ymd, 1 - dow);
}

export const weekDays = (ws: string) => Array.from({ length: 7 }, (_, i) => addDays(ws, i));

export const fmtTime = (iso: string) => {
  if (!validDate(iso)) return "—";
  const p = vnParts(iso);
  return `${pad(p.hh)}:${pad(p.mm)}`;
};

export const fmtDay = (iso: string) => {
  if (!validDate(iso)) return "—";
  const p = vnParts(iso);
  return `${DOW_SHORT[p.dow]} ${pad(p.d)}/${pad(p.m)}`;
};

export const fmtDayLong = (iso: string) => {
  if (!validDate(iso)) return "—";
  const p = vnParts(iso);
  return `${DOW_LONG[p.dow]}, ${pad(p.d)}/${pad(p.m)}/${p.y}`;
};

export const dowLong = (dow: number) => DOW_LONG[dow] ?? "—";
export const dowShort = (dow: number) => DOW_SHORT[dow] ?? "—";

export const fmtYmd = (ymd: string) => {
  if (!validDate(ymd) || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return "—";
  const [y, m, d] = ymd.split("-");
  return `${d}/${m}/${y}`;
};

export const fmtDateTime = (iso: string) => validDate(iso) ? `${fmtTime(iso)} ${fmtDay(iso)}` : "—";

/** "19:00 T4 02/12 → 07:00 T5 03/12" hoặc "07:00–19:00 · T4 02/12" nếu cùng ngày. */
export function fmtRange(start: string, end: string): string {
  if (!validDate(start) || !validDate(end)) return "—";
  if (ymdOf(start) === ymdOf(end)) return `${fmtTime(start)}–${fmtTime(end)} · ${fmtDay(start)}`;
  return `${fmtTime(start)} ${fmtDay(start)} → ${fmtTime(end)} ${fmtDay(end)}`;
}

export const fmtHourRange = (start: string, end: string) => `${fmtTime(start)}–${fmtTime(end)}`;

export const minutesBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 60000);

export function fmtMinutes(min: number): string {
  if (!Number.isFinite(min)) return "—";
  if (min <= 0) return "0 giờ";
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (h && m) return `${h} giờ ${m} phút`;
  if (h) return `${h} giờ`;
  return `${m} phút`;
}

export function weekLabel(ws: string): string {
  if (!validDate(ws)) return "—";
  const end = addDays(ws, 6);
  const [, m1, d1] = ws.split("-");
  const [y2, m2, d2] = end.split("-");
  return `${d1}/${m1} – ${d2}/${m2}/${y2}`;
}

export function relativeWeek(ws: string, now = new Date()): string {
  if (!validDate(ws)) return "—";
  const diff = Math.round((Date.parse(ws) - Date.parse(weekStartOf(now))) / (7 * 86400_000));
  if (diff === 0) return "Tuần này";
  if (diff === 1) return "Tuần tới";
  if (diff === -1) return "Tuần trước";
  return diff > 0 ? `${diff} tuần tới` : `${-diff} tuần trước`;
}

export const overlaps = (aS: string, aE: string, bS: string, bE: string) =>
  Date.parse(aS) < Date.parse(bE) && Date.parse(bS) < Date.parse(aE);

export function timeAgo(iso: string, now = Date.now()): string {
  if (!validDate(iso)) return "—";
  const s = Math.round((now - Date.parse(iso)) / 1000);
  if (s < 60) return "vừa xong";
  if (s < 3600) return `${Math.floor(s / 60)} phút trước`;
  if (s < 86400) return `${Math.floor(s / 3600)} giờ trước`;
  return fmtDay(iso);
}

/** Giá trị cho <input type="datetime-local"> theo giờ VN. */
export function toLocalInput(iso: string): string {
  if (!validDate(iso)) return "";
  const p = vnParts(iso);
  return `${p.y}-${pad(p.m)}-${pad(p.d)}T${pad(p.hh)}:${pad(p.mm)}`;
}
export const fromLocalInput = (v: string) => (v ? `${v}:00+07:00` : "");

export type ShiftKindCode = "M" | "A" | "N";

export function shiftKindOf(startsAt: string, shiftType?: "day" | "night"): {
  code: ShiftKindCode;
  label: string;
  shortLabel: string;
  timeRange: string;
} {
  if (shiftType === "night") {
    return { code: "N", label: "Ca đêm", shortLabel: "Đêm (N)", timeRange: "22:00–06:00" };
  }
  const hh = validDate(startsAt) ? vnParts(startsAt).hh : 6;
  if (hh >= 20 || hh < 4) {
    return { code: "N", label: "Ca đêm", shortLabel: "Đêm (N)", timeRange: "22:00–06:00" };
  }
  if (hh >= 12) {
    return { code: "A", label: "Ca chiều", shortLabel: "Chiều (A)", timeRange: "14:00–22:00" };
  }
  return { code: "M", label: "Ca sáng", shortLabel: "Sáng (M)", timeRange: "06:00–14:00" };
}
