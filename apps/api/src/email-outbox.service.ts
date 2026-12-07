import {
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { PrismaService } from "./prisma.service";
import { PermissionService, Transaction } from "./permission.service";
import { ENV, Env } from "./config";
import {
  EmailDeliveryError,
  EmailService,
  Mail,
  mailSchema,
} from "./email.service";
import { openEmail, sealEmail } from "./email-payload";
import { reconcileEmailEvents } from "./email-webhook.controller";

@Injectable()
export class EmailOutboxService {
  constructor(
    private readonly db: PrismaService,
    private readonly mail: EmailService,
    private readonly policy: PermissionService,
    @Inject(ENV) private readonly env: Env,
  ) {}
  async enqueue(
    tx: Transaction,
    mail: Mail,
    metadata: {
      userId?: string;
      resetId?: string;
      invitationId?: string;
      expiresAt?: Date;
    } = {},
  ) {
    if (!this.mail.available()) return;
    mailSchema.parse(mail);
    await tx.emailOutbox.createMany({
      data: {
        key: mail.key,
        payload: sealEmail(mail, this.env.JWT_SECRET),
        ...metadata,
        expiresAt: metadata.expiresAt ?? new Date(Date.now() + 23 * 3600000),
      },
      skipDuplicates: true,
    });
  }
  async deliver() {
    if (!this.mail.available()) return;
    const claimed = await this.db.$transaction(async (tx) => {
      await tx.emailOutbox.updateMany({
        where: {
          status: { in: ["PENDING", "RETRY", "SENDING"] },
          OR: [
            { expiresAt: { lte: new Date() } },
            { firstAttemptAt: { lte: new Date(Date.now() - 23 * 3600000) } },
            {
              attempts: { gte: 5 },
              claimedAt: { lt: new Date(Date.now() - 60000) },
            },
          ],
        },
        data: {
          status: "FAILED",
          payload: null,
          claimedAt: null,
          lastError: "Delivery window exhausted",
        },
      });
      const rows = await tx.$queryRaw<
        { id: string }[]
      >`SELECT id FROM "EmailOutbox" WHERE attempts < 5 AND ((status IN ('PENDING','RETRY') AND "nextAttemptAt" <= NOW()) OR (status='SENDING' AND "claimedAt" < NOW() - INTERVAL '1 minute')) ORDER BY "nextAttemptAt", id FOR UPDATE SKIP LOCKED LIMIT 1`;
      if (!rows[0]) return null;
      const row = await tx.emailOutbox.findUniqueOrThrow({
        where: { id: rows[0].id },
      });
      return tx.emailOutbox.update({
        where: { id: row.id },
        data: {
          status: "SENDING",
          claimedAt: new Date(),
          firstAttemptAt: row.firstAttemptAt ?? new Date(),
          attempts: { increment: 1 },
        },
      });
    });
    if (!claimed) return;
    try {
      let mail: Mail;
      try {
        mail = mailSchema.parse(
          openEmail(claimed.payload!, this.env.JWT_SECRET),
        );
      } catch {
        throw new EmailDeliveryError(false);
      }
      await this.db.$transaction(
        async (tx) => {
          if (claimed.userId) {
            await tx.$queryRaw`SELECT id FROM "User" WHERE id=${claimed.userId}::uuid FOR SHARE`;
            const user = await tx.user.findUnique({
              where: { id: claimed.userId },
            });
            if (!user || user.email !== mail.to) throw new ForbiddenException();
          }
          if (claimed.resetId) {
            await tx.$queryRaw`SELECT id FROM "PasswordResetToken" WHERE id=${claimed.resetId}::uuid FOR SHARE`;
            const reset = await tx.passwordResetToken.findUnique({
              where: { id: claimed.resetId },
            });
            if (
              !reset ||
              reset.revokedAt ||
              reset.consumedAt ||
              reset.expiresAt <= new Date()
            )
              throw new ForbiddenException();
          }
          if (claimed.invitationId) {
            const invitation = await tx.invitation.findUnique({
              where: { id: claimed.invitationId },
            });
            if (!invitation) throw new ForbiddenException();
            await this.policy.lockWorkspace(tx, invitation.workspaceId);
            await tx.$queryRaw`SELECT id FROM "Invitation" WHERE id=${invitation.id}::uuid FOR SHARE`;
            const current = await tx.invitation.findUniqueOrThrow({
              where: { id: invitation.id },
            });
            const actor = await this.policy.workspace(
              tx,
              current.workspaceId,
              current.createdBy,
            );
            this.policy.memberChange(actor.role, "MEMBER", current.role);
            if (
              current.revokedAt ||
              current.acceptedAt ||
              current.expiresAt <= new Date() ||
              current.email !== mail.to
            )
              throw new ForbiddenException();
          }
          if (claimed.expiresAt <= new Date()) throw new ForbiddenException();
          const providerId = await this.mail.send(mail);
          await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${providerId}, 0))::text`;
          await tx.emailOutbox.updateMany({
            where: {
              id: claimed.id,
              status: "SENDING",
              claimedAt: claimed.claimedAt,
            },
            data: {
              status: "ACCEPTED",
              providerId,
              payload: null,
              claimedAt: null,
            },
          });
          if (claimed.invitationId)
            await tx.invitation.updateMany({
              where: {
                id: claimed.invitationId,
                acceptedAt: null,
                revokedAt: null,
              },
              data: { deliveryStatus: "ACCEPTED_BY_PROVIDER" },
            });
          await reconcileEmailEvents(tx, providerId);
        },
        { timeout: 15000, maxWait: 10000 },
      );
    } catch (error) {
      const permanent =
        error instanceof ForbiddenException ||
        error instanceof NotFoundException ||
        (error instanceof EmailDeliveryError && !error.retryable);
      const failed = permanent || claimed.attempts >= 5;
      await this.db.$transaction(async (tx) => {
        const result = await tx.emailOutbox.updateMany({
          where: {
            id: claimed.id,
            status: "SENDING",
            claimedAt: claimed.claimedAt,
          },
          data: {
            status: failed ? "FAILED" : "RETRY",
            ...(failed ? { payload: null } : {}),
            claimedAt: null,
            nextAttemptAt: new Date(
              Date.now() +
                Math.max(
                  1000 * 2 ** claimed.attempts,
                  error instanceof EmailDeliveryError ? error.retryAfterMs : 0,
                ),
            ),
            lastError: permanent ? "Delivery denied" : "Delivery failed",
          },
        });
        if (failed && result.count) {
          if (claimed.resetId)
            await tx.passwordResetToken.updateMany({
              where: { id: claimed.resetId, consumedAt: null, revokedAt: null },
              data: { revokedAt: new Date() },
            });
          if (claimed.invitationId)
            await tx.invitation.updateMany({
              where: {
                id: claimed.invitationId,
                acceptedAt: null,
                revokedAt: null,
              },
              data: { deliveryStatus: "FAILED" },
            });
        }
      });
    }
  }
}
