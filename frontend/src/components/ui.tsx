"use client";

import React, { useEffect } from "react";
import { AlertCircle, ChevronLeft, ChevronRight, RefreshCw, X } from "lucide-react";
import { addDays, relativeWeek, weekLabel, weekStartOf } from "@/lib/time";

export function Badge({
  tone = "neutral",
  children,
}: {
  tone?: "neutral" | "accent" | "ok" | "warn" | "danger";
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
              <span className="tabular" style={{ marginLeft: 6, opacity: active ? 0.8 : 0.6, fontSize: 11.5 }}>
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
          style={{ minHeight: 32, padding: "0 9px" }}
          aria-label="Tuần trước"
          onClick={() => onChange(addDays(weekStart, -7))}
        >
          <ChevronLeft size={16} />
        </button>
        <div style={{ padding: "0 10px", textAlign: "center", lineHeight: 1.2 }}>
          <div className="tabular" style={{ fontSize: 13, fontWeight: 650 }}>
            {weekLabel(weekStart)}
          </div>
          <div style={{ fontSize: 11, color: "var(--text-3)" }}>{relativeWeek(weekStart)}</div>
        </div>
        <button
          type="button"
          className="btn btn--ghost btn--sm"
          style={{ minHeight: 32, padding: "0 9px" }}
          aria-label="Tuần sau"
          onClick={() => onChange(addDays(weekStart, 7))}
        >
          <ChevronRight size={16} />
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
          <div style={{ fontWeight: 650 }}>Không thể tải hoặc lưu dữ liệu</div>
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
}: {
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="panel">
      <div
        className="panel-body"
        style={{
          padding: "40px 24px",
          textAlign: "center",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: 8,
        }}
      >
        <div style={{ fontSize: 16, fontWeight: 650, letterSpacing: "-0.01em" }}>{title}</div>
        <p style={{ fontSize: 13.5, color: "var(--text-2)", maxWidth: 440 }}>{description}</p>
        {action && <div style={{ marginTop: 10 }}>{action}</div>}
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
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  return (
    <>
      <div className={`scrim ${open ? "open" : ""}`} onClick={onClose} aria-hidden={!open} />
      <aside className={`drawer ${open ? "open" : ""}`} role="dialog" aria-modal={open} aria-label={title}>
        <div className="drawer__head">
          <div>
            <h2 style={{ fontSize: 18, fontWeight: 700, letterSpacing: "-0.02em" }}>{title}</h2>
            {subtitle && <p style={{ fontSize: 13, color: "var(--text-2)", marginTop: 2 }}>{subtitle}</p>}
          </div>
          <button
            type="button"
            className="btn btn--ghost btn--sm"
            style={{ minHeight: 34, padding: "0 8px" }}
            onClick={onClose}
            aria-label="Đóng"
          >
            <X size={18} />
          </button>
        </div>
        <div className="drawer__body">{children}</div>
        {footer && <div className="drawer__foot">{footer}</div>}
      </aside>
    </>
  );
}
