import { expect, test } from "@playwright/test";

test("login page renders without page errors", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));

  await page.goto("/");

  await expect(page).toHaveTitle(/StackPanel/);
  await expect(page.locator('input[type="password"]')).toBeVisible();
  expect(errors).toEqual([]);
});
