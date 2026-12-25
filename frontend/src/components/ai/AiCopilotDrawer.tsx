"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, Send, Sparkles, X } from "lucide-react";
import { aiApi } from "@/lib/api/ai";
import { ROLE_LABELS } from "@/lib/rbac";
import type { CoreRole, Role } from "@/lib/types";

interface ChatMessage {
  from: "user" | "ai";
  text: string;
}

const INITIAL_MESSAGE: ChatMessage = {
  from: "ai",
  text: "Xin chào! Mình là Trợ lý AI SlotSync. Bạn cần tra cứu nhanh lịch 3 ca 8 tiếng, quy tắc nghỉ 12h hay hướng dẫn thao tác?",
};

const QUICK_PROMPTS: Record<CoreRole, Array<{ label: string; prompt: string }>> = {
  admin: [
    {
      label: "Phạm vi 5 vai trò",
      prompt: "Tóm tắt quyền hạn của 5 vai trò ADMIN, MANAGER, TEAM_LEAD, HR và EMPLOYEE trong SlotSync.",
    },
    {
      label: "Nhật ký kiểm toán",
      prompt: "Những thao tác quản trị nào được ghi nhận trong nhật ký audit_logs?",
    },
  ],
  manager: [
    {
      label: "Quy tắc nghỉ 12h",
      prompt: "Giải thích quy tắc nghỉ tối thiểu 12h giữa hai ca (BR03) và cách xử lý khi thiếu nhân sự.",
    },
    {
      label: "Xử lý sự cố trong ca",
      prompt: "Khi nhân viên nghỉ khẩn cấp giữa ca (BR09/BR10), quản lý cần thực hiện các bước nào?",
    },
  ],
  team_lead: [
    {
      label: "Xác nhận chấm công tổ",
      prompt: "Hướng dẫn tổ trưởng xác nhận chấm công tổ và rà soát chênh lệch giờ làm.",
    },
    {
      label: "Đề xuất điều chuyển",
      prompt: "Cách gửi đề xuất điều chuyển nhân sự hỗ trợ khi tổ thiếu người ở một đoạn ca?",
    },
  ],
  hr: [
    {
      label: "Nhập CSV máy vân tay",
      prompt: "File CSV từ máy chấm công vân tay cần những cột nào để nhập vào hệ thống?",
    },
    {
      label: "Khóa công & tính lương",
      prompt: "Quy trình khóa bảng công tháng và chạy bảng lương nháp đến trạng thái PAID gồm những bước nào?",
    },
  ],
  employee: [
    {
      label: "Lịch 3 ca 8h & đổi ca",
      prompt: "Hướng dẫn xem lịch 3 ca 8 tiếng của tôi và gửi yêu cầu đổi ca / nhượng ca.",
    },
    {
      label: "Nghỉ phép & tăng ca",
      prompt: "Quy định gửi đơn nghỉ theo kế hoạch, nghỉ khẩn cấp và xác nhận tăng ca là gì?",
    },
  ],
};

function normalizeCoreRole(role: Role | null): CoreRole | null {
  if (!role) return null;
  return role === "shift_lead" ? "manager" : role;
}

export function AiCopilotDrawer({
  open,
  onClose,
  role,
  userKey = null,
}: {
  open: boolean;
  onClose: () => void;
  role: Role | null;
  userKey?: string | null;
}) {
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([INITIAL_MESSAGE]);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  const userKeyRef = useRef(userKey);

  useEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    userKeyRef.current = userKey;
    setMessages([INITIAL_MESSAGE]);
    setInput("");
    setBusy(false);
  }, [userKey]);

  useEffect(() => {
    if (!open) return;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const rafId = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closeRef.current();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previousOverflow;
      previouslyFocused?.focus();
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const el = listRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [open, messages, busy]);

  const sendPrompt = useCallback(
    async (rawPrompt: string) => {
      const prompt = rawPrompt.trim();
      if (!prompt || busy) return;
      const scopeUserKey = userKeyRef.current;
      setMessages((prev) => [...prev, { from: "user", text: prompt }]);
      setInput("");
      setBusy(true);
      try {
        const res = await aiApi.copilot(prompt);
        if (userKeyRef.current !== scopeUserKey) return;
        setMessages((prev) => [...prev, { from: "ai", text: res.reply }]);
      } catch (err) {
        if (userKeyRef.current !== scopeUserKey) return;
        setMessages((prev) => [...prev, { from: "ai", text: (err as Error).message }]);
      } finally {
        if (userKeyRef.current === scopeUserKey) {
          setBusy(false);
        }
      }
    },
    [busy],
  );

  if (!open) return null;

  const coreRole = normalizeCoreRole(role);
  const roleLabel = coreRole ? ROLE_LABELS[coreRole] : "SLOTSYNC";
  const quickPrompts = coreRole ? QUICK_PROMPTS[coreRole] : QUICK_PROMPTS.employee;

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    await sendPrompt(input);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Trợ lý AI SlotSync"
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 100,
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
          overscrollBehavior: "contain",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="panel-head">
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Sparkles size={16} style={{ color: "var(--primary)" }} />
            <strong style={{ fontSize: 14 }}>Trợ lý AI · {roleLabel}</strong>
          </div>
          <button type="button" className="btn btn--ghost btn--sm" onClick={onClose} aria-label="Đóng">
            <X size={16} />
          </button>
        </div>

        <div
          style={{
            padding: "10px 14px",
            borderBottom: "1px solid var(--hairline)",
            background: "var(--surface-muted)",
            display: "flex",
            flexWrap: "wrap",
            gap: 6,
          }}
          aria-label="Gợi ý câu hỏi nhanh"
        >
          {quickPrompts.map((item) => (
            <button
              key={item.label}
              type="button"
              className="btn btn--secondary btn--sm"
              style={{ minHeight: 30, fontSize: 12, padding: "0 10px" }}
              disabled={busy}
              onClick={() => void sendPrompt(item.prompt)}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div
          ref={listRef}
          style={{ flex: 1, overflowY: "auto", padding: 14, display: "flex", flexDirection: "column", gap: 10 }}
        >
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
          {busy && (
            <div
              role="status"
              aria-live="polite"
              style={{
                alignSelf: "flex-start",
                display: "inline-flex",
                alignItems: "center",
                gap: 8,
                padding: "9px 12px",
                borderRadius: 10,
                fontSize: 13,
                background: "var(--surface-muted)",
                color: "var(--text-2)",
                border: "1px solid var(--hairline)",
              }}
            >
              <Loader2 size={14} className="spin" />
              <span>Đang trả lời…</span>
            </div>
          )}
        </div>

        <form onSubmit={send} style={{ padding: 12, borderTop: "1px solid var(--hairline)", display: "flex", gap: 8 }}>
          <input
            ref={inputRef}
            className="input"
            placeholder="Hỏi về ca 8h, OT, nghỉ phép…"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            disabled={busy}
            style={{ flex: 1, minHeight: 36, height: 36 }}
          />
          <button type="submit" className="btn btn--primary btn--sm" disabled={busy || !input.trim()} aria-label="Gửi">
            {busy ? <Loader2 size={14} className="spin" /> : <Send size={14} />}
          </button>
        </form>
      </div>
    </div>
  );
}
