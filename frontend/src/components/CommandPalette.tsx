"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, Search, X } from "lucide-react";

export interface CommandItem {
  id: string;
  label: string;
  group: string;
  hint?: string;
  icon?: React.ReactNode;
  href?: string;
  onSelect?: () => void;
}

function normalizeVi(str: string): string {
  return str
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase();
}

export function CommandPalette({
  open,
  onClose,
  items,
}: {
  open: boolean;
  onClose: () => void;
  items: CommandItem[];
}) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const filtered = useMemo(() => {
    const q = normalizeVi(query.trim());
    if (!q) return items;
    return items.filter(
      (it) =>
        normalizeVi(it.label).includes(q) ||
        normalizeVi(it.group).includes(q) ||
        (it.hint && normalizeVi(it.hint).includes(q)),
    );
  }, [items, query]);

  useEffect(() => {
    if (!open) return;
    const activeEl = listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    activeEl?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, open]);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActiveIndex(0);
    const t = window.setTimeout(() => inputRef.current?.focus(), 10);
    return () => window.clearTimeout(t);
  }, [open]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  const execute = (item: CommandItem) => {
    onClose();
    if (item.onSelect) {
      item.onSelect();
    } else if (item.href) {
      router.push(item.href);
    }
  };

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setActiveIndex((i) => (filtered.length ? (i + 1) % filtered.length : 0));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setActiveIndex((i) => (filtered.length ? (i - 1 + filtered.length) % filtered.length : 0));
      } else if (e.key === "Enter" && filtered[activeIndex]) {
        e.preventDefault();
        execute(filtered[activeIndex]);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, filtered, activeIndex]);

  if (!open) return null;

  const grouped = new Map<string, CommandItem[]>();
  for (const item of filtered) {
    const list = grouped.get(item.group) ?? [];
    list.push(item);
    grouped.set(item.group, list);
  }

  let flatIndex = 0;

  return (
    <div className="cmd-backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-label="Tìm kiếm và điều hướng nhanh">
      <div className="cmd-dialog" onClick={(e) => e.stopPropagation()}>
        <div className="cmd-head">
          <Search size={17} style={{ color: "var(--text-3)", flexShrink: 0 }} />
          <input
            ref={inputRef}
            type="text"
            className="cmd-input"
            placeholder="Đi tới trang, chức năng hoặc thao tác nhanh…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Tìm kiếm trang hoặc thao tác"
          />
          <button
            type="button"
            className="btn btn--ghost btn--sm"
            style={{ minHeight: 28, padding: "0 6px" }}
            onClick={onClose}
            aria-label="Đóng"
          >
            <X size={15} />
          </button>
        </div>

        <div ref={listRef} className="cmd-list" role="listbox">
          {filtered.length === 0 ? (
            <div style={{ padding: "28px 16px", textAlign: "center", color: "var(--text-3)", fontSize: 13 }}>
              Không tìm thấy mục nào khớp với &ldquo;{query}&rdquo;.
            </div>
          ) : (
            Array.from(grouped.entries()).map(([group, groupItems]) => (
              <div key={group}>
                <div className="cmd-group-label">{group}</div>
                {groupItems.map((item) => {
                  const idx = flatIndex++;
                  const isActive = idx === activeIndex;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      className={`cmd-item ${isActive ? "cmd-item--active" : ""}`}
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => execute(item)}
                    >
                      <span className="cmd-item__left">
                        {item.icon}
                        <span>{item.label}</span>
                      </span>
                      <span className="cmd-item__hint">
                        {item.hint ?? <ArrowRight size={13} />}
                      </span>
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>

        <div className="cmd-foot">
          <span>↑↓ để chọn · Enter để mở</span>
          <span>Esc để đóng</span>
        </div>
      </div>
    </div>
  );
}
