# Snowball pitch video

A 44-second example calculation for shop owners ("Was bringt Ihnen eine digitale Stempelkarte nach 6 Monaten?"),
in 1080 × 1920 (phone) and 1920 × 1080. Separate from the app: own dependencies, excluded from the root
tsconfig, lint and Docker build context.

## Change the numbers or texts

Every input lives in `src/config.ts`: new cardholders per month, months, messages per month, return share, receipt,
price, the example Wallet messages and the scene lengths. Every number on screen comes from `src/calc.ts`; texts and
their timing come from `src/timing.ts`. After a change:

    npm ci
    npm test          # numbers, reading times, no "!", counter settles inside each month

The test pins the default numbers (20 … 120 cardholders, 672 € against 294 €); update its expectations when the
defaults change on purpose.

## Preview and render

    npm run studio                                   # live preview in the browser
    OUT=~/Developer/Loynara-runs/company/cto/snowball-video npm run render

`render.sh` writes `loynara-snowball-9x16.mp4` and `loynara-snowball-16x9.mp4` (H.264, 30 fps). MP4s stay out of git.
The first render downloads a headless Chrome.
