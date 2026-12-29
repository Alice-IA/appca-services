import { PulsoBackendError } from "@/lib/insforge/errors";
import type {
  ReportComparisonMode,
  ReportDatePreset,
  ResolvedPeriodWindow,
} from "./types";

interface LocalDateParts {
  year: number;
  month: number; // 1..12
  day: number; // 1..31
  hour: number;
  minute: number;
  second: number;
  weekdayIndex: number; // 0 = Mon .. 6 = Sun
}

const WEEKDAY_MAP: Record<string, number> = {
  Mon: 0,
  Tue: 1,
  Wed: 2,
  Thu: 3,
  Fri: 4,
  Sat: 5,
  Sun: 6,
};

function getLocalParts(date: Date, timeZone: string): LocalDateParts {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    weekday: "short",
    hourCycle: "h23",
  });

  const map: Record<string, string> = {};
  for (const part of formatter.formatToParts(date)) {
    if (part.type !== "literal") map[part.type] = part.value;
  }

  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour: Number(map.hour === "24" ? 0 : map.hour),
    minute: Number(map.minute),
    second: Number(map.second),
    weekdayIndex: WEEKDAY_MAP[map.weekday] ?? 0,
  };
}

/**
 * Converts a local calendar midnight (YYYY-MM-DD 00:00:00 in `timeZone`) to its exact UTC Date.
 */
export function localMidnightToUtc(
  year: number,
  month: number,
  day: number,
  timeZone: string
): Date {
  // Initial guess in UTC
  const guessMs = Date.UTC(year, month - 1, day, 0, 0, 0);
  const guessDate = new Date(guessMs);
  const observed = getLocalParts(guessDate, timeZone);
  const observedAsUtcMs = Date.UTC(
    observed.year,
    observed.month - 1,
    observed.day,
    observed.hour,
    observed.minute,
    observed.second
  );
  const offsetMs = observedAsUtcMs - guessMs;
  const corrected = new Date(guessMs - offsetMs);

  // Second pass handles DST transition boundaries accurately
  const check = getLocalParts(corrected, timeZone);
  const checkAsUtcMs = Date.UTC(
    check.year,
    check.month - 1,
    check.day,
    check.hour,
    check.minute,
    check.second
  );
  const targetAsUtcMs = Date.UTC(year, month - 1, day, 0, 0, 0);
  const residual = checkAsUtcMs - targetAsUtcMs;
  return new Date(corrected.getTime() - residual);
}

function addCalendarDays(
  year: number,
  month: number,
  day: number,
  deltaDays: number
): { year: number; month: number; day: number } {
  const d = new Date(Date.UTC(year, month - 1, day + deltaDays));
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
  };
}

export const PRESET_LABELS: Record<ReportDatePreset, string> = {
  TODAY: "Hoy",
  YESTERDAY: "Ayer",
  THIS_WEEK: "Esta semana",
  LAST_WEEK: "Semana anterior",
  LAST_7_DAYS: "Últimos 7 días",
  LAST_30_DAYS: "Últimos 30 días",
  THIS_MONTH: "Este mes",
  LAST_MONTH: "Mes anterior",
  CUSTOM: "Rango personalizado",
};

export interface CustomDateRangeValidation {
  status: "incomplete" | "valid" | "invalid";
  errorMessage: string | null;
  startIso: string | null;
  endIso: string | null;
}

/**
 * Validates HTML `<input type="date">` (`YYYY-MM-DD`) custom range inputs on the client
 * BEFORE issuing any `/api/reports/overview` request.
 * A single-day range (`start === end`) is valid (00:00:00 -> 23:59:59).
 * Reversed or unparseable dates are rejected immediately without hitting the API.
 */
export function validateCustomDateRangeInput(
  customStart: string,
  customEnd: string
): CustomDateRangeValidation {
  const startTrimmed = customStart.trim();
  const endTrimmed = customEnd.trim();

  if (!startTrimmed || !endTrimmed) {
    return {
      status: "incomplete",
      errorMessage: null,
      startIso: null,
      endIso: null,
    };
  }

  const isoDatePattern = /^\d{4}-\d{2}-\d{2}$/;
  if (!isoDatePattern.test(startTrimmed) || !isoDatePattern.test(endTrimmed)) {
    return {
      status: "invalid",
      errorMessage:
        "El rango personalizado es inválido (fin debe ser mayor que inicio).",
      startIso: null,
      endIso: null,
    };
  }

  const startDate = new Date(`${startTrimmed}T00:00:00`);
  const endDate = new Date(`${endTrimmed}T23:59:59`);

  if (
    Number.isNaN(startDate.getTime()) ||
    Number.isNaN(endDate.getTime()) ||
    endDate.getTime() <= startDate.getTime()
  ) {
    return {
      status: "invalid",
      errorMessage:
        "El rango personalizado es inválido (fin debe ser mayor que inicio).",
      startIso: null,
      endIso: null,
    };
  }

  return {
    status: "valid",
    errorMessage: null,
    startIso: startDate.toISOString(),
    endIso: endDate.toISOString(),
  };
}

export function buildReportsOverviewRequestPath(params: {
  preset: ReportDatePreset;
  comparison: ReportComparisonMode;
  businessId?: string | null;
  branchId?: string | null;
  programId?: string | null;
  customStart?: string;
  customEnd?: string;
}): {
  shouldFetch: boolean;
  path: string | null;
  validationError: string | null;
} {
  let startIso: string | null = null;
  let endIso: string | null = null;

  if (params.preset === "CUSTOM") {
    const validation = validateCustomDateRangeInput(
      params.customStart ?? "",
      params.customEnd ?? ""
    );
    if (validation.status !== "valid" || !validation.startIso || !validation.endIso) {
      return {
        shouldFetch: false,
        path: null,
        validationError: validation.errorMessage,
      };
    }
    startIso = validation.startIso;
    endIso = validation.endIso;
  }

  const qs = new URLSearchParams({
    preset: params.preset,
    comparison: params.comparison,
  });
  if (params.businessId) qs.set("businessId", params.businessId);
  if (params.branchId) qs.set("branchId", params.branchId);
  if (params.programId) qs.set("programId", params.programId);
  if (startIso && endIso) {
    qs.set("startDate", startIso);
    qs.set("endDate", endIso);
  }

  return {
    shouldFetch: true,
    path: `/api/reports/overview?${qs.toString()}`,
    validationError: null,
  };
}

/**
 * Resolves a timezone-aware half-open [startAt, endAt) UTC window and an equivalent
 * comparison period (clipping to the same elapsed interval when the current period is partial).
 */
export function resolveReportPeriodWindow(params: {
  preset: ReportDatePreset;
  timezone?: string;
  comparison?: ReportComparisonMode;
  customStartAt?: string;
  customEndAt?: string;
  now?: Date;
}): ResolvedPeriodWindow {
  const timezone = params.timezone?.trim() || "America/Mexico_City";
  const comparisonMode = params.comparison ?? "PREVIOUS_PERIOD";
  const now = params.now ?? new Date();
  const local = getLocalParts(now, timezone);

  let startUtc: Date;
  let endUtc: Date;
  let isPartial = false;
  let compStartUtc: Date | null = null;
  let compEndUtc: Date | null = null;
  let matchedElapsedMs = false;

  const todayMidnight = localMidnightToUtc(local.year, local.month, local.day, timezone);

  switch (params.preset) {
    case "TODAY": {
      startUtc = todayMidnight;
      endUtc = now;
      isPartial = true;
      const y = addCalendarDays(local.year, local.month, local.day, -1);
      compStartUtc = localMidnightToUtc(y.year, y.month, y.day, timezone);
      compEndUtc = new Date(compStartUtc.getTime() + (endUtc.getTime() - startUtc.getTime()));
      matchedElapsedMs = true;
      break;
    }

    case "YESTERDAY": {
      const y = addCalendarDays(local.year, local.month, local.day, -1);
      const yPrev = addCalendarDays(local.year, local.month, local.day, -2);
      startUtc = localMidnightToUtc(y.year, y.month, y.day, timezone);
      endUtc = todayMidnight;
      compStartUtc = localMidnightToUtc(yPrev.year, yPrev.month, yPrev.day, timezone);
      compEndUtc = startUtc;
      break;
    }

    case "THIS_WEEK": {
      // Week starts Monday 00:00 in business timezone
      const mon = addCalendarDays(local.year, local.month, local.day, -local.weekdayIndex);
      const prevMon = addCalendarDays(mon.year, mon.month, mon.day, -7);
      startUtc = localMidnightToUtc(mon.year, mon.month, mon.day, timezone);
      endUtc = now;
      isPartial = true;
      compStartUtc = localMidnightToUtc(prevMon.year, prevMon.month, prevMon.day, timezone);
      compEndUtc = new Date(compStartUtc.getTime() + (endUtc.getTime() - startUtc.getTime()));
      matchedElapsedMs = true;
      break;
    }

    case "LAST_WEEK": {
      const thisMon = addCalendarDays(local.year, local.month, local.day, -local.weekdayIndex);
      const lastMon = addCalendarDays(thisMon.year, thisMon.month, thisMon.day, -7);
      const prevMon = addCalendarDays(thisMon.year, thisMon.month, thisMon.day, -14);
      startUtc = localMidnightToUtc(lastMon.year, lastMon.month, lastMon.day, timezone);
      endUtc = localMidnightToUtc(thisMon.year, thisMon.month, thisMon.day, timezone);
      compStartUtc = localMidnightToUtc(prevMon.year, prevMon.month, prevMon.day, timezone);
      compEndUtc = startUtc;
      break;
    }

    case "LAST_7_DAYS": {
      endUtc = now;
      startUtc = new Date(now.getTime() - 7 * 86_400_000);
      compEndUtc = startUtc;
      compStartUtc = new Date(startUtc.getTime() - 7 * 86_400_000);
      break;
    }

    case "LAST_30_DAYS": {
      endUtc = now;
      startUtc = new Date(now.getTime() - 30 * 86_400_000);
      compEndUtc = startUtc;
      compStartUtc = new Date(startUtc.getTime() - 30 * 86_400_000);
      break;
    }

    case "THIS_MONTH": {
      startUtc = localMidnightToUtc(local.year, local.month, 1, timezone);
      endUtc = now;
      isPartial = true;
      const prevYear = local.month === 1 ? local.year - 1 : local.year;
      const prevMonth = local.month === 1 ? 12 : local.month - 1;
      compStartUtc = localMidnightToUtc(prevYear, prevMonth, 1, timezone);
      const elapsedMs = endUtc.getTime() - startUtc.getTime();
      const prevMonthEnd = startUtc.getTime();
      compEndUtc = new Date(Math.min(compStartUtc.getTime() + elapsedMs, prevMonthEnd));
      matchedElapsedMs = true;
      break;
    }

    case "LAST_MONTH": {
      const prevYear = local.month === 1 ? local.year - 1 : local.year;
      const prevMonth = local.month === 1 ? 12 : local.month - 1;
      const prev2Year = prevMonth === 1 ? prevYear - 1 : prevYear;
      const prev2Month = prevMonth === 1 ? 12 : prevMonth - 1;

      startUtc = localMidnightToUtc(prevYear, prevMonth, 1, timezone);
      endUtc = localMidnightToUtc(local.year, local.month, 1, timezone);
      compStartUtc = localMidnightToUtc(prev2Year, prev2Month, 1, timezone);
      compEndUtc = startUtc;
      break;
    }

    case "CUSTOM": {
      if (!params.customStartAt || !params.customEndAt) {
        throw new PulsoBackendError({
          code: "VALIDATION_ERROR",
          message: "Indica fecha de inicio y fin para el rango personalizado.",
        });
      }
      startUtc = new Date(params.customStartAt);
      endUtc = new Date(params.customEndAt);
      if (
        Number.isNaN(startUtc.getTime()) ||
        Number.isNaN(endUtc.getTime()) ||
        endUtc.getTime() <= startUtc.getTime()
      ) {
        throw new PulsoBackendError({
          code: "VALIDATION_ERROR",
          message: "El rango personalizado es inválido (fin debe ser mayor que inicio).",
        });
      }
      const durationMs = endUtc.getTime() - startUtc.getTime();
      compEndUtc = startUtc;
      compStartUtc = new Date(startUtc.getTime() - durationMs);
      break;
    }
  }

  return {
    preset: params.preset,
    timezone,
    startAt: startUtc.toISOString(),
    endAt: endUtc.toISOString(),
    isPartial,
    label: PRESET_LABELS[params.preset],
    comparison:
      comparisonMode === "PREVIOUS_PERIOD" && compStartUtc && compEndUtc
        ? {
            startAt: compStartUtc.toISOString(),
            endAt: compEndUtc.toISOString(),
            label: matchedElapsedMs
              ? "Mismo lapso del periodo anterior"
              : "Periodo anterior equivalente",
            matchedElapsedMs,
          }
        : null,
  };
}
