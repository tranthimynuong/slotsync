import type { CoreRole } from "./types";

export const DEMO_PASSWORD = "SlotSync@2027";
export const DEMO_ACCOUNTS_ENABLED = process.env.NEXT_PUBLIC_ENABLE_DEMO_ACCOUNTS === "true";

export interface DemoAccount {
  email: string;
  role: CoreRole;
  code: string;
  shortLabel: string;
}

export const DEMO_ACCOUNTS: DemoAccount[] = [
  { email: "admin@slotsync.vn", role: "admin", code: "ADMIN", shortLabel: "Admin" },
  { email: "manager@slotsync.vn", role: "manager", code: "MANAGER", shortLabel: "Manager" },
  { email: "team_lead@slotsync.vn", role: "team_lead", code: "TEAM_LEAD", shortLabel: "Team Lead" },
  { email: "hr@slotsync.vn", role: "hr", code: "HR", shortLabel: "HR" },
  { email: "employee@slotsync.vn", role: "employee", code: "EMPLOYEE", shortLabel: "Employee" },
];
