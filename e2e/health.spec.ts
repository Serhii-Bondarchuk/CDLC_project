import { expect, test } from "@playwright/test";

test("healthcheck endpoint responds with status ok", async ({ request }) => {
  const response = await request.get("/api/health");

  expect(response.ok()).toBeTruthy();
  expect(await response.json()).toMatchObject({ status: "ok" });
});

test("home page shows the application heading", async ({ page }) => {
  await page.goto("/");

  await expect(
    page.getByRole("heading", { name: "Veterinary Clinic" }),
  ).toBeVisible();
});
