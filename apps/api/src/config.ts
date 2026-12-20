import { z } from "zod";
const mailboxPattern =
  /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$/;
const displaySenderPattern = /^([^<>@,;:"\\()]+|"[^"\\]+") <([^<>]+)>$/;
export function senderMailbox(value: string): string | undefined {
  if (
    [...value].some(
      (char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127,
    )
  )
    return undefined;
  const display = displaySenderPattern.exec(value);
  if (display && !display[1]!.replaceAll('"', "").trim()) return undefined;
  const mailbox = display?.[2] ?? value;
  if (
    !mailboxPattern.test(mailbox) ||
    mailbox.length > 254 ||
    mailbox.split("@")[0]!.length > 64
  )
    return undefined;
  return mailbox.toLowerCase();
}
function mailboxList(label: string) {
  return z
    .string()
    .default("")
    .refine(
      (value) =>
        value === "" ||
        value
          .split(",")
          .every((mailbox) => senderMailbox(mailbox) === mailbox.toLowerCase()),
      `${label} must be comma-separated bare mailboxes`,
    )
    .transform((value) => (value ? value.toLowerCase().split(",") : []));
}
const localSmtpHosts = ["localhost", "127.0.0.1", "::1"];
// Plaintext SMTP is only for a local test server outside production.
export function smtpPlaintextAllowed(env: {
  NODE_ENV: string;
  SMTP_HOST?: string;
}) {
  return (
    env.NODE_ENV !== "production" &&
    localSmtpHosts.includes(env.SMTP_HOST ?? "")
  );
}
const webOrigin = z.url().refine((value) => {
  const url = new URL(value);
  return ["http:", "https:"].includes(url.protocol) && url.origin === value;
}, "WEB_ORIGIN must be an exact HTTP(S) origin");
const schema = z
  .object({
    NODE_ENV: z
      .enum(["development", "test", "production"])
      .default("development"),
    SERVICE_ROLE: z.enum(["combined", "api", "worker"]).default("combined"),
    TASKFLOW_ENV: z.enum(["dev", "stg", "prod"]).optional(),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(2).default(0),
    WEB_ORIGIN: webOrigin,
    DATABASE_URL: z
      .url()
      .refine(
        (v) => ["postgresql:", "postgres:"].includes(new URL(v).protocol),
        "PostgreSQL URL required",
      ),
    REDIS_URL: z
      .url()
      .refine(
        (v) => ["redis:", "rediss:"].includes(new URL(v).protocol),
        "Redis URL required",
      ),
    EMAIL_PROVIDER: z.enum(["resend", "smtp"]).default("resend"),
    SMTP_HOST: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z
        .string()
        .regex(/^[A-Za-z0-9.-]{1,253}$|^::1$/)
        .optional(),
    ),
    SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(465),
    SMTP_SECURE: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z
        .enum(["true", "false"])
        .transform((value) => value === "true")
        .optional(),
    ),
    SMTP_USER: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.email().max(254).optional(),
    ),
    SMTP_PASSWORD: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.string().min(1).max(256).optional(),
    ),
    SMTP_ALLOWED_FROM: mailboxList("Allowed senders"),
    EMAIL_ALLOWED_RECIPIENTS: mailboxList("Allowed recipients"),
    EMAIL_ALLOW_ALL_RECIPIENTS: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),
    EMAIL_DAILY_LIMIT: z.coerce.number().int().min(1).max(100000).default(400),
    EMAIL_RATE_PER_MINUTE: z.coerce.number().int().min(1).max(1000).default(20),
    RESEND_API_KEY: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.string().min(10).optional(),
    ),
    EMAIL_FROM: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z
        .string()
        .refine(
          (value) => !!senderMailbox(value),
          "Exactly one valid sender address required",
        )
        .optional(),
    ),
    RESEND_SANDBOX_ENABLED: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),
    RESEND_SANDBOX_RECIPIENTS: z
      .string()
      .default("")
      .refine(
        (value) =>
          value === "" ||
          value
            .split(",")
            .every(
              (mailbox) => senderMailbox(mailbox) === mailbox.toLowerCase(),
            ),
        "Sandbox recipients must be comma-separated bare mailboxes",
      )
      .transform((value) => (value ? value.toLowerCase().split(",") : [])),
    GOOGLE_CLIENT_ID: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z
        .string()
        .regex(/^[a-zA-Z0-9_-]+\.apps\.googleusercontent\.com$/)
        .optional(),
    ),
    EMAIL_FROM_NAME: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .refine(
        (name) => !!senderMailbox(`${name} <sender@example.test>`),
        "Exactly one valid sender display name required",
      )
      .default("TaskFlow"),
    EMAIL_REPLY_TO: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.email().optional(),
    ),
    RESEND_WEBHOOK_SECRET: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z
        .string()
        .regex(/^whsec_[A-Za-z0-9+/=]+$/)
        .optional(),
    ),
    RESEND_TEMPLATE_PREFIX: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z
        .string()
        .regex(/^[a-z0-9-]+$/)
        .optional(),
    ),
    EMAIL_WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(10).default(1),
    STORAGE_DIR: z.string().min(1).optional(),
    RECENT_WORK_RETENTION_DAYS: z.coerce
      .number()
      .int()
      .min(1)
      .max(365)
      .default(90),
    RECENT_WORK_MAX_ITEMS: z.coerce
      .number()
      .int()
      .min(20)
      .max(2000)
      .default(500),
    S3_ENDPOINT: z.url().optional(),
    S3_REGION: z.string().min(1).optional(),
    S3_BUCKET: z.string().min(1).optional(),
    S3_ACCESS_KEY_ID: z.string().min(1).optional(),
    S3_SECRET_ACCESS_KEY: z.string().min(1).optional(),
    JWT_SECRET: z
      .string()
      .min(32)
      .refine((v) => !v.startsWith("replace-"), "Generate a random JWT secret"),
  })
  .superRefine((env, ctx) => {
    const sender = env.EMAIL_FROM ? senderMailbox(env.EMAIL_FROM) : undefined;
    if (
      env.EMAIL_ALLOW_ALL_RECIPIENTS &&
      (env.EMAIL_ALLOWED_RECIPIENTS.length || env.RESEND_SANDBOX_ENABLED)
    )
      ctx.addIssue({
        code: "custom",
        path: ["EMAIL_ALLOW_ALL_RECIPIENTS"],
        message:
          "Unrestricted delivery requires an empty allowlist and sandbox disabled",
      });
    if (env.RESEND_SANDBOX_ENABLED) {
      if (
        env.TASKFLOW_ENV !== "stg" ||
        sender !== "onboarding@resend.dev" ||
        !env.RESEND_SANDBOX_RECIPIENTS.length
      )
        ctx.addIssue({
          code: "custom",
          path: ["RESEND_SANDBOX_ENABLED"],
          message:
            "Sandbox requires STG, the Resend sandbox sender and explicit recipients",
        });
    } else if (env.RESEND_SANDBOX_RECIPIENTS.length) {
      ctx.addIssue({
        code: "custom",
        path: ["RESEND_SANDBOX_RECIPIENTS"],
        message: "Sandbox recipients require STG sandbox opt-in",
      });
    }
    if (sender?.split("@")[1] === "resend.dev" && !env.RESEND_SANDBOX_ENABLED)
      ctx.addIssue({
        code: "custom",
        path: ["EMAIL_FROM"],
        message:
          "Resend sandbox sender requires explicit STG sandbox configuration",
      });
    if (env.TASKFLOW_ENV === "stg" || env.TASKFLOW_ENV === "prod") {
      const database = new URL(env.DATABASE_URL);
      const redis = new URL(env.REDIS_URL);
      if (
        env.NODE_ENV !== "production" ||
        database.hostname !== "postgres" ||
        database.username !== `taskflow_${env.TASKFLOW_ENV}` ||
        database.pathname !== `/taskflow_${env.TASKFLOW_ENV}` ||
        !/^[a-f0-9]{64,}$/.test(decodeURIComponent(database.password)) ||
        redis.hostname !== "redis" ||
        !/^[a-f0-9]{64,}$/.test(decodeURIComponent(redis.password)) ||
        !/^[a-f0-9]{96,}$/.test(env.JWT_SECRET) ||
        env.TRUST_PROXY_HOPS !== 1
      )
        ctx.addIssue({
          code: "custom",
          path: ["TASKFLOW_ENV"],
          message:
            "Deployment environment, private services and secrets must match",
        });
      for (const field of [
        "GOOGLE_CLIENT_ID",
        "EMAIL_FROM",
        ...(env.EMAIL_PROVIDER === "resend"
          ? (["RESEND_API_KEY"] as const)
          : (["SMTP_HOST", "SMTP_USER"] as const)),
      ] as const)
        if (!env[field])
          ctx.addIssue({
            code: "custom",
            path: [field],
            message: "Provider configuration required for VPS deployment",
          });
      if (
        env.EMAIL_PROVIDER === "resend" &&
        env.RESEND_TEMPLATE_PREFIX !== `taskflow-${env.TASKFLOW_ENV}`
      )
        ctx.addIssue({
          code: "custom",
          path: ["RESEND_TEMPLATE_PREFIX"],
          message: "Environment-specific email prefix required",
        });
    }
    if (
      env.EMAIL_PROVIDER === "resend" &&
      !!env.RESEND_API_KEY !== !!env.EMAIL_FROM
    )
      ctx.addIssue({
        code: "custom",
        path: ["EMAIL_FROM"],
        message: "Complete email configuration required",
      });
    if (env.EMAIL_PROVIDER === "smtp") {
      // Fail closed: an incomplete SMTP setup must not boot silently without email.
      const required = ["SMTP_HOST", "SMTP_USER", "EMAIL_FROM"] as const;
      for (const field of required)
        if (!env[field])
          ctx.addIssue({
            code: "custom",
            path: [field],
            message: "Complete SMTP configuration required",
          });
      // The API role only enqueues; the App Password belongs to the worker.
      if (env.SERVICE_ROLE !== "api" && !env.SMTP_PASSWORD)
        ctx.addIssue({
          code: "custom",
          path: ["SMTP_PASSWORD"],
          message: "SMTP password required for the email worker",
        });
      if (
        sender &&
        env.SMTP_USER &&
        sender !== env.SMTP_USER.toLowerCase() &&
        !env.SMTP_ALLOWED_FROM.includes(sender)
      )
        ctx.addIssue({
          code: "custom",
          path: ["EMAIL_FROM"],
          message: "Sender must be the SMTP account or an allowed alias",
        });
      const secure = env.SMTP_SECURE ?? env.SMTP_PORT === 465;
      if (
        (env.SMTP_PORT === 465 && !secure) ||
        (env.SMTP_PORT === 587 && secure)
      )
        ctx.addIssue({
          code: "custom",
          path: ["SMTP_SECURE"],
          message: "Port 465 uses implicit TLS; port 587 uses STARTTLS",
        });
      if (env.NODE_ENV === "test" && !smtpPlaintextAllowed(env))
        ctx.addIssue({
          code: "custom",
          path: ["SMTP_HOST"],
          message: "Automated tests may only use a local SMTP server",
        });
      if (env.RESEND_SANDBOX_ENABLED)
        ctx.addIssue({
          code: "custom",
          path: ["RESEND_SANDBOX_ENABLED"],
          message: "Resend sandbox requires the Resend provider",
        });
    }
    if (
      env.NODE_ENV === "production" &&
      env.EMAIL_PROVIDER === "resend" &&
      env.RESEND_API_KEY
    ) {
      for (const field of [
        "RESEND_WEBHOOK_SECRET",
        "RESEND_TEMPLATE_PREFIX",
      ] as const)
        if (!env[field])
          ctx.addIssue({
            code: "custom",
            path: [field],
            message: "Production email configuration required",
          });
    }
    const s3 = [
      env.S3_ENDPOINT,
      env.S3_REGION,
      env.S3_BUCKET,
      env.S3_ACCESS_KEY_ID,
      env.S3_SECRET_ACCESS_KEY,
    ];
    if (s3.some(Boolean) && !s3.every(Boolean))
      ctx.addIssue({
        code: "custom",
        path: ["S3_ENDPOINT"],
        message: "Complete S3 configuration required",
      });
    if (
      env.NODE_ENV === "production" &&
      env.S3_ENDPOINT &&
      !env.S3_ENDPOINT.startsWith("https://")
    )
      ctx.addIssue({
        code: "custom",
        path: ["S3_ENDPOINT"],
        message: "HTTPS required for S3 in production",
      });
    if (env.NODE_ENV === "production" && !env.WEB_ORIGIN.startsWith("https://"))
      ctx.addIssue({
        code: "custom",
        path: ["WEB_ORIGIN"],
        message: "HTTPS required in production",
      });
    if (
      env.NODE_ENV === "production" &&
      /^(ci-only|test-|change-me)/i.test(env.JWT_SECRET)
    )
      ctx.addIssue({
        code: "custom",
        path: ["JWT_SECRET"],
        message: "Development secret is not valid in production",
      });
  });
export function parseEnv(input: NodeJS.ProcessEnv) {
  return schema.parse(input);
}
export type Env = ReturnType<typeof parseEnv>;
export const ENV = Symbol("ENV");
