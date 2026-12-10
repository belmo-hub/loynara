# Loynara product design system

The product (customer card, cashier, owner dashboard, sign-in and legal pages) shares one visual language with the
marketing site: warm paper, forest green, Manrope for text and titles, and the stamp as the
one recurring motif. Direction "Stempelpapier": the card is a physical object, a stamp is a pressed mark, and nothing
else competes for attention. The cashier uses a dark, camera-first variant of the same tokens.

Tokens live in `src/styles/tokens.css`. Primitives live in `src/components/ui/`. Nothing outside those two places
defines a colour, font size, radius, shadow, duration or z-index. `src/styles/raw-values.test.ts` enforces it for colours, font sizes, radii and
layers: it reads every declaration (shorthands, corner radii, custom-property indirection) in stylesheets, inline style
objects and CSS inside strings. Each exception names the exact rule and its reason, and an exception nothing uses fails.

## Principles

1. **One job per screen.** The card shows progress and the code. The cashier books a visit. The overview says what to do next.
2. **Facts never move.** Balances, codes and prices do not animate in ways that hide their value; numbers use tabular figures.
3. **The stamp is the reward moment.** Coral (`--color-stamp`) appears only where something was earned or is redeemable. It is decorative, never text.
4. **Merchant colour, guaranteed contrast.** Every shop picks its colour; the system derives readable companions automatically.
5. **Alive, never busy.** Every screen arrives and every change is shown, in the house durations. No idle loops, no scroll theatre, no motion on facts, and nothing waits on an animation.

## Surfaces

| Surface | Shell | Width | Theme |
|---|---|---|---|
| Customer: /join, /card, /tap, /recover, /verify-email, /unsubscribe | `CustomerShell` | single column, max 440 px | light + dark (system) |
| Cashier: /cashier | `CashierShell` | single column, max 560 px | always dark (`.ly-theme-dark`) |
| Owner: /merchant/* | `OwnerShell` (src/components/owner) | sidebar ≥ 1024 px; top bar + bottom bar + "Mehr" sheet below | light + dark (system) |
| Sign-in, invite, legal, system pages | `AuthShell` | centred column, max 480 px (legal 720 px) | light + dark (system) |

Dark values apply only inside an element with `.ly-theme-auto` (follows `prefers-color-scheme`) or `.ly-theme-dark`
(forced). Pages that are not migrated yet stay light.

## Colour roles

| Token | Light | Dark | Use |
|---|---|---|---|
| `--color-bg` | #EEF0EF | #0F1713 | page background |
| `--color-surface` | #FFFFFF | #16201B | panels, list groups |
| `--color-raised` | #FFFFFF | #1D2923 | inputs, tickets, menus |
| `--color-ink` | #17291F | #E9EFEA | primary text |
| `--color-ink-muted` | #58645C | #A6B3AA | secondary text (≥ 5.5:1) |
| `--color-ink-faint` | #76827A | #7F8E85 | disabled and least important text (≥ 3:1) |
| `--color-line` | #DCE0D6 | #2B3A32 | dividers (decorative) |
| `--color-line-strong` | #7A867D | #6B7B71 | input and control borders (≥ 3:1) |
| `--color-action` | #245D47 | #9FD3B5 | the one solid green per screen (band or primary button), switch on-tracks, icon tiles' glyphs |
| `--color-action-hover` | #143D2E | #B9E2CA | hover |
| `--color-on-action` | #FFFFFF | #0F1713 | text on action |
| `--color-action-soft` | #E6EEDF | #22352B | icon tiles |
| `--color-fill` | 7 % ink | 7 % ink | nav active, selected rows, neutral badge, hover fills, segmented track, skeleton |
| `--color-accent-text` | #9E4B2D | #E8A58A | kickers ("Als Nächstes"), warm emphasis |
| `--color-stamp` | #E9895F | #E9895F | earned stamps, reward markers (decorative) |
| `--color-on-stamp` | #17291F | #17291F | check marks and counts on a coral stamp (≥ 4.5:1) |
| `--color-success` | #1F6B45 | #8FD1A8 | confirmed booking, "+1" |
| `--color-danger` | #A3321E | #FF6B6B | errors, destructive, always with the alert icon (ΔE > 20 from stamp) |
| `--color-on-danger` | #FFFFFF | #0F1713 | text on a danger fill |
| `--color-warning` | #8A5A00 | #F2C14E | offline queue, pending |
| `--color-focus` | #17291F | #E8ECEA | focus ring (2 px, 2 px offset) |

Status chips and notices set the status colour as text on a 10 % fill of itself
(`color-mix(in oklab, var(--color-success), transparent 90%)`), in the shared Badge and in the dashboard alike.

Contrast pairs asserted by `src/styles/tokens.test.ts`: ink, ink-muted, accent-text, success, danger and warning on
bg, surface and raised (≥ 4.5:1); on-action on action (≥ 4.5:1); line-strong, ink-faint, action and focus on surface (≥ 3:1); danger at ΔE*ab > 20 from stamp;
each status colour on its fill and ink-muted on `--color-fill`, with the shares read from badge.module.css,
owner.css and tokens.css themselves, over every ground (≥ 4.5:1).

### Merchant colour

`merchantPalette(hex)` in `src/components/ui/merchant-color.ts` returns CSS variables set by the customer and cashier shells:

| Variable | Rule |
|---|---|
| `--merchant` | the shop colour, shifted darker (white text) or lighter (ink text) in 4 % steps until its text pair reaches 4.5:1 |
| `--merchant-ink` | `#FFFFFF` or `--color-ink`, whichever contrasts more with `--merchant` |
| `--merchant-deep` | gradient end for the card object: 30 % toward black for dark colours, 14 % for light ones (no mud) |
| `--merchant-text` | the shop colour as text on `--color-surface`, darkened (light theme) or lightened (dark theme) until ≥ 4.5:1 |
| `--stamp-fill` / `--stamp-ink` | coral with ink when coral vs `--merchant` ≥ 2:1 (the ink check mark, ≥ 4.5:1 on its fill, carries the state; empty slots are dashed rings); otherwise `--merchant-ink` with `--merchant` |

## Typography

Manrope (variable 200–800) for all text. Display titles (`--font-display`: page titles, the customer goal line, large
numerals) are Manrope 800 with -0.025em tracking, never italic. Self-hosted through `next/font/local` from the OFL
file; no external requests.

| Token | Size / line | Use |
|---|---|---|
| `--text-12` | 12 / 16 | bottom-bar labels below 420 px (14 from 420), dense diary-strip labels. Never body copy. |
| `--text-14` | 14 / 20 | secondary text, hints, table meta |
| `--text-16` | 16 / 24 | body, buttons, inputs (16 px stops iOS zoom) |
| `--text-18` | 18 / 26 | section titles |
| `--text-22` | 22 / 28 | panel titles |
| `--text-28` | 28 / 34 | page titles on phones, customer goal line (display) |
| `--display-36` | 36 / 40 | page titles ≥ 1024 px (display) |
| `--display-num` | clamp(40, 11vw, 56) / 1 | customer balance and goal numerals (display) |

Dashboard data (Stat values, tables, charts) stays in Manrope: values 800 with proportional figures, columns with
tabular figures.

Weights are four tokens and nothing else: `--weight-body` 400 (body), `--weight-label` 650 (muted meta labels, table
heads, nav and tab labels), `--weight-strong` 720 (field labels by decision 20, buttons, links, chips, inline `b` and
`strong`, overlay titles), `--weight-heavy` 800 (display titles, the owner's section and page heads, card codes,
cashier numerals). The only other weights are inside the drawings of Apple's pass and lock screen. Dialog titles (22)
and sheet titles (18) are 720 in every area, the owner's dialog included: overlays are one family. Headings use
`text-wrap: balance`, paragraphs `pretty`. Long German compounds: `hyphens: auto` on headings with `lang="de"`,
`overflow-wrap: anywhere` on names, codes and reward titles.

Tracking: nothing under 22 px has negative tracking. Display sizes keep their own (-0.025em on page titles, the board
and tile numbers); the brand word mark and the pass drawings keep theirs.

`global-error` is the one page without Manrope: it loads no app CSS or fonts, so it uses the system sans stack
(`system-ui, -apple-system, "Segoe UI", sans-serif`) with the same weights.

Icons (lucide) come in four sizes:
- 16 beside 14 px text (chips, segmented buttons, small notes and their checks) and in a small button with a label;
- 20 with 16 px text and controls (back links, icon-only buttons, the select chevron), and for every status icon in a
  notice, alert, field error or toast, whatever the size of its text;
- 22 in tiles, bands, the tab bar, the sidebar and row arrows;
- 24 for the glyph in a state-screen tile and the number stepper's minus and plus.

A status icon sits on its first line's centre (`margin-top: calc((1lh - 20px) / 2)`), not nudged by hand. Stroke 2
everywhere, 2.5 only on the current tab or nav icon, 3 only for a check at 16 px or under. Drawn marks are not icons
and take their measure from the drawing they sit in: stamps and a stamp grid's goal glyph (16 in the small grid, 22 in
the card's), the setup steps' tick in its dot, checkbox ticks, the brand mark, and illustrations (48 px and up).

## Space, shape, depth

- Space (4 px base): `--space-1` 4 · `--space-2` 8 · `--space-3` 12 · `--space-4` 16 · `--space-5` 20 · `--space-6` 24 · `--space-8` 32 · `--space-10` 40 · `--space-12` 48. Page gutter 16 px on phones, 40 px ≥ 1024 px.
- Radius: `--radius-sm` 8 (badges, chips) · `--radius-md` 14 (inputs, small controls, state-screen tiles) · `--radius-lg` 20 (panels, cards) · `--radius-xl` 28 (card object, camera, sheets, dialogs, toasts) · `--radius-pill` 999 (buttons, segmented controls).
- Elevation: `--shadow-hairline` (1 px line, lists) · `--shadow-raised` (menus, popovers) · `--shadow-object` (card object, tinted with the merchant colour) · `--shadow-overlay` (dialogs, sheets). Panels have borders, not shadows.
- Touch targets: 44 × 44 px minimum; cashier actions 56 px, primary booking button 64 px. A link that stands on its
  own (a footer row, a line of its own, beside a button) is a target too: `min-height: var(--target)` or a positioned
  `::after` that extends its hit area. A link inside a sentence is exempt (WCAG 2.5.8 inline exception) and is always
  underlined, `--color-ink`, the sentence's size (at least 14 px), weight 650, with the focus ring. `e2e/support/targets.ts` is the one check every
  phone spec uses.
- Heights per area: one field height and one primary height in each.

  | Area | Fields and selects | Primary button | Dense controls |
  |---|---|---|---|
  | Owner | 52 | 52 (the button that ends a form) | 44: inline and row buttons, segments, chips |
  | Kasse | 56 | 56; booking 64 | none |
  | Customer, sign-in, invite | 48 | 48 | 44: the card's small inline actions („Karte aktualisieren“, the link copy) |
  | Dialogs and sheets | the area's | 48 | none |

  Text actions (below) keep a 44 target that adds no height; the Kasse's is 16 with a 56 target (`margin-block: calc((1.25rem - var(--target-cashier)) / 2)`, −18 at 100 %).

  System pages take their area's primary: root not-found, error and global-error 48, the Kasse error 56, the owner
  error and not-found 52. The Apple and Google Wallet badges keep their own artwork's 52.
- Overlays: dialogs and sheets are one family. Radius `--radius-xl`; inset 20; the title 20 from the top edge (8 under
  a phone sheet's handle); 12 from the title to the first text, 24 from the last text to the actions; buttons 48. A
  pinned footer has its hairline 12 below the content and 12 above its buttons. Every action in an overlay is a button; the
  dismiss („Schließen“, „Abbrechen“, „Zurück“, „Termine behalten“) is outlined and comes last. Owner dialogs stack their
  actions full width; below 480 px every dialog does, with the confirming one on top, as `ui/dialog` draws it; Tab
  order stays the source order. The Kasse
  amount sheet keeps its 64 booking button; the Kasse menu is a popover, with a 12 inset and 56 rows.
- Toasts: one look everywhere, ink on `--radius-xl` (a pill on one line, since 28 is clamped to half of 48; rounded
  corners when a message wraps), min-height 48, padding 8 16, a 20 px icon, and a 44 px close button inside it where it
  has one.
- Next to a button: a sentence that names the button (the join page's consent, „Mit ‚Meine Karte erstellen‘ …“) is its
  caption and sits 8 above it. A destructive confirm inside a panel („Schließung verbindlich bestätigen“) is a
  full-width button at least 48 high; its label may wrap.
- Z-index: `--z-sticky` 10 · `--z-nav` 20 · `--z-sheet` 40 · `--z-dialog` 50 · `--z-toast` 60.

### Actions: four kinds

Every tappable thing is one of four kinds, each with one look. Green, grey and red text are never text actions or back
links; the closing row is the one red row, and the panel closer keeps its look.

1. **Button.** Filled primary, outlined secondary, danger; pills, heights per area. At most one primary per panel. Two
   actions a person weighs against each other are the same kind: two outlined buttons 8 apart („Verschieben“ beside
   „Absagen“, „Rückgängig“ beside „Andere Karte“). In the Kasse every control is 56, its outlined pairs too.
2. **Text action** (`ui/mix.module.css` `.link`, `Button variant="quiet"`, the owner's one rule in `owner.css`): ink
   `--text-14`/720, `1.25rem` line, the label underlined (1 px, offset 3); no fill, border or side padding. Its 44 target
   reaches into the gaps with `margin-block: max(-1 * var(--space-3), (1.25rem - var(--target)) / 2)`, so it never adds
   height. At most one icon, `1.15em` in ink: a trailing chevron-down for a disclosure, a leading refresh for „Karte
   aktualisieren“; never a gear, plus, arrow, X or alert. Hover `--color-action` with a fine pointer; the house focus
   ring. It is the lesser way: a dismiss („Nein, danke“), a reveal („Weitere Tage“), a second path („Passwort
   vergessen?“), or an action that opens its own confirm.
3. **Back link.** One per screen, top left before the page head on the gutter: ink `--text-16`/720 with a `1.25em`
   chevron-left (`.ow-back`), 44 tall, 8 to the page head.
4. **Row.** Panel rows with an arrow, the panel closer, and the closing row: a white panel line, red 720, centred, 56
   tall, with the 20 px alert icon, only for what ends or deletes the page's whole object.

Place:
- **P1.** A text action lives in a container: a panel, the page head, a button row, a row's end or the save bar. Only the
  back link and the legal footer stand on the grey ground.
- **P2.** It starts on its container's text edge, never centred or indented by button padding; a row's action may stand
  at the row's end, a page-head action at the end of the title line.
- **P3.** One that belongs to a button row stands under it, never beside the primary; several stack with 24 between their lines, so their 44 targets just touch. One that
  belongs to a field stands under the field's hint, on its left edge; „Passwort vergessen?“ is the one exception, in its
  pre-H0 place and spacing at the password field's right edge (founder, 4 Dec).
- **P4.** Measured on its 20 px line: 12 to what it belongs to (the button, field hint, chips or ticket content above),
  otherwise the container's gap (24 between groups in a panel, 16 between page blocks); the panel padding as the last
  line in a panel.
- **P5.** The save bar renders only when there is something to say, within the form column's edges: status on the
  left, „Verwerfen“ (outlined) and the primary on the right.

Not text actions: sidebar and tab bar items, segmented controls, chips, step pills, Wallet badges, previews, inline
links (ink, underlined, the sentence's size, 650) and the legal footer.

## Motion

Three durations, three easings. Everything that moves has a `prefers-reduced-motion: reduce` fallback (opacity only,
or nothing).

| Token | Value | Use |
|---|---|---|
| `--dur-press` | 120 ms | press feedback, hover colour |
| `--dur-ui` | 220 ms | enter/exit of menus, dialogs, toasts, tab crossfades |
| `--dur-reward` | 480 ms | stamp landing, number ticker, cashier success |
| `--ease-out` | cubic-bezier(.23, 1, .32, 1) | entrances and anything answering a press |
| `--ease-in-out` | cubic-bezier(.77, 0, .175, 1) | elements moving on screen (layout animation, progress fill) |
| `--ease-drawer` | cubic-bezier(.32, .72, 0, 1) | sheets and the "Mehr" drawer |

| Motion (vocabulary name) | Where | Spec | Reduced motion |
|---|---|---|---|
| Press / tap feedback | every button and pressable row | scale .97, `--dur-press` `--ease-out`, transform only; „Karte aktualisieren“ also turns its icon once per press, `--dur-ui` `--ease-out` | none |
| Fade in + scale in | dialogs (centred origin), menus (origin-aware) | from opacity 0, scale .96; exit 160 ms. An owner dialog is unmounted at once, so it leaves an inert, hidden picture of itself (no ids) where it stood: the scrim fades out linearly and the card goes to scale .96 `--ease-out`, both 160 ms, then the picture is removed; a keyboard close shows the change at once | fade only; no picture |
| Slide in | sheets from the bottom, "Mehr" drawer | translateY(100%) → 0, 260 ms `--ease-drawer`; exit 160 ms `--ease-out`; the backdrop fades with the panel, 260 ms in and 160 ms out, `--ease-out`; swipe to dismiss; dragged up, the sheet resists (half the drag at first, never more than 24 px) and springs back through its own 260 ms transition, its own colour reaching 24 px below its edge so the page never shows under it | fade only; no rubber band |
| Slide in + fade | toasts from the bottom edge; exit faster than enter | `--dur-ui` | fade only |
| Pop in | the newest stamp after a booking (once per change) | guest card (9 Dec): over `--land` = 4/3 × `--dur-reward` (640 ms) the empty disc dips to .84 (18 %), swells to 1.16 at impact (45 %, 288 ms) while its fill opens as a circle from the centre, squashes 1.08 × .92 (56 %), stretches .97 × 1.03 (70 %) and settles; the check fades in; one 1.5 px ring spreads to 1.4× once. Forced colours: a CanvasText disc, no ring. Elsewhere: scale 1.3 → .94 → 1 with its resting rotation, `--dur-reward` | instant |
| Press (card object) | customer card, once, when a booking makes a reward ready (the reward moment, with `STAMP_ANIMATION_ENABLED`) | pill at 0, the last stamp lands at 420 ms (Pop in, with one 10 ms buzz where the browser can and the guest has touched the page); at the stamp's impact, about 710 ms, the card's ground goes 1 → .985 over `--dur-press` and back over `--dur-ui` `--ease-out` while stamps, ticket and number stand still; the band opens at 900 ms (Row add); settled by about 1.1 s. No second press, no glow, no sound | the end state at once: no press, no buzz |
| Row add (referral) | „Freunde einladen“ right under the card from the first team-confirmed booking; the row opens itself on the visit whose booking is the card's second, and once after a redeemed reward | the opening waits for that stamp's moment (900 ms) and runs with a reward band the same booking opens: rows 0fr → 1fr, then fade, `--dur-ui`; the chevron turns over `--dur-ui`; it opens by itself once per moment on the device; the row closes it | at once |
| Row add (first name) | „Wie dürfen wir dich nennen?“ under the card group, on the visit of the card's first stamp. The slot under the card group holds one ask at a time: „Freunde einladen“ waits while the first-name ask stands and takes its place once it is answered or yields (the second booking) | rises `--dur-reward` after the stamps land, one `--dur-ui` after a reward band that opens on the same visit; rows 0fr → 1fr, then fade; „Speichern“ and „Später“ close it in reverse; on later visits it stands still after the ticket until answered or yielded | at once |
| Row add/remove (owner) | rows added or removed in place in owner lists (passkeys first) | open: rows 0fr → 1fr plus fade over `--dur-ui`; close: fade over `--dur-press`, rows over 160 ms | instant |
| Skeleton to content (card) | customer card page | the placeholder lies over the loaded page in the same frame and fades out, `--dur-ui` `--ease-out`; the page under it takes taps from the first frame | page at once |
| Card arrive | customer card object, first paint | the card's ground scales .98 → 1 and fades, `--dur-ui`, once; ticket, number and balance stand still | instant |
| List arrive (guest) | rows opened by „Alle anzeigen“ and rows a later read adds; rows under the page's placeholder don't rise | 6 px rise and fade, 30 ms apart, at most 8 rows, done by 420 ms | instant |
| Arrive (guest) | guest state screens, join preview card and panel (each as one block) | 8 px rise and fade, `--dur-ui`, 40 ms apart; blocks that hold a fact only fade | instant |
| Bars grow (guest) | points ladder fill and long-programme track, on the card page's first paint only | scaleX from 0, `--dur-reward` `--ease-in-out`; outside the 420 ms budget, done by 700 ms; a later change grows from the old value to the new | final state |
| Waiting (after 300 ms) | a state screen still asking; a button's spinner | nothing for 300 ms, then the words fade in over `--dur-ui` or the spinner turns; a quicker answer replaces them unseen | the 300 ms hold stays; no fade, a slow spinner (2 s) |
| Disclosure (guest) | notices, close confirmation, „Alle anzeigen“ | open: rows 0fr → 1fr over `--dur-ui`, fade after `--dur-press`; close: fade `--dur-press` and rows 160 ms, together | instant |
| Field error (guest) | message lines on guest pages | fade and 4 px down, `--dur-ui` | instant |
| Number ticker | balance and KPI values when they change | digits roll, tabular numbers, `--dur-ui`; the first value stands still (no count-up, no roll on arrival) | instant |
| Crossfade | cashier status bar colour (scanning → open → done) | `--dur-ui` | instant |
| Screen change | owner screens: tabs, rows, back links, a customer card opening over its list and closing again (React `ViewTransition`); a search or a filter is no screen change | the old screen fades out from 40 % over `--dur-press` `--ease-out`; the new one stands at full from the first frame and its blocks Arrive (owner); no frame shows two screens at half strength; bars stay. Where WebKit does not paint the old screen's fade the change is a cut with the same Arrive. A tap during it ends it: on a bar link it lands at once; on the content it is dropped, since the owner was still looking at the old screen. The change lasts `--dur-press`, so from then on a tap is the new screen's own | cut |
| Card open (owner) | a Kunden row's card opening and its back link | the card grows out of the row's thumbnail and Back shrinks it into the row: one shared layer, `--dur-reward` `--ease-drawer`; its corners and shadow travel with it, `--radius-sm` and none on the thumbnail to `--radius-xl` and `--shadow-object` on the card; the thumbnail and the card crossfade (adding up, so the box stays covered) over the first 25 % on open and the last 40 % on back; the card is painted from the row at once and its read starts at the tap, so only the figures and „Verlauf“ wait; a points fill grows once the card has landed. A row without a goal and a card scrolled out of view take the Screen change alone; the history's Back and the swipe back are a cut (on iPhone Safari's own swipe is the motion) | cut |
| Screen change, in place | title and message of a guest state screen (tap page: waiting, booked, rejected, expired) | the old words leave the layout at once and fade out over `--dur-press`; the new fade in over `--dur-ui` after `--dur-press`/2 | instant swap |
| Screen change, in place (owner preview) | the Kundenkarte preview stage when „Darstellung“ or „Beispielzustand“ changes | the old preview fades out over `--dur-press` `--ease-out`, the new one fades in over `--dur-ui` `--ease-out` after `--dur-press`/2; opacity only, the stage box stays still and balances inside the preview never roll. The pickers themselves take Indicator slide (owner) | cut |
| Shake | failed code entry or rejected amount, field only | 2 × 4 px, `--dur-ui` `--ease-in-out` | border colour only |
| Skeleton shimmer | loading placeholders shaped like the content; the owner board's placeholder stands still | linear 1.4 s loop | a still placeholder |
| Accordion | disclosures (rules, "So zählen wir") | height via `grid-template-rows` 0fr → 1fr, `--dur-ui` | instant |
| Arrive | first paint of sign-in, invite and system pages; the Kasse question on the counter's first paint only | opacity 0 → 1 with an 8 px rise, `--dur-ui` `--ease-out`, 40 ms apart, at most 3 to 4 blocks; once per first paint | one instant paint |
| Arrive (owner) | navigation in to a screen that paints at once: its title, band, overview card and first sections (owner: the direct children of `.ow-page`). A cold load or a location switch takes Skeleton to content; a placeholder, or a block that holds one, never arrives | opacity 0 → 1 with translateY(8px) → 0, `--dur-ui` `--ease-out`; siblings 40 ms apart, top to bottom, the sixth and later together (at most 420 ms) | one instant paint |
| List arrive | Kasse reward rows, table rows, offline queue | 6 px rise, `--dur-ui` `--ease-out`, 30 ms apart; reward rows and the offline queue group from the 4th row, tables from the 7th. NFC requests fade in as they arrive | instant |
| List arrive (owner) | a list that appears as a list (rows of a section, customers, rewards, table rows), not one that takes a placeholder's place and not the rows of a block that arrives: they come with their block | as Arrive with 6 px, 30 ms apart; the eighth and later rows together, all within 420 ms | instant |
| Card arrive (the Kasse extension) | card preview and opened card | the surface scales .98 → 1 and fades, `--dur-ui`; card number, balance and stamps stand still | instant |
| Kasse states | dock, status strip, booked, camera | dock rises 8 px; strip fades; the booked badge lands with one ring and the tick draws; one ring on the sight when a code is read | colour change only |
| Skeleton to content | whatever takes the place of a `LoadingBlock`, `Skeleton` or board placeholder | the loaded content lies under the placeholder in the same frame and the placeholder fades out over it, `--dur-ui`; no frame shows neither; neither the block nor its rows rise or stagger. In the owner area (`.ow-skel`, `.ow-ph`, `.ow-board-ph`) the content that takes the placeholder's place fades in over `--dur-ui` `--ease-out` from a floor, never from nothing, with no rise, and takes taps from the first frame | instant |
| Bars grow | stat trend | scaleY from the base, `--dur-reward` `--ease-in-out`, 30 ms apart, at most 8; first paint only | final state at once |
| Bars grow (owner) | chart bars (week strip, Ergebnisse), the card stock, step-bar segments | bars: scaleY from the base, `--dur-reward` `--ease-in-out`, 30 ms apart, the eighth and later together; outside the 420 ms budget, done by 700 ms. Card stock: opens from the left (`clip-path`). Step segment: scaleX from the left, back again on the way back. Counts above bars stay still. First paint only: a bar without a count does not grow, and after a period switch (30/90 Tage) the new bars stand at once, never regrown from 0 (growing from the old value to the new is not built yet) | final state at once |
| Toggle | checkbox | box fills over `--dur-press`, tick draws over `--dur-ui` | colour change only |
| Toggle (owner) | switch, checkbox, radio | the thumb slides and the track fills over `--dur-ui`; the check draws itself and the dot grows over `--dur-ui`. Under forced colours the checkbox and the radio are the native controls | colour change only |
| Indicator slide | segmented control | the pill moves, `--dur-ui` `--ease-in-out` | instant |
| Indicator slide (owner) | segmented controls | the picked segment's pill moves over from the segment picked before, `--dur-ui` `--ease-in-out`; after a pointer press only | instant |
| Select fill | chips, weekday chips, answer rows, swatches, a saved row's outline | fill and ring crossfade over `--dur-press`; a picked answer's check draws itself over `--dur-ui` | instant |
| Hover | links, tabs, menu button; pointer only | colour over `--dur-press`; nothing lifts | same |
| Hover (owner) | rows, tiles, links | fill or underline over `--dur-press`; no lift, no scale, no shadow growth | same |
| Field error | fields, form alerts, Kasse outcome | fade and 4 px down, `--dur-ui`; border colour over `--dur-press` | fade only |
| Field error (owner) | inline validation, notices and error blocks that appear | the message fades in and settles 4 px down over `--dur-ui`; the field's border changes over `--dur-press` | instant |
| Loading | every loading button, the Kasse redeem band | spinner after 300 ms; the label keeps its place. Owner buttons (`BusyLabel`) hold the width of their longer label: after 300 ms the label crossfades to the spinner and the busy words („Speichern …“), opacity and a 4 px blur over `--dur-ui`; back to the label at once when the answer comes. No owner button swaps its words inline | slower spin |
| Saved | the save bar | the bar rises in when there is something to save; each new line of its state fades in over `--dur-ui` and the old one leaves at once. After a save (saving → saved, never a reverted edit) the buttons blur out in place over `--dur-press` while „Gespeichert“ blurs in where the save button stood over `--dur-ui` (4 px blur), the bar keeping its height; the check draws once the status reads, then one ring (to 1.25) over `--dur-reward`. On phones, where the bar is pinned, it then settles to the status's own line over `--dur-ui`, its foot and the status still; on desktop it keeps its height. „Gespeichert“ stays until the next edit | instant: the status stands in the button's place, no blur, ring or settle motion |
| Row changed (owner) | the row an action just changed (Kampagnen: plan, pause, cancel) | once the fresh list is in, a neutral fill (`--color-fill`, never green) behind the row holds, then fades: 1.2 s `--ease-in-out`, nothing moves; focus lands on the row if the action left it nowhere | none |
| Stale hold (owner) | Ergebnisse after a period pick (30/90 Tage) | the last period's figures stay, named by their own period; after 300 ms they dim to .6 over `--dur-ui` until the new read comes, then stand at full ink; figures that do not depend on the period („Kundenbindung heute“) never dim | the dim at once |

No hover lift on cards, no animation on keyboard-triggered actions. A screen's first paint and navigation in follow Arrive and List arrive; a return (Back, a back link, a cached screen) plays nothing.

## Layout patterns

- **Customer card.** Merchant row → goal line (display) → card object (stamp grid or points ladder) → code ticket (QR on white, card number 28 px, tabular) → Wallet buttons → rewards list (points) → invite → optional "Karte sichern" row → recent visits → legal links. The QR always sits on `#FFFFFF`, in both themes.
- **Stamps.** Grid of 4 columns (up to 12 stamps; 5 columns for 10, 15). Earned stamps are pressed coral marks with a small resting rotation; empty slots are dashed rings.
- **Points.** Balance numeral, then a ladder: one track to the most expensive reward, a marker per reward that turns into a pressed mark once affordable. Marker labels hide when two are closer than 14 % of the track, and a price also hides when its measured label would come within 8 px of a shown one (the goal's always shows; of the rest the earlier one wins). Prices use the thousands dot („250.000“). The rewards list below always carries every name and price.
- **Cashier.** Status bar (Scannen / Karte offen / Wird gebucht / Erledigt / Fehler) → camera or opened card → stepper (stamps) or amount field (points) → bottom dock with the primary booking button (thumb zone). Destructive actions only get a confirm dialog.
- **Dashboard.** Sidebar (≥ 1024 px): brand, then the location (one location as plain text, name 16/720 over the card type 14 muted; several as a 48 px select labelled „Standort“), then Übersicht · Programm · Kunden · Aktionen · Einstellungen, with "Kasse öffnen" (48 px) and the who-line with a quiet „Abmelden“ at the bottom. Sidebar rows are 36 px with 4 px between them for a fine pointer and 44 px for a coarse one; the current row has the neutral fill, 800 and a 2.5 icon stroke, and is the only filled thing in the sidebar. Phones: top bar with the shop name (16/800) over the location (14/400 muted), bottom bar (Übersicht, Programm, Kunden, Aktionen, Mehr) and a "Mehr" page with the rest. Bottom-bar labels are 12 px below 420 px wide and 14 px from 420, at 650 (current 800); the current tab has a 56×32 neutral pill behind its icon and a 2.5 stroke. Page header = display title + one line of context + page actions. Tables: sticky header, search, filter chips, row opens a side sheet. Owner forms are 52 px high (fields, selects
  and the button that ends the form); inline and row controls are dense at 44 (see Heights per area). Both keep the
  shared shapes: pill buttons and segmented controls, `--radius-md` inputs. Forms: titled sections, inline validation,
  sticky save bar when dirty; on screens up to 600 px tall the save bar is not fixed and sits at the end of the form,
  and the bottom bar stays.

## Copy rules

Marketing writes every string; these rules are what a string is checked against.

- Du-form, sentence case, plain verbs. A button says what happens, and the result repeats it: the Kasse's „Buchen“
  ends in „Gebucht“.
- Never build grammar around a reward title: write „Stempel bis zu deiner Prämie:“ and show the title on its own, not
  "bis zum {Titel}". Customers never read „Buchung“; their text says „sammeln“ or names the unit.
- Errors say what happened and what to do. No apologies, no vague "Etwas ist schiefgelaufen".
- No em dashes in UI text. Middle dots at most once per line.
- **Full stops (C-R1).** A title, label, button, chip, tab, row title or row sub without a finite verb has no full
  stop („Noch keine Karten“). A title that is a full sentence keeps it („Diese Seite gibt es nicht.“). Body text ends
  with one; abbreviations keep their dot.
- **No exclamation marks (C-R2)** in product text: app, Kasse, Wallet, e-mail and the site's forms.
- **Apostrophe (C-R3):** ’ (U+2019), never '.
- **One fact once per view (C-R4).** A strip, its title and its body never repeat each other; the body says the
  consequence and the next step.
- **Help sheets (C-R5):** one „So zählen wir“ sheet per page; each block is an h3 and at most 3 lines.
- **One name per thing (C-R6):** Karte (Kundenkarte only as the Programm page name); the owner's Buchung against the
  customer's „sammeln“ or the unit, „Besuch“ only in „beim nächsten Besuch“ and the challenge and level lines; Prämie
  and Bonus are two things; Team, Person, Kasse, Leitung; übertragen; Kündigung, beenden, schließen and löschen are four
  different actions. The weekly e-mail uses the app's labels. Open terms (buchen at the Kasse, Geschäft, Kasse against
  Tresen, one word per message channel, Ergebnisse, Stand) are Marketing's to decide.
- **The Kasse (C-R7)** shows no system words (Server, Puffer, Freigabe, Prüfaktion) and never a reason code; plurals
  follow the count, never „(n)“; times read „12.11., 20:14“ and amounts „16,70 €“ (one exception: after a reload,
  until a card is open, a queued offline purchase shows its amount alone, „16,70“, because nothing is stored on the
  device for it); buttons fit on one line at 390 px.
- **Owner-only screens (C-R8):** the sentence is always „Nur die Inhaberin oder der Inhaber kann …“. The screen shows
  its head without a lead, then a default Notice with the info icon, never an alert.
- **Help text (C-R9)** never repeats its field's label.
- German labels that e2e specs find by role and name stay unchanged unless the spec changes in the same PR.

## Accessibility checklist (every PR)

AA contrast in light and dark · visible focus ring · keyboard reachable in visual order · targets ≥ 44 × 44 px (inline links exempt) · inputs
16 px · no horizontal scroll at 320 px · reduced motion respected · status changes announced with `role="status"` or
`aria-live` · German compounds wrap without clipping · French (`locale=fr`) strings fit.
