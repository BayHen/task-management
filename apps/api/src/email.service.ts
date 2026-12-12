import {
  Inject,
  Injectable,
  ServiceUnavailableException,
} from "@nestjs/common";
import { Resend } from "resend";
import { z } from "zod";
import { ENV, Env, senderMailbox } from "./config";

export const mailSchema = z.object({
  to: z.email(),
  subject: z.string().min(1).max(250),
  text: z.string().min(1).max(10000),
  key: z.string().min(1).max(256),
  template: z
    .object({
      id: z.string().min(1),
      variables: z.record(
        z.string(),
        z.union([z.string().max(2000), z.number().finite()]),
      ),
    })
    .optional(),
});
export type Mail = z.infer<typeof mailSchema>;
export class EmailDeliveryError extends ServiceUnavailableException {
  constructor(
    readonly retryable: boolean,
    readonly retryAfterMs = 0,
  ) {
    super("Email provider unavailable");
  }
}
export function retryAfterMs(value?: string, now = Date.now()) {
  if (!value) return 0;
  const seconds = Number(value);
  const delay = Number.isFinite(seconds)
    ? seconds * 1000
    : Date.parse(value) - now;
  return Number.isFinite(delay) ? Math.max(0, delay) : 0;
}
@Injectable()
export class EmailService {
  private readonly client: Resend;
  constructor(@Inject(ENV) private readonly env: Env) {
    this.client = new Resend(env.RESEND_API_KEY ?? "unconfigured");
  }
  available() {
    return !!this.env.RESEND_API_KEY && !!this.env.EMAIL_FROM;
  }
  async send(mail: Mail) {
    if (!this.available()) throw new EmailDeliveryError(false);
    const parsed = mailSchema.safeParse(mail);
    if (!parsed.success) throw new EmailDeliveryError(false);
    if (
      this.env.RESEND_SANDBOX_ENABLED &&
      (this.env.TASKFLOW_ENV !== "stg" ||
        senderMailbox(this.env.EMAIL_FROM!) !== "onboarding@resend.dev" ||
        !this.env.RESEND_SANDBOX_RECIPIENTS.includes(mail.to.toLowerCase()))
    )
      throw new EmailDeliveryError(false);
    try {
      const result = await this.client.emails.send(
        {
          from: this.env.EMAIL_FROM!.includes("<")
            ? this.env.EMAIL_FROM!
            : `${this.env.EMAIL_FROM_NAME} <${senderMailbox(this.env.EMAIL_FROM!)!}>`,
          to: [mail.to],
          subject: mail.subject,
          ...(this.env.EMAIL_REPLY_TO
            ? { replyTo: this.env.EMAIL_REPLY_TO }
            : {}),
          ...(mail.template
            ? { template: mail.template }
            : { text: mail.text }),
        },
        { idempotencyKey: mail.key, signal: AbortSignal.timeout(10000) },
      );
      if (result.error) {
        const status = result.error.statusCode;
        const transient =
          status == null ||
          status >= 500 ||
          status === 408 ||
          status === 429 ||
          result.error.name === "concurrent_idempotent_requests";
        throw new EmailDeliveryError(
          transient,
          retryAfterMs(result.headers?.["retry-after"]),
        );
      }
      if (!result.data?.id) throw new EmailDeliveryError(true);
      return result.data.id;
    } catch (error) {
      if (error instanceof EmailDeliveryError) throw error;
      throw new EmailDeliveryError(true);
    }
  }
}
