import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { readFile } from "node:fs/promises";
const requireApi = createRequire(resolve("apps/api/package.json"));
const { PrismaClient } = requireApi("@prisma/client") as {
  PrismaClient: typeof import("../../apps/api/src/prisma.service").PrismaService;
};
const ExcelJS = requireApi(
  "exceljs",
) as typeof import("../../apps/api/node_modules/exceljs");
const database =
  process.env.PHASE4_DATABASE_URL ??
  "postgresql://taskflow:taskflow_local_only@localhost:55432/taskflow_browser_test";
if (!new URL(database).pathname.endsWith("_test"))
  throw new Error("Dedicated browser test database required");

test("report preview, filters, real CSV/XLSX, permissions and mobile layout", async ({
  page,
  context,
  playwright,
}, testInfo) => {
  const db = new PrismaClient({ datasources: { db: { url: database } } });
  const member = await playwright.request.newContext();
  const emails = [
    `report-${randomUUID()}@example.test`,
    `report-${randomUUID()}@example.test`,
  ];
  const workspaces: string[] = [];
  const api = "http://localhost:4100/api",
    origin = "http://localhost:3100";
  try {
    const ownerRegistration = await context.request.post(
      `${api}/auth/register`,
      {
        headers: { Origin: origin },
        data: {
          email: emails[0],
          password: "synthetic-report-password-12345",
          name: "Reports QA",
          workspaceName: "Reports QA",
        },
      },
    );
    expect(ownerRegistration.status()).toBe(201);
    const ownerToken = (
      (await ownerRegistration.json()) as { accessToken: string }
    ).accessToken;
    const memberRegistration = await member.post(`${api}/auth/register`, {
      headers: { Origin: origin },
      data: {
        email: emails[1],
        password: "synthetic-report-password-12345",
        name: "Reports member",
        workspaceName: "Other reports QA",
      },
    });
    expect(memberRegistration.status()).toBe(201);
    const memberToken = (
      (await memberRegistration.json()) as { accessToken: string }
    ).accessToken;
    const memberships = await db.membership.findMany({
      where: { user: { email: { in: emails } } },
      include: { user: true },
    });
    workspaces.push(...memberships.map((m) => m.workspaceId));
    const owner = memberships.find((m) => m.user.email === emails[0])!,
      other = memberships.find((m) => m.user.email === emails[1])!;
    const wid = owner.workspaceId;
    await db.membership.create({
      data: { workspaceId: wid, userId: other.userId, role: "MEMBER" },
    });
    const headers = { Origin: origin, Authorization: `Bearer ${ownerToken}` };
    for (const visibility of ["WORKSPACE", "PRIVATE"]) {
      const response = await context.request.post(
        `${api}/workspaces/${wid}/projects`,
        {
          headers,
          data: {
            name: visibility === "PRIVATE" ? "Dự án riêng tư" : "Dự án chung",
            visibility,
          },
        },
      );
      expect(response.status()).toBe(201);
      const pid = ((await response.json()) as { id: string }).id;
      const task = await context.request.post(
        `${api}/workspaces/${wid}/projects/${pid}/tasks`,
        {
          headers,
          data: {
            title: visibility === "PRIVATE" ? "=SUM(1,1)" : "Công việc có dấu",
            dueAt: new Date(Date.now() - 2 * 86400000).toISOString(),
            priority: "HIGH",
          },
        },
      );
      expect(task.status()).toBe(201);
    }
    expect(
      (
        await member.get(
          `${api}/workspaces/${wid}/reports/export/csv?kind=overview`,
        )
      ).status(),
    ).toBe(401);
    expect(
      (
        await member.get(
          `${api}/workspaces/${wid}/reports/export/xlsx?kind=workload`,
          { headers: { Authorization: `Bearer ${memberToken}` } },
        )
      ).status(),
    ).toBe(403);
    expect(
      (
        await member.get(
          `${api}/workspaces/${other.workspaceId}/reports/export/csv?kind=overview`,
          { headers: { Authorization: `Bearer ${ownerToken}` } },
        )
      ).status(),
    ).toBe(404);
    const scoped = await member.get(
      `${api}/workspaces/${wid}/reports?kind=overdue`,
      { headers: { Authorization: `Bearer ${memberToken}` } },
    );
    expect(scoped.status()).toBe(200);
    const visible = (await scoped.json()) as {
      total: number;
      rows: { title: string }[];
    };
    expect(visible.total).toBe(1);
    expect(visible.rows[0]!.title).toBe("Công việc có dấu");
    await page.goto(`/workspaces/${wid}/reports`);
    await expect(page.locator(".core-table")).toBeVisible();
    await page.locator('select[name="kind"]').selectOption("overdue");
    await page.locator('.analytics-filters button[type="submit"]').click();
    await expect(page.locator(".core-table tbody tr")).toHaveCount(2);
    for (const format of ["xlsx", "csv"]) {
      const waiting = page.waitForEvent("download");
      await page
        .getByRole("button", {
          name: new RegExp(`^(Xuất|Export) ${format.toUpperCase()}$`),
        })
        .click();
      const download = await waiting;
      const file = testInfo.outputPath(`report.${format}`);
      await download.saveAs(file);
      const bytes = await readFile(file);
      if (format === "csv") {
        const csv = bytes.toString("utf8");
        expect(csv.startsWith("\ufeff")).toBe(true);
        expect(csv).toContain("Công việc có dấu");
        expect(csv).toContain("'=SUM(1,1)");
      } else {
        const book = new ExcelJS.Workbook();
        await book.xlsx.load(Uint8Array.from(bytes).buffer);
        expect(book.getWorksheet(1)!.rowCount).toBe(3);
      }
    }
    await page.locator('select[name="priority"]').selectOption("LOW");
    await page.locator('.analytics-filters button[type="submit"]').click();
    await expect(
      page.getByText(/Không có dòng dữ liệu|No rows match/),
    ).toBeVisible();
    const scopedSearch = await member.get(
      `${api}/workspaces/${wid}/search?q=SUM`,
      { headers: { Authorization: `Bearer ${memberToken}` } },
    );
    expect(scopedSearch.status()).toBe(200);
    expect(await scopedSearch.json()).toEqual([]);
    expect(
      (
        await member.get(
          `${api}/workspaces/${other.workspaceId}/search?q=cong`,
          { headers: { Authorization: `Bearer ${ownerToken}` } },
        )
      ).status(),
    ).toBe(404);
    await page.keyboard.press("Control+k");
    const dialog = page.getByRole("dialog", {
      name: /Tìm trong không gian|Search workspace/,
    });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("textbox").fill("cong viec");
    await expect(dialog.locator(".command-result")).toHaveCount(1);
    await expect(dialog.locator("mark")).toHaveText("Công việc");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/tasks\/[a-f0-9-]+$/);
    await page.keyboard.press("Control+k");
    await expect(
      page.getByRole("dialog", {
        name: /Tìm trong không gian|Search workspace/,
      }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.setViewportSize({ width: 390, height: 900 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
    ).toBe(true);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await db.membership.create({
      data: {
        workspaceId: other.workspaceId,
        userId: owner.userId,
        role: "MEMBER",
      },
    });
    await page.goto(`/workspaces/${wid}/reports`);
    await expect(page.locator(".core-table")).toBeVisible();
    await page.route(`**/api/workspaces/${wid}/search?**`, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      await route.continue();
    });
    await page.keyboard.press("Control+k");
    await expect(page.getByRole("dialog")).toBeVisible();
    const pending = page.waitForRequest((request) =>
      request.url().includes(`/workspaces/${wid}/search?`),
    );
    await page.getByRole("dialog").getByRole("textbox").fill("cong viec");
    await pending;
    await page.keyboard.press("Escape");
    await page
      .locator(".workspace-picker select")
      .selectOption(other.workspaceId);
    const { slug: otherSlug } = await db.workspace.findUniqueOrThrow({
      where: { id: other.workspaceId },
    });
    await expect(page).toHaveURL(`/w/${otherSlug}/settings`);
    await page.locator(`a[href="/w/${otherSlug}/reports"]`).first().click();
    await expect(page.locator(".core-table tbody tr")).toHaveCount(1);
    await page.keyboard.press("Control+k");
    await page.getByRole("dialog").getByRole("textbox").fill("cong viec");
    await expect(
      page.getByRole("dialog").getByText(/Không có kết quả|No results/),
    ).toBeVisible();
    await expect(
      page.getByRole("dialog").locator(".command-result"),
    ).toHaveCount(0);
  } finally {
    await db.workspace.deleteMany({ where: { id: { in: workspaces } } });
    await db.user.deleteMany({ where: { email: { in: emails } } });
    await member.dispose();
    await db.$disconnect();
  }
});
