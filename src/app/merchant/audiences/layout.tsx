import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { surfaceHidden } from "@/lib/pilot-surfaces";

export const metadata = { title: "Zielgruppen – Loynara" };

// Read per request: whether this surface exists follows the live deployment, not the build (see lib/pilot-surfaces).
export const dynamic = "force-dynamic";

export default function AudiencesLayout({ children }: { children: ReactNode }) {
  if (surfaceHidden("audiences")) notFound();
  return children;
}
