import { randomUUID } from "node:crypto";
import * as advanced from "./domain-input";
import {
  validateParent,
  validateDependency,
  validateFinishToStart,
  validateTaskSchedule,
} from "./task-graph";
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
import { personalTaskCondition, PersonalTaskView } from "./personal-task";
import { PermissionService, Transaction } from "./permission.service";
import { queueNotification } from "./notification.service";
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
  project: {
    select: { id: true, name: true, archivedAt: true, ownerId: true },
  },
  workflowStatus: true,
  labels: { include: { label: true }, orderBy: { labelId: "asc" } },
  checklists: {
    include: { items: { orderBy: [{ position: "asc" }, { id: "asc" }] } },
    orderBy: [{ position: "asc" }, { id: "asc" }],
  },
  parent: { select: { id: true, title: true, status: true, deletedAt: true } },
  _count: {
    select: {
      children: { where: { deletedAt: null } },
      comments: { where: { deletedAt: null } },
      attachments: { where: { deletedAt: null, status: "READY" } },
    },
  },
  predecessors: {
    include: {
      predecessor: {
        select: {
          id: true,
          title: true,
          status: true,
          startAt: true,
          dueAt: true,
          completedAt: true,
        },
      },
    },
  },
  successors: {
    include: {
      successor: {
        select: {
          id: true,
          title: true,
          status: true,
          startAt: true,
          dueAt: true,
          completedAt: true,
        },
      },
    },
  },
} satisfies Prisma.TaskInclude;
const listInclude = {
  ...include,
  checklists: { select: { items: { select: { completedAt: true } } } },
  predecessors: {
    select: { predecessor: { select: { id: true, completedAt: true } } },
  },
  successors: false,
} satisfies Prisma.TaskInclude;
type TaskRecord = Prisma.TaskGetPayload<{ include: typeof include }>;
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
    entityId?: string,
    changes?: Prisma.InputJsonValue,
  ) {
    return tx.auditLog.create({
      data: {
        workspaceId: wid,
        projectId: pid,
        actorId: uid,
        action,
        ...(entityId ? { entityType: "task", entityId } : {}),
        ...(changes ? { changes } : {}),
      },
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
    workflowStatusId: string,
  ) {
    const max = await tx.task.aggregate({
      where: {
        workspaceId: wid,
        projectId: pid,
        workflowStatusId,
        deletedAt: null,
      },
      _max: { position: true },
    });
    const position = (max._max.position ?? 0) + 1024;
    if (position > 2147483647)
      throw new ConflictException("Ordering capacity reached");
    return position;
  }
  private dto<
    T extends Pick<
      TaskRecord,
      "parent" | "_count" | "status" | "deletedAt" | "completedAt" | "dueAt"
    > & {
      checklists: { items: { completedAt: Date | null }[] }[];
      predecessors: { predecessor: { id: string; completedAt: Date | null } }[];
    },
  >(task: T, subtasksDone = 0) {
    const items = task.checklists.flatMap((c) => c.items),
      completed = items.filter((i) => i.completedAt).length;
    const checklistProgress = items.length
      ? Math.round((completed / items.length) * 100)
      : 0;
    const subtaskProgress = task._count.children
      ? Math.round((subtasksDone / task._count.children) * 100)
      : 0;
    const parent =
      task.parent && !task.parent.deletedAt
        ? {
            id: task.parent.id,
            title: task.parent.title,
            status: task.parent.status,
          }
        : null;
    return {
      ...task,
      parent,
      checklistTotal: items.length,
      checklistCompleted: completed,
      checklistProgress,
      subtaskTotal: task._count.children,
      commentCount: task._count.comments,
      attachmentCount: task._count.attachments,
      subtaskCompleted: subtasksDone,
      subtaskProgress,
      progress:
        task.status === "DONE"
          ? 100
          : items.length
            ? checklistProgress
            : subtaskProgress,
      dependencyIds: task.predecessors.map((edge) => edge.predecessor.id),
      blockedBy: task.predecessors
        .filter((e) => !e.predecessor.completedAt)
        .map((e) => e.predecessor.id),
      overdue:
        !task.completedAt &&
        !task.deletedAt &&
        !!task.dueAt &&
        task.dueAt < new Date(),
    };
  }
  private capabilities(
    task: Pick<
      TaskRecord,
      "deletedAt" | "project" | "assignees" | "createdById"
    >,
    uid: string,
    role: string,
    member: boolean,
  ) {
    const manager =
      role !== "VIEWER" &&
      (role === "OWNER" || role === "MANAGER" || task.project.ownerId === uid);
    return {
      canManage: manager && !task.project.archivedAt,
      canEdit:
        !task.project.archivedAt &&
        !task.deletedAt &&
        role !== "VIEWER" &&
        (manager ||
          (member &&
            (task.createdById === uid ||
              task.assignees.some((a) => a.userId === uid)))),
    };
  }
  private async result(tx: Transaction, task: TaskRecord, uid: string) {
    const [done, membership, member] = await Promise.all([
      tx.task.count({
        where: {
          workspaceId: task.workspaceId,
          projectId: task.projectId,
          parentId: task.id,
          deletedAt: null,
          completedAt: { not: null },
        },
      }),
      this.policy.workspace(tx, task.workspaceId, uid),
      tx.projectMember.findFirst({
        where: {
          workspaceId: task.workspaceId,
          projectId: task.projectId,
          userId: uid,
        },
        select: { userId: true },
      }),
    ]);
    return {
      ...this.dto(task, done),
      ...this.capabilities(task, uid, membership.role, !!member),
    };
  }
  list(wid: string, uid: string, query: unknown, pid?: string) {
    const q = input(taskQuery, query);
    if (pid && q.view) throw new BadRequestException("Use My Tasks views");
    if (!pid && q.assigneeId && q.assigneeId !== uid)
      throw new BadRequestException("My Tasks is limited to the current user");
    if (q.dueAfter && q.dueBefore) dates(q.dueAfter, q.dueBefore);
    const { calendarFrom, calendarTo } = q;
    if (calendarFrom || calendarTo) {
      if (
        !calendarFrom ||
        !calendarTo ||
        calendarTo.getTime() - calendarFrom.getTime() > 42 * 86400000
      )
        throw new BadRequestException("Invalid calendar range");
      dates(calendarFrom, calendarTo);
    }
    if (
      q.effortMin !== undefined &&
      q.effortMax !== undefined &&
      q.effortMin > q.effortMax
    )
      throw new BadRequestException("Invalid effort range");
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
        ...(q.workflowStatusId ? { workflowStatusId: q.workflowStatusId } : {}),
        ...(q.labelId
          ? { labels: { some: { labelId: q.labelId, workspaceId: wid } } }
          : {}),
        ...(q.parentId
          ? { parentId: q.parentId === "root" ? null : q.parentId }
          : {}),
        ...(q.effortMin !== undefined || q.effortMax !== undefined
          ? {
              estimatedMinutes: {
                ...(q.effortMin !== undefined ? { gte: q.effortMin } : {}),
                ...(q.effortMax !== undefined ? { lte: q.effortMax } : {}),
              },
            }
          : {}),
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
      if (q.unscheduled === "true") {
        where.AND = [
          ...[where.AND ?? []].flat(),
          { startAt: null, dueAt: null },
        ];
      }
      if (calendarFrom && calendarTo) {
        where.AND = [
          ...[where.AND ?? []].flat(),
          {
            OR: [
              { startAt: { lte: calendarTo }, dueAt: { gte: calendarFrom } },
              { startAt: null, dueAt: { gte: calendarFrom, lte: calendarTo } },
              { dueAt: null, startAt: { gte: calendarFrom, lte: calendarTo } },
            ],
          },
        ];
      }
      const commonWhere = { ...where };
      const now = new Date();
      if (q.view && q.view !== "all") {
        where.AND = [
          ...[where.AND ?? []].flat(),
          personalTaskCondition(q.view, now),
        ];
      }
      const views: PersonalTaskView[] = [
        "all",
        "today",
        "upcoming",
        "overdue",
        "unscheduled",
        "completed",
      ];
      const [items, total, counts] = await Promise.all([
        tx.task.findMany({
          where,
          include: listInclude,
          orderBy:
            q.sort === "position"
              ? [
                  { workflowStatus: { position: "asc" } },
                  { workflowStatusId: "asc" },
                  { position: q.direction },
                  { id: "asc" },
                ]
              : q.sort === "workflow"
                ? [
                    { workflowStatus: { position: q.direction } },
                    { position: "asc" },
                    { id: "asc" },
                  ]
                : [
                    {
                      [q.sort]: ["dueAt", "estimatedMinutes"].includes(q.sort)
                        ? { sort: q.direction, nulls: "last" }
                        : q.direction,
                    },
                    { id: "asc" },
                  ],
          skip: (q.page - 1) * q.pageSize,
          take: q.pageSize,
        }),
        tx.task.count({ where }),
        pid
          ? Promise.resolve(null)
          : Promise.all(
              views.map((view) =>
                tx.task.count({
                  where: {
                    AND: [commonWhere, personalTaskCondition(view, now)],
                  },
                }),
              ),
            ),
      ]);
      const ids = items.map((t) => t.id);
      const [doneRows, memberRows] = await Promise.all([
        tx.task.groupBy({
          by: ["parentId"],
          where: {
            workspaceId: wid,
            parentId: { in: ids },
            deletedAt: null,
            completedAt: { not: null },
          },
          _count: true,
        }),
        tx.projectMember.findMany({
          where: {
            workspaceId: wid,
            userId: uid,
            projectId: { in: [...new Set(items.map((t) => t.projectId))] },
          },
          select: { projectId: true },
        }),
      ]);
      const doneByParent = new Map(
        doneRows.map((row) => [row.parentId, row._count]),
      );
      const memberProjects = new Set(memberRows.map((m) => m.projectId));
      return {
        items: items.map((t) => ({
          ...this.dto(t, doneByParent.get(t.id) ?? 0),
          checklists: undefined,
          predecessors: undefined,
          ...this.capabilities(
            t,
            uid,
            membership.role,
            memberProjects.has(t.projectId),
          ),
        })),
        total,
        ...(counts
          ? { counts: Object.fromEntries(views.map((v, i) => [v, counts[i]])) }
          : {}),
        page: q.page,
        pageSize: q.pageSize,
      };
    }, options);
  }
  get(wid: string, pid: string, tid: string, uid: string) {
    return this.db.$transaction(async (tx) => {
      const { task } = await this.task(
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
      return this.result(tx, task, uid);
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
      const { assigneeIds, workflowStatusId, ...fields } = data;
      const id = randomUUID();
      if (fields.parentId)
        await validateParent(tx, wid, pid, id, fields.parentId);
      const workflow = await this.workflow(
        tx,
        wid,
        pid,
        "TODO",
        workflowStatusId,
      );
      const task = await tx.task.create({
        data: {
          ...fields,
          id,
          workflowStatusId: workflow.id,
          workspaceId: wid,
          projectId: pid,
          createdById: uid,
          position: await this.position(tx, wid, pid, workflow.id),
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
      if (fields.parentId)
        await tx.task.update({
          where: { id: fields.parentId, workspaceId: wid, projectId: pid },
          data: { version: { increment: 1 } },
        });
      await this.audit(tx, wid, pid, uid, "task.created", task.id);
      for (const recipientId of assigneeIds)
        await queueNotification(tx, {
          workspaceId: wid,
          projectId: pid,
          taskId: task.id,
          actorId: uid,
          recipientId,
          kind: "TASK_ASSIGNED",
        });
      return this.result(
        tx,
        await tx.task.findUniqueOrThrow({ where: { id: task.id }, include }),
        uid,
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
      await validateTaskSchedule(tx, wid, pid, tid, { ...task, ...data });
      const result = await tx.task.update({
        where: { id: tid, workspaceId: wid, projectId: pid },
        data: { ...data, version: { increment: 1 } },
        include,
      });
      if (
        data.title !== undefined ||
        data.startAt !== undefined ||
        data.dueAt !== undefined
      ) {
        await tx.task.updateMany({
          where: {
            workspaceId: wid,
            projectId: pid,
            id: {
              in: [
                ...result.predecessors.map((edge) => edge.predecessor.id),
                ...result.successors.map((edge) => edge.successor.id),
              ],
            },
          },
          data: { version: { increment: 1 } },
        });
      }
      await this.audit(tx, wid, pid, uid, "task.updated", tid, {
        ...(data.priority !== undefined && data.priority !== task.priority
          ? { priority: [task.priority, data.priority] }
          : {}),
        ...(data.dueAt !== undefined &&
        data.dueAt?.getTime() !== task.dueAt?.getTime()
          ? {
              dueAt: [
                task.dueAt?.toISOString() ?? null,
                data.dueAt?.toISOString() ?? null,
              ],
            }
          : {}),
      });
      return this.result(tx, result, uid);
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
      const workflow = await this.workflow(
        tx,
        wid,
        pid,
        data.status,
        data.workflowStatusId ??
          (data.status === task.status ? task.workflowStatusId : undefined),
      );
      const completedAt =
        data.status === "DONE" ? (task.completedAt ?? new Date()) : null;
      await validateTaskSchedule(tx, wid, pid, tid, {
        ...task,
        status: data.status,
        completedAt,
      });
      if ((data.status === "DONE" || task.status === "DONE") && !manager)
        throw new ForbiddenException();
      const result = await tx.task.update({
        where: { id: tid, workspaceId: wid, projectId: pid },
        data: {
          status: data.status,
          workflowStatusId: workflow.id,
          completedAt:
            data.status === "DONE" ? (task.completedAt ?? new Date()) : null,
          position:
            data.status === task.status && workflow.id === task.workflowStatusId
              ? task.position
              : await this.position(tx, wid, pid, workflow.id),
          version: { increment: 1 },
        },
        include,
      });
      if (task.parentId)
        await tx.task.update({
          where: { id: task.parentId, workspaceId: wid, projectId: pid },
          data: { version: { increment: 1 } },
        });
      if (task.status !== data.status) {
        await tx.task.updateMany({
          where: {
            workspaceId: wid,
            projectId: pid,
            id: {
              in: [
                ...result.predecessors.map((edge) => edge.predecessor.id),
                ...result.successors.map((edge) => edge.successor.id),
              ],
            },
          },
          data: { version: { increment: 1 } },
        });
      }
      if (data.beforeId) {
        await this.placeTask(
          tx,
          wid,
          pid,
          tid,
          data.status,
          workflow.id,
          data.beforeId,
          true,
        );
      }
      await this.audit(tx, wid, pid, uid, "task.status_changed", tid, {
        status: [task.status, data.status],
        workflowStatusId: [task.workflowStatusId, workflow.id],
      });
      if (task.status !== data.status)
        for (const assignee of task.assignees)
          await queueNotification(tx, {
            workspaceId: wid,
            projectId: pid,
            taskId: tid,
            actorId: uid,
            recipientId: assignee.userId,
            kind: "TASK_STATUS_CHANGED",
          });
      return this.result(
        tx,
        data.beforeId
          ? await tx.task.findUniqueOrThrow({
              where: { id: tid, workspaceId: wid, projectId: pid },
              include,
            })
          : result,
        uid,
      );
    }, options);
  }
  assign(wid: string, pid: string, tid: string, uid: string, body: unknown) {
    const data = input(taskAssignment, body);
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
        true,
      );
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
      await this.audit(tx, wid, pid, uid, "task.assignees_changed", tid, {
        assignees: [
          task.assignees.map((person) => person.userId),
          data.assigneeIds,
        ],
      });
      for (const recipientId of data.assigneeIds)
        if (!task.assignees.some((person) => person.userId === recipientId))
          await queueNotification(tx, {
            workspaceId: wid,
            projectId: pid,
            taskId: tid,
            actorId: uid,
            recipientId,
            kind: "TASK_ASSIGNED",
          });
      for (const person of task.assignees)
        if (!data.assigneeIds.includes(person.userId))
          await queueNotification(tx, {
            workspaceId: wid,
            projectId: pid,
            taskId: tid,
            actorId: uid,
            recipientId: person.userId,
            kind: "TASK_REASSIGNED",
          });
      return this.result(tx, result, uid);
    }, options);
  }
  bulk(wid: string, pid: string, uid: string, body: unknown) {
    const { rows, priority, assigneeIds } = input(
      advanced.taskBulkUpdate,
      body,
    );
    const ids = rows.map((row) => row.id);
    return this.db.$transaction(async (tx) => {
      await this.policy.lockProject(tx, wid, pid);
      for (const row of rows) {
        await this.task(
          tx,
          wid,
          pid,
          row.id,
          uid,
          true,
          row.version,
          assigneeIds !== undefined,
        );
      }
      if (assigneeIds !== undefined) {
        await this.validateAssignees(tx, wid, pid, assigneeIds);
        await tx.taskAssignee.deleteMany({
          where: { workspaceId: wid, projectId: pid, taskId: { in: ids } },
        });
        await tx.taskAssignee.createMany({
          data: ids.flatMap((taskId) =>
            assigneeIds.map((userId) => ({
              taskId,
              userId,
              workspaceId: wid,
              projectId: pid,
            })),
          ),
        });
      }
      const { count } = await tx.task.updateMany({
        where: { workspaceId: wid, projectId: pid, id: { in: ids } },
        data: { priority, version: { increment: 1 } },
      });
      for (const id of ids)
        await this.audit(tx, wid, pid, uid, "task.bulk_updated", id);
      return { count };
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
      if (
        !restore &&
        (task._count.children ||
          task.predecessors.length ||
          task.successors.length)
      )
        throw new ConflictException(
          "Resolve task relationships before deleting",
        );
      if (restore && task.parentId)
        await validateParent(tx, wid, pid, tid, task.parentId);
      if (task.parentId)
        await tx.task.update({
          where: { id: task.parentId, workspaceId: wid, projectId: pid },
          data: { version: { increment: 1 } },
        });
      const result = await tx.task.update({
        where: { id: tid, projectId: pid, workspaceId: wid },
        data: {
          deletedAt: restore ? null : new Date(),
          ...(restore
            ? {
                position: await this.position(
                  tx,
                  wid,
                  pid,
                  task.workflowStatusId,
                ),
              }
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
        tid,
      );
      return this.result(tx, result, uid);
    }, options);
  }
  private async placeTask(
    tx: Transaction,
    wid: string,
    pid: string,
    tid: string,
    status: TaskStatus,
    workflowStatusId: string,
    anchorId: string,
    before: boolean,
  ) {
    if (anchorId === tid) throw new BadRequestException();
    const anchor = await tx.task.findFirst({
      where: {
        id: anchorId,
        workspaceId: wid,
        projectId: pid,
        status: status,
        workflowStatusId: workflowStatusId,
        deletedAt: null,
      },
    });
    if (!anchor) throw new BadRequestException("Invalid ordering anchor");
    // Reorder under the project lock; rebalance only when the local gap is exhausted.
    const neighbor = await tx.task.findFirst({
      where: {
        workspaceId: wid,
        projectId: pid,
        status: status,
        workflowStatusId: workflowStatusId,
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
          status: status,
          workflowStatusId: workflowStatusId,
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
      await this.placeTask(
        tx,
        wid,
        pid,
        tid,
        task.status,
        task.workflowStatusId,
        data.beforeId ?? data.afterId!,
        !!data.beforeId,
      );
      await this.audit(tx, wid, pid, uid, "task.reordered", tid);
      return this.result(
        tx,
        await tx.task.findUniqueOrThrow({ where: { id: tid }, include }),
        uid,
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
      if (
        task.parentId ||
        task.predecessors.length ||
        task.successors.length ||
        task.labels.length ||
        task.checklists.length ||
        (await tx.task.count({
          where: { workspaceId: wid, projectId: pid, parentId: tid },
        }))
      )
        throw new ConflictException(
          "Project-scoped relationships prevent moving this task",
        );
      const workflow = await this.workflow(
        tx,
        wid,
        data.projectId,
        task.status,
      );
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
          workflowStatusId: workflow.id,
          position: await this.position(tx, wid, data.projectId, workflow.id),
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
      await this.audit(tx, wid, data.projectId, uid, "task.moved", tid, {
        projectId: [pid, data.projectId],
      });
      void result;
      return this.result(
        tx,
        await tx.task.findUniqueOrThrow({ where: { id: tid }, include }),
        uid,
      );
    }, options);
  }
  private async workflow(
    tx: Transaction,
    wid: string,
    pid: string,
    category: TaskStatus,
    id?: string,
  ) {
    const row = await tx.projectTaskStatus.findFirst({
      where: {
        workspaceId: wid,
        projectId: pid,
        category,
        ...(id ? { id } : { isDefault: true }),
      },
    });
    if (!row) throw new BadRequestException("Invalid task workflow status");
    return row;
  }
  private async mutateRelations(
    wid: string,
    pid: string,
    tid: string,
    uid: string,
    expected: number,
    manage: boolean,
    action: string,
    change: (tx: Transaction, task: TaskRecord) => Promise<void>,
  ) {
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
        manage,
      );
      await change(tx, task);
      const updated = await tx.task.update({
        where: { id: tid, workspaceId: wid, projectId: pid },
        data: { version: { increment: 1 } },
        include,
      });
      await this.audit(tx, wid, pid, uid, action, tid);
      return this.result(tx, updated, uid);
    }, options);
  }
  reparent(wid: string, pid: string, tid: string, uid: string, body: unknown) {
    const data = input(advanced.taskParent, body);
    return this.mutateRelations(
      wid,
      pid,
      tid,
      uid,
      data.version,
      true,
      "task.parent_changed",
      async (tx, task) => {
        await validateParent(tx, wid, pid, tid, data.parentId);
        await tx.task.update({
          where: { id: tid, workspaceId: wid, projectId: pid },
          data: { parentId: data.parentId },
        });
        await tx.task.updateMany({
          where: {
            workspaceId: wid,
            projectId: pid,
            id: {
              in: [
                ...new Set(
                  [task.parentId, data.parentId].filter(
                    (id): id is string => !!id,
                  ),
                ),
              ],
            },
          },
          data: { version: { increment: 1 } },
        });
      },
    );
  }
  setLabels(wid: string, pid: string, tid: string, uid: string, body: unknown) {
    const data = input(advanced.taskLabels, body);
    return this.mutateRelations(
      wid,
      pid,
      tid,
      uid,
      data.version,
      false,
      "task.labels_changed",
      async (tx) => {
        if (
          (await tx.label.count({
            where: {
              workspaceId: wid,
              projectId: pid,
              id: { in: data.labelIds },
            },
          })) !== data.labelIds.length
        )
          throw new BadRequestException("Invalid task labels");
        await tx.taskLabel.deleteMany({
          where: { workspaceId: wid, projectId: pid, taskId: tid },
        });
        await tx.taskLabel.createMany({
          data: data.labelIds.map((labelId) => ({
            taskId: tid,
            labelId,
            projectId: pid,
            workspaceId: wid,
          })),
        });
      },
    );
  }
  dependency(
    wid: string,
    pid: string,
    tid: string,
    uid: string,
    body: unknown,
    remove = false,
  ) {
    const data = input(advanced.taskDependency, body);
    return this.mutateRelations(
      wid,
      pid,
      tid,
      uid,
      data.version,
      true,
      remove ? "task.dependency_removed" : "task.dependency_added",
      async (tx, task) => {
        const { task: predecessor } = await this.task(
          tx,
          wid,
          pid,
          data.predecessorId,
          uid,
        );
        if (remove) {
          const deleted = await tx.taskDependency.deleteMany({
            where: {
              workspaceId: wid,
              projectId: pid,
              predecessorId: data.predecessorId,
              successorId: tid,
            },
          });
          if (!deleted.count) throw new NotFoundException();
        } else {
          if (
            task.predecessors.length >= 100 ||
            predecessor.successors.length >= 100
          )
            throw new ConflictException("Dependency capacity reached");
          await validateDependency(tx, wid, pid, data.predecessorId, tid);
          validateFinishToStart(predecessor, task);
          if (
            task.predecessors.some(
              (edge) => edge.predecessorId === data.predecessorId,
            )
          )
            throw new ConflictException("Dependency exists");
          await tx.taskDependency.create({
            data: {
              workspaceId: wid,
              projectId: pid,
              predecessorId: data.predecessorId,
              successorId: tid,
            },
          });
        }
        await tx.task.update({
          where: { id: data.predecessorId, workspaceId: wid, projectId: pid },
          data: { version: { increment: 1 } },
        });
      },
    );
  }
  createChecklist(
    wid: string,
    pid: string,
    tid: string,
    uid: string,
    body: unknown,
  ) {
    const data = input(advanced.checklistCreate, body);
    return this.mutateRelations(
      wid,
      pid,
      tid,
      uid,
      data.version,
      false,
      "task.checklist_created",
      async (tx, task) => {
        if (task.checklists.length >= 10)
          throw new ConflictException("Checklist capacity reached");
        await tx.checklist.create({
          data: {
            workspaceId: wid,
            projectId: pid,
            taskId: tid,
            name: data.name,
            position:
              Math.max(-1024, ...task.checklists.map((c) => c.position)) + 1024,
          },
        });
      },
    );
  }
  editChecklist(
    wid: string,
    pid: string,
    tid: string,
    cid: string,
    uid: string,
    body: unknown,
    remove = false,
  ) {
    const data = remove
      ? input(z.object({ version }).strict(), body)
      : input(advanced.checklistEdit, body);
    return this.mutateRelations(
      wid,
      pid,
      tid,
      uid,
      data.version,
      false,
      remove ? "task.checklist_removed" : "task.checklist_updated",
      async (tx, task) => {
        if (!task.checklists.some((c) => c.id === cid))
          throw new NotFoundException();
        const where = {
          id: cid,
          workspaceId: wid,
          projectId: pid,
          taskId: tid,
        };
        if (remove) await tx.checklist.delete({ where });
        else {
          const { version: _, ...fields } = input(advanced.checklistEdit, body);
          void _;
          await tx.checklist.update({ where, data: fields });
        }
      },
    );
  }
  createChecklistItem(
    wid: string,
    pid: string,
    tid: string,
    cid: string,
    uid: string,
    body: unknown,
  ) {
    const data = input(advanced.checklistItemCreate, body);
    return this.mutateRelations(
      wid,
      pid,
      tid,
      uid,
      data.version,
      false,
      "task.checklist_item_created",
      async (tx, task) => {
        const checklist = task.checklists.find((c) => c.id === cid);
        if (!checklist) throw new NotFoundException();
        // Bound detail payloads across all checklists, including task table pages.
        if (task.checklists.reduce((n, c) => n + c.items.length, 0) >= 100)
          throw new ConflictException("Checklist item capacity reached");
        await tx.checklistItem.create({
          data: {
            workspaceId: wid,
            projectId: pid,
            taskId: tid,
            checklistId: cid,
            text: data.text,
            position:
              Math.max(-1024, ...checklist.items.map((i) => i.position)) + 1024,
          },
        });
      },
    );
  }
  editChecklistItem(
    wid: string,
    pid: string,
    tid: string,
    cid: string,
    iid: string,
    uid: string,
    body: unknown,
    remove = false,
  ) {
    const expected = input(z.object({ version }).passthrough(), body).version;
    const data = remove
      ? input(z.object({ version }).strict(), body)
      : input(advanced.checklistItemEdit, body);
    return this.mutateRelations(
      wid,
      pid,
      tid,
      uid,
      expected,
      false,
      remove ? "task.checklist_item_removed" : "task.checklist_item_updated",
      async (tx, task) => {
        const item = task.checklists
          .find((c) => c.id === cid)
          ?.items.find((i) => i.id === iid);
        if (!item) throw new NotFoundException();
        const where = {
          id: iid,
          workspaceId: wid,
          projectId: pid,
          taskId: tid,
          checklistId: cid,
        };
        if (remove) await tx.checklistItem.delete({ where });
        else {
          const update = input(advanced.checklistItemEdit, data);
          await tx.checklistItem.update({
            where,
            data: {
              ...(update.text !== undefined ? { text: update.text } : {}),
              ...(update.position !== undefined
                ? { position: update.position }
                : {}),
              ...(update.completed !== undefined
                ? {
                    completedAt: update.completed
                      ? (item.completedAt ?? new Date())
                      : null,
                  }
                : {}),
            },
          });
        }
      },
    );
  }
  reorderChecklist(
    wid: string,
    pid: string,
    tid: string,
    cid: string,
    uid: string,
    body: unknown,
    iid?: string,
  ) {
    const data = input(advanced.taskOrder, body);
    return this.mutateRelations(
      wid,
      pid,
      tid,
      uid,
      data.version,
      false,
      "task.checklist_reordered",
      async (tx, task) => {
        const list = iid
          ? task.checklists.find((c) => c.id === cid)?.items
          : task.checklists;
        if (!list) throw new NotFoundException();
        const moving = iid ?? cid,
          anchor = data.beforeId ?? data.afterId!;
        if (
          moving === anchor ||
          !list.some((x) => x.id === moving) ||
          !list.some((x) => x.id === anchor)
        )
          throw new BadRequestException("Invalid checklist ordering anchor");
        const ids = list.map((x) => x.id).filter((id) => id !== moving);
        ids.splice(ids.indexOf(anchor) + (data.beforeId ? 0 : 1), 0, moving);
        for (let index = 0; index < ids.length; index++) {
          const where = {
            id: ids[index]!,
            workspaceId: wid,
            projectId: pid,
            taskId: tid,
          };
          if (iid)
            await tx.checklistItem.update({
              where: { ...where, checklistId: cid },
              data: { position: index * 1024 },
            });
          else
            await tx.checklist.update({
              where,
              data: { position: index * 1024 },
            });
        }
      },
    );
  }
  configuration(wid: string, pid: string, uid: string) {
    return this.db.$transaction(async (tx) => {
      const { project, membership } = await this.policy.project(
        tx,
        wid,
        pid,
        uid,
      );
      const [statuses, labels] = await Promise.all([
        tx.projectTaskStatus.findMany({
          where: { workspaceId: wid, projectId: pid },
          orderBy: [{ position: "asc" }, { id: "asc" }],
        }),
        tx.label.findMany({
          where: { workspaceId: wid, projectId: pid },
          orderBy: [{ name: "asc" }, { id: "asc" }],
        }),
      ]);
      return {
        statuses,
        labels,
        canManage:
          !project.archivedAt &&
          membership.role !== "VIEWER" &&
          (membership.role === "OWNER" ||
            membership.role === "MANAGER" ||
            project.ownerId === uid),
      };
    }, options);
  }
  defineLabel(
    wid: string,
    pid: string,
    uid: string,
    body: unknown,
    id?: string,
    remove = false,
  ) {
    const data = id
      ? remove
        ? input(z.object({ version }).strict(), body)
        : input(advanced.labelEdit, body)
      : input(advanced.labelDefinition, body);
    return this.db.$transaction(async (tx) => {
      await this.policy.lockProject(tx, wid, pid);
      await this.policy.project(tx, wid, pid, uid, true);
      const current = id
        ? await tx.label.findFirst({
            where: { id, workspaceId: wid, projectId: pid },
          })
        : null;
      if (
        id &&
        (!current || !("version" in data) || current.version !== data.version)
      ) {
        if (!current) throw new NotFoundException();
        throw new ConflictException("Version conflict");
      }
      if (
        "name" in data &&
        data.name &&
        (await tx.label.count({
          where: {
            workspaceId: wid,
            projectId: pid,
            name: data.name,
            ...(id ? { id: { not: id } } : {}),
          },
        }))
      )
        throw new ConflictException("Label name exists");
      if (
        !id &&
        (await tx.label.count({
          where: { workspaceId: wid, projectId: pid },
        })) >= 100
      )
        throw new ConflictException("Label capacity reached");
      if (id)
        await tx.task.updateMany({
          where: {
            workspaceId: wid,
            projectId: pid,
            labels: { some: { labelId: id } },
          },
          data: { version: { increment: 1 } },
        });
      if (remove && id)
        await tx.label.delete({
          where: { id, workspaceId: wid, projectId: pid },
        });
      else if (id) {
        const { version: _, ...fields } = input(advanced.labelEdit, body);
        void _;
        await tx.label.update({
          where: { id, workspaceId: wid, projectId: pid },
          data: { ...fields, version: { increment: 1 } },
        });
      } else
        await tx.label.create({
          data: {
            ...input(advanced.labelDefinition, body),
            workspaceId: wid,
            projectId: pid,
          },
        });
      await this.audit(
        tx,
        wid,
        pid,
        uid,
        remove
          ? "project.label_removed"
          : id
            ? "project.label_updated"
            : "project.label_created",
      );
      return { ok: true };
    }, options);
  }
  defineWorkflow(
    wid: string,
    pid: string,
    uid: string,
    body: unknown,
    id?: string,
    remove = false,
  ) {
    const data = id
      ? remove
        ? input(z.object({ version }).strict(), body)
        : input(advanced.workflowEdit, body)
      : input(advanced.workflowDefinition, body);
    return this.db.$transaction(async (tx) => {
      await this.policy.lockProject(tx, wid, pid);
      await this.policy.project(tx, wid, pid, uid, true);
      const current = id
        ? await tx.projectTaskStatus.findFirst({
            where: { id, workspaceId: wid, projectId: pid },
          })
        : null;
      if (
        id &&
        (!current || !("version" in data) || current.version !== data.version)
      ) {
        if (!current) throw new NotFoundException();
        throw new ConflictException("Version conflict");
      }
      if (
        "name" in data &&
        data.name &&
        (await tx.projectTaskStatus.count({
          where: {
            workspaceId: wid,
            projectId: pid,
            name: data.name,
            ...(id ? { id: { not: id } } : {}),
          },
        }))
      )
        throw new ConflictException("Status name exists");
      if (
        !id &&
        (await tx.projectTaskStatus.count({
          where: { workspaceId: wid, projectId: pid },
        })) >= 50
      )
        throw new ConflictException("Status capacity reached");
      if (remove && id) {
        if (
          current?.isDefault ||
          (await tx.task.count({
            where: { workspaceId: wid, projectId: pid, workflowStatusId: id },
          }))
        )
          throw new ConflictException(
            "Default or used status cannot be removed",
          );
        await tx.projectTaskStatus.delete({
          where: { id, workspaceId: wid, projectId: pid },
        });
      } else if (id) {
        const { version: _, ...fields } = input(advanced.workflowEdit, body);
        void _;
        await tx.projectTaskStatus.update({
          where: { id, workspaceId: wid, projectId: pid },
          data: { ...fields, version: { increment: 1 } },
        });
      } else {
        const last = await tx.projectTaskStatus.aggregate({
          where: { workspaceId: wid, projectId: pid },
          _max: { position: true },
        });
        await tx.projectTaskStatus.create({
          data: {
            ...input(advanced.workflowDefinition, body),
            workspaceId: wid,
            projectId: pid,
            position: (last._max.position ?? -1024) + 1024,
          },
        });
      }
      await this.audit(
        tx,
        wid,
        pid,
        uid,
        remove
          ? "project.workflow_status_removed"
          : id
            ? "project.workflow_status_updated"
            : "project.workflow_status_created",
      );
      return { ok: true };
    }, options);
  }
}
