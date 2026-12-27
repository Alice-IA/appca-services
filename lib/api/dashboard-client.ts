import type { PulsoResult } from "@/lib/insforge/errors";
import type {
  BranchRecord,
  BusinessRecord,
  LoyaltyProgramType,
  MembershipRole,
} from "@/lib/types/domain";

export interface DashboardCustomerAccountRow {
  id: string;
  program_id: string;
  status: string;
  balance: number;
  lifetime_earned: number;
  lifetime_redeemed: number;
  enrolled_at: string;
  loyalty_programs?: { name: string; type: LoyaltyProgramType } | null;
}

export interface DashboardCustomerRow {
  id: string;
  full_name: string;
  email: string | null;
  phone: string | null;
  status: string;
  created_at: string;
  loyalty_accounts?: DashboardCustomerAccountRow[];
}

export interface DashboardOperationRow {
  id: string;
  operation_type: string;
  purchase_amount_minor: number | null;
  currency: string;
  status: string;
  receipt_reference: string | null;
  occurred_at: string;
  branches?: { name: string } | null;
  employees?: { full_name: string } | null;
  customers?: { full_name: string } | null;
  loyalty_programs?: { name: string; type: LoyaltyProgramType } | null;
}

export interface DashboardEmployeeRow {
  id: string;
  business_id: string;
  full_name: string;
  username: string | null;
  email: string | null;
  status: string;
  created_at: string;
  employee_branches?: Array<{ branch_id: string }>;
}

export interface DashboardBootstrapPayload {
  configured: boolean;
  user: { userId: string; email: string | null } | null;
  businesses: Array<{
    membershipId: string;
    role: MembershipRole;
    business: BusinessRecord;
  }>;
  activeBusinessId: string | null;
  activeRole?: MembershipRole | null;
  branches: BranchRecord[];
  loyaltyEnabledBranchIds?: string[];
  programs: Array<Record<string, unknown>>;
  employees: DashboardEmployeeRow[];
  customers: DashboardCustomerRow[];
  operations: DashboardOperationRow[];
}

export async function apiRequest<T>(
  url: string,
  options?: RequestInit
): Promise<PulsoResult<T>> {
  let response: Response;
  try {
    response = await fetch(url, {
      ...options,
      headers: {
        "Content-Type": "application/json",
        ...(options?.headers ?? {}),
      },
    });
  } catch (err) {
    const isAbort =
      options?.signal?.aborted ||
      (err instanceof Error && err.name === "AbortError");
    if (isAbort) {
      return {
        ok: false,
        error: {
          code: "INTERNAL_ERROR",
          message: "Solicitud cancelada.",
        },
        correlationId: "aborted",
      };
    }
    return {
      ok: false,
      error: {
        code: "INTERNAL_ERROR",
        message: "No fue posible conectar con el servidor.",
      },
      correlationId: "network-error",
    };
  }

  const json = (await response.json().catch(() => null)) as PulsoResult<T> | null;
  if (!json) {
    return {
      ok: false,
      error: {
        code: "INTERNAL_ERROR",
        message: "Respuesta inesperada del servidor.",
      },
      correlationId: response.headers.get("x-correlation-id") ?? "unknown",
    };
  }
  return json;
}

export function fetchDashboardBootstrap(
  businessId?: string | null,
  signal?: AbortSignal
): Promise<PulsoResult<DashboardBootstrapPayload>> {
  const qs = businessId ? `?businessId=${encodeURIComponent(businessId)}` : "";
  return apiRequest<DashboardBootstrapPayload>(`/api/dashboard/bootstrap${qs}`, {
    method: "GET",
    signal,
  });
}

export function formatMinorCurrencyMxn(minor: number | null | undefined): string {
  if (minor === null || minor === undefined) return "—";
  return new Intl.NumberFormat("es-MX", {
    style: "currency",
    currency: "MXN",
  }).format(minor / 100);
}

export function formatAccountBalance(
  balance: number,
  type: LoyaltyProgramType
): string {
  if (type === "CASHBACK") return formatMinorCurrencyMxn(balance);
  if (type === "POINTS") return `${balance.toLocaleString("es-MX")} pts`;
  return `${balance} ${balance === 1 ? "sello" : "sellos"}`;
}
