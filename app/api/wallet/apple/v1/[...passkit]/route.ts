import { NextResponse } from "next/server";
import {
  extractApplePassAuthToken,
  extractPublicHttpsOriginFromRequest,
  isAppleWalletSigningConfigured,
  parsePassKitRoute,
  verifyApplePassTokenHash,
} from "@/lib/features/wallet/apple-wallet";
import {
  buildLatestAppleWalletPass,
  computeEffectivePassUpdatedAtIso,
  isPassUnmodifiedSince,
  resolveApplePassesEffectiveUpdatedAt,
} from "@/lib/features/wallet/wallet-sync-service";
import { createInsForgeAdminClient } from "@/lib/insforge/admin-client";
import { isInsForgeAdminConfigured } from "@/lib/insforge/env";
import { createCorrelationId } from "@/lib/insforge/errors";
import { sha256Hex } from "@/lib/security/pin";
import { assertRateLimit } from "@/lib/security/rate-limit";

/**
 * Official Apple Wallet PassKit v1 Web Service Protocol Adapter.
 *   - POST   /api/wallet/apple/v1/devices/:deviceId/registrations/:passTypeId/:serialNumber
 *   - DELETE /api/wallet/apple/v1/devices/:deviceId/registrations/:passTypeId/:serialNumber
 *   - GET    /api/wallet/apple/v1/devices/:deviceId/registrations/:passTypeId
 *   - GET    /api/wallet/apple/v1/passes/:passTypeId/:serialNumber
 *   - POST   /api/wallet/apple/v1/log
 */

function isAllowedPassTypeId(passTypeIdentifier: string): boolean {
  const configured = process.env.APPLE_WALLET_PASS_TYPE_ID?.trim();
  if (!configured) return false;
  return passTypeIdentifier.trim() === configured;
}

function isRateLimited(request: Request, scope: string): boolean {
  const ip =
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "anonymous";
  try {
    assertRateLimit({
      key: `apple-passkit:${scope}:${ip}`,
      maxRequests: 60,
      windowMs: 60_000,
    });
    return false;
  } catch {
    return true;
  }
}

async function authorizePassRequest(params: {
  passTypeIdentifier: string;
  serialNumber: string;
  authToken: string | null;
}) {
  if (!params.authToken || !isAllowedPassTypeId(params.passTypeIdentifier)) {
    return null;
  }
  const admin = createInsForgeAdminClient();
  const tokenHash = sha256Hex(params.authToken);

  const { data } = await admin.database
    .from("wallet_passes")
    .select(
      "id, business_id, loyalty_account_id, external_identifier, serial_number, auth_token_hash, created_at, updated_at"
    )
    .eq("platform", "APPLE")
    .eq("serial_number", params.serialNumber)
    .maybeSingle();

  if (!data) {
    return null;
  }

  // Enforce passTypeIdentifier isolation when persisted on the pass row
  if (
    typeof data.external_identifier === "string" &&
    data.external_identifier.trim() &&
    data.external_identifier.trim() !== params.passTypeIdentifier.trim()
  ) {
    return null;
  }

  if (
    !verifyApplePassTokenHash(
      typeof data.auth_token_hash === "string" ? data.auth_token_hash : null,
      tokenHash
    )
  ) {
    return null;
  }

  return data as {
    id: string;
    business_id: string;
    loyalty_account_id: string;
    external_identifier: string | null;
    serial_number: string;
    created_at?: string | null;
    updated_at: string;
  };
}

export async function POST(
  request: Request,
  context: { params: Promise<{ passkit: string[] }> }
): Promise<Response> {
  if (isRateLimited(request, "post")) {
    return new NextResponse(null, { status: 429 });
  }

  const { passkit } = await context.params;
  const parsed = parsePassKitRoute(passkit);

  if (parsed.kind === "log_errors") {
    // PassKit client diagnostic log endpoint (acknowledge with 200; never log tokens)
    return new NextResponse(null, { status: 200 });
  }

  if (parsed.kind !== "register_or_unregister_device") {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  if (!isInsForgeAdminConfigured()) {
    return NextResponse.json({ error: "Service unavailable" }, { status: 503 });
  }

  const pass = await authorizePassRequest({
    passTypeIdentifier: parsed.passTypeIdentifier,
    serialNumber: parsed.serialNumber,
    authToken: extractApplePassAuthToken(request.headers),
  });
  if (!pass) {
    return new NextResponse(null, { status: 401 });
  }

  const body = (await request.json().catch(() => null)) as {
    pushToken?: string;
  } | null;
  if (!body?.pushToken?.trim()) {
    return NextResponse.json({ error: "pushToken required" }, { status: 400 });
  }

  const admin = createInsForgeAdminClient();
  const normalizedPushToken = body.pushToken.trim();
  const existing = await admin.database
    .from("wallet_device_registrations")
    .select("id, push_token")
    .eq("wallet_pass_id", pass.id)
    .eq("device_library_identifier", parsed.deviceLibraryIdentifier)
    .maybeSingle();

  if (existing.data?.id) {
    const tokenChanged = existing.data.push_token !== normalizedPushToken;
    await admin.database
      .from("wallet_device_registrations")
      .update({
        push_token: normalizedPushToken,
        updated_at: new Date().toISOString(),
        ...(tokenChanged ? { last_apns_accepted_version: 0 } : {}),
      })
      .eq("id", existing.data.id);
    return new NextResponse(null, { status: 200 });
  }

  await admin.database.from("wallet_device_registrations").insert([
    {
      business_id: pass.business_id,
      wallet_pass_id: pass.id,
      device_library_identifier: parsed.deviceLibraryIdentifier,
      push_token: normalizedPushToken,
    },
  ]);

  return new NextResponse(null, { status: 201 });
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ passkit: string[] }> }
): Promise<Response> {
  if (isRateLimited(request, "delete")) {
    return new NextResponse(null, { status: 429 });
  }

  const { passkit } = await context.params;
  const parsed = parsePassKitRoute(passkit);

  if (parsed.kind !== "register_or_unregister_device") {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (!isInsForgeAdminConfigured()) {
    return NextResponse.json({ error: "Service unavailable" }, { status: 503 });
  }

  const pass = await authorizePassRequest({
    passTypeIdentifier: parsed.passTypeIdentifier,
    serialNumber: parsed.serialNumber,
    authToken: extractApplePassAuthToken(request.headers),
  });
  if (!pass) {
    return new NextResponse(null, { status: 401 });
  }

  const admin = createInsForgeAdminClient();
  await admin.database
    .from("wallet_device_registrations")
    .delete()
    .eq("wallet_pass_id", pass.id)
    .eq("device_library_identifier", parsed.deviceLibraryIdentifier);

  return new NextResponse(null, { status: 200 });
}

export async function GET(
  request: Request,
  context: { params: Promise<{ passkit: string[] }> }
): Promise<Response> {
  if (isRateLimited(request, "get")) {
    return new NextResponse(null, { status: 429 });
  }

  const { passkit } = await context.params;
  const parsed = parsePassKitRoute(passkit);

  if (!isInsForgeAdminConfigured()) {
    return NextResponse.json({ error: "Service unavailable" }, { status: 503 });
  }

  const admin = createInsForgeAdminClient();

  if (parsed.kind === "list_updated_passes") {
    if (!isAllowedPassTypeId(parsed.passTypeIdentifier)) {
      return new NextResponse(null, { status: 204 });
    }

    const url = new URL(request.url);
    const updatedSince = url.searchParams.get("passesUpdatedSince");
    const updatedSinceMs = updatedSince ? new Date(updatedSince).getTime() : NaN;

    const { data } = await admin.database
      .from("wallet_device_registrations")
      .select(
        "wallet_passes(loyalty_account_id, platform, external_identifier, serial_number, created_at, updated_at)"
      )
      .eq("device_library_identifier", parsed.deviceLibraryIdentifier);

    const registeredPasses = (data ?? [])
      .map(
        (r) =>
          r.wallet_passes as unknown as {
            loyalty_account_id?: string | null;
            platform: string;
            external_identifier: string | null;
            serial_number: string;
            created_at?: string | null;
            updated_at: string;
          } | null
      )
      .filter(
        (
          p
        ): p is {
          loyalty_account_id?: string | null;
          platform: string;
          external_identifier: string | null;
          serial_number: string;
          created_at?: string | null;
          updated_at: string;
        } => {
          if (!p) return false;
          if (p.platform !== "APPLE") return false;
          return (
            !p.external_identifier ||
            p.external_identifier.trim() === parsed.passTypeIdentifier.trim()
          );
        }
      );

    const effectiveMap = await resolveApplePassesEffectiveUpdatedAt({
      adminClient: admin,
      passes: registeredPasses
        .filter((p): p is typeof p & { loyalty_account_id: string } =>
          Boolean(p.loyalty_account_id)
        )
        .map((p) => ({
          loyaltyAccountId: p.loyalty_account_id,
          createdAt: p.created_at,
          updatedAt: p.updated_at,
        })),
    });

    const rows = registeredPasses
      .map((p) => ({
        ...p,
        effective_updated_at:
          (p.loyalty_account_id ? effectiveMap.get(p.loyalty_account_id) : null) ??
          p.updated_at,
      }))
      .filter(
        (p) =>
          !Number.isFinite(updatedSinceMs) ||
          Date.parse(p.effective_updated_at) > updatedSinceMs
      );

    if (rows.length === 0) {
      return new NextResponse(null, { status: 204 });
    }

    const latestUpdated =
      computeEffectivePassUpdatedAtIso(rows.map((p) => p.effective_updated_at)) ??
      rows[0].effective_updated_at;

    return NextResponse.json(
      {
        serialNumbers: rows.map((p) => p.serial_number),
        lastUpdated: latestUpdated,
      },
      {
        status: 200,
        headers: { "Cache-Control": "no-store" },
      }
    );
  }

  if (parsed.kind === "get_latest_pass") {
    const authToken = extractApplePassAuthToken(request.headers);
    const pass = await authorizePassRequest({
      passTypeIdentifier: parsed.passTypeIdentifier,
      serialNumber: parsed.serialNumber,
      authToken,
    });
    if (!pass || !authToken) {
      return new NextResponse(null, { status: 401 });
    }

    const effectiveMap = await resolveApplePassesEffectiveUpdatedAt({
      adminClient: admin,
      passes: [
        {
          loyaltyAccountId: pass.loyalty_account_id,
          createdAt: pass.created_at,
          updatedAt: pass.updated_at,
        },
      ],
    });
    const effectiveUpdatedAt =
      effectiveMap.get(pass.loyalty_account_id) ?? pass.updated_at ?? pass.created_at;

    const ifModifiedSince = request.headers.get("if-modified-since");
    if (isPassUnmodifiedSince(effectiveUpdatedAt, ifModifiedSince)) {
      return new NextResponse(null, { status: 304 });
    }

    if (!isAppleWalletSigningConfigured()) {
      return NextResponse.json(
        { error: "Apple Wallet not configured" },
        { status: 503 }
      );
    }

    const correlationId = createCorrelationId();
    try {
      const latest = await buildLatestAppleWalletPass({
        adminClient: admin,
        walletPassId: pass.id,
        businessId: pass.business_id,
        loyaltyAccountId: pass.loyalty_account_id,
        authenticationToken: authToken,
        requestOrigin: extractPublicHttpsOriginFromRequest(request),
        correlationId,
      });

      const lastModified = effectiveUpdatedAt
        ? new Date(effectiveUpdatedAt).toUTCString()
        : new Date().toUTCString();

      return new Response(new Uint8Array(latest.pkpassBuffer), {
        status: 200,
        headers: {
          "Content-Type": "application/vnd.apple.pkpass",
          "Content-Disposition": `attachment; filename="${latest.filename}"`,
          "Last-Modified": lastModified,
          "Cache-Control": "no-store",
          "x-correlation-id": correlationId,
        },
      });
    } catch {
      return NextResponse.json(
        {
          error: "Unable to package Apple Wallet pass",
          correlationId,
        },
        {
          status: 500,
          headers: { "x-correlation-id": correlationId },
        }
      );
    }
  }

  return NextResponse.json({ error: "Not found" }, { status: 404 });
}
