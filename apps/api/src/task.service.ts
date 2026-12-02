import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { Prisma, TaskStatus } from "@prisma/client";
import { z } from "zod";
import { PrismaService } from "./prisma.service";
import { PermissionService, Transaction } from "./permission.service";
import {
  input,
  taskCreate,
  taskUpdate,
  taskQuery,
  taskTransition,
  taskTransitions,
  taskAssignment,
  taskMove,
  taskOrder,
  transition,
  dates,
  version,
} from "./domain-input";
const options = { maxWait: 10000, timeout: 15000 };
const include = {
  assignees: {
    select: {
      userId: true,
      member: {
        select: {
          membership: {
            select: { user: { select: { id: true, name: true } } },
          },
        },
      },
    },
  },
  project: { select: { id: true, name: true, archivedAt: true } },
} satisfies Prisma.TaskInclude;
@Injectable()
export class TaskService {
  constructor(
    private readonly db: PrismaService,
    private readonly policy: PermissionService,
  ) {}
  private audit(
    tx: Transaction,
    wid: string,
    pid: string,
    uid: string,
    action: string,
  ) {
    return tx.auditLog.create({
      data: { workspaceId: wid, projectId: pid, actorId: uid, action },
    });
  }
  private async context(
    tx: Transaction,
    wid: string,
    pid: string,
    uid: string,
    write = false,
  ) {
    const { project, membership } = await this.policy.project(
      tx,
      wid,
      pid,
      uid,
    );
    const manager =
      membership.role !== "VIEWER" &&
      (membership.role === "OWNER" ||
        membership.role === "MANAGER" ||
        project.ownerId === uid);
    if (write) {
      if (project.archivedAt)
        throw new ConflictException("Archived project is read-only");
      if (membership.role === "VIEWER") throw new ForbiddenException();
      if (
        !manager &&
        !(await tx.projectMember.findUnique({
          where: {
            projectId_userId_workspaceId: {
              projectId: pid,
              userId: uid,
              workspaceId: wid,
            },
          },
        }))
      )
        throw new ForbiddenException();
    }
    return { project, membership, manager };
  }
  private async task(
    tx: Transaction,
    wid: string,
    pid: string,
    tid: string,
    uid: string,
    write = false,
    expected?: number,
    manage = false,
    allowDeleted = false,
  ) {
    const context = await this.context(tx, wid, pid, uid, write);
    const task = await tx.task.findFirst({
      where: { id: tid, projectId: pid, workspaceId: wid },
      include,
    });
    if (!task || (task.deletedAt && (!allowDeleted || !context.manager)))
      throw new NotFoundException();
    if (write) {
      if (
        !context.manager &&
        (manage ||
          !(
            task.createdById === uid ||
            task.assignees.some((a) => a.userId === uid)
          ))
      )
        throw new ForbiddenException();
      if (expected !== task.version)
        throw new ConflictException("Version conflict");
    }
    return { ...context, task };
  }
  private async validateAssignees(
    tx: Transaction,
    wid: string,
    pid: string,
    ids: string[],
  ) {
    if (!ids.length) return;
    const count = await tx.projectMember.count({
      where: {
        projectId: pid,
        workspaceId: wid,
        userId: { in: ids },
        membership: { role: { not: "VIEWER" } },
      },
    });
    if (count !== ids.length)
      throw new BadRequestException(
        "Assignees must be writable project members",
      );
  }
  private async position(
    tx: Transaction,
    wid: string,
    pid: string,
    status: TaskStatus,
  ) {
    const max = await tx.task.aggregate({
      where: { workspaceId: wid, projectId: pid, status, deletedAt: null },
      _max: { position: true },
    });
    const position = (max._max.position ?? 0) + 1024;
    if (position > 2147483647)
      throw new ConflictException("Ordering capacity reached");
    return position;
  }
  private dto<
    T extends {
      dueAt: Date | null;
      completedAt: Date | null;
      deletedAt: Date | null;
    },
  >(task: T) {
    return {
      ...task,
      overdue:
        !task.completedAt &&
        !task.deletedAt &&
        !!task.dueAt &&
        task.dueAt < new Date(),
    };
  }
  list(wid: string, uid: string, query: unknown, pid?: string) {
    const q = input(taskQuery, query);
    if (!pid && q.assigneeId && q.assigneeId !== uid)
      throw new BadRequestException("My Tasks is limited to the current user");
    if (q.dueAfter && q.dueBefore) dates(q.dueAfter, q.dueBefore);
    return this.db.$transaction(async (tx) => {
      const membership = await this.policy.workspace(tx, wid, uid);
      if (pid) {
        const c = await this.context(tx, wid, pid, uid);
        if (q.deleted === "true" && !c.manager) throw new ForbiddenException();
      } else if (q.deleted === "true")
        throw new BadRequestException("Use project trash");
      const where: Prisma.TaskWhereInput = {
        workspaceId: wid,
        ...(pid ? { projectId: pid } : {}),
        deletedAt: q.deleted === "true" ? { not: null } : null,
        project: {
          ...this.policy.projectWhere(wid, uid, membership.role),
          ...(pid ? {} : { archivedAt: null }),
        },
        ...(!pid
          ? { assignees: { some: { userId: uid, workspaceId: wid } } }
          : q.assigneeId
            ? {
                assignees: { some: { userId: q.assigneeId, workspaceId: wid } },
              }
            : {}),
        ...(q.status ? { status: q.status } : {}),
        ...(q.priority ? { priority: q.priority } : {}),
        ...(q.search
          ? { title: { contains: q.search, mode: "insensitive" } }
          : {}),
        ...(q.dueBefore || q.dueAfter
          ? {
              dueAt: {
                ...(q.dueBefore ? { lte: q.dueBefore } : {}),
                ...(q.dueAfter ? { gte: q.dueAfter } : {}),
              },
            }
          : {}),
      };
      if (q.overdue) {
        const now = new Date();
        where.AND =
          q.overdue === "true"
            ? [{ deletedAt: null, completedAt: null, dueAt: { lt: now } }]
            : [
                {
                  OR: [
                    { deletedAt: { not: null } },
                    { completedAt: { not: null } },
                    { dueAt: null },
                    { dueAt: { gte: now } },
                  ],
                },
              ];
      }
      const [items, total] = await Promise.all([
        tx.task.findMany({
          where,
          include,
          orderBy: [{ status: "asc" }, { position: "asc" }, { id: "asc" }],
          skip: (q.page - 1) * q.pageSize,
          take: q.pageSize,
        }),
        tx.task.count({ where }),
      ]);
      return {
        items: items.map((t) => this.dto(t)),
        total,
        page: q.page,
        pageSize: q.pageSize,
      };
    }, options);
  }
  get(wid: string, pid: string, tid: string, uid: string) {
    return this.db.$transaction(async (tx) => {
      const { task, manager, membership, project } = await this.task(
        tx,
        wid,
        pid,
        tid,
        uid,
        false,
        undefined,
        false,
        true,
      );
      const member = await tx.projectMember.findUnique({
        where: {
          projectId_userId_workspaceId: {
            projectId: pid,
            userId: uid,
            workspaceId: wid,
          },
        },
      });
      const canEdit =
        !project.archivedAt &&
        !task.deletedAt &&
        membership.role !== "VIEWER" &&
        (manager ||
          (!!member &&
            (task.createdById === uid ||
              task.assignees.some((a) => a.userId === uid))));
      return {
        ...this.dto(task),
        canEdit,
        canManage: manager && !project.archivedAt,
      };
    }, options);
  }
  create(wid: string, pid: string, uid: string, body: unknown) {
    const data = input(taskCreate, body);
    dates(data.startAt, data.dueAt);
    return this.db.$transaction(async (tx) => {
      await this.policy.lockProject(tx, wid, pid);
      const c = await this.context(tx, wid, pid, uid, true);
      if (data.assigneeIds.length && !c.manager) throw new ForbiddenException();
      await this.validateAssignees(tx, wid, pid, data.assigneeIds);
      const { assigneeIds, ...fields } = data;
      const task = await tx.task.create({
        data: {
          ...fields,
          workspaceId: wid,
          projectId: pid,
          createdById: uid,
          position: await this.position(tx, wid, pid, "TODO"),
        },
        include,
      });
      await tx.taskAssignee.createMany({
        data: assigneeIds.map((userId) => ({
          taskId: task.id,
          projectId: pid,
          workspaceId: wid,
          userId,
        })),
      });
      await this.audit(tx, wid, pid, uid, "task.created");
      return this.dto(
        await tx.task.findUniqueOrThrow({ where: { id: task.id }, include }),
      );
    }, options);
  }
  update(wid: string, pid: string, tid: string, uid: string, body: unknown) {
    const { version: expected, ...data } = input(taskUpdate, body);
    return this.db.$transaction(async (tx) => {
      await this.policy.lockProject(tx, wid, pid);
      const { task } = await this.task(tx, wid, pid, tid, uid, true, expected);
      dates(
        data.startAt === undefined ? task.startAt : data.startAt,
        data.dueAt === undefined ? task.dueAt : data.dueAt,
      );
      const result = await tx.task.update({
        where: { id: tid, workspaceId: wid, projectId: pid },
        data: { ...data, version: { increment: 1 } },
        include,
      });
      await this.audit(tx, wid, pid, uid, "task.updated");
      return this.dto(result);
    }, options);
  }
  transition(
    wid: string,
    pid: string,
    tid: string,
    uid: string,
    body: unknown,
  ) {
    const data = input(taskTransition, body);
    return this.db.$transaction(async (tx) => {
      await this.policy.lockProject(tx, wid, pid);
      const { task, manager } = await this.task(
        tx,
        wid,
        pid,
        tid,
        uid,
        true,
        data.version,
      );
      transition(taskTransitions, task.status, data.status);
      if ((data.status === "DONE" || task.status === "DONE") && !manager)
        throw new ForbiddenException();
      const result = await tx.task.update({
        where: { id: tid, workspaceId: wid, projectId: pid },
        data: {
          status: data.status,
          completedAt:
            data.status === "DONE" ? (task.completedAt ?? new Date()) : null,
          position:
            data.status === task.status
              ? task.position
              : await this.position(tx, wid, pid, data.status),
          version: { increment: 1 },
        },
        include,
      });
      await this.audit(tx, wid, pid, uid, "task.status_changed");
      return this.dto(result);
    }, options);
  }
  assign(wid: string, pid: string, tid: string, uid: string, body: unknown) {
    const data = input(taskAssignment, body);
    return this.db.$transaction(async (tx) => {
      await this.policy.lockProject(tx, wid, pid);
      await this.task(tx, wid, pid, tid, uid, true, data.version, true);
      await this.validateAssignees(tx, wid, pid, data.assigneeIds);
      await tx.taskAssignee.deleteMany({
        where: { taskId: tid, projectId: pid, workspaceId: wid },
      });
      await tx.taskAssignee.createMany({
        data: data.assigneeIds.map((userId) => ({
          taskId: tid,
          projectId: pid,
          workspaceId: wid,
          userId,
        })),
      });
      const result = await tx.task.update({
        where: { id: tid, projectId: pid, workspaceId: wid },
        data: { version: { increment: 1 } },
        include,
      });
      await this.audit(tx, wid, pid, uid, "task.assignees_changed");
      return this.dto(result);
    }, options);
  }
  remove(
    wid: string,
    pid: string,
    tid: string,
    uid: string,
    body: unknown,
    restore = false,
  ) {
    const { version: expected } = input(z.object({ version }).strict(), body);
    return this.db.$transaction(async (tx) => {
      await this.policy.lockProject(tx, wid, pid);
      const { task } = await this.task(
        tx,
        wid,
        pid,
        tid,
        uid,
        true,
        expected,
        true,
        true,
      );
      if (restore ? !task.deletedAt : !!task.deletedAt)
        throw new ConflictException();
      const result = await tx.task.update({
        where: { id: tid, projectId: pid, workspaceId: wid },
        data: {
          deletedAt: restore ? null : new Date(),
          ...(restore
            ? { position: await this.position(tx, wid, pid, task.status) }
            : {}),
          version: { increment: 1 },
        },
        include,
      });
      await this.audit(
        tx,
        wid,
        pid,
        uid,
        restore ? "task.restored" : "task.deleted",
      );
      return this.dto(result);
    }, options);
  }
  reorder(wid: string, pid: string, tid: string, uid: string, body: unknown) {
    const data = input(taskOrder, body);
    return this.db.$transaction(async (tx) => {
      await this.policy.lockProject(tx, wid, pid);
      const { task } = await this.task(
        tx,
        wid,
        pid,
        tid,
        uid,
        true,
        data.version,
      );
      const anchorId = data.beforeId ?? data.afterId!;
      if (anchorId === tid) throw new BadRequestException();
      const anchor = await tx.task.findFirst({
        where: {
          id: anchorId,
          workspaceId: wid,
          projectId: pid,
          status: task.status,
          deletedAt: null,
        },
      });
      if (!anchor) throw new BadRequestException("Invalid ordering anchor");
      // Reorder under the project lock; rebalance only when the local gap is exhausted.
      const before = !!data.beforeId;
      const neighbor = await tx.task.findFirst({
        where: {
          workspaceId: wid,
          projectId: pid,
          status: task.status,
          deletedAt: null,
          id: { not: tid },
          position: before ? { lt: anchor.position } : { gt: anchor.position },
        },
        orderBy: [{ position: before ? "desc" : "asc" }, { id: "asc" }],
      });
      const pos = neighbor
        ? Math.floor((anchor.position + neighbor.position) / 2)
        : anchor.position + (before ? -1024 : 1024);
      if (
        pos === anchor.position ||
        pos === neighbor?.position ||
        pos < -2147483648 ||
        pos > 2147483647
      ) {
        const rows = await tx.task.findMany({
          where: {
            workspaceId: wid,
            projectId: pid,
            status: task.status,
            deletedAt: null,
          },
          orderBy: [{ position: "asc" }, { id: "asc" }],
          take: 10001,
        });
        // shortcut: rebalance at most 10,000 tasks per status; use bulk SQL if larger projects need it.
        if (rows.length > 10000)
          throw new ConflictException("Rebalance capacity reached");
        const ids = rows.map((t) => t.id).filter((id) => id !== tid);
        const index = ids.indexOf(anchorId) + (before ? 0 : 1);
        ids.splice(index, 0, tid);
        for (let i = 0; i < ids.length; i++)
          await tx.task.update({
            where: { id: ids[i]!, workspaceId: wid, projectId: pid },
            data: { position: (i + 1) * 1024, version: { increment: 1 } },
          });
      } else
        await tx.task.update({
          where: { id: tid, workspaceId: wid, projectId: pid },
          data: { position: pos, version: { increment: 1 } },
        });
      await this.audit(tx, wid, pid, uid, "task.reordered");
      return this.dto(
        await tx.task.findUniqueOrThrow({ where: { id: tid }, include }),
      );
    }, options);
  }
  move(wid: string, pid: string, tid: string, uid: string, body: unknown) {
    const data = input(taskMove, body);
    if (pid === data.projectId) throw new BadRequestException();
    return this.db.$transaction(async (tx) => {
      await this.policy.lockProject(tx, wid, pid);
      await this.policy.lockProject(tx, wid, data.projectId);
      const { task } = await this.task(
        tx,
        wid,
        pid,
        tid,
        uid,
        true,
        data.version,
        true,
      );
      await this.policy.project(tx, wid, data.projectId, uid, true);
      const ids = data.clearAssignees
        ? []
        : task.assignees.map((a) => a.userId);
      await this.validateAssignees(tx, wid, data.projectId, ids);
      await tx.taskAssignee.deleteMany({
        where: { taskId: tid, projectId: pid, workspaceId: wid },
      });
      const result = await tx.task.update({
        where: { id: tid, workspaceId: wid, projectId: pid },
        data: {
          projectId: data.projectId,
          position: await this.position(tx, wid, data.projectId, task.status),
          version: { increment: 1 },
        },
        include,
      });
      await tx.taskAssignee.createMany({
        data: ids.map((userId) => ({
          taskId: tid,
          projectId: data.projectId,
          workspaceId: wid,
          userId,
        })),
      });
      await this.audit(tx, wid, pid, uid, "task.moved_out");
      await this.audit(tx, wid, data.projectId, uid, "task.moved_in");
      void result;
      return this.dto(
        await tx.task.findUniqueOrThrow({ where: { id: tid }, include }),
      );
    }, options);
  }
}
