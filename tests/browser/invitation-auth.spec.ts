import {
  test,
  expect,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import { randomUUID } from "node:crypto";

const api = "http://localhost:4100/api";
const origin = { Origin: "http://localhost:3100" };
const password = "invitation-test-password-12345";

async function register(request: APIRequestContext, email: string) {
  const response = await request.post(`${api}/auth/register`, {
    headers: origin,
    data: { email, password, name: "Invite QA", workspaceName: "Own space" },
  });
  expect(response.status()).toBe(201);
  const { accessToken } = (await response.json()) as { accessToken: string };
  return { ...origin, Authorization: `Bearer ${accessToken}` };
}

// Leaving a page mid-refresh loses the rotated cookie, so wait for the session.
async function signedIn(page: Page) {
  await expect(page.locator(".nav-user .nav-label")).toHaveText("Invite QA");
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() =>
    localStorage.setItem(
      "taskflow-preferences",
      JSON.stringify({
        state: { locale: "en", dark: false, collapsed: false },
        version: 0,
      }),
    ),
  );
});

test("join from own project by pasting the whole invitation link", async ({
  page,
  context,
  browser,
}) => {
  const email = `joiner-${randomUUID()}@example.test`;
  const joiner = await register(context.request, email);
  const own = (await (
    await context.request.get(`${api}/workspaces`, { headers: joiner })
  ).json()) as { workspace: { id: string } }[];
  const ownWid = own[0]!.workspace.id;
  const project = await context.request.post(
    `${api}/workspaces/${ownWid}/projects`,
    { headers: joiner, data: { name: "My own project" } },
  );
  const { id: projectId } = (await project.json()) as { id: string };

  const other = await browser.newContext();
  const owner = await register(
    other.request,
    `inviter-${randomUUID()}@example.test`,
  );
  const spaces = (await (
    await other.request.get(`${api}/workspaces`, { headers: owner })
  ).json()) as { workspace: { id: string } }[];
  const targetWid = spaces[0]!.workspace.id;
  const invitation = await other.request.post(
    `${api}/workspaces/${targetWid}/invitations`,
    { headers: owner, data: { email, role: "MEMBER" } },
  );
  const { link } = (await invitation.json()) as { link: string };
  await other.close();

  await page.goto(`/workspaces/${ownWid}/projects/${projectId}`);
  await expect(page.getByText("My own project").first()).toBeVisible();
  await page.goto("/invitations");
  const field = page.getByLabel("Invitation token");
  await field.fill("x".repeat(64));
  await page.getByRole("button", { name: "Accept invitation" }).click();
  await expect(page.locator("form.core-form [role=alert]")).toContainText(
    "different email",
  );
  // What the inviter actually copies is the full link.
  await field.fill(`  ${link}  `);
  await page.getByRole("button", { name: "Accept invitation" }).click();
  // The invitation page links by id; the shell then shows the slug path.
  await expect(page).toHaveURL(/^[^?]*\/w\/[a-z0-9-]+\/projects$/);
});

test("guest-only pages redirect a restored session and stay after logout", async ({
  page,
  context,
}) => {
  await register(context.request, `guest-${randomUUID()}@example.test`);
  // Only the refresh cookie exists here: the page must restore before deciding.
  for (const path of ["/login", "/register"]) {
    await page.goto(path);
    await expect(page).toHaveURL("/dashboard");
    await signedIn(page);
  }
  await page.reload();
  await signedIn(page);
  const tab = await context.newPage();
  await tab.goto("/login");
  await expect(tab).toHaveURL("/dashboard");
  await tab.close();

  await page.getByRole("button", { name: "Sign out" }).first().click();
  await expect(page).toHaveURL("/login");
  await expect(page.locator("#email")).toBeVisible();
  await context.clearCookies();
  await page.goto("/register");
  await expect(page.locator("#workspaceName")).toBeVisible();
});

test("every URL lands correctly signed out and signed in", async ({
  page,
  context,
}) => {
  const id = randomUUID();
  const protectedPaths = [
    "/",
    "/dashboard",
    "/profile",
    "/profile/security",
    "/workspaces",
    `/workspaces/${id}/settings`,
    `/workspaces/${id}/projects`,
    `/workspaces/${id}/projects/${id}`,
    `/workspaces/${id}/projects/${id}/analytics`,
    `/workspaces/${id}/projects/${id}/tasks/${id}`,
    `/workspaces/${id}/my-tasks`,
    `/workspaces/${id}/reports`,
    `/workspaces/${id}/members/${id}`,
    "/w/some-workspace/settings",
    "/w/some-workspace/p/some-project",
  ];
  for (const path of protectedPaths) {
    await page.goto(path);
    await expect(page, path).toHaveURL("/login");
  }
  // Emailed links must work whatever the session state is.
  const publicPaths = ["/forgot-password", "/reset-password", "/invitations"];
  for (const path of publicPaths) {
    await page.goto(path);
    await expect(page.locator("form, [role=alert]").first()).toBeVisible();
    await expect(page, path).toHaveURL(path);
  }
  const headers = await register(
    context.request,
    `urls-${randomUUID()}@example.test`,
  );
  for (const path of publicPaths) {
    await page.goto(path);
    await expect(page.locator("form, [role=alert]").first()).toBeVisible();
    await expect(page, path).toHaveURL(path);
  }
  const [{ workspace }] = (await (
    await context.request.get(`${api}/workspaces`, { headers })
  ).json()) as [{ workspace: { id: string; slug: string } }];
  const { id: userId } = (await (
    await context.request.get(`${api}/auth/me`, { headers })
  ).json()) as { id: string };
  const create = async (path: string, data: object) =>
    (await (
      await context.request.post(`${api}${path}`, { headers, data })
    ).json()) as { id: string; slug: string };
  const base = `/workspaces/${workspace.id}`;
  const project = await create(`${base}/projects`, { name: "URL sweep" });
  const pid = project.id;
  expect(project.slug).toBe("url-sweep");
  const tid = (
    await create(`${base}/projects/${pid}/tasks`, { title: "Sweep" })
  ).id;
  const slugBase = `/w/${workspace.slug}`;
  const slugProject = `${slugBase}/p/url-sweep`;
  // Old id links redirect to the slug path, keeping the query string.
  for (const [path, target] of [
    ["/dashboard", "/dashboard"],
    ["/profile", "/profile"],
    ["/profile/security", "/profile/security"],
    ["/workspaces", "/workspaces"],
    [`${base}/settings`, `${slugBase}/settings`],
    [`${base}/projects`, `${slugBase}/projects`],
    [`${base}/projects/${pid}`, slugProject],
    [`${base}/projects/${pid}?view=board`, `${slugProject}?view=board`],
    [`${base}/projects/${pid}/analytics`, `${slugProject}/analytics`],
    [`${base}/projects/${pid}/tasks/${tid}`, `${slugProject}/tasks/${tid}`],
    [`${base}/my-tasks`, `${slugBase}/my-tasks`],
    [`${base}/reports`, `${slugBase}/reports`],
    [`${base}/members/${userId}`, `${slugBase}/members/${userId}`],
  ] as const) {
    await page.goto(path);
    await signedIn(page);
    await expect(page, path).toHaveURL(target);
    await page.goto(target);
    await signedIn(page);
    await expect(page, target).toHaveURL(target);
  }
  // Unknown or foreign slugs get the same not-found message as unknown ids.
  for (const path of [
    `/w/no-such-${randomUUID()}/settings`,
    `${slugBase}/p/no-such-project`,
    `${slugBase}/p/BAD`,
    "/w/BAD/settings",
    `${base}/projects/${randomUUID()}`,
  ]) {
    await page.goto(path);
    await expect(
      page.locator("#management-main [role=alert]"),
      path,
    ).toBeVisible();
  }
  await page.goto("/");
  await expect(page).toHaveURL("/dashboard");
  await signedIn(page);
  await page.goto("/login");
  await expect(page).toHaveURL("/dashboard");
  await signedIn(page);
  // Replaced, not pushed: going back must not bounce through /login.
  await page.goBack();
  await expect(page).not.toHaveURL("/login");
});

test("a token still in memory does not prove a session on a guest page", async ({
  page,
  context,
}) => {
  await register(context.request, `stale-${randomUUID()}@example.test`);
  await page.goto("/dashboard");
  await signedIn(page);
  await context.clearCookies();
  // Client-side navigation keeps the in-memory access token.
  await page.evaluate(() =>
    (
      window as unknown as { next: { router: { push(path: string): void } } }
    ).next.router.push("/login"),
  );
  await expect(page.locator("#email")).toBeVisible();
  await expect(page).toHaveURL("/login");
});
