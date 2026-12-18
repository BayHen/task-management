import { test, expect, type APIRequestContext } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const requireApi = createRequire(resolve("apps/api/package.json"));
const { PrismaClient } = requireApi("@prisma/client") as {
  PrismaClient: typeof import("../../apps/api/src/prisma.service").PrismaService;
};
const { hash } = requireApi("argon2") as {
  hash: (value: string) => Promise<string>;
};
const database =
  process.env.PHASE4_DATABASE_URL ??
  "postgresql://taskflow:taskflow_local_only@localhost:55432/taskflow_browser_test";
if (!new URL(database).pathname.endsWith("_test"))
  throw new Error("Dedicated browser test database required");
const api = "http://localhost:4100/api";
type Task = { id: string; version: number; status: string; title: string };

const password = "synthetic-conflict-password-12345";

async function signIn(request: APIRequestContext, email: string) {
  const response = await request.post(`${api}/auth/login`, {
    headers: { Origin: "http://localhost:3100" },
    data: { email, password },
  });
  expect(response.status()).toBe(200);
  const { accessToken } = (await response.json()) as { accessToken: string };
  return {
    Origin: "http://localhost:3100",
    Authorization: `Bearer ${accessToken}`,
  };
}

test("a concurrent change is reported and never silently overwritten", async ({
  page,
  context,
  playwright,
}) => {
  test.setTimeout(120000);
  const db = new PrismaClient({ datasources: { db: { url: database } } });
  const other = await playwright.request.newContext();
  const emails = [
    `${randomUUID()}@example.test`,
    `${randomUUID()}@example.test`,
  ];
  try {
    // Accounts are seeded directly: the registration limit is shared by the suite.
    const passwordHash = await hash(password);
    const [owner, colleague] = await Promise.all(
      emails.map((email) =>
        db.user.create({ data: { email, name: "Conflict QA", passwordHash } }),
      ),
    );
    const { id: wid } = await db.workspace.create({
      data: {
        name: "Conflict QA",
        memberships: {
          create: [
            { userId: owner!.id, role: "OWNER" },
            { userId: colleague!.id, role: "MANAGER" },
          ],
        },
      },
    });
    const headers = await signIn(context.request, emails[0]!);
    const otherHeaders = await signIn(other, emails[1]!);
    const projects = `${api}/workspaces/${wid}/projects`;
    const project = await context.request.post(projects, {
      headers,
      data: { name: "Conflict project" },
    });
    expect(project.status()).toBe(201);
    const { id: pid } = (await project.json()) as { id: string };
    const created = await context.request.post(`${projects}/${pid}/tasks`, {
      headers,
      data: { title: "Contested task" },
    });
    expect(created.status()).toBe(201);
    const { id: tid } = (await created.json()) as Task;
    const taskUrl = `${projects}/${pid}/tasks/${tid}`;
    const read = async () =>
      (await (
        await other.get(taskUrl, { headers: otherHeaders })
      ).json()) as Task;
    const transition = async (status: string) => {
      const { version } = await read();
      const response = await other.post(`${taskUrl}/transition`, {
        headers: otherHeaders,
        data: { version, status },
      });
      expect(response.status()).toBe(201);
    };
    await transition("IN_REVIEW");

    // 1. The colleague moves the card while it is being dragged.
    await page.goto(`/workspaces/${wid}/projects/${pid}?view=board`);
    const column = (name: string) =>
      page
        .locator(".kanban-column")
        .filter({ has: page.locator("h3", { hasText: name }) });
    const card = page
      .locator(".kanban-card:not([inert])")
      .filter({ hasText: "Contested task" });
    await expect(column("Đang duyệt").locator(card)).toBeVisible();
    await expect(page.locator(".realtime-status")).toHaveText("Đang đồng bộ");
    const from = (await card.locator(".kanban-card-meta").boundingBox())!;
    const to = (await column("Bị chặn").boundingBox())!;
    await page.mouse.move(from.x + 15, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + 35, from.y + from.height / 2);
    await expect(card).toHaveAttribute("data-dragging", "true");
    const refreshed = page.waitForResponse(
      (response) =>
        response.url().includes(`/projects/${pid}/tasks?`) && response.ok(),
      { timeout: 20000 },
    );
    await transition("IN_PROGRESS");
    await refreshed;
    await page.waitForTimeout(500);
    await page.mouse.move(to.x + to.width / 2, to.y + 120, { steps: 25 });
    const rejected = page.waitForResponse((response) =>
      response.url().endsWith(`/tasks/${tid}/transition`),
    );
    await page.mouse.up();
    expect((await rejected).status()).toBe(409);
    await expect(
      page.getByRole("alert").filter({ hasText: "Đang làm" }),
    ).toBeVisible();
    await expect(column("Đang làm").locator(card)).toBeVisible();
    expect((await read()).status).toBe("IN_PROGRESS");

    // 2. Typed values survive the colleague's change and need a second save.
    await page.goto(`/workspaces/${wid}/projects/${pid}/tasks/${tid}`);
    const properties = page.locator(".task-properties-form");
    await expect(page.locator(".realtime-status")).toHaveText("Đang đồng bộ");
    await properties.locator('select[name="priority"]').selectOption("URGENT");
    await transition("BLOCKED");
    await expect(properties.getByRole("status")).toContainText("Bị chặn", {
      timeout: 20000,
    });
    await expect(properties.locator('select[name="priority"]')).toHaveValue(
      "URGENT",
    );
    const save = properties.getByRole("button", {
      name: "Lưu thay đổi",
      exact: true,
    });
    const patched = () =>
      page.waitForResponse(
        (response) =>
          response.url().endsWith(`/tasks/${tid}`) &&
          response.request().method() === "PATCH",
      );
    let response = patched();
    await save.click();
    expect((await response).status()).toBe(409);
    await expect(
      page.getByRole("alert").filter({ hasText: "Bị chặn" }),
    ).toBeVisible();
    await expect(properties.locator('select[name="priority"]')).toHaveValue(
      "URGENT",
    );
    response = patched();
    await save.click();
    expect((await response).status()).toBe(200);
    expect(await read()).toMatchObject({
      status: "BLOCKED",
      priority: "URGENT",
    });

    // 3. The title editor keeps its text and can be saved again deliberately.
    await page
      .getByRole("button", { name: "Chỉnh sửa", exact: true })
      .first()
      .click();
    const editor = page.locator(".task-content-editor");
    await editor.locator('input[name="title"]').fill("My title");
    await transition("IN_REVIEW");
    response = patched();
    await editor
      .getByRole("button", { name: "Lưu thay đổi", exact: true })
      .click();
    expect((await response).status()).toBe(409);
    await expect(editor.locator('input[name="title"]')).toHaveValue("My title");
    response = patched();
    await editor
      .getByRole("button", { name: "Lưu thay đổi", exact: true })
      .click();
    expect((await response).status()).toBe(200);
    expect(await read()).toMatchObject({
      status: "IN_REVIEW",
      title: "My title",
    });

    // 4. A row edited inline stays open when the change moves it off the list.
    const { version } = await read();
    const scheduled = await other.patch(taskUrl, {
      headers: otherHeaders,
      data: { version, dueAt: "2030-01-10T16:59:59.999Z" },
    });
    expect(scheduled.status()).toBe(200);
    await page.goto(`/workspaces/${wid}/projects/${pid}?view=list`);
    await expect(page.locator(".realtime-status")).toHaveText("Đang đồng bộ");
    await page
      .getByRole("combobox", { name: "Trạng thái", exact: true })
      .first()
      .selectOption("IN_REVIEW");
    const row = page.locator(".task-sheet tbody tr");
    await expect(row).toHaveCount(1);
    await row.getByRole("button", { name: /^Chỉnh sửa: Hạn chót/ }).click();
    await row.locator('input[name="value"]').fill("2030-02-20");
    await transition("BLOCKED");
    const inline = row.getByRole("button", { name: "Lưu thay đổi" });
    await page.waitForTimeout(3500);
    await expect(row.locator('input[name="value"]')).toHaveValue("2030-02-20");
    response = patched();
    await inline.click();
    expect((await response).status()).toBe(409);
    await expect(
      page.getByRole("alert").filter({ hasText: "Bị chặn" }),
    ).toBeVisible();
    await expect(row.locator('input[name="value"]')).toHaveValue("2030-02-20");
    response = patched();
    await inline.click();
    expect((await response).status()).toBe(200);
    await expect(row).toHaveCount(0);

    // 5. A bulk edit keeps its rows and names the changed task.
    await page.goto(`/workspaces/${wid}/projects/${pid}?view=list`);
    await expect(page.locator(".realtime-status")).toHaveText("Đang đồng bộ");
    await page
      .getByRole("combobox", { name: "Trạng thái", exact: true })
      .first()
      .selectOption("BLOCKED");
    await row.getByRole("checkbox").check();
    await page.getByRole("button", { name: /\(1\)$/ }).click();
    const dialog = page.getByRole("dialog");
    await dialog.locator('select[name="priority"]').selectOption("LOW");
    await transition("IN_PROGRESS");
    await page.waitForTimeout(3500);
    const bulk = () =>
      page.waitForResponse((r) => r.url().endsWith("/tasks/bulk"));
    response = bulk();
    await dialog.getByRole("button", { name: "Lưu thay đổi" }).click();
    expect((await response).status()).toBe(409);
    await expect(dialog.getByRole("alert")).toContainText("My title");
    await expect(dialog.locator('select[name="priority"]')).toHaveValue("LOW");
    response = bulk();
    await dialog.getByRole("button", { name: "Lưu thay đổi" }).click();
    expect((await response).ok()).toBe(true);
    expect(await read()).toMatchObject({
      status: "IN_PROGRESS",
      priority: "LOW",
    });

    // 6. A schedule saved by the colleague is not overwritten unseen.
    await page.goto(`/workspaces/${wid}/projects/${pid}/tasks/${tid}`);
    const recurrence = page.locator(".task-recurrence");
    await recurrence.getByRole("button", { name: /lặp/i }).first().click();
    await recurrence.locator('input[name="interval"]').fill("3");
    const rule = {
      unit: "WEEKLY",
      interval: 2,
      timezone: "Asia/Ho_Chi_Minh",
      anchorDate: "2030-01-01",
      endDate: null,
    };
    const configured = await other.put(`${taskUrl}/recurrence`, {
      headers: otherHeaders,
      data: { ...rule, version: (await read()).version },
    });
    expect(configured.status()).toBe(200);
    const scheduledAgain = () =>
      page.waitForResponse(
        (r) =>
          r.url().endsWith("/recurrence") && r.request().method() === "PUT",
      );
    response = scheduledAgain();
    await recurrence.getByRole("button", { name: "Lưu thay đổi" }).click();
    expect((await response).status()).toBe(409);
    await expect(recurrence.locator('input[name="interval"]')).toHaveValue("3");
    response = scheduledAgain();
    await recurrence.getByRole("button", { name: "Lưu thay đổi" }).click();
    expect((await response).status()).toBe(200);
  } finally {
    await other.dispose();
    const users = await db.user.findMany({
      where: { email: { in: emails } },
      select: { id: true, memberships: { select: { workspaceId: true } } },
    });
    await db.workspace.deleteMany({
      where: {
        id: {
          in: users.flatMap((user) =>
            user.memberships.map((row) => row.workspaceId),
          ),
        },
      },
    });
    await db.user.deleteMany({
      where: { id: { in: users.map((user) => user.id) } },
    });
    await db.$disconnect();
  }
});
