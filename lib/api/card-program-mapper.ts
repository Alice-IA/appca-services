import {
  createDefaultCardDraft,
  type CardDraft,
  type CardKind,
} from "@/lib/card-builder-types";
import type { LoyaltyProgramRules, LoyaltyProgramType } from "@/lib/types/domain";

export function mapCardKindToProgramType(kind: CardKind): LoyaltyProgramType {
  if (kind === "visitas") return "VISITS";
  if (kind === "puntos") return "POINTS";
  return "CASHBACK";
}

export function mapProgramTypeToCardKind(type: LoyaltyProgramType): CardKind {
  if (type === "VISITS") return "visitas";
  if (type === "POINTS") return "puntos";
  return "cashback";
}

export function slugifyProgramName(name: string): string {
  const clean = name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return clean.length >= 2 ? clean.slice(0, 64) : `programa-${Date.now()}`;
}

export function buildCreateProgramPayloadFromDraft(params: {
  businessId: string;
  branchIds: string[];
  draft: CardDraft;
}): Record<string, unknown> {
  const { businessId, branchIds, draft } = params;
  const programType = mapCardKindToProgramType(draft.kind);

  let rules: LoyaltyProgramRules;
  if (programType === "VISITS") {
    const stampsRequired = Math.max(2, Math.min(50, Math.round(draft.stampCount || 8)));
    const welcomeStamps = Math.max(
      0,
      Math.min(stampsRequired - 1, Math.round(draft.stampsOnDownload || 0))
    );
    rules = {
      programType: "VISITS",
      stampsRequired,
      stampsPerVisit: 1,
      welcomeStamps,
      minPurchaseMinor: null,
      rewardName: draft.stampReward?.trim() || "Recompensa por visitas",
      cooldownMinutes: draft.limitOneVisitPerDay ? 1440 : 60,
      allowSurplusRollover: true,
    };
  } else if (programType === "POINTS") {
    const unitMxn = Math.max(1, Number(draft.spendPerPoint || 10));
    const welcomePoints = Math.max(0, Math.round(draft.pointsOnDownload || 0));
    rules = {
      programType: "POINTS",
      pointsPerUnit: Math.max(1, Math.round(draft.pointsPerUnit || 1)),
      currencyUnitMinor: Math.round(unitMxn * 100),
      welcomePoints,
      rounding: "FLOOR",
      minPurchaseMinor: null,
      maxPointsPerOperation: null,
    };
  } else {
    const basePercent = draft.cashbackTiers[0]?.percent ?? 5;
    const pct = Math.max(0.5, Math.min(50, Number(basePercent)));
    rules = {
      programType: "CASHBACK",
      cashbackBps: Math.round(pct * 100),
      rounding: "ROUND_HALF_UP",
      minPurchaseMinor: null,
      minRedeemMinor: null,
      maxEarnPerOperationMinor: null,
    };
  }

  return {
    businessId,
    name: draft.cardName.trim() || "Programa Appca",
    description: draft.businessName.trim() || null,
    enrollmentSlug: slugifyProgramName(draft.cardName || draft.businessName),
    branchIds,
    rules,
    design: {
      backgroundColor: /^#[0-9A-Fa-f]{6}$/.test(draft.primaryColor)
        ? draft.primaryColor
        : "#C84B28",
      foregroundColor: /^#[0-9A-Fa-f]{6}$/.test(draft.textColor)
        ? draft.textColor
        : "#FFFFFF",
      labelColor: /^#[0-9A-Fa-f]{6}$/.test(draft.secondaryColor)
        ? draft.secondaryColor
        : "#17171D",
      logoUrl:
        draft.logoHorizontal && /^https?:\/\//i.test(draft.logoHorizontal)
          ? draft.logoHorizontal
          : null,
      stripImageUrl:
        draft.mainImage && /^https?:\/\//i.test(draft.mainImage)
          ? draft.mainImage
          : null,
      iconUrl:
        draft.logoSquare && /^https?:\/\//i.test(draft.logoSquare)
          ? draft.logoSquare
          : null,
      designConfig: {
        businessName: draft.businessName,
        barcodeType: draft.barcodeType,
        expiryMode: draft.expiryMode,
        expiryDate: draft.expiryDate,
        expiryTermAmount: draft.expiryTermAmount,
        expiryTermUnit: draft.expiryTermUnit,
        terms: draft.terms,
        links: draft.links,
        extraSections: draft.extraSections,
      },
    },
    rewards:
      programType === "POINTS"
        ? [
            {
              name: draft.pointsReward?.trim() || "Recompensa en puntos",
              requiredBalance: Math.max(1, Math.round(draft.pointsGoal || 100)),
            },
          ]
        : [],
    publishImmediately: draft.active,
  };
}

function deriveAssetLabelFromUrl(url: string | null): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    const segment = parsed.pathname.split("/").filter(Boolean).pop();
    return segment ? decodeURIComponent(segment) : "Imagen guardada";
  } catch {
    return "Imagen guardada";
  }
}

export function mapProgramRowToCardDraft(row: Record<string, unknown>): CardDraft {
  const kind = mapProgramTypeToCardKind(
    (row.type as LoyaltyProgramType | undefined) ?? "VISITS"
  );
  const base = createDefaultCardDraft(kind, String(row.id));

  const designs = Array.isArray(row.card_designs)
    ? (row.card_designs as Array<Record<string, unknown>>)
    : [];
  const design = designs.find((d) => d.is_current) ?? designs[0] ?? {};
  const versions = Array.isArray(row.loyalty_program_versions)
    ? (row.loyalty_program_versions as Array<Record<string, unknown>>)
    : [];
  const activeVersion =
    versions.find((v) => v.effective_until == null) ?? versions[0] ?? {};
  const rawRules =
    (activeVersion.rules as Record<string, unknown> | undefined) ?? {};
  const rules = rawRules as Partial<LoyaltyProgramRules>;
  const designConfig =
    (design.design_config as Record<string, unknown> | undefined) ?? {};
  const branchLinks = Array.isArray(row.loyalty_program_branches)
    ? (row.loyalty_program_branches as Array<{ branch_id?: string }>)
        .map((b) => b.branch_id)
        .filter((id): id is string => typeof id === "string")
    : undefined;
  const activeRewards = Array.isArray(row.rewards)
    ? (row.rewards as Array<Record<string, unknown>>)
        .filter((r) => r.status !== "ARCHIVED" && r.status !== "INACTIVE")
        .sort(
          (a, b) =>
            Number(a.required_balance ?? 0) - Number(b.required_balance ?? 0)
        )
    : [];
  const primaryReward = activeRewards[0];

  const logoHorizontal = (design.logo_url as string | null) ?? null;
  const logoSquare = (design.icon_url as string | null) ?? null;
  const mainImage = (design.strip_image_url as string | null) ?? null;

  const parsedWelcomePoints =
    rules.programType === "POINTS"
      ? Math.max(
          0,
          Math.floor(
            Number(rawRules.welcomePoints ?? rawRules.pointsOnDownload ?? 0) || 0
          )
        )
      : base.pointsOnDownload;
  const parsedWelcomeStamps =
    rules.programType === "VISITS"
      ? Math.max(
          0,
          Math.floor(
            Number(rawRules.welcomeStamps ?? rawRules.stampsOnDownload ?? 0) || 0
          )
        )
      : base.stampsOnDownload;

  return {
    ...base,
    id: String(row.id),
    kind,
    active: row.status === "ACTIVE",
    programStatus:
      typeof row.status === "string"
        ? (row.status as CardDraft["programStatus"])
        : undefined,
    enrollmentSlug:
      typeof row.enrollment_slug === "string" ? row.enrollment_slug : undefined,
    branchIds: branchLinks,
    cardName: String(row.name ?? base.cardName),
    businessName: String(
      designConfig.businessName ?? row.description ?? base.businessName
    ),
    primaryColor: String(design.background_color ?? base.primaryColor),
    textColor: String(design.foreground_color ?? base.textColor),
    secondaryColor: String(design.label_color ?? base.secondaryColor),
    logoHorizontal,
    logoHorizontalName: deriveAssetLabelFromUrl(logoHorizontal),
    logoSquare,
    logoSquareName: deriveAssetLabelFromUrl(logoSquare),
    mainImage,
    mainImageName: deriveAssetLabelFromUrl(mainImage),
    barcodeType:
      designConfig.barcodeType === "barcode" ? "barcode" : base.barcodeType,
    expiryMode:
      designConfig.expiryMode === "fixed_date" ||
      designConfig.expiryMode === "fixed_term" ||
      designConfig.expiryMode === "unlimited"
        ? designConfig.expiryMode
        : base.expiryMode,
    expiryDate:
      typeof designConfig.expiryDate === "string"
        ? designConfig.expiryDate
        : base.expiryDate,
    expiryTermAmount:
      typeof designConfig.expiryTermAmount === "number" &&
      Number.isFinite(designConfig.expiryTermAmount)
        ? designConfig.expiryTermAmount
        : base.expiryTermAmount,
    expiryTermUnit:
      designConfig.expiryTermUnit === "days" ||
      designConfig.expiryTermUnit === "months"
        ? designConfig.expiryTermUnit
        : base.expiryTermUnit,
    terms: typeof designConfig.terms === "string" ? designConfig.terms : base.terms,
    links: Array.isArray(designConfig.links)
      ? (designConfig.links as CardDraft["links"])
      : base.links,
    extraSections: Array.isArray(designConfig.extraSections)
      ? (designConfig.extraSections as CardDraft["extraSections"])
      : base.extraSections,
    stampCount:
      rules.programType === "VISITS"
        ? Number(rules.stampsRequired ?? base.stampCount)
        : base.stampCount,
    stampsOnDownload: parsedWelcomeStamps,
    stampReward:
      rules.programType === "VISITS"
        ? String(rules.rewardName ?? base.stampReward)
        : base.stampReward,
    pointsPerUnit:
      rules.programType === "POINTS"
        ? Number(rules.pointsPerUnit ?? base.pointsPerUnit)
        : base.pointsPerUnit,
    spendPerPoint:
      rules.programType === "POINTS"
        ? Number(rules.currencyUnitMinor ?? 1000) / 100
        : base.spendPerPoint,
    pointsOnDownload: parsedWelcomePoints,
    pointsGoal:
      rules.programType === "POINTS" && primaryReward?.required_balance != null
        ? Number(primaryReward.required_balance)
        : base.pointsGoal,
    pointsReward:
      rules.programType === "POINTS" &&
      typeof primaryReward?.name === "string" &&
      primaryReward.name.trim().length > 0
        ? primaryReward.name
        : base.pointsReward,
    cashbackTiers:
      rules.programType === "CASHBACK"
        ? [
            {
              id: "tier-1",
              name: "Base",
              minSpend: 0,
              percent: Number(rules.cashbackBps ?? 500) / 100,
            },
          ]
        : base.cashbackTiers,
  };
}
