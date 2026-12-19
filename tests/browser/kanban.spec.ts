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
  test.setTimeout(180000);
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
    const { slug: ws } = await db.workspace.findUniqueOrThrow({
      where: { id: wid },
    });
    const { slug: ps } = await db.project.findUniqueOrThrow({
      where: { id: pid },
    });
    await page.locator(`a[href="/w/${ws}/projects"]`).first().click();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await page.locator(`a.core-list-item[href="/w/${ws}/p/${ps}"]`).click();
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
      await page.mouse.move(from!.x + 35, from!.y + from!.height / 2);
      await expect(card).toHaveAttribute("data-dragging", "true");
      expect(
        await page.evaluate(() => window.getSelection()?.toString() ?? ""),
      ).toBe("");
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
    await card.locator(".kanban-card-meta").click();
    await expect(page.getByRole("dialog")).toBeVisible();
    const details = page.getByRole("dialog").locator(".advanced-task-details");
    await expect(details).toBeVisible();
    await expect(
      details.getByRole("heading", {
        name: /Công việc con|Danh sách kiểm tra|Phụ thuộc/,
      }),
    ).toHaveCount(0);
    await expect(
      details.getByRole("button", {
        name: /Thêm công việc con|Thêm danh sách kiểm tra|Thêm phụ thuộc/,
      }),
    ).toHaveCount(0);
    await expect(details.locator(".task-relation-editor")).toHaveCount(0);
    const taskDialog = page.getByRole("dialog", {
      name: "Công việc",
      exact: true,
    });
    const mainBounds = await taskDialog
      .locator(".task-detail-main")
      .boundingBox();
    const sidebarBounds = await taskDialog
      .locator(".task-detail-sidebar")
      .boundingBox();
    expect(sidebarBounds!.x).toBeGreaterThan(mainBounds!.x + mainBounds!.width);
    await expect(
      taskDialog.getByText("Quyền của bạn", { exact: true }),
    ).toBeVisible();
    await taskDialog
      .getByRole("button", { name: "Chỉnh sửa mô tả", exact: true })
      .click();
    const editor = taskDialog.locator(".task-content-editor");
    await editor
      .getByRole("textbox", { name: "Mô tả", exact: true })
      .fill("Acceptance criteria\n- Editable content\n- Confirm deletion");
    await editor
      .getByRole("button", { name: "Lưu thay đổi", exact: true })
      .click();
    await expect(editor).toHaveCount(0);
    await expect
      .poll(
        async () =>
          (await db.task.findUniqueOrThrow({ where: { id: task.id } }))
            .description,
      )
      .toContain("Editable content");
    const properties = taskDialog.locator(".task-properties-form");
    await properties
      .getByRole("combobox", { name: "Ưu tiên", exact: true })
      .selectOption("HIGH");
    await properties
      .getByRole("button", { name: "Lưu thay đổi", exact: true })
      .click();
    await expect
      .poll(
        async () =>
          (await db.task.findUniqueOrThrow({ where: { id: task.id } }))
            .priority,
      )
      .toBe("HIGH");
    await page.screenshot({
      path: testInfo.outputPath("task-detail-two-columns.png"),
      fullPage: true,
    });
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
    const discussion = taskDialog.locator(".task-discussion");
    const composer = comments.getByRole("textbox", {
      name: "Bình luận",
      exact: true,
    });
    await composer.fill("Draft survives tab changes");
    await discussion.getByRole("tab", { name: "Lịch sử", exact: true }).click();
    await expect(discussion.locator("#task-activity-title")).toBeVisible();
    await expect(
      discussion.locator(".task-history .task-comments-list"),
    ).toContainText("đã bình luận");
    await expect(composer).not.toBeVisible();
    await discussion
      .getByRole("tab", { name: "Bình luận", exact: true })
      .click();
    await expect(composer).toHaveValue("Draft survives tab changes");
    await discussion
      .getByRole("tab", { name: "Bình luận", exact: true })
      .focus();
    await page.keyboard.press("ArrowLeft");
    await expect(
      discussion.getByRole("tab", { name: "Tất cả", exact: true }),
    ).toHaveAttribute("aria-selected", "true");
    await expect(composer).toBeVisible();
    await expect(discussion.locator(".task-history")).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath("task-activity-all.png"),
      fullPage: true,
    });
    await discussion
      .getByRole("tab", { name: "Bình luận", exact: true })
      .click();
    await composer.fill("");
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
    await taskDialog.getByRole("button", { name: "Đóng", exact: true }).click();
    const deleteButton = card.getByRole("button", {
      name: "Đưa vào thùng rác: Drag anywhere",
      exact: true,
    });
    await card.hover();
    await deleteButton.click();
    const confirmation = page.getByRole("dialog", {
      name: "Xác nhận",
      exact: true,
    });
    await expect(confirmation).toBeVisible();
    expect(
      (await db.task.findUniqueOrThrow({ where: { id: task.id } })).deletedAt,
    ).toBeNull();
    await confirmation
      .getByRole("button", { name: "Hủy", exact: true })
      .click();
    await expect(card).toBeVisible();
    await deleteButton.click();
    await confirmation
      .getByRole("button", { name: "Xác nhận", exact: true })
      .click();
    await expect(card).toHaveCount(0);
    await expect
      .poll(
        async () =>
          (await db.task.findUniqueOrThrow({ where: { id: task.id } }))
            .deletedAt,
      )
      .not.toBeNull();
  } finally {
    if (wid) await db.workspace.deleteMany({ where: { id: wid } });
    await db.user.deleteMany({ where: { email } });
    await db.$disconnect();
  }
});

test("completed tasks retire from Kanban after seven days but remain struck through in the list", async ({
  page,
  context,
}, testInfo) => {
  const db = new PrismaClient({ datasources: { db: { url: database } } });
  const email = `retention-${randomUUID()}@example.test`;
  let wid = "";
  await page.addInitScript(() =>
    localStorage.setItem(
      "taskflow-preferences",
      JSON.stringify({
        state: { locale: "en", dark: false, theme: "light", collapsed: false },
        version: 0,
      }),
    ),
  );
  try {
    const registration = await context.request.post(
      "http://localhost:4100/api/auth/register",
      {
        headers: { Origin: "http://localhost:3100" },
        data: {
          email,
          password: "retention-browser-password-123",
          name: "Retention QA",
          workspaceName: "Retention QA",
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
    const root = `http://localhost:4100/api/workspaces/${wid}/projects`;
    const created = await context.request.post(root, {
      headers,
      data: { name: "Retention project" },
    });
    expect(created.status()).toBe(201);
    const { id: pid } = (await created.json()) as { id: string };
    const tasks: { id: string; version: number }[] = [];
    for (const title of [
      "Completed last week",
      "Completed today",
      "Active task",
    ]) {
      const response = await context.request.post(`${root}/${pid}/tasks`, {
        headers,
        data: { title },
      });
      expect(response.status()).toBe(201);
      tasks.push((await response.json()) as { id: string; version: number });
    }
    for (const task of tasks.slice(0, 2)) {
      expect(
        (
          await context.request.post(
            `${root}/${pid}/tasks/${task.id}/transition`,
            { headers, data: { version: task.version, status: "DONE" } },
          )
        ).status(),
      ).toBe(201);
    }
    await db.task.update({
      where: { id: tasks[0]!.id },
      data: { completedAt: new Date(Date.now() - 8 * 86400000) },
    });
    const path = `/workspaces/${wid}/projects/${pid}`;
    await page.clock.install();
    await page.goto(`${path}?view=board`);
    const card = (title: string) =>
      page.locator(".kanban-card:not([inert])").filter({ hasText: title });
    await expect(card("Completed today")).toBeVisible();
    await expect(card("Completed last week")).toHaveCount(0);
    await expect(card("Active task")).toBeVisible();
    await page.goto(`${path}?view=list`);
    const oldTitle = page
      .locator(".task-title")
      .filter({ hasText: "Completed last week" });
    await expect(oldTitle.locator("s")).toHaveText("Completed last week");
    await expect(
      page
        .locator(".task-title")
        .filter({ hasText: "Completed today" })
        .locator("s"),
    ).toHaveCount(0);
    await page.screenshot({
      path: testInfo.outputPath("retired-task-list.png"),
      fullPage: true,
    });
    await page.goto(`${path}?view=board`);
    await expect(card("Completed today")).toBeVisible();
    await db.task.update({
      where: { id: tasks[1]!.id },
      data: { completedAt: new Date(Date.now() - 8 * 86400000) },
    });
    await page.clock.fastForward(60001);
    await expect(card("Completed today")).toHaveCount(0);
    const old = await db.task.findUniqueOrThrow({
      where: { id: tasks[0]!.id },
    });
    expect(
      (
        await context.request.post(
          `${root}/${pid}/tasks/${old.id}/transition`,
          { headers, data: { version: old.version, status: "TODO" } },
        )
      ).status(),
    ).toBe(201);
    await page.reload();
    await expect(card("Completed last week")).toBeVisible();
    await page.goto(`${path}?view=list`);
    await expect(oldTitle).toBeVisible();
    await expect(oldTitle.locator("s")).toHaveCount(0);
    expect(await db.task.count({ where: { projectId: pid } })).toBe(3);
  } finally {
    if (wid) await db.workspace.deleteMany({ where: { id: wid } });
    await db.user.deleteMany({ where: { email } });
    await db.$disconnect();
  }
});
