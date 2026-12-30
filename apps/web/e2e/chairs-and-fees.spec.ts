import { expect as baseExpect, test, type Page } from "@playwright/test";
import { USERS, pinSeededDay, signIn } from "./support/users";

/* The Owner's chairs and procedure fees (Settings > Procedures and chairs), and what they change in booking and plans. Offline. */

const expect = baseExpect.configure({ timeout: 20_000 });
test.describe.configure({ timeout: 60_000 });

// Pinned before the first page loads: Wednesday 14 October 2026, 2:30 PM (support/users.ts).
test.beforeEach(({ page }) => pinSeededDay(page));

const signInAs = async (page: Page, email: string) => {
  await signIn(page, email);
  // The demo's dentist works at two clinics, so signs in to one.
  if (email === USERS.dentist) await page.getByRole("region", { name: "Which clinic?" }).getByRole("button", { name: /Bulilit/ }).click();
  await expect(page.getByRole("button", { name: /Account menu/ }).first()).toBeVisible({ timeout: 45_000 });
};
const openReference = async (page: Page) => {
  await page.goto("/settings?tab=reference");
  await expect(page.getByRole("heading", { name: "Procedure catalog" })).toBeVisible({ timeout: 30_000 });
};
const toast = (page: Page, text: string) => page.getByText(text).first();
/** One branch's chairs, by the branch's name. */
const chairsAt = (page: Page, branch: string) => page.getByRole("list", { name: `Chairs at ${branch}` });

async function addChair(page: Page, name: string, branch = "Imus") {
  await page.getByRole("button", { name: `Add chair at ${branch}` }).click();
  const dialog = page.getByRole("dialog", { name: `Add a chair at ${branch}` });
  await dialog.getByLabel("Chair name").fill(name);
  await dialog.getByRole("button", { name: "Add chair" }).click();
  await expect(toast(page, `${name} added at ${branch}`)).toBeVisible();
  await expect(dialog).toBeHidden();
}

async function openArchive(page: Page, chair: string, branch = "Imus") {
  await page.getByRole("button", { name: `Archive ${chair} at ${branch}` }).click();
  const dialog = page.getByRole("dialog", { name: `Archive ${chair} at ${branch}?` });
  await dialog.getByRole("button", { name: `Archive ${chair}` }).click();
  return dialog;
}

/** Books an oral examination through Appointments > New appointment. Returns the dialog: it closes only once the booking is saved. */
async function book(page: Page, b: { patient: string; option: RegExp; dentist: string; date: string; time: string; chair: string }) {
  await page.getByRole("button", { name: "New appointment" }).click();
  const dialog = page.getByRole("dialog", { name: "New appointment" });
  await dialog.getByRole("combobox", { name: "Patient" }).fill(b.patient);
  await page.getByRole("option", { name: b.option }).first().click();
  await dialog.getByRole("radiogroup", { name: "What for" }).getByRole("radio", { name: "Oral examination" }).click();
  await dialog.getByRole("radiogroup", { name: "Dentist" }).getByRole("radio", { name: b.dentist }).click();
  const custom = dialog.getByRole("button", { name: "Pick another date or time" });
  if (await custom.isVisible()) await custom.click();
  await dialog.getByLabel("Date", { exact: true }).fill(b.date);
  await dialog.getByLabel("Start", { exact: true }).fill(b.time);
  await dialog.getByRole("combobox", { name: "Chair" }).click();
  await page.getByRole("option", { name: b.chair, exact: true }).click();
  await dialog.getByRole("button", { name: /^Book / }).click();
  return dialog;
}

test("owner adds, renames and archives a chair at Imus", async ({ page }) => {
  await signInAs(page, USERS.owner);
  await openReference(page);
  await addChair(page, "Chair 9");
  await page.getByRole("button", { name: "Rename Chair 9 at Imus" }).click();
  const rename = page.getByRole("dialog", { name: "Rename Chair 9" });
  const name = rename.getByLabel("Chair name");
  await expect(name).toHaveValue("Chair 9");
  await name.fill(" ");
  await rename.getByRole("button", { name: "Save name" }).click();
  await expect(rename.getByText("Enter a chair name")).toBeVisible();
  await name.fill("chair 1");
  await rename.getByRole("button", { name: "Save name" }).click();
  await expect(rename.getByRole("alert")).toHaveText(/already has a chair called Chair 1\. Choose another name\.$/);
  await name.fill("Surgery room");
  await rename.getByRole("button", { name: "Save name" }).click();
  await expect(toast(page, "Chair 9 is now Surgery room")).toBeVisible();
  await expect(chairsAt(page, "Imus").getByText("Surgery room")).toBeVisible();

  await expect(await openArchive(page, "Surgery room")).toBeHidden();
  await expect(toast(page, "Surgery room archived")).toBeVisible();
  // Its own buttons are gone, so the keyboard goes to the branch's.
  await expect(page.getByRole("button", { name: "Add chair at Imus" })).toBeFocused();
  await page.reload();
  await expect(page.getByText("Archived: Surgery room")).toBeVisible();
  await expect(chairsAt(page, "Imus").getByText("Surgery room")).toHaveCount(0);
});

test("owner is told why a chair can't be archived", async ({ page }) => {
  await signInAs(page, USERS.owner);
  await openReference(page);
  const busy = await openArchive(page, "Chair 1");
  await expect(busy.getByRole("alert")).toHaveText(/^Chair 1 has \d+ upcoming appointments?\. Move or cancel (it|them) first\.$/);
  await busy.getByRole("button", { name: "Cancel" }).click();

  // A new branch comes with one chair, which is its last.
  await page.getByRole("tab", { name: "Branches" }).click();
  await page.getByRole("button", { name: "Add branch" }).click();
  const branch = page.getByRole("dialog", { name: "Add a branch" });
  await branch.getByLabel("Branch name").fill("Silang");
  await branch.getByLabel("Address").fill("1 Silang Road, Cavite");
  await branch.getByLabel("Phone").fill("(046) 400 0000");
  await branch.getByRole("button", { name: "Add branch" }).click();
  await expect(toast(page, "Silang added")).toBeVisible();
  await page.getByRole("tab", { name: "Procedures and chairs" }).click();
  const last = await openArchive(page, "Chair 1", "Silang");
  await expect(last.getByRole("alert")).toHaveText("Chair 1 is the only open chair at Silang. Add another chair before archiving it.");
  await last.getByRole("button", { name: "Cancel" }).click();
  await expect(chairsAt(page, "Silang").getByText("Chair 1")).toBeVisible();
});

test("a past booking still shows its archived chair, which nobody can book", async ({ page }) => {
  await signInAs(page, USERS.owner);
  await openReference(page);
  await addChair(page, "Chair 9");
  await page.goto("/appointments?date=2026-10-14&view=day");
  await expect(await book(page, { patient: "Avery", option: /Toy, Avery/, dentist: "Dr. Ana Reyes", date: "2026-10-14", time: "17:30", chair: "Chair 9" })).toBeHidden();
  await openReference(page);
  const early = await openArchive(page, "Chair 9");
  await expect(early.getByRole("alert")).toHaveText("Chair 9 has 1 upcoming appointment. Move or cancel it first.");
  await early.getByRole("button", { name: "Cancel" }).click();

  await page.clock.setSystemTime(new Date("2026-10-14T17:31:00+08:00")); // its time has come: no longer upcoming
  await expect(await openArchive(page, "Chair 9")).toBeHidden();
  await page.goto("/appointments?date=2026-10-14&view=day");
  await expect(page.getByText("Chair 9 (archived)")).toBeVisible();
  await page.locator(".rbc-event").filter({ hasText: "Avery Toy" }).last().click();
  await expect(page.getByRole("dialog").getByText("Chair 9 (archived)")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.goto("/appointments?date=2026-10-15&view=day");
  await expect(page.locator(".rbc-row-resource").getByText("Chair 1", { exact: true })).toBeVisible();
  await expect(page.getByText("Chair 9 (archived)")).toHaveCount(0);
  await page.getByRole("button", { name: "New appointment" }).click();
  const dialog = page.getByRole("dialog", { name: "New appointment" });
  await dialog.getByRole("button", { name: "Pick another date or time" }).click();
  await dialog.getByRole("combobox", { name: "Chair" }).click();
  await expect(page.getByRole("option", { name: "Chair 1", exact: true })).toBeVisible();
  await expect(page.getByRole("option", { name: /Chair 9/ })).toHaveCount(0);
});

test("two dentists are booked at the same time in different chairs", async ({ page }) => {
  await signInAs(page, USERS.owner);
  await openReference(page);
  await addChair(page, "Chair 9");
  await page.goto("/appointments?date=2026-11-25&view=day");
  const when = { date: "2026-11-25", time: "09:00" };
  await expect(await book(page, { ...when, patient: "Avery", option: /Toy, Avery/, dentist: "Dr. Ana Reyes", chair: "Chair 1" })).toBeHidden();
  const second = await book(page, { ...when, patient: "Calista", option: /Langworth, Calista/, dentist: "Dr. Miguel Santos", chair: "Chair 1" });
  await expect(toast(page, "Chair 1 is already booked at 9:00 AM")).toBeVisible(); // the form stays open
  await second.getByRole("combobox", { name: "Chair" }).click();
  await page.getByRole("option", { name: "Chair 9", exact: true }).click();
  await second.getByRole("button", { name: /^Book / }).click();
  await expect(second).toBeHidden();
  await expect(page.locator(".rbc-event").filter({ hasText: "Avery Toy" })).toBeVisible();
  await expect(page.locator(".rbc-event").filter({ hasText: "Calista Langworth" })).toBeVisible();
});

test("a new plan item starts from the new fee, and the old one keeps its own", async ({ page }) => {
  await signInAs(page, USERS.owner);
  const planFluoride = async (fee: string) => {
    await page.goto("/patients");
    await page.getByRole("main").getByLabel("Search patients").fill("Avery");
    await page.getByRole("link", { name: "Toy, Avery" }).click();
    await page.getByRole("tab", { name: "Plan" }).click();
    const panel = page.getByRole("tabpanel", { name: "Plan" });
    await panel.getByRole("combobox", { name: "Procedure" }).click();
    await page.getByRole("option", { name: "Fluoride application", exact: true }).click();
    await expect(panel.getByLabel("Fee (₱)")).toHaveValue(fee);
    await panel.getByRole("button", { name: "Add", exact: true }).click();
    await expect(toast(page, "Fluoride application added to the plan")).toBeVisible();
    return panel;
  };
  await planFluoride("800");
  await openReference(page);
  await page.getByRole("button", { name: "Edit fee for Fluoride application" }).click();
  const dialog = page.getByRole("dialog", { name: "Edit fee for Fluoride application" });
  const fee = dialog.getByLabel("Fee (₱)");
  await expect(fee).toHaveValue("800");
  const save = dialog.getByRole("button", { name: "Save fee" });
  for (const [typed, error] of [["", "Enter an amount in pesos"], ["-5", "Can't be below zero"], ["10000001", "Amounts can be at most ₱10,000,000"]] as const) {
    await fee.fill(typed);
    await save.click();
    await expect(dialog.getByText(error)).toBeVisible();
  }
  await fee.fill("950.50");
  await save.click();
  await expect(toast(page, "Fluoride application is now ₱950.50")).toBeVisible();
  const panel = await planFluoride("950.5");
  await expect(panel.getByText("₱800.00").first()).toBeVisible();
  await expect(panel.getByText("₱950.50").first()).toBeVisible();
});

test("a dialog closed by keyboard gives the focus back to the button that opened it", async ({ page }) => {
  await signInAs(page, USERS.owner);
  await openReference(page);
  for (const name of ["Add chair at Imus", "Rename Chair 1 at Imus", "Archive Chair 1 at Imus", "Edit fee for Restoration"]) {
    const button = page.getByRole("button", { name, exact: true });
    const dialog = page.getByRole("dialog");
    for (const close of [() => page.keyboard.press("Escape"), () => dialog.getByRole("button", { name: "Cancel" }).press("Enter")]) {
      await button.focus();
      await page.keyboard.press("Enter");
      await expect(dialog).toBeVisible();
      await close();
      await expect(dialog).toBeHidden();
      await expect(button, name).toBeFocused();
    }
  }
});

for (const who of ["admin", "dentist", "frontdesk"] as const) {
  test(`${who} sees chairs and fees with no edit buttons`, async ({ page }) => {
    await signInAs(page, USERS[who]);
    await page.goto("/settings");
    await expect(page.getByRole("table", { name: "Procedure catalog" })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("table", { name: "Chairs" }).getByText("Chair 1").first()).toBeVisible();
    await expect(page.getByRole("button", { name: /Add chair|Rename|Archive|Edit fee/ })).toHaveCount(0);
  });
}
