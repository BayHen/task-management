import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";

const api = "http://localhost:4100/api";
const origin = "http://localhost:3100";
const minute = 60000;
// Scheduling timezone is Asia/Ho_Chi_Minh (UTC+7, no DST).
const vn = (ms: number, days = 0) => {
  const iso = new Date(ms + 7 * 3600000 + days * 86400000).toISOString();
  return { day: iso.slice(0, 10), time: iso.slice(11, 16) };
};
const start = (day: string) => `${day}T00:00:00+07:00`;
const end = (day: string) => `${day}T23:59:59.999+07:00`;

test("deadline indicators, live transitions and conditional deadline inputs", async ({
  page,
  context,
}) => {
  test.setTimeout(180000);
  const registration = await context.request.post(`${api}/auth/register`, {
    headers: { Origin: origin },
    data: {
      email: `${randomUUID()}@example.test`,
      password: "synthetic-deadline-password-12345",
      name: "Deadline QA",
      workspaceName: "Deadline QA",
    },
  });
  expect(registration.status()).toBe(201);
  const { accessToken } = (await registration.json()) as {
    accessToken: string;
  };
  const headers = { Origin: origin, Authorization: `Bearer ${accessToken}` };
  const wid = (
    (await (
      await context.request.get(`${api}/workspaces`, { headers })
    ).json()) as { workspace: { id: string } }[]
  )[0]!.workspace.id;
  const projects = `${api}/workspaces/${wid}/projects`;
  const project = await context.request.post(projects, {
    headers,
    data: { name: "Deadline project" },
  });
  expect(project.status()).toBe(201);
  const { id: pid } = (await project.json()) as { id: string };
  const tasks = `${projects}/${pid}/tasks`;
  const now = Date.now();
  async function multiDay(title: string, at: number) {
    const due = vn(at);
    const response = await context.request.post(tasks, {
      headers,
      data: {
        title,
        startAt: start(vn(at, -1).day),
        dueAt: end(due.day),
        completionTime: due.time,
      },
    });
    expect(response.status()).toBe(201);
    return (await response.json()) as {
      deadlineAt: string;
      id: string;
      version: number;
      createdAt: string;
    };
  }
  await multiDay("Due soon task", now + 5 * minute);
  const expired = await multiDay("Overdue task", now - 3 * minute);
  const done = await multiDay("Finished task", now - 5 * minute);
  expect(
    (
      await context.request.post(`${tasks}/${done.id}/transition`, {
        headers,
        data: { version: done.version, status: "DONE" },
      })
    ).status(),
  ).toBe(201);
  const boundary = await multiDay("Boundary task", now + 13 * minute);
  const later = vn(now, 2).day;
  const onTrack = await context.request.post(tasks, {
    headers,
    data: {
      title: "On track task",
      startAt: start(vn(now).day),
      dueAt: end(later),
      completionTime: "17:30",
    },
  });
  expect(onTrack.status()).toBe(201);

  await page.clock.install({ time: now });
  await page.goto(`/workspaces/${wid}/projects/${pid}`);
  await page.getByRole("button", { name: "Kanban", exact: true }).click();
  const card = (title: string) =>
    page.locator(".kanban-card").filter({ hasText: title });
  const badge = (title: string) => card(title).locator(".deadline-badge");

  await expect(badge("Due soon task")).toHaveAttribute(
    "data-state",
    "due-soon",
  );
  await expect(badge("Due soon task")).toContainText("Sắp quá hạn");
  await expect(badge("Overdue task")).toHaveAttribute("data-state", "overdue");
  await expect(badge("Overdue task")).toContainText("Quá hạn");
  await expect(card("Finished task")).toBeVisible();
  await expect(badge("Finished task")).toHaveCount(0);
  await expect(badge("On track task")).toHaveCount(0);
  await expect(card("On track task")).toContainText("· 17:30");
  // The indicator sits with the avatars, above the workflow status selector.
  await expect(
    card("Overdue task").locator(".kanban-card-people .deadline-badge"),
  ).toBeVisible();

  // Live transitions without reloading: 10-minute threshold, then expiry.
  await expect(badge("Boundary task")).toHaveCount(0);
  const boundaryAt = Date.parse(boundary.deadlineAt);
  await page.clock.pauseAt(boundaryAt - 10 * minute - 1);
  await expect(badge("Boundary task")).toHaveCount(0);
  // The view's timer fires exactly 25ms after each boundary; Playwright maps wall
  // time to timer ticks with sub-ms float rounding, so advance 27ms, not 26.
  await page.clock.runFor(27);
  await expect(badge("Boundary task")).toHaveAttribute(
    "data-state",
    "due-soon",
  );
  await expect(badge("Boundary task")).toHaveCSS(
    "color",
    /rgb\((137, 89, 0|242, 202, 114)\)/,
  );
  await page.clock.runFor(10 * minute - 27);
  await expect(badge("Boundary task")).toHaveAttribute(
    "data-state",
    "due-soon",
  );
  await page.clock.runFor(27);
  await expect(badge("Boundary task")).toHaveAttribute("data-state", "overdue");
  await expect(badge("Boundary task")).toHaveCSS(
    "color",
    /rgb\((197, 40, 40|255, 170, 165)\)/,
  );

  // Conditional inputs in the create dialog.
  await page.clock.resume();
  await page
    .locator(".kanban-column-actions button", { hasText: "Tạo công việc" })
    .first()
    .click();
  const dialog = page.getByRole("dialog");
  const effort = dialog.getByLabel("Ước lượng công sức (phút)");
  const completion = dialog.getByRole("group", {
    name: "Giờ hoàn thành (24h)",
  });
  await expect(effort).toHaveCount(0);
  await expect(completion).toHaveCount(0);
  const first = vn(now, 3).day;
  const second = vn(now, 5).day;
  await dialog.getByLabel("Ngày bắt đầu").fill(first);
  await dialog.getByLabel("Hạn chót").fill(first);
  await expect(effort).toBeVisible();
  await expect(completion).toHaveCount(0);
  await dialog.getByLabel("Hạn chót").fill(second);
  await expect(effort).toHaveCount(0);
  await expect(completion).toBeVisible();
  const hour = completion.getByLabel("Giờ", { exact: true });
  const minuteSelect = completion.getByLabel("Phút", { exact: true });
  await expect(hour).toHaveValue("17");
  await expect(minuteSelect).toHaveValue("00");
  await expect(completion).not.toContainText(/AM|PM/);
  await dialog.getByLabel("Ngày bắt đầu").fill("");
  await expect(effort).toHaveCount(0);
  await expect(completion).toHaveCount(0);
  await dialog.getByLabel("Ngày bắt đầu").fill(first);
  await expect(completion).toBeVisible();
  await hour.selectOption("09");
  await minuteSelect.selectOption("05");
  await dialog.getByLabel("Tiêu đề").fill("Created multi-day task");
  const created = page.waitForResponse(
    (r) =>
      r.url().endsWith(`/projects/${pid}/tasks`) &&
      r.request().method() === "POST",
  );
  await dialog.getByRole("button", { name: "Tạo", exact: true }).click();
  const body = (await (await created).json()) as {
    deadlineAt: string;
    completionTime: string;
    estimatedMinutes: number | null;
  };
  expect(body.completionTime).toBe("09:05");
  expect(body.estimatedMinutes).toBeNull();
  expect(body.deadlineAt).toBe(
    new Date(`${second}T09:05:00+07:00`).toISOString(),
  );
  await expect(card("Created multi-day task")).toContainText("· 09:05");

  // Detail panel shows the active mode, exact deadline and the time left.
  const filter = page.getByRole("checkbox", { name: "Quá hạn", exact: true });
  await filter.check();
  await expect(card("On track task")).toHaveCount(0);
  await expect(card("Finished task")).toHaveCount(0);
  await expect(card("Overdue task")).toBeVisible();
  await filter.uncheck();
  await expect(card("On track task")).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(badge("Overdue task")).toBeVisible();
  // (The page clock now runs ~13 minutes ahead after the fast-forward above.)
  await card("Overdue task").locator(".kanban-card-title > button").click();
  const facts = page.locator(".task-facts");
  await expect(facts).toContainText("Giờ hoàn thành");
  await expect(facts).toContainText("Thời hạn hoàn thành");
  await expect(facts).toContainText("Thời gian còn lại");
  await expect(facts.locator(".deadline-badge")).toHaveAttribute(
    "data-state",
    "overdue",
  );
  const form = page.locator(".task-properties-form");
  const due = form.getByLabel("Hạn chót");
  const duration = form.getByLabel("Ước lượng công sức (phút)");
  await due.fill(await form.getByLabel("Ngày bắt đầu").inputValue());
  await expect(
    form.getByRole("group", { name: "Giờ hoàn thành (24h)" }),
  ).toHaveCount(0);
  for (const minutes of [60, 90]) {
    await duration.fill(String(minutes));
    const saved = page.waitForResponse(
      (r) =>
        r.url() === `${tasks}/${expired.id}` &&
        r.request().method() === "PATCH",
    );
    await form.getByRole("button", { name: "Lưu thay đổi" }).click();
    const response = await saved;
    expect(response.ok()).toBeTruthy();
    expect((await response.json()).deadlineAt).toBe(
      new Date(Date.parse(expired.createdAt) + minutes * minute).toISOString(),
    );
    await expect(facts).toContainText(`${minutes} phút`);
    await expect(facts.locator(".deadline-badge")).toHaveCount(0);
  }
});
