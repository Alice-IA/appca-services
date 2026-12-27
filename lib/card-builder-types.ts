export type CardKind = "visitas" | "puntos" | "cashback";
export type ExpiryMode = "unlimited" | "fixed_date" | "fixed_term";
export type BarcodeType = "qr" | "barcode";
export type StampEarnMode = "spend" | "visit" | "event";

export interface CashbackTier {
  id: string;
  name: string;
  minSpend: number;
  percent: number;
}

export interface CardLinkItem {
  id: string;
  label: string;
  url: string;
}

export interface CardExtraSection {
  id: string;
  title: string;
  content: string;
}

export interface CardNotificationsConfig {
  birthdayEnabled: boolean;
  birthdayDaysBefore: number;
  birthdayMessage: string;
  inactivityEnabled: boolean;
  inactivityDays: number;
  inactivityMessage: string;
  expiryEnabled: boolean;
  expiryMessage: string;
  purchaseEnabled: boolean;
  purchaseMessage: string;
  geoEnabled: boolean;
  geoRadiusMeters: number;
  geoMessage: string;
}

export interface CardDraft {
  id: string;
  kind: CardKind;
  active: boolean;
  programStatus?: "DRAFT" | "ACTIVE" | "PAUSED" | "ARCHIVED";
  enrollmentSlug?: string;
  branchIds?: string[];

  // Step 1 — Program info (Cashback)
  cashbackTiers: CashbackTier[];

  // Step 1 — Program info (Visitas / Sellos)
  stampEarnMode: StampEarnMode;
  limitOneVisitPerDay: boolean;
  stampCount: number;
  stampsOnDownload: number;
  stampReward: string;

  // Step 1 — Program info (Puntos)
  spendPerPoint: number;
  pointsPerUnit: number;
  pointsOnDownload: number;
  pointsGoal: number;
  pointsReward: string;

  // Step 1 — General info (shared)
  expiryMode: ExpiryMode;
  expiryDate: string;
  expiryTermAmount: number;
  expiryTermUnit: "days" | "months";
  unlimitedCards: boolean;
  maxCards: number;

  // Step 2 — Design
  logoHorizontal: string | null;
  logoHorizontalName: string | null;
  logoSquare: string | null;
  logoSquareName: string | null;
  mainImage: string | null;
  mainImageName: string | null;
  primaryColor: string;
  secondaryColor: string;
  textColor: string;
  barcodeType: BarcodeType;

  // Step 3 — Card details
  cardName: string;
  businessName: string;
  links: CardLinkItem[];
  extraSections: CardExtraSection[];
  terms: string;

  // Step 4 — Notifications
  notifications: CardNotificationsConfig;
}

export function createDefaultCardDraft(
  kind: CardKind,
  id = `card-${Date.now()}`,
): CardDraft {
  const defaultsByKind: Record<
    CardKind,
    { cardName: string; primaryColor: string; secondaryColor: string; textColor: string }
  > = {
    visitas: {
      cardName: "Tarjeta de visitas",
      primaryColor: "#C84B28",
      secondaryColor: "#17171D",
      textColor: "#FFFFFF",
    },
    puntos: {
      cardName: "Tarjeta de puntos",
      primaryColor: "#17171D",
      secondaryColor: "#D94F26",
      textColor: "#FFFFFF",
    },
    cashback: {
      cardName: "Tarjeta de cashback",
      primaryColor: "#184234",
      secondaryColor: "#D94F26",
      textColor: "#FFFFFF",
    },
  };

  const preset = defaultsByKind[kind];

  return {
    id,
    kind,
    active: true,

    cashbackTiers: [
      { id: "tier-1", name: "Bronce", minSpend: 0, percent: 1 },
      { id: "tier-2", name: "Plata", minSpend: 1000, percent: 3 },
      { id: "tier-3", name: "Oro", minSpend: 5000, percent: 5 },
    ],

    stampEarnMode: "visit",
    limitOneVisitPerDay: true,
    stampCount: 10,
    stampsOnDownload: 1,
    stampReward: "Un café gratis",

    spendPerPoint: 10,
    pointsPerUnit: 1,
    pointsOnDownload: 50,
    pointsGoal: 300,
    pointsReward: "Un postre de regalo",

    expiryMode: "unlimited",
    expiryDate: "2026-12-31",
    expiryTermAmount: 12,
    expiryTermUnit: "months",
    unlimitedCards: true,
    maxCards: 500,

    logoHorizontal: null,
    logoHorizontalName: null,
    logoSquare: null,
    logoSquareName: null,
    mainImage: null,
    mainImageName: null,
    primaryColor: preset.primaryColor,
    secondaryColor: preset.secondaryColor,
    textColor: preset.textColor,
    barcodeType: "qr",

    cardName: preset.cardName,
    businessName: "Café Central",
    links: [],
    extraSections: [],
    terms: "",

    notifications: {
      birthdayEnabled: true,
      birthdayDaysBefore: 7,
      birthdayMessage:
        "¡Feliz cumpleaños! 🎂🎉 Esperamos que tengas un día increíble.",
      inactivityEnabled: true,
      inactivityDays: 30,
      inactivityMessage:
        "Ha pasado tiempo desde tu última visita 😊 ¡Te extrañamos! Ven pronto y sigue disfrutando de tus beneficios.",
      expiryEnabled: true,
      expiryMessage:
        "¡Ups! Tu tarjeta ha vencido y queremos que sigas disfrutando de tus beneficios. ✨💳 Renuévala en sucursal.",
      purchaseEnabled: true,
      purchaseMessage:
        "¡Gracias por tu compra! ❤️ Nos encanta verte disfrutar de nuestros productos. ¡Nos vemos pronto!",
      geoEnabled: false,
      geoRadiusMeters: 300,
      geoMessage:
        "Estás muy cerca de nosotros 📍 Pásate hoy y suma en tu tarjeta.",
    },
  };
}

export function getExpiryLabel(card: CardDraft): string {
  if (card.expiryMode === "unlimited") return "Sin vencimiento";
  if (card.expiryMode === "fixed_date" && card.expiryDate) {
    const [y, m, d] = card.expiryDate.split("-");
    if (y && m && d) return `${d}/${m}/${y}`;
    return card.expiryDate;
  }
  const unit = card.expiryTermUnit === "days" ? "días" : "meses";
  return `${card.expiryTermAmount} ${unit}`;
}

export function buildAutoTerms(card: CardDraft): string {
  const business = card.businessName.trim() || "el comercio";
  const expiry =
    card.expiryMode === "unlimited"
      ? "sin fecha de vencimiento"
      : `con vigencia ${getExpiryLabel(card)}`;

  if (card.kind === "cashback") {
    const firstTier = card.cashbackTiers[0];
    const topTier = card.cashbackTiers[card.cashbackTiers.length - 1];
    return `Programa de cashback de ${business} (${expiry}). Los clientes acumulan entre ${firstTier?.percent ?? 1}% y ${topTier?.percent ?? 5}% de reembolso según su nivel de consumo. El saldo acumulado es personal, intransferible y canjeable únicamente en sucursales participantes de ${business}.`;
  }

  if (card.kind === "puntos") {
    return `Programa de puntos de ${business} (${expiry}). Acumula ${card.pointsPerUnit} punto(s) por cada $${card.spendPerPoint} MXN de consumo. Al alcanzar ${card.pointsGoal} puntos podrás canjear: ${card.pointsReward || "tu recompensa"}. Beneficio personal, no canjeable por efectivo.`;
  }

  return `Tarjeta digital de visitas de ${business} (${expiry}). Acumula ${card.stampCount} sellos para obtener: ${card.stampReward || "tu recompensa"}. ${card.limitOneVisitPerDay ? "Limitado a un sello por visita al día. " : ""}Beneficio personal e intransferible, válido únicamente en sucursales participantes.`;
}

export const INITIAL_DASHBOARD_CARDS: CardDraft[] = [
  {
    ...createDefaultCardDraft("visitas", "card-1"),
    cardName: "Café Central · Visitas",
    businessName: "Café Central",
    stampCount: 8,
    stampsOnDownload: 3,
    stampReward: "Un café gratis",
    expiryMode: "fixed_date",
    expiryDate: "2026-12-17",
    active: true,
  },
  {
    ...createDefaultCardDraft("cashback", "card-2"),
    cardName: "Café Central · Cashback",
    businessName: "Café Central",
    primaryColor: "#184234",
    secondaryColor: "#D94F26",
    textColor: "#FFFFFF",
    active: false,
  },
];
