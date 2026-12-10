import { PasswordQuestion } from "@/components/owner/password-question";

export const metadata = { title: "Passwort ändern – Loynara" };

// Konto's „Passwort ändern“ (ENG-379): every signed-in owner and manager; the Kasse never reaches Mehr.
export default function PasswordRoute() {
  return <PasswordQuestion />;
}
