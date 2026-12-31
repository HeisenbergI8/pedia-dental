import { describe, expect, it } from "vitest";
import { SEED_PRICES } from "@pedia/seed";
import { TIER_LIMITS, TIER_SUPPORT, Tier, formatPeso, formatStorage } from "@pedia/shared";
import { plansContent } from "./plans-content";

const content = plansContent(SEED_PRICES);
const row = (name: string) => content.table.find((r) => r.row === name)!.cells;

describe("the Plans page's content (D16, D18)", () => {
  it("reads every price from the price list, never typed in", () => {
    for (const card of content.cards) expect(card.price).toBe(formatPeso(SEED_PRICES.plans[card.tier].monthlyFee));
    const changed = plansContent({ ...SEED_PRICES, plans: { ...SEED_PRICES.plans, small: { setupFee: 1, monthlyFee: 2 } } });
    expect(changed.cards[0]!.price).toBe(formatPeso(2));
  });

  it("reads every limit from TIER_LIMITS and every support level from TIER_SUPPORT", () => {
    for (const t of Tier.options) {
      expect(row("Parent texts a month")[t]).toBe(TIER_LIMITS[t].textParts.toLocaleString("en-PH"));
      expect(row("Photos and X-rays")[t]).toBe(formatStorage(TIER_LIMITS[t].storageBytes));
      expect(row("Help when you need it")[t]).toBe(TIER_SUPPORT[t].label);
    }
  });

  it("marks Clinic most popular and keeps the decided order", () => {
    expect(content.cards.map((c) => [c.tier, c.popular])).toEqual([["small", false], ["mid", true], ["big", false]]);
    expect(Object.keys(content)).toEqual(["headline", "cards", "everyPlan", "table", "faq"]);
  });
});

describe("what moving to a smaller plan does", () => {
  it("says what must fit first and what stops, and never that nothing is turned off", () => {
    const { a } = content.faq.find((f) => f.q === "Can we change plans later?")!;
    expect(a).toContain("your open branches and staff logins must fit the smaller plan first"); // downgradeProblem
    expect(a).toContain("features that are not on the smaller plan stop"); // TIER_LIMITS
    expect(a).not.toMatch(/turned off/);
  });
});

describe("who can see a clinic's patients", () => {
  it("names staff, parents and Primolar, not staff alone", () => {
    const { a } = content.faq.find((f) => f.q === "Is our patients' data safe?")!;
    expect(a).toContain("Parents you give portal access see only their own child."); // ROLE_PERMISSIONS.parent: own
    expect(a).toContain("People at Primolar who run the system can reach the stored data"); // db:clinic-export
    expect(a).not.toContain("only your own staff");
  });
});

describe("the Founding Clinic Promo (decisions 8, 9)", () => {
  it("shows the setup fee crossed out, FREE and the slots left while slots are left", () => {
    const c = plansContent(SEED_PRICES, { slotsLeft: 3, slotsTotal: 10 });
    expect(c.headline.promo).toEqual({
      offer: "Free setup, worth up to ₱20,000",
      terms: "For the first clinics that join Primolar, on any plan. Setup is normally ₱5,000 to ₱20,000. When the last slot is taken, the normal setup fee applies again.",
      slotsLeft: 3,
      slotsTotal: 10,
    });
    for (const card of c.cards) expect(card).toMatchObject({ setup: "FREE setup", setupWas: formatPeso(SEED_PRICES.plans[card.tier].setupFee) });
    expect(c.table.find((r) => r.row === "One-time setup")).toMatchObject({ cells: { small: "FREE", mid: "FREE", big: "FREE" } });
  });

  it("is exactly today's page when no slots are left", () => {
    expect(plansContent(SEED_PRICES, { slotsLeft: 0, slotsTotal: 10 })).toEqual(plansContent(SEED_PRICES));
    expect(JSON.stringify(plansContent(SEED_PRICES))).not.toMatch(/FREE|Founding|waive|slot/i);
  });
});
