import { getToken } from "@/lib/api";

const BASE = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000/api/v1";

export interface AIParsePreferenceResponse {
  preferred_dates: string[];
  avoid_dates: string[];
  preferred_shift_kind: "ANY" | "DAY" | "NIGHT";
  avoid_shift_kind: "NONE" | "DAY" | "NIGHT";
  reason: string;
  warnings: string[];
}

async function aiPost<T>(path: string, body: unknown): Promise<T> {
  const token = getToken();
  const res = await fetch(`${BASE}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err?.detail || `Lỗi AI (${res.status})`);
  }
  return res.json() as Promise<T>;
}

export const aiApi = {
  copilot: (prompt: string) => aiPost<{ reply: string; model: string }>("/ai/copilot", { prompt }),
  parsePreference: (text: string, week_start: string) =>
    aiPost<AIParsePreferenceResponse>("/ai/parse-preference", { text, week_start }),
};
