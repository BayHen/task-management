import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { input } from "./domain-input";
import { PrismaService } from "./prisma.service";
import { PermissionService } from "./permission.service";
import { ENV, Env } from "./config";
import { preferenceInput } from "./profile-input";
import { vietnamDayStart } from "./analytics-input";
import {
  effectiveDueSql,
  onTimeSql,
  overdueSql,
  timedPendingSql,
} from "./task-deadline";

const workQuery = z.strictObject({
  page: z.coerce.number().int().min(1).max(10000).default(1),
  filter: z
    .enum(["all", "viewed", "edited", "created", "completed"])
    .default("all"),
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
});
type WorkItem = {
  id: string;
  resourceId: string;
  projectId: string;
  name: string;
  projectName: string;
  kind: string;
  action: string;
  at: Date;
  status: string;
  priority: string;
  actorId: string;
};
@Injectable()
export class ProfileWorkService {
  constructor(
    private readonly db: PrismaService,
    private readonly policy: PermissionService,
    @Inject(ENV) private readonly env: Env,
  ) {}
  async viewed(wid: string, uid: string, body: unknown) {
    const data = input(
      z.strictObject({
        projectId: z.uuid(),
        resourceId: z.uuid(),
        kind: z.enum(["task", "project"]),
      }),
      body,
    );
    return this.db.$transaction(async (tx) => {
      await this.policy.lockWorkspace(tx, wid);
      const { project } = await this.policy.project(
        tx,
        wid,
        data.projectId,
        uid,
      );
      if (project.archivedAt) throw new NotFoundException();
      if (data.kind === "task") {
        if (
          !(await tx.task.findFirst({
            where: {
              id: data.resourceId,
              projectId: data.projectId,
              workspaceId: wid,
              deletedAt: null,
            },
            select: { id: true },
          }))
        )
          throw new NotFoundException();
      } else if (data.resourceId !== data.projectId)
        throw new NotFoundException();
      const key = {
        userId: uid,
        workspaceId: wid,
        resourceId: data.resourceId,
      };
      const old = await tx.userRecentWork.findUnique({
        where: { userId_workspaceId_resourceId: key },
      });
      const now = new Date();
      if (!old || now.getTime() - old.viewedAt.getTime() >= 300000) {
        await tx.userRecentWork.upsert({
          where: { userId_workspaceId_resourceId: key },
          create: { ...key, projectId: data.projectId, kind: data.kind },
          update: { viewedAt: now, projectId: data.projectId, kind: data.kind },
        });
        await tx.userRecentWork.deleteMany({
          where: {
            userId: uid,
            workspaceId: wid,
            viewedAt: {
              lt: new Date(
                now.getTime() - this.env.RECENT_WORK_RETENTION_DAYS * 86400000,
              ),
            },
          },
        });
        const overflow = await tx.userRecentWork.findMany({
          where: { userId: uid, workspaceId: wid },
          orderBy: [{ viewedAt: "desc" }, { resourceId: "desc" }],
          skip: this.env.RECENT_WORK_MAX_ITEMS,
          select: { resourceId: true },
        });
        if (overflow.length)
          await tx.userRecentWork.deleteMany({
            where: {
              userId: uid,
              workspaceId: wid,
              resourceId: { in: overflow.map((v) => v.resourceId) },
            },
          });
      }
      return { ok: true };
    });
  }
  async clear(wid: string, uid: string) {
    return this.db.$transaction(async (tx) => {
      await this.policy.lockWorkspace(tx, wid);
      await this.policy.workspace(tx, wid, uid);
      await tx.userRecentWork.deleteMany({
        where: { userId: uid, workspaceId: wid },
      });
      return { ok: true };
    });
  }
  async list(
    wid: string,
    uid: string,
    query: unknown,
    activity = false,
    actorId = uid,
  ) {
    const q = input(workQuery, query);
    if (q.from && q.to && q.from > q.to)
      throw new BadRequestException("Invalid date range");
    return this.db.$transaction(
      async (tx) => {
        await this.policy.workspace(tx, wid, uid);
        if (actorId !== uid) await this.policy.workspace(tx, wid, actorId);
        const visibility = this.policy.projectVisibilitySql(wid, uid);
        const dates = Prisma.sql`${q.from ? Prisma.sql`AND e.at >= ${new Date(q.from)}` : Prisma.empty} ${q.to ? Prisma.sql`AND e.at <= ${new Date(q.to)}` : Prisma.empty}`;
        const filter =
          q.filter === "viewed"
            ? Prisma.sql`AND e.action = 'viewed'`
            : q.filter === "created"
              ? Prisma.sql`AND e.action IN ('task.created','project.created','comment.created','comment.replied')`
              : q.filter === "completed"
                ? Prisma.sql`AND e.action = 'task.status_changed' AND e.changes->'status'->>1 = 'DONE'`
                : q.filter === "edited"
                  ? Prisma.sql`AND e.action IN ('task.updated','task.status_changed','task.assignees_changed','project.updated','comment.edited')`
                  : Prisma.empty;
        const items = await tx.$queryRaw<WorkItem[]>(Prisma.sql`
        WITH events AS (
          SELECT a.id::text, a."entityId" AS resource, a."projectId", a."entityType" AS kind, a.action, a."createdAt" AS at, a.changes, a."actorId" FROM "AuditLog" a
          WHERE a."workspaceId"=${wid}::uuid AND a."actorId"=${actorId}::uuid
          AND a.action IN ('task.created','task.updated','task.status_changed','task.assignees_changed','project.created','project.updated','comment.created','comment.replied','comment.edited')
          ${!activity ? Prisma.sql`UNION ALL SELECT r."resourceId"::text, r."resourceId", r."projectId", r.kind, 'viewed', r."viewedAt", NULL::jsonb, r."userId" FROM "UserRecentWork" r WHERE r."userId"=${uid}::uuid AND r."workspaceId"=${wid}::uuid AND r."viewedAt">${new Date(Date.now() - this.env.RECENT_WORK_RETENTION_DAYS * 86400000)}` : Prisma.empty}
        ) SELECT e.id, e.resource AS "resourceId", p.id AS "projectId", p.name AS "projectName", e.kind, e.action, e.at, e."actorId",
          CASE WHEN e.kind='task' THEN t.title ELSE p.name END AS name,
          CASE WHEN e.kind='task' THEN t.status::text ELSE p.status::text END AS status,
          CASE WHEN e.kind='task' THEN t.priority::text ELSE p.priority::text END AS priority
        FROM events e JOIN "Project" p ON p.id=e."projectId" AND p."workspaceId"=${wid}::uuid
        LEFT JOIN "Task" t ON t.id=e.resource AND t."projectId"=p.id AND t."workspaceId"=p."workspaceId"
        WHERE ${visibility} AND p."archivedAt" IS NULL AND (e.kind='project' OR (e.kind='task' AND t.id IS NOT NULL AND t."deletedAt" IS NULL)) ${dates} ${filter}
        ORDER BY e.at DESC, e.id DESC LIMIT 21 OFFSET ${(q.page - 1) * 20}
      `);
        return {
          items: items.slice(0, 20),
          hasMore: items.length > 20,
          page: q.page,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }
  async summary(wid: string, uid: string, query: unknown) {
    const q = input(
      z.strictObject({
        days: z.coerce.number().int().min(1).max(366).default(30),
        from: z.iso.datetime().optional(),
        to: z.iso.datetime().optional(),
        page: z.coerce.number().int().min(1).max(10000).default(1),
      }),
      query,
    );
    const now = new Date();
    const end = q.to ? new Date(q.to) : now;
    const start = q.from
      ? new Date(q.from)
      : new Date(end.getTime() - q.days * 86400000);
    if (start > end || end.getTime() - start.getTime() > 366 * 86400000)
      throw new BadRequestException(
        "Date range must be ordered and at most 366 days",
      );
    return this.db.$transaction(
      async (tx) => {
        await this.policy.workspace(tx, wid, uid);
        const visibility = this.policy.projectVisibilitySql(wid, uid);
        const account = await tx.user.findUniqueOrThrow({
          where: { id: uid },
          select: { preferences: true },
        });
        const { timezone } = preferenceInput.parse(account.preferences);
        const [counts] = await tx.$queryRaw<
          {
            assigned: number;
            completed: number;
            inProgress: number;
            todo: number;
            overdue: number;
            dueToday: number;
            upcoming: number;
            completedInRange: number;
            onTime: number;
            withDeadline: number;
          }[]
        >(Prisma.sql`
        SELECT COUNT(*)::int AS assigned, COUNT(*) FILTER (WHERE t.status='DONE')::int AS completed,
        COUNT(*) FILTER (WHERE t.status='IN_PROGRESS')::int AS "inProgress", COUNT(*) FILTER (WHERE t.status='TODO')::int AS todo,
        COUNT(*) FILTER (WHERE ${overdueSql("t", now, vietnamDayStart(now))})::int AS overdue,
        COUNT(*) FILTER (WHERE t."completedAt" IS NULL AND ${timedPendingSql("t", now)} AND (${effectiveDueSql("t")} AT TIME ZONE 'UTC' AT TIME ZONE ${timezone})::date=(NOW() AT TIME ZONE ${timezone})::date)::int AS "dueToday",
        COUNT(*) FILTER (WHERE t."completedAt" IS NULL AND ${timedPendingSql("t", now)} AND (${effectiveDueSql("t")} AT TIME ZONE 'UTC' AT TIME ZONE ${timezone})::date>(NOW() AT TIME ZONE ${timezone})::date)::int AS upcoming,
        COUNT(*) FILTER (WHERE t."completedAt" BETWEEN ${start} AND ${end})::int AS "completedInRange",
        COUNT(*) FILTER (WHERE t."completedAt" BETWEEN ${start} AND ${end} AND t."dueAt" IS NOT NULL AND ${onTimeSql("t")})::int AS "onTime",
        COUNT(*) FILTER (WHERE t."completedAt" BETWEEN ${start} AND ${end} AND t."dueAt" IS NOT NULL)::int AS "withDeadline"
        FROM "Task" t JOIN "Project" p ON p.id=t."projectId" AND p."workspaceId"=t."workspaceId"
        WHERE ${visibility} AND p."archivedAt" IS NULL AND t."deletedAt" IS NULL AND EXISTS(SELECT 1 FROM "TaskAssignee" a WHERE a."taskId"=t.id AND a."workspaceId"=t."workspaceId" AND a."userId"=${uid}::uuid)
      `);
        const projects = await tx.$queryRaw<
          {
            id: string;
            name: string;
            status: string;
            dueAt: Date | null;
            role: string;
            taskCount: number;
            completedCount: number;
            assignedCount: number;
          }[]
        >(Prisma.sql`
        SELECT p.id,p.name,p.status,p."dueAt",CASE WHEN p."ownerId"=${uid}::uuid THEN 'OWNER' WHEN EXISTS(SELECT 1 FROM "ProjectMember" pm WHERE pm."projectId"=p.id AND pm."workspaceId"=p."workspaceId" AND pm."userId"=${uid}::uuid) THEN 'MEMBER' ELSE 'WORKSPACE' END AS role,
        COUNT(t.id)::int AS "taskCount",COUNT(t.id) FILTER(WHERE t.status='DONE')::int AS "completedCount",
        COUNT(t.id) FILTER(WHERE EXISTS(SELECT 1 FROM "TaskAssignee" a WHERE a."taskId"=t.id AND a."workspaceId"=t."workspaceId" AND a."userId"=${uid}::uuid))::int AS "assignedCount"
        FROM "Project" p LEFT JOIN "Task" t ON t."projectId"=p.id AND t."workspaceId"=p."workspaceId" AND t."deletedAt" IS NULL
        WHERE ${visibility} AND p."archivedAt" IS NULL GROUP BY p.id ORDER BY p."updatedAt" DESC,p.id DESC LIMIT 21 OFFSET ${(q.page - 1) * 20}
      `);
        const taskScope = Prisma.sql`${visibility} AND p."archivedAt" IS NULL AND t."deletedAt" IS NULL AND EXISTS(SELECT 1 FROM "TaskAssignee" a WHERE a."taskId"=t.id AND a."workspaceId"=t."workspaceId" AND a."userId"=${uid}::uuid)`;
        const daily = await tx.$queryRaw<{ day: string; count: number }[]>(
          Prisma.sql`SELECT TO_CHAR(t."completedAt" AT TIME ZONE 'UTC' AT TIME ZONE ${timezone},'YYYY-MM-DD') AS day,COUNT(*)::int AS count FROM "Task" t JOIN "Project" p ON p.id=t."projectId" AND p."workspaceId"=t."workspaceId" WHERE ${taskScope} AND t."completedAt" BETWEEN ${start} AND ${end} GROUP BY day ORDER BY day`,
        );
        const distribution = await tx.$queryRaw<
          { name: string; count: number }[]
        >(
          Prisma.sql`SELECT p.name,COUNT(*)::int AS count FROM "Task" t JOIN "Project" p ON p.id=t."projectId" AND p."workspaceId"=t."workspaceId" WHERE ${taskScope} GROUP BY p.id,p.name ORDER BY count DESC,p.id LIMIT 20`,
        );
        const deadlines = await tx.$queryRaw<
          {
            id: string;
            title: string;
            projectId: string;
            dueAt: Date;
            deadlineAt: Date | null;
          }[]
        >(
          Prisma.sql`SELECT t.id,t.title,t."projectId",t."dueAt",t."deadlineAt" FROM "Task" t JOIN "Project" p ON p.id=t."projectId" AND p."workspaceId"=t."workspaceId" WHERE ${taskScope} AND t."completedAt" IS NULL AND ${effectiveDueSql("t")}>=NOW() AND ${timedPendingSql("t", now)} ORDER BY ${effectiveDueSql("t")},t.id LIMIT 10`,
        );
        const [activity] = await tx.$queryRaw<
          { weekly: number; monthly: number }[]
        >(
          Prisma.sql`SELECT COUNT(*) FILTER(WHERE a."createdAt">NOW()-INTERVAL '7 days')::int AS weekly,COUNT(*)::int AS monthly FROM "AuditLog" a JOIN "Project" p ON p.id=a."projectId" AND p."workspaceId"=a."workspaceId" WHERE ${visibility} AND a."actorId"=${uid}::uuid AND a."createdAt">NOW()-INTERVAL '30 days' AND a.action IN ('task.created','task.updated','task.status_changed','comment.created','comment.replied','project.created','project.updated')`,
        );
        return {
          ...counts!,
          completionRate: counts!.assigned
            ? counts!.completed / counts!.assigned
            : null,
          onTimeRate: counts!.withDeadline
            ? counts!.onTime / counts!.withDeadline
            : null,
          from: start,
          to: end,
          projects: projects.slice(0, 20),
          hasMore: projects.length > 20,
          daily,
          distribution,
          deadlines,
          activity,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }
}
