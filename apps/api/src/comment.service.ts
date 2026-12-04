import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { z } from "zod";
import { input, pageQuery, uuid } from "./domain-input";
import { PermissionService, Transaction } from "./permission.service";
import { PrismaService } from "./prisma.service";
import { queueNotification } from "./notification.service";

const commentInput = z
  .object({
    body: z.string().trim().min(1).max(4000),
    parentId: uuid.nullable().default(null),
    mentions: z.array(uuid).max(20).default([]),
  })
  .strict();
const editInput = commentInput.pick({ body: true, mentions: true }).strict();
const listInput = pageQuery.pick({ page: true, pageSize: true }).strict();
const mentionInput = z
  .object({ search: z.string().trim().max(80).default("") })
  .strict();

@Injectable()
export class CommentService {
  constructor(
    private readonly db: PrismaService,
    private readonly policy: PermissionService,
  ) {}

  private audit(
    tx: Transaction,
    wid: string,
    pid: string,
    tid: string,
    uid: string,
    action: string,
    commentId: string,
  ) {
    return tx.auditLog.create({
      data: {
        workspaceId: wid,
        projectId: pid,
        actorId: uid,
        action,
        entityType: "task",
        entityId: tid,
        changes: { commentId },
      },
    });
  }

  private async context(
    tx: Transaction,
    wid: string,
    pid: string,
    tid: string,
    uid: string,
    write = false,
  ) {
    const { project, membership } = await this.policy.project(
      tx,
      wid,
      pid,
      uid,
    );
    const task = await tx.task.findFirst({
      where: { id: tid, projectId: pid, workspaceId: wid, deletedAt: null },
      select: { id: true },
    });
    if (!task) throw new NotFoundException();
    const manager =
      membership.role === "OWNER" ||
      membership.role === "MANAGER" ||
      project.ownerId === uid;
    if (write) {
      if (project.archivedAt) throw new ForbiddenException();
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
    return { manager };
  }

  private async mentions(
    tx: Transaction,
    wid: string,
    pid: string,
    ids: string[],
  ) {
    if (new Set(ids).size !== ids.length)
      throw new BadRequestException("Duplicate mentions");
    if (!ids.length) return;
    const count = await tx.membership.count({
      where: {
        workspaceId: wid,
        userId: { in: ids },
        OR: [
          { role: { in: ["OWNER", "MANAGER"] } },
          { projectMembers: { some: { projectId: pid, workspaceId: wid } } },
        ],
      },
    });
    if (count !== ids.length)
      throw new BadRequestException("Mentioned users must access the project");
  }

  list(wid: string, pid: string, tid: string, uid: string, query: unknown) {
    const q = input(listInput, query);
    return this.db.$transaction(
      async (tx) => {
        await this.context(tx, wid, pid, tid, uid);
        const where = {
          workspaceId: wid,
          projectId: pid,
          taskId: tid,
          deletedAt: null,
        };
        const [items, total] = await Promise.all([
          tx.taskComment.findMany({
            where,
            include: { author: { select: { id: true, name: true } } },
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            skip: (q.page - 1) * q.pageSize,
            take: q.pageSize,
          }),
          tx.taskComment.count({ where }),
        ]);
        const mentionIds = [
          ...new Set(items.flatMap((comment) => comment.mentions)),
        ];
        const mentionPeople = await tx.membership.findMany({
          where: {
            workspaceId: wid,
            userId: { in: mentionIds },
            OR: [
              { role: { in: ["OWNER", "MANAGER"] } },
              {
                projectMembers: { some: { projectId: pid, workspaceId: wid } },
              },
            ],
          },
          select: { user: { select: { id: true, name: true } } },
        });
        const names = new Map(mentionPeople.map(({ user }) => [user.id, user]));
        return {
          items: items.map((comment) => ({
            ...comment,
            mentionPeople: comment.mentions.flatMap((id) =>
              names.has(id) ? [names.get(id)!] : [],
            ),
          })),
          total,
          page: q.page,
          pageSize: q.pageSize,
        };
      },
      { maxWait: 10000 },
    );
  }

  mentionable(
    wid: string,
    pid: string,
    tid: string,
    uid: string,
    query: unknown,
  ) {
    const q = input(mentionInput, query);
    return this.db.$transaction(async (tx) => {
      await this.context(tx, wid, pid, tid, uid, true);
      const people = await tx.membership.findMany({
        where: {
          workspaceId: wid,
          OR: [
            { role: { in: ["OWNER", "MANAGER"] } },
            { projectMembers: { some: { projectId: pid, workspaceId: wid } } },
          ],
          user: { name: { contains: q.search, mode: "insensitive" } },
        },
        select: { user: { select: { id: true, name: true } } },
        orderBy: { user: { name: "asc" } },
        take: 20,
      });
      return people.map(({ user }) => user);
    });
  }

  create(wid: string, pid: string, tid: string, uid: string, body: unknown) {
    const data = input(commentInput, body);
    return this.db.$transaction(async (tx) => {
      await this.policy.lockProject(tx, wid, pid);
      await this.context(tx, wid, pid, tid, uid, true);
      await this.mentions(tx, wid, pid, data.mentions);
      let parentAuthorId: string | undefined;
      if (data.parentId) {
        const parent = await tx.taskComment.findFirst({
          where: {
            id: data.parentId,
            workspaceId: wid,
            projectId: pid,
            taskId: tid,
            deletedAt: null,
          },
        });
        if (!parent) throw new BadRequestException("Invalid reply target");
        parentAuthorId = parent.authorId;
      }
      const comment = await tx.taskComment.create({
        data: {
          workspaceId: wid,
          projectId: pid,
          taskId: tid,
          authorId: uid,
          ...data,
        },
        include: { author: { select: { id: true, name: true } } },
      });
      await this.audit(
        tx,
        wid,
        pid,
        tid,
        uid,
        data.parentId ? "comment.replied" : "comment.created",
        comment.id,
      );
      const task = await tx.task.findUniqueOrThrow({
        where: { id: tid },
        select: { createdById: true, assignees: { select: { userId: true } } },
      });
      const recipients = new Set([
        ...(task.createdById ? [task.createdById] : []),
        ...task.assignees.map((person) => person.userId),
        ...(parentAuthorId ? [parentAuthorId] : []),
        ...data.mentions,
      ]);
      for (const recipientId of recipients)
        await queueNotification(tx, {
          workspaceId: wid,
          projectId: pid,
          taskId: tid,
          actorId: uid,
          recipientId,
          kind: data.mentions.includes(recipientId)
            ? "USER_MENTIONED"
            : "COMMENT_RECEIVED",
        });
      return comment;
    });
  }

  update(
    wid: string,
    pid: string,
    tid: string,
    cid: string,
    uid: string,
    body: unknown,
  ) {
    const data = input(editInput, body);
    return this.db.$transaction(async (tx) => {
      await this.policy.lockProject(tx, wid, pid);
      await this.context(tx, wid, pid, tid, uid, true);
      const comment = await this.comment(tx, wid, pid, tid, cid);
      if (comment.authorId !== uid) throw new ForbiddenException();
      await this.mentions(tx, wid, pid, data.mentions);
      const updated = await tx.taskComment.update({
        where: { id: cid },
        data: { ...data, editedAt: new Date() },
        include: { author: { select: { id: true, name: true } } },
      });
      await this.audit(tx, wid, pid, tid, uid, "comment.edited", cid);
      return updated;
    });
  }

  remove(wid: string, pid: string, tid: string, cid: string, uid: string) {
    return this.db.$transaction(async (tx) => {
      await this.policy.lockProject(tx, wid, pid);
      const { manager } = await this.context(tx, wid, pid, tid, uid, true);
      const comment = await this.comment(tx, wid, pid, tid, cid);
      if (!manager && comment.authorId !== uid) throw new ForbiddenException();
      await tx.taskComment.update({
        where: { id: cid },
        data: { body: "", mentions: [], deletedAt: new Date() },
      });
      await this.audit(tx, wid, pid, tid, uid, "comment.deleted", cid);
      return { deleted: true };
    });
  }

  private async comment(
    tx: Transaction,
    wid: string,
    pid: string,
    tid: string,
    cid: string,
  ) {
    const comment = await tx.taskComment.findFirst({
      where: {
        id: cid,
        workspaceId: wid,
        projectId: pid,
        taskId: tid,
        deletedAt: null,
      },
    });
    if (!comment) throw new NotFoundException();
    return comment;
  }
}
