import { expect as baseExpect, test, type Page } from "@playwright/test";
import { EXAMPLE_FIRST, chooseOwn, newClinic, openAccount } from "./support/password-pin";
import { signIn } from "./support/users";

/*
 * A free trial waits for its Owner: the 3 days start when they choose their own password, within 14 days. UI only, offline.
 * The mock's "today" is moved through its demo override (src/mocks/clock.ts).
 */
test.describe.configure({ timeout: 180_000 });
const expect = baseExpect.configure({ timeout: 20_000 });

const CLINIC = { name: "Alon Kids Dental", owner: "Dr. Alon Reyes", email: "alon@trial.test", phone: "(046) 413 0777" };
const setDay = (page: Page, day: string) => page.evaluate((d) => localStorage.setItem("pedia-dental:demo-today", d), day);

async function waitingClinic(page: Page) {
  await page.goto("/operator/login");
  await setDay(page, "2027-01-01");
  return newClinic(page, CLINIC, { trial: true });
}

test("a new trial waits for its Owner, and its 3 days start the day they choose their own password", async ({ page }) => {
  const temporary = await waitingClinic(page);
  await openAccount(page, CLINIC.name);
  await expect(page.getByText("Trial not started").first()).toBeVisible();
  await expect(page.getByText(`${CLINIC.owner} to sign in and choose a password`)).toBeVisible();
  await expect(page.getByText("(14 days left)")).toBeVisible();
  await expect(page.getByText("3 free days, starting that day")).toBeVisible();
  await expect(page.getByRole("button", { name: "Add 3 more days" })).toHaveCount(0);

  await setDay(page, "2027-01-05");
  await chooseOwn(page, CLINIC.email, temporary, EXAMPLE_FIRST);
  await openAccount(page, CLINIC.name);
  await expect(page.getByText("Free trial · 3 days left").first()).toBeVisible();
  await expect(page.getByText("The 3 days haven't started.", { exact: false })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Add 3 more days" })).toBeVisible();
});

test("a trial nobody signed in to in 14 days is paused, says so to both sides, and Start the 3 days now reopens it", async ({ page }) => {
  const temporary = await waitingClinic(page);
  await setDay(page, "2027-01-15");
  await signIn(page, CLINIC.email, temporary);
  await page.getByLabel("Temporary password").fill(temporary);
  await page.getByLabel("New password").fill(EXAMPLE_FIRST);
  await page.getByRole("button", { name: "Save and continue" }).click();
  await page.getByRole("button", { name: "I understand" }).click();
  await expect(page.getByRole("heading", { name: "Your free trial wasn't started in time" })).toBeVisible();
  await expect(page.getByText("Free trial not started, paused until paid")).toBeVisible();

  await openAccount(page, CLINIC.name);
  await expect(page.getByText("It ended before the Owner signed in", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "Start the 3 days now" }).click();
  await expect(page.getByText("Free trial · 3 days left").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Add 3 more days" })).toBeVisible();
  await signIn(page, CLINIC.email, EXAMPLE_FIRST);
  await expect(page.getByRole("button", { name: /Account menu/ })).toBeVisible();
  await expect(page.getByRole("heading", { name: /free trial/ })).toHaveCount(0);
});

test("a waiting trial Primolar ends says so, with the day it ended, and every step works from the keyboard", async ({ page }) => {
  await waitingClinic(page);
  await openAccount(page, CLINIC.name);
  await page.getByRole("button", { name: "End trial now" }).focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: `End ${CLINIC.name}'s free trial now?` });
  await expect(dialog).toContainText("Start the 3 days now gives them their trial");
  await dialog.getByRole("button", { name: "End trial now" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText("Ended by Primolar on 1 January 2027")).toBeVisible();
  await page.getByRole("button", { name: "Start the 3 days now" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText("Free trial · 3 days left").first()).toBeVisible();
});

test("double-clicking Start the 3 days now gives 3 days, not 6, and a clinic also paused by hand is said to stay paused", async ({ page }) => {
  await waitingClinic(page);
  await openAccount(page, CLINIC.name);
  await page.getByRole("button", { name: "Pause account" }).click();
  await page.getByRole("dialog").getByRole("button", { name: /^Pause/ }).click();
  await expect(page.getByRole("button", { name: "Reactivate account" })).toBeVisible();
  await setDay(page, "2027-01-15");
  await openAccount(page, CLINIC.name);
  await page.getByRole("button", { name: "Start the 3 days now" }).dblclick();
  await expect(page.getByText("now runs to 17 January 2027, but the clinic stays paused until you reactivate it.", { exact: false })).toBeVisible();
  await expect(page.getByText("17 January 2027 (3 days left)")).toBeVisible();
});

test("a double-click at a person's speed on Add 3 more days adds 3, and a later press adds 3 more", async ({ page }) => {
  const temporary = await waitingClinic(page);
  await chooseOwn(page, CLINIC.email, temporary, EXAMPLE_FIRST);
  await openAccount(page, CLINIC.name);
  const add = page.getByRole("button", { name: "Add 3 more days" });
  await expect(page.getByText("3 January 2027 (3 days left)")).toBeVisible();
  await add.click({ clickCount: 2, delay: 150 });
  await page.waitForTimeout(1500);
  await expect(page.getByText("6 January 2027 (6 days left)")).toBeVisible();
  await add.click();
  await expect(page.getByText("9 January 2027 (9 days left)")).toBeVisible();
});
