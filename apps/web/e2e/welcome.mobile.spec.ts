import { expect, test } from "@playwright/test";

// The one link a clinic's Owner forwards to the staff: opened from a chat, on a phone, with no sign-in.
test("a front desk person reaches their video, guide and the way in", async ({ page }) => {
  await page.goto("/welcome");
  await page.getByRole("link", { name: /Front desk/ }).click();
  await expect(page.getByRole("heading", { name: "Front desk", level: 1 })).toBeVisible();

  await page.getByRole("button", { name: "Book a visit" }).click();
  await expect(page.getByRole("button", { name: /Book a visit/ })).toHaveAttribute("aria-current", "true");

  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: "Download the guide" }).click();
  expect((await download).suggestedFilename()).toBe("Primolar guide - Front desk.pdf");

  // Only the Owner is asked to forward the page.
  await expect(page.getByRole("button", { name: "Send to my staff" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Call" })).toHaveAttribute("href", "tel:09628446853");
  await page.getByRole("link", { name: "Open Primolar" }).click();
  await expect(page).toHaveURL(/\/login$/);
});

test("the Owner can forward the page; a parent is sent to the clinic, not to Primolar", async ({ page }) => {
  await page.goto("/welcome/owner");
  await expect(page.getByRole("button", { name: "Send to my staff" })).toBeVisible();
  await page.goto("/welcome/parent");
  await expect(page.getByText("Call or message your clinic.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Call" })).toHaveCount(0);
});

test("a video that lost its signal plays on the next tap", async ({ page, context }) => {
  await page.goto("/welcome/dentist");
  await expect(page.getByRole("button", { name: /^Watch/ })).toBeVisible();
  await context.setOffline(true);
  await page.getByRole("button", { name: /^Watch/ }).click();
  await expect(page.getByText("The video did not load.")).toBeVisible();
  await context.setOffline(false);
  await page.getByRole("button", { name: "Try again" }).click();
  await expect.poll(() => page.locator("video").evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0);
  await expect(page.getByText("The video did not load.")).toBeHidden();
});

test("when the phone refuses to share or copy, the link stays on the page", async ({ page }) => {
  await page.addInitScript(() => {
    const refuse = () => Promise.reject(new DOMException("refused", "NotAllowedError"));
    navigator.share = refuse;
    navigator.clipboard.writeText = refuse;
  });
  await page.goto("/welcome/owner");
  await page.getByRole("button", { name: "Send to my staff" }).click();
  await expect(page.getByText(/Press and hold this link/)).toContainText("/welcome");
});

test("a mistyped link lands on the first page, and Call fits the narrowest phone", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto("/welcome/nobody");
  await expect(page).toHaveURL(/\/welcome$/);
  await expect(page.getByRole("link", { name: "Call" })).toBeInViewport({ ratio: 1 });
});
