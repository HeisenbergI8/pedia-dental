import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { INestApplication } from "@nestjs/common";
import { DEMO_PASSWORD, SEED_PRICES, seedPlatform } from "@pedia/seed";
import {
  AccountOverview, BILLING_ONLY_MESSAGE, CONFIDENTIALITY_NOTICE, ClinicUsage, CreateAccountResult, DEFAULT_OPENING_HOURS, FAILURE, Session, SubscriptionView, TOPUP_TRIAL,
  TRIAL_INVITE_NO_TEXT, downgradeProblem,
} from "@pedia/shared";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Hasher } from "../../src/auth/hashing";
import { SessionService } from "../../src/auth/session.service";
import { FixedClock } from "../../src/common/clock";
import { MESSAGE_SEND } from "../../src/message-queue/message.rows";
import { OutboxWorker } from "../../src/outbox/outbox.worker";
import { PrismaService } from "../../src/prisma/prisma.service";
import { seedDatabase } from "../../src/seed/seed-database";
import { FileStorage } from "../../src/storage/storage";
import { SubscriptionRecordsService } from "../../src/subscription-records/subscription-records.service";
import { inClinic, resetDatabase } from "./support/database";
import { signIn } from "./support/clinic-login";
import { createIntApp } from "./support/int-app";
import { asOperator } from "./support/operator";

/**
 * The free 3-day trial on MySQL: the twins of apps/web's trial cases in mocks/operator.test.ts, mocks/subscriptions.test.ts
 * and mocks/allowances.test.ts (same titles), with the settle racing itself. The clock starts at 10 AM Manila on
 * 10 December 2026 (inside sending hours): a trial made then is usable 10–12 December and locked from the 13th.
 */
const STORAGE_DIR = mkdtempSync(join(tmpdir(), "free-trial-"));
const platform = seedPlatform();
const NGITI = "clinic_ngiti";
const ngiti = platform.tenants[NGITI]!;
const NGITI_OWNER = ngiti.staff.find((s) => s.isOwner)!;
const clock = new FixedClock(new Date("2026-12-10T10:00:00+08:00"));
const onDay = (day: string) => clock.set(new Date(`${day}T10:00:00+08:00`));
/** Moves the clock and signs the operator in again: a session idles out after 30 minutes of the clock. */
const later = async (day: string) => {
  onDay(day);
  op = await asOperator(app);
};
let app: INestApplication;
let prisma: PrismaService;
let records: SubscriptionRecordsService;
let op = "";

beforeAll(async () => {
  app = await createIntApp({ clock, env: { STORAGE_DIR } });
  prisma = app.get(PrismaService);
  records = app.get(SubscriptionRecordsService);
}, 60_000);
afterAll(() => app.close());
beforeEach(async () => {
  onDay("2026-12-10");
  await resetDatabase(prisma);
  await seedDatabase(prisma, new Hasher(), { DEMO_LOGINS: true }, platform, app.get(FileStorage));
  await slots(3);
  op = await asOperator(app);
}, 60_000);

const http = () => request(app.getHttpServer());
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const slots = (left: number) => prisma.platformSettings.update({ where: { id: "primolar" }, data: { foundingSlotsLeft: left, foundingSlotsTotal: 5 } });
const slotsLeft = async () => (await prisma.platformSettings.findUniqueOrThrow({ where: { id: "primolar" } })).foundingSlotsLeft;
const account = (id: string) => prisma.clinicAccount.findUniqueOrThrow({ where: { id }, select: { status: true, tier: true } });
const subscription = async (id: string) => SubscriptionView.parse((await http().get(`/api/operator/accounts/${id}/subscription`).set("Cookie", op)).body);
const setTier = (id: string, tier: string) => http().put(`/api/operator/accounts/${id}/tier`).set("Cookie", op).send({ tier });
const pay = (id: string) => http().post(`/api/operator/accounts/${id}/subscription/payments`).set("Cookie", op).set("Idempotency-Key", crypto.randomUUID()).send({ method: "gcash", paidOn: clock.today() });
const action = (id: string, what: "extend" | "end") => http().post(`/api/operator/accounts/${id}/trial/${what}`).set("Cookie", op);

const trialOf = (name: string, slug: string, extra: Record<string, unknown> = {}) => ({
  account: { name, contactEmail: `hello@${slug}.demo`, tin: "456-789-012", tier: "small" },
  branch: { name: "Silang", address: "3 Rizal Street, Silang, Cavite", phone: "(046) 400 0300", openingHours: DEFAULT_OPENING_HOURS },
  owner: { fullName: `Dr. ${name}`, email: `owner@${slug}.demo`, role: "dentist" },
  branding: { choice: "default" },
  start: "trial",
  signedOnFile: true,
  signedOn: "2026-12-01",
  ...extra,
});
const create = (data: object) => http().post("/api/operator/accounts").set("Cookie", op).field("data", JSON.stringify(data));

/**
 * A trial clinic, its Owner on the demo password with the first-sign-in steps done (as a seeded login), and a fresh
 * session for them on the clock's day (`owner()`).
 */
async function startTrial(name: string, slug: string) {
  const res = await create(trialOf(name, slug));
  expect(res.status).toBe(201);
  const { overview } = CreateAccountResult.parse(res.body);
  const id = overview.account.id;
  const staffId = overview.owner!.staffId;
  const passwordHash = await new Hasher().hash(DEMO_PASSWORD);
  await inClinic(id, async () => {
    await prisma.credential.updateMany({ where: { clinicId: id }, data: { passwordHash, mustChange: false } });
    await prisma.acknowledgement.create({ data: { clinicId: id, kind: "confidentiality", version: CONFIDENTIALITY_NOTICE.version, accountId: staffId, name: `Dr. ${name}`, at: clock.now() } });
  });
  const owner = async () => `pd_session=${await app.get(SessionService).openClinic(id, staffId)}`;
  return { id, overview, email: `owner@${slug}.demo`, owner };
}

describe("free trial in the console (decisions 1, 2, 7, 8, 10, 11)", () => {
  it("starts a clinic on a free 3-day trial with no payment, holding a founding slot", async () => {
    const { id, overview } = await startTrial("Sinag Kids Dental", "sinag");
    expect(overview).toMatchObject({ account: { status: "active" }, trial: { endsOn: "2026-12-13", daysLeft: 3 }, usage: { texts: { limit: 0 } } });
    expect(await slotsLeft()).toBe(2);
    expect(await prisma.subscription.findUniqueOrThrow({ where: { clinicId: id } })).toMatchObject({ paidMonths: 0, trialSlot: true, pause: null });
    expect(await prisma.subscriptionPayment.count({ where: { clinicId: id } })).toBe(0); // decision 14: no invoice
    expect(await prisma.signup.findUniqueOrThrow({ where: { clinicId: id } })).toMatchObject({ source: "console", status: "approved", paymentMethod: null });
    const view = await subscription(id);
    expect(view).toMatchObject({ state: "trial", payments: [], pausedFor: null, trial: { startedOn: "2026-12-10", endsOn: "2026-12-13", quote: { setupFee: 0, designAddOn: 0 } } });
    expect(view.nextAmount).toBe(view.trial!.quote.total);
    const rows = AccountOverview.array().parse((await http().get("/api/operator/accounts").set("Cookie", op)).body);
    expect(rows.find((r) => r.account.id === "clinic_demo")!.trial).toBeNull();
  });

  it("starts one without a slot when none are left, quoting the normal setup fee", async () => {
    await slots(0);
    const { id } = await startTrial("Hiraya Kids Dental", "hiraya");
    expect((await subscription(id)).trial!.quote).toMatchObject({ setupFee: SEED_PRICES.plans.small.setupFee });
    expect([await slotsLeft(), (await prisma.subscription.findUniqueOrThrow({ where: { clinicId: id } })).trialSlot]).toEqual([0, false]);
  });

  it("refuses Design it for me in a trial, and a paid start without a payment", async () => {
    expect((await create(trialOf("Ulap Kids Dental", "ulap", { branding: { choice: "designed", brief: "Calm and playful" } }))).status).toBe(400);
    expect((await create(trialOf("Ulap Kids Dental", "ulap", { start: "paid" }))).status).toBe(400);
    expect(await prisma.clinicAccount.count({ where: { name: "Ulap Kids Dental" } })).toBe(0);
  });

  it("adds 3 more days again and again, and ends a trial at once, giving its slot back; neither works on a paid clinic", async () => {
    const { id } = await startTrial("Sinag Kids Dental", "sinag");
    expect(SubscriptionView.parse((await action(id, "extend")).body).trial!.endsOn).toBe("2026-12-16");
    expect(SubscriptionView.parse((await action(id, "extend")).body).trial!.endsOn).toBe("2026-12-19");
    const ended = await action(id, "end");
    expect([ended.status, SubscriptionView.parse(ended.body)]).toMatchObject([200, { state: "trial_ended", pausedFor: "trial", trial: { endsOn: "2026-12-10" } }]);
    expect(await slotsLeft()).toBe(3);
    expect(await account(id)).toMatchObject({ status: "suspended" });
    const rows = AccountOverview.array().parse((await http().get("/api/operator/accounts").set("Cookie", op)).body);
    expect(rows.find((r) => r.account.id === id)).toMatchObject({ account: { status: "suspended" }, trial: { daysLeft: 0 } });
    expect((await action("clinic_demo", "extend")).status).toBe(409);
    expect((await action("clinic_demo", "end")).status).toBe(409);
    const audit = await prisma.operatorAuditEvent.findMany({ where: { detail: { in: ["Free trial extended by 3 days", "Free trial ended"] } } });
    expect(audit).toHaveLength(3); // the refused ones aren't recorded
  });
});

describe("free trial (decisions 3, 4, 6, 7, 9, 10, 12, 13, 19)", () => {
  it("keeps a trial open through its last day, then pauses it: the Owner signs in to pay only, and its slot comes back once", async () => {
    const t = await startTrial("Sinag Kids Dental", "sinag");
    await later("2026-12-12");
    await records.settleAll();
    expect(await account(t.id)).toMatchObject({ status: "active" });
    expect((await http().get("/api/clinic/subscription").set("Cookie", await t.owner())).body).toMatchObject({ state: "trial", daysUntilDue: 1, nextDue: "2026-12-13" });

    await later("2026-12-13");
    await Promise.all([records.settle(t.id), records.settle(t.id)]); // two at once still return the slot once
    await records.settleAll();
    expect(await account(t.id)).toMatchObject({ status: "suspended" });
    expect(await prisma.subscription.findUniqueOrThrow({ where: { clinicId: t.id } })).toMatchObject({ pause: "trial", trialSlot: false });
    expect(await slotsLeft()).toBe(3);
    const owner = await signIn(app, t.email, t.id);
    expect(Session.parse(owner.res.body).user).toMatchObject({ billingOnly: true });
    const refused = await http().get("/api/patients").set("Cookie", owner.cookie);
    expect([refused.status, refused.text]).toEqual([403, BILLING_ONLY_MESSAGE]);
    expect((await http().get("/api/clinic/subscription").set("Cookie", owner.cookie)).body).toMatchObject({ state: "trial_ended", pausedFor: "trial" });
  });

  it("refuses Reactivate and Cancel during a trial, and Add 3 more days reopens a locked one", async () => {
    const t = await startTrial("Sinag Kids Dental", "sinag");
    await later("2026-12-14");
    await records.settleAll();
    expect((await http().post(`/api/operator/accounts/${t.id}/reactivate`).set("Cookie", op)).status).toBe(409);
    expect((await http().post(`/api/operator/accounts/${t.id}/subscription/cancel`).set("Cookie", op)).status).toBe(409);
    const reopened = await action(t.id, "extend");
    expect(SubscriptionView.parse(reopened.body)).toMatchObject({ state: "trial", pausedFor: null, trial: { endsOn: "2026-12-17" } });
    expect(await account(t.id)).toMatchObject({ status: "active" });
    expect(await slotsLeft()).toBe(3); // the returned slot stays returned
  });

  it("converts on a payment by hand: the first paid month from that day, with the upfront lines; setup is free again while slots are left", async () => {
    const t = await startTrial("Sinag Kids Dental", "sinag");
    await later("2026-12-13");
    await records.settleAll(); // locked, its slot back
    await later("2026-12-15");
    const quoted = (await subscription(t.id)).nextAmount;
    const res = await pay(t.id);
    expect(res.status).toBe(201);
    const after = SubscriptionView.parse(res.body);
    expect(after).toMatchObject({ state: "paid", trial: null, nextDue: "2027-01-15", pausedFor: null });
    expect(after.payments).toHaveLength(1);
    expect(after.payments[0]).toMatchObject({ periodStart: "2026-12-15", periodEnd: "2027-01-15", amount: SEED_PRICES.plans.small.monthlyFee, tier: "small" });
    expect(after.payments[0]!.amount).toBe(quoted);
    expect(after.payments[0]!.lines).toEqual([{ label: "Setup fee: FREE (Founding Clinic Promo)", amount: 0 }, { label: "First month", amount: SEED_PRICES.plans.small.monthlyFee }]);
    expect(await account(t.id)).toMatchObject({ status: "active" });
    expect(await slotsLeft()).toBe(2); // decision 19: it took a slot left at payment
  });

  it("converts on the Owner's receipt at the trial's price, which follows a plan change made during the trial", async () => {
    await slots(0); // decision 19: none left, so the normal setup fee
    await later("2026-12-20");
    const t = await startTrial("Hiraya Kids Dental", "hiraya");
    const { small, mid } = SEED_PRICES.plans;
    const upload = async (reference: string) =>
      http().post("/api/clinic/subscription/receipts").set("Cookie", await t.owner()).field("data", JSON.stringify({ reference })).attach("file", PNG, { filename: "r.png", contentType: "image/png" });
    const sent = SubscriptionView.parse((await upload("GC 1111")).body);
    expect(sent.receipts[0]).toMatchObject({ amountDue: small.setupFee + small.monthlyFee, periodStart: "2026-12-20" });
    expect((await setTier(t.id, "mid")).status).toBe(200); // decision 4: at once during a trial
    expect(await subscription(t.id)).toMatchObject({ tier: "mid", state: "trial", nextAmount: mid.setupFee + mid.monthlyFee });
    const confirm = (id: string) => http().post(`/api/operator/receipts/${id}/confirm`).set("Cookie", op).send({ method: "gcash", paidOn: clock.today() });
    expect((await confirm(sent.receipts[0]!.id)).status).toBe(409); // the amount due changed
    await http().post(`/api/operator/receipts/${sent.receipts[0]!.id}/reject`).set("Cookie", op).send({ reason: "The plan changed; send the new amount." });

    await later("2026-12-21");
    const again = SubscriptionView.parse((await upload("GC 2222")).body);
    expect((await confirm(again.receipts[0]!.id)).status).toBe(200);
    const paid = await subscription(t.id);
    expect(paid).toMatchObject({ state: "paid", trial: null, nextDue: "2027-01-21" });
    expect(paid.payments[0]).toMatchObject({ tier: "mid", amount: mid.setupFee + mid.monthlyFee, periodStart: "2026-12-21" });
    expect(paid.receipts[0]).toMatchObject({ status: "confirmed" });
    expect(await slotsLeft()).toBe(0);
  });

  it("refuses a downgrade the trial clinic doesn't fit", async () => {
    const t = await startTrial("Tala Bay Dental", "talabay");
    expect((await setTier(t.id, "mid")).status).toBe(200);
    const branch = { name: "Dasmariñas", address: "9 Congressional Road, Dasmariñas", phone: "(046) 400 0301", openingHours: DEFAULT_OPENING_HOURS };
    expect((await http().post("/api/branches").set("Cookie", await t.owner()).send(branch)).status).toBe(201);
    const refused = await setTier(t.id, "small");
    expect([refused.status, refused.text]).toEqual([409, downgradeProblem("small", { branches: 2, staffLogins: 1 })]);
  });
});

describe("free trial (decisions 5, 17, 18, 21)", () => {
  it("gives a trial clinic no texts: a template text fails, a text invite and a top-up are refused, a QR invite works", async () => {
    await prisma.subscription.update({ where: { clinicId: NGITI }, data: { trialEndsOn: new Date("2026-12-13T00:00:00Z") } });
    const owner = `pd_session=${await app.get(SessionService).openClinic(NGITI, NGITI_OWNER.id)}`;
    expect(ClinicUsage.parse((await http().get("/api/clinic/usage").set("Cookie", owner)).body).texts.limit).toBe(0);

    const kid = ngiti.patients.find((p) => p.guardians.some((g) => /^09\d{9}$/.test(g.phone)))!;
    const g = kid.guardians.find((x) => /^09\d{9}$/.test(x.phone))!;
    await prisma.outboxMessage.deleteMany();
    await inClinic(NGITI, () =>
      prisma.message.create({
        data: { id: "trial_reminder", clinicId: NGITI, patientId: kid.id, kind: "appointment_reminder", to: g.phone, recipientName: "x", body: "See you tomorrow.", status: "queued", sendAt: clock.now(), createdAt: clock.now() },
      }),
    );
    await prisma.outboxMessage.create({ data: { kind: MESSAGE_SEND, payload: { messageId: "trial_reminder" }, clinicId: NGITI, availableAt: clock.now(), createdAt: clock.now() } });
    await app.get(OutboxWorker).drain();
    expect(await inClinic(NGITI, () => prisma.message.findUniqueOrThrow({ where: { id: "trial_reminder" } }))).toMatchObject({ status: "failed", failureReason: FAILURE.textLimit });

    await inClinic(NGITI, () => prisma.portalAccount.updateMany({ where: { guardianId: g.id }, data: { state: "off" } }));
    const invite = (delivery: "text" | "qr") => http().post(`/api/patients/${kid.id}/guardians/${g.id}/portal-invite`).set("Cookie", owner).send({ delivery });
    const text = await invite("text");
    expect([text.status, text.text]).toEqual([409, TRIAL_INVITE_NO_TEXT]);
    const qr = await invite("qr");
    expect([qr.status, qr.body.link]).toEqual([200, expect.stringMatching(/\/set-password#t=[\w-]{32}$/)]);

    const topUp = await http().post("/api/clinic/text-topups/receipts").set("Cookie", owner)
      .field("data", JSON.stringify({ packs: 1, reference: "GC 7001" })).attach("file", PNG, { filename: "r.png", contentType: "image/png" });
    expect([topUp.status, topUp.text]).toEqual([409, TOPUP_TRIAL]);
  });
});
