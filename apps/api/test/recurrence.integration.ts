import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { config } from "dotenv";
import { createApp } from "../src/app";
import { parseEnv } from "../src/config";
import { PermissionService } from "../src/permission.service";
import { PrismaService } from "../src/prisma.service";
import { RecurrenceService } from "../src/recurrence.service";

config({ path: "../../.env", quiet: true });
async function run() {
  const env = parseEnv({ ...process.env, NODE_ENV: "test" });
  if (!new URL(env.DATABASE_URL).pathname.endsWith("_test"))
    throw new Error("Dedicated test database required");
  const app = await createApp(env);
  await app.listen(0, "127.0.0.1");
  const base = (await app.getUrl()) + "/api";
  const db = app.get(PrismaService);
  const service = app.get(RecurrenceService);
  const secondWorker = new RecurrenceService(db, app.get(PermissionService));
  const users: string[] = [];
  const workspaces: string[] = [];
  async function request(
    path: string,
    token: string,
    body?: unknown,
    method = body === undefined ? "GET" : "POST",
  ) {
    return fetch(base + path, {
      method,
      headers: {
        Origin: env.WEB_ORIGIN,
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }
  async function register() {
    const email = `${randomUUID()}@example.test`;
    const response = await request("/auth/register", "", {
      email,
      name: "Recurrence QA",
      password: "test-password-12345",
      workspaceName: "Recurrence QA",
    });
    assert.equal(response.status, 201);
    const token = ((await response.json()) as { accessToken: string })
      .accessToken;
    const user = await db.user.findUniqueOrThrow({ where: { email } });
    const membership = await db.membership.findFirstOrThrow({
      where: { userId: user.id },
    });
    users.push(user.id);
    workspaces.push(membership.workspaceId);
    return { token, id: user.id };
  }
  try {
    const owner = await register();
    const outsider = await register();
    const wid = workspaces[0]!;
    const projectResponse = await request(
      `/workspaces/${wid}/projects`,
      owner.token,
      { name: "Recurring QA", visibility: "PRIVATE" },
    );
    assert.equal(projectResponse.status, 201);
    const project = (await projectResponse.json()) as { id: string };
    const taskResponse = await request(
      `/workspaces/${wid}/projects/${project.id}/tasks`,
      owner.token,
      { title: "Repeat me", dueAt: "2026-12-04T16:59:59.999Z" },
    );
    assert.equal(taskResponse.status, 201);
    const task = (await taskResponse.json()) as { id: string };
    const path = `/workspaces/${wid}/projects/${project.id}/tasks/${task.id}/recurrence`;
    assert.equal((await request(path, outsider.token)).status, 404);
    const empty = await request(path, owner.token);
    assert.equal(empty.status, 200);
    assert.deepEqual(await empty.json(), { item: null });
    const saved = await request(
      path,
      owner.token,
      {
        unit: "DAILY",
        interval: 1,
        timezone: "Asia/Ho_Chi_Minh",
        anchorDate: "2026-12-01",
        endDate: "2026-12-03",
      },
      "PUT",
    );
    assert.equal(saved.status, 200);
    await Promise.all([
      service.processDue(new Date("2026-12-03T12:00:00Z")),
      secondWorker.processDue(new Date("2026-12-03T12:00:00Z")),
    ]);
    const rule = await db.taskRecurrence.findUniqueOrThrow({
      where: { sourceTaskId: task.id },
    });
    assert.equal(
      await db.taskOccurrence.count({ where: { recurrenceId: rule.id } }),
      3,
    );
    assert.equal(
      await db.task.count({
        where: { workspaceId: wid, projectId: project.id },
      }),
      4,
    );
    const generated = await db.taskOccurrence.findMany({
      where: { recurrenceId: rule.id },
      include: { task: true },
      orderBy: { date: "asc" },
    });
    assert.equal(generated[0]!.task.status, "TODO");
    assert.equal(
      generated[0]!.task.dueAt?.toISOString(),
      "2026-12-01T16:59:59.999Z",
    );
    assert.equal(
      await db.taskAttachment.count({
        where: { taskId: generated[0]!.taskId },
      }),
      0,
    );
    await service.processDue(new Date("2026-12-03T12:00:00Z"));
    assert.equal(
      await db.taskOccurrence.count({ where: { recurrenceId: rule.id } }),
      3,
    );
    assert.equal((await request(path + "/pause", owner.token, {})).status, 201);
    assert.ok(
      (await db.taskRecurrence.findUniqueOrThrow({ where: { id: rule.id } }))
        .pausedAt,
    );
    assert.equal(
      (await request(path + "/resume", owner.token, {})).status,
      201,
    );
  } finally {
    for (const workspaceId of workspaces)
      await db.workspace.deleteMany({ where: { id: workspaceId } });
    for (const id of users) await db.user.deleteMany({ where: { id } });
    await app.close();
  }
}
run().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
