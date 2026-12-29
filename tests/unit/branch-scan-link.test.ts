import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { copyTextToClipboard } from "@/lib/clipboard";
import { buildBranchScanUrl, getScanAppUrl } from "@/lib/config/public-urls";

const adminClientState = vi.hoisted(() => ({
  configured: true,
  branches: [] as Array<{
    id: string;
    business_id: string;
    name: string;
    address: string;
    status: "ACTIVE" | "INACTIVE" | "ARCHIVED";
    businesses: { name: string; slug: string; status: "ACTIVE" | "INACTIVE" } | null;
  }>,
  loyaltyAssignments: new Set<string>(),
}));

vi.mock("@/components/branch-location-map", () => ({
  BranchLocationMap: () => null,
}));

vi.mock("@/lib/insforge/env", () => ({
  isInsForgeAdminConfigured: () => adminClientState.configured,
}));

vi.mock("@/src/billing/products", () => ({
  resolveCatalogProduct: vi.fn(async () => ({
    id: "99999999-9999-4999-8999-999999999999",
    code: "loyalty",
  })),
}));

vi.mock("@/lib/insforge/admin-client", () => ({
  createInsForgeAdminClient: () => ({
    database: {
      from: (table: string) => {
        if (table === "branches") {
          const filters: Record<string, string> = {};
          const builder = {
            select: () => builder,
            eq: (col: string, val: string) => {
              filters[col] = val;
              return builder;
            },
            limit: async () => {
              const rows = adminClientState.branches.filter((row) =>
                Object.entries(filters).every(
                  ([k, v]) => (row as Record<string, unknown>)[k] === v
                )
              );
              return { data: rows, error: null };
            },
            maybeSingle: async () => {
              const found =
                adminClientState.branches.find((row) =>
                  Object.entries(filters).every(
                    ([k, v]) => (row as Record<string, unknown>)[k] === v
                  )
                ) ?? null;
              return { data: found, error: null };
            },
          };
          return builder;
        }

        if (table === "product_branch_assignments") {
          const filters: Record<string, string> = {};
          const builder = {
            select: () => builder,
            eq: (col: string, val: string) => {
              filters[col] = val;
              return builder;
            },
            maybeSingle: async () => {
              const key = `${filters.business_id}:${filters.branch_id}`;
              return {
                data: adminClientState.loyaltyAssignments.has(key)
                  ? { status: "ACTIVE" }
                  : null,
                error: null,
              };
            },
          };
          return builder;
        }

        throw new Error(`Unexpected table queried in test: ${table}`);
      },
    },
  }),
}));

import { GET as getScanBranch } from "@/app/api/scan/branch/[slug]/route";
import {
  DashboardBranches,
  isOperationalBranch,
  type BranchItem,
} from "@/components/dashboard-branches";

const ORIGINAL_SCAN_URL = process.env.NEXT_PUBLIC_SCAN_URL;

afterEach(() => {
  if (ORIGINAL_SCAN_URL === undefined) {
    delete process.env.NEXT_PUBLIC_SCAN_URL;
  } else {
    process.env.NEXT_PUBLIC_SCAN_URL = ORIGINAL_SCAN_URL;
  }
  adminClientState.configured = true;
  adminClientState.branches = [];
  adminClientState.loyaltyAssignments.clear();
});

const BUSINESS_A_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const BUSINESS_B_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const BRANCH_A_ID = "11111111-1111-4111-8111-111111111111";
const BRANCH_B_ID = "22222222-2222-4222-8222-222222222222";
const BRANCH_INACTIVE_ID = "33333333-3333-4333-8333-333333333333";

function seedTwoTestBusinessesWithSameBranchName() {
  adminClientState.branches = [
    {
      id: BRANCH_A_ID,
      business_id: BUSINESS_A_ID,
      name: "Sucursal Principal",
      address: "Av. Reforma 100, CDMX",
      status: "ACTIVE",
      businesses: {
        name: "Café Aurora",
        slug: "cafe-aurora",
        status: "ACTIVE",
      },
    },
    {
      id: BRANCH_B_ID,
      business_id: BUSINESS_B_ID,
      name: "Sucursal Principal",
      address: "Calle Hidalgo 250, Querétaro",
      status: "ACTIVE",
      businesses: {
        name: "Panadería Sol",
        slug: "panaderia-sol",
        status: "ACTIVE",
      },
    },
    {
      id: BRANCH_INACTIVE_ID,
      business_id: BUSINESS_A_ID,
      name: "Sucursal Pausada",
      address: "Av. Sur 90, CDMX",
      status: "INACTIVE",
      businesses: {
        name: "Café Aurora",
        slug: "cafe-aurora",
        status: "ACTIVE",
      },
    },
  ];
  adminClientState.loyaltyAssignments.add(`${BUSINESS_A_ID}:${BRANCH_A_ID}`);
  adminClientState.loyaltyAssignments.add(`${BUSINESS_B_ID}:${BRANCH_B_ID}`);
}

async function resolveScanUrl(scanUrl: string, ip = "127.0.0.1") {
  const parsed = new URL(scanUrl);
  const match = parsed.pathname.match(/^\/branch\/([^/]+)$/);
  expect(match).not.toBeNull();
  const slug = decodeURIComponent(match![1]);

  const request = new Request(`https://dashboard.appca.app/api/scan/branch/${slug}`, {
    headers: { "x-forwarded-for": ip },
  });
  const response = await getScanBranch(request, {
    params: Promise.resolve({ slug }),
  });
  const body = (await response.json()) as {
    ok: boolean;
    data?: Record<string, unknown>;
    error?: { code: string; message: string };
  };
  return { status: response.status, body };
}

describe("Branch Scan link generation, disambiguation & rename stability", () => {
  it("generates distinct UUID-based Scan URLs for two businesses sharing 'Sucursal Principal' and opens the right branch for each", async () => {
    seedTwoTestBusinessesWithSameBranchName();
    delete process.env.NEXT_PUBLIC_SCAN_URL;

    const urlA = buildBranchScanUrl(BRANCH_A_ID);
    const urlB = buildBranchScanUrl(BRANCH_B_ID);

    expect(urlA).toBe(`https://scan.appca.app/branch/${BRANCH_A_ID}`);
    expect(urlB).toBe(`https://scan.appca.app/branch/${BRANCH_B_ID}`);
    expect(urlA).not.toBe(urlB);

    // Link identifies ONLY the branch: no query params, hash, PIN, credentials, or tokens
    for (const url of [urlA, urlB]) {
      const parsed = new URL(url);
      expect(parsed.search).toBe("");
      expect(parsed.hash).toBe("");
      expect(parsed.username).toBe("");
      expect(parsed.password).toBe("");
    }

    const resA = await resolveScanUrl(urlA, "10.0.0.1");
    expect(resA.status).toBe(200);
    expect(resA.body.ok).toBe(true);
    expect(resA.body.data).toMatchObject({
      businessId: BUSINESS_A_ID,
      businessName: "Café Aurora",
      branchId: BRANCH_A_ID,
      branchName: "Sucursal Principal",
      branchAddress: "Av. Reforma 100, CDMX",
      enabledInLoyalty: true,
    });
    // Ensure public branch lookup never leaks credentials/PINs/tokens
    expect(Object.keys(resA.body.data ?? {}).sort()).toEqual([
      "branchAddress",
      "branchId",
      "branchName",
      "branchSlug",
      "businessId",
      "businessName",
      "enabledInLoyalty",
    ]);

    const resB = await resolveScanUrl(urlB, "10.0.0.2");
    expect(resB.status).toBe(200);
    expect(resB.body.ok).toBe(true);
    expect(resB.body.data).toMatchObject({
      businessId: BUSINESS_B_ID,
      businessName: "Panadería Sol",
      branchId: BRANCH_B_ID,
      branchName: "Sucursal Principal",
      branchAddress: "Calle Hidalgo 250, Querétaro",
      enabledInLoyalty: true,
    });
  });

  it("keeps the exact same Scan link after renaming a branch and still opens that branch", async () => {
    seedTwoTestBusinessesWithSameBranchName();
    process.env.NEXT_PUBLIC_SCAN_URL = "https://scan.staging.appca.app";

    const urlBeforeRename = buildBranchScanUrl(BRANCH_B_ID);

    // Rename Business B's branch
    adminClientState.branches[1].name = "Sucursal Centro Histórico";

    const urlAfterRename = buildBranchScanUrl(BRANCH_B_ID);
    expect(urlAfterRename).toBe(urlBeforeRename);
    expect(urlAfterRename).toBe(
      `https://scan.staging.appca.app/branch/${BRANCH_B_ID}`
    );

    const resolved = await resolveScanUrl(urlBeforeRename, "10.0.0.3");
    expect(resolved.status).toBe(200);
    expect(resolved.body.ok).toBe(true);
    expect(resolved.body.data).toMatchObject({
      businessId: BUSINESS_B_ID,
      businessName: "Panadería Sol",
      branchId: BRANCH_B_ID,
      branchName: "Sucursal Centro Histórico",
    });
  });

  it("preserves legacy slug resolution unchanged", async () => {
    seedTwoTestBusinessesWithSameBranchName();

    const legacyBusinessBranch = await resolveScanUrl(
      "https://scan.appca.app/branch/panaderia-sol-sucursal-principal",
      "10.0.0.4"
    );
    expect(legacyBusinessBranch.status).toBe(200);
    expect(legacyBusinessBranch.body.data?.branchId).toBe(BRANCH_B_ID);

    const legacyShortSlug = await resolveScanUrl(
      "https://scan.appca.app/branch/sucursal-principal",
      "10.0.0.5"
    );
    expect(legacyShortSlug.status).toBe(200);
    expect(legacyShortSlug.body.data?.branchId).toBe(BRANCH_A_ID);

    const inactiveBranch = await resolveScanUrl(
      `https://scan.appca.app/branch/${BRANCH_INACTIVE_ID}`,
      "10.0.0.6"
    );
    expect(inactiveBranch.status).toBe(404);
  });

  it("respects NEXT_PUBLIC_SCAN_URL for staging (trimming trailing slashes) and never hardcodes scan.appca.app in DashboardBranches", () => {
    process.env.NEXT_PUBLIC_SCAN_URL = "https://scan.staging.appca.app///";

    expect(getScanAppUrl()).toBe("https://scan.staging.appca.app");
    expect(buildBranchScanUrl(BRANCH_A_ID)).toBe(
      `https://scan.staging.appca.app/branch/${BRANCH_A_ID}`
    );

    const componentSource = fs.readFileSync(
      path.join(process.cwd(), "components", "dashboard-branches.tsx"),
      "utf8"
    );
    expect(componentSource).toContain("@/lib/config/public-urls");
    expect(componentSource).not.toContain("scan.appca.app");
  });

  it("identifies operational branches accurately and renders 'Copiar enlace de Scan' only for operational branches", () => {
    process.env.NEXT_PUBLIC_SCAN_URL = "https://scan.staging.appca.app";

    expect(isOperationalBranch({ id: BRANCH_A_ID, status: "ACTIVE" })).toBe(true);
    expect(isOperationalBranch({ id: BRANCH_A_ID, status: undefined })).toBe(true);
    expect(isOperationalBranch({ id: BRANCH_INACTIVE_ID, status: "INACTIVE" })).toBe(
      false
    );
    expect(isOperationalBranch({ id: BRANCH_INACTIVE_ID, status: "ARCHIVED" })).toBe(
      false
    );
    expect(isOperationalBranch({ id: "   ", status: "ACTIVE" })).toBe(false);

    const bizABranches: BranchItem[] = [
      {
        id: BRANCH_A_ID,
        name: "Sucursal Principal",
        address: "Av. Reforma 100, CDMX",
        status: "ACTIVE",
        pinX: 50,
        pinY: 50,
      },
      {
        id: BRANCH_INACTIVE_ID,
        name: "Sucursal Pausada",
        address: "Av. Sur 90, CDMX",
        status: "INACTIVE",
        pinX: 50,
        pinY: 50,
      },
    ];

    const bizBBranches: BranchItem[] = [
      {
        id: BRANCH_B_ID,
        name: "Sucursal Principal",
        address: "Calle Hidalgo 250, Querétaro",
        status: "ACTIVE",
        pinX: 50,
        pinY: 50,
      },
    ];

    const htmlA = renderToStaticMarkup(
      React.createElement(DashboardBranches, {
        businessId: BUSINESS_A_ID,
        branches: bizABranches,
        backendConfigured: true,
        onAddBranch: () => {},
        onSaveBranch: () => {},
        onDeleteBranch: () => {},
      })
    );

    const htmlB = renderToStaticMarkup(
      React.createElement(DashboardBranches, {
        businessId: BUSINESS_B_ID,
        branches: bizBBranches,
        backendConfigured: true,
        onAddBranch: () => {},
        onSaveBranch: () => {},
        onDeleteBranch: () => {},
      })
    );

    const expectedUrlA = `https://scan.staging.appca.app/branch/${BRANCH_A_ID}`;
    const expectedUrlB = `https://scan.staging.appca.app/branch/${BRANCH_B_ID}`;

    expect(htmlA).toContain("Copiar enlace de Scan");
    expect(htmlA).toContain(expectedUrlA);
    expect(htmlA).not.toContain(`branch/${BRANCH_INACTIVE_ID}`);
    expect(htmlA).not.toContain("Copiar enlace de Scan de Sucursal Pausada");

    expect(htmlB).toContain("Copiar enlace de Scan");
    expect(htmlB).toContain(expectedUrlB);
    expect(htmlA).not.toContain(expectedUrlB);

    // Renaming Business B's branch preserves the exact rendered Scan URL
    const htmlBRenamed = renderToStaticMarkup(
      React.createElement(DashboardBranches, {
        businessId: BUSINESS_B_ID,
        branches: [
          { ...bizBBranches[0], name: "Sucursal Centro Histórico" },
        ],
        backendConfigured: true,
        onAddBranch: () => {},
        onSaveBranch: () => {},
        onDeleteBranch: () => {},
      })
    );
    expect(htmlBRenamed).toContain(expectedUrlB);
  });

  it("handles clipboard success, execCommand fallback, and manual-copy fallback cleanly", async () => {
    const sampleUrl = `https://scan.staging.appca.app/branch/${BRANCH_A_ID}`;

    // 1. Modern Clipboard API succeeds
    const writeTextOk = vi.fn(async () => {});
    const okRes = await copyTextToClipboard(sampleUrl, {
      clipboard: { writeText: writeTextOk },
      document: null,
    });
    expect(okRes).toEqual({ copied: true, method: "clipboard" });
    expect(writeTextOk).toHaveBeenCalledWith(sampleUrl);

    // 2. Clipboard API fails, execCommand fallback succeeds
    const writeTextFail = vi.fn(async () => {
      throw new Error("Permission denied");
    });
    const fakeTextarea = {
      value: "",
      style: {} as CSSStyleDeclaration,
      parentNode: null,
      setAttribute: vi.fn(),
      focus: vi.fn(),
      select: vi.fn(),
      setSelectionRange: vi.fn(),
    } as unknown as HTMLTextAreaElement;
    const appendChild = vi.fn();
    const removeChild = vi.fn();
    const execOk = await copyTextToClipboard(sampleUrl, {
      clipboard: { writeText: writeTextFail },
      document: {
        body: { appendChild, removeChild },
        createElement: () => fakeTextarea,
        execCommand: () => true,
      },
    });
    expect(execOk).toEqual({ copied: true, method: "execCommand" });
    expect(appendChild).toHaveBeenCalledWith(fakeTextarea);
    expect(removeChild).toHaveBeenCalledWith(fakeTextarea);

    // 3. Both Clipboard API and execCommand fail -> caller shows manual-copy UI
    const manualRes = await copyTextToClipboard(sampleUrl, {
      clipboard: { writeText: writeTextFail },
      document: {
        body: { appendChild, removeChild },
        createElement: () => fakeTextarea,
        execCommand: () => false,
      },
    });
    expect(manualRes).toEqual({ copied: false, method: "manual" });

    // 4. Clipboard API unavailable and no document -> manual fallback
    const noApiRes = await copyTextToClipboard(sampleUrl, {
      clipboard: null,
      document: null,
    });
    expect(noApiRes).toEqual({ copied: false, method: "manual" });
  });
});
