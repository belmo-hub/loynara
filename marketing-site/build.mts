import { mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { homePage, legalPage, notFoundPage, subPage, type LegalFragments } from './template.js';
import { SUB_PAGES } from './src/pages.js';
import { SITE } from './src/site.js';
import { RELEASED_GATES } from './src/claims.js';

if (process.env.LOYNARA_TEST_GATES !== undefined) throw new Error('LOYNARA_TEST_GATES is a test-only override; unset it before building. Release gates are set in src/claims.ts.');

// The home page is written for the released state (the sign tap is its hero); it has no pre-release version.
if (!RELEASED_GATES.nfcAccepted || !RELEASED_GATES.rcDeployed) throw new Error('The home page needs both release gates in src/claims.ts; it has no version for a closed gate.');

const here = import.meta.dirname, root = resolve(here, 'site');
const concepts = process.env.MARKETING_CONCEPTS === 'true';
if (concepts && process.env.MARKETING_PUBLIC === 'true') throw new Error('Concept prototypes cannot be part of a public build.');
const read = async (name: string) => { const file = resolve(here, 'legal', name); return existsSync(file) ? (await readFile(file, 'utf8')).trim() || null : null; };
const legal: LegalFragments = { impressum: await read('impressum.html'), datenschutz: await read('datenschutz.html') };
const missing = (['impressum', 'datenschutz'] as const).filter(k => !legal[k]);
if (process.env.MARKETING_PUBLIC === 'true' && missing.length) {
  throw new Error(`Public build blocked: approved legal text missing for ${missing.join(', ')} (marketing-site/legal/<name>.html, see LEGAL_LAUNCH_FIELDS.md).`);
}

await rm(resolve(root, 'assets/modules'), { recursive: true, force: true });
for (const old of ['assets/app.js', 'assets/boot.js']) await rm(resolve(root, old), { force: true });
for (const dir of ['', 'impressum', 'datenschutz']) await mkdir(resolve(root, dir), { recursive: true });
await writeFile(resolve(root, 'index.html'), homePage());
await writeFile(resolve(root, '404.html'), notFoundPage());
await writeFile(resolve(root, 'impressum/index.html'), legalPage('impressum', legal));
await writeFile(resolve(root, 'datenschutz/index.html'), legalPage('datenschutz', legal));
for (const p of SUB_PAGES) { await mkdir(resolve(root, '.' + p.path), { recursive: true }); await writeFile(resolve(root, '.' + p.path, 'index.html'), subPage(p)); }
await writeFile(resolve(root, 'robots.txt'), `User-agent: *\nAllow: /\nSitemap: ${SITE.origin}/sitemap.xml\n`);
await writeFile(resolve(root, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">`+`<url><loc>${SITE.origin}/</loc></url>${SUB_PAGES.map(p => `<url><loc>${SITE.origin}${p.path}</loc></url>`).join('')}${missing.includes('impressum') ? '' : `<url><loc>${SITE.origin}/impressum/</loc></url>`}${missing.includes('datenschutz') ? '' : `<url><loc>${SITE.origin}/datenschutz/</loc></url>`}</urlset>`);
await writeFile(resolve(root, '_headers'), `/*
  Cache-Control: public, max-age=0, must-revalidate, no-transform
  Strict-Transport-Security: max-age=300
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  X-Frame-Options: DENY
  Permissions-Policy: camera=(), microphone=(), geolocation=()
  Content-Security-Policy: default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; font-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action mailto:; frame-ancestors 'none'
`);
const { brandCss: finalBrandCss } = await import('./src/final-parts.js');
await writeFile(resolve(root, 'styles.css'), (await readFile(resolve(here, 'design/d.css'), 'utf8')) + '\n' + finalBrandCss() + '\n' + (RELEASED_GATES.bookingLive ? await readFile(resolve(here, 'design/booking.css'), 'utf8') : ''));
const homeCss = await readFile(resolve(here, 'design/home.css'), 'utf8');
await writeFile(resolve(root, 'home.css'), homeCss);
// Without script the scroll scene cannot advance and the shop chips cannot switch: <noscript> loads the reduced-motion
// stills unconditionally and shows every shop card.
const stills = homeCss.match(/^@media \(prefers-reduced-motion:reduce\)\{\n([\s\S]*?)\n\}$/m), stillsPhone = homeCss.match(/^@media \(prefers-reduced-motion:reduce\) and \(max-width:1023px\)\{(.*)\}$/m), stillsTiny = homeCss.match(/^@media \(prefers-reduced-motion:reduce\) and \(max-width:299px\)\{(.*)\}$/m);
if (!stills || !stillsPhone || !stillsTiny) throw new Error('design/home.css: the reduced-motion rules of the scene were not found.');
await writeFile(resolve(root, 'home-static.css'), `${stills[1]}\n@media (max-width:1023px){${stillsPhone[1]}.chips{display:none}.shops .shop:not(.show){display:flex}}\n@media (max-width:299px){${stillsTiny[1]}}\n`);

// Design-direction prototypes: only with MARKETING_CONCEPTS=true, never in a public build, never in the sitemap.
for (const dir of ['concepts', 'concept-a', 'concept-b', 'concept-c']) await rm(resolve(root, dir), { recursive: true, force: true });
await rm(resolve(root, 'concepts.css'), { force: true }); await rm(resolve(root, 'assets/concepts.js'), { force: true });
if (concepts) {
  const c = await import('./concepts/pages.js');
  for (const [dir, html] of [['concepts', c.conceptIndex()], ['concept-a', c.conceptA()], ['concept-b', c.conceptB()], ['concept-c', c.conceptC()]] as const) { await mkdir(resolve(root, dir), { recursive: true }); await writeFile(resolve(root, dir, 'index.html'), html); }
  await writeFile(resolve(root, 'concepts.css'), (await readFile(resolve(here, 'concepts/concepts.css'), 'utf8')) + '\n' + c.brandCss() + '\n');
}

const typecheck = spawnSync(resolve('node_modules/.bin/tsc'), ['-p', 'marketing-site/tsconfig.json'], { stdio: 'inherit' });
if (typecheck.status) process.exit(typecheck.status);
// One self-contained, minified browser file for the home page (the CSP allows only same-origin scripts).
const { build } = await import(resolve(here, 'node_modules/esbuild/lib/main.js'));
await build({ entryPoints: [resolve(here, 'src/home-browser.ts')], bundle: true, minify: true, format: 'esm', target: 'es2022', outfile: resolve(root, 'assets/home.js'), legalComments: 'none', logLevel: 'warning' });
if (concepts) await build({ entryPoints: [resolve(here, 'src/concepts.ts')], bundle: true, minify: true, format: 'esm', target: 'es2022', outfile: resolve(root, 'assets/concepts.js'), legalComments: 'none', logLevel: 'warning' });
console.log(`Marketing build PASS: ${missing.length ? `${3 + SUB_PAGES.length} static pages (legal text pending: ${missing.join(', ')})` : `${3 + SUB_PAGES.length} static pages`}, no application/database dependency. Public mode: ${process.env.MARKETING_PUBLIC === 'true' ? 'enabled' : 'disabled'}.${concepts ? ' Concept prototypes: /concepts/ (noindex, not in sitemap).' : ''}`);
