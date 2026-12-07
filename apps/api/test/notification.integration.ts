import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout } from "node:timers/promises";
import { config } from "dotenv";
import { createApp } from "../src/app";
import { parseEnv } from "../src/config";
import {
  queueNotification,
  NotificationService,
} from "../src/notification.service";
import { PrismaService } from "../src/prisma.service";

config({ path: "../../.env", quiet: true });
async function run() {
  const env = parseEnv({ ...process.env, NODE_ENV: "test" });
  if (!new URL(env.DATABASE_URL).pathname.endsWith("_test"))
    throw new Error("Dedicated test database required");
  const app = await createApp(env);
  await app.listen(0, "127.0.0.1");
  const base = (await app.getUrl()) + "/api";
  const db = app.get(PrismaService);
  const service = app.get(NotificationService);
  const users: string[] = [];
  const workspaces: string[] = [];
  async function request(path: string, token: string, body?: unknown) {
    return fetch(base + path, {
      method: body === undefined ? "GET" : "POST",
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
      name: "Notification QA",
      password: "test-password-12345",
      workspaceName: "Notification QA",
    });
    assert.equal(response.status, 201);
    const token = ((await response.json()) as { accessToken: string })
      .accessToken;
    const user = await db.user.findUniqueOrThrow({ where: { email } });
    const workspace = await db.membership.findFirstOrThrow({
      where: { userId: user.id },
    });
    users.push(user.id);
    workspaces.push(workspace.workspaceId);
    return { token, id: user.id };
  }
  try {
    const owner = await register();
    const recipient = await register();
    const outsider = await register();
    const wid = workspaces[0]!;
    const preferencePath = `/workspaces/${wid}/notifications/preferences`;
    assert.deepEqual(service.providerStatus(), {
      inApp: true,
      email: service.providerStatus().email,
    });
    for (const zalo of [true, false]) {
      const response = await fetch(base + preferencePath, {
        method: "PATCH",
        headers: {
          Origin: env.WEB_ORIGIN,
          Authorization: `Bearer ${owner.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ inApp: true, email: false, zalo }),
      });
      assert.equal(response.status, 400);
    }
    await service.setPreference(owner.id, { inApp: true, email: false });
    assert.equal("zalo" in (await service.preference(owner.id)), false);
    for (const path of [
      "/auth/zalo",
      `/workspaces/${wid}/notifications/zalo`,
      "/webhooks/zalo",
    ]) {
      assert.equal((await request(path, owner.token)).status, 404);
      assert.equal((await request(path, owner.token, {})).status, 404);
    }

    await db.membership.create({
      data: { userId: recipient.id, workspaceId: wid, role: "MEMBER" },
    });
    const projectResponse = await request(
      `/workspaces/${wid}/projects`,
      owner.token,
      { name: "Private notifications", visibility: "PRIVATE" },
    );
    assert.equal(projectResponse.status, 201);
    const project = (await projectResponse.json()) as { id: string };
    await db.$transaction(async (tx) => {
      await queueNotification(tx, {
        workspaceId: wid,
        projectId: project.id,
        actorId: owner.id,
        recipientId: recipient.id,
        kind: "TEST_PRIVATE",
      });
      await queueNotification(tx, {
        workspaceId: wid,
        projectId: project.id,
        actorId: owner.id,
        recipientId: outsider.id,
        kind: "TEST_OUTSIDER",
      });
    });
    assert.equal(
      await db.notificationOutbox.count({ where: { workspaceId: wid } }),
      0,
    );
    await db.projectMember.create({
      data: { projectId: project.id, workspaceId: wid, userId: recipient.id },
    });
    await assert.rejects(
      db.$transaction(async (tx) => {
        await queueNotification(tx, {
          workspaceId: wid,
          projectId: project.id,
          actorId: owner.id,
          recipientId: recipient.id,
          kind: "ROLLED_BACK",
        });
        throw new Error("rollback");
      }),
    );
    assert.equal(
      await db.notificationOutbox.count({ where: { workspaceId: wid } }),
      0,
    );
    await db.$transaction(async (tx) => {
      await queueNotification(tx, {
        workspaceId: wid,
        projectId: project.id,
        actorId: owner.id,
        recipientId: recipient.id,
        kind: "COMMENT_RECEIVED",
      });
    });
    const deadline = Date.now() + 15000;
    while (
      !(await db.notification.count({ where: { workspaceId: wid } })) &&
      Date.now() < deadline
    )
      await setTimeout(100);
    const item = await db.notification.findFirstOrThrow({
      where: { workspaceId: wid, recipientId: recipient.id },
    });
    await Promise.all([service.deliver(), service.deliver()]);
    assert.equal(
      (await service.list(wid, recipient.id, { unread: "true" })).unreadCount,
      1,
    );
    assert.equal(
      (await request(`/workspaces/${wid}/notifications`, outsider.token))
        .status,
      404,
    );
    await service.deliver();
    assert.equal(
      await db.notification.count({ where: { outboxId: item.outboxId } }),
      1,
    );
    await service.read(wid, recipient.id, item.id);
    assert.equal(
      (await service.list(wid, recipient.id, { unread: "true" })).unreadCount,
      0,
    );
    const taskResponse = await request(
      `/workspaces/${wid}/projects/${project.id}/tasks`,
      owner.token,
      {
        title: "Reminder QA",
        assigneeIds: [recipient.id],
        dueAt: "2026-12-04T00:00:00.000Z",
      },
    );
    assert.equal(taskResponse.status, 201);
    await Promise.all([
      service.queueReminders(new Date("2026-12-03T12:00:00.000Z")),
      service.queueReminders(new Date("2026-12-03T12:00:00.000Z")),
    ]);
    assert.equal(
      await db.notificationOutbox.count({
        where: { workspaceId: wid, kind: "DEADLINE_APPROACHING" },
      }),
      1,
    );
    await service.queueReminders(new Date("2026-12-05T12:00:00.000Z"));
    assert.equal(
      await db.notificationOutbox.count({
        where: { workspaceId: wid, kind: "TASK_OVERDUE" },
      }),
      1,
    );
    await db.projectMember.delete({
      where: {
        projectId_userId_workspaceId: {
          projectId: project.id,
          userId: recipient.id,
          workspaceId: wid,
        },
      },
    });
    assert.equal((await service.list(wid, recipient.id, {})).items.length, 0);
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
