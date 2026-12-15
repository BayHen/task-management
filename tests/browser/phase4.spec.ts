import {
  test,
  expect,
  type BrowserContext,
  type Page,
  type APIRequestContext,
} from "@playwright/test";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const requireApi = createRequire(resolve("apps/api/package.json"));
const { PrismaClient } = requireApi("@prisma/client") as {
  PrismaClient: typeof import("../../apps/api/src/prisma.service").PrismaService;
};
const { Queue } = requireApi(
  "bullmq",
) as typeof import("../../apps/api/node_modules/bullmq");
const database =
  process.env.PHASE4_DATABASE_URL ??
  "postgresql://taskflow:taskflow_local_only@localhost:55432/taskflow_browser_test";
if (!new URL(database).pathname.endsWith("_test"))
  throw new Error("Dedicated browser test database required");
const db = new PrismaClient({ datasources: { db: { url: database } } });
const origin = "http://localhost:3100",
  api = "http://localhost:4100/api";
const password = "synthetic-browser-password-12345";
const users: string[] = [],
  workspaces: string[] = [];
const errors: string[] = [];
let owner: Page,
  member: Page,
  ownerContext: BrowserContext,
  memberContext: BrowserContext;
let ownerToken: string, memberToken: string, outsiderToken: string;
let wid: string, pid: string, tid: string, taskPath: string;
let memberId: string;
let request: APIRequestContext;

async function call(
  path: string,
  token: string,
  data?: unknown,
  method = data === undefined ? "GET" : "POST",
) {
  const response = await request.fetch(api + path, {
    method,
    headers: { Origin: origin, Authorization: `Bearer ${token}` },
    ...(data === undefined ? {} : { data }),
  });
  expect(
    response.ok(),
    `${method} ${path}: ${response.status()} ${await response.text()}`,
  ).toBe(true);
  return response;
}
async function register(name: string) {
  const email = `browser-${randomUUID()}@example.test`;
  const response = await call("/auth/register", "", {
    name,
    email,
    password,
    workspaceName: "Browser QA",
  });
  const { accessToken } = (await response.json()) as { accessToken: string };
  const user = await db.user.findUniqueOrThrow({ where: { email } });
  const membership = await db.membership.findFirstOrThrow({
    where: { userId: user.id },
  });
  users.push(user.id);
  workspaces.push(membership.workspaceId);
  return { email, token: accessToken, id: user.id };
}
function monitor(page: Page) {
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    // A signed-out guest page probes the refresh cookie, so that 401 is expected.
    const guestProbe =
      message.location().url.endsWith("/auth/refresh") &&
      message.text().includes("401");
    if (message.type() === "error" && !guestProbe)
      errors.push(`console: ${message.text()}`);
  });
  page.on("requestfailed", (request) => {
    if (request.failure()?.errorText !== "net::ERR_ABORTED")
      errors.push(
        `network: ${request.method()} ${request.url()} ${request.failure()?.errorText}`,
      );
  });
  page.on("response", (response) => {
    if (
      response.status() >= 400 &&
      response.url().startsWith(api) &&
      !(response.status() === 401 && response.url().endsWith("/auth/refresh"))
    )
      errors.push(`http: ${response.status()} ${response.url()}`);
  });
}
async function login(page: Page, email: string) {
  monitor(page);
  await page.goto("/login");
  await page.locator("#email").fill(email);
  await page.locator("#password").fill(password);
  await page.locator("button.auth-submit").click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await page.goto(taskPath);
  await expect(
    page.getByRole("textbox", { name: "Bình luận", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Đổi ngôn ngữ", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(page.getByText("Live", { exact: true })).toBeVisible();
}
async function english(page: Page) {
  if ((await page.locator("html").getAttribute("lang")) !== "en")
    await page
      .getByRole("button", { name: "Đổi ngôn ngữ", exact: true })
      .click();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
}

test.describe.serial("Phase 4 real Chromium", () => {
  test.beforeAll(async ({ browser, playwright }) => {
    request = await playwright.request.newContext();
    const a = await register("Owner QA"),
      b = await register("Member QA"),
      c = await register("Outsider QA");
    ownerToken = a.token;
    memberToken = b.token;
    outsiderToken = c.token;
    memberId = b.id;
    wid = workspaces[0]!;
    await db.membership.create({
      data: { workspaceId: wid, userId: b.id, role: "MEMBER" },
    });
    const project = (await (
      await call(`/workspaces/${wid}/projects`, ownerToken, {
        name: "Phase 4 browser QA",
        visibility: "PRIVATE",
      })
    ).json()) as { id: string; version: number };
    pid = project.id;
    await call(`/workspaces/${wid}/projects/${pid}/members`, ownerToken, {
      userId: b.id,
      version: project.version,
    });
    const task = (await (
      await call(`/workspaces/${wid}/projects/${pid}/tasks`, ownerToken, {
        title: "Browser collaboration task",
        assigneeIds: [b.id],
        dueAt: new Date(Date.now() + 3600000).toISOString(),
      })
    ).json()) as { id: string };
    tid = task.id;
    taskPath = `/workspaces/${wid}/projects/${pid}/tasks/${tid}`;
    ownerContext = await browser.newContext({
      baseURL: origin,
      viewport: { width: 1440, height: 1000 },
    });
    memberContext = await browser.newContext({
      baseURL: origin,
      viewport: { width: 1440, height: 1000 },
    });
    owner = await ownerContext.newPage();
    member = await memberContext.newPage();
    await login(owner, a.email);
    await login(member, b.email);
  });
  test.afterAll(async () => {
    await writeFile(
      ".test-build/browser-diagnostics.json",
      JSON.stringify({ errors }, null, 2),
    );
    await ownerContext?.close();
    await memberContext?.close();
    for (const id of workspaces)
      await db.workspace.deleteMany({ where: { id } });
    for (const id of users) await db.user.deleteMany({ where: { id } });
    await db.$disconnect();
    await request?.dispose();
  });
  test.afterEach(() => expect(errors).toEqual([]));

  test("comments, replies, mentions, two-session realtime and reload without task history", async () => {
    await owner
      .getByRole("textbox", { name: "Comments", exact: true })
      .fill("Browser comment @Mem");
    await owner
      .getByRole("button", { name: "@Member QA", exact: true })
      .click();
    await owner
      .getByRole("button", { name: "Post comment", exact: true })
      .click();
    await expect(
      member
        .locator(".task-comments-list")
        .getByText("Browser comment @Member QA", { exact: true }),
    ).toBeVisible();
    await member.getByRole("button", { name: "Reply", exact: true }).click();
    await member
      .getByRole("textbox", { name: "Comments", exact: true })
      .fill("Browser reply persisted");
    await member
      .getByRole("button", { name: "Post comment", exact: true })
      .click();
    await expect(
      owner.getByText("Browser reply persisted", { exact: true }),
    ).toBeVisible();
    await expect(owner.locator("#task-activity-title")).toHaveCount(0);
    const comments = (await (
      await call(`${taskPath}/comments`, ownerToken)
    ).json()) as {
      items: { body: string; mentions: string[]; parentId: string | null }[];
    };
    expect(
      comments.items.find((item) => item.body.includes("Browser comment"))
        ?.mentions,
    ).toContain(memberId);
    expect(
      comments.items.find((item) => item.body.includes("Browser reply"))
        ?.parentId,
    ).toBeTruthy();
    await member.reload();
    await expect(
      member.getByText("Browser reply persisted", { exact: true }),
    ).toBeVisible();
    await english(member);
  });

  test("private attachments upload, download bytes, preview and persistence", async () => {
    const contents = "Synthetic browser attachment\n";
    await owner.locator('input[type="file"]').setInputFiles({
      name: "browser-proof.txt",
      mimeType: "text/plain",
      buffer: Buffer.from(contents),
    });
    const row = member
      .locator(".task-attachment-list li")
      .filter({ hasText: "browser-proof.txt" });
    await expect(row).toBeVisible();
    const download = member.waitForEvent("download");
    await row.getByRole("button", { name: "Download", exact: true }).click();
    const file = await download;
    expect(file.suggestedFilename()).toBe("browser-proof.txt");
    expect(await readFile((await file.path())!, "utf8")).toBe(contents);
    await owner.locator('input[type="file"]').setInputFiles({
      name: "browser-pixel.png",
      mimeType: "image/png",
      buffer: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZ1sAAAAASUVORK5CYII=",
        "base64",
      ),
    });
    const image = owner
      .locator(".task-attachment-list li")
      .filter({ hasText: "browser-pixel.png" });
    await image.getByRole("button", { name: "Preview", exact: true }).click();
    await expect(owner.getByRole("dialog").getByRole("img")).toBeVisible();
    await expect
      .poll(() =>
        owner
          .getByRole("dialog")
          .getByRole("img")
          .evaluate((image) => (image as HTMLImageElement).naturalWidth),
      )
      .toBe(1);
    await owner
      .getByRole("dialog")
      .getByRole("button", { name: "Close", exact: true })
      .click();
    await member.reload();
    await expect(
      member.getByText("browser-proof.txt", { exact: true }),
    ).toBeVisible();
    await english(member);
    const attachments = (await (
      await call(`${taskPath}/attachments`, ownerToken)
    ).json()) as { items: { id: string }[] };
    const denied = await request.get(
      `${api}${taskPath}/attachments/${attachments.items[0]!.id}`,
      { headers: { Authorization: `Bearer ${outsiderToken}` } },
    );
    expect(denied.status()).toBe(404);
  });

  test("in-app unread counts, mark read, mark all read and deadline worker", async () => {
    const queue = new Queue("taskflow-notifications", {
      connection: {
        url: process.env.BROWSER_REDIS_URL ?? "redis://localhost:56379/14",
      },
    });
    try {
      await queue.add("reminders", {});
    } finally {
      await queue.close();
    }
    await member
      .getByRole("button", { name: /^Thông báo|^Notifications/ })
      .click();
    const dialog = member.getByRole("dialog");
    await expect(
      dialog.getByText(/Công việc sắp đến hạn|A task deadline is approaching/),
    ).toBeVisible();
    await expect(
      dialog.getByText(/Bạn được nhắc đến|You were mentioned/),
    ).toBeVisible();
    const notificationSize = await dialog
      .locator(".notification-list button")
      .first()
      .boundingBox();
    expect(notificationSize?.height).toBeGreaterThanOrEqual(80);
    await member.screenshot({
      path: test.info().outputPath("notification-readable.png"),
      animations: "disabled",
    });
    const initialUnread = Number(
      await member.locator(".notification-badge").textContent(),
    );
    await dialog.getByRole("button", { name: /^(Chưa đọc|Unread)$/ }).click();
    await expect(dialog.locator(".notification-list li")).toHaveCount(
      initialUnread,
    );
    await dialog.locator(".notification-new button").first().click();
    await member
      .getByRole("button", { name: /^Thông báo|^Notifications/ })
      .click();
    const unreadBefore = await member
      .locator(".notification-badge")
      .textContent();
    expect(Number(unreadBefore)).toBe(initialUnread - 1);
    expect(Number(unreadBefore)).toBeGreaterThan(0);
    await member
      .getByRole("button", { name: /Đánh dấu đã đọc tất cả|Mark all read/ })
      .click();
    await expect(member.locator(".notification-badge")).toHaveCount(0);
    await expect(
      dialog.getByText(/Bạn đã xem hết thông báo|You're all caught up/),
    ).toBeVisible();
    await member.getByRole("button", { name: /^(Đóng|Close)$/ }).click();
    await member.reload();
    await expect(member.locator(".notification-badge")).toHaveCount(0);
  });

  test("recurring schedule, worker generation, pause/resume and reload", async () => {
    const section = owner.locator(
      "section[aria-labelledby=task-recurrence-title]",
    );
    await section
      .getByRole("button", { name: "Set schedule", exact: true })
      .click();
    await section
      .locator('input[name="anchorDate"]')
      .fill(new Date().toISOString().slice(0, 10));
    await section
      .getByRole("button", { name: "Save changes", exact: true })
      .click();
    await expect(section.getByText(/Next occurrence/)).toBeVisible();
    await expect
      .poll(
        async () =>
          db.taskOccurrence.count({
            where: { recurrence: { sourceTaskId: tid } },
          }),
        { timeout: 75000 },
      )
      .toBeGreaterThan(0);
    const occurrence = await db.taskOccurrence.findFirstOrThrow({
      where: { recurrence: { sourceTaskId: tid } },
    });
    const generated = await ownerContext.newPage();
    monitor(generated);
    await generated.goto(
      `/workspaces/${wid}/projects/${pid}/tasks/${occurrence.taskId}`,
    );
    await english(generated);
    await expect(generated.locator(".task-detail-intro")).toBeVisible();
    await expect(generated.locator("#task-activity-title")).toHaveCount(0);
    await generated.close();
    await section.getByRole("button", { name: "Pause", exact: true }).click();
    await expect(
      section.getByRole("button", { name: "Resume", exact: true }),
    ).toBeVisible();
    await section.getByRole("button", { name: "Resume", exact: true }).click();
    await expect(
      section.getByRole("button", { name: "Pause", exact: true }),
    ).toBeVisible();
    await owner.reload();
    await expect(
      section.getByRole("button", { name: /^(Pause|Tạm dừng)$/ }),
    ).toBeVisible();
  });

  test("desktop/mobile VI/EN light/dark layouts and console/network health", async ({
    browserName,
  }, testInfo) => {
    expect(browserName).toBe("chromium");
    for (const width of [1440, 390]) {
      await owner.setViewportSize({ width, height: 1000 });
      for (const locale of ["vi", "en"]) {
        if ((await owner.locator("html").getAttribute("lang")) !== locale)
          await owner
            .getByRole("button", { name: /^(Đổi ngôn ngữ|Change language)$/ })
            .click();
        await expect(
          owner.getByRole("textbox", {
            name: locale === "vi" ? "Bình luận" : "Comments",
            exact: true,
          }),
        ).toBeVisible();
        for (const dark of [false, true]) {
          if (
            (await owner
              .locator("html")
              .evaluate((html) => html.classList.contains("dark"))) !== dark
          )
            await owner
              .getByRole("button", { name: /^(Đổi giao diện|Change theme)$/ })
              .click();
          expect(
            await owner.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth + 1,
            ),
          ).toBe(true);
          await owner.screenshot({
            path: testInfo.outputPath(
              `${width}-${locale}-${dark ? "dark" : "light"}.png`,
            ),
            fullPage: true,
            animations: "disabled",
          });
        }
      }
    }
    await owner
      .getByRole("textbox", { name: "Comments", exact: true })
      .fill("Mobile composition verified");
    await owner
      .getByRole("button", { name: "Post comment", exact: true })
      .click();
    await expect(
      member.getByText("Mobile composition verified", { exact: true }),
    ).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("browser Socket.IO rejects unauthorized workspace subscriptions", async () => {
    await owner.addScriptTag({
      path: requireApi.resolve("socket.io-client/dist/socket.io.js"),
    });
    for (const [token, allowed] of [
      [outsiderToken, false],
      [memberToken, true],
    ] as const) {
      const result = await owner.evaluate(
        async ({ token, wid, pid }) => {
          type Socket = {
            on(event: string, callback: () => void): void;
            emit(
              event: string,
              value: unknown,
              callback: (ok: boolean) => void,
            ): void;
            disconnect(): void;
          };
          const { io } = globalThis as unknown as {
            io: (url: string, options: unknown) => Socket;
          };
          return new Promise<boolean>((resolve, reject) => {
            const socket = io("http://localhost:4100", {
              path: "/api/realtime",
              transports: ["websocket"],
              auth: { token },
            });
            const timeout = setTimeout(() => {
              socket.disconnect();
              reject(new Error("Subscription acknowledgment timed out"));
            }, 10000);
            socket.on("connect", () => {
              socket.emit(
                "subscribe",
                { workspaceId: wid, projectId: pid },
                (ok) => {
                  clearTimeout(timeout);
                  socket.disconnect();
                  resolve(ok);
                },
              );
            });
            socket.on("connect_error", () => {
              clearTimeout(timeout);
              socket.disconnect();
              reject(new Error("Socket authentication failed"));
            });
          });
        },
        { token, wid, pid },
      );
      expect(result).toBe(allowed);
    }
    expect(errors).toEqual([]);
  });
});
