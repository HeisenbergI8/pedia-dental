import type { INestApplication } from "@nestjs/common";
import { DEMO_CLINIC_ID, DEMO_PASSWORD, seedPlatform } from "@pedia/seed";
import {
  ACCOUNT_TEXT_LIMITS, ClinicContext, FAILURE, PORTAL_LINK_LIFETIME_MS, Patient, PortalInvite, PortalResetLink, RESET_CODE_WRONG, RESET_LIMIT_MESSAGE, TEXTS_OFF_INVITE, resetNeedsActive,
  type RegisterPatientInput,
} from "@pedia/shared";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Hasher } from "../../src/auth/hashing";
import { FixedClock } from "../../src/common/clock";
import { MESSAGE_SEND } from "../../src/message-queue/message.rows";
import { MessageQueueService } from "../../src/message-queue/message-queue.service";
import { SMS_PROVIDER, type SmsProvider, type SmsSend } from "../../src/message-queue/sms-provider";
import { OutboxWorker } from "../../src/outbox/outbox.worker";
import { PrismaService } from "../../src/prisma/prisma.service";
import { runInTransaction } from "../../src/prisma/transaction";
import { seedDatabase } from "../../src/seed/seed-database";
import { inClinic, resetDatabase } from "./support/database";
import { createIntApp } from "./support/int-app";

// Texts off (2026-12-21): two API instances on one database, one with texts on (local, as today) and one forced off.
const platform = seedPlatform();
const at = (local: string) => new Date(`${local}+08:00`); // Manila wall time
const TEN = at("2026-10-20T10:00:00"); // inside sending hours, so nothing waits for the morning
const clock = new FixedClock(TEN);
const WEB = "https://web.example.test";
const pw = (n: number) => `EXAMPLE-pw-${n}`;

let on: INestApplication;
let off: INestApplication;
let prisma: PrismaService;
const calls: SmsSend[] = [];

beforeAll(async () => {
  const env = { DEMO_LOGINS: "true", WEB_URL: WEB };
  [on, off] = await Promise.all([createIntApp({ clock, env: { ...env, SMS_SENDER_NAME: "PRIMOLAR" } }), createIntApp({ clock, env: { ...env, TEXTS_OFF: "true" } })]);
  prisma = on.get(PrismaService);
  await resetDatabase(prisma);
  await seedDatabase(prisma, new Hasher(), { DEMO_LOGINS: true }, platform);
  await prisma.outboxMessage.updateMany({ where: { kind: MESSAGE_SEND }, data: { status: "done" } }); // the seed's texts
  for (const app of [on, off]) {
    vi.spyOn(app.get<SmsProvider>(SMS_PROVIDER), "send").mockImplementation(async (sms) => {
      calls.push(sms);
      return { providerRef: `test:${sms.messageId}`, segments: 1 };
    });
  }
}, 60_000);
afterAll(async () => {
  await Promise.all([on.close(), off.close()]);
});
beforeEach(async () => {
  clock.set(TEN);
  calls.length = 0;
  await prisma.rateLimitCounter.deleteMany();
});

const http = (app: INestApplication) => request(app.getHttpServer());
const cookieOf = (res: request.Response) => ([] as string[]).concat(res.headers["set-cookie"] ?? []).find((c) => c.startsWith("pd_session="))!.split(";")[0]!;
const signIn = async (email: string) => cookieOf(await http(on).post("/api/auth/login").send({ email, password: DEMO_PASSWORD, clinicId: DEMO_CLINIC_ID }));
const drain = async (app: INestApplication) => {
  while ((await app.get(OutboxWorker).drain()) > 0);
};
const tokenIn = (link: string) => link.split("#t=")[1]!;
const child = platform.tenants[DEMO_CLINIC_ID]!.patients.find((p) => !p.privacyChoices?.some((c) => !c.reminders) && /^09\d{9}$/.test(p.guardians.find((g) => g.isPrimary)!.phone))!;
/** A birthday text due now (no appointment needed), queued through `app`. */
const queueOne = async (app: INestApplication) =>
  (await inClinic(DEMO_CLINIC_ID, () =>
    runInTransaction(app.get(PrismaService), (tx) => app.get(MessageQueueService).queue(tx, { kind: "birthday", patientId: child.id, sendAt: clock.now().toISOString() }, child)),
  ))!.id;
const message = (id: string) => inClinic(DEMO_CLINIC_ID, () => prisma.message.findUniqueOrThrow({ where: { id } }));

let desk = "";
/** A new child with two guardians: a mother on `phone` and a father on a landline. */
async function family(name: string, phone: string) {
  const input: RegisterPatientInput = {
    firstName: name, lastName: "Off", birthDate: "2019-03-14", sex: "female", address: "",
    guardians: [
      { id: `g_m_${name}`, fullName: `Rosa ${name}`, relationship: "Mother", phone, isPrimary: true },
      { id: `g_f_${name}`, fullName: `Jun ${name}`, relationship: "Father", phone: "(046) 471 2580", isPrimary: false },
    ],
    emergencyContact: { name: "", phone: "" }, allergies: [], medicalConditions: [], medications: [], alerts: [],
    dentalHistory: { previousClinic: "", notes: "" },
    privacyConsent: { guardianId: `g_m_${name}`, photos: true, reminders: true, confirmed: true },
  };
  const res = await http(off).post("/api/patients").set("Cookie", desk).send(input);
  expect(res.status).toBe(201);
  return Patient.parse(res.body);
}
const invite = (id: string, g: string) => http(off).post(`/api/patients/${id}/guardians/${g}/portal-invite`).set("Cookie", desk);
const resetQr = (id: string, g: string, cookie = desk) => http(off).post(`/api/patients/${id}/guardians/${g}/portal-reset`).set("Cookie", cookie);
/** A family whose mother set her password from a QR invite, all while texts are off: an active parent. */
async function activeParent(name: string, phone: string) {
  const kid = await family(name, phone);
  const { link } = PortalInvite.parse((await invite(kid.id, `g_m_${name}`).send({ delivery: "qr" })).body);
  expect((await http(off).post("/api/auth/password-link/accept").send({ token: tokenIn(link!), password: pw(1) })).status).toBe(200);
  return kid;
}

describe("texts off (2026-12-21)", () => {
  beforeAll(async () => {
    desk = await signIn("frontdesk@gmail.com");
  });

  it("tells every staff member whether texts are on (texts off)", async () => {
    expect(ClinicContext.parse((await http(on).get("/api/clinic").set("Cookie", desk)).body).textsOn).toBe(true);
    expect(ClinicContext.parse((await http(off).get("/api/clinic").set("Cookie", desk)).body).textsOn).toBe(false);
  });

  it("fails a template text as not sent while texts are off, counting nothing (texts off)", async () => {
    const id = await queueOne(off);
    await drain(off);
    expect(calls).toHaveLength(0);
    expect(await message(id)).toMatchObject({ status: "failed", failureReason: FAILURE.textsOff, dispatchedAt: null, segments: null });
    // Never "no contact": a clinic-side failure is left out of the child's last tried text.
    const last = await inClinic(DEMO_CLINIC_ID, () => off.get(MessageQueueService).lastTried([child.id]));
    expect(last.some((m) => m.status === "failed" && m.sendAt === clock.now().toISOString())).toBe(false);
  });

  it("decides at send time: a text queued while texts were off still goes once they are on (texts off)", async () => {
    const id = await queueOne(off);
    await drain(on);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.body).toMatch(/^PRIMOLAR: \S/); // Smart drops a text that doesn't start with the sender name
    expect(await message(id)).toMatchObject({ status: "sent" });
  });

  it("refuses a texted invite with 409 while texts are off; a QR invite works (texts off)", async () => {
    const kid = await family("Oy", "09170000051");
    const texted = await invite(kid.id, "g_m_Oy");
    expect([texted.status, texted.text]).toEqual([409, TEXTS_OFF_INVITE]);
    const qr = await invite(kid.id, "g_m_Oy").send({ delivery: "qr" });
    expect(qr.status).toBe(200);
    expect(PortalInvite.parse(qr.body).link).toMatch(new RegExp(`^${WEB}/set-password#t=[\\w-]{32}$`));
  });

  it("answers 202 and texts nothing while texts are off (texts off)", async () => {
    await activeParent("Py", "09170000052");
    const links = () => prisma.portalLink.count({ where: { guardianId: "g_m_Py", purpose: "reset" } });
    const texts = () => inClinic(DEMO_CLINIC_ID, () => prisma.message.count({ where: { kind: "password_reset", to: "09170000052" } }));
    const [l0, t0] = [await links(), await texts()];
    expect((await http(off).post("/api/auth/password-reset").send({ login: "09170000052" })).status).toBe(202);
    await drain(off);
    expect([await links(), await texts(), calls.length]).toEqual([l0, t0, 0]);
    const code = await http(off).post("/api/auth/password-code").send({ login: "09170000052", code: "482913" });
    expect([code.status, code.text]).toEqual([400, RESET_CODE_WRONG]); // the ordinary answer: nothing says texts are off
  });

  it("fails the number-change warning while texts are off, so staff can send it from the clinic phone (texts off)", async () => {
    const kid = await activeParent("Qy", "09170000053");
    const res = await http(off).patch(`/api/patients/${kid.id}`).set("Cookie", desk).send({ phone: "09170000054", nickname: "", tags: [], alerts: [] });
    expect(res.status).toBe(200);
    await drain(off);
    expect(calls).toHaveLength(0);
    const warning = await inClinic(DEMO_CLINIC_ID, () => prisma.message.findFirstOrThrow({ where: { kind: "sign_in_changed", to: "09170000053" } }));
    expect(warning).toMatchObject({ status: "failed", failureReason: FAILURE.textsOff });
  });

  it("shows a reset QR link for an active parent and stops the older one; the link resets the password once (texts off)", async () => {
    const kid = await activeParent("Ry", "09170000055");
    const first = await resetQr(kid.id, "g_m_Ry");
    expect(first.status).toBe(200);
    const one = PortalResetLink.parse(first.body);
    expect(one.expiresAt).toBe(new Date(TEN.getTime() + PORTAL_LINK_LIFETIME_MS.reset).toISOString());
    const two = PortalResetLink.parse((await resetQr(kid.id, "g_m_Ry")).body);
    const check = (link: string) => http(off).post("/api/auth/password-link").send({ token: tokenIn(link) });
    expect((await check(one.link)).status).toBe(410);
    expect((await check(two.link)).body).toMatchObject({ purpose: "reset" });
    expect((await http(off).post("/api/auth/password-link/accept").send({ token: tokenIn(two.link), password: pw(2) })).status).toBe(200);
    expect((await http(off).post("/api/auth/login").send({ email: "09170000055", password: pw(2) })).status).toBe(200);
    expect((await http(off).post("/api/auth/password-link/accept").send({ token: tokenIn(two.link), password: pw(3) })).status).toBe(410);
    const audit = await inClinic(DEMO_CLINIC_ID, () => prisma.auditEvent.count({ where: { record: "Password reset (QR at the desk)", patientId: kid.id } }));
    expect(audit).toBe(2);
    expect(calls).toHaveLength(0);
  });

  it("refuses a reset QR for a parent who isn't active, past the clinic's daily ceiling, and to a dentist (texts off)", async () => {
    const kid = await activeParent("Sy", "09170000056");
    const father = await resetQr(kid.id, "g_f_Sy");
    expect([father.status, father.text]).toEqual([409, resetNeedsActive("Jun Sy")]);
    await prisma.portalLink.createMany({
      data: Array.from({ length: ACCOUNT_TEXT_LIMITS.resetsPerClinic }, () => ({ clinicId: DEMO_CLINIC_ID, guardianId: "g_filler", purpose: "reset" as const, createdAt: clock.now(), expiresAt: clock.now() })),
    });
    try {
      const full = await resetQr(kid.id, "g_m_Sy");
      expect([full.status, full.text]).toEqual([429, RESET_LIMIT_MESSAGE]);
    } finally {
      await prisma.portalLink.deleteMany({ where: { guardianId: "g_filler" } });
    }
    expect((await resetQr(kid.id, "g_m_Sy", await signIn("dentist@gmail.com"))).status).toBe(403);
  });
});
