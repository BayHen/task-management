import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const requireApi = createRequire(resolve("apps/api/package.json"));
const { PrismaClient } = requireApi("@prisma/client") as {
  PrismaClient: typeof import("../../apps/api/src/prisma.service").PrismaService;
};
const database =
  process.env.PHASE4_DATABASE_URL ??
  "postgresql://taskflow:taskflow_local_only@localhost:55432/taskflow_browser_test";
if (!new URL(database).pathname.endsWith("_test"))
  throw new Error("Dedicated browser test database required");

test("whole card dragging, direct completion, blocked status and persistent themes", async ({
  page,
  context,
}, testInfo) => {
  const db = new PrismaClient({ datasources: { db: { url: database } } });
  const email = `${randomUUID()}@example.test`;
  let wid = "";
  const rateLimited: string[] = [];
  page.on("response", (response) => {
    if (response.status() === 429)
      rateLimited.push(new URL(response.url()).pathname);
  });
  try {
    const registration = await context.request.post(
      "http://localhost:4100/api/auth/register",
      {
        headers: { Origin: "http://localhost:3100" },
        data: {
          email,
          password: "synthetic-kanban-password-12345",
          name: "Kanban QA",
          workspaceName: "Kanban QA",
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
    const memberships = await context.request.get(
      "http://localhost:4100/api/workspaces",
      { headers },
    );
    wid = ((await memberships.json()) as { workspace: { id: string } }[])[0]!
      .workspace.id;
    const base = `http://localhost:4100/api/workspaces/${wid}/projects`;
    const project = await context.request.post(base, {
      headers,
      data: { name: "Kanban project" },
    });
    expect(project.status()).toBe(201);
    const { id: pid } = (await project.json()) as { id: string };
    const created = await context.request.post(`${base}/${pid}/tasks`, {
      headers,
      data: { title: "Drag anywhere" },
    });
    expect(created.status()).toBe(201);
    const task = (await created.json()) as { id: string; version: number };
    const started = await context.request.post(
      `${base}/${pid}/tasks/${task.id}/transition`,
      { headers, data: { version: task.version, status: "IN_PROGRESS" } },
    );
    expect(started.status()).toBe(201);
    await page.goto("/dashboard");
    await expect(page.locator(".analytics-dashboard")).toBeVisible();
    await page
      .getByRole("button", { name: "Đổi giao diện", exact: true })
      .click();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await page.locator(`a[href="/workspaces/${wid}/projects"]`).first().click();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await page
      .locator(`a.core-list-item[href="/workspaces/${wid}/projects/${pid}"]`)
      .click();
    await page.getByRole("button", { name: "Kanban", exact: true }).click();
    const column = (name: string) =>
      page
        .locator(".kanban-column")
        .filter({ has: page.locator("h3", { hasText: name }) });
    const card = page
      .locator(".kanban-card:not([inert])")
      .filter({ hasText: "Drag anywhere" });
    async function drag(target: string, title = false) {
      await expect(card).toBeVisible();
      await expect(card.locator(".kanban-handle")).toBeEnabled();
      await card.scrollIntoViewIfNeeded();
      const from = await (
        title
          ? card.locator(".kanban-card-title > button").first()
          : card.locator(".kanban-card-meta")
      ).boundingBox();
      const to = await column(target).boundingBox();
      expect(from).toBeTruthy();
      expect(to).toBeTruthy();
      await page.mouse.move(from!.x + 15, from!.y + from!.height / 2);
      await page.mouse.down();
      await page.mouse.move(from!.x + 22, from!.y + from!.height / 2, {
        steps: 3,
      });
      await expect(card).toHaveAttribute("data-dragging", "true");
      await page.mouse.move(to!.x + to!.width / 2, to!.y + 120, { steps: 25 });
      await expect(column(target)).toHaveAttribute("data-over", "true");
      const response = page.waitForResponse(
        (r) =>
          r.url().endsWith(`/tasks/${task.id}/transition`) &&
          r.request().method() === "POST",
        { timeout: 15000 },
      );
      await page.mouse.up();
      const result = await response;
      expect(result.status()).toBe(201);
      await expect(
        column(target).locator(".kanban-card:not([inert])"),
      ).toContainText("Drag anywhere");
      await expect(card).not.toHaveAttribute("data-dnd-dropping", "");
      await expect(page.getByRole("dialog")).not.toBeVisible();
    }
    await drag("Bị chặn");
    await drag("Đang làm", true);
    await drag("Hoàn tất");
    await drag("Bị chặn", true);
    await drag("Cần làm");
    await drag("Hoàn tất");
    await drag("Đang duyệt");
    await drag("Cần làm");
    for (let i = 0; i < 15; i++) {
      await drag("Đang làm");
      await drag("Bị chặn", true);
      await drag("Hoàn tất");
      await drag("Cần làm");
    }
    expect(rateLimited).toEqual([]);
    await card.locator(".kanban-card-title > button").first().click();
    await expect(page.getByRole("dialog")).toBeVisible();
    const comments = page
      .getByRole("dialog")
      .locator("section[aria-labelledby=task-comments-title]");
    await expect(page.locator("#task-activity-title")).toHaveCount(0);
    await comments
      .getByRole("textbox", { name: "Bình luận", exact: true })
      .fill("Remove this comment completely");
    await comments
      .getByRole("button", { name: "Gửi bình luận", exact: true })
      .click();
    await expect(comments.locator(".task-comments-list li")).toHaveCount(1);
    page.once("dialog", (dialog) => dialog.accept());
    await comments
      .getByRole("button", { name: "Xóa bình luận", exact: true })
      .click();
    await expect(comments.locator(".task-comments-list li")).toHaveCount(0);
    await expect(comments.locator(".task-comments-heading > span")).toHaveText(
      "0",
    );
    await expect(
      comments.getByText("Bình luận đã xóa", { exact: true }),
    ).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).not.toBeVisible();
    for (const width of [1440, 1100, 390]) {
      await page.setViewportSize({ width, height: 1000 });
      for (const dark of [true, false]) {
        if (
          (await page.locator("html").getAttribute("class"))?.includes(
            "dark",
          ) !== dark
        )
          await page
            .getByRole("button", { name: "Đổi giao diện", exact: true })
            .click();
        await expect
          .poll(() =>
            page.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth,
            ),
          )
          .toBe(true);
        await page.screenshot({
          path: testInfo.outputPath(
            `kanban-${width}-${dark ? "dark" : "light"}.png`,
          ),
          fullPage: true,
        });
      }
    }
    await page.reload();
    await expect(page.locator("html")).not.toHaveClass(/dark/);
    await page.getByRole("button", { name: "Kanban", exact: true }).click();
    await card.locator(".kanban-card-title > button").first().click();
    await expect(comments.locator(".task-comments-heading > span")).toHaveText(
      "0",
    );
    await expect(comments.locator(".task-comments-list li")).toHaveCount(0);
    await expect(page.locator("#task-activity-title")).toHaveCount(0);
    expect(rateLimited).toEqual([]);
  } finally {
    if (wid) await db.workspace.deleteMany({ where: { id: wid } });
    await db.user.deleteMany({ where: { email } });
    await db.$disconnect();
  }
});
