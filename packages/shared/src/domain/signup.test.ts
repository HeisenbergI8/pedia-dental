import { describe, expect, it } from "vitest";
import { FoundingPromo, type PriceList } from "../schemas/signup";
import { Tier } from "../schemas/tenancy";
import { pesos } from "./money";
import {
  DUPLICATE_EMAIL_MESSAGE,
  SIGNUP_REFUSED_MESSAGE,
  UNPAID_SIGNUP_REASON,
  amountDue,
  foundingPromoOffer,
  foundingPromoTerms,
  foundingSlotsText,
  slotsOfTotalText,
  publicClashMessage,
  upfrontLines,
  unpaidSignupExpired,
  duplicateField,
  duplicateNameMessage,
  referenceImagesProblem,
  sameClinicName,
  signupStatusLabel,
  trialQuote,
  vatPart,
} from "./signup";

const PRICES: PriceList = {
  plans: {
    small: { setupFee: pesos(5000), monthlyFee: pesos(2500) },
    mid: { setupFee: pesos(10000), monthlyFee: pesos(5000) },
    big: { setupFee: pesos(20000), monthlyFee: pesos(10000) },
  },
  designAddOn: pesos(7500),
  textPack: { parts: 100, price: pesos(150) },
};

describe("amount due (billing #22, #24)", () => {
  it("is setup + first month, with the design add-on only for Design it for me", () => {
    expect(amountDue(PRICES, "small", "own").total).toBe(pesos(7500));
    expect(amountDue(PRICES, "small", "default").designAddOn).toBe(0);
    const designed = amountDue(PRICES, "mid", "designed");
    expect(designed).toMatchObject({ setupFee: pesos(10000), firstMonth: pesos(5000), designAddOn: pesos(7500), total: pesos(22500) });
    expect(amountDue(PRICES, "big", "designed").designAddOn).toBe(0); // Pro includes it (feature 16, revised)
  });

  it("shows the VAT inside a VAT-inclusive price, to the centavo", () => {
    expect(vatPart(pesos(112))).toBe(pesos(12));
    expect(vatPart(pesos(7500))).toBe(80357); // ₱803.57
    expect(amountDue(PRICES, "small", "own").vat).toBe(vatPart(pesos(7500)));
    expect(vatPart(0)).toBe(0);
  });
});

describe("duplicate names (billing #10, platform #63)", () => {
  it("ignores case and extra spaces, and nothing else", () => {
    expect(sameClinicName("  Bulilit   Smiles ", "bulilit smiles")).toBe(true);
    expect(sameClinicName("Bulilit Smiles", "Bulilit Smile")).toBe(false);
  });
});

describe("duplicate refusals map to their field (billing #10)", () => {
  it("names the field for the two duplicate messages and nothing else", () => {
    expect(duplicateField(duplicateNameMessage(" Ngiti Kids "))).toBe("account.name");
    expect(duplicateField(DUPLICATE_EMAIL_MESSAGE)).toBe("account.contactEmail");
    expect(duplicateField("The setup fee is already recorded for this plan and look.")).toBeUndefined();
  });
});

describe("sign-up status labels (A3, billing #14)", () => {
  const paid = { amount: 1, method: "gcash" as const, paidOn: "2026-10-13", recordedAt: "2026-10-13T00:00:00.000Z" };
  it("names each state the console and the client see", () => {
    expect(signupStatusLabel({ status: "waiting" })).toBe("Waiting for payment");
    expect(signupStatusLabel({ status: "waiting", payment: paid })).toBe("Paid, ready to approve");
    expect(signupStatusLabel({ status: "approved", payment: paid })).toBe("Approved");
    expect(signupStatusLabel({ status: "rejected" })).toBe("Rejected");
    expect(signupStatusLabel({ status: "rejected", payment: paid })).toBe("Rejected, refunded");
  });
});

describe("reference images (billing #9, A7)", () => {
  const png = (size = 10) => ({ type: "image/png", size });
  it("takes up to three PNG or JPG files of 5 MB or less", () => {
    expect(referenceImagesProblem([png(), png(), png()])).toBeUndefined();
    expect(referenceImagesProblem([png(), png(), png(), png()])).toMatch(/up to 3/);
    expect(referenceImagesProblem([{ type: "image/gif", size: 10 }])).toMatch(/PNG or JPG/);
    expect(referenceImagesProblem([png(6 * 1024 * 1024)])).toMatch(/5 MB/);
  });
});

describe("unpaid sign-ups and the public form's words (#17, #29)", () => {
  // Sent at 23:30 on 1 Nov Manila (15:30 UTC): Manila's day counts, not UTC's.
  const sent = { status: "waiting" as const, submittedAt: "2026-11-01T15:30:00.000Z" };
  it("expires a waiting, unpaid sign-up 14 Manila days after it was sent, and nothing paid or decided", () => {
    expect(unpaidSignupExpired(sent, "2026-11-14")).toBe(false);
    expect(unpaidSignupExpired(sent, "2026-11-15")).toBe(true);
    expect(unpaidSignupExpired({ ...sent, payment: { method: "gcash", paidOn: "2026-11-02", amount: 1, recordedAt: "2026-11-02T00:00:00.000Z" } }, "2026-12-01")).toBe(false);
    expect(unpaidSignupExpired({ ...sent, status: "rejected" }, "2026-12-01")).toBe(false);
    expect(UNPAID_SIGNUP_REASON).toBe("Not paid within 14 days");
  });
  it("names no clinic or email to the public form, but for a resubmission of the same sign-up", () => {
    expect(publicClashMessage(false)).toBe(SIGNUP_REFUSED_MESSAGE);
    expect(publicClashMessage(true)).toBe(DUPLICATE_EMAIL_MESSAGE);
    expect(duplicateField(SIGNUP_REFUSED_MESSAGE)).toBeUndefined(); // the form shows it as the form's own error
  });
});

describe("the Founding Clinic Promo quote (decisions 1, 4, 6)", () => {
  it("frees the setup fee on every plan, keeps the first month and the design, and records the fee it replaced", () => {
    for (const tier of Tier.options) {
      const normal = amountDue(PRICES, tier, "designed");
      const promo = amountDue(PRICES, tier, "designed", true);
      const total = normal.total - normal.setupFee;
      expect(promo).toEqual({ ...normal, setupFee: 0, total, vat: vatPart(total), foundingPromo: { listSetupFee: normal.setupFee } });
    }
  });

  it("leaves a quote without the promo exactly as before (no foundingPromo key)", () => {
    expect("foundingPromo" in amountDue(PRICES, "small", "default")).toBe(false);
  });

  it("invoices the free setup as one ₱0 line with the promo's name, never 'waived'", () => {
    const lines = upfrontLines(amountDue(PRICES, "mid", "default", true));
    expect(lines[0]).toEqual({ label: "Setup fee: FREE (Founding Clinic Promo)", amount: 0 });
    expect(JSON.stringify(lines)).not.toMatch(/waive/i);
    expect(upfrontLines(amountDue(PRICES, "mid", "default"))[0]!.label).toBe("Setup fee");
  });

  it("quotes a free trial as setup + first month, setup FREE with a slot, never a design add-on (trial decisions 6-8)", () => {
    expect(trialQuote(PRICES, "small", true)).toEqual({ ...amountDue(PRICES, "small", "default", true) });
    expect(trialQuote(PRICES, "small", true)).toMatchObject({ setupFee: 0, designAddOn: 0, foundingPromo: { listSetupFee: PRICES.plans.small.setupFee } });
    expect(trialQuote(PRICES, "mid", false).total).toBe(PRICES.plans.mid.setupFee + PRICES.plans.mid.monthlyFee);
  });

  it("says slot or slots", () => {
    expect(foundingSlotsText(1)).toBe("Founding Clinic Promo: 1 slot left");
    expect(foundingSlotsText(3)).toBe("Founding Clinic Promo: 3 slots left");
  });

  it("counts the slots left of the total", () => {
    expect(slotsOfTotalText(3, 10)).toBe("3 of 10 founding slots left");
    expect(slotsOfTotalText(1, 1)).toBe("1 of 1 founding slot left");
  });

  it("keeps the slots left within the total, with a plain message", () => {
    expect(FoundingPromo.safeParse({ slotsLeft: 3, slotsTotal: 10 }).success).toBe(true);
    expect(FoundingPromo.safeParse({ slotsLeft: 0, slotsTotal: 0 }).success).toBe(true);
    const over = FoundingPromo.safeParse({ slotsLeft: 11, slotsTotal: 10 });
    expect(over.error?.issues.map((i) => [i.path, i.message])).toEqual([[["slotsLeft"], "Slots left can't be more than the total"]]);
  });

  it("speaks in whole pesos and says when it ends", () => {
    expect(foundingPromoOffer(2_000_000)).toBe("Free setup, worth up to ₱20,000");
    expect(foundingPromoTerms(500_000, 500_000)).toContain("Setup is normally ₱5,000. When the last slot is taken");
  });
});
