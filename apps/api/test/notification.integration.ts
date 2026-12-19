import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout } from "node:timers/promises";
import { config } from "dotenv";
import { createApp } from "../src/app";
import { parseEnv } from "../src/config";
import {
  queueDeadlineNotice,
  queueNotification,
  NotificationService,
} from "../src/notification.service";
import { PrismaService } from "../src/prisma.service";
import { vietnamDayStart } from "../src/analytics-input";
import { EmailService } from "../src/email.service";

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
    const unread = await service.list(wid, recipient.id, { unread: "true" });
    assert.equal(unread.unreadCount, 1);
    assert.equal("outboxId" in unread.items[0]!, false);
    assert.ok(unread.items[0]!.actor);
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
    // Due 07:00 VN on Dec 4; at 12:00 VN the same day it is due today, not overdue.
    await service.queueReminders(new Date("2026-12-04T05:00:00.000Z"));
    assert.equal(
      await db.notificationOutbox.count({
        where: { workspaceId: wid, kind: "TASK_OVERDUE" },
      }),
      0,
    );
    await service.queueReminders(new Date("2026-12-05T12:00:00.000Z"));
    assert.equal(
      await db.notificationOutbox.count({
        where: { workspaceId: wid, kind: "TASK_OVERDUE" },
      }),
      1,
    );
    // Time-specific deadlines: one event per stage and deadline revision.
    const tasksPath = `/workspaces/${wid}/projects/${project.id}/tasks`;
    async function patch(id: string, body: Record<string, unknown>) {
      const response = await fetch(`${base}${tasksPath}/${id}`, {
        method: "PATCH",
        headers: {
          Origin: env.WEB_ORIGIN,
          Authorization: `Bearer ${owner.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      });
      return {
        status: response.status,
        task: (await response.json()) as TaskBody,
      };
    }
    type TaskBody = {
      id: string;
      version: number;
      createdAt: string;
      deadlineAt: string | null;
      deadlineMode: string;
      overdue: boolean;
    };
    const vnDay = (offsetDays: number, at = Date.now()) =>
      new Date(at + 7 * 3600000 + offsetDays * 86400000)
        .toISOString()
        .slice(0, 10);
    const multiResponse = await request(tasksPath, owner.token, {
      title: "Multi-day deadline QA",
      assigneeIds: [recipient.id],
      startAt: `${vnDay(0)}T00:00:00+07:00`,
      dueAt: `${vnDay(2)}T23:59:59.999+07:00`,
      completionTime: "17:30",
      estimatedMinutes: 240,
    });
    assert.equal(multiResponse.status, 201);
    let multi = (await multiResponse.json()) as TaskBody;
    assert.equal(multi.deadlineMode, "FIXED_COMPLETION_TIME");
    let multiDeadline = new Date(`${vnDay(2)}T17:30:00+07:00`);
    assert.equal(multi.deadlineAt, multiDeadline.toISOString());
    const outboxFor = (taskId: string, kind: string, deadlineAt?: Date) =>
      db.notificationOutbox.count({
        where: { taskId, kind, ...(deadlineAt ? { deadlineAt } : {}) },
      });
    const at = (ms: number) => new Date(multiDeadline.getTime() + ms);
    await service.queueDeadlines(at(-11 * 60000));
    assert.equal(await outboxFor(multi.id, "DEADLINE_APPROACHING"), 0);
    await Promise.all([
      service.queueDeadlines(at(-10 * 60000)),
      service.queueDeadlines(at(-10 * 60000)),
    ]);
    assert.equal(await outboxFor(multi.id, "DEADLINE_APPROACHING"), 1);
    await service.queueDeadlines(at(0));
    await service.queueDeadlines(at(60000));
    assert.equal(await outboxFor(multi.id, "TASK_OVERDUE"), 1);
    assert.equal(
      await outboxFor(multi.id, "DEADLINE_APPROACHING", multiDeadline),
      1,
    );

    // A new completion time is a new revision; a stale event is dropped at delivery.
    const revised = await patch(multi.id, {
      completionTime: "18:00",
      version: multi.version,
    });
    assert.equal(revised.status, 200);
    const previousDeadline = multiDeadline;
    multi = revised.task;
    multiDeadline = new Date(`${vnDay(2)}T18:00:00+07:00`);
    assert.equal(multi.deadlineAt, multiDeadline.toISOString());
    assert.equal(
      (await db.task.findUniqueOrThrow({ where: { id: multi.id } }))
        .deadlineNotice,
      "NONE",
    );
    const stale = await db.notificationOutbox.create({
      data: {
        workspaceId: wid,
        projectId: project.id,
        taskId: multi.id,
        actorId: owner.id,
        recipientId: recipient.id,
        kind: "TASK_OVERDUE",
        deadlineAt: previousDeadline,
      },
    });
    await service.deliver();
    const staleRow = await db.notificationOutbox.findUniqueOrThrow({
      where: { id: stale.id },
    });
    assert.ok(staleRow.processedAt);
    assert.equal(staleRow.lastError, "Deadline superseded");
    assert.equal(
      await db.notification.count({ where: { outboxId: stale.id } }),
      0,
    );
    // Already expired when first evaluated: only the overdue event is sent.
    await service.queueDeadlines(at(5 * 60000));
    assert.equal(
      await outboxFor(multi.id, "DEADLINE_APPROACHING", multiDeadline),
      0,
    );
    assert.equal(await outboxFor(multi.id, "TASK_OVERDUE", multiDeadline), 1);

    // Same-day: createdAt + estimate; under 10 minutes notifies immediately.
    const sameResponse = await request(tasksPath, owner.token, {
      title: "Same-day deadline QA",
      assigneeIds: [recipient.id],
      startAt: `${vnDay(0)}T00:00:00+07:00`,
      dueAt: `${vnDay(0)}T23:59:59.999+07:00`,
      estimatedMinutes: 5,
      completionTime: "08:00",
    });
    assert.equal(sameResponse.status, 201);
    const same = (await sameResponse.json()) as TaskBody;
    assert.equal(same.deadlineMode, "ESTIMATED_DURATION");
    assert.equal(
      Date.parse(same.deadlineAt!),
      Date.parse(same.createdAt) + 5 * 60000,
    );
    assert.equal(await outboxFor(same.id, "DEADLINE_APPROACHING"), 1);
    const longer = await patch(same.id, {
      estimatedMinutes: 60,
      version: same.version,
    });
    assert.equal(longer.status, 200);
    assert.equal(longer.task.createdAt, same.createdAt);
    assert.equal(
      Date.parse(longer.task.deadlineAt!),
      Date.parse(same.createdAt) + 60 * 60000,
    );
    assert.equal(
      (
        await patch(same.id, {
          estimatedMinutes: 0,
          version: longer.task.version,
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await patch(same.id, {
          completionTime: "24:00",
          version: longer.task.version,
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await patch(same.id, {
          startAt: `${vnDay(1)}T00:00:00+07:00`,
          version: longer.task.version,
        })
      ).status,
      400,
    );

    // Overdue filter uses the exact time, not the end of the due day.
    const passed = new Date(Date.now() - 2 * 60000);
    const hhmm = new Date(passed.getTime() + 7 * 3600000)
      .toISOString()
      .slice(11, 16);
    const expiredResponse = await request(tasksPath, owner.token, {
      title: "Expired today QA",
      assigneeIds: [recipient.id],
      startAt: `${vnDay(-1, passed.getTime())}T00:00:00+07:00`,
      dueAt: `${vnDay(0, passed.getTime())}T23:59:59.999+07:00`,
      completionTime: hhmm,
    });
    assert.equal(expiredResponse.status, 201);
    const expired = (await expiredResponse.json()) as TaskBody;
    assert.equal(expired.overdue, true);
    assert.equal(await outboxFor(expired.id, "TASK_OVERDUE"), 1);
    assert.equal(await outboxFor(expired.id, "DEADLINE_APPROACHING"), 0);
    const overdueIds = (
      (await (
        await request(`${tasksPath}?overdue=true&pageSize=100`, owner.token)
      ).json()) as { items: { id: string }[] }
    ).items.map((task) => task.id);
    assert.ok(overdueIds.includes(expired.id));
    assert.ok(!overdueIds.includes(multi.id));
    const notOverdueIds = (
      (await (
        await request(`${tasksPath}?overdue=false&pageSize=100`, owner.token)
      ).json()) as { items: { id: string }[] }
    ).items.map((task) => task.id);
    assert.ok(!notOverdueIds.includes(expired.id));
    assert.ok(notOverdueIds.includes(multi.id));
    const inbox = await service.list(wid, recipient.id, { pageSize: 100 });
    assert.ok(
      inbox.items.every(
        (item) => !item.deadlineAt || item.taskTitle !== undefined,
      ),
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

    // ---- Smart-deadline regressions (fake email provider only; no real email) ----
    const emailService = app.get(EmailService);
    const originalEmail = {
      available: emailService.available,
      send: emailService.send,
    };
    const sent: string[] = [];
    emailService.available = () => true;
    emailService.send = async (mail: Parameters<EmailService["send"]>[0]) => {
      sent.push(mail.key);
      return `fake-${randomUUID()}`;
    };
    try {
      const lead = await register();
      const wid2 = workspaces[workspaces.length - 1]!;
      const members = [await register(), await register(), await register()];
      const [u1, u2, u3] = members as [
        (typeof members)[0],
        (typeof members)[0],
        (typeof members)[0],
      ];
      for (const member of members)
        await db.membership.create({
          data: { userId: member.id, workspaceId: wid2, role: "MEMBER" },
        });
      const project2 = (await (
        await request(`/workspaces/${wid2}/projects`, lead.token, {
          name: "Deadline regressions",
          visibility: "PRIVATE",
        })
      ).json()) as { id: string };
      for (const member of members)
        await db.projectMember.create({
          data: {
            projectId: project2.id,
            workspaceId: wid2,
            userId: member.id,
          },
        });
      const tasks2 = `/workspaces/${wid2}/projects/${project2.id}/tasks`;
      const call = (method: string, path: string, body?: unknown) =>
        fetch(base + path, {
          method,
          headers: {
            Origin: env.WEB_ORIGIN,
            Authorization: `Bearer ${lead.token}`,
            "Content-Type": "application/json",
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
      const patch2 = async (
        id: string,
        body: Record<string, unknown>,
        current: { version: number },
      ) => {
        const response = await call("PATCH", `${tasks2}/${id}`, {
          ...body,
          version: current.version,
        });
        return {
          status: response.status,
          task: (await response.json()) as TaskBody,
        };
      };
      const create = async (
        title: string,
        days: number,
        time: string,
        assigneeIds: string[],
      ) => {
        const response = await call("POST", tasks2, {
          title,
          assigneeIds,
          startAt: `${vnDay(0)}T00:00:00+07:00`,
          dueAt: `${vnDay(days)}T23:59:59.999+07:00`,
          completionTime: time,
        });
        assert.equal(response.status, 201);
        return (await response.json()) as TaskBody;
      };
      const revision = async (id: string) =>
        (await db.task.findUniqueOrThrow({ where: { id } })).deadlineRevision;
      const events = (taskId: string, kind: string, recipientId?: string) =>
        db.notificationOutbox.findMany({
          where: { taskId, kind, ...(recipientId ? { recipientId } : {}) },
          orderBy: { createdAt: "asc" },
        });
      async function until(done: () => Promise<boolean>) {
        for (let i = 0; i < 80 && !(await done()); i++) {
          await service.deliver();
          await setTimeout(50);
        }
        assert.ok(await done(), "delivery did not settle");
      }

      // 1. A -> B -> A: every revision is distinct; only the final one is delivered.
      const flip = await create("A-B-A", 3, "17:30", [u1.id]);
      const flipA = new Date(`${vnDay(3)}T17:30:00+07:00`);
      const flipB = new Date(`${vnDay(3)}T18:00:00+07:00`);
      const r0 = await revision(flip.id);
      await service.queueDeadlines(new Date(flipA.getTime() - 5 * 60000));
      const toB = await patch2(flip.id, { completionTime: "18:00" }, flip);
      assert.equal(toB.task.deadlineAt, flipB.toISOString());
      assert.equal(await revision(flip.id), r0 + 1);
      await service.queueDeadlines(new Date(flipB.getTime() - 5 * 60000));
      const backToA = await patch2(
        flip.id,
        { completionTime: "17:30" },
        toB.task,
      );
      assert.equal(backToA.task.deadlineAt, flipA.toISOString());
      assert.equal(await revision(flip.id), r0 + 2);
      await service.queueDeadlines(new Date(flipA.getTime() - 5 * 60000));
      const flipEvents = await events(flip.id, "DEADLINE_APPROACHING");
      assert.deepEqual(
        flipEvents.map((event) => event.deadlineRevision),
        [r0, r0 + 1, r0 + 2],
      );
      assert.equal(new Set(flipEvents.map((e) => e.dedupeKey)).size, 3);
      assert.equal(
        flipEvents[2]!.dedupeKey,
        `deadline:${flip.id}:${r0 + 2}:DUE_SOON:${u1.id}`,
      );
      assert.equal(flipEvents[2]!.deadlineAt?.getTime(), flipA.getTime());
      await until(async () =>
        (
          await db.notificationOutbox.findMany({
            where: { id: { in: flipEvents.map((event) => event.id) } },
          })
        ).every((event) => event.processedAt),
      );
      for (const stale of flipEvents.slice(0, 2)) {
        const row = await db.notificationOutbox.findUniqueOrThrow({
          where: { id: stale.id },
        });
        assert.equal(row.lastError, "Deadline superseded");
        assert.equal(
          await db.notification.count({ where: { outboxId: stale.id } }),
          0,
        );
      }
      assert.equal(
        await db.notification.count({ where: { outboxId: flipEvents[2]!.id } }),
        1,
      );

      // 2. Same revision: concurrent and repeated sweeps queue one event per recipient and stage.
      const once = await create("Idempotent", 4, "17:30", [u1.id, u2.id]);
      const onceAt = new Date(`${vnDay(4)}T17:30:00+07:00`);
      const sweep = (ms: number) =>
        service.queueDeadlines(new Date(onceAt.getTime() + ms));
      await Promise.all([sweep(-10 * 60000), sweep(-10 * 60000)]);
      await sweep(-10 * 60000);
      await Promise.all([sweep(60000), sweep(60000)]);
      await sweep(120000);
      for (const member of [u1, u2]) {
        assert.equal(
          (await events(once.id, "DEADLINE_APPROACHING", member.id)).length,
          1,
        );
        assert.equal(
          (await events(once.id, "TASK_OVERDUE", member.id)).length,
          1,
        );
      }

      // 3. Email revalidation: superseded deliveries are cancelled and never reach the provider.
      await service.setPreference(u1.id, { inApp: true, email: true });
      const scenarios: [string, (task: TaskBody) => Promise<unknown>][] = [
        [
          "email changed",
          () =>
            db.user.update({
              where: { id: u1.id },
              data: { email: randomUUID() + "@example.test" },
            }),
        ],
        [
          "access revoked",
          () =>
            db.projectMember.deleteMany({
              where: { projectId: project2.id, userId: u1.id },
            }),
        ],
        [
          "deadline changed",
          async (task) =>
            assert.equal(
              (await patch2(task.id, { completionTime: "18:00" }, task)).status,
              200,
            ),
        ],
        [
          "completed",
          async (task) =>
            db.task.update({
              where: { id: task.id },
              data: {
                status: "DONE",
                completedAt: new Date(),
                workflowStatusId: (
                  await db.projectTaskStatus.findFirstOrThrow({
                    where: { projectId: project2.id, category: "DONE" },
                  })
                ).id,
              },
            }),
        ],
        [
          "deleted",
          (task) =>
            db.task.update({
              where: { id: task.id },
              data: { deletedAt: new Date() },
            }),
        ],
        [
          "assignee removed",
          (task) =>
            db.taskAssignee.deleteMany({
              where: { taskId: task.id, userId: u1.id },
            }),
        ],
      ];
      for (const [name, mutate] of scenarios) {
        const recipientEmail = (
          await db.user.findUniqueOrThrow({ where: { id: u1.id } })
        ).email;
        const task = await create(`Email ${name}`, 20, "17:30", [u1.id]);
        const rev = await revision(task.id);
        const later = new Date(Date.now() + 3600000);
        const deliveries: { id: string; outboxId: string }[] = [];
        for (const status of ["PENDING", "RETRY"]) {
          const outbox = await db.notificationOutbox.create({
            data: {
              workspaceId: wid2,
              projectId: project2.id,
              taskId: task.id,
              actorId: lead.id,
              recipientId: u1.id,
              kind: "DEADLINE_APPROACHING",
              deadlineAt: new Date(task.deadlineAt!),
              deadlineRevision: rev,
              processedAt: new Date(),
            },
          });
          deliveries.push(
            await db.notificationDelivery.create({
              data: {
                outboxId: outbox.id,
                recipientEmail,
                provider: "EMAIL",
                status,
                nextAttemptAt: later,
                ...(status === "RETRY"
                  ? { attempts: 1, firstAttemptAt: new Date() }
                  : {}),
              },
            }),
          );
        }
        await mutate(task);
        await db.notificationDelivery.updateMany({
          where: { id: { in: deliveries.map((delivery) => delivery.id) } },
          data: { nextAttemptAt: new Date(Date.now() - 1000) },
        });
        await until(
          async () =>
            (await db.notificationDelivery.count({
              where: {
                id: { in: deliveries.map((delivery) => delivery.id) },
                status: { in: ["PENDING", "RETRY", "SENDING"] },
              },
            })) === 0,
        );
        for (const delivery of deliveries) {
          const row = await db.notificationDelivery.findUniqueOrThrow({
            where: { id: delivery.id },
          });
          assert.equal(row.status, "CANCELLED", name);
          assert.equal(
            row.lastError,
            ["email changed", "access revoked"].includes(name)
              ? "Recipient no longer eligible"
              : "Deadline superseded",
            name,
          );
          assert.ok(
            !sent.some((key) => key.includes(delivery.outboxId)),
            `${name}: provider must not be called`,
          );
        }
        if (name === "access revoked")
          await db.projectMember.create({
            data: { workspaceId: wid2, projectId: project2.id, userId: u1.id },
          });
      }

      // 4. Assignees: newly eligible assignees get the current stage; existing ones are not duplicated.
      const roster = await create("Roster", 30, "17:30", [u1.id]);
      const rosterRev = await revision(roster.id);
      const future = new Date(Date.now() + 5 * 60000);
      await db.task.update({
        where: { id: roster.id },
        data: { deadlineAt: future, deadlineNotice: "DUE_SOON" },
      });
      const stageEvent = (userId: string, stage: string, kind: string) =>
        db.notificationOutbox.create({
          data: {
            workspaceId: wid2,
            projectId: project2.id,
            taskId: roster.id,
            actorId: lead.id,
            recipientId: userId,
            kind,
            deadlineAt: stage === "DUE_SOON" ? future : past,
            deadlineRevision: rosterRev,
            dedupeKey: `deadline:${roster.id}:${rosterRev}:${stage}:${userId}`,
            processedAt: new Date(),
          },
        });
      const past = new Date(Date.now() - 60000);
      await stageEvent(u1.id, "DUE_SOON", "DEADLINE_APPROACHING");
      const assign = async (assigneeIds: string[]) => {
        const response = await call(
          "POST",
          `${tasks2}/${roster.id}/assignees`,
          {
            assigneeIds,
            version: (
              await db.task.findUniqueOrThrow({ where: { id: roster.id } })
            ).version,
          },
        );
        assert.equal(response.status, 201);
      };
      await assign([u1.id, u2.id]);
      await assign([u1.id, u2.id]);
      assert.equal((await events(roster.id, "DEADLINE_APPROACHING")).length, 2);
      assert.equal(
        (await events(roster.id, "DEADLINE_APPROACHING", u2.id)).length,
        1,
      );
      assert.equal(
        (await events(roster.id, "DEADLINE_APPROACHING", u1.id)).length,
        1,
      );
      assert.equal((await events(roster.id, "TASK_ASSIGNED", u2.id)).length, 1);
      assert.equal((await events(roster.id, "TASK_OVERDUE")).length, 0);
      // Now overdue: a newly assigned user gets TASK_OVERDUE, never DEADLINE_APPROACHING.
      await db.task.update({
        where: { id: roster.id },
        data: { deadlineAt: past, deadlineNotice: "OVERDUE" },
      });
      await stageEvent(u1.id, "OVERDUE", "TASK_OVERDUE");
      await stageEvent(u2.id, "OVERDUE", "TASK_OVERDUE");
      await assign([u1.id, u2.id, u3.id]);
      assert.equal((await events(roster.id, "TASK_OVERDUE", u3.id)).length, 1);
      assert.equal(
        (await events(roster.id, "DEADLINE_APPROACHING", u3.id)).length,
        0,
      );
      assert.equal((await events(roster.id, "TASK_ASSIGNED", u3.id)).length, 1);
      assert.equal((await events(roster.id, "TASK_OVERDUE")).length, 3);

      // Suppressed while unassigned, then delivered exactly once on re-assignment.
      const revival = await create("Revive", 6, "17:30", []);
      await db.task.update({
        where: { id: revival.id },
        data: { deadlineAt: past, deadlineNotice: "OVERDUE" },
      });
      const baseEvent = {
        workspaceId: wid2,
        projectId: project2.id,
        taskId: revival.id,
        actorId: lead.id,
        recipientId: u3.id,
        kind: "TASK_OVERDUE",
      };
      const dormant = await db.notificationOutbox.create({
        data: {
          ...baseEvent,
          deadlineAt: past,
          deadlineRevision: 0,
          dedupeKey: `deadline:${revival.id}:0:OVERDUE:${u3.id}`,
        },
      });
      const readEvent = (id: string) =>
        db.notificationOutbox.findUniqueOrThrow({ where: { id } });
      await until(
        async () =>
          (await readEvent(dormant.id)).lastError === "Deadline superseded",
      );
      const change = async (assigneeIds: string[]) => {
        const { version } = await db.task.findUniqueOrThrow({
          where: { id: revival.id },
        });
        assert.equal(
          (
            await call("POST", `${tasks2}/${revival.id}/assignees`, {
              version,
              assigneeIds,
            })
          ).status,
          201,
        );
      };
      await change([u3.id]);
      await until(
        async () =>
          !!(await db.notification.findFirst({
            where: { outboxId: dormant.id },
          })),
      );
      const delivered = await readEvent(dormant.id);
      assert.equal(delivered.lastError, null);
      await change([]);
      await change([u3.id]);
      await service.deliver();
      assert.deepEqual(await readEvent(dormant.id), delivered);
      assert.equal((await events(revival.id, "TASK_OVERDUE", u3.id)).length, 1);

      const other = await db.project.create({
        data: {
          workspaceId: wid2,
          ownerId: lead.id,
          name: "Other",
          visibility: "WORKSPACE",
        },
      });
      for (const [projectId, rev, valid] of [
        [project2.id, 0, true],
        [other.id, 0, false],
        [project2.id, 1, false],
      ] as const) {
        await db.task.update({
          where: { id: revival.id },
          data: { deadlineRevision: rev },
        });
        const legacy = await db.notificationOutbox.create({
          data: { ...baseEvent, projectId, deadlineAt: past },
        });
        await until(async () => !!(await readEvent(legacy.id)).processedAt);
        assert.equal(
          (await readEvent(legacy.id)).lastError,
          valid ? null : "Deadline superseded",
        );
        assert.equal(
          await db.notification.count({ where: { outboxId: legacy.id } }),
          Number(valid),
        );
      }
      const doneStatus = await db.projectTaskStatus.findFirstOrThrow({
        where: { projectId: project2.id, category: "DONE" },
      });
      const open = await db.task.findUniqueOrThrow({
        where: { id: revival.id },
      });
      const soon = new Date(Date.now() + 3600000);
      const approaching = "DEADLINE_APPROACHING";
      const prefix = `${revival.id}:${u3.id}:${approaching}:`;
      await service.setPreference(u3.id, { inApp: true, email: true });
      async function checkDate(
        dueAt: Date | null,
        valid: boolean,
        dedupeKey: string | null = null,
        overrides: Partial<typeof baseEvent> = {},
      ) {
        await db.task.update({
          where: { id: revival.id },
          data: { deadlineAt: null, dueAt, startAt: null },
        });
        const event = await db.notificationOutbox.create({
          data: { ...baseEvent, kind: approaching, dedupeKey, ...overrides },
        });
        await until(async () => !!(await readEvent(event.id)).processedAt);
        const where = { outboxId: event.id };
        assert.equal(
          (await readEvent(event.id)).lastError,
          valid ? null : "Deadline superseded",
          dedupeKey ?? event.kind,
        );
        assert.equal(await db.notification.count({ where }), Number(valid));
        if (!valid)
          assert.equal(await db.notificationDelivery.count({ where }), 0);
      }
      // Date-only reminders follow the Vietnam due day, not the stored instant.
      const today = vietnamDayStart(new Date());
      const yesterday = new Date(today.getTime() - 60000);
      await checkDate(null, false);
      await checkDate(yesterday, false);
      await checkDate(new Date(Date.now() + 90000000), false, "legacy-far");
      await checkDate(
        soon,
        false,
        prefix + new Date(+soon + 1000).toISOString(),
      );
      await checkDate(soon, false, null, { kind: "TASK_OVERDUE" });
      await checkDate(soon, false, null, { projectId: other.id });
      await checkDate(soon, false, null, { recipientId: lead.id });
      await db.project.update({
        where: { id: project2.id },
        data: { archivedAt: new Date() },
      });
      await checkDate(soon, false);
      await db.project.update({
        where: { id: project2.id },
        data: { archivedAt: null },
      });
      const stale = await db.notificationOutbox.create({
        data: { ...baseEvent, processedAt: new Date() },
      });
      const mail = await db.notificationDelivery.create({
        data: { outboxId: stale.id, provider: "EMAIL", status: "PENDING" },
      });
      const readMail = () =>
        db.notificationDelivery.findUniqueOrThrow({ where: { id: mail.id } });
      await until(
        async () => !["PENDING", "SENDING"].includes((await readMail()).status),
      );
      assert.equal((await readMail()).status, "CANCELLED");
      assert.equal((await readMail()).lastError, "Deadline superseded");
      assert.ok(!sent.some((key) => key.includes(stale.id)));
      await checkDate(soon, true, prefix + soon.toISOString());
      await checkDate(soon, true);
      await checkDate(yesterday, true, null, { kind: "TASK_OVERDUE" });
      await checkDate(today, true);
      await checkDate(today, false, null, { kind: "TASK_OVERDUE" });
      await db.task.update({
        where: { id: revival.id },
        data: { dueAt: open.dueAt, startAt: open.startAt },
      });
      for (const state of [
        { deadlineAt: past },
        {
          deadlineAt: null,
          completedAt: new Date(),
          status: "DONE" as const,
          workflowStatusId: doneStatus.id,
        },
        {
          deadlineAt: null,
          completedAt: null,
          deletedAt: new Date(),
          status: open.status,
          workflowStatusId: open.workflowStatusId,
        },
      ]) {
        await db.task.update({ where: { id: revival.id }, data: state });
        for (const kind of ["TASK_OVERDUE", "DEADLINE_APPROACHING"]) {
          const legacy = await db.notificationOutbox.create({
            data: { ...baseEvent, kind },
          });
          await until(async () => !!(await readEvent(legacy.id)).processedAt);
          assert.equal(
            (await readEvent(legacy.id)).lastError,
            "Deadline superseded",
          );
          assert.equal(
            await db.notification.count({ where: { outboxId: legacy.id } }),
            0,
          );
        }
      }

      // Email opt-out while an overdue notification is waiting to be sent.
      const waiting = await create("Opt-out before dispatch", 2, "12:30", [
        u1.id,
      ]);
      const elapsed = new Date(Date.now() - 60000);
      const current = await db.task.update({
        where: { id: waiting.id },
        data: { deadlineAt: elapsed, deadlineNotice: "OVERDUE" },
      });
      const queued = [];
      for (const status of ["PENDING", "RETRY"]) {
        const event = await db.notificationOutbox.create({
          data: {
            workspaceId: wid2,
            projectId: project2.id,
            taskId: waiting.id,
            actorId: lead.id,
            recipientId: u1.id,
            kind: "TASK_OVERDUE",
            deadlineAt: elapsed,
            deadlineRevision: current.deadlineRevision,
            processedAt: new Date(),
          },
        });
        queued.push(
          await db.notificationDelivery.create({
            data: {
              outboxId: event.id,
              provider: "EMAIL",
              status,
              nextAttemptAt: new Date(Date.now() + 3600000),
              ...(status === "RETRY"
                ? { attempts: 1, firstAttemptAt: elapsed }
                : {}),
            },
          }),
        );
      }
      await service.setPreference(u1.id, { inApp: true, email: false });
      const selected = { id: { in: queued.map((row) => row.id) } };
      await db.notificationDelivery.updateMany({
        where: selected,
        data: { nextAttemptAt: elapsed },
      });
      await until(
        async () =>
          (await db.notificationDelivery.count({
            where: {
              ...selected,
              status: { in: ["PENDING", "RETRY", "SENDING"] },
            },
          })) === 0,
      );
      const settled = await db.notificationDelivery.findMany({
        where: selected,
      });
      assert.equal(settled.length, 2);
      for (const row of settled)
        assert.ok(!sent.some((key) => key.includes(row.outboxId)));
      assert.deepEqual(
        settled.map((row) => row.status),
        ["CANCELLED", "CANCELLED"],
      );
      assert.ok(
        settled.every(
          (row) => row.lastError === "Recipient no longer eligible",
        ),
      );

      const pageIds = Array.from({ length: 102 }, () => randomUUID());
      const deadlineAt = new Date(Date.now() + 45 * 86400000);
      const scope = { workspaceId: wid2, projectId: project2.id };
      await db.task.createMany({
        data: pageIds.map((id) => ({
          ...scope,
          id,
          title: "Sweep",
          workflowStatusId: current.workflowStatusId,
          deadlineAt,
        })),
      });
      await db.taskAssignee.createMany({
        data: pageIds.map((taskId) => ({ ...scope, taskId, userId: u3.id })),
      });
      // Hold a title edit open until the stage CAS has read the old timestamp and is waiting.
      const id = pageIds[0]!;
      let sweepEdit: Promise<boolean> | undefined;
      const edit = await db.$transaction(async (tx) => {
        const changed = await tx.task.update({
          where: { id },
          data: { title: "Edited", updatedAt: new Date("2026-01-01") },
        });
        sweepEdit = db.$transaction((otherTx) =>
          queueDeadlineNotice(otherTx, id, deadlineAt),
        );
        for (let attempt = 0; attempt < 100; attempt++) {
          const waiting = await tx.$queryRaw<
            { blocked: boolean }[]
          >`SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid))) AS blocked`;
          if (waiting[0]!.blocked) return changed;
          await setTimeout(10);
        }
        throw new Error("Stage update never waited for edit");
      });
      assert.equal(await sweepEdit, true);
      assert.equal(
        (
          await db.task.findUniqueOrThrow({ where: { id } })
        ).updatedAt.getTime(),
        edit.updatedAt.getTime(),
      );
      await service.queueDeadlines(deadlineAt);
      assert.equal(
        await db.task.count({
          where: { id: { in: pageIds }, deadlineNotice: "OVERDUE" },
        }),
        102,
      );
      assert.equal(
        await db.notificationOutbox.count({
          where: { taskId: { in: pageIds }, kind: "TASK_OVERDUE" },
        }),
        102,
      );

      // A project move carries the queued deadline event to the destination.
      const target = (await (
        await request(`/workspaces/${wid2}/projects`, lead.token, {
          name: "Move target",
        })
      ).json()) as { id: string };
      await db.projectMember.create({
        data: { projectId: target.id, workspaceId: wid2, userId: u1.id },
      });
      const moving = await create("Move me", 3, "17:30", [u1.id]);
      const movingAt = new Date(`${vnDay(3)}T17:30:00+07:00`);
      await service.queueDeadlines(new Date(movingAt.getTime() - 5 * 60000));
      const moved = await call("POST", `${tasks2}/${moving.id}/move`, {
        version: moving.version,
        projectId: target.id,
      });
      assert.ok(moved.ok, `move failed: ${moved.status}`);
      const [carried] = await events(moving.id, "DEADLINE_APPROACHING", u1.id);
      assert.equal(carried!.projectId, target.id);
      await until(
        async () =>
          (await db.notification.count({
            where: { outboxId: carried!.id, projectId: target.id },
          })) === 1,
      );
      await db.task.update({
        where: { id: revival.id },
        data: { deletedAt: null },
      });
      await checkDate(soon, true, prefix + "legacy");
    } finally {
      emailService.available = originalEmail.available;
      emailService.send = originalEmail.send;
    }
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
