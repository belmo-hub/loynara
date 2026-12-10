import { Gift } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import type { PublicProgram } from "@/components/client-api";
import { PointsLadder } from "@/components/ui/points-ladder";
import { StampGrid } from "@/components/ui/stamp-grid";
import { HEAD_START_DRAFT } from "@/lib/card-extras";
import { withUnit } from "@/lib/units";
import first from "./first-page.module.css";

/**
 * The card on the first page (ENG-205, block 2), and the same card in the owner's „So sieht es der Gast“ preview
 * (ENG-207). `promised` places are rings at full ink, never a fill; `filled` is only what the server booked, and it
 * lands once. A points card promises in its footer alone: the track stays at 0.
 */
export function FirstCard({ program, label, promised = 0, filled = 0, created = false, bonus = false, foot = true, lead, more = [], children }: {
  program: Pick<PublicProgram, "programType" | "rewardTitle" | "rewardCost" | "rewards">; /** The guest's page names the card; the owner's preview has its own label. */ label?: string; promised?: number; filled?: number;
  /** The server has created the card: its ground presses once. */ created?: boolean; /** The footer ends with „· Startbonus“. */ bonus?: boolean;
  /** Off where the page already names the reward above the card (DESIGN.md C-R4); the owner's preview keeps it. */ foot?: boolean;
  /** The guest's page: the nearest reward, the one the card counts toward. */ lead?: { title: string; cost: number };
  /** The guest's page: what is left with the Startbonus. */ children?: ReactNode;
  /** The guest's page: the shop's other rewards, one quiet line each, after the nearest. */ more?: Array<{ title: string; cost: number }>;
}) {
  const points = program.programType === "points", note = promised > 0 ? HEAD_START_DRAFT.spoken(promised) : undefined;
  return <section className={`join-hero ${first.card}`} aria-label={label} data-created={created || undefined} data-promised={(!points && Math.min(promised, 2)) || undefined}>
    {points && lead
      ? <GoalBar lead={lead} promised={promised} filled={filled} note={note} />
      : points ? <PointsLadder balance={filled} landedFrom={filled > 0 ? 0 : undefined} rewards={(program.rewards?.length ? program.rewards : [{ title: program.rewardTitle, cost: program.rewardCost }]).map(item => ({ title: item.title, cost: item.cost }))} locale="de" note={note} className={first.ladder} />
      : <StampGrid earned={filled} landed={filled > 0 ? filled : undefined} landedCount={filled || 1} total={lead?.cost ?? program.rewardCost} locale="de" reward={<Gift size={22} />} className={first.stamps} note={note} />}
    {foot && <p className={`join-reward ${first.foot}`}><Gift size={20} aria-hidden="true" /><span><strong>{program.rewardTitle}</strong> für {withUnit(program.rewardCost, program.programType, "de")}{bonus && <span className={first.bonus}> · Startbonus</span>}</span></p>}
    {children}
    {more.length > 0 && <ul className={first.more} aria-label="Weitere Prämien">{more.map(item => <li key={`${item.cost}-${item.title}`}>Oder bei {withUnit(item.cost, program.programType, "de", "dat")}: {item.title}</li>)}</ul>}
  </section>;
}

/**
 * The guest's points card toward one reward (9 Dec): a truthful scale to the nearest reward, its name and cost above the
 * end, and the Startbonus as an outlined stretch until the server books it (ENG-207: never a fill before that).
 */
function GoalBar({ lead, promised, filled, note }: { lead: { title: string; cost: number }; promised: number; filled: number; note?: string }) {
  const share = (n: number) => Math.min(n, lead.cost) / lead.cost;
  return <div className={first.goalBar} role="img" aria-label={`${filled} von ${withUnit(lead.cost, "points", "de", "dat")}${note ? `, ${note}` : ""}`}>
    <p aria-hidden="true"><span>{promised > 0 ? `+${promised}` : withUnit(filled, "points", "de")}</span><span>{lead.cost}</span></p>
    <span className={first.goalTrack} aria-hidden="true">
      <span className={first.goalFill} style={{ "--to": share(filled) } as CSSProperties} />
      {promised > 0 && <span className={first.goalPromise} style={{ "--to": share(promised) } as CSSProperties} />}
    </span>
  </div>;
}
