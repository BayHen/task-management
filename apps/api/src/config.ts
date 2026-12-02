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
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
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
    RESEND_API_KEY: z.string().min(10).optional(),
    EMAIL_FROM: z.email().optional(),
    JWT_SECRET: z
      .string()
      .min(32)
      .refine((v) => !v.startsWith("replace-"), "Generate a random JWT secret"),
  })
  .superRefine((env, ctx) => {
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
