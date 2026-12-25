"use client";

import { adminApi } from "./api/admin";
import { aiApi } from "./api/ai";
import { attendanceApi } from "./api/attendance";
import { authApi } from "./api/auth";
import { hrApi } from "./api/hr";
import { payrollApi } from "./api/payroll";
import { planningApi } from "./api/planning";
import { requestsApi } from "./api/requests";
import { schedulingApi } from "./api/scheduling";

export {
  API_BASE,
  ApiError,
  clearTokens,
  getRefreshToken,
  getToken,
  makeIdempotencyKey,
  onUnauthenticated,
  refreshAccessToken,
  setToken,
  setTokens,
} from "./api/http";

export { CYCLE_ANCHOR, inferShiftCode, inferShiftType, shiftLabel } from "./api/mappers";

export { aiApi, type AIParsePreferenceResponse } from "./api/ai";
export { authApi } from "./api/auth";
export { hrApi } from "./api/hr";
export {
  planningApi,
  type AnnualPlan,
  type AnnualStaffingRule,
  type MonthlyDay,
  type MonthlyPlan,
  type MonthlyRequirement,
  type OperatingDay,
  type OvertimeRegistration,
  type WeeklyCutoff,
} from "./api/planning";
export {
  schedulingApi,
  type ActiveRules,
  type DashboardData,
  type RuleVersion,
  type RuleVersionInput,
} from "./api/scheduling";
export { requestsApi, type TransferProposal } from "./api/requests";
export {
  attendanceApi,
  type AttendanceAdjustment,
  type AttendanceEntry,
  type AttendanceEvent,
  type AttendanceEventImportError,
  type AttendanceEventImportItem,
  type AttendanceEventImportRequest,
  type AttendanceEventImportResult,
  type EmploymentTerm,
  type EmploymentTermInput,
  type TimesheetLine,
  type TimesheetPeriod,
  type TimesheetPeriodBlocker,
  type TimesheetPeriodHistory,
  type TimesheetPeriodReadiness,
} from "./api/attendance";
export {
  payrollApi,
  type CompensationTerm,
  type CompensationTermInput,
  type EmployeeAccrual,
  type PayrollPeriod,
  type PayrollPolicy,
  type PayrollRun,
  type Payslip,
  type PayslipLine,
} from "./api/payroll";
export { adminApi } from "./api/admin";

export const api = {
  ...authApi,
  ...hrApi,
  ...planningApi,
  ...schedulingApi,
  ...requestsApi,
  ...attendanceApi,
  ...payrollApi,
  ...adminApi,
};
