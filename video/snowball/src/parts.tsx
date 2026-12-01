import type { CSSProperties } from "react";
import { color, weight } from "./look";

/** The Loynara mark (src/components/ui/brand-mark.tsx) with the word beside it. */
export const BrandMark = ({ size }: { size: number }) => (
  <div style={{ display: "flex", alignItems: "center", gap: size * 0.3 }}>
    <svg width={size} height={size} viewBox="0 0 64 64">
      <rect width="64" height="64" rx="17" fill={color.markTile} />
      <path d="M17 16v33h30" fill="none" stroke={color.markStroke} strokeWidth="8" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="45" cy="21" r="6" fill={color.markDot} />
    </svg>
    <span style={{ fontSize: size * 0.62, fontWeight: weight.heavy, letterSpacing: "-0.025em", color: color.ink }}>Loynara</span>
  </div>
);

/** The shop: green tile, a plain storefront and the variant's shop name (two lines for long names). */
export const ShopIcon = ({ w, h, name }: { w: number; h: number; name: string }) => (
  <div style={{ width: w, height: h, borderRadius: 36, background: color.action, color: color.onBoard, display: "grid", placeItems: "center", alignContent: "center", gap: 10, boxShadow: "0 24px 40px -28px rgba(15, 45, 33, .6)" }}>
    <svg width={h * 0.34} height={h * 0.34} viewBox="0 0 48 48" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinejoin="round" strokeLinecap="round">
      <path d="M6 18 9 7h30l3 11" />
      <path d="M6 18c0 3 2.5 5 6 5s6-2 6-5c0 3 2.5 5 6 5s6-2 6-5c0 3 2.5 5 6 5s6-2 6-5" />
      <path d="M9 23v18h30V23" />
      <path d="M20 41V30h8v11" />
    </svg>
    <span style={{ fontSize: 44, fontWeight: weight.strong, lineHeight: 1.05, textAlign: "center", padding: "0 20px", textWrap: "balance" }}>{name}</span>
  </div>
);

const stampTurn = [-6, 4, -2, 7, -4];

/** The customer card object (card-face + stamp-grid styles): merchant gradient, pressed coral stamps, dashed empty rings. */
export const CardObject = ({ w, name, earned = 7, slots = 10 }: { w: number; name: string; earned?: number; slots?: number }) => {
  const slot = 80;
  return (
    <div style={{ width: w, boxSizing: "border-box", padding: 32, borderRadius: 40, color: color.onBoard, background: `linear-gradient(155deg, ${color.action}, ${color.actionDeep} 85%)`, boxShadow: "0 30px 50px -30px rgba(15, 45, 33, .7)", display: "grid", gap: 22 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 20 }}>
        <div style={{ width: 64, height: 64, borderRadius: 16, background: "rgba(255,255,255,.16)", display: "grid", placeItems: "center", fontSize: 40, fontWeight: weight.heavy }}>{name.split(" ").pop()![0]}</div>
        <span style={{ fontSize: 48, fontWeight: weight.heavy, letterSpacing: "-0.02em" }}>{name}</span>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: `repeat(5, ${slot}px)`, justifyContent: "space-between", rowGap: 18 }}>
        {Array.from({ length: slots }, (_, i) => {
          const base: CSSProperties = { width: slot, height: slot, borderRadius: "50%", boxSizing: "border-box", display: "grid", placeItems: "center" };
          if (i < earned)
            return (
              <div key={i} style={{ ...base, background: color.stamp, borderRadius: "47% 53% 50% 50% / 52% 48% 52% 48%", transform: `rotate(${stampTurn[i % stampTurn.length]}deg)` }}>
                <svg width={slot * 0.42} height={slot * 0.42} viewBox="0 0 24 24" fill="none" stroke={color.ink} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5" /></svg>
              </div>
            );
          const goal = i === slots - 1;
          return (
            <div key={i} style={{ ...base, border: goal ? `3px solid ${color.onBoard}` : "3px dashed rgba(255,255,255,.45)" }}>
              {goal ? <svg width={slot * 0.44} height={slot * 0.44} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinejoin="round"><path d="M4 10h16v10H4zM3 7h18v3H3zM12 7v13M12 7c-2-4-6-3-5 0M12 7c2-4 6-3 5 0" /></svg> : null}
            </div>
          );
        })}
      </div>
      <span style={{ fontSize: 44, fontWeight: weight.strong, color: color.onBoardMuted }}>Noch {slots - earned} Stempel</span>
    </div>
  );
};

export type Note = { id: string; sender: string; text: string; opacity: number; y: number };

/** The lock screen as the owner's message page draws it (owner.css .ow-lock): dark ground, light clock, one note. */
export const LockPanel = ({ w, notes, noteSize }: { w: number; notes: Note[]; noteSize: number }) => (
  <div style={{ width: w, boxSizing: "border-box", padding: "28px 32px 32px", borderRadius: 48, background: color.board, color: color.onBoard, display: "grid", gap: 20 }}>
    <span style={{ justifySelf: "center", fontSize: 88, fontWeight: 300, lineHeight: 1, letterSpacing: "-0.02em" }}>9:41</span>
    <div style={{ display: "grid" }}>
      {notes.map(n => (
        <div key={n.id} style={{ gridArea: "1 / 1", opacity: n.opacity, transform: `translateY(${n.y}px)`, padding: 28, borderRadius: 32, background: "rgba(255,255,255,.16)", display: "grid", gap: 10 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 18 }}>
            <div style={{ width: 56, height: 56, flex: "none", borderRadius: 14, background: color.onBoard, color: color.board, display: "grid", placeItems: "center", fontSize: 34, fontWeight: weight.heavy }}>{n.sender.split(" ").pop()![0]}</div>
            <b style={{ fontSize: 44, fontWeight: weight.strong, flex: 1 }}>{n.sender}</b>
            <span style={{ fontSize: 44, fontWeight: weight.label, color: color.onBoardMuted }}>jetzt</span>
          </div>
          <p style={{ margin: 0, fontSize: noteSize, lineHeight: 1.22, textWrap: "pretty" }}>{n.text}</p>
        </div>
      ))}
    </div>
  </div>
);

/** An off-white ball with a soft ink shadow; one seam shows it turning. */
export const Ball = ({ r, turn }: { r: number; turn: number }) => (
  <svg width={r * 2} height={r * 2} viewBox="-50 -50 100 100" style={{ overflow: "visible", filter: "drop-shadow(0 10px 12px rgba(23,41,31,.22))" }}>
    <defs>
      <radialGradient id="snow" cx="35%" cy="30%" r="75%">
        <stop offset="0" stopColor="#FFFDF8" />
        <stop offset="1" stopColor="#E2DACA" />
      </radialGradient>
    </defs>
    <circle r="48" fill="url(#snow)" stroke="rgba(23,41,31,.22)" strokeWidth="2" />
    <g transform={`rotate(${turn})`} fill="none" stroke="rgba(23,41,31,.16)" strokeWidth="2.5" strokeLinecap="round">
      <path d="M-44 -12c18 10 30-14 50-2s24 18 34 12" />
    </g>
  </svg>
);
