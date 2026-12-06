"use client";

import { useEffect, useRef, useState } from "react";
import { AuthShell } from "@/components/ui/auth-shell";
import { PageHeader } from "@/components/ui/page-header";

// C-M7: the confirmation mail links here with the token in the fragment, which only the browser sees. The page posts it
// and goes on to the sign-in page, which says whether it worked (ENG-341), as the older query link did. location.replace
// drops the entry with the token from the history; without a connection it stays, so reloading tries again.
// Our refusal says { error: CODE }; a refused origin or the peer limit answers { code } (respondError).
const errorCode = (body: { code?: unknown; error?: unknown }) => typeof body.code === "string" ? body.code : typeof body.error === "string" ? body.error : "INVALID_TOKEN";

export default function ConfirmAccountPage() {
  const started = useRef(false);
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const token = new URLSearchParams(window.location.hash.slice(1)).get("token") ?? "";
    const done = (error?: string) => window.location.replace(`/login?verified=1${error ? `&error=${encodeURIComponent(error)}` : ""}`);
    if (!token) { done("INVALID_TOKEN"); return; }
    fetch("/api/account/verify-email", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token }) })
      .then(async response => response.ok ? done() : done(errorCode(await response.json().catch(() => ({})))))
      .catch(() => setOffline(true));
  }, []);
  return <AuthShell><div role="status">{offline
    ? <PageHeader title="Keine Verbindung." description="Prüf dein Internet und lade die Seite neu. Der Link gilt eine Stunde." />
    : <PageHeader title="E-Mail-Adresse wird bestätigt …" />}</div></AuthShell>;
}
