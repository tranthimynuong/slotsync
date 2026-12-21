"use client";

import React, { useState } from "react";
import { Send, Sparkles, X } from "lucide-react";
import { aiApi } from "@/lib/api/ai";
import type { Role } from "@/lib/types";

export function AiCopilotDrawer({
  open,
  onClose,
  role,
}: {
  open: boolean;
  onClose: () => void;
  role: Role | null;
}) {
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [messages, setMessages] = useState<Array<{ from: "user" | "ai"; text: string }>>([
    {
      from: "ai",
      text: "Xin chào! Mình là Trợ lý AI SlotSync. Bạn cần tra cứu nhanh lịch 3 ca 8 tiếng, quy tắc nghỉ 12h hay hướng dẫn thao tác?",
    },
  ]);

  if (!open) return null;

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    const prompt = input.trim();
    if (!prompt || busy) return;
    setMessages((prev) => [...prev, { from: "user", text: prompt }]);
    setInput("");
    setBusy(true);
    try {
      const res = await aiApi.copilot(prompt);
      setMessages((prev) => [...prev, { from: "ai", text: res.reply }]);
    } catch (err) {
      setMessages((prev) => [...prev, { from: "ai", text: (err as Error).message }]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-label="Trợ lý AI SlotSync"
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 60,
        background: "rgba(20, 37, 75, 0.25)",
        display: "flex",
        justifyContent: "flex-end",
      }}
      onClick={onClose}
    >
      <div
        style={{
          width: "min(400px, 100vw)",
          height: "100%",
          background: "var(--surface)",
          borderLeft: "1px solid var(--hairline-strong)",
          display: "flex",
          flexDirection: "column",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="panel-head">
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Sparkles size={16} style={{ color: "var(--primary)" }} />
            <strong style={{ fontSize: 14 }}>Trợ lý AI · {role?.toUpperCase() ?? "SLOTSYNC"}</strong>
          </div>
          <button type="button" className="btn btn--ghost btn--sm" onClick={onClose} aria-label="Đóng">
            <X size={16} />
          </button>
        </div>

        <div style={{ flex: 1, overflowY: "auto", padding: 14, display: "flex", flexDirection: "column", gap: 10 }}>
          {messages.map((m, idx) => (
            <div
              key={idx}
              style={{
                alignSelf: m.from === "user" ? "flex-end" : "flex-start",
                maxWidth: "88%",
                padding: "9px 12px",
                borderRadius: 10,
                fontSize: 13,
                lineHeight: 1.5,
                whiteSpace: "pre-wrap",
                background: m.from === "user" ? "var(--primary)" : "var(--surface-muted)",
                color: m.from === "user" ? "#ffffff" : "var(--text)",
                border: m.from === "user" ? "none" : "1px solid var(--hairline)",
              }}
            >
              {m.text}
            </div>
          ))}
        </div>

        <form onSubmit={send} style={{ padding: 12, borderTop: "1px solid var(--hairline)", display: "flex", gap: 8 }}>
          <input
            className="input"
            placeholder="Hỏi về ca 8h, OT, nghỉ phép…"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            disabled={busy}
            style={{ flex: 1, minHeight: 36, height: 36 }}
          />
          <button type="submit" className="btn btn--primary btn--sm" disabled={busy || !input.trim()} aria-label="Gửi">
            <Send size={14} />
          </button>
        </form>
      </div>
    </div>
  );
}
