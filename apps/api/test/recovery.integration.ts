import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { config } from "dotenv";
import { createApp } from "../src/app";
import { parseEnv } from "../src/config";
import { PrismaService } from "../src/prisma.service";
import { EmailOutboxService } from "../src/email-outbox.service";
import { EmailDeliveryError } from "../src/email.service";
import { NotificationService } from "../src/notification.service";
import { RecoveryService } from "../src/recovery.service";
import { AuthService } from "../src/auth.service";
import { EmailService, Mail } from "../src/email.service";
import { hashToken, newToken } from "../src/security";
config({ path: "../../.env", quiet: true });
async function run() {
  if (process.env.NODE_ENV === "production")
    throw new Error("No production tests");
  const env = parseEnv({
    ...process.env,
    NODE_ENV: "test",
    RESEND_API_KEY: "test-resend-key",
    EMAIL_FROM: "test@example.test",
  });
  if (!new URL(env.DATABASE_URL).pathname.endsWith("_test"))
    throw new Error("Dedicated _test database required");
  const app = await createApp(env);
  await app.listen(0, "127.0.0.1");
  await app.get(NotificationService).onModuleDestroy();
  const emailOutbox = app.get(EmailOutboxService);
  const base = (await app.getUrl()) + "/api",
    db = app.get(PrismaService),
    recovery = app.get(RecoveryService),
    auth = app.get(AuthService),
    mail = app.get(EmailService);
  const email = `recovery-${randomUUID()}@example.test`,
    password = "original-password-12345",
    next = "recovered-password-12345";
  let userId = "",
    workspaceId = "";
  const sent: Mail[] = [];
  let releaseDelivery!: () => void;
  let acknowledged = false;
  const blockedDelivery = new Promise<void>((resolve) => {
    releaseDelivery = resolve;
  });
  mail.send = async (message) => {
    sent.push(message);
    await blockedDelivery;
    acknowledged = true;
    return message.key;
  };
  async function flush() {
    for (let i = 0; i < 30; i++) {
      if (!(await db.emailOutbox.count({ where: { status: "PENDING" } })))
        break;
      await emailOutbox.deliver();
    }
  }
  async function request(
    path: string,
    body?: unknown,
    token?: string,
    cookie?: string,
    origin = env.WEB_ORIGIN,
  ) {
    return fetch(base + path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: origin,
        ...(token ? { Authorization: "Bearer " + token } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }
  async function tokenFixture(
    data: { expiresAt?: Date; revokedAt?: Date; consumedAt?: Date } = {},
  ) {
    const token = newToken();
    await db.passwordResetToken.create({
      data: {
        userId,
        tokenHash: hashToken(token),
        expiresAt: new Date(Date.now() + 900000),
        ...data,
      },
    });
    return token;
  }
  try {
    const registration = await auth.register({
      email,
      password,
      name: "Recovery QA",
      workspaceName: "Recovery QA",
    });
    const user = await db.user.findUniqueOrThrow({ where: { email } });
    userId = user.id;
    workspaceId = (await db.membership.findFirstOrThrow({ where: { userId } }))
      .workspaceId;
    const known = await request("/auth/forgot-password", { email });
    assert.equal(known.status, 202);
    const result = await known.json();
    assert.deepEqual(result, { accepted: true, emailAvailable: true });
    const unknown = await request("/auth/forgot-password", {
      email: `unknown-${randomUUID()}@example.test`,
    });
    assert.deepEqual(await unknown.json(), result);
    assert.equal(acknowledged, false);
    await db.emailOutbox.deleteMany({ where: { userId, resetId: null } });
    const pending = emailOutbox.deliver();
    releaseDelivery();
    await pending;
    assert.equal(sent.length, 1);
    const link = sent[0]!.text.match(/https?:\/\/[^\s]+/)![0];
    assert.ok(link.startsWith(env.WEB_ORIGIN + "/reset-password#token="));
    const token = new URLSearchParams(new URL(link).hash.slice(1)).get(
      "token",
    )!;
    const stored = await db.passwordResetToken.findUniqueOrThrow({
      where: { tokenHash: hashToken(token) },
    });
    assert.equal(stored.tokenHash.length, 64);
    assert.notEqual(stored.tokenHash, token);
    assert.ok(
      stored.expiresAt.getTime() - stored.createdAt.getTime() <= 900000,
    );
    assert.deepEqual(await recovery.request({ email }), result);
    assert.equal(sent.length, 1);
    await db.passwordResetToken.update({
      where: { id: stored.id },
      data: { createdAt: new Date(Date.now() - 301000) },
    });
    await recovery.request({ email });
    await flush();
    assert.equal(sent.length, 2);
    assert.ok(
      (
        await db.passwordResetToken.findUniqueOrThrow({
          where: { id: stored.id },
        })
      ).revokedAt,
    );
    await assert.rejects(recovery.reset({ token, password: next }));
    for (const data of [
      { expiresAt: new Date(0) },
      { revokedAt: new Date() },
      { consumedAt: new Date() },
    ]) {
      const invalid = await tokenFixture(data);
      await assert.rejects(recovery.reset({ token: invalid, password: next }));
    }
    await assert.rejects(recovery.reset({ token: newToken(), password: next }));
    assert.equal(
      (await request("/auth/reset-password", { token: "bad", password: next }))
        .status,
      400,
    );
    assert.equal(
      (
        await request(
          "/auth/forgot-password",
          { email },
          undefined,
          undefined,
          "https://evil.example",
        )
      ).status,
      403,
    );
    const currentToken = await tokenFixture();
    const otherSession = await auth.login({ email, password });
    const outcomes = await Promise.allSettled([
      recovery.reset({ token: currentToken, password: next }),
      recovery.reset({ token: currentToken, password: next }),
    ]);
    assert.equal(outcomes.filter((x) => x.status === "fulfilled").length, 1);
    await assert.rejects(
      recovery.reset({ token: currentToken, password: next }),
    );
    await assert.rejects(auth.login({ email, password }));
    for (const old of [registration, otherSession]) {
      assert.equal(
        (await request("/auth/me", undefined, old.accessToken)).status,
        401,
      );
      await assert.rejects(auth.refresh(old.refreshToken));
    }
    await auth.login({ email, password: next });
    const newSession = await auth.login({ email, password: next });
    const raceToken = await tokenFixture();
    const races = await Promise.allSettled([
      recovery.reset({ token: raceToken, password }),
      auth.login({ email, password: next }),
      auth.refresh(newSession.refreshToken),
    ]);
    assert.equal(races[0]!.status, "fulfilled");
    for (const race of races.slice(1))
      if (race.status === "fulfilled") {
        const session = race.value as {
          accessToken: string;
          refreshToken: string;
        };
        assert.equal(
          (await request("/auth/me", undefined, session.accessToken)).status,
          401,
        );
        await assert.rejects(auth.refresh(session.refreshToken));
      }
    await assert.rejects(auth.login({ email, password: next }));
    await auth.login({ email, password });
    await db.passwordResetToken.updateMany({
      where: { userId },
      data: { createdAt: new Date(Date.now() - 301000) },
    });
    await db.emailOutbox.deleteMany({ where: { userId, resetId: null } });
    mail.send = async () => {
      throw new EmailDeliveryError(false);
    };
    assert.deepEqual(await recovery.request({ email }), result);
    await flush();
    const failed = await db.passwordResetToken.findFirstOrThrow({
      where: { userId },
      orderBy: { createdAt: "desc" },
    });
    assert.ok(failed.revokedAt);
    mail.available = () => false;
    assert.deepEqual(await recovery.request({ email }), {
      accepted: true,
      emailAvailable: false,
    });
    for (let i = 0; i < 3; i++)
      await request("/auth/forgot-password", { email });
    assert.equal(
      (await request("/auth/forgot-password", { email })).status,
      429,
    );
    assert.equal(
      (
        await request("/auth/reset-password", {
          token: await tokenFixture(),
          password: next,
        })
      ).status,
      204,
    );
    console.log(
      "PASS: recovery generic known/unknown/cooldown/unavailable responses; trusted fragment link; hashed expiring tokens; prior token revocation; expired/revoked/reused rejection; single concurrent winner; password update; all access/refresh sessions revoked; concurrent login/refresh/reset; provider failure; origin validation; rate limits; HTTP reset",
    );
  } finally {
    releaseDelivery();
    if (workspaceId) await db.workspace.delete({ where: { id: workspaceId } });
    if (userId) await db.user.delete({ where: { id: userId } });
    await app.close();
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
