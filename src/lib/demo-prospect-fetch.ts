import { lookup } from "node:dns/promises";
import type { IncomingMessage } from "node:http";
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
export type Transport = { resolve: Resolve; request: typeof https.request };
const system: Transport = { resolve: host => lookup(host, { all: true, verbatim: true }), request: https.request };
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
export function httpsUrl(value: string, base?: URL) {
  const url = new URL(value, base);
  if (url.protocol === "http:") { url.protocol = "https:"; if (url.port === "80") url.port = ""; }
  if (url.protocol !== "https:" || url.port || url.username || url.password) throw new Error("Not an https address");
  // Node connects to an address literal without a lookup, so it is checked here.
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) && blockedAddress(host)) throw refused();
  return url;
}

export async function safeGet(start: string, accepts: (type: string) => boolean, transport: Transport = system, signal = AbortSignal.timeout(5000)) {
  let url = httpsUrl(start);
  for (let redirects = 0; ; redirects++) {
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      const request = transport.request(url, { headers: { "User-Agent": USER_AGENT, Accept: "text/html,image/*;q=0.9" }, lookup: guardedLookup(transport.resolve), signal }, resolve);
      request.on("error", reject);
      request.end();
    });
    const location = response.headers.location;
    if ([301, 302, 303, 307, 308].includes(response.statusCode ?? 0) && location) {
      response.resume();
      if (redirects >= 2) throw new Error("Too many redirects");
      url = httpsUrl(location, url);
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

/** The page's logo candidates, in order: apple-touch-icon (largest first), og:image, the largest <link rel="icon">. */
export function logoCandidates(html: string, page: URL): string[] {
  const tags = html.match(/<(?:link|meta)\b[^<>]*>/gi) ?? [];
  const rel = (tag: string) => attribute(tag, "rel").toLowerCase().split(/\s+/);
  const bySize = (list: string[]) => [...list].sort((a, b) => largest(b) - largest(a)).map(tag => attribute(tag, "href"));
  const touch = bySize(tags.filter(tag => rel(tag).some(token => token.startsWith("apple-touch-icon"))));
  const og = tags.filter(tag => /^og:image(:url|:secure_url)?$/i.test(attribute(tag, "property") || attribute(tag, "name"))).map(tag => attribute(tag, "content"));
  const icon = bySize(tags.filter(tag => rel(tag).includes("icon"))).slice(0, 1);
  const urls = [...touch, ...og, ...icon].flatMap(value => { try { return value ? [new URL(value, page).href] : []; } catch { return []; } });
  return [...new Set(urls)];
}

const IMAGE = new Set(["image/png", "image/jpeg", "image/webp"]);
export const MIN_LOGO_WIDTH = 120;

/** The first candidate that passes the setup's own logo check and is at least 120 px wide, or null. */
export async function websiteLogo(website: string, transport: Transport = system): Promise<string | null> {
  const page = await safeGet(website, type => type === "text/html" || type === "application/xhtml+xml", transport);
  for (const candidate of logoCandidates(page.body.toString("utf8"), page.url).slice(0, 4)) {
    try {
      const image = await safeGet(candidate, type => IMAGE.has(type), transport);
      const logo = await checkedLogoUpload(`data:${image.type};base64,${image.body.toString("base64")}`);
      const { width = 0 } = await sharp(Buffer.from(logo.split(",")[1], "base64")).metadata();
      if (width >= MIN_LOGO_WIDTH) return logo;
    } catch { /* the next candidate */ }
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
