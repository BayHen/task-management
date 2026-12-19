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
import {
  deliveryError,
  EmailService,
  EmailDeliveryError,
  mailSchema,
  retryDelayMs,
  OUTCOME_UNKNOWN,
  SMTP_CLAIM,
} from "./email.service";

const WINDOW_EXHAUSTED =
  "Retry window exhausted; reconcile provider before retry";
import { openEmail, sealEmail } from "./email-payload";
import { EmailNotificationProvider } from "./notification-provider";
import { ENV, Env } from "./config";
import {
  EmailOutboxService,
  recordSendAttempt,
  sendBudgetAvailable,
} from "./email-outbox.service";
import { reconcileEmailEvents } from "./email-webhook.controller";
import { emailLocale, transactionalMail } from "./email-templates";
import {
  notificationCategories,
  notificationEnabled,
} from "./notification-preference";
import { dueSoonMs } from "./task-deadline";
import { vietnamDayStart } from "./analytics-input";

/** The deadline revision, stage window, task state or assignee changed after queueing. */
class DeadlineSupersededError extends Error {}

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
    deadlineAt?: Date;
    deadlineRevision?: number;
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

/**
 * Advances the task's deadline notice stage (compare-and-set on revision + stage) and
 * queues the current stage's event for every current assignee. The dedupe key
 * (task, revision, stage, recipient) makes repeated calls idempotent, so callers such
 * as assignment changes may invoke it freely to reach newly eligible assignees.
 */
export async function queueDeadlineNotice(
  tx: Transaction,
  taskId: string,
  now = new Date(),
) {
  const task = await tx.task.findUnique({
    where: { id: taskId },
    include: { assignees: true, project: true },
  });
  if (
    !task?.deadlineAt ||
    task.deletedAt ||
    task.completedAt ||
    task.project.archivedAt
  )
    return false;
  const left = task.deadlineAt.getTime() - now.getTime();
  const due = left <= 0 ? "OVERDUE" : left <= dueSoonMs ? "DUE_SOON" : "NONE";
  const rank = { NONE: 0, DUE_SOON: 1, OVERDUE: 2 } as const;
  let stage = task.deadlineNotice;
  if (rank[due] > rank[stage]) {
    // Raw SQL leaves updatedAt alone (a notice is not a user edit) without
    // overwriting the timestamp of an edit committed after the read above.
    const count =
      await tx.$executeRaw`UPDATE "Task" SET "deadlineNotice"=${due}::"DeadlineNotice" WHERE id=${task.id}::uuid AND "deadlineRevision"=${task.deadlineRevision} AND "deadlineNotice"=${stage}::"DeadlineNotice"`;
    // A concurrent sweep or edit already moved this revision on; it queues the events.
    if (!count) return false;
    stage = due;
  }
  // A due-soon warning whose window already expired is never (re)sent.
  if (stage === "NONE" || (stage === "DUE_SOON" && due !== "DUE_SOON"))
    return false;
  const kind = stage === "OVERDUE" ? "TASK_OVERDUE" : "DEADLINE_APPROACHING";
  for (const person of task.assignees) {
    const dedupeKey = `deadline:${task.id}:${task.deadlineRevision}:${stage}:${person.userId}`;
    await queueNotification(tx, {
      workspaceId: task.workspaceId,
      projectId: task.projectId,
      taskId: task.id,
      actorId: task.project.ownerId,
      recipientId: person.userId,
      kind,
      deadlineAt: task.deadlineAt,
      deadlineRevision: task.deadlineRevision,
      dedupeKey,
      notifyActor: true,
    });
    // Re-assigned within the same stage: revive an event that was suppressed (never
    // delivered) while this person was unassigned. Delivered events stay deduplicated.
    await tx.notificationOutbox.updateMany({
      where: {
        dedupeKey,
        processedAt: { not: null },
        lastError: "Deadline superseded",
      },
      data: {
        processedAt: null,
        lastError: null,
        attempts: 0,
        nextAttemptAt: new Date(),
      },
    });
  }
  return true;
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
    await this.queue.upsertJobScheduler(
      "deadlines",
      // Bounds delivery latency inside the 10-minute warning window; the sweep is index-only.
      { every: 15000 },
      { name: "deadlines", opts },
    );
    if (this.stopping) return;
    this.worker = new Worker(
      "taskflow-notifications",
      async (job) => {
        const work =
          job.name === "reminders"
            ? this.queueReminders()
            : job.name === "deadlines"
              ? this.queueDeadlines()
              : this.deliver();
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
        // Time-specific deadlines are handled by queueDeadlines().
        where: {
          deletedAt: null,
          completedAt: null,
          deadlineAt: null,
          dueAt: { lte: soon },
        },
        include: { assignees: true, project: true },
        orderBy: { id: "asc" },
        take: 100,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      });
      if (!tasks.length) break;
      for (const task of tasks) {
        if (!task.dueAt || task.project.archivedAt) continue;
        // Date-only: overdue once the Vietnam due day has passed, like every task view.
        const overdue = task.dueAt < vietnamDayStart(now);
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

  /** Durable sweep: catches up after worker/Redis downtime because notice stages live in Postgres. */
  async queueDeadlines(now = new Date()) {
    const soon = new Date(now.getTime() + dueSoonMs);
    let cursor: string | undefined;
    while (true) {
      const tasks = await this.db.task.findMany({
        where: {
          deletedAt: null,
          completedAt: null,
          project: { archivedAt: null },
          OR: [
            { deadlineNotice: "NONE", deadlineAt: { lte: soon } },
            { deadlineNotice: "DUE_SOON", deadlineAt: { lte: now } },
          ],
          // Keyset paging: processed rows leave the predicate, so a Prisma cursor could skip rows.
          ...(cursor ? { id: { gt: cursor } } : {}),
        },
        select: { id: true },
        orderBy: { id: "asc" },
        take: 100,
      });
      for (const task of tasks)
        await this.db.$transaction((tx) =>
          queueDeadlineNotice(tx, task.id, now),
        );
      if (tasks.length < 100) break;
      cursor = tasks[tasks.length - 1]!.id;
    }
  }

  private async deadlineCurrent(
    tx: Transaction,
    event: {
      kind: string;
      taskId: string | null;
      workspaceId: string;
      recipientId: string;
      projectId: string | null;
      deadlineAt: Date | null;
      deadlineRevision: number | null;
      dedupeKey: string | null;
    },
  ) {
    const reminder =
      event.kind === "DEADLINE_APPROACHING" || event.kind === "TASK_OVERDUE";
    if (!event.deadlineAt) {
      if (!reminder || !event.taskId) return true;
      // A date-only reminder is obsolete once the task has a timed deadline, is finished,
      // archived, unassigned from the recipient, or its due date left the reminder's stage.
      const task = await tx.task.findFirst({
        where: {
          id: event.taskId,
          workspaceId: event.workspaceId,
          ...(event.projectId ? { projectId: event.projectId } : {}),
          deletedAt: null,
          completedAt: null,
          deadlineAt: null,
          project: { archivedAt: null },
          assignees: { some: { userId: event.recipientId } },
        },
        select: { dueAt: true },
      });
      if (!task?.dueAt) return false;
      const now = Date.now();
      const due = task.dueAt.getTime();
      const dayStart = vietnamDayStart(new Date(now)).getTime();
      if (event.kind === "TASK_OVERDUE") return due < dayStart;
      if (due < dayStart || due > now + 86400000) return false;
      // queueReminders() keys approaching events by the due date; older key formats skip this.
      const prefix = `${event.taskId}:${event.recipientId}:DEADLINE_APPROACHING:`;
      const period = event.dedupeKey?.startsWith(prefix)
        ? event.dedupeKey.slice(prefix.length)
        : undefined;
      const keyed =
        !!period &&
        !Number.isNaN(Date.parse(period)) &&
        new Date(period).toISOString() === period;
      return !keyed || period === task.dueAt.toISOString();
    }
    if (!event.taskId) return false;
    if (event.kind === "DEADLINE_APPROACHING" && event.deadlineAt <= new Date())
      return false;
    return !!(await tx.task.findFirst({
      where: {
        id: event.taskId,
        workspaceId: event.workspaceId,
        ...(event.projectId ? { projectId: event.projectId } : {}),
        deletedAt: null,
        completedAt: null,
        deadlineAt: event.deadlineAt,
        // Events queued before revisions existed (NULL) belong to revision 0.
        deadlineRevision: event.deadlineRevision ?? 0,
        project: { archivedAt: null },
        assignees: { some: { userId: event.recipientId } },
      },
      select: { id: true },
    }));
  }

  async deliver() {
    if (this.busy) return;
    this.busy = true;
    try {
      // Stages are independent outboxes: one failing stage must not starve the others.
      let failed = false;
      let firstError: unknown;
      for (const [stage, run] of [
        ["notification-outbox", () => this.processOutbox()],
        ["notification-email", () => this.dispatchEmail()],
        [
          "transactional-email",
          async () => this.transactionalEmails?.deliver(),
        ],
      ] as const) {
        try {
          await run();
        } catch (error) {
          this.logger.error(`Notification stage failed: ${stage}`);
          if (!failed) firstError = error;
          failed = true;
        }
      }
      if (failed) throw firstError;
    } finally {
      this.busy = false;
    }
  }

  private async processOutbox() {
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
            // Drop events for superseded deadline revisions, finished/deleted tasks or stale due-soon warnings.
            const current = await this.deadlineCurrent(tx, event);
            if (
              current &&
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
                  deadlineAt: event.deadlineAt,
                },
                update: {},
              });
            if (
              current &&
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
              data: {
                processedAt: new Date(),
                ...(current ? {} : { lastError: "Deadline superseded" }),
              },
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
  }

  private async dispatchEmail() {
    if (!this.emailProvider.available()) return;
    const claimed = await this.db.$transaction(async (tx) => {
      // Without provider idempotency a stale claim may already have been sent, and an
      // SMTP claim is unknown to Resend even after switching providers. The database
      // clock matches the claim query below, so worker clock skew cannot open a gap.
      const replayable = this.email.idempotent();
      await tx.$executeRaw`UPDATE "NotificationDelivery" SET status='FAILED', payload=NULL, "lastError"=${OUTCOME_UNKNOWN} WHERE provider='EMAIL' AND status='SENDING' AND "claimedAt" < NOW() - INTERVAL '1 minute' AND (NOT ${replayable} OR "lastError" = ${SMTP_CLAIM})`;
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
        // claimedAt stays so an in-flight send's acceptance still reconciles.
        data: {
          status: "FAILED",
          lastError: WINDOW_EXHAUSTED,
          payload: null,
        },
      });
      // Row-locking cleanup first, then the budget lock, as in EmailOutboxService:
      // after the budget lock only SKIP LOCKED reads follow, so no lock-order cycle.
      if (!(await sendBudgetAvailable(tx, this.env, this.email))) return null;
      const rows = await tx.$queryRaw<
        { id: string }[]
      >`SELECT id FROM "NotificationDelivery" WHERE provider='EMAIL' AND attempts < 5 AND ((status IN ('PENDING','RETRY') AND "nextAttemptAt" <= NOW()) OR (${replayable} AND status='SENDING' AND "claimedAt" < NOW() - INTERVAL '1 minute' AND "lastError" IS DISTINCT FROM ${SMTP_CLAIM})) ORDER BY "nextAttemptAt", id FOR UPDATE SKIP LOCKED LIMIT 1`;
      if (!rows.length) return null;
      await recordSendAttempt(tx, this.env);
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
          ...(this.email.idempotent() ? {} : { lastError: SMTP_CLAIM }),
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
    let providerId: string | undefined;
    const accept = (id: string) =>
      this.db.notificationDelivery.updateMany({
        where: {
          id: claimed.id,
          claimedAt: claimed.claimedAt,
          // A slow send may already have been marked unknown by stale cleanup.
          OR: [
            { status: "SENDING" },
            {
              status: "FAILED",
              lastError: { in: [OUTCOME_UNKNOWN, WINDOW_EXHAUSTED] },
            },
          ],
        },
        data: {
          status: "ACCEPTED",
          providerId: id,
          lastError: null,
          claimedAt: null,
          payload: null,
        },
      });
    try {
      // Revalidate in a short transaction, then call the provider outside it so no row
      // lock or connection is held across the network request. A revocation, deadline
      // change or completion committed after this check can still race one in-flight send.
      const mail = await this.db.$transaction(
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
          if (!(await this.deadlineCurrent(tx, event)))
            throw new DeadlineSupersededError();
          try {
            return mailSchema.parse(
              openEmail(claimed.payload!, this.env.JWT_SECRET),
            );
          } catch {
            throw new EmailDeliveryError(false);
          }
        },
        { timeout: 15000 },
      );
      const id = await this.email.send(mail);
      providerId = id;
      await accept(id);
      await this.db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${id}, 0))::text`;
        await reconcileEmailEvents(tx, id);
      });
    } catch (error) {
      // The provider accepted it; record that instead of retrying a sent message.
      if (providerId) {
        await accept(providerId);
        return;
      }
      // A deadline reminder whose recipient lost eligibility (access, preference, email)
      // is cancelled like a superseded one; other notifications keep the FAILED contract.
      const ineligible =
        error instanceof ForbiddenException ||
        error instanceof NotFoundException;
      if (
        error instanceof DeadlineSupersededError ||
        (event.deadlineAt && ineligible)
      ) {
        await this.db.notificationDelivery.updateMany({
          where: {
            id: claimed.id,
            status: "SENDING",
            claimedAt: claimed.claimedAt,
          },
          data: {
            status: "CANCELLED",
            claimedAt: null,
            payload: null,
            lastError: ineligible
              ? "Recipient no longer eligible"
              : "Deadline superseded",
          },
        });
        return;
      }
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
          nextAttemptAt: new Date(Date.now() + retryDelayMs(attempts, error)),
          claimedAt: null,
          lastError:
            error instanceof EmailDeliveryError
              ? deliveryError(error)
              : permanent
                ? "Delivery denied"
                : "Delivery failed",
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
    const tasks = await this.db.task.findMany({
      where: {
        workspaceId: wid,
        deletedAt: null,
        projectId: { in: ids },
        id: {
          in: items.flatMap((item) => (item.taskId ? [item.taskId] : [])),
        },
      },
      select: { id: true, title: true },
    });
    const titles = new Map(tasks.map((task) => [task.id, task.title]));
    return {
      items: items.map(({ outboxId, ...item }) => ({
        ...item,
        actor: people.get(byEvent.get(outboxId) ?? "") ?? null,
        taskTitle: titles.get(item.taskId ?? "") ?? null,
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
