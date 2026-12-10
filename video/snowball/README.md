# Snowball pitch video

A 44-second example calculation for shop owners ("Was bringt Ihnen eine digitale Stempelkarte nach 6 Monaten?"),
one video per shop type, each in 1080 × 1920 (phone) and 1920 × 1080. Separate from the app: own dependencies,
excluded from the root tsconfig, lint and Docker build context.

| Variant | Shop | Receipt | Messages a month | Revenue after 6 months |
|---|---|---|---|---|
| `allgemein` | Ihr Geschäft (mixed offers) | 8 € | 2 | 672 € |
| `pizzeria` | Ihre Pizzeria | 12 € | 2 | 1.008 € |
| `friseur` | Ihr Friseursalon (also barbershops) | 25 € | 2 | 2.100 € |
| `nagelstudio` | Ihr Nagelstudio | 40 € | 2 | 3.360 € |
| `cafe` | Ihr Café (also Bäckerei) | 6 € | 2 | 504 € |

All share +20 cardholders who allow messages a month, 6 months, 10 % back per message and 39 € a month (Treue, net).

## Change a receipt or another number

Everything lives in `src/config.ts`: `base` holds the shared inputs, `variants` overrides them per shop type
(e.g. `receiptEur: 12`). Every number on screen is computed by `src/calc.ts`; texts and timing come from
`src/timing.ts`. Then:

    npm ci
    npm test

The test pins each variant's totals, worked out by hand. Update `expected` in `src/calc.test.ts` when a default
changes on purpose.

## Add a shop type

Add an entry to `variants` in `src/config.ts` with `shopName` (as the owner calls it: "Ihre Metzgerei"),
`numbers: { ...base, receiptEur, messagesPerMonth }` and three or four offers via `from(shopName, [...])`.
Offers are short, plain German a shop would send, without "!". Scene 3 shows the first one or two, scene 4
rotates through the rest for 3 s each, so those keep to six words; `npm test` fails when a text is too long to
read. Add the variant's totals to the test. The compositions `Snowball-<variant>-9x16` and `-16x9` appear by
themselves.

## Preview and render

    npm run studio                                                    # live preview in the browser
    OUT=~/Developer/Loynara-runs/company/cto/snowball-video npm run render            # every variant, both formats
    OUT=~/Developer/Loynara-runs/company/cto/snowball-video npm run render -- pizzeria # one variant

`render.sh` writes `loynara-snowball-<variant>-<format>.mp4` (H.264, 30 fps). MP4s stay out of git.
The first render downloads a headless Chrome.
