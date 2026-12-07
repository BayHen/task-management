import {
  BadRequestException,
  Injectable,
  NotFoundException,
  OnModuleDestroy,
  OnApplicationBootstrap,
  UnauthorizedException,
  Logger,
  Inject,
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import * as argon2 from "argon2";
import { z } from "zod";
import { PrismaService } from "./prisma.service";
import { PermissionService, Transaction } from "./permission.service";
import { PrivateStorageService } from "./private-storage.service";
import { input } from "./domain-input";
import {
  effectiveProfile,
  preferenceInput,
  profileUpdate,
  publicProfile,
} from "./profile-input";
import { encodeAvatar } from "./avatar";
import { ENV, Env } from "./config";
import { EmailOutboxService } from "./email-outbox.service";
import { transactionalMail, emailLocale } from "./email-templates";
import { randomUUID } from "node:crypto";

@Injectable()
export class ProfileService implements OnApplicationBootstrap, OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>;
  private cleaning = false;
  private readonly logger = new Logger(ProfileService.name);
  constructor(
    private readonly db: PrismaService,
    private readonly policy: PermissionService,
    private readonly storage: PrivateStorageService,
    @Inject(ENV) private readonly env: Env,
    private readonly emailOutbox: EmailOutboxService,
  ) {}

  onApplicationBootstrap() {
    this.timer = setInterval(() => {
      void this.cleanup();
    }, 60000);
    this.timer.unref();
  }
  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }
  private async cleanup() {
    if (this.cleaning) return;
    this.cleaning = true;
    try {
      await this.db.userRecentWork.deleteMany({
        where: {
          viewedAt: {
            lt: new Date(
              Date.now() - this.env.RECENT_WORK_RETENTION_DAYS * 86400000,
            ),
          },
        },
      });
      const assets = await this.db.$queryRaw<
        { id: string; userId: string }[]
      >`SELECT a.id, a."userId" FROM "AvatarAsset" a JOIN "User" u ON u.id=a."userId" WHERE a."createdAt"<NOW()-INTERVAL '1 hour' AND a.id IS DISTINCT FROM u."avatarKey" ORDER BY a."createdAt" LIMIT 100`;
      for (const asset of assets) {
        await this.db.$transaction(
          async (tx) => {
            await tx.$queryRaw`SELECT id FROM "User" WHERE id=${asset.userId}::uuid FOR UPDATE`;
            const user = await tx.user.findUnique({
              where: { id: asset.userId },
              select: { avatarKey: true },
            });
            if (user?.avatarKey === asset.id) return;
            await this.storage.remove(asset.id);
            await tx.avatarAsset.deleteMany({ where: { id: asset.id } });
          },
          { timeout: 40000 },
        );
      }
    } catch {
      this.logger.warn("Avatar cleanup deferred");
    } finally {
      this.cleaning = false;
    }
  }
  async get(userId: string) {
    const user = await this.db.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        id: true,
        name: true,
        email: true,
        profile: true,
        preferences: true,
        avatarKey: true,
        passwordHash: true,
        googleSubject: true,
      },
    });
    return {
      id: user.id,
      name: user.name,
      email: user.email,
      avatarVersion: user.avatarKey,
      profile: effectiveProfile(user.profile),
      preferences: preferenceInput.parse(user.preferences),
      preferencesSaved: Object.keys(user.preferences as object).length > 0,
      hasPassword: !!user.passwordHash,
      providers: user.googleSubject ? ["Google"] : [],
    };
  }
  async update(userId: string, body: unknown) {
    const { name, ...profile } = input(profileUpdate, body);
    await this.db.user.update({
      where: { id: userId },
      data: { name, profile },
    });
    return this.get(userId);
  }
  async preferences(userId: string, body: unknown) {
    const preferences = input(preferenceInput, body);
    await this.db.user.update({ where: { id: userId }, data: { preferences } });
    return preferences;
  }
  async upload(userId: string, file?: { buffer: Buffer }) {
    if (!file) throw new BadRequestException("Image required");
    const bytes = await encodeAvatar(file.buffer);
    const key = this.storage.newKey();
    // Record before writing so interrupted uploads remain discoverable by cleanup.
    await this.db.avatarAsset.create({ data: { id: key, userId } });
    await this.storage.put(key, bytes, "image/webp");
    await this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "User" WHERE id=${userId}::uuid FOR UPDATE`;
      await tx.user.update({ where: { id: userId }, data: { avatarKey: key } });
    });
    return { avatarVersion: key };
  }
  async removeAvatar(userId: string) {
    await this.db.user.update({
      where: { id: userId },
      data: { avatarKey: null },
    });
    return { avatarVersion: null };
  }
  async avatar(viewer: string, target: string, workspaceId?: string) {
    if (!workspaceId) {
      if (viewer !== target) throw new NotFoundException();
      const user = await this.db.user.findUnique({
        where: { id: viewer },
        select: { avatarKey: true },
      });
      return user?.avatarKey ? this.storage.get(user.avatarKey) : null;
    }
    const key = await this.db.$transaction(
      async (tx) => {
        await this.policy.workspace(tx, workspaceId, viewer);
        if (target !== viewer)
          await this.policy.workspace(tx, workspaceId, target);
        const user = await tx.user.findUnique({
          where: { id: target },
          select: { avatarKey: true },
        });
        return user?.avatarKey ?? null;
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
        maxWait: 10000,
        timeout: 15000,
      },
    );
    return key ? this.storage.get(key) : null;
  }
  async password(userId: string, sessionId: string, body: unknown) {
    const p = input(
      z.strictObject({
        currentPassword: z.string().min(1).max(128),
        password: z.string().min(12).max(128),
      }),
      body,
    );
    const user = await this.db.user.findUniqueOrThrow({
      where: { id: userId },
    });
    if (
      !user.passwordHash ||
      !(await argon2.verify(user.passwordHash, p.currentPassword))
    )
      throw new UnauthorizedException("Current password invalid");
    const hash = await argon2.hash(p.password, { type: argon2.argon2id });
    await this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "User" WHERE id=${userId}::uuid FOR UPDATE`;
      const current = await tx.user.findUniqueOrThrow({
        where: { id: userId },
      });
      const session = await tx.session.findUnique({ where: { id: sessionId } });
      if (
        current.passwordHash !== user.passwordHash ||
        !session ||
        session.userId !== userId ||
        session.revokedAt ||
        session.expiresAt <= new Date()
      )
        throw new UnauthorizedException();
      await tx.user.update({
        where: { id: userId },
        data: { passwordHash: hash },
      });
      await this.emailOutbox.enqueue(
        tx,
        transactionalMail(
          this.env,
          "password-changed",
          emailLocale(current.preferences),
          current.email,
          `${this.env.WEB_ORIGIN}/forgot-password`,
          `password-changed-${randomUUID()}`,
        ),
        { userId },
      );
      await tx.session.updateMany({
        where: { userId, familyId: { not: session.familyId }, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    });
    return { ok: true };
  }
  async revokeOthers(userId: string, sessionId: string, body: unknown) {
    const p = input(
      z.strictObject({ currentPassword: z.string().min(1).max(128) }),
      body,
    );
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "User" WHERE id=${userId}::uuid FOR UPDATE`;
      const user = await tx.user.findUniqueOrThrow({ where: { id: userId } });
      if (
        !user.passwordHash ||
        !(await argon2.verify(user.passwordHash, p.currentPassword))
      )
        throw new UnauthorizedException("Reauthentication required");
      const session = await tx.session.findUniqueOrThrow({
        where: { id: sessionId },
      });
      if (session.revokedAt || session.expiresAt <= new Date())
        throw new UnauthorizedException();
      await tx.session.updateMany({
        where: { userId, familyId: { not: session.familyId }, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await this.emailOutbox.enqueue(
        tx,
        transactionalMail(
          this.env,
          "security-alert",
          emailLocale(user.preferences),
          user.email,
          `${this.env.WEB_ORIGIN}/forgot-password`,
          `security-alert-${randomUUID()}`,
        ),
        { userId },
      );
      return { ok: true };
    });
  }
  private async scope(tx: Transaction, wid: string, viewer: string) {
    const member = await this.policy.workspace(tx, wid, viewer);
    return this.policy.projectWhere(wid, viewer, member.role);
  }
  async member(wid: string, viewer: string, target: string) {
    return this.db.$transaction(
      async (tx) => {
        const visible = await this.scope(tx, wid, viewer);
        const member = await this.policy.workspace(tx, wid, target);
        const user = await tx.user.findUniqueOrThrow({
          where: { id: target },
          select: { id: true, name: true, avatarKey: true, profile: true },
        });
        const projects = await tx.project.findMany({
          where: {
            AND: [
              visible,
              { archivedAt: null },
              {
                OR: [
                  { ownerId: target },
                  { members: { some: { userId: target, workspaceId: wid } } },
                ],
              },
            ],
          },
          select: { id: true, name: true, status: true },
          take: 20,
        });
        const tasks = await tx.task.findMany({
          where: {
            workspaceId: wid,
            deletedAt: null,
            assignees: { some: { userId: target, workspaceId: wid } },
            project: { AND: [visible, { archivedAt: null }] },
          },
          select: { id: true, title: true, projectId: true, status: true },
          take: 20,
          orderBy: { updatedAt: "desc" },
        });
        return {
          id: user.id,
          name: user.name,
          avatarVersion: user.avatarKey,
          profile: publicProfile(user.profile),
          role: member.role,
          projects,
          tasks,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }
}
