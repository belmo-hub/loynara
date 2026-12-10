import { describe, expect, it } from "vitest";
import { inviteWords } from "./card-referral";

describe("the words of „Freunde einladen“", () => {
  it("says „Je … für euch beide“ only when both get the same, and names the friend first otherwise", () => {
    expect(inviteWords({ programType: "stamp", referrerBonus: 1, referredBonus: 1 })).toEqual({
      row: "Je 1 Stempel für euch beide, beim ersten bestätigten Einkauf",
      gift: "1 Stempel für deine Freundin oder deinen Freund, 1 Stempel für dich.",
      when: "Beides gibt es beim ersten bestätigten Einkauf mit ihrer oder seiner neuen Karte. Auffällige Fälle prüft das Geschäft vorher.",
    });
    expect(inviteWords({ programType: "points", referrerBonus: 20, referredBonus: 10 }).row).toBe("10 Punkte für deine Freundin oder deinen Freund, 20 Punkte für dich, beim ersten bestätigten Einkauf");
  });

  it("names the friend in the second line when only the inviter gets a bonus", () => {
    expect(inviteWords({ programType: "stamp", referrerBonus: 1, referredBonus: 0 }).when).toBe("Den Bonus gibt es beim ersten bestätigten Einkauf deiner Freundin oder deines Freundes mit einer neuen Karte. Auffällige Fälle prüft das Geschäft vorher.");
  });

  it("leaves out a side with no bonus", () => {
    expect(inviteWords({ programType: "stamp", referrerBonus: 0, referredBonus: 2 })).toEqual({
      row: "2 Stempel für deine Freundin oder deinen Freund, beim ersten bestätigten Einkauf",
      gift: "2 Stempel für deine Freundin oder deinen Freund.",
      when: "Den Bonus gibt es beim ersten bestätigten Einkauf mit ihrer oder seiner neuen Karte. Auffällige Fälle prüft das Geschäft vorher.",
    });
  });
});
