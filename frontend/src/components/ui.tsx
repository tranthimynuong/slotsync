"use client";

import React, { useEffect, useRef } from "react";
import { AlertCircle, ChevronLeft, ChevronRight, Inbox, RefreshCw, X } from "lucide-react";
import { addDays, relativeWeek, weekLabel, weekStartOf } from "@/lib/time";

export function Badge({
  tone = "neutral",
  children,
}: {
  tone?: "neutral" | "accent" | "dark" | "ok" | "warn" | "danger";
  children: React.ReactNode;
}) {
  return <span className={`badge badge--${tone}`}>{children}</span>;
}

export function Segmented<T extends string>({
  value,
  onChange,
  options,
  dark = false,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string; count?: number }[];
  dark?: boolean;
}) {
  return (
    <div className="seg" role="tablist">
      {options.map((o) => {
        const active = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="tab"
            aria-selected={active}
            className={`seg__btn ${active ? (dark ? "active--dark" : "active") : ""}`}
            onClick={() => onChange(o.value)}
          >
            {o.label}
            {o.count !== undefined && (
              <span className="tabular" style={{ marginLeft: 6, opacity: active ? 0.85 : 0.6, fontSize: 11.5 }}>
                {o.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export function WeekNavigator({
  weekStart,
  onChange,
}: {
  weekStart: string;
  onChange: (ws: string) => void;
}) {
  const thisWeek = weekStartOf(new Date());
  const isCurrent = weekStart === thisWeek;
  return (
    <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
      <div
        style={{
          display: "inline-flex",
          alignItems: "center",
          background: "var(--surface)",
          border: "1px solid var(--hairline-strong)",
          borderRadius: "var(--r-pill)",
          padding: 3,
          gap: 2,
        }}
      >
        <button
          type="button"
          className="btn btn--ghost btn--sm"
          style={{ minHeight: 30, padding: "0 8px" }}
          aria-label="Tuần trước"
          onClick={() => onChange(addDays(weekStart, -7))}
        >
          <ChevronLeft size={15} />
        </button>
        <div style={{ padding: "0 10px", textAlign: "center", lineHeight: 1.2 }}>
          <div className="tabular" style={{ fontSize: 12.5, fontWeight: 600 }}>
            {weekLabel(weekStart)}
          </div>
          <div style={{ fontSize: 11, color: "var(--text-3)" }}>{relativeWeek(weekStart)}</div>
        </div>
        <button
          type="button"
          className="btn btn--ghost btn--sm"
          style={{ minHeight: 30, padding: "0 8px" }}
          aria-label="Tuần sau"
          onClick={() => onChange(addDays(weekStart, 7))}
        >
          <ChevronRight size={15} />
        </button>
      </div>
      {!isCurrent && (
        <button type="button" className="btn btn--secondary btn--sm" onClick={() => onChange(thisWeek)}>
          Tuần hiện tại
        </button>
      )}
    </div>
  );
}

/**
 * Segmented Radial Gauge (inspired by Crestview Hospital reference)
 * Draws 24 crisp rounded radial ticks around a 220° arc.
 */
export function RadialGauge({
  percent,
  valueLabel,
  subLabel,
  dangerRatio = 0,
}: {
  percent: number;
  valueLabel: string;
  subLabel: string;
  dangerRatio?: number;
}) {
  const totalTicks = 24;
  const clamped = Math.max(0, Math.min(100, Number.isFinite(percent) ? percent : 0));
  const filledTicks = Math.round((clamped / 100) * totalTicks);
  const dangerTicks = Math.min(totalTicks - filledTicks, Math.round((Number.isFinite(dangerRatio) ? Math.max(0, Math.min(1, dangerRatio)) : 0) * totalTicks));

  const startDeg = -205;
  const sweepDeg = 230;
  const cx = 110;
  const cy = 104;
  const rInner = 66;
  const rOuter = 86;

  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", width: "100%" }}>
      <svg viewBox="0 0 220 156" style={{ width: "100%", maxWidth: 236, overflow: "visible" }} role="img" aria-label={`${valueLabel} ${subLabel}`}>
        {Array.from({ length: totalTicks }).map((_, i) => {
          const deg = startDeg + (i / (totalTicks - 1)) * sweepDeg;
          const rad = (deg * Math.PI) / 180;
          const x1 = cx + rInner * Math.cos(rad);
          const y1 = cy + rInner * Math.sin(rad);
          const x2 = cx + rOuter * Math.cos(rad);
          const y2 = cy + rOuter * Math.sin(rad);

          let stroke = "#e6e5de";
          if (i < filledTicks) {
            stroke = "#16a34a";
          } else if (i >= totalTicks - dangerTicks && dangerTicks > 0) {
            stroke = "#dc2626";
          }

          return (
            <line
              key={i}
              x1={x1}
              y1={y1}
              x2={x2}
              y2={y2}
              stroke={stroke}
              strokeWidth="6.5"
              strokeLinecap="round"
            />
          );
        })}
        <text
          x={cx}
          y={cy + 4}
          textAnchor="middle"
          style={{
            fontSize: 30,
            fontWeight: 600,
            fill: "var(--text)",
            letterSpacing: "-0.03em",
            fontVariantNumeric: "tabular-nums",
          }}
        >
          {valueLabel}
        </text>
        <text
          x={cx}
          y={cy + 25}
          textAnchor="middle"
          style={{
            fontSize: 11.5,
            fontWeight: 500,
            fill: "var(--text-3)",
          }}
        >
          {subLabel}
        </text>
      </svg>
    </div>
  );
}

/**
 * 7-Day Staffing Pill Bar Chart (inspired by Crestview + AI-BL references)
 * Diagonal hatched background tracks + rounded pill bars with lime/ink highlight.
 */
export function WeeklyBarChart({
  items,
}: {
  items: {
    key: string;
    label: string;
    subLabel: string;
    assigned: number;
    required: number;
    hasShortage: boolean;
  }[];
}) {
  const safeCount = (value: number) => Number.isFinite(value) ? Math.max(0, value) : 0;
  const maxVal = Math.max(1, ...items.map((it) => Math.max(safeCount(it.required), safeCount(it.assigned))));
  if (!items.length) return <EmptyPanel title="Chưa có dữ liệu biểu đồ" description="Biểu đồ sẽ xuất hiện khi có dữ liệu định biên." />;

  return (
    <div style={{ display: "grid", gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))`, gap: 10, alignItems: "end", paddingTop: 12 }}>
      {items.map((it) => {
        const pct = Math.max(10, Math.round((safeCount(it.assigned) / maxVal) * 100));
        const reqPct = Math.max(12, Math.round((safeCount(it.required) / maxVal) * 100));
        return (
          <div key={it.key} style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 8 }}>
            <div
              className="tabular"
              style={{
                fontSize: 11,
                fontWeight: 600,
                padding: "2px 7px",
                borderRadius: 999,
                background: it.hasShortage ? "var(--danger-bg)" : "var(--surface-muted)",
                color: it.hasShortage ? "var(--danger)" : "var(--text-2)",
              }}
            >
              {it.assigned}/{it.required}
            </div>
            <div
              className="hatch-bg"
              style={{
                position: "relative",
                width: "100%",
                maxWidth: 44,
                height: 124,
                borderRadius: 12,
                backgroundColor: "var(--surface-muted)",
                border: "1px solid var(--hairline)",
                display: "flex",
                alignItems: "flex-end",
                overflow: "hidden",
              }}
              title={`${it.label} (${it.subLabel}): ${it.assigned}/${it.required} vị trí`}
            >
              {/* Target line */}
              <div
                style={{
                  position: "absolute",
                  left: 0,
                  right: 0,
                  bottom: `${reqPct}%`,
                  borderTop: "1px dashed rgba(20,20,18,0.22)",
                  pointerEvents: "none",
                }}
              />
              {/* Filled pill bar */}
              <div
                style={{
                  width: "100%",
                  height: `${pct}%`,
                  borderRadius: "10px 10px 0 0",
                  background: it.hasShortage ? "var(--primary-soft)" : "var(--primary)",
                  borderTop: it.hasShortage ? "1px solid rgba(20,20,18,0.12)" : "none",
                  transition: "height 0.3s var(--ease-out-quart)",
                }}
              />
            </div>
            <div style={{ textAlign: "center", lineHeight: 1.2 }}>
              <div style={{ fontSize: 12, fontWeight: 600, color: "var(--text)" }}>{it.label}</div>
              <div className="tabular" style={{ fontSize: 11, color: "var(--text-3)" }}>
                {it.subLabel}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function LoadingPanel({ rows = 4 }: { rows?: number }) {
  return (
    <div className="panel" aria-busy="true" aria-label="Đang tải dữ liệu">
      <div className="panel-body" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        {Array.from({ length: rows }).map((_, i) => (
          <div key={i} className="skeleton" style={{ height: i === 0 ? 22 : 44, width: i === 0 ? "38%" : "100%" }} />
        ))}
      </div>
    </div>
  );
}

export function ErrorPanel({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="banner banner--danger" role="alert">
      <div style={{ display: "flex", alignItems: "flex-start", gap: 10 }}>
        <AlertCircle size={18} style={{ flexShrink: 0, marginTop: 1 }} />
        <div>
          <div style={{ fontWeight: 600 }}>Không thể tải hoặc lưu dữ liệu</div>
          <div style={{ marginTop: 2 }}>{message}</div>
        </div>
      </div>
      {onRetry && (
        <button type="button" className="btn btn--secondary btn--sm" onClick={onRetry}>
          <RefreshCw size={14} /> Thử lại
        </button>
      )}
    </div>
  );
}

export function EmptyPanel({
  title,
  description,
  action,
  icon,
}: {
  title: string;
  description: string;
  action?: React.ReactNode;
  icon?: React.ReactNode;
}) {
  return (
    <div className="panel">
      <div
        className="panel-body"
        style={{
          padding: "44px 24px",
          textAlign: "center",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: 10,
        }}
      >
        <div
          aria-hidden="true"
          style={{
            width: 44,
            height: 44,
            borderRadius: 14,
            background: "var(--surface-muted)",
            border: "1px solid var(--hairline)",
            color: "var(--text-3)",
            display: "grid",
            placeItems: "center",
            marginBottom: 2,
          }}
        >
          {icon ?? <Inbox size={20} strokeWidth={1.75} />}
        </div>
        <div style={{ fontSize: 15.5, fontWeight: 600, letterSpacing: "-0.01em", color: "var(--text)" }}>{title}</div>
        <p style={{ fontSize: 13.5, color: "var(--text-2)", maxWidth: 440, lineHeight: 1.55 }}>{description}</p>
        {action && <div style={{ marginTop: 8 }}>{action}</div>}
      </div>
    </div>
  );
}

export function Drawer({
  open,
  onClose,
  title,
  subtitle,
  children,
  footer,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  const dialogRef = useRef<HTMLElement>(null);
  const closeRef = useRef(onClose);
  useEffect(() => { closeRef.current = onClose; }, [onClose]);

  useEffect(() => {
    if (!open) return;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const dialog = dialogRef.current;
    dialog?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); closeRef.current(); }
      if (e.key !== "Tab" || !dialog) return;
      const controls = Array.from(dialog.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]')).filter((el) => el.getClientRects().length > 0);
      const first = controls[0];
      const last = controls[controls.length - 1];
      if (!first) { e.preventDefault(); dialog.focus(); }
      else if (e.shiftKey && (document.activeElement === first || document.activeElement === dialog)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (document.activeElement === last || document.activeElement === dialog)) { e.preventDefault(); first.focus(); }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = previousOverflow;
      previouslyFocused?.focus();
    };
  }, [open]);

  return (
    <>
      <div className={`scrim ${open ? "open" : ""}`} onClick={onClose} aria-hidden={!open} />
      <aside ref={dialogRef} tabIndex={-1} inert={!open} aria-hidden={!open} className={`drawer ${open ? "open" : ""}`} role="dialog" aria-modal={open} aria-label={title}>
        <div className="drawer__head">
          <div>
            <h2 style={{ fontSize: 17.5, fontWeight: 600, letterSpacing: "-0.02em" }}>{title}</h2>
            {subtitle && <p style={{ fontSize: 13, color: "var(--text-2)", marginTop: 2 }}>{subtitle}</p>}
          </div>
          <button
            type="button"
            className="btn btn--ghost btn--sm"
            style={{ minHeight: 32, padding: "0 8px" }}
            onClick={onClose}
            aria-label="Đóng"
          >
            <X size={17} />
          </button>
        </div>
        <div className="drawer__body">{children}</div>
        {footer && <div className="drawer__foot">{footer}</div>}
      </aside>
    </>
  );
}
