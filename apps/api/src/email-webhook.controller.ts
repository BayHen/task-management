import {
  BadRequestException,
  Controller,
  HttpCode,
  Inject,
  Post,
  Req,
} from "@nestjs/common";
import { Request } from "express";
import { Resend } from "resend";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { ENV, Env } from "./config";
import { PrismaService } from "./prisma.service";
import { Transaction } from "./permission.service";

const states = [
  "email.sent",
  "email.delivery_delayed",
  "email.delivered",
  "email.failed",
  "email.bounced",
  "email.complained",
] as const;
const eventSchema = z.object({
  type: z.enum(states),
  created_at: z.iso.datetime({ offset: true }),
  // SMTP provider ids are local; a Resend event must never match one.
  data: z.object({
    email_id: z
      .string()
      .min(1)
      .max(120)
      .refine((id) => !id.startsWith("smtp:")),
  }),
});
export async function reconcileEmailEvents(
  tx: Transaction,
  providerId: string,
) {
  const events = await tx.emailWebhookEvent.findMany({ where: { providerId } });
  let rank = -1;
  for (const event of events)
    rank = Math.max(
      rank,
      states.indexOf(event.type as (typeof states)[number]),
    );
  if (rank < 0) return;
  const deliveryStatus = [
    "SENT",
    "DELAYED",
    "DELIVERED",
    "FAILED",
    "BOUNCED",
    "COMPLAINED",
  ][rank]!;
  await tx.notificationDelivery.updateMany({
    where: { provider: "EMAIL", providerId },
    data: { deliveryStatus },
  });
  await tx.emailOutbox.updateMany({
    where: { providerId },
    data: { deliveryStatus },
  });
  const invitations = await tx.emailOutbox.findMany({
    where: { providerId, invitationId: { not: null } },
    select: { invitationId: true },
  });
  await tx.invitation.updateMany({
    where: {
      id: {
        in: invitations.flatMap((item) =>
          item.invitationId ? [item.invitationId] : [],
        ),
      },
      acceptedAt: null,
      revokedAt: null,
    },
    data: { deliveryStatus },
  });
}
@Controller("webhooks/resend")
export class ResendWebhookController {
  constructor(
    private readonly db: PrismaService,
    @Inject(ENV) private readonly env: Env,
  ) {}
  @Post()
  @HttpCode(204)
  async receive(@Req() request: Request) {
    const secret = this.env.RESEND_WEBHOOK_SECRET;
    const id = request.get("svix-id"),
      timestamp = request.get("svix-timestamp"),
      signature = request.get("svix-signature");
    if (
      !secret ||
      !id ||
      id.length > 200 ||
      !timestamp ||
      !signature ||
      !Buffer.isBuffer(request.body)
    )
      throw new BadRequestException("Invalid webhook");
    let value: unknown;
    try {
      value = new Resend("webhook-verification-only").webhooks.verify({
        payload: request.body.toString("utf8"),
        headers: { id, timestamp, signature },
        webhookSecret: secret,
      });
    } catch {
      throw new BadRequestException("Invalid webhook");
    }
    const parsed = eventSchema.safeParse(value);
    if (!parsed.success) return;
    const event = parsed.data;
    const existing = await this.db.emailWebhookEvent.findUnique({
      where: { id },
    });
    if (
      existing &&
      (existing.providerId !== event.data.email_id ||
        existing.type !== event.type ||
        existing.occurredAt.getTime() !== Date.parse(event.created_at))
    )
      throw new BadRequestException("Invalid webhook");
    const providerId = event.data.email_id;
    const deliveryState = Prisma.sql`(SELECT CASE type
      WHEN 'email.complained' THEN 'COMPLAINED' WHEN 'email.bounced' THEN 'BOUNCED'
      WHEN 'email.failed' THEN 'FAILED' WHEN 'email.delivered' THEN 'DELIVERED'
      WHEN 'email.delivery_delayed' THEN 'DELAYED' ELSE 'SENT' END
      FROM "EmailWebhookEvent" WHERE "providerId"=${providerId}
      ORDER BY CASE type WHEN 'email.complained' THEN 5 WHEN 'email.bounced' THEN 4
      WHEN 'email.failed' THEN 3 WHEN 'email.delivered' THEN 2 WHEN 'email.delivery_delayed' THEN 1 ELSE 0 END DESC LIMIT 1)`;
    // A batch transaction also accepts webhooks while an outbound interactive transaction is open.
    await this.db.$transaction([
      this.db
        .$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${providerId}, 0))::text`,
      this.db.emailWebhookEvent.createMany({
        data: {
          id,
          providerId,
          type: event.type,
          occurredAt: new Date(event.created_at),
        },
        skipDuplicates: true,
      }),
      this.db
        .$executeRaw`UPDATE "NotificationDelivery" SET "deliveryStatus"=${deliveryState} WHERE provider='EMAIL' AND "providerId"=${providerId}`,
      this.db
        .$executeRaw`UPDATE "EmailOutbox" SET "deliveryStatus"=${deliveryState} WHERE "providerId"=${providerId}`,
      this.db
        .$executeRaw`UPDATE "Invitation" SET "deliveryStatus"=${deliveryState} WHERE "acceptedAt" IS NULL AND "revokedAt" IS NULL AND id IN (SELECT "invitationId" FROM "EmailOutbox" WHERE "providerId"=${providerId})`,
    ]);
  }
}
