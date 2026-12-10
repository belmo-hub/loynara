import { cache } from "react";
import type { Metadata } from "next";
import { JoinClient } from "@/components/join-client";
import { ProgrammeEnded } from "@/components/customer/programme-ended";
import { experienceFlag } from "@/lib/experience-flags";
import { publicShop } from "@/lib/product";
import { programmeEnded } from "@/lib/programme-end";
import { AWAITS_ABO, joinAwaitsAbo } from "@/lib/billing";
import { AuthShell } from "@/components/ui/auth-shell";
import { SystemState } from "@/components/ui/system-state";

const shopOf = cache(publicShop);

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  return { title: `Karte erstellen – ${(await shopOf((await params).slug))?.name ?? "Loynara"}` };
}

export default async function JoinPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  if (await programmeEnded({ slug })) return <ProgrammeEnded />;
  if (await joinAwaitsAbo(slug)) return <AuthShell><SystemState title={AWAITS_ABO.title}>{AWAITS_ABO.text}</SystemState></AuthShell>;
  // ENG-205: the flag is read here, on the server; off means today's page.
  return <JoinClient slug={slug} firstTap={experienceFlag("FIRST_TAP_HOOK_ENABLED")} shop={await shopOf(slug) ?? undefined} />;
}
