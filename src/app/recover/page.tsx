"use client";

import { useState, type FormEvent } from "react";
import { MailSearch } from "lucide-react";
import { CustomerState } from "@/components/customer/customer-state";
import styles from "@/components/customer/states.module.css";
import { Button } from "@/components/ui/button";
import { TextField } from "@/components/ui/field";
import { useFormCheck } from "@/components/ui/form-check";
import { postJson } from "@/components/client-api";
import { recoveryRequestFeedback } from "@/components/recovery-request-feedback";

export default function RecoverPage() {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const fields = useFormCheck();
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!fields.check(event.currentTarget)) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const result = await postJson<{ message: string }>("/api/recover", { email });
      setMessage(result.message);
      setEmail("");
    } catch (cause) { setError(recoveryRequestFeedback(cause)); }
    finally { setBusy(false); }
  }
  return <CustomerState icon={<MailSearch size={22} />} title="Karte wiederfinden" message="Wir schicken dir einen Link, mit dem du die Karte auf diesem Gerät wieder öffnest.">
    <form className={styles.form} onSubmit={submit} onInput={fields.onInput} noValidate>
      <TextField id="recovery-email" error={fields.error("recovery-email")} label="Bestätigte E-Mail-Adresse" type="email" required autoComplete="email" inputMode="email" maxLength={320} value={email} onChange={event => setEmail(event.target.value)} />
      <Button type="submit" block loading={busy}>{busy ? "Wird geprüft …" : "Link anfordern"}</Button>
    </form>
    {/* The other way, for a guest without a confirmed address (sales review 15; Design and Marketing, 3 Dec). */}
    <p className={styles.hint}>Nicht bestätigt? Nenn dem Geschäft deine Kartennummer.</p>
    {message && <p className={styles.status} role="status">{message}</p>}
    {error && <p className={styles.error} role="alert">{error}</p>}
  </CustomerState>;
}
