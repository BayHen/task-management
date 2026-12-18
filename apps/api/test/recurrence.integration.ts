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
  async function taskVersion(id: string) {
    return (await db.task.findUniqueOrThrow({ where: { id } })).version;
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
    assert.deepEqual(await empty.json(), {
      version: await taskVersion(task.id),
      item: null,
    });
    const schedule = {
      version: await taskVersion(task.id),
      unit: "DAILY",
      interval: 1,
      timezone: "Asia/Ho_Chi_Minh",
      anchorDate: "2026-12-01",
      endDate: "2026-12-03",
    };
    const { version: _version, ...unversioned } = schedule;
    void _version;
    assert.equal(
      (await request(path, owner.token, unversioned, "PUT")).status,
      400,
    );
    const race = await Promise.all([
      request(path, owner.token, schedule, "PUT"),
      request(path, owner.token, schedule, "PUT"),
    ]);
    assert.deepEqual(race.map((r) => r.status).sort(), [200, 409]);
    const current = (await (await request(path, owner.token)).json()) as {
      version: number;
      item: { unit: string } | null;
    };
    assert.equal(current.version, schedule.version + 1);
    assert.equal(current.item?.unit, "DAILY");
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
    const beforePause = await taskVersion(task.id);
    assert.equal((await request(path + "/pause", owner.token, {})).status, 201);
    // A form opened before the pause must not silently resume the schedule.
    assert.equal(
      (
        await request(
          path,
          owner.token,
          { ...schedule, version: beforePause },
          "PUT",
        )
      ).status,
      409,
    );
    assert.ok(
      (await db.taskRecurrence.findUniqueOrThrow({ where: { id: rule.id } }))
        .pausedAt,
    );
    assert.equal(
      (await request(path + "/resume", owner.token, {})).status,
      201,
    );

    // P2-05: same-day occurrences derive their own deadline from their own createdAt.
    const tasksPath = `/workspaces/${wid}/projects/${project.id}/tasks`;
    const today = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
    const vnMidnight = new Date(`${today}T00:00:00+07:00`).getTime() + 86400000;
    const utcDay = new Date().toISOString().slice(0, 10);
    async function sameDayRecurring(
      title: string,
      estimatedMinutes: number,
      timezone = "Asia/Ho_Chi_Minh",
    ) {
      const created = await request(tasksPath, owner.token, {
        title,
        startAt: `${today}T00:00:00+07:00`,
        dueAt: `${today}T23:59:59.999+07:00`,
        estimatedMinutes,
      });
      assert.equal(created.status, 201);
      const source = await db.task.findUniqueOrThrow({
        where: { id: ((await created.json()) as { id: string }).id },
      });
      assert.equal(
        source.deadlineAt?.getTime(),
        source.createdAt.getTime() + estimatedMinutes * 60000,
      );
      const saved = await request(
        `${tasksPath}/${source.id}/recurrence`,
        owner.token,
        {
          version: source.version,
          unit: "DAILY",
          interval: 1,
          timezone,
          anchorDate: timezone === "UTC" ? utcDay : today,
          endDate: timezone === "UTC" ? utcDay : today,
        },
        "PUT",
      );
      assert.equal(saved.status, 200);
      return source;
    }
    // Crosses VN midnight: the computed instant is kept, never clamped to the day.
    const crossing = Math.ceil((vnMidnight - Date.now()) / 60000) + 120;
    const sources = [
      await sameDayRecurring("Recurring 90m", 90),
      await sameDayRecurring("Recurring midnight", crossing),
      await sameDayRecurring("UTC recurring 90m", 90, "UTC"),
    ];
    await Promise.all([
      service.processDue(),
      secondWorker.processDue(),
      service.processDue(),
    ]);
    await service.processDue();
    for (const source of sources) {
      const occurrences = await db.taskOccurrence.findMany({
        where: { recurrence: { sourceTaskId: source.id } },
        include: { task: true },
      });
      assert.equal(occurrences.length, 1);
      const occurrence = occurrences[0]!.task;
      const day = source === sources[2] ? utcDay : today;
      assert.equal(
        occurrence.startAt?.getTime(),
        Date.parse(day + "T00:00:00+07:00"),
      );
      assert.equal(
        occurrence.dueAt?.getTime(),
        Date.parse(day + "T23:59:59.999+07:00"),
      );
      assert.equal(
        await db.task.count({
          where: { projectId: project.id, title: source.title },
        }),
        2,
      );
      assert.ok(Math.abs(occurrence.createdAt.getTime() - Date.now()) < 60000);
      assert.ok(occurrence.createdAt.getTime() > source.createdAt.getTime());
      assert.equal(occurrence.estimatedMinutes, source.estimatedMinutes);
      assert.equal(
        occurrence.deadlineAt?.getTime(),
        occurrence.createdAt.getTime() + source.estimatedMinutes! * 60000,
      );
      assert.notEqual(
        occurrence.deadlineAt?.getTime(),
        source.deadlineAt?.getTime(),
      );
    }
    const crossed = await db.taskOccurrence.findFirstOrThrow({
      where: { recurrence: { sourceTaskId: sources[1]!.id } },
      include: { task: true },
    });
    assert.ok(crossed.task.deadlineAt!.getTime() > vnMidnight);

    // A multi-day template must retain a usable local completion time.
    const tomorrow = new Date(vnMidnight + 7 * 3600000)
      .toISOString()
      .slice(0, 10);
    const fixed = await request(tasksPath, owner.token, {
      title: "Recurring fixed time",
      startAt: `${today}T00:00:00+07:00`,
      dueAt: `${tomorrow}T23:59:59.999+07:00`,
      completionTime: "09:05",
    });
    assert.equal(fixed.status, 201);
    const template = (await fixed.json()) as { id: string };
    const fixedRule = await request(
      `${tasksPath}/${template.id}/recurrence`,
      owner.token,
      {
        version: await taskVersion(template.id),
        unit: "DAILY",
        interval: 1,
        timezone: "Asia/Ho_Chi_Minh",
        anchorDate: today,
        endDate: today,
      },
      "PUT",
    );
    assert.equal(fixedRule.status, 200);
    await Promise.all([service.processDue(), secondWorker.processDue()]);
    const { task: generatedFixed } = await db.taskOccurrence.findFirstOrThrow({
      where: { recurrence: { sourceTaskId: template.id } },
      include: { task: true },
    });
    assert.equal(generatedFixed.completionTime, "09:05");
    assert.equal(
      generatedFixed.dueAt!.getTime() - generatedFixed.startAt!.getTime(),
      2 * 86400000 - 1,
    );
    const utcRule = await request(
      `${tasksPath}/${template.id}/recurrence`,
      owner.token,
      {
        version: await taskVersion(template.id),
        unit: "DAILY",
        interval: 1,
        timezone: "UTC",
        anchorDate: "2026-01-01",
        endDate: "2026-01-01",
      },
      "PUT",
    );
    assert.equal(utcRule.status, 200);
    await Promise.all([service.processDue(), secondWorker.processDue()]);
    const utcFixed = await db.task.findFirstOrThrow({
      where: {
        projectId: project.id,
        title: "Recurring fixed time",
        startAt: new Date("2026-01-01T00:00:00+07:00"),
      },
    });
    assert.equal(
      utcFixed.dueAt?.getTime(),
      Date.parse("2026-01-02T23:59:59.999+07:00"),
    );
    assert.equal(utcFixed.completionTime, "09:05");
    assert.equal(
      utcFixed.deadlineAt?.getTime(),
      Date.parse("2026-01-02T09:05:00+07:00"),
    );
    const dueDay = new Date(generatedFixed.dueAt!.getTime() + 7 * 3600000)
      .toISOString()
      .slice(0, 10);
    assert.equal(
      generatedFixed.deadlineAt?.toISOString(),
      new Date(`${dueDay}T09:05:00+07:00`).toISOString(),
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
