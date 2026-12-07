import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const requireApi = createRequire(resolve("apps/api/package.json"));
const { PrismaClient } = requireApi("@prisma/client") as {
  PrismaClient: typeof import("../../apps/api/src/prisma.service").PrismaService;
};

test("supported notification settings remain responsive without Zalo", async ({
  page,
  context,
}, testInfo) => {
  test.setTimeout(180000);
  const database =
    process.env.PHASE4_DATABASE_URL ??
    "postgresql://taskflow:taskflow_local_only@localhost:55432/taskflow_browser_test";
  if (!new URL(database).pathname.endsWith("_test"))
    throw new Error("Dedicated test database required");
  const db = new PrismaClient({ datasources: { db: { url: database } } });
  let uid = "";
  let wid = "";
  const errors: string[] = [];
  const obsoleteRequests: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => {
    if (/zalo/i.test(request.url())) obsoleteRequests.push(request.url());
  });
  try {
    const response = await context.request.post(
      "http://localhost:4100/api/auth/register",
      {
        headers: { Origin: "http://localhost:3100" },
        data: {
          email: `${randomUUID()}@example.test`,
          password: "notification-browser-password-12345",
          name: "Notification Browser",
          workspaceName: "Notification QA",
        },
      },
    );
    expect(response.status()).toBe(201);
    const { accessToken } = (await response.json()) as { accessToken: string };
    const headers = {
      Origin: "http://localhost:3100",
      Authorization: `Bearer ${accessToken}`,
    };
    uid = (
      (await (
        await context.request.get("http://localhost:4100/api/auth/me", {
          headers,
        })
      ).json()) as { id: string }
    ).id;
    wid = (
      (await (
        await context.request.get("http://localhost:4100/api/workspaces", {
          headers,
        })
      ).json()) as { workspace: { id: string } }[]
    )[0]!.workspace.id;
    for (const locale of ["vi", "en"] as const) {
      for (const theme of ["light", "dark"] as const) {
        expect(
          (
            await context.request.patch(
              "http://localhost:4100/api/profile/preferences",
              { headers, data: { locale, theme } },
            )
          ).ok(),
        ).toBe(true);
        await page.goto("/profile/preferences");
        const channel =
          locale === "vi" ? "Thông báo trong ứng dụng" : "In-app notifications";
        const email =
          locale === "vi" ? "Thông báo email" : "Email notifications";
        const notifications = locale === "vi" ? "Thông báo" : "Notifications";
        await expect(page.getByLabel(channel, { exact: true })).toBeEnabled();
        for (const width of [1920, 1440, 1024, 768, 390]) {
          await page.setViewportSize({ width, height: 1000 });
          await expect(page.getByText(/zalo/i)).toHaveCount(0);
          await expect(page.getByLabel(email, { exact: false })).toBeDisabled();
          expect(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth,
            ),
          ).toBe(true);
          await page
            .getByRole("button", { name: notifications, exact: true })
            .click();
          const dialog = page.getByRole("dialog", {
            name: notifications,
            exact: true,
          });
          await expect(dialog.getByRole("checkbox")).toHaveCount(2);
          const checkbox = dialog.getByLabel(channel, { exact: true });
          await expect(checkbox).toBeEnabled();
          const checked = await checkbox.isChecked();
          const saved = page.waitForResponse(
            (r) =>
              r.url().endsWith("/notifications/preferences") &&
              r.request().method() === "PATCH",
          );
          await checkbox.focus();
          await page.keyboard.press("Space");
          expect((await saved).ok()).toBe(true);
          await expect(checkbox).toBeChecked({ checked: !checked });
          expect(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth,
            ),
          ).toBe(true);
          await page.screenshot({
            path: testInfo.outputPath(
              `notifications-${locale}-${theme}-${width}.png`,
            ),
            fullPage: true,
          });
          await page.keyboard.press("Escape");
          await expect(dialog).not.toBeVisible();
        }
      }
    }
    expect(errors).toEqual([]);
    expect(obsoleteRequests).toEqual([]);
  } finally {
    if (wid) await db.workspace.deleteMany({ where: { id: wid } });
    if (uid) await db.user.deleteMany({ where: { id: uid } });
    await db.$disconnect();
  }
});
