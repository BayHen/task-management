import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { AddressInfo } from "node:net";
import { config } from "dotenv";
import { SMTPServer } from "smtp-server";
import { createApp } from "../src/app";
import { parseEnv } from "../src/config";
import { AuthService } from "../src/auth.service";
import { PrismaService } from "../src/prisma.service";
import {
  emailAttemptsInLastDay,
  EmailOutboxService,
} from "../src/email-outbox.service";
import { RecoveryService } from "../src/recovery.service";
import { WorkspaceService } from "../src/workspace.service";
import { NotificationService } from "../src/notification.service";
import { EmailService, Mail, SMTP_CLAIM } from "../src/email.service";
config({ path: "../../.env", quiet: true });

type Mode = "accept" | "auth" | "tempfail" | "reject" | "drop";
type Received = { to: string; raw: string };
const synthetic = "synthetic-smtp-app-password";

async function startServer() {
  const state: { mode: Mode; received: Received[] } = {
    mode: "accept",
    received: [],
  };
  const server = new SMTPServer({
    secure: false,
    disabledCommands: ["STARTTLS"],
    allowInsecureAuth: true,
    authMethods: ["PLAIN", "LOGIN"],
    logger: false,
    onAuth(auth, _session, callback) {
      if (state.mode === "auth" || auth.password !== synthetic)
        return callback(
          Object.assign(new Error("5.7.8 Bad credentials"), {
            responseCode: 535,
          }),
        );
      callback(null, { user: auth.username });
    },
    onRcptTo(address, _session, callback) {
      if (state.mode === "tempfail")
        return callback(
          Object.assign(new Error("4.7.0 Try again later"), {
            responseCode: 421,
          }),
        );
      if (state.mode === "reject")
        return callback(
          Object.assign(new Error("5.1.1 No such user"), {
            responseCode: 550,
          }),
        );
      callback();
    },
    onData(stream, session, callback) {
      let raw = "";
      stream.on("data", (chunk: Buffer) => (raw += chunk.toString("utf8")));
      stream.on("end", () => {
        state.received.push({
          to: session.envelope.rcptTo[0]!.address,
          raw,
        });
        // The body arrived but the reply never does: the outcome is uncertain.
        if (state.mode === "drop") {
          for (const connection of server.connections)
            (connection as { _socket: { destroy(): void } })._socket.destroy();
          return;
        }
        callback();
      });
    },
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, state };
}

async function run() {
  const { server, state } = await startServer();
  const port = (server.server.address() as AddressInfo).port;
  const env = parseEnv({
    ...process.env,
    NODE_ENV: "test",
    SERVICE_ROLE: "combined",
    EMAIL_PROVIDER: "smtp",
    SMTP_HOST: "127.0.0.1",
    SMTP_PORT: String(port),
    SMTP_USER: "sender@example.test",
    SMTP_PASSWORD: synthetic,
    EMAIL_FROM: "TaskFlow <sender@example.test>",
    // The budget counts the whole shared test database; budget blocks use relative limits.
    EMAIL_DAILY_LIMIT: "100000",
    EMAIL_RATE_PER_MINUTE: "1000",
    RESEND_API_KEY: "",
    RESEND_TEMPLATE_PREFIX: "",
  });
  if (!new URL(env.DATABASE_URL).pathname.endsWith("_test"))
    throw new Error("Dedicated test database required");
  const app = await createApp(env);
  const db = app.get(PrismaService),
    outbox = app.get(EmailOutboxService),
    notifications = app.get(NotificationService);
  // Drive the outbox by hand; the background worker would race the assertions.
  await notifications.onModuleDestroy();
  const email = `smtp-${randomUUID()}@example.test`;
  const invited = `smtp-invite-${randomUUID()}@example.test`;
  let userId = "",
    workspaceId = "";
  const extraApps: { close(): Promise<void> }[] = [];
  const statusOf = (id: string) =>
    db.emailOutbox.findUniqueOrThrow({ where: { id } });
  try {
    await app.get(AuthService).register({
      email,
      password: "smtp-integration-password-123",
      name: "SMTP QA",
      workspaceName: "SMTP QA",
    });
    userId = (await db.user.findUniqueOrThrow({ where: { email } })).id;
    workspaceId = (await db.membership.findFirstOrThrow({ where: { userId } }))
      .workspaceId;

    // Welcome email through the real SMTP pipeline, rendered without Resend.
    await outbox.deliver();
    assert.equal(state.received.length, 1);
    const welcome = state.received[0]!;
    assert.equal(welcome.to, email);
    assert.match(welcome.raw, /Content-Type: text\/plain/);
    assert.match(welcome.raw, /Content-Type: text\/html/);
    assert.match(welcome.raw, /Message-ID: <[a-f0-9]{40}@example\.test>/);
    assert.ok(!welcome.raw.includes(synthetic), "credentials never in mail");
    const welcomeRow = await db.emailOutbox.findFirstOrThrow({
      where: { userId, resetId: null },
    });
    assert.equal(welcomeRow.status, "ACCEPTED");
    assert.match(welcomeRow.providerId!, /^smtp:[a-f0-9]{40}$/);
    assert.equal(welcomeRow.deliveryStatus, null, "SMTP is not DELIVERED");
    assert.equal(welcomeRow.payload, null);
    await outbox.deliver();
    assert.equal(state.received.length, 1, "accepted mail is not resent");

    // Password reset: link present, token not stored in plaintext.
    await app.get(RecoveryService).request({ email });
    const reset = await db.emailOutbox.findFirstOrThrow({
      where: { userId, resetId: { not: null } },
    });
    assert.ok(!reset.payload!.includes("token="));
    await outbox.deliver();
    assert.equal(state.received.length, 2);
    assert.match(state.received[1]!.raw, /reset-password/);
    assert.equal((await statusOf(reset.id)).status, "ACCEPTED");

    // Workspace invitation.
    await app.get(WorkspaceService).invite(workspaceId, userId, {
      email: invited,
      role: "MEMBER",
      delivery: "EMAIL",
    });
    const invite = await db.emailOutbox.findFirstOrThrow({
      where: { invitationId: { not: null }, invitation: { workspaceId } },
    });
    await outbox.deliver();
    assert.equal(state.received.length, 3);
    assert.equal(state.received[2]!.to, invited);
    assert.equal(
      (
        await db.invitation.findUniqueOrThrow({
          where: { id: invite.invitationId! },
        })
      ).deliveryStatus,
      "ACCEPTED_BY_PROVIDER",
    );

    // Task notification email (assignment, reminders and deadlines share this path).
    await db.notificationPreference.upsert({
      where: { userId },
      create: { userId, email: true },
      update: { email: true },
    });
    const event = await db.notificationOutbox.create({
      data: {
        workspaceId,
        actorId: userId,
        recipientId: userId,
        kind: "TASK_ASSIGNED",
      },
    });
    await notifications.deliver();
    assert.equal(state.received.length, 4);
    const delivery = await db.notificationDelivery.findFirstOrThrow({
      where: { outboxId: event.id },
    });
    assert.equal(delivery.status, "ACCEPTED");
    assert.match(delivery.providerId!, /^smtp:/);
    assert.equal(delivery.deliveryStatus, null);

    async function freshReset(retire = true) {
      // Retire leftovers so each block works on exactly one pending row.
      if (retire)
        await db.emailOutbox.updateMany({
          where: { userId, status: "PENDING" },
          data: { status: "FAILED", payload: null },
        });
      await db.passwordResetToken.updateMany({
        where: { userId },
        data: { createdAt: new Date(Date.now() - 301000) },
      });
      await app.get(RecoveryService).request({ email });
      return db.emailOutbox.findFirstOrThrow({
        where: { userId, status: "PENDING" },
        orderBy: { createdAt: "desc" },
      });
    }

    // Invalid credentials: permanent, no retry.
    state.mode = "auth";
    let row = await freshReset();
    await outbox.deliver();
    let current = await statusOf(row.id);
    assert.equal(current.status, "FAILED");
    assert.equal(current.attempts, 1);
    assert.equal(current.lastError, "Delivery denied");

    // Temporary rejection: bounded retry with backoff.
    state.mode = "tempfail";
    row = await freshReset();
    await outbox.deliver();
    current = await statusOf(row.id);
    assert.equal(current.status, "RETRY");
    // Jittered exponential backoff, not a fixed floor (attempt 1: 1-2 seconds).
    assert.ok(current.nextAttemptAt.getTime() <= Date.now() + 2500);
    await db.emailOutbox.update({
      where: { id: row.id },
      data: { status: "FAILED", payload: null },
    });

    // Permanent recipient rejection.
    state.mode = "reject";
    row = await freshReset();
    await outbox.deliver();
    assert.equal((await statusOf(row.id)).status, "FAILED");

    // Stale SENDING claim: no idempotency, so it is never replayed.
    state.mode = "accept";
    row = await freshReset();
    await db.emailOutbox.update({
      where: { id: row.id },
      data: {
        status: "SENDING",
        attempts: 1,
        firstAttemptAt: new Date(),
        claimedAt: new Date(Date.now() - 120000),
      },
    });
    const sent = state.received.length;
    await outbox.deliver();
    current = await statusOf(row.id);
    assert.equal(current.status, "FAILED");
    assert.equal(current.lastError, "Delivery outcome unknown");
    assert.equal(state.received.length, sent, "stale claim not resent");

    // Daily budget counts every transport attempt, retries included.
    const usage = () => emailAttemptsInLastDay(db);
    // Synthetic ledger rows, removed again by id.
    const ledger = (...ages: string[]) =>
      Promise.all(
        ages.map((age) =>
          db.$queryRaw<
            { id: string }[]
          >`INSERT INTO "EmailSendAttempt" ("createdAt") VALUES (NOW() - ${age}::interval) RETURNING id::text`.then(
            ([inserted]) => inserted!.id,
          ),
        ),
      );
    const dropLedger = (ids: string[]) =>
      db.$executeRaw`DELETE FROM "EmailSendAttempt" WHERE id = ANY(${ids}::uuid[])`;
    // Rolling-day boundary: attempts just inside the day count, just outside do not.
    const baseline = await usage();
    let ids = await ledger("23 hours 50 minutes", "24 hours 10 minutes");
    assert.equal(await usage(), baseline + 1, "rolling-day boundary");
    await dropLedger(ids);
    const limitedApp = async (limit: number) => {
      const limited = await createApp({ ...env, EMAIL_DAILY_LIMIT: limit });
      extraApps.push(limited);
      await limited.get(NotificationService).onModuleDestroy();
      return limited;
    };
    row = await freshReset();
    const before = await usage();
    ids = await ledger("1 minute", "2 minutes");
    let limited = await limitedApp(before + 2);
    await limited.get(EmailOutboxService).deliver();
    current = await statusOf(row.id);
    assert.equal(current.status, "PENDING", "retries consume the budget");
    assert.equal(current.attempts, 0);
    await dropLedger(ids);

    // Connection lost after the body was transmitted: uncertain, not retried.
    state.mode = "drop";
    await outbox.deliver();
    current = await statusOf(row.id);
    assert.equal(state.received.length, sent + 1);
    assert.equal(current.status, "FAILED");
    assert.equal(current.lastError, "Delivery outcome unknown");

    // Concurrent workers cannot both spend the last unit of budget.
    state.mode = "accept";
    await freshReset();
    await freshReset(false);
    const start = await usage();
    limited = await limitedApp(start + 1);
    const other = await limitedApp(start + 1);
    await Promise.all([
      limited.get(EmailOutboxService).deliver(),
      other.get(EmailOutboxService).deliver(),
    ]);
    assert.equal(await usage(), start + 1, "one claim for one unit of budget");

    // An SMTP claim is marked while in flight...
    row = await freshReset();
    let markerDuringSend: string | null = "";
    const smtpMail = app.get(EmailService);
    const realSend = smtpMail.send.bind(smtpMail);
    smtpMail.send = async (value: Mail) => {
      markerDuringSend = (await statusOf(row.id)).lastError;
      return realSend(value);
    };
    await outbox.deliver();
    smtpMail.send = realSend;
    assert.equal(markerDuringSend, SMTP_CLAIM);
    current = await statusOf(row.id);
    assert.equal(current.status, "ACCEPTED");
    assert.equal(current.lastError, null);

    // ...so switching to Resend after an SMTP crash never replays it, in either outbox.
    const resendApp = await createApp({
      ...env,
      EMAIL_PROVIDER: "resend",
      RESEND_API_KEY: "synthetic-resend-key",
      EMAIL_FROM: "qa@example.test",
    });
    extraApps.push(resendApp);
    await resendApp.get(NotificationService).onModuleDestroy();
    const resendCalls: Mail[] = [];
    resendApp.get(EmailService).send = async (value: Mail) => {
      resendCalls.push(value);
      return randomUUID();
    };
    row = await freshReset();
    const stale = {
      status: "SENDING",
      attempts: 1,
      firstAttemptAt: new Date(),
      claimedAt: new Date(Date.now() - 120000),
      lastError: SMTP_CLAIM,
    };
    await db.emailOutbox.update({ where: { id: row.id }, data: stale });
    await db.notificationDelivery.update({
      where: { id: delivery.id },
      data: { ...stale, payload: "synthetic" },
    });
    await resendApp.get(EmailOutboxService).deliver();
    await resendApp.get(NotificationService).deliver();
    assert.equal(resendCalls.length, 0, "SMTP claims are not replayed");
    current = await statusOf(row.id);
    assert.equal(current.status, "FAILED");
    assert.equal(current.lastError, "Delivery outcome unknown");
    const staleDelivery = await db.notificationDelivery.findUniqueOrThrow({
      where: { id: delivery.id },
    });
    assert.equal(staleDelivery.status, "FAILED");
    assert.equal(staleDelivery.lastError, "Delivery outcome unknown");

    // Worker clock one second behind PostgreSQL: a claim 60.5 s old by the database
    // clock is stale for the claim query, so cleanup must see it as stale too.
    const realNow = Date.now;
    const skewed = async (run: () => Promise<unknown>) => {
      Date.now = () => realNow() - 1000;
      try {
        await run();
      } finally {
        Date.now = realNow;
      }
    };
    const staleBySkew = async () => {
      await db.$executeRaw`UPDATE "EmailOutbox" SET status='SENDING', attempts=1, "firstAttemptAt"=NOW(), "claimedAt"=NOW() - INTERVAL '60.5 seconds', "lastError"=${SMTP_CLAIM}, payload='synthetic' WHERE id=${row.id}::uuid`;
      await db.$executeRaw`UPDATE "NotificationDelivery" SET status='SENDING', attempts=1, "firstAttemptAt"=NOW(), "claimedAt"=NOW() - INTERVAL '60.5 seconds', "lastError"=${SMTP_CLAIM}, payload='synthetic' WHERE id=${delivery.id}::uuid`;
    };
    const assertUnknown = async (label: string) => {
      for (const value of [
        await statusOf(row.id),
        await db.notificationDelivery.findUniqueOrThrow({
          where: { id: delivery.id },
        }),
      ]) {
        assert.equal(value.status, "FAILED", label);
        assert.equal(value.lastError, "Delivery outcome unknown", label);
      }
    };
    await staleBySkew();
    await skewed(async () => {
      await resendApp.get(EmailOutboxService).deliver();
      await resendApp.get(NotificationService).deliver();
    });
    assert.equal(resendCalls.length, 0, "skewed Resend worker does not replay");
    await assertUnknown("skewed Resend worker");
    await staleBySkew();
    const beforeSkew = state.received.length;
    await skewed(async () => {
      await outbox.deliver();
      await notifications.deliver();
    });
    assert.equal(
      state.received.length,
      beforeSkew,
      "skewed SMTP worker does not resend",
    );
    await assertUnknown("skewed SMTP worker");

    // A send slower than the stale window: another worker marks the claim unknown
    // mid-send, then the provider accepts; the original claim reconciles to ACCEPTED.
    const RealDate = Date;
    const restoreDate = () => {
      globalThis.Date = RealDate;
    };
    const otherWorker = await limitedApp(100000);
    const slowSend = async (
      run: () => Promise<unknown>,
      cleanup: () => Promise<{ status: string; lastError: string | null }>,
      backdate = true,
    ) => {
      let during: { status: string; lastError: string | null } | undefined;
      smtpMail.send = async (value: Mail) => {
        restoreDate();
        during = await cleanup();
        return realSend(value);
      };
      // Claims made now carry a claimedAt two minutes old, as after a slow send.
      if (backdate)
        globalThis.Date = class extends RealDate {
          constructor(...args: unknown[]) {
            if (args.length) super(...(args as [number]));
            else super(RealDate.now() - 120000);
          }
        } as DateConstructor;
      try {
        await run();
      } finally {
        restoreDate();
        smtpMail.send = realSend;
      }
      return during;
    };
    row = await freshReset();
    let sentBefore = state.received.length;
    let during = await slowSend(
      () => outbox.deliver(),
      async () => {
        await otherWorker.get(EmailOutboxService).deliver();
        return statusOf(row.id);
      },
    );
    assert.equal(during?.status, "FAILED", "cleanup ran during the slow send");
    assert.equal(during?.lastError, "Delivery outcome unknown");
    current = await statusOf(row.id);
    assert.equal(current.status, "ACCEPTED", "late acceptance reconciles");
    assert.match(current.providerId!, /^smtp:/);
    assert.equal(current.lastError, null);
    assert.equal(state.received.length, sentBefore + 1);
    await db.notificationDelivery.update({
      where: { id: delivery.id },
      data: {
        status: "PENDING",
        attempts: 0,
        firstAttemptAt: null,
        claimedAt: null,
        payload: null,
        providerId: null,
        lastError: null,
        nextAttemptAt: new Date(0),
      },
    });
    sentBefore = state.received.length;
    during = await slowSend(
      () => notifications.deliver(),
      async () => {
        await otherWorker.get(NotificationService).deliver();
        return db.notificationDelivery.findUniqueOrThrow({
          where: { id: delivery.id },
        });
      },
    );
    assert.equal(during?.status, "FAILED", "cleanup ran during the slow send");
    assert.equal(during?.lastError, "Delivery outcome unknown");
    const late = await db.notificationDelivery.findUniqueOrThrow({
      where: { id: delivery.id },
    });
    assert.equal(late.status, "ACCEPTED", "late acceptance reconciles");
    assert.match(late.providerId!, /^smtp:/);
    assert.equal(late.lastError, null);
    assert.equal(state.received.length, sentBefore + 1);

    // The delivery window closes mid-send: expiration cleanup must not orphan the
    // claim, so the provider's acceptance still reconciles.
    row = await freshReset();
    sentBefore = state.received.length;
    during = await slowSend(
      () => outbox.deliver(),
      async () => {
        await db.emailOutbox.update({
          where: { id: row.id },
          data: { expiresAt: new Date(Date.now() - 1000) },
        });
        await otherWorker.get(EmailOutboxService).deliver();
        return statusOf(row.id);
      },
      false,
    );
    assert.equal(during?.status, "FAILED", "expiration ran during the send");
    assert.equal(during?.lastError, "Delivery window exhausted");
    current = await statusOf(row.id);
    assert.equal(
      current.status,
      "ACCEPTED",
      "acceptance after expiration reconciles",
    );
    assert.equal(current.lastError, null);
    assert.equal(state.received.length, sentBefore + 1);
    await db.notificationDelivery.update({
      where: { id: delivery.id },
      data: {
        status: "PENDING",
        attempts: 0,
        firstAttemptAt: null,
        claimedAt: null,
        payload: null,
        providerId: null,
        lastError: null,
        nextAttemptAt: new Date(0),
      },
    });
    sentBefore = state.received.length;
    during = await slowSend(
      () => notifications.deliver(),
      async () => {
        await db.notificationDelivery.update({
          where: { id: delivery.id },
          data: { firstAttemptAt: new Date(Date.now() - 24 * 3600000) },
        });
        await otherWorker.get(NotificationService).deliver();
        return db.notificationDelivery.findUniqueOrThrow({
          where: { id: delivery.id },
        });
      },
      false,
    );
    assert.equal(during?.status, "FAILED", "expiration ran during the send");
    assert.match(during?.lastError ?? "", /^Retry window exhausted/);
    const expired = await db.notificationDelivery.findUniqueOrThrow({
      where: { id: delivery.id },
    });
    assert.equal(
      expired.status,
      "ACCEPTED",
      "acceptance after expiration reconciles",
    );
    assert.equal(expired.lastError, null);
    assert.equal(state.received.length, sentBefore + 1);

    // Lock order: a worker locks rows in cleanup before it waits for the budget lock,
    // so a holder of the budget lock never waits on a row that worker holds.
    await db.notificationDelivery.update({
      where: { id: delivery.id },
      data: {
        status: "RETRY",
        attempts: 1,
        claimedAt: null,
        lastError: null,
        firstAttemptAt: new Date(Date.now() - 24 * 3600000),
      },
    });
    let lockedByWorker = false;
    let worker: Promise<unknown> = Promise.resolve();
    await db
      .$transaction(
        async (holder) => {
          await holder.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended('taskflow-email-budget', 0))::text`;
          worker = notifications.deliver();
          await new Promise((resolve) => setTimeout(resolve, 1500));
          try {
            await holder.$queryRaw`SELECT id FROM "NotificationDelivery" WHERE id=${delivery.id}::uuid FOR UPDATE NOWAIT`;
          } catch {
            lockedByWorker = true;
          }
        },
        { timeout: 10000 },
      )
      .catch(() => undefined);
    await worker;
    assert.ok(lockedByWorker, "expiration cleanup runs before the budget lock");
    const expiredRetry = await db.notificationDelivery.findUniqueOrThrow({
      where: { id: delivery.id },
    });
    assert.equal(expiredRetry.status, "FAILED");
    assert.match(expiredRetry.lastError ?? "", /^Retry window exhausted/);

    // Deleting sent mail's rows (project deletion cascades notification deliveries)
    // must not lower the daily count.
    const afterSends = await usage();
    await db.notificationOutbox.delete({ where: { id: delivery.outboxId } });
    assert.equal(
      await db.notificationDelivery.count({ where: { id: delivery.id } }),
      0,
      "deliveries cascade with their outbox",
    );
    assert.equal(
      await usage(),
      afterSends,
      "deletion does not lower the budget",
    );

    console.log(
      "PASS: SMTP welcome/reset/invitation/notification via outbox; HTML+text; no DELIVERED without evidence; no resend after acceptance or stale claim; auth/temporary/recipient failures; daily budget counts retries and serializes concurrent claims; SMTP claims never replayed after a provider switch or with worker clock skew; late acceptance after stale or expiration cleanup reconciles; budget survives row deletion; cleanup locks precede the budget lock; jittered 4xx backoff; uncertain outcome not retried",
    );
  } finally {
    await Promise.allSettled(extraApps.map((extra) => extra.close()));
    if (workspaceId) await db.workspace.delete({ where: { id: workspaceId } });
    if (userId) await db.user.delete({ where: { id: userId } });
    await app.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
