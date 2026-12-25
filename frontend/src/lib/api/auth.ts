"use client";

import type { LoginResponse, Me } from "../types";
import { clearTokens, rawRequest, refreshAccessToken, setTokens } from "./http";
import { mapMe, type V5Me, type V5TokenResponse } from "./mappers";

export const authApi = {
  login: async (email: string, password: string): Promise<LoginResponse> => {
    const res = await rawRequest<V5TokenResponse>("POST", "/auth/login", {
      body: { email, password },
      skipAuthEvent: true,
      skipRefresh: true,
    });
    setTokens(res.access_token, res.refresh_token);
    const me = mapMe(res.user);
    return {
      access_token: res.access_token,
      refresh_token: res.refresh_token,
      token_type: "bearer",
      expires_in: 3600,
      role: me.role,
      user_id: me.user_id,
      employee_id: me.employee_id,
      email: me.email,
      name: me.name,
      permissions: me.permissions,
      user: me,
    };
  },

  refresh: async (): Promise<string | null> => refreshAccessToken(),

  me: async (): Promise<Me> => {
    const u = await rawRequest<V5Me>("GET", "/me");
    return mapMe(u);
  },

  logout: async (): Promise<{ ok: boolean }> => {
    await rawRequest("POST", "/auth/logout", { skipAuthEvent: true, skipRefresh: true });
    clearTokens();
    return { ok: true };
  },

  changePassword: (current_password: string, new_password: string) =>
    rawRequest<{ message: string }>("POST", "/me/password", {
      body: { current_password, new_password },
    }),
};
