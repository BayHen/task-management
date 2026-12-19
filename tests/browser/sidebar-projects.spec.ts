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

test("one project tree, starred, pointer ordering, members, personal hiding and creator-only deletion", async ({
  page,
  context,
  browser,
}, testInfo) => {
  test.setTimeout(120000);
  const db = new PrismaClient({ datasources: { db: { url: database } } });
  const email = `sidebar-${randomUUID()}@example.test`;
  const assignedEmail = `assigned-${randomUUID()}@example.test`;
  const workspaces: string[] = [];
  const other = await browser.newContext();
  const errors: string[] = [];
  const rateLimited: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("response", (response) => {
    if (response.status() === 429) rateLimited.push(response.url());
  });
  try {
    const register = async (
      request: typeof context.request,
      userEmail: string,
    ) => {
      const response = await request.post(
        "http://localhost:4100/api/auth/register",
        {
          headers: { Origin: "http://localhost:3100" },
          data: {
            email: userEmail,
            password: "sidebar-test-password-12345",
            name: "Sidebar QA",
            workspaceName: "Sidebar workspace",
          },
        },
      );
      expect(response.status()).toBe(201);
      const auth = (await response.json()) as { accessToken: string };
      const headers = {
        Origin: "http://localhost:3100",
        Authorization: `Bearer ${auth.accessToken}`,
      };
      const memberships = await request.get(
        "http://localhost:4100/api/workspaces",
        { headers },
      );
      const wid = (
        (await memberships.json()) as { workspace: { id: string } }[]
      )[0]!.workspace.id;
      workspaces.push(wid);
      return { headers, wid };
    };
    const owner = await register(context.request, email);
    await register(other.request, assignedEmail);
    const assignedUser = await db.user.findUniqueOrThrow({
      where: { email: assignedEmail },
    });
    await db.membership.create({
      data: { workspaceId: owner.wid, userId: assignedUser.id, role: "MEMBER" },
    });
    const ids: string[] = [];
    const names = ["Sidebar Alpha", "Sidebar Beta", "Sidebar Gamma"];
    const base = `http://localhost:4100/api/workspaces/${owner.wid}/projects`;
    for (const name of names) {
      const response = await context.request.post(base, {
        headers: owner.headers,
        data: { name },
      });
      expect(response.status()).toBe(201);
      ids.push(((await response.json()) as { id: string }).id);
    }
    await page.addInitScript(() =>
      localStorage.setItem(
        "taskflow-preferences",
        JSON.stringify({
          state: { locale: "en", dark: false, collapsed: false },
          version: 0,
        }),
      ),
    );
    await page.goto("/dashboard");
    const tree = page.locator(".sidebar-projects");
    const rows = tree.locator(".sidebar-project-row > a");
    await expect(rows).toHaveCount(3);
    await expect(page.locator(".nav-shortcuts")).toHaveCount(0);
    await tree.getByRole("button", { name: "Projects", exact: true }).click();
    await expect(rows).toHaveCount(0);
    await page.reload();
    await expect(
      tree.getByRole("button", { name: "Projects", exact: true }),
    ).toHaveAttribute("aria-expanded", "false");
    await tree.getByRole("button", { name: "Projects", exact: true }).click();
    const initial = await rows.evaluateAll((links) =>
      links.map((link) => link.getAttribute("aria-label")),
    );
    const first = initial[0]!,
      last = initial[2]!;
    const handle = await tree
      .getByRole("button", { name: `Drag to reorder project: ${first}` })
      .boundingBox();
    const target = await rows.filter({ hasText: last }).boundingBox();
    await page.mouse.move(
      handle!.x + handle!.width / 2,
      handle!.y + handle!.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(
      handle!.x + handle!.width / 2 + 12,
      handle!.y + handle!.height / 2,
      { steps: 5 },
    );
    await page.mouse.move(
      target!.x + target!.width / 2,
      target!.y + target!.height / 2,
      { steps: 15 },
    );
    await page.mouse.up();
    await expect.poll(() => rows.last().getAttribute("aria-label")).toBe(first);
    await page.reload();
    await expect(rows.last()).toHaveAttribute("aria-label", first);
    const menu = page.getByRole("dialog");
    await tree
      .getByRole("button", {
        name: "Project actions: Sidebar Alpha",
        exact: true,
      })
      .click();
    await menu
      .getByRole("button", { name: "Add to starred", exact: true })
      .click();
    await expect(
      tree
        .getByRole("region", { name: "Starred" })
        .getByRole("link", { name: "Sidebar Alpha", exact: true }),
    ).toBeVisible();
    await page.reload();
    await expect(tree.getByRole("region", { name: "Starred" })).toBeVisible();
    await tree
      .getByRole("button", {
        name: "Project actions: Sidebar Alpha",
        exact: true,
      })
      .click();
    await expect(
      menu.getByRole("button", { name: "Delete project", exact: true }),
    ).toBeVisible();
    await menu.getByRole("button", { name: "Add member", exact: true }).click();
    await menu.getByLabel("Email or member name").fill(assignedEmail);
    await menu
      .getByRole("button", { name: "Add / create invite link", exact: true })
      .click();
    await expect(menu).toHaveCount(0);
    await expect
      .poll(() =>
        db.projectMember.count({
          where: {
            workspaceId: owner.wid,
            projectId: ids[0],
            userId: assignedUser.id,
          },
        }),
      )
      .toBe(1);
    await tree
      .getByRole("button", {
        name: "Project actions: Sidebar Alpha",
        exact: true,
      })
      .click();
    await menu
      .getByRole("link", { name: "Project settings", exact: true })
      .click();
    const alpha = await db.project.findUniqueOrThrow({ where: { id: ids[0] } });
    await expect(page).toHaveURL(
      new RegExp(`/p/${alpha.slug}\\?view=settings$`),
    );
    await tree
      .getByRole("button", {
        name: "Project actions: Sidebar Beta",
        exact: true,
      })
      .click();
    await menu
      .getByRole("button", { name: "Remove from sidebar", exact: true })
      .click();
    await expect(rows).toHaveCount(2);
    expect(await db.project.count({ where: { id: ids[1] } })).toBe(1);
    await tree
      .getByRole("button", { name: "Show hidden projects", exact: true })
      .click();
    await expect(rows).toHaveCount(3);
    const transfer = await context.request.post(
      `${base}/${ids[0]}/transfer-ownership`,
      {
        headers: owner.headers,
        data: {
          userId: assignedUser.id,
          version: (
            await db.project.findUniqueOrThrow({ where: { id: ids[0] } })
          ).version,
        },
      },
    );
    expect(transfer.status()).toBe(201);
    const assignedPage = await other.newPage();
    await assignedPage.addInitScript(() =>
      localStorage.setItem(
        "taskflow-preferences",
        JSON.stringify({
          state: { locale: "en", dark: false, collapsed: false },
          version: 0,
        }),
      ),
    );
    await assignedPage.goto(`/workspaces/${owner.wid}/projects/${ids[0]}`);
    await assignedPage
      .getByRole("button", {
        name: "Project actions: Sidebar Alpha",
        exact: true,
      })
      .click();
    const assignedMenu = assignedPage.getByRole("dialog");
    await expect(
      assignedMenu.getByRole("link", { name: "Project settings", exact: true }),
    ).toBeVisible();
    await expect(
      assignedMenu.getByRole("button", { name: "Delete project", exact: true }),
    ).toHaveCount(0);
    await assignedMenu
      .getByRole("button", { name: "Remove from sidebar", exact: true })
      .click();
    await expect(assignedPage.locator(".sidebar-project-row > a")).toHaveCount(
      2,
    );
    await expect(rows).toHaveCount(3);
    await page.reload();
    await tree
      .getByRole("button", {
        name: "Project actions: Sidebar Alpha",
        exact: true,
      })
      .click();
    await expect(
      menu.getByRole("button", { name: "Delete project", exact: true }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await page.goto(`/workspaces/${owner.wid}/projects/${ids[2]}`);
    await expect(page.locator(".project-header h1")).toHaveText(
      "Sidebar Gamma",
    );
    await tree
      .getByRole("button", {
        name: "Project actions: Sidebar Gamma",
        exact: true,
      })
      .click();
    await menu
      .getByRole("button", { name: "Delete project", exact: true })
      .click();
    const confirm = menu.getByRole("button", {
      name: "Delete project",
      exact: true,
    });
    await expect(confirm).toBeDisabled();
    await menu.getByRole("textbox").fill("Wrong name");
    await expect(confirm).toBeDisabled();
    await menu.getByRole("textbox").fill("Sidebar Gamma");
    await page.screenshot({
      path: testInfo.outputPath("sidebar-projects-delete-confirmation.png"),
      animations: "disabled",
    });
    await confirm.click();
    await expect(rows).toHaveCount(2);
    expect(await db.project.count({ where: { id: ids[2] } })).toBe(0);
    const workspace = await db.workspace.findUniqueOrThrow({
      where: { id: owner.wid },
    });
    await expect(page).toHaveURL(new RegExp(`/w/${workspace.slug}/projects$`));
    await page.getByRole("button", { name: "Recent", exact: true }).click();
    await expect(
      page.getByRole("dialog").getByRole("link", { name: /Sidebar Gamma/ }),
    ).toHaveCount(0);
    await page.keyboard.press("Escape");
    await page.screenshot({
      path: testInfo.outputPath("sidebar-projects-desktop.png"),
      animations: "disabled",
    });
    await page.setViewportSize({ width: 390, height: 1000 });
    await page.getByRole("button", { name: "Navigation", exact: true }).click();
    await expect(
      tree.getByRole("link", { name: "Sidebar Alpha", exact: true }),
    ).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath("sidebar-projects-mobile.png"),
      animations: "disabled",
    });
    expect(errors).toEqual([]);
    expect(rateLimited).toEqual([]);
  } finally {
    await other.close();
    await db.workspace.deleteMany({ where: { id: { in: workspaces } } });
    await db.user.deleteMany({
      where: { email: { in: [email, assignedEmail] } },
    });
    await db.$disconnect();
  }
});

test("delete action follows current authority across ownership transfer, demotion and refresh", async ({
  page,
  browser,
}) => {
  test.setTimeout(120000);
  const db = new PrismaClient({ datasources: { db: { url: database } } });
  const ownerEmail = `purge-owner-${randomUUID()}@example.test`;
  const creatorEmail = `purge-creator-${randomUUID()}@example.test`;
  const workspaces: string[] = [];
  const ownerContext = await browser.newContext();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    const register = async (
      request: typeof ownerContext.request,
      email: string,
    ) => {
      const response = await request.post(
        "http://localhost:4100/api/auth/register",
        {
          headers: { Origin: "http://localhost:3100" },
          data: {
            email,
            password: "sidebar-test-password-12345",
            name: "Purge QA",
            workspaceName: "Purge workspace",
          },
        },
      );
      expect(response.status()).toBe(201);
      const auth = (await response.json()) as { accessToken: string };
      const user = await db.user.findUniqueOrThrow({ where: { email } });
      const membership = await db.membership.findFirstOrThrow({
        where: { userId: user.id },
      });
      workspaces.push(membership.workspaceId);
      return {
        id: user.id,
        wid: membership.workspaceId,
        headers: {
          Origin: "http://localhost:3100",
          Authorization: `Bearer ${auth.accessToken}`,
        },
      };
    };
    const owner = await register(ownerContext.request, ownerEmail);
    const creator = await register(page.context().request, creatorEmail);
    await db.membership.create({
      data: { workspaceId: owner.wid, userId: creator.id, role: "MANAGER" },
    });
    const base = `http://localhost:4100/api/workspaces/${owner.wid}`;
    const created = await page.context().request.post(`${base}/projects`, {
      headers: creator.headers,
      data: { name: "Authority Delta" },
    });
    expect(created.status()).toBe(201);
    const pid = ((await created.json()) as { id: string }).id;
    const transfer = async (
      headers: Record<string, string>,
      userId: string,
    ) => {
      const { version } = await db.project.findUniqueOrThrow({
        where: { id: pid },
      });
      const response = await page
        .context()
        .request.post(`${base}/projects/${pid}/transfer-ownership`, {
          headers,
          data: { userId, version },
        });
      expect(response.status()).toBe(201);
    };
    await page.addInitScript(() =>
      localStorage.setItem(
        "taskflow-preferences",
        JSON.stringify({
          state: { locale: "en", dark: false, collapsed: false },
          version: 0,
        }),
      ),
    );
    await page.goto(`/workspaces/${owner.wid}/projects/${pid}`);
    const menu = page.getByRole("dialog");
    const deleteButton = menu.getByRole("button", {
      name: "Delete project",
      exact: true,
    });
    const openMenu = () =>
      page
        .getByRole("button", {
          name: "Project actions: Authority Delta",
          exact: true,
        })
        .click();
    await openMenu();
    await expect(deleteButton).toBeVisible();
    await page.keyboard.press("Escape");
    await transfer(creator.headers, owner.id);
    await openMenu();
    await expect(deleteButton).toBeVisible();
    await deleteButton.click();
    await menu.getByRole("textbox").fill("Authority Delta");
    const demoted = await ownerContext.request.patch(
      `${base}/members/${creator.id}`,
      { headers: owner.headers, data: { role: "MEMBER" } },
    );
    expect(demoted.status()).toBe(200);
    await menu
      .getByRole("button", { name: "Delete project", exact: true })
      .click();
    await expect(menu.getByRole("alert")).toBeVisible();
    expect(await db.project.count({ where: { id: pid } })).toBe(1);
    // Negative checks only after a fresh detail response has rendered.
    const openMenuWithoutDelete = async () => {
      const detail = page.waitForResponse(
        (response) =>
          response.request().method() === "GET" &&
          new URL(response.url()).pathname ===
            `/api/workspaces/${owner.wid}/projects/${pid}` &&
          response.ok(),
      );
      await openMenu();
      expect(
        ((await (await detail).json()) as { canDelete: boolean }).canDelete,
      ).toBe(false);
      await expect(menu.getByRole("status")).toHaveCount(0);
      await expect(menu.getByRole("alert")).toHaveCount(0);
      await expect(
        menu.getByRole("link", { name: "Project settings", exact: true }),
      ).toHaveCount(0);
      await expect(deleteButton).toHaveCount(0);
    };
    await page.keyboard.press("Escape");
    await openMenuWithoutDelete();
    await page.keyboard.press("Escape");
    await page.reload();
    await openMenuWithoutDelete();
    await page.keyboard.press("Escape");
    await transfer(owner.headers, creator.id);
    await openMenu();
    await expect(deleteButton).toBeVisible();
    await deleteButton.click();
    await menu.getByRole("textbox").fill("Authority Delta");
    await menu
      .getByRole("button", { name: "Delete project", exact: true })
      .click();
    await expect(menu).toHaveCount(0);
    await expect.poll(() => db.project.count({ where: { id: pid } })).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await ownerContext.close();
    await db.workspace.deleteMany({ where: { id: { in: workspaces } } });
    await db.user.deleteMany({
      where: { email: { in: [ownerEmail, creatorEmail] } },
    });
    await db.$disconnect();
  }
});
