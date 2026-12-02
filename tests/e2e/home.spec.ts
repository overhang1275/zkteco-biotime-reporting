import { expect, test } from "@playwright/test";

test("the application shell exposes its Spanish title", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText("ZKTeco BioTime Reporting")).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "es-MX");
});
