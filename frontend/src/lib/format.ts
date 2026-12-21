/** Display missing or malformed API values without inventing numeric data. */
export function fmtNumber(value: string | number | null | undefined): string {
  if (value == null || (typeof value === "string" && !value.trim())) return "—";
  const number = Number(value);
  return Number.isFinite(number) ? number.toLocaleString("vi-VN") : "—";
}

export function fmtVnd(value: string | number | null | undefined): string {
  if (value == null || (typeof value === "string" && !value.trim())) return "—";
  const number = Number(value);
  return Number.isFinite(number) ? `${Math.round(number).toLocaleString("vi-VN")} ₫` : "—";
}

export function fmtSeconds(milliseconds: number | null | undefined): string {
  return typeof milliseconds === "number" && Number.isFinite(milliseconds)
    ? `${(milliseconds / 1000).toFixed(2)}s`
    : "—";
}
