import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import type { INestApplication } from "@nestjs/common";
import { DEMO_CLINIC_ID, DEMO_PASSWORD, seedPlatform } from "@pedia/seed";
import {
  CreateAccountResult, DEFAULT_OPENING_HOURS, OwnerResetView, ResetOwnerPasswordResult, STAFF_PASSWORD_RESETS_PER_HOUR, STAFF_RESET_LIMIT_MESSAGE, Session,
  SessionUser, ownerResetRecord,
} from "@pedia/shared";
import { Logger } from "nestjs-pino";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Hasher } from "../../src/auth/hashing";
import { SessionService } from "../../src/auth/session.service";
import { FixedClock } from "../../src/common/clock";
import { PrismaService } from "../../src/prisma/prisma.service";
import { seedDatabase } from "../../src/seed/seed-database";
import type { Login } from "./clinical-support";
import { inClinic, resetDatabase } from "./support/database";
import { createIntApp } from "./support/int-app";
import { asOperator } from "./support/operator";

/**
 * The Owner's password reset from the console, and a staff login's own PIN (feature-password-pin-reset), on MySQL. Cases
 * share one seeded database; the clock moves an hour between them. DEMO_LOGINS is off, so the seeded logins, still on the
 * demo password, can be reset; `demoApp` has it on. The mock's twins: operator.test.ts, owner-settings.test.ts.
 */
const platform = seedPlatform();
const [NGITI, IPIN] = ["clinic_ngiti", "clinic_ipin"];
const OWNER: Login = [DEMO_CLINIC_ID, "staff_villanueva"];
const DESK: Login = [DEMO_CLINIC_ID, "staff_cruz"];
const NGITI_OWNER: Login = [NGITI, "ngiti_staff_lim"];
const CALLED = { [DEMO_CLINIC_ID]: "(046) 471 2580", [IPIN]: "(046) 471 1234" } as Record<string, string>;
const EXAMPLE_CHOSEN = "EXAMPLE-chosen-after-reset";
const EXAMPLE_WRONG = "EXAMPLE-wrong";
const clock = new FixedClock(new Date("2026-12-10T10:00:00+08:00"));
const wait = (seconds: number) => clock.set(new Date(clock.now().getTime() + seconds * 1000));
const lines: string[] = [];
const logStream = new Writable({ write(chunk, _encoding, done) { lines.push(String(chunk)); done(); } });
const hasher = new Hasher();
let app: INestApplication;
let demoApp: INestApplication;
let prisma: PrismaService;
let op = "";
let op2 = ""; // a second operator
const SECOND = { id: "operator_second", name: "Second Operator", email: "second@primolar.demo" };

beforeAll(async () => {
  const STORAGE_DIR = mkdtempSync(join(tmpdir(), "password-pin-"));
  app = await createIntApp({ clock, logStream, env: { STORAGE_DIR, DEMO_LOGINS: "false" } });
  demoApp = await createIntApp({ clock, env: { STORAGE_DIR, DEMO_LOGINS: "true" } });
  app.useLogger(app.get(Logger)); // Nest's logger is one per process, and the second app just took it
  prisma = app.get(PrismaService);
  await resetDatabase(prisma);
  await seedDatabase(prisma, hasher, { DEMO_LOGINS: true }, platform);
  await prisma.operatorUser.create({ data: { ...SECOND, passwordHash: "not a password" } });
  CALLED[NGITI] = platform.tenants[NGITI]!.branches[0]!.phone;
}, 60_000);
afterAll(async () => { await prisma.operatorUser.deleteMany({ where: { id: SECOND.id } }); await app.close(); await demoApp.close(); });
beforeEach(async () => {
  wait(3600);
  await prisma.rateLimitCounter.deleteMany({});
  op = await asOperator(app);
  op2 = await asOperator(app, SECOND.id);
});

const call = (method: "get" | "post", path: string, cookie = "", body?: unknown, on = app) =>
  request(on.getHttpServer())[method](`/api${path}`).set("Cookie", cookie).send(body as object);
const as = async ([clinicId, accountId]: Login) => `pd_session=${await app.get(SessionService).openClinic(clinicId, accountId)}`;
const words = async (res: PromiseLike<request.Response>) => { const r = await res; return [r.status, r.text]; };
const issues = async (res: PromiseLike<request.Response>) => { const r = await res; return [r.status, (r.body as { message: string }[]).map((i) => i.message)]; };
const login = (email: string, password: string, clinicId?: string) => call("post", "/auth/login", "", { email, password, clinicId });
const sessionCookie = (res: request.Response) => (res.headers["set-cookie"] as unknown as string[]).find((c) => c.startsWith("pd_session="))!.split(";")[0]!;
const cred = (clinicId: string, accountId: string) =>
  prisma.credential.findUniqueOrThrow({ where: { clinicId_accountId: { clinicId, accountId } }, select: { passwordHash: true, mustChange: true, pinHash: true, pinFailedAt: true } });
const everyLogin = async () => (await prisma.credential.findMany({ select: { clinicId: true, accountId: true, passwordHash: true, mustChange: true, pinHash: true } }))
  .sort((a, b) => `${a.clinicId} ${a.accountId}`.localeCompare(`${b.clinicId} ${b.accountId}`));
const trail = (clinicId: string) =>
  inClinic(clinicId, () => prisma.auditEvent.findMany({ select: { id: true, actorId: true, actorName: true, action: true, record: true } }));
/** What `fn` adds to the clinic's log, by action (rows of one moment on a fixed clock have no order). */
const logged = async (clinicId: string, fn: () => Promise<unknown>) => {
  const before = new Set((await trail(clinicId)).map((e) => e.id));
  await fn();
  return (await trail(clinicId)).filter((e) => !before.has(e.id)).map(({ id: _, ...e }) => e).sort((a, b) => a.action.localeCompare(b.action));
};
const operatorTrail = () => prisma.operatorAuditEvent.findMany({ where: { detail: "Owner's password reset" }, orderBy: [{ at: "asc" }, { id: "asc" }], select: { id: true, targetId: true, values: true } });

const ask = ([clinicId, ownerId]: Login, extra: object = {}, on = app, by = op) =>
  call("post", `/operator/accounts/${clinicId}/owner-reset`, by, { ownerId, phone: CALLED[clinicId], spokeToOwner: true, ...extra }, on);
const reset = async (who: Login) => {
  const res = await ask(who);
  expect(res.status, res.text).toBe(200);
  return ResetOwnerPasswordResult.parse(res.body);
};
/** Puts a login back on the demo password, so each case starts from the same sign-in. */
const restore = async (...logins: Login[]) => {
  const passwordHash = await hasher.hash(DEMO_PASSWORD);
  for (const [clinicId, accountId] of logins) await prisma.credential.updateMany({ where: { clinicId, accountId }, data: { passwordHash, mustChange: false } });
};
const setPin = (cookie: string, pin: string, current = DEMO_PASSWORD, on = app) => call("post", "/auth/pin", cookie, { current, pin }, on);
const switchTo = (cookie: string, accountId: string, pin: string) => call("post", "/auth/switch", `${cookie}; pd_branch=branch_imus`, { accountId, pin });

describe("Primolar resets a clinic Owner's password", () => {
  beforeEach(() => restore(OWNER, NGITI_OWNER, [IPIN, "ipin_staff_santiago"]));

  it("resets the Owner's password from the console: a new temporary one shown once, their sessions end, the old password stops, and they must choose their own", async () => {
    const [desktop, phone] = [await as(OWNER), await as(OWNER)];
    const { owner, temporaryPassword } = await reset(OWNER);
    expect(owner).toEqual({ staffId: "staff_villanueva", name: "Dr. Paolo Villanueva", email: "owner@gmail.com" });
    expect(temporaryPassword).toMatch(/^[A-Za-z2-9]{4}-[A-Za-z2-9]{4}-[A-Za-z2-9]{4}$/);
    for (const old of [desktop, phone]) expect((await call("get", "/auth/me", old)).status).toBe(401);
    expect((await login("owner@gmail.com", DEMO_PASSWORD)).status).toBe(401);
    const first = await login("owner@gmail.com", temporaryPassword);
    expect(Session.parse(first.body).user.mustChangePassword).toBe(true);
    expect(await words(call("get", "/staff", sessionCookie(first)))).toEqual([403, "Choose your own password to continue"]);
    const changed = await call("post", "/auth/password", sessionCookie(first), { current: temporaryPassword, next: EXAMPLE_CHOSEN });
    expect(Session.parse(changed.body).user.mustChangePassword).toBeUndefined();
    expect((await login("owner@gmail.com", temporaryPassword)).status).toBe(401);
    expect((await login("owner@gmail.com", EXAMPLE_CHOSEN)).status).toBe(200);
  });

  it("leaves the Owner's PIN and every other login of the clinic as they were", async () => {
    const desk = await as(DESK);
    const before = await everyLogin();
    await reset(OWNER);
    const after = await everyLogin();
    const isOwner = (c: { clinicId: string; accountId: string }) => c.clinicId === OWNER[0] && c.accountId === OWNER[1];
    expect(after.filter((c) => !isOwner(c))).toEqual(before.filter((c) => !isOwner(c)));
    expect(after.find(isOwner)!.pinHash).toBe(before.find(isOwner)!.pinHash);
    expect(after.find(isOwner)!.passwordHash).not.toBe(before.find(isOwner)!.passwordHash);
    expect((await call("get", "/auth/me", desk)).status).toBe(200);
  });

  it("gives the numbers of the clinic's open branches only, and never Primolar's own contact", async () => {
    const phones = async () => OwnerResetView.parse((await call("get", `/operator/accounts/${DEMO_CLINIC_ID}/owner-reset`, op)).body).phones;
    await prisma.clinicAccount.update({ where: { id: DEMO_CLINIC_ID }, data: { supportContactName: "Ana Reyes", supportContactPhone: "0917 555 0101" } });
    expect(await phones()).toEqual([{ branch: "Imus", phone: "(046) 471 2580" }, { branch: "Dasmariñas", phone: "(046) 416 1357" }]);
    await inClinic(DEMO_CLINIC_ID, () => prisma.branch.updateMany({ where: { id: "branch_dasma" }, data: { archived: true } }));
    expect(await phones()).toEqual([{ branch: "Imus", phone: "(046) 471 2580" }]);
    expect((await ask(OWNER, { phone: "(046) 416 1357" })).status).toBe(409); // an archived branch's number is not on file
    await inClinic(DEMO_CLINIC_ID, () => prisma.branch.updateMany({ where: { id: "branch_dasma" }, data: { archived: false } }));
  });

  it("refuses a reset without the call ticked, or with a number that isn't on file", async () => {
    const before = await everyLogin();
    const rows = await operatorTrail();
    for (const spokeToOwner of [false, undefined, "true"]) {
      expect(await issues(ask(OWNER, { spokeToOwner }))).toEqual([400, ["Call the clinic and speak to the Owner first, then tick the box"]]);
    }
    for (const phone of ["0917 555 0101", "(046) 471 1234"]) {
      expect(await words(ask(OWNER, { phone }))).toEqual([409, "That number is no longer on file. Close this and start again."]);
    }
    expect(await everyLogin()).toEqual(before);
    expect(await operatorTrail()).toEqual(rows); // a refusal is not a change
  });

  it("refuses a reset when there is no Owner, the Owner changed, or their login is deactivated", async () => {
    const before = await everyLogin();
    const staff = (id: string, data: object) => inClinic(DEMO_CLINIC_ID, () => prisma.staff.updateMany({ where: { id }, data }));
    expect(await words(ask([DEMO_CLINIC_ID, "staff_delacruz"]))).toEqual([409, "Dr. Paolo Villanueva is now the Owner. Close this and start again."]);
    await staff("staff_villanueva", { deactivatedAt: clock.now() });
    expect(await words(ask(OWNER))).toEqual([409, "Dr. Paolo Villanueva's login is deactivated. Transfer ownership to someone else first."]);
    await staff("staff_villanueva", { deactivatedAt: null, isOwner: false });
    expect(await words(ask(OWNER))).toEqual([409, "This clinic has no Owner on record."]);
    await staff("staff_villanueva", { isOwner: true });
    expect(await everyLogin()).toEqual(before);
  });

  it("is the operator's alone: signed out, a clinic Owner and an unknown clinic are refused", async () => {
    const before = await everyLogin();
    const path = `/operator/accounts/${DEMO_CLINIC_ID}/owner-reset`;
    const body = { ownerId: OWNER[1], phone: CALLED[DEMO_CLINIC_ID], spokeToOwner: true };
    for (const cookie of ["", await as(OWNER), await as(DESK), (await as(OWNER)).replace("pd_session", "pd_operator")]) {
      expect([(await call("get", path, cookie)).status, (await call("post", path, cookie, body)).status]).toEqual([401, 401]);
    }
    for (const id of ["nope", "__proto__"]) {
      expect(await words(call("get", `/operator/accounts/${id}/owner-reset`, op))).toEqual([404, "Clinic account not found"]);
      expect(await words(call("post", `/operator/accounts/${id}/owner-reset`, op, body))).toEqual([404, "Clinic account not found"]);
    }
    expect(await everyLogin()).toEqual(before);
  });

  it("never touches the same person's login at another clinic", async () => {
    const elsewhere: Login = [DEMO_CLINIC_ID, "staff_reyes"]; // Dr. Ana Reyes, with the same email at both clinics
    const move = (staffId: string) => call("post", `/operator/accounts/${NGITI}/owner`, op, { staffId });
    expect((await move("ngiti_staff_reyes")).status).toBe(200);
    const [kept, before] = [await as(elsewhere), await cred(...elsewhere)];
    await reset([NGITI, "ngiti_staff_reyes"]);
    expect(await cred(...elsewhere)).toEqual(before);
    expect((await call("get", "/auth/me", kept)).status).toBe(200);
    expect((await move("ngiti_staff_lim")).status).toBe(200);
    await restore([NGITI, "ngiti_staff_reyes"]);
  });

  it("resets the Owner of a paused clinic and of one on a free trial, and one paused for non-payment signs in to pay", async () => {
    // Paused by hand: the reset works, the sign-in stays closed until Primolar reactivates it.
    expect((await call("post", `/operator/accounts/${NGITI}/suspend`, op)).status).toBe(200);
    const paused = await reset(NGITI_OWNER);
    expect((await login("owner@ngiti.demo", paused.temporaryPassword)).status).toBe(403);
    expect((await call("post", `/operator/accounts/${NGITI}/reactivate`, op)).status).toBe(200);
    expect((await login("owner@ngiti.demo", paused.temporaryPassword)).status).toBe(200);
    // Paused for non-payment: the Owner gets in, to pay only.
    await prisma.subscription.update({ where: { clinicId: IPIN }, data: { anchor: new Date("2026-01-01T00:00:00.000Z"), paidMonths: 1 } }); // the next settle pauses it
    const { temporaryPassword } = await reset([IPIN, "ipin_staff_santiago"]);
    const first = await login("owner@ipin.demo", temporaryPassword);
    expect(Session.parse(first.body).user).toMatchObject({ mustChangePassword: true, billingOnly: true });
    // On a free trial.
    const made = CreateAccountResult.parse((await call("post", "/operator/accounts", op).field("data", JSON.stringify({
      account: { name: "Trial Reset Dental", contactEmail: "hello@trialreset.demo", tin: "456-789-012", tier: "small" },
      branch: { name: "Silang", address: "3 Rizal Street, Silang, Cavite", phone: "(046) 400 0300", openingHours: DEFAULT_OPENING_HOURS },
      owner: { fullName: "Dr. Trial Reset", email: "owner@trialreset.demo", role: "dentist" },
      branding: { choice: "default" }, start: "trial", signedOnFile: true, signedOn: "2026-12-01",
    }))).body);
    const id = made.overview.account.id;
    CALLED[id] = "(046) 400 0300";
    const trial = await reset([id, made.overview.owner!.staffId]);
    expect((await login("owner@trialreset.demo", made.temporaryPassword)).status).toBe(401);
    expect((await login("owner@trialreset.demo", trial.temporaryPassword)).status).toBe(200);
  });

  it("keeps a demo Owner on the demo password", async () => {
    const before = await everyLogin();
    expect(await words(ask(OWNER, {}, demoApp))).toEqual([403, `Demo logins keep the demo password (${DEMO_PASSWORD})`]);
    expect(await everyLogin()).toEqual(before);
  });

  it("refuses a second reset within a minute, and allows it after", async () => {
    const first = await reset(OWNER);
    wait(59);
    expect(await words(ask(OWNER))).toEqual([409, "Dr. Paolo Villanueva's password was reset less than a minute ago. Check with your team, or try again in a minute."]);
    expect((await login("owner@gmail.com", first.temporaryPassword)).status).toBe(200); // the one read out still works
    wait(2);
    const second = await reset(OWNER);
    expect(second.temporaryPassword).not.toBe(first.temporaryPassword);
  });

  it("allows 10 Owner resets an hour per operator, then refuses the next", async () => {
    for (let i = 0; i < STAFF_PASSWORD_RESETS_PER_HOUR; i++) {
      await reset(i % 2 ? OWNER : NGITI_OWNER); // across clinics: the limit is the operator's
      wait(61);
    }
    const before = await everyLogin();
    expect(await words(ask(OWNER))).toEqual([429, STAFF_RESET_LIMIT_MESSAGE]);
    expect(await everyLogin()).toEqual(before);
    expect((await ask(OWNER, {}, app, op2)).status).toBe(200); // another operator has their own count
  });

  it("lifts the locks that wrong passwords left on the Owner's login", async () => {
    const signedIn = await as(OWNER);
    for (let i = 0; i < 5; i++) {
      expect((await login("owner@gmail.com", EXAMPLE_WRONG)).status).toBe(401);
      expect((await call("post", "/auth/password", signedIn, { current: EXAMPLE_WRONG, next: EXAMPLE_CHOSEN })).status).toBe(400);
    }
    expect((await login("owner@gmail.com", DEMO_PASSWORD)).status).toBe(429);
    const { temporaryPassword } = await reset(OWNER);
    const first = await login("owner@gmail.com", temporaryPassword);
    expect(first.status).toBe(200);
    expect((await call("post", "/auth/password", sessionCookie(first), { current: temporaryPassword, next: EXAMPLE_CHOSEN })).status).toBe(200);
  });

  it("writes the Owner's reset to the clinic's log as Primolar, never the password", async () => {
    let temporaryPassword = "";
    expect(await logged(DEMO_CLINIC_ID, async () => ({ temporaryPassword } = await reset(OWNER)))).toEqual([{ actorId: "primolar", actorName: "Primolar", action: "update", record: "Owner login (password reset by Primolar: Dr. Paolo Villanueva)" }]);
    expect(temporaryPassword).not.toBe("");
    expect(JSON.stringify(await trail(DEMO_CLINIC_ID))).not.toContain(temporaryPassword);
  });

  it("writes the reset to the operator's log with the number called, and no password in either log or the server's", async () => {
    const before = await operatorTrail();
    lines.length = 0;
    const { temporaryPassword } = await reset(OWNER);
    const first = await login("owner@gmail.com", temporaryPassword);
    const own = sessionCookie(await call("post", "/auth/password", sessionCookie(first), { current: temporaryPassword, next: EXAMPLE_CHOSEN }));
    expect((await setPin(own, "9071", EXAMPLE_CHOSEN)).status).toBe(200);
    expect((await operatorTrail()).filter((e) => !before.some((b) => b.id === e.id))).toMatchObject([{ targetId: DEMO_CLINIC_ID, values: { ownerId: "staff_villanueva", phoneCalled: "(046) 471 2580", spokeToOwner: true } }]);
    const server = lines.join("");
    expect(server).toContain("Owner's password reset"); // the log really was read
    const rows = JSON.stringify([await prisma.operatorAuditEvent.findMany(), await trail(DEMO_CLINIC_ID)]);
    for (const secret of [temporaryPassword, EXAMPLE_CHOSEN]) {
      expect(server).not.toContain(secret);
      expect(rows).not.toContain(secret);
    }
    // Four digits can turn up in a time or a port, so the PIN is looked for as a value.
    for (const text of [server, rows]) expect(text).not.toMatch(/"9071"|pin\W{1,4}9071/i);
  });

  it.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])("lets one of two resets at the same moment win, and its password works (round %i)", async () => {
    const both = await Promise.all([ask(OWNER), ask(OWNER, {}, app, op2)]); // two operators
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(both.find((r) => r.status === 409)!.text).toMatch(/was reset less than a minute ago/);
    const { temporaryPassword } = ResetOwnerPasswordResult.parse(both.find((r) => r.status === 200)!.body);
    expect((await login("owner@gmail.com", temporaryPassword)).status).toBe(200);
  });

  it.each([0, 0, 0, 10, 20, 30, 40, 60, 80, 120])("is never undone by a password change sent at the same moment (reset %i ms after)", async (gap) => {
    const cookie = await as(OWNER);
    const later = async () => { await new Promise((r) => setTimeout(r, gap)); return ask(OWNER); };
    const [changed, asked] = await Promise.all([call("post", "/auth/password", cookie, { current: DEMO_PASSWORD, next: EXAMPLE_CHOSEN }).then((r) => r), later()]);
    expect(asked.status, asked.text).toBe(200);
    expect([200, 400, 401]).toContain(changed.status);
    expect((await cred(...OWNER)).mustChange).toBe(true);
    expect((await login("owner@gmail.com", ResetOwnerPasswordResult.parse(asked.body).temporaryPassword)).status).toBe(200);
    expect((await login("owner@gmail.com", EXAMPLE_CHOSEN)).status).toBe(401);
    if (changed.status === 200) expect([401, 403]).toContain((await call("get", "/patients", sessionCookie(changed))).status);
  });

  it.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])("never resets the new Owner when ownership moves at the same moment (round %i)", async (round) => {
    const [from, to] = round % 2 ? ["staff_villanueva", "staff_delacruz"] : ["staff_delacruz", "staff_villanueva"];
    const next = await cred(DEMO_CLINIC_ID, to!);
    const send = { move: () => call("post", `/operator/accounts/${DEMO_CLINIC_ID}/owner`, op, { staffId: to }), reset: () => ask([DEMO_CLINIC_ID, from!]) };
    const [moved, asked] = round % 3 ? await Promise.all([send.move(), send.reset()]) : (await Promise.all([send.reset(), send.move()])).reverse() as [request.Response, request.Response];
    expect(moved.status, moved.text).toBe(200);
    if (asked.status !== 200) expect([asked.status, asked.text]).toEqual([409, expect.stringMatching(/ is now the Owner\. Close this and start again\.$/)]);
    expect(await cred(DEMO_CLINIC_ID, to!)).toEqual(next);
    await restore([DEMO_CLINIC_ID, "staff_delacruz"]);
  });
});

describe("a staff login changes its own PIN", () => {
  beforeEach(async () => {
    await restore(OWNER, DESK);
    await prisma.credential.updateMany({ where: { clinicId: DEMO_CLINIC_ID, accountId: DESK[1] }, data: { pinHash: await hasher.hash("2468"), pinFailedAt: [] } });
  });

  it("changes a PIN with the password: the old one stops at once, the new one switches user", async () => {
    for (const [who, next] of [[DESK, "7315"], [OWNER, "0000"], [[DEMO_CLINIC_ID, "staff_delacruz"], "1234"], [[DEMO_CLINIC_ID, "staff_reyes"], "8080"]] as const) {
      const old = platform.tenants[DEMO_CLINIC_ID]!.staffPins.find((p) => p.staffId === who[1])!.pin;
      const res = await setPin(await as(who), next);
      expect([res.status, res.body, res.headers["set-cookie"]], who[1]).toEqual([200, {}, undefined]);
      const device = await as([DEMO_CLINIC_ID, "staff_santos"]);
      expect(await words(switchTo(device, who[1], old))).toEqual([401, expect.stringContaining("That PIN isn't right")]);
      const switched = await switchTo(device, who[1], next);
      expect(Session.parse(switched.body).user).toMatchObject({ id: who[1], canChangePin: true });
    }
  });

  it("clears the wrong PIN tries, keeps every session, and lets a login with no PIN set one", async () => {
    const [here, there] = [await as(DESK), await as(DESK)];
    for (let i = 0; i < 5; i++) await switchTo(await as([DEMO_CLINIC_ID, "staff_santos"]), DESK[1], "0001");
    expect((await switchTo(await as([DEMO_CLINIC_ID, "staff_santos"]), DESK[1], "2468")).status).toBe(429);
    expect((await setPin(here, "7315")).status).toBe(200);
    expect((await cred(...DESK)).pinFailedAt).toEqual([]);
    expect((await switchTo(await as([DEMO_CLINIC_ID, "staff_santos"]), DESK[1], "7315")).status).toBe(200);
    for (const cookie of [here, there]) expect(SessionUser.parse((await call("get", "/auth/me", cookie)).body).id).toBe(DESK[1]);
    await prisma.credential.updateMany({ where: { clinicId: DEMO_CLINIC_ID, accountId: DESK[1] }, data: { pinHash: null } });
    expect((await setPin(here, "4821")).status).toBe(200);
    expect((await switchTo(await as([DEMO_CLINIC_ID, "staff_santos"]), DESK[1], "4821")).status).toBe(200);
  });

  it("refuses a wrong password, a PIN that isn't 4 numbers, and the PIN they already have", async () => {
    const [desk, before] = [await as(DESK), await cred(...DESK)];
    expect(await words(setPin(desk, "7315", EXAMPLE_WRONG))).toEqual([400, "That isn't your current password"]);
    expect(await words(setPin(desk, "2468", EXAMPLE_WRONG))).toEqual([400, "That isn't your current password"]); // never says the PIN is right
    expect(await issues(setPin(desk, "7315", ""))).toEqual([400, ["Enter your current password"]]);
    for (const pin of ["123", "12345", "12a4", " 123", ""]) expect(await issues(setPin(desk, pin))).toEqual([400, ["Enter 4 numbers"]]);
    expect(await words(setPin(desk, "2468"))).toEqual([400, "That's already your PIN. Choose a different one."]);
    expect(await cred(...DESK)).toEqual(before);
  });

  it("keeps a demo login on its demo PIN", async () => {
    const before = await cred(...DESK);
    expect(await words(setPin(await as(DESK), "7315", DEMO_PASSWORD, demoApp))).toEqual([403, "Demo logins keep their demo PIN"]);
    expect(await cred(...DESK)).toEqual(before);
  });

  it("refuses a PIN change signed out, from a parent, and before choosing a password", async () => {
    const before = await everyLogin();
    expect(await words(setPin("", "7315"))).toEqual([401, "Sign in to change your PIN"]);
    const guardian = platform.tenants[DEMO_CLINIC_ID]!.portalAccounts[0]!.guardianId;
    const parent = await as([DEMO_CLINIC_ID, `guardian.${guardian}`]);
    expect(SessionUser.parse((await call("get", "/auth/me", parent)).body).canChangePin).toBeUndefined();
    expect(await words(setPin(parent, "7315"))).toEqual([403, "PINs are for clinic staff"]);
    expect(await everyLogin()).toEqual(before);
    await prisma.credential.updateMany({ where: { clinicId: DEMO_CLINIC_ID, accountId: DESK[1] }, data: { mustChange: true } });
    expect(await words(setPin(await as(DESK), "7315"))).toEqual([403, "Choose your own password to continue"]);
  });

  it("locks the password check after five wrong ones, together with Change password", async () => {
    const [desk, before] = [await as(DESK), await cred(...DESK)];
    const change = (current: string) => call("post", "/auth/password", desk, { current, next: EXAMPLE_CHOSEN });
    for (let i = 0; i < 3; i++) expect((await setPin(desk, "7315", EXAMPLE_WRONG)).status).toBe(400);
    for (let i = 0; i < 2; i++) expect((await change(EXAMPLE_WRONG)).status).toBe(400);
    const locked = [429, "Too many wrong passwords. Try again in 1 minute."];
    expect(await words(setPin(desk, "7315"))).toEqual(locked);
    expect(await words(change(DEMO_PASSWORD))).toEqual(locked);
    expect(await cred(...DESK)).toEqual(before);
    wait(61);
    expect((await setPin(desk, "7315")).status).toBe(200);
  });

  it("writes each PIN change and wrong password to the log, never the PIN", async () => {
    const desk = await as(DESK);
    const added = await logged(DEMO_CLINIC_ID, async () => {
      await setPin(desk, "7315", EXAMPLE_WRONG);
      await setPin(desk, "7315");
      await setPin(desk, "7315"); // the same again: refused, and nothing changed
    });
    expect(added).toEqual(["denied", "update"].map((action) => ({ actorId: "staff_cruz", actorName: "Liza Cruz", action, record: "PIN" })));
  });

  it("leaves exactly one working PIN when two changes, or a change and a password reset, land together", async () => {
    const works = async (accountId: string, pins: string[]) => {
      const { pinHash } = await cred(DEMO_CLINIC_ID, accountId);
      return (await Promise.all(pins.map((p) => hasher.matches(pinHash!, p)))).filter(Boolean).length;
    };
    const desk = await as(DESK);
    for (let round = 0; round < 5; round++) {
      const pins = [`1${round}10`, `2${round}20`];
      const both = await Promise.all(pins.map((p) => setPin(desk, p)));
      expect(both.map((r) => r.status)).toEqual([200, 200]);
      expect(await works(DESK[1], pins)).toBe(1);
    }
    let last = "5000";
    const owner = await as(OWNER);
    expect((await setPin(owner, last)).status).toBe(200);
    for (let round = 1; round <= 5; round++) {
      wait(61);
      await restore(OWNER);
      const [cookie, next] = [await as(OWNER), `5${round}55`];
      const [pin, done] = await Promise.all([setPin(cookie, next), ask(OWNER)]);
      expect(done.status, done.text).toBe(200);
      expect([200, 400, 401, 403]).toContain(pin.status); // it won, or the reset had already stopped the old password or session
      if (pin.status === 200) last = next;
      expect(await works(OWNER[1], [last])).toBe(1);
      expect((await login("owner@gmail.com", ResetOwnerPasswordResult.parse(done.body).temporaryPassword)).status).toBe(200);
    }
    expect((await trail(DEMO_CLINIC_ID)).some((e) => e.record === ownerResetRecord("Dr. Paolo Villanueva"))).toBe(true);
  });
});
