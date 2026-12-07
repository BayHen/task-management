import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createConnection, createServer, Socket } from "node:net";
import { setTimeout } from "node:timers/promises";
import { config } from "dotenv";
import { createApp } from "../src/app";
import { parseEnv } from "../src/config";
import {
  NotificationService,
  queueNotification,
} from "../src/notification.service";
import { PrismaService } from "../src/prisma.service";
import { PermissionService } from "../src/permission.service";
import { EmailService } from "../src/email.service";

config({ path: "../../.env", quiet: true });
async function eventually(check: () => Promise<boolean>, label: string) {
  const deadline = Date.now() + 25000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await setTimeout(100);
  }
  throw new Error(`Timed out: ${label}`);
}

async function run() {
  const env = parseEnv({
    ...process.env,
    NODE_ENV: "test",
    RESEND_API_KEY: "synthetic-test-key",
    EMAIL_FROM: "qa@example.test",
  });
  if (!new URL(env.DATABASE_URL).pathname.endsWith("_test"))
    throw new Error("Dedicated test database required");
  const redis = new URL(env.REDIS_URL);
  if (redis.protocol !== "redis:")
    throw new Error("Recovery proxy requires local redis:// test service");
  const upstreamAddress = {
    host: redis.hostname,
    port: Number(redis.port || 6379),
  };
  let online = false;
  const sockets = new Set<Socket>();
  const proxy = createServer((client) => {
    if (!online) {
      client.destroy();
      return;
    }
    const upstream = createConnection(upstreamAddress);
    for (const socket of [client, upstream]) {
      sockets.add(socket);
      socket.on("error", () => {
        client.destroy();
        upstream.destroy();
      });
      socket.on("close", () => {
        sockets.delete(socket);
        client.destroy();
        upstream.destroy();
      });
    }
    client.pipe(upstream).pipe(client);
  });
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  const address = proxy.address();
  if (!address || typeof address === "string")
    throw new Error("TCP port required");
  redis.hostname = "127.0.0.1";
  redis.port = String(address.port);
  const started = Date.now();
  const app = await createApp({ ...env, REDIS_URL: redis.toString() });
  assert.ok(Date.now() - started < 5000, "Redis must not block API startup");
  await app.listen(0, "127.0.0.1");
  const base = `${await app.getUrl()}/api`;
  const db = app.get(PrismaService);
  const worker = app.get(NotificationService);
  const users: string[] = [],
    workspaces: string[] = [];
  const transport = globalThis.fetch;
  let sends = 0,
    failTransport = false;
  const emailBodies: string[] = [];
  globalThis.fetch = async (input, init) => {
    if (String(input) !== "https://api.resend.com/emails")
      return transport(input, init);
    const key = new Headers(init?.headers).get("Idempotency-Key") ?? "";
    if (key.startsWith("welcome-"))
      return new Response(JSON.stringify({ id: key }));
    emailBodies.push(String(init?.body));
    sends++;
    if (failTransport) throw new Error("Synthetic network failure");
    return new Response(JSON.stringify({ id: "mock-mail-id" }));
  };
  async function register() {
    const email = `${randomUUID()}@example.test`;
    const response = await fetch(`${base}/auth/register`, {
      method: "POST",
      headers: { Origin: env.WEB_ORIGIN, "Content-Type": "application/json" },
      body: JSON.stringify({
        email,
        name: "Worker recovery QA",
        password: "test-password-12345",
        workspaceName: "Worker QA",
      }),
    });
    assert.equal(response.status, 201);
    const user = await db.user.findUniqueOrThrow({ where: { email } });
    const membership = await db.membership.findFirstOrThrow({
      where: { userId: user.id },
    });
    users.push(user.id);
    workspaces.push(membership.workspaceId);
    return user;
  }
  try {
    assert.equal((await fetch(`${base}/health`)).status, 200);
    assert.equal((await fetch(`${base}/health/ready`)).status, 503);
    const owner = await register(),
      recipient = await register();
    const wid = workspaces[0]!;
    await db.membership.create({
      data: { userId: recipient.id, workspaceId: wid, role: "MEMBER" },
    });
    const queue = (kind: string) =>
      db.$transaction(async (tx) => {
        await queueNotification(tx, {
          workspaceId: wid,
          actorId: owner.id,
          recipientId: recipient.id,
          kind,
          dedupeKey: `${wid}:${kind}`,
        });
      });
    await queue("OFFLINE_START");
    assert.equal(
      await db.notification.count({ where: { workspaceId: wid } }),
      0,
    );
    online = true;
    await eventually(() => worker.workerReady(), "startup reconnect");
    console.log("PASS: startup reconnect");
    assert.equal((await fetch(`${base}/health/ready`)).status, 200);
    await eventually(
      async () =>
        (await db.notification.count({ where: { workspaceId: wid } })) === 1,
      "pending outbox recovery",
    );
    online = false;
    sockets.forEach((socket) => socket.destroy());
    await eventually(
      async () => !(await worker.workerReady()),
      "runtime degraded readiness",
    );
    await queue("OFFLINE_RUNTIME");
    await queue("OFFLINE_RUNTIME");
    assert.equal(
      await db.notificationOutbox.count({
        where: { workspaceId: wid, kind: "OFFLINE_RUNTIME" },
      }),
      1,
    );
    online = true;
    await eventually(() => worker.workerReady(), "runtime reconnect");
    console.log("PASS: runtime reconnect");
    await eventually(
      async () =>
        (await db.notification.count({ where: { workspaceId: wid } })) === 2,
      "runtime pending outbox recovery",
    );
    await worker.onModuleDestroy();
    const email = app.get(EmailService),
      policy = app.get(PermissionService);
    const first = new NotificationService(db, policy, email, env);
    const second = new NotificationService(db, policy, email, env);
    const deliver = first.deliver.bind(first);
    let jobs = 0;
    first.deliver = async () => {
      if (++jobs === 1) throw new Error("Synthetic job failure");
      await deliver();
    };
    first.onModuleInit();
    await queue("WORKER_RESTART");
    await eventually(
      async () =>
        (await db.notification.count({
          where: { workspaceId: wid, kind: "WORKER_RESTART" },
        })) === 1,
      "worker restart and failed job recovery",
    );
    assert.ok(jobs >= 2, "failed job must retry");
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let active = false;
    first.deliver = async () => {
      active = true;
      await gate;
      await deliver();
    };
    await eventually(async () => active, "active worker job");
    let closed = false;
    const closing = first.onModuleDestroy().then(() => {
      closed = true;
    });
    await setTimeout(100);
    assert.equal(closed, false, "shutdown must wait for active work");
    release();
    await closing;
    first.deliver = deliver;
    await db.notificationPreference.upsert({
      where: { userId: recipient.id },
      create: { userId: recipient.id, email: true },
      update: { email: true },
    });
    await queue("CONCURRENT");
    await Promise.all([first.deliver(), second.deliver()]);
    assert.equal(sends, 1, "concurrent workers must claim one email");
    await first.deliver();
    assert.equal(sends, 1);
    const event = await db.notificationOutbox.findUniqueOrThrow({
      where: { dedupeKey: `${wid}:CONCURRENT` },
    });
    await db.notificationDelivery.update({
      where: { outboxId_provider: { outboxId: event.id, provider: "EMAIL" } },
      data: {
        status: "SENDING",
        claimedAt: new Date(Date.now() - 120000),
        firstAttemptAt: new Date(Date.now() - 24 * 3600000),
      },
    });
    await first.deliver();
    assert.equal(sends, 1, "expired idempotency window must not resend");
    assert.equal(
      (
        await db.notificationDelivery.findUniqueOrThrow({
          where: {
            outboxId_provider: { outboxId: event.id, provider: "EMAIL" },
          },
        })
      ).status,
      "FAILED",
    );
    failTransport = true;
    await queue("RETRY");
    await first.deliver();
    const retry = await db.notificationOutbox.findUniqueOrThrow({
      where: { dedupeKey: `${wid}:RETRY` },
    });
    const deliveryWhere = {
      outboxId_provider: { outboxId: retry.id, provider: "EMAIL" },
    };
    let delivery = await db.notificationDelivery.findUniqueOrThrow({
      where: deliveryWhere,
    });
    assert.equal(delivery.status, "RETRY");
    assert.equal(delivery.attempts, 1);
    assert.ok(delivery.nextAttemptAt > new Date());
    const originalBody = emailBodies.at(-1);
    await first.deliver();
    assert.equal(sends, 2, "backoff must prevent immediate retry");
    failTransport = false;
    await db.user.update({
      where: { id: recipient.id },
      data: { preferences: { locale: "en" } },
    });
    await db.notificationDelivery.update({
      where: deliveryWhere,
      data: {
        nextAttemptAt: new Date(0),
        status: "SENDING",
        claimedAt: new Date(Date.now() - 120000),
      },
    });
    await second.deliver();
    delivery = await db.notificationDelivery.findUniqueOrThrow({
      where: deliveryWhere,
    });
    assert.equal(delivery.status, "ACCEPTED");
    assert.equal(delivery.attempts, 2);
    assert.equal(
      emailBodies.at(-1),
      originalBody,
      "locale changes must not change a retried provider payload",
    );
    failTransport = true;
    await queue("PREFERENCE_REVOKED");
    await first.deliver();
    const preferenceEvent = await db.notificationOutbox.findUniqueOrThrow({
      where: { dedupeKey: `${wid}:PREFERENCE_REVOKED` },
    });
    const preferenceDelivery = {
      outboxId_provider: { outboxId: preferenceEvent.id, provider: "EMAIL" },
    };
    await db.notificationDelivery.update({
      where: preferenceDelivery,
      data: { nextAttemptAt: new Date(0) },
    });
    await db.notificationPreference.update({
      where: { userId: recipient.id },
      data: { email: false },
    });
    const beforePreference = sends;
    await first.deliver();
    assert.equal(
      sends,
      beforePreference,
      "disabled email preference must prevent retries",
    );
    assert.equal(
      (
        await db.notificationDelivery.findUniqueOrThrow({
          where: preferenceDelivery,
        })
      ).status,
      "FAILED",
    );
    await db.notificationPreference.update({
      where: { userId: recipient.id },
      data: { email: true },
    });
    failTransport = true;
    await queue("EMAIL_REVOKED");
    await first.deliver();
    const revokedEmail = await db.notificationOutbox.findUniqueOrThrow({
      where: { dedupeKey: `${wid}:EMAIL_REVOKED` },
    });
    await db.notificationDelivery.update({
      where: {
        outboxId_provider: { outboxId: revokedEmail.id, provider: "EMAIL" },
      },
      data: { nextAttemptAt: new Date(0) },
    });
    failTransport = false;
    await queue("REVOKED");
    await db.membership.delete({
      where: { userId_workspaceId: { userId: recipient.id, workspaceId: wid } },
    });
    const before = sends;
    await first.deliver();
    assert.equal(sends, before, "revoked recipients must not receive email");
    assert.equal(
      await db.notification.count({
        where: { workspaceId: wid, kind: "REVOKED" },
      }),
      0,
    );
    console.log(
      "PASS: offline startup, readiness, runtime reconnect, outbox preservation, dedupe, concurrent claims, worker restart, failed job recovery, active shutdown, bounded retry window, backoff, stale claim recovery and revoked permissions before email dispatch",
    );
  } finally {
    globalThis.fetch = transport;
    await app.close();
    sockets.forEach((socket) => socket.destroy());
    await new Promise<void>((resolve) => proxy.close(() => resolve()));
    for (const id of workspaces)
      await db.workspace.deleteMany({ where: { id } });
    for (const id of users) await db.user.deleteMany({ where: { id } });
    await db.$disconnect();
  }
}
run().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
