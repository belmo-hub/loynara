"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AuthShell } from "@/components/ui/auth-shell";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import styles from "@/components/auth/auth.module.css";

// C-M7: the confirmation mail links here with the token in the fragment, which only the browser sees. The page posts it
// and goes on to the sign-in page, which says whether it worked (ENG-341), as the older query link did. location.replace
// drops the entry with the token from the history; until then it stays, so a retry can send it again.
// Our refusal says { error: CODE }; a refused origin or the peer limit answers { code } (respondError).
const errorCode = (body: { code?: unknown; error?: unknown }) => typeof body.code === "string" ? body.code : typeof body.error === "string" ? body.error : "INVALID_TOKEN";
const done = (error?: string) => window.location.replace(`/login?verified=1${error ? `&error=${encodeURIComponent(error)}` : ""}`);

/** Only a refused token (400) is final; no connection, a hang, a 5xx, the peer limit or a refused origin can pass on a retry. */
async function confirm(token: string): Promise<"retry" | undefined> {
  try {
    const response = await fetch("/api/account/verify-email", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token }), signal: AbortSignal.timeout(15_000) });
    if (response.ok) done();
    else if (response.status === 400) done(errorCode(await response.json().catch(() => ({}))));
    else return "retry";
  } catch { return "retry"; }
}

export default function ConfirmAccountPage() {
  const page = useRef<HTMLDivElement>(null);
  const token = useRef<string | null>(null);
  // Counted, not a flag: a second failure must re-render and move focus again (Design, #443; as #442).
  const [failures, setFailures] = useState(0);
  const [busy, setBusy] = useState(true);
  const send = useCallback(() => {
    setBusy(true);
    void confirm(token.current ?? "").then(result => { if (result) { setFailures(count => count + 1); setBusy(false); } });
  }, []);
  useEffect(() => {
    if (token.current !== null) return;
    token.current = new URLSearchParams(window.location.hash.slice(1)).get("token") ?? "";
    if (token.current) send(); else done("INVALID_TOKEN");
  }, [send]);
  // Every failed try is announced: the title takes focus (as on the reset page), also where Safari left it on <body>.
  useEffect(() => { const title = failures > 0 ? page.current?.querySelector("h1") : null; if (title) { title.tabIndex = -1; title.focus(); } }, [failures]);

  if (failures > 0) return <AuthShell>
    <div ref={page} className={styles.page}>
      <PageHeader title="Das hat gerade nicht geklappt." description="Prüfe deine Verbindung und versuche es noch einmal." />
      {/* Reload is hidden in the in-app browsers of Gmail and Outlook on iOS. */}
      <Button block loading={busy} onClick={send}>Noch mal laden</Button>
    </div>
  </AuthShell>;
  return <AuthShell><div role="status"><PageHeader title="E-Mail-Adresse wird bestätigt …" /></div></AuthShell>;
}
