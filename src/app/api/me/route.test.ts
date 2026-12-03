import { afterAll, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/http", () => ({
  sessionUser: async () => ({ id: "synthetic-owner" }),
  respondError: () => Response.json({ error: "Unavailable" }, { status: 500 }),
}));
const context = vi.hoisted(() => ({ cancellationEndDate: null as string | null }));
vi.mock("@/lib/product", () => ({
  getMerchantContext: async () => ({ userId: "synthetic-owner", tenantId: "synthetic-tenant", programId: "synthetic-program", programSlug: "demo-program", role: "owner", cancellationEndDate: context.cancellationEndDate }),
}));
vi.mock("@/lib/contract-end", () => ({ plannedCancellationEnd: async () => ({ endDate: "2026-12-21", nextMonth: false }) }));
// The booking switch is read from the database; this route test only covers the origin.
vi.mock("@/lib/booking/setup", () => ({ bookingStateAt: async () => ({ bookingEnabled: false, bookingShown: false }) }));
vi.mock("@/lib/booking-avv", () => ({ bookingAcceptance: async () => null, signedUpOnline: async () => true }));

import { GET } from "./route";

const originalBaseUrl = process.env.PUBLIC_BASE_URL;
afterAll(() => {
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
