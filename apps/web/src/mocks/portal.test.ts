import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { setupServer } from "msw/node";
import { z } from "zod";
import {
  ACCOUNT_TEXT_LIMITS, DemoTexts, FAILURE, LoginResult, Message, PORTAL_LINK_LIFETIME_MS, PasswordLink, Patient, PortalAccess, PortalInvite, PortalResetLink, RESET_CODE, RESET_CODE_LIMIT, RESET_CODE_WRONG, RESET_LIMIT_MESSAGE, ResetCodeResult,
  Session, IDEMPOTENCY_HEADER, INVITE_QR_ONLY, inviteLimitMessage, numberChangedText, resetNeedsActive, type RegisterPatientInput,
} from "@pedia/shared";
import { DEMO_PASSWORD } from "@pedia/seed";
import { api } from "@/lib/api-client";
import { setTextsOff } from "./allowances";
import { db } from "./db";
import { handlers } from "./handlers";

// B11: the portal's staff routes, the signed-out link routes and parents' passwords. The cases share one seeded db in order.
const server = setupServer(...handlers);
const FRONT_DESK = "demo.clinic_demo.staff_cruz";
const signIn = (token: string | null) => vi.stubGlobal("document", { cookie: token ? `pd_session=${token}` : "" });
beforeAll(() => {
  signIn(FRONT_DESK);
  server.listen({ onUnhandledFrame: "error" });
});
afterAll(() => {
  server.close();
  vi.unstubAllGlobals();
});
const post = (body: unknown = {}) => ({ method: "POST", body: JSON.stringify(body), headers: { [IDEMPOTENCY_HEADER]: crypto.randomUUID() } });

/** A new child with two guardians: a mother on `phone` (reminders `reminders`) and a father on a landline. */
async function family(name: string, phone: string, reminders = true) {
  const input: RegisterPatientInput = {
    firstName: name, lastName: "Portal", birthDate: "2019-03-14", sex: "female", address: "",
    guardians: [
      { id: `g_m_${name}`, fullName: `Rosa ${name}`, relationship: "Mother", phone, isPrimary: true },
      { id: `g_f_${name}`, fullName: `Jun ${name}`, relationship: "Father", phone: "(046) 471 2580", isPrimary: false },
    ],
    emergencyContact: { name: "", phone: "" }, allergies: [], medicalConditions: [], medications: [], alerts: [],
    dentalHistory: { previousClinic: "", notes: "" },
    privacyConsent: { guardianId: `g_m_${name}`, photos: true, reminders, confirmed: true },
  };
  return api("/patients", Patient, post(input));
}
const access = (id: string) => api(`/patients/${id}/portal-access`, z.array(PortalAccess));
const invite = (id: string, g: string) => api(`/patients/${id}/guardians/${g}/portal-invite`, PortalInvite, post({ delivery: "qr" }));
/** An old page's request: `body` as typed, or none. */
const inviteRaw = (id: string, g: string, body?: string) => api(`/patients/${id}/guardians/${g}/portal-invite`, PortalInvite, { ...post(), body });
/** Obviously fake test passwords (8+ characters, the staff rule). */
const pw = (n: number) => `fake-pw-${n}-EXAMPLE`;
const tokenOf = async (name: string) => (await api("/auth/demo-texts", DemoTexts)).texts.find((t) => t.name === name)!.link.split("#t=")[1]!;
const login = (email: string, secret: string) => api("/auth/login", LoginResult, post({ email, password: secret }));
const accept = (token: string, secret: string) => api("/auth/password-link/accept", Session, post({ token, password: secret }));
const reset = (value: string) => api("/auth/password-reset", z.object({}), post({ login: value }));
const codeOf = async (name: string) => (await api("/auth/demo-texts", DemoTexts)).texts.find((t) => t.name === name)!.code!;
const tryCode = (value: string, code: string) => api("/auth/password-code", ResetCodeResult, post({ login: value, code }));
/** `n` codes that aren't `right`. */
const wrongCodes = (right: string, n: number) => Array.from({ length: n }, (_, i) => String((Number(right) + 1 + i) % 1_000_000).padStart(6, "0"));
const sibling = () => db.patients.find((p) => p.id === "patient_sibling")!;

describe("portal invitations (B11)", () => {
  it("shows a new family as not invited, the landline as blocked, and a seeded parent as active (decisions 1, 13, 17)", async () => {
    const kid = await family("Ana", "09170000001");
    const [mother, father] = await access(kid.id);
    expect(mother).toEqual({ guardianId: "g_m_Ana", state: "not_invited" });
    expect(father).toMatchObject({ state: "not_invited", blocked: "Add a mobile number for Jun Ana to invite them" });
    expect((await access(sibling().id))[0]).toMatchObject({ state: "active" });
  });

  it("invites a family that declined reminders, texting nothing (decisions 3, 20)", async () => {
    const kid = await family("Bo", "09170000002", false);
    const before = Date.now();
    const status = await invite(kid.id, "g_m_Bo");
    expect(status.state).toBe("invited");
    expect(Date.parse(status.inviteExpiresAt!) - before).toBeGreaterThanOrEqual(72 * 3_600_000 - 1000);
    expect(await api(`/messages?patientId=${kid.id}`, z.array(Message))).toEqual([]);
  });

  it("shows a QR invite's link once and texts nothing; the link works and a later invite stops it (2026-12-02)", async () => {
    const kid = await family("Qi", "09170000097");
    const shown = await invite(kid.id, "g_m_Qi");
    expect(shown).toMatchObject({ state: "invited" });
    expect(shown.link).toContain("/set-password#t=");
    expect(await api(`/messages?patientId=${kid.id}`, z.array(Message))).toEqual([]);
    const token = shown.link.split("#t=")[1]!;
    expect(await api("/auth/password-link", PasswordLink, post({ token }))).toMatchObject({ purpose: "invite", name: "Rosa Qi" });
    await invite(kid.id, "g_m_Qi");
    await expect(api("/auth/password-link", PasswordLink, post({ token }))).rejects.toThrow(/expired or was already used/);
    expect((await access(kid.id))[0]).not.toHaveProperty("link");
  });

  it("refuses an unknown delivery with a 400 and changes nothing", async () => {
    const kid = await family("Qx", "09170000098");
    for (const body of [JSON.stringify({ delivery: "email" }), "null", "{bad"]) await expect(inviteRaw(kid.id, "g_m_Qx", body)).rejects.toMatchObject({ status: 400 });
    expect((await access(kid.id))[0]).toMatchObject({ state: "not_invited" });
    expect(await api(`/messages?patientId=${kid.id}`, z.array(Message))).toEqual([]);
  });

  it("refuses a texted invite, asked for by name or with no body, and changes nothing (old pages)", async () => {
    const kid = await family("Qo", "09170000096");
    const token = (await invite(kid.id, "g_m_Qo")).link.split("#t=")[1]!;
    const state = async () => structuredClone([await access(kid.id), db.portalAccounts.find((a) => a.guardianId === "g_m_Qo"), db.messages.length]);
    const before = await state();
    for (const body of [JSON.stringify({ delivery: "text" }), "{}", undefined]) {
      await expect(inviteRaw(kid.id, "g_m_Qo", body)).rejects.toMatchObject({ status: 409, message: INVITE_QR_ONLY });
    }
    expect(await state()).toEqual(before);
    expect(await api("/auth/password-link", PasswordLink, post({ token }))).toMatchObject({ purpose: "invite" }); // the link staff already gave still works
  });

  it("cancels the older link and text on a resend (decision 5)", async () => {
    const kid = await family("Cy", "09170000003");
    await invite(kid.id, "g_m_Cy");
    // A text still waiting, as the release before 2026-12-30 left them.
    db.messages.push({ ...db.messages[0]!, id: "old_invite", patientId: kid.id, kind: "portal_invite", to: "09170000003", status: "queued", sendAt: new Date().toISOString() });
    await invite(kid.id, "g_m_Cy");
    expect((await api("/auth/demo-texts", DemoTexts)).texts.filter((t) => t.name === "Rosa Cy")).toHaveLength(1);
    expect((await api(`/messages?patientId=${kid.id}`, z.array(Message))).map((m) => [m.kind, m.status])).toEqual([["portal_invite", "cancelled"]]);
  });

  it("refuses a second guardian on a number another parent uses, and a parent already active (decision 14)", async () => {
    const one = await family("Di", "09170000004");
    const two = await family("Ed", "0917 000 0004");
    await invite(one.id, "g_m_Di");
    await expect(invite(two.id, "g_m_Ed")).rejects.toMatchObject({ status: 409, message: expect.stringContaining("is already used for the portal by Rosa Di") });
    expect((await access(two.id))[0]!.blocked).toContain("Rosa Di");
    await expect(invite(sibling().id, sibling().guardians[0]!.id)).rejects.toMatchObject({ status: 409 });
  });

  it("turns access off and can invite again (decision 18)", async () => {
    const kid = await family("Fe", "09170000005");
    await invite(kid.id, "g_m_Fe");
    const off = await api(`/patients/${kid.id}/guardians/g_m_Fe/portal-off`, PortalAccess, post());
    expect(off).toMatchObject({ state: "off" });
    await expect(api(`/patients/${kid.id}/guardians/g_m_Fe/portal-off`, PortalAccess, post())).rejects.toMatchObject({ status: 409 });
    expect((await invite(kid.id, "g_m_Fe")).state).toBe("invited");
  });

  it("stops an invite link made before staff change the number (decision 15, B11 audit)", async () => {
    const kid = await family("Hu", "09170000007");
    await invite(kid.id, "g_m_Hu");
    expect((await api("/auth/demo-texts", DemoTexts)).texts.some((t) => t.name === "Rosa Hu")).toBe(true);
    await api(`/patients/${kid.id}`, Patient, { ...post({ phone: "09170000008", nickname: "", tags: [], alerts: [] }), method: "PATCH" });
    expect((await api("/auth/demo-texts", DemoTexts)).texts.some((t) => t.name === "Rosa Hu")).toBe(false);
    expect((await access(kid.id))[0]).toMatchObject({ state: "invited" });
  });

  it("is front desk's, the Owner's and admins': a dentist and a parent get 403 (decision 16)", async () => {
    const kid = await family("Gi", "09170000006");
    for (const token of ["demo.clinic_demo.staff_reyes", `demo.clinic_demo.guardian.${sibling().guardians[0]!.id}`]) {
      signIn(token);
      await expect(access(kid.id)).rejects.toMatchObject({ status: 403 });
      await expect(invite(kid.id, "g_m_Gi")).rejects.toMatchObject({ status: 403 });
    }
    signIn(FRONT_DESK);
  });
});

describe("sign-in by mobile or email (decision 4)", () => {
  it("signs a seeded parent in by their number, in any common form, on the demo password (decision 13)", async () => {
    signIn(null);
    const g = sibling().guardians[0]!;
    const r = await login(g.phone.replace(/^0/, "+63 "), DEMO_PASSWORD);
    expect("user" in r && r.user.guardianId).toBe(g.id);
    expect("user" in (await login("parent@gmail.com", DEMO_PASSWORD))).toBe(true);
  });
  it("refuses a wrong password", async () => {
    await expect(login("09999999999", pw(0))).rejects.toMatchObject({ status: 401 });
  });
});

describe("an invited parent's first sign-in (CHUNKS B11 done-when)", () => {
  it("checks the link, sets a password, signs in with the notice step waiting, and the link works once (decisions 5, 22)", async () => {
    signIn(FRONT_DESK);
    const kid = await family("Ha", "09170000011");
    await invite(kid.id, "g_m_Ha");
    const token = await tokenOf("Rosa Ha");
    signIn(null);
    expect(await api("/auth/password-link", PasswordLink, post({ token }))).toEqual({ purpose: "invite", name: "Rosa Ha", clinicName: expect.any(String), login: "0917 ••• 0011" });
    expect((await accept(token, pw(1))).user).toMatchObject({ role: "parent", mustAcknowledge: "notice" });
    await expect(accept(token, pw(2))).rejects.toMatchObject({ status: 410 });
    expect("user" in (await login("0917 000 0011", pw(1)))).toBe(true);
    await expect(login("0917 000 0011", DEMO_PASSWORD)).rejects.toMatchObject({ status: 401 });
  });
  it("refuses an expired invite (decision 5)", async () => {
    signIn(FRONT_DESK);
    const kid = await family("Io", "09170000012");
    await invite(kid.id, "g_m_Io");
    const token = await tokenOf("Rosa Io");
    db.portalAccounts.find((a) => a.guardianId === "g_m_Io")!.links.at(-1)!.expiresAt = new Date(Date.now() - 1000).toISOString();
    await expect(api("/auth/password-link", PasswordLink, post({ token }))).rejects.toMatchObject({ status: 410 });
  });
  it("gives a parent sharing another login's email a number-only sign-in (decision 14)", async () => {
    signIn(FRONT_DESK);
    const kid = await family("Jo", "09170000013");
    db.patients.find((p) => p.id === kid.id)!.guardians[0]!.email = "parent@gmail.com"; // the seeded sibling family's address
    await invite(kid.id, "g_m_Jo");
    expect((await accept(await tokenOf("Rosa Jo"), pw(3))).user.email).toBe("");
  });
});

describe("forgot password (decisions 6, 19)", () => {
  it("answers 202 for an unknown number and texts a known one a code; the code resets the password once", async () => {
    signIn(null);
    const before = db.messages.length;
    await reset("09175550000");
    expect(db.messages.length).toBe(before); // nothing to send, and nothing said
    await reset("0917 000 0011"); // Rosa Ha, active since the invite case
    expect(db.messages.at(-1)).toMatchObject({ kind: "password_reset", to: "09170000011", status: "queued" });
    expect(db.messages.at(-1)!.body).toContain("Your code is [code].");
    signIn(FRONT_DESK); // audit #23: only staff with portal.manage read the demo's texts
    const code = await codeOf("Rosa Ha");
    signIn(null);
    const { token } = await tryCode("0917 000 0011", `${code.slice(0, 3)} ${code.slice(3)}`);
    await expect(tryCode("09170000011", code)).rejects.toMatchObject({ status: 400, message: RESET_CODE_WRONG }); // spent
    expect((await api("/auth/password-link", PasswordLink, post({ token }))).purpose).toBe("reset");
    await accept(token, pw(4));
    expect("user" in (await login("09170000011", pw(4)))).toBe(true);
  });
  it("refuses a reset to the password it replaces, and the link still works (BotF-6e)", async () => {
    await reset("0917 000 0011"); // Rosa Ha, on pw(4) since the case above
    signIn(FRONT_DESK);
    const code = await codeOf("Rosa Ha");
    signIn(null);
    const { token } = await tryCode("09170000011", code);
    await expect(accept(token, pw(4))).rejects.toMatchObject({ status: 400, message: expect.stringContaining("Choose a new password, not the one you use now") });
    await accept(token, pw(5));
    expect("user" in (await login("09170000011", pw(5)))).toBe(true);
  });
  it("allows 3 texts per number per hour, for unknown numbers too", async () => {
    for (let i = 0; i < 3; i++) await reset("09175550001");
    await expect(reset("09175550001")).rejects.toMatchObject({ status: 429 });
  });
});

describe("a parent's own password (decision 7)", () => {
  it("keeps a seeded parent on the demo password, and lets a parent with their own change it", async () => {
    signIn(`demo.clinic_demo.guardian.${sibling().guardians[0]!.id}`);
    await expect(api("/auth/password", Session, post({ current: DEMO_PASSWORD, next: pw(5) }))).rejects.toMatchObject({ status: 403 });
    signIn("demo.clinic_demo.guardian.g_m_Ha");
    await api("/auth/password", Session, post({ current: pw(5), next: pw(6) })); // pw(5) since the BotF-6e case
    expect("user" in (await login("09170000011", pw(6)))).toBe(true);
  });
});

describe("account text limits (audit #3, #4, #21, #23)", () => {
  /** `n` links of `purpose` made just now on a stand-in account, so a daily cap is reached without sending them. */
  const fill = (purpose: "invite" | "reset", n: number) => {
    const at = new Date().toISOString();
    const links = Array.from({ length: n }, (_, i) => ({ token: `filler-${purpose}-${i}`, purpose, createdAt: at, expiresAt: at }));
    db.portalAccounts.push({ clinicId: "clinic_demo", guardianId: `g_filler_${purpose}`, state: "off", links });
    return () => void (db.portalAccounts = db.portalAccounts.filter((a) => a.guardianId !== `g_filler_${purpose}`));
  };

  it("refuses a fourth invite to one parent in a day with a plain 429 for staff", async () => {
    signIn(FRONT_DESK);
    const kid = await family("Ky", "09170000021");
    for (let i = 0; i < 3; i++) await invite(kid.id, "g_m_Ky");
    await expect(invite(kid.id, "g_m_Ky")).rejects.toMatchObject({ status: 429, message: inviteLimitMessage("guardian", "Rosa Ky") });
  });

  it("refuses an invite past the clinic's daily cap", async () => {
    signIn(FRONT_DESK);
    const kid = await family("Ly", "09170000022");
    const clear = fill("invite", ACCOUNT_TEXT_LIMITS.invitesPerClinic);
    await expect(invite(kid.id, "g_m_Ly")).rejects.toMatchObject({ status: 429, message: inviteLimitMessage("clinic") });
    clear();
    expect((await invite(kid.id, "g_m_Ly")).state).toBe("invited");
  });

  it("answers 202 and texts nothing past the clinic's daily reset ceiling", async () => {
    signIn(null);
    const clear = fill("reset", ACCOUNT_TEXT_LIMITS.resetsPerClinic);
    const before = db.messages.length;
    await reset("0917 000 0011"); // Rosa Ha, active
    expect(db.messages.length).toBe(before);
    clear();
  });

  it("texts the old number when a parent's sign-in number changes, and holds resets for a day", async () => {
    signIn(FRONT_DESK);
    const kid = db.patients.find((p) => p.guardians.some((g) => g.id === "g_m_Ha"))!;
    await api(`/patients/${kid.id}`, Patient, { ...post({ phone: "09170000031", nickname: "", tags: [], alerts: [] }), method: "PATCH" });
    expect(db.messages.at(-1)).toMatchObject({ kind: "sign_in_changed", to: "09170000011", status: "queued", body: numberChangedText("Bulilit Smiles Pediatric Dental") });
    signIn(null);
    const before = db.messages.length;
    await reset("09170000031");
    expect(db.messages.length).toBe(before); // 202, nothing sent
    db.portalAccounts.find((a) => a.guardianId === "g_m_Ha")!.numberChangedAt = new Date(Date.now() - ACCOUNT_TEXT_LIMITS.resetHoldAfterNumberChangeMs - 1000).toISOString();
    await reset("0917 000 0031");
    expect(db.messages.at(-1)).toMatchObject({ kind: "password_reset", to: "09170000031" });
  });

  /** An active parent signed out, `hours` past every earlier request's window; runs `body` on that clock. */
  async function withParent(name: string, phone: string, hours: number, body: (setNow: (ms: number) => void) => Promise<void>) {
    signIn(FRONT_DESK);
    const kid = await family(name, phone);
    await invite(kid.id, `g_m_${name}`);
    const invited = await tokenOf(`Rosa ${name}`);
    signIn(null);
    await accept(invited, pw(8));
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const start = Date.now() + hours * 3_600_000;
      vi.setSystemTime(start);
      await body((ms) => vi.setSystemTime(start + ms));
    } finally {
      vi.useRealTimers();
    }
  }

  it("texts one code a minute, the newest one only, and 3 an hour to one parent (text-abuse limits)", async () => {
    await withParent("Ny", "09170000041", 25, async (setNow) => {
      const sent = () => db.messages.filter((m) => m.kind === "password_reset" && m.to === "09170000041").length;
      await reset("09170000041");
      await reset("0917 000 0041");
      expect(sent()).toBe(1); // asked again within the minute: no second text
      const first = await codeOf("Rosa Ny");
      setNow(RESET_CODE.resendMs + 1000);
      await reset("09170000041");
      expect(sent()).toBe(2); // a minute on: a new one goes, and the older one stops
      await expect(tryCode("09170000041", first)).rejects.toMatchObject({ status: 400 });
      expect((await tryCode("09170000041", await codeOf("Rosa Ny"))).token).toHaveLength(32);
      // A number and an email are two sign-in values, but one parent.
      db.portalAccounts.find((a) => a.guardianId === "g_m_Ny")!.email = "rosa.ny@example.com";
      for (const [minutes, texts] of [[3, 3], [5, 3]] as const) {
        setNow(minutes * 60_000);
        await reset("rosa.ny@example.com");
        expect(sent()).toBe(texts);
      }
    });
  });

  it("stops a code at the fifth wrong try and after 10 minutes, with one answer, as for an unknown number", async () => {
    await withParent("Nz", "09170000042", 27, async (setNow) => {
      const wrong = { status: 400, message: RESET_CODE_WRONG };
      await expect(tryCode("09175550002", "482913")).rejects.toMatchObject(wrong); // no account
      await reset("09170000042");
      const first = await codeOf("Rosa Nz");
      for (const code of [...wrongCodes(first, 5), first]) await expect(tryCode("09170000042", code)).rejects.toMatchObject(wrong);
      await reset("09170000042"); // a dead code holds nothing back, even within the minute
      const second = await codeOf("Rosa Nz");
      setNow(RESET_CODE.lifetimeMs + 1000);
      await expect(tryCode("09170000042", second)).rejects.toMatchObject(wrong);
      for (let i = 0; i < 3; i++) await tryCode("09170000042", second).catch(() => undefined);
      await expect(tryCode("09170000042", second)).rejects.toMatchObject({ status: 429, message: RESET_CODE_LIMIT }); // the hour's eleventh
    });
  });

  it("lists the demo clinic's texts signed out and to staff with portal.manage, never to other staff or parents", async () => {
    signIn(null);
    expect(await api("/auth/demo-texts", DemoTexts)).toHaveProperty("texts"); // the sign-in page's demo help
    signIn("demo.clinic_demo.staff_reyes"); // a dentist
    await expect(api("/auth/demo-texts", DemoTexts)).rejects.toMatchObject({ status: 404 });
    signIn(FRONT_DESK);
    expect((await api("/auth/demo-texts", DemoTexts)).texts.length).toBeGreaterThan(0);
  });
});

describe("texts off (2026-12-21)", () => {
  const resetQr = (id: string, g: string) => api(`/patients/${id}/guardians/${g}/portal-reset`, PortalResetLink, post());
  const tokenIn = (link: string) => link.split("#t=")[1]!;
  /** A new family whose mother set her password from a QR invite: an active parent. */
  async function activeParent(name: string, phone: string) {
    signIn(FRONT_DESK);
    const kid = await family(name, phone);
    const { link } = await invite(kid.id, `g_m_${name}`);
    signIn(null);
    await accept(tokenIn(link), pw(20));
    signIn(FRONT_DESK);
    return kid;
  }

  it("refuses a texted invite with 409 while texts are off; a QR invite works (texts off)", async () => {
    setTextsOff(true);
    try {
      signIn(FRONT_DESK);
      const kid = await family("Oy", "09170000051");
      await expect(inviteRaw(kid.id, "g_m_Oy")).rejects.toMatchObject({ status: 409, message: INVITE_QR_ONLY });
      expect((await invite(kid.id, "g_m_Oy")).link).toMatch(/\/set-password#t=/);
    } finally {
      setTextsOff(null);
    }
  });

  it("answers 202 and texts nothing while texts are off (texts off)", async () => {
    await activeParent("Py", "09170000052");
    setTextsOff(true);
    try {
      signIn(null);
      const before = db.messages.length;
      const links = db.portalAccounts.find((a) => a.guardianId === "g_m_Py")!.links.length;
      await reset("09170000052");
      expect(db.messages.length).toBe(before);
      expect(db.portalAccounts.find((a) => a.guardianId === "g_m_Py")!.links.length).toBe(links);
    } finally {
      setTextsOff(null);
    }
  });

  it("fails the number-change warning while texts are off, so staff can send it from the clinic phone (texts off)", async () => {
    const kid = await activeParent("Qy", "09170000053");
    setTextsOff(true);
    try {
      await api(`/patients/${kid.id}`, Patient, { ...post({ phone: "09170000054", nickname: "", tags: [], alerts: [] }), method: "PATCH" });
      expect(db.messages.at(-1)).toMatchObject({ kind: "sign_in_changed", to: "09170000053", status: "failed", failureReason: FAILURE.textsOff });
    } finally {
      setTextsOff(null);
    }
  });

  it("shows a reset QR link for an active parent and stops the older one; the link resets the password once (texts off)", async () => {
    const kid = await activeParent("Ry", "09170000055");
    setTextsOff(true);
    try {
      const first = await resetQr(kid.id, "g_m_Ry");
      expect(Date.parse(first.expiresAt) - Date.now()).toBeLessThanOrEqual(PORTAL_LINK_LIFETIME_MS.reset);
      const second = await resetQr(kid.id, "g_m_Ry");
      signIn(null);
      await expect(api("/auth/password-link", PasswordLink, post({ token: tokenIn(first.link) }))).rejects.toMatchObject({ status: 410 });
      expect((await api("/auth/password-link", PasswordLink, post({ token: tokenIn(second.link) }))).purpose).toBe("reset");
      await accept(tokenIn(second.link), pw(21));
      expect("user" in (await login("09170000055", pw(21)))).toBe(true);
      await expect(accept(tokenIn(second.link), pw(22))).rejects.toMatchObject({ status: 410 });
    } finally {
      setTextsOff(null);
    }
  });

  it("refuses a reset QR for a parent who isn't active, past the clinic's daily ceiling, and to a dentist (texts off)", async () => {
    const kid = await activeParent("Sy", "09170000056");
    await expect(resetQr(kid.id, "g_f_Sy")).rejects.toMatchObject({ status: 409, message: resetNeedsActive("Jun Sy") });
    const at = new Date().toISOString();
    const links = Array.from({ length: ACCOUNT_TEXT_LIMITS.resetsPerClinic }, (_, i) => ({ token: `filler-qr-${i}`, purpose: "reset" as const, createdAt: at, expiresAt: at }));
    db.portalAccounts.push({ clinicId: "clinic_demo", guardianId: "g_filler_qr", state: "off", links });
    try {
      await expect(resetQr(kid.id, "g_m_Sy")).rejects.toMatchObject({ status: 429, message: RESET_LIMIT_MESSAGE });
    } finally {
      db.portalAccounts = db.portalAccounts.filter((a) => a.guardianId !== "g_filler_qr");
    }
    signIn("demo.clinic_demo.staff_reyes"); // a dentist
    await expect(resetQr(kid.id, "g_m_Sy")).rejects.toMatchObject({ status: 403 });
    signIn(FRONT_DESK);
  });
});
