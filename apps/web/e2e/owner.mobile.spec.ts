import { expect as baseExpect, test, type Locator, type Page } from "@playwright/test";
const expect = baseExpect.configure({ timeout: 20_000 });
test.describe.configure({ timeout: 120_000 });
import { CLINIC, EXAMPLE_FIRST, changePin, chooseOwn, menu, newClinic } from "./support/password-pin";
import { USERS, signIn } from "./support/users";

/* The Owner on a phone (Pixel 7): the same Settings work, through the bottom bar's More menu. UI only. */

async function openSettingsOnPhone(page: Page, tab: "Clinic" | "Branches" | "Staff" | "Plan" | "Procedures and chairs") {
  await signIn(page, USERS.owner);
  await expect(page.getByRole("button", { name: /Account menu/ })).toBeVisible({ timeout: 45_000 });
  const quick = page.getByRole("navigation", { name: "Quick" });
  await expect(async () => {
    await quick.getByRole("button", { name: "More" }).click();
    await page.getByRole("link", { name: "Settings" }).click();
    await expect(page).toHaveURL(/\/settings/, { timeout: 5_000 });
  }).toPass({ timeout: 30_000 });
  await expect(page.getByRole("heading", { name: "Settings", level: 1 })).toBeVisible();
  await page.getByRole("tab", { name: tab }).click();
  await expect(page.getByRole("tab", { name: tab })).toHaveAttribute("aria-selected", "true");
}

test.describe("happy paths", () => {
  test("owner checks the plan's usage on a phone", async ({ page }) => {
    await openSettingsOnPhone(page, "Plan");
    const plan = page.getByRole("tabpanel", { name: "Plan" });
    await expect(plan.getByRole("heading", { name: "You're on the Clinic plan" })).toBeVisible();
    await expect(plan.getByText("2 of 3")).toBeVisible();
    await expect(plan.getByText("5 of 30")).toBeVisible();
  });

  test("owner adds a staff login on a phone and can read and dismiss the temporary password", async ({ page }) => {
    await openSettingsOnPhone(page, "Staff");
    await page.getByRole("button", { name: "Add staff" }).click();
    const dialog = page.getByRole("dialog", { name: "Add a staff login" });
    await dialog.getByLabel("Full name").fill("Juana Dela Cruz");
    await dialog.getByLabel("Email").fill("juana@bulilitsmiles.ph");
    await dialog.getByRole("checkbox", { name: "Imus" }).check();
    await dialog.getByRole("button", { name: "Add staff" }).click();
    const done = page.getByRole("dialog", { name: "Juana Dela Cruz is added" });
    await expect(done.getByText("Temporary password", { exact: true })).toBeInViewport();
    await done.getByRole("button", { name: "I've passed it on" }).click();
    await expect(done).toBeHidden();
    await expect(page.getByText(/^6 of 30 staff logins/)).toBeVisible();
  });
});

test("owner manages chairs and a fee on a phone, with nothing wider than the screen", async ({ page }) => {
  await openSettingsOnPhone(page, "Procedures and chairs");
  const press = async (name: string) => {
    const button = page.getByRole("button", { name, exact: true });
    await button.scrollIntoViewIfNeeded();
    expect((await button.boundingBox())!.height, name).toBeGreaterThanOrEqual(44);
    await button.click();
  };
  const long = "W".repeat(40);
  await press("Add chair at Imus");
  const add = page.getByRole("dialog", { name: "Add a chair at Imus" });
  await add.getByLabel("Chair name").fill(long);
  await add.getByRole("button", { name: "Add chair" }).click();
  await expect(add).toBeHidden();
  await expect(page.getByRole("list", { name: "Chairs at Imus" }).getByText(long)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

  // Nothing in a dialog runs past its edge, even for a name with no spaces.
  const spills = (dialog: Locator) =>
    dialog.evaluate((d) => {
      const edge = d.getBoundingClientRect().right + 1;
      return [...d.querySelectorAll<HTMLElement>("h2, p, label, input, button")]
        .filter((el) => el.offsetWidth > 1 && (el.getBoundingClientRect().right > edge || (el.tagName !== "INPUT" && el.scrollWidth > el.clientWidth + 2)))
        .map((el) => `${el.tagName}: ${el.textContent}`);
    });
  await press(`Archive ${long} at Imus`);
  const archive = page.getByRole("dialog", { name: `Archive ${long} at Imus?` });
  await expect(archive).toBeVisible();
  expect(await spills(archive)).toEqual([]);
  await archive.getByRole("button", { name: "Cancel" }).click();
  await press(`Rename ${long} at Imus`);
  const rename = page.getByRole("dialog", { name: `Rename ${long}` });
  await expect(rename).toBeVisible();
  expect(await spills(rename)).toEqual([]);
  await rename.getByLabel("Chair name").fill("Chair 9");
  await rename.getByRole("button", { name: "Save name" }).click();
  await expect(rename).toBeHidden();
  await press("Archive Chair 9 at Imus");
  await page.getByRole("dialog", { name: "Archive Chair 9 at Imus?" }).getByRole("button", { name: "Archive Chair 9" }).click();
  await expect(page.getByText("Archived: Chair 9")).toBeVisible();

  await press("Edit fee for Restoration");
  const fee = page.getByRole("dialog", { name: "Edit fee for Restoration" });
  await fee.getByLabel("Fee per tooth (₱)").fill("2300");
  await fee.getByRole("button", { name: "Save fee" }).click();
  await expect(page.getByText("Restoration is now ₱2,300.00").first()).toBeVisible();
});

test.describe("edge cases", () => {
  test("the payment history scrolls inside its box instead of widening the phone screen", async ({ page }) => {
    await openSettingsOnPhone(page, "Plan");
    const viewport = page.viewportSize()!;
    const billing = page.getByRole("heading", { name: "Billing" });
    await billing.scrollIntoViewIfNeeded();
    const box = await page.getByRole("tabpanel", { name: "Plan" }).boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width + 1);
    await expect(page.getByRole("button", { name: "Download invoice PRM-INV-00008" })).toBeAttached();
  });

  test("Settings tabs and the staff Deactivate buttons are big enough to tap", async ({ page }) => {
    await openSettingsOnPhone(page, "Staff");
    for (const name of ["Clinic", "Branches", "Staff", "Plan"]) {
      const box = await page.getByRole("tab", { name }).boundingBox();
      expect(box!.height, `${name} tab height`).toBeGreaterThanOrEqual(24);
    }
    const deactivate = page.getByRole("button", { name: "Deactivate" }).first();
    await deactivate.scrollIntoViewIfNeeded();
    const box = await deactivate.boundingBox();
    expect(box!.height, "Deactivate button height").toBeGreaterThanOrEqual(24);
  });
});

test("a staff login changes their PIN on a phone, with nothing wider than the screen and full-size buttons", async ({ page }) => {
  await chooseOwn(page, CLINIC.email, await newClinic(page), EXAMPLE_FIRST);
  const dialog = await changePin(page, EXAMPLE_FIRST, "731");
  await expect(dialog.getByText("Enter 4 numbers")).toBeVisible();
  for (const name of ["Change PIN", "Cancel"]) expect((await dialog.getByRole("button", { name }).boundingBox())!.height, name).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await dialog.getByLabel("New PIN", { exact: true }).fill("7315");
  await dialog.getByRole("button", { name: "Change PIN" }).click();
  await expect(page.getByText("PIN changed. Use it the next time you switch user.")).toBeVisible();
  await expect(menu(page)).toBeFocused();
});
