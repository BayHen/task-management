import { createHash } from "node:crypto";
import { createTransport } from "nodemailer";
import { Env, senderMailbox, smtpPlaintextAllowed } from "./config";

export type SmtpMessage = {
  from: string;
  to: string;
  subject: string;
  text: string;
  html?: string;
  replyTo?: string;
  key: string;
};
export type SmtpFailure = {
  retryable: boolean;
  uncertain: boolean;
  retryAfterMs: number;
};
type SmtpError = {
  code?: unknown;
  originalCode?: unknown;
  responseCode?: unknown;
  response?: unknown;
  timeoutType?: unknown;
};
const permanentCodes = ["EAUTH", "ENOAUTH", "ECONFIG", "EENVELOPE"];
const unreachableCodes = [
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EHOSTUNREACH",
  "ENETUNREACH",
];
// Classifies a Nodemailer failure without reading message text beyond the status codes.
export function classifySmtpError(error: unknown): SmtpFailure {
  const value = (error ?? {}) as SmtpError;
  const status =
    typeof value.responseCode === "number" ? value.responseCode : undefined;
  const response = typeof value.response === "string" ? value.response : "";
  if (status) {
    // Gmail answers 550 5.4.5 when the daily sending quota is exhausted.
    if (/\b5\.4\.5\b/.test(response))
      return { retryable: true, uncertain: false, retryAfterMs: 3600000 };
    // Ordinary transient replies use the outbox's jittered exponential backoff.
    if (status >= 400 && status < 500)
      return { retryable: true, uncertain: false, retryAfterMs: 0 };
    return { retryable: false, uncertain: false, retryAfterMs: 0 };
  }
  if (typeof value.code === "string" && permanentCodes.includes(value.code))
    return { retryable: false, uncertain: false, retryAfterMs: 0 };
  // The server never received the message: the connection was never usable.
  if (
    value.code === "EDNS" ||
    value.code === "ETLS" ||
    (typeof value.originalCode === "string" &&
      unreachableCodes.includes(value.originalCode)) ||
    (value.code === "ETIMEDOUT" &&
      typeof value.timeoutType === "string" &&
      value.timeoutType !== "SOCKET_TIMEOUT")
  )
    return { retryable: true, uncertain: false, retryAfterMs: 0 };
  // A session that broke after it was established may already have handed over the
  // message, and SMTP has no idempotency key: never resend it automatically.
  return { retryable: false, uncertain: true, retryAfterMs: 0 };
}
export function smtpMessageId(key: string, from: string) {
  const hash = createHash("sha256").update(key).digest("hex").slice(0, 40);
  const domain = senderMailbox(from)!.split("@")[1]!;
  return { messageId: `<${hash}@${domain}>`, providerId: `smtp:${hash}` };
}
export class SmtpEmailTransport {
  // One transporter, one connection per message: Gmail drops idle pooled sessions,
  // and a session broken mid-send would have an uncertain outcome.
  private readonly transporter;
  constructor(env: Env) {
    const plaintext = smtpPlaintextAllowed(env);
    const secure = env.SMTP_SECURE ?? env.SMTP_PORT === 465;
    this.transporter = createTransport({
      host: env.SMTP_HOST,
      port: env.SMTP_PORT,
      secure,
      requireTLS: !secure && !plaintext,
      ...(plaintext && !secure ? { ignoreTLS: true } : {}),
      auth: { user: env.SMTP_USER, pass: env.SMTP_PASSWORD },
      tls: { rejectUnauthorized: true, minVersion: "TLSv1.2" },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 20000,
      dnsTimeout: 10000,
      logger: false,
      debug: false,
      disableFileAccess: true,
      disableUrlAccess: true,
    });
  }
  async send(message: SmtpMessage) {
    const { messageId, providerId } = smtpMessageId(message.key, message.from);
    const info = await this.transporter.sendMail({
      from: message.from,
      to: message.to,
      subject: message.subject,
      text: message.text,
      ...(message.html ? { html: message.html } : {}),
      ...(message.replyTo ? { replyTo: message.replyTo } : {}),
      messageId,
    });
    if (!info.accepted?.length || info.rejected?.length)
      throw Object.assign(new Error("Recipient rejected"), {
        responseCode: 550,
      });
    return providerId;
  }
  close() {
    this.transporter.close();
  }
}
