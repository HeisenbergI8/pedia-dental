import { describe, expect, it } from "vitest";
import type { PriceList } from "../schemas/signup";
import {
  downgradeProblem, extendedTrialEnd, isTierUpgrade, limitTier, priceOn, primolarInvoiceNo, settleStep, subscriptionDueOn, subscriptionMonthLine,
  subscriptionReminder, subscriptionStatus, textTopUpLine, trialDaysLeft, trialEndsOn, trialRanOutUnstarted, trialSignInEndsOn,
} from "./subscription";

describe("subscriptionDueOn (billing #26)", () => {
  it("falls on the last day of a shorter month for an approval on the 31st, then returns to the 31st", () => {
    expect(subscriptionDueOn("2026-08-31", 1)).toBe("2026-09-30");
    expect(subscriptionDueOn("2026-08-31", 2)).toBe("2026-10-31");
    expect(subscriptionDueOn("2027-01-31", 1)).toBe("2027-02-28");
    expect(subscriptionDueOn("2027-12-29", 2)).toBe("2028-02-29"); // a leap year keeps the 29th
  });

  it("keeps an ordinary day of the month", () => expect(subscriptionDueOn("2026-03-15", 7)).toBe("2026-10-15"));
});

describe("subscriptionStatus (billing #28–#30, S4)", () => {
  const sub = { anchor: "2026-08-31", paidMonths: 1 }; // next due 2026-09-30
  const at = (today: string) => subscriptionStatus(sub, today);

  it("is paid until three days before the due date", () => expect(at("2026-09-26").state).toBe("paid"));

  it("is due soon from three days before to the day itself", () => {
    expect(at("2026-09-27")).toMatchObject({ state: "due_soon", daysUntilDue: 3 });
    expect(at("2026-09-30")).toMatchObject({ state: "due_soon", daysUntilDue: 0 });
  });

  it("gives seven days' grace with the pay-by date, then lapses", () => {
    expect(at("2026-10-01")).toMatchObject({ state: "overdue", payBy: "2026-10-07", daysUntilDue: -1 });
    expect(at("2026-10-07").state).toBe("overdue");
    expect(at("2026-10-08").state).toBe("lapsed");
  });

  it("keeps the original schedule after a late payment", () => {
    expect(subscriptionStatus({ ...sub, paidMonths: 2 }, "2026-10-05")).toMatchObject({ state: "paid", nextDue: "2026-10-31" });
  });

  it("ends a cancelled subscription when the paid month ends, with no grace", () => {
    const cancelled = { ...sub, cancelledAt: "2026-09-10T09:00:00.000+08:00" };
    expect(subscriptionStatus(cancelled, "2026-09-29").state).toBe("ending");
    expect(subscriptionStatus(cancelled, "2026-09-30").state).toBe("ended");
  });
});

describe("subscriptionReminder (billing #32)", () => {
  const sub = { anchor: "2026-08-31", paidMonths: 1 };
  const remind = (today: string) => subscriptionReminder(subscriptionStatus(sub, today));

  it("says due in 3 days, due today, and overdue with the date to pay by", () => {
    expect(remind("2026-09-27")).toBe("Your Primolar payment is due in 3 days, on 30 September 2026.");
    expect(remind("2026-09-29")).toBe("Your Primolar payment is due in 1 day, on 30 September 2026.");
    expect(remind("2026-09-30")).toBe("Your Primolar payment is due today.");
    expect(remind("2026-10-02")).toBe("Your Primolar payment is overdue. Pay by 7 October 2026 to keep your clinic running.");
  });

  it("says nothing when paid up, or once paused (the pause speaks for itself)", () => {
    expect(remind("2026-09-01")).toBeUndefined();
    expect(remind("2026-10-08")).toBeUndefined();
  });
});

describe("invoice numbers and plan order", () => {
  it("numbers invoices PRM-INV-00001 upward", () => expect(primolarInvoiceNo(42)).toBe("PRM-INV-00042"));

  it("labels an invoice with the plan's new name (feature 16, revised)", () => {
    expect(subscriptionMonthLine("small", "2026-10-21")).toBe("Primolar Starter plan, month from 21 October 2026");
    expect(textTopUpLine({ packs: 2, parts: 200, month: "2026-11" })).toBe("Text top-up, 2 packs (200 texts) for November 2026");
  });

  it("orders the plans Starter < Clinic < Pro", () => {
    expect(isTierUpgrade("small", "mid")).toBe(true);
    expect(isTierUpgrade("big", "mid")).toBe(false);
    expect(isTierUpgrade("mid", "mid")).toBe(false);
  });
});

const list = (small: number): PriceList => ({ plans: { small: { setupFee: 0, monthlyFee: small }, mid: { setupFee: 0, monthlyFee: 2 }, big: { setupFee: 0, monthlyFee: 3 } }, designAddOn: 0, textPack: { parts: 100, price: 0 } });

describe("prices by the month's start (B12 decision 11)", () => {
  it("bills a month that began before a change at the old list, and from the change's day at the new one", () => {
    const changes = [{ on: "2026-10-18", before: list(100) }];
    expect(priceOn(changes, list(200), "2026-10-17").plans.small.monthlyFee).toBe(100);
    expect(priceOn(changes, list(200), "2026-10-18").plans.small.monthlyFee).toBe(200);
  });
  it("keeps the list in force when the day began, for two changes on one day", () => {
    const changes = [{ on: "2026-10-18", before: list(100) }, { on: "2026-10-18", before: list(150) }];
    expect(priceOn(changes, list(200), "2026-10-17").plans.small.monthlyFee).toBe(100);
  });
});

describe("settleStep (S2, B12 E5)", () => {
  const active = { tier: "mid" as const, status: "active" as const };
  const sub = { anchor: "2026-01-10", paidMonths: 10 }; // due 2026-11-10
  it("changes nothing for a paid-up clinic", () => {
    expect(settleStep(sub, active, "2026-10-18")).toEqual({});
  });
  it("applies a downgrade whose date came, keeping the old price for a month that began before it", () => {
    const due = { anchor: "2026-01-10", paidMonths: 9, downgrade: { tier: "small" as const, on: "2026-10-12" } }; // unpaid from 10 Oct
    expect(settleStep(due, active, "2026-10-12")).toEqual({ tier: "small", downgrade: null, priceTier: { tier: "mid", until: "2026-10-12" } });
  });
  it("pauses a lapsed clinic for non-payment, leaves a manual pause alone, and lifts its own pause once back in grace", () => {
    const lapsed = { anchor: "2026-01-10", paidMonths: 9 }; // due 10 Oct, grace to 17 Oct
    expect(settleStep(lapsed, active, "2026-10-18")).toEqual({ status: "suspended", pause: "overdue" });
    expect(settleStep(sub, { tier: "mid", status: "suspended" }, "2026-10-18")).toEqual({});
    expect(settleStep({ ...sub, pause: "overdue" }, { tier: "mid", status: "suspended" }, "2026-10-18")).toEqual({ status: "active", pause: null });
  });
  it("never lifts a pause recorded as the operator's, paid up or not (#27)", () => {
    const suspended = { tier: "mid" as const, status: "suspended" as const };
    expect(settleStep({ ...sub, pause: "manual" }, suspended, "2026-10-18")).toEqual({});
    expect(settleStep({ anchor: "2026-01-10", paidMonths: 9, pause: "manual" }, suspended, "2026-10-18")).toEqual({});
  });
});

describe("free trial (decisions 3, 7, 9, 10, 12, 23)", () => {
  const trial = { anchor: "2026-12-10", paidMonths: 0, trial: { endsOn: "2026-12-13", slot: false } };
  const active = { tier: "small" as const, status: "active" as const };
  const suspended = { tier: "small" as const, status: "suspended" as const };

  it("runs 3 full days: started the 10th, usable 10 to 12, locked from the 13th", () => {
    expect(trialEndsOn("2026-12-10")).toBe("2026-12-13");
    expect([trialDaysLeft("2026-12-13", "2026-12-10"), trialDaysLeft("2026-12-13", "2026-12-12"), trialDaysLeft("2026-12-13", "2026-12-14")]).toEqual([3, 1, 0]);
  });

  it("waits 14 days for its Owner: created the 1st, startable to the 14th, lapsed from the 15th with its slot back", () => {
    const waiting = { anchor: "2027-01-01", paidMonths: 0, trial: { endsOn: trialSignInEndsOn("2027-01-01"), slot: true, waiting: true as const } };
    expect(waiting.trial.endsOn).toBe("2027-01-15");
    expect(subscriptionStatus(waiting, "2027-01-14")).toMatchObject({ state: "trial", daysUntilDue: 1 });
    expect(settleStep(waiting, active, "2027-01-14")).toEqual({});
    expect(settleStep(waiting, active, "2027-01-15")).toEqual({ status: "suspended", pause: "trial", returnSlot: true });
    // Run out, or ended by Primolar (even on the day it was created): the screens word them apart.
    expect(["2027-01-15", "2027-01-14", "2027-01-01"].map((endsOn) => trialRanOutUnstarted({ startedOn: "2027-01-01", endsOn }))).toEqual([true, false, false]);
  });

  it("adds 3 days from the later of its end and today, so a locked trial gets 3 usable days too", () => {
    expect(extendedTrialEnd("2026-12-13", "2026-12-11")).toBe("2026-12-16");
    expect(extendedTrialEnd("2026-12-13", "2026-12-15")).toBe("2026-12-18");
  });

  it("is a trial until its first locked day, then ended, never overdue (no grace)", () => {
    expect(subscriptionStatus(trial, "2026-12-10")).toMatchObject({ state: "trial", daysUntilDue: 3, nextDue: "2026-12-13" });
    expect(subscriptionStatus(trial, "2026-12-12")).toMatchObject({ state: "trial", daysUntilDue: 1 });
    expect(subscriptionStatus(trial, "2026-12-13").state).toBe("trial_ended");
    expect(subscriptionStatus(trial, "2026-12-30").state).toBe("trial_ended");
  });

  it("pauses on its first locked day, giving a held slot back; a hand pause stays but the slot still comes back", () => {
    expect(settleStep(trial, active, "2026-12-12")).toEqual({});
    expect(settleStep(trial, active, "2026-12-13")).toEqual({ status: "suspended", pause: "trial" });
    const held = { ...trial, trial: { endsOn: "2026-12-13", slot: true } };
    expect(settleStep(held, active, "2026-12-13")).toEqual({ status: "suspended", pause: "trial", returnSlot: true });
    expect(settleStep({ ...held, pause: "manual" }, suspended, "2026-12-13")).toEqual({ returnSlot: true });
  });

  it("lifts its own pause once Add 3 more days reopens it", () => {
    const extended = { ...trial, pause: "trial" as const, trial: { endsOn: "2026-12-16", slot: false } };
    expect(settleStep(extended, suspended, "2026-12-14")).toEqual({ status: "active", pause: null });
  });

  it("tells the Owner the days left, the last usable day and what to pay; on the last day, that it ends today", () => {
    const view = (today: string) => ({ ...subscriptionStatus(trial, today), nextAmount: 2_000_000 });
    expect(subscriptionReminder(view("2026-12-10"))).toBe("Free trial: 3 days left, last day is 12 December. To keep using Primolar after that, pay ₱20,000.00.");
    expect(subscriptionReminder(view("2026-12-12"))).toBe("Free trial ends today. To keep using Primolar after today, pay ₱20,000.00.");
    expect(subscriptionReminder(view("2026-12-13"))).toBeUndefined();
  });
});

describe("downgrades (B12 decision 12, E13)", () => {
  it("refuses one while the clinic is over the smaller plan, naming what to remove", () => {
    expect(downgradeProblem("small", { branches: 2, staffLogins: 5 })).toContain("2 open branches and 5 staff logins. The Starter plan includes 1 branch and 10 staff logins");
    expect(downgradeProblem("small", { branches: 1, staffLogins: 5 })).toBeUndefined();
  });
  it("checks additions against the smaller plan while a downgrade waits", () => {
    expect([limitTier("mid", { tier: "small" }), limitTier("mid"), limitTier("small", { tier: "big" })]).toEqual(["small", "mid", "small"]);
  });
});
