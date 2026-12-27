import type {
  DeltaTone,
  ExecutiveSummary,
  PeriodHighlight,
  RelativeDelta,
  ReportDatePreset,
  ReportKpisSnapshot,
  RetentionSnapshot,
} from "./types";

/**
 * Relative percentage change avoiding division by zero.
 * Never returns Infinity or NaN.
 */
export function calculateRelativeDeltaPct(
  current: number | null,
  previous: number | null,
  polarity: "higher_is_better" | "neutral" = "higher_is_better"
): RelativeDelta | null {
  if (current === null || previous === null) return null;

  if (previous === 0) {
    return {
      deltaPct: null,
      noPreviousReference: true,
      tone: "neutral",
    };
  }

  const raw = ((current - previous) / previous) * 100;
  const deltaPct = Math.round(raw * 10) / 10;

  let tone: DeltaTone = "neutral";
  if (polarity === "higher_is_better") {
    if (deltaPct > 0.5) tone = "positive";
    else if (deltaPct < -0.5) tone = "negative";
  }

  return {
    deltaPct,
    noPreviousReference: false,
    tone,
  };
}

/**
 * Exact difference between two percentages expressed strictly in percentage points (pp).
 * Example: 64% vs 46% => +18 pp (never "+18%").
 */
export function calculatePercentagePointDelta(
  currentPct: number | null,
  previousPct: number | null
): number | null {
  if (currentPct === null || previousPct === null) return null;
  return Math.round((currentPct - previousPct) * 10) / 10;
}

function periodPronoun(preset: ReportDatePreset): string {
  switch (preset) {
    case "TODAY":
      return "Hoy";
    case "YESTERDAY":
      return "Ayer";
    case "THIS_WEEK":
      return "Esta semana";
    case "LAST_WEEK":
      return "La semana pasada";
    case "THIS_MONTH":
      return "Este mes";
    case "LAST_MONTH":
      return "El mes pasado";
    default:
      return "En este periodo";
  }
}

/**
 * Deterministic rule-based executive summary (NO LLM, NO false causality).
 * Only states observed associations from real metrics.
 */
export function generateExecutiveSummary(params: {
  preset: ReportDatePreset;
  currentKpis: ReportKpisSnapshot;
  previousKpis: ReportKpisSnapshot | null;
  currentRetention: RetentionSnapshot;
  previousRetention: RetentionSnapshot | null;
}): ExecutiveSummary {
  const { preset, currentKpis, previousKpis, currentRetention, previousRetention } = params;
  const prefix = periodPronoun(preset);

  const returningDeltaPp = calculatePercentagePointDelta(
    currentRetention.returningSharePct,
    previousRetention?.returningSharePct ?? null
  );
  const ticketDelta = calculateRelativeDeltaPct(
    currentKpis.returningAvgTicketMinor,
    previousKpis?.returningAvgTicketMinor ?? null
  );

  if (
    currentKpis.totalCompletedVisits === 0 &&
    currentKpis.redemptionsCount === 0 &&
    currentKpis.newCustomers === 0
  ) {
    return {
      headline: `${prefix} todavía no se han registrado movimientos suficientes.`,
      subheadline:
        "Cuando tu equipo registre visitas, compras o canjes verás aquí el resumen de actividad y clientes recurrentes.",
      returningDeltaPp: null,
      avgTicketDeltaPct: null,
      activityTrend: "INSUFFICIENT_DATA",
    };
  }

  let activityTrend: ExecutiveSummary["activityTrend"] = "FLAT";
  if (previousKpis && previousKpis.totalCompletedVisits > 0) {
    const visitChange =
      ((currentKpis.totalCompletedVisits - previousKpis.totalCompletedVisits) /
        previousKpis.totalCompletedVisits) *
      100;
    if (visitChange >= 5) activityTrend = "UP";
    else if (visitChange <= -5) activityTrend = "DOWN";
  } else if (currentKpis.totalCompletedVisits > 0 && !previousKpis) {
    activityTrend = "INSUFFICIENT_DATA";
  }

  let headline: string;
  if (returningDeltaPp !== null && returningDeltaPp >= 2) {
    headline = `${prefix} regresó una mayor proporción de clientes a tu negocio.`;
  } else if (returningDeltaPp !== null && returningDeltaPp <= -2) {
    headline = `${prefix} disminuyó la proporción de clientes recurrentes frente al periodo anterior.`;
  } else if (currentRetention.returningCustomers > 0) {
    headline = `${prefix} ${currentRetention.returningCustomers} ${
      currentRetention.returningCustomers === 1 ? "cliente recurrente volvió" : "clientes recurrentes volvieron"
    } a visitarte.`;
  } else {
    headline = `${prefix} se registraron ${currentKpis.newCustomers} clientes nuevos en tu programa.`;
  }

  const fragments: string[] = [];
  if (returningDeltaPp !== null) {
    const sign = returningDeltaPp > 0 ? "+" : "";
    fragments.push(
      `Proporción de clientes recurrentes: ${currentRetention.returningSharePct}% (${sign}${returningDeltaPp} pp)`
    );
  } else if (currentRetention.returningSharePct !== null) {
    fragments.push(
      `Proporción de clientes recurrentes: ${currentRetention.returningSharePct}%`
    );
  }

  if (ticketDelta && ticketDelta.deltaPct !== null) {
    const sign = ticketDelta.deltaPct > 0 ? "+" : "";
    fragments.push(`Ticket promedio de recurrentes: ${sign}${ticketDelta.deltaPct}%`);
  } else if (currentKpis.returningAvgTicketMinor === null) {
    fragments.push("Ticket promedio: datos insuficientes (registra importes al acreditar)");
  }

  if (fragments.length === 0) {
    fragments.push(
      `${currentKpis.totalCompletedVisits} visitas registradas y ${currentKpis.redemptionsCount} premios canjeados.`
    );
  }

  return {
    headline,
    subheadline: fragments.join(" · "),
    returningDeltaPp,
    avgTicketDeltaPct: ticketDelta?.deltaPct ?? null,
    activityTrend,
  };
}

/**
 * Generates 3 to 5 prioritized, actionable observations strictly from available metrics.
 * Never fabricates insights for missing metrics.
 */
export function generatePeriodHighlights(params: {
  currentKpis: ReportKpisSnapshot;
  previousKpis: ReportKpisSnapshot | null;
  currentRetention: RetentionSnapshot;
  previousRetention: RetentionSnapshot | null;
  inactiveTotalCount: number;
  inactiveThresholdDays: number;
  nearRewardTotalCount: number;
}): PeriodHighlight[] {
  const {
    currentKpis,
    previousKpis,
    currentRetention,
    previousRetention,
    inactiveTotalCount,
    inactiveThresholdDays,
    nearRewardTotalCount,
  } = params;

  const items: PeriodHighlight[] = [];

  const returningDeltaPp = calculatePercentagePointDelta(
    currentRetention.returningSharePct,
    previousRetention?.returningSharePct ?? null
  );
  if (returningDeltaPp !== null && Math.abs(returningDeltaPp) >= 1) {
    items.push({
      id: "retention-pp",
      text:
        returningDeltaPp > 0
          ? `La proporción de clientes recurrentes aumentó ${returningDeltaPp} puntos porcentuales (hasta ${currentRetention.returningSharePct}%).`
          : `La proporción de clientes recurrentes bajó ${Math.abs(returningDeltaPp)} puntos porcentuales (a ${currentRetention.returningSharePct}%).`,
      tone: returningDeltaPp > 0 ? "positive" : "negative",
    });
  }

  const ticketDelta = calculateRelativeDeltaPct(
    currentKpis.returningAvgTicketMinor,
    previousKpis?.returningAvgTicketMinor ?? null
  );
  if (ticketDelta && ticketDelta.deltaPct !== null && Math.abs(ticketDelta.deltaPct) >= 1) {
    items.push({
      id: "avg-ticket",
      text:
        ticketDelta.deltaPct > 0
          ? `El ticket promedio de clientes recurrentes aumentó ${ticketDelta.deltaPct}%.`
          : `El ticket promedio de clientes recurrentes disminuyó ${Math.abs(ticketDelta.deltaPct)}%.`,
      tone: ticketDelta.deltaPct > 0 ? "positive" : "negative",
    });
  }

  if (currentKpis.newCustomers > 0) {
    items.push({
      id: "new-customers",
      text: `${currentKpis.newCustomers} ${
        currentKpis.newCustomers === 1 ? "cliente nuevo se unió" : "clientes nuevos se unieron"
      } a tu programa.`,
      tone: "positive",
    });
  }

  if (currentKpis.redemptionsCount > 0) {
    items.push({
      id: "redemptions",
      text: `Se canjearon ${currentKpis.redemptionsCount} ${
        currentKpis.redemptionsCount === 1 ? "recompensa" : "recompensas"
      }.`,
      tone: "neutral",
    });
  }

  if (nearRewardTotalCount > 0) {
    items.push({
      id: "near-reward",
      text: `${nearRewardTotalCount} ${
        nearRewardTotalCount === 1 ? "cliente está cerca" : "clientes están cerca"
      } de obtener o usar una recompensa.`,
      tone: "positive",
    });
  }

  if (inactiveTotalCount > 0) {
    items.push({
      id: "inactive",
      text: `Hay ${inactiveTotalCount} ${
        inactiveTotalCount === 1 ? "cliente que no ha regresado" : "clientes que no han regresado"
      } en más de ${inactiveThresholdDays} días.`,
      tone: "negative",
    });
  }

  return items.slice(0, 5);
}
