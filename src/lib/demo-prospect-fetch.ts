import { lookup } from "node:dns/promises";
import http, { type IncomingMessage } from "node:http";
import https from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import sharp from "sharp";
import { contrast, toHex } from "@/components/ui/color";
import { USER_AGENT } from "./demo-prospect-osm";
import { checkedLogoUpload, MAX_LOGO_BYTES } from "./wallet/logo-process";

/**
 * Demo prospects, PR B: a shop's logo from its own website (design section 5). Runs in the demo worker only. Every
 * request: https only, every address the host resolves to must be public (checked when the socket connects, so a DNS
 * answer cannot change between check and use), at most 2 redirects each checked the same way, 5 s for the whole chain,
 * 2 MB, the expected content types only.
 */
// One list per family: Node matches an IPv4 address against IPv4-mapped IPv6 rules too, so ::ffff:0:0/96 would block all.
const V4 = new BlockList(), V6 = new BlockList();
for (const [net, prefix] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 4], ["240.0.0.0", 4]] as const) V4.addSubnet(net, prefix, "ipv4");
// Unspecified, loopback and IPv4-compatible (::/96), IPv4-mapped, NAT64 (well-known and local-use), 6to4 and Teredo
// (both can carry a private IPv4), unique-local, link-local, old site-local, multicast.
for (const [net, prefix] of [["::", 96], ["::ffff:0:0", 96], ["64:ff9b::", 96], ["64:ff9b:1::", 48], ["2002::", 16], ["2001::", 32], ["fc00::", 7], ["fe80::", 10], ["fec0::", 10], ["ff00::", 8]] as const) V6.addSubnet(net, prefix, "ipv6");

export function blockedAddress(address: string) {
  const family = isIP(address);
  return family === 0 || (family === 4 ? V4.check(address, "ipv4") : V6.check(address, "ipv6"));
}

export type Resolve = (host: string) => Promise<{ address: string; family: number }[]>;
/** plainRequest: http:// for a shop whose server speaks no TLS (founder, 2 Dec: too many logos missing); same address guard. */
export type Transport = { resolve: Resolve; request: typeof https.request; plainRequest?: typeof http.request };
const system: Transport = { resolve: host => lookup(host, { all: true, verbatim: true }), request: https.request, plainRequest: http.request };
const refused = () => Object.assign(new Error("Address not allowed"), { code: "EADDRNOTALLOWED" });

/** Node's socket lookup, refusing a host when any of its addresses is not public. */
function guardedLookup(resolve: Resolve): LookupFunction {
  return (hostname, options, callback) => {
    resolve(hostname).then(addresses => {
      if (!addresses.length || addresses.some(entry => blockedAddress(entry.address))) return callback(refused(), "", 4);
      if (options.all) (callback as unknown as (error: null, all: typeof addresses) => void)(null, addresses);
      else callback(null, addresses[0].address, addresses[0].family);
    }, error => callback(error, "", 4));
  };
}

/** http:// becomes https://; anything else that is not https on the default port, or carries a login, is refused. */
export function httpsUrl(value: string, base?: URL, plain = false) {
  const url = new URL(value, base);
  if (url.protocol === "http:" && !plain) { url.protocol = "https:"; if (url.port === "80") url.port = ""; }
  if (!(url.protocol === "https:" || (plain && url.protocol === "http:")) || url.port || url.username || url.password) throw new Error("Not an https address");
  // Node connects to an address literal without a lookup, so it is checked here.
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) && blockedAddress(host)) throw refused();
  return url;
}

/** plain: also http:// (and redirects to it), only where https already failed for that shop. */
export async function safeGet(start: string, accepts: (type: string) => boolean, transport: Transport = system, signal = AbortSignal.timeout(5000), plain = false) {
  let url = httpsUrl(start, undefined, plain);
  for (let redirects = 0; ; redirects++) {
    const send = url.protocol === "http:" ? transport.plainRequest : transport.request;
    if (!send) throw new Error("Not an https address");
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      const request = send(url, { headers: { "User-Agent": USER_AGENT, Accept: "text/html,application/xhtml+xml,image/*;q=0.9,*/*;q=0.8", "Accept-Language": "de-DE,de;q=0.9" }, lookup: guardedLookup(transport.resolve), signal }, resolve);
      request.on("error", reject);
      request.end();
    });
    const location = response.headers.location;
    if ([301, 302, 303, 307, 308].includes(response.statusCode ?? 0) && location) {
      response.resume();
      if (redirects >= 2) throw new Error("Too many redirects");
      url = httpsUrl(location, url, plain);
      continue;
    }
    const type = (response.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
    if (response.statusCode !== 200 || !accepts(type) || Number(response.headers["content-length"] ?? 0) > MAX_LOGO_BYTES) {
      response.destroy();
      throw new Error(`Refused answer ${response.statusCode} ${type}`.slice(0, 80));
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of response as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > MAX_LOGO_BYTES) { response.destroy(); throw new Error("Answer too large"); }
      chunks.push(chunk);
    }
    return { url, type, body: Buffer.concat(chunks) };
  }
}

const attribute = (tag: string, name: string) => {
  const match = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
  return match ? (match[1] ?? match[2] ?? match[3]).replace(/&amp;/g, "&").trim() : "";
};
const largest = (tag: string) => Math.max(0, ...attribute(tag, "sizes").split(/\s+/).map(size => Number(size.split(/x/i)[0]) || 0));

/** The logo the site names itself in schema.org data („"logo": "…"“ or „"logo": {"url": "…"}“). */
const schemaLogos = (html: string) => [...html.matchAll(/"logo"\s*:\s*(?:\{[^{}]*?"(?:url|contentUrl)"\s*:\s*)?"([^"]+)"/gi)].map(match => match[1].replace(/\\\//g, "/"));

/** <img> tags that call themselves the logo (src, alt, class or id), in page order; lazy loaders keep the file in data-src. */
const logoImages = (html: string) => (html.match(/<img\b[^<>]*>/gi) ?? [])
  .filter(tag => /logo/i.test(`${attribute(tag, "src")} ${attribute(tag, "alt")} ${attribute(tag, "class")} ${attribute(tag, "id")} ${attribute(tag, "data-src")}`))
  .map(tag => [attribute(tag, "data-src"), attribute(tag, "src"), attribute(tag, "srcset").split(/\s+/)[0]].find(value => value && !value.startsWith("data:")) ?? "");

/**
 * The page's logo candidates, in order: the site's own schema.org logo, <img> tags marked as the logo, apple-touch-icon
 * (largest first), og:image (often a photo, so after the real logo), the largest <link rel="icon">.
 */
export function logoCandidates(html: string, page: URL): string[] {
  const tags = html.match(/<(?:link|meta)\b[^<>]*>/gi) ?? [];
  const rel = (tag: string) => attribute(tag, "rel").toLowerCase().split(/\s+/);
  const bySize = (list: string[]) => [...list].sort((a, b) => largest(b) - largest(a)).map(tag => attribute(tag, "href"));
  const touch = bySize(tags.filter(tag => rel(tag).some(token => token.startsWith("apple-touch-icon"))));
  const og = tags.filter(tag => /^og:image(:url|:secure_url)?$/i.test(attribute(tag, "property") || attribute(tag, "name"))).map(tag => attribute(tag, "content"));
  const icon = bySize(tags.filter(tag => rel(tag).includes("icon"))).slice(0, 1);
  const urls = [...schemaLogos(html), ...logoImages(html).slice(0, 3), ...touch, ...og, ...icon].flatMap(value => { try { return value ? [new URL(value, page).href] : []; } catch { return []; } });
  return [...new Set(urls)];
}

const IMAGE = new Set(["image/png", "image/jpeg", "image/webp"]);
const CONVERTED = new Set(["image/svg+xml", "image/gif"]);
export const MIN_LOGO_WIDTH = 120;
const HTML = (type: string) => type === "text/html" || type === "application/xhtml+xml";

/**
 * SVG and GIF logos become a PNG first, 600 px wide. An SVG that pulls in anything (an <image>, an entity, an include,
 * a link to another file) is refused rather than rendered.
 */
async function asPng(type: string, body: Buffer) {
  // A UTF-16 file would hide its references from the text check below.
  if (type === "image/svg+xml" && (body.includes(0) || body.subarray(0, 2).equals(Buffer.from([0xfe, 0xff])) || body.subarray(0, 2).equals(Buffer.from([0xff, 0xfe])))) throw new Error("SVG not UTF-8");
  if (type === "image/svg+xml" && /<image\b|<!ENTITY|<xi:include|(?:xlink:)?href\s*=\s*["'](?!#)|@import|url\(\s*["']?(?!#)/i.test(body.toString("utf8"))) throw new Error("SVG with references");
  return sharp(body, { limitInputPixels: 25_000_000, animated: false }).resize({ width: 600, withoutEnlargement: type !== "image/svg+xml" }).png().timeout({ seconds: 5 }).toBuffer();
}

/** A server that speaks no TLS or has a broken certificate, not a refusal or a blocked address. */
const noTls = (error: unknown) => {
  const { code = "", message = "" } = error as NodeJS.ErrnoException;
  return ["EPROTO", "ECONNREFUSED", "ECONNRESET", "ERR_SSL_WRONG_VERSION_NUMBER"].includes(code) || /certificate|ssl|tls/i.test(message);
};

/**
 * The site's page: https first. A deep link the site no longer has (403, 404, 410) falls back to its home page; a
 * site given as http:// whose server speaks no TLS is read over http. A blocked address never falls back.
 */
async function sitePage(website: string, transport: Transport) {
  const start = new URL(website);
  const home = start.pathname !== "/" || start.search ? `${start.origin}/` : null;
  const attempt = async (plain: boolean) => {
    try { return { ...(await safeGet(website, HTML, transport, undefined, plain)), plain }; }
    catch (error) {
      if (!home || !/^Refused answer (403|404|410)\b/.test((error as Error).message)) throw error;
      return { ...(await safeGet(home, HTML, transport, undefined, plain)), plain };
    }
  };
  try { return await attempt(false); }
  catch (error) { if (start.protocol === "http:" && noTls(error)) return attempt(true); throw error; }
}

/** The first candidate that passes the setup's own logo check and is at least 120 px wide, or null. */
export async function websiteLogo(website: string, transport: Transport = system): Promise<string | null> {
  const page = await sitePage(website, transport);
  return logoFromPage(page.body.toString("utf8"), page.url, transport, page.plain);
}

async function logoFromPage(html: string, url: URL, transport: Transport, plain: boolean): Promise<string | null> {
  for (const candidate of logoCandidates(html, url).slice(0, 6)) {
    try {
      const image = await safeGet(candidate, type => IMAGE.has(type) || CONVERTED.has(type), transport, undefined, plain);
      const body = CONVERTED.has(image.type) ? await asPng(image.type, image.body) : image.body;
      const logo = await checkedLogoUpload(`data:${CONVERTED.has(image.type) ? "image/png" : image.type};base64,${body.toString("base64")}`);
      const { width = 0 } = await sharp(Buffer.from(logo.split(",")[1], "base64")).metadata();
      if (width >= MIN_LOGO_WIDTH) return logo;
    } catch { /* the next candidate */ }
  }
  return null;
}

const fold = (value: string) => value.toLowerCase().replace(/['‘’`´]/g, "").replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").replace(/ß/g, "ss").replace(/&/g, " und ")
  .normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();

/** A shop without a website in the map: the addresses it most likely has (name.de, name-kassel.de, …), at most four. */
export function guessedSites(name: string): string[] {
  const words = fold(name).split(" ").filter(Boolean);
  const dash = words.join("-"), flat = words.join("");
  return [...new Set([dash, flat, `${dash}-kassel`, `${flat}kassel`])].filter(label => label.length >= 4 && label.length <= 63).slice(0, 4).map(label => `https://${label}.de/`);
}

/**
 * The guessed page belongs to this shop only if it names Kassel and the shop; a one-word name (Kiosk, Bella) also needs
 * the street (and so does every shop whose address the map knows), so a namesake elsewhere never lends its logo.
 */
export function pageIsTheShop(html: string, name: string, address: string | null) {
  // Linear only: the page is a stranger's (a guessed domain); the first 300 KB hold the name and address of any real shop page.
  const text = fold(html.slice(0, 300_000).replace(/<[^<>]*>/g, " "));
  const flatText = text.replace(/ /g, ""), words = fold(name).split(" ").filter(Boolean);
  const street = fold((address ?? "").replace(/\s*\d+\s*[a-z]?$/i, "")).replace(/ /g, "").replace(/strasse$/, "str");
  const hasStreet = street.length >= 4 && flatText.includes(street);
  // With an address the street must match too, so a chain or directory page listing Kassel never lends its logo.
  return /\bkassel\b/.test(text) && words.length > 0 && flatText.includes(words.join("")) && (address ? hasStreet : words.length > 1);
}

/** The logo of a shop without a website: the first guessed address that is reachable and is this shop's page. */
export async function guessedLogo(name: string, address: string | null, transport: Transport = system): Promise<string | null> {
  for (const site of guessedSites(name)) {
    try {
      const page = await safeGet(site, HTML, transport);
      const html = page.body.toString("utf8");
      if (pageIsTheShop(html, name, address)) return await logoFromPage(html, page.url, transport, false);
    } catch { /* not this address */ }
  }
  return null;
}

/** The logo's dominant colour (transparent and near-white pixels left out), kept only if white text on it reaches 4.5. */
export async function logoColour(logo: string): Promise<string | null> {
  const { data } = await sharp(Buffer.from(logo.split(",")[1], "base64")).resize(64, 64, { fit: "inside" }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const buckets = new Map<number, { n: number; r: number; g: number; b: number }>();
  for (let i = 0; i < data.length; i += 4) {
    const [r, g, b, a] = [data[i], data[i + 1], data[i + 2], data[i + 3]];
    if (a < 128 || (r > 235 && g > 235 && b > 235)) continue;
    const key = (r >> 4) << 8 | (g >> 4) << 4 | (b >> 4);
    const bucket = buckets.get(key) ?? { n: 0, r: 0, g: 0, b: 0 };
    bucket.n++; bucket.r += r; bucket.g += g; bucket.b += b;
    buckets.set(key, bucket);
  }
  const top = [...buckets.values()].sort((x, y) => y.n - x.n)[0];
  if (!top) return null;
  const hex = toHex([top.r / top.n, top.g / top.n, top.b / top.n]);
  return contrast(hex, "#FFFFFF") >= 4.5 ? hex : null;
}
