import { Prisma, Priority, TaskStatus } from "@prisma/client";
import { z } from "zod";
import { effectiveDueSql } from "./task-deadline";

const day = z.iso.date();
export const analyticsQuery = z
  .strictObject({
    projectId: z.uuid().optional(),
    assigneeId: z.uuid().optional(),
    workflowStatusId: z.uuid().optional(),
    status: z.enum(TaskStatus).optional(),
    priority: z.enum(Priority).optional(),
    from: day.optional(),
    to: day.optional(),
    archived: z.enum(["exclude", "include", "only"]).default("exclude"),
  })
  .superRefine((q, ctx) => {
    if (
      !!q.from !== !!q.to ||
      (q.from &&
        q.to &&
        (q.from > q.to ||
          Date.parse(q.to) - Date.parse(q.from) > 365 * 86400000))
    ) {
      ctx.addIssue({
        code: "custom",
        message: "Provide an ordered date range of at most 366 days",
      });
    }
  });

export function vietnamDayStart(now: Date) {
  const day = new Date(now.getTime() + 7 * 3600000).toISOString().slice(0, 10);
  return new Date(`${day}T00:00:00+07:00`);
}

export function percentage(completed: number, total: number) {
  return total === 0 ? 0 : Math.round((completed / total) * 10000) / 100;
}

export function analyticsScope(
  q: z.infer<typeof analyticsQuery>,
  visibility: Prisma.Sql,
) {
  const projects = [visibility];
  if (q.projectId) projects.push(Prisma.sql`p.id = ${q.projectId}::uuid`);
  if (q.archived !== "include")
    projects.push(
      q.archived === "only"
        ? Prisma.sql`p."archivedAt" IS NOT NULL`
        : Prisma.sql`p."archivedAt" IS NULL`,
    );
  const tasks = [Prisma.sql`t."deletedAt" IS NULL`];
  if (q.assigneeId)
    tasks.push(
      Prisma.sql`EXISTS (SELECT 1 FROM "TaskAssignee" a WHERE a."taskId" = t.id AND a."workspaceId" = t."workspaceId" AND a."userId" = ${q.assigneeId}::uuid)`,
    );
  if (q.status) tasks.push(Prisma.sql`t.status::text = ${q.status}`);
  if (q.workflowStatusId)
    tasks.push(Prisma.sql`t."workflowStatusId" = ${q.workflowStatusId}::uuid`);
  if (q.priority) tasks.push(Prisma.sql`t.priority::text = ${q.priority}`);
  if (q.from && q.to) {
    const from = new Date(`${q.from}T00:00:00+07:00`);
    const to = new Date(
      new Date(`${q.to}T00:00:00+07:00`).getTime() + 86400000,
    );
    tasks.push(
      Prisma.sql`${effectiveDueSql("t")} >= ${from} AND ${effectiveDueSql("t")} < ${to}`,
    );
  }
  return Prisma.sql`WITH projects AS MATERIALIZED (
    SELECT p.* FROM "Project" p WHERE ${Prisma.join(projects, " AND ")}
  ), tasks AS MATERIALIZED (
    SELECT t.* FROM "Task" t JOIN projects p ON p.id = t."projectId" AND p."workspaceId" = t."workspaceId"
    WHERE ${Prisma.join(tasks, " AND ")}
  )`;
}
