import { Prisma } from "@prisma/client";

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
  if (view === "today")
    return { completedAt: null, dueAt: { gte: start, lt: end } };
  if (view === "upcoming") return { completedAt: null, dueAt: { gte: end } };
  if (view === "overdue") return { completedAt: null, dueAt: { lt: start } };
  if (view === "completed") return { completedAt: { not: null } };
  if (view === "unscheduled") return { completedAt: null, dueAt: null };
  return {};
}
