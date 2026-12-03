import {
  Inject,
  Injectable,
  ServiceUnavailableException,
} from "@nestjs/common";
import { ENV, Env } from "./config";
export type Mail = { to: string; subject: string; text: string; key: string };
export class EmailDeliveryError extends ServiceUnavailableException {
  constructor(readonly retryable: boolean) {
    super("Email provider unavailable");
  }
}
@Injectable()
export class EmailService {
  constructor(@Inject(ENV) private readonly env: Env) {}
  available() {
    return !!this.env.RESEND_API_KEY && !!this.env.EMAIL_FROM;
  }
  async send(mail: Mail) {
    if (!this.available())
      throw new ServiceUnavailableException("Email provider unavailable");
    try {
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        signal: AbortSignal.timeout(10000),
        headers: {
          Authorization: `Bearer ${this.env.RESEND_API_KEY}`,
          "Content-Type": "application/json",
          "Idempotency-Key": mail.key,
        },
        body: JSON.stringify({
          from: this.env.EMAIL_FROM,
          to: [mail.to],
          subject: mail.subject,
          text: mail.text,
        }),
      });
      if (!response.ok)
        throw new EmailDeliveryError(
          response.status >= 500 || [408, 409, 429].includes(response.status),
        );
      const data: unknown = await response.json();
      if (
        !data ||
        typeof data !== "object" ||
        !("id" in data) ||
        typeof data.id !== "string" ||
        !data.id
      )
        throw new Error("Invalid provider acknowledgment");
      return data.id;
    } catch (error) {
      if (error instanceof EmailDeliveryError) throw error;
      throw new EmailDeliveryError(true);
    }
  }
}
