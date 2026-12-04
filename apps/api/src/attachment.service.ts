import { createHash } from "node:crypto";
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  PayloadTooLargeException,
} from "@nestjs/common";
import { input, pageQuery } from "./domain-input";
import { PermissionService, Transaction } from "./permission.service";
import { PrismaService } from "./prisma.service";
import { PrivateStorageService } from "./private-storage.service";

const maxFile = 10 * 1024 * 1024;
const quota = 1024 * 1024 * 1024;
type UploadFile = { buffer: Buffer; originalname: string; size: number };

export function detectAttachmentType(bytes: Buffer) {
  if (
    bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  )
    return "image/png";
  if (bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255])))
    return "image/jpeg";
  if (bytes.subarray(0, 5).toString("ascii") === "%PDF-")
    return "application/pdf";
  if (
    bytes.length &&
    !bytes.includes(0) &&
    !bytes.subarray(0, 256).toString("utf8").trimStart().startsWith("<")
  ) {
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      return "text/plain";
    } catch {
      // Binary data is rejected below.
    }
  }
  throw new BadRequestException("Unsupported or unsafe file content");
}

@Injectable()
export class AttachmentService implements OnModuleInit, OnModuleDestroy {
  private cleanupTimer?: NodeJS.Timeout;
  constructor(
    private readonly db: PrismaService,
    private readonly policy: PermissionService,
    private readonly storage: PrivateStorageService,
  ) {}

  onModuleInit() {
    this.cleanupTimer = setInterval(() => void this.reconcile(), 3600000);
    this.cleanupTimer.unref();
    void this.reconcile();
  }

  onModuleDestroy() {
    if (this.cleanupTimer) clearInterval(this.cleanupTimer);
  }

  async reconcile() {
    try {
      while (true) {
        const cleanup = await this.db.storageCleanup.findMany({
          take: 100,
          orderBy: [{ createdAt: "asc" }, { storageKey: "asc" }],
        });
        let removed = 0;
        for (const item of cleanup) {
          try {
            await this.storage.remove(item.storageKey);
            await this.db.storageCleanup.deleteMany({
              where: {
                storageKey: item.storageKey,
                workspaceId: item.workspaceId,
              },
            });
            removed++;
          } catch {
            // Keep the key for a retry after storage recovers.
          }
        }
        if (cleanup.length < 100 || removed < 100) break;
      }
      const stale = await this.db.taskAttachment.findMany({
        where: {
          OR: [
            {
              status: "PENDING",
              createdAt: { lt: new Date(Date.now() - 300000) },
            },
            { deletedAt: { not: null } },
          ],
        },
        select: { id: true, storageKey: true },
        take: 100,
      });
      for (const item of stale) {
        try {
          await this.storage.remove(item.storageKey);
          await this.db.taskAttachment.delete({ where: { id: item.id } });
        } catch {
          // Keep the row so the next pass can retry cleanup.
        }
      }
    } catch {
      // The next pass retries when storage or database becomes available.
    }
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
      where: { id: tid, workspaceId: wid, projectId: pid, deletedAt: null },
      select: { id: true },
    });
    if (!task) throw new NotFoundException();
    const manager =
      membership.role === "OWNER" ||
      membership.role === "MANAGER" ||
      project.ownerId === uid;
    if (write) {
      if (project.archivedAt || membership.role === "VIEWER")
        throw new ForbiddenException();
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

  list(wid: string, pid: string, tid: string, uid: string, query: unknown) {
    const q = input(
      pageQuery.pick({ page: true, pageSize: true }).strict(),
      query,
    );
    return this.db.$transaction(
      async (tx) => {
        await this.context(tx, wid, pid, tid, uid);
        const where = {
          workspaceId: wid,
          projectId: pid,
          taskId: tid,
          status: "READY",
          deletedAt: null,
        };
        const [items, total] = await Promise.all([
          tx.taskAttachment.findMany({
            where,
            select: {
              id: true,
              fileName: true,
              mimeType: true,
              size: true,
              uploaderId: true,
              uploader: { select: { name: true } },
              createdAt: true,
            },
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            skip: (q.page - 1) * q.pageSize,
            take: q.pageSize,
          }),
          tx.taskAttachment.count({ where }),
        ]);
        return { items, total, page: q.page, pageSize: q.pageSize };
      },
      { maxWait: 10000 },
    );
  }

  async upload(
    wid: string,
    pid: string,
    tid: string,
    uid: string,
    file?: UploadFile,
  ) {
    if (!file?.buffer?.length || file.size !== file.buffer.length)
      throw new BadRequestException("File required");
    if (file.size > maxFile) throw new PayloadTooLargeException();
    const mimeType = detectAttachmentType(file.buffer);
    const fileName = file.originalname
      .split(/[\\/]/u)
      .at(-1)
      ?.replace(/\p{Cc}/gu, "")
      .trim()
      .slice(0, 255);
    if (!fileName) throw new BadRequestException("Invalid file name");
    const allowed: Record<string, string[]> = {
      "image/png": [".png"],
      "image/jpeg": [".jpg", ".jpeg"],
      "application/pdf": [".pdf"],
      "text/plain": [".txt", ".md"],
    };
    if (
      !allowed[mimeType]?.some((extension) =>
        fileName.toLowerCase().endsWith(extension),
      )
    )
      throw new BadRequestException("File extension does not match content");
    const storageKey = this.storage.newKey();
    const record = await this.db.$transaction(async (tx) => {
      await this.policy.lockProject(tx, wid, pid);
      await this.context(tx, wid, pid, tid, uid, true);
      const used = await tx.taskAttachment.aggregate({
        where: { workspaceId: wid, deletedAt: null },
        _sum: { size: true },
      });
      if ((used._sum.size ?? 0) + file.size > quota)
        throw new PayloadTooLargeException("Workspace storage quota exceeded");
      return tx.taskAttachment.create({
        data: {
          workspaceId: wid,
          projectId: pid,
          taskId: tid,
          uploaderId: uid,
          storageKey,
          fileName,
          mimeType,
          size: file.size,
          sha256: createHash("sha256").update(file.buffer).digest("hex"),
        },
      });
    });
    try {
      await this.storage.put(storageKey, file.buffer, mimeType);
      return await this.db.$transaction(async (tx) => {
        await this.policy.lockProject(tx, wid, pid);
        await this.context(tx, wid, pid, tid, uid, true);
        const result = await tx.taskAttachment.update({
          where: { id: record.id, status: "PENDING" },
          data: { status: "READY" },
          select: {
            id: true,
            fileName: true,
            mimeType: true,
            size: true,
            createdAt: true,
          },
        });
        await tx.auditLog.create({
          data: {
            workspaceId: wid,
            projectId: pid,
            actorId: uid,
            action: "attachment.uploaded",
            entityType: "task",
            entityId: tid,
            changes: { attachmentId: result.id },
          },
        });
        return result;
      });
    } catch (error) {
      try {
        await this.storage.remove(storageKey);
        await this.db.taskAttachment.deleteMany({
          where: { id: record.id, status: "PENDING" },
        });
      } catch {
        // A pending row remains for the recovery pass.
      }
      throw error;
    }
  }

  async download(
    wid: string,
    pid: string,
    tid: string,
    aid: string,
    uid: string,
  ) {
    const item = await this.db.$transaction(async (tx) => {
      await this.context(tx, wid, pid, tid, uid);
      return tx.taskAttachment.findFirst({
        where: {
          id: aid,
          workspaceId: wid,
          projectId: pid,
          taskId: tid,
          status: "READY",
          deletedAt: null,
        },
      });
    });
    if (!item) throw new NotFoundException();
    return { item, bytes: await this.storage.get(item.storageKey) };
  }

  remove(wid: string, pid: string, tid: string, aid: string, uid: string) {
    return this.db.$transaction(async (tx) => {
      await this.policy.lockProject(tx, wid, pid);
      const { manager } = await this.context(tx, wid, pid, tid, uid, true);
      const item = await tx.taskAttachment.findFirst({
        where: {
          id: aid,
          workspaceId: wid,
          projectId: pid,
          taskId: tid,
          status: "READY",
          deletedAt: null,
        },
      });
      if (!item) throw new NotFoundException();
      if (!manager && item.uploaderId !== uid) throw new ForbiddenException();
      await tx.taskAttachment.update({
        where: { id: aid },
        data: { deletedAt: new Date() },
      });
      await tx.auditLog.create({
        data: {
          workspaceId: wid,
          projectId: pid,
          actorId: uid,
          action: "attachment.deleted",
          entityType: "task",
          entityId: tid,
          changes: { attachmentId: aid },
        },
      });
      return { deleted: true };
    });
  }
}
