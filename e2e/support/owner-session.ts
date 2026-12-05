import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { request, test, type Cookie } from "@playwright/test";

/**
 * The owner area sends a signed-out visit to /login on the server, so a spec that stubs /api/me still needs a real
 * session. The seeded demo owner's (var/demo-access.json), signed in once per worker; the stub decides what the screen shows.
 */
export function withOwnerSession() {
  let cookies: Cookie[] = [];
  test.beforeAll(async ({ baseURL }) => {
    const { ownerEmail, ownerPassword } = JSON.parse(readFileSync(resolve("var/demo-access.json"), "utf8")) as { ownerEmail: string; ownerPassword: string };
    const context = await request.newContext({ baseURL, extraHTTPHeaders: { Origin: new URL(baseURL!).origin } });
    try {
      // The sign-in limit is 3 per 10 s: one wait and a second try if an earlier spec just signed in.
      for (let attempt = 0; ; attempt++) {
        const response = await context.post("/api/auth/sign-in/email", { data: { email: ownerEmail, password: ownerPassword } });
        if (response.ok()) break;
        if (response.status() !== 429 || attempt > 0) throw new Error(`Demo owner sign-in answered ${response.status()}`);
        await new Promise(done => setTimeout(done, 10_000));
      }
      cookies = (await context.storageState()).cookies;
    } finally { await context.dispose(); }
  });
  test.beforeEach(({ context }) => context.addCookies(cookies));
}
