import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { setupServer } from "msw/node";
import { z } from "zod";
import {
  AccountOverview, BILLING_ONLY_MESSAGE, CONFIDENTIALITY_NOTICE, TRIAL_NEVER_STARTED, TRIAL_NOT_STARTED, ClinicContext, CreateAccountResult, DEFAULT_OPENING_HOURS, Session, SubscriptionView,
  downgradeProblem, type CreateAccountInput,
} from "@pedia/shared";
import { staffEmail } from "@pedia/seed";
import { signupFormData } from "@/features/signup/form-data";
import { ApiError, api } from "@/lib/api-client";
import { setToday } from "./clock";
import { accountById, platform } from "./db";
import { DEMO_PASSWORD } from "./demo-accounts";
import { handlers } from "./handlers";

const server = setupServer(...handlers);
const OPERATOR = "operator.operator_primolar";
const IPIN_OWNER = "demo.clinic_ipin.ipin_staff_santiago";
const BULILIT_ADMIN = "demo.clinic_demo.staff_delacruz";
const cookies = (...c: string[]) => vi.stubGlobal("document", { cookie: c.join("; ") });
const asOperator = () => cookies(`pd_operator=${OPERATOR}`);
const asStaff = (token: string) => cookies(`pd_session=${token}`);
const send = (method: string, body?: unknown) => ({ method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const status = (p: Promise<unknown>) => p.then(() => 200, (e: ApiError) => e.status);
const subscription = (id: string) => api(`/operator/accounts/${id}/subscription`, SubscriptionView);
const pay = (id: string, paidOn: string) =>
  api(`/operator/accounts/${id}/subscription/payments`, SubscriptionView, { ...send("POST", { method: "gcash", paidOn }), headers: { "Idempotency-Key": crypto.randomUUID() } }); // #18
const setTier = (id: string, tier: string) => api(`/operator/accounts/${id}/tier`, AccountOverview, send("PUT", { tier }));
const ipin = () => platform.subscriptions.find((s) => s.clinicId === "clinic_ipin")!;

beforeAll(() => {
  server.listen({ onUnhandledFrame: "error" });
  Object.assign(ipin(), { anchor: "2026-08-31", paidMonths: 1 }); // due 2026-09-30 and not paid
});
afterAll(() => {
  setToday(null);
  server.close();
  vi.unstubAllGlobals();
});

describe("subscriptions (chunk 23 done-when)", () => {
  it("dues a clinic approved on the 31st on the 30th next month, with its upfront payment as its first invoice", async () => {
    setToday("2026-08-31");
    asOperator();
    await api("/operator/signups/signup_hagikgik/payment", z.unknown(), send("POST", { method: "bank_transfer", paidOn: "2026-08-30" }));
    const made = await api("/operator/signups/signup_hagikgik/approve", CreateAccountResult, send("POST"));
    const view = await subscription(made.overview.account.id);
    expect(view).toMatchObject({ tier: "mid", state: "paid", nextDue: "2026-09-30", payBy: "2026-10-07" });
    const quote = platform.signups.find((s) => s.id === "signup_hagikgik")!.quote;
    expect(view.payments).toHaveLength(1);
    expect(view.payments[0]).toMatchObject({ invoiceNo: "PRM-INV-00015", amount: quote.total, periodStart: "2026-08-31", periodEnd: "2026-09-30" });
    expect(view.payments[0]!.lines.map((l) => l.label)).toEqual(["Setup fee", "First month", "Design it for me"]);
  });

  it("shows only the Owner the overdue state, with the date to pay by, for seven days", async () => {
    for (const day of ["2026-10-01", "2026-10-07"]) {
      setToday(day);
      asStaff(IPIN_OWNER);
      expect(await api("/clinic/subscription", SubscriptionView)).toMatchObject({ state: "overdue", payBy: "2026-10-07" });
    }
    asStaff(BULILIT_ADMIN);
    expect(await status(api("/clinic/subscription", SubscriptionView))).toBe(403); // billing #31: other staff see none of it
    expect(await status(api("/clinic", ClinicContext))).toBe(200);
  });

  it("then pauses the clinic with the existing pause: staff out at once and at sign-in", async () => {
    setToday("2026-10-08");
    asStaff(IPIN_OWNER);
    // Platform #41 on the very next request; B12 decision 25: the Owner keeps a session to pay, and only that.
    expect(await status(api("/patients", z.unknown()))).toBe(403);
    expect(await status(api("/clinic", ClinicContext))).toBe(200);
    expect(accountById("clinic_ipin")!.status).toBe("suspended");
    expect(ipin().pause).toBe("overdue");
    cookies();
    expect((await api("/auth/login", Session, send("POST", { email: "owner@ipin.demo", password: DEMO_PASSWORD }))).user.billingOnly).toBe(true);
  });

  it("refuses Reactivate while lapsed; recording the payment reactivates at once and keeps the due date", async () => {
    setToday("2026-10-10");
    asOperator();
    expect(await status(api("/operator/accounts/clinic_ipin/reactivate", AccountOverview, send("POST")))).toBe(409);
    const after = await pay("clinic_ipin", "2026-10-10");
    expect(after).toMatchObject({ state: "paid", nextDue: "2026-10-31", pausedFor: null }); // the 31st again, not the 10th
    expect(after.payments[0]).toMatchObject({ periodStart: "2026-09-30", periodEnd: "2026-10-31", amount: platform.prices.plans.small.monthlyFee });
    asStaff(IPIN_OWNER);
    expect(await status(api("/clinic", ClinicContext))).toBe(200);
  });

  it("never lifts a pause the operator made by hand", async () => {
    asOperator();
    await api("/operator/accounts/clinic_ngiti/suspend", AccountOverview, send("POST"));
    await pay("clinic_ngiti", "2026-10-10");
    expect(accountById("clinic_ngiti")!.status).toBe("suspended");
    await api("/operator/accounts/clinic_ngiti/reactivate", AccountOverview, send("POST")); // allowed: not lapsed
    expect(accountById("clinic_ngiti")!.status).toBe("active");
  });

  it("raises the next invoice at once on an upgrade", async () => {
    setToday("2026-10-12");
    asOperator();
    expect((await setTier("clinic_ipin", "mid")).account.tier).toBe("mid");
    const mid = platform.prices.plans.mid.monthlyFee;
    expect(await subscription("clinic_ipin")).toMatchObject({ tier: "mid", downgrade: null, nextAmount: mid });
    const paid = await pay("clinic_ipin", "2026-10-12"); // paid early: the schedule doesn't move
    expect(paid.payments[0]).toMatchObject({ tier: "mid", amount: mid, periodStart: "2026-10-31", periodEnd: "2026-11-30" });
  });

  it("makes a downgrade wait for the next due date, disabling nothing before it", async () => {
    asOperator();
    expect((await setTier("clinic_ipin", "small")).account.tier).toBe("mid");
    expect(await subscription("clinic_ipin")).toMatchObject({
      tier: "mid",
      downgrade: { tier: "small", on: "2026-11-30" },
      nextAmount: platform.prices.plans.small.monthlyFee,
    });
    setToday("2026-11-29");
    expect((await subscription("clinic_ipin")).tier).toBe("mid");
    setToday("2026-11-30");
    expect(await subscription("clinic_ipin")).toMatchObject({ tier: "small", downgrade: null, state: "due_soon" });
  });

  it("cancels at the end of the paid month: no more payments, then the pause, with all data kept", async () => {
    setToday("2026-11-30");
    asOperator();
    await pay("clinic_ipin", "2026-11-30"); // through 2026-12-31 (the anchor is the 31st)
    setToday("2026-12-20");
    const staff = platform.tenants.clinic_ipin!.staff.length;
    expect(await api("/operator/accounts/clinic_ipin/subscription/cancel", SubscriptionView, send("POST"))).toMatchObject({ state: "ending", nextDue: "2026-12-31" });
    expect(await status(pay("clinic_ipin", "2026-12-20"))).toBe(409);
    setToday("2026-12-31");
    expect(await subscription("clinic_ipin")).toMatchObject({ state: "ended", pausedFor: "cancelled" });
    expect(accountById("clinic_ipin")!.status).toBe("suspended");
    expect(await status(api("/operator/accounts/clinic_ipin/reactivate", AccountOverview, send("POST")))).toBe(409);
    expect(platform.tenants.clinic_ipin!.staff).toHaveLength(staff); // billing #30: all data kept
  });
});

describe("plan changes and pauses around a running month (review fixes)", () => {
  const ngiti = () => platform.subscriptions.find((s) => s.clinicId === "clinic_ngiti")!;
  const fee = (tier: "small" | "mid") => platform.prices.plans[tier].monthlyFee;
  /** Ngiti, active on `tier`, due 2026-10-15 and not yet paid for that month. */
  function reset(tier: "small" | "mid") {
    const sub = ngiti();
    Object.assign(sub, { anchor: "2026-01-15", paidMonths: 9 });
    for (const k of ["downgrade", "priceTier", "cancelledAt", "pause"] as const) delete sub[k];
    Object.assign(accountById("clinic_ngiti")!, { tier, status: "active" });
  }

  it("bills an overdue month at the plan it began on when the clinic upgrades meanwhile (billing #27)", async () => {
    reset("small");
    setToday("2026-10-18");
    asOperator();
    await setTier("clinic_ngiti", "mid");
    expect(await subscription("clinic_ngiti")).toMatchObject({ tier: "mid", nextTier: "small", nextAmount: fee("small") });
    const after = await pay("clinic_ngiti", "2026-10-18");
    expect(after.payments[0]).toMatchObject({ tier: "small", amount: fee("small"), periodStart: "2026-10-15" });
    expect(after).toMatchObject({ nextTier: "mid", nextAmount: fee("mid"), nextDue: "2026-11-15" });
  });

  it("makes a downgrade asked for while overdue wait for the next due date, not the passed one", async () => {
    reset("mid");
    setToday("2026-10-18");
    asOperator();
    await setTier("clinic_ngiti", "small");
    expect(await subscription("clinic_ngiti")).toMatchObject({ tier: "mid", downgrade: { tier: "small", on: "2026-11-15" }, nextTier: "mid" });
    expect((await pay("clinic_ngiti", "2026-10-18")).payments[0]).toMatchObject({ tier: "mid", amount: fee("mid") });
    setToday("2026-11-15");
    expect(await subscription("clinic_ngiti")).toMatchObject({ tier: "small", downgrade: null, nextTier: "small", nextAmount: fee("small") });
  });

  it("lifts its own pause when the demo clock moves back, and refuses plan changes once cancelled", async () => {
    reset("small");
    setToday("2026-10-23"); // grace ended on 2026-10-22
    asOperator();
    expect(await subscription("clinic_ngiti")).toMatchObject({ state: "lapsed", pausedFor: "overdue" });
    setToday("2026-10-16");
    expect(await subscription("clinic_ngiti")).toMatchObject({ state: "overdue", pausedFor: null });
    expect(accountById("clinic_ngiti")!.status).toBe("active");
    await api("/operator/accounts/clinic_ngiti/subscription/cancel", SubscriptionView, send("POST"));
    expect(await status(setTier("clinic_ngiti", "mid"))).toBe(409);
  });

  it("keeps a clinic paused for non-payment and then by hand paused after its payment and the settle, until Reactivate (#27)", async () => {
    reset("small");
    setToday("2026-10-23"); // grace ended on 2026-10-22
    asOperator();
    expect(await subscription("clinic_ngiti")).toMatchObject({ state: "lapsed", pausedFor: "overdue" });
    await api("/operator/accounts/clinic_ngiti/suspend", AccountOverview, send("POST"));
    expect((await subscription("clinic_ngiti")).pausedFor).toBe("manual");
    expect(await pay("clinic_ngiti", "2026-10-23")).toMatchObject({ state: "paid", pausedFor: "manual" }); // not lifted
    setToday("2026-10-24"); // the next settle lifts nothing either
    expect((await subscription("clinic_ngiti")).pausedFor).toBe("manual");
    expect(accountById("clinic_ngiti")!.status).toBe("suspended");
    cookies();
    const owner = platform.tenants.clinic_ngiti!.staff.find((s) => s.isOwner)!;
    expect(await status(api("/auth/login", Session, send("POST", { email: staffEmail(owner), password: DEMO_PASSWORD })))).toBe(403); // no billing-only session
    asOperator();
    await api("/operator/accounts/clinic_ngiti/reactivate", AccountOverview, send("POST"));
    expect([accountById("clinic_ngiti")!.status, (await subscription("clinic_ngiti")).pausedFor]).toEqual(["active", null]);
  });

  it("records a payment by hand once per key, and refuses the same reference on the same paid date (#18)", async () => {
    reset("small");
    setToday("2026-10-18");
    asOperator();
    const path = "/operator/accounts/clinic_ngiti/subscription/payments";
    const body = { method: "gcash", reference: "GC 4455 6677", paidOn: "2026-10-18" };
    const keyed = (key?: string, b: object = body) => ({ ...send("POST", b), ...(key && { headers: { "Idempotency-Key": key } }) });
    expect(await status(api(path, SubscriptionView, keyed()))).toBe(400); // no key
    const key = crypto.randomUUID();
    const first = await api(path, SubscriptionView, keyed(key));
    const again = await api(path, SubscriptionView, keyed(key)); // a retry whose answer was lost: replayed, not recorded
    expect(again.payments).toHaveLength(first.payments.length);
    expect((await subscription("clinic_ngiti")).payments).toHaveLength(first.payments.length);
    await expect(api(path, SubscriptionView, keyed(crypto.randomUUID()))).rejects.toMatchObject({ status: 409, message: "This payment is already recorded" });
    expect((await api(path, SubscriptionView, keyed(crypto.randomUUID(), { ...body, reference: "GC 4455 6678" }))).payments).toHaveLength(first.payments.length + 1);
  });
});

describe("B12: prices by the month's start, and downgrades within the smaller plan (decisions 11, 12)", () => {
  it("keeps an overdue month at the old fee after a price rise, and bills the next month at the new one", async () => {
    const ngiti = platform.subscriptions.find((s) => s.clinicId === "clinic_ngiti")!;
    Object.assign(ngiti, { anchor: "2026-01-15", paidMonths: 9 });
    for (const k of ["downgrade", "priceTier", "cancelledAt", "pause"] as const) delete ngiti[k];
    Object.assign(accountById("clinic_ngiti")!, { tier: "small", status: "active" });
    setToday("2026-10-18"); // Ngiti's month from 15 October is unpaid
    asOperator();
    const old = platform.prices.plans.small.monthlyFee;
    const raised = structuredClone(platform.prices);
    raised.plans.small.monthlyFee = old + 50_000;
    await api("/operator/prices", z.unknown(), send("PUT", raised));
    expect((await subscription("clinic_ngiti")).nextAmount).toBe(old);
    expect((await pay("clinic_ngiti", "2026-10-18")).nextAmount).toBe(old + 50_000); // the month from 15 November began after
  });

  it("refuses a downgrade the clinic is over, and checks additions against the smaller plan while one waits", async () => {
    setToday("2026-10-18");
    asOperator();
    const bulilit = platform.tenants.clinic_demo!;
    expect(await status(setTier("clinic_demo", "small"))).toBe(409);
    const extra = bulilit.branches.filter((b) => !b.archived).slice(1);
    for (const b of extra) b.archived = true; // the Owner archives down to one
    const staff = bulilit.staff.filter((m) => !m.deactivatedAt).slice(5);
    for (const m of staff) m.deactivatedAt = "2026-10-18T00:00:00.000Z";
    expect((await setTier("clinic_demo", "small")).account.tier).toBe("mid"); // waits for the next due date
    asStaff("demo.clinic_demo.staff_villanueva");
    const added = { name: "Kawit", address: "1 Kawit Road", phone: "(046) 400 0000", openingHours: bulilit.branches[0]!.openingHours };
    expect(await status(api("/branches", z.unknown(), send("POST", added)))).toBe(409);
  });
});

describe("B12 decision 25: a clinic paused for non-payment", () => {
  it("lets its Owner sign in to pay and nothing else, keeps other staff out, and reopens once the receipt is confirmed", async () => {
    const sub = platform.subscriptions.find((x) => x.clinicId === "clinic_demo")!;
    Object.assign(sub, { anchor: "2026-01-15", paidMonths: 8 }); // due 15 September, grace ended 22 September
    for (const k of ["downgrade", "priceTier", "cancelledAt", "pause"] as const) delete sub[k];
    Object.assign(accountById("clinic_demo")!, { tier: "mid", status: "active" });
    setToday("2026-10-18");
    cookies();
    const login = (email: string) => api("/auth/login", Session, send("POST", { email, password: DEMO_PASSWORD }));
    expect(await status(login("frontdesk@gmail.com"))).toBe(403);
    const owner = await login("owner@gmail.com");
    expect(owner.user).toMatchObject({ billingOnly: true });
    asStaff(owner.token);
    expect(await status(api("/patients", z.unknown()))).toBe(403);
    expect((await api("/clinic/subscription", SubscriptionView)).state).toBe("lapsed");
    const body = new FormData();
    body.append("data", JSON.stringify({ reference: "GC 9090" }));
    body.append("file", new File([new Uint8Array([137, 80, 78, 71])], "r.png", { type: "image/png" }));
    const view = await api("/clinic/subscription/receipts", SubscriptionView, { method: "POST", body });
    asOperator();
    await api(`/operator/receipts/${view.receipts[0]!.id}/confirm`, z.unknown(), send("POST", { method: "gcash", paidOn: "2026-10-18" }));
    asStaff(owner.token);
    expect(await status(api("/patients", z.unknown()))).toBe(200); // the next request is a full session
  });
});

describe("free trial (decisions 3, 4, 6, 7, 9, 10, 12, 13, 19)", () => {
  const message = (p: Promise<unknown>) => p.then(() => "", (e: ApiError) => e.message);
  const NEW_PASSWORD = "EXAMPLE-chosen-at-first-sign-in";
  const trialInput = (name: string, slug: string): CreateAccountInput => ({
    account: { name, contactEmail: `hello@${slug}.demo`, tin: "456-789-012", tier: "small" },
    branch: { name: "Silang", address: "3 Rizal Street, Silang, Cavite", phone: "(046) 400 0300", openingHours: DEFAULT_OPENING_HOURS },
    owner: { fullName: `Dr. ${name}`, email: `owner@${slug}.demo`, role: "dentist" },
    branding: { choice: "default" },
    start: "trial",
    signedOnFile: true,
    signedOn: "2026-12-01",
  });
  /** A trial clinic made in the console, and its Owner's session once they have chosen a password. */
  async function startTrial(name: string, slug: string) {
    const input = trialInput(name, slug);
    asOperator();
    const made = await api("/operator/accounts", CreateAccountResult, { method: "POST", body: signupFormData(input) });
    cookies();
    const first = await api("/auth/login", Session, send("POST", { email: input.owner.email, password: made.temporaryPassword }));
    asStaff(first.token);
    const owner = await api("/auth/password", Session, send("POST", { current: made.temporaryPassword, next: NEW_PASSWORD }));
    asStaff(owner.token);
    await api("/auth/acknowledgement", Session, send("POST", { kind: "confidentiality", version: CONFIDENTIALITY_NOTICE.version }));
    return { id: made.overview.account.id, token: owner.token, email: input.owner.email };
  }
  const sendReceipt = (reference: string) => {
    const body = new FormData();
    body.append("data", JSON.stringify({ reference }));
    body.append("file", new File([new Uint8Array([137, 80, 78, 71])], "r.png", { type: "image/png" }));
    return api("/clinic/subscription/receipts", SubscriptionView, { method: "POST", body });
  };
  const small = () => platform.prices.plans.small;
  const mid = () => platform.prices.plans.mid;
  /** A trial just made in the console: its Owner hasn't signed in. `choose` is their first sign-in and own password. */
  async function waitingTrial(name: string, slug: string) {
    const email = `owner@${slug}.demo`;
    asOperator();
    const made = await api("/operator/accounts", CreateAccountResult, { method: "POST", body: signupFormData(trialInput(name, slug)) });
    const login = (password: string) => (cookies(), api("/auth/login", Session, send("POST", { email, password })));
    const choose = async () => {
      asStaff((await login(made.temporaryPassword)).token);
      const own = await api("/auth/password", Session, send("POST", { current: made.temporaryPassword, next: NEW_PASSWORD }));
      asStaff(own.token);
      return own;
    };
    const view = () => (asOperator(), subscription(made.overview.account.id));
    return { id: made.overview.account.id, temporaryPassword: made.temporaryPassword, login, choose, view };
  }
  const extend = (id: string) => (asOperator(), api(`/operator/accounts/${id}/trial/extend`, SubscriptionView, send("POST")));

  it("waits for the Owner: the temporary password alone doesn't start the 3 days, choosing their own does, once", async () => {
    setToday("2026-12-10");
    const t = await waitingTrial("Alon Kids Dental", "alon");
    expect((await t.view()).trial).toMatchObject({ startedOn: "2026-12-10", endsOn: "2026-12-24", waiting: true });
    expect(await message(extend(t.id))).toBe(TRIAL_NOT_STARTED);
    setToday("2026-12-14");
    await t.login(t.temporaryPassword);
    expect((await t.view()).trial).toMatchObject({ waiting: true });
    await t.choose();
    expect(await t.view()).toMatchObject({ state: "trial", daysUntilDue: 3, trial: { startedOn: "2026-12-14", endsOn: "2026-12-17" } });
    expect((await t.view()).trial).not.toHaveProperty("waiting");
    setToday("2026-12-15");
    await t.login(NEW_PASSWORD); // the next sign-in moves nothing
    expect((await t.view()).trial).toMatchObject({ endsOn: "2026-12-17" });
    await api(`/operator/accounts/${t.id}/trial/end`, SubscriptionView, send("POST")); // so its slot can't come back in a later case
  });

  it("pauses a trial whose Owner never signed in within 14 days, giving its slot back; starting it then gives 3 days from today", async () => {
    setToday("2026-12-10");
    Object.assign(platform, { foundingSlotsLeft: 3, foundingSlotsTotal: 5 });
    const t = await waitingTrial("Bato Kids Dental", "bato");
    expect(platform.foundingSlotsLeft).toBe(2);
    setToday("2026-12-23"); // the 14th day
    expect((await t.view()).state).toBe("trial");
    setToday("2026-12-24");
    expect(await t.view()).toMatchObject({ state: "trial_ended", pausedFor: "trial", trial: { waiting: true } });
    expect([accountById(t.id)!.status, platform.foundingSlotsLeft]).toEqual(["suspended", 3]);
    expect((await t.choose()).user.billingOnly).toBe(true); // too late to start it by signing in
    expect((await t.view()).trial).toMatchObject({ waiting: true });
    expect(await message(api(`/operator/accounts/${t.id}/reactivate`, AccountOverview, send("POST")))).toBe(TRIAL_NEVER_STARTED);
    setToday("2026-12-28");
    expect(await extend(t.id)).toMatchObject({ state: "trial", pausedFor: null, trial: { startedOn: "2026-12-28", endsOn: "2026-12-31" } });
    await t.login(NEW_PASSWORD);
    expect((await t.view()).trial).toMatchObject({ endsOn: "2026-12-31" });
    expect([accountById(t.id)!.status, platform.foundingSlotsLeft]).toEqual(["active", 3]);
  });

  it("starts it on the 14th day, the last one, and gives all 3 days", async () => {
    setToday("2026-12-10");
    const t = await waitingTrial("Lawa Kids Dental", "lawa");
    setToday("2026-12-23");
    await t.choose();
    setToday("2026-12-24");
    expect(await t.view()).toMatchObject({ state: "trial", daysUntilDue: 2, trial: { startedOn: "2026-12-23", endsOn: "2026-12-26" } });
    await api(`/operator/accounts/${t.id}/trial/end`, SubscriptionView, send("POST")); // so its slot can't come back in a later case
  });

  it("takes a payment before the Owner signs in: a normal paid month from that day, no longer waiting", async () => {
    setToday("2026-12-12");
    const t = await waitingTrial("Dahon Kids Dental", "dahon");
    asOperator();
    expect(await pay(t.id, "2026-12-12")).toMatchObject({ state: "paid", trial: null, nextDue: "2027-01-12" });
    await t.choose();
    expect(await t.view()).toMatchObject({ state: "paid", trial: null, nextDue: "2027-01-12" });
  });

  it("confirms a receipt sent after the trial lapsed, even once its 3 days were started", async () => {
    setToday("2026-12-10");
    const t = await waitingTrial("Ulan Kids Dental", "ulan");
    setToday("2026-12-24");
    await t.choose();
    await api("/auth/acknowledgement", Session, send("POST", { kind: "confidentiality", version: CONFIDENTIALITY_NOTICE.version }));
    const sent = await sendReceipt("GC 3333");
    setToday("2026-12-25");
    await extend(t.id);
    await api(`/operator/receipts/${sent.receipts[0]!.id}/confirm`, z.unknown(), send("POST", { method: "gcash", paidOn: "2026-12-25" }));
    expect(await t.view()).toMatchObject({ state: "paid", trial: null, nextDue: "2027-01-25" });
  });

  let sinag: Awaited<ReturnType<typeof startTrial>>;

  it("keeps a trial open through its last day, then pauses it: the Owner signs in to pay only, and its slot comes back once", async () => {
    setToday("2026-12-10");
    Object.assign(platform, { foundingSlotsLeft: 3, foundingSlotsTotal: 5 });
    sinag = await startTrial("Sinag Kids Dental", "sinag");
    expect(platform.foundingSlotsLeft).toBe(2);
    setToday("2026-12-12");
    asStaff(sinag.token);
    expect(await api("/clinic/subscription", SubscriptionView)).toMatchObject({ state: "trial", daysUntilDue: 1, nextDue: "2026-12-13" });
    expect(await status(api("/patients", z.unknown()))).toBe(200);

    setToday("2026-12-13");
    expect(await message(api("/patients", z.unknown()))).toBe(BILLING_ONLY_MESSAGE);
    expect(accountById(sinag.id)!.status).toBe("suspended");
    expect(platform.subscriptions.find((x) => x.clinicId === sinag.id)!.pause).toBe("trial");
    expect(platform.foundingSlotsLeft).toBe(3);
    expect(await api("/clinic/subscription", SubscriptionView)).toMatchObject({ state: "trial_ended", pausedFor: "trial" });
    expect(platform.foundingSlotsLeft).toBe(3); // once, not on every settle
    cookies();
    expect((await api("/auth/login", Session, send("POST", { email: sinag.email, password: NEW_PASSWORD }))).user.billingOnly).toBe(true);
  });

  it("refuses Reactivate and Cancel during a trial, and Add 3 more days reopens a locked one", async () => {
    setToday("2026-12-14");
    asOperator();
    expect(await status(api(`/operator/accounts/${sinag.id}/reactivate`, AccountOverview, send("POST")))).toBe(409);
    expect(await status(api(`/operator/accounts/${sinag.id}/subscription/cancel`, SubscriptionView, send("POST")))).toBe(409);
    const reopened = await api(`/operator/accounts/${sinag.id}/trial/extend`, SubscriptionView, send("POST"));
    expect(reopened).toMatchObject({ state: "trial", pausedFor: null, trial: { endsOn: "2026-12-17" } });
    expect(accountById(sinag.id)!.status).toBe("active");
    expect(platform.foundingSlotsLeft).toBe(3); // the returned slot stays returned
  });

  it("converts on a payment by hand: the first paid month from that day, with the upfront lines; setup is free again while slots are left", async () => {
    setToday("2026-12-15");
    asOperator();
    const quoted = (await subscription(sinag.id)).nextAmount;
    const after = await pay(sinag.id, "2026-12-15");
    expect(after).toMatchObject({ state: "paid", trial: null, nextDue: "2027-01-15", pausedFor: null });
    expect(after.payments).toHaveLength(1);
    expect(after.payments[0]).toMatchObject({ periodStart: "2026-12-15", periodEnd: "2027-01-15", amount: small().monthlyFee, tier: "small" });
    expect(after.payments[0]!.amount).toBe(quoted);
    expect(after.payments[0]!.lines).toEqual([{ label: "Setup fee: FREE (Founding Clinic Promo)", amount: 0 }, { label: "First month", amount: small().monthlyFee }]);
    expect(platform.foundingSlotsLeft).toBe(2); // decision 19: it took a slot left at payment
  });

  it("converts on the Owner's receipt at the trial's price, which follows a plan change made during the trial", async () => {
    setToday("2026-12-20");
    platform.foundingSlotsLeft = 0; // decision 19: none left, so the normal setup fee
    const hiraya = await startTrial("Hiraya Kids Dental", "hiraya");
    const sent = await sendReceipt("GC 1111");
    expect(sent.receipts[0]).toMatchObject({ amountDue: small().setupFee + small().monthlyFee, periodStart: "2026-12-20" });
    asOperator();
    await setTier(hiraya.id, "mid"); // decision 4: at once during a trial
    expect(await subscription(hiraya.id)).toMatchObject({ tier: "mid", state: "trial", nextAmount: mid().setupFee + mid().monthlyFee });
    const confirm = (id: string) => api(`/operator/receipts/${id}/confirm`, z.unknown(), send("POST", { method: "gcash", paidOn: "2026-12-20" }));
    expect(await status(confirm(sent.receipts[0]!.id))).toBe(409); // the amount due changed
    await api(`/operator/receipts/${sent.receipts[0]!.id}/reject`, z.unknown(), send("POST", { reason: "The plan changed; send the new amount." }));

    setToday("2026-12-21");
    asStaff(hiraya.token);
    const again = await sendReceipt("GC 2222");
    asOperator();
    await confirm(again.receipts[0]!.id);
    const paid = await subscription(hiraya.id);
    expect(paid).toMatchObject({ state: "paid", trial: null, nextDue: "2027-01-21" });
    expect(paid.payments[0]).toMatchObject({ tier: "mid", amount: mid().setupFee + mid().monthlyFee, periodStart: "2026-12-21" });
    expect(paid.receipts[0]).toMatchObject({ status: "confirmed" });
    expect(platform.foundingSlotsLeft).toBe(0);
  });

  it("refuses a downgrade the trial clinic doesn't fit", async () => {
    setToday("2026-12-22");
    const tala = await startTrial("Tala Bay Dental", "talabay");
    asOperator();
    await setTier(tala.id, "mid");
    asStaff(tala.token);
    await api("/branches", z.unknown(), send("POST", { name: "Dasmariñas", address: "9 Congressional Road, Dasmariñas", phone: "(046) 400 0301", openingHours: DEFAULT_OPENING_HOURS }));
    asOperator();
    expect(await message(setTier(tala.id, "small"))).toBe(downgradeProblem("small", { branches: 2, staffLogins: 1 }));
    platform.foundingSlotsLeft = 3;
  });
});
