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
  throw new Error("Dedicated test database required");

test("enterprise surfaces, navigation and responsive themes", async ({
  page,
  context,
  browser,
}, testInfo) => {
  test.setTimeout(300000);
  const db = new PrismaClient({ datasources: { db: { url: database } } });
  const email = `${randomUUID()}@example.test`;
  let wid = "";
  const extraUsers: string[] = [];
  const extraWorkspaces: string[] = [];
  try {
    const registered = await context.request.post(
      "http://localhost:4100/api/auth/register",
      {
        headers: { Origin: "http://localhost:3100" },
        data: {
          email,
          password: "phase-six-browser-password-12345",
          name: "Minh Nguyen",
          workspaceName: "Product & Engineering",
        },
      },
    );
    expect(registered.status()).toBe(201);
    const { accessToken } = (await registered.json()) as {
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
    const created = await context.request.post(base, {
      headers,
      data: {
        name: "TaskFlow Platform • Customer experience and delivery",
        description:
          "Coordinate product delivery, customer feedback and platform improvements.",
      },
    });
    expect(created.status()).toBe(201);
    const { id: pid } = (await created.json()) as { id: string };
    const owner = await db.user.findUniqueOrThrow({ where: { email } });
    const labelResponse = await context.request.post(
      `${base}/${pid}/task-configuration/labels`,
      { headers, data: { name: "Release", color: "#2563eb" } },
    );
    expect(labelResponse.status()).toBe(201);
    const configuration = await context.request.get(
      `${base}/${pid}/task-configuration`,
      { headers },
    );
    expect(configuration.status()).toBe(200);
    const label = (
      (await configuration.json()) as { labels: { id: string; name: string }[] }
    ).labels.find((entry) => entry.name === "Release")!;
    expect(label).toBeDefined();
    let tid = "";
    for (let i = 0; i < 125; i++) {
      const task = await context.request.post(`${base}/${pid}/tasks`, {
        headers,
        data: {
          title:
            i === 0
              ? "Improve the onboarding experience for enterprise workspaces with a deliberately long task title"
              : [
                  "Review design accessibility",
                  "Prepare the next release",
                  "Resolve customer feedback",
                  "Validate workspace permissions",
                ][i % 4] + ` ${i}`,
          priority: ["HIGH", "MEDIUM", "LOW"][i % 3],
          assigneeIds: i % 3 === 0 ? [owner.id] : [],
          startAt: "2026-12-01T17:00:00Z",
          dueAt: "2026-12-15T16:59:59.999Z",
        },
      });
      expect(task.status()).toBe(201);
      const item = (await task.json()) as { id: string; version: number };
      if (i === 0) tid = item.id;
      if (i === 0)
        expect(
          (
            await context.request.post(
              `${base}/${pid}/tasks/${item.id}/labels`,
              {
                headers,
                data: { version: item.version, labelIds: [label.id] },
              },
            )
          ).status(),
        ).toBe(201);
      if (i % 5 !== 0) {
        const moved = await context.request.post(
          `${base}/${pid}/tasks/${item.id}/transition`,
          {
            headers,
            data: {
              version: item.version,
              status: ["TODO", "IN_PROGRESS", "IN_REVIEW", "BLOCKED", "DONE"][
                i % 5
              ],
            },
          },
        );
        expect(moved.status()).toBe(201);
      }
    }
    const prefix = process.env.PHASE6_CAPTURE ?? "after";
    const routes = [
      "/dashboard",
      `/workspaces/${wid}/projects/${pid}`,
      `/workspaces/${wid}/projects/${pid}/tasks/${tid}`,
    ];
    for (const [index, route] of routes.entries()) {
      await page.goto(route);
      await expect(
        page.locator(".management-main, .dashboard-main").first(),
      ).toBeVisible();
      await expect(page.getByRole("heading").first()).toBeVisible();
      await expect(
        page.locator(
          [".analytics-stats", ".project-detail-intro", ".task-detail-intro"][
            index
          ]!,
        ),
      ).toBeVisible();
      await page.screenshot({
        path: testInfo.outputPath(`${prefix}-${index}-1440.png`),
        fullPage: true,
        animations: "disabled",
      });
    }
    if (prefix === "before") return;
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    for (const width of [1920, 1440, 1280, 1024, 768, 390]) {
      await page.setViewportSize({ width, height: 1000 });
      for (const locale of ["vi", "en"] as const) {
        for (const dark of [false, true]) {
          await page.evaluate(
            ({ locale, dark }) =>
              localStorage.setItem(
                "taskflow-preferences",
                JSON.stringify({
                  state: { locale, dark, collapsed: false },
                  version: 0,
                }),
              ),
            { locale, dark },
          );
          await page.goto(`/workspaces/${wid}/projects/${pid}?view=board`);
          await expect(page.locator("html")).toHaveAttribute("lang", locale);
          if (dark) await expect(page.locator("html")).toHaveClass(/dark/);
          else await expect(page.locator("html")).not.toHaveClass(/dark/);
          await expect(page.locator(".kanban-board")).toBeVisible();
          await expect
            .poll(() =>
              page.evaluate(
                () => document.documentElement.scrollWidth <= innerWidth,
              ),
            )
            .toBe(true);
          await page.screenshot({
            path: testInfo.outputPath(
              `${prefix}-board-${width}-${locale}-${dark ? "dark" : "light"}.png`,
            ),
            fullPage: true,
            animations: "disabled",
          });
        }
      }
    }
    for (const view of [
      "summary",
      "list",
      "calendar",
      "timeline",
      "settings",
    ]) {
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 1000 });
        await page.goto(`/workspaces/${wid}/projects/${pid}?view=${view}`);
        await expect(page.locator(".project-navigation")).toBeVisible();
        await expect
          .poll(() =>
            page.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth,
            ),
          )
          .toBe(true);
        if (view === "calendar") {
          await expect(page.locator(".calendar-days")).toBeVisible();
          await page.locator(".calendar-more").first().click();
          await expect(
            page.locator('.calendar-days[data-view="day"]'),
          ).toBeVisible();
        }
        if (view === "timeline")
          await expect(page.locator(".gantt-scroll")).toBeVisible();
        if (view === "list")
          await expect(
            page.locator(".task-sheet tbody tr").first(),
          ).toBeVisible();
        await page.screenshot({
          path: testInfo.outputPath(`after-${view}-${width}.png`),
          fullPage: true,
          animations: "disabled",
        });
      }
    }
    for (const route of [
      "/dashboard",
      "/workspaces",
      `/workspaces/${wid}/my-tasks`,
      `/workspaces/${wid}/settings`,
      `/workspaces/${wid}/reports`,
      `/workspaces/${wid}/projects/${pid}/analytics`,
    ]) {
      await page.goto(route);
      await expect(page.locator(".management-main")).toBeVisible();
      await expect(page.locator(".management-main > .ui-skeleton")).toHaveCount(
        0,
      );
      await expect
        .poll(() =>
          page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        )
        .toBe(true);
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(`/workspaces/${wid}/projects/${pid}?view=board`);
    await expect(page.locator(".kanban-board")).toBeVisible();
    await page.locator(".management-topbar").evaluate((node) => {
      (node as HTMLElement).dataset.persisted = "yes";
    });
    await page.getByRole("button", { name: "List", exact: true }).click();
    await expect(page.locator(".task-sheet")).toBeVisible();
    await expect(page.locator(".management-topbar")).toHaveAttribute(
      "data-persisted",
      "yes",
    );
    const firstRow = page.locator(".task-sheet tbody tr").first();
    await firstRow.locator("td").nth(1).focus();
    await page.keyboard.press("F2");
    await firstRow
      .getByRole("textbox", { name: "Title", exact: true })
      .fill("A concise release task");
    await firstRow.locator("form button").first().click();
    await expect(
      firstRow.getByRole("link", {
        name: "A concise release task",
        exact: true,
      }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Collapse navigation", exact: true })
      .click();
    await expect(page.locator(".enterprise-shell")).toHaveClass(
      /nav-collapsed/,
    );
    await page
      .getByRole("button", { name: "Expand navigation", exact: true })
      .click();
    await page.keyboard.press("Control+k");
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).not.toBeVisible();
    await expect(page.locator(".desktop-nav-toggle")).toBeFocused();
    await page.locator(".shell-create").click();
    const create = page.getByRole("dialog");
    await expect(
      create.locator("select").first().locator("option"),
    ).toHaveCount(2);
    await create
      .getByRole("textbox", { name: "Search projects", exact: true })
      .fill("No matching project");
    await expect(create.locator("select").first()).toHaveValue(pid);
    await expect(create.locator(`option[value="${pid}"]`)).toHaveText(
      "TaskFlow Platform • Customer experience and delivery",
    );
    await create
      .getByRole("textbox", { name: "Title", exact: true })
      .fill("Phase 6 quick creation");
    await create.getByRole("button", { name: "New task", exact: true }).click();
    await expect(page.locator(".task-detail-intro h2")).toHaveText(
      "Phase 6 quick creation",
    );
    await page.setViewportSize({ width: 390, height: 1000 });
    const mobileNavigation = page.getByRole("button", {
      name: "Navigation",
      exact: true,
    });
    await mobileNavigation.click();
    await expect(
      page.getByRole("dialog", { name: "Navigation", exact: true }),
    ).toBeVisible();
    await page.keyboard.press("Shift+Tab");
    await expect(
      page
        .getByRole("dialog", { name: "Navigation", exact: true })
        .getByRole("button", { name: "Sign out", exact: true }),
    ).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(mobileNavigation).toBeFocused();
    await expect(
      page.getByRole("dialog", { name: "Navigation", exact: true }),
    ).not.toBeVisible();
    for (const role of ["VIEWER", "MEMBER", "MANAGER"] as const) {
      const roleContext = await browser.newContext({
        baseURL: "http://localhost:3100",
      });
      const roleEmail = `${randomUUID()}@example.test`;
      try {
        const registeredRole = await roleContext.request.post(
          "http://localhost:4100/api/auth/register",
          {
            headers: { Origin: "http://localhost:3100" },
            data: {
              email: roleEmail,
              password: "phase-six-browser-password-12345",
              name: `${role} QA`,
              workspaceName: `${role} fixture`,
            },
          },
        );
        expect(registeredRole.status()).toBe(201);
        const user = await db.user.findUniqueOrThrow({
          where: { email: roleEmail },
        });
        extraUsers.push(roleEmail);
        const own = await db.membership.findFirstOrThrow({
          where: { userId: user.id },
        });
        extraWorkspaces.push(own.workspaceId);
        await db.membership.create({
          data: { userId: user.id, workspaceId: wid, role },
        });
        await db.projectMember.create({
          data: { projectId: pid, workspaceId: wid, userId: user.id },
        });
        const rolePage = await roleContext.newPage();
        await rolePage.goto(`/workspaces/${wid}/projects/${pid}?view=board`);
        await expect(rolePage.locator(".kanban-board")).toBeVisible();
        await expect(rolePage.locator(".shell-create")).toHaveCount(
          role === "VIEWER" ? 0 : 1,
        );
        await expect(
          rolePage.locator(".project-navigation button").last(),
        ).toHaveText(role === "MANAGER" ? "Cài đặt dự án" : "Timeline");
        if (role === "VIEWER")
          await expect(rolePage.locator(".kanban-handle")).toHaveCount(0);
      } finally {
        await roleContext.close();
      }
    }
    // Signed-in users are redirected away from the guest pages.
    await page.context().clearCookies();
    for (const authRoute of [
      "/login",
      "/register",
      "/forgot-password",
      "/reset-password",
    ]) {
      for (const width of [1440, 390])
        for (const dark of [false, true]) {
          await page.setViewportSize({ width, height: 1000 });
          await page.evaluate(
            (dark) =>
              localStorage.setItem(
                "taskflow-preferences",
                JSON.stringify({
                  state: { locale: "en", dark, collapsed: false },
                  version: 0,
                }),
              ),
            dark,
          );
          await page.goto(authRoute);
          await expect(page.locator(".auth-layout")).toBeVisible();
          await expect
            .poll(() =>
              page.evaluate(
                () => document.documentElement.scrollWidth <= innerWidth,
              ),
            )
            .toBe(true);
          await page.screenshot({
            path: testInfo.outputPath(
              `after-auth-${authRoute.slice(1)}-${width}-${dark ? "dark" : "light"}.png`,
            ),
            fullPage: true,
            animations: "disabled",
          });
        }
    }
    expect(errors).toEqual([]);
  } finally {
    if (wid) await db.workspace.deleteMany({ where: { id: wid } });
    if (extraWorkspaces.length)
      await db.workspace.deleteMany({ where: { id: { in: extraWorkspaces } } });
    if (extraUsers.length)
      await db.user.deleteMany({ where: { email: { in: extraUsers } } });
    await db.user.deleteMany({ where: { email } });
    await db.$disconnect();
  }
});
