import { NextResponse } from "next/server";
import {
  extractApplePassAuthToken,
  getAppleWalletSigningReadiness,
  parsePassKitRoute,
} from "@/lib/features/wallet/apple-wallet";
import { createInsForgeAdminClient } from "@/lib/insforge/admin-client";
import { isInsForgeAdminConfigured } from "@/lib/insforge/env";
import { sha256Hex } from "@/lib/security/pin";

/**
 * Official Apple Wallet PassKit v1 Web Service Protocol Adapter.
 *
 * Architectural rationale:
 * InsForge Edge Functions expose a single flat endpoint and do NOT support nested
 * REST paths. Hosting this thin protocol adapter on Next.js App Router avoids
 * introducing a separate Express/Fastify server while conforming 100% to Apple's
 * PassKit Web Service Reference:
 *   - POST   /api/wallet/apple/v1/devices/:deviceId/registrations/:passTypeId/:serialNumber
 *   - DELETE /api/wallet/apple/v1/devices/:deviceId/registrations/:passTypeId/:serialNumber
 *   - GET    /api/wallet/apple/v1/devices/:deviceId/registrations/:passTypeId
 *   - GET    /api/wallet/apple/v1/passes/:passTypeId/:serialNumber
 *   - POST   /api/wallet/apple/v1/log
 */

async function authorizePassRequest(params: {
  serialNumber: string;
  authToken: string | null;
}) {
  if (!params.authToken) return null;
  const admin = createInsForgeAdminClient();
  const tokenHash = sha256Hex(params.authToken);

  const { data } = await admin.database
    .from("wallet_passes")
    .select("id, business_id, loyalty_account_id, serial_number, auth_token_hash, updated_at")
    .eq("platform", "APPLE")
    .eq("serial_number", params.serialNumber)
    .maybeSingle();

  if (!data || data.auth_token_hash !== tokenHash) {
    return null;
  }

  return data as {
    id: string;
    business_id: string;
    loyalty_account_id: string;
    serial_number: string;
    updated_at: string;
  };
}

export async function POST(
  request: Request,
  context: { params: Promise<{ passkit: string[] }> }
): Promise<Response> {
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
    return NextResponse.json(
      { error: "InsForge backend not configured" },
      { status: 503 }
    );
  }

  const pass = await authorizePassRequest({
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
  const existing = await admin.database
    .from("wallet_device_registrations")
    .select("id")
    .eq("wallet_pass_id", pass.id)
    .eq("device_library_identifier", parsed.deviceLibraryIdentifier)
    .maybeSingle();

  if (existing.data?.id) {
    await admin.database
      .from("wallet_device_registrations")
      .update({ push_token: body.pushToken.trim() })
      .eq("id", existing.data.id);
    return new NextResponse(null, { status: 200 });
  }

  await admin.database.from("wallet_device_registrations").insert([
    {
      business_id: pass.business_id,
      wallet_pass_id: pass.id,
      device_library_identifier: parsed.deviceLibraryIdentifier,
      push_token: body.pushToken.trim(),
    },
  ]);

  return new NextResponse(null, { status: 201 });
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ passkit: string[] }> }
): Promise<Response> {
  const { passkit } = await context.params;
  const parsed = parsePassKitRoute(passkit);

  if (parsed.kind !== "register_or_unregister_device") {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (!isInsForgeAdminConfigured()) {
    return NextResponse.json({ error: "Backend not configured" }, { status: 503 });
  }

  const pass = await authorizePassRequest({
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
  const { passkit } = await context.params;
  const parsed = parsePassKitRoute(passkit);

  if (!isInsForgeAdminConfigured()) {
    return NextResponse.json({ error: "Backend not configured" }, { status: 503 });
  }

  const admin = createInsForgeAdminClient();

  if (parsed.kind === "list_updated_passes") {
    const url = new URL(request.url);
    const updatedSince = url.searchParams.get("passesUpdatedSince");

    const { data } = await admin.database
      .from("wallet_device_registrations")
      .select("wallet_passes(serial_number, updated_at)")
      .eq("device_library_identifier", parsed.deviceLibraryIdentifier);

    const rows = (data ?? [])
      .map(
        (r) =>
          r.wallet_passes as unknown as {
            serial_number: string;
            updated_at: string;
          } | null
      )
      .filter((p): p is { serial_number: string; updated_at: string } => Boolean(p))
      .filter(
        (p) => !updatedSince || new Date(p.updated_at).getTime() > new Date(updatedSince).getTime()
      );

    if (rows.length === 0) {
      return new NextResponse(null, { status: 204 });
    }

    const latestUpdated = rows.reduce(
      (max, p) => (p.updated_at > max ? p.updated_at : max),
      rows[0].updated_at
    );

    return NextResponse.json(
      {
        serialNumbers: rows.map((p) => p.serial_number),
        lastUpdated: latestUpdated,
      },
      { status: 200 }
    );
  }

  if (parsed.kind === "get_latest_pass") {
    const pass = await authorizePassRequest({
      serialNumber: parsed.serialNumber,
      authToken: extractApplePassAuthToken(request.headers),
    });
    if (!pass) {
      return new NextResponse(null, { status: 401 });
    }

    const readiness = getAppleWalletSigningReadiness();
    if (!readiness.ready) {
      return NextResponse.json(
        {
          error: "APPLE_WALLET_CERTIFICATE_PENDING",
          message:
            "Certificados de Apple Developer (.p12 y WWDR) aún no configurados para firmar .pkpass.",
          missingEnv: readiness.missing,
        },
        { status: 503 }
      );
    }

    return NextResponse.json(
      {
        error: "PKPASS_PACKAGER_PENDING_IOS_CERT_VERIFICATION",
        serialNumber: pass.serial_number,
      },
      { status: 501 }
    );
  }

  return NextResponse.json({ error: "Not found" }, { status: 404 });
}
