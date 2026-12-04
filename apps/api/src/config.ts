import { z } from "zod";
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
    RESEND_API_KEY: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.string().min(10).optional(),
    ),
    EMAIL_FROM: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.email().optional(),
    ),
    GOOGLE_CLIENT_ID: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z
        .string()
        .regex(/^[a-zA-Z0-9_-]+\.apps\.googleusercontent\.com$/)
        .optional(),
    ),
    STORAGE_DIR: z.string().min(1).optional(),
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
    if (!!env.RESEND_API_KEY !== !!env.EMAIL_FROM)
      ctx.addIssue({
        code: "custom",
        path: ["EMAIL_FROM"],
        message: "Complete email configuration required",
      });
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
