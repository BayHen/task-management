import "reflect-metadata";
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { config } from "dotenv";
import { createApp } from "../src/app";
import { parseEnv } from "../src/config";
import { AuthService } from "../src/auth.service";
import { PrismaService } from "../src/prisma.service";
import { EmailService, EmailDeliveryError, Mail } from "../src/email.service";
import { EmailOutboxService } from "../src/email-outbox.service";
import { RecoveryService } from "../src/recovery.service";
import { NotificationService } from "../src/notification.service";
config({ path: "../../.env", quiet: true });
async function run() {
  const secret = Buffer.from(
    "synthetic-webhook-key-at-least-32-bytes",
  ).toString("base64");
  const env = parseEnv({
    ...process.env,
    NODE_ENV: "test",
    SERVICE_ROLE: "api",
    RESEND_API_KEY: "synthetic-resend-key",
    EMAIL_FROM: "qa@example.test",
    RESEND_TEMPLATE_PREFIX: "taskflow",
    RESEND_WEBHOOK_SECRET: `whsec_${secret}`,
  });
  if (!new URL(env.DATABASE_URL).pathname.endsWith("_test"))
    throw new Error("Dedicated test database required");
  const app = await createApp(env);
  await app.listen(0, "127.0.0.1");
  const db = app.get(PrismaService),
    outbox = app.get(EmailOutboxService),
    mail = app.get(EmailService),
    auth = app.get(AuthService);
  const webhook = `${await app.getUrl()}/api/webhooks/resend`;
  const email = `email-${randomUUID()}@example.test`;
  const ids: string[] = [];
  const calls: Mail[] = [];
  let userId = "",
    workspaceId = "";
  mail.send = async (value) => {
    calls.push(value);
    return randomUUID();
  };
  async function event(
    providerId: string,
    type: string,
    id = `msg_${randomUUID()}`,
    age = 0,
    corrupt = false,
  ) {
    ids.push(id);
    const payload = JSON.stringify({
      type,
      created_at: new Date().toISOString(),
      data: { email_id: providerId },
    });
    const timestamp = Math.floor(Date.now() / 1000) - age;
    const signature = createHmac("sha256", Buffer.from(secret, "base64"))
      .update(`${id}.${timestamp}.${payload}`)
      .digest("base64");
    return fetch(webhook, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "svix-id": id,
        "svix-timestamp": String(timestamp),
        "svix-signature": `v1,${corrupt ? "invalid" : signature}`,
      },
      body: payload,
    });
  }
  try {
    await auth.register({
      email,
      password: "email-integration-password-123",
      name: "Email QA",
      workspaceName: "Email QA",
    });
    const user = await db.user.findUniqueOrThrow({ where: { email } });
    userId = user.id;
    workspaceId = (await db.membership.findFirstOrThrow({ where: { userId } }))
      .workspaceId;
    await outbox.deliver();
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.template!.id, "taskflow-welcome-vi");
    await db.user.update({
      where: { id: userId },
      data: { preferences: { locale: "en" } },
    });
    const request = await app.get(RecoveryService).request({ email });
    assert.equal(request.emailAvailable, true);
    const reset = await db.emailOutbox.findFirstOrThrow({
      where: { userId, resetId: { not: null } },
    });
    assert.ok(!reset.payload!.includes("token="));
    assert.ok(!reset.payload!.includes(email));
    const before = calls.length;
    mail.send = async (value) => {
      calls.push(value);
      throw new EmailDeliveryError(true, 60000);
    };
    await outbox.deliver();
    let record = await db.emailOutbox.findUniqueOrThrow({
      where: { id: reset.id },
    });
    assert.equal(record.status, "RETRY");
    assert.ok(record.nextAttemptAt.getTime() >= Date.now() + 59000);
    await outbox.deliver();
    assert.equal(calls.length, before + 1);
    const providerId = randomUUID();
    assert.equal(
      (await event(providerId, "email.delivered")).status,
      204,
      "early webhook must be retained before provider correlation",
    );
    mail.send = async (value) => {
      calls.push(value);
      return providerId;
    };
    await db.emailOutbox.update({
      where: { id: reset.id },
      data: { status: "SENDING", claimedAt: new Date(Date.now() - 120000) },
    });
    await outbox.deliver();
    record = await db.emailOutbox.findUniqueOrThrow({
      where: { id: reset.id },
    });
    assert.equal(record.status, "ACCEPTED");
    assert.equal(record.deliveryStatus, "DELIVERED");
    assert.equal(record.payload, null);
    assert.equal(record.attempts, 2);
    assert.deepEqual(
      calls[before],
      calls[before + 1],
      "retry must preserve the entire payload and idempotency key",
    );
    assert.equal(calls.at(-1)!.template!.id, "taskflow-password-reset-en");
    await outbox.deliver();
    assert.equal(calls.length, before + 2, "accepted emails must not resend");
    assert.equal(
      (await event(providerId, "email.sent", undefined, 0, true)).status,
      400,
    );
    assert.equal(
      (await event(providerId, "email.sent", undefined, 601)).status,
      400,
    );
    assert.equal(
      (await event(providerId, "email.sent", undefined, -601)).status,
      400,
    );
    const replayId = `msg_${randomUUID()}`;
    // Exact delivery retries use the same signed body, including its occurrence time.
    const body = JSON.stringify({
      type: "email.sent",
      created_at: new Date().toISOString(),
      data: { email_id: providerId },
    });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = createHmac("sha256", Buffer.from(secret, "base64"))
      .update(`${replayId}.${timestamp}.${body}`)
      .digest("base64");
    ids.push(replayId);
    for (let i = 0; i < 2; i++)
      assert.equal(
        (
          await fetch(webhook, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "svix-id": replayId,
              "svix-timestamp": timestamp,
              "svix-signature": `v1,${signature}`,
            },
            body,
          })
        ).status,
        204,
      );
    assert.equal(
      await db.emailWebhookEvent.count({ where: { id: replayId } }),
      1,
    );
    assert.equal(
      (await event(providerId, "email.failed", replayId)).status,
      400,
    );
    assert.equal(
      (await db.emailOutbox.findUniqueOrThrow({ where: { id: reset.id } }))
        .deliveryStatus,
      "DELIVERED",
    );
    const concurrent = await Promise.all([
      event(providerId, "email.bounced"),
      event(providerId, "email.sent"),
      event(providerId, "email.delivery_delayed"),
    ]);
    assert.deepEqual(
      concurrent.map((response) => response.status),
      [204, 204, 204],
    );
    assert.equal(
      (await db.emailOutbox.findUniqueOrThrow({ where: { id: reset.id } }))
        .deliveryStatus,
      "BOUNCED",
    );
    assert.equal((await event(providerId, "email.complained")).status, 204);
    assert.equal((await event(providerId, "email.delivered")).status, 204);
    assert.equal(
      (await db.emailOutbox.findUniqueOrThrow({ where: { id: reset.id } }))
        .deliveryStatus,
      "COMPLAINED",
    );
    await db.passwordResetToken.update({
      where: { id: reset.resetId! },
      data: { createdAt: new Date(Date.now() - 301000) },
    });
    await app.get(RecoveryService).request({ email });
    mail.send = async () => {
      throw new EmailDeliveryError(false);
    };
    await outbox.deliver();
    const failed = await db.emailOutbox.findFirstOrThrow({
      where: { userId, status: "FAILED" },
    });
    assert.equal(failed.attempts, 1);
    assert.equal(failed.payload, null);
    assert.ok(
      (
        await db.passwordResetToken.findUniqueOrThrow({
          where: { id: failed.resetId! },
        })
      ).revokedAt,
    );
    console.log(
      "PASS: encrypted atomic outbox; localized hosted templates; bounded retries; Retry-After; restart recovery; stable keys; no duplicate sends; permanent failures; raw webhook signature; stale/replayed/concurrent/out-of-order events; early provider correlation",
    );
  } finally {
    await app.get(NotificationService).onModuleDestroy();
    await db.emailWebhookEvent.deleteMany({ where: { id: { in: ids } } });
    if (workspaceId) await db.workspace.delete({ where: { id: workspaceId } });
    if (userId) await db.user.delete({ where: { id: userId } });
    await app.close();
  }
}
run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
