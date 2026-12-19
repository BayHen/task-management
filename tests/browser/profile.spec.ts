import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { resolve } from "node:path";
test.use({ actionTimeout: 15000 });
const requireApi = createRequire(resolve("apps/api/package.json"));
const { PrismaClient } = requireApi("@prisma/client") as {
  PrismaClient: typeof import("../../apps/api/src/prisma.service").PrismaService;
};
const sharp = requireApi(
  "sharp",
) as typeof import("../../apps/api/node_modules/sharp").default;
const database =
  process.env.PHASE4_DATABASE_URL ??
  "postgresql://taskflow:taskflow_local_only@localhost:55432/taskflow_browser_test";
if (!new URL(database).pathname.endsWith("_test"))
  throw new Error("Dedicated test database required");
test("profile editing, avatar crop, preferences, security and responsive navigation", async ({
  page,
  context,
}, testInfo) => {
  const db = new PrismaClient({ datasources: { db: { url: database } } });
  const email = `${randomUUID()}@example.test`;
  let uid = "";
  let wid = "";
  let secondWid = "";
  let otherId = "";
  try {
    const registration = await context.request.post(
      "http://localhost:4100/api/auth/register",
      {
        headers: { Origin: "http://localhost:3100" },
        data: {
          email,
          password: "profile-browser-password-12345",
          name: "Profile Browser",
          workspaceName: "Profile Browser QA",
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
    await page.goto("/dashboard");
    await page.locator(".account-menu summary").click();
    await page
      .locator(".account-menu")
      .getByRole("link", { name: "Hồ sơ của tôi", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: "Profile Browser", exact: true }),
    ).toBeVisible();
    await page.getByRole("link", { name: "Sửa hồ sơ", exact: true }).click();
    await page
      .getByRole("textbox", { name: "Chức danh", exact: true })
      .fill("Staff Engineer");
    await page
      .getByRole("textbox", { name: "Giới thiệu", exact: true })
      .fill("Private browser biography");
    await page
      .getByRole("button", { name: "Lưu thay đổi", exact: true })
      .click();
    await expect(
      page.getByText("Đã lưu thay đổi", { exact: true }),
    ).toBeVisible();
    const image = await sharp({
      create: { width: 200, height: 140, channels: 3, background: "blue" },
    })
      .png()
      .toBuffer();
    await page
      .getByLabel("Chọn ảnh hoặc kéo thả vào đây", { exact: true })
      .setInputFiles({
        name: "avatar.png",
        mimeType: "image/png",
        buffer: image,
      });
    await expect(page.locator(".profile-crop canvas")).toBeVisible();
    await page
      .getByRole("slider", { name: "Thu phóng", exact: true })
      .fill("1.5");
    await page
      .locator(".profile-crop")
      .getByRole("button", { name: "Lưu thay đổi", exact: true })
      .click();
    await expect(
      page.locator(".account-menu .profile-avatar-image"),
    ).toBeVisible();
    const firstAvatar = await page
      .locator(".account-menu .profile-avatar-image")
      .getAttribute("src");
    await page
      .getByLabel("Chọn ảnh hoặc kéo thả vào đây", { exact: true })
      .setInputFiles({
        name: "replacement.png",
        mimeType: "image/png",
        buffer: image,
      });
    await page
      .locator(".profile-crop")
      .getByRole("button", { name: "Lưu thay đổi", exact: true })
      .click();
    await expect(
      page.locator(".account-menu .profile-avatar-image"),
    ).not.toHaveAttribute("src", firstAvatar!);
    await page.getByRole("button", { name: "Xóa ảnh", exact: true }).click();
    await expect(
      page.locator(".account-menu .profile-avatar-image"),
    ).toHaveCount(0);
    await page
      .locator(".profile-nav")
      .getByRole("link", { name: "Tùy chọn", exact: true })
      .click();
    await page.getByLabel("Ngôn ngữ", { exact: true }).selectOption("en");
    await page.getByLabel("Giao diện", { exact: true }).selectOption("dark");
    await page
      .getByRole("button", { name: "Lưu thay đổi", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: "Preferences", exact: true }),
    ).toBeVisible();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await page.reload();
    await expect(page.getByLabel("Language", { exact: true })).toHaveValue(
      "en",
    );
    await expect(page.locator("html")).toHaveClass(/dark/);
    await page
      .locator(".profile-nav")
      .getByRole("link", { name: "Security", exact: true })
      .click();
    await expect(
      page.getByText("Current session", { exact: false }),
    ).toBeVisible();
    await page
      .locator(".profile-nav")
      .getByRole("link", { name: "Recent Work", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: "Recent Work", exact: true }),
    ).toBeVisible();
    for (const width of [1440, 1024, 768, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(page.locator(".profile-nav")).toBeVisible();
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      ).toBe(true);
      await page.screenshot({
        path: testInfo.outputPath(`profile-${width}.png`),
        fullPage: true,
        animations: "disabled",
      });
    }
    const second = await context.request.post(
      "http://localhost:4100/api/workspaces",
      { headers, data: { name: "Profile second workspace" } },
    );
    expect(second.status()).toBe(201);
    secondWid = ((await second.json()) as { id: string }).id;
    for (const [workspaceId, name] of [
      [wid, "First workspace recent"],
      [secondWid, "Second workspace recent"],
    ] as const) {
      const projectResponse = await context.request.post(
        `http://localhost:4100/api/workspaces/${workspaceId}/projects`,
        { headers, data: { name } },
      );
      expect(projectResponse.status()).toBe(201);
      const projectId = ((await projectResponse.json()) as { id: string }).id;
      expect(
        (
          await context.request.post(
            `http://localhost:4100/api/workspaces/${workspaceId}/profile-work/viewed`,
            {
              headers,
              data: { projectId, resourceId: projectId, kind: "project" },
            },
          )
        ).status(),
      ).toBe(201);
    }
    // Membership order must not decide which workspace this scenario checks.
    await page.route("http://localhost:4100/api/workspaces", async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      const response = await route.fetch();
      const memberships = (await response.json()) as {
        workspace: { id: string };
      }[];
      memberships.sort(
        (a, b) =>
          Number(b.workspace.id === secondWid) -
          Number(a.workspace.id === secondWid),
      );
      await route.fulfill({ response, json: memberships });
    });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.locator(".workspace-picker select").selectOption(wid);
    const firstWorkspace = await db.workspace.findUniqueOrThrow({
      where: { id: wid },
    });
    await expect(page).toHaveURL(`/w/${firstWorkspace.slug}/settings`);
    await expect(page.locator(".workspace-picker select")).toHaveValue(wid);
    await page.goto("/profile/recent");
    await page
      .locator(".account-page .core-toolbar select")
      .selectOption("viewed");
    await expect(
      page
        .locator(".profile-work-list")
        .getByRole("link", { name: "First workspace recent", exact: true }),
    ).toBeVisible();
    await page.locator(".workspace-picker select").selectOption(secondWid);
    const secondWorkspace = await db.workspace.findUniqueOrThrow({
      where: { id: secondWid },
    });
    await expect(page).toHaveURL(`/w/${secondWorkspace.slug}/settings`);
    await expect(page.locator(".shell-workspace-name")).toHaveText(
      "Profile second workspace",
    );
    await page.goto("/profile/recent");
    await page
      .locator(".account-page .core-toolbar select")
      .selectOption("viewed");
    await expect(
      page
        .locator(".profile-work-list")
        .getByRole("link", { name: "Second workspace recent", exact: true }),
    ).toBeVisible();
    await expect(
      page
        .locator(".profile-work-list")
        .getByRole("link", { name: "First workspace recent", exact: true }),
    ).toHaveCount(0);
    const other = await db.user.create({
      data: {
        email: `${randomUUID()}@example.test`,
        name: "Private Member QA",
        profile: { biography: "Other private biography" },
      },
    });
    otherId = other.id;
    await db.membership.create({
      data: { userId: otherId, workspaceId: wid, role: "MEMBER" },
    });
    await page.goto(`/workspaces/${wid}/settings`);
    const first = await db.workspace.findUniqueOrThrow({ where: { id: wid } });
    await page.locator(`a[href="/w/${first.slug}/members/${otherId}"]`).click();
    await expect(
      page.getByRole("heading", { name: "Private Member QA", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText("Other private biography", { exact: true }),
    ).toHaveCount(0);
  } finally {
    if (uid) {
      const assets = await db.avatarAsset.findMany({ where: { userId: uid } });
      const { rm } = await import("node:fs/promises");
      for (const asset of assets)
        await rm(resolve(".test-build/browser-uploads", asset.id), {
          force: true,
        });
    }
    if (wid) await db.workspace.deleteMany({ where: { id: wid } });
    if (secondWid) await db.workspace.deleteMany({ where: { id: secondWid } });
    if (otherId) await db.user.deleteMany({ where: { id: otherId } });
    await db.user.deleteMany({ where: { email } });
    await db.$disconnect();
  }
});
