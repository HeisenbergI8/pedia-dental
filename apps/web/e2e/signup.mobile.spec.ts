import { expect, test, type Page } from "@playwright/test";

/*
 * Pilot tests for DEMO_SCRIPT section 7 on a phone (Pixel 7): a clinic owner signs up from their mobile.
 * UI only: tapping, typing and reading the screen.
 */

test.describe.configure({ timeout: 120_000 });

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const field = (page: Page, label: string) => page.locator("main form").first().getByLabel(label, { exact: true });
const nextButton = (page: Page) => page.locator("main form").first().getByRole("button", { name: /^Next: / });

/** Taps the step's Next and waits for the step it leads to. */
async function next(page: Page, to: string) {
  await nextButton(page).tap();
  await expect(page.getByRole("heading", { level: 2, name: to, exact: true })).toBeVisible();
}

/** Steps 1 to 4 with valid answers, stopping on Your clinic's look. */
async function toLookStep(page: Page, id = Math.random().toString(36).slice(2, 6)) {
  await page.goto("/get-started");
  await field(page, "Clinic name").fill(`Ngiting Pinoy ${id} Dental`);
  await field(page, "Contact email").fill(`hi.${id}@pinoy.ph`);
  await field(page, "TIN").fill("987654321");
  await next(page, "Plan");
  await next(page, "First branch");
  await field(page, "Branch name").fill("Cebu");
  await field(page, "Address").fill("Osmeña Blvd, Cebu City");
  await field(page, "Phone").fill("0932 555 1234");
  await next(page, "Owner");
  await field(page, "Full name").fill("Dr. Jun Dela Peña");
  await field(page, "Email").fill(`jun.${id}@pinoy.ph`);
  await next(page, "Your clinic's look");
}

async function expectWithinScreen(page: Page, what: ReturnType<Page["locator"]>) {
  const box = await what.boundingBox();
  expect(box, "on screen").toBeTruthy();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(page.viewportSize()!.width + 1);
}

test.describe("happy paths", () => {
  test("a clinic owner signs up from a phone, one step at a time, and sees the thank-you page", async ({ page }) => {
    const id = Math.random().toString(36).slice(2, 6).toUpperCase();
    const name = `Ngiting Pinoy ${id} Dental`;
    await page.goto("/get-started");
    await expect(nextButton(page)).toBeVisible();
    await field(page, "Clinic name").fill(name);
    await field(page, "Contact email").fill(`hi.${id.toLowerCase()}@pinoy.ph`);
    await field(page, "TIN").fill("987654321");
    await next(page, "Plan");
    await page.getByRole("radio", { name: /^Clinic/ }).tap();
    await next(page, "First branch");
    await field(page, "Branch name").fill("Cebu");
    await field(page, "Address").fill("Osmeña Blvd, Cebu City");
    await field(page, "Phone").fill("0932 555 1234");
    await page.getByRole("button", { name: "Saturday" }).tap();
    await expect(page.getByText("Open Monday to Friday, 8:00 AM to 6:00 PM. Closed Saturday, Sunday.")).toBeVisible();
    await next(page, "Owner");
    await field(page, "Full name").fill("Dr. Jun Dela Peña");
    await field(page, "Email").fill(`jun.${id.toLowerCase()}@pinoy.ph`);
    await next(page, "Your clinic's look");
    await next(page, "Check and send");
    await expectWithinScreen(page, page.getByRole("region", { name: "Amount due" }));
    await page.getByRole("checkbox", { name: /I'm authorised/ }).tap();
    await page.getByRole("button", { name: "Send sign-up" }).tap();
    await expect(page.getByRole("heading", { level: 1, name: `Thank you. ${name} is signed up` })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText(`${name} · Clinic plan · Use the default look`)).toBeVisible();
    await expectWithinScreen(page, page.getByRole("button", { name: "Copy reference" }));
    await expectWithinScreen(page, page.getByRole("region", { name: "Amount due" }));
  });
});

test.describe("edge cases", () => {
  test("every step fits the phone's width, with the plans, the days, the look options and the logo picker", async ({ page }) => {
    await page.goto("/get-started");
    await field(page, "Clinic name").fill("Ngiting Pinoy Dental");
    await field(page, "Contact email").fill("hi@pinoy.ph");
    await field(page, "TIN").fill("987654321");
    await next(page, "Plan");
    for (const r of [/^Starter/, /^Clinic/, /^Pro/]) await expectWithinScreen(page, page.getByRole("radio", { name: r }));
    await next(page, "First branch");
    for (const d of ["Sunday", "Saturday"]) await expectWithinScreen(page, page.getByRole("button", { name: d }));
    await expectWithinScreen(page, field(page, "Closes"));
    await toLookStep(page);
    for (const r of [/^Use my own/, /^Use the default look/, /^Design it for me/]) await expectWithinScreen(page, page.getByRole("radio", { name: r }));
    await page.getByRole("radio", { name: /^Use my own/ }).tap();
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: /^Logo/ }).tap();
    await (await chooser).setFiles({ name: "logo.png", mimeType: "image/png", buffer: PNG });
    await expectWithinScreen(page, page.getByRole("img", { name: "logo.png" }));
    await expectWithinScreen(page, page.getByLabel("Preview"));
    await expectWithinScreen(page, page.getByRole("combobox", { name: "Heading font" }));
  });

  test("the day buttons and the remove-logo button are big enough to tap (WCAG 2.2 target size)", async ({ page }) => {
    await page.goto("/get-started");
    await field(page, "Clinic name").fill("Ngiting Pinoy Dental");
    await field(page, "Contact email").fill("hi@pinoy.ph");
    await field(page, "TIN").fill("987654321");
    await next(page, "Plan");
    await next(page, "First branch");
    const monday = (await page.getByRole("button", { name: "Monday" }).boundingBox())!;
    expect(Math.min(monday.width, monday.height), "a day button").toBeGreaterThanOrEqual(44);

    await toLookStep(page);
    await page.getByRole("radio", { name: /^Use my own/ }).tap();
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: /^Logo/ }).tap();
    await (await chooser).setFiles({ name: "logo.png", mimeType: "image/png", buffer: PNG });
    for (const target of [page.getByRole("button", { name: "Remove logo.png" })]) {
      const box = (await target.boundingBox())!;
      expect(Math.min(box.width, box.height), (await target.getAttribute("aria-label")) ?? undefined).toBeGreaterThanOrEqual(24);
    }
  });
});
