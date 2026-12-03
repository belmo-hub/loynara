import { afterEach, describe, expect, it, vi } from "vitest";

const request = vi.hoisted(() => vi.fn(async () => ({ endDate: "2026-10-31", nextMonth: false, confirmed: false })));
vi.mock("@/lib/http", () => ({
  requireSameOrigin: () => undefined,
  sessionUser: async () => ({ id: "synthetic-owner" }),
  jsonBody: async () => ({ programSlug: "demo-program" }),
  respondError: (error: { code?: string }) => Response.json({ code: error.code }, { status: error.code === "NOT_FOUND" ? 404 : 500 }),
}));
vi.mock("@/lib/rate-limit", () => ({ enforceRateLimit: async () => undefined }));
vi.mock("@/lib/programme-end", () => ({ requestCancellation: request, withdrawCancellation: request, cancellationPreview: request }));

import { GET, POST } from "./route";

afterEach(() => { vi.unstubAllEnvs(); request.mockClear(); });
const post = () => POST(new Request("https://app.example.test/api/merchant/program/cancel", { method: "POST" }));

describe("the owner's cancel route follows the pilot surface", () => {
  it("is refused as not available on real production, without reaching the programme", async () => {
    vi.stubEnv("PRODUCTION_ENVIRONMENT", "loynara-production");
    const response = await post();
    expect(response.status).toBe(404);
    expect(request).not.toHaveBeenCalled();
  });

  it("works on a development or preview process", async () => {
    vi.stubEnv("PRODUCTION_ENVIRONMENT", "");
    const response = await post();
    expect(response.status).toBe(200);
    expect(request).toHaveBeenCalledOnce();
  });

  it("answers the planned end on a development process and hides it on real production", async () => {
    const get = () => GET(new Request("https://app.example.test/api/merchant/program/cancel?programSlug=demo-program"));
    vi.stubEnv("PRODUCTION_ENVIRONMENT", "");
    expect(await (await get()).json()).toMatchObject({ endDate: "2026-10-31", nextMonth: false });
    expect(request).toHaveBeenCalledWith({ actorUserId: "synthetic-owner", programSlug: "demo-program" });
    vi.stubEnv("PRODUCTION_ENVIRONMENT", "loynara-production");
    expect((await get()).status).toBe(404);
  });
});
