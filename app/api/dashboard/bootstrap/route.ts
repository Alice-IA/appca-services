import { cookies } from "next/headers";
import { listUserBusinesses } from "@/lib/features/identity/business-service";
import { jsonError, jsonSuccess } from "@/lib/http/api-response";
import { createInsForgeAdminClient } from "@/lib/insforge/admin-client";
import { isInsForgePublicConfigured } from "@/lib/insforge/env";
import { createCorrelationId } from "@/lib/insforge/errors";
import { createInsForgeServerClient } from "@/lib/insforge/server-client";
import {
  extractBearerToken,
  requireAuthenticatedUser,
} from "@/lib/security/tenant-auth";
import { resolveCatalogProduct } from "@/src/billing/products";

export async function GET(request: Request): Promise<Response> {
  const correlationId = createCorrelationId();

  if (!isInsForgePublicConfigured()) {
    return jsonSuccess(
      {
        configured: false,
        user: null,
        businesses: [],
        activeBusinessId: null,
        branches: [],
        programs: [],
        employees: [],
        customers: [],
        operations: [],
      },
      200,
      correlationId
    );
  }

  try {
    const url = new URL(request.url);
    const requestedBusinessId = url.searchParams.get("businessId");

    const cookieStore = await cookies();
    const userClient = createInsForgeServerClient({
      cookies: cookieStore,
      accessToken: extractBearerToken(request.headers) ?? undefined,
    });

    const user = await requireAuthenticatedUser(userClient, correlationId);
    const businesses = await listUserBusinesses({
      userClient,
      userId: user.userId,
      correlationId,
    });

    const activeMembership =
      businesses.find((b) => b.business.id === requestedBusinessId) ??
      businesses[0] ??
      null;

    if (!activeMembership) {
      return jsonSuccess(
        {
          configured: true,
          user,
          businesses: [],
          activeBusinessId: null,
          activeRole: null,
          branches: [],
          programs: [],
          employees: [],
          customers: [],
          operations: [],
        },
        200,
        correlationId
      );
    }

    const businessId = activeMembership.business.id;
    const adminClient = createInsForgeAdminClient();

    const [branchesRes, programsRes, employeesRes, customersRes, opsRes, loyaltyProduct] =
      await Promise.all([
        userClient.database
          .from("branches")
          .select("*")
          .eq("business_id", businessId)
          .neq("status", "ARCHIVED")
          .order("created_at", { ascending: true }),
        userClient.database
          .from("loyalty_programs")
          .select(
            "*, card_designs(*), rewards(*), loyalty_program_versions(*), loyalty_program_branches(branch_id)"
          )
          .eq("business_id", businessId)
          .neq("status", "ARCHIVED")
          .order("created_at", { ascending: false }),
        userClient.database
          .from("employees")
          .select("id, business_id, full_name, username, email, status, created_at, employee_branches(branch_id)")
          .eq("business_id", businessId)
          .neq("status", "ARCHIVED")
          .order("created_at", { ascending: false }),
        userClient.database
          .from("customers")
          .select(
            "id, full_name, email, phone, status, created_at, loyalty_accounts(id, program_id, status, balance, lifetime_earned, lifetime_redeemed, enrolled_at, loyalty_programs(name, type))"
          )
          .eq("business_id", businessId)
          .neq("status", "DELETED")
          .order("created_at", { ascending: false })
          .limit(50),
        userClient.database
          .from("commercial_operations")
          .select(
            "id, operation_type, purchase_amount_minor, currency, status, receipt_reference, occurred_at, branches(name), employees(full_name), customers(full_name), loyalty_programs(name, type)"
          )
          .eq("business_id", businessId)
          .order("occurred_at", { ascending: false })
          .limit(30),
        resolveCatalogProduct({
          adminClient,
          productCode: "loyalty",
          correlationId,
        }).catch(() => null),
      ]);

    let loyaltyEnabledBranchIds: string[] = [];
    if (loyaltyProduct) {
      const assignRes = await adminClient.database
        .from("product_branch_assignments")
        .select("branch_id, status")
        .eq("business_id", businessId)
        .eq("product_id", loyaltyProduct.id)
        .eq("status", "ACTIVE");
      loyaltyEnabledBranchIds = ((assignRes.data ?? []) as Array<{ branch_id?: string }>)
        .map((row) => String(row.branch_id ?? ""))
        .filter(Boolean);
    }

    return jsonSuccess(
      {
        configured: true,
        user,
        businesses,
        activeBusinessId: businessId,
        activeRole: activeMembership.role,
        branches: branchesRes.data ?? [],
        loyaltyEnabledBranchIds,
        programs: programsRes.data ?? [],
        employees: employeesRes.data ?? [],
        customers: customersRes.data ?? [],
        operations: opsRes.data ?? [],
      },
      200,
      correlationId
    );
  } catch (error) {
    return jsonError(
      error,
      "No fue posible cargar los datos del panel.",
      correlationId
    );
  }
}
