import { expect, test, type Locator, type Page } from "@playwright/test";
import { CLINIC, EXAMPLE_FIRST, chooseOwn, newClinic, openAccount, resetDialog, valueOf } from "./support/password-pin";
import { signInOperator } from "./support/users";

/* The operator console on a phone (Pixel 7). UI only. */

test.describe.configure({ timeout: 120_000 });

async function openConsole(page: Page) {
  await signInOperator(page);
  await expect(page.getByRole("heading", { name: "Clinic accounts", level: 1 })).toBeVisible({ timeout: 30_000 });
}

test.describe("happy paths", () => {
  test("operator on a phone sees each clinic as a card with its plan and Owner", async ({ page }) => {
    await openConsole(page);
    const list = page.getByRole("list", { name: "Clinic accounts" });
    await expect(list).toBeVisible();
    const ipin = list.getByRole("listitem").filter({ has: page.getByRole("link", { name: "Ipin Kids Dental" }) });
    await expect(ipin).toContainText("Starter");
    await expect(ipin).toContainText("Dr. Lara Santiago");
  });

  test("operator on a phone records Ipin's overdue payment", async ({ page }) => {
    await openConsole(page);
    await page.getByRole("link", { name: "Ipin Kids Dental" }).click();
    await expect(page.getByRole("heading", { name: "Ipin Kids Dental", level: 1 })).toBeVisible();
    await expect(page.getByText("Overdue, in grace")).toBeVisible();
    await page.getByRole("button", { name: "Record payment" }).click();
    const dialog = page.getByRole("dialog", { name: "Record payment" });
    await dialog.getByRole("button", { name: "Record payment" }).click();
    await expect(page.getByText("Payment recorded for Ipin Kids Dental")).toBeVisible();
    await expect(page.getByText("Overdue, in grace")).toHaveCount(0);
  });
});

test.describe("edge cases", () => {
  test("the console's main controls are big enough to tap on a phone", async ({ page }) => {
    await openConsole(page);
    for (const control of [
      page.getByRole("button", { name: "Sign out" }),
      page.getByRole("button", { name: "New clinic account" }),
      page.getByRole("navigation", { name: "Console" }).getByRole("link", { name: "Sign-ups" }),
    ]) {
      const box = await control.boundingBox();
      expect(box, "control is on screen").not.toBeNull();
      expect(box!.height, "at least 24px tall (WCAG 2.5.8)").toBeGreaterThanOrEqual(24);
    }
  });

  test("the new clinic form fits a phone screen and can be cancelled", async ({ page }) => {
    await openConsole(page);
    await page.getByRole("button", { name: "New clinic account" }).click();
    const dialog = page.getByRole("dialog", { name: "New clinic account" });
    await expect(dialog.getByLabel("Clinic name")).toBeVisible();
    const box = await dialog.boundingBox();
    const viewport = page.viewportSize()!;
    expect(box!.width).toBeLessThanOrEqual(viewport.width);
    await dialog.getByRole("button", { name: "Cancel" }).scrollIntoViewIfNeeded();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toBeHidden();
  });
});

test("operator on a phone resets an Owner's password, with nothing wider than the screen and full-size buttons", async ({ page }) => {
  await newClinic(page);
  await openAccount(page, CLINIC.name);
  const fits = async () => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  const tall = async (target: Locator) => expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await tall(page.getByRole("button", { name: "Reset password" }));
  // On a small phone the two buttons wrap inside the Owner card.
  const phone = page.viewportSize()!;
  await page.setViewportSize({ width: 375, height: 812 });
  for (const name of ["Reset password", "Transfer ownership"]) {
    const box = (await page.getByRole("button", { name }).boundingBox())!;
    expect(box.x + box.width, name).toBeLessThanOrEqual(375 - 16);
  }
  await fits();
  await page.setViewportSize(phone);
  await page.getByRole("button", { name: "Reset password" }).click();
  const dialog = resetDialog(page);
  await tall(dialog.locator("label", { hasText: "I called the clinic on" }));
  await dialog.locator("label", { hasText: "I called the clinic on" }).click();
  await tall(dialog.getByRole("button", { name: "Reset password" }));
  await fits();
  await dialog.getByRole("button", { name: "Reset password" }).click();
  const done = page.getByRole("dialog", { name: `${CLINIC.owner}'s password is reset` });
  await expect(valueOf(done, "Temporary password")).toBeInViewport({ ratio: 1 });
  await tall(done.getByRole("button", { name: "I've passed it on" }));
  await fits();
  await done.getByRole("button", { name: "I've passed it on" }).click();
  await expect(done).toBeHidden();
});

test("the reset dialog fits a small phone with a long branch name and a very long Owner name", async ({ page }) => {
  const long = { ...CLINIC, plan: "Clinic", branch: "SM City Dasmariñas, 2nd Floor, beside the Cinema", owner: "W".repeat(110) } as const;
  await chooseOwn(page, long.email, await newClinic(page, long), EXAMPLE_FIRST);
  await page.goto("/settings?tab=branches");
  await page.getByRole("button", { name: "Add branch" }).click();
  const add = page.getByRole("dialog", { name: /branch/i });
  await add.getByLabel(/name/i).first().fill("Robinsons Place General Trias, Ground Floor");
  await add.getByLabel("Address").fill("1 Governor's Drive, General Trias, Cavite");
  await add.getByLabel("Phone").fill("(046) 413 0556");
  await add.getByRole("button", { name: "Add branch" }).click();
  await expect(add).toBeHidden();

  await page.setViewportSize({ width: 375, height: 812 });
  await openAccount(page, long.name);
  await page.getByRole("button", { name: "Reset password" }).click();
  const dialog = resetDialog(page, long.owner);
  const fits = async (scope: Locator) => expect(await scope.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  await expect(dialog.getByLabel("Branch you called")).toBeVisible();
  await fits(dialog);
  await dialog.getByLabel("Branch you called").click();
  for (const option of await page.getByRole("option").all()) {
    const box = (await option.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(375);
    await fits(option);
  }
  await page.getByRole("option").nth(1).click();
  await dialog.getByRole("checkbox", { name: /^I called/ }).check();
  await expect(dialog.getByText("(046) 413 0556").last()).toBeVisible();
  await dialog.getByRole("button", { name: "Reset password" }).click();
  const done = page.getByRole("dialog", { name: `${long.owner}'s password is reset` });
  await expect(done.getByRole("button", { name: "I've passed it on" })).toBeVisible();
  await fits(done);
  for (const name of ["Copy password", "I've passed it on"]) {
    const box = (await done.getByRole("button", { name }).boundingBox())!;
    expect(box.x + box.width, name).toBeLessThanOrEqual(375);
  }
});
