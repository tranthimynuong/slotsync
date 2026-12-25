"use client";

import React, { createContext, useCallback, useContext, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { AlertCircle, AlertTriangle, CheckCircle2, Info, X } from "lucide-react";
import { api, getToken, onUnauthenticated, setToken } from "./api";
import type { Me } from "./types";

interface ToastItem {
  id: string;
  tone: "info" | "success" | "warning" | "error";
  text: string;
}

interface AuthContextValue {
  user: Me | null;
  loading: boolean;
  expiredMessage: string | null;
  login: (email: string, password: string) => Promise<Me>;
  logout: () => Promise<void>;
  refreshUser: () => Promise<void>;
  clearExpired: () => void;
  toast: (text: string, tone?: ToastItem["tone"]) => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AppProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const [user, setUser] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const [expiredMessage, setExpiredMessage] = useState<string | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const toast = useCallback((text: string, tone: ToastItem["tone"] = "info") => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setToasts((prev) => [...prev.slice(-3), { id, tone, text }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4200);
  }, []);

  const refreshUser = useCallback(async () => {
    const token = getToken();
    const refreshToken = getRefreshToken();
    if (!token && !refreshToken) {
      setUser(null);
      setLoading(false);
      return;
    }
    // Tránh bắn GET /api/v1/me gây 401 khi access token cũ đã hết hạn và không có refresh token
    if ((!token || isTokenExpired(token)) && !refreshToken) {
      clearTokens();
      setUser(null);
      setLoading(false);
      return;
    }
    const onLoginPage = typeof window !== "undefined" && window.location.pathname === "/login";
    try {
      const me = await api.me({ skipAuthEvent: onLoginPage });
      setUser(me);
    } catch {
      clearTokens();
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshUser();
  }, [refreshUser]);

  useEffect(() => {
    return onUnauthenticated((msg) => {
      setUser(null);
      setExpiredMessage(msg || "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.");
      router.replace("/login");
    });
  }, [router]);

  const login = useCallback(async (email: string, password: string) => {
    const res = await api.login(email, password);
    setToken(res.access_token);
    if (res.refresh_token) setRefreshToken(res.refresh_token);
    setExpiredMessage(null);
    const me = res.user ?? (await api.me());
    setUser(me);
    return me;
  }, []);

  const logout = useCallback(async () => {
    try {
      await api.logout();
    } catch {
      /* bỏ qua */
    }
    clearTokens();
    setUser(null);
    router.replace("/login");
  }, [router]);

  const clearExpired = useCallback(() => setExpiredMessage(null), []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const toastIcon = (tone: ToastItem["tone"]) => {
    if (tone === "success") return <CheckCircle2 size={17} strokeWidth={2} />;
    if (tone === "warning") return <AlertTriangle size={17} strokeWidth={2} />;
    if (tone === "error") return <AlertCircle size={17} strokeWidth={2} />;
    return <Info size={17} strokeWidth={2} />;
  };

  return (
    <AuthContext.Provider value={{ user, loading, expiredMessage, login, logout, refreshUser, clearExpired, toast }}>
      {children}
      <div className="toast-stack" aria-live="polite" aria-atomic="true">
        {toasts.map((t) => (
          <div key={t.id} className={`toast toast--${t.tone}`} role={t.tone === "error" ? "alert" : "status"}>
            <span className="toast__icon" aria-hidden="true">{toastIcon(t.tone)}</span>
            <span className="toast__text">{t.text}</span>
            <button
              type="button"
              className="toast__close"
              onClick={() => dismissToast(t.id)}
              aria-label="Đóng thông báo"
            >
              <X size={14} />
            </button>
          </div>
        ))}
      </div>
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth phải dùng bên trong AppProvider");
  return ctx;
}
