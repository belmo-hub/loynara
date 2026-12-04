import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ session: null as object | null }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => { throw Object.assign(new Error("redirect"), { to }); },
  useRouter: () => ({ push: () => undefined, refresh: () => undefined }),
  usePathname: () => "/login",
}));
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: async () => state.session } } }));
const { default: LoginPage } = await import("./page");

const render = async (query: Record<string, string>) => renderToStaticMarkup(await LoginPage({ searchParams: Promise.resolve(query) }));
const redirected = (query: Record<string, string>) => LoginPage({ searchParams: Promise.resolve(query) }).then(() => null, (error: { to?: string }) => error.to);
const CONFIRMED = "Deine E-Mail-Adresse ist bestätigt.";

// ENG-341: the confirmation link lands on /login?verified=1 (account-verification.ts).
describe("login after the confirmation link", () => {
  beforeEach(() => { state.session = null; });

  it("says the address is confirmed, as a status, only when the link worked", async () => {
    expect(await render({ verified: "1" })).toMatch(new RegExp(`role="status"><svg[^]*?</svg>${CONFIRMED}</p>`));
    expect(await render({})).not.toContain(CONFIRMED);
    for (const verified of ["yes", "true", "0", ""]) expect(await render({ verified })).not.toContain(CONFIRMED);
    expect(await render({ verified: "1", error: "TOKEN_EXPIRED" })).not.toContain(CONFIRMED);
  });

  it("takes a signed-in owner on to the dashboard, with the link's error for the notice there", async () => {
    state.session = { user: { id: "synthetic" } };
    expect(await redirected({ verified: "1" })).toBe("/merchant");
    expect(await redirected({ verified: "1", error: "TOKEN_EXPIRED" })).toBe("/merchant?error=TOKEN_EXPIRED");
    expect(await redirected({})).toBeNull();
  });
});

// Sign-up closed on 4 Dec: the no-access line leads to the website's request form, as an inline text link.
describe("login while sign-up is closed", () => {
  beforeEach(() => { state.session = null; vi.stubEnv("PUBLIC_REGISTRATION_ENABLED", "false"); });
  afterEach(() => { vi.unstubAllEnvs(); });

  it("follows the no-access sentence with a „Demo anfragen“ link to the request form on the website, and offers no /register", async () => {
    const html = (await render({})).replaceAll("<!-- -->", "");
    expect(html).toMatch(/<p class="[^"]*note[^"]*">Noch keinen Zugang\? Loynara richtet ihn gemeinsam mit dir ein\. <a class="[^"]*link[^"]*" href="https:\/\/getloynara\.com\/#anfrage">Demo anfragen<\/a><\/p>/);
    expect(html).not.toContain("/register");
  });
});
