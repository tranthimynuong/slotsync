import type { Role } from "./types";

export const DEMO_PASSWORD = "SlotSync@2027";

export interface DemoAccount {
  email: string;
  role: Role;
  code: string;
  shortLabel: string;
}

export const DEMO_ACCOUNTS: DemoAccount[] = [
  { email: "admin@slotsync.vn", role: "admin", code: "ADMIN", shortLabel: "Admin" },
  { email: "manager@slotsync.vn", role: "manager", code: "MANAGER", shortLabel: "Manager" },
  { email: "shift_lead@slotsync.vn", role: "shift_lead", code: "SHIFT_LEAD", shortLabel: "Shift Lead" },
  { email: "team_lead@slotsync.vn", role: "team_lead", code: "TEAM_LEAD", shortLabel: "Team Lead" },
  { email: "hr@slotsync.vn", role: "hr", code: "HR", shortLabel: "HR" },
  { email: "employee@slotsync.vn", role: "employee", code: "EMPLOYEE", shortLabel: "Employee" },
];
