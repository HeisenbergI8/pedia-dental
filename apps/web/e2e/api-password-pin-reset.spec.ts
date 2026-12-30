import { expect as baseExpect, test } from "@playwright/test";
import { EXAMPLE_FIRST, EXAMPLE_SECOND, changePin, chooseOwn, menu, newClinic, openAccount, resetDialog, signOut, switchTo, valueOf } from "./support/password-pin";
import { signIn } from "./support/users";

/**
 * Primolar resets a clinic Owner's password, and staff change their own PIN, against apps/api (the web in `disabled`).
 * Skipped unless E2E_API=1. Start-up: as api-operator.spec.ts. Re-runnable on one database: each run opens its own clinic.
 */
test.skip(!process.env.E2E_API, "Needs apps/api and a web server on it: E2E_API=1 E2E_BASE_URL=…");
test.describe.configure({ mode: "serial", timeout: 180_000 });
const expect = baseExpect.configure({ timeout: 20_000 });

const RUN = Date.now().toString(36);
const CLINIC = { name: `Reset API ${RUN} Dental`, owner: `Dr. Rina ${RUN}`, email: `rina.${RUN}@reset.demo`, phone: "(046) 413 0555" };
const PIN_SAVED = "PIN changed. Use it the next time you switch user.";

test("the operator resets the new clinic's Owner: their open browser is signed out, the old password fails, the new one asks for their own", async ({ page, browser }) => {
  const { baseURL } = test.info().project.use;
  const owner = await browser.newPage({ baseURL, timezoneId: "Asia/Manila", locale: "en-PH" });
  await chooseOwn(owner, CLINIC.email, await newClinic(page, CLINIC), EXAMPLE_FIRST);

  await openAccount(page, CLINIC.name);
  await page.getByRole("button", { name: "Reset password" }).click();
  await resetDialog(page, CLINIC.owner).getByRole("checkbox", { name: `I called the clinic on ${CLINIC.phone}, the number on file, and spoke to ${CLINIC.owner}.` }).check();
  await resetDialog(page, CLINIC.owner).getByRole("button", { name: "Reset password" }).click();
  const done = page.getByRole("dialog", { name: `${CLINIC.owner}'s password is reset` });
  const temporary = (await valueOf(done, "Temporary password").innerText()).trim();
  await done.getByRole("button", { name: "I've passed it on" }).click();

  await owner.goto("/settings");
  await expect(owner).toHaveURL(/\/login/);
  await signIn(owner, CLINIC.email, EXAMPLE_FIRST);
  await expect(owner.getByRole("region", { name: "Sign in" }).getByRole("alert")).toBeVisible();
  await chooseOwn(owner, CLINIC.email, temporary, EXAMPLE_SECOND);
  await owner.close();
});

test("the Owner changes their PIN, the old one is refused and the new one switches user", async ({ page }) => {
  await signIn(page, CLINIC.email, EXAMPLE_SECOND);
  await expect(menu(page)).toBeVisible();
  await changePin(page, EXAMPLE_SECOND, "7315");
  await expect(page.getByText(PIN_SAVED)).toBeVisible();
  await page.goto("/settings?tab=staff");
  await page.getByRole("button", { name: "Add staff" }).click();
  const add = page.getByRole("dialog", { name: "Add a staff login" });
  await add.getByLabel("Full name").fill("Tala Aquino");
  await add.getByLabel("Email").fill(`tala.${RUN}@reset.demo`);
  const branch = add.getByRole("checkbox", { name: "Silang" });
  if (await branch.count()) await branch.check();
  await add.getByRole("button", { name: "Add staff" }).click();
  const added = page.getByRole("dialog", { name: "Tala Aquino is added" });
  const temporary = (await valueOf(added, "Temporary password").innerText()).trim();
  await added.getByRole("button", { name: "I've passed it on" }).click();
  await changePin(page, EXAMPLE_SECOND, "4826");
  await expect(page.getByRole("dialog", { name: "Change PIN" })).toBeHidden();
  await signOut(page);

  await chooseOwn(page, `tala.${RUN}@reset.demo`, temporary, EXAMPLE_FIRST);
  await menu(page).click();
  await page.getByRole("menuitem", { name: "Switch user" }).click();
  const dialog = page.getByRole("dialog", { name: "Switch user" });
  await dialog.getByText(CLINIC.owner, { exact: true }).click();
  await dialog.getByLabel(`${CLINIC.owner}'s PIN`).fill("7315");
  await dialog.getByRole("button", { name: "Switch user" }).click();
  await expect(dialog.getByText(/That PIN isn't right for/)).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await switchTo(page, CLINIC.owner, "4826");
});

test("a wrong password in Change PIN is refused in plain words and changes nothing", async ({ page }) => {
  await signIn(page, CLINIC.email, EXAMPLE_SECOND);
  await expect(menu(page)).toBeVisible();
  const dialog = await changePin(page, EXAMPLE_FIRST, "5937");
  await expect(dialog.getByText("That isn't your current password")).toBeVisible();
  // Still 4826: asking for it again is refused as the PIN they already have.
  await dialog.getByLabel("Current password", { exact: true }).fill(EXAMPLE_SECOND);
  await dialog.getByLabel("New PIN", { exact: true }).fill("4826");
  await dialog.getByRole("button", { name: "Change PIN" }).click();
  await expect(dialog.getByText("That's already your PIN. Choose a different one.")).toBeVisible();
});

test("on an API without these routes, neither Reset password nor Change PIN is offered", async ({ page }) => {
  await page.route(/\/api\/operator\/accounts\/[^/]+\/owner-reset$/, (route) => route.fulfill({ status: 403, body: "No access rule for this route" }));
  await page.route(/\/api\/auth\/(login|me)$/, async (route) => {
    const response = await route.fetch();
    const body = await response.text();
    await route.fulfill({ response, body: body.replace(/,?"canChangePin":true/, "") });
  });
  await openAccount(page, CLINIC.name);
  await expect(page.getByRole("button", { name: "Transfer ownership" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Reset password" })).toHaveCount(0);
  await signIn(page, CLINIC.email, EXAMPLE_SECOND);
  await menu(page).click();
  await expect(page.getByRole("menuitem", { name: "Change password" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Change PIN" })).toHaveCount(0);
});
