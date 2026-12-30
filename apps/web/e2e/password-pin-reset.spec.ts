import { expect as baseExpect, test } from "@playwright/test";
import { CLINIC, EXAMPLE_FIRST, EXAMPLE_SECOND, changePin, chooseOwn, menu, newClinic, openAccount, resetDialog, signOut, switchTo, valueOf } from "./support/password-pin";
import { USERS, signIn } from "./support/users";

/*
 * Primolar resets a clinic Owner's password after calling the clinic, and staff change their own PIN. UI only, offline.
 * The seeded Owners keep the demo password, so these run on a clinic the operator opens first.
 */
test.describe.configure({ timeout: 180_000 });
const expect = baseExpect.configure({ timeout: 20_000 });

test("operator resets an Owner's password after ticking the call, and the Owner signs in with it and chooses their own", async ({ page }) => {
  await chooseOwn(page, CLINIC.email, await newClinic(page), EXAMPLE_FIRST);
  await openAccount(page, CLINIC.name);
  await page.getByRole("button", { name: "Reset password" }).click();
  const dialog = resetDialog(page);
  await expect(dialog).toContainText("They are signed out everywhere and must use the new temporary password.");
  await dialog.getByRole("checkbox", { name: `I called the clinic on ${CLINIC.phone}, the number on file, and spoke to ${CLINIC.owner}.` }).check();
  await dialog.getByRole("button", { name: "Reset password" }).click();
  const done = page.getByRole("dialog", { name: `${CLINIC.owner}'s password is reset` });
  await expect(done.getByText("It is shown only once.")).toBeVisible();
  await expect(done).toContainText("Their PIN stays the same.");
  await expect(valueOf(done, "Email")).toHaveText(CLINIC.email);
  await expect(done.getByText("Switch-user PIN")).toHaveCount(0);
  const temporary = (await valueOf(done, "Temporary password").innerText()).trim();
  await done.getByRole("button", { name: "I've passed it on" }).click();
  await expect(done).toBeHidden();
  await expect(page.getByRole("button", { name: "Reset password" })).toBeFocused();

  await signIn(page, CLINIC.email, EXAMPLE_FIRST);
  await expect(page.getByRole("region", { name: "Sign in" }).getByRole("alert")).toContainText("don't match");
  await chooseOwn(page, CLINIC.email, temporary, EXAMPLE_SECOND);
});

test("the reset stays off until the call is ticked, and choosing another branch's number unticks it", async ({ page }) => {
  await openAccount(page, "Bulilit Smiles Pediatric Dental");
  await page.getByRole("button", { name: "Reset password" }).click();
  const dialog = page.getByRole("dialog", { name: /^Reset .*'s password\?$/ });
  const tick = dialog.getByRole("checkbox", { name: /^I called the clinic on/ });
  const go = dialog.getByRole("button", { name: "Reset password" });
  await expect(go).toBeDisabled();
  await tick.check();
  await expect(go).toBeEnabled();
  const before = await dialog.locator("strong").innerText();
  await dialog.getByLabel("Branch you called").click();
  await page.getByRole("option").nth(1).click();
  await expect(dialog.locator("strong")).not.toHaveText(before);
  await expect(tick).not.toBeChecked();
  await expect(go).toBeDisabled();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("button", { name: "Reset password" })).toBeFocused();
});

test("the clinic's audit log shows the reset by Primolar and the PIN change, with no password or PIN", async ({ page }) => {
  await newClinic(page);
  await openAccount(page, CLINIC.name);
  await page.getByRole("button", { name: "Reset password" }).click();
  await resetDialog(page).getByRole("checkbox", { name: /^I called/ }).check();
  await resetDialog(page).getByRole("button", { name: "Reset password" }).click();
  const temporary = (await valueOf(page.getByRole("dialog"), "Temporary password").innerText()).trim();
  await chooseOwn(page, CLINIC.email, temporary, EXAMPLE_FIRST);
  await changePin(page, EXAMPLE_FIRST, "7315");
  await expect(page.getByText("PIN changed. Use it the next time you switch user.")).toBeVisible();
  await page.goto("/settings?tab=privacy");
  const log = page.getByRole("main");
  const row = log.getByRole("row").filter({ hasText: `Owner login (password reset by Primolar: ${CLINIC.owner})` });
  await expect(row).toContainText("Support");
  await expect(row).toContainText("Primolar");
  await expect(log.getByRole("row").filter({ has: page.getByRole("cell", { name: "Changed · PIN", exact: true }) })).toContainText(CLINIC.owner);
  const text = await log.innerText();
  for (const secret of [temporary, EXAMPLE_FIRST, "7315"]) expect(text).not.toContain(secret);
});

test("double-clicking Reset password resets once, and Escape can't dismiss the one-time password", async ({ page }) => {
  await newClinic(page);
  await openAccount(page, CLINIC.name);
  await page.getByRole("button", { name: "Reset password" }).click();
  await resetDialog(page).getByRole("checkbox", { name: /^I called/ }).check();
  await resetDialog(page).getByRole("button", { name: "Reset password" }).dblclick();
  const done = page.getByRole("dialog", { name: `${CLINIC.owner}'s password is reset` });
  await expect(done.getByText("It is shown only once.")).toBeVisible();
  await expect(done.getByRole("button", { name: "Close" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.mouse.click(5, 5);
  await expect(done).toBeVisible();
  const temporary = (await valueOf(done, "Temporary password").innerText()).trim();
  await done.getByRole("button", { name: "I've passed it on" }).click();
  await chooseOwn(page, CLINIC.email, temporary, EXAMPLE_FIRST);
});

test("the Owner and a front desk login each change their PIN from the account menu, and the new PIN switches user", async ({ page }) => {
  await chooseOwn(page, CLINIC.email, await newClinic(page), EXAMPLE_FIRST);
  await page.goto("/settings?tab=staff");
  await page.getByRole("button", { name: "Add staff" }).click();
  const add = page.getByRole("dialog", { name: "Add a staff login" });
  await add.getByLabel("Full name").fill("Tala Aquino");
  await add.getByLabel("Email").fill("tala@reset.test");
  const branch = add.getByRole("checkbox", { name: "Silang" });
  if (await branch.count()) await branch.check();
  await add.getByRole("button", { name: "Add staff" }).click();
  const added = page.getByRole("dialog", { name: "Tala Aquino is added" });
  const temporary = (await valueOf(added, "Temporary password").innerText()).trim();
  await added.getByRole("button", { name: "I've passed it on" }).click();
  await changePin(page, EXAMPLE_FIRST, "7315");
  await expect(page.getByText("PIN changed. Use it the next time you switch user.")).toBeVisible();
  await expect(menu(page)).toBeFocused();
  await signOut(page);

  await chooseOwn(page, "tala@reset.test", temporary, EXAMPLE_SECOND);
  await changePin(page, EXAMPLE_SECOND, "4826");
  await expect(page.getByRole("dialog", { name: "Change PIN" })).toBeHidden();
  await switchTo(page, CLINIC.owner, "7315");
  await switchTo(page, "Tala Aquino", "4826");
});

test("a wrong password, a short PIN and the same PIN are each refused in the dialog, which stays open", async ({ page }) => {
  await chooseOwn(page, CLINIC.email, await newClinic(page), EXAMPLE_FIRST);
  await expect(await changePin(page, EXAMPLE_FIRST, "7315")).toBeHidden();
  const dialog = await changePin(page, EXAMPLE_SECOND, "4826");
  await expect(dialog.getByText("That isn't your current password")).toBeVisible();
  await dialog.getByLabel("Current password", { exact: true }).fill(EXAMPLE_FIRST);
  await dialog.getByLabel("New PIN", { exact: true }).fill("482");
  await dialog.getByRole("button", { name: "Change PIN" }).click();
  await expect(dialog.getByText("Enter 4 numbers")).toBeVisible();
  await expect(dialog.getByText("That isn't your current password")).toHaveCount(0);
  await dialog.getByLabel("New PIN", { exact: true }).fill("7315");
  await dialog.getByRole("button", { name: "Change PIN" }).click();
  await expect(dialog.getByText("That's already your PIN. Choose a different one.")).toBeVisible();
});

test("the forgot-password page gives clinic Owners Primolar's number, the same whatever is typed", async ({ page }) => {
  await page.goto("/forgot-password");
  const line = page.getByText("Clinic Owners: call or text Primolar at 0962 844 6853. We'll call you back on the number we have on file.");
  await expect(line).toBeVisible();
  await expect(page.getByRole("link", { name: "0962 844 6853" })).toHaveAttribute("href", "tel:09628446853");
  for (const typed of [USERS.owner, "nobody@nowhere.test", "0917 000 0000"]) {
    await page.getByRole("textbox").first().fill(typed);
    await expect(line).toBeVisible();
  }
});

test("a parent's account menu has no Change PIN", async ({ page }) => {
  await signIn(page, USERS.parent);
  await page.getByRole("button", { name: "I've read this" }).click();
  await menu(page).click();
  await expect(page.getByRole("menuitem", { name: "Sign out" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Change PIN" })).toHaveCount(0);
});
