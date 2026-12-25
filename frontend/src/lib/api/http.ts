"use client";

import type { ApiErrorBody } from "../types";

export const API_BASE = process.env.NEXT_PUBLIC_API_BASE ?? "http://127.0.0.1:8000";
const TOKEN_KEY = "slotsync-token";
const REFRESH_TOKEN_KEY = "slotsync-refresh-token";

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "ApiError";
  }
}

const REFERENCE_CACHE_TTL_MS = 3000;
const REFERENCE_CACHE_PATHS = new Set([
  "/positions",
  "/capabilities",
  "/shift-templates",
  "/teams",
  "/rule-versions",
]);
const inFlightGets = new Map<string, Promise<unknown>>();
const referenceGetCache = new Map<string, { expiresAt: number; data: unknown }>();

function clearGetCache() {
  inFlightGets.clear();
  referenceGetCache.clear();
}

export function getToken(): string | null {
  if (typeof window === "undefined") return null;
  return localStorage.getItem(TOKEN_KEY);
}

export function getRefreshToken(): string | null {
  if (typeof window === "undefined") return null;
  return localStorage.getItem(REFRESH_TOKEN_KEY);
}

export function setTokens(accessToken: string | null, refreshToken?: string | null) {
  if (typeof window === "undefined") return;
  if (accessToken) localStorage.setItem(TOKEN_KEY, accessToken);
  else localStorage.removeItem(TOKEN_KEY);
  if (refreshToken !== undefined) {
    if (refreshToken) localStorage.setItem(REFRESH_TOKEN_KEY, refreshToken);
    else localStorage.removeItem(REFRESH_TOKEN_KEY);
  }
  clearGetCache();
}

export function setToken(token: string | null) {
  setTokens(token);
}

export function clearTokens() {
  setTokens(null, null);
}

type UnauthListener = (message: string) => void;
const unauthListeners = new Set<UnauthListener>();
export function onUnauthenticated(fn: UnauthListener) {
  unauthListeners.add(fn);
  return () => {
    unauthListeners.delete(fn);
  };
}

export function makeIdempotencyKey(prefix = "idem"): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

let refreshPromise: Promise<string | null> | null = null;

export async function refreshAccessToken(): Promise<string | null> {
  if (refreshPromise) return refreshPromise;
  const rt = getRefreshToken();
  if (!rt) return null;

  refreshPromise = (async () => {
    try {
      const res = await fetch(`${API_BASE}/api/v1/auth/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refresh_token: rt }),
      });
      if (!res.ok) {
        clearTokens();
        return null;
      }
      const data = (await res.json().catch(() => null)) as {
        access_token?: string;
        refresh_token?: string;
      } | null;
      if (!data?.access_token) {
        clearTokens();
        return null;
      }
      setTokens(data.access_token, data.refresh_token ?? rt);
      return data.access_token;
    } catch {
      clearTokens();
      return null;
    } finally {
      refreshPromise = null;
    }
  })();

  return refreshPromise;
}

function parseErrorPayload(
  data: unknown,
  status: number,
): { code: string; message: string; details: Record<string, unknown> } {
  const errBody = data as ApiErrorBody | null;

  if (errBody?.error) {
    const code = errBody.error.code ?? "UNKNOWN_ERROR";
    const rawDetails = errBody.error.details;
    const details: Record<string, unknown> = Array.isArray(rawDetails)
      ? { validation: rawDetails }
      : (rawDetails ?? {});
    let message = errBody.error.message ?? `Yêu cầu thất bại (HTTP ${status})`;
    if (Array.isArray(rawDetails) && rawDetails.length > 0 && code === "ERR_VALIDATION") {
      const joined = rawDetails
        .map((item) =>
          typeof item === "object" && item && "msg" in item
            ? String((item as { msg?: unknown }).msg ?? "")
            : String(item),
        )
        .filter(Boolean)
        .join("; ");
      if (joined) message = joined;
    }
    return { code, message, details };
  }

  if (errBody?.detail !== undefined) {
    if (typeof errBody.detail === "string") {
      return {
        code: status === 422 ? "ERR_VALIDATION" : "HTTP_ERROR",
        message: errBody.detail,
        details: {},
      };
    }
    if (Array.isArray(errBody.detail)) {
      const joined = errBody.detail
        .map((item) => {
          const msg = item?.msg ? String(item.msg) : "";
          const loc = Array.isArray(item?.loc) ? item.loc.slice(1).join(".") : "";
          return loc && msg ? `${loc}: ${msg}` : msg;
        })
        .filter(Boolean)
        .join("; ");
      return {
        code: "ERR_VALIDATION",
        message: joined || "Dữ liệu đầu vào không hợp lệ.",
        details: { validation: errBody.detail },
      };
    }
  }

  return {
    code: "UNKNOWN_ERROR",
    message: `Yêu cầu thất bại (HTTP ${status})`,
    details: {},
  };
}

export interface RequestOptions {
  body?: unknown;
  idempotencyKey?: string;
  skipAuthEvent?: boolean;
  skipRefresh?: boolean;
  _retried?: boolean;
}

export async function rawRequest<T>(
  method: string,
  path: string,
  opts: RequestOptions = {},
): Promise<T> {
  const token = getToken();
  const isGet = method === "GET";
  const cacheKey = `${token ?? ""}::${path}`;

  if (!isGet) {
    clearGetCache();
  } else {
    if (REFERENCE_CACHE_PATHS.has(path)) {
      const hit = referenceGetCache.get(cacheKey);
      if (hit && hit.expiresAt > Date.now()) {
        return hit.data as T;
      }
      referenceGetCache.delete(cacheKey);
    }
    const existing = inFlightGets.get(cacheKey);
    if (existing) {
      return existing as Promise<T>;
    }
  }

  const exec = async (): Promise<T> => {
    const activeToken = getToken();
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (activeToken) headers.Authorization = `Bearer ${activeToken}`;
    if (opts.idempotencyKey) headers["Idempotency-Key"] = opts.idempotencyKey;

    const res = await fetch(`${API_BASE}/api/v1${path}`, {
      method,
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    const status = res.status;
    const data: unknown =
      status === 204
        ? null
        : await res.json().catch(() => {
            if (res.ok) {
              throw new ApiError(
                status,
                "INVALID_RESPONSE",
                "Máy chủ trả về dữ liệu không hợp lệ. Vui lòng thử lại.",
              );
            }
            return null;
          });

    if (
      status === 401 &&
      !opts._retried &&
      !opts.skipRefresh &&
      path !== "/auth/login" &&
      path !== "/auth/refresh"
    ) {
      const refreshed = await refreshAccessToken();
      if (refreshed) {
        return rawRequest<T>(method, path, { ...opts, _retried: true });
      }
    }

    if (status >= 400) {
      const { code, message, details } = parseErrorPayload(data, status);
      if (status === 401 && !opts.skipAuthEvent && path !== "/auth/login") {
        clearTokens();
        unauthListeners.forEach((fn) => fn(message));
      }
      throw new ApiError(status, code, message, details);
    }

    if (isGet && REFERENCE_CACHE_PATHS.has(path)) {
      referenceGetCache.set(cacheKey, { expiresAt: Date.now() + REFERENCE_CACHE_TTL_MS, data });
    }
    return data as T;
  };

  if (!isGet) {
    return exec();
  }

  const promise = exec().finally(() => {
    inFlightGets.delete(cacheKey);
  });
  inFlightGets.set(cacheKey, promise);
  return promise;
}
