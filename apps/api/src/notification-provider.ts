import { ServiceUnavailableException } from "@nestjs/common";
import { EmailService } from "./email.service";
import { z } from "zod";
import { Env } from "./config";
import { transactionalMail } from "./email-templates";

export type DeliveryMessage = {
  to: string;
  link: string;
  key: string;
  locale?: "vi" | "en";
};
export interface NotificationProvider<Message = DeliveryMessage> {
  readonly channel: "EMAIL" | "ZALO";
  available(): boolean;
  send(message: Message): Promise<string>;
}

export class EmailNotificationProvider implements NotificationProvider {
  readonly channel = "EMAIL";
  constructor(
    private readonly email: EmailService,
    private readonly env?: Env,
  ) {}
  available() {
    return this.email.available();
  }
  send(message: DeliveryMessage) {
    if (this.env)
      return this.email.send(
        transactionalMail(
          this.env,
          "notification",
          message.locale ?? "vi",
          message.to,
          message.link,
          message.key,
        ),
      );
    return this.email.send({
      to: message.to,
      subject: "TaskFlow notification",
      text: `You have a new TaskFlow notification. Open ${message.link} to view it.`,
      key: message.key,
    });
  }
}

const zaloMessage = z
  .object({
    to: z.string().regex(/^\d+$/),
    templateData: z.record(
      z.string(),
      z.union([z.string(), z.number().finite()]),
    ),
  })
  .strict();
type ZaloTemplateMessage = z.infer<typeof zaloMessage>;
type ZaloConfiguration = {
  accessToken: string;
  templateId: string;
  approved: boolean;
};

// Official ZBS UID contract: https://stc-cms-developers.zdn.vn/2025/12/ZBS_Template_Mesage_API_v1.pdf
// Activation also requires verified, consented OA recipient linking; TaskFlow keeps this adapter disconnected until that exists.
export class ZaloNotificationProvider
  implements NotificationProvider<ZaloTemplateMessage>
{
  readonly channel = "ZALO";
  constructor(
    private readonly config?: ZaloConfiguration,
    private readonly transport: typeof fetch = fetch,
  ) {}
  available() {
    return (
      !!this.config?.approved &&
      !!this.config.accessToken &&
      /^\d+$/.test(this.config.templateId)
    );
  }
  async send(message: ZaloTemplateMessage): Promise<string> {
    if (!this.available())
      throw new ServiceUnavailableException("Zalo provider unavailable");
    const data = zaloMessage.parse(message);
    try {
      const response = await this.transport(
        "https://openapi.zalo.me/v3.0/oa/message/template",
        {
          method: "POST",
          signal: AbortSignal.timeout(10000),
          headers: {
            access_token: this.config!.accessToken,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            user_id: data.to,
            template_id: this.config!.templateId,
            template_data: data.templateData,
          }),
        },
      );
      if (!response.ok) throw new Error("Delivery failed");
      const result = z
        .object({
          error: z.literal(0),
          data: z.object({
            message_id: z.string().min(1),
            user_id: z.literal(data.to),
          }),
        })
        .parse(await response.json());
      return result.data.message_id;
    } catch {
      throw new ServiceUnavailableException("Zalo provider unavailable");
    }
  }
}
