import Link from "next/link";
import type { ReactNode } from "react";
import { ChevronLeft } from "lucide-react";
import mix from "./mix.module.css";

/** The screen's one back link (DESIGN.md › Actions, kind 3), the guest and auth twin of the owner's `.ow-back`: a link, or a
 *  button when the page walks its own history (the booking steps). */
export function BackLink({ href, onClick, children }: { href?: string; onClick?: () => void; children: ReactNode }) {
  const inside = <><ChevronLeft aria-hidden="true" />{children}</>;
  return href ? <Link href={href} className={mix.back} data-back="">{inside}</Link> : <button type="button" className={mix.back} data-back="" onClick={onClick}>{inside}</button>;
}
