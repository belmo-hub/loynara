import { afterAll, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/http", () => ({
  sessionUser: async () => ({ id: "synthetic-owner" }),
  respondError: () => Response.json({ error: "Unavailable" }, { status: 500 }),
}));
const account = vi.hoisted(() => ({ provisioned: true }));
const context = vi.hoisted(() => ({ cancellationEndDate: null as string | null, role: "owner" }));
vi.mock("@/lib/product", () => ({
  getMerchantContext: async () => account.provisioned ? { userId: "synthetic-owner", tenantId: "synthetic-tenant", programId: "synthetic-program", programSlug: "demo-program", role: context.role, cancellationEndDate: context.cancellationEndDate } : null,
  setupDraft: async () => null,
}));
vi.mock("@/lib/billing", () => ({ awaitsAbo: async () => false, setupAwaitsAbo: async () => false, paymentIssue: async () => true }));
vi.mock("@/lib/contract-end", () => ({ plannedCancellationEnd: async () => ({ endDate: "2026-12-21", nextMonth: false }) }));
// The booking switch is read from the database; this route test only covers the origin.
vi.mock("@/lib/booking/setup", () => ({ bookingStateAt: async () => ({ bookingEnabled: false, bookingShown: false }) }));
vi.mock("@/lib/booking-avv", () => ({ bookingAcceptance: async () => null, signedUpOnline: async () => true }));

import { GET } from "./route";

const originalBaseUrl = process.env.PUBLIC_BASE_URL, originalHeadStart = process.env.HEAD_START_ENABLED;
afterAll(() => {
  if (originalHeadStart === undefined) delete process.env.HEAD_START_ENABLED;
  else process.env.HEAD_START_ENABLED = originalHeadStart;
  if (originalBaseUrl === undefined) delete process.env.PUBLIC_BASE_URL;
  else process.env.PUBLIC_BASE_URL = originalBaseUrl;
});

describe("merchant origin handoff", () => {
  it("returns the configured HTTPS origin even when the private request arrives on loopback", async () => {
    process.env.PUBLIC_BASE_URL = "https://loyalty.owned-domain.org";
    const response = await GET(new Request("http://127.0.0.1:3002/api/me"));
    expect(response.status).toBe(200);
    expect((await response.json()).publicBaseUrl).toBe("https://loyalty.owned-domain.org");
  });

  it("does not fall back to the loopback request origin when configuration is missing", async () => {
    process.env.PUBLIC_BASE_URL = "";
    const response = await GET(new Request("http://127.0.0.1:3002/api/me"));
    expect(response.status).toBe(500);
  });
});

// Reviewer #406 N-3: setup offers the Startbonus at sign-up only while HEAD_START_ENABLED is "true".
describe("setup's Startbonus switch", () => {
  it("tells an account without a shop whether setup may offer the Startbonus at sign-up", async () => {
    process.env.PUBLIC_BASE_URL = "https://loyalty.owned-domain.org";
    account.provisioned = false;
    delete process.env.HEAD_START_ENABLED;
    expect(await (await GET(new Request("http://127.0.0.1:3002/api/me"))).json()).toMatchObject({ tenantId: null, setupHeadStart: false });
    process.env.HEAD_START_ENABLED = "true";
    expect(await (await GET(new Request("http://127.0.0.1:3002/api/me"))).json()).toMatchObject({ tenantId: null, setupHeadStart: true });
    account.provisioned = true;
  });
});

describe("the owner's planned end date (Design FC1)", () => {
  it("rides on /api/me while nothing is cancelled", async () => {
    process.env.PUBLIC_BASE_URL = "https://loyalty.owned-domain.org";
    expect((await (await GET(new Request("http://127.0.0.1:3002/api/me"))).json()).cancellationPlannedEnd).toEqual({ endDate: "2026-12-21", nextMonth: false });
  });
  it("is null once a cancellation is recorded", async () => {
    process.env.PUBLIC_BASE_URL = "https://loyalty.owned-domain.org";
    context.cancellationEndDate = "2026-12-21";
    try { expect((await (await GET(new Request("http://127.0.0.1:3002/api/me"))).json()).cancellationPlannedEnd).toBeNull(); }
    finally { context.cancellationEndDate = null; }
  });
});

// A-M4 (CTO, 6 Dec): the open payment rides on /api/me for Übersicht's notice, for the owner only.
describe("the open payment", () => {
  it("is the owner's, and staff get null", async () => {
    process.env.PUBLIC_BASE_URL = "https://loyalty.owned-domain.org";
    expect((await (await GET(new Request("http://127.0.0.1:3002/api/me"))).json()).paymentOpen).toBe(true);
    context.role = "manager";
    try { expect((await (await GET(new Request("http://127.0.0.1:3002/api/me"))).json()).paymentOpen).toBeNull(); }
    finally { context.role = "owner"; }
  });
});
