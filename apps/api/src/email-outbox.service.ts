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
  deliveryError,
  EmailDeliveryError,
  EmailService,
  Mail,
  mailSchema,
  retryDelayMs,
  OUTCOME_UNKNOWN,
  SMTP_CLAIM,
} from "./email.service";

const WINDOW_EXHAUSTED = "Delivery window exhausted";
import { openEmail, sealEmail } from "./email-payload";
import { reconcileEmailEvents } from "./email-webhook.controller";

// SMTP transport attempts in the rolling day, from a ledger no deletion touches.
export async function emailAttemptsInLastDay(db: Transaction) {
  const [usage] = await db.$queryRaw<{ day: number }[]>`
    SELECT COUNT(*)::int AS day FROM "EmailSendAttempt" WHERE "createdAt" > NOW() - INTERVAL '1 day'`;
  return usage?.day ?? Number.MAX_SAFE_INTEGER;
}
// Call in the claim transaction right after a row is claimed, under the budget lock.
export async function recordSendAttempt(tx: Transaction, env: Env) {
  if (env.EMAIL_PROVIDER !== "smtp") return;
  await tx.$executeRaw`DELETE FROM "EmailSendAttempt" WHERE "createdAt" < NOW() - INTERVAL '2 days'`;
  await tx.$executeRaw`INSERT INTO "EmailSendAttempt" DEFAULT VALUES`;
}
// Call inside the claim transaction: the lock serializes check-and-claim until it commits.
export async function sendBudgetAvailable(
  tx: Transaction,
  env: Env,
  mail: EmailService,
) {
  if (env.EMAIL_PROVIDER !== "smtp") return true;
  if (!mail.rateAvailable()) return false;
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended('taskflow-email-budget', 0))::text`;
  return (await emailAttemptsInLastDay(tx)) < env.EMAIL_DAILY_LIMIT;
}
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
    if (this.env.TASKFLOW_ENV === "stg" && !this.mail.recipientAllowed(mail.to))
      return;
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
      // Without provider idempotency a stale claim may already have been sent, and an
      // SMTP claim is unknown to Resend even after switching providers. The database
      // clock matches the claim query below, so worker clock skew cannot open a gap.
      const replayable = this.mail.idempotent();
      await tx.$executeRaw`UPDATE "EmailOutbox" SET status='FAILED', payload=NULL, "lastError"=${OUTCOME_UNKNOWN} WHERE status='SENDING' AND "claimedAt" < NOW() - INTERVAL '1 minute' AND (NOT ${replayable} OR "lastError" = ${SMTP_CLAIM})`;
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
        // claimedAt stays so an in-flight send's acceptance still reconciles.
        data: {
          status: "FAILED",
          payload: null,
          lastError: WINDOW_EXHAUSTED,
        },
      });
      if (!(await sendBudgetAvailable(tx, this.env, this.mail))) return null;
      const rows = await tx.$queryRaw<
        { id: string }[]
      >`SELECT id FROM "EmailOutbox" WHERE attempts < 5 AND ((status IN ('PENDING','RETRY') AND "nextAttemptAt" <= NOW()) OR (${replayable} AND status='SENDING' AND "claimedAt" < NOW() - INTERVAL '1 minute' AND "lastError" IS DISTINCT FROM ${SMTP_CLAIM})) ORDER BY "nextAttemptAt", id FOR UPDATE SKIP LOCKED LIMIT 1`;
      if (!rows[0]) return null;
      await recordSendAttempt(tx, this.env);
      const row = await tx.emailOutbox.findUniqueOrThrow({
        where: { id: rows[0].id },
      });
      return tx.emailOutbox.update({
        where: { id: row.id },
        data: {
          status: "SENDING",
          claimedAt: new Date(),
          ...(this.mail.idempotent() ? {} : { lastError: SMTP_CLAIM }),
          firstAttemptAt: row.firstAttemptAt ?? new Date(),
          attempts: { increment: 1 },
        },
      });
    });
    if (!claimed) return;
    let providerId: string | undefined;
    const accept = async (tx: Transaction, id: string) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${id}, 0))::text`;
      await tx.emailOutbox.updateMany({
        where: {
          id: claimed.id,
          claimedAt: claimed.claimedAt,
          // A slow send may already have been marked unknown by stale cleanup.
          OR: [
            { status: "SENDING" },
            {
              status: "FAILED",
              lastError: { in: [OUTCOME_UNKNOWN, WINDOW_EXHAUSTED] },
            },
          ],
        },
        data: {
          status: "ACCEPTED",
          providerId: id,
          lastError: null,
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
      await reconcileEmailEvents(tx, id);
    };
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
          providerId = await this.mail.send(mail);
          await accept(tx, providerId);
        },
        { timeout: 15000, maxWait: 10000 },
      );
    } catch (error) {
      // The provider accepted it; record that instead of retrying a sent message.
      if (providerId) {
        const id = providerId;
        await this.db.$transaction((tx) => accept(tx, id));
        return;
      }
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
              Date.now() + retryDelayMs(claimed.attempts, error),
            ),
            lastError:
              error instanceof EmailDeliveryError
                ? deliveryError(error)
                : permanent
                  ? "Delivery denied"
                  : "Delivery failed",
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
