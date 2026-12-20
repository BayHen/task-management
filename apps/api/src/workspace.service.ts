import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { PrismaService } from "./prisma.service";
import { PermissionService, Transaction } from "./permission.service";
import { EmailService } from "./email.service";
import { EmailOutboxService } from "./email-outbox.service";
import { transactionalMail, emailLocale } from "./email-templates";
import { ENV, Env } from "./config";
import {
  input,
  workspaceInput,
  assignableRole,
  email,
  uuid,
} from "./domain-input";
import { hashToken, newToken } from "./security";
import { z } from "zod";
const inviteInput = z
  .object({
    email,
    role: assignableRole,
    delivery: z.enum(["MANUAL", "EMAIL"]).default("MANUAL"),
    projectId: uuid.optional(),
  })
  .strict();
const tokenInput = z.object({ token: z.string().min(32).max(128) }).strict();
@Injectable()
export class WorkspaceService {
  constructor(
    private readonly db: PrismaService,
    private readonly policy: PermissionService,
    private readonly mail: EmailService,
    private readonly emailOutbox: EmailOutboxService,
    @Inject(ENV) private readonly env: Env,
  ) {}
  create(userId: string, body: unknown) {
    const data = input(workspaceInput, body);
    return this.db.$transaction(
      async (tx) => {
        const workspace = await tx.workspace.create({
          data: { ...data, memberships: { create: { userId, role: "OWNER" } } },
        });
        await tx.auditLog.create({
          data: {
            workspaceId: workspace.id,
            actorId: userId,
            action: "workspace.created",
          },
        });
        return workspace;
      },
      { maxWait: 10000, timeout: 15000 },
    );
  }
  settings(workspaceId: string, userId: string) {
    return this.db.$transaction(
      async (tx) => {
        await this.policy.workspace(tx, workspaceId, userId);
        return tx.workspace.findUniqueOrThrow({ where: { id: workspaceId } });
      },
      { maxWait: 10000, timeout: 15000 },
    );
  }
  update(workspaceId: string, userId: string, body: unknown) {
    const data = input(workspaceInput, body);
    return this.db.$transaction(
      async (tx) => {
        await this.policy.lockWorkspace(tx, workspaceId);
        const m = await this.policy.workspace(tx, workspaceId, userId);
        this.policy.manage(m.role);
        await tx.auditLog.create({
          data: { workspaceId, actorId: userId, action: "workspace.updated" },
        });
        return tx.workspace.update({ where: { id: workspaceId }, data });
      },
      { maxWait: 10000, timeout: 15000 },
    );
  }
  members(workspaceId: string, userId: string) {
    return this.db.$transaction(
      async (tx) => {
        const viewer = await this.policy.workspace(tx, workspaceId, userId);
        const members = await tx.membership.findMany({
          where: { workspaceId },
          select: {
            userId: true,
            role: true,
            user: { select: { id: true, name: true, email: true } },
          },
          orderBy: { userId: "asc" },
        });
        return members.map((member) => ({
          ...member,
          user: this.policy.visibleContact(viewer, member.user),
        }));
      },
      { maxWait: 10000, timeout: 15000 },
    );
  }
  transfer(workspaceId: string, userId: string, body: unknown) {
    const { userId: targetId } = input(
      z.object({ userId: uuid }).strict(),
      body,
    );
    return this.db.$transaction(
      async (tx) => {
        await this.policy.lockWorkspace(tx, workspaceId);
        const actor = await this.policy.workspace(tx, workspaceId, userId);
        if (actor.role !== "OWNER")
          this.policy.memberChange(actor.role, "OWNER");
        if (targetId === userId) throw new BadRequestException();
        const target = await this.policy.workspace(tx, workspaceId, targetId);
        if (target.role === "VIEWER")
          throw new BadRequestException("Choose a writable member");
        await tx.membership.update({
          where: { userId_workspaceId: { userId, workspaceId } },
          data: { role: "MANAGER" },
        });
        await tx.membership.update({
          where: { userId_workspaceId: { userId: targetId, workspaceId } },
          data: { role: "OWNER" },
        });
        await tx.auditLog.create({
          data: {
            workspaceId,
            actorId: userId,
            action: "workspace.ownership_transferred",
            entityType: "workspace",
            entityId: workspaceId,
            changes: { previousOwnerId: userId, nextOwnerId: targetId },
          },
        });
        return { ok: true };
      },
      { maxWait: 10000, timeout: 15000 },
    );
  }
  leave(workspaceId: string, userId: string) {
    return this.db.$transaction(
      async (tx) => {
        await this.policy.lockWorkspace(tx, workspaceId);
        const actor = await this.policy.workspace(tx, workspaceId, userId);
        if (actor.role === "OWNER")
          throw new ConflictException("Transfer ownership first");
        if (await tx.project.count({ where: { workspaceId, ownerId: userId } }))
          throw new ConflictException("Transfer project ownership first");
        await this.policy.clearTaskAssignments(tx, workspaceId, userId);
        await tx.membership.delete({
          where: { userId_workspaceId: { userId, workspaceId } },
        });
        await tx.auditLog.create({
          data: {
            workspaceId,
            actorId: userId,
            action: "workspace.left",
            entityType: "workspace",
            entityId: workspaceId,
            changes: { userId },
          },
        });
        return { ok: true };
      },
      { maxWait: 10000, timeout: 15000 },
    );
  }
  changeMember(
    workspaceId: string,
    userId: string,
    targetId: string,
    body: unknown,
    remove = false,
  ) {
    const next = remove
      ? undefined
      : input(z.object({ role: assignableRole }).strict(), body).role;
    return this.db.$transaction(
      async (tx) => {
        await this.policy.lockWorkspace(tx, workspaceId);
        const actor = await this.policy.workspace(tx, workspaceId, userId);
        const target = await this.policy.workspace(tx, workspaceId, targetId);
        this.policy.memberChange(actor.role, target.role, next);
        if (
          (remove || next === "VIEWER") &&
          (await tx.project.count({
            where: { workspaceId, ownerId: targetId },
          }))
        )
          throw new ConflictException("Transfer project ownership first");
        if (remove || next === "VIEWER")
          await this.policy.clearTaskAssignments(tx, workspaceId, targetId);
        const where = { userId_workspaceId: { userId: targetId, workspaceId } };
        if (remove) await tx.membership.delete({ where });
        else await tx.membership.update({ where, data: { role: next } });
        await tx.auditLog.create({
          data: {
            workspaceId,
            actorId: userId,
            action: remove ? "member.removed" : "member.role_changed",
            entityType: "workspace",
            entityId: workspaceId,
            changes: { userId: targetId, role: [target.role, next ?? null] },
          },
        });
        return { ok: true };
      },
      { maxWait: 10000, timeout: 15000 },
    );
  }
  invitations(workspaceId: string, userId: string) {
    return this.db.$transaction(
      async (tx) => {
        const m = await this.policy.workspace(tx, workspaceId, userId);
        this.policy.manage(m.role);
        return tx.invitation.findMany({
          where: { workspaceId },
          select: {
            id: true,
            email: true,
            role: true,
            expiresAt: true,
            acceptedAt: true,
            revokedAt: true,
            deliveryStatus: true,
          },
          orderBy: { createdAt: "desc" },
          take: 100,
        });
      },
      { maxWait: 10000, timeout: 15000 },
    );
  }
  async invite(workspaceId: string, userId: string, body: unknown) {
    const data = input(inviteInput, body);
    const token = newToken();
    const invite = await this.db.$transaction(
      async (tx) => {
        if (data.projectId) {
          // lockProject locks the workspace first, keeping the lock order.
          await this.policy.lockProject(tx, workspaceId, data.projectId);
          try {
            await this.policy.project(
              tx,
              workspaceId,
              data.projectId,
              userId,
              true,
            );
          } catch (error) {
            // Archived projects are not invitable: report it as a permission refusal.
            if (error instanceof ConflictException)
              throw new ForbiddenException(error.message);
            throw error;
          }
        } else await this.policy.lockWorkspace(tx, workspaceId);
        const actor = await this.policy.workspace(tx, workspaceId, userId);
        this.policy.memberChange(actor.role, "MEMBER", data.role);
        if (data.delivery === "EMAIL" && !this.mail.available())
          throw new ServiceUnavailableException("Email provider unavailable");
        if (
          await tx.membership.findFirst({
            where: { workspaceId, user: { email: data.email } },
          })
        )
          throw new ConflictException("Already a member");
        if (
          await tx.invitation.findFirst({
            where: {
              workspaceId,
              email: data.email,
              acceptedAt: null,
              revokedAt: null,
              expiresAt: { gt: new Date() },
            },
          })
        )
          throw new ConflictException("Invitation already pending");
        await tx.auditLog.create({
          data: { workspaceId, actorId: userId, action: "invitation.created" },
        });
        const invitation = await tx.invitation.create({
          data: {
            email: data.email,
            role: data.role,
            workspaceId,
            projectId: data.projectId,
            createdBy: userId,
            tokenHash: hashToken(token),
            expiresAt: new Date(Date.now() + 72 * 3600000),
          },
        });
        if (data.delivery === "EMAIL") {
          const recipient = await tx.user.findUnique({
            where: { email: data.email },
          });
          await this.emailOutbox.enqueue(
            tx,
            transactionalMail(
              this.env,
              "workspace-invitation",
              emailLocale(recipient?.preferences),
              data.email,
              `${this.env.WEB_ORIGIN}/invitations#token=${token}`,
              `invitation-${invitation.id}`,
            ),
            { invitationId: invitation.id, expiresAt: invitation.expiresAt },
          );
        }
        return invitation;
      },
      { maxWait: 10000, timeout: 15000 },
    );
    if (data.delivery === "MANUAL") {
      await this.db.invitation.updateMany({
        where: { id: invite.id, acceptedAt: null, revokedAt: null },
        data: { deliveryStatus: "MANUAL_LINK" },
      });
      return {
        id: invite.id,
        deliveryStatus: "MANUAL_LINK",
        link: `${this.env.WEB_ORIGIN}/invitations#token=${token}`,
      };
    }
    return { id: invite.id, deliveryStatus: "PENDING" };
  }
  revoke(workspaceId: string, userId: string, id: string) {
    input(uuid, id);
    return this.db.$transaction(
      async (tx) => {
        await this.policy.lockWorkspace(tx, workspaceId);
        const m = await this.policy.workspace(tx, workspaceId, userId);
        this.policy.manage(m.role);
        const i = await tx.invitation.findFirst({ where: { id, workspaceId } });
        if (!i) throw new NotFoundException();
        this.policy.memberChange(m.role, "MEMBER", i.role);
        if (i.acceptedAt) throw new ConflictException();
        await tx.invitation.update({
          where: { id },
          data: { revokedAt: new Date() },
        });
        await tx.auditLog.create({
          data: { workspaceId, actorId: userId, action: "invitation.revoked" },
        });
        return { ok: true };
      },
      { maxWait: 10000, timeout: 15000 },
    );
  }
  async accept(userId: string, body: unknown) {
    const { token } = input(tokenInput, body);
    return this.db.$transaction(
      async (tx) => {
        const initial = await tx.invitation.findUnique({
          where: { tokenHash: hashToken(token) },
        });
        if (!initial) throw new BadRequestException("Invalid invitation");
        await this.policy.lockWorkspace(tx, initial.workspaceId);
        const invite = await tx.invitation.findUniqueOrThrow({
          where: { id: initial.id },
        });
        const user = await tx.user.findUniqueOrThrow({ where: { id: userId } });
        if (
          invite.revokedAt ||
          invite.acceptedAt ||
          invite.expiresAt <= new Date() ||
          invite.email !== user.email
        )
          throw new BadRequestException("Invalid invitation");
        // An invitation cannot outlive its issuer's authority.
        const issuer = await this.policy.workspace(
          tx,
          invite.workspaceId,
          invite.createdBy,
        );
        this.policy.memberChange(issuer.role, "MEMBER", invite.role);
        if (
          await tx.membership.findUnique({
            where: {
              userId_workspaceId: { userId, workspaceId: invite.workspaceId },
            },
          })
        )
          throw new ConflictException("Already a member");
        await tx.membership.create({
          data: { userId, workspaceId: invite.workspaceId, role: invite.role },
        });
        await tx.invitation.update({
          where: { id: invite.id },
          data: { acceptedAt: new Date() },
        });
        const projectId = invite.projectId
          ? await this.joinInvitedProject(tx, invite, userId)
          : null;
        await tx.auditLog.create({
          data: {
            workspaceId: invite.workspaceId,
            actorId: userId,
            action: "invitation.accepted",
          },
        });
        return { workspaceId: invite.workspaceId, projectId };
      },
      { maxWait: 10000, timeout: 15000 },
    );
  }
  /** Adds the invitee to the invitation's project; skipped (null) when the
   * project is gone, archived or its issuer can no longer manage it. */
  private async joinInvitedProject(
    tx: Transaction,
    invite: {
      id: string;
      workspaceId: string;
      projectId: string | null;
      createdBy: string;
    },
    userId: string,
  ) {
    const { workspaceId, projectId } = invite;
    if (!projectId) return null;
    await this.policy.lockProject(tx, workspaceId, projectId);
    try {
      await this.policy.project(
        tx,
        workspaceId,
        projectId,
        invite.createdBy,
        true,
      );
    } catch (error) {
      if (
        error instanceof NotFoundException ||
        error instanceof ForbiddenException ||
        error instanceof ConflictException
      )
        return null;
      throw error;
    }
    await tx.projectMember.create({ data: { projectId, userId, workspaceId } });
    await tx.project.update({
      where: { id: projectId, workspaceId },
      data: { version: { increment: 1 } },
    });
    await tx.auditLog.create({
      data: {
        workspaceId,
        projectId,
        actorId: userId,
        action: "project.member_added",
        entityType: "project",
        entityId: projectId,
        changes: { userId, invitationId: invite.id },
      },
    });
    return projectId;
  }
}
