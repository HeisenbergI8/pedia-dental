import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { setupServer } from "msw/node";
import { z } from "zod";
import {
  DEFAULT_OPENING_HOURS,
  DUPLICATE_EMAIL_MESSAGE,
  PriceList,
  SIGNUP_REFUSED_MESSAGE,
  SignupStatusView,
  UNPAID_SIGNUP_REASON,
  FoundingPromo,
  amountDue,
  type GetStartedInput,
} from "@pedia/shared";
import { SEED_FILES } from "@pedia/seed";
import { signupFormData } from "@/features/signup/form-data";
import { ApiError, api } from "@/lib/api-client";
import { env } from "@/lib/env";
import { currentClinicId, platform } from "./db";
import { handlers } from "./handlers";
import { resetPurge, resetSignupHits } from "./signups";

const server = setupServer(...handlers);
const status = (p: Promise<unknown>) => p.then(() => 200, (e: ApiError) => e.status);
const svg = () => new Blob(['<svg xmlns="http://www.w3.org/2000/svg"/>'], { type: "image/svg+xml" });
const png = () => new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" });
const submit = (input: GetStartedInput, files?: Parameters<typeof signupFormData>[1]) =>
  api("/signups", SignupStatusView, { method: "POST", body: signupFormData(input, files) });

/** A fresh, valid sign-up; `n` keeps names and emails apart between tests. */
const form = (n: string, branding: GetStartedInput["branding"], tier: GetStartedInput["account"]["tier"] = "small"): GetStartedInput => ({
  account: { name: `Ngipin ${n} Dental`, contactEmail: `hello@ngipin${n}.demo`, tin: "567-890-123", tier },
  branch: { name: "Tagaytay", address: "1 Aguinaldo Hi-way, Tagaytay", phone: "(046) 483 0000", openingHours: DEFAULT_OPENING_HOURS },
  owner: { fullName: `Dr. ${n} Cruz`, email: `owner@ngipin${n}.demo`, role: "admin" },
  branding,
  acceptTerms: true,
});

beforeEach(resetSignupHits); // B12 decision 14: each test starts under the hourly sign-up limit
beforeAll(() => {
  server.listen({ onUnhandledFrame: "error" });
  vi.stubGlobal("document", { cookie: "" }); // no session of any kind: the form is public (billing #4)
  platform.foundingSlotsLeft = 0; // the promo has its own describe; every other case quotes the normal setup fee
});
afterAll(() => {
  server.close();
  vi.unstubAllGlobals();
});

describe("the public Get started form (billing #4–#11)", () => {
  it("serves the price list without a sign-in", async () => {
    expect(await api("/signups/prices", PriceList)).toEqual(platform.prices);
  });

  it("takes each branding choice and quotes setup + first month (+ design), VAT shown", async () => {
    const before = currentClinicId();
    const own = await submit(form("own", { choice: "own", brandColor: "#0D6E8C", headingFont: "poppins" }), { logo: svg() });
    const plain = await submit(form("plain", { choice: "default" }, "mid"));
    const designed = await submit(form("designed", { choice: "designed", brief: "Sunny, calm" }, "big"), { references: [png(), png()] });

    for (const [view, choice] of [[own, "own"], [plain, "default"], [designed, "designed"]] as const) {
      expect(view).toMatchObject({ status: "waiting", paid: false, branding: choice, rejectionReason: null });
      expect(view.reference).toMatch(/^PRM-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
      expect(view.quote).toEqual(amountDue(platform.prices, view.tier, choice));
    }
    expect(designed.quote.designAddOn).toBe(0); // Pro includes Design it for me (feature 16, revised)
    const designedMid = await submit(form("designed-mid", { choice: "designed", brief: "Sunny, calm" }, "mid"), { references: [png()] });
    expect(designedMid.quote.designAddOn).toBe(platform.prices.designAddOn);
    expect(own.quote.designAddOn).toBe(0);

    const stored = (ref: string) => platform.signups.find((s) => s.reference === ref)!;
    expect(stored(own.reference)).toMatchObject({ branding: { brandColor: "#0d6e8c" }, logoRef: expect.any(String) });
    expect(stored(designed.reference).referenceRefs).toHaveLength(2);
    expect(stored(plain.reference).logoRef).toBeUndefined();
    expect(currentClinicId()).toBe(before); // a sign-up is no clinic yet: the tenant binding never moves
  });

  it("needs a logo for Use my own and takes a light colour as chosen (billing #6, #19)", async () => {
    const own = form("nologo", { choice: "own", brandColor: "#0d6e8c", headingFont: null });
    await expect(submit(own)).rejects.toMatchObject({ status: 400, message: /Add your logo/ });
    const pale = form("pale", { choice: "own", brandColor: "#f4c542", headingFont: null });
    await expect(submit(pale, { logo: svg() })).resolves.toMatchObject({ reference: expect.stringMatching(/^PRM-/) }); // darkened for buttons when shown, not refused
  });

  it("refuses bad files: a GIF logo, four reference images", async () => {
    const gif = new Blob(["GIF89a"], { type: "image/gif" });
    expect(await status(submit(form("gif", { choice: "own", brandColor: "#0d6e8c", headingFont: null }), { logo: gif }))).toBe(400);
    expect(await status(submit(form("four", { choice: "designed", brief: "x" }), { references: [png(), png(), png(), png()] }))).toBe(400);
  });

  it("refuses a name or contact email already on Primolar or waiting without saying which, unless it is the same waiting sign-up (billing #10, #29)", async () => {
    const clinicName = { ...form("dup1", { choice: "default" }), account: { ...form("dup1", { choice: "default" }).account, name: "  bulilit SMILES pediatric   dental" } };
    await expect(submit(clinicName)).rejects.toMatchObject({ status: 409, message: SIGNUP_REFUSED_MESSAGE });
    const waitingName = { ...form("dup2", { choice: "default" }), account: { ...form("dup2", { choice: "default" }).account, name: "Hagikgik Kids Dental" } };
    await expect(submit(waitingName)).rejects.toMatchObject({ status: 409, message: SIGNUP_REFUSED_MESSAGE }); // the seeded sign-up, still waiting
    const email = { ...form("dup3", { choice: "default" }), account: { ...form("dup3", { choice: "default" }).account, contactEmail: "Hello@Ngiti.demo" } };
    await expect(submit(email)).rejects.toMatchObject({ status: 409, message: SIGNUP_REFUSED_MESSAGE });
    // Sent twice: the same name and email as a waiting sign-up tells the sender only what they typed.
    const again = form("dup4", { choice: "default" });
    await submit(again);
    await expect(submit({ ...again, account: { ...again.account, name: ` ${again.account.name.toUpperCase()} `, contactEmail: again.account.contactEmail.toUpperCase() } })).rejects.toMatchObject({ status: 409, message: DUPLICATE_EMAIL_MESSAGE });
  });

  it("shows a sign-up by its reference, in any case, and nothing private (A1)", async () => {
    const made = await submit(form("lookup", { choice: "default" }));
    const seen = await api(`/signups/${made.reference.toLowerCase()}`, SignupStatusView);
    expect(seen).toEqual(made);
    const raw = await (await fetch(`${env.apiUrl}/signups/${made.reference}`)).text().catch(() => "");
    expect(raw).not.toContain("owner@ngipinlookup.demo");
    expect(await status(api("/signups/PRM-NONE-NONE", SignupStatusView))).toBe(404);
  });

  it("refuses a public route with no rule, and never needs a clinic session", async () => {
    expect(await status(api("/signups/prices/extra", z.unknown()))).toBe(403);
    expect(await status(api("/clinic", z.unknown()))).toBe(401); // the same browser has no clinic access
  });
});

describe("B12: the hourly limit and rejected sign-ups' files (decisions 14, 15)", () => {
  it("refuses a sixth sign-up from one connection within the hour, storing nothing", async () => {
    for (let i = 0; i < 5; i++) await submit(form(`Limit${i}`, { choice: "default" }));
    const before = platform.signups.length;
    await expect(submit(form("Limit5", { choice: "default" }))).rejects.toMatchObject({ status: 429, message: "Too many sign-ups from this connection. Try again in an hour." });
    expect(platform.signups).toHaveLength(before);
  });

  it("deletes a sign-up's files 30 days after its rejection, keeping its record", async () => {
    const made = await submit(form("Purge", { choice: "designed", brief: "Pastel teeth" }), { references: [png()] });
    const kept = await submit(form("Kept", { choice: "designed", brief: "Pastel teeth" }), { references: [png()] });
    const old = platform.signups.find((s) => s.reference === made.reference)!;
    const recent = platform.signups.find((s) => s.reference === kept.reference)!;
    Object.assign(old, { status: "rejected", rejection: { reason: "Duplicate", at: new Date(Date.now() - 31 * 86_400_000).toISOString() } });
    Object.assign(recent, { status: "rejected", rejection: { reason: "Duplicate", at: new Date(Date.now() - 29 * 86_400_000).toISOString() } });
    const key = old.referenceRefs[0]!;
    resetPurge();
    await api("/signups/prices", z.unknown()); // any request runs the daily purge
    expect(old).toMatchObject({ referenceRefs: [], filesDeletedAt: expect.any(String), rejection: { reason: "Duplicate" } });
    expect(recent.referenceRefs).toHaveLength(1);
    vi.stubGlobal("document", { cookie: "pd_operator=operator.operator_primolar" });
    await expect(api(`/operator/signups/${old.id}/files/${key}`, z.unknown())).rejects.toMatchObject({ status: 404 });
    vi.stubGlobal("document", { cookie: "" });
  });

  it("rejects a sign-up still unpaid 14 days after it was sent, freeing its name, and leaves one whose receipt waits (#17)", async () => {
    const [old, recent, checking] = await Promise.all(["Unpaid", "Recent", "Checking"].map((n) => submit(form(n, { choice: "default" }))));
    const signup = (s: SignupStatusView) => platform.signups.find((x) => x.reference === s.reference)!;
    const sentAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
    Object.assign(signup(old), { submittedAt: sentAgo(15) });
    Object.assign(signup(recent), { submittedAt: sentAgo(12) });
    const receipt = new FormData();
    receipt.append("data", JSON.stringify({ reference: "BPI 14" }));
    receipt.append("file", new File([SEED_FILES["image/png"].slice()], "receipt.png", { type: "image/png" }));
    await api(`/signups/${checking.reference}/receipts`, SignupStatusView, { method: "POST", body: receipt });
    Object.assign(signup(checking), { submittedAt: sentAgo(15) });
    resetPurge();
    await api("/signups/prices", z.unknown()); // any request runs the daily jobs
    expect(await api(`/signups/${old.reference}`, SignupStatusView)).toMatchObject({ status: "rejected", rejectionReason: UNPAID_SIGNUP_REASON });
    expect((await api(`/signups/${recent.reference}`, SignupStatusView)).status).toBe("waiting");
    expect((await api(`/signups/${checking.reference}`, SignupStatusView)).status).toBe("waiting");
    expect((await submit(form("Unpaid", { choice: "default" }))).status).toBe("waiting"); // the name and email are free again
  });

  it("returns the slot when an unpaid sign-up expires", async () => {
    platform.foundingSlotsLeft = 1;
    const made = await submit(form("PromoUnpaid", { choice: "default" }));
    expect([made.quote.foundingPromo, platform.foundingSlotsLeft]).toEqual([{ listSetupFee: platform.prices.plans.small.setupFee }, 0]);
    Object.assign(platform.signups.find((s) => s.reference === made.reference)!, { submittedAt: new Date(Date.now() - 15 * 86_400_000).toISOString() });
    resetPurge();
    await api("/signups/prices", z.unknown()); // any request runs the daily jobs
    expect(await api(`/signups/${made.reference}`, SignupStatusView)).toMatchObject({ status: "rejected", rejectionReason: UNPAID_SIGNUP_REASON });
    expect(platform.foundingSlotsLeft).toBe(1);
    platform.foundingSlotsLeft = 0;
  });
});

describe("the Founding Clinic Promo (free setup for the first clinics)", () => {
  const slotsLeft = async () => (await api("/signups/founding-promo", FoundingPromo)).slotsLeft;
  beforeEach(() => {
    platform.foundingSlotsLeft = 2;
  });
  afterAll(() => {
    platform.foundingSlotsLeft = 0;
  });

  it("takes a free setup slot at submission: setup fee ₱0, the promo marked, one slot fewer", async () => {
    const view = await submit(form("Promo1", { choice: "designed", brief: "Teal, friendly" }, "mid"), { references: [png()] });
    expect(view.quote).toEqual(amountDue(platform.prices, "mid", "designed", true));
    expect(view.quote).toMatchObject({ setupFee: 0, foundingPromo: { listSetupFee: platform.prices.plans.mid.setupFee } });
    expect(await slotsLeft()).toBe(1);
  });

  it("charges the normal setup fee once the slots run out, and the public count reads 0", async () => {
    platform.foundingSlotsLeft = 1;
    await submit(form("Promo2", { choice: "default" }));
    const after = await submit(form("Promo3", { choice: "default" }));
    expect(after.quote).toEqual(amountDue(platform.prices, "small", "default"));
    expect(after.quote.foundingPromo).toBeUndefined();
    expect(await slotsLeft()).toBe(0);
  });

  it("never gives the last slot to two sign-ups sent at once", async () => {
    platform.foundingSlotsLeft = 1;
    const results = await Promise.all([0, 1, 2, 3, 4].map((i) => submit(form(`Race${i}`, { choice: "default" }))));
    expect(results.filter((r) => r.quote.foundingPromo)).toHaveLength(1);
    expect(await slotsLeft()).toBe(0);
  });

  it("never spends a slot on a refused sign-up", async () => {
    const taken = form("Promo4", { choice: "default" });
    await submit(taken); // takes one (2 → 1)
    await expect(submit(taken)).rejects.toMatchObject({ status: 409 }); // the same name again: refused before the slot
    expect(await slotsLeft()).toBe(1);
  });
});
