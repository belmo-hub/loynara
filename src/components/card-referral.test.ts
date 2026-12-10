import { describe, expect, it } from "vitest";
import { inviteWords } from "./card-referral";

const nb = (text: string) => text.replace(/(\d) /g, "$1 ");

describe("the words of „Freunde einladen“", () => {
  it("says „Je … für euch beide“ only when both get the same, and names the friend first otherwise", () => {
    expect(inviteWords({ programType: "stamp", referrerBonus: 1, referredBonus: 1 })).toEqual({
      row: nb("Je 1 Stempel für euch beide, beim ersten bestätigten Einkauf"),
      small: "Gilt für den ersten bestätigten Einkauf deiner Freundin oder deines Freundes mit einer neuen Karte. Auffällige Fälle prüft das Geschäft vorher.",
    });
    expect(inviteWords({ programType: "points", referrerBonus: 20, referredBonus: 10 }).row).toBe(nb("10 Punkte für deine Freundin oder deinen Freund, 20 Punkte für dich, beim ersten bestätigten Einkauf"));
  });

  it("says whose purchase counts also when only the inviter gets a bonus", () => {
    expect(inviteWords({ programType: "stamp", referrerBonus: 1, referredBonus: 0 })).toEqual({
      row: nb("1 Stempel für dich, beim ersten bestätigten Einkauf"),
      small: "Gilt für den ersten bestätigten Einkauf deiner Freundin oder deines Freundes mit einer neuen Karte. Auffällige Fälle prüft das Geschäft vorher.",
    });
  });

  it("leaves out a side with no bonus", () => {
    expect(inviteWords({ programType: "stamp", referrerBonus: 0, referredBonus: 2 })).toEqual({
      row: nb("2 Stempel für deine Freundin oder deinen Freund, beim ersten bestätigten Einkauf"),
      small: "Gilt für den ersten bestätigten Einkauf deiner Freundin oder deines Freundes mit einer neuen Karte. Auffällige Fälle prüft das Geschäft vorher.",
    });
  });
});
