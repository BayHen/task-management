import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from "@nestjs/common";
import { z } from "zod";
import { input, version } from "./domain-input";
import { PermissionService } from "./permission.service";
import { PrismaService } from "./prisma.service";
import { queueDeadlineNotice, queueNotification } from "./notification.service";
import {
  deadlineMode,
  effectiveDeadline,
  schedulingDay,
} from "./task-deadline";

const rule = z
  .object({
    version,
    unit: z.enum(["DAILY", "WEEKLY", "MONTHLY"]),
    interval: z.number().int().min(1).max(365),
    timezone: z.enum(["Asia/Ho_Chi_Minh", "UTC"]),
    anchorDate: z.iso.date(),
    endDate: z.iso.date().nullable(),
  })
  .strict();

export function nextRecurrenceDate(
  date: string,
  unit: "DAILY" | "WEEKLY" | "MONTHLY",
  interval: number,
  anchorDay: number,
) {
  const [year, month, day] = date.split("-").map(Number) as [
    number,
    number,
    number,
  ];
  const next =
    unit === "MONTHLY"
      ? new Date(Date.UTC(year, month - 1 + interval, 1))
      : new Date(
          Date.UTC(
            year,
            month - 1,
            day + interval * (unit === "WEEKLY" ? 7 : 1),
          ),
        );
  if (unit === "MONTHLY")
    next.setUTCDate(
      Math.min(
        anchorDay,
        new Date(
          Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 0),
        ).getUTCDate(),
      ),
    );
  return next.toISOString().slice(0, 10);
}

export function localDate(now: Date, timezone: "Asia/Ho_Chi_Minh" | "UTC") {
  if (timezone === "UTC") return now.toISOString().slice(0, 10);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const value = (part: string) =>
    parts.find((item) => item.type === part)!.value;
  return `${value("year")}-${value("month")}-${value("day")}`;
}

function dateOnly(value: string) {
  return new Date(`${value}T00:00:00.000Z`);
}
function localBoundary(value: string, timezone: string, end: boolean) {
  return new Date(
    dateOnly(value).getTime() -
      (timezone === "Asia/Ho_Chi_Minh" ? 7 * 3600000 : 0) +
      (end ? 86400000 - 1 : 0),
  );
}

@Injectable()
export class RecurrenceService implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private busy = false;
  constructor(
    private readonly db: PrismaService,
    private readonly policy: PermissionService,
  ) {}
  onModuleInit() {
    this.timer = setInterval(
      () => void this.processDue().catch(() => {}),
      60000,
    );
    this.timer.unref();
    void this.processDue().catch(() => {});
  }
  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async get(wid: string, pid: string, tid: string, uid: string) {
    await this.policy.project(this.db, wid, pid, uid);
    const task = await this.db.task.findFirst({
      where: { id: tid, workspaceId: wid, projectId: pid, deletedAt: null },
    });
    if (!task) throw new NotFoundException();
    // Read after the task: a save in between yields an old version, so the
    // client gets a conflict instead of overwriting a schedule it never saw.
    const recurrence = await this.db.taskRecurrence.findUnique({
      where: { sourceTaskId: tid },
    });
    return {
      version: task.version,
      item: recurrence
        ? {
            ...recurrence,
            nextOccurrence: recurrence.nextDate.toISOString().slice(0, 10),
          }
        : null,
    };
  }

  async save(
    wid: string,
    pid: string,
    tid: string,
    uid: string,
    body: unknown,
  ) {
    const data = input(rule, body);
    if (data.endDate && data.endDate < data.anchorDate)
      throw new BadRequestException("End date precedes start date");
    return this.db.$transaction(async (tx) => {
      await this.policy.lockProject(tx, wid, pid);
      await this.policy.project(tx, wid, pid, uid, true);
      const task = await tx.task.findFirst({
        where: { id: tid, workspaceId: wid, projectId: pid, deletedAt: null },
      });
      if (!task) throw new NotFoundException();
      if (task.version !== data.version)
        throw new ConflictException("Version conflict");
      await tx.task.update({
        where: { id: tid, workspaceId: wid, projectId: pid },
        data: { version: { increment: 1 } },
      });
      const saved = await tx.taskRecurrence.upsert({
        where: { sourceTaskId: tid },
        create: {
          sourceTaskId: tid,
          unit: data.unit,
          interval: data.interval,
          timezone: data.timezone,
          anchorDate: dateOnly(data.anchorDate),
          nextDate: dateOnly(data.anchorDate),
          endDate: data.endDate ? dateOnly(data.endDate) : null,
        },
        update: {
          unit: data.unit,
          interval: data.interval,
          timezone: data.timezone,
          anchorDate: dateOnly(data.anchorDate),
          nextDate: dateOnly(data.anchorDate),
          endDate: data.endDate ? dateOnly(data.endDate) : null,
          pausedAt: null,
          lastError: null,
        },
      });
      await tx.auditLog.create({
        data: {
          workspaceId: wid,
          projectId: pid,
          actorId: uid,
          entityType: "task",
          entityId: tid,
          action: "recurrence.configured",
        },
      });
      return saved;
    });
  }

  async pause(
    wid: string,
    pid: string,
    tid: string,
    uid: string,
    paused: boolean,
  ) {
    return this.db.$transaction(async (tx) => {
      await this.policy.lockProject(tx, wid, pid);
      await this.policy.project(tx, wid, pid, uid, true);
      const task = await tx.task.findFirst({
        where: { id: tid, workspaceId: wid, projectId: pid, deletedAt: null },
      });
      if (!task) throw new NotFoundException();
      const recurrence = await tx.taskRecurrence.findUnique({
        where: { sourceTaskId: tid },
      });
      if (!recurrence) throw new NotFoundException();
      // A schedule form opened before this change must not silently undo it.
      await tx.task.update({
        where: { id: tid, workspaceId: wid, projectId: pid },
        data: { version: { increment: 1 } },
      });
      // Owner decision: resuming skips dates missed while paused instead of back-filling them.
      let nextDate = recurrence.nextDate.toISOString().slice(0, 10);
      const today = localDate(
        new Date(),
        recurrence.timezone as "UTC" | "Asia/Ho_Chi_Minh",
      );
      // Only a real resume skips; an active rule keeps its downtime backlog.
      if (!paused && recurrence.pausedAt)
        while (nextDate < today)
          nextDate = nextRecurrenceDate(
            nextDate,
            recurrence.unit as "DAILY" | "WEEKLY" | "MONTHLY",
            recurrence.interval,
            recurrence.anchorDate.getUTCDate(),
          );
      const saved = await tx.taskRecurrence.update({
        where: { id: recurrence.id },
        data: {
          pausedAt: paused ? new Date() : null,
          lastError: null,
          nextDate: dateOnly(nextDate),
        },
      });
      await tx.auditLog.create({
        data: {
          workspaceId: wid,
          projectId: pid,
          actorId: uid,
          entityType: "task",
          entityId: tid,
          action: paused ? "recurrence.paused" : "recurrence.resumed",
        },
      });
      return saved;
    });
  }

  async processDue(now = new Date()) {
    if (this.busy) return;
    this.busy = true;
    try {
      const candidates = await this.db.taskRecurrence.findMany({
        where: {
          pausedAt: null,
          nextDate: { lte: new Date(now.getTime() + 86400000) },
          // Ended series stay out, else they fill the batch and starve active rules.
          OR: [
            { endDate: null },
            { nextDate: { lte: this.db.taskRecurrence.fields.endDate } },
          ],
        },
        select: { id: true },
        take: 100,
        orderBy: { nextDate: "asc" },
      });
      for (const candidate of candidates) {
        try {
          await this.db.$transaction(
            async (tx) => {
              const scope = await tx.taskRecurrence.findUnique({
                where: { id: candidate.id },
                select: {
                  sourceTask: {
                    select: { workspaceId: true, projectId: true },
                  },
                },
              });
              if (!scope) return;
              // Same order as user writes (workspace, project, then rule) to avoid deadlocks.
              await this.policy.lockProject(
                tx,
                scope.sourceTask.workspaceId,
                scope.sourceTask.projectId,
              );
              const locked = await tx.$queryRaw<
                { id: string }[]
              >`SELECT id FROM "TaskRecurrence" WHERE id=${candidate.id}::uuid FOR UPDATE SKIP LOCKED`;
              if (!locked.length) return;
              let recurrence = await tx.taskRecurrence.findUniqueOrThrow({
                where: { id: candidate.id },
                include: {
                  sourceTask: { include: { assignees: true, project: true } },
                },
              });
              // The source moved before the lock was taken; the next tick retries.
              if (
                recurrence.sourceTask.projectId !== scope.sourceTask.projectId
              )
                return;
              for (let i = 0; i < 30 && !recurrence.pausedAt; i++) {
                const day = recurrence.nextDate.toISOString().slice(0, 10);
                if (
                  day >
                    localDate(
                      now,
                      recurrence.timezone as "UTC" | "Asia/Ho_Chi_Minh",
                    ) ||
                  (recurrence.endDate &&
                    recurrence.nextDate > recurrence.endDate)
                )
                  break;
                const source = recurrence.sourceTask;
                const assigneeIds = source.assignees.map(
                  (person) => person.userId,
                );
                const validAssignees = await tx.projectMember.count({
                  where: {
                    projectId: source.projectId,
                    workspaceId: source.workspaceId,
                    userId: { in: assigneeIds },
                    membership: { role: { not: "VIEWER" } },
                  },
                });
                const workflow = await tx.projectTaskStatus.findFirst({
                  where: {
                    projectId: source.projectId,
                    workspaceId: source.workspaceId,
                    category: "TODO",
                    isDefault: true,
                  },
                });
                if (
                  source.deletedAt ||
                  source.project.archivedAt ||
                  validAssignees !== assigneeIds.length ||
                  !workflow
                ) {
                  await tx.taskRecurrence.update({
                    where: { id: recurrence.id },
                    data: {
                      pausedAt: now,
                      lastError: "Source or assignees unavailable",
                    },
                  });
                  break;
                }
                const existing = await tx.taskOccurrence.findUnique({
                  where: {
                    recurrenceId_date: {
                      recurrenceId: recurrence.id,
                      date: recurrence.nextDate,
                    },
                  },
                });
                if (!existing) {
                  const last = await tx.task.aggregate({
                    where: {
                      projectId: source.projectId,
                      workspaceId: source.workspaceId,
                      workflowStatusId: workflow.id,
                      deletedAt: null,
                    },
                    _max: { position: true },
                  });
                  // Same gap as TaskService.position, so later reorders rarely rebalance.
                  const position = (last._max.position ?? 0) + 1024;
                  if (position > 2147483647) {
                    await tx.taskRecurrence.update({
                      where: { id: recurrence.id },
                      data: {
                        pausedAt: now,
                        lastError: "Ordering capacity reached",
                      },
                    });
                    break;
                  }
                  // Resolve the occurrence's own deadline from its own creation instant;
                  // never copy the source task's absolute deadlineAt.
                  // Timed sources are laid out on the Asia/Ho_Chi_Minh scheduling calendar the
                  // deadline resolver uses, keeping the source's day span (0 for same-day), so
                  // a UTC recurrence cannot turn a same-day task into a multi-day one.
                  // Date-only sources keep the historical single-day occurrence.
                  const timed = [
                    "ESTIMATED_DURATION",
                    "FIXED_COMPLETION_TIME",
                  ].includes(deadlineMode(source));
                  const zone = timed ? "Asia/Ho_Chi_Minh" : recurrence.timezone;
                  const span =
                    timed && source.startAt && source.dueAt
                      ? (dateOnly(schedulingDay(source.dueAt)).getTime() -
                          dateOnly(schedulingDay(source.startAt)).getTime()) /
                        86400000
                      : 0;
                  const dueDay = new Date(
                    dateOnly(day).getTime() + span * 86400000,
                  )
                    .toISOString()
                    .slice(0, 10);
                  const schedule = {
                    startAt: source.startAt
                      ? localBoundary(day, zone, false)
                      : null,
                    dueAt: source.dueAt
                      ? localBoundary(dueDay, zone, true)
                      : null,
                    estimatedMinutes: source.estimatedMinutes,
                    completionTime: source.completionTime,
                    createdAt: new Date(),
                  };
                  const task = await tx.task.create({
                    data: {
                      ...schedule,
                      workspaceId: source.workspaceId,
                      projectId: source.projectId,
                      title: source.title,
                      description: source.description,
                      priority: source.priority,
                      status: "TODO",
                      workflowStatusId: workflow.id,
                      createdById: source.createdById,
                      deadlineAt: effectiveDeadline(schedule),
                      position,
                    },
                  });
                  await tx.taskAssignee.createMany({
                    data: assigneeIds.map((userId) => ({
                      taskId: task.id,
                      projectId: task.projectId,
                      workspaceId: task.workspaceId,
                      userId,
                    })),
                  });
                  await tx.taskOccurrence.create({
                    data: {
                      recurrenceId: recurrence.id,
                      date: recurrence.nextDate,
                      taskId: task.id,
                    },
                  });
                  await tx.auditLog.create({
                    data: {
                      workspaceId: task.workspaceId,
                      projectId: task.projectId,
                      actorId: source.project.ownerId,
                      entityType: "task",
                      entityId: task.id,
                      action: "recurrence.generated",
                      changes: { recurrenceId: recurrence.id, date: day },
                    },
                  });
                  for (const recipientId of assigneeIds)
                    await queueNotification(tx, {
                      workspaceId: task.workspaceId,
                      projectId: task.projectId,
                      taskId: task.id,
                      actorId: source.project.ownerId,
                      recipientId,
                      kind: "TASK_ASSIGNED",
                    });
                  await queueDeadlineNotice(tx, task.id);
                }
                const nextDate = nextRecurrenceDate(
                  day,
                  recurrence.unit as "DAILY" | "WEEKLY" | "MONTHLY",
                  recurrence.interval,
                  recurrence.anchorDate.getUTCDate(),
                );
                recurrence = await tx.taskRecurrence.update({
                  where: { id: recurrence.id },
                  data: { nextDate: dateOnly(nextDate) },
                  include: {
                    sourceTask: { include: { assignees: true, project: true } },
                  },
                });
              }
            },
            { timeout: 30000 },
          );
        } catch {
          // The next tick retries uncommitted occurrences.
        }
      }
    } finally {
      this.busy = false;
    }
  }
}
