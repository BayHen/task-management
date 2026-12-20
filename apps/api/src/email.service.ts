import {
  Inject,
  Injectable,
  OnApplicationShutdown,
  ServiceUnavailableException,
} from "@nestjs/common";
import { Resend } from "resend";
import { z } from "zod";
import { ENV, Env, senderMailbox } from "./config";
import { classifySmtpError, SmtpEmailTransport } from "./smtp-email";

export const mailSchema = z.object({
  to: z.email(),
  subject: z.string().min(1).max(250),
  text: z.string().min(1).max(10000),
  html: z.string().min(1).max(30000).optional(),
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
    // The provider may have accepted the message; it must not be resent.
    readonly uncertain = false,
  ) {
    super("Email provider unavailable");
  }
}
// Marks a claim made by a non-idempotent provider until its outcome is recorded, so a
// later provider switch never replays a message SMTP may already have handed over.
export const SMTP_CLAIM = "SMTP claim in progress";
// Kept with the original claimedAt so a late acceptance of that claim still reconciles.
export const OUTCOME_UNKNOWN = "Delivery outcome unknown";
export function deliveryError(error: unknown) {
  if (!(error instanceof EmailDeliveryError)) return "Delivery failed";
  if (error.uncertain) return OUTCOME_UNKNOWN;
  return error.retryable ? "Delivery failed" : "Delivery denied";
}
// Exponential backoff with jitter, never earlier than the provider asked.
export function retryDelayMs(attempts: number, error: unknown) {
  const base = Math.min(3600000, 1000 * 2 ** attempts);
  return Math.max(
    Math.round(base * (0.5 + Math.random() / 2)),
    error instanceof EmailDeliveryError ? error.retryAfterMs : 0,
  );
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
export class EmailService implements OnApplicationShutdown {
  private readonly client: Resend;
  private smtp?: SmtpEmailTransport;
  // shortcut: per-process window; each extra worker replica gets its own per-minute rate.
  private readonly recentAttempts: number[] = [];
  constructor(@Inject(ENV) private readonly env: Env) {
    this.client = new Resend(env.RESEND_API_KEY ?? "unconfigured");
  }
  available() {
    if (!this.env.EMAIL_FROM) return false;
    if (
      this.env.TASKFLOW_ENV === "stg" &&
      !this.env.EMAIL_ALLOW_ALL_RECIPIENTS &&
      !this.env.EMAIL_ALLOWED_RECIPIENTS.length
    )
      return false;
    // The API role only enqueues, so it is configured without the SMTP password.
    return this.env.EMAIL_PROVIDER === "smtp"
      ? !!this.env.SMTP_HOST && !!this.env.SMTP_USER
      : !!this.env.RESEND_API_KEY;
  }
  recipientAllowed(to: string) {
    const recipients = this.env.EMAIL_ALLOWED_RECIPIENTS;
    return recipients.length
      ? recipients.includes(to.toLowerCase())
      : this.env.EMAIL_ALLOW_ALL_RECIPIENTS || this.env.TASKFLOW_ENV !== "stg";
  }
  // Resend deduplicates replays by idempotency key; SMTP cannot.
  idempotent() {
    return this.env.EMAIL_PROVIDER !== "smtp";
  }
  rateAvailable(now = Date.now()) {
    while (this.recentAttempts.length && this.recentAttempts[0]! <= now - 60000)
      this.recentAttempts.shift();
    return this.recentAttempts.length < this.env.EMAIL_RATE_PER_MINUTE;
  }
  onApplicationShutdown() {
    this.smtp?.close();
  }
  private from() {
    return this.env.EMAIL_FROM!.includes("<")
      ? this.env.EMAIL_FROM!
      : `${this.env.EMAIL_FROM_NAME} <${senderMailbox(this.env.EMAIL_FROM!)!}>`;
  }
  async send(mail: Mail) {
    if (!this.available()) throw new EmailDeliveryError(false);
    const parsed = mailSchema.safeParse(mail);
    if (!parsed.success) throw new EmailDeliveryError(false);
    if (!this.recipientAllowed(parsed.data.to))
      throw new EmailDeliveryError(false);
    return this.env.EMAIL_PROVIDER === "smtp"
      ? this.sendSmtp(parsed.data)
      : this.sendResend(mail);
  }
  private async sendSmtp(mail: Mail) {
    this.smtp ??= new SmtpEmailTransport(this.env);
    this.recentAttempts.push(Date.now());
    try {
      return await this.smtp.send({
        from: this.from(),
        to: mail.to,
        subject: mail.subject,
        text: mail.text,
        html: mail.html,
        replyTo: this.env.EMAIL_REPLY_TO,
        key: mail.key,
      });
    } catch (error) {
      const failure = classifySmtpError(error);
      throw new EmailDeliveryError(
        failure.retryable,
        failure.retryAfterMs,
        failure.uncertain,
      );
    }
  }
  private async sendResend(mail: Mail) {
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
          from: this.from(),
          to: [mail.to],
          subject: mail.subject,
          ...(this.env.EMAIL_REPLY_TO
            ? { replyTo: this.env.EMAIL_REPLY_TO }
            : {}),
          ...(mail.template
            ? { template: mail.template }
            : { text: mail.text, ...(mail.html ? { html: mail.html } : {}) }),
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
