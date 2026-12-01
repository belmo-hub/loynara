import { Easing } from "remotion";

/** Values from DESIGN.md / src/styles/tokens.css (light theme) and the BrandMark drawing. */
export const color = {
  bg: "#EEF0EF",
  surface: "#FFFFFF",
  ink: "#17291F",
  inkMuted: "#58645C",
  inkFaint: "#76827A",
  line: "#DCE0D6",
  lineStrong: "#7A867D",
  action: "#245D47",
  actionDeep: "#19412F", // --merchant-deep for the example colour: 30 % toward black
  accentText: "#9E4B2D",
  stamp: "#E9895F",
  board: "#143D2E",
  onBoard: "#FFFFFF",
  onBoardMuted: "#B9E2CA",
  markTile: "#16473F",
  markStroke: "#F5EFDF",
  markDot: "#F2A078",
};

export const font = "Manrope, system-ui, sans-serif";
export const weight = { body: 400, label: 650, strong: 720, heavy: 800 };
export const easeOut = Easing.bezier(0.23, 1, 0.32, 1);
export const easeInOut = Easing.bezier(0.77, 0, 0.175, 1);

/** Where things sit, per format, in px of the frame. Text sizes are for a 1080-wide (or 1080-high) frame; nothing under 44. */
export function layout(width: number, height: number) {
  const portrait = height > width;
  return portrait
    ? {
        portrait,
        tag: { left: 72, top: 56 } as { left?: number; right?: number; top: number },
        zone: { cx: 540, top: 140, w: 840 },
        field: { cx: 540, cy: 850, r: 280, rIn: 205, dot: 22 },
        shop: { w: 320, h: 196 },
        track: { x0: 150, x1: 930, y: 1230 },
        text: { left: 80, top: 1300, width: 920 },
        hook: { width: 920 },
        bars: { base: 1080, maxH: 620, centers: [300, 780], w: 260, caption: 440 },
        after: { left: 80, top: 1330, width: 920 },
        size: { headline: 96, line: 68, kicker: 56, value: 168, small: 52, note: 50 },
      }
    : {
        portrait,
        tag: { right: 72, top: 48 } as { left?: number; right?: number; top: number },
        zone: { cx: 520, top: 40, w: 820 },
        field: { cx: 520, cy: 765, r: 285, rIn: 200, dot: 20 },
        shop: { w: 320, h: 184 },
        track: { x0: 1120, x1: 1800, y: 1000 },
        text: { left: 1080, top: 150, width: 780 },
        hook: { width: 1500 },
        bars: { base: 820, maxH: 520, centers: [290, 750], w: 220, caption: 400 },
        after: { left: 1080, top: 380, width: 780 },
        size: { headline: 84, line: 64, kicker: 52, value: 160, small: 52, note: 48 },
      };
}
export type Layout = ReturnType<typeof layout>;
