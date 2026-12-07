import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem(
      "taskflow-preferences",
      JSON.stringify({
        state: { locale: "en", dark: false, collapsed: false },
        version: 0,
      }),
    );
  });
});

test("registration requires confirmation and keeps it out of the API payload", async ({
  page,
}) => {
  const requests: Record<string, string>[] = [];
  await page.route("**/api/auth/register", async (route) => {
    requests.push(route.request().postDataJSON() as Record<string, string>);
    await route.fulfill({ status: 400, json: {} });
  });
  await page.goto("/register");
  await page.locator("#name").fill("Auth QA");
  await page.locator("#workspaceName").fill("Auth QA");
  await page.locator("#email").fill("auth@example.test");
  await page.locator("#password").fill("valid-password-123");
  await page.locator("#confirmation").fill("other-password-123");
  await page.locator('button[type="submit"]').click();
  await expect(page.locator("#confirmation-error")).toBeVisible();
  expect(requests).toHaveLength(0);
  await page.locator("#confirmation").fill("valid-password-123");
  await page.locator('button[type="submit"]').click();
  await expect.poll(() => requests.length).toBe(1);
  expect(requests[0]).toEqual({
    name: "Auth QA",
    workspaceName: "Auth QA",
    email: "auth@example.test",
    password: "valid-password-123",
  });
});

test("recovery reports email availability and reset rejects mismatched passwords", async ({
  page,
}) => {
  await page.route("**/api/auth/forgot-password", (route) =>
    route.fulfill({
      status: 202,
      json: { accepted: true, emailAvailable: false },
    }),
  );
  await page.goto("/forgot-password");
  await page.locator("#email").fill("auth@example.test");
  await page.locator('button[type="submit"]').click();
  await expect(page.getByRole("status")).toContainText("unavailable");
  await page.route("**/api/auth/forgot-password", (route) =>
    route.fulfill({
      status: 202,
      json: { accepted: true, emailAvailable: true },
    }),
  );
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await page.locator('button[type="submit"]').click();
  await expect(page.getByRole("status")).toContainText(
    "If an eligible account exists",
  );
  const requests: Record<string, string>[] = [];
  await page.route("**/api/auth/reset-password", async (route) => {
    requests.push(route.request().postDataJSON() as Record<string, string>);
    await route.fulfill({ status: 204 });
  });
  const token = "a".repeat(64);
  await page.goto(`/reset-password#token=${token}`);
  await expect(page).toHaveURL(/\/reset-password$/);
  await page.locator("#password").fill("valid-password-123");
  await page.locator("#confirmation").fill("other-password-123");
  await page.locator('button[type="submit"]').click();
  await expect(page.locator("#confirmation-error")).toBeVisible();
  expect(requests).toHaveLength(0);
  await page.locator("#confirmation").fill("valid-password-123");
  await page.locator('button[type="submit"]').click();
  await expect.poll(() => requests.length).toBe(1);
  expect(requests[0]).toEqual({ token, password: "valid-password-123" });
});

test("Google button stays centered and adapts to mobile in both themes", async ({
  page,
}, testInfo) => {
  await page.route("**/api/auth/google/config", (route) =>
    route.fulfill({
      json: { clientId: "synthetic.apps.googleusercontent.com" },
    }),
  );
  await page.route("**/api/auth/google/challenge", (route) =>
    route.fulfill({ json: { nonce: "synthetic" } }),
  );
  await page.route("https://accounts.google.com/gsi/client*", (route) =>
    route.fulfill({
      contentType: "application/javascript",
      body: `window.google={accounts:{id:{initialize(){},cancel(){},renderButton(host,options){const button=document.createElement('button');button.type='button';button.textContent='Continue with Google';button.style.width=options.width+'px';button.style.height='40px';host.appendChild(button)}}}};`,
    }),
  );
  await page.goto("/login");
  const button = page.getByRole("button", {
    name: "Continue with Google",
    exact: true,
  });
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    for (const dark of [false, true]) {
      const isDark = await page
        .locator("html")
        .evaluate((element) => element.classList.contains("dark"));
      if (isDark !== dark)
        await page
          .getByRole("button", { name: "Toggle theme", exact: true })
          .click();
      await expect(button).toBeVisible();
      await expect
        .poll(async () => {
          const bounds = await button.boundingBox();
          const form = await page.locator(".auth-form").boundingBox();
          return (
            !!bounds &&
            !!form &&
            Math.abs(bounds.x + bounds.width / 2 - form.x - form.width / 2) <
              2 &&
            Math.abs(bounds.width - Math.min(400, form.width)) < 2
          );
        })
        .toBe(true);
      await page.screenshot({
        path: testInfo.outputPath(
          `google-${width}-${dark ? "dark" : "light"}.png`,
        ),
        fullPage: true,
      });
    }
  }
});
