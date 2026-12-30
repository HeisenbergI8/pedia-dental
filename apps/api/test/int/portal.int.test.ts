import { createHash } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { DEMO_PASSWORD, seedPlatform } from "@pedia/seed";
import {
  ACCOUNT_TEXT_LIMITS, DemoTexts, FORGOT_PASSWORD_PATH, Message, PORTAL_LINK_LIFETIME_MS, PasswordLink, Patient, PatientPage, PortalAccess, PortalInvite, PortalResetLink, RESET_CODE, RESET_CODE_LIMIT, RESET_CODE_TRIES_PER_HOUR,
  INVITE_QR_ONLY, LINK_MARK, RESET_CODE_WRONG, ResetCodeResult, Session, inviteLimitMessage, numberChangedText, type RegisterPatientInput,
} from "@pedia/shared";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Hasher } from "../../src/auth/hashing";
import { FixedClock } from "../../src/common/clock";
import { MESSAGE_SEND } from "../../src/message-queue/message.rows";
import { SMS_PROVIDER, SmsRejected, SmsUnavailable, type SmsProvider, type SmsSend } from "../../src/message-queue/sms-provider";
import { OutboxWorker } from "../../src/outbox/outbox.worker";
import { PrismaService } from "../../src/prisma/prisma.service";
import { seedDatabase } from "../../src/seed/seed-database";
import { inClinic, resetDatabase } from "./support/database";
import { createIntApp } from "./support/int-app";

// B11 on MySQL: invites, links and codes, first sign-in, resets, turn off. The cases share one database in order.
const at = (local: string) => new Date(`${local}+08:00`); // Manila wall time
const NIGHT = at("2026-10-20T22:00:00"); // outside sending hours: account texts go anyway (decision 12)
const clock = new FixedClock(NIGHT);
const WEB = "https://web.example.test";
/** Obviously fake test passwords (8+ characters, the staff rule). */
const pw = (n: number) => `EXAMPLE-pw-${n}`;

let app: INestApplication;
let prisma: PrismaService;
const calls: SmsSend[] = [];
let outcomes: ("ok" | Error)[] = [];

beforeAll(async () => {
  app = await createIntApp({ clock, env: { DEMO_LOGINS: "true", WEB_URL: WEB } });
  prisma = app.get(PrismaService);
  await resetDatabase(prisma);
  await seedDatabase(prisma, new Hasher(), { DEMO_LOGINS: true }, seedPlatform());
  await prisma.outboxMessage.updateMany({ where: { kind: MESSAGE_SEND }, data: { status: "done" } }); // the seed's texts
  vi.spyOn(app.get<SmsProvider>(SMS_PROVIDER), "send").mockImplementation(async (sms) => {
    calls.push(sms);
    const outcome = outcomes.shift() ?? "ok";
    if (outcome !== "ok") throw outcome;
    return { providerRef: `test:${sms.messageId}`, segments: 2 };
  });
}, 60_000);
afterAll(() => app.close());
beforeEach(async () => {
  clock.set(NIGHT);
  calls.length = 0;
  outcomes = [];
  await prisma.rateLimitCounter.deleteMany();
});

const http = () => request(app.getHttpServer());
const cookieOf = (res: request.Response) => ([] as string[]).concat(res.headers["set-cookie"] ?? []).find((c) => c.startsWith("pd_session="))!.split(";")[0]!;
const signIn = async (email: string, password = DEMO_PASSWORD) => cookieOf(await http().post("/api/auth/login").send({ email, password, clinicId: "clinic_demo" }));
const drain = async () => {
  while ((await app.get(OutboxWorker).drain()) > 0);
};
/** The token the parent's phone received last, from the provider's call (the database never holds it). */
const lastToken = (number?: string) => calls.filter((c) => !number || c.number === number).at(-1)!.body.split("#t=")[1]!;
const check = (token: string) => http().post("/api/auth/password-link").send({ token });
const accept = (token: string, password: string) => http().post("/api/auth/password-link/accept").send({ token, password });
const reset = (value: string) => http().post("/api/auth/password-reset").send({ login: value });
/** The 6-digit code this number was texted last, from the provider's call. */
const lastCode = (number: string) => calls.filter((c) => c.number === number).at(-1)!.body.match(/Your code is (\d{6})\./)![1]!;
const tryCode = (value: string, code: string) => http().post("/api/auth/password-code").send({ login: value, code });
const tokenFromCode = async (value: string, code: string) => ResetCodeResult.parse((await tryCode(value, code)).body).token;
/** `n` codes that aren't `right`. */
const wrongCodes = (right: string, n: number) => Array.from({ length: n }, (_, i) => String((Number(right) + 1 + i) % 1_000_000).padStart(6, "0"));
const login = (email: string, password: string) => http().post("/api/auth/login").send({ email, password });

let desk = "";
/** A new child with two guardians: a mother on `phone` and a father on a landline. */
async function family(name: string, phone: string, reminders = true, email?: string, cookie = desk) {
  const input: RegisterPatientInput = {
    firstName: name, lastName: "Portal", birthDate: "2019-03-14", sex: "female", address: "",
    guardians: [
      { id: `g_m_${name}`, fullName: `Rosa ${name}`, relationship: "Mother", phone, email, isPrimary: true },
      { id: `g_f_${name}`, fullName: `Jun ${name}`, relationship: "Father", phone: "(046) 471 2580", isPrimary: false },
    ],
    emergencyContact: { name: "", phone: "" }, allergies: [], medicalConditions: [], medications: [], alerts: [],
    dentalHistory: { previousClinic: "", notes: "" },
    privacyConsent: { guardianId: `g_m_${name}`, photos: true, reminders, confirmed: true },
  };
  const res = await http().post("/api/patients").set("Cookie", cookie).send(input);
  expect(res.status).toBe(201);
  return Patient.parse(res.body);
}
const access = async (id: string) => PortalAccess.array().parse((await http().get(`/api/patients/${id}/portal-access`).set("Cookie", desk)).body);
/** The invite route with no body, as an old page posts it. */
const inviteRaw = (id: string, g: string, cookie = desk) => http().post(`/api/patients/${id}/guardians/${g}/portal-invite`).set("Cookie", cookie);
const invite = (id: string, g: string, cookie = desk) => inviteRaw(id, g, cookie).send({ delivery: "qr" });
/** Invites, and the token of the link staff are handed. */
const invitedToken = async (id: string, g: string, cookie = desk) => PortalInvite.parse((await invite(id, g, cookie)).body).link.split("#t=")[1]!;
/** An invited mother whose invite text is still waiting, as the release before 2026-12-30 left them. */
async function oldInviteText(patientId: string, name: string, phone: string) {
  const now = clock.now();
  await inClinic("clinic_demo", async () => {
    const own = { clinicId: "clinic_demo", guardianId: `g_m_${name}` };
    await prisma.portalAccount.create({ data: { ...own, state: "invited", invitedAt: now, invitedBy: "Liza Cruz" } });
    const link = await prisma.portalLink.create({ data: { ...own, purpose: "invite", createdAt: now, expiresAt: new Date(now.getTime() + PORTAL_LINK_LIFETIME_MS.invite) } });
    const text = await prisma.message.create({
      data: {
        clinicId: "clinic_demo", patientId, kind: "portal_invite", channel: "sms", to: phone, recipientName: `Rosa ${name}`, linkId: link.id,
        body: `Parent portal invite from Bulilit for ${name}. Set your password within 72 hours: ${LINK_MARK}`, status: "queued", sendAt: now, createdAt: now,
      },
    });
    await prisma.outboxMessage.create({ data: { kind: MESSAGE_SEND, payload: { messageId: text.id }, clinicId: "clinic_demo", availableAt: now, createdAt: now } });
  });
}
const turnOff = (id: string, g: string) => http().post(`/api/patients/${id}/guardians/${g}/portal-off`).set("Cookie", desk);
/** A family whose mother has accepted her invite: an active portal login on `phone`. */
async function activeFamily(name: string, phone: string, cookie = desk) {
  const kid = await family(name, phone, true, undefined, cookie);
  expect((await accept(await invitedToken(kid.id, `g_m_${name}`, cookie), pw(30))).status).toBe(200);
  return kid;
}

describe("portal invitations on MySQL (B11)", () => {
  beforeAll(async () => {
    desk = await signIn("frontdesk@gmail.com");
  });

  it("shows a new family as not invited, with the landline blocked (decisions 1, 17)", async () => {
    const kid = await family("Ana", "09170000001");
    const [mother, father] = await access(kid.id);
    expect(mother).toEqual({ guardianId: "g_m_Ana", state: "not_invited" });
    expect(father).toMatchObject({ state: "not_invited", blocked: "Add a mobile number for Jun Ana to invite them" });
    expect((await access("patient_sibling"))[0]).toMatchObject({ state: "active" }); // a seeded parent (decision 13)
  });

  it("hands staff an invite's link at any hour, even for a family that declined reminders, keeping only its hash (decisions 12, 20, E5)", async () => {
    const kid = await family("Bo", "09170000002", false);
    const res = PortalInvite.parse((await invite(kid.id, "g_m_Bo")).body);
    expect(res).toMatchObject({ state: "invited", inviteExpiresAt: new Date(NIGHT.getTime() + 72 * 3_600_000).toISOString() });
    expect(res.link).toMatch(new RegExp(`^${WEB}/set-password#t=[\\w-]{32}$`));
    await drain();
    expect(calls).toHaveLength(0);
    expect(Message.array().parse((await http().get(`/api/messages?patientId=${kid.id}`).set("Cookie", desk)).body)).toEqual([]);
    const token = res.link.split("#t=")[1]!;
    const stored = await prisma.portalLink.findFirstOrThrow({ where: { guardianId: "g_m_Bo" } });
    expect(stored.tokenHash).toBe(createHash("sha256").update(token).digest("hex"));
    expect(stored.demoToken).toBe(token); // DEMO_LOGINS only (E6)
    expect(DemoTexts.parse((await http().get("/api/auth/demo-texts").set("Cookie", desk)).body).texts[0]).toMatchObject({ name: "Rosa Bo", purpose: "invite" }); // audit #23: staff only
  });

  it("checks the link, sets the password, signs in with the notice step, and works once (CHUNKS B11 done-when)", async () => {
    const kid = await family("Cy", "0917 000 0003");
    const token = await invitedToken(kid.id, "g_m_Cy");
    expect(PasswordLink.parse((await check(token)).body)).toEqual({ purpose: "invite", name: "Rosa Cy", clinicName: expect.any(String), login: "0917 ••• 0003" });
    const first = await accept(token, pw(1));
    expect(first.status).toBe(200);
    expect(Session.parse(first.body).user).toMatchObject({ role: "parent", guardianId: "g_m_Cy", mustAcknowledge: "notice" });
    expect([(await accept(token, pw(2))).status, (await check(token)).status]).toEqual([410, 410]);
    expect((await login("09170000003", pw(1))).status).toBe(200);
    expect((await login("09170000003", DEMO_PASSWORD)).status).toBe(401); // their own password, not the demo one
    expect((await access(kid.id))[0]).toMatchObject({ state: "active" });
    // Another family's child: 403 (the guard's own-scope check).
    const parent = cookieOf(first);
    const other = await inClinic("clinic_demo", () => prisma.patient.findFirstOrThrow({ where: { id: { not: kid.id } }, select: { id: true } }));
    expect((await http().get(`/api/patients/${other.id}`).set("Cookie", parent)).status).toBe(403);
  });

  it("shows a QR invite's link once, texts nothing, and the link signs the parent up; a later invite stops it (2026-12-02)", async () => {
    const kid = await family("Qr", "09170000097");
    const shown = await invite(kid.id, "g_m_Qr");
    expect(shown.status).toBe(200);
    const body = PortalInvite.parse(shown.body);
    expect(body).toMatchObject({ state: "invited", inviteExpiresAt: new Date(NIGHT.getTime() + 72 * 3_600_000).toISOString() });
    expect(body.link).toMatch(new RegExp(`^${WEB}/set-password#t=[\\w-]{32}$`));
    await drain();
    expect(calls.filter((c) => c.number === "639170000097")).toHaveLength(0);
    expect(Message.array().parse((await http().get(`/api/messages?patientId=${kid.id}`).set("Cookie", desk)).body)).toEqual([]);
    const token = body.link.split("#t=")[1]!;
    const stored = await prisma.portalLink.findFirstOrThrow({ where: { guardianId: "g_m_Qr" } });
    expect(stored.tokenHash).toHaveLength(64);
    expect((await access(kid.id))[0]).not.toHaveProperty("link"); // shown once: the status never carries it
    // A later invite stops it; that one's link then signs the parent up, once.
    await invite(kid.id, "g_m_Qr");
    expect((await check(token)).status).toBe(410);
    const again = PortalInvite.parse((await invite(kid.id, "g_m_Qr")).body).link.split("#t=")[1]!;
    expect((await accept(again, pw(9))).status).toBe(200);
    expect((await accept(again, pw(8))).status).toBe(410);
    expect((await login("09170000097", pw(9))).status).toBe(200);
  });

  it("refuses an unknown delivery with a 400 and changes nothing", async () => {
    const kid = await family("Qx", "09170000098");
    expect((await inviteRaw(kid.id, "g_m_Qx").send({ delivery: "email" })).status).toBe(400);
    expect((await inviteRaw(kid.id, "g_m_Qx").set("Content-Type", "application/json").send("null")).status).toBe(400);
    expect((await inviteRaw(kid.id, "g_m_Qx").set("Content-Type", "application/json").send("{bad")).status).toBe(400);
    expect((await access(kid.id))[0]).toMatchObject({ state: "not_invited" });
  });

  it("refuses a texted invite, asked for by name or with no body, and changes nothing (old pages)", async () => {
    const kid = await family("Qo", "09170000096");
    const token = await invitedToken(kid.id, "g_m_Qo");
    const state = async () => ({
      access: await access(kid.id),
      links: await prisma.portalLink.findMany({ where: { guardianId: "g_m_Qo" } }),
      texts: await inClinic("clinic_demo", () => prisma.message.count({ where: { patientId: kid.id } })),
      audited: await inClinic("clinic_demo", () => prisma.auditEvent.count({ where: { record: "Portal invitation", patientId: kid.id } })),
    });
    const before = await state();
    for (const res of [
      await inviteRaw(kid.id, "g_m_Qo").send({ delivery: "text" }), await inviteRaw(kid.id, "g_m_Qo").send({}), await inviteRaw(kid.id, "g_m_Qo"),
    ]) expect([res.status, res.text]).toEqual([409, INVITE_QR_ONLY]);
    await drain();
    expect(calls).toHaveLength(0);
    expect(await state()).toEqual(before);
    expect((await check(token)).status).toBe(200); // the link staff already gave still works
  });

  it("makes only the newest link work, and a resend withdraws an invite text still waiting (decision 5)", async () => {
    const kid = await family("Di", "09170000004");
    const first = await invitedToken(kid.id, "g_m_Di");
    const second = await invitedToken(kid.id, "g_m_Di");
    expect([(await check(first)).status, (await check(second)).status]).toEqual([410, 200]);

    const early = await family("Dy", "09170000016");
    await oldInviteText(early.id, "Dy", "09170000016");
    const token = await invitedToken(early.id, "g_m_Dy");
    await drain();
    expect(calls).toHaveLength(0);
    const log = Message.array().parse((await http().get(`/api/messages?patientId=${early.id}`).set("Cookie", desk)).body);
    expect(log.map((m) => [m.kind, m.status])).toEqual([["portal_invite", "cancelled"]]);
    expect((await check(token)).status).toBe(200);
  });

  it("still sends an invite text queued before texted invites ended, and keeps it in the log", async () => {
    const kid = await family("Dz", "09170000095");
    await oldInviteText(kid.id, "Dz", "09170000095");
    await drain();
    expect(calls.map((c) => c.number)).toEqual(["639170000095"]);
    const [logged] = Message.array().parse((await http().get(`/api/messages?patientId=${kid.id}`).set("Cookie", desk)).body);
    expect(logged).toMatchObject({ kind: "portal_invite", status: "sent" });
    expect(logged!.body).toContain(LINK_MARK);
    expect(logged!.body).not.toContain("#t=");
    const texted = lastToken();
    expect((await check(texted)).status).toBe(200);
    await invite(kid.id, "g_m_Dz");
    expect((await check(texted)).status).toBe(410);
  });

  it("refuses a second guardian on a number another parent uses, under parallel invites too (decision 14)", async () => {
    const one = await family("Ed", "09170000005");
    const two = await family("Fe", "0917-000-0005");
    const res = await Promise.all([invite(one.id, "g_m_Ed"), invite(two.id, "g_m_Fe")]);
    expect(res.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(res.find((r) => r.status === 409)!.text).toMatch(/is already used for the portal by Rosa (Ed|Fe)/);
    const blocked = res[0]!.status === 409 ? one : two;
    expect((await access(blocked.id))[0]!.blocked).toMatch(/Rosa (Ed|Fe)/);
    const sibling = seedPlatform().tenants.clinic_demo!.patients.find((p) => p.id === "patient_sibling")!;
    expect((await invite(sibling.id, sibling.guardians[0]!.id)).status).toBe(409); // already active
  });

  it("lets one of two parallel accepts of one link through (single use under a race)", async () => {
    const kid = await family("Gi", "09170000006");
    const token = await invitedToken(kid.id, "g_m_Gi");
    const res = await Promise.all([accept(token, pw(3)), accept(token, pw(4))]);
    expect(res.map((r) => r.status).sort()).toEqual([200, 410]);
  });

  it("turns access off: the parent is signed out and can be invited again (decision 18)", async () => {
    const kid = await family("Ha", "09170000007");
    const parent = cookieOf(await accept(await invitedToken(kid.id, "g_m_Ha"), pw(5)));
    expect((await http().get("/api/auth/me").set("Cookie", parent)).status).toBe(200);
    expect(PortalAccess.parse((await turnOff(kid.id, "g_m_Ha")).body).state).toBe("off");
    expect((await http().get("/api/auth/me").set("Cookie", parent)).status).toBe(401);
    expect((await login("09170000007", pw(5))).status).toBe(401);
    expect((await turnOff(kid.id, "g_m_Ha")).status).toBe(409);
    expect(PortalAccess.parse((await invite(kid.id, "g_m_Ha")).body).state).toBe("invited");
  });

  it("stops an invite link made before staff change the number (decision 15, B11 audit)", async () => {
    const kid = await family("Ku", "09170000010");
    const stale = await invitedToken(kid.id, "g_m_Ku");
    const quick = (phone: string) => http().patch(`/api/patients/${kid.id}`).set("Cookie", desk).send({ phone, nickname: "", tags: [], alerts: [] });
    expect((await quick("09170000011")).status).toBe(200); // a typo fixed: the link may have gone to someone else
    expect((await check(stale)).status).toBe(410);
    const [status] = await access(kid.id);
    expect([status!.state, status!.blocked, status!.inviteExpiresAt]).toEqual(["invited", undefined, undefined]); // staff resend it
    const parent = cookieOf(await accept(await invitedToken(kid.id, "g_m_Ku"), pw(10)));
    // A reset code texted before a number change stops too.
    expect((await http().post("/api/auth/password-reset").send({ login: "09170000011" })).status).toBe(202);
    await drain();
    const code = lastCode("639170000011");
    expect((await quick("09170000012")).status).toBe(200);
    expect([(await tryCode("09170000012", code)).status, (await http().get("/api/auth/me").set("Cookie", parent)).status]).toEqual([400, 401]);
  });

  it("lets an invite lapse after 72 hours, a texted code after 10 minutes and a desk QR reset after 30 (decisions 5, 6)", async () => {
    const kid = await family("La", "09170000013");
    const token = await invitedToken(kid.id, "g_m_La");
    clock.set(new Date(NIGHT.getTime() + 72 * 3_600_000 + 1000));
    desk = await signIn("frontdesk@gmail.com"); // three days on, the morning's session has ended
    expect((await check(token)).status).toBe(410);
    expect((await access(kid.id))[0]).toMatchObject({ state: "invited" });
    await accept(await invitedToken(kid.id, "g_m_La"), pw(11)); // resent after it lapsed
    expect((await http().post("/api/auth/password-reset").send({ login: "09170000013" })).status).toBe(202);
    await drain();
    const code = lastCode("639170000013");
    clock.set(new Date(clock.now().getTime() + 10 * 60_000 + 1000));
    expect((await tryCode("09170000013", code)).status).toBe(400);
    const qr = await http().post(`/api/patients/${kid.id}/guardians/g_m_La/portal-reset`).set("Cookie", desk);
    const shown = PortalResetLink.parse(qr.body).link.split("#t=")[1]!;
    clock.set(new Date(clock.now().getTime() + 29 * 60_000));
    expect((await check(shown)).status).toBe(200);
    clock.set(new Date(clock.now().getTime() + 60_000 + 1000));
    expect((await check(shown)).status).toBe(410);
    clock.set(NIGHT);
    desk = await signIn("frontdesk@gmail.com");
  });

  it("leaves a parent whose email is another login's on their number only (decision 14)", async () => {
    const kid = await family("Ma", "09170000014", true, "parent@gmail.com"); // the seeded sibling family's address
    const res = await accept(await invitedToken(kid.id, "g_m_Ma"), pw(12));
    expect(Session.parse(res.body).user.email).toBe("");
    expect((await login("09170000014", pw(12))).status).toBe(200);
    expect((await login("parent@gmail.com", pw(12))).status).toBe(401); // the email still opens only its own login
  });

  it("never marks a child 'no contact' for a failed invite (E4)", async () => {
    const kid = await family("Na", "09170000015");
    outcomes = [new SmsRejected("refused")];
    await oldInviteText(kid.id, "Na", "09170000015");
    await drain();
    const [logged] = Message.array().parse((await http().get(`/api/messages?patientId=${kid.id}`).set("Cookie", desk)).body);
    expect(logged).toMatchObject({ kind: "portal_invite", status: "failed" });
    const page = PatientPage.parse((await http().get(`/api/patient-summaries?q=${kid.firstName}`).set("Cookie", desk)).body);
    expect(page.rows.find((r) => r.id === kid.id)?.flags.noContact).toBe(false);
  });

  it("is front desk's, the Owner's and admins': a dentist and a parent get 403 (decision 16)", async () => {
    const kid = await family("Io", "09170000008");
    for (const cookie of [await signIn("dentist@gmail.com"), await signIn("parent@gmail.com")]) {
      expect((await http().get(`/api/patients/${kid.id}/portal-access`).set("Cookie", cookie)).status).toBe(403);
      expect((await invite(kid.id, "g_m_Io", cookie)).status).toBe(403);
    }
  });
});

describe("forgot password on MySQL (decisions 6, 19)", () => {
  it("answers 202 whether or not the number has an account, and texts only a parent's", async () => {
    const before = await inClinic("clinic_demo", () => prisma.message.count());
    expect((await reset("09995550000")).status).toBe(202);
    expect(await inClinic("clinic_demo", () => prisma.message.count())).toBe(before);

    const kid = await family("Jo", "09170000009");
    const old = cookieOf(await accept(await invitedToken(kid.id, "g_m_Jo"), pw(6)));
    expect((await reset("0917 000 0009")).status).toBe(202);
    await drain();
    expect(calls.at(-1)!.body).toMatch(/^Password reset from .*\. Your code is \d{6}\. It works for 10 minutes\. If you did not ask, ignore this text\.$/);
    const token = await tokenFromCode("0917 000 0009", lastCode("639170000009"));
    expect(PasswordLink.parse((await check(token)).body).purpose).toBe("reset");
    expect((await accept(token, pw(7))).status).toBe(200);
    expect((await http().get("/api/auth/me").set("Cookie", old)).status).toBe(401); // every device on the old password
    expect([(await login("09170000009", pw(6))).status, (await login("09170000009", pw(7))).status]).toEqual([401, 200]);
  });

  it("refuses a reset to the password it replaces, and the link still works (BotF-6e)", async () => {
    expect((await reset("0917 000 0009")).status).toBe(202); // Rosa Jo, on pw(7) since the case above
    await drain();
    const token = await tokenFromCode("09170000009", lastCode("639170000009"));
    const same = await accept(token, pw(7));
    expect([same.status, same.text]).toEqual([400, expect.stringContaining("Choose a new password, not the one you use now")]);
    expect((await accept(token, pw(8))).status).toBe(200);
    expect((await login("09170000009", pw(8))).status).toBe(200);
  });

  it("allows 3 texts per number in any hour, unknown numbers too, and keeps only a hash of what was typed", async () => {
    clock.set(at("2026-10-20T22:58:00"));
    for (let i = 0; i < 3; i++) expect((await reset("09995550001")).status).toBe(202);
    clock.set(at("2026-10-20T23:01:00")); // a new clock hour: still the same rolling hour
    expect((await reset("0999 555 0001")).status).toBe(429);
    clock.set(at("2026-10-20T23:59:30"));
    expect((await reset("09995550001")).status).toBe(202);
    const buckets = (await prisma.rateLimitCounter.findMany({ select: { bucket: true } })).map((r) => r.bucket);
    expect(buckets.some((b) => b.includes("9995550001"))).toBe(false);
  });
});

describe("account text limits (audit #3, #4, #21, #23)", () => {
  /** `n` links of `purpose` made now for the demo clinic, so a daily cap is reached without texting them. */
  const fill = (purpose: "invite" | "reset", n: number) =>
    prisma.portalLink.createMany({
      data: Array.from({ length: n }, () => ({ clinicId: "clinic_demo", guardianId: "g_filler", purpose, createdAt: clock.now(), expiresAt: clock.now() })),
    });
  const unfill = () => prisma.portalLink.deleteMany({ where: { guardianId: "g_filler" } });

  beforeAll(async () => {
    desk = await signIn("frontdesk@gmail.com");
  });

  it("refuses a fourth invite to one parent in a day with a plain 429 for staff", async () => {
    const kid = await family("Ky", "09170000021");
    for (let i = 0; i < 3; i++) {
      expect((await inviteRaw(kid.id, "g_m_Ky").send({ delivery: "text" })).status).toBe(409); // an old page's: uses none of the 3
      expect((await invite(kid.id, "g_m_Ky")).status).toBe(200);
    }
    const res = await invite(kid.id, "g_m_Ky");
    expect([res.status, res.text]).toEqual([429, inviteLimitMessage("guardian", "Rosa Ky")]);
    clock.set(new Date(NIGHT.getTime() + ACCOUNT_TEXT_LIMITS.windowMs + 1000)); // a day on, the oldest has left the window
    desk = await signIn("frontdesk@gmail.com");
    expect((await invite(kid.id, "g_m_Ky")).status).toBe(200);
    clock.set(NIGHT);
    desk = await signIn("frontdesk@gmail.com");
  });

  it("refuses an invite past the clinic's daily cap", async () => {
    const kid = await family("Ly", "09170000022");
    await fill("invite", ACCOUNT_TEXT_LIMITS.invitesPerClinic);
    try {
      const res = await invite(kid.id, "g_m_Ly");
      expect([res.status, res.text]).toEqual([429, inviteLimitMessage("clinic")]);
    } finally {
      await unfill();
    }
    expect((await invite(kid.id, "g_m_Ly")).status).toBe(200);
  });

  it("answers 202 and texts nothing past the clinic's daily reset ceiling", async () => {
    await activeFamily("My", "09170000023");
    await fill("reset", ACCOUNT_TEXT_LIMITS.resetsPerClinic);
    try {
      calls.length = 0;
      expect((await reset("09170000023")).status).toBe(202);
      await drain();
      expect(calls.filter((c) => c.number === "639170000023")).toHaveLength(0);
    } finally {
      await unfill();
    }
    calls.length = 0;
    expect((await reset("09170000023")).status).toBe(202);
    await drain();
    expect(calls.filter((c) => c.number === "639170000023")).toHaveLength(1); // other tests' late texts may drain too
  });

  it("texts the old number when a parent's sign-in number changes, and holds resets for a day", async () => {
    const kid = await activeFamily("Ny", "09170000024");
    calls.length = 0;
    const quick = await http().patch(`/api/patients/${kid.id}`).set("Cookie", desk).send({ phone: "09170000034", nickname: "", tags: [], alerts: [] });
    expect(quick.status).toBe(200);
    await drain();
    expect(calls.map((c) => [c.number, c.body])).toEqual([["639170000024", numberChangedText("Bulilit Smiles Pediatric Dental")]]);
    const logged = Message.array().parse((await http().get(`/api/messages?patientId=${kid.id}`).set("Cookie", desk)).body);
    expect(logged.find((m) => m.kind === "sign_in_changed")).toMatchObject({ to: "09170000024", status: "sent" });
    calls.length = 0;
    expect((await reset("09170000034")).status).toBe(202);
    await drain();
    expect(calls.filter((c) => c.number === "639170000034")).toHaveLength(0); // held: someone else may have changed it
    try {
      clock.set(new Date(NIGHT.getTime() + ACCOUNT_TEXT_LIMITS.resetHoldAfterNumberChangeMs + 1000));
      expect((await reset("09170000034")).status).toBe(202);
      await drain();
      expect(calls.filter((c) => c.number === "639170000034")).toHaveLength(1); // a day later it goes (others' due texts may too)
    } finally {
      clock.set(NIGHT);
      desk = await signIn("frontdesk@gmail.com");
    }
  });

  it("texts one code a minute, the newest one only, and again once its text failed (text-abuse limits)", async () => {
    await activeFamily("Oy", "09170000025");
    const texts = () => calls.filter((c) => c.number === "639170000025").length;
    calls.length = 0;
    expect((await reset("09170000025")).status).toBe(202);
    await drain();
    clock.set(new Date(NIGHT.getTime() + RESET_CODE.resendMs - 1000));
    expect((await reset("0917 000 0025")).status).toBe(202);
    await drain();
    expect(texts()).toBe(1); // asked again within the minute: no second text
    const first = lastCode("639170000025");
    clock.set(new Date(NIGHT.getTime() + RESET_CODE.resendMs + 1000));
    await prisma.rateLimitCounter.deleteMany(); // the parent's own cap is below, not the sign-in value's
    expect((await reset("09170000025")).status).toBe(202);
    await drain();
    expect(texts()).toBe(2); // a minute on: a new one goes, and the older one stops
    expect([(await tryCode("09170000025", first)).status, (await tryCode("09170000025", lastCode("639170000025"))).status]).toEqual([400, 200]);
    // The provider refused the latest text: its code is still live, but it holds nothing back.
    clock.set(new Date(NIGHT.getTime() + 2 * 3_600_000));
    expect((await reset("09170000025")).status).toBe(202);
    await inClinic("clinic_demo", () => prisma.message.updateMany({ where: { kind: "password_reset", to: "09170000025", status: "queued" }, data: { status: "failed", failureReason: "The SMS provider refused this number" } }));
    expect((await reset("09170000025")).status).toBe(202);
    await drain();
    expect(texts()).toBe(3); // the refused one never reached the provider here; the new one did
  });

  it("lists the demo clinic's texts signed out and to staff with portal.manage, never to other staff or parents", async () => {
    expect((await http().get("/api/auth/demo-texts")).status).toBe(200); // the sign-in page's demo help (seeded clinic)
    // Signed in first: a supertest request built before an await shares its server with the sign-in's.
    const [dentist, parent] = [await signIn("dentist@gmail.com"), await signIn("parent@gmail.com")];
    expect((await http().get("/api/auth/demo-texts").set("Cookie", dentist)).status).toBe(404);
    expect((await http().get("/api/auth/demo-texts").set("Cookie", parent)).status).toBe(404);
    const res = await http().get("/api/auth/demo-texts").set("Cookie", desk);
    expect(DemoTexts.parse(res.body).texts.length).toBeGreaterThan(0);
  });
});

describe("a texted reset's code", () => {
  const later = (ms: number) => clock.set(new Date(clock.now().getTime() + ms));
  const MINUTE_ON = RESET_CODE.resendMs + 1000;
  const linkRow = (guardianId: string) => prisma.portalLink.findFirstOrThrow({ where: { guardianId, purpose: "reset" }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
  const ask = async (value: string) => {
    expect((await reset(value)).status).toBe(202);
    await drain();
  };

  beforeEach(async () => {
    desk = await signIn("frontdesk@gmail.com");
    // The clinic's 30 resets a day are proven above: the cases here don't share them.
    await prisma.portalLink.updateMany({ where: { purpose: "reset" }, data: { createdAt: new Date(NIGHT.getTime() - 2 * ACCOUNT_TEXT_LIMITS.windowMs) } });
  });

  it("texts the approved words with no link, stores no code, and the code opens the set-password page once", async () => {
    await activeFamily("Ca", "09170000061");
    await ask("09170000061");
    const code = lastCode("639170000061");
    expect(calls.at(-1)!.body).toBe(`Password reset from Bulilit Smiles Pediatric Dental. Your code is ${code}. It works for 10 minutes. If you did not ask, ignore this text.`);
    const row = await linkRow("g_m_Ca");
    expect(row).toMatchObject({ codeTries: 0, expiresAt: new Date(NIGHT.getTime() + RESET_CODE.lifetimeMs) });
    expect(row.tokenHash).toHaveLength(64);
    expect(row.tokenHash).not.toBe(createHash("sha256").update(code).digest("hex"));
    const stored = await inClinic("clinic_demo", async () => ({
      messages: await prisma.message.findMany({ where: { to: "09170000061" } }),
      audit: await prisma.auditEvent.findMany({ where: { actorId: "guardian.g_m_Ca" } }),
      outbox: await prisma.outboxMessage.findMany({ orderBy: { createdAt: "desc" }, take: 20 }),
    }));
    expect(stored.messages.find((m) => m.kind === "password_reset")!.body).toContain("Your code is [code].");
    expect(stored.audit.length).toBeGreaterThan(0);
    expect(JSON.stringify(stored, (_, v: unknown) => (typeof v === "bigint" ? String(v) : v))).not.toContain(code);

    const token = await tokenFromCode("+63 917 000 0061", `${code.slice(0, 3)} ${code.slice(3)}`); // as a parent may type both
    expect(PasswordLink.parse((await check(token)).body)).toMatchObject({ purpose: "reset", name: "Rosa Ca" });
    expect((await tryCode("09170000061", code)).status).toBe(400); // exchanged: spent
    expect((await accept(token, pw(31))).status).toBe(200);
    expect((await login("09170000061", pw(31))).status).toBe(200);
    expect([(await tryCode("09170000061", code)).status, (await accept(token, pw(32))).status]).toEqual([400, 410]);
  });

  it("stops a code at the fifth wrong try, however many come at once, and a new one can be asked for", async () => {
    await activeFamily("Cb", "09170000062");
    await ask("09170000062");
    const first = lastCode("639170000062");
    for (const [i, code] of wrongCodes(first, 4).entries()) {
      expect((await tryCode("09170000062", code)).status).toBe(400);
      expect(await linkRow("g_m_Cb")).toMatchObject({ codeTries: i + 1, cancelledAt: null });
    }
    expect((await tryCode("09170000062", wrongCodes(first, 5)[4]!)).status).toBe(400);
    expect(await linkRow("g_m_Cb")).toMatchObject({ codeTries: 5, cancelledAt: NIGHT });
    expect((await tryCode("09170000062", first)).status).toBe(400); // the right one, too late

    await ask("09170000062"); // a dead code holds nothing back, even within the minute
    const second = lastCode("639170000062");
    await prisma.rateLimitCounter.deleteMany(); // the hour's 10 tries are proven below
    const res = await Promise.all(wrongCodes(second, 8).map((code) => tryCode("09170000062", code)));
    expect(res.map((r) => r.status)).toEqual(Array(8).fill(400));
    const dead = await prisma.portalLink.findMany({ where: { guardianId: "g_m_Cb", purpose: "reset" }, select: { codeTries: true, cancelledAt: true } });
    expect(dead).toEqual([{ codeTries: 5, cancelledAt: NIGHT }, { codeTries: 5, cancelledAt: NIGHT }]);
    expect((await tryCode("09170000062", second)).status).toBe(400);
  }, 60_000);

  it("lets one of many parallel right codes through, and counts exactly the parallel wrong ones below five", async () => {
    await activeFamily("Cc", "09170000063");
    await ask("09170000063");
    const code = lastCode("639170000063");
    await Promise.all(wrongCodes(code, 4).map((c) => tryCode("09170000063", c)));
    expect(await linkRow("g_m_Cc")).toMatchObject({ codeTries: 4, cancelledAt: null });
    const res = await Promise.all(Array.from({ length: 4 }, () => tryCode("09170000063", code)));
    expect(res.map((r) => r.status).sort()).toEqual([200, 400, 400, 400]);
  }, 60_000);

  it("gives a wrong, expired, dead and unknown code one answer in no less than the same time", async () => {
    await activeFamily("Cd", "09170000064");
    const answer = async (value: string, code: string) => {
      const started = performance.now();
      const res = await tryCode(value, code);
      expect(performance.now() - started).toBeGreaterThanOrEqual(740);
      return [res.status, res.text, res.headers["content-type"]];
    };
    const wrong = [400, RESET_CODE_WRONG, "text/plain; charset=utf-8"];
    expect(await answer("09995550002", "482913")).toEqual(wrong); // no account
    expect(await answer("frontdesk@gmail.com", "482913")).toEqual(wrong); // staff
    expect(await answer("09170000064", "482913")).toEqual(wrong); // none asked for
    await ask("09170000064");
    const code = lastCode("639170000064");
    expect(await answer("09170000064", wrongCodes(code, 1)[0]!)).toEqual(wrong);
    later(RESET_CODE.lifetimeMs + 1000);
    expect(await answer("09170000064", code)).toEqual(wrong); // expired
    await ask("09170000064");
    const next = lastCode("639170000064");
    await prisma.portalLink.updateMany({ where: { guardianId: "g_m_Cd", purpose: "reset" }, data: { cancelledAt: clock.now() } });
    expect(await answer("09170000064", next)).toEqual(wrong); // dead
  }, 60_000);

  it("refuses the eleventh try in an hour for a known and an unknown number alike, across new codes, keeping no digits", async () => {
    await activeFamily("Ce", "09170000065");
    for (const n of [4, 4, 2]) {
      await ask("09170000065");
      await Promise.all(wrongCodes(lastCode("639170000065"), n).map((c) => tryCode("0917 000 0065", c)));
      later(MINUTE_ON);
    }
    for (let i = 0; i < 2; i++) await Promise.all(Array.from({ length: 5 }, () => tryCode("09995550003", "482913")));
    const [known, unknown] = [await tryCode("09170000065", lastCode("639170000065")), await tryCode("09995550003", "482913")]; // even the right one
    expect([known.status, known.text]).toEqual([429, RESET_CODE_LIMIT]);
    expect([unknown.status, unknown.text]).toEqual([429, RESET_CODE_LIMIT]);
    const buckets = (await prisma.rateLimitCounter.findMany({ select: { bucket: true } })).map((r) => r.bucket);
    expect(buckets.filter((b) => b.startsWith("resetCode:"))).not.toHaveLength(0);
    expect(buckets.some((b) => b.includes("9170000065") || b.includes("9995550003"))).toBe(false);
  }, 60_000);

  it("refuses one address past 60 tries in an hour across numbers, without using up a parent's own", async () => {
    await activeFamily("Cf", "09170000066");
    await ask("09170000066");
    const code = lastCode("639170000066");
    expect((await tryCode("09995550004", "482913")).status).toBe(400);
    const own = await prisma.rateLimitCounter.count({ where: { bucket: { startsWith: "resetCode:" } } });
    await prisma.rateLimitCounter.updateMany({ where: { bucket: { startsWith: "resetCodeAddress:" }, hits: { gt: 0 } }, data: { hits: RESET_CODE_TRIES_PER_HOUR.address } });
    const blocked = await tryCode("09170000066", code);
    expect([blocked.status, blocked.text]).toEqual([429, RESET_CODE_LIMIT]);
    expect(await prisma.rateLimitCounter.count({ where: { bucket: { startsWith: "resetCode:" } } })).toBe(own);
    expect(await linkRow("g_m_Cf")).toMatchObject({ codeTries: 0 });
    await prisma.rateLimitCounter.deleteMany({ where: { bucket: { startsWith: "resetCodeAddress:" } } });
    expect((await tryCode("09170000066", code)).status).toBe(200);
  }, 60_000);

  it("texts one parent at most 3 codes an hour, their number and email together", async () => {
    const kid = await family("Cg", "09170000067", true, "rosa.cg@example.com");
    expect((await accept(await invitedToken(kid.id, "g_m_Cg"), pw(30))).status).toBe(200);
    calls.length = 0;
    for (const value of ["09170000067", "rosa.cg@example.com", "09170000067", "rosa.cg@example.com"]) {
      await ask(value);
      later(MINUTE_ON);
    }
    expect(calls.filter((c) => c.number === "639170000067")).toHaveLength(3);
    expect((await tryCode("rosa.cg@example.com", lastCode("639170000067"))).status).toBe(200); // either sign-in value takes it
  }, 60_000);

  it("counts the desk's reset QR codes toward a parent's 3 an hour", async () => {
    const kid = await activeFamily("Cx", "09170000089");
    calls.length = 0;
    await ask("09170000089");
    for (let i = 0; i < 2; i++) expect((await http().post(`/api/patients/${kid.id}/guardians/g_m_Cx/portal-reset`).set("Cookie", desk)).status).toBeLessThan(300);
    await ask("09170000089"); // the QR codes replaced the first code, so only the hour holds this one back
    expect(calls.filter((c) => c.number === "639170000089")).toHaveLength(1);
  });

  it("opens the clinic that sent the code when one number has an account at two", async () => {
    const ngiti = cookieOf(await http().post("/api/auth/login").send({ email: "owner@ngiti.demo", password: DEMO_PASSWORD, clinicId: "clinic_ngiti" }));
    await activeFamily("Ch", "09170000068");
    await activeFamily("Ci", "09170000068", ngiti);
    calls.length = 0;
    await ask("09170000068");
    expect(calls).toHaveLength(2);
    for (const sms of calls) {
      const code = sms.body.match(/Your code is (\d{6})\./)![1]!;
      const { clinicName, name } = PasswordLink.parse((await check(await tokenFromCode("09170000068", code))).body);
      expect(sms.body).toContain(`from ${clinicName}.`);
      expect(name).toBe(clinicName.startsWith("Bulilit") ? "Rosa Ch" : "Rosa Ci");
    }
  }, 60_000);

  it("still sends and opens a reset link queued before codes, and a desk QR: wrong codes don't touch either", async () => {
    const kid = await activeFamily("Cj", "09170000069");
    expect((await reset("09170000069")).status).toBe(202);
    const { id } = await linkRow("g_m_Cj");
    // As the release before this one left them: no codeTries, 30 minutes, [link] in the waiting text.
    await prisma.portalLink.update({ where: { id }, data: { codeTries: null, expiresAt: new Date(NIGHT.getTime() + PORTAL_LINK_LIFETIME_MS.reset) } });
    await inClinic("clinic_demo", () => prisma.message.updateMany({ where: { linkId: id }, data: { body: "Password reset from Bulilit. Set a new parent portal password within 30 minutes. [link]" } }));
    await drain();
    expect(calls.at(-1)!.body).toMatch(new RegExp(`${WEB}/set-password#t=[\\w-]{32}$`));
    const texted = lastToken("639170000069");
    for (const code of wrongCodes("100000", 5)) expect((await tryCode("09170000069", code)).status).toBe(400);
    expect(await linkRow("g_m_Cj")).toMatchObject({ codeTries: null, cancelledAt: null });
    expect((await check(texted)).status).toBe(200);
    expect((await accept(texted, pw(33))).status).toBe(200);

    const qr = await http().post(`/api/patients/${kid.id}/guardians/g_m_Cj/portal-reset`).set("Cookie", desk);
    const shown = PortalResetLink.parse(qr.body).link.split("#t=")[1]!;
    for (const code of wrongCodes("200000", 5)) expect((await tryCode("09170000069", code)).status).toBe(400);
    expect((await accept(shown, pw(34))).status).toBe(200);
  }, 60_000);

  it("draws a new code with a fresh 10 minutes when a failed text is sent again", async () => {
    await activeFamily("Ck", "09170000070");
    outcomes = [new SmsUnavailable("down")];
    await ask("09170000070");
    const first = lastCode("639170000070");
    later(61_000); // the first retry delay
    await drain();
    const second = lastCode("639170000070");
    expect(calls.filter((c) => c.number === "639170000070" && c.body.includes("code"))).toHaveLength(2);
    expect((await linkRow("g_m_Ck")).expiresAt).toEqual(new Date(clock.now().getTime() + RESET_CODE.lifetimeMs));
    expect([(await tryCode("09170000070", first)).status, (await tryCode("09170000070", second)).status]).toEqual([400, 200]);
  });

  it("sends nothing more, and keeps the parent's token, when a text that arrived was reported failed and its code is already used", async () => {
    await activeFamily("Cz", "09170000099");
    outcomes = [new SmsUnavailable("down")]; // the phone has it (calls), the provider answered 503
    await ask("09170000099");
    const token = await tokenFromCode("09170000099", lastCode("639170000099"));
    const sent = calls.length;
    later(61_000); // the first retry delay
    await drain();
    expect(calls).toHaveLength(sent);
    const { id } = await linkRow("g_m_Cz");
    expect(await inClinic("clinic_demo", () => prisma.message.findMany({ where: { linkId: id }, select: { status: true } }))).toEqual([{ status: "cancelled" }]);
    expect((await check(token)).status).toBe(200);
    expect((await accept(token, pw(35))).status).toBe(200);
  });

  it("shows the code in the demo's texts until it is used", async () => {
    await activeFamily("Cl", "09170000071");
    await prisma.portalLink.updateMany({ where: { cancelledAt: null }, data: { cancelledAt: NIGHT } }); // the list is the newest five: the cases above made some
    await ask("09170000071");
    const mine = async () => DemoTexts.parse((await http().get("/api/auth/demo-texts")).body).texts.find((t) => t.name === "Rosa Cl");
    const code = lastCode("639170000071");
    expect(await mine()).toMatchObject({ purpose: "reset", link: FORGOT_PASSWORD_PATH, code });
    expect((await tryCode("09170000071", code)).status).toBe(200);
    expect(await mine()).toBeUndefined();
  });
});

describe("a parent's own password on a demo deployment (decision 7)", () => {
  it("keeps a seeded parent on the demo password, and lets a parent with their own change it", async () => {
    const seeded = await signIn("parent@gmail.com");
    expect((await http().post("/api/auth/password").set("Cookie", seeded).send({ current: DEMO_PASSWORD, next: pw(20) })).status).toBe(403);
    const kid = await family("Pe", "09170000017");
    const own = cookieOf(await accept(await invitedToken(kid.id, "g_m_Pe"), pw(21)));
    expect((await http().post("/api/auth/password").set("Cookie", own).send({ current: pw(21), next: pw(22) })).status).toBe(200);
    expect((await login("09170000017", pw(22))).status).toBe(200);
  });
});
