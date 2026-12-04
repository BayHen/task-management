import { test, expect } from "@playwright/test";
import { randomUUID, sign } from "node:crypto";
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

test("Google disabled configuration keeps password sign-in available", async ({
  page,
}) => {
  test.skip(
    !!process.env.TEST_GOOGLE_PUBLIC_KEY,
    "Uses the unconfigured provider",
  );
  await page.goto("/login");
  await expect(
    page.getByRole("button", {
      name: /^(Tiếp tục với Google|Continue with Google)$/,
    }),
  ).toBeDisabled();
  await expect(page.locator('button[type="submit"]')).toBeEnabled();
});

test("Google browser signup and return login use canonical TaskFlow sessions (synthetic provider)", async ({
  page,
}) => {
  test.skip(
    !process.env.TEST_GOOGLE_PRIVATE_KEY,
    "Synthetic Google certificate fixture required",
  );
  const db = new PrismaClient({ datasources: { db: { url: database } } });
  const email = `google-${randomUUID()}@example.test`,
    sub = randomUUID();
  type GoogleWindow = Window & {
    syntheticGoogle?: {
      options: {
        nonce: string;
        callback: (value: { credential: string }) => void;
      };
      credential: string;
    };
  };
  try {
    await page.route("https://accounts.google.com/gsi/client*", (route) =>
      route.fulfill({
        contentType: "application/javascript",
        body: `window.syntheticGoogle={};window.google={accounts:{id:{initialize(options){window.syntheticGoogle.options=options},renderButton(host){const button=document.createElement('button');button.type='button';button.textContent='Continue with Google';button.onclick=()=>window.syntheticGoogle.options.callback({credential:window.syntheticGoogle.credential});host.appendChild(button)},cancel(){}}}};`,
      }),
    );
    for (let attempt = 0; attempt < 2; attempt++) {
      await page.goto("/login");
      const button = page.getByRole("button", {
        name: "Continue with Google",
        exact: true,
      });
      await expect(button).toBeVisible();
      const nonce = await page.evaluate(
        () => (window as GoogleWindow).syntheticGoogle!.options.nonce,
      );
      const now = Math.floor(Date.now() / 1000);
      const message = [
        JSON.stringify({ alg: "RS256", kid: "synthetic" }),
        JSON.stringify({
          iss: "https://accounts.google.com",
          aud: "synthetic.apps.googleusercontent.com",
          sub,
          email,
          email_verified: true,
          nonce,
          name: "Google Browser QA",
          iat: now,
          exp: now + 3600,
        }),
      ]
        .map((value) => Buffer.from(value).toString("base64url"))
        .join(".");
      const credential = `${message}.${sign("RSA-SHA256", Buffer.from(message), Buffer.from(process.env.TEST_GOOGLE_PRIVATE_KEY!, "base64")).toString("base64url")}`;
      await page.evaluate((value) => {
        (window as GoogleWindow).syntheticGoogle!.credential = value;
      }, credential);
      await button.click();
      await expect(page).toHaveURL(/\/dashboard$/);
      await expect(page.locator(".analytics-stats")).toBeVisible();
      const user = await db.user.findUniqueOrThrow({ where: { email } });
      expect(user.passwordHash).toBeNull();
      expect(await db.membership.count({ where: { userId: user.id } })).toBe(1);
      await page
        .getByRole("button", { name: /^(Đăng xuất|Sign out)$/ })
        .click();
      await expect(page).toHaveURL(/\/login$/);
    }
  } finally {
    const user = await db.user.findUnique({ where: { email } });
    if (user) {
      const memberships = await db.membership.findMany({
        where: { userId: user.id },
      });
      await db.workspace.deleteMany({
        where: { id: { in: memberships.map((m) => m.workspaceId) } },
      });
      await db.user.delete({ where: { id: user.id } });
    }
    await db.$disconnect();
  }
});
