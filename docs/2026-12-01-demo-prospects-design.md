# Demo prospects: a prepared demo for each shop on the visit list

Design, 1 December 2026. Not built. Waiting for the founder's approval.
Read against `railway-rc` d54f0ce6.

## 1. Summary

Before a visit day the operator adds the shops he will pitch. For each one Loynara finds the shop on Google, picks the shop type, fetches a logo from the shop's website and picks a colour. In the demo environment the operator types the shop's name, taps it, and the existing "Demo starten" runs with that shop's saved values. The result is a real shop made by the setup's own code: card, Apple Wallet pass, cashier screen, rewards, owner dashboard and settings all work, as they do today.

The new parts are a prospect list, a fetch step and a search field. The demo itself is not rebuilt.

## 2. What the code does today (and where the brief differs)

| Brief says | Code on `railway-rc` |
|---|---|
| `tenants.demo` flag, migration 0050 | There is no `demo` column. The demo is a separate environment (`DEMO_ENVIRONMENT=true`, demo.getloynara.com, own database). A demo shop is recognised by its slug `demo-<uuid>` (`src/lib/demo-environment.ts`). Migration 0050 is "confirmed existing accounts". The next free migration is 0054. |
| One demo plate | Plate DEMO-1 was moved to production on 28 November as P-001 (a test shop) and revoked in the demo. **The demo has no plate today.** See open question 1. |
| Void and erase after 24 h | Yes: `endDemos` in the worker voids passes at 24 h and erases the shop from 25 h. |
| Shop-type templates | Five, in `src/content/shop-templates.json`: `barber`, `nails`, `pizzeria`, `cafe`, `other`. Status "draft". |
| "Demo starten" | `createDemo` in `src/lib/demo.ts` already takes shop name, template, logo, colour, reward. It creates the shop through `insertShop` and `startProgramme` (the real setup code), moves the operator's owner role to it, links every plate in stock, and books six sample cards as "Demo-Daten". |
| Reset between shops | "Neu starten" already exists: a new key makes a new shop and the plate moves to it. |
| Send blocks | Demo environment refuses to start with Mailgun, Stripe, Google Wallet, live billing or public sign-up set. Owner Wallet messages reach only the running demo's consenting cards; automatic messages are off. |
| Places API | Already used in setup (`src/lib/place-search.ts`, Places API New, server-side key, autocomplete + details with `location` only). The demo environment has no `GOOGLE_MAPS_API_KEY` set. |

## 3. Data model: three options

**A. `demo_prospects` rendered through one long-lived demo tenant.** The operator's one shop is re-skinned per prospect. Rejected: cards, passes and ledger rows from the previous pitch would carry over, and a pass already in someone's Wallet would change its name and logo.

**B. One demo tenant per prospect, created at import (the brief's default).** Rejected, for these reasons:

- The demo is built on "the active demo is the newest demo shop younger than 24 hours". Sixty waiting tenants break that rule, the 24 h void, the 25 h erase and the plate link, so the lifecycle would have to be rewritten.
- A login holds one staff role (`staff_roles_user_id_uq`). The operator can own only one shop at a time, so "selecting" a prospect would still have to move his role and the plate.
- Sample visits are dated at creation. A tenant made two weeks before the visit shows a dashboard with nothing in the last 14 days.
- Reset would need new code to wipe a tenant in place. Today reset is "make a fresh one".
- The 90-day deletion would have to erase full tenants instead of one row.

**C. `demo_prospects` holds the saved inputs of "Demo starten"; the tenant is created when the prospect is selected. Recommended.**

It is still fully working, because selecting a prospect calls the same `createDemo` that today's demo uses. That code creates a real shop through the setup path. Nothing is a preview. What C gives up: stamps from a first visit are gone at a second visit to the same shop (they are today as well, after 24 h), and starting a demo needs a connection (about one second; the demo needs a connection anyway, see 7.4).

### Table (migration 0054, additive)

```
demo_prospects
  id                uuid pk
  name              varchar(180) not null   -- typed or from the CSV, never from Google
  city              varchar(120) not null   -- same
  template_id       varchar(20)  not null default 'other'
  template_source   varchar(10)  not null default 'default'   -- 'default' | 'places' | 'csv' | 'manual'
  logo_data         text                                       -- processed PNG data URL, same form as locations.logo_data
  logo_source       varchar(10)                                -- 'website' | 'upload' | null
  brand_color       varchar(7)                                 -- null = template default
  color_source      varchar(10)                                -- 'logo' | 'manual' | null
  reward_title      varchar(180)                               -- null = template default
  reward_cost       integer                                    -- null = template default
  visit_on          date                                       -- "today's list"
  fetch_status      varchar(12) not null default 'pending'     -- 'pending' | 'done' | 'no_match' | 'failed' | 'skipped'
  created_by        text not null references "user"(id)
  created_at        timestamptz not null default now()
  unique (lower(name), lower(city))
```

Dropped before merge (Reviewer, 1 December): the Places usage table `demo_places_usage` and the `google_place_id` column, because section 18 takes the list from OpenStreetMap and nothing uses them. A later Places step would add them in its own migration.

The table exists in every database (one schema), and is only read or written where `demoEnvironment()` and `DEMO_PROSPECTS_ENABLED=true` both hold. No column on `tenants`. No foreign key to tenants: a prospect is never a tenant.

## 4. Fetching shop data (Google Places)

**One call per prospect:** Text Search with the text `"<name> <city>"`, region `de`, at most 3 results, field mask `places.id, places.displayName, places.formattedAddress, places.primaryType, places.types, places.websiteUri`. The website field makes it a Text Search Enterprise request. Key server-side only (`GOOGLE_MAPS_API_KEY`, the existing variable), called from the worker.

**What we may keep** (Google's Places policies page, read 1 December 2026):

| Data | Rule on the page | What we do |
|---|---|---|
| Place ID | "exempt from the caching restrictions … store place ID values indefinitely" | Stored. |
| Latitude, longitude | may be cached "up to 30 consecutive calendar days" | Not requested, not stored. |
| Name, address, website, types | Not permitted: the page forbids to "copy and save business names, addresses". Storage only "as expressly permitted" in the Service Specific Terms. | **Not stored.** Name and city are the operator's own input. The website address is used once, in memory, to fetch the logo, then dropped. The types are used once to pick our template id, then dropped. |
| Attribution | "Google Maps logo whenever possible … the text Google Maps is acceptable", near the content | The match picker (5.2) shows Google's names and addresses live, with "Google Maps" under the list. |

Not verified: Google's EEA Service Specific Terms page did not load for me (the EEA terms apply to EEA billing addresses since 8 July 2025). Legal read them for ENG-323 (their note P-1, the 30-day point rule). Whether keeping our own template id derived from Google's types is fine is a question for Legal (open question 4).

**Matching.** One result whose name matches the typed name: taken. Several plausible results: status "Bitte wählen", and the operator picks in the edit screen. That screen repeats the search live (one more call) and stores only the chosen place id.

## 5. Logo, colours, template

1. **Logo.** With a website from Places, or one the operator typed: fetch the page, try `apple-touch-icon`, then `og:image`, then the largest `<link rel="icon">`. The first image that passes the existing `checkedLogoUpload` (decode, trim, re-encode as PNG, max 1280 px) and is at least 120 px wide is stored. A 16 px favicon is refused.
2. **No usable logo: the shop's name as text.** No new wordmark generator. The card and the Apple pass already show the name as text when there is no logo, and the pass already drops a logo too faint for its colour (`src/lib/wallet/logo-process.ts`).
3. **Colour.** From the stored logo: the dominant colour (`sharp` is installed), kept only if white text on it reaches contrast 4.5. Otherwise the template's first colour.
4. **Template.** Places types → template id: `barber_shop`, `hair_salon`, `hair_care` → `barber`; `nail_salon`, `beauty_salon` → `nails`; `pizza_restaurant`, `fast_food_restaurant`, `meal_takeaway`, `restaurant` → `pizzeria`; `cafe`, `coffee_shop`, `bakery`, `ice_cream_shop` → `cafe`; anything else → `other`. A CSV `shop_type` column wins over Places; a manual choice wins over both.
5. **By hand.** The edit screen changes everything: name, template, colour (the existing colour picker), reward, and the logo. The logo field is the existing file input with `capture="environment"` added, so the phone offers the camera for the shop sign. A manual value is never overwritten by a later fetch.

**Fetching foreign websites safely** (`src/lib/demo-prospect-fetch.ts`): https only, the host is resolved first and private, loopback and link-local addresses are refused, at most 2 redirects each re-checked, 5 s timeout, 2 MB cap, image content types only. It runs in the demo worker, which holds no production secrets.

## 6. Fallbacks

| Missing | Result |
|---|---|
| No Places key, or monthly cap reached | Status "skipped". Template `other` unless the CSV named a type. Everything editable. |
| No Places match | Status "no_match". Same as above. |
| Several matches | "Bitte wählen" in the list; demo startable meanwhile with defaults. |
| No website | No logo: name as text, template colour. |
| Website unreachable, or no usable image | Same. Status "done". |
| Logo too faint on the colour | Existing rule: the pass shows the name as text. The edit screen says so (existing studio hint). |
| Unknown shop type | Template `other`. |
| Places or the website fails mid-run | Status "failed", "Erneut versuchen" button, never blocks starting the demo. |
| No plate in the demo | The card opens by QR, as today. |
| No connection in the shop | The list and search work; starting does not (7.4). |

A prospect is always startable: name and a template are enough for `createDemo`.

## 7. Screens (all on `/operator` in the demo environment, German, du)

1. **Interessenten** (prospect list). Under "Demo-Modus". Rows: name, city, shop type, a small logo or initials, status, visit date. Buttons "Hinzufügen" and "CSV importieren". A row opens the edit screen.
2. **Hinzufügen / CSV.** One form with name, city, optional shop type and visit date. CSV: `name, city` required, `address`, `shop_type`, `visit_on` optional; a preview lists the rows and why any row is refused, then "Importieren". Limit 200 rows. A new small parser for these columns: the existing `src/lib/prospects.ts` importer is for the outreach list with consent fields and does not fit.
3. **Bearbeiten.** Logo (file or camera), colour, shop type, reward, visit date, the Google match picker, "Erneut abrufen", "Löschen". A live card preview using the existing studio preview.
4. **Search.** One field at the top of "Demo-Modus": "Geschäft suchen". The whole list (id, name, city, type, small logo; at most a few hundred rows) arrives with the page and is filtered in the browser, so typing never waits for the network. Today's visits (`visit_on` = today) are listed first, before any typing. The list is also kept in `localStorage` so a reload with bad signal still shows it. **Starting a demo needs a connection**: it creates the shop on the server, and the card, the plate tap and the Wallet pass all come from the server. No offline start is planned; with no signal the screen says "Keine Verbindung. Die Demo startet, sobald du wieder Netz hast." and retries with the same key.
5. **Demo view.** Selecting a prospect posts its id to the existing demo route, which fills `createDemo` from the row. The existing "Demo läuft: {Name}, noch {h} Std." line appears, with "Zurücksetzen" (the existing "Neu starten", same prospect, new key) and "Anderes Geschäft". The operator then uses the normal owner app as that shop.

## 8. Demo flow against requirement 6

| Step | How |
|---|---|
| Owner taps the plate or scans the QR, gets his branded card | Existing. The plate needs a new chip (open question 1); QR works today. |
| Add to Apple Wallet with name, logo, colours | Existing native pass. `APPLE_WALLET_ENABLED` is true in the demo. |
| Stamp confirmed on the cashier screen, shows on card and in Wallet | Existing. The demo sets NFC to "Mit Bestätigung". |
| Redeem a reward | Existing. Sample cards stay below the reward; the operator stamps the owner's card up to it, or sets a low reward cost in the edit screen. |
| Owner dashboard and settings with "Demo-Daten" | Existing: six sample cards, visits over four weeks. |
| One tap reset | Existing "Neu starten", relabelled. |
| Wallet messages only to my devices | Existing: only cards of the running demo that said yes. The shop owner's own phone can be one of them if he adds the card and says yes; it is voided after 24 h. No real customers exist in that database. |
| Billing off | Existing: Stripe settings are refused at startup, billing runs on the fixture. |
| Android | Card in the browser. Google Wallet is refused in the demo environment. |

## 9. Privacy and legal

- Operator-only, login required, `noindex`, no public URL: all existing for `/operator`. Every new route answers 404 to anyone else, like the existing ones.
- No real shop plate can reach a prospect: the demo environment has its own NFC keys and its own database. Production plates do not verify there.
- A shop's logo is shown in the edit screen and in that shop's running demo, nowhere else.
- **Deletion.** A daily worker step deletes prospects older than 90 days (`created_at`). A "Löschen" button deletes one at once. Demo shops are erased after 25 h as today.
- **When a shop signs.** Demo and production are separate databases, so nothing is moved automatically. A "Hat unterschrieben" button shows the values to copy (name, city, shop type, colour, reward), opens production's existing "Neues Geschäft" form, and deletes the prospect. The logo is not carried over: the owner uploads it in setup, which is where the pilot agreement's logo permission applies. An automatic hand-over is left out on purpose (open question 6).
- For Legal: using a shop's own logo, fetched from its website, in a private pitch to that shop (open question 3).

## 10. Costs and cap

| | |
|---|---|
| Text Search Enterprise | $35.00 per 1,000 requests, first 1,000 a month free (Google's price list, 1 December 2026) |
| Per prospect | 1 request; 2 if the operator picks among several matches. About $0.035 to $0.07 beyond the free 1,000. |
| 60 prospects | $0 (inside the free 1,000). |
| Worst case under the cap | 300 requests a month: $0. |

**Cap, two layers.** In the app (not built, see section 3): a usage table would count calls per month; at `DEMO_PLACES_MONTHLY_CAP` (default 300) fetching stops and prospects get "skipped". In Google Cloud: a per-day quota on the Places API (New) for the demo key, for example 50 a day; Google's page says a quota is a hard stop and a budget only alerts. The demo gets its own key, separate from production's, so the two caps do not touch the setup search.

Fetching logos from shop websites costs nothing.

## 11. Access (requirement 9)

`/operator` answers 404 by design to anyone not logged in or not on `PLATE_OPERATOR_USER_IDS`.

- Production: verified working on 27 November for the operator account.
- Demo: the site is up (health 200), `PLATE_OPERATOR_USER_IDS` is set, and on 28 November the plate tool accepted that operator id. I cannot log in as you there, so the page itself is unverified. The first PR's manual check is you opening demo.getloynara.com/operator. If it is a 404, the likely cause is being logged in with a different account than the one on the list.

## 12. Feature flag and configuration

- `DEMO_PROSPECTS_ENABLED`, off unless exactly `true`, and it only has effect where `demoEnvironment()` is true. On production it does nothing.
- `GOOGLE_MAPS_API_KEY` on the demo web and worker services (a person sets it; a separate, quota-limited key).
- `DEMO_PLACES_MONTHLY_CAP`, default 300.
- `scripts/config-check.ts`: the flag is refused outside the demo environment. Configuration gate change, so that PR is L2.

## 13. API routes and worker jobs

| Route (all operator-only, demo environment, flag on) | Does |
|---|---|
| `GET /api/operator/demo-prospects` | The list for the page and the search. |
| `POST /api/operator/demo-prospects` | Add one, or import parsed CSV rows (validated again on the server). |
| `PATCH /api/operator/demo-prospects/[id]` | Edit branding, type, reward, visit date; choose a Places match; re-fetch. |
| `DELETE /api/operator/demo-prospects/[id]` | Delete now. |
| `GET /api/operator/demo-prospects/[id]/matches` | Live Places results for the picker; nothing stored. |
| `POST /api/operator/demo` (existing) | Also accepts `prospectId` and fills `createDemo` from the row. |

| Worker step (demo environment only) | Does |
|---|---|
| Fetch pending prospects, every minute | Places call, template mapping, logo fetch, colour. One at a time, cap checked first. |
| Delete old prospects, daily | `created_at` older than 90 days. |

## 14. Tests

- **Import:** valid CSV; missing name or city; duplicate; unknown shop type; more than 200 rows; a quoted field with a comma.
- **Fetch fallbacks:** no Places match; several matches; match without a website; website unreachable; page without a usable image; 16 px favicon refused; oversized image refused; private address refused; redirect to a private address refused; cap reached; no key.
- **Mapping:** each Places type list to its template; CSV type wins; manual wins.
- **Start and reset:** a prospect starts a demo with its name, logo, colour and template; "Zurücksetzen" makes a new shop and the earlier one is no longer the active demo; a manual value survives a re-fetch.
- **Guards:** every route is 404 outside the demo environment, with the flag off, and for a non-operator.
- **Deletion:** 91-day-old prospect removed, 89-day-old kept.
- **By hand, on the deployed demo:** one real iPhone (Safari: search, start, plate or QR, card, add to Wallet, stamp, pass updates, redeem, reset, camera logo) and one Android phone (Chrome: card in the browser, stamp, redeem).

## 15. Risks

1. **Places terms.** We keep no Google content except the place id. If Legal reads the EEA terms more strictly (for example on the derived template id), the mapping becomes a suggestion the operator confirms each time.
2. **Fetching arbitrary websites** from our server. Guarded as in section 5, and isolated in the demo environment.
3. **A wrong match** shows another shop's logo to an owner. The edit screen shows the logo before the visit; the list marks every auto-fetched logo "automatisch, bitte prüfen" until the operator has opened it once.
4. **Logo quality.** Many small shops have no website or only a favicon. Expect the name-as-text fallback often; the camera photo is the real fix.
5. **Railway-rc merges auto-deploy the demo.** A broken merge breaks the pitch tool on a visit day. The flag keeps the new parts off until checked.
6. **Signal in shops.** The search works offline; the demo does not.

## 16. Open questions for the founder

1. **The demo plate.** Answered 1 December: there is one chip and it serves the demo shops. It is P-001 in a test shop today, so it has to be retired in production and written for the demo again (reader and founder at the Mac). Until then pitches work by QR.
2. **Model.** Approved 1 December on the condition that everything works as asked: option C (prospect row, shop created on selection).
3. **Logos (Legal).** May we fetch a shop's logo from its own website and show it only to that shop in a private pitch, deleted after 90 days? I am not a lawyer; this goes to Legal as written.
4. **Places terms (Legal).** Confirm against the EEA Service Specific Terms: keep the place id, keep our own template choice, keep nothing else.
5. **Google key for the demo.** Create a second key with a 50-a-day quota and set it on the demo services? That is a Google Cloud and Railway step for you.
6. **Signing.** Is "copy the values, open production's Neues Geschäft" enough for now, or do you want a real hand-over between the two environments (bigger, separate ticket)?
7. **Templates.** `shop-templates.json` is still marked "draft". Is the wording approved for pitches?
8. **90 days** counted from when the prospect was added. Or from the last visit date?

## 17. Task breakdown

| PR | Content | Risk | Size | Effort |
|---|---|---|---|---|
| 1 | Migration 0054 (both tables), flag in the config check, list + add + delete routes, "Interessenten" list and form, start a demo from a prospect (`prospectId` on the demo route), 90-day worker step | L2 (migration, configuration gate) | about 300 lines | 1 day |
| 2 | CSV import with preview | L1 | about 150 lines | half a day |
| 3 | Places fetch in the worker, template mapping, usage counter and cap, match picker with attribution | L1 | about 250 lines | 1 day |
| 4 | Website logo fetch with the address guard, colour from logo, "bitte prüfen" mark | L2 (outbound requests) | about 250 lines | 1 day |
| 5 | Edit screen: camera logo, colour, reward, preview; search field with today's list first and the local copy | L1 (UI: Design review) | about 300 lines | 1 to 1.5 days |

After PR 1 the tool is already usable with hand-entered prospects. PRs 3 and 4 wait for Legal's answers to questions 3 and 4. Each PR gets the Reviewer; PR 5 also gets the Design check. Deploy to the demo happens on merge; production is unaffected by the flag and still deploys only on your go.

Not in this plan: an automatic prospect-to-production hand-over, offline demo start, Google Wallet in the demo, any change to production behaviour.

## 18. Scope change 1 December: all Kassel shops from OpenStreetMap

The founder changed the scope on 1 December: the demo should be ready for every potential client in Kassel, not for a hand-typed visit list. What changes:

- **Source.** The list is loaded from OpenStreetMap through the Overpass API: one query for the city of Kassel (administrative area, admin level 6), named shops and restaurants of owner-run kinds (hairdresser, beauty, bakery, café, kiosk, florist, butcher, fast food, restaurant, bar and similar). Shops OSM marks as a chain (`brand` or `brand:wikidata`) are skipped. A trial on 1 December returned about 1,250 shops.
- **Why not Places.** Google's Places policy forbids copying and saving business names and addresses (section 4), so a stored list of every shop cannot come from Places. OSM data is licensed under the ODbL and may be stored with attribution; the list shows „© OpenStreetMap-Mitwirkende“ with a link to the OSM copyright page. Places is not called for the list at all, so its key, cap and Legal question 4 no longer block this part.
- **Data.** Migration 0055 adds `website`, `address`, `osm_id` (unique) and `source` ('manual' or 'osm') to `demo_prospects`, and a small `demo_prospect_imports` table for the queued or last import. Rows are upserted by `osm_id`; a row the operator added or edited keeps its values (only empty address and website are filled), and a hand-picked shop type stays.
- **Template.** OSM tags map to the five existing templates (hairdresser → barber; nails → nails; restaurant, fast food, pizza or kebab → pizzeria; café, bakery, pastry, ice cream → cafe; the rest → other). The template carries the industry's reward; no new templates.
- **Trigger.** „Kassel laden“ queues the import; the demo worker runs it (60 s timeout, one retry). The list header shows the count and „zuletzt geladen“. A failed answer leaves the list as it was.
- **Search.** The list is now hundreds to a few thousand rows: compact rows, „Geschäft suchen“ filters by name and street in the browser, at most 30 rows, today's visits first.
- **Deletion.** Unchanged: 90 days from `created_at`. A deleted shop comes back with the next import, as a new row.

Logos and colours from the shops' websites and the edit screen follow as separate pull requests.
