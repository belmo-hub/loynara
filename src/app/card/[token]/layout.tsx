import type { Metadata } from "next";
import { db } from "@/db";
import { cardScope } from "@/lib/booking/appointments";

/** The card and its booking page share the per-card manifest (Home-Screen install, Web Push on iOS). The tab, bookmark
 *  and home-screen icon name the guest's own card (B-M4); the booking page names itself. */
export async function generateMetadata({ params }: { params: Promise<{ token: string }> }): Promise<Metadata> {
  const { token } = await params;
  const shop = await cardScope(db, token).then(card => card.shopName, () => null);
  return { title: `Deine Karte – ${shop ?? "Loynara"}`, manifest: `/card/${encodeURIComponent(token)}/manifest.webmanifest`, icons: { apple: "/card-icon-192.png" } };
}

export default function CardLayout({ children }: { children: React.ReactNode }) {
  return children;
}
