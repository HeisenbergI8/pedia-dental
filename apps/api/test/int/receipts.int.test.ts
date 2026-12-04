import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { INestApplication } from "@nestjs/common";
import { DEMO_CLINIC_ID, SEED_PRICES, seedPlatform } from "@pedia/seed";
import { CreateAccountResult, DEFAULT_OPENING_HOURS, RECEIPT_PENDING, ReceiptToCheck, SignupStatusView, SubscriptionView, UNPAID_SIGNUP_REASON } from "@pedia/shared";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Hasher } from "../../src/auth/hashing";
import { FixedClock } from "../../src/common/clock";
import { OutboxWorker } from "../../src/outbox/outbox.worker";
import { PrismaService } from "../../src/prisma/prisma.service";
import { seedDatabase } from "../../src/seed/seed-database";
import { SignupsService } from "../../src/signups/signups.service";
import { FileStorage } from "../../src/storage/storage";
import { inClinic, resetDatabase } from "./support/database";
import { signIn } from "./support/clinic-login";
import { createIntApp } from "./support/int-app";
import { asOperator } from "./support/operator";

/** B12 Step 7.5: every receipt route on MySQL (decisions 6–8, 15, 21–24), with the races. */
const STORAGE_DIR = mkdtempSync(join(tmpdir(), "b12-receipts-"));
const IPIN = "clinic_ipin";
const SEEDED = "receipt_seed_ipin";
const HAGIKGIK = "PRM-HGK2-7QXM";
const start = Date.now();
const clock = new FixedClock(new Date(start));
let app: INestApplication;
let prisma: PrismaService;
let op = "";

beforeAll(async () => {
  app = await createIntApp({ clock, env: { STORAGE_DIR } });
  prisma = app.get(PrismaService);
}, 60_000);
afterAll(() => app.close());
beforeEach(async () => {
  clock.set(new Date(start));
  await resetDatabase(prisma);
  await seedDatabase(prisma, new Hasher(), { DEMO_LOGINS: true }, seedPlatform(), app.get(FileStorage));
  // foundingSlotsLeft 0: the promo is tested in signups.int.test.ts; these keep the amounts as written.
  await prisma.platformSettings.update({ where: { id: "primolar" }, data: { paymentQrKey: "platform/payment-qr/qr.png", paymentQrUpdatedAt: new Date(start), foundingSlotsLeft: 0 } });
  op = await asOperator(app);
}, 60_000);

const http = () => request(app.getHttpServer());
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const upload = (req: request.Test, reference: string) => req.field("data", JSON.stringify({ reference })).attach("file", PNG, { filename: "r.png", contentType: "image/png" });
const confirm = (id: string) => http().post(`/api/operator/receipts/${id}/confirm`).set("Cookie", op).send({ method: "gcash", paidOn: clock.today() });
const reject = (id: string, reason = "The amount is short") => http().post(`/api/operator/receipts/${id}/reject`).set("Cookie", op).send({ reason });
const ownerOfIpin = async () => (await signIn(app, "owner@ipin.demo")).cookie;

describe("the Owner's receipts (decisions 6, 21, 24)", () => {
  it("confirming Ipin's seeded receipt records its month, lifts nothing it shouldn't, and empties Payments to check", async () => {
    const before = ReceiptToCheck.array().parse((await http().get("/api/operator/receipts").set("Cookie", op)).body);
    expect(before.map((r) => [r.id, r.payer.clinicName])).toEqual([[SEEDED, "Ipin Kids Dental"]]);
    const res = await confirm(SEEDED);
    expect(ReceiptToCheck.parse(res.body).status).toBe("confirmed");
    expect((await http().get("/api/operator/receipts").set("Cookie", op)).body).toEqual([]);
    const pay = await prisma.subscriptionPayment.findFirstOrThrow({ where: { receiptId: SEEDED } });
    expect([pay.reference, pay.amount]).toEqual(["GC 5012 3344 7781", SEED_PRICES.plans.small.monthlyFee]);
  });

  it("lifts a lapsed clinic's pause when its receipt is confirmed", async () => {
    clock.set(new Date(start + 5 * 86_400_000)); // 8 days past due
    await signIn(app, "owner@ipin.demo"); // the check at sign-in pauses it
    expect((await prisma.clinicAccount.findUniqueOrThrow({ where: { id: IPIN } })).status).toBe("suspended");
    op = await asOperator(app);
    expect((await confirm(SEEDED)).status).toBe(200);
    expect((await prisma.clinicAccount.findUniqueOrThrow({ where: { id: IPIN } })).status).toBe("active");
  });

  it("confirms once of two at once", async () => {
    const results = await Promise.all([confirm(SEEDED), confirm(SEEDED)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(results.find((r) => r.status === 409)!.text).toBe("This receipt has already been checked");
    expect(await prisma.subscriptionPayment.count({ where: { receiptId: SEEDED } })).toBe(1);
  });

  it("keeps one receipt waiting at a time: three uploads at once after a rejection, one pending", async () => {
    expect((await reject(SEEDED)).status).toBe(200);
    const cookie = await ownerOfIpin();
    const view = SubscriptionView.parse((await http().get("/api/clinic/subscription").set("Cookie", cookie)).body);
    expect([view.receipts[0]!.status, view.receipts[0]!.rejectionReason]).toEqual(["rejected", "The amount is short"]);
    const results = await Promise.all([1, 2, 3].map((n) => upload(http().post("/api/clinic/subscription/receipts").set("Cookie", cookie), `GC-${n}`)));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    expect(results.find((r) => r.status === 409)!.text).toBe(RECEIPT_PENDING);
    expect(await prisma.paymentReceipt.count({ where: { clinicId: IPIN, status: "pending" } })).toBe(1);
  });

  it("pays a month exactly once when a receipt's confirm races a payment by hand", async () => {
    const month = (await prisma.paymentReceipt.findUniqueOrThrow({ where: { id: SEEDED } })).periodStart!;
    const [byReceipt, byHand] = await Promise.all([
      confirm(SEEDED),
      http().post(`/api/operator/accounts/${IPIN}/subscription/payments`).set("Cookie", op).set("Idempotency-Key", crypto.randomUUID()).send({ method: "cash", paidOn: clock.today() }),
    ]);
    expect(byHand.status).toBe(201);
    expect([200, 409]).toContain(byReceipt.status);
    expect(await prisma.subscriptionPayment.count({ where: { clinicId: IPIN, periodStart: month } })).toBe(1);
  });

  it("refuses a receipt whose month's price changed since it was sent (a month that starts after the change)", async () => {
    const owner = (await signIn(app, "owner@gmail.com", DEMO_CLINIC_ID)).cookie; // Bulilit: paid up, its next month starts in ~12 days
    expect((await upload(http().post("/api/clinic/subscription/receipts").set("Cookie", owner), "GC-AHEAD")).status).toBe(201);
    const raised = { ...SEED_PRICES, plans: { ...SEED_PRICES.plans, mid: { ...SEED_PRICES.plans.mid, monthlyFee: SEED_PRICES.plans.mid.monthlyFee + 10_000 } } };
    expect((await http().put("/api/operator/prices").set("Cookie", op).send(raised)).status).toBe(200);
    const sent = await prisma.paymentReceipt.findFirstOrThrow({ where: { clinicId: DEMO_CLINIC_ID, status: "pending" } });
    const res = await confirm(sent.id);
    expect([res.status, res.text]).toEqual([409, "The amount due has changed since this receipt was sent. Reject it and ask for a new one."]);
  });

  it("serves a receipt's image to its own clinic and the operator only", async () => {
    const ipin = await ownerOfIpin();
    expect((await http().get(`/api/clinic/subscription/receipts/${SEEDED}/image`).set("Cookie", ipin)).status).toBe(302);
    expect((await http().get(`/api/operator/receipts/${SEEDED}/image`).set("Cookie", op)).status).toBe(302);
    const bulilit = (await signIn(app, "owner@gmail.com", DEMO_CLINIC_ID)).cookie;
    const other = await http().get(`/api/clinic/subscription/receipts/${SEEDED}/image`).set("Cookie", bulilit);
    expect([other.status, other.text]).toEqual([404, "Receipt not found"]);
    const desk = (await signIn(app, "frontdesk@gmail.com", DEMO_CLINIC_ID)).cookie;
    expect((await http().get("/api/clinic/subscription").set("Cookie", desk)).status).toBe(403); // clinic.manage only
  });
  it("audits the Owner's upload, and refuses one once the subscription is cancelled", async () => {
    const owner = (await signIn(app, "owner@gmail.com", DEMO_CLINIC_ID)).cookie;
    expect((await upload(http().post("/api/clinic/subscription/receipts").set("Cookie", owner), "GC-AUDIT")).status).toBe(201);
    expect(await inClinic(DEMO_CLINIC_ID, () => prisma.auditEvent.count({ where: { action: "create", record: "Primolar payment receipt" } }))).toBe(1);
    const ipin = await ownerOfIpin();
    // Cancelling also closes the clinic and its sessions; the service's own check is the backstop for an upload already past the guard.
    await prisma.$executeRaw`UPDATE Subscription SET cancelledAt = NOW(3) WHERE clinicId = ${IPIN}`;
    const res = await upload(http().post("/api/clinic/subscription/receipts").set("Cookie", ipin), "GC-LATE");
    expect([res.status, res.text]).toEqual([409, "This subscription is cancelled, so Primolar takes no more payments for it."]);
  });
  it("is taken once at a time, for the first unpaid month, only from the Owner, as a real image", async () => {
    const owner = (await signIn(app, "owner@gmail.com", DEMO_CLINIC_ID)).cookie; // Bulilit: paid up, nothing waiting
    const post = () => http().post("/api/clinic/subscription/receipts").set("Cookie", owner).field("data", JSON.stringify({ reference: "GC 1111" }));
    const before = await prisma.paymentReceipt.count({ where: { clinicId: DEMO_CLINIC_ID } });
    expect((await post().attach("file", Buffer.from("GIF89a"), { filename: "r.gif", contentType: "image/gif" })).status).toBe(400);
    expect((await post().attach("file", Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024)]), { filename: "r.png", contentType: "image/png" })).status).toBe(413);
    expect(await prisma.paymentReceipt.count({ where: { clinicId: DEMO_CLINIC_ID } })).toBe(before);

    const sent = await upload(http().post("/api/clinic/subscription/receipts").set("Cookie", owner), "GC 1111");
    expect(sent.status).toBe(201);
    const view = SubscriptionView.parse(sent.body);
    expect(view.receipts[0]).toMatchObject({ status: "pending", reference: "GC 1111", amountDue: view.nextAmount, periodStart: view.nextDue });
    expect(view.paymentQr).not.toBeNull();
    const again = await upload(http().post("/api/clinic/subscription/receipts").set("Cookie", owner), "GC 1112");
    expect([again.status, again.text]).toEqual([409, RECEIPT_PENDING]);

    const desk = (await signIn(app, "frontdesk@gmail.com", DEMO_CLINIC_ID)).cookie;
    expect((await upload(http().post("/api/clinic/subscription/receipts").set("Cookie", desk), "GC 1113")).status).toBe(403);
  });

  it("lists pending receipts oldest first; confirming Ipin's pays its month and takes it off the list", async () => {
    const bulilit = (await signIn(app, "owner@gmail.com", DEMO_CLINIC_ID)).cookie;
    expect((await upload(http().post("/api/clinic/subscription/receipts").set("Cookie", bulilit), "GC-NOW")).status).toBe(201);
    const list = ReceiptToCheck.array().parse((await http().get("/api/operator/receipts").set("Cookie", op)).body);
    expect(list.map((r) => r.payer.kind === "subscription" && r.payer.clinicName)).toEqual(["Ipin Kids Dental", "Bulilit Smiles Pediatric Dental"]);
    expect(list[0]!.id).toBe(SEEDED);
    const paidBefore = await prisma.subscriptionPayment.count({ where: { clinicId: IPIN } });
    expect(ReceiptToCheck.parse((await confirm(SEEDED)).body).status).toBe("confirmed");
    expect(await prisma.subscriptionPayment.count({ where: { clinicId: IPIN } })).toBe(paidBefore + 1);
    expect(ReceiptToCheck.array().parse((await http().get("/api/operator/receipts").set("Cookie", op)).body).map((r) => r.id)).not.toContain(SEEDED);
    const again = await confirm(SEEDED);
    expect([again.status, again.text]).toEqual([409, "This receipt has already been checked"]);
  });

  it("refuses a receipt whose month was then paid by hand, and lets the Owner send a new one after a rejection", async () => {
    const byHand = await http().post(`/api/operator/accounts/${IPIN}/subscription/payments`).set("Cookie", op).set("Idempotency-Key", crypto.randomUUID()).send({ method: "cash", paidOn: clock.today() });
    expect(byHand.status).toBe(201);
    const refused = await confirm(SEEDED);
    expect([refused.status, refused.text]).toEqual([409, "This month is already paid. Reject the receipt if it was sent twice."]);
    expect(ReceiptToCheck.parse((await reject(SEEDED, "Paid in cash at the office")).body).status).toBe("rejected");
    const owner = await ownerOfIpin();
    const view = SubscriptionView.parse((await http().get("/api/clinic/subscription").set("Cookie", owner)).body);
    expect(view.receipts[0]).toMatchObject({ status: "rejected", rejectionReason: "Paid in cash at the office" });
    const again = await upload(http().post("/api/clinic/subscription/receipts").set("Cookie", owner), "GC 2222");
    expect(again.status).toBe(201);
    expect(SubscriptionView.parse(again.body).receipts[0]).toMatchObject({ status: "pending", reference: "GC 2222" });
  });
});

describe("a sign-up's receipt (decision 7) and the purge (decision 15)", () => {
  it("refuses what it can't take: a GIF, an oversized image, an unknown or console reference, a paid or decided sign-up", async () => {
    const post = () => http().post(`/api/signups/${HAGIKGIK}/receipts`).field("data", JSON.stringify({ reference: "BPI-1" }));
    expect((await post().attach("file", Buffer.from("GIF89a"), { filename: "r.gif", contentType: "image/gif" })).status).toBe(400);
    const big = Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024)]);
    expect((await post().attach("file", big, { filename: "r.png", contentType: "image/png" })).status).toBe(413);
    expect((await upload(http().post("/api/signups/PRM-NONE-NONE/receipts"), "BPI-2")).status).toBe(404);
    const row = await prisma.signup.findUniqueOrThrow({ where: { reference: HAGIKGIK } });
    const { id: _id, reference: _ref, clinicId: _clinic, ...rest } = row;
    await prisma.signup.create({ data: { ...rest, id: "signup_console", reference: "PRM-CNSL-0001", source: "console", name: "Console Dental", nameKey: "console dental", contactEmail: "c@console.demo", contactEmailKey: "c@console.demo" } as never });
    expect((await upload(http().post("/api/signups/PRM-CNSL-0001/receipts"), "BPI-3")).status).toBe(404); // a console sign-up has no public page

    expect((await upload(http().post(`/api/signups/${HAGIKGIK}/receipts`), "BPI-4")).status).toBe(201);
    const [receipt] = ReceiptToCheck.array().parse((await http().get("/api/operator/receipts").set("Cookie", op)).body).filter((r) => r.payer.kind === "signup");
    expect((await confirm(receipt!.id)).status).toBe(200);
    const paid = await upload(http().post(`/api/signups/${HAGIKGIK}/receipts`), "BPI-5");
    expect([paid.status, paid.text]).toEqual([409, "Primolar has already confirmed your payment"]);
    expect((await http().post(`/api/operator/signups/signup_hagikgik/approve`).set("Cookie", op)).status).toBe(201);
    const decided = await upload(http().post(`/api/signups/${HAGIKGIK}/receipts`), "BPI-6");
    expect([decided.status, decided.text]).toEqual([409, "This sign-up has already been decided"]);
  });

  it("records the setup fee when confirmed, after which Approve works", async () => {
    const sent = await upload(http().post(`/api/signups/${HAGIKGIK}/receipts`), "BPI-77");
    const status = SignupStatusView.parse(sent.body);
    expect(status).toMatchObject({ paid: false, receipt: { status: "pending", amountDue: status.quote.total } });
    const [receipt] = ReceiptToCheck.array().parse((await http().get("/api/operator/receipts").set("Cookie", op)).body).filter((r) => r.payer.kind === "signup");
    expect(receipt!.payer).toMatchObject({ kind: "signup", signupReference: HAGIKGIK, clinicName: "Hagikgik Kids Dental" });
    expect((await confirm(receipt!.id)).status).toBe(200);
    const view = SignupStatusView.parse((await http().get(`/api/signups/${HAGIKGIK}`)).body);
    expect([view.paid, view.receipt?.status]).toEqual([true, "confirmed"]);
    const approved = await http().post(`/api/operator/signups/signup_hagikgik/approve`).set("Cookie", op);
    expect(approved.status).toBe(201);
    expect(CreateAccountResult.parse(approved.body).overview.account.name).toBe(status.clinicName);
  });

  it("refuses an 11th sign-up receipt from one address within the hour", async () => {
    await prisma.rateLimitCounter.deleteMany();
    for (let i = 0; i < 10; i++) await upload(http().post(`/api/signups/${HAGIKGIK}/receipts`), `R-${i}`);
    const res = await upload(http().post(`/api/signups/${HAGIKGIK}/receipts`), "R-11");
    expect([res.status, res.text]).toEqual([429, "Too many receipts from this connection. Try again in an hour."]);
  });

  it("deletes a rejected sign-up's files 30 days on, keeping its record and receipts' rows", async () => {
    await upload(http().post(`/api/signups/${HAGIKGIK}/receipts`), "BPI-1");
    const { fileKey } = await prisma.paymentReceipt.findFirstOrThrow({ where: { signupId: "signup_hagikgik" } });
    expect((await http().post("/api/operator/signups/signup_hagikgik/reject").set("Cookie", op).send({ reason: "Duplicate" })).status).toBe(200);
    const signups = app.get(SignupsService);
    clock.set(new Date(start + 29 * 86_400_000));
    expect(await signups.purgeRejectedFiles()).toBe(0);
    clock.set(new Date(start + 31 * 86_400_000));
    expect(await signups.purgeRejectedFiles()).toBe(1);
    expect(await signups.purgeRejectedFiles()).toBe(0); // idempotent
    const row = await prisma.signup.findUniqueOrThrow({ where: { id: "signup_hagikgik" } });
    expect([row.status, row.filesDeletedAt !== null, row.referenceKeys]).toEqual(["rejected", true, []]);
    expect((await prisma.paymentReceipt.findFirstOrThrow({ where: { signupId: "signup_hagikgik" } })).fileKey).toBeNull();
    clock.set(new Date(start)); // the worker claims rows due by the real time
    await prisma.outboxMessage.deleteMany({ where: { kind: { not: "storage.delete" } } }); // the seed's queued texts come first in a batch
    await prisma.outboxMessage.updateMany({ data: { availableAt: new Date(start - 60_000) } });
    await app.get(OutboxWorker).drain();
    expect(await app.get(FileStorage).get(fileKey!)).toBeUndefined();
  });

  it("deletes a sign-up's files 30 days after its rejection, keeping its record", async () => {
    const submit = async (n: string) => {
      const data = {
        account: { name: `Ngipin ${n} Dental`, contactEmail: `hello@${n}.demo`, tin: "567-890-123", tier: "small" },
        branch: { name: "Tagaytay", address: "1 Aguinaldo Hi-way, Tagaytay", phone: "(046) 483 0000", openingHours: DEFAULT_OPENING_HOURS },
        owner: { fullName: `Dr. ${n} Cruz`, email: `owner@${n}.demo`, role: "admin" },
        branding: { choice: "designed", brief: "Pastel teeth" },
        acceptTerms: true,
      };
      const res = await http().post("/api/signups").field("data", JSON.stringify(data)).attach("reference", PNG, { filename: "ref.png", contentType: "image/png" });
      expect(res.status).toBe(201);
      return prisma.signup.findUniqueOrThrow({ where: { reference: res.body.reference } });
    };
    const rejectSignup = (id: string) => http().post(`/api/operator/signups/${id}/reject`).set("Cookie", op).send({ reason: "Duplicate" });
    const old = await submit("purge");
    const recent = await submit("kept");
    const key = (old.referenceKeys as string[])[0]!;
    expect((await rejectSignup(old.id)).status).toBe(200);
    clock.set(new Date(start + 2 * 86_400_000));
    op = await asOperator(app);
    expect((await rejectSignup(recent.id)).status).toBe(200);
    clock.set(new Date(start + 31 * 86_400_000)); // 31 days after the first rejection, 29 after the second
    expect(await app.get(SignupsService).purgeRejectedFiles()).toBe(1);
    const gone = await prisma.signup.findUniqueOrThrow({ where: { id: old.id } });
    expect([gone.status, gone.rejectionReason, gone.filesDeletedAt !== null, gone.referenceKeys]).toEqual(["rejected", "Duplicate", true, []]);
    const kept = await prisma.signup.findUniqueOrThrow({ where: { id: recent.id } });
    expect([kept.filesDeletedAt, (kept.referenceKeys as string[]).length]).toEqual([null, 1]);
    op = await asOperator(app);
    const res = await http().get(`/api/operator/signups/${old.id}/files/${encodeURIComponent(key)}`).set("Cookie", op);
    expect([res.status, res.text]).toEqual([404, "That file isn't part of this sign-up"]);
  });

  it("rejects a sign-up still unpaid 14 days after it was sent, freeing its name, and leaves one whose receipt waits (#17)", async () => {
    const data = (n: string) => ({
      account: { name: `Ngipin ${n} Dental`, contactEmail: `hello@${n}.demo`, tin: "567-890-123", tier: "small" },
      branch: { name: "Tagaytay", address: "1 Aguinaldo Hi-way, Tagaytay", phone: "(046) 483 0000", openingHours: DEFAULT_OPENING_HOURS },
      owner: { fullName: `Dr. ${n} Cruz`, email: `owner@${n}.demo`, role: "admin" },
      branding: { choice: "default" },
      acceptTerms: true,
    });
    const submit = async (n: string) => {
      const res = await http().post("/api/signups").field("data", JSON.stringify(data(n)));
      expect(res.status).toBe(201);
      return SignupStatusView.parse(res.body).reference;
    };
    const statusOf = async (reference: string) => SignupStatusView.parse((await http().get(`/api/signups/${reference}`)).body);
    const old = await submit("unpaid");
    const checking = await submit("checking");
    expect((await upload(http().post(`/api/signups/${checking}/receipts`), "BPI-14")).status).toBe(201);
    clock.set(new Date(start + 3 * 86_400_000));
    const recent = await submit("recent");
    const signups = app.get(SignupsService);
    clock.set(new Date(start + 13 * 86_400_000));
    expect(await signups.expireUnpaid()).toBe(1); // only the seeded Hagikgik, sent 3 days before the seed: 16 days now
    clock.set(new Date(start + 15 * 86_400_000));
    expect(await signups.expireUnpaid()).toBe(1); // "unpaid", 15 days; "recent" is 12 days old
    expect(await signups.expireUnpaid()).toBe(0); // idempotent
    expect(await statusOf(old)).toMatchObject({ status: "rejected", rejectionReason: UNPAID_SIGNUP_REASON });
    expect((await statusOf(HAGIKGIK)).rejectionReason).toBe(UNPAID_SIGNUP_REASON);
    expect([(await statusOf(recent)).status, (await statusOf(checking)).status]).toEqual(["waiting", "waiting"]);
    await prisma.rateLimitCounter.deleteMany();
    expect((await http().post("/api/signups").field("data", JSON.stringify(data("unpaid")))).status).toBe(201); // the name and email are free again
    // Its files go 30 days after the rejection, as any rejected sign-up's.
    clock.set(new Date(start + 44 * 86_400_000));
    expect(await signups.purgeRejectedFiles()).toBe(1); // Hagikgik, rejected 31 days ago; "unpaid" 29
    clock.set(new Date(start + 45 * 86_400_000));
    expect(await signups.purgeRejectedFiles()).toBe(1);
  });

  it("returns the slot when an unpaid sign-up expires", async () => {
    await prisma.platformSettings.update({ where: { id: "primolar" }, data: { foundingSlotsLeft: 1 } });
    const input = {
      account: { name: "Ngipin Promo Dental", contactEmail: "hello@promo.demo", tin: "567-890-123", tier: "small" },
      branch: { name: "Tagaytay", address: "1 Aguinaldo Hi-way, Tagaytay", phone: "(046) 483 0000", openingHours: DEFAULT_OPENING_HOURS },
      owner: { fullName: "Dr. Promo Cruz", email: "owner@promo.demo", role: "admin" },
      branding: { choice: "default" },
      acceptTerms: true,
    };
    const res = await http().post("/api/signups").field("data", JSON.stringify(input));
    expect(SignupStatusView.parse(res.body).quote.foundingPromo).toBeDefined();
    const slots = async () => (await prisma.platformSettings.findUniqueOrThrow({ where: { id: "primolar" } })).foundingSlotsLeft;
    expect(await slots()).toBe(0);
    clock.set(new Date(start + 15 * 86_400_000));
    expect(await app.get(SignupsService).expireUnpaid()).toBe(2); // it and the seeded Hagikgik, which held no slot
    expect(SignupStatusView.parse((await http().get(`/api/signups/${res.body.reference}`)).body)).toMatchObject({ status: "rejected", rejectionReason: UNPAID_SIGNUP_REASON });
    expect(await slots()).toBe(1);
  });
});
