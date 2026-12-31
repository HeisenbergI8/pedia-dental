import { expect as baseExpect, test, type Page } from "@playwright/test";
import { EXAMPLE_FIRST, menu, newClinic } from "./support/password-pin";
import { signIn } from "./support/users";

/* The staff confidentiality notice ("Two halves"), offline mode: both actions, the keyboard, and the sizes it must fit. */
const expect = baseExpect.configure({ timeout: 20_000 });
test.describe.configure({ timeout: 60_000 });

/** Near the 80 characters a clinic name may have. */
const LONG = "Sampaguita and Santan Children's Dental Center of General Trias, Cavite";
const clinic = (name: string) => ({ name, owner: "Dr. Nora Notice", email: "nora@notice.test", phone: "(046) 413 0555" });
const title = (page: Page) => page.getByRole("heading", { name: "Patient records are confidential", level: 1 });
const understand = (page: Page) => page.getByRole("button", { name: "I understand" });

/** A new clinic's Owner, signed in and past their password, with the notice on screen. */
async function reachNotice(page: Page, name = "Notice Kids Dental") {
  const temporary = await newClinic(page, clinic(name));
  await signIn(page, clinic(name).email, temporary);
  await page.getByLabel("Temporary password").fill(temporary);
  await page.getByLabel("New password").fill(EXAMPLE_FIRST);
  await page.getByRole("button", { name: "Save and continue" }).click();
  await expect(title(page)).toBeVisible();
}

test("says every part of the notice, and Sign out leaves it waiting for the next sign-in", async ({ page }) => {
  await reachNotice(page);
  await expect(page.getByText("Patient records are confidential. The app keeps a log of who opens or changes a child's record.")).toBeVisible();
  await expect(page.getByRole("listitem")).toHaveText([
    "Open only the records you need for your work.",
    "Never share your login.",
    "Tell the clinic's Owner if you think a record was seen by someone who shouldn't have.",
  ]);
  await expect(page.getByRole("navigation", { name: "Main" })).toHaveCount(0);

  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login$/);
  await signIn(page, clinic("").email, EXAMPLE_FIRST);
  await expect(title(page)).toBeVisible();
});

test("works from the keyboard, and once accepted it doesn't come back", async ({ page }) => {
  await reachNotice(page);
  await understand(page).focus();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Sign out" })).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(understand(page)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(menu(page)).toBeVisible();
  await page.reload();
  await expect(menu(page)).toBeVisible();
  await expect(title(page)).toHaveCount(0);
});

test("a long clinic name fits a phone, 200% zoom and a desktop, with both buttons in reach", async ({ page }) => {
  await reachNotice(page, LONG);
  for (const [width, height] of [[375, 812], [320, 568], [720, 450], [1024, 600], [1440, 900]] as const) {
    await page.setViewportSize({ width, height });
    await expect(page.getByText(LONG)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth), `${width} px: no sideways scroll`).toBeLessThanOrEqual(width);
    for (const name of ["I understand", "Sign out"]) {
      const button = page.getByRole("button", { name });
      await button.scrollIntoViewIfNeeded();
      await expect(button, `${name} at ${width} px`).toBeInViewport({ ratio: 1 });
    }
  }
});
