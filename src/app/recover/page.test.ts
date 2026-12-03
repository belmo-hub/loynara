import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import RecoverPage from "./page";

describe("„Karte wiederfinden“ leads with the path the guest has (sales review 15)", () => {
  const html = renderToStaticMarkup(createElement(RecoverPage));
  it("says in one line what the form does, then the form, then the way without a confirmed address", () => {
    expect(html).toContain("Wir schicken dir einen Link, mit dem du die Karte auf diesem Gerät wieder öffnest.");
    expect(html).not.toContain("Ohne bestätigte Adresse");
    const button = html.indexOf("Link anfordern"), hint = html.indexOf("Nicht bestätigt? Nenn dem Geschäft deine Kartennummer.");
    expect(button).toBeGreaterThan(-1);
    expect(hint).toBeGreaterThan(button);
  });
});
