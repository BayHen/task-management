import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  analyticsQuery,
  analyticsScope,
  percentage,
  vietnamDayStart,
} from "./analytics-input";
import { input } from "./domain-input";
import { PermissionService } from "./permission.service";
import { PrismaService } from "./prisma.service";

type Distribution = { name: string; count: number };
export type AnalyticsSnapshot = {
  projects: number;
  activeProjects: number;
  completedProjects: number;
  archivedProjects: number;
  tasks: number;
  completed: number;
  inProgress: number;
  overdue: number;
  upcoming: number;
  estimatedMinutes: number | null;
  missingEstimates: number;
  completedWithDeadline: number;
  dependencyConflicts: number;
  milestones: {
    id: string;
    name: string;
    projectId: string;
    completedAt: string | null;
    dueAt: string | null;
  }[];
  milestoneCount: number;
  completedMilestones: number;
  onTime: number;
  status: Distribution[];
  priority: Distribution[];
  trends: { day: string; count: number }[];
  progress: {
    id: string;
    name: string;
    total: number;
    completed: number;
    overdue: number;
    blocked: number;
    estimatedMinutes: number | null;
  }[];
  deadlines: { id: string; title: string; projectId: string; dueAt: string }[];
  activity: { id: string; action: string; createdAt: string }[];
};

@Injectable()
export class AnalyticsService {
  constructor(
    private readonly db: PrismaService,
    private readonly policy: PermissionService,
  ) {}

  async dashboard(wid: string, uid: string, query: unknown, now = new Date()) {
    const q = input(analyticsQuery, query);
    await this.policy.workspace(this.db, wid, uid);
    if (q.projectId) await this.policy.project(this.db, wid, q.projectId, uid);
    const start = vietnamDayStart(now);
    const upcomingEnd = new Date(start.getTime() + 8 * 86400000);
    const from = q.from ? new Date(`${q.from}T00:00:00+07:00`) : null;
    const to = q.to
      ? new Date(new Date(`${q.to}T00:00:00+07:00`).getTime() + 86400000)
      : null;
    const trendStart = from ?? new Date(start.getTime() - 29 * 86400000);
    const trendEnd = to ?? new Date(start.getTime() + 86400000);
    const scope = analyticsScope(q, this.policy.projectVisibilitySql(wid, uid));
    const [data] = await this.db.$queryRaw<AnalyticsSnapshot[]>(Prisma.sql`
      ${scope}
      SELECT
        (SELECT COUNT(*)::int FROM projects) AS projects,
        (SELECT COUNT(*)::int FROM projects WHERE status = 'ACTIVE') AS "activeProjects",
        (SELECT COUNT(*)::int FROM projects WHERE status = 'COMPLETED') AS "completedProjects",
        (SELECT COUNT(*)::int FROM projects WHERE "archivedAt" IS NOT NULL) AS "archivedProjects",
        COUNT(*)::int AS tasks,
        COUNT(*) FILTER (WHERE "completedAt" IS NOT NULL)::int AS completed,
        COUNT(*) FILTER (WHERE status = 'IN_PROGRESS')::int AS "inProgress",
        COUNT(*) FILTER (WHERE "completedAt" IS NULL AND "dueAt" < ${start})::int AS overdue,
        COUNT(*) FILTER (WHERE "completedAt" IS NULL AND "dueAt" >= ${start} AND "dueAt" < ${upcomingEnd})::int AS upcoming,
        SUM("estimatedMinutes")::float8 AS "estimatedMinutes",
        COUNT(*) FILTER (WHERE "estimatedMinutes" IS NULL)::int AS "missingEstimates",
        COUNT(*) FILTER (WHERE "completedAt" IS NOT NULL AND "dueAt" IS NOT NULL)::int AS "completedWithDeadline",
        COUNT(*) FILTER (WHERE "completedAt" IS NOT NULL AND ("completedAt" + interval '7 hours')::date <= ("dueAt" + interval '7 hours')::date)::int AS "onTime",
        COALESCE((SELECT jsonb_agg(row_to_json(s)) FROM (
          SELECT ws.name, s.count FROM (
            SELECT "workflowStatusId", COUNT(*)::int AS count FROM tasks GROUP BY "workflowStatusId"
          ) s JOIN "ProjectTaskStatus" ws ON ws.id = s."workflowStatusId" ORDER BY ws.name, ws.id
        ) s), '[]') AS status,
        COALESCE((SELECT jsonb_agg(row_to_json(s)) FROM (
          SELECT priority AS name, COUNT(*)::int AS count FROM tasks GROUP BY priority ORDER BY priority
        ) s), '[]') AS priority,
        COALESCE((SELECT jsonb_agg(row_to_json(s)) FROM (
          SELECT d.day::date::text AS day, COALESCE(c.count, 0)::int AS count
          FROM generate_series((${trendStart}::timestamp + interval '7 hours')::date,
            (${trendEnd}::timestamp + interval '7 hours')::date - 1, interval '1 day') d(day)
          LEFT JOIN (
            SELECT ("completedAt" + interval '7 hours')::date AS day, COUNT(*)::int AS count
            FROM tasks WHERE "completedAt" >= ${trendStart} AND "completedAt" < ${trendEnd} GROUP BY day
          ) c ON c.day = d.day::date
          WHERE EXISTS (SELECT 1 FROM tasks) ORDER BY d.day
        ) s), '[]') AS trends,
        COALESCE((SELECT jsonb_agg(row_to_json(s)) FROM (
          SELECT p.id, p.name, COUNT(t.id)::int AS total,
            COUNT(t.id) FILTER (WHERE t."completedAt" IS NOT NULL)::int AS completed,
            COUNT(t.id) FILTER (WHERE t."completedAt" IS NULL AND t."dueAt" < ${start})::int AS overdue,
            COUNT(t.id) FILTER (WHERE t.status = 'BLOCKED')::int AS blocked,
            SUM(t."estimatedMinutes")::float8 AS "estimatedMinutes"
          FROM projects p LEFT JOIN tasks t ON t."projectId" = p.id GROUP BY p.id, p.name
          ORDER BY p.name, p.id LIMIT 50
        ) s), '[]') AS progress,
        COALESCE((SELECT jsonb_agg(row_to_json(s)) FROM (
          SELECT id, title, "projectId", "dueAt" AT TIME ZONE 'UTC' AS "dueAt" FROM tasks WHERE "completedAt" IS NULL AND "dueAt" >= ${start}
            AND "dueAt" < ${upcomingEnd} ORDER BY "dueAt", id LIMIT 10
        ) s), '[]') AS deadlines,
        COALESCE((SELECT jsonb_agg(row_to_json(s)) FROM (
          SELECT a.id, a.action, a."createdAt" AT TIME ZONE 'UTC' AS "createdAt" FROM "AuditLog" a
          LEFT JOIN projects p ON p.id = a."projectId" AND p."workspaceId" = a."workspaceId"
          WHERE a."workspaceId" = ${wid}::uuid
            AND (p.id IS NOT NULL OR (a."projectId" IS NULL
              AND ${!q.projectId && !q.assigneeId && !q.status && !q.workflowStatusId && !q.priority}
              AND EXISTS (SELECT 1 FROM "Membership" m WHERE m."workspaceId" = a."workspaceId" AND m."userId" = ${uid}::uuid)))
            AND (a."entityType" IS DISTINCT FROM 'task' OR EXISTS (SELECT 1 FROM tasks t WHERE t.id = a."entityId"))
            ${from && to ? Prisma.sql`AND a."createdAt" >= ${from} AND a."createdAt" < ${to}` : Prisma.empty}
          ORDER BY a."createdAt" DESC, a.id DESC LIMIT 8
        ) s), '[]') AS activity,
        (SELECT COUNT(*)::int FROM "TaskDependency" d
          JOIN tasks s ON s.id = d."successorId"
          JOIN "Task" predecessor ON predecessor.id = d."predecessorId" AND predecessor."workspaceId" = s."workspaceId" AND predecessor."projectId" = s."projectId"
          WHERE predecessor."deletedAt" IS NULL AND (
            (s.status IN ('IN_PROGRESS', 'IN_REVIEW', 'DONE') AND predecessor."completedAt" IS NULL)
            OR (s."startAt" IS NOT NULL AND predecessor."dueAt" > s."startAt")
          )) AS "dependencyConflicts",
        (SELECT COUNT(*)::int FROM "Milestone" m JOIN projects p ON p.id = m."projectId"
          WHERE ${from && to ? Prisma.sql`m."dueAt" >= ${from} AND m."dueAt" < ${to}` : Prisma.sql`true`}) AS "milestoneCount",
        (SELECT COUNT(*)::int FROM "Milestone" m JOIN projects p ON p.id = m."projectId"
          WHERE m."completedAt" IS NOT NULL ${from && to ? Prisma.sql`AND m."dueAt" >= ${from} AND m."dueAt" < ${to}` : Prisma.empty}) AS "completedMilestones",
        COALESCE((SELECT jsonb_agg(row_to_json(s)) FROM (
          SELECT m.id, m.name, m."projectId", m."completedAt" AT TIME ZONE 'UTC' AS "completedAt", m."dueAt" AT TIME ZONE 'UTC' AS "dueAt" FROM "Milestone" m JOIN projects p ON p.id = m."projectId"
          WHERE ${from && to ? Prisma.sql`m."dueAt" >= ${from} AND m."dueAt" < ${to}` : Prisma.sql`true`}
          ORDER BY m."dueAt" NULLS LAST, m.id LIMIT 50
        ) s), '[]') AS milestones
      FROM tasks
    `);
    return {
      ...data!,
      completionRate: percentage(data!.completed, data!.tasks),
      remaining: data!.tasks - data!.completed,
      onTimeRate: data!.completedWithDeadline
        ? percentage(data!.onTime, data!.completedWithDeadline)
        : null,
      asOf: now.toISOString(),
      timezone: "Asia/Ho_Chi_Minh",
      dateBasis: "dueAt",
      trendFrom: trendStart.toISOString(),
      trendTo: trendEnd.toISOString(),
      progress: data!.progress.map((p) => ({
        ...p,
        completionRate: percentage(p.completed, p.total),
        health:
          p.overdue > 0
            ? "at-risk"
            : p.blocked > 0
              ? "blocked"
              : p.total === 0
                ? "no-data"
                : "on-track",
      })),
    };
  }
}
