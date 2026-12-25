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
          borderRadius: "var(--r-chip)",
          padding: 4,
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
