import { Prisma } from "@prisma/client";
import { overdueWhere } from "./task-deadline";

export type PersonalTaskView =
  | "all"
  | "today"
  | "upcoming"
  | "overdue"
  | "completed"
  | "unscheduled";

export function personalTaskCondition(
  view: PersonalTaskView,
  now: Date,
): Prisma.TaskWhereInput {
  const vietnamDay = new Date(now.getTime() + 7 * 3600000)
    .toISOString()
    .slice(0, 10);
  const start = new Date(`${vietnamDay}T00:00:00+07:00`);
  const end = new Date(start.getTime() + 86400000);
  // Timed tasks are bucketed by their effective deadline (which may cross midnight) and
  // move to "overdue" the moment it passes; date-only tasks keep the due-date buckets.
  if (view === "today")
    return {
      completedAt: null,
      OR: [
        { deadlineAt: null, dueAt: { gte: start, lt: end } },
        { deadlineAt: { gt: now, lt: end } },
      ],
    };
  if (view === "upcoming")
    return {
      completedAt: null,
      OR: [
        { deadlineAt: null, dueAt: { gte: end } },
        { deadlineAt: { gte: end } },
      ],
    };
  if (view === "overdue") return overdueWhere(now, start);
  if (view === "completed") return { completedAt: { not: null } };
  if (view === "unscheduled") return { completedAt: null, dueAt: null };
  return {};
}
