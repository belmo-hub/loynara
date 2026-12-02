import { describe, expect, it } from "vitest";
import type { MeResponse } from "@/components/client-api";
import { ABO_WAIT, joinUrlOf, openCounterSign } from "./join-card";

const me = (awaitsAbo?: boolean) => ({ publicBaseUrl: "https://app.example.test", programSlug: "synthetic-card", awaitsAbo }) as MeResponse;

// Founder, 2 Dec („block until paid“): no join link and no Tresenschild before a new shop's Abo; Marketing's words instead.
describe("join link and Tresenschild while the Abo is missing", () => {
  it("gives the join link as before, and none while the shop awaits its Abo", () => {
    expect(joinUrlOf(me())).toBe("https://app.example.test/join/synthetic-card");
    expect(joinUrlOf(me(false))).toBe("https://app.example.test/join/synthetic-card");
    expect(joinUrlOf(me(true))).toBe("");
  });
  it("refuses the Tresenschild with Marketing's reason before opening anything", async () => {
    await expect(openCounterSign(me(true))).rejects.toThrow(ABO_WAIT.text);
    expect(ABO_WAIT).toEqual({ title: "Tresenschild nach dem Abo-Abschluss", text: "Kunden können sich erst anmelden, wenn dein Abo abgeschlossen ist. Danach findest du hier dein Tresenschild und den Anmeldelink.", action: { label: "Abo abschließen", href: "/merchant/billing" } });
  });
});
