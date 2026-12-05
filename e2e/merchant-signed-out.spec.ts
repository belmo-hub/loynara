import { expect, test } from "@playwright/test";

// Design, 5 Dec: signed out, /merchant painted the owner shell before the client sent it to /login. The server answers
// with the redirect now, so no owner markup reaches the browser.
for (const path of ["/merchant", "/merchant/customers"]) test(`signed out, ${path} redirects to /login without owner markup`, async ({ request }) => {
  const response = await request.get(path, { maxRedirects: 0 });
  expect(response.status()).toBe(307);
  expect(new URL(response.headers().location, "http://x").pathname).toBe("/login");
  expect(await response.text()).not.toMatch(/owner-app|class="ow-/);
});
