"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { apiJson, postJson } from "./client-api";
import { Button } from "./ui/button";
import { TextField } from "./ui/field";
import { mixStyles as mix } from "./ui/mix";
import { Sheet } from "./ui/sheet";
import styles from "./card-name.module.css";

// The optional first name (founder, 10 Dec 2026; Design's placement and Legal's line, 10 Dec): asked once after the first
// stamp, inline under the card; changed or deleted in the „Dein Name“ sheet. The server keeps the answer (lib/guest-name).

const MAX = 40;
type Answer = { firstName: string | null };
const failed = (cause: unknown) => cause instanceof Error ? cause.message : "Das hat nicht geklappt. Versuche es noch einmal.";

function useNameApi(token: string, onAnswered: (firstName: string | null) => void) {
  const url = `/api/card/${encodeURIComponent(token)}/name`;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function send(request: () => Promise<Answer>) {
    setBusy(true); setError("");
    try { onAnswered((await request()).firstName); return true; }
    catch (cause) { setError(failed(cause)); return false; }
    finally { setBusy(false); }
  }
  return {
    busy, error,
    save: (firstName: string) => send(() => postJson<Answer>(url, { firstName })),
    skip: () => send(() => postJson<Answer>(url, { skip: true })),
    remove: () => send(() => apiJson<Answer>(url, { method: "DELETE" })),
  };
}

/** The field with Legal's line under it: the line shows whenever the field does (Legal's condition 4). */
function NameField({ id, text, value, onChange, error }: { id: string; text: string; value: string; onChange: (value: string) => void; error: string }) {
  return <TextField id={id} label="Vorname" value={value} onChange={event => onChange(event.target.value)} autoComplete="given-name" enterKeyHint="done" maxLength={MAX}
    hint={<>{text} <Link href="/datenschutz#vorname" target="_blank">Datenschutz</Link></>} error={error || undefined} />;
}

/** The one-time question under the card. No autofocus: the keyboard would cover the stamp moment (Design). */
export function NameAsk({ token, text, onAnswered }: { token: string; text: string; onAnswered: (firstName: string | null) => void }) {
  const [value, setValue] = useState("");
  const api = useNameApi(token, onAnswered);
  const submit = (event: FormEvent) => { event.preventDefault(); if (!api.busy) void api.save(value); };
  return <section className={`${mix.panel} ${mix.pad}`} aria-labelledby="name-ask-title">
    <h2 id="name-ask-title" className={styles.title}>Wie dürfen wir dich nennen?</h2>
    <form className={styles.form} onSubmit={submit} noValidate>
      <NameField id="name-ask-field" text={text} value={value} onChange={setValue} error={api.error} />
      <Button type="submit" block loading={api.busy}>Speichern</Button>
      <Button variant="quiet" size="sm" disabled={api.busy} onClick={() => void api.skip()}>Später</Button>
    </form>
  </section>;
}

/** „Dein Name“: change or delete. „Namen löschen“ only while a name is stored, without a confirm step (Design). */
export function NameSheet({ token, text, firstName, open, onClose, onAnswered }: { token: string; text: string; firstName: string | null; open: boolean; onClose: () => void; onAnswered: (firstName: string | null) => void }) {
  const [value, setValue] = useState(firstName ?? "");
  const [wasOpen, setWasOpen] = useState(open);
  // Prefilled each time the sheet opens.
  if (open !== wasOpen) { setWasOpen(open); if (open) setValue(firstName ?? ""); }
  const api = useNameApi(token, onAnswered);
  const submit = async (event: FormEvent) => { event.preventDefault(); if (!api.busy && await api.save(value)) onClose(); };
  return <Sheet open={open} onClose={onClose} title="Dein Name">
    <form className={styles.form} onSubmit={event => void submit(event)} noValidate>
      <NameField id="name-sheet-field" text={text} value={value} onChange={setValue} error={api.error} />
      <Button type="submit" block loading={api.busy}>Speichern</Button>
      {firstName ? <Button variant="quiet" size="sm" disabled={api.busy} onClick={async () => { if (await api.remove()) onClose(); }}>Namen löschen</Button> : null}
    </form>
  </Sheet>;
}
