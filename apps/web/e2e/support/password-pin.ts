import { expect as baseExpect, type Locator, type Page } from "@playwright/test";
import { signIn, signInOperator } from "./users";

/* A clinic opened from the console, its Owner's first sign-in, and Change PIN: for the password and PIN specs. UI only. */
const expect = baseExpect.configure({ timeout: 20_000 });

export const EXAMPLE_FIRST = "EXAMPLE-first-choice";
export const EXAMPLE_SECOND = "EXAMPLE-second-choice";
type Clinic = { name: string; owner: string; email: string; phone: string; branch?: string; plan?: "Clinic" };
export const CLINIC: Clinic = { name: "Reset Kids Dental", owner: "Dr. Rina Reset", email: "rina@reset.test", phone: "(046) 413 0555" };

export const valueOf = (scope: Locator, label: string) => scope.locator("dt", { hasText: new RegExp(`^${label}$`) }).locator("xpath=following-sibling::dd[1]");
export const menu = (page: Page) => page.getByRole("button", { name: /Account menu/ });
export const resetDialog = (page: Page, name = CLINIC.owner) => page.getByRole("dialog", { name: `Reset ${name}'s password?` });

export async function openConsole(page: Page) {
  await signInOperator(page);
  await expect(page.getByRole("heading", { name: "Clinic accounts", level: 1 })).toBeVisible({ timeout: 45_000 });
}

export async function openAccount(page: Page, clinic: string) {
  await openConsole(page);
  await page.getByRole("link", { name: clinic, exact: true }).click();
  await expect(page.getByRole("heading", { name: clinic, level: 1 })).toBeVisible();
}

/** Opens a clinic from the console and returns its Owner's first temporary password. */
export async function newClinic(page: Page, clinic: Clinic = CLINIC, { trial = false } = {}) {
  await openConsole(page);
  await page.getByRole("button", { name: "New clinic account" }).click();
  const dialog = page.getByRole("dialog", { name: "New clinic account" });
  for (const [label, value] of [
    ["Clinic name", clinic.name], ["Contact email", clinic.email], ["TIN", "123456789"], ["Branch name", clinic.branch ?? "Silang"],
    ["Address", "5 Calamba Road, Silang, Cavite"], ["Phone", clinic.phone], ["Full name", clinic.owner],
  ] as const) await dialog.getByLabel(label).fill(value);
  await dialog.getByLabel("Email", { exact: true }).fill(clinic.email);
  if (clinic.plan) await dialog.getByRole("radio", { name: new RegExp(`^${clinic.plan}`) }).click();
  await dialog.getByRole("radio", { name: /^Use the default look/ }).click();
  if (trial) await dialog.getByRole("radio", { name: /trial/i }).click();
  await dialog.getByRole("checkbox", { name: /Signed agreement on file/ }).check();
  await dialog.getByRole("button", { name: /^(Create|Open|Add|Start)/ }).click();
  const done = page.getByRole("dialog", { name: `${clinic.name} is on Primolar` });
  const temporary = (await valueOf(done, "Temporary password").innerText()).trim();
  const close = done.getByRole("button", { name: /passed it on|Done/ });
  await close.click();
  await expect(done).toBeHidden();
  return temporary;
}

/** First sign-in with a temporary password: choose their own, then the privacy page when it is due. */
export async function chooseOwn(page: Page, email: string, temporary: string, own: string) {
  await signIn(page, email, temporary);
  await expect(page.getByRole("heading", { name: "Choose your password" })).toBeVisible();
  await page.getByLabel("Temporary password").fill(temporary);
  await page.getByLabel("New password").fill(own);
  await page.getByRole("button", { name: "Save and continue" }).click();
  const read = page.getByRole("button", { name: "I understand" });
  await expect(read.or(menu(page)).first()).toBeVisible();
  if (await read.isVisible()) await read.click();
  await expect(menu(page)).toBeVisible();
}

export async function signOut(page: Page) {
  await menu(page).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await page.getByRole("dialog", { name: "Sign out?" }).getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login/);
}

export async function changePin(page: Page, password: string, pin: string) {
  await menu(page).click();
  await page.getByRole("menuitem", { name: "Change PIN" }).click();
  const dialog = page.getByRole("dialog", { name: "Change PIN" });
  await dialog.getByLabel("Current password", { exact: true }).fill(password);
  await dialog.getByLabel("New PIN", { exact: true }).fill(pin);
  await dialog.getByRole("button", { name: "Change PIN" }).click();
  return dialog;
}

export async function switchTo(page: Page, name: string, pin: string) {
  await menu(page).click();
  await page.getByRole("menuitem", { name: "Switch user" }).click();
  const dialog = page.getByRole("dialog", { name: "Switch user" });
  await dialog.getByText(name, { exact: true }).click();
  await dialog.getByLabel(`${name}'s PIN`).fill(pin);
  await dialog.getByRole("button", { name: "Switch user" }).click();
  await expect(page.getByRole("button", { name: new RegExp(`^${name}.*Account menu`) })).toBeVisible();
}
