import { expect as baseExpect, test, type Page } from "@playwright/test";
import { USERS, signIn } from "./support/users";

/*
 * Staff invite a parent by QR code or a copied link, never by text (2026-12-30: Smart drops a text that holds a link).
 * UI only, offline. At a desk's width and a phone's.
 */
test.describe.configure({ timeout: 120_000 });
const expect = baseExpect.configure({ timeout: 20_000 });

const MOTHER = "Rosa Santos";
const HINT = "Send it by Messenger or Viber to this parent only, not by SMS.";
const EARLIER = "Any earlier link no longer works.";
const making = (page: Page) => page.getByRole("dialog", { name: "Scan to join the parent portal" });
const linkIn = (page: Page) => making(page).getByLabel("Or send them this link");
const inviteButton = (page: Page, name: "Invite to portal" | "Resend invite") => page.getByRole("button", { name });

/** Front desk on the Overview of a new child whose mother isn't invited yet. */
async function openChild(page: Page) {
  await signIn(page, USERS.frontdesk);
  await expect(page.getByRole("button", { name: /Account menu/ }).first()).toBeVisible({ timeout: 45_000 });
  const id = await page.evaluate(async (fullName) => {
    const res = await fetch("/api/patients", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        firstName: "Mika", lastName: "Santos", birthDate: "2020-03-14", sex: "female", address: "",
        guardians: [{ id: "g_mika", fullName, relationship: "Mother", phone: "09175550123", isPrimary: true }],
        emergencyContact: { name: "", phone: "" }, allergies: [], medicalConditions: [], medications: [], alerts: [],
        dentalHistory: { previousClinic: "", notes: "" }, privacyConsent: { guardianId: "g_mika", photos: true, reminders: true, confirmed: true },
      }),
    });
    return ((await res.json()) as { id: string }).id;
  }, MOTHER);
  await page.goto(`/patients/${id}`);
  await expect(page.getByText("Portal: not invited")).toBeVisible();
  return id;
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 375, height: 812 }]) {
  test.describe(`at ${viewport.width} px`, () => {
    test.use({ viewport, permissions: ["clipboard-read", "clipboard-write"] });

    test("Invite opens the QR code with Copy link at once, and Resend shows a new link that stops the first", async ({ page }) => {
      await openChild(page);
      await inviteButton(page, "Invite to portal").click();
      await expect(making(page).getByRole("img", { name: `Portal invite for ${MOTHER}` })).toBeVisible();
      await expect(page.getByText(/Text the link|Show QR code here/)).toHaveCount(0);
      await expect(making(page).getByText(EARLIER)).toHaveCount(0); // a first invite stops nothing
      await expect(linkIn(page)).toHaveAccessibleDescription(HINT);
      const first = await linkIn(page).inputValue();
      expect(first).toMatch(/\/set-password#t=[\w-]{32}$/);
      await making(page).getByRole("button", { name: "Copy link" }).click();
      await expect(page.getByText("Link copied. Send it only to this parent.")).toBeVisible();
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(first);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
      await making(page).getByRole("button", { name: "Done" }).click();
      await expect(making(page)).toBeHidden();
      await expect(inviteButton(page, "Resend invite")).toBeFocused();

      await inviteButton(page, "Resend invite").click();
      await expect(making(page).getByText(EARLIER)).toBeVisible();
      const second = await linkIn(page).inputValue();
      expect(second).not.toBe(first);

      const parent = await page.context().newPage();
      await parent.goto(first);
      await expect(parent.getByRole("heading", { name: "This link has expired or was already used" })).toBeVisible();
      await parent.goto("/login");
      await parent.goto(second);
      await expect(parent.getByRole("heading", { name: "Welcome, Rosa" })).toBeVisible();
    });

    test("a double click makes one invite, and the fourth in a day says why and opens nothing", async ({ page }) => {
      await openChild(page);
      let sent = 0;
      page.on("request", (r) => {
        if (r.method() === "POST" && r.url().endsWith("/portal-invite")) sent += 1;
      });
      await inviteButton(page, "Invite to portal").evaluate((b: HTMLButtonElement) => {
        b.click();
        b.click();
      });
      await expect(linkIn(page)).toBeVisible();
      expect(sent).toBe(1);
      for (let i = 0; i < 2; i++) {
        await making(page).getByRole("button", { name: "Done" }).click();
        await inviteButton(page, "Resend invite").click();
        await expect(linkIn(page)).toBeVisible();
      }
      await making(page).getByRole("button", { name: "Done" }).click();
      await inviteButton(page, "Resend invite").click();
      await expect(page.getByText(`${MOTHER} has had 3 portal invites in the last day. Try again tomorrow.`)).toBeVisible();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(inviteButton(page, "Resend invite")).toBeFocused();
    });
  });
}

test("the desk's password reset shows its QR code without the invite's helper line", async ({ page }) => {
  await signIn(page, USERS.frontdesk);
  await expect(page.getByRole("button", { name: /Account menu/ }).first()).toBeVisible({ timeout: 45_000 });
  await page.goto("/patients/patient_sibling");
  await page.getByRole("button", { name: "Reset password" }).first().click();
  const dialog = page.getByRole("dialog", { name: "Scan to choose a new password" });
  await expect(dialog.getByLabel("Or send them this link")).toBeVisible();
  await expect(dialog.getByText(HINT)).toHaveCount(0);
});

test("an invite texted before the change still shows in Messages", async ({ page }) => {
  await openChild(page);
  await page.evaluate((recipientName) => {
    const key = Object.keys(localStorage).find((k) => localStorage.getItem(k)?.includes('"tenants"'))!;
    const platform = JSON.parse(localStorage.getItem(key)!) as { tenants: Record<string, { messages: Record<string, unknown>[] }> };
    const { messages } = platform.tenants.clinic_demo!;
    const at = new Date().toISOString();
    messages.push({ ...messages[0], id: "old_invite", kind: "portal_invite", recipientName, status: "sent", sendAt: at, createdAt: at, body: "Parent portal invite from Bulilit for Mika. Set your password within 72 hours: [link]" });
    localStorage.setItem(key, JSON.stringify(platform));
  }, MOTHER);
  await page.goto("/messages");
  await expect(page.getByText("Portal invitation").first()).toBeVisible();
});
