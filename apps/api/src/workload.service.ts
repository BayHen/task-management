import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import {
  analyticsQuery,
  analyticsScope,
  vietnamDayStart,
} from "./analytics-input";
import { input } from "./domain-input";
import { PermissionService } from "./permission.service";
import { PrismaService } from "./prisma.service";
import { effectiveDueSql, overdueSql, timedPendingSql } from "./task-deadline";

const workloadQuery = analyticsQuery.safeExtend({
  page: z.coerce.number().int().min(1).max(100000).default(1),
});
export type MemberWorkload = {
  userId: string;
  name: string;
  assigned: number;
  active: number;
  completed: number;
  overdue: number;
  upcoming: number;
  allocatedTasks: number;
  allocatedMinutes: number | null;
  missingEstimates: number;
  capacityMinutesPerWeek: number | null;
  projects: { id: string; name: string; assigned: number }[];
  days: { day: string; count: number }[];
};

@Injectable()
export class WorkloadService {
  constructor(
    private readonly db: PrismaService,
    private readonly policy: PermissionService,
  ) {}

  async list(wid: string, uid: string, query: unknown, now = new Date()) {
    const q = input(workloadQuery, query);
    this.policy.manage((await this.policy.workspace(this.db, wid, uid)).role);
    if (q.projectId) await this.policy.project(this.db, wid, q.projectId, uid);
    const scope = analyticsScope(q, this.policy.projectVisibilitySql(wid, uid));
    const start = vietnamDayStart(now);
    const next = new Date(start.getTime() + 8 * 86400000);
    const from = q.from ? new Date(`${q.from}T00:00:00+07:00`) : start;
    const to = q.to
      ? new Date(new Date(`${q.to}T00:00:00+07:00`).getTime() + 86400000)
      : new Date(start.getTime() + 28 * 86400000);
    const capacityDays =
      q.from && q.to
        ? (Date.parse(q.to) - Date.parse(q.from)) / 86400000 + 1
        : null;
    const [result] = await this.db.$queryRaw<
      { total: number; items: MemberWorkload[] }[]
    >(Prisma.sql`
      ${scope}, allocations AS MATERIALIZED (
        SELECT t.*, a."userId", COUNT(*) OVER (PARTITION BY t.id)::float8 AS shares
        FROM tasks t JOIN "TaskAssignee" a ON a."taskId" = t.id AND a."workspaceId" = t."workspaceId"
      ), project_counts AS MATERIALIZED (
        SELECT t."userId", p.id, p.name, COUNT(*)::int AS assigned FROM allocations t
        JOIN projects p ON p.id = t."projectId" GROUP BY t."userId", p.id, p.name
      ), day_counts AS MATERIALIZED (
        SELECT t."userId", (${effectiveDueSql("t")} + interval '7 hours')::date::text AS day, COUNT(*)::int AS count
        FROM allocations t WHERE t."completedAt" IS NULL AND ${effectiveDueSql("t")} >= ${from} AND ${effectiveDueSql("t")} < ${to}
        GROUP BY t."userId", day
      ), members AS MATERIALIZED (
        SELECT m."userId", u.name, m."capacityMinutesPerWeek" FROM "Membership" m JOIN "User" u ON u.id = m."userId"
        WHERE m."workspaceId" = ${wid}::uuid
          ${q.assigneeId ? Prisma.sql`AND m."userId" = ${q.assigneeId}::uuid` : Prisma.empty}
          AND EXISTS (SELECT 1 FROM "Membership" actor WHERE actor."workspaceId" = m."workspaceId" AND actor."userId" = ${uid}::uuid AND actor.role IN ('OWNER', 'MANAGER'))
      )
      SELECT (SELECT COUNT(*)::int FROM members) AS total,
        COALESCE((SELECT jsonb_agg(row_to_json(row)) FROM (
          SELECT m.*, COUNT(a.id)::int AS assigned,
            COUNT(a.id) FILTER (WHERE a."completedAt" IS NULL)::int AS active,
            COUNT(a.id) FILTER (WHERE a."completedAt" IS NOT NULL)::int AS completed,
            COUNT(a.id) FILTER (WHERE ${overdueSql("a", now, start)})::int AS overdue,
            COUNT(a.id) FILTER (WHERE a."completedAt" IS NULL AND ${effectiveDueSql("a")} >= ${start} AND ${effectiveDueSql("a")} < ${next} AND ${timedPendingSql("a", now)})::int AS upcoming,
            COALESCE(SUM(1.0 / a.shares), 0)::float8 AS "allocatedTasks",
            SUM(a."estimatedMinutes" / a.shares) FILTER (WHERE a."completedAt" IS NULL)::float8 AS "allocatedMinutes",
            COUNT(a.id) FILTER (WHERE a."completedAt" IS NULL AND a."estimatedMinutes" IS NULL)::int AS "missingEstimates",
            COALESCE((SELECT jsonb_agg(row_to_json(p)) FROM (
              SELECT p.id, p.name, p.assigned FROM project_counts p
              WHERE p."userId" = m."userId" ORDER BY p.name, p.id LIMIT 50
            ) p), '[]') AS projects,
            COALESCE((SELECT jsonb_agg(row_to_json(d)) FROM (
              SELECT t.day, t.count FROM day_counts t WHERE t."userId" = m."userId" ORDER BY t.day
            ) d), '[]') AS days
          FROM members m LEFT JOIN allocations a ON a."userId" = m."userId"
          GROUP BY m."userId", m.name, m."capacityMinutesPerWeek"
          ORDER BY m.name, m."userId" OFFSET ${(q.page - 1) * 100} LIMIT 100
        ) row), '[]') AS items
    `);
    return {
      ...result!,
      page: q.page,
      pageSize: 100,
      heatmapFrom: from.toISOString(),
      heatmapTo: to.toISOString(),
      items: result!.items.map((m) => {
        const capacity =
          m.capacityMinutesPerWeek === null || capacityDays === null
            ? null
            : (m.capacityMinutesPerWeek * capacityDays) / 7;
        return {
          ...m,
          capacityMinutes: capacity,
          capacityState:
            capacity === null || m.allocatedMinutes === null
              ? "unknown"
              : m.missingEstimates > 0
                ? "incomplete"
                : m.allocatedMinutes > capacity
                  ? "over"
                  : "within",
        };
      }),
    };
  }

  capacity(wid: string, uid: string, memberId: string, body: unknown) {
    const { capacityMinutesPerWeek } = input(
      z.strictObject({
        capacityMinutesPerWeek: z.number().int().min(0).max(10080).nullable(),
      }),
      body,
    );
    return this.db.$transaction(async (tx) => {
      await this.policy.lockWorkspace(tx, wid);
      this.policy.manage((await this.policy.workspace(tx, wid, uid)).role);
      await this.policy.workspace(tx, wid, memberId);
      await tx.membership.update({
        where: { userId_workspaceId: { userId: memberId, workspaceId: wid } },
        data: { capacityMinutesPerWeek },
      });
      await tx.auditLog.create({
        data: {
          workspaceId: wid,
          actorId: uid,
          action: "member.capacity.updated",
          entityType: "member",
          entityId: memberId,
        },
      });
      return { capacityMinutesPerWeek };
    });
  }
}
