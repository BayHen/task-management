import { BadRequestException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { z } from "zod";

// Scheduling timezone used by every task date (Asia/Ho_Chi_Minh, UTC+7, no DST).
const schedulingOffsetMs = 7 * 3600000;
export const dueSoonMs = 10 * 60000;

export const completionTime = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
  .nullable();

export type DeadlineMode =
  | "NONE"
  | "DATE_ONLY"
  | "ESTIMATED_DURATION"
  | "FIXED_COMPLETION_TIME";
export type DeadlineState = "NONE" | "ON_TRACK" | "DUE_SOON" | "OVERDUE";
export type DeadlineFields = {
  startAt: Date | null;
  dueAt: Date | null;
  estimatedMinutes: number | null;
  completionTime: string | null;
  createdAt: Date;
};

export function schedulingDay(value: Date) {
  return new Date(value.getTime() + schedulingOffsetMs)
    .toISOString()
    .slice(0, 10);
}

/** Same-day or multi-day scheduling, independent of whether the mode input is filled in. */
export function scheduleKind(startAt: Date | null, dueAt: Date | null) {
  if (!startAt || !dueAt) return "INCOMPLETE" as const;
  const start = schedulingDay(startAt);
  const due = schedulingDay(dueAt);
  // Inverted ranges are rejected by dates(); never treat them as a timed mode.
  if (due < start) return "INCOMPLETE" as const;
  return start === due ? ("SAME_DAY" as const) : ("MULTI_DAY" as const);
}

export function deadlineMode(task: DeadlineFields): DeadlineMode {
  if (!task.dueAt) return "NONE";
  const kind = scheduleKind(task.startAt, task.dueAt);
  if (kind === "SAME_DAY" && task.estimatedMinutes) return "ESTIMATED_DURATION";
  if (kind === "MULTI_DAY" && task.completionTime)
    return "FIXED_COMPLETION_TIME";
  return "DATE_ONLY";
}

/** Time-specific effective deadline; null keeps the legacy date-only behavior. */
export function effectiveDeadline(task: DeadlineFields): Date | null {
  const mode = deadlineMode(task);
  if (mode === "ESTIMATED_DURATION")
    return new Date(task.createdAt.getTime() + task.estimatedMinutes! * 60000);
  if (mode === "FIXED_COMPLETION_TIME")
    return new Date(
      `${schedulingDay(task.dueAt!)}T${task.completionTime}:00+07:00`,
    );
  return null;
}

/** Rejects inputs that are invalid for the active mode of the resulting task. */
export function validateDeadline(
  task: DeadlineFields,
  changed: { estimatedMinutes?: unknown },
) {
  const kind = scheduleKind(task.startAt, task.dueAt);
  if (
    kind === "SAME_DAY" &&
    changed.estimatedMinutes !== undefined &&
    task.estimatedMinutes === 0
  )
    throw new BadRequestException("Estimated effort must be positive");
}

export function deadlineState(
  deadlineAt: Date | null,
  completedAt: Date | null,
  now: Date,
): DeadlineState {
  if (!deadlineAt || completedAt) return "NONE";
  const left = deadlineAt.getTime() - now.getTime();
  return left <= 0 ? "OVERDUE" : left <= dueSoonMs ? "DUE_SOON" : "ON_TRACK";
}

/** Active overdue policy: time-specific deadlines first, legacy date-only otherwise. */
export function overdueWhere(
  now: Date,
  dateOnlyBefore = now,
): Prisma.TaskWhereInput {
  return {
    completedAt: null,
    OR: [
      { deadlineAt: { lte: now } },
      { deadlineAt: null, dueAt: { lt: dateOnlyBefore } },
    ],
  };
}

export function notOverdueWhere(
  now: Date,
  dateOnlyBefore = now,
): Prisma.TaskWhereInput {
  return {
    OR: [
      { completedAt: { not: null } },
      { deadlineAt: { gt: now } },
      { deadlineAt: null, dueAt: null },
      { deadlineAt: null, dueAt: { gte: dateOnlyBefore } },
    ],
  };
}

function column(alias: "t" | "a" | "", name: string) {
  return Prisma.raw(alias ? `${alias}."${name}"` : `"${name}"`);
}

export function overdueSql(
  alias: "t" | "a" | "",
  now: Date,
  dateOnlyBefore = now,
) {
  const deadline = column(alias, "deadlineAt");
  return Prisma.sql`(${column(alias, "completedAt")} IS NULL AND (${deadline} <= ${now} OR (${deadline} IS NULL AND ${column(alias, "dueAt")} < ${dateOnlyBefore})))`;
}

/**
 * The single punctuality policy for completed tasks: a time-specific deadline is met
 * when completedAt <= deadlineAt; historical date-only tasks (deadlineAt NULL) are on
 * time when completed on or before the due date in Asia/Ho_Chi_Minh.
 */
export function onTimeSql(alias: "t" | "a" | "") {
  const completed = column(alias, "completedAt");
  const deadline = column(alias, "deadlineAt");
  const due = column(alias, "dueAt");
  return Prisma.sql`(${completed} IS NOT NULL AND CASE WHEN ${deadline} IS NOT NULL THEN ${completed} <= ${deadline} ELSE (${completed} + interval '7 hours')::date <= (${due} + interval '7 hours')::date END)`;
}

/** Instant used for due-date buckets: the timed deadline when set, else the legacy due date. */
export function effectiveDueSql(alias: "t" | "a" | "") {
  return Prisma.sql`COALESCE(${column(alias, "deadlineAt")}, ${column(alias, "dueAt")})`;
}

/** Excludes tasks whose time-specific deadline already passed (for "upcoming"/"today" buckets). */
export function timedPendingSql(alias: "t" | "a" | "", now: Date) {
  const deadline = column(alias, "deadlineAt");
  return Prisma.sql`(${deadline} IS NULL OR ${deadline} > ${now})`;
}
