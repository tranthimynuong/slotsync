"use client";

import { rawRequest } from "./http";

export interface AIParsePreferenceResponse {
  preferred_dates: string[];
  avoid_dates: string[];
  preferred_shift_kind: "ANY" | "DAY" | "NIGHT";
  avoid_shift_kind: "NONE" | "DAY" | "NIGHT";
  reason: string;
  warnings: string[];
}

export const aiApi = {
  copilot: (prompt: string) =>
    rawRequest<{ reply: string; model: string }>("POST", "/ai/copilot", {
      body: { prompt },
    }),
  parsePreference: (text: string, week_start: string) =>
    rawRequest<AIParsePreferenceResponse>("POST", "/ai/parse-preference", {
      body: { text, week_start },
    }),
};
