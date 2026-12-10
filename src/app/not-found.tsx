import Link from "next/link";
import { AuthShell } from "@/components/ui/auth-shell";
import { buttonClassName } from "@/components/ui/button";
import { SystemState } from "@/components/ui/system-state";

export const metadata = { title: "Seite nicht gefunden – Loynara" };

// Most people who reach a dead link are guests with an old card link, so the first way out is finding the card again.
export default function NotFound() {
  return <AuthShell>
    <SystemState title="Diese Seite gibt es nicht."
      actions={<Link href="/recover" className={buttonClassName()}>Karte wiederfinden</Link>}
      more={<Link href="/login" className={buttonClassName({ variant: "quiet" })}>Anmeldung für Geschäfte</Link>}>
      Prüf den Link auf Tippfehler. Suchst du deine Treuekarte? Mit deiner E-Mail-Adresse findest du sie wieder.
    </SystemState>
  </AuthShell>;
}
