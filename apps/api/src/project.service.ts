import { defaultTaskStatuses } from "./task-workflow";
import { queueNotification } from "./notification.service";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Inject,
  NotFoundException,
} from "@nestjs/common";
import { Membership, Prisma } from "@prisma/client";
import { z } from "zod";
import { PrismaService } from "./prisma.service";
import { AttachmentService } from "./attachment.service";
import { PermissionService, Transaction } from "./permission.service";
import {
  input,
  projectCreate,
  projectUpdate,
  projectQuery,
  dates,
  version,
  uuid,
  milestoneCreate,
  milestoneUpdate,
  transition,
  projectTransitions,
} from "./domain-input";
const options = { maxWait: 10000, timeout: 15000 };
const memberSelect = {
  userId: true,
  membership: {
    select: {
      role: true,
      user: { select: { id: true, name: true, email: true } },
    },
  },
} satisfies Prisma.ProjectMemberSelect;
@Injectable()
export class ProjectService {
  constructor(
    private readonly db: PrismaService,
    private readonly policy: PermissionService,
    @Inject(AttachmentService)
    private readonly attachments: Pick<AttachmentService, "reconcile">,
  ) {}
  private audit(
    tx: Transaction,
    wid: string,
    pid: string,
    uid: string,
    action: string,
    changes?: Prisma.InputJsonValue,
  ) {
    return tx.auditLog.create({
      data: {
        workspaceId: wid,
        projectId: pid,
        actorId: uid,
        action,
        entityType: "project",
        entityId: pid,
        ...(changes ? { changes } : {}),
      },
    });
  }
  private checkVersion(actual: number, expected: number) {
    if (actual !== expected) throw new ConflictException("Version conflict");
  }
  private visibleMembers(
    viewer: Membership,
    members: Prisma.ProjectMemberGetPayload<{ select: typeof memberSelect }>[],
  ) {
    return members.map((member) => ({
      ...member,
      membership: {
        ...member.membership,
        user: this.policy.visibleContact(viewer, member.membership.user),
      },
    }));
  }
  private async writableMember(tx: Transaction, wid: string, uid: string) {
    const m = await this.policy.workspace(tx, wid, uid);
    if (m.role === "VIEWER")
      throw new BadRequestException("Choose a writable member");
    return m;
  }
  async list(wid: string, uid: string, query: unknown) {
    const q = input(projectQuery, query);
    return this.db.$transaction(async (tx) => {
      const m = await this.policy.workspace(tx, wid, uid);
      const where: Prisma.ProjectWhereInput = {
        ...this.policy.projectWhere(wid, uid, m.role),
        ...(q.archived === "all"
          ? {}
          : { archivedAt: q.archived === "true" ? { not: null } : null }),
        ...(q.status ? { status: q.status } : {}),
        ...(q.priority ? { priority: q.priority } : {}),
        ...(q.search
          ? { name: { contains: q.search, mode: "insensitive" } }
          : {}),
      };
      const [items, total] = await Promise.all([
        tx.project.findMany({
          where,
          orderBy: [{ createdAt: "desc" }, { id: "asc" }],
          skip: (q.page - 1) * q.pageSize,
          take: q.pageSize,
        }),
        tx.project.count({ where }),
      ]);
      const ids = items.map((p) => p.id);
      const [totals, completions] = await Promise.all([
        tx.task.groupBy({
          by: ["projectId"],
          where: { workspaceId: wid, projectId: { in: ids }, deletedAt: null },
          _count: true,
        }),
        tx.task.groupBy({
          by: ["projectId"],
          where: {
            workspaceId: wid,
            projectId: { in: ids },
            deletedAt: null,
            completedAt: { not: null },
          },
          _count: true,
        }),
      ]);
      const totalById = new Map(
        totals.map((row) => [row.projectId, row._count]),
      );
      const doneById = new Map(
        completions.map((row) => [row.projectId, row._count]),
      );
      const enriched = items.map((p) => {
        const total = totalById.get(p.id) ?? 0,
          completed = doneById.get(p.id) ?? 0;
        return {
          ...p,
          progress: total ? Math.round((completed / total) * 100) : 0,
          taskCount: total,
          completedCount: completed,
        };
      });
      return { items: enriched, total, page: q.page, pageSize: q.pageSize };
    }, options);
  }
  /** Slug ↔ id for every project the caller may open, archived included. */
  slugs(wid: string, uid: string) {
    return this.db.$transaction(async (tx) => {
      await this.policy.workspace(tx, wid, uid);
      // Membership and role are re-read inside the same statement, so a
      // concurrent removal or demotion cannot widen the result.
      return tx.$queryRaw<{ id: string; slug: string }[]>`
        SELECT p.id, p.slug FROM "Project" p
        WHERE ${this.policy.projectVisibilitySql(wid, uid)}
        ORDER BY p.id`;
    }, options);
  }
  get(wid: string, pid: string, uid: string) {
    return this.db.$transaction(async (tx) => {
      const { project, membership } = await this.policy.project(
        tx,
        wid,
        pid,
        uid,
      );
      const [members, milestones, total, completed, creation] =
        await Promise.all([
          tx.projectMember.findMany({
            where: { workspaceId: wid, projectId: pid },
            select: memberSelect,
            orderBy: { userId: "asc" },
          }),
          tx.milestone.findMany({
            where: { workspaceId: wid, projectId: pid },
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          }),
          tx.task.count({
            where: { workspaceId: wid, projectId: pid, deletedAt: null },
          }),
          tx.task.count({
            where: {
              workspaceId: wid,
              projectId: pid,
              deletedAt: null,
              completedAt: { not: null },
            },
          }),
          tx.auditLog.findFirst({
            where: {
              workspaceId: wid,
              projectId: pid,
              action: "project.created",
            },
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            select: { actorId: true },
          }),
        ]);
      return {
        ...project,
        members: this.visibleMembers(membership, members),
        milestones,
        taskCount: total,
        completedCount: completed,
        progress: total ? Math.round((completed / total) * 100) : 0,
        canManage:
          membership.role !== "VIEWER" &&
          (membership.role === "OWNER" ||
            membership.role === "MANAGER" ||
            project.ownerId === uid),
        canTransfer:
          membership.role === "OWNER" || membership.role === "MANAGER",
        canDelete: this.policy.canPurge(membership, project, creation?.actorId),
      };
    }, options);
  }
  create(wid: string, uid: string, body: unknown) {
    const data = input(projectCreate, body);
    dates(data.startAt, data.dueAt);
    if (data.status !== "PLANNED")
      throw new BadRequestException("New projects start planned");
    return this.db.$transaction(async (tx) => {
      await this.policy.lockWorkspace(tx, wid);
      const m = await this.policy.workspace(tx, wid, uid);
      this.policy.manage(m.role);
      const ownerId = data.ownerId ?? uid;
      await this.writableMember(tx, wid, ownerId);
      const p = await tx.project.create({
        data: {
          ...data,
          ownerId,
          workspaceId: wid,
          members: { create: { userId: ownerId } },
        },
      });
      await tx.projectTaskStatus.createMany({
        data: defaultTaskStatuses(p.id, wid),
      });
      await this.audit(tx, wid, p.id, uid, "project.created");
      return p;
    }, options);
  }
  update(wid: string, pid: string, uid: string, body: unknown) {
    const { version: expected, ...data } = input(projectUpdate, body);
    return this.db.$transaction(async (tx) => {
      await this.policy.lockProject(tx, wid, pid);
      const { project } = await this.policy.project(tx, wid, pid, uid, true);
      this.checkVersion(project.version, expected);
      dates(
        data.startAt === undefined ? project.startAt : data.startAt,
        data.dueAt === undefined ? project.dueAt : data.dueAt,
      );
      if (data.status)
        transition(projectTransitions, project.status, data.status);
      const result = await tx.project.update({
        where: { id: pid, workspaceId: wid },
        data: { ...data, version: { increment: 1 } },
      });
      await this.audit(tx, wid, pid, uid, "project.updated");
      const recipients = await tx.projectMember.findMany({
        where: { projectId: pid, workspaceId: wid },
        select: { userId: true },
      });
      for (const recipient of recipients)
        await queueNotification(tx, {
          workspaceId: wid,
          projectId: pid,
          actorId: uid,
          recipientId: recipient.userId,
          kind: "PROJECT_UPDATED",
        });
      return result;
    }, options);
  }
  async purge(wid: string, pid: string, uid: string, body: unknown) {
    const data = input(
      z.object({ version, name: z.string().min(1).max(120) }).strict(),
      body,
    );
    await this.db.$transaction(async (tx) => {
      await this.policy.lockProject(tx, wid, pid);
      const { project, membership } = await this.policy.project(
        tx,
        wid,
        pid,
        uid,
        false,
        true,
      );
      const creation = await tx.auditLog.findFirst({
        where: { workspaceId: wid, projectId: pid, action: "project.created" },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { actorId: true },
      });
      if (!this.policy.canPurge(membership, project, creation?.actorId))
        throw new ForbiddenException();
      this.checkVersion(project.version, data.version);
      if (data.name !== project.name)
        throw new BadRequestException("Project name does not match");
      const files = await tx.taskAttachment.findMany({
        where: { workspaceId: wid, projectId: pid },
        select: { storageKey: true },
      });
      if (files.length)
        await tx.storageCleanup.createMany({
          data: files.map(({ storageKey }) => ({
            storageKey,
            workspaceId: wid,
          })),
          skipDuplicates: true,
        });
      await tx.notification.deleteMany({
        where: { workspaceId: wid, projectId: pid },
      });
      await tx.notificationOutbox.deleteMany({
        where: { workspaceId: wid, projectId: pid },
      });
      await tx.project.delete({ where: { id: pid, workspaceId: wid } });
      await tx.auditLog.create({
        data: {
          workspaceId: wid,
          actorId: uid,
          action: "project.deleted",
          entityType: "project",
          entityId: pid,
        },
      });
    }, options);
    void this.attachments.reconcile();
    return { ok: true };
  }
  archive(
    wid: string,
    pid: string,
    uid: string,
    body: unknown,
    restore = false,
  ) {
    const { version: expected } = input(z.object({ version }).strict(), body);
    return this.db.$transaction(async (tx) => {
      await this.policy.lockProject(tx, wid, pid);
      const { project } = await this.policy.project(
        tx,
        wid,
        pid,
        uid,
        true,
        true,
      );
      this.checkVersion(project.version, expected);
      if (restore ? !project.archivedAt : !!project.archivedAt)
        throw new ConflictException();
      const result = await tx.project.update({
        where: { id: pid, workspaceId: wid },
        data: {
          archivedAt: restore ? null : new Date(),
          version: { increment: 1 },
        },
      });
      await this.audit(
        tx,
        wid,
        pid,
        uid,
        restore ? "project.restored" : "project.archived",
      );
      return result;
    }, options);
  }
  transfer(wid: string, pid: string, uid: string, body: unknown) {
    const { version: expected, userId } = input(
      z.object({ version, userId: uuid }).strict(),
      body,
    );
    return this.db.$transaction(async (tx) => {
      await this.policy.lockProject(tx, wid, pid);
      const { project, membership } = await this.policy.project(
        tx,
        wid,
        pid,
        uid,
        true,
      );
      this.policy.manage(membership.role);
      this.checkVersion(project.version, expected);
      await this.writableMember(tx, wid, userId);
      await tx.projectMember.upsert({
        where: {
          projectId_userId_workspaceId: {
            projectId: pid,
            workspaceId: wid,
            userId,
          },
        },
        create: { projectId: pid, workspaceId: wid, userId },
        update: {},
      });
      const p = await tx.project.update({
        where: { id: pid, workspaceId: wid },
        data: { ownerId: userId, version: { increment: 1 } },
      });
      await this.audit(tx, wid, pid, uid, "project.ownership_transferred");
      return p;
    }, options);
  }
  members(wid: string, pid: string, uid: string) {
    return this.db.$transaction(async (tx) => {
      const { membership } = await this.policy.project(tx, wid, pid, uid);
      const members = await tx.projectMember.findMany({
        where: { projectId: pid, workspaceId: wid },
        select: memberSelect,
        orderBy: { userId: "asc" },
      });
      return this.visibleMembers(membership, members);
    }, options);
  }
  changeMember(
    wid: string,
    pid: string,
    uid: string,
    body: unknown,
    remove = false,
  ) {
    const { version: expected, userId } = input(
      z.object({ version, userId: uuid }).strict(),
      body,
    );
    return this.db.$transaction(async (tx) => {
      await this.policy.lockProject(tx, wid, pid);
      const { project } = await this.policy.project(tx, wid, pid, uid, true);
      this.checkVersion(project.version, expected);
      await this.policy.workspace(tx, wid, userId);
      if (remove) {
        if (project.ownerId === userId)
          throw new ConflictException("Transfer ownership first");
        await this.policy.clearTaskAssignments(tx, wid, userId, pid);
        const count = await tx.projectMember.deleteMany({
          where: { workspaceId: wid, projectId: pid, userId },
        });
        if (!count.count) throw new NotFoundException();
      } else {
        if (
          await tx.projectMember.findUnique({
            where: {
              projectId_userId_workspaceId: {
                projectId: pid,
                userId,
                workspaceId: wid,
              },
            },
          })
        )
          throw new ConflictException();
        await tx.projectMember.create({
          data: { projectId: pid, userId, workspaceId: wid },
        });
      }
      await tx.project.update({
        where: { id: pid, workspaceId: wid },
        data: { version: { increment: 1 } },
      });
      await this.audit(
        tx,
        wid,
        pid,
        uid,
        remove ? "project.member_removed" : "project.member_added",
        { userId },
      );
      return { ok: true };
    }, options);
  }
  milestone(
    wid: string,
    pid: string,
    uid: string,
    body: unknown,
    id?: string,
    remove = false,
  ) {
    const createData = id ? null : input(milestoneCreate, body);
    const updateData = id && !remove ? input(milestoneUpdate, body) : null;
    const expected = id
      ? remove
        ? input(z.object({ version }).strict(), body).version
        : updateData!.version
      : 0;
    return this.db.$transaction(async (tx) => {
      await this.policy.lockProject(tx, wid, pid);
      await this.policy.project(tx, wid, pid, uid, true);
      if (!id) {
        const data = createData!;
        const { completed, ...fields } = data;
        const result = await tx.milestone.create({
          data: {
            ...fields,
            workspaceId: wid,
            projectId: pid,
            completedAt: completed ? new Date() : null,
          },
        });
        await this.audit(tx, wid, pid, uid, "milestone.created");
        return result;
      }
      const old = await tx.milestone.findFirst({
        where: { id, workspaceId: wid, projectId: pid },
      });
      if (!old) throw new NotFoundException();
      this.checkVersion(old.version, expected);
      if (remove) {
        await tx.milestone.delete({ where: { id } });
        await this.audit(tx, wid, pid, uid, "milestone.removed");
        return { ok: true };
      }
      const { version: ignored, completed, ...fields } = updateData!;
      void ignored;
      const result = await tx.milestone.update({
        where: { id, workspaceId: wid, projectId: pid },
        data: {
          ...fields,
          ...(completed === undefined
            ? {}
            : {
                completedAt: completed ? (old.completedAt ?? new Date()) : null,
              }),
          version: { increment: 1 },
        },
      });
      await this.audit(tx, wid, pid, uid, "milestone.updated");
      return result;
    }, options);
  }
}
