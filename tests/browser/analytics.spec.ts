import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { resolve } from "node:path";

test.use({ timezoneId: "Asia/Ho_Chi_Minh" });

const requireApi = createRequire(resolve("apps/api/package.json"));
const { PrismaClient } = requireApi("@prisma/client") as {
  PrismaClient: typeof import("../../apps/api/src/prisma.service").PrismaService;
};
const database =
  process.env.PHASE4_DATABASE_URL ??
  "postgresql://taskflow:taskflow_local_only@localhost:55432/taskflow_browser_test";
if (!new URL(database).pathname.endsWith("_test"))
  throw new Error("Dedicated browser test database required");

test("analytics filters, project navigation, accessible data, VI/EN, mobile and themes", async ({
  page,
  context,
}, testInfo) => {
  const db = new PrismaClient({ datasources: { db: { url: database } } });
  const email = `${randomUUID()}@example.test`;
  let wid = "";
  try {
    const registration = await context.request.post(
      "http://localhost:4100/api/auth/register",
      {
        headers: { Origin: "http://localhost:3100" },
        data: {
          email,
          password: "synthetic-analytics-password-12345",
          name: "Analytics QA",
          workspaceName: "Analytics browser QA",
        },
      },
    );
    expect(registration.status()).toBe(201);
    const { accessToken } = (await registration.json()) as {
      accessToken: string;
    };
    const headers = {
      Origin: "http://localhost:3100",
      Authorization: `Bearer ${accessToken}`,
    };
    const membership = await context.request.get(
      "http://localhost:4100/api/workspaces",
      { headers },
    );
    wid = ((await membership.json()) as { workspace: { id: string } }[])[0]!
      .workspace.id;
    const project = await context.request.post(
      `http://localhost:4100/api/workspaces/${wid}/projects`,
      { headers, data: { name: "Analytics project" } },
    );
    expect(project.status()).toBe(201);
    const pid = ((await project.json()) as { id: string }).id;
    const due = new Date(Date.now() + 86400000);
    due.setUTCHours(17, 0, 0, 0);
    const task = await context.request.post(
      `http://localhost:4100/api/workspaces/${wid}/projects/${pid}/tasks`,
      {
        headers,
        data: {
          title: "Analytics task",
          priority: "HIGH",
          estimatedMinutes: 120,
          dueAt: due.toISOString(),
        },
      },
    );
    expect(task.status()).toBe(201);
    const tid = ((await task.json()) as { id: string }).id;
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto("/dashboard");
    const analytics = page.locator(".analytics-dashboard");
    await expect(analytics.locator(".analytics-stats")).toBeVisible();
    await expect(
      analytics.locator(".recharts-pie-sector path"),
    ).toHaveAttribute("fill", "#64748b");
    await expect(analytics.locator("#activity")).toHaveCount(0);
    const statInset = await analytics
      .locator(".analytics-stats")
      .evaluate((grid) => {
        const first = grid.querySelector(".stat")!.getBoundingClientRect();
        return first.left - grid.getBoundingClientRect().left;
      });
    expect(statInset).toBeGreaterThanOrEqual(16);
    await page.goto(`/workspaces/${wid}/projects/${pid}`);
    await expect(page.locator(".project-header h1")).toHaveText(
      "Analytics project",
    );
    await page.locator(".project-header button").first().click();
    const editProject = page.getByRole("dialog");
    const description = editProject.locator('textarea[name="description"]');
    const shortHeight = (await description.boundingBox())!.height;
    const longDescription = Array.from(
      { length: 35 },
      (_, index) =>
        `Description paragraph ${index + 1}: preserve all entered text.`,
    ).join("\n");
    await description.fill(longDescription);
    await expect
      .poll(async () => (await description.boundingBox())!.height)
      .toBeGreaterThan(shortHeight + 200);
    expect(
      await description.evaluate(
        (node) => node.scrollHeight <= node.clientHeight + 1,
      ),
    ).toBe(true);
    await description.fill("Short description");
    await expect
      .poll(async () => (await description.boundingBox())!.height)
      .toBeLessThan(shortHeight + 20);
    await description.fill(longDescription);
    await editProject
      .getByRole("button", { name: /^(Lưu thay đổi|Save changes)$/ })
      .click();
    await expect(editProject).toHaveCount(0);
    await page.reload();
    await page.locator(".project-header button").first().click();
    await expect(description).toHaveValue(longDescription);
    await page.setViewportSize({ width: 390, height: 1000 });
    await expect
      .poll(() =>
        description.evaluate(
          (node) => node.scrollHeight <= node.clientHeight + 1,
        ),
      )
      .toBe(true);
    await page.screenshot({
      path: testInfo.outputPath("growing-description-390.png"),
      animations: "disabled",
    });
    await page.keyboard.press("Escape");
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(`/workspaces/${wid}/projects/${pid}/tasks/${tid}`);
    await expect(page.locator(".task-detail-intro")).toBeVisible();
    await page.goto("/dashboard");
    await page.getByRole("button", { name: /^(Gần đây|Recent)$/ }).click();
    const recent = page.getByRole("dialog");
    await expect(
      recent.getByRole("link", { name: /Analytics task/ }),
    ).toBeVisible();
    await expect(
      recent.getByRole("link", { name: /Analytics project/ }),
    ).toBeVisible();
    await recent.getByRole("textbox").fill("Analytics task");
    await expect(recent.getByRole("link")).toHaveCount(1);
    await page.screenshot({
      path: testInfo.outputPath("recent-panel.png"),
      animations: "disabled",
    });
    await page.keyboard.press("Escape");
    await expect(recent).toHaveCount(0);

    await expect(analytics.locator("time").first()).toHaveText(
      new Intl.DateTimeFormat("vi", {
        dateStyle: "medium",
        timeZone: "Asia/Ho_Chi_Minh",
      }).format(due),
    );
    await analytics.locator('select[name="priority"]').selectOption("LOW");
    await analytics.locator('.analytics-filters button[type="submit"]').click();
    await expect(
      analytics
        .locator(".analytics-stats .stat")
        .filter({
          has: page.locator("span", { hasText: /^(Tasks|Công việc)$/ }),
        })
        .locator("strong"),
    ).toHaveText("0");
    await analytics.locator('select[name="priority"]').selectOption("HIGH");
    await analytics.locator('.analytics-filters button[type="submit"]').click();
    await expect(
      analytics
        .locator(".analytics-stats .stat")
        .filter({
          has: page.locator("span", { hasText: /^(Tasks|Công việc)$/ }),
        })
        .locator("strong"),
    ).toHaveText("1");
    await analytics.locator("details summary").first().click();
    await expect(analytics.locator("details table").first()).toBeVisible();
    const workload = analytics.locator(
      '[aria-label="Khối lượng nhóm"], [aria-label="Team workload"]',
    );
    await workload.getByRole("spinbutton").fill("2400");
    await workload
      .getByRole("button", { name: /^(Lưu năng lực|Save capacity)$/ })
      .click();
    await expect
      .poll(
        async () =>
          (
            await db.membership.findFirstOrThrow({
              where: { workspaceId: wid },
            })
          ).capacityMinutesPerWeek,
      )
      .toBe(2400);
    expect(
      (
        await context.request.get(
          `http://localhost:4100/api/workspaces/${wid}/workload`,
        )
      ).status(),
    ).toBe(401);
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 1000 });
      for (const locale of ["vi", "en"]) {
        if ((await page.locator("html").getAttribute("lang")) !== locale)
          await page
            .getByRole("button", { name: /^(Đổi ngôn ngữ|Change language)$/ })
            .click();
        await expect(
          analytics.getByRole("heading", {
            name:
              locale === "vi" ? "Tổng quan không gian" : "Workspace overview",
            exact: true,
          }),
        ).toBeVisible();
        for (const dark of [false, true]) {
          const active =
            (await page.locator("html").getAttribute("class"))?.includes(
              "dark",
            ) ?? false;
          if (active !== dark)
            await page
              .getByRole("button", {
                name: /Đổi giao diện|Change theme|Toggle theme/,
              })
              .click();
          expect(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth,
            ),
          ).toBe(true);
          await page.screenshot({
            path: testInfo.outputPath(
              `analytics-${width}-${locale}-${dark ? "dark" : "light"}.png`,
            ),
            fullPage: true,
          });
        }
      }
    }
    await page.goto(`/workspaces/${wid}/projects/${pid}/analytics`);
    await expect(page.locator(".analytics-stats")).toBeVisible();
    await expect(
      page
        .locator(".analytics-dashboard")
        .getByRole("link", { name: "Analytics project" }),
    ).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    if (wid) await db.workspace.deleteMany({ where: { id: wid } });
    await db.user.deleteMany({ where: { email } });
    await db.$disconnect();
  }
});
