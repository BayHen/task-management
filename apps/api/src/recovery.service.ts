import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
} from "@nestjs/common";
import * as argon2 from "argon2";
import { randomInt } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { PrismaService } from "./prisma.service";
import { EmailService } from "./email.service";
import { EmailOutboxService } from "./email-outbox.service";
import { transactionalMail, emailLocale } from "./email-templates";
import { ENV, Env } from "./config";
import { credentials, hashToken, newToken } from "./security";

export const recoveryRequest = z
  .object({ email: credentials.shape.email })
  .strict();
export const recoveryReset = z
  .object({
    token: z.string().regex(/^[A-Za-z0-9_-]{64}$/),
    password: credentials.shape.password,
  })
  .strict();
const options = { maxWait: 10000, timeout: 10000 };
@Injectable()
export class RecoveryService {
  private readonly logger = new Logger(RecoveryService.name);
  constructor(
    private readonly db: PrismaService,
    private readonly mail: EmailService,
    private readonly outbox: EmailOutboxService,
    @Inject(ENV) private readonly env: Env,
  ) {}
  async request(body: unknown) {
    const parsed = recoveryRequest.safeParse(body);
    if (!parsed.success)
      throw new BadRequestException("Invalid recovery request");
    const started = Date.now(),
      floor = 250 + randomInt(100);
    try {
      if (this.mail.available()) {
        const token = newToken();
        await this.db.$transaction(async (tx) => {
          const user = await tx.user.findUnique({
            where: { email: parsed.data.email },
          });
          if (!user) return;
          await tx.$queryRaw`SELECT id FROM "User" WHERE id=${user.id}::uuid FOR UPDATE`;
          const latest = await tx.passwordResetToken.findFirst({
            where: { userId: user.id },
            orderBy: { createdAt: "desc" },
          });
          if (
            latest &&
            !latest.revokedAt &&
            latest.createdAt.getTime() > Date.now() - 5 * 60000
          )
            return;
          await tx.passwordResetToken.updateMany({
            where: { userId: user.id, consumedAt: null, revokedAt: null },
            data: { revokedAt: new Date() },
          });
          const reset = await tx.passwordResetToken.create({
            data: {
              userId: user.id,
              tokenHash: hashToken(token),
              expiresAt: new Date(Date.now() + 15 * 60000),
            },
          });
          await this.outbox.enqueue(
            tx,
            transactionalMail(
              this.env,
              "password-reset",
              emailLocale(user.preferences),
              user.email,
              `${this.env.WEB_ORIGIN}/reset-password#token=${token}`,
              `password-reset-${reset.id}`,
            ),
            { userId: user.id, resetId: reset.id, expiresAt: reset.expiresAt },
          );
        }, options);
      }
    } catch {
      this.logger.warn("Password recovery request could not be processed");
    }
    await delay(Math.max(0, floor - (Date.now() - started)));
    return { accepted: true, emailAvailable: this.mail.available() };
  }
  async reset(body: unknown) {
    const parsed = recoveryReset.safeParse(body);
    if (!parsed.success) throw new BadRequestException("Invalid reset data");
    const tokenHash = hashToken(parsed.data.token);
    const candidate = await this.db.passwordResetToken.findUnique({
      where: { tokenHash },
    });
    if (
      !candidate ||
      candidate.consumedAt ||
      candidate.revokedAt ||
      candidate.expiresAt <= new Date()
    )
      throw new BadRequestException("Invalid or expired reset link");
    const passwordHash = await argon2.hash(parsed.data.password, {
      type: argon2.argon2id,
    });
    await this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "User" WHERE id=${candidate.userId}::uuid FOR UPDATE`;
      const current = await tx.passwordResetToken.findUnique({
        where: { tokenHash },
      });
      if (
        !current ||
        current.consumedAt ||
        current.revokedAt ||
        current.expiresAt <= new Date()
      )
        throw new BadRequestException("Invalid or expired reset link");
      const now = new Date();
      await tx.passwordResetToken.update({
        where: { id: current.id },
        data: { consumedAt: now },
      });
      await tx.passwordResetToken.updateMany({
        where: { userId: current.userId, consumedAt: null, revokedAt: null },
        data: { revokedAt: now },
      });
      const user = await tx.user.update({
        where: { id: current.userId },
        data: { passwordHash },
      });
      await this.outbox.enqueue(
        tx,
        transactionalMail(
          this.env,
          "password-changed",
          emailLocale(user.preferences),
          user.email,
          `${this.env.WEB_ORIGIN}/forgot-password`,
          `password-changed-${current.id}`,
        ),
        { userId: user.id },
      );
      await tx.$queryRaw`SELECT id FROM "Session" WHERE "userId"=${current.userId}::uuid ORDER BY "createdAt", id FOR UPDATE`;
      await tx.session.updateMany({
        where: { userId: current.userId, revokedAt: null },
        data: { revokedAt: now },
      });
    }, options);
  }
}
