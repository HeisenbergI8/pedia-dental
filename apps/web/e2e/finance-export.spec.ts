import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { format, parseISO, subMonths } from "date-fns";
import { USERS, expectSignedIn, signIn, signInOperator } from "./support/users";

/**
 * Pilot tests (MSW, the 3190 demo's mode): the money report download (finance export, decisions 2026-12-04), driven
 * only through the UI. No seeded clinic is on Pro, so each test first has the operator move Bulilit to Pro in the
 * console (an upgrade applies at once), as the demo does. Each test runs in a fresh context: it starts from the seed.
 */
test.describe.configure({ timeout: 180_000 });
const SLOW = { timeout: 30_000 };
const BULILIT = "Bulilit Smiles Pediatric Dental";
const manilaToday = parseISO(new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Manila" }));
const lastMonth = subMonths(manilaToday, 1);

/** The operator's Plan select and "Save plan" (operator.spec.ts's upgrade). */
async function upgradeBulilitToPro(page: Page) {
  await signInOperator(page);
  await expect(page.getByRole("heading", { name: "Clinic accounts", level: 1 })).toBeVisible(SLOW);
  await page.getByRole("table", { name: "Clinic accounts" }).getByRole("link", { name: BULILIT, exact: true }).click();
  await expect(page.getByRole("heading", { name: BULILIT, level: 1 })).toBeVisible();
  await page.getByLabel("Plan", { exact: true }).click();
  await page.getByRole("option", { name: "Pro", exact: true }).click();
  await page.getByRole("button", { name: "Save plan" }).click();
  await expect(page.getByText(`${BULILIT} is on the Pro plan`)).toBeVisible();
}

async function openDashboard(page: Page, email: string) {
  await signIn(page, email);
  await expectSignedIn(page);
  await page.goto("/dashboard");
  await expect(page.getByRole("region", { name: "Finance" }).getByRole("heading", { name: "Finance" })).toBeVisible(SLOW);
}

/** Download → the dialog → a month → the file. */
async function download(page: Page, month?: Date) {
  await page.getByRole("region", { name: "Finance" }).getByRole("button", { name: "Download" }).click();
  const dialog = page.getByRole("dialog", { name: "Download money report" });
  if (month) {
    await dialog.getByLabel("Month").click();
    await page.getByRole("option", { name: format(month, "MMMM yyyy"), exact: true }).click();
  }
  const [file] = await Promise.all([page.waitForEvent("download"), dialog.getByRole("button", { name: "Download" }).click()]);
  await expect(page.getByText("Money report downloaded")).toBeVisible();
  await expect(dialog).toBeHidden();
  return file;
}

/** The Owner on Pro downloads last month's report for all branches. */
async function ownerDownloadsAllBranches(page: Page) {
  await upgradeBulilitToPro(page);
  await openDashboard(page, USERS.owner);
  await page.getByRole("combobox", { name: "Showing" }).first().click();
  await page.getByRole("option", { name: "All branches" }).click();
  return download(page, lastMonth);
}

test("on the Clinic plan the finance dashboard offers no download", async ({ page }) => {
  await openDashboard(page, USERS.owner);
  await expect(page.getByRole("region", { name: "Finance" }).getByText(/Computed from invoices/)).toBeVisible();
  await expect(page.getByRole("region", { name: "Finance" }).getByRole("button", { name: "Download" })).toHaveCount(0);
});

test("a Pro clinic's Owner downloads last month's money report for all branches", async ({ page }) => {
  const file = await ownerDownloadsAllBranches(page);
  expect(file.suggestedFilename()).toBe(`money-report-${format(lastMonth, "yyyy-MM")}-all-branches.xlsx`);
  const bytes = await readFile((await file.path())!);
  expect(bytes.subarray(0, 2).toString("latin1")).toBe("PK"); // an .xlsx is a zip
});

test("the download is in the audit log", async ({ page }) => {
  await ownerDownloadsAllBranches(page);
  await page.goto("/settings");
  await page.getByRole("tab", { name: "Privacy" }).click();
  await expect(page.getByText(`Money report, ${format(lastMonth, "MMMM yyyy")} (All branches)`).first()).toBeVisible(SLOW);
  await expect(page.getByText(/Exported or printed · Money report/).first()).toBeVisible();
});

test("an admin who works at one branch downloads that branch only", async ({ page }) => {
  await upgradeBulilitToPro(page);
  await openDashboard(page, USERS.admin);
  await expect(page.getByRole("combobox", { name: "Showing" })).toHaveCount(0);
  const file = await download(page);
  expect(file.suggestedFilename()).toBe(`money-report-${format(manilaToday, "yyyy-MM")}-imus.xlsx`);
});
