import {
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  Logger,
  Optional,
} from "@nestjs/common";
import { Queue, Worker } from "bullmq";
import { z } from "zod";
import { input, pageQuery, uuid } from "./domain-input";
import { PermissionService, Transaction } from "./permission.service";
import { PrismaService } from "./prisma.service";
import { EmailService, EmailDeliveryError, mailSchema } from "./email.service";
import { openEmail, sealEmail } from "./email-payload";
import { EmailNotificationProvider } from "./notification-provider";
import { ENV, Env } from "./config";
import { EmailOutboxService } from "./email-outbox.service";
import { reconcileEmailEvents } from "./email-webhook.controller";
import { emailLocale, transactionalMail } from "./email-templates";
import {
  notificationCategories,
  notificationEnabled,
} from "./notification-preference";

export async function queueNotification(
  tx: Transaction,
  data: {
    workspaceId: string;
    projectId?: string;
    taskId?: string;
    actorId: string;
    recipientId: string;
    kind: string;
    dedupeKey?: string;
    notifyActor?: boolean;
  },
) {
  if (data.actorId === data.recipientId && !data.notifyActor) return;
  const membership = await tx.membership.findUnique({
    where: {
      userId_workspaceId: {
        userId: data.recipientId,
        workspaceId: data.workspaceId,
      },
    },
  });
  if (!membership) return;
  if (data.projectId) {
    const project = await tx.project.findFirst({
      where: { id: data.projectId, workspaceId: data.workspaceId },
    });
    if (
      !project ||
      ((membership.role === "MEMBER" || membership.role === "VIEWER") &&
        project.visibility === "PRIVATE" &&
        !(await tx.projectMember.findUnique({
          where: {
            projectId_userId_workspaceId: {
              projectId: data.projectId,
              workspaceId: data.workspaceId,
              userId: data.recipientId,
            },
          },
        })))
    )
      return;
  }
  const record = { ...data };
  delete record.notifyActor;
  if (record.dedupeKey)
    await tx.notificationOutbox.createMany({
      data: record,
      skipDuplicates: true,
    });
  else await tx.notificationOutbox.create({ data: record });
}

@Injectable()
export class NotificationService implements OnModuleInit, OnModuleDestroy {
  private queue?: Queue;
  private worker?: Worker;
  private recoveryTimer?: NodeJS.Timeout;
  private starting?: Promise<void>;
  private stopping = false;
  private ready = false;
  private readonly logger = new Logger(NotificationService.name);
  private busy = false;
  private readonly activeJobs = new Set<Promise<void>>();
  private readonly emailProvider: EmailNotificationProvider;
  constructor(
    private readonly db: PrismaService,
    private readonly policy: PermissionService,
    private readonly email: EmailService,
    @Inject(ENV) private readonly env: Env,
    @Optional() private readonly transactionalEmails?: EmailOutboxService,
  ) {
    this.emailProvider = new EmailNotificationProvider(email, env);
  }

  onModuleInit() {
    void this.recoverWorker();
    this.recoveryTimer = setInterval(() => void this.recoverWorker(), 5000);
    this.recoveryTimer.unref();
  }

  async workerReady() {
    if (!this.ready || !this.queue) return false;
    try {
      return (
        (await this.queue.client).status === "ready" &&
        (this.env.SERVICE_ROLE === "api" ||
          (!!this.worker && (await this.worker.client).status === "ready"))
      );
    } catch {
      return false;
    }
  }

  async queueHealth() {
    if (!this.queue || !(await this.workerReady())) return { ready: false };
    return {
      ready: true,
      ...(await this.queue.getJobCounts(
        "active",
        "waiting",
        "failed",
        "delayed",
      )),
    };
  }

  private async recoverWorker() {
    if (this.stopping || this.starting) return;
    if (await this.workerReady()) return;
    if (this.stopping || this.starting) return;
    this.ready = false;
    this.starting = this.startWorker();
    try {
      await this.starting;
    } catch {
      this.logger.error(
        "Notification worker unavailable; outbox retained, retrying in 5 seconds",
      );
      await this.closeWorker(true);
    } finally {
      this.starting = undefined;
    }
  }

  private async startWorker() {
    await this.closeWorker(true);
    const connection = {
      url: this.env.REDIS_URL,
      connectTimeout: 1000,
      maxRetriesPerRequest: 1,
      retryStrategy: (attempt: number) => (attempt <= 2 ? 250 : null),
    };
    const prefix = this.env.TASKFLOW_ENV
      ? `taskflow-${this.env.TASKFLOW_ENV}`
      : "bull";
    this.queue = new Queue("taskflow-notifications", { connection, prefix });
    this.queue.on("error", () =>
      this.logger.error("Notification queue unavailable"),
    );
    const opts = {
      attempts: 5,
      backoff: { type: "exponential", delay: 1000 },
      removeOnComplete: 100,
      removeOnFail: 100,
    };
    await this.queue.waitUntilReady();
    if (this.env.SERVICE_ROLE === "api") {
      this.ready = true;
      return;
    }
    await this.queue.upsertJobScheduler(
      "outbox",
      { every: 2000 },
      { name: "outbox", opts },
    );
    await this.queue.upsertJobScheduler(
      "reminders",
      { every: 3600000 },
      { name: "reminders", opts },
    );
    if (this.stopping) return;
    this.worker = new Worker(
      "taskflow-notifications",
      async (job) => {
        const work =
          job.name === "reminders" ? this.queueReminders() : this.deliver();
        this.activeJobs.add(work);
        try {
          await work;
        } finally {
          this.activeJobs.delete(work);
        }
      },
      {
        connection: { ...connection, maxRetriesPerRequest: null },
        prefix,
        concurrency: this.env.EMAIL_WORKER_CONCURRENCY,
      },
    );
    this.worker.on("error", () => {
      this.ready = false;
      this.logger.error("Notification worker unavailable");
    });
    this.worker.on("failed", () =>
      this.logger.error("Notification job failed"),
    );
    await this.worker.waitUntilReady();
    this.ready = true;
  }

  private async closeWorker(force = false) {
    await this.worker?.close(force);
    if (force && this.queue) {
      // Do not wait for Redis QUIT when force-closing a recovering connection.
      const client = await this.queue.client.catch(() => undefined);
      client?.disconnect();
    }
    await this.queue?.close();
    this.worker = undefined;
    this.queue = undefined;
  }

  async onModuleDestroy() {
    this.stopping = true;
    this.ready = false;
    if (this.recoveryTimer) clearInterval(this.recoveryTimer);
    await this.starting?.catch(() => undefined);
    await this.worker?.pause(true);
    await Promise.allSettled(this.activeJobs);
    await this.closeWorker(true);
  }

  async queueReminders(now = new Date()) {
    const soon = new Date(now.getTime() + 86400000);
    let cursor: string | undefined;
    while (true) {
      const tasks = await this.db.task.findMany({
        where: { deletedAt: null, completedAt: null, dueAt: { lte: soon } },
        include: { assignees: true, project: true },
        orderBy: { id: "asc" },
        take: 100,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      });
      if (!tasks.length) break;
      for (const task of tasks) {
        if (!task.dueAt || task.project.archivedAt) continue;
        const overdue = task.dueAt < now;
        const kind = overdue ? "TASK_OVERDUE" : "DEADLINE_APPROACHING";
        const period = overdue
          ? now.toISOString().slice(0, 10)
          : task.dueAt.toISOString();
        await this.db.$transaction(async (tx) => {
          for (const person of task.assignees)
            await queueNotification(tx, {
              workspaceId: task.workspaceId,
              projectId: task.projectId,
              taskId: task.id,
              actorId: task.project.ownerId,
              recipientId: person.userId,
              kind,
              dedupeKey: `${task.id}:${person.userId}:${kind}:${period}`,
              notifyActor: true,
            });
        });
      }
      cursor = tasks[tasks.length - 1]!.id;
      if (tasks.length < 100) break;
    }
  }

  async deliver() {
    if (this.busy) return;
    this.busy = true;
    try {
      await this.db.$transaction(
        async (tx) => {
          const rows = await tx.$queryRaw<
            { id: string }[]
          >`SELECT id FROM "NotificationOutbox" WHERE "processedAt" IS NULL AND attempts < 5 AND "nextAttemptAt" <= NOW() ORDER BY "createdAt", id FOR UPDATE SKIP LOCKED LIMIT 100`;
          for (const { id } of rows) {
            const event = await tx.notificationOutbox.findUniqueOrThrow({
              where: { id },
            });
            try {
              await this.policy.workspace(
                tx,
                event.workspaceId,
                event.recipientId,
              );
              if (event.projectId)
                await this.policy.project(
                  tx,
                  event.workspaceId,
                  event.projectId,
                  event.recipientId,
                );
              const preference = await tx.notificationPreference.findUnique({
                where: { userId: event.recipientId },
              });
              if (
                preference?.inApp !== false &&
                notificationEnabled(event.kind, preference?.categories)
              )
                await tx.notification.upsert({
                  where: { outboxId: id },
                  create: {
                    outboxId: id,
                    workspaceId: event.workspaceId,
                    projectId: event.projectId,
                    taskId: event.taskId,
                    recipientId: event.recipientId,
                    kind: event.kind,
                  },
                  update: {},
                });
              if (
                preference?.email &&
                notificationEnabled(event.kind, preference.categories)
              )
                await tx.notificationDelivery.upsert({
                  where: {
                    outboxId_provider: { outboxId: id, provider: "EMAIL" },
                  },
                  create: {
                    outboxId: id,
                    provider: "EMAIL",
                    status: this.emailProvider.available()
                      ? "PENDING"
                      : "UNAVAILABLE",
                  },
                  update: {},
                });
              await tx.notificationOutbox.update({
                where: { id },
                data: { processedAt: new Date() },
              });
            } catch (error) {
              const denied =
                error instanceof NotFoundException ||
                error instanceof ForbiddenException;
              await tx.notificationOutbox.update({
                where: { id },
                data: {
                  attempts: { increment: 1 },
                  ...(denied
                    ? { processedAt: new Date(), lastError: "Access revoked" }
                    : {
                        nextAttemptAt: new Date(
                          Date.now() +
                            Math.min(3600000, 1000 * 2 ** event.attempts),
                        ),
                        lastError: "Delivery failed",
                      }),
                },
              });
            }
          }
        },
        { timeout: 15000 },
      );
      await this.dispatchEmail();
      await this.transactionalEmails?.deliver();
    } finally {
      this.busy = false;
    }
  }

  private async dispatchEmail() {
    if (!this.emailProvider.available()) return;
    const claimed = await this.db.$transaction(async (tx) => {
      // Resend keeps idempotency keys for 24 hours; stop ambiguous replays before expiry.
      await tx.notificationDelivery.updateMany({
        where: {
          provider: "EMAIL",
          status: { in: ["PENDING", "RETRY", "SENDING"] },
          OR: [
            { firstAttemptAt: { lte: new Date(Date.now() - 23 * 3600000) } },
            {
              status: "SENDING",
              attempts: { gte: 5 },
              claimedAt: { lt: new Date(Date.now() - 60000) },
            },
          ],
        },
        data: {
          status: "FAILED",
          lastError: "Retry window exhausted; reconcile provider before retry",
          claimedAt: null,
          payload: null,
        },
      });
      const rows = await tx.$queryRaw<
        { id: string }[]
      >`SELECT id FROM "NotificationDelivery" WHERE provider='EMAIL' AND attempts < 5 AND ((status IN ('PENDING','RETRY') AND "nextAttemptAt" <= NOW()) OR (status='SENDING' AND "claimedAt" < NOW() - INTERVAL '1 minute')) ORDER BY "nextAttemptAt", id FOR UPDATE SKIP LOCKED LIMIT 1`;
      if (!rows.length) return null;
      const delivery = await tx.notificationDelivery.findUniqueOrThrow({
        where: { id: rows[0]!.id },
        include: { outbox: true },
      });
      const recipient = await tx.user.findUnique({
        where: { id: delivery.outbox.recipientId },
        select: { email: true, preferences: true },
      });
      return tx.notificationDelivery.update({
        where: { id: rows[0]!.id },
        data: {
          status: "SENDING",
          claimedAt: new Date(),
          attempts: { increment: 1 },
          firstAttemptAt: delivery.firstAttemptAt ?? new Date(),
          recipientEmail: delivery.recipientEmail ?? recipient?.email,
          payload:
            delivery.payload ??
            (recipient
              ? sealEmail(
                  transactionalMail(
                    this.env,
                    "notification",
                    emailLocale(recipient.preferences),
                    recipient.email,
                    `${this.env.WEB_ORIGIN}/workspaces/${delivery.outbox.workspaceId}/projects${delivery.outbox.projectId ? `/${delivery.outbox.projectId}${delivery.outbox.taskId ? `/tasks/${delivery.outbox.taskId}` : ""}` : ""}`,
                    delivery.outbox.id,
                  ),
                  this.env.JWT_SECRET,
                )
              : null),
        },
        include: { outbox: true },
      });
    });
    if (!claimed) return;
    const event = claimed.outbox;
    try {
      const providerId = await this.db.$transaction(
        async (tx) => {
          await this.policy.lockWorkspace(tx, event.workspaceId);
          await this.policy.workspace(tx, event.workspaceId, event.recipientId);
          if (event.projectId)
            await this.policy.project(
              tx,
              event.workspaceId,
              event.projectId,
              event.recipientId,
            );
          await tx.$queryRaw`SELECT "userId" FROM "NotificationPreference" WHERE "userId"=${event.recipientId}::uuid FOR SHARE`;
          const preference = await tx.notificationPreference.findUnique({
            where: { userId: event.recipientId },
          });
          if (
            !preference?.email ||
            !notificationEnabled(event.kind, preference.categories)
          )
            throw new ForbiddenException();
          await tx.$queryRaw`SELECT id FROM "User" WHERE id=${event.recipientId}::uuid FOR SHARE`;
          const recipient = await tx.user.findUniqueOrThrow({
            where: { id: event.recipientId },
          });
          if (recipient.email !== claimed.recipientEmail)
            throw new ForbiddenException();
          let mail;
          try {
            mail = mailSchema.parse(
              openEmail(claimed.payload!, this.env.JWT_SECRET),
            );
          } catch {
            throw new EmailDeliveryError(false);
          }
          return this.email.send(mail);
        },
        { timeout: 15000 },
      );
      await this.db.notificationDelivery.updateMany({
        where: {
          id: claimed.id,
          status: "SENDING",
          claimedAt: claimed.claimedAt,
        },
        data: {
          status: "ACCEPTED",
          providerId,
          claimedAt: null,
          payload: null,
        },
      });
      await this.db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${providerId}, 0))::text`;
        await reconcileEmailEvents(tx, providerId);
      });
    } catch (error) {
      const permanent =
        error instanceof ForbiddenException ||
        error instanceof NotFoundException ||
        (error instanceof EmailDeliveryError && !error.retryable);
      const attempts = claimed.attempts;
      await this.db.notificationDelivery.updateMany({
        where: {
          id: claimed.id,
          status: "SENDING",
          claimedAt: claimed.claimedAt,
        },
        data: {
          status: permanent || attempts >= 5 ? "FAILED" : "RETRY",
          ...(permanent || attempts >= 5 ? { payload: null } : {}),
          attempts,
          nextAttemptAt: new Date(
            Date.now() +
              Math.max(
                Math.min(3600000, 1000 * 2 ** attempts),
                error instanceof EmailDeliveryError ? error.retryAfterMs : 0,
              ),
          ),
          claimedAt: null,
          lastError: permanent ? "Delivery denied" : "Delivery failed",
        },
      });
    }
  }

  private async visible(wid: string, uid: string) {
    const membership = await this.policy.workspace(this.db, wid, uid);
    const projects = await this.db.project.findMany({
      where: this.policy.projectWhere(wid, uid, membership.role),
      select: { id: true },
    });
    return projects.map((project) => project.id);
  }

  async list(wid: string, uid: string, query: unknown) {
    const { page, pageSize, unread } = input(
      pageQuery
        .extend({ unread: z.enum(["true", "false"]).optional() })
        .strict(),
      query,
    );
    const ids = await this.visible(wid, uid);
    const where = {
      workspaceId: wid,
      recipientId: uid,
      OR: [{ projectId: null }, { projectId: { in: ids } }],
      ...(unread === "true" ? { readAt: null } : {}),
    };
    const [items, total, unreadCount] = await Promise.all([
      this.db.notification.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.db.notification.count({ where }),
      this.db.notification.count({
        where: {
          workspaceId: wid,
          recipientId: uid,
          readAt: null,
          OR: where.OR,
        },
      }),
    ]);
    const events = await this.db.notificationOutbox.findMany({
      where: {
        id: { in: items.map((item) => item.outboxId) },
        workspaceId: wid,
        recipientId: uid,
      },
      select: { id: true, actorId: true },
    });
    const actors = await this.db.membership.findMany({
      where: {
        workspaceId: wid,
        userId: { in: events.map((event) => event.actorId) },
      },
      select: { user: { select: { id: true, name: true } } },
    });
    const people = new Map(actors.map((actor) => [actor.user.id, actor.user]));
    const byEvent = new Map(events.map((event) => [event.id, event.actorId]));
    return {
      items: items.map((item) => ({
        ...item,
        actor: people.get(byEvent.get(item.outboxId) ?? "") ?? null,
      })),
      total,
      unreadCount,
      page,
      pageSize,
    };
  }
  async read(wid: string, uid: string, id: string) {
    input(uuid, id);
    const ids = await this.visible(wid, uid);
    const item = await this.db.notification.findFirst({
      where: {
        id,
        workspaceId: wid,
        recipientId: uid,
        OR: [{ projectId: null }, { projectId: { in: ids } }],
      },
    });
    if (!item) throw new NotFoundException();
    await this.db.notification.update({
      where: { id },
      data: { readAt: item.readAt ?? new Date() },
    });
    return { ok: true };
  }
  async readAll(wid: string, uid: string) {
    const ids = await this.visible(wid, uid);
    await this.db.notification.updateMany({
      where: {
        workspaceId: wid,
        recipientId: uid,
        readAt: null,
        OR: [{ projectId: null }, { projectId: { in: ids } }],
      },
      data: { readAt: new Date() },
    });
    return { ok: true };
  }
  async preference(uid: string) {
    return (
      (await this.db.notificationPreference.findUnique({
        where: { userId: uid },
      })) ?? { inApp: true, email: false }
    );
  }
  providerStatus() {
    return {
      inApp: true,
      email: this.emailProvider.available(),
    };
  }
  async setPreference(uid: string, body: unknown) {
    const data = input(
      z
        .object({
          inApp: z.boolean(),
          email: z.boolean(),
          categories: notificationCategories.optional(),
        })
        .strict(),
      body,
    );
    if (data.email && !this.emailProvider.available())
      throw new ForbiddenException("Provider unavailable");
    return this.db.notificationPreference.upsert({
      where: { userId: uid },
      create: { userId: uid, ...data },
      update: data,
    });
  }
}
