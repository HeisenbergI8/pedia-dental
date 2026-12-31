import { createElement as h, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Role } from "@pedia/shared";
import { AllergyQuestion, AllergyWarning } from "./allergy-question";

// The real dialog draws into the page's body, which a static render has none of.
vi.mock("@/components/ui/dialog", () => {
  const part = ({ children }: { children?: ReactNode }) => h("div", null, children);
  return { Dialog: part, DialogContent: part, DialogDescription: part, DialogFooter: part, DialogHeader: part, DialogTitle: part };
});

const plain = (html: string) => html.replaceAll("&#x27;", "'");
const question = (unchecked: string[], roles: Role[]) =>
  plain(renderToStaticMarkup(h(AllergyQuestion, { open: true, unchecked, roles, medicines: ["Paracetamol"], onClose: () => {}, onConfirm: () => {} })));
const warning = (unchecked: string[], roles: Role[]) => plain(renderToStaticMarkup(h(AllergyWarning, { unchecked, roles })));

describe("AllergyQuestion", () => {
  it("lets a dentist confirm, as their job or a second role", () => {
    for (const roles of [["dentist"], ["admin", "dentist"], ["owner", "dentist"]] as Role[][]) {
      const out = question(["Latex"], roles);
      expect(out, roles.join()).toContain("I checked it, download");
      expect(out).toContain("Paracetamol");
      expect(out).not.toContain("must sign in");
    }
  });

  it("tells everyone else a dentist must sign in, with no confirm button", () => {
    for (const roles of [["front_desk"], ["admin"], ["owner", "admin"], []] as Role[][]) {
      const out = question(["Latex"], roles);
      expect(out, roles.join()).toContain("A dentist must sign in to check this allergy: Latex");
      expect(out.match(/<button/g)).toHaveLength(1); // Close
      expect(out).not.toContain("download</button>");
      expect(warning(["Latex"], roles)).toContain("A dentist must sign in and check it");
    }
  });

  it("is worded for one allergy or several, and never says it doesn't know an entry it knows part of", () => {
    expect(question(["Latex"], ["dentist"])).toContain("Check this allergy first: Latex");
    const several = question(["Latex", "Eggs"], ["dentist"]);
    for (const words of ["Check these allergies first: Latex, Eggs", "if they clash", "I checked them, download"]) expect(several).toContain(words);
    expect(several).not.toMatch(/this allergy|\bit\b clashes/);
    expect(question(["Latex", "Eggs"], ["front_desk"])).toContain("A dentist must sign in to check these allergies: Latex, Eggs");
    expect(question(["Latex, Eggs"], ["dentist"])).toContain("Check these allergies first: Latex, Eggs");
    const partly = question(["Penicillin, sulfa"], ["dentist"]);
    expect(partly).toContain("can't fully check these allergies");
    expect(partly).not.toContain("recognise");
  });
});

describe("AllergyWarning", () => {
  it("says nothing when every allergy is recognised", () => {
    expect(warning([], ["front_desk"])).toBe("");
  });
});
