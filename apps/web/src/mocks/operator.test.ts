import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { setupServer } from "msw/node";
import { z } from "zod";
import {
  AccountOverview,
  AddStaffResult,
  CONFIDENTIALITY_NOTICE,
  Branch,
  ClinicContext,
  ClinicUsage,
  CreateAccountResult,
  DEFAULT_OPENING_HOURS,
  LoginResult,
  OperatorSession,
  OperatorUser,
  OwnerCandidate,
  OwnerResetView,
  ResetOwnerPasswordResult,
  STAFF_PASSWORD_RESETS_PER_HOUR,
  STAFF_RESET_LIMIT_MESSAGE,
  Session,
  SessionUser,
  limitMessage,
  type CreateAccountInput,
  ClinicSupportView,
  SubscriptionView,
  SupportContact,
  SupportSettings,
  trialEndsOn,
  trialSignInEndsOn,
} from "@pedia/shared";
import { read } from "@/design/source";
import { signupFormData } from "@/features/signup/form-data";
import { ApiError, api } from "@/lib/api-client";
import { ACCESS_RULES } from "./access";
import { today } from "./clock";
import { currentClinicId, platform } from "./db";
import { DEMO_PASSWORD } from "./demo-accounts";
import { handlers } from "./handlers";
import { beginTrial } from "./subscriptions";
import { staffAcknowledged } from "@pedia/seed";

const server = setupServer(...handlers);
const OPERATOR = "operator.operator_primolar";
const DEMO_OWNER = "demo.clinic_demo.staff_villanueva";
const cookies = (...c: string[]) => vi.stubGlobal("document", { cookie: c.join("; ") });
const asOperator = () => cookies(`pd_operator=${OPERATOR}`);
const send = (method: string, body?: unknown) => ({ method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const status = (p: Promise<unknown>) => p.then(() => 200, (e: ApiError) => e.status);
const accounts = () => api("/operator/accounts", z.array(AccountOverview));

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterAll(() => {
  server.close();
  vi.unstubAllGlobals();
});

describe("operator sign-in", () => {
  it("signs in with its own token shape", async () => {
    cookies();
    const s = await api("/operator/auth/login", OperatorSession, send("POST", { email: "operator@primolar.demo", password: DEMO_PASSWORD }));
    expect(s.token).toBe(OPERATOR);
    asOperator();
    expect((await api("/operator/auth/me", OperatorUser)).email).toBe("operator@primolar.demo");
  });

  it("refuses a wrong password", async () => {
    cookies();
    expect(await status(api("/operator/auth/login", OperatorSession, send("POST", { email: "operator@primolar.demo", password: "nope" })))).toBe(401);
  });

  it("is not a clinic login", async () => {
    cookies();
    expect(await status(api("/auth/login", LoginResult, send("POST", { email: "operator@primolar.demo", password: DEMO_PASSWORD })))).toBe(401);
  });
});

describe("the operator never reaches clinic data (decision #25)", () => {
  it("is refused by every clinic route, by cookie and by bearer header", async () => {
    asOperator();
    for (const rule of ACCESS_RULES) {
      const path = rule.path.replace(/:\w+/g, "patient_sibling");
      const init = { method: rule.method, headers: { authorization: `Bearer ${OPERATOR}` }, ...(rule.method === "GET" ? {} : { body: "{}" }) };
      expect(await status(api(path, z.unknown(), init)), `${rule.method} ${rule.path}`).toBe(401);
    }
    expect(await status(api("/auth/me", z.unknown()))).toBe(401);
  });

  it("serves counts, never patient rows, and never moves the tenant", async () => {
    const before = currentClinicId();
    asOperator();
    const rows = await accounts();
    const demo = platform.tenants.clinic_demo!;
    expect(rows.find((r) => r.account.id === "clinic_demo")!.usage.patients).toBe(demo.patients.length);
    const text = JSON.stringify(rows);
    for (const p of demo.patients) expect(text).not.toContain(p.id);
    expect(currentClinicId()).toBe(before);
  });

  it("refuses a clinic Owner on operator routes, even with both cookies' names swapped", async () => {
    cookies(`pd_session=${DEMO_OWNER}`);
    expect(await status(accounts())).toBe(401);
    cookies(`pd_operator=${DEMO_OWNER}`);
    expect(await status(accounts())).toBe(401);
  });

  it("refuses the operator token by cookie alone, and a clinic token as a header to operator routes", async () => {
    cookies(`pd_session=${OPERATOR}`); // an operator token in the clinic cookie is not a clinic session
    for (const rule of ACCESS_RULES) {
      const path = rule.path.replace(/:\w+/g, "patient_sibling");
      const init = { method: rule.method, ...(rule.method === "GET" ? {} : { body: "{}" }) };
      expect(await status(api(path, z.unknown(), init)), `${rule.method} ${rule.path}`).toBe(401);
    }
    cookies();
    expect(await status(api("/operator/accounts", z.unknown(), { headers: { authorization: `Bearer ${DEMO_OWNER}` } }))).toBe(401);
  });

  it("answers not found for ids that aren't accounts, prototype keys included", async () => {
    asOperator();
    for (const id of ["__proto__", "constructor", "toString", "clinic_nope"]) {
      expect(await status(api(`/operator/accounts/${id}/staff`, z.unknown())), id).toBe(404);
      expect(await status(api(`/operator/accounts/${id}/owner`, z.unknown(), send("POST", { staffId: "x" }))), id).toBe(404);
    }
  });

  it("refuses an operator route with no rule", async () => {
    asOperator();
    expect(await status(api("/operator/patients", z.unknown()))).toBe(403);
  });

  it("keeps operator and sign-up handlers out of the tenant binding (decision #25, billing #4)", () => {
    const files = ["features/operator/mocks.ts", "features/operator/signup-mocks.ts", "features/signup/mocks.ts", "mocks/signups.ts", "mocks/subscriptions.ts", "features/legal/mocks.ts", "features/operator/payment-mocks.ts", "mocks/receipts.ts", "mocks/allowances.ts", "mocks/text-topups.ts"];
    for (const file of files) {
      const src = read(file);
      expect(src, file).not.toMatch(/\b(selectTenant|sessionOf|activeBranch|currentClinicId|currentAccount)\b/);
      expect(src, file).not.toMatch(/import \{[^}]*\bdb\b[^}]*\} from "(@\/mocks|\.)\/db"/);
    }
  });
});

const EXAMPLE_NEW = "EXAMPLE-chosen-at-first-sign-in";
const TALA: CreateAccountInput = {
  account: { name: "Tala Kids Dental", contactEmail: "hello@tala.demo", tin: "345-678-901", tier: "mid" },
  branch: { name: "Silang", address: "3 Rizal Street, Silang, Cavite", phone: "(046) 400 0300", openingHours: DEFAULT_OPENING_HOURS },
  owner: { fullName: "Dr. Tala Ramos", email: "owner@tala.demo", role: "dentist" },
  branding: { choice: "default" },
  start: "paid",
  payment: { method: "bank_transfer", paidOn: "2026-10-13" },
  signedOnFile: true,
  signedOn: "2026-10-01",
};
const multipart = (data: unknown, files?: Parameters<typeof signupFormData>[1]) => ({ method: "POST", body: signupFormData(data, files) });
const asStaff = (token: string) => cookies(`pd_session=${token}`);

describe("support details (feature 16, revised)", () => {
  it("keeps Primolar's support details and a clinic's named contact, and shows each Owner only their plan's channel (D12)", async () => {
    asOperator();
    const settings = { email: "help@primolar.ph", chatUrl: "https://chat.primolar.ph" };
    expect(await api("/operator/support", SupportSettings, send("PUT", settings))).toEqual(settings);
    expect(await status(api("/operator/support", SupportSettings, send("PUT", { ...settings, chatUrl: "javascript:alert(1)" })))).toBe(400); // https only
    const contact = { name: "Ana Reyes", phone: "0917 555 0101", email: "ana@primolar.ph" };
    expect(await api("/operator/accounts/clinic_demo/support-contact", SupportContact, send("PUT", contact))).toEqual(contact);
    expect(await api("/operator/accounts/clinic_demo/support-contact", SupportContact.nullable())).toEqual(contact);
    expect(await status(api("/operator/accounts/nope/support-contact", SupportContact, send("PUT", contact)))).toBe(404);

    cookies(`pd_session=${DEMO_OWNER}`); // Clinic plan: chat, never the named contact (that's Pro's)
    expect(await api("/clinic/support", ClinicSupportView)).toEqual({ tier: "mid", channel: "chat", email: settings.email, chatUrl: settings.chatUrl, contact: null });
    cookies("pd_session=demo.clinic_ngiti.ngiti_staff_lim"); // Starter: email only
    expect(await api("/clinic/support", ClinicSupportView)).toMatchObject({ channel: "email", chatUrl: null, contact: null });
    cookies("pd_session=demo.clinic_demo.staff_delacruz"); // an admin: the Owner's only (decision 21)
    expect(await status(api("/clinic/support", ClinicSupportView))).toBe(403);
  });
});

describe("operator account actions (chunk 21 done-when)", () => {
  let created: CreateAccountResult;
  let ownerToken: string;

  it("creates a third account, and its new Owner signs in to it", async () => {
    asOperator();
    created = await api("/operator/accounts", CreateAccountResult, multipart(TALA));
    expect(await accounts()).toHaveLength(4); // Bulilit, Ngiti, Ipin (chunk 23) and Tala
    expect(created.overview).toMatchObject({ account: { tier: "mid", status: "active" }, owner: { email: "owner@tala.demo" }, usage: { branches: 1, staffLogins: 1, patients: 0 } });
    expect(await status(api("/operator/accounts", CreateAccountResult, multipart(TALA)))).toBe(409);
    // A5: written as an approved, paid sign-up from the console, so chunk 23 finds its first payment in one place.
    expect(platform.signups.find((s) => s.approval?.clinicId === created.overview.account.id)).toMatchObject({ source: "console", status: "approved", payment: { method: "bank_transfer" } });

    cookies();
    const first = await api("/auth/login", Session, send("POST", { email: "owner@tala.demo", password: created.temporaryPassword }));
    asStaff(first.token);
    expect(await status(api("/clinic", ClinicContext))).toBe(403); // must choose a password first (#21)
    const fresh = await api("/auth/password", Session, send("POST", { current: created.temporaryPassword, next: EXAMPLE_NEW }));
    ownerToken = fresh.token;
    asStaff(ownerToken);
    await api("/auth/acknowledgement", Session, send("POST", { kind: "confidentiality", version: CONFIDENTIALITY_NOTICE.version })); // privacy #21
    const clinic = await api("/clinic", ClinicContext);
    expect(clinic.account.name).toBe("Tala Kids Dental");
    expect(fresh.user.roles).toEqual(["owner", "dentist"]);
  });

  it("refuses a downgrade the clinic is over (B12 decision 12); once within it, the downgrade waits and blocks additions", async () => {
    asStaff(ownerToken);
    const branch = { name: "Dasmariñas", address: "9 Congressional Road, Dasmariñas", phone: "(046) 400 0301", openingHours: DEFAULT_OPENING_HOURS };
    const second = await api("/branches", Branch, send("POST", branch)); // Mid allows 3
    asOperator();
    const id = created.overview.account.id;
    await expect(api(`/operator/accounts/${id}/tier`, AccountOverview, send("PUT", { tier: "small" }))).rejects.toMatchObject({ status: 409, message: expect.stringContaining("2 open branches") });
    asStaff(ownerToken);
    await api(`/branches/${second.id}/archive`, Branch, send("POST"));
    asOperator();
    const waiting = await api(`/operator/accounts/${id}/tier`, AccountOverview, send("PUT", { tier: "small" }));
    expect(waiting.account.tier).toBe("mid"); // billing #27: a downgrade waits for the next due date
    asStaff(ownerToken);
    // B12 E13: while it waits, an addition is checked against the smaller plan, and usage reports that limit (bot report #19).
    const on = platform.subscriptions.find((s) => s.clinicId === id)!.downgrade!.on;
    await expect(api("/branches", Branch, send("POST", { ...branch, name: "Imus" }))).rejects.toMatchObject({ status: 409, message: limitMessage("small", "branches", on) });
    expect(await api("/clinic/usage", ClinicUsage)).toMatchObject({ tier: "mid", branches: { inUse: 1, limit: 1 }, staffLogins: { limit: 10 } });
    // Bring the date to today; subscriptions.test.ts walks the calendar itself.
    platform.subscriptions.find((s) => s.clinicId === id)!.downgrade!.on = today();
    expect(await api("/clinic/usage", ClinicUsage)).toMatchObject({ tier: "small", branches: { inUse: 1, limit: 1 } });
    // Logins are still under Small's 5, so adding staff still works.
    const open = (await api("/branches", z.array(Branch))).filter((b) => !b.archived);
    await api("/staff", z.unknown(), send("POST", { fullName: "Lia Santos", email: "lia@tala.demo", role: "admin", branchIds: [open[0]!.id] }));
    // And no cross-branch views on Small (decision #6).
    expect(await status(api(`/reports/finance?branch=all`, z.unknown()))).toBe(403);
  });

  it("suspension ends live staff sessions, and reactivation restores them", async () => {
    asOperator();
    await api(`/operator/accounts/${created.overview.account.id}/suspend`, AccountOverview, send("POST"));
    asStaff(ownerToken);
    expect(await status(api("/clinic", ClinicContext))).toBe(401); // decision #41: the very next request
    cookies();
    expect(await status(api("/auth/login", Session, send("POST", { email: "owner@tala.demo", password: EXAMPLE_NEW })))).toBe(403);
    asOperator();
    const back = await api(`/operator/accounts/${created.overview.account.id}/reactivate`, AccountOverview, send("POST"));
    expect(back.usage.branches).toBe(1); // nothing was lost (#26): the one open branch (the second was archived for the downgrade)
    asStaff(ownerToken);
    expect(await status(api("/clinic", ClinicContext))).toBe(200);
  });

  it("transfers ownership only to an active staff login, and the old Owner keeps their other role", async () => {
    const id = created.overview.account.id;
    asOperator();
    const candidates = await api(`/operator/accounts/${id}/staff`, z.array(OwnerCandidate));
    const lia = candidates.find((c) => c.email === "lia@tala.demo")!;
    expect(candidates.map((c) => c.email)).not.toContain("owner@tala.demo");
    // The Owner is an admin or a dentist, never front desk (sign-up's rule): not offered, and refused.
    asStaff(ownerToken);
    const open = (await api("/branches", z.array(Branch))).filter((b) => !b.archived);
    const desk = await api("/staff", AddStaffResult, send("POST", { fullName: "Fe Desk", email: "fe@tala.demo", role: "front_desk", branchIds: [open[0]!.id] }));
    asOperator();
    expect((await api(`/operator/accounts/${id}/staff`, z.array(OwnerCandidate))).map((c) => c.email)).not.toContain("fe@tala.demo");
    await expect(api(`/operator/accounts/${id}/owner`, AccountOverview, send("POST", { staffId: desk.staff.id }))).rejects.toMatchObject({
      status: 400, message: "The Owner must be an admin or a dentist. Fe Desk works at the front desk.",
    });
    expect(await status(api(`/operator/accounts/${id}/owner`, AccountOverview, send("POST", { staffId: "staff_villanueva" })))).toBe(400); // another account's
    platform.tenants[id]!.staff.find((s) => s.id === lia.staffId)!.deactivatedAt = new Date().toISOString();
    expect(await status(api(`/operator/accounts/${id}/owner`, AccountOverview, send("POST", { staffId: lia.staffId })))).toBe(400);
    delete platform.tenants[id]!.staff.find((s) => s.id === lia.staffId)!.deactivatedAt;

    const after = await api(`/operator/accounts/${id}/owner`, AccountOverview, send("POST", { staffId: lia.staffId }));
    expect(after.owner).toMatchObject({ email: "lia@tala.demo" });
    expect(platform.tenants[id]!.staff.filter((s) => s.isOwner)).toHaveLength(1);

    asStaff(ownerToken); // Dr. Ramos, still signed in
    expect((await api("/auth/me", SessionUser)).roles).toEqual(["dentist"]);
    expect(await status(api("/clinic/usage", ClinicUsage))).toBe(403); // clinic.manage went with ownership
    expect(await status(api("/clinic", ClinicContext))).toBe(200); // still works there
  });
});

describe("audit findings: duplicate names and a stranded old Owner", () => {
  it("treats inner spaces as one clinic name", async () => {
    asOperator();
    const twin = { ...TALA, account: { ...TALA.account, name: "Bulilit  Smiles   Pediatric Dental" }, owner: { ...TALA.owner, email: "twin@bulilit.demo" } };
    expect(await status(api("/operator/accounts", CreateAccountResult, multipart(twin)))).toBe(409);
    // Billing #10: a contact email in use is refused too, and so is a waiting sign-up's name.
    const sameEmail = { ...TALA, account: { ...TALA.account, name: "Brand New Dental", contactEmail: "HELLO@ngiti.demo" } };
    expect(await status(api("/operator/accounts", CreateAccountResult, multipart(sameEmail)))).toBe(409);
    const waitingName = { ...TALA, account: { ...TALA.account, name: "hagikgik kids  dental", contactEmail: "x@hagikgik2.demo" } };
    expect(await status(api("/operator/accounts", CreateAccountResult, multipart(waitingName)))).toBe(409);
  });

  it("gives an old Owner whose branches were all archived every open branch, so the app still opens for them", async () => {
    asOperator();
    const made = await api("/operator/accounts", CreateAccountResult, multipart({ ...TALA, account: { ...TALA.account, name: "Bituin Dental", contactEmail: "hello@bituin.demo" }, owner: { ...TALA.owner, email: "owner@bituin.demo" } }));
    const id = made.overview.account.id;
    const tenant = platform.tenants[id]!;
    const first = tenant.branches[0]!;
    // The Owner opened a second branch and archived the first: allowed, since an Owner works everywhere.
    tenant.branches.push({ ...first, id: `${first.id}_2`, name: "Second", archived: false });
    first.archived = true;
    tenant.staff.push({ id: `${id}_heir`, clinicId: id, fullName: "Heir Apparent", role: "admin", branchIds: [`${first.id}_2`] });
    const oldOwner = tenant.staff.find((s) => s.isOwner)!;
    tenant.staffCredentials.find((c) => c.staffId === oldOwner.id)!.mustChange = false;
    tenant.acknowledgements.push(...staffAcknowledged(id, [oldOwner])); // privacy #21: as if they had read it

    await api(`/operator/accounts/${id}/owner`, AccountOverview, send("POST", { staffId: `${id}_heir` }));
    expect(oldOwner.branchIds).toEqual([`${first.id}_2`]);
    asStaff(`demo.${id}.${oldOwner.id}`);
    expect(await status(api("/clinic", ClinicContext))).toBe(200);
  });
});

describe("free trial in the console (decisions 1, 2, 7, 8, 10, 11)", () => {
  const trialOf = (name: string, slug: string): CreateAccountInput => ({
    ...TALA, account: { ...TALA.account, name, contactEmail: `hello@${slug}.demo`, tier: "small" }, owner: { ...TALA.owner, email: `owner@${slug}.demo` },
    start: "trial", payment: undefined,
  });
  const action = (id: string, what: "extend" | "end") => api(`/operator/accounts/${id}/trial/${what}`, SubscriptionView, send("POST"));
  let sinag: string;

  it("starts a clinic on a free 3-day trial with no payment, holding a founding slot", async () => {
    asOperator();
    Object.assign(platform, { foundingSlotsLeft: 3, foundingSlotsTotal: 5 });
    const made = await api("/operator/accounts", CreateAccountResult, multipart(trialOf("Sinag Kids Dental", "sinag")));
    sinag = made.overview.account.id;
    const endsOn = trialSignInEndsOn(today());
    expect(made.overview).toMatchObject({ account: { status: "active" }, trial: { endsOn, daysLeft: 14, waiting: true }, usage: { texts: { limit: 0 } } });
    expect(platform.foundingSlotsLeft).toBe(2);
    const view = await api(`/operator/accounts/${sinag}/subscription`, SubscriptionView);
    expect(view).toMatchObject({ state: "trial", payments: [], pausedFor: null, trial: { startedOn: today(), endsOn, quote: { setupFee: 0, designAddOn: 0 } } });
    expect(view.nextAmount).toBe(view.trial!.quote.total);
    const signup = platform.signups.find((s) => s.approval?.clinicId === sinag)!;
    expect([signup.source, signup.status, signup.payment]).toEqual(["console", "approved", undefined]); // decision 14: nothing paid
    expect((await accounts()).find((a) => a.account.id === "clinic_demo")!.trial).toBeNull();
  });

  it("starts one without a slot when none are left, quoting the normal setup fee", async () => {
    asOperator();
    platform.foundingSlotsLeft = 0;
    const made = await api("/operator/accounts", CreateAccountResult, multipart(trialOf("Hiraya Kids Dental", "hiraya")));
    const view = await api(`/operator/accounts/${made.overview.account.id}/subscription`, SubscriptionView);
    expect(view.trial!.quote).toMatchObject({ setupFee: platform.prices.plans.small.setupFee });
    expect(platform.foundingSlotsLeft).toBe(0);
    platform.foundingSlotsLeft = 2;
  });

  it("refuses Design it for me in a trial, and a paid start without a payment", async () => {
    asOperator();
    const designed = { ...trialOf("Ulap Kids Dental", "ulap"), branding: { choice: "designed" as const, brief: "Calm and playful" } };
    expect(await status(api("/operator/accounts", CreateAccountResult, multipart(designed)))).toBe(400);
    expect(await status(api("/operator/accounts", CreateAccountResult, multipart({ ...trialOf("Ulap Kids Dental", "ulap"), start: "paid" })))).toBe(400);
    expect(platform.accounts.some((a) => a.name === "Ulap Kids Dental")).toBe(false);
  });

  it("adds 3 more days again and again, and ends a trial at once, giving its slot back; neither works on a paid clinic", async () => {
    asOperator();
    expect(await status(action(sinag, "extend"))).toBe(409); // still waiting for its Owner
    expect(beginTrial(sinag)).toBe(true);
    const endsOn = trialEndsOn(today());
    expect((await action(sinag, "extend")).trial!.endsOn).toBe(trialEndsOn(endsOn));
    expect((await action(sinag, "extend")).trial!.endsOn).toBe(trialEndsOn(trialEndsOn(endsOn)));
    const slots = platform.foundingSlotsLeft;
    expect(await action(sinag, "end")).toMatchObject({ state: "trial_ended", pausedFor: "trial", trial: { endsOn: today() } });
    expect(platform.foundingSlotsLeft).toBe(slots + 1);
    expect((await accounts()).find((a) => a.account.id === sinag)).toMatchObject({ account: { status: "suspended" }, trial: { daysLeft: 0 } });
    expect(await status(action("clinic_demo", "extend"))).toBe(409);
    expect(await status(action("clinic_demo", "end"))).toBe(409);
  });
});

describe("Primolar resets a clinic Owner's password", () => {
  const PHONE = "(046) 400 0777";
  let id = "";
  let ownerId = "";
  let hour = Date.now();
  const tenant = () => platform.tenants[id]!;
  const credential = () => tenant().staffCredentials.find((c) => c.staffId === ownerId)!;
  const ask = (extra: object = {}, clinic = id) => api(`/operator/accounts/${clinic}/owner-reset`, ResetOwnerPasswordResult, send("POST", { ownerId, phone: PHONE, spokeToOwner: true, ...extra }));
  const wait = (seconds: number) => vi.setSystemTime(Date.now() + seconds * 1000);
  const signInAs = (password: string) => api("/auth/login", Session, send("POST", { email: "owner@reset.demo", password }));

  beforeAll(async () => {
    asOperator();
    const made = await api("/operator/accounts", CreateAccountResult, multipart({
      ...TALA, account: { ...TALA.account, name: "Reset Kids Dental", contactEmail: "hello@reset.demo", tin: "345-678-977" },
      branch: { ...TALA.branch, phone: PHONE }, owner: { ...TALA.owner, fullName: "Dr. Rina Reset", email: "owner@reset.demo" },
    }));
    id = made.overview.account.id;
    ownerId = made.overview.owner!.staffId;
  });
  // Each case two hours later: the hourly limit and the one-minute gap start fresh.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime((hour += 2 * 3_600_000));
    asOperator();
  });
  afterAll(() => vi.useRealTimers());

  it("resets the Owner's password from the console: a new temporary one shown once, their sessions end, the old password stops, and they must choose their own", async () => {
    Object.assign(credential(), { password: EXAMPLE_NEW, mustChange: false });
    const { owner, temporaryPassword } = await ask();
    expect(owner).toEqual({ staffId: ownerId, name: "Dr. Rina Reset", email: "owner@reset.demo" });
    expect(temporaryPassword).toMatch(/^[A-Za-z2-9]{4}-[A-Za-z2-9]{4}-[A-Za-z2-9]{4}$/);
    // The mock's tokens can't be revoked: the old session is stopped at "Choose your own password" (as the staff reset).
    asStaff(`demo.${id}.${ownerId}`);
    await expect(api("/clinic", ClinicContext)).rejects.toMatchObject({ status: 403, message: "Choose your own password to continue" });
    cookies();
    expect(await status(signInAs(EXAMPLE_NEW))).toBe(401);
    expect((await signInAs(temporaryPassword)).user.mustChangePassword).toBe(true);
  });

  it("leaves the Owner's PIN and every other login of the clinic as they were", async () => {
    tenant().staffCredentials.push({ clinicId: id, staffId: "other", password: EXAMPLE_NEW, mustChange: false });
    const others = () => JSON.stringify([tenant().staffPins, tenant().staffCredentials.filter((c) => c.staffId !== ownerId)]);
    const before = others();
    await ask();
    expect(others()).toBe(before);
  });

  it("gives the numbers of the clinic's open branches only, and never Primolar's own contact", async () => {
    const phones = async () => (await api(`/operator/accounts/${id}/owner-reset`, OwnerResetView)).phones;
    platform.supportContacts[id] = { name: "Ana Reyes", phone: "0917 555 0101", email: "ana@primolar.ph" };
    tenant().branches.push({ ...tenant().branches[0]!, id: "closed", name: "Closed", phone: "(046) 400 0778", archived: true });
    expect(await phones()).toEqual([{ branch: "Silang", phone: PHONE }]);
    tenant().branches[1]!.archived = false;
    expect(await phones()).toEqual([{ branch: "Silang", phone: PHONE }, { branch: "Closed", phone: "(046) 400 0778" }]);
    tenant().branches.pop();
  });

  it("refuses a reset without the call ticked, or with a number that isn't on file", async () => {
    const before = credential().password;
    await expect(ask({ spokeToOwner: false })).rejects.toMatchObject({ status: 400, message: expect.stringContaining("Call the clinic and speak to the Owner first, then tick the box") });
    await expect(ask({ phone: "0917 555 0101" })).rejects.toMatchObject({ status: 409, message: "That number is no longer on file. Close this and start again." });
    expect(credential().password).toBe(before);
  });

  it("refuses a reset when there is no Owner, the Owner changed, or their login is deactivated", async () => {
    const owner = tenant().staff.find((s) => s.id === ownerId)!;
    await expect(ask({ ownerId: "someone" })).rejects.toMatchObject({ status: 409, message: "Dr. Rina Reset is now the Owner. Close this and start again." });
    owner.deactivatedAt = new Date().toISOString();
    await expect(ask()).rejects.toMatchObject({ status: 409, message: "Dr. Rina Reset's login is deactivated. Transfer ownership to someone else first." });
    delete owner.deactivatedAt;
    delete owner.isOwner;
    await expect(ask()).rejects.toMatchObject({ status: 409, message: "This clinic has no Owner on record." });
    owner.isOwner = true;
  });

  it("is the operator's alone: signed out, a clinic Owner and an unknown clinic are refused", async () => {
    await expect(ask({}, "nope")).rejects.toMatchObject({ status: 404, message: "Clinic account not found" });
    for (const cookie of [[], [`pd_session=${DEMO_OWNER}`], [`pd_operator=${DEMO_OWNER}`]]) {
      cookies(...cookie);
      expect([await status(ask()), await status(api(`/operator/accounts/${id}/owner-reset`, OwnerResetView))]).toEqual([401, 401]);
    }
  });

  it("keeps a demo Owner on the demo password", async () => {
    await expect(ask({ ownerId: "staff_villanueva", phone: "(046) 471 2580" }, "clinic_demo")).rejects.toMatchObject({ status: 403, message: `Demo logins keep the demo password (${DEMO_PASSWORD})` });
  });

  it("refuses a second reset within a minute, and allows it after", async () => {
    const first = await ask();
    wait(59);
    await expect(ask()).rejects.toMatchObject({ status: 409, message: "Dr. Rina Reset's password was reset less than a minute ago. Check with your team, or try again in a minute." });
    expect(credential().password).toBe(first.temporaryPassword);
    wait(2);
    expect((await ask()).temporaryPassword).not.toBe(first.temporaryPassword);
  });

  it("allows 10 Owner resets an hour per operator, then refuses the next", async () => {
    for (let i = 0; i < STAFF_PASSWORD_RESETS_PER_HOUR; i++) {
      await ask();
      wait(61);
    }
    await expect(ask()).rejects.toMatchObject({ status: 429, message: STAFF_RESET_LIMIT_MESSAGE });
  });

  it("writes the Owner's reset to the clinic's log as Primolar, never the password", async () => {
    const before = tenant().auditEvents.length;
    const { temporaryPassword } = await ask();
    expect(tenant().auditEvents.slice(before)).toMatchObject([{ clinicId: id, actorId: "primolar", actorName: "Primolar", action: "update", record: "Owner login (password reset by Primolar: Dr. Rina Reset)" }]);
    expect(JSON.stringify(tenant().auditEvents)).not.toContain(temporaryPassword);
  });
});
