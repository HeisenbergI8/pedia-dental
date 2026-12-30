import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { setupServer } from "msw/node";
import { z } from "zod";
import {
  CONFIDENTIALITY_NOTICE,
  AddStaffResult,
  Appointment,
  Chair,
  Procedure,
  PlanItem,
  Branch,
  ClinicAccount,
  ClinicContext,
  ClinicUsage,
  DEFAULT_OPENING_HOURS,
  LetterheadSettings,
  LoginResult,
  Patient,
  ResetStaffPasswordResult,
  STAFF_PASSWORD_RESETS_PER_HOUR,
  STAFF_RESET_LIMIT_MESSAGE,
  Session,
  SessionUser,
  StaffMember,
  duplicateNameMessage,
  featureMessage,
  passwordResetRecord,
  type AddStaffInput,
  type BranchInput,
} from "@pedia/shared";
import { api } from "@/lib/api-client";
import { env } from "@/lib/env";
import { platform } from "./db";
import { DEMO_PASSWORD, staffEmail } from "./demo-accounts";
import { handlers } from "./handlers";

const server = setupServer(...handlers);
const signIn = (token: string | null) => vi.stubGlobal("document", { cookie: token ? `pd_session=${token}` : "" });
const NGITI_OWNER = "demo.clinic_ngiti.ngiti_staff_lim";
const DEMO_OWNER = "demo.clinic_demo.staff_villanueva";
const DEMO_ADMIN = "demo.clinic_demo.staff_delacruz";
const EXAMPLE_NEW = "EXAMPLE-chosen-at-first-sign-in";
const EXAMPLE_WRONG = "EXAMPLE-wrong";
const EXAMPLE_LATER = "EXAMPLE-chosen-from-the-menu";
const send = (method: string, body?: unknown) => ({ method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const login = (email: string, secret: string) => api("/auth/login", LoginResult, send("POST", { email, password: secret }));
const branch = (name: string): BranchInput => ({ name, address: `1 ${name} Road, Cavite`, phone: "(046) 400 0000", openingHours: DEFAULT_OPENING_HOURS });
const newcomer = (email: string): AddStaffInput => ({ fullName: "Nora Ramos", email, role: "front_desk", branchIds: ["branch_ngiti_bacoor"] });

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterAll(() => {
  server.close();
  vi.unstubAllGlobals();
});

describe("Starter tier at its limits (done-when)", () => {
  beforeAll(async () => {
    // Starter has 10 logins (feature 16, revised); Ngiti is seeded with 5 (D19). Fill it so the refusal is reachable.
    signIn(NGITI_OWNER);
    for (let i = 1; i <= 5; i++) await api("/staff", AddStaffResult, send("POST", newcomer(`fill${i}@ngiti.demo`)));
  });

  it("shows Ngiti at 1 of 1 branches and 10 of 10 logins", async () => {
    signIn(NGITI_OWNER);
    const usage = await api("/clinic/usage", ClinicUsage);
    expect(usage).toMatchObject({ tier: "small", branches: { inUse: 1, limit: 1 }, staffLogins: { inUse: 10, limit: 10 } });
  });

  it("refuses a second branch and an eleventh login, naming the limit and how to lift it", async () => {
    signIn(NGITI_OWNER);
    await expect(api("/branches", Branch, send("POST", branch("Kawit")))).rejects.toMatchObject({
      status: 409,
      message: "Your Starter plan includes 1 branch. Contact Primolar to upgrade.",
    });
    await expect(api("/staff", AddStaffResult, send("POST", newcomer("nora@ngiti.demo")))).rejects.toMatchObject({
      status: 409,
      message: "Your Starter plan includes 10 staff logins. Contact Primolar to upgrade.",
    });
  });

  it("never archives the last open branch", async () => {
    signIn(NGITI_OWNER);
    await expect(api("/branches/branch_ngiti_bacoor/archive", Branch, send("POST"))).rejects.toMatchObject({ status: 409 });
  });
});

describe("deactivating frees a seat (decisions #10, #23)", () => {
  let added: AddStaffResult;

  it("refuses to deactivate the Owner", async () => {
    signIn(NGITI_OWNER);
    await expect(api("/staff/ngiti_staff_lim/deactivate", StaffMember, send("POST"))).rejects.toMatchObject({ status: 400 });
  });

  it("deactivates Joy Tan, which ends her session, then adds Nora in her seat", async () => {
    signIn(NGITI_OWNER);
    const tan = await api("/staff/ngiti_staff_tan/deactivate", StaffMember, send("POST"));
    expect(tan.deactivatedAt).toBeDefined();
    signIn("demo.clinic_ngiti.ngiti_staff_tan");
    await expect(api("/patients", z.array(Patient))).rejects.toMatchObject({ status: 401 });

    signIn(NGITI_OWNER);
    added = await api("/staff", AddStaffResult, send("POST", newcomer("nora@ngiti.demo")));
    expect(added.temporaryPassword).toMatch(/^[A-Za-z2-9]{4}-[A-Za-z2-9]{4}-[A-Za-z2-9]{4}$/);
    expect(added.pin).toMatch(/^\d{4}$/);
    expect((await api("/clinic/usage", ClinicUsage)).staffLogins).toEqual({ inUse: 10, limit: 10 });
    // Her name stays for what she recorded; the temporary password is never served again.
    const staff = await api("/staff", z.array(StaffMember));
    expect(staff.find((s) => s.id === "ngiti_staff_tan")?.fullName).toBe("Joy Tan");
    expect(JSON.stringify(staff)).not.toContain(added.temporaryPassword);
  });

  it("won't reactivate Joy while the account is full", async () => {
    signIn(NGITI_OWNER);
    await expect(api("/staff/ngiti_staff_tan/reactivate", StaffMember, send("POST"))).rejects.toMatchObject({ status: 409 });
  });

  it("makes Nora choose her own password before anything else (decision #21)", async () => {
    signIn(null);
    await expect(login("nora@ngiti.demo", DEMO_PASSWORD)).rejects.toMatchObject({ status: 401 });
    const first = (await login("nora@ngiti.demo", added.temporaryPassword)) as Session;
    expect(first.user.mustChangePassword).toBe(true);

    signIn(first.token);
    await expect(api("/patients", z.array(Patient))).rejects.toMatchObject({ status: 403, message: "Choose your own password to continue" });
    // Nor can the device be handed on to a colleague's PIN to get past it.
    await expect(api("/auth/switch", Session, send("POST", { accountId: "ngiti_staff_reyes", pin: "3691" }))).rejects.toMatchObject({ status: 403 });
    await expect(api("/auth/password", Session, send("POST", { current: EXAMPLE_WRONG, next: EXAMPLE_NEW }))).rejects.toMatchObject({ status: 400 });
    const changed = await api("/auth/password", Session, send("POST", { current: added.temporaryPassword, next: EXAMPLE_NEW }));
    expect(changed.user.mustChangePassword).toBeUndefined();
    expect(changed.user.mustAcknowledge).toBe("confidentiality");
    await expect(api("/patients", z.array(Patient))).rejects.toMatchObject({ status: 403, message: "Acknowledge patient confidentiality to continue" });
    await api("/auth/acknowledgement", Session, send("POST", { kind: "confidentiality", version: CONFIDENTIALITY_NOTICE.version }));
    expect((await api("/patients", z.array(Patient))).length).toBeGreaterThan(0);

    signIn(null);
    await expect(login("nora@ngiti.demo", added.temporaryPassword)).rejects.toMatchObject({ status: 401 });
    expect(await login("nora@ngiti.demo", EXAMPLE_NEW)).toHaveProperty("token");
  });

  it("lets Nora change her own password again from the account menu, and the old one stops working", async () => {
    signIn(null);
    const own = (await login("nora@ngiti.demo", EXAMPLE_NEW)) as Session;
    signIn(own.token);
    await expect(api("/auth/password", Session, send("POST", { current: EXAMPLE_WRONG, next: EXAMPLE_LATER }))).rejects.toMatchObject({ status: 400, message: "That isn't your current password" });
    const changed = await api("/auth/password", Session, send("POST", { current: EXAMPLE_NEW, next: EXAMPLE_LATER }));
    expect([changed.user.id, changed.user.mustChangePassword]).toEqual([own.user.id, undefined]);

    signIn(null);
    await expect(login("nora@ngiti.demo", EXAMPLE_NEW)).rejects.toMatchObject({ status: 401 });
    expect(await login("nora@ngiti.demo", EXAMPLE_LATER)).toHaveProperty("token");
  });

  it("won't let Nora deactivate herself, even once she is an Owner's peer", async () => {
    // Self-deactivation needs clinic.manage first, which only the Owner holds; the Owner case is covered above.
    signIn("demo.clinic_ngiti." + added.staff.id);
    await expect(api(`/staff/${added.staff.id}/deactivate`, StaffMember, send("POST"))).rejects.toMatchObject({ status: 403 });
  });
});

describe("one login per email, and who sees staff emails (audit findings)", () => {
  const ngiti = () => platform.tenants.clinic_ngiti!;
  const joyEmail = () => staffEmail(ngiti().staff.find((s) => s.id === "ngiti_staff_tan")!);

  it("won't reuse a deactivated login's email, so reactivating can't make two logins one email", async () => {
    signIn(NGITI_OWNER);
    await api("/staff/ngiti_staff_dizon/deactivate", StaffMember, send("POST")); // a free seat, so only the email can refuse
    await expect(api("/staff", AddStaffResult, send("POST", newcomer(joyEmail())))).rejects.toMatchObject({ status: 409 });
  });

  it("won't reactivate a login whose email another login now has", async () => {
    const nora = ngiti().staff.find((s) => s.email === "nora@ngiti.demo")!;
    const before = nora.email;
    nora.email = joyEmail(); // as if it had slipped in before this check existed
    try {
      signIn(NGITI_OWNER);
      await expect(api("/staff/ngiti_staff_tan/reactivate", StaffMember, send("POST"))).rejects.toMatchObject({ status: 409 });
    } finally {
      nora.email = before;
    }
  });

  it("serves sign-in emails to the Owner only, and deactivation to staff only", async () => {
    signIn(NGITI_OWNER);
    const owners = await api("/staff", z.array(StaffMember));
    expect(owners.some((s) => s.email === "nora@ngiti.demo")).toBe(true);
    expect(owners.find((s) => s.id === "ngiti_staff_tan")?.deactivatedAt).toBeDefined();

    signIn("demo.clinic_ngiti.ngiti_staff_reyes"); // a dentist: needs who is active, not anyone's email
    const dentists = await api("/staff", z.array(StaffMember));
    expect(dentists.some((s) => s.email)).toBe(false);
    expect(dentists.find((s) => s.id === "ngiti_staff_tan")?.deactivatedAt).toBeDefined();

    const guardian = ngiti().patients[0]!.guardians[0]!;
    signIn(`demo.clinic_ngiti.guardian.${guardian.id}`);
    const parents = await api("/staff", z.array(StaffMember));
    expect(parents.some((s) => s.email || s.deactivatedAt)).toBe(false);
    expect(parents.map((s) => s.fullName)).toContain("Joy Tan"); // names stay on what she recorded
  });

  it("keeps seeded demo logins on the demo password", async () => {
    signIn("demo.clinic_ngiti.ngiti_staff_reyes");
    await expect(api("/auth/password", Session, send("POST", { current: DEMO_PASSWORD, next: EXAMPLE_NEW }))).rejects.toMatchObject({ status: 403 });
  });
});

describe("the Owner resets a staff password (Settings → Staff logins)", () => {
  const AFTER_RESET = "EXAMPLE-chosen-after-reset";
  const noraId = () => platform.tenants.clinic_ngiti!.staff.find((s) => s.email === "nora@ngiti.demo")!.id;
  const resetOf = (id: string) => api(`/staff/${id}/reset-password`, ResetStaffPasswordResult, send("POST"));
  let reset: ResetStaffPasswordResult;

  it("resets Nora's password: a new temporary one shown once, her sessions end, and she must choose her own again", async () => {
    signIn(NGITI_OWNER);
    reset = await resetOf(noraId());
    expect(reset.temporaryPassword).toMatch(/^[A-Za-z2-9]{4}-[A-Za-z2-9]{4}-[A-Za-z2-9]{4}$/);
    expect(reset.staff.email).toBe("nora@ngiti.demo");
    // The mock's tokens can't be revoked (the token is the account id): its old session can only change the password
    // now, which needs the new temporary one. The API deletes the sessions (its twin checks the count).
    signIn(`demo.clinic_ngiti.${noraId()}`);
    await expect(api("/patients", z.array(Patient))).rejects.toMatchObject({ status: 403, message: "Choose your own password to continue" });

    signIn(null);
    // Her own password before the reset: the one she chose from the account menu (the case above).
    await expect(login("nora@ngiti.demo", EXAMPLE_LATER)).rejects.toMatchObject({ status: 401 });
    const first = (await login("nora@ngiti.demo", reset.temporaryPassword)) as Session;
    expect(first.user.mustChangePassword).toBe(true);
    signIn(first.token);
    const changed = await api("/auth/password", Session, send("POST", { current: reset.temporaryPassword, next: AFTER_RESET }));
    // She read the confidentiality notice the first time; a reset doesn't ask again.
    expect([changed.user.mustChangePassword, changed.user.mustAcknowledge]).toEqual([undefined, undefined]);
  });

  it("is the Owner's alone: an admin is refused", async () => {
    signIn(DEMO_ADMIN);
    await expect(resetOf("staff_cruz")).rejects.toMatchObject({ status: 403 });
  });

  it("won't reset the Owner's own password, or a deactivated login", async () => {
    signIn(NGITI_OWNER);
    await expect(resetOf("ngiti_staff_lim")).rejects.toMatchObject({ status: 400, message: "You can't reset your own password." });
    await expect(resetOf("ngiti_staff_tan")).rejects.toMatchObject({ status: 409, message: "Joy Tan's login is deactivated. Reactivate it first." });
  });

  it("writes who reset whom to the audit trail, never the password", () => {
    const trail = platform.tenants.clinic_ngiti!.auditEvents;
    expect(trail.filter((e) => e.record === passwordResetRecord("Nora Ramos")).map((e) => [e.actorId, e.action])).toEqual([["ngiti_staff_lim", "update"]]);
    expect(JSON.stringify(trail)).not.toContain(reset.temporaryPassword);
  });

  it("keeps seeded demo logins on the demo password when the Owner resets one", async () => {
    signIn(NGITI_OWNER);
    await expect(resetOf("ngiti_staff_reyes")).rejects.toMatchObject({ status: 403, message: `Demo logins keep the demo password (${DEMO_PASSWORD})` });
  });

  it("allows 10 resets an hour per Owner, then refuses the next", async () => {
    // The demo clinic's Owner, so the Ngiti Owner's resets above don't count toward this one's hour.
    signIn(DEMO_OWNER);
    const { staff } = await api("/staff", AddStaffResult, send("POST", { fullName: "Ramon Sison", email: "ramon@bulilit.demo", role: "front_desk", branchIds: ["branch_imus"] }));
    for (let i = 0; i < STAFF_PASSWORD_RESETS_PER_HOUR; i++) await resetOf(staff.id);
    await expect(resetOf(staff.id)).rejects.toMatchObject({ status: 429, message: STAFF_RESET_LIMIT_MESSAGE });
  });
});

describe("a staff login changes its own PIN", () => {
  const EXAMPLE_NORA = "EXAMPLE-chosen-after-reset"; // Nora's, from the cases above
  const NORA = () => `demo.clinic_ngiti.${platform.tenants.clinic_ngiti!.staff.find((s) => s.email === "nora@ngiti.demo")!.id}`;
  const tenant = platform.tenants.clinic_ngiti!;
  const noraId = () => NORA().split(".")[2]!;
  const row = () => tenant.staffPins.find((p) => p.staffId === noraId());
  const setPin = (pin: string, current = EXAMPLE_NORA) => api("/auth/pin", z.object({}), send("POST", { current, pin }));
  const switchTo = (pin: string) => api("/auth/switch", Session, send("POST", { accountId: noraId(), pin }));

  it("changes a PIN with the password: the old one stops at once, the new one switches user", async () => {
    const old = row()!.pin;
    signIn(NORA());
    await setPin("7315");
    signIn("demo.clinic_ngiti.ngiti_staff_reyes");
    if (old !== "7315") await expect(switchTo(old)).rejects.toMatchObject({ status: 401 });
    expect((await switchTo("7315")).user).toMatchObject({ id: noraId(), canChangePin: true });
  });

  it("clears the wrong PIN tries, keeps every session, and lets a login with no PIN set one", async () => {
    row()!.failedAt = Array.from({ length: 5 }, () => new Date().toISOString());
    signIn(NORA());
    await setPin("4821");
    expect(row()!.failedAt).toEqual([]);
    expect((await api("/auth/me", SessionUser)).id).toBe(noraId());
    tenant.staffPins.splice(tenant.staffPins.indexOf(row()!), 1);
    await setPin("2468");
    expect(row()).toMatchObject({ pin: "2468", failedAt: [] });
  });

  it("refuses a wrong password, a PIN that isn't 4 numbers, and the PIN they already have", async () => {
    signIn(NORA());
    await expect(setPin("7315", EXAMPLE_WRONG)).rejects.toMatchObject({ status: 400, message: "That isn't your current password" });
    for (const pin of ["123", "12345", "12a4"]) await expect(setPin(pin)).rejects.toMatchObject({ status: 400, message: expect.stringContaining("Enter 4 numbers") });
    await expect(setPin("2468")).rejects.toMatchObject({ status: 400, message: "That's already your PIN. Choose a different one." });
    expect(row()!.pin).toBe("2468");
  });

  it("keeps a demo login on its demo PIN", async () => {
    signIn(DEMO_ADMIN);
    await expect(setPin("7315", DEMO_PASSWORD)).rejects.toMatchObject({ status: 403, message: "Demo logins keep their demo PIN" });
    expect(platform.tenants.clinic_demo!.staffPins.find((p) => p.staffId === "staff_delacruz")!.pin).toBe("1793");
  });

  it("refuses a PIN change signed out, from a parent, and before choosing a password", async () => {
    signIn(null);
    await expect(setPin("7315")).rejects.toMatchObject({ status: 401, message: "Sign in to change your PIN" });
    signIn(`demo.clinic_demo.guardian.${platform.tenants.clinic_demo!.portalAccounts[0]!.guardianId}`);
    expect((await api("/auth/me", SessionUser)).canChangePin).toBeUndefined();
    await expect(setPin("7315")).rejects.toMatchObject({ status: 403, message: "PINs are for clinic staff" });
    const own = tenant.staffCredentials.find((c) => c.staffId === noraId())!;
    own.mustChange = true;
    signIn(NORA());
    await expect(setPin("7315")).rejects.toMatchObject({ status: 403, message: "Choose your own password to continue" });
    own.mustChange = false;
  });

  it("writes each PIN change and wrong password to the log, never the PIN", async () => {
    signIn(NORA());
    const before = tenant.auditEvents.length;
    await setPin("9071", EXAMPLE_WRONG).catch(() => undefined);
    await setPin("9071");
    await setPin("9071").catch(() => undefined); // the same again: refused, and nothing changed
    expect(tenant.auditEvents.slice(before).map((e) => [e.actorId, e.action, e.record])).toEqual([[noraId(), "denied", "PIN"], [noraId(), "update", "PIN"]]);
  });
});

describe("archiving frees a branch slot (Clinic, decisions #10, #22)", () => {
  it("adds a third branch, refuses a fourth, and allows it once one is archived", async () => {
    signIn(DEMO_OWNER);
    const third = await api("/branches", Branch, send("POST", branch("Bacoor")));
    await expect(api("/branches", Branch, send("POST", branch("Kawit")))).rejects.toMatchObject({
      status: 409,
      message: "Your Clinic plan includes 3 branches. Contact Primolar to upgrade.",
    });
    expect((await api(`/branches/${third.id}/archive`, Branch, send("POST"))).archived).toBe(true);
    expect((await api("/branches", Branch, send("POST", branch("Kawit")))).archived).toBe(false);
    // The archived one leaves the switcher (decision #22) but stays in GET /branches for old records.
    expect((await api("/clinic", ClinicContext)).branches.map((b) => b.name)).not.toContain("Bacoor");
    expect((await api("/branches", z.array(Branch))).map((b) => b.name)).toContain("Bacoor");
  });

  it("won't archive a branch with upcoming bookings", async () => {
    signIn(DEMO_OWNER);
    await expect(api("/branches/branch_dasma/archive", Branch, send("POST"))).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/upcoming appointment/) });
  });

  it("keeps an over-limit account working after a downgrade, but adds nothing (decision #9)", async () => {
    const demo = platform.accounts.find((a) => a.id === "clinic_demo")!;
    demo.tier = "small"; // the operator's change (chunk 21), made directly here
    try {
      signIn(DEMO_OWNER);
      expect((await api("/clinic", ClinicContext)).branches.length).toBe(3); // Imus, Dasmariñas, Kawit
      await expect(api("/branches", Branch, send("POST", branch("Rosario")))).rejects.toMatchObject({ status: 409 });
    } finally {
      demo.tier = "mid";
    }
  });
});

describe("branding (decisions #28–#31)", () => {
  it("saves a light colour as chosen (darkened for buttons when shown), and a dark one", async () => {
    signIn(NGITI_OWNER);
    const light = await api("/clinic/branding", ClinicAccount, send("PUT", { brandColor: "#e07a48", headingFont: null }));
    expect(light.brandColor).toBe("#e07a48");
    const saved = await api("/clinic/branding", ClinicAccount, send("PUT", { brandColor: "#0D6E8C", headingFont: null }));
    expect(saved.brandColor).toBe("#0d6e8c");
    expect((await api("/clinic", ClinicContext)).account.brandColor).toBe("#0d6e8c");
  });

  it("lets a Starter clinic choose a heading font (billing #8)", async () => {
    signIn(NGITI_OWNER);
    const saved = await api("/clinic/branding", ClinicAccount, send("PUT", { brandColor: "#1e5fb4", headingFont: "nunito" }));
    expect(saved.headingFont).toBe("nunito");
    expect((await api("/clinic", ClinicContext)).account.headingFont).toBe("nunito");
  });

  it("is the Owner's alone", async () => {
    signIn(DEMO_ADMIN);
    await expect(api("/clinic/branding", ClinicAccount, send("PUT", { brandColor: "#1e5fb4", headingFont: null }))).rejects.toMatchObject({ status: 403 });
    await expect(api("/staff", AddStaffResult, send("POST", newcomer("x@bulilit.demo")))).rejects.toMatchObject({ status: 403 });
  });

  it("serves the seeded logo as a static file, and an uploaded one from the store", async () => {
    signIn(NGITI_OWNER);
    expect((await api("/clinic", ClinicContext)).logoUrl).toBe("/demo/ngiti-logo.svg");
    const form = new FormData();
    form.set("file", new Blob(['<svg xmlns="http://www.w3.org/2000/svg"/>'], { type: "image/svg+xml" }), "logo.svg");
    const account = await api("/clinic/logo", ClinicAccount, { method: "PUT", body: form });
    const { logoUrl } = await api("/clinic", ClinicContext);
    expect(logoUrl).toContain(`/clinic/logo?v=${encodeURIComponent(account.logoRef!)}`);
    const res = await fetch(`${env.apiUrl}/clinic/logo`, { credentials: "include" });
    expect(res.headers.get("content-type")).toBe("image/svg+xml");
    expect(res.headers.get("content-security-policy")).toContain("sandbox");

    const gif = new FormData();
    gif.set("file", new Blob(["GIF89a"], { type: "image/gif" }), "logo.gif");
    await expect(api("/clinic/logo", ClinicAccount, { method: "PUT", body: gif })).rejects.toMatchObject({ status: 400 });
  });

  it("checks the TIN format (decision #42)", async () => {
    signIn(NGITI_OWNER);
    const profile = { name: "Ngiti Kids Dental", contactEmail: "hello@ngiti.demo", tin: "234567890" };
    await expect(api("/clinic", ClinicAccount, send("PUT", profile))).rejects.toMatchObject({ status: 400 });
    expect((await api("/clinic", ClinicAccount, send("PUT", { ...profile, tin: "234-567-890-0001" }))).tin).toBe("234-567-890-0001");
  });

  it("refuses a rename to another clinic's or a waiting sign-up's name, and a name over 80 characters (audit #4, #26)", async () => {
    signIn(NGITI_OWNER);
    const profile = { name: "Ngiti Kids Dental", contactEmail: "hello@ngiti.demo", tin: "234-567-890-0001" };
    await expect(api("/clinic", ClinicAccount, send("PUT", { ...profile, name: "  bulilit smiles   PEDIATRIC dental " }))).rejects.toMatchObject({
      status: 409,
      message: duplicateNameMessage("  bulilit smiles   PEDIATRIC dental "),
    });
    await expect(api("/clinic", ClinicAccount, send("PUT", { ...profile, name: "Hagikgik Kids Dental" }))).rejects.toMatchObject({ status: 409 });
    await expect(api("/clinic", ClinicAccount, send("PUT", { ...profile, name: "N".repeat(81) }))).rejects.toMatchObject({ status: 400 });
    expect((await api("/clinic", ClinicAccount, send("PUT", { ...profile, name: "ngiti kids dental" }))).name).toBe("ngiti kids dental"); // its own name, any case
    await api("/clinic", ClinicAccount, send("PUT", profile));
  });
});

describe("custom letterhead (D11, decisions 22, 24)", () => {
  const text = { mode: "text", tagline: "Gentle care for little teeth", listBranches: true, socialLinks: ["fb.com/bulilit"], dentistLine: null, footerNote: "Open Saturdays" } as const;
  const png = () => {
    const form = new FormData();
    form.set("file", new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47]), new Uint8Array(1000)], "letterhead.png", { type: "image/png" }));
    return form;
  };

  it("refuses a custom letterhead on Starter, but lets any plan go back to standard", async () => {
    signIn(NGITI_OWNER);
    await expect(api("/clinic/letterhead", LetterheadSettings, send("PUT", text))).rejects.toMatchObject({ status: 409, message: featureMessage("small", "customLetterhead") });
    await expect(api("/clinic/letterhead/image", LetterheadSettings, { method: "PUT", body: png() })).rejects.toMatchObject({ status: 409 });
    expect((await api("/clinic/letterhead", LetterheadSettings, send("PUT", { ...text, mode: "standard" }))).mode).toBe("standard");
  });

  it("saves a Clinic plan's own text, and every staff member reads it", async () => {
    signIn(DEMO_OWNER);
    expect((await api("/clinic/letterhead", LetterheadSettings)).mode).toBe("standard"); // never customised
    expect(await api("/clinic/letterhead", LetterheadSettings, send("PUT", text))).toMatchObject({ ...text, imageUpdatedAt: null });
    signIn("demo.clinic_demo.staff_cruz"); // front desk makes documents
    expect((await api("/clinic/letterhead", LetterheadSettings)).tagline).toBe(text.tagline);
    await expect(api("/clinic/letterhead", LetterheadSettings, send("PUT", text))).rejects.toMatchObject({ status: 403 });
  });

  it("stores a letterhead image, counted toward storage, and goes back to standard when it is removed", async () => {
    signIn(DEMO_OWNER);
    const before = (await api("/clinic/usage", ClinicUsage)).storage.inUse;
    const saved = await api("/clinic/letterhead/image", LetterheadSettings, { method: "PUT", body: png() });
    expect([saved.mode, !!saved.imageUpdatedAt]).toEqual(["image", true]);
    expect((await api("/clinic/usage", ClinicUsage)).storage.inUse).toBe(before + 1004);
    const removed = await api("/clinic/letterhead/image", LetterheadSettings, { method: "DELETE" });
    expect([removed.mode, removed.imageUpdatedAt]).toEqual(["standard", null]);
    expect((await api("/clinic/usage", ClinicUsage)).storage.inUse).toBe(before);
  });
});

/** The API's cases, with the same titles: apps/api/test/int/chairs-and-fees.int.test.ts. */
describe("the Owner's chairs", () => {
  const demo = () => platform.tenants.clinic_demo!;
  const add = (name: string, branchId = "branch_imus") => api("/chairs", Chair, send("POST", { branchId, name }));
  const rename = (id: string, name: string) => api(`/chairs/${id}`, Chair, send("PUT", { name }));
  const archive = (id: string) => api(`/chairs/${id}/archive`, Chair, send("POST"));
  const setFee = (code: string, fee: unknown) => api(`/procedures/${code}/fee`, Procedure, send("PUT", { fee }));
  const chairs = () => api("/chairs", z.array(Chair));
  const feeOf = async (code: string) => (await api("/procedures", z.array(Procedure))).find((p) => p.code === code)!.fee;
  const slot = (chairId: string, startsAt: string, dentistId = "staff_reyes") => ({ patientId: "patient_sibling", chairId, startsAt, dentistId, durationMin: 30, reason: "Check-up" });
  const book = (body: object) => api("/appointments", Appointment, send("POST", body));
  const cancel = (id: string) => api(`/appointments/${id}/status`, Appointment, send("POST", { status: "cancelled", cancelReason: "Test" }));
  const at = (day: string, hhmm: string) => new Date(`${day}T${hhmm}:00+08:00`).toISOString();
  const refused = (res: Promise<unknown>, status: number, message: string) => expect(res).rejects.toMatchObject({ status, message: expect.stringContaining(message) as string });
  const audited = async (fn: () => Promise<unknown>) => {
    const before = demo().auditEvents.length;
    await fn();
    return demo().auditEvents.slice(before).map((e) => `${e.actorId} ${e.action} ${e.record}`).filter((e) => / (Chair|Fee) \(/.test(e));
  };
  let imus = "";
  let silang!: Branch;
  let first!: Chair;
  beforeAll(() => {
    imus = demo().branches.find((b) => b.id === "branch_imus")!.name;
    // Straight into the store: earlier cases left the account at its branch limit.
    silang = { id: "branch_silang", clinicId: "clinic_demo", archived: false, ...branch("Silang") };
    first = { id: "chair_silang", clinicId: "clinic_demo", branchId: silang.id, name: "Chair 1" };
    demo().branches.push(silang);
    demo().chairs.push(first);
  });
  beforeEach(() => signIn(DEMO_OWNER));

  it("adds a chair at a branch, last in its list, and it can be booked at once", async () => {
    let chair!: Chair;
    expect(await audited(async () => { chair = await add(" Chair 9 "); })).toEqual([`staff_villanueva create Chair (Chair 9, ${imus})`]);
    expect(chair).toMatchObject({ clinicId: "clinic_demo", branchId: "branch_imus", name: "Chair 9", archived: false });
    expect((await chairs()).filter((c) => c.branchId === "branch_imus").at(-1)).toEqual(chair);
    await book(slot(chair.id, at("2030-05-06", "09:00")));
  });

  it("renames a chair, keeping its bookings", async () => {
    const chair = await add("Rename me");
    const { id } = await book(slot(chair.id, at("2030-05-06", "10:00")));
    expect(await audited(async () => {
      expect(await rename(chair.id, "Surgery room")).toEqual({ ...chair, name: "Surgery room" });
      await rename(chair.id, "Surgery room"); // the same name again writes nothing
    })).toEqual([`staff_villanueva update Chair (renamed: Rename me to Surgery room, ${imus})`]);
    expect(demo().appointments.find((a) => a.id === id)?.chairId).toBe(chair.id);
  });

  it("archives a chair with only past bookings, and still lists it, marked archived", async () => {
    const chair = await add("Old chair");
    const { id } = await book(slot(chair.id, at("2030-05-06", "11:00")));
    demo().appointments.find((a) => a.id === id)!.startsAt = at("2020-05-06", "11:00");
    expect(await audited(async () => {
      expect(await archive(chair.id)).toEqual({ ...chair, archived: true });
      await archive(chair.id); // again: as is, nothing written
    })).toEqual([`staff_villanueva update Chair (archived: Old chair, ${imus})`]);
    expect((await chairs()).find((c) => c.id === chair.id)).toEqual({ ...chair, archived: true });
  });

  it("won't archive a branch's last open chair", async () => {
    expect(await audited(() => refused(archive(first.id), 409, "Chair 1 is the only open chair at Silang. Add another chair before archiving it."))).toEqual([]);
    expect((await chairs()).find((c) => c.id === first.id)?.archived).toBe(false);
  });

  it("won't archive a chair with upcoming bookings, and will once they're cancelled", async () => {
    const chair = await add("Busy chair");
    const [a, b] = [await book(slot(chair.id, at("2030-05-07", "09:00"))), await book(slot(chair.id, at("2030-05-07", "10:00")))];
    await refused(archive(chair.id), 409, "Busy chair has 2 upcoming appointments. Move or cancel them first.");
    await cancel(a.id);
    await refused(archive(chair.id), 409, "Busy chair has 1 upcoming appointment. Move or cancel it first.");
    await cancel(b.id);
    expect((await archive(chair.id)).archived).toBe(true);
  });

  it("refuses a blank, too long or already used chair name, and lets an archived one's be used again", async () => {
    const [chair, other] = [await add("Twin"), await add("Other")];
    expect(await audited(async () => {
      await refused(add("  "), 400, "Enter a chair name");
      await refused(rename(other.id, "a".repeat(41)), 400, "Keep the chair name to 40 characters or fewer");
      await refused(add("tw in"), 409, `${imus} already has a chair called Twin. Choose another name.`);
      await refused(rename(other.id, "TWIN"), 409, `${imus} already has a chair called Twin. Choose another name.`);
    })).toEqual([]);
    expect((await rename(chair.id, "TWIN")).name).toBe("TWIN");
    await archive(chair.id);
    expect((await add("Twin")).id).not.toBe(chair.id);
  });

  it("won't rename an archived chair, or change chairs at an archived branch", async () => {
    const chair = await add("Closing");
    await archive(chair.id);
    await refused(rename(chair.id, "Reopened"), 409, "Closing is archived, so it can't be renamed.");
    silang.archived = true;
    for (const go of [() => add("Chair 2", silang.id), () => rename(first.id, "New"), () => archive(first.id)]) await refused(go(), 409, "Silang is archived. Reopen it first.");
    silang.archived = false;
  });

  it("won't book or move into an archived chair", async () => {
    const chair = await add("Gone");
    await archive(chair.id);
    await refused(book(slot(chair.id, at("2030-05-08", "09:00"))), 400, "Gone is archived. Choose another chair.");
    const booked = await book(slot("chair_1", at("2030-05-08", "09:00")));
    const { patientId: _, ...move } = slot(chair.id, at("2030-05-08", "10:00"));
    await refused(api(`/appointments/${booked.id}`, Appointment, send("PUT", move)), 400, "Gone is archived. Choose another chair.");
  });

  it("books two dentists at the same time in different chairs", async () => {
    const chair = await add("Second dentist");
    await book(slot("chair_1", at("2030-05-09", "09:00"), "staff_reyes"));
    await book(slot(chair.id, at("2030-05-09", "09:00"), "staff_santos"));
  });

  it("still refuses the same chair or the same dentist at one time", async () => {
    const chair = await add("Clash");
    await book(slot(chair.id, at("2030-05-10", "09:00"), "staff_reyes"));
    await refused(book(slot(chair.id, at("2030-05-10", "09:00"), "staff_santos")), 409, "Clash is already booked at 9:00 AM");
    await refused(book(slot("chair_2", at("2030-05-10", "09:00"), "staff_reyes")), 409, "Dr. Ana Reyes is already booked at 9:00 AM");
  });

  it("changes a fee, and the catalog serves it", async () => {
    expect(await audited(async () => {
      expect((await setFee("sealant", 123_450)).fee).toBe(123_450);
      await setFee("sealant", 123_450); // the same fee again writes nothing
    })).toEqual([expect.stringMatching(/^staff_villanueva update Fee \(.+: ₱[\d,.]+ to ₱1,234\.50\)$/)]);
    signIn("demo.clinic_demo.staff_cruz");
    expect(await feeOf("sealant")).toBe(123_450);
  });

  it("leaves existing plan items, bills and receipts at their old amounts", async () => {
    const [old, before] = [await feeOf("fluoride"), structuredClone([demo().planItems, demo().invoices, demo().payments])];
    await setFee("fluoride", old + 50_000);
    expect([demo().planItems, demo().invoices, demo().payments]).toEqual(before);
    const item = await api("/patients/patient_sibling/plan", PlanItem, send("POST", { procedureCode: "fluoride", fee: await feeOf("fluoride") }));
    expect(item.fee).toBe(old + 50_000);
  });

  it("takes a fee from ₱0 to ₱10,000,000 and nothing outside", async () => {
    for (const fee of [0, 1_000_000_000]) expect((await setFee("restoration", fee)).fee).toBe(fee);
    await refused(setFee("restoration", -1), 400, "The fee can't be below ₱0");
    await refused(setFee("restoration", 1_000_000_001), 400, "Amounts can be at most ₱10,000,000");
    for (const bad of [10.5, "500", null]) await expect(setFee("restoration", bad)).rejects.toMatchObject({ status: 400 });
  });

  it("is the Owner's alone: admin, dentist, front desk and parent get 403 on all four", async () => {
    const parent = demo().patients.find((p) => p.id === "patient_sibling")!.guardians[0]!.id;
    for (const id of ["staff_delacruz", "staff_reyes", "staff_cruz", `guardian.${parent}`]) {
      signIn(`demo.clinic_demo.${id}`);
      for (const go of [() => add("X"), () => rename("chair_1", "X"), () => archive("chair_1"), () => setFee("restoration", 1)]) await expect(go(), id).rejects.toMatchObject({ status: 403 });
    }
  });

  it("never reaches another clinic's chair, branch or fees", async () => {
    const before = await chairs();
    const fee = await feeOf("restoration");
    signIn(NGITI_OWNER);
    await refused(add("X"), 404, "Branch not found");
    await refused(rename("chair_1", "X"), 404, "Chair not found");
    await refused(archive("chair_1"), 404, "Chair not found");
    await refused(setFee("no_such_code", 1), 404, "Procedure not found");
    await setFee("restoration", (await feeOf("restoration")) + 100); // the same code in their own catalog
    signIn(DEMO_OWNER);
    expect([await chairs(), await feeOf("restoration")]).toEqual([before, fee]);
  });
});
