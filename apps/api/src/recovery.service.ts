import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
} from "@nestjs/common";
import * as argon2 from "argon2";
import { randomInt } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { PrismaService } from "./prisma.service";
import { EmailService } from "./email.service";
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
export class RecoveryService implements OnModuleDestroy {
  private readonly pending = new Set<Promise<void>>();
  private processing = 0;
  private readonly logger = new Logger(RecoveryService.name);
  constructor(
    private readonly db: PrismaService,
    private readonly mail: EmailService,
    @Inject(ENV) private readonly env: Env,
  ) {}
  async onModuleDestroy() {
    await Promise.all(this.pending);
  }
  async request(body: unknown) {
    const parsed = recoveryRequest.safeParse(body);
    if (!parsed.success)
      throw new BadRequestException("Invalid recovery request");
    const started = Date.now(),
      floor = 250 + randomInt(100);
    const token = newToken();
    const reserved =
      this.mail.available() && this.pending.size + this.processing < 20;
    if (reserved) this.processing++;
    try {
      if (reserved) {
        const user = await this.db.user.findUnique({
          where: { email: parsed.data.email },
        });
        if (user) {
          const reset = await this.db.$transaction(async (tx) => {
            await tx.$queryRaw`SELECT id FROM "User" WHERE id=${user.id}::uuid FOR UPDATE`;
            const latest = await tx.passwordResetToken.findFirst({
              where: { userId: user.id },
              orderBy: { createdAt: "desc" },
            });
            if (latest && latest.createdAt.getTime() > Date.now() - 5 * 60000)
              return null;
            await tx.passwordResetToken.updateMany({
              where: { userId: user.id, consumedAt: null, revokedAt: null },
              data: { revokedAt: new Date() },
            });
            return tx.passwordResetToken.create({
              data: {
                userId: user.id,
                tokenHash: hashToken(token),
                expiresAt: new Date(Date.now() + 15 * 60000),
              },
            });
          }, options);
          if (reset) {
            // shortcut: bounded in-process delivery may be lost on restart; use a durable worker when delivery guarantees are required.
            const sending = this.mail
              .send({
                to: user.email,
                subject: "TaskFlow · Reset password / Đặt lại mật khẩu",
                text: `Reset your password within 15 minutes / Đặt lại mật khẩu trong 15 phút: ${this.env.WEB_ORIGIN}/reset-password#token=${token}\nIf you did not request this, ignore this email / Nếu không yêu cầu, hãy bỏ qua thư này.`,
                key: `password-reset-${reset.id}`,
              })
              .then(() => undefined)
              .catch(async () => {
                this.logger.warn("Password recovery delivery failed");
                await this.db.passwordResetToken
                  .updateMany({
                    where: { id: reset.id, consumedAt: null, revokedAt: null },
                    data: { revokedAt: new Date() },
                  })
                  .catch(() => undefined);
              });
            this.pending.add(sending);
            void sending.finally(() => this.pending.delete(sending));
          }
        }
      }
    } catch {
      this.logger.warn("Password recovery request could not be processed");
    } finally {
      if (reserved) this.processing--;
    }
    // Provider latency and recipient existence do not control the public response.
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
      await tx.user.update({
        where: { id: current.userId },
        data: { passwordHash },
      });
      await tx.$queryRaw`SELECT id FROM "Session" WHERE "userId"=${current.userId}::uuid ORDER BY "createdAt", id FOR UPDATE`;
      await tx.session.updateMany({
        where: { userId: current.userId, revokedAt: null },
        data: { revokedAt: now },
      });
    }, options);
  }
}
