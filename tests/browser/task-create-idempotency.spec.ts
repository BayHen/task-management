import { test, expect, type Page, type Route } from "@playwright/test";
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
  throw new Error("Dedicated test database required");

const api = "http://localhost:4100/api";
const origin = { Origin: "http://localhost:3100" };

async function openCreate(page: Page, wid: string, pid: string) {
  await page.goto(`/workspaces/${wid}/projects/${pid}?view=board`);
  await page.locator(".shell-create").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.locator("select").first()).toHaveValue(pid);
  return dialog;
}

test("task creation sends one keyed request and retries with the same key", async ({
  page,
  context,
}) => {
  test.setTimeout(120000);
  const db = new PrismaClient({ datasources: { db: { url: database } } });
  const email = `${randomUUID()}@example.test`;
  let wid = "";
  try {
    await context.addInitScript(() =>
      localStorage.setItem(
        "taskflow-preferences",
        JSON.stringify({
          state: { locale: "en", dark: false, collapsed: false },
          version: 0,
        }),
      ),
    );
    const registered = await context.request.post(`${api}/auth/register`, {
      headers: origin,
      data: {
        email,
        password: "idempotency-browser-password-12345",
        name: "Idempotency QA",
        workspaceName: "Idempotency QA",
      },
    });
    expect(registered.status()).toBe(201);
    const { accessToken } = (await registered.json()) as {
      accessToken: string;
    };
    const headers = { ...origin, Authorization: `Bearer ${accessToken}` };
    wid = (
      (await (
        await context.request.get(`${api}/workspaces`, { headers })
      ).json()) as { workspace: { id: string } }[]
    )[0]!.workspace.id;
    const project = await context.request.post(
      `${api}/workspaces/${wid}/projects`,
      { headers, data: { name: "Idempotency project" } },
    );
    expect(project.status()).toBe(201);
    const { id: pid } = (await project.json()) as { id: string };
    const tasksUrl = `**/api/workspaces/${wid}/projects/${pid}/tasks`;

    // 1. Double submit while the first request is in flight: one request only.
    const keys: (string | undefined)[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const held = async (route: Route) => {
      if (route.request().method() !== "POST") return route.continue();
      keys.push(route.request().headers()["idempotency-key"]);
      await gate;
      await route.continue();
    };
    await page.route(tasksUrl, held);
    let dialog = await openCreate(page, wid, pid);
    await dialog
      .getByRole("textbox", { name: "Title", exact: true })
      .fill("Double submit task");
    const submit = dialog.getByRole("button", {
      name: "New task",
      exact: true,
    });
    await submit.dblclick();
    await expect.poll(() => keys.length).toBe(1);
    release();
    await expect(page.locator(".task-detail-intro h2")).toHaveText(
      "Double submit task",
    );
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatch(/^[0-9a-f-]{36}$/);
    await page.unroute(tasksUrl, held);

    // 2. The server commits but the response is lost: the retry reuses the key.
    const retryKeys: (string | undefined)[] = [];
    const lossy = async (route: Route) => {
      if (route.request().method() !== "POST") return route.continue();
      retryKeys.push(route.request().headers()["idempotency-key"]);
      if (retryKeys.length === 1) {
        const response = await route.fetch();
        expect(response.status()).toBe(201);
        return route.abort("failed");
      }
      return route.continue();
    };
    await page.route(tasksUrl, lossy);
    dialog = await openCreate(page, wid, pid);
    await dialog
      .getByRole("textbox", { name: "Title", exact: true })
      .fill("Lost response task");
    await dialog.getByRole("button", { name: "New task", exact: true }).click();
    await expect(dialog.getByRole("alert")).toBeVisible();
    await dialog.getByRole("button", { name: "New task", exact: true }).click();
    await expect(page.locator(".task-detail-intro h2")).toHaveText(
      "Lost response task",
    );
    expect(retryKeys).toHaveLength(2);
    expect(retryKeys[1]).toBe(retryKeys[0]);
    expect(retryKeys[0]).not.toBe(keys[0]);
    expect(
      await db.task.count({
        where: {
          workspaceId: wid,
          title: { in: ["Double submit task", "Lost response task"] },
        },
      }),
    ).toBe(2);
    await page.unroute(tasksUrl, lossy);

    // A throttled retry cannot rule out a commit on the first attempt.
    const attempts: (string | undefined)[] = [];
    await page.route(tasksUrl, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      attempts.push(route.request().headers()["idempotency-key"]);
      if (attempts.length === 1) {
        expect((await route.fetch()).status()).toBe(201);
        return route.abort("failed");
      }
      if (attempts.length === 2)
        return route.fulfill({
          status: 429,
          headers: {
            "Access-Control-Allow-Origin": origin.Origin,
            "Access-Control-Allow-Credentials": "true",
          },
          json: {},
        });
      return route.continue();
    });
    dialog = await openCreate(page, wid, pid);
    const title = "Throttled retry";
    await dialog
      .getByRole("textbox", { name: "Title", exact: true })
      .fill(title);
    const retry = dialog.getByRole("button", { name: "New task", exact: true });
    for (let i = 1; i <= 2; i++) {
      await retry.click();
      await expect.poll(() => attempts.length).toBe(i);
      await expect(retry).toBeEnabled();
      await expect(dialog.getByRole("alert")).toBeVisible();
    }
    await retry.click();
    await expect(page.locator(".task-detail-intro h2")).toHaveText(title);
    expect(await db.task.count({ where: { workspaceId: wid, title } })).toBe(1);
    expect(attempts).toEqual([attempts[0], attempts[0], attempts[0]]);
  } finally {
    if (wid) await db.workspace.deleteMany({ where: { id: wid } });
    await db.user.deleteMany({ where: { email } });
    await db.$disconnect();
  }
});
