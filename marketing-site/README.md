# Loynara marketing site

Static, German-only home page (hero with the sign tap, the four-step scroll scene, shop types, features, calculator, price, FAQ, request) for **https://getloynara.com**, plus three supporting pages, Impressum and Datenschutz. No database, application or runtime dependency; the generated `site/` bundle is committed so it can be uploaded as-is.

```sh
npm ci --prefix marketing-site        # once: Motion, esbuild, font packages, axe-core (marketing-site only)
npm run marketing:build               # typecheck + regenerate site/ (HTML, CSS, one minified assets/home.js)
npm run marketing:test                # unit tests: calculator maths, demo state machine, request builder, copy/claim guards
npm run marketing:verify              # static checks on site/: links, anchors, metadata, CSP, private/old content
PORT=8780 npm run marketing:preview   # loopback server (default port 8765)
BASE=http://127.0.0.1:8780 node marketing-site/browser-check.mjs   # real-browser checks (preview running)
BASE=http://127.0.0.1:8780 node marketing-site/a11y-check.mjs      # axe-core WCAG A/AA scan
BASE=http://127.0.0.1:8780 node marketing-site/perf-check.mjs      # lab metrics, 4x CPU throttle
MARKETING_CONCEPTS=true npm run marketing:build             # adds the private /concepts/ design prototypes (never in a public build; see CONCEPTS_REVIEW.md)
BASE=http://127.0.0.1:8780 node marketing-site/measure.mjs <label>  # page height, default-visible words, unique copy (writes marketing-site/evidence/, git-ignored)
```

## Structure
- `src/home.ts` – the home page body (website set of 10 Nov 2026); `design/home.css` – its tokens and layout; `src/home-browser.ts` – the sign tap, the scroll scene, shop chips, calculator and request draft. No library; with reduced motion the scene becomes four stacked stills. The supporting pages keep `design/d.css`.
- The Concept D modules of the previous home page (`src/d.ts`, `d-parts.ts`, `final-parts.ts`, `demo.ts`, `ref.ts`, `brand.ts`, `chart.ts`) are no longer built into the site; `browser-check.mjs`, `perf-check.mjs` and `measure.mjs` still describe that page.
- `src/site.ts` – single source for support address, app/login URLs, the €49 price and the eight industry examples (reward, nouns, scene copy).
- `src/calc.ts` – calculator maths (integer cents), German input parsing/validation, formatting, axis scale. `src/chart.ts` – SVG chart (two geometries), tooltip and table markup.
- `src/demo.ts` – the counter demo as one deterministic state machine; `src/ref.ts` – the referral example; `src/brand.ts` – the branding example (five colour presets, three logos, three reward options). `src/final-parts.ts` (card, Wallet pass, calculator field, studio controls) and `src/d-parts.ts` (counter stand, phone, counter demo screen, referral picture, owner views) render from those states; `src/d.ts` wires the two demos, the studio, owner tabs, calculator and the mail draft (Motion `animate`); `design/d.css` is the stylesheet. See `CONCEPT_D_HANDOFF.md`.
- `src/browser.ts` – wiring and motion (Motion's `animate`/`inView`; CSS for simple states). Everything lives in page memory: no network, no storage.
- `src/request.ts` – builds the demo-request e-mail. The page never sends anything; it opens a `mailto:` draft to `support@getloynara.com`.
- `template.ts` – page markup and metadata. `styles.css` – design tokens and layout. `build.mts` – build.
- `legal/impressum.html`, `legal/datenschutz.html` – operator-approved legal fragments (published). `MARKETING_PUBLIC=true` fails the build if they are missing.

## Delivery
`getloynara.com` → this site (Cloudflare Pages); `www` → redirect to the apex; `app.getloynara.com` → the application (untouched). `site/_headers` carries the CSP (no inline script or style, no third-party origins) and the cache header required by the Cloudflare delivery setup.

## Claims boundary
The page shows what the pilot offer includes today (cards, stamps/points, rewards, NFC tap and QR entry, staff confirmation, roles, customer overview, results, referrals, locations, manual K-XXXXXX lookup, correction with reason and owner/manager reissue preserving membership, balance and history while invalidating old access) and marks campaigns, messaging, automated reminders and Wallet as a platform outlook that is not part of the offer. Message previews are labelled as not sent. The calculator is a labelled scenario, not a forecast. No testimonials, logos, customer counts, uplift percentages or device-compatibility claims. NFC is live on the site (`nfcAccepted: true`, set only after the physical tag acceptance passed in production): the tap comes first and the QR code always stays the fallback; Wallet stays outlook. Sign-up is closed (4 Dec): every start button is „Demo anfragen“ to the request form (`#rq`), which prepares a mail draft; no page links to /register (`verify.mjs`). `tests/site.test.ts` guards these boundaries.
