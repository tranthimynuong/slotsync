"use client";

import React, { createContext, useCallback, useContext, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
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
    if (!token) {
      setUser(null);
      setLoading(false);
      return;
    }
    try {
      const me = await api.me();
      setUser(me);
    } catch {
      setToken(null);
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
    setExpiredMessage(null);
    const me: Me = res.user ?? {
      user_id: res.user_id,
      role: res.role,
      employee_id: res.employee_id,
      email: res.email ?? email,
      name: res.name,
      permissions: res.permissions ?? [],
    };
    setUser(me);
    return me;
  }, []);

  const logout = useCallback(async () => {
    try {
      await api.logout();
    } catch {
      /* bỏ qua */
    }
    setToken(null);
    setUser(null);
    router.replace("/login");
  }, [router]);

  const clearExpired = useCallback(() => setExpiredMessage(null), []);

  return (
    <AuthContext.Provider value={{ user, loading, expiredMessage, login, logout, refreshUser, clearExpired, toast }}>
      {children}
      <div className="toast-stack" aria-live="polite" aria-atomic="true">
        {toasts.map((t) => (
          <div key={t.id} className={`toast toast--${t.tone}`}>
            <span className="toast__dot" />
            <span>{t.text}</span>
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
