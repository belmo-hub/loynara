import { eq } from "drizzle-orm";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { Viewport } from "next";
import type { ReactNode } from "react";
import type { OwnerRole } from "@/components/owner/nav";
import { OwnerProvider } from "@/components/owner/owner-context";
import { OwnerShell } from "@/components/owner/owner-shell";
import { VerifyEmailNotice } from "@/components/owner/verify-email-notice";
import { db } from "@/db";
import { staffRoles } from "@/db/schema";
import { auth } from "@/lib/auth";
import { demoEnvironment } from "@/lib/demo-environment";
import { hiddenSurfaces } from "@/lib/pilot-surfaces";
import { onPlateAllowlist } from "@/lib/plates";
import { DemoSwitchNotice } from "@/components/owner/demo-switch-notice";
import "@/components/owner/owner.css";

export const metadata = { title: "Übersicht – Loynara" };

// Read per request: which surfaces exist follows the live deployment (see lib/pilot-surfaces), not the build.
export const dynamic = "force-dynamic";

// The owner's phone top bar is --color-raised, so the browser bar continues it (Design 36c).
export const viewport: Viewport = {
  themeColor: [{ media: "(prefers-color-scheme: light)", color: "#FFFFFF" }, { media: "(prefers-color-scheme: dark)", color: "#1D2923" }],
  colorScheme: "light dark",
};

// Display only, for the first paint before /api/me answers (ENG-184): every API route still checks the role itself.
// The unconfirmed address is display only too: owner mail checks the account itself when it is sent (ENG-278).
// Null when signed out.
async function viewer(): Promise<{ role?: OwnerRole; unconfirmed?: string; demoOperator?: boolean } | null> {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return null;
  const [staff] = await db.select({ role: staffRoles.role }).from(staffRoles).where(eq(staffRoles.userId, session.user.id)).limit(1);
  return { role: staff?.role as OwnerRole | undefined, unconfirmed: session.user.emailVerified ? undefined : session.user.email,
    // In the demo the operator pitches one shop after another: a way back to the shop list (display only, /operator checks again).
    demoOperator: demoEnvironment() && onPlateAllowlist(session.user.id, process.env) };
}

export default async function MerchantLayout({ children }: { children: ReactNode }) {
  const seen = await viewer().catch(() => ({ role: undefined, unconfirmed: undefined, demoOperator: false }));
  // Signed out: to the sign-in before the shell paints (a failed lookup still renders it and lets /api/me decide).
  if (!seen) redirect("/login");
  const { role, unconfirmed, demoOperator } = seen;
  const notice = demoOperator ? <DemoSwitchNotice /> : unconfirmed && <VerifyEmailNotice email={unconfirmed} />;
  return <div className="owner-app ly-theme-auto"><OwnerProvider hiddenSurfaces={hiddenSurfaces()} role={role}><OwnerShell notice={notice}>{children}</OwnerShell></OwnerProvider></div>;
}
