import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import http, { type RequestOptions } from "node:http";
import type https from "node:https";
import { isIP, type AddressInfo, type LookupFunction } from "node:net";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { pool } from "@/db";
import { assertDisposableDatabase } from "./disposable-test-database";
import { blockedAddress, guessedLogo, guessedSites, httpsUrl, logoCandidates, logoColour, pageIsTheShop, safeGet, websiteLogo, type Transport } from "./demo-prospect-fetch";
import { fetchNextLogo, fetchProspectLogo } from "./demo-prospects";

if (!process.env.DATABASE_URL?.endsWith("/looplocal_test")) throw new Error("Dedicated synthetic database required");

const png = (width: number, height: number, hex: string) => sharp({ create: { width, height, channels: 3, background: hex } }).png().toBuffer();
const page = (head: string) => `<!doctype html><html><head>${head}</head><body>Shop</body></html>`;
type Route = { status?: number; type?: string; body?: string | Buffer; location?: string; chunks?: number; hang?: true };
let routes: Record<string, Route> = {};
let server: http.Server;
let port = 0;

// Public test addresses for the fake DNS; every socket really goes to the local test server. intranet.test resolves
// privately, dual.test to one public and one private address.
const hosts: Record<string, string[]> = { "shop.test": ["203.0.113.10"], "cdn.test": ["203.0.113.11"], "intranet.test": ["10.0.0.5"], "dual.test": ["203.0.113.12", "fd00::5"], "v6local.test": ["fe80::1"], "dead.test": ["203.0.113.13"],
  "notls.test": ["203.0.113.14"], "salon-aziz.de": ["203.0.113.15"], "bella.de": ["203.0.113.16"], "kiosk-nord.de": ["203.0.113.17"] };
const fake = (tls: boolean) => ((url: URL, options: RequestOptions, callback: (response: http.IncomingMessage) => void) => {
    if (tls && url.hostname === "notls.test") throw Object.assign(new Error("wrong version number"), { code: "EPROTO" });
    const guarded = options.lookup as LookupFunction;
    const lookup: LookupFunction = (host, lookupOptions, done) => guarded(host, lookupOptions, error => {
      if (error) return done(error, "", 4);
      // The guard passed: connect to the test server instead of the public test address.
      if (lookupOptions.all) (done as unknown as (e: null, all: { address: string; family: number }[]) => void)(null, [{ address: "127.0.0.1", family: 4 }]);
      else done(null, "127.0.0.1", 4);
    });
    return http.request({ ...options, host: url.hostname, port: url.hostname === "dead.test" ? 1 : port, path: url.pathname + url.search, lookup }, callback);
  }) as unknown as typeof https.request;
const transport: Transport = {
  resolve: async host => { const list = hosts[host]; if (!list) throw Object.assign(new Error("not found"), { code: "ENOTFOUND" }); return list.map(address => ({ address, family: isIP(address) })); },
  request: fake(true), plainRequest: fake(false) as unknown as typeof http.request,
};

beforeAll(async () => {
  server = http.createServer((request, response) => {
    const route = routes[`${request.headers.host?.split(":")[0]}${request.url}`];
    if (!route) { response.writeHead(404).end(); return; }
    response.writeHead(route.status ?? 200, { ...(route.type ? { "Content-Type": route.type } : {}), ...(route.location ? { Location: route.location } : {}) });
    if (route.hang) { response.write("<!doctype html>"); return; } // a slow drip that never ends
    if (route.chunks) { for (let i = 0; i < route.chunks; i++) response.write(Buffer.alloc(512_000)); response.end(); return; }
    response.end(route.body ?? "");
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
});
afterAll(async () => { server.closeAllConnections(); server.close(); await pool.end(); });

let operator: string;
const ENV = { DEMO_ENVIRONMENT: "true", DEMO_PROSPECTS_ENABLED: "true" };
const prospect = async (values: Record<string, string | null> = {}) => {
  const { rows } = await pool.query("INSERT INTO demo_prospects (name, city, created_by, website, logo_data, logo_source, brand_color, color_source) VALUES ($1, 'Kassel', $2, $3, $4, $5, $6, $7) RETURNING id",
    [`Laden ${randomUUID().slice(0, 8)}`, operator, values.website ?? null, values.logo_data ?? null, values.logo_source ?? null, values.brand_color ?? null, values.color_source ?? null]);
  return rows[0].id as string;
};
const row = async (id: string) => (await pool.query("SELECT fetch_status, logo_source, brand_color, color_source, logo_data IS NOT NULL AS has_logo, logo_data FROM demo_prospects WHERE id = $1", [id])).rows[0];

beforeEach(async () => {
  await assertDisposableDatabase(pool);
  await pool.query('TRUNCATE TABLE "user", demo_prospects CASCADE');
  operator = randomUUID();
  await pool.query('INSERT INTO "user" (id, name, email, "emailVerified") VALUES ($1, $2, $3, false)', [operator, "Synthetic", `${operator}@example.test`]);
  const [touch, green, yellow, favicon, small, inside] = await Promise.all([png(200, 200, "#1F4A3A"), png(300, 120, "#1F4A3A"), png(200, 200, "#F5D90A"), png(16, 16, "#1F4A3A"), png(100, 100, "#1F4A3A"), png(250, 250, "#2B4A66")]);
  // Every private host serves a usable page and logo, so only the guard can make these fetches fail.
  const privateSite = { type: "text/html", body: page('<link rel="apple-touch-icon" href="/a.png">') };
  routes = {
    "intranet.test/": privateSite, "dual.test/": privateSite, "v6local.test/": privateSite,
    "intranet.test/a.png": { type: "image/png", body: inside }, "dual.test/a.png": { type: "image/png", body: inside }, "v6local.test/a.png": { type: "image/png", body: inside },
    "shop.test/": { type: "text/html; charset=utf-8", body: page('<link rel="icon" href="/favicon.png" sizes="16x16"><meta property="og:image" content="https://cdn.test/og.png"><link rel="apple-touch-icon" sizes="180x180" href="/touch.png?v=1&amp;x=2">') },
    "shop.test/touch.png?v=1&x=2": { type: "image/png", body: touch },
    "cdn.test/og.png": { type: "image/png", body: green },
    "cdn.test/yellow.png": { type: "image/png", body: yellow },
    "shop.test/favicon.png": { type: "image/png", body: favicon },
    "cdn.test/small.png": { type: "image/png", body: small },
    "cdn.test/huge.png": { type: "image/png", chunks: 5 },
    "cdn.test/logo.svg": { type: "image/svg+xml", body: "<svg xmlns='http://www.w3.org/2000/svg' width='400' height='400'/>" },
    "cdn.test/favicon-only": { type: "text/html", body: page('<link rel="shortcut icon" href="https://shop.test/favicon.png">') },
    "cdn.test/small-only": { type: "text/html", body: page('<link rel="apple-touch-icon" href="/small.png">') },
    "cdn.test/huge-only": { type: "text/html", body: page('<link rel="apple-touch-icon" href="/huge.png"><link rel="icon" href="/logo.svg">') },
    "cdn.test/yellow-only": { type: "text/html", body: page('<meta property="og:image" content="/yellow.png">') },
    "cdn.test/plain": { type: "text/html", body: page("<title>Kein Bild</title>") },
    "cdn.test/pdf": { type: "application/pdf", body: "%PDF" },
    "cdn.test/to-private": { status: 302, location: "https://intranet.test/" },
    "cdn.test/to-literal": { status: 301, location: "http://169.254.169.254/latest/meta-data/" },
    "cdn.test/slow": { type: "text/html", hang: true },
    "cdn.test/hop1": { status: 302, location: "/hop2" },
    "cdn.test/hop2": { status: 302, location: "https://shop.test/" },
    "cdn.test/loop1": { status: 302, location: "/loop2" },
    "cdn.test/loop2": { status: 302, location: "/loop3" },
    "cdn.test/loop3": { status: 302, location: "https://shop.test/" },
    "cdn.test/img-logo": { type: "text/html", body: page('<link rel="apple-touch-icon" href="/touch.png"><script type="application/ld+json">{"@type":"Restaurant","logo":{"@type":"ImageObject","url":"https:\\/\\/cdn.test\\/ld.svg"}}</script>') + '<img class="site-logo" data-src="/logo-wide.png" src="data:image/gif;base64,R0lGOD">' },
    "cdn.test/ld.svg": { type: "image/svg+xml", body: "<svg xmlns='http://www.w3.org/2000/svg' width='300' height='100'><rect width='300' height='100' fill='#2B4A66'/></svg>" },
    "cdn.test/logo-wide.png": { type: "image/png", body: green },
    "cdn.test/svg-ref": { type: "text/html", body: page('<link rel="apple-touch-icon" href="/ref.svg">') },
    "cdn.test/ref.svg": { type: "image/svg+xml", body: "<svg xmlns='http://www.w3.org/2000/svg' width='300' height='300'><image href='https://intranet.test/a.png' width='300' height='300'/></svg>" },
    "cdn.test/svg-utf16": { type: "text/html", body: page('<link rel="apple-touch-icon" href="/u16.svg">') },
    "cdn.test/u16.svg": { type: "image/svg+xml", body: Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("<svg xmlns='http://www.w3.org/2000/svg' width='300' height='300'><rect width='300' height='300' fill='#2B4A66'/></svg>", "utf16le")]) },
    "cdn.test/": { type: "text/html", body: page('<link rel="apple-touch-icon" href="https://shop.test/touch.png?v=1&amp;x=2">') },
    "notls.test/": { type: "text/html", body: page('<link rel="apple-touch-icon" href="/t.png">') },
    "notls.test/t.png": { type: "image/png", body: touch },
    "salon-aziz.de/": { type: "text/html", body: page('<link rel="apple-touch-icon" href="/t.png">').replace("Shop", "Salon Aziz – dein Friseur in Kassel") },
    "salon-aziz.de/t.png": { type: "image/png", body: touch },
    "bella.de/": { type: "text/html", body: page('<link rel="apple-touch-icon" href="https://salon-aziz.de/t.png">').replace("Shop", "Bella Moda, Kassel") },
    "kiosk-nord.de/": { type: "text/html", body: page('<link rel="apple-touch-icon" href="https://salon-aziz.de/t.png">').replace("Shop", "Kiosk Nord Hamburg") },
    "cdn.test/bad-image": { type: "text/html", body: page('<link rel="apple-touch-icon" href="https://intranet.test/a.png"><meta property="og:image" content="/og.png">') },
  };
});

describe("Address guard", () => {
  it.each(["127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255",
    "::", "::1", "::127.0.0.1", "::a00:1", "64:ff9b:1::a00:1", "fec0::1", "fe80::1", "fc00::1", "fd12:3456::1", "ff02::1", "::ffff:127.0.0.1", "::ffff:8.8.8.8", "64:ff9b::a00:1", "2002:a00:1::", "2001:0:4136:e378::1", "not-an-address"])("refuses %s", address => {
    expect(blockedAddress(address)).toBe(true);
  });
  it.each(["8.8.8.8", "93.184.216.34", "172.32.0.1", "2a00:1450:4001:80b::200e"])("allows %s", address => expect(blockedAddress(address)).toBe(false));

  it("upgrades http to https and refuses other schemes, ports, logins and private address literals", () => {
    expect(httpsUrl("http://shop.test/a").href).toBe("https://shop.test/a");
    expect(httpsUrl("http://shop.test:80/").href).toBe("https://shop.test/");
    for (const bad of ["ftp://shop.test/", "file:///etc/passwd", "https://shop.test:8443/", "https://user:pw@shop.test/", "https://127.0.0.1/", "https://[::1]/", "http://10.0.0.1/", "https://[::ffff:7f00:1]/"]) expect(() => httpsUrl(bad), bad).toThrow();
  });
});

describe("Logo from the shop's website", () => {
  it("reads candidates in order: apple-touch-icon, og:image, the largest icon", () => {
    const base = new URL("https://shop.test/start/");
    expect(logoCandidates(page('<link rel="icon" sizes="32x32" href="a32.png"><link rel="icon" sizes="192x192" href="/a192.png"><meta name="og:image" content="//cdn.test/og.jpg"><link rel="apple-touch-icon-precomposed" href="t.png"><link rel="apple-touch-icon" sizes="180x180" href=\'t180.png\'>'), base))
      .toEqual(["https://shop.test/start/t180.png", "https://shop.test/start/t.png", "https://cdn.test/og.jpg", "https://shop.test/a192.png"]);
    expect(logoCandidates(page("<title>x</title>"), base)).toEqual([]);
  });

  it("puts the site's own logo first: schema.org, then <img> marked as logo (lazy data-src too), then the icons", () => {
    const html = page('<link rel="apple-touch-icon" href="/t.png"><script type="application/ld+json">{"logo":"https:\\/\\/shop.test\\/ld.png"}</script>')
      + '<img src="/team.jpg" alt="Team"><img alt="Salon Logo" src="/brand.png"><img class="logo" src="data:image/gif;base64,R0lGOD" data-src="/lazy.png">';
    expect(logoCandidates(html, new URL("https://shop.test/"))).toEqual(["https://shop.test/ld.png", "https://shop.test/brand.png", "https://shop.test/lazy.png", "https://shop.test/t.png"]);
  });

  it("renders an SVG logo as PNG, refuses an SVG that references anything, and reads the home page behind a dead deep link", async () => {
    const logo = await websiteLogo("https://cdn.test/img-logo", transport);
    expect(await sharp(Buffer.from(logo!.split(",")[1], "base64")).metadata()).toMatchObject({ format: "png", width: 600 }); // the schema.org SVG
    expect(await websiteLogo("https://cdn.test/svg-ref", transport)).toBeNull();
    expect(await websiteLogo("https://cdn.test/svg-utf16", transport)).toBeNull();
    expect(await websiteLogo("https://cdn.test/gone/deep/page", transport)).toMatch(/^data:image\/png/);
  });

  it("reads a site given as http:// over http when its server speaks no TLS, never one given as https://", async () => {
    expect(await websiteLogo("http://notls.test/", transport)).toMatch(/^data:image\/png/);
    await expect(websiteLogo("https://notls.test/", transport)).rejects.toMatchObject({ code: "EPROTO" });
  });

  it("guesses the address of a shop without a website and keeps the logo only from its own page", async () => {
    expect(guessedSites("Chapman's Color & Cut")).toEqual(["https://chapmans-color-und-cut.de/", "https://chapmanscolorundcut.de/", "https://chapmans-color-und-cut-kassel.de/", "https://chapmanscolorundcutkassel.de/"]);
    expect(guessedSites("Café Müller")[0]).toBe("https://cafe-mueller.de/");
    expect(pageIsTheShop("<p>Salon Aziz, Kassel</p>", "Salon Aziz", null)).toBe(true);
    expect(pageIsTheShop("<p>Salon Aziz, Hamburg</p>", "Salon Aziz", null)).toBe(false);
    expect(pageIsTheShop("<p>Bella, Kassel</p>", "Bella", null)).toBe(false); // one word needs the street
    expect(pageIsTheShop("<p>Bella, Kölnische Straße 5, Kassel</p>", "Bella", "Kölnische Straße 5")).toBe(true);
    expect(pageIsTheShop("<p>Hair Lounge – Filialen in Berlin, Kassel, Köln</p>", "Hair Lounge", "Wilhelmsstraße 3")).toBe(false); // known address, street missing
    const started = performance.now();
    for (const piece of ["<script", "<", "<style "]) expect(pageIsTheShop(piece.repeat(Math.ceil(2_000_000 / piece.length)), "Salon Aziz", null)).toBe(false);
    expect(performance.now() - started).toBeLessThan(2000);
    expect(await guessedLogo("Salon Aziz", null, transport)).toMatch(/^data:image\/png/);
    expect(await guessedLogo("Bella", "Friedrich-Ebert-Straße 1", transport)).toBeNull();
    expect(await guessedLogo("Kiosk Nord", null, transport)).toBeNull(); // Hamburg, not this shop
    expect(await guessedLogo("Nirgendwo Laden", null, transport)).toBeNull();
  });

  it("takes the apple-touch-icon through the setup's logo check", async () => {
    const logo = await websiteLogo("http://shop.test/", transport);
    expect(logo).toMatch(/^data:image\/png;base64,/);
    expect((await sharp(Buffer.from(logo!.split(",")[1], "base64")).metadata()).width).toBe(200);
    expect(await logoColour(logo!)).toBe("#1F4A3A");
  });

  it("refuses a 16 px favicon, a 100 px image, an oversized image and an SVG: no logo", async () => {
    await expect(safeGet("https://cdn.test/huge.png", () => true, transport)).rejects.toThrow("Answer too large"); // stops reading at 2 MB
    for (const site of ["https://cdn.test/favicon-only", "https://cdn.test/small-only", "https://cdn.test/huge-only", "https://cdn.test/plain"]) expect(await websiteLogo(site, transport), site).toBeNull();
  });

  it("skips a candidate on a private address and takes the next one", async () => {
    const logo = await websiteLogo("https://cdn.test/bad-image", transport);
    expect((await sharp(Buffer.from(logo!.split(",")[1], "base64")).metadata()).width).toBe(300); // og:image, not the 250 px private one
  });

  it("refuses private addresses, redirects to them, more than 2 redirects, unreachable hosts and non-pages", async () => {
    await expect(websiteLogo("https://cdn.test/to-literal", transport)).rejects.toMatchObject({ code: "EADDRNOTALLOWED" });
    await expect(websiteLogo("https://cdn.test/to-private", transport)).rejects.toMatchObject({ code: "EADDRNOTALLOWED" });
    for (const site of ["https://intranet.test/", "https://dual.test/", "https://v6local.test/", "https://cdn.test/loop1", "https://nowhere.test/", "https://dead.test/", "https://cdn.test/pdf"]) {
      await expect(websiteLogo(site, transport), site).rejects.toThrow();
    }
    expect(await websiteLogo("https://cdn.test/hop1", transport)).toMatch(/^data:image\/png/); // 2 redirects are fine
  });

  it("gives up on a page that never finishes after 5 seconds", async () => {
    const started = Date.now();
    await expect(websiteLogo("https://cdn.test/slow", transport)).rejects.toThrow();
    expect(Date.now() - started).toBeGreaterThanOrEqual(4900);
    expect(Date.now() - started).toBeLessThan(7000);
  }, 10_000);

  it("reads the tags of a 2 MB hostile page in well under a second", () => {
    const started = performance.now();
    for (const piece of ["<link ", "<img ", '"logo":{', '"logo": ']) expect(logoCandidates(piece.repeat(Math.ceil(2_000_000 / piece.length)), new URL("https://shop.test/")).length).toBeLessThanOrEqual(1);
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it("keeps a colour only when white text on it reaches 4.5", async () => {
    const yellow = await websiteLogo("https://cdn.test/yellow-only", transport);
    expect(yellow).toMatch(/^data:image\/png/);
    expect(await logoColour(yellow!)).toBeNull();
  });
});

describe("Fetch step (demo prospects, PR B)", () => {
  it("stores logo and colour with their sources; statuses done, skipped and failed", async () => {
    const shop = await prospect({ website: "http://shop.test/" });
    expect(await fetchProspectLogo(shop, transport)).toBe("done");
    expect(await row(shop)).toMatchObject({ fetch_status: "done", logo_source: "website", brand_color: "#1F4A3A", color_source: "logo", has_logo: true });

    const none = await prospect();
    expect(await fetchProspectLogo(none, transport)).toBe("skipped");
    const plain = await prospect({ website: "https://cdn.test/plain" });
    expect(await fetchProspectLogo(plain, transport)).toBe("done");
    expect(await row(plain)).toMatchObject({ fetch_status: "done", logo_source: null, brand_color: null, has_logo: false });
    const unreachable = await prospect({ website: "https://nowhere.test/" });
    expect(await fetchProspectLogo(unreachable, transport)).toBe("failed");
    const yellow = await prospect({ website: "https://cdn.test/yellow-only" });
    expect(await fetchProspectLogo(yellow, transport)).toBe("done");
    expect(await row(yellow)).toMatchObject({ logo_source: "website", brand_color: null, color_source: null });
  });

  it("never overwrites a manual logo or colour, also on a re-fetch", async () => {
    const manualColour = await prospect({ website: "https://shop.test/", brand_color: "#123456", color_source: "manual" });
    expect(await fetchProspectLogo(manualColour, transport)).toBe("done");
    expect(await fetchProspectLogo(manualColour, transport)).toBe("done");
    expect(await row(manualColour)).toMatchObject({ logo_source: "website", brand_color: "#123456", color_source: "manual" });
    const manualLogo = await prospect({ website: "https://shop.test/", logo_data: "data:image/png;base64,AAAA", logo_source: "manual", brand_color: "#654321", color_source: "logo" });
    expect(await fetchProspectLogo(manualLogo, transport)).toBe("skipped");
    expect(await row(manualLogo)).toMatchObject({ logo_data: "data:image/png;base64,AAAA", logo_source: "manual", brand_color: "#654321" });
  });

  it("the worker step fetches one pending prospect at a time, with or without a website, only with the flag", async () => {
    const [a, , c] = [await prospect({ website: "https://shop.test/" }), await prospect({ website: "https://cdn.test/plain" }), await prospect()];
    expect(await fetchNextLogo({ DEMO_ENVIRONMENT: "true" }, transport)).toBeNull();
    expect((await row(a)).fetch_status).toBe("pending");
    const outcomes = [await fetchNextLogo(ENV, transport), await fetchNextLogo(ENV, transport), await fetchNextLogo(ENV, transport)];
    expect(outcomes.sort()).toEqual(["done", "done", "skipped"]);
    expect((await row(c)).fetch_status).toBe("skipped"); // no website, no guessed address answers
    expect(await fetchNextLogo(ENV, transport)).toBeNull();
  });
});
