import type { CSSProperties } from "react";
import { AbsoluteFill, cancelRender, continueRender, delayRender, interpolate, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import { eur } from "./calc";
import { frames, variants, type VariantId } from "./config";
import { color, easeInOut, easeOut, font, layout, weight, type Layout } from "./look";
import { Ball, BrandMark, CardObject, LockPanel, ShopIcon } from "./parts";
import { FADE_IN, FADE_OUT, ROLL, WALK, timeline } from "./timing";

const fontReady = delayRender("Manrope");
new FontFace("Manrope", `url(${staticFile("manrope-latin.woff2")}) format("woff2")`, { weight: "200 800" })
  .load()
  .then(face => {
    document.fonts.add(face);
    continueRender(fontReady);
  })
  .catch(cancelRender);

const clamp = { extrapolateLeft: "clamp", extrapolateRight: "clamp" } as const;

/** 0 → 1 over [at, at+inF], 1 → 0 over [out, out+outF]. */
const fade = (f: number, at: number, out: number, inF = FADE_IN, outF = FADE_OUT) =>
  Math.min(interpolate(f, [at, at + inF], [0, 1], { ...clamp, easing: easeOut }), interpolate(f, [out, out + outF], [1, 0], clamp));
/** Rises in from below, leaves upward: texts swapped in place read as one roll. */
const shift = (f: number, at: number, out: number) =>
  interpolate(f, [at, at + FADE_IN], [24, 0], { ...clamp, easing: easeOut }) - interpolate(f, [out, out + FADE_OUT], [0, 24], clamp);

/** Everything that depends on the variant: its timeline, which dots walk in, and the counter. */
function prepare(id: VariantId) {
  const numbers = variants[id].numbers;
  const t = timeline(variants[id]);
  const { s2, s3, s4, s5, s6 } = t.starts;
  const line = Object.fromEntries(t.lines.map(l => [l.id, l]));

  const Text = ({ id, f, style }: { id: string; f: number; style: CSSProperties }) => {
    const l = line[id];
    const o = fade(f, l.at, l.out);
    if (o <= 0) return null;
    return <div style={{ position: "absolute", opacity: o, transform: `translateY(${shift(f, l.at, l.out)}px)`, textWrap: "balance", ...style }}>{l.text}</div>;
  };

  // Dots: one per cardholder of the last month, placed on a sunflower spiral so every month adds an outer ring.
  const lastRow = t.rows[t.rows.length - 1];
  const golden = Math.PI * (3 - Math.sqrt(5));
  const dotPos = (i: number, L: Layout) => {
    const { cx, cy, r, rIn } = L.field;
    const rr = Math.sqrt(rIn * rIn + ((r * r - rIn * rIn) * (i + 0.5)) / lastRow.cardholders);
    return { x: cx + rr * Math.cos(i * golden - Math.PI / 2), y: cy + rr * Math.sin(i * golden - Math.PI / 2) };
  };
  const monthStart = (month: number) => (month === 1 ? s2 + 12 : s4 + (month - 2) * frames.monthFrames);
  const dotArrives = (i: number) => monthStart(Math.floor(i / numbers.newPerMonth) + 1) + (i % numbers.newPerMonth);

  // Which dots walk in for each message: spread evenly over the cardholders of that month.
  const trips = new Map<number, number[]>();
  for (const v of t.visits) {
    const holders = t.rows[v.month - 1].cardholders;
    for (let j = 0; j < v.count; j++) {
      const i = (Math.floor((j * holders) / v.count) + v.message * Math.floor(holders / (2 * v.count)) + v.month * 7) % holders;
      trips.set(i, [...(trips.get(i) ?? []), v.at]);
    }
  }
  const revenueAt = (f: number) =>
    t.visits.reduce((sum, v) => sum + v.count * numbers.receiptEur * interpolate(f, [v.at + WALK - 4, v.at + WALK - 4 + ROLL], [0, 1], { ...clamp, easing: easeOut }), 0);

  const Dots = ({ f, L, o }: { f: number; L: Layout; o: number }) => {
    const { cx, cy, dot } = L.field;
    const out = [];
    for (let i = 0; i < lastRow.cardholders; i++) {
      const a = dotArrives(i);
      if (f < a) continue;
      const home = dotPos(i, L);
      let x = home.x, y = home.y, scale = interpolate(f, [a, a + 14], [0.3, 1], { ...clamp, easing: easeOut }), alpha = interpolate(f, [a, a + 10], [0, 1], clamp), fill = color.inkFaint;
      const start = (trips.get(i) ?? []).find(s => f >= s && f < s + WALK + 26);
      if (start !== undefined) {
        const p = f - start;
        fill = p < WALK ? color.stamp : color.inkFaint;
        const m = interpolate(p, [8, WALK], [0, 1], { ...clamp, easing: easeInOut });
        x = home.x + (cx - home.x) * m;
        y = home.y + (cy - home.y) * m;
        scale = interpolate(p, [0, 8, WALK], [1, 1.3, 0.7], clamp);
        alpha = interpolate(p, [WALK - 8, WALK, WALK + 12, WALK + 26], [1, 0, 0, 1], clamp);
      }
      out.push(<div key={i} style={{ position: "absolute", left: x - dot / 2, top: y - dot / 2, width: dot, height: dot, borderRadius: "50%", background: fill, opacity: alpha, transform: `scale(${scale})` }} />);
    }
    return <div style={{ position: "absolute", inset: 0, opacity: o }}>{out}</div>;
  };

  const Snowball3 = ({ f, L }: { f: number; L: Layout }) => {
    const o = fade(f, s4 - 5, s5 - 5, 15, 15);
    if (o <= 0) return null;
    const base = L.portrait ? 34 : 32;
    const radius = (c: number) => base * Math.sqrt(c / t.rows[0].cardholders);
    const keys = t.rows.slice(1).flatMap(row => [monthStart(row.month), monthStart(row.month) + 30]);
    const radii = t.rows.slice(1).flatMap(row => [radius(row.cardholders - numbers.newPerMonth), radius(row.cardholders)]);
    const r = interpolate(f, keys, radii, { ...clamp, easing: easeInOut });
    const { x0, x1, y } = L.track;
    const x = interpolate(f, [s4, s5], [x0 + base, x1 - radius(lastRow.cardholders)], { ...clamp, easing: easeInOut });
    return (
      <div style={{ position: "absolute", inset: 0, opacity: o }}>
        <div style={{ position: "absolute", left: x0 - 20, width: x1 - x0 + 40, top: y, height: 4, borderRadius: 2, background: color.line }} />
        <div style={{ position: "absolute", left: x - r, top: y - 2 * r }}>
          <Ball r={r} turn={((x - x0) / base) * 57.3} />
        </div>
      </div>
    );
  };
  return { t, line, Text, Dots, Snowball3, revenueAt, s2, s3, s4, s5, s6 };
}
const prepared = new Map<VariantId, ReturnType<typeof prepare>>();
const forVariant = (id: VariantId) => prepared.get(id) ?? prepared.set(id, prepare(id)).get(id)!;

export const Snowball = ({ variant }: { variant: VariantId }) => {
  const { t, line, Text, Dots, Snowball3, revenueAt, s2, s3, s4, s5, s6 } = forVariant(variant);
  const f = useCurrentFrame();
  const { width, height } = useVideoConfig();
  const L = layout(width, height);
  const S = L.size;
  const T = L.text;
  const stage = fade(f, s2 + 10, s5 - 5, 15, 15); // after the hook has gone
  const heavy: CSSProperties = { fontWeight: weight.heavy, letterSpacing: "-0.025em", lineHeight: 1.12, color: color.ink };
  const muted: CSSProperties = { fontWeight: weight.label, lineHeight: 1.25, color: color.inkMuted };
  const col = (top: number, extra: CSSProperties = {}): CSSProperties => ({ left: T.left, top: T.top + top, width: T.width, ...extra });

  const notes = t.notes
    .map(n => ({ id: n.id, sender: n.sender, text: n.text, opacity: fade(f, n.at, n.out), y: interpolate(f, [n.at, n.at + FADE_IN], [-36, 0], { ...clamp, easing: easeOut }) }))
    .filter(n => n.opacity > 0);
  const lock = fade(f, s3, s5 - 5, 15, 15);
  const card = fade(f, s2 + 20, s3, 15, 15);

  const counter = line["counter-label"];
  const counterO = fade(f, counter.at, counter.out);
  const growth = interpolate(f, [s5 + 12, s5 + 36], [0, 1], { ...clamp, easing: easeInOut });
  const B = L.bars;
  const barsO = fade(f, s5 + 10, s6 - 5, 10, 15); // after the stage has gone
  const valueSize = L.portrait ? 132 : 124;
  const bar = (i: number, value: number, fill: string, valueId: string, labelId: string) => {
    const h = (B.maxH * value) / Math.max(t.totalRevenue, t.totalCost);
    const top = B.base - h * growth;
    return (
      <>
        <div style={{ position: "absolute", left: B.centers[i] - B.w / 2, width: B.w, top, height: B.base - top, borderRadius: "24px 24px 0 0", background: fill }} />
        <Text id={valueId} f={f} style={{ ...heavy, fontSize: valueSize, fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap", left: B.centers[i] - B.caption, width: B.caption * 2, textAlign: "center", top: B.base - h - valueSize * 1.25 }} />
        <Text id={labelId} f={f} style={{ ...muted, fontSize: S.small, left: B.centers[i] - B.caption / 2, width: B.caption, textAlign: "center", top: B.base + 28 }} />
      </>
    );
  };

  const tag = fade(f, line.tag.at, line.tag.out);
  const end = fade(f, s6 + 10, t.total + 1, 20);

  return (
    <AbsoluteFill style={{ background: color.bg, fontFamily: font, color: color.ink }}>
      {/* 1 Hook */}
      <AbsoluteFill style={{ alignItems: "center", justifyContent: "center" }}>
        <Text id="hook" f={f} style={{ ...heavy, position: "static", fontSize: S.headline * (L.portrait ? 1 : 1.05), width: L.hook.width, textAlign: "center" }} />
      </AbsoluteFill>

      {/* Stage: shop and cardholders, scenes 2 to 4 */}
      {stage > 0 ? (
        <>
          <div style={{ position: "absolute", left: L.field.cx - L.shop.w / 2, top: L.field.cy - L.shop.h / 2, opacity: stage }}>
            <ShopIcon w={L.shop.w} h={L.shop.h} name={t.shopName} />
          </div>
          <Dots f={f} L={L} o={stage} />
        </>
      ) : null}
      {card > 0 ? (
        <div style={{ position: "absolute", top: L.zone.top, left: L.zone.cx - 310, opacity: card, transform: `translateY(${(1 - card) * 20}px)` }}>
          <CardObject w={620} name={t.shopName} />
        </div>
      ) : null}
      {lock > 0 ? (
        <div style={{ position: "absolute", top: L.zone.top, left: L.zone.cx - L.zone.w / 2, opacity: lock }}>
          <LockPanel w={L.zone.w} notes={notes} noteSize={S.note} />
        </div>
      ) : null}
      <Snowball3 f={f} L={L} />

      {/* 2 Month 1 */}
      <Text id="m1-title" f={f} style={{ ...heavy, fontSize: S.headline, ...col(0) }} />
      <Text id="m1-sub" f={f} style={{ ...muted, fontSize: S.line * 0.9, ...col(L.portrait ? 250 : 230) }} />

      {/* 3 The message */}
      <Text id="m1-share" f={f} style={{ ...heavy, fontSize: S.line, ...col(0) }} />
      <Text id="m1-sum" f={f} style={{ ...heavy, fontSize: S.line, color: color.accentText, ...col(L.portrait ? 200 : 190) }} />

      {/* 4 The snowball */}
      {t.rows.slice(1).map(row => (
        <div key={row.month}>
          <Text id={`month-${row.month}`} f={f} style={{ fontSize: S.kicker, fontWeight: weight.strong, color: color.accentText, ...col(0) }} />
          <Text id={`people-${row.month}`} f={f} style={{ ...heavy, fontSize: S.line, ...col(70) }} />
          <Text id={`this-${row.month}`} f={f} style={{ ...muted, fontSize: S.small, fontVariantNumeric: "tabular-nums", ...col(L.portrait ? 490 : 480) }} />
        </div>
      ))}
      {counterO > 0 ? (
        <>
          <div style={{ position: "absolute", opacity: counterO, ...muted, fontSize: S.small, ...col(L.portrait ? 236 : 230) }}>{counter.text}</div>
          <div style={{ position: "absolute", opacity: counterO, ...heavy, lineHeight: 1, fontSize: S.value, fontVariantNumeric: "tabular-nums", ...col(L.portrait ? 300 : 296) }}>{eur(Math.round(revenueAt(f)))}</div>
        </>
      ) : null}

      {/* 5 The result */}
      {barsO > 0 ? (
        <div style={{ position: "absolute", inset: 0, opacity: barsO }}>
          <div style={{ position: "absolute", left: B.centers[0] - B.w / 2 - 40, width: B.centers[1] - B.centers[0] + B.w + 80, top: B.base, height: 4, background: color.lineStrong }} />
          {bar(0, t.totalRevenue, color.stamp, "bar-revenue-value", "bar-revenue")}
          {bar(1, t.totalCost, color.action, "bar-cost-value", "bar-cost")}
        </div>
      ) : null}
      <Text id="few" f={f} style={{ ...heavy, fontSize: S.line, left: L.after.left, top: L.after.top, width: L.after.width }} />
      <Text id="assumption" f={f} style={{ ...muted, fontSize: S.small, left: L.after.left, top: L.after.top + (L.portrait ? 190 : 180), width: L.after.width }} />
      <Text id="grows" f={f} style={{ ...heavy, fontSize: S.line, left: L.after.left, top: L.after.top, width: L.after.width }} />

      {/* 6 End card */}
      {end > 0 ? (
        <AbsoluteFill style={{ opacity: end, alignItems: "center", justifyContent: "center", gap: L.portrait ? 72 : 48, paddingBottom: L.portrait ? 160 : 120 }}>
          <BrandMark size={L.portrait ? 150 : 128} />
        </AbsoluteFill>
      ) : null}
      <Text id="claim" f={f} style={{ ...heavy, fontSize: S.headline, left: 0, right: 0, textAlign: "center", top: height / 2 + (L.portrait ? 40 : 50) }} />
      <Text id="footnote" f={f} style={{ ...muted, fontSize: 48, left: (width - (L.portrait ? 900 : 1500)) / 2, width: L.portrait ? 900 : 1500, textAlign: "center", bottom: L.portrait ? 120 : 80 }} />

      {/* Every number on screen is an example: the label stays from scene 2 to 5. */}
      {tag > 0 ? (
        <div style={{ position: "absolute", ...L.tag, opacity: tag, padding: "8px 26px", borderRadius: 999, border: `3px solid ${color.lineStrong}`, fontSize: 44, fontWeight: weight.strong, color: color.inkMuted }}>{line.tag.text}</div>
      ) : null}
    </AbsoluteFill>
  );
};
