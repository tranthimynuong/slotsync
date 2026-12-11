"use client";

import { useEffect, useMemo, useState } from "react";
import { api, type AnnualPlan, type AnnualStaffingRule, type OperatingDay } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { hasPermission } from "@/lib/rbac";
import type { Position, ShiftTemplate } from "@/lib/types";
import { Drawer, EmptyPanel, ErrorPanel, LoadingPanel } from "@/components/ui";

const WEEKDAY_SHORT = ["CN", "T2", "T3", "T4", "T5", "T6", "T7"] as const;
const WEEKDAY_FULL = [
  "Chủ Nhật",
  "Thứ Hai",
  "Thứ Ba",
  "Thứ Tư",
  "Thứ Năm",
  "Thứ Sáu",
  "Thứ Bảy",
] as const;

const MONTHS = Array.from({ length: 12 }, (_, i) => ({
  index: i,
  num: String(i + 1).padStart(2, "0"),
  short: `TH${i + 1}`,
  name: `Tháng ${i + 1}`,
}));

// Lunar-based statutory Vietnam holidays (Tết Nguyên Đán 5 ngày & Giỗ Tổ Hùng Vương 10/3 ÂL)
const VN_LUNAR_HOLIDAYS: Record<number, Record<string, string>> = {
  2024: {
    "2024-02-09": "Nghỉ Tết Nguyên Đán (30 Tết)",
    "2024-02-10": "Tết Nguyên Đán (Mùng 1)",
    "2024-02-11": "Tết Nguyên Đán (Mùng 2)",
    "2024-02-12": "Tết Nguyên Đán (Mùng 3)",
    "2024-02-13": "Tết Nguyên Đán (Mùng 4)",
    "2024-04-18": "Giỗ Tổ Hùng Vương (10/3 ÂL)",
  },
  2025: {
    "2025-01-28": "Nghỉ Tết Nguyên Đán (29 Tết)",
    "2025-01-29": "Tết Nguyên Đán (Mùng 1)",
    "2025-01-30": "Tết Nguyên Đán (Mùng 2)",
    "2025-01-31": "Tết Nguyên Đán (Mùng 3)",
    "2025-02-01": "Tết Nguyên Đán (Mùng 4)",
    "2025-04-07": "Giỗ Tổ Hùng Vương (10/3 ÂL)",
  },
  2026: {
    "2026-02-16": "Nghỉ Tết Nguyên Đán (29 Tết)",
    "2026-02-17": "Tết Nguyên Đán (Mùng 1)",
    "2026-02-18": "Tết Nguyên Đán (Mùng 2)",
    "2026-02-19": "Tết Nguyên Đán (Mùng 3)",
    "2026-02-20": "Tết Nguyên Đán (Mùng 4)",
    "2026-04-26": "Giỗ Tổ Hùng Vương (10/3 ÂL)",
  },
  2027: {
    "2027-02-05": "Nghỉ Tết Nguyên Đán (29 Tết)",
    "2027-02-06": "Tết Nguyên Đán (Mùng 1)",
    "2027-02-07": "Tết Nguyên Đán (Mùng 2)",
    "2027-02-08": "Tết Nguyên Đán (Mùng 3)",
    "2027-02-09": "Tết Nguyên Đán (Mùng 4)",
    "2027-04-16": "Giỗ Tổ Hùng Vương (10/3 ÂL)",
  },
  2028: {
    "2028-01-25": "Nghỉ Tết Nguyên Đán (30 Tết)",
    "2028-01-26": "Tết Nguyên Đán (Mùng 1)",
    "2028-01-27": "Tết Nguyên Đán (Mùng 2)",
    "2028-01-28": "Tết Nguyên Đán (Mùng 3)",
    "2028-01-29": "Tết Nguyên Đán (Mùng 4)",
    "2028-04-04": "Giỗ Tổ Hùng Vương (10/3 ÂL)",
  },
  2029: {
    "2029-02-12": "Nghỉ Tết Nguyên Đán (29 Tết)",
    "2029-02-13": "Tết Nguyên Đán (Mùng 1)",
    "2029-02-14": "Tết Nguyên Đán (Mùng 2)",
    "2029-02-15": "Tết Nguyên Đán (Mùng 3)",
    "2029-02-16": "Tết Nguyên Đán (Mùng 4)",
    "2029-04-23": "Giỗ Tổ Hùng Vương (10/3 ÂL)",
  },
  2030: {
    "2030-02-02": "Nghỉ Tết Nguyên Đán (30 Tết)",
    "2030-02-03": "Tết Nguyên Đán (Mùng 1)",
    "2030-02-04": "Tết Nguyên Đán (Mùng 2)",
    "2030-02-05": "Tết Nguyên Đán (Mùng 3)",
    "2030-02-06": "Tết Nguyên Đán (Mùng 4)",
    "2030-04-12": "Giỗ Tổ Hùng Vương (10/3 ÂL)",
  },
};

function getVietnamHolidays(year: number): Map<string, string> {
  const map = new Map<string, string>([
    [`${year}-01-01`, "Tết Dương lịch (1/1)"],
    [`${year}-04-30`, "Ngày Giải phóng miền Nam (30/4)"],
    [`${year}-05-01`, "Quốc tế Lao động (1/5)"],
    [`${year}-09-02`, "Ngày Quốc khánh (2/9)"],
    [`${year}-09-03`, "Nghỉ lễ Quốc khánh"],
  ]);
  const lunar = VN_LUNAR_HOLIDAYS[year];
  if (lunar) {
    for (const [k, label] of Object.entries(lunar)) {
      map.set(k, label);
    }
  }
  return map;
}

const STATUS_META: Record<string, { label: string; cls: string }> = {
  DRAFT: { label: "Bản nháp", cls: "badge badge--neutral" },
  REVIEW: { label: "Chờ duyệt", cls: "badge badge--warn" },
  ACTIVE: { label: "Đang áp dụng", cls: "badge badge--ok" },
  ARCHIVED: { label: "Lưu trữ", cls: "badge badge--neutral" },
};

type DayRuleKind = "WORKDAY" | "HOLIDAY" | "FACTORY_OFF";
type WorkspaceView = "month" | "year-matrix" | "year-grid";

function formatIsoDate(year: number, monthIndex: number, day: number): string {
  return `${year}-${String(monthIndex + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function formatViDate(iso: string): string {
  const [y, m, d] = iso.split("-");
  if (!y || !m || !d) return iso;
  return `${d}/${m}/${y}`;
}

function formatShortRange(start: string, end: string): string {
  const [, sm, sd] = start.split("-");
  const [, em, ed] = end.split("-");
  if (!sm || !sd || !em || !ed) return `${start} – ${end}`;
  return `${sd}/${sm} – ${ed}/${em}`;
}

function getTodayIso(): string {
  const now = new Date();
  return formatIsoDate(now.getFullYear(), now.getMonth(), now.getDate());
}

function formatWorkingPattern(weekdays: number[] | undefined): string {
  if (!weekdays || weekdays.length === 0) return "Chưa cấu hình";
  const sorted = [...new Set(weekdays)].sort((a, b) => a - b);
  if (sorted.length === 7) return "24/7 · T2–CN";
  if (sorted.length === 6 && sorted[0] === 1 && sorted[5] === 6) return "6 ngày · T2–T7";
  if (sorted.length === 5 && sorted[0] === 1 && sorted[4] === 5) return "5 ngày · T2–T6";
  const names: Record<number, string> = { 1: "T2", 2: "T3", 3: "T4", 4: "T5", 5: "T6", 6: "T7", 7: "CN" };
  return sorted.map((d) => names[d] ?? String(d)).join(", ");
}

export function AnnualWorkspace({
  onOpenMonth,
}: {
  onOpenMonth?: (monthIso: string, moduleId?: string) => void;
} = {}) {
  const { user } = useAuth();
  const canManageAnnual = hasPermission(user, "planning.annual");
  const [year, setYear] = useState(new Date().getFullYear());
  const [workspaceView, setWorkspaceView] = useState<WorkspaceView>("month");
  const [plans, setPlans] = useState<AnnualPlan[]>([]);
  const [modules, setModules] = useState<{ id: string; name: string; code: string }[]>([]);
  const [moduleId, setModuleId] = useState("");
  const [moduleForm, setModuleForm] = useState(false);
  const [moduleCode, setModuleCode] = useState("");
  const [moduleName, setModuleName] = useState("");
  const [templates, setTemplates] = useState<ShiftTemplate[]>([]);
  const [rotations, setRotations] = useState<{ id: string; name: string; cycle_days: number }[]>([]);
  const [patternForm, setPatternForm] = useState(false);
  const [rotationId, setRotationId] = useState("");
  const [patternTemplate, setPatternTemplate] = useState("");
  const [positions, setPositions] = useState<Position[]>([]);
  const [staffingForm, setStaffingForm] = useState(false);
  const [staffStart, setStaffStart] = useState("");
  const [staffEnd, setStaffEnd] = useState("");
  const [staffTemplate, setStaffTemplate] = useState("");
  const [staffPosition, setStaffPosition] = useState("");
  const [staffCount, setStaffCount] = useState(1);
  const [createWeekdaysPreset, setCreateWeekdaysPreset] = useState<"7" | "6" | "5">("7");
  const [selectedId, setSelectedId] = useState("");
  const [days, setDays] = useState<OperatingDay[]>([]);
  const [selectedDate, setSelectedDate] = useState(getTodayIso);
  const [activity, setActivity] = useState<Record<string, { days: OperatingDay[]; rules: AnnualStaffingRule[] }>>({});
  const [activityRevision, setActivityRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState("");
  const [editingEnd, setEditingEnd] = useState("");
  const [ruleKind, setRuleKind] = useState<DayRuleKind>("FACTORY_OFF");
  const [note, setNote] = useState("");

  // Interactive hover & drag-range selection on the 12x31 matrix
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const [dragAnchor, setDragAnchor] = useState<string | null>(null);
  const [dragCurrent, setDragCurrent] = useState<string | null>(null);

  const todayIso = useMemo(() => getTodayIso(), []);
  const vnHolidays = useMemo(() => getVietnamHolidays(year), [year]);

  useEffect(() => {
    if (!selectedDate.startsWith(`${year}-`)) {
      setSelectedDate(year === Number(todayIso.slice(0, 4)) ? todayIso : `${year}-01-01`);
    }
  }, [year, selectedDate, todayIso]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    Promise.all([api.annualPlans(), api.modules()])
      .then(([rows, moduleRows]) => {
        if (active) {
          setPlans(rows);
          setModules(moduleRows);
          const nextModule = moduleId || moduleRows[0]?.id || "";
          setModuleId(nextModule);
          setSelectedId(
            rows.find((row) => row.plan_year === year && row.module_id === nextModule && row.status !== "ARCHIVED")?.id ??
              "",
          );
        }
      })
      .catch((e) => active && setError((e as Error).message))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [year, moduleId]);

  useEffect(() => {
    if (!selectedId) {
      setDays([]);
      return;
    }
    api
      .annualDays(selectedId, `${year}-01-01`, `${year}-12-31`)
      .then(setDays)
      .catch((e) => setError((e as Error).message));
  }, [selectedId, year, activityRevision]);

  useEffect(() => {
    Promise.all([api.shiftTemplates(), api.positions(), api.rotations()])
      .then(([t, p, r]) => {
        setTemplates(t.items);
        setPositions(p.items);
        setRotations(r);
      })
      .catch((e) => setError((e as Error).message));
  }, []);

  useEffect(() => {
    let active = true;
    setActivity({});
    const yearPlans = plans.filter((plan) => plan.plan_year === year && plan.module_id && plan.status !== "ARCHIVED");
    if (yearPlans.length === 0) return () => { active = false; };
    Promise.all(
      yearPlans.map(async (plan) => {
        const [planDays, rules] = await Promise.all([
          api.annualDays(plan.id, `${year}-01-01`, `${year}-12-31`),
          api.annualStaffingRules(plan.id),
        ]);
        return [plan.module_id!, { days: planDays, rules }] as const;
      }),
    )
      .then((rows) => {
        if (active) setActivity(Object.fromEntries(rows));
      })
      .catch((e) => active && setError((e as Error).message));
    return () => {
      active = false;
    };
  }, [plans, year, activityRevision]);

  const dayMap = useMemo(() => new Map(days.map((day) => [day.work_date, day])), [days]);

  const classifyDay = (key: string, dow: number) => {
    const entry = dayMap.get(key);
    const isWeekend = dow === 0 || dow === 6;
    const isWorking = Boolean(entry?.is_working);
    const hasOverride = Boolean(entry?.source_rule_id);
    const vnHolidayName = vnHolidays.get(key) ?? null;
    const isRuleHoliday = entry?.rule_kind === "HOLIDAY";
    const isHoliday = isRuleHoliday || Boolean(vnHolidayName);
    const isFactoryOff = !isWorking && !isHoliday && (entry?.rule_kind === "FACTORY_OFF" || !isWeekend);
    const holidayLabel = (isRuleHoliday && entry?.note) || vnHolidayName || (isRuleHoliday ? "Ngày lễ" : null);
    return {
      entry,
      isWeekend,
      isWorking,
      hasOverride,
      isHoliday,
      isFactoryOff,
      holidayLabel,
      note: entry?.note ?? null,
    };
  };

  const yearSummary = useMemo(() => {
    let workCount = 0;
    let weekendOffCount = 0;
    let holidayCount = 0;
    let factoryOffCount = 0;
    let overrideCount = 0;
    const perMonth = Array.from({ length: 12 }, () => ({ work: 0, off: 0, holiday: 0 }));

    for (let m = 0; m < 12; m++) {
      const len = new Date(year, m + 1, 0).getDate();
      for (let d = 1; d <= len; d++) {
        const key = formatIsoDate(year, m, d);
        const dow = new Date(year, m, d).getDay();
        const info = classifyDay(key, dow);

        if (info.isHoliday) {
          holidayCount++;
          perMonth[m].holiday++;
        }
        if (info.isWorking) {
          workCount++;
          perMonth[m].work++;
        } else {
          perMonth[m].off++;
          if (info.isFactoryOff) {
            factoryOffCount++;
          } else if (!info.isHoliday) {
            weekendOffCount++;
          }
        }
        if (info.hasOverride) {
          overrideCount++;
        }
      }
    }
    return { workCount, weekendOffCount, holidayCount, factoryOffCount, overrideCount, perMonth };
  }, [dayMap, vnHolidays, year]);

  const openDayEditor = (start: string, end: string) => {
    if (!canManageAnnual) return;
    setSelectedDate(start);
    const startEntry = dayMap.get(start);
    const vnName = vnHolidays.get(start);
    if (startEntry?.rule_kind === "HOLIDAY") {
      setRuleKind("HOLIDAY");
      setNote(startEntry.note || vnName || "");
    } else if (vnName && !startEntry?.source_rule_id) {
      setRuleKind("HOLIDAY");
      setNote(vnName);
    } else if (startEntry?.is_working) {
      setRuleKind("FACTORY_OFF");
      setNote(startEntry.note || "");
    } else {
      setRuleKind("WORKDAY");
      setNote(startEntry?.note || "");
    }
    setEditing(start);
    setEditingEnd(end);
  };

  // Finish drag-select on global pointerup
  useEffect(() => {
    if (!dragAnchor) return;
    const finishDrag = () => {
      const a = dragAnchor;
      const b = dragCurrent || dragAnchor;
      const start = a <= b ? a : b;
      const end = a <= b ? b : a;
      openDayEditor(start, end);
      setDragAnchor(null);
      setDragCurrent(null);
    };
    window.addEventListener("pointerup", finishDrag);
    return () => window.removeEventListener("pointerup", finishDrag);
  }, [dragAnchor, dragCurrent, dayMap, vnHolidays]);

  const dragRange = useMemo(() => {
    if (!dragAnchor) return null;
    const b = dragCurrent || dragAnchor;
    return dragAnchor <= b ? { start: dragAnchor, end: b } : { start: b, end: dragAnchor };
  }, [dragAnchor, dragCurrent]);

  const hoveredInfo = useMemo(() => {
    if (!hoveredKey) return null;
    const [y, m, d] = hoveredKey.split("-").map(Number);
    const dow = new Date(y, m - 1, d).getDay();
    const info = classifyDay(hoveredKey, dow);
    return {
      key: hoveredKey,
      dateLabel: `${WEEKDAY_FULL[dow]}, ${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")}/${y}`,
      ...info,
    };
  }, [hoveredKey, dayMap, vnHolidays]);

  const createPlan = async () => {
    setBusy(true);
    setError("");
    const weekdays =
      createWeekdaysPreset === "7"
        ? [1, 2, 3, 4, 5, 6, 7]
        : createWeekdaysPreset === "6"
        ? [1, 2, 3, 4, 5, 6]
        : [1, 2, 3, 4, 5];
    try {
      const plan = await api.createAnnualPlan({
        plan_year: year,
        module_id: moduleId,
        working_weekdays: weekdays,
      });
      setPlans((current) => [...current, plan]);
      setSelectedId(plan.id);
      setActivityRevision((n) => n + 1);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const saveDay = async () => {
    if (!selectedId || !editing) return;
    setBusy(true);
    setError("");
    try {
      await api.addAnnualRule(selectedId, {
        start_date: editing,
        end_date: editingEnd || editing,
        kind: ruleKind,
        is_working: ruleKind === "WORKDAY",
        note: note.trim() || undefined,
      });
      setActivityRevision((n) => n + 1);
      setEditing("");
      setNote("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const createModule = async () => {
    setBusy(true);
    setError("");
    try {
      const row = await api.createModule(moduleCode.trim(), moduleName.trim());
      setModules((current) => [...current, row]);
      setModuleId(row.id);
      setSelectedId("");
      setModuleForm(false);
      setModuleCode("");
      setModuleName("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const saveStaffing = async () => {
    if (!selectedId) return;
    setBusy(true);
    setError("");
    try {
      await api.addAnnualStaffingRule(selectedId, {
        start_date: staffStart,
        end_date: staffEnd,
        shift_template_id: staffTemplate,
        position_id: staffPosition,
        required_count: staffCount,
      });
      setStaffingForm(false);
      setActivityRevision((n) => n + 1);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const savePattern = async () => {
    if (!selectedId || !rotationId) return;
    setBusy(true);
    setError("");
    try {
      await api.addAnnualRule(selectedId, {
        start_date: staffStart,
        end_date: staffEnd,
        kind: "PATTERN",
        rotation_config_id: rotationId,
        shift_template_id: patternTemplate || null,
      });
      setPatternForm(false);
      setActivityRevision((n) => n + 1);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const selectedPlan = plans.find((p) => p.id === selectedId) ?? null;

  const submitReview = async () => {
    if (!selectedPlan) return;
    setBusy(true);
    setError("");
    try {
      const updated = await api.submitAnnualReview(selectedPlan.id, selectedPlan.revision);
      setPlans((cur) => cur.map((p) => (p.id === updated.id ? updated : p)));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const publishPlan = async () => {
    if (!selectedPlan) return;
    setBusy(true);
    setError("");
    try {
      const updated = await api.publishAnnualPlan(selectedPlan.id, selectedPlan.revision);
      setPlans((cur) => cur.map((p) => (p.id === updated.id ? updated : p)));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const selectModule = (nextModId: string, targetMonthNum?: string) => {
    setModuleId(nextModId);
    const plan = plans.find((p) => p.plan_year === year && p.module_id === nextModId && p.status !== "ARCHIVED");
    setSelectedId(plan?.id ?? "");
    if (targetMonthNum) {
      const firstWorking = activity[nextModId]?.days.find(
        (day) => day.work_date.slice(5, 7) === targetMonthNum && day.is_working,
      );
      setSelectedDate(firstWorking?.work_date ?? `${year}-${targetMonthNum}-01`);
    }
  };

  // Compute Plant-Wide Matrix (Module x 12 Months + Annual Totals + Plant Footer)
  const { monthMatrix, plantMonthlyTotals, plantKpis } = useMemo(() => {
    const monthlyTotals = Array.from({ length: 12 }, () => ({ working: 0, shifts: 0, manShifts: 0, uncovered: 0 }));
    let totalOperatingDays = 0;
    let totalShifts = 0;
    let totalManShifts = 0;
    let totalExceptions = 0;
    let totalUncovered = 0;
    let activePlanCount = 0;
    let plannedModuleCount = 0;

    const matrix = modules.map((module) => {
      const plan = plans.find((p) => p.plan_year === year && p.module_id === module.id && p.status !== "ARCHIVED") ?? null;
      if (plan) {
        plannedModuleCount++;
        if (plan.status === "ACTIVE") activePlanCount++;
      }
      const detail = activity[module.id];
      let rowWork = 0;
      let rowShifts = 0;
      let rowManShifts = 0;
      let rowExceptions = 0;
      let rowUncovered = 0;

      const months = MONTHS.map((month, mIdx) => {
        const monthDays = detail?.days.filter((day) => day.work_date.slice(5, 7) === month.num) ?? [];
        const working = monthDays.filter((day) => day.is_working);
        const exceptions = monthDays.filter((day) => day.source_rule_id && day.rule_kind !== "PATTERN").length;
        let shifts = 0;
        let manShifts = 0;
        let uncovered = 0;
        for (const day of working) {
          const valid = detail!.rules.filter(
            (rule) => rule.start_date <= day.work_date && rule.end_date >= day.work_date && rule.required_count > 0,
          );
          shifts += new Set(valid.map((rule) => rule.shift_template_id)).size;
          manShifts += valid.reduce((sum, rule) => sum + rule.required_count, 0);
          if (!valid.length) uncovered++;
        }

        rowWork += working.length;
        rowShifts += shifts;
        rowManShifts += manShifts;
        rowExceptions += exceptions;
        rowUncovered += uncovered;

        monthlyTotals[mIdx].working += working.length;
        monthlyTotals[mIdx].shifts += shifts;
        monthlyTotals[mIdx].manShifts += manShifts;
        monthlyTotals[mIdx].uncovered += uncovered;

        return {
          month,
          working: working.length,
          shifts,
          manShifts,
          exceptions,
          uncovered,
          ready: monthDays.length > 0,
        };
      });

      totalOperatingDays += rowWork;
      totalShifts += rowShifts;
      totalManShifts += rowManShifts;
      totalExceptions += rowExceptions;
      totalUncovered += rowUncovered;

      return {
        module,
        plan,
        months,
        totals: {
          working: rowWork,
          shifts: rowShifts,
          manShifts: rowManShifts,
          exceptions: rowExceptions,
          uncovered: rowUncovered,
        },
      };
    });

    return {
      monthMatrix: matrix,
      plantMonthlyTotals: monthlyTotals,
      plantKpis: {
        plannedModuleCount,
        activePlanCount,
        totalOperatingDays,
        totalShifts,
        totalManShifts,
        totalExceptions,
        totalUncovered,
      },
    };
  }, [modules, plans, activity, year]);

  const statusMeta = selectedPlan
    ? STATUS_META[selectedPlan.status] ?? { label: selectedPlan.status, cls: "badge badge--neutral" }
    : null;
  const selectedModule = modules.find((module) => module.id === moduleId);
  const selectedActivity = activity[moduleId];
  const selectedMonthIndex = Math.max(0, Math.min(11, Number(selectedDate.slice(5, 7)) - 1 || 0));
  const selectedMonthMeta = MONTHS[selectedMonthIndex];

  const selectedOperatingDay = selectedActivity?.days.find((day) => day.work_date === selectedDate);
  const selectedDateObj = useMemo(() => {
    const [y, m, d] = selectedDate.split("-").map(Number);
    const dt = new Date(y || year, (m || 1) - 1, d || 1);
    return { dow: dt.getDay(), d: d || 1, m: m || 1, y: y || year };
  }, [selectedDate, year]);
  const selectedDayInfo = useMemo(
    () => classifyDay(selectedDate, selectedDateObj.dow),
    [selectedDate, selectedDateObj.dow, dayMap, vnHolidays],
  );

  const selectedRules = selectedOperatingDay?.is_working
    ? (selectedActivity?.rules ?? []).filter(
        (rule) => rule.start_date <= selectedDate && rule.end_date >= selectedDate && rule.required_count > 0,
      )
    : [];
  const rulesByShift = templates
    .map((template) => {
      const shiftRules = selectedRules.filter((rule) => rule.shift_template_id === template.id);
      const shiftHeadcount = shiftRules.reduce((sum, r) => sum + r.required_count, 0);
      return { template, rules: shiftRules, headcount: shiftHeadcount };
    })
    .filter(({ rules }) => rules.length > 0);
  const uniquePositionCount = new Set(selectedRules.map((r) => r.position_id)).size;
  const totalDayHeadcount = selectedRules.reduce((sum, r) => sum + r.required_count, 0);

  // Grouped staffing rules for transparency in the inspector
  const groupedStaffingRules = useMemo(() => {
    const rules = (selectedActivity?.rules ?? []).filter((r) => r.required_count > 0);
    const map = new Map<
      string,
      { start: string; end: string; template: ShiftTemplate | undefined; items: { positionName: string; count: number; id: string }[] }
    >();
    for (const r of rules) {
      const key = `${r.start_date}|${r.end_date}|${r.shift_template_id}`;
      let group = map.get(key);
      if (!group) {
        group = {
          start: r.start_date,
          end: r.end_date,
          template: templates.find((t) => t.id === r.shift_template_id),
          items: [],
        };
        map.set(key, group);
      }
      group.items.push({
        id: r.id,
        positionName: positions.find((p) => p.id === r.position_id)?.name ?? "Vị trí",
        count: r.required_count,
      });
    }
    return [...map.values()].sort((a, b) => a.start.localeCompare(b.start));
  }, [selectedActivity, templates, positions]);

  // Selected Month Calendar cells for Master-Detail view
  const monthCalendarData = useMemo(() => {
    const length = new Date(year, selectedMonthIndex + 1, 0).getDate();
    const firstWeekday = (new Date(year, selectedMonthIndex, 1).getDay() + 6) % 7; // Mon=0..Sun=6
    const rules = selectedActivity?.rules ?? [];
    const items: Array<{
      key: string;
      dayNum: number;
      dow: number;
      info: ReturnType<typeof classifyDay>;
      shiftCount: number;
      headcount: number;
      uncovered: boolean;
    }> = [];
    const exceptionsList: Array<{ key: string; label: string; kind: "holiday" | "factory-off" | "override" }> = [];
    let workingCount = 0;
    let totalShifts = 0;
    let totalManShifts = 0;

    for (let d = 1; d <= length; d++) {
      const key = formatIsoDate(year, selectedMonthIndex, d);
      const dow = new Date(year, selectedMonthIndex, d).getDay();
      const info = classifyDay(key, dow);
      let shiftCount = 0;
      let headcount = 0;
      let uncovered = false;

      if (info.isWorking) {
        workingCount++;
        const activeRules = rules.filter((r) => r.start_date <= key && r.end_date >= key && r.required_count > 0);
        shiftCount = new Set(activeRules.map((r) => r.shift_template_id)).size;
        headcount = activeRules.reduce((s, r) => s + r.required_count, 0);
        totalShifts += shiftCount;
        totalManShifts += headcount;
        if (activeRules.length === 0) uncovered = true;
      }

      if (info.isHoliday) {
        exceptionsList.push({
          key,
          label: info.holidayLabel || "Ngày lễ",
          kind: "holiday",
        });
      } else if (info.isFactoryOff) {
        exceptionsList.push({
          key,
          label: info.note ? `Nghỉ xưởng · ${info.note}` : "Nghỉ nhà máy / Bảo trì",
          kind: "factory-off",
        });
      } else if (info.hasOverride && info.entry?.rule_kind !== "PATTERN") {
        exceptionsList.push({
          key,
          label: info.note || (info.isWorking ? "Điều chỉnh làm việc" : "Điều chỉnh nghỉ"),
          kind: "override",
        });
      }

      items.push({ key, dayNum: d, dow, info, shiftCount, headcount, uncovered });
    }

    return { firstWeekday, items, exceptionsList, workingCount, totalShifts, totalManShifts };
  }, [year, selectedMonthIndex, selectedActivity, dayMap, vnHolidays]);

  const stepMonth = (delta: number) => {
    const nextIdx = selectedMonthIndex + delta;
    if (nextIdx < 0) {
      setYear((y) => Math.max(1900, y - 1));
      setSelectedDate(`${Math.max(1900, year - 1)}-12-01`);
    } else if (nextIdx > 11) {
      setYear((y) => Math.min(2100, y + 1));
      setSelectedDate(`${Math.min(2100, year + 1)}-01-01`);
    } else {
      const mNum = String(nextIdx + 1).padStart(2, "0");
      const firstWorking = selectedActivity?.days.find(
        (day) => day.work_date.slice(5, 7) === mNum && day.is_working,
      );
      setSelectedDate(firstWorking?.work_date ?? `${year}-${mNum}-01`);
    }
  };

  return (
    <>
      {/* ── Top Command Header (Single Clean Row) ── */}
      <div className="page-head annual-head">
        <div>
          <div className="page-eyebrow">Trung tâm lập lịch</div>
          <h1 className="page-title">Lịch vận hành năm {year}</h1>
          <p className="page-sub">
            Khung năng lực theo module · quy tắc định biên và lịch nghỉ lễ toàn nhà máy
          </p>
        </div>
        <div className="page-actions">
          <div className="year-stepper" role="group" aria-label="Chọn năm">
            <button
              type="button"
              className="year-stepper__btn"
              onClick={() => setYear((y) => Math.max(1900, y - 1))}
              aria-label="Năm trước"
              title="Năm trước"
            >
              ‹
            </button>
            <input
              className="year-stepper__input tabular"
              aria-label="Năm"
              type="number"
              value={year}
              min={1900}
              max={2100}
              onChange={(e) => {
                const v = Number(e.target.value);
                if (v >= 1900 && v <= 2100) setYear(v);
              }}
            />
            <button
              type="button"
              className="year-stepper__btn"
              onClick={() => setYear((y) => Math.min(2100, y + 1))}
              aria-label="Năm sau"
              title="Năm sau"
            >
              ›
            </button>
          </div>

          {canManageAnnual && <button type="button" className="btn btn--secondary btn--sm" onClick={() => setModuleForm(true)}>
            + Thêm module
          </button>}
        </div>
      </div>

      {error && <ErrorPanel message={error} />}

      {loading ? (
        <LoadingPanel rows={5} />
      ) : (
        <>
          {/* ── Plant-Wide Annual KPI Strip (Unified Surface + Hairlines) ── */}
          {modules.length > 0 && (
            <section className="annual-kpi-strip" aria-label={`Tổng hợp năng lực xưởng năm ${year}`}>
              <div className="annual-kpi">
                <span className="annual-kpi__label">Module có kế hoạch</span>
                <strong className="annual-kpi__val tabular">
                  {plantKpis.plannedModuleCount}
                  <small>/{modules.length}</small>
                </strong>
                <span className="annual-kpi__meta">{plantKpis.activePlanCount} module đang áp dụng</span>
              </div>
              <div className="annual-kpi">
                <span className="annual-kpi__label">Tổng ngày vận hành</span>
                <strong className="annual-kpi__val tabular">
                  {plantKpis.totalOperatingDays.toLocaleString("vi-VN")}
                </strong>
                <span className="annual-kpi__meta">
                  ~{modules.length ? Math.round(plantKpis.totalOperatingDays / modules.length) : 0} ngày/module
                </span>
              </div>
              <div className="annual-kpi">
                <span className="annual-kpi__label">Sản lượng ca dự kiến</span>
                <strong className="annual-kpi__val tabular">
                  {plantKpis.totalShifts.toLocaleString("vi-VN")} <small>ca</small>
                </strong>
                <span className="annual-kpi__meta tabular">
                  {plantKpis.totalManShifts.toLocaleString("vi-VN")} lượt nhân sự/năm
                </span>
              </div>
              <div className="annual-kpi">
                <span className="annual-kpi__label">Định biên & ngoại lệ</span>
                <strong
                  className={`annual-kpi__val tabular ${
                    plantKpis.totalUncovered > 0 ? "annual-kpi__val--danger" : "annual-kpi__val--ok"
                  }`}
                >
                  {plantKpis.totalUncovered > 0 ? `${plantKpis.totalUncovered} ngày thiếu` : "Đủ định biên"}
                </strong>
                <span className="annual-kpi__meta tabular">{plantKpis.totalExceptions} ngày điều chỉnh / lễ</span>
              </div>
            </section>
          )}

          {/* ── Section 1: Plant-Wide Capacity Matrix (Module × 12 Months + Annual Total) ── */}
          {modules.length > 0 && (
            <section className="annual-overview" aria-label={`Ma trận năng lực năm ${year} theo module và 12 tháng`}>
              <div className="annual-overview__head">
                <div>
                  <span className="page-eyebrow">Kế hoạch năng lực toàn xưởng</span>
                  <h2>Ma trận Module × 12 tháng</h2>
                </div>
                <p>
                  Chọn một ô tháng để xem chi tiết lịch ngày, ca vận hành và định biên của module đó bên dưới.
                </p>
              </div>
              <div className="annual-overview__scroll">
                <div className="annual-overview__matrix">
                  <strong className="annual-overview__corner">Module / Dây chuyền</strong>
                  {MONTHS.map((month) => (
                    <strong
                      className={`annual-overview__month ${
                        selectedMonthMeta.num === month.num ? "annual-overview__month--active" : ""
                      }`}
                      key={month.num}
                    >
                      {month.short}
                    </strong>
                  ))}
                  <strong className="annual-overview__total-head">Tổng năm</strong>

                  {monthMatrix.map(({ module, plan, months, totals }) => {
                    const pStatus = plan ? STATUS_META[plan.status] : null;
                    const isRowSelected = module.id === moduleId;
                    return (
                      <div className="annual-overview__row" key={module.id}>
                        <button
                          type="button"
                          className={`annual-overview__name ${isRowSelected ? "annual-overview__name--selected" : ""}`}
                          onClick={() => selectModule(module.id)}
                        >
                          <div className="annual-overview__name-top">
                            <strong>{module.code}</strong>
                            {pStatus ? (
                              <span className={`annual-mini-status annual-mini-status--${plan!.status.toLowerCase()}`}>
                                {pStatus.label}
                              </span>
                            ) : (
                              <span className="annual-mini-status annual-mini-status--none">Chưa lập</span>
                            )}
                          </div>
                          <span className="annual-overview__name-title">{module.name}</span>
                          {plan && (
                            <span className="annual-overview__name-pattern">
                              {formatWorkingPattern(plan.working_weekdays)} · Rev {plan.revision}
                            </span>
                          )}
                        </button>

                        {months.map(({ month, working, shifts, exceptions, uncovered, ready }) => {
                          const isCellSelected = selectedDate.slice(5, 7) === month.num && moduleId === module.id;
                          return (
                            <button
                              type="button"
                              key={month.num}
                              className={`annual-overview__cell tabular ${
                                isCellSelected ? "annual-overview__cell--selected" : ""
                              }`}
                              onClick={() => {
                                selectModule(module.id, month.num);
                                if (workspaceView !== "month") setWorkspaceView("month");
                              }}
                            >
                              {!plan ? (
                                <span className="annual-overview__muted">—</span>
                              ) : !ready ? (
                                <span className="annual-overview__muted">…</span>
                              ) : (
                                <>
                                  <strong>{working} ngày</strong>
                                  <span>{shifts} ca</span>
                                  {uncovered > 0 && (
                                    <small className="annual-overview__missing">{uncovered} thiếu ĐB</small>
                                  )}
                                  {exceptions > 0 && <small>{exceptions} điều chỉnh</small>}
                                </>
                              )}
                            </button>
                          );
                        })}

                        <div className="annual-overview__total-cell tabular">
                          {plan ? (
                            <>
                              <strong>{totals.working} ngày</strong>
                              <span>{totals.shifts} ca</span>
                            </>
                          ) : (
                            <span className="annual-overview__muted">Chưa lập</span>
                          )}
                        </div>
                      </div>
                    );
                  })}

                  {/* Plant Total Footer Row */}
                  <div className="annual-overview__row annual-overview__row--footer">
                    <div className="annual-overview__name annual-overview__name--footer">
                      <strong>Tổng toàn xưởng</strong>
                      <span>{plantKpis.plannedModuleCount} module đã lập</span>
                    </div>
                    {plantMonthlyTotals.map((col, idx) => (
                      <div className="annual-overview__footer-cell tabular" key={MONTHS[idx].num}>
                        <strong>{col.working} ng</strong>
                        <span>{col.shifts} ca</span>
                      </div>
                    ))}
                    <div className="annual-overview__total-cell annual-overview__total-cell--grand tabular">
                      <strong>{plantKpis.totalOperatingDays} ng</strong>
                      <span>{plantKpis.totalShifts} ca</span>
                    </div>
                  </div>
                </div>
              </div>
            </section>
          )}

          {/* ── Section 2: Unified Module Operating Workspace ── */}
          {modules.length === 0 ? (
            <EmptyPanel
              title="Chưa có module / dây chuyền sản xuất nào"
              description="Nhấn + Thêm module ở góc trên bên phải để khai báo dây chuyền đầu tiên."
            />
          ) : (
            <section className="annual-workspace" aria-label="Không gian điều hành module">
              {/* Workspace Header Bar */}
              <div className="annual-ws__header">
                <div className="annual-ws__left">
                  <div className="annual-ws__mod-pills" role="tablist" aria-label="Chọn module điều hành">
                    {modules.map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        role="tab"
                        aria-selected={m.id === moduleId}
                        className={`annual-mod-pill ${m.id === moduleId ? "annual-mod-pill--active" : ""}`}
                        onClick={() => selectModule(m.id)}
                      >
                        <span className="annual-mod-pill__code">{m.code}</span>
                        <span className="annual-mod-pill__name">{m.name}</span>
                      </button>
                    ))}
                  </div>
                  {selectedPlan && (
                    <div className="annual-ws__meta">
                      {statusMeta && <span className={statusMeta.cls}>{statusMeta.label}</span>}
                      <span className="annual-rev tabular">Rev {selectedPlan.revision}</span>
                      <span className="annual-pattern-tag">{formatWorkingPattern(selectedPlan.working_weekdays)}</span>
                    </div>
                  )}
                </div>

                {selectedPlan && canManageAnnual && (
                  <div className="annual-ws__actions">
                    <button
                      type="button"
                      className="btn btn--secondary btn--sm"
                      onClick={() => {
                        setStaffStart(`${year}-01-01`);
                        setStaffEnd(`${year}-12-31`);
                        setStaffingForm(true);
                      }}
                    >
                      Định biên theo khoảng
                    </button>
                    <button
                      type="button"
                      className="btn btn--secondary btn--sm"
                      onClick={() => {
                        setStaffStart(`${year}-01-01`);
                        setStaffEnd(`${year}-12-31`);
                        setPatternForm(true);
                      }}
                    >
                      Chu kỳ ca
                    </button>
                    {selectedPlan.status === "DRAFT" && (
                      <button type="button" className="btn btn--secondary btn--sm" disabled={busy} onClick={submitReview}>
                        Gửi duyệt
                      </button>
                    )}
                    {(selectedPlan.status === "DRAFT" || selectedPlan.status === "REVIEW") && (
                      <button type="button" className="btn btn--primary btn--sm" disabled={busy} onClick={publishPlan}>
                        Công bố lịch năm
                      </button>
                    )}
                  </div>
                )}
              </div>

              {!selectedId ? (
                <div className="annual-ws__empty">
                  <h3>Chưa có kế hoạch năm {year} cho {selectedModule?.name ?? "module này"}</h3>
                  <p>Chọn chế độ vận hành tiêu chuẩn theo tuần để khởi tạo khung lịch 12 tháng cho module.</p>
                  {canManageAnnual && <div className="annual-ws__create-row">
                    <select
                      className="select"
                      style={{ width: "auto", minWidth: 210 }}
                      aria-label="Chế độ ngày chạy trong tuần"
                      value={createWeekdaysPreset}
                      onChange={(e) => setCreateWeekdaysPreset(e.target.value as "7" | "6" | "5")}
                    >
                      <option value="7">Vận hành 24/7 (Thứ 2 – Chủ Nhật)</option>
                      <option value="6">Vận hành 6 ngày (Thứ 2 – Thứ 7)</option>
                      <option value="5">Hành chính 5 ngày (Thứ 2 – Thứ 6)</option>
                    </select>
                    <button
                      type="button"
                      className="btn btn--primary btn--sm"
                      disabled={busy || !moduleId}
                      onClick={createPlan}
                    >
                      Tạo lịch năm {year}
                    </button>
                  </div>}
                </div>
              ) : (
                <>
                  {/* Workspace View Switcher Bar */}
                  <div className="annual-ws__subbar">
                    <div className="seg" role="tablist" aria-label="Chế độ xem lịch module">
                      <button
                        type="button"
                        role="tab"
                        aria-selected={workspaceView === "month"}
                        className={`seg__btn ${workspaceView === "month" ? "active" : ""}`}
                        onClick={() => setWorkspaceView("month")}
                      >
                        Chi tiết {selectedMonthMeta.name}
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={workspaceView === "year-matrix"}
                        className={`seg__btn ${workspaceView === "year-matrix" ? "active" : ""}`}
                        onClick={() => setWorkspaceView("year-matrix")}
                      >
                        Lịch cả năm 12×31
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={workspaceView === "year-grid"}
                        className={`seg__btn ${workspaceView === "year-grid" ? "active" : ""}`}
                        onClick={() => setWorkspaceView("year-grid")}
                      >
                        Lưới 12 tháng
                      </button>
                    </div>

                    {onOpenMonth && (
                      <button
                        type="button"
                        className="btn btn--secondary btn--sm"
                        onClick={() => onOpenMonth(`${year}-${selectedMonthMeta.num}`, moduleId)}
                      >
                        Mở kế hoạch {selectedMonthMeta.name}/{year} →
                      </button>
                    )}
                  </div>

                  {/* ── Sub-view A: Realistic Month Operating Calendar + Day & Rules Inspector ── */}
                  {workspaceView === "month" && (
                    <div className="annual-split">
                      {/* Left: Interactive Month Calendar */}
                      <div className="annual-month-pane">
                        <div className="annual-month-pane__head">
                          <div className="annual-month-nav">
                            <button
                              type="button"
                              className="annual-month-nav__btn"
                              onClick={() => stepMonth(-1)}
                              aria-label="Tháng trước"
                            >
                              ‹
                            </button>
                            <strong className="tabular">
                              {selectedMonthMeta.name} / {year}
                            </strong>
                            <button
                              type="button"
                              className="annual-month-nav__btn"
                              onClick={() => stepMonth(1)}
                              aria-label="Tháng sau"
                            >
                              ›
                            </button>
                          </div>
                          <div className="annual-month-pane__stats tabular">
                            <span>
                              <strong>{monthCalendarData.workingCount}</strong> ngày chạy
                            </span>
                            <span>·</span>
                            <span>
                              <strong>{monthCalendarData.totalShifts}</strong> ca
                            </span>
                            <span>·</span>
                            <span>
                              <strong>{monthCalendarData.totalManShifts}</strong> lượt
                            </span>
                          </div>
                        </div>

                        <div className="annual-cal-grid">
                          {["T2", "T3", "T4", "T5", "T6", "T7", "CN"].map((w) => (
                            <div className="annual-cal-dow" key={w}>
                              {w}
                            </div>
                          ))}
                          {Array.from({ length: monthCalendarData.firstWeekday }, (_, idx) => (
                            <div className="annual-cal-blank" key={`b-${idx}`} aria-hidden="true" />
                          ))}
                          {monthCalendarData.items.map(({ key, dayNum, info, shiftCount, headcount, uncovered }) => {
                            const isSelected = key === selectedDate;
                            const isToday = key === todayIso;
                            let stateCls = "annual-cal-day--work";
                            if (info.isHoliday) {
                              stateCls = info.isWorking ? "annual-cal-day--holiday-work" : "annual-cal-day--holiday";
                            } else if (info.isFactoryOff) {
                              stateCls = "annual-cal-day--factory-off";
                            } else if (!info.isWorking) {
                              stateCls = "annual-cal-day--off";
                            }
                            return (
                              <button
                                type="button"
                                key={key}
                                className={`annual-cal-day ${stateCls}${isSelected ? " annual-cal-day--selected" : ""}${
                                  isToday ? " annual-cal-day--today" : ""
                                }`}
                                onClick={() => setSelectedDate(key)}
                                onDoubleClick={() => openDayEditor(key, key)}
                              >
                                <div className="annual-cal-day__top">
                                  <span className="annual-cal-day__num tabular">{dayNum}</span>
                                  {info.hasOverride && <span className="annual-cal-day__dot" title="Có điều chỉnh" />}
                                </div>
                                <div className="annual-cal-day__meta tabular">
                                  {info.isHoliday && !info.isWorking ? (
                                    <span>Nghỉ lễ</span>
                                  ) : info.isFactoryOff ? (
                                    <span>Bảo trì</span>
                                  ) : !info.isWorking ? (
                                    <span>Nghỉ</span>
                                  ) : uncovered ? (
                                    <span className="annual-cal-day__warn">Thiếu ĐB</span>
                                  ) : (
                                    <span>
                                      {shiftCount} ca · {headcount} ng
                                    </span>
                                  )}
                                </div>
                              </button>
                            );
                          })}
                        </div>

                        <div className="annual-cal-legend">
                          <span className="yp-stat">
                            <span className="yp-swatch yp-swatch--work" />
                            <span>Có vận hành</span>
                          </span>
                          <span className="yp-stat">
                            <span className="yp-swatch yp-swatch--weekend" />
                            <span>Nghỉ định kỳ</span>
                          </span>
                          <span className="yp-stat">
                            <span className="yp-swatch yp-swatch--holiday" />
                            <span>Ngày lễ</span>
                          </span>
                          <span className="yp-stat">
                            <span className="yp-swatch yp-swatch--factory-off" />
                            <span>Nghỉ bảo trì</span>
                          </span>
                          <span className="yp-stat">
                            <span className="yp-dot-sample" />
                            <span>Có điều chỉnh</span>
                          </span>
                        </div>
                      </div>

                      {/* Right: Day & Staffing Rules Inspector */}
                      <div className="annual-inspector">
                        {/* Block 1: Selected Day Detail */}
                        <div className="annual-inspector__block">
                          <div className="annual-inspector__head">
                            <div>
                              <span className="page-eyebrow">Chi tiết ngày đang chọn</span>
                              <h3 className="tabular">
                                {WEEKDAY_FULL[selectedDateObj.dow]}, {formatViDate(selectedDate)}
                              </h3>
                            </div>
                            {canManageAnnual && <button
                              type="button"
                              className="btn btn--secondary btn--sm"
                              onClick={() => openDayEditor(selectedDate, selectedDate)}
                            >
                              Điều chỉnh
                            </button>}
                          </div>

                          <div className="annual-inspector__status-row">
                            <span
                              className={`badge ${
                                selectedDayInfo.isHoliday && !selectedDayInfo.isWorking
                                  ? "badge--danger"
                                  : selectedDayInfo.isFactoryOff
                                  ? "badge--warn"
                                  : selectedDayInfo.isWorking
                                  ? "badge--ok"
                                  : "badge--neutral"
                              }`}
                            >
                              {selectedDayInfo.isHoliday && !selectedDayInfo.isWorking
                                ? "Nghỉ lễ"
                                : selectedDayInfo.isFactoryOff
                                ? "Nghỉ bảo trì / Xưởng"
                                : selectedDayInfo.isWorking
                                ? "Có vận hành"
                                : "Nghỉ định kỳ"}
                            </span>
                            {selectedDayInfo.isWorking && rulesByShift.length > 0 && (
                              <span className="annual-inspector__summary tabular">
                                {rulesByShift.length} ca · {uniquePositionCount} vị trí · {totalDayHeadcount} lượt/ngày
                              </span>
                            )}
                          </div>

                          {(selectedDayInfo.holidayLabel || selectedDayInfo.note) && (
                            <p className="annual-inspector__note">
                              {selectedDayInfo.holidayLabel || selectedDayInfo.note}
                            </p>
                          )}

                          {selectedOperatingDay?.is_working && rulesByShift.length > 0 ? (
                            <div className="annual-shift-list">
                              {rulesByShift.map(({ template, rules, headcount }) => (
                                <div className="annual-shift-item" key={template.id}>
                                  <div className="annual-shift-item__head">
                                    <strong>{template.name}</strong>
                                    <span className="tabular">
                                      {template.start_time.slice(0, 5)}–{template.end_time.slice(0, 5)} ·{" "}
                                      <b>{headcount} người/ca</b>
                                    </span>
                                  </div>
                                  <div className="annual-shift-item__chips">
                                    {rules.map((rule) => (
                                      <span className="annual-pos-chip" key={rule.id}>
                                        <span>
                                          {positions.find((p) => p.id === rule.position_id)?.name ?? "Vị trí"}
                                        </span>
                                        <b className="tabular">{rule.required_count}</b>
                                      </span>
                                    ))}
                                  </div>
                                </div>
                              ))}
                            </div>
                          ) : (
                            <p className="annual-inspector__empty">
                              {!selectedOperatingDay
                                ? "Đang tải kế hoạch ngày…"
                                : selectedOperatingDay.is_working
                                ? "Chưa có quy tắc định biên áp dụng cho ngày này."
                                : "Không bố trí ca làm việc trong ngày này."}
                            </p>
                          )}
                          <p className="annual-inspector__hint">
                            Đây là kế hoạch định biên vận hành. Phân công tên nhân viên thực hiện ở tab <b>Tuần</b>.
                          </p>
                        </div>

                        {/* Block 2: Active Annual Staffing Rules */}
                        <div className="annual-inspector__block">
                          <div className="annual-inspector__head">
                            <div>
                              <span className="page-eyebrow">Quy tắc định biên năm {year}</span>
                              <h4>Áp dụng cho {selectedModule?.code}</h4>
                            </div>
                            {canManageAnnual && <button
                              type="button"
                              className="btn btn--ghost btn--sm"
                              onClick={() => {
                                setStaffStart(`${year}-01-01`);
                                setStaffEnd(`${year}-12-31`);
                                setStaffingForm(true);
                              }}
                            >
                              + Thêm
                            </button>}
                          </div>
                          {groupedStaffingRules.length === 0 ? (
                            <p className="annual-inspector__empty">Chưa có quy tắc định biên nào cho module này.</p>
                          ) : (
                            <div className="annual-rules-list">
                              {groupedStaffingRules.map((grp) => (
                                <div className="annual-rule-row" key={`${grp.start}-${grp.end}-${grp.template?.id}`}>
                                  <div className="annual-rule-row__top">
                                    <strong>{grp.template?.name ?? "Ca làm việc"}</strong>
                                    <span className="tabular">{formatShortRange(grp.start, grp.end)}</span>
                                  </div>
                                  <div className="annual-rule-row__items tabular">
                                    {grp.items.map((item) => `${item.positionName}: ${item.count}`).join(" · ")}
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>

                        {/* Block 3: Exceptions & Holidays in Selected Month */}
                        {monthCalendarData.exceptionsList.length > 0 && (
                          <div className="annual-inspector__block">
                            <span className="page-eyebrow">Lễ & Điều chỉnh trong {selectedMonthMeta.name}</span>
                            <div className="annual-exc-list">
                              {monthCalendarData.exceptionsList.map((exc) => (
                                <button
                                  type="button"
                                  key={exc.key}
                                  className="annual-exc-item"
                                  onClick={() => setSelectedDate(exc.key)}
                                >
                                  <span className={`annual-exc-dot annual-exc-dot--${exc.kind}`} />
                                  <strong className="tabular">{formatViDate(exc.key).slice(0, 5)}</strong>
                                  <span>{exc.label}</span>
                                </button>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* ── Sub-view B: Full-Year 12x31 Wall-Planner Matrix ── */}
                  {workspaceView === "year-matrix" && (
                    <div className="year-planner" aria-label={`Lịch vận hành toàn năm ${year}`}>
                      <div className="year-planner__bar">
                        <div className="year-planner__stats tabular">
                          <span className="yp-stat">
                            <span className="yp-swatch yp-swatch--work" />
                            <span>Làm việc</span>
                            <strong>{yearSummary.workCount}</strong>
                          </span>
                          <span className="yp-stat">
                            <span className="yp-swatch yp-swatch--weekend" />
                            <span>Cuối tuần</span>
                            <strong>{yearSummary.weekendOffCount}</strong>
                          </span>
                          <span className="yp-stat yp-stat--holiday">
                            <span className="yp-swatch yp-swatch--holiday" />
                            <span>Ngày lễ</span>
                            <strong>{yearSummary.holidayCount}</strong>
                          </span>
                          {yearSummary.factoryOffCount > 0 && (
                            <span className="yp-stat">
                              <span className="yp-swatch yp-swatch--factory-off" />
                              <span>Nghỉ nhà máy</span>
                              <strong>{yearSummary.factoryOffCount}</strong>
                            </span>
                          )}
                          <span className="yp-stat">
                            <span className="yp-dot-sample" />
                            <span>Điều chỉnh</span>
                            <strong>{yearSummary.overrideCount}</strong>
                          </span>
                        </div>
                        <div className="year-planner__hint">
                          {hoveredInfo ? (
                            <span className="tabular">
                              <strong>{hoveredInfo.dateLabel}</strong>
                              {hoveredInfo.holidayLabel ? (
                                <>
                                  {" · "}
                                  <span className="yp-hint-holiday">{hoveredInfo.holidayLabel}</span>
                                </>
                              ) : hoveredInfo.isFactoryOff ? (
                                <>
                                  {" · "}
                                  <span className="yp-hint-amber">
                                    Nghỉ nhà máy{hoveredInfo.note ? ` (${hoveredInfo.note})` : ""}
                                  </span>
                                </>
                              ) : hoveredInfo.isWorking ? (
                                <>
                                  {" · "}
                                  {hoveredInfo.isWeekend ? "Làm bù cuối tuần" : "Ngày làm việc"}
                                </>
                              ) : (
                                <> · Nghỉ cuối tuần</>
                              )}
                            </span>
                          ) : (
                            <span>Nhấn vào ngày hoặc kéo chuột để chọn khoảng điều chỉnh</span>
                          )}
                        </div>
                      </div>

                      <div className="year-planner__scroll">
                        <div className="year-matrix" onMouseLeave={() => setHoveredKey(null)}>
                          <div className="ym-row ym-row--head" aria-hidden="true">
                            <div className="ym-month-head">
                              <span className="ym-year-tag tabular">{year}</span>
                            </div>
                            {Array.from({ length: 31 }, (_, i) => (
                              <div key={i} className="ym-day-head tabular">
                                {i + 1}
                              </div>
                            ))}
                            <div className="ym-sum-head" title="Số ngày làm việc trong tháng">
                              Công
                            </div>
                          </div>

                          {MONTHS.map((month, m) => {
                            const monthDays = new Date(year, m + 1, 0).getDate();
                            const summary = yearSummary.perMonth[m];

                            return (
                              <div key={month.num} className={`ym-row${m % 2 === 1 ? " ym-row--alt" : ""}`}>
                                <div className="ym-month-cell">
                                  <span className="ym-month-num tabular">{month.num}</span>
                                  <span className="ym-month-short">{month.short}</span>
                                </div>

                                {Array.from({ length: 31 }, (_, idx) => {
                                  const d = idx + 1;
                                  if (d > monthDays) {
                                    return (
                                      <div key={`empty-${m}-${d}`} className="ym-cell ym-cell--empty" aria-hidden="true" />
                                    );
                                  }

                                  const key = formatIsoDate(year, m, d);
                                  const dow = new Date(year, m, d).getDay();
                                  const info = classifyDay(key, dow);
                                  const isToday = key === todayIso;
                                  const isSelected = Boolean(dragRange && key >= dragRange.start && key <= dragRange.end);

                                  let stateCls = "ym-cell--work";
                                  if (isSelected) {
                                    stateCls = "ym-cell--selected";
                                  } else if (info.isHoliday) {
                                    stateCls = info.isWorking ? "ym-cell--holiday-work" : "ym-cell--holiday";
                                  } else if (info.isFactoryOff) {
                                    stateCls = "ym-cell--factory-off";
                                  } else if (!info.isWorking) {
                                    stateCls = "ym-cell--weekend";
                                  } else if (info.isWeekend) {
                                    stateCls = "ym-cell--weekend-work";
                                  }

                                  const tooltip = [
                                    `${WEEKDAY_FULL[dow]} ${d}/${m + 1}/${year}`,
                                    info.holidayLabel
                                      ? info.isWorking
                                        ? `${info.holidayLabel} (vẫn làm việc)`
                                        : `Nghỉ lễ: ${info.holidayLabel}`
                                      : info.isFactoryOff
                                      ? `Nghỉ nhà máy${info.note ? `: ${info.note}` : ""}`
                                      : info.isWorking
                                      ? info.isWeekend
                                        ? "Làm bù cuối tuần"
                                        : "Ngày làm việc"
                                      : "Nghỉ cuối tuần",
                                    info.hasOverride ? "[Có điều chỉnh]" : "",
                                  ]
                                    .filter(Boolean)
                                    .join(" · ");

                                  return (
                                    <button
                                      type="button"
                                      key={key}
                                      className={`ym-cell ${stateCls}${isToday ? " ym-cell--today" : ""}`}
                                      title={tooltip}
                                      onPointerDown={(e) => {
                                        if (!canManageAnnual) return;
                                        if (e.pointerType !== "mouse" || e.button !== 0) return;
                                        e.preventDefault();
                                        setDragAnchor(key);
                                        setDragCurrent(key);
                                      }}
                                      onPointerEnter={(e) => {
                                        if (e.pointerType === "mouse") {
                                          setHoveredKey(key);
                                          if (dragAnchor) setDragCurrent(key);
                                        }
                                      }}
                                      onClick={(e) => {
                                        if (canManageAnnual && (e.detail === 0 || !window.matchMedia("(pointer: fine)").matches)) {
                                          openDayEditor(key, key);
                                        }
                                      }}
                                      onFocus={() => setHoveredKey(key)}
                                    >
                                      <span className="ym-cell__day tabular">{d}</span>
                                      <span className="ym-cell__dow">{WEEKDAY_SHORT[dow]}</span>
                                      {info.hasOverride && <span className="ym-cell__dot" aria-hidden="true" />}
                                    </button>
                                  );
                                })}

                                <div
                                  className="ym-sum-cell tabular"
                                  title={`${month.name}: ${summary.work} ngày làm, ${summary.off} ngày nghỉ${
                                    summary.holiday ? `, ${summary.holiday} ngày lễ` : ""
                                  }`}
                                >
                                  <strong>{summary.work}</strong>
                                  <span>/{monthDays}</span>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  )}

                  {/* ── Sub-view C: Classic 12-Month Grid View ── */}
                  {workspaceView === "year-grid" && (
                    <div className="annual-grid-wrap">
                      <p className="annual-grid-hint">
                        Ngày làm việc và ngày nghỉ được sinh tự động từ khung vận hành năm. Nhấn vào ngày để điều chỉnh.
                      </p>
                      <div className="annual-grid">
                        {MONTHS.map((month, m) => {
                          const length = new Date(year, m + 1, 0).getDate();
                          const firstWeekday = (new Date(year, m, 1).getDay() + 6) % 7;
                          return (
                            <section className="annual-grid-card" key={month.num}>
                              <div className="annual-grid-card__head">
                                <h3>{month.name}</h3>
                                <span className="tabular">{yearSummary.perMonth[m].work} ngày chạy</span>
                              </div>
                              <div className="annual-month">
                                {["T2", "T3", "T4", "T5", "T6", "T7", "CN"].map((label) => (
                                  <strong className="annual-weekday" key={label}>
                                    {label}
                                  </strong>
                                ))}
                                {Array.from({ length: firstWeekday }, (_, i) => (
                                  <span key={`blank-${i}`} aria-hidden="true" />
                                ))}
                                {Array.from({ length }, (_, i) => {
                                  const d = i + 1;
                                  const key = formatIsoDate(year, m, d);
                                  const dow = new Date(year, m, d).getDay();
                                  const info = classifyDay(key, dow);
                                  const cls = info.isHoliday
                                    ? info.isWorking
                                      ? "annual-day--holiday-work"
                                      : "annual-day--holiday"
                                    : info.isFactoryOff
                                    ? "annual-day--factory-off"
                                    : info.isWorking
                                    ? "annual-day--work"
                                    : "annual-day--off";
                                  return (
                                    <button
                                      type="button"
                                      key={key}
                                      className={`annual-day ${cls}`}
                                      title={`${key}: ${info.holidayLabel ?? (info.isWorking ? "Làm việc" : "Nghỉ")}${
                                        info.hasOverride ? " (có điều chỉnh)" : ""
                                      }`}
                                      onClick={() => { if (canManageAnnual) openDayEditor(key, key); }}
                                    >
                                      <span>{d}</span>
                                      <small>{info.isHoliday ? "Lễ" : info.hasOverride ? "*" : info.isWorking ? "L" : "N"}</small>
                                    </button>
                                  );
                                })}
                              </div>
                            </section>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </>
              )}
            </section>
          )}
        </>
      )}

      {/* ── Drawers ── */}
      <Drawer
        open={canManageAnnual && Boolean(editing)}
        onClose={() => setEditing("")}
        title="Điều chỉnh vận hành"
        subtitle="Thiết lập ngày làm việc, ngày lễ hoặc ngày nghỉ nhà máy theo khoảng"
        footer={
          <>
            <button type="button" className="btn btn--secondary" onClick={() => setEditing("")}>
              Đóng
            </button>
            <button
              type="button"
              className="btn btn--primary"
              disabled={busy || !editingEnd || editingEnd < editing}
              onClick={saveDay}
            >
              Lưu khoảng
            </button>
          </>
        }
      >
        <label className="field">
          <span className="field__label">Từ ngày</span>
          <input className="input tabular" type="date" value={editing} onChange={(e) => setEditing(e.target.value)} />
        </label>
        <label className="field">
          <span className="field__label">Đến ngày</span>
          <input
            className="input tabular"
            type="date"
            min={editing}
            value={editingEnd}
            onChange={(e) => setEditingEnd(e.target.value)}
          />
        </label>
        <label className="field">
          <span className="field__label">Loại ngày</span>
          <select className="select" value={ruleKind} onChange={(e) => setRuleKind(e.target.value as DayRuleKind)}>
            <option value="WORKDAY">Ngày làm việc</option>
            <option value="HOLIDAY">Ngày lễ (tô nổi bật & tính hệ số OT lễ)</option>
            <option value="FACTORY_OFF">Nghỉ nhà máy / Bảo trì</option>
          </select>
        </label>
        <label className="field">
          <span className="field__label">Ghi chú</span>
          <input
            className="input"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={
              ruleKind === "HOLIDAY" ? "VD: Tết Nguyên Đán, Quốc khánh 2/9..." : "VD: Bảo trì định kỳ, làm bù..."
            }
          />
        </label>
      </Drawer>

      <Drawer
        open={canManageAnnual && moduleForm}
        onClose={() => setModuleForm(false)}
        title="Thêm module"
        subtitle="Khai báo module / dây chuyền sản xuất mới"
        footer={
          <>
            <button type="button" className="btn btn--secondary" onClick={() => setModuleForm(false)}>
              Đóng
            </button>
            <button
              type="button"
              className="btn btn--primary"
              disabled={busy || !moduleCode.trim() || !moduleName.trim()}
              onClick={createModule}
            >
              Tạo module
            </button>
          </>
        }
      >
        <label className="field">
          <span className="field__label">Mã module</span>
          <input
            className="input"
            value={moduleCode}
            onChange={(e) => setModuleCode(e.target.value)}
            placeholder="VD: LINE_C"
          />
        </label>
        <label className="field">
          <span className="field__label">Tên module</span>
          <input
            className="input"
            value={moduleName}
            onChange={(e) => setModuleName(e.target.value)}
            placeholder="VD: Dây chuyền lắp ráp C"
          />
        </label>
      </Drawer>

      <Drawer
        open={canManageAnnual && staffingForm}
        onClose={() => setStaffingForm(false)}
        title="Định biên lặp theo khoảng"
        subtitle={`Áp dụng nhu cầu nhân sự theo ca và vị trí cho ${selectedModule?.name ?? "module"}`}
        footer={
          <>
            <button type="button" className="btn btn--secondary" onClick={() => setStaffingForm(false)}>
              Đóng
            </button>
            <button
              type="button"
              className="btn btn--primary"
              disabled={busy || !staffStart || !staffEnd || !staffTemplate || !staffPosition || staffCount < 0}
              onClick={saveStaffing}
            >
              Lưu quy tắc
            </button>
          </>
        }
      >
        <label className="field">
          <span className="field__label">Từ ngày</span>
          <input className="input tabular" type="date" value={staffStart} onChange={(e) => setStaffStart(e.target.value)} />
        </label>
        <label className="field">
          <span className="field__label">Đến ngày</span>
          <input className="input tabular" type="date" value={staffEnd} onChange={(e) => setStaffEnd(e.target.value)} />
        </label>
        <label className="field">
          <span className="field__label">Ca</span>
          <select className="select" value={staffTemplate} onChange={(e) => setStaffTemplate(e.target.value)}>
            <option value="">Chọn ca</option>
            {templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="field__label">Vị trí</span>
          <select className="select" value={staffPosition} onChange={(e) => setStaffPosition(e.target.value)}>
            <option value="">Chọn vị trí</option>
            {positions.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="field__label">Số người cần</span>
          <input
            className="input tabular"
            type="number"
            min={0}
            value={staffCount}
            onChange={(e) => setStaffCount(Number(e.target.value))}
          />
        </label>
      </Drawer>

      <Drawer
        open={canManageAnnual && patternForm}
        onClose={() => setPatternForm(false)}
        title="Chu kỳ ca theo khoảng"
        subtitle={`Gán mẫu xoay ca cho ${selectedModule?.name ?? "module"}`}
        footer={
          <>
            <button type="button" className="btn btn--secondary" onClick={() => setPatternForm(false)}>
              Đóng
            </button>
            <button
              type="button"
              className="btn btn--primary"
              disabled={busy || !rotationId || !staffStart || !staffEnd}
              onClick={savePattern}
            >
              Lưu chu kỳ
            </button>
          </>
        }
      >
        <label className="field">
          <span className="field__label">Từ ngày</span>
          <input className="input tabular" type="date" value={staffStart} onChange={(e) => setStaffStart(e.target.value)} />
        </label>
        <label className="field">
          <span className="field__label">Đến ngày</span>
          <input className="input tabular" type="date" value={staffEnd} onChange={(e) => setStaffEnd(e.target.value)} />
        </label>
        <label className="field">
          <span className="field__label">Chu kỳ</span>
          <select className="select" value={rotationId} onChange={(e) => setRotationId(e.target.value)}>
            <option value="">Chọn chu kỳ</option>
            {rotations.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name} · {r.cycle_days} ngày
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="field__label">Ca áp dụng</span>
          <select className="select" value={patternTemplate} onChange={(e) => setPatternTemplate(e.target.value)}>
            <option value="">Tất cả ca</option>
            {templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </label>
      </Drawer>

      <style jsx>{`
        .annual-head {
          gap: 12px;
        }
        .year-stepper {
          display: inline-flex;
          align-items: center;
          height: 36px;
          background: var(--surface);
          border: 1px solid var(--hairline-strong);
          border-radius: var(--r-pill);
          overflow: hidden;
        }
        .year-stepper__btn {
          width: 30px;
          height: 100%;
          border: none;
          background: transparent;
          color: var(--text-2);
          font-size: 16px;
          line-height: 1;
          cursor: pointer;
          display: grid;
          place-items: center;
          transition: background-color 140ms ease, color 140ms ease;
        }
        .year-stepper__btn:hover {
          background: var(--surface-muted);
          color: var(--text);
        }
        .year-stepper__input {
          width: 58px;
          height: 100%;
          border: none;
          border-left: 1px solid var(--hairline);
          border-right: 1px solid var(--hairline);
          background: transparent;
          text-align: center;
          font-size: 13.5px;
          font-weight: 600;
          color: var(--text);
          outline: none;
          -moz-appearance: textfield;
        }
        .year-stepper__input::-webkit-outer-spin-button,
        .year-stepper__input::-webkit-inner-spin-button {
          -webkit-appearance: none;
          margin: 0;
        }

        /* ── Plant KPI Strip (Unified Panel + Hairlines) ── */
        .annual-kpi-strip {
          display: grid;
          grid-template-columns: repeat(4, minmax(0, 1fr));
          background: var(--surface);
          border: 1px solid var(--hairline);
          border-radius: var(--r-card);
          box-shadow: var(--sh-card);
          overflow: hidden;
          margin-bottom: 16px;
        }
        .annual-kpi {
          display: flex;
          flex-direction: column;
          gap: 4px;
          padding: 15px 18px;
        }
        .annual-kpi + .annual-kpi {
          border-left: 1px solid var(--hairline);
        }
        .annual-kpi__label {
          font-size: 11.5px;
          font-weight: 600;
          color: var(--text-3);
        }
        .annual-kpi__val {
          font-size: 21px;
          font-weight: 700;
          letter-spacing: -0.025em;
          color: var(--text);
          line-height: 1.2;
        }
        .annual-kpi__val small {
          font-size: 13px;
          font-weight: 500;
          color: var(--text-3);
        }
        .annual-kpi__val--ok {
          color: var(--ok);
          font-size: 18px;
        }
        .annual-kpi__val--danger {
          color: var(--danger);
          font-size: 18px;
        }
        .annual-kpi__meta {
          font-size: 12px;
          color: var(--text-2);
        }

        /* ── Unified Module Operating Workspace ── */
        .annual-workspace {
          background: var(--surface);
          border: 1px solid var(--hairline);
          border-radius: var(--r-card);
          box-shadow: var(--sh-card);
          overflow: hidden;
          margin-top: 16px;
        }
        .annual-ws__header {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          flex-wrap: wrap;
          padding: 14px 18px;
          border-bottom: 1px solid var(--hairline);
          background: var(--surface);
        }
        .annual-ws__left {
          display: flex;
          align-items: center;
          gap: 12px;
          flex-wrap: wrap;
        }
        .annual-ws__mod-pills {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          flex-wrap: wrap;
        }
        .annual-mod-pill {
          display: inline-flex;
          align-items: center;
          gap: 7px;
          padding: 6px 12px;
          border-radius: var(--r-pill);
          border: 1px solid var(--hairline-strong);
          background: var(--surface-muted);
          color: var(--text-2);
          font-size: 12.5px;
          cursor: pointer;
          transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease;
        }
        .annual-mod-pill:hover {
          border-color: var(--primary);
          color: var(--text);
        }
        .annual-mod-pill--active {
          background: var(--primary-tint);
          border-color: var(--primary);
          color: var(--text);
        }
        .annual-mod-pill__code {
          font-weight: 700;
          color: var(--primary);
          font-size: 11.5px;
          letter-spacing: 0.03em;
        }
        .annual-mod-pill__name {
          font-weight: 500;
          max-width: 220px;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .annual-ws__meta {
          display: inline-flex;
          align-items: center;
          gap: 8px;
          flex-wrap: wrap;
        }
        .annual-rev {
          font-size: 12px;
          font-weight: 600;
          color: var(--text-3);
        }
        .annual-pattern-tag {
          font-size: 12px;
          font-weight: 500;
          color: var(--text-2);
          padding: 2px 8px;
          border-radius: var(--r-pill);
          background: var(--surface-muted);
          border: 1px solid var(--hairline);
        }
        .annual-ws__actions {
          display: flex;
          align-items: center;
          gap: 8px;
          flex-wrap: wrap;
        }
        .annual-ws__subbar {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          flex-wrap: wrap;
          padding: 10px 18px;
          background: var(--surface-muted);
          border-bottom: 1px solid var(--hairline);
        }
        .annual-ws__empty {
          padding: 36px 24px;
          text-align: center;
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: 10px;
        }
        .annual-ws__empty h3 {
          font-size: 16px;
          font-weight: 600;
          color: var(--text);
        }
        .annual-ws__empty p {
          font-size: 13px;
          color: var(--text-2);
          max-width: 440px;
        }
        .annual-ws__create-row {
          display: flex;
          align-items: center;
          gap: 10px;
          margin-top: 6px;
          flex-wrap: wrap;
          justify-content: center;
        }

        /* ── Master-Detail Month Operating Split Pane ── */
        .annual-split {
          display: grid;
          grid-template-columns: minmax(0, 1.55fr) minmax(300px, 1fr);
        }
        .annual-month-pane {
          padding: 16px 18px;
          display: flex;
          flex-direction: column;
          gap: 12px;
          border-right: 1px solid var(--hairline);
        }
        .annual-month-pane__head {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          flex-wrap: wrap;
        }
        .annual-month-nav {
          display: inline-flex;
          align-items: center;
          gap: 8px;
        }
        .annual-month-nav strong {
          font-size: 15.5px;
          font-weight: 700;
          letter-spacing: -0.02em;
          min-width: 118px;
          text-align: center;
        }
        .annual-month-nav__btn {
          width: 30px;
          height: 30px;
          border-radius: var(--r-pill);
          border: 1px solid var(--hairline-strong);
          background: var(--surface);
          color: var(--text-2);
          font-size: 16px;
          display: grid;
          place-items: center;
          cursor: pointer;
          transition: background-color 140ms ease, color 140ms ease;
        }
        .annual-month-nav__btn:hover {
          background: var(--hover);
          color: var(--primary);
        }
        .annual-month-pane__stats {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          font-size: 12.5px;
          color: var(--text-2);
        }
        .annual-month-pane__stats strong {
          color: var(--text);
        }

        .annual-cal-grid {
          display: grid;
          grid-template-columns: repeat(7, minmax(0, 1fr));
          gap: 6px;
        }
        .annual-cal-dow {
          text-align: center;
          font-size: 11px;
          font-weight: 700;
          color: var(--text-3);
          padding: 4px 0;
        }
        .annual-cal-blank {
          min-height: 62px;
        }
        .annual-cal-day {
          min-height: 62px;
          padding: 7px 8px;
          border-radius: 10px;
          border: 1px solid var(--hairline);
          background: var(--surface);
          display: flex;
          flex-direction: column;
          justify-content: space-between;
          text-align: left;
          cursor: pointer;
          transition: border-color 140ms ease, background-color 140ms ease, box-shadow 140ms ease;
        }
        .annual-cal-day:hover {
          border-color: var(--primary);
        }
        .annual-cal-day--off {
          background: var(--surface-muted);
          color: var(--text-3);
        }
        .annual-cal-day--holiday {
          background: var(--danger-bg);
          border-color: rgba(200, 30, 30, 0.28);
          color: var(--danger);
        }
        .annual-cal-day--holiday-work {
          background: var(--ok-bg);
          border-color: rgba(21, 128, 61, 0.35);
        }
        .annual-cal-day--factory-off {
          background: var(--heat-bg);
          border-color: rgba(180, 83, 9, 0.32);
          color: var(--heat);
        }
        .annual-cal-day--selected {
          border-color: var(--primary);
          background: var(--primary-tint);
          box-shadow: 0 0 0 1.5px var(--primary);
        }
        .annual-cal-day--today .annual-cal-day__num {
          display: inline-grid;
          place-items: center;
          width: 22px;
          height: 22px;
          border-radius: 50%;
          background: var(--primary);
          color: #fff;
        }
        .annual-cal-day__top {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 4px;
        }
        .annual-cal-day__num {
          font-size: 12.5px;
          font-weight: 700;
          color: inherit;
        }
        .annual-cal-day__dot {
          width: 6px;
          height: 6px;
          border-radius: 50%;
          background: var(--primary);
        }
        .annual-cal-day__meta {
          font-size: 10.5px;
          color: var(--text-2);
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .annual-cal-day--holiday .annual-cal-day__meta {
          color: var(--danger);
          font-weight: 600;
        }
        .annual-cal-day--factory-off .annual-cal-day__meta {
          color: var(--heat);
          font-weight: 600;
        }
        .annual-cal-day__warn {
          color: var(--danger);
          font-weight: 700;
        }
        .annual-cal-legend {
          display: flex;
          align-items: center;
          gap: 14px;
          flex-wrap: wrap;
          padding-top: 8px;
          border-top: 1px solid var(--hairline);
          font-size: 11.5px;
          color: var(--text-2);
        }

        /* ── Right Inspector Pane ── */
        .annual-inspector {
          display: flex;
          flex-direction: column;
          background: var(--surface);
        }
        .annual-inspector__block {
          padding: 16px 18px;
          display: flex;
          flex-direction: column;
          gap: 10px;
        }
        .annual-inspector__block + .annual-inspector__block {
          border-top: 1px solid var(--hairline);
        }
        .annual-inspector__head {
          display: flex;
          align-items: flex-start;
          justify-content: space-between;
          gap: 10px;
        }
        .annual-inspector__head h3 {
          font-size: 15.5px;
          font-weight: 700;
          letter-spacing: -0.02em;
          margin-top: 2px;
          color: var(--text);
        }
        .annual-inspector__head h4 {
          font-size: 13.5px;
          font-weight: 700;
          margin-top: 2px;
          color: var(--text);
        }
        .annual-inspector__status-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          flex-wrap: wrap;
        }
        .annual-inspector__summary {
          font-size: 12px;
          font-weight: 600;
          color: var(--text-2);
        }
        .annual-inspector__note {
          font-size: 12.5px;
          color: var(--text-body);
          background: var(--surface-muted);
          border-radius: 8px;
          padding: 8px 10px;
          border: 1px solid var(--hairline);
        }
        .annual-inspector__empty {
          font-size: 12.5px;
          color: var(--text-3);
        }
        .annual-inspector__hint {
          font-size: 11.5px;
          color: var(--text-3);
          line-height: 1.45;
        }
        .annual-shift-list {
          display: flex;
          flex-direction: column;
          border: 1px solid var(--hairline);
          border-radius: 12px;
          overflow: hidden;
        }
        .annual-shift-item {
          padding: 11px 12px;
          display: flex;
          flex-direction: column;
          gap: 8px;
          background: var(--surface);
        }
        .annual-shift-item + .annual-shift-item {
          border-top: 1px solid var(--hairline);
        }
        .annual-shift-item__head {
          display: flex;
          align-items: baseline;
          justify-content: space-between;
          gap: 8px;
          font-size: 12.5px;
        }
        .annual-shift-item__head span {
          font-size: 11.5px;
          color: var(--text-2);
        }
        .annual-shift-item__head b {
          color: var(--text);
        }
        .annual-shift-item__chips {
          display: flex;
          flex-wrap: wrap;
          gap: 6px;
        }
        .annual-pos-chip {
          display: inline-flex;
          align-items: center;
          gap: 8px;
          padding: 5px 9px;
          border-radius: 8px;
          background: var(--surface-muted);
          border: 1px solid var(--hairline);
          font-size: 12px;
          color: var(--text-body);
        }
        .annual-pos-chip b {
          color: var(--primary);
          font-weight: 700;
        }
        .annual-rules-list {
          display: flex;
          flex-direction: column;
          gap: 6px;
        }
        .annual-rule-row {
          padding: 9px 11px;
          border-radius: 10px;
          background: var(--surface-muted);
          border: 1px solid var(--hairline);
          display: flex;
          flex-direction: column;
          gap: 3px;
        }
        .annual-rule-row__top {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          font-size: 12.5px;
        }
        .annual-rule-row__top span {
          font-size: 11.5px;
          color: var(--text-3);
          font-weight: 600;
        }
        .annual-rule-row__items {
          font-size: 12px;
          color: var(--text-2);
        }
        .annual-exc-list {
          display: flex;
          flex-direction: column;
          gap: 4px;
        }
        .annual-exc-item {
          display: flex;
          align-items: center;
          gap: 8px;
          padding: 7px 9px;
          border-radius: 8px;
          border: 1px solid transparent;
          background: var(--surface-muted);
          font-size: 12px;
          color: var(--text-body);
          text-align: left;
          cursor: pointer;
          transition: border-color 140ms ease, background-color 140ms ease;
        }
        .annual-exc-item:hover {
          border-color: var(--primary);
          background: var(--primary-tint);
        }
        .annual-exc-dot {
          width: 7px;
          height: 7px;
          border-radius: 50%;
          flex-shrink: 0;
        }
        .annual-exc-dot--holiday {
          background: var(--danger);
        }
        .annual-exc-dot--factory-off {
          background: var(--heat);
        }
        .annual-exc-dot--override {
          background: var(--primary);
        }

        /* ── Full-Year 12x31 Wall-Planner Matrix ── */
        .year-planner {
          display: flex;
          flex-direction: column;
          user-select: none;
        }
        .year-planner__bar {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          flex-wrap: wrap;
          padding: 10px 18px;
          border-bottom: 1px solid var(--hairline);
          background: var(--surface);
        }
        .year-planner__stats {
          display: flex;
          align-items: center;
          gap: 14px;
          flex-wrap: wrap;
          font-size: 12px;
          color: var(--text-2);
        }
        .yp-stat {
          display: inline-flex;
          align-items: center;
          gap: 6px;
        }
        .yp-stat strong {
          color: var(--text);
          font-weight: 600;
        }
        .yp-stat--holiday strong {
          color: var(--danger);
          font-weight: 700;
        }
        .yp-swatch {
          width: 12px;
          height: 12px;
          border-radius: 3px;
          display: inline-block;
          flex-shrink: 0;
        }
        .yp-swatch--work {
          background: var(--surface);
          border: 1px solid var(--hairline-strong);
        }
        .yp-swatch--weekend {
          background: var(--primary-tint);
          border: 1px solid var(--primary-soft-hover);
        }
        .yp-swatch--holiday {
          background: var(--danger);
          border: 1px solid #a61616;
        }
        .yp-swatch--factory-off {
          background: var(--heat-bg);
          border: 1px solid rgba(180, 83, 9, 0.4);
        }
        .yp-dot-sample {
          width: 7px;
          height: 7px;
          border-radius: 50%;
          background: var(--primary);
          display: inline-block;
        }
        .year-planner__hint {
          font-size: 12px;
          color: var(--text-3);
          min-height: 18px;
          display: flex;
          align-items: center;
        }
        .year-planner__hint strong {
          color: var(--text);
          font-weight: 600;
        }
        .yp-hint-holiday {
          color: var(--danger);
          font-weight: 600;
        }
        .yp-hint-amber {
          color: var(--heat);
          font-weight: 600;
        }

        .year-planner__scroll {
          overflow-x: auto;
          -webkit-overflow-scrolling: touch;
          overscroll-behavior-x: contain;
          background: var(--surface);
        }
        .year-matrix {
          display: flex;
          flex-direction: column;
          width: 100%;
          min-width: 860px;
          padding: 8px 12px 12px;
          gap: 3px;
        }
        .ym-row {
          display: grid;
          grid-template-columns: 66px repeat(31, minmax(0, 1fr)) 46px;
          gap: 2px;
          align-items: stretch;
          border-radius: 6px;
        }
        .ym-row--head {
          padding-bottom: 4px;
          margin-bottom: 2px;
          border-bottom: 1px solid var(--hairline);
          border-radius: 0;
        }
        .ym-month-head {
          display: flex;
          align-items: center;
          padding-left: 6px;
          position: sticky;
          left: 0;
          z-index: 3;
          background: var(--surface);
        }
        .ym-year-tag {
          font-size: 11px;
          font-weight: 700;
          letter-spacing: 0.04em;
          color: var(--primary);
        }
        .ym-day-head {
          text-align: center;
          font-size: 10.5px;
          font-weight: 600;
          color: var(--text-4);
          line-height: 20px;
        }
        .ym-sum-head {
          text-align: right;
          padding-right: 6px;
          font-size: 10.5px;
          font-weight: 600;
          color: var(--text-4);
          line-height: 20px;
        }
        .ym-month-cell {
          display: flex;
          align-items: baseline;
          gap: 5px;
          padding: 0 6px;
          position: sticky;
          left: 0;
          z-index: 2;
          background: var(--surface);
          align-self: center;
        }
        .ym-month-num {
          font-size: 16px;
          font-weight: 700;
          letter-spacing: -0.04em;
          line-height: 1;
          color: var(--primary);
        }
        .ym-month-short {
          font-size: 10px;
          font-weight: 700;
          letter-spacing: 0.03em;
          color: var(--text-3);
        }
        .ym-cell {
          position: relative;
          height: clamp(32px, calc((100vh - 300px) / 12), 42px);
          border-radius: 5px;
          border: 1px solid var(--hairline);
          background: var(--surface);
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          gap: 1px;
          padding: 2px 1px;
          cursor: pointer;
          transition: border-color 120ms ease, background-color 120ms ease, transform 100ms ease-out;
        }
        .ym-cell:active {
          transform: scale(0.95);
        }
        @media (hover: hover) and (pointer: fine) {
          .ym-cell:hover {
            border-color: var(--primary);
            z-index: 3;
            box-shadow: 0 0 0 1.5px var(--primary);
          }
          .ym-cell--holiday:hover {
            border-color: #991b1b;
            box-shadow: 0 0 0 1.5px var(--danger);
          }
        }
        .ym-cell__day {
          font-size: 11px;
          font-weight: 600;
          line-height: 1.05;
          color: var(--text);
        }
        .ym-cell__dow {
          font-size: 9px;
          font-weight: 500;
          line-height: 1;
          color: var(--text-4);
        }
        .ym-cell__dot {
          position: absolute;
          top: 3px;
          right: 3px;
          width: 4.5px;
          height: 4.5px;
          border-radius: 50%;
          background: var(--primary);
        }
        .ym-cell--work {
          background: var(--surface);
          border-color: var(--hairline);
        }
        .ym-row--alt .ym-cell--work {
          background: #fafcff;
        }
        .ym-cell--weekend {
          background: var(--primary-tint);
          border-color: var(--primary-soft);
        }
        .ym-cell--weekend .ym-cell__day {
          color: var(--primary-soft-text);
          font-weight: 700;
        }
        .ym-cell--weekend .ym-cell__dow {
          color: var(--text-3);
        }
        .ym-cell--holiday {
          background: linear-gradient(180deg, #dc2626 0%, #c81e1e 100%);
          border-color: #b91c1c;
          z-index: 1;
        }
        .ym-cell--holiday .ym-cell__day {
          color: #ffffff;
          font-weight: 700;
        }
        .ym-cell--holiday .ym-cell__dow {
          color: rgba(255, 255, 255, 0.88);
          font-weight: 600;
        }
        .ym-cell--holiday .ym-cell__dot {
          background: #ffffff;
        }
        .ym-cell--holiday-work {
          background: var(--ok-bg);
          border-color: var(--ok);
        }
        .ym-cell--holiday-work .ym-cell__day,
        .ym-cell--holiday-work .ym-cell__dow {
          color: var(--ok);
        }
        .ym-cell--factory-off {
          background: var(--heat-bg);
          border-color: rgba(180, 83, 9, 0.32);
        }
        .ym-cell--factory-off .ym-cell__day {
          color: var(--heat);
          font-weight: 700;
        }
        .ym-cell--factory-off .ym-cell__dow {
          color: var(--heat);
          opacity: 0.82;
        }
        .ym-cell--weekend-work {
          background: var(--ok-bg);
          border-color: rgba(21, 128, 61, 0.3);
        }
        .ym-cell--weekend-work .ym-cell__day,
        .ym-cell--weekend-work .ym-cell__dow {
          color: var(--ok);
        }
        .ym-cell--selected {
          background: var(--primary-soft);
          border-color: var(--primary);
          box-shadow: 0 0 0 1.5px var(--primary);
          z-index: 2;
        }
        .ym-cell--selected .ym-cell__day,
        .ym-cell--selected .ym-cell__dow {
          color: var(--primary);
        }
        .ym-cell--today {
          box-shadow: inset 0 0 0 2px var(--primary);
        }
        .ym-cell--empty {
          cursor: default;
          border-color: transparent;
          background: var(--surface-muted);
          opacity: 0.55;
        }
        .ym-sum-cell {
          display: flex;
          align-items: baseline;
          justify-content: flex-end;
          padding-right: 6px;
          font-size: 11px;
          color: var(--text-4);
          align-self: center;
        }
        .ym-sum-cell strong {
          font-size: 12px;
          font-weight: 700;
          color: var(--text);
        }

        /* ── Classic 12-Month Grid View ── */
        .annual-grid-wrap {
          padding: 16px 18px;
          display: flex;
          flex-direction: column;
          gap: 12px;
        }
        .annual-grid-hint {
          font-size: 12.5px;
          color: var(--text-2);
        }
        .annual-grid {
          display: grid;
          grid-template-columns: repeat(3, minmax(0, 1fr));
          gap: 12px;
        }
        .annual-grid-card {
          border: 1px solid var(--hairline);
          border-radius: 14px;
          padding: 14px;
          background: var(--surface);
        }
        .annual-grid-card__head {
          display: flex;
          align-items: baseline;
          justify-content: space-between;
          margin-bottom: 10px;
        }
        .annual-grid-card__head h3 {
          font-size: 14px;
          font-weight: 700;
          color: var(--text);
        }
        .annual-grid-card__head span {
          font-size: 11.5px;
          color: var(--text-3);
        }
        .annual-month {
          display: grid;
          grid-template-columns: repeat(7, 1fr);
          gap: 4px;
        }
        .annual-weekday {
          text-align: center;
          font-size: 10.5px;
          font-weight: 600;
          color: var(--text-3);
          padding: 3px 0;
        }
        .annual-day {
          min-height: 32px;
          border: 1px solid var(--hairline);
          background: var(--surface);
          border-radius: var(--r-chip);
          display: flex;
          justify-content: space-between;
          align-items: center;
          padding: 3px 5px;
          cursor: pointer;
          font-size: 11.5px;
          transition: border-color 0.15s, background-color 0.15s;
        }
        .annual-day:hover {
          border-color: var(--primary);
        }
        .annual-day small {
          font-size: 9px;
          font-weight: 600;
          opacity: 0.8;
        }
        .annual-day--work {
          background: var(--surface);
          color: var(--text);
          border-color: var(--hairline-strong);
        }
        .annual-day--off {
          background: var(--primary-tint);
          color: var(--primary-soft-text);
          border-color: var(--primary-soft);
        }
        .annual-day--holiday {
          background: var(--danger);
          color: #ffffff;
          border-color: #b91c1c;
          font-weight: 700;
        }
        .annual-day--holiday-work {
          background: var(--ok-bg);
          color: var(--ok);
          border-color: var(--ok);
        }
        .annual-day--factory-off {
          background: var(--heat-bg);
          color: var(--heat);
          border-color: rgba(180, 83, 9, 0.32);
        }

        @media (max-width: 1120px) {
          .annual-split {
            grid-template-columns: 1fr;
          }
          .annual-month-pane {
            border-right: 0;
            border-bottom: 1px solid var(--hairline);
          }
          .annual-kpi-strip {
            grid-template-columns: repeat(2, minmax(0, 1fr));
          }
          .annual-kpi:nth-child(3) {
            border-left: 0;
            border-top: 1px solid var(--hairline);
          }
          .annual-kpi:nth-child(4) {
            border-top: 1px solid var(--hairline);
          }
        }
        @media (max-width: 1000px) {
          .annual-grid {
            grid-template-columns: repeat(2, 1fr);
          }
        }
        @media (max-width: 650px) {
          .annual-kpi-strip {
            grid-template-columns: 1fr;
          }
          .annual-kpi + .annual-kpi {
            border-left: 0;
            border-top: 1px solid var(--hairline);
          }
          .annual-grid {
            grid-template-columns: 1fr;
          }
          .annual-cal-day {
            min-height: 52px;
            padding: 5px;
          }
          .annual-cal-day__meta {
            font-size: 9.5px;
          }
        }
      `}</style>
    </>
  );
}
