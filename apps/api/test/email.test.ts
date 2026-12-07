import { afterEach, expect, it, vi } from "vitest";
import { EmailService, retryAfterMs } from "../src/email.service";
import { openEmail, sealEmail } from "../src/email-payload";
import {
  emailCopy,
  emailLocale,
  transactionalMail,
} from "../src/email-templates";
import { parseEnv } from "../src/config";
const base = {
  WEB_ORIGIN: "http://localhost:3000",
  DATABASE_URL: "postgresql://localhost/taskflow_test",
  REDIS_URL: "redis://localhost",
  JWT_SECRET: "synthetic-secret-with-at-least-32-characters",
  RESEND_API_KEY: "synthetic-key",
  EMAIL_FROM: "qa@example.test",
  RESEND_TEMPLATE_PREFIX: "taskflow",
};
afterEach(() => vi.unstubAllGlobals());
it("encrypts tokens at rest and rejects corruption or a different key", () => {
  const value = { token: "private-reset-token" };
  const encrypted = sealEmail(value, base.JWT_SECRET);
  expect(encrypted).not.toContain(value.token);
  expect(openEmail(encrypted, base.JWT_SECRET)).toEqual(value);
  expect(() => openEmail(encrypted, "different-key")).toThrow();
  expect(() =>
    openEmail(encrypted.slice(0, -8) + "AAAAAAAA", base.JWT_SECRET),
  ).toThrow();
});
it("uses exact hosted template variables and trusted links for every language and workflow", () => {
  const env = parseEnv(base);
  for (const locale of ["vi", "en"] as const)
    for (const kind of Object.keys(
      emailCopy[locale],
    ) as (keyof typeof emailCopy.vi)[]) {
      const mail = transactionalMail(
        env,
        kind,
        locale,
        "recipient@example.test",
        `${env.WEB_ORIGIN}/reset-password#token=secret`,
        "event-key",
      );
      expect(mail.template).toEqual({
        id: `taskflow-${kind}-${locale}`,
        variables: {
          ACTION_URL: `${env.WEB_ORIGIN}/reset-password#token=secret`,
        },
      });
      expect(mail.subject).toBe(emailCopy[locale][kind][0]);
    }
  expect(emailLocale({ locale: "en" })).toBe("en");
  expect(emailLocale({})).toBe("vi");
  expect(() =>
    transactionalMail(
      env,
      "notification",
      "vi",
      "a@example.test",
      "https://evil.example/path",
      "key",
    ),
  ).toThrow();
  expect(() =>
    transactionalMail(
      env,
      "notification",
      "vi",
      "a@example.test",
      "javascript:alert(1)",
      "key",
    ),
  ).toThrow();
});
it("preserves Retry-After dates and seconds", () => {
  expect(retryAfterMs("30")).toBe(30000);
  expect(retryAfterMs("Thu, 01 Jan 1970 00:01:00 GMT", 1000)).toBe(59000);
  expect(retryAfterMs("garbage")).toBe(0);
  expect(retryAfterMs("-1")).toBe(0);
});
it("uses SDK templates without inline bodies and passes reply-to safely", async () => {
  const transport = vi
    .fn<typeof fetch>()
    .mockResolvedValue(new Response(JSON.stringify({ id: "provider-id" })));
  vi.stubGlobal("fetch", transport);
  const env = parseEnv({ ...base, EMAIL_REPLY_TO: "help@example.test" });
  await new EmailService(env).send(
    transactionalMail(
      env,
      "welcome",
      "vi",
      "qa@example.test",
      `${env.WEB_ORIGIN}/dashboard`,
      "welcome-key",
    ),
  );
  const payload = JSON.parse(
    transport.mock.calls[0]![1]!.body as string,
  ) as Record<string, unknown>;
  expect(payload.template).toEqual({
    id: "taskflow-welcome-vi",
    variables: { ACTION_URL: `${env.WEB_ORIGIN}/dashboard` },
  });
  expect(payload.reply_to).toBe("help@example.test");
  expect(payload).not.toHaveProperty("text");
  expect(payload).not.toHaveProperty("html");
});
it("exposes only safe retry metadata for rate limits and rejects permanent conflicts", async () => {
  const transport = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          name: "rate_limit_exceeded",
          statusCode: 429,
          message: "private-details",
        }),
        { status: 429, headers: { "Retry-After": "60" } },
      ),
    )
    .mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          name: "invalid_idempotent_request",
          statusCode: 409,
          message: "private-details",
        }),
        { status: 409 },
      ),
    );
  vi.stubGlobal("fetch", transport);
  const service = new EmailService(parseEnv(base));
  const mail = {
    to: "qa@example.test",
    subject: "Test",
    text: "Test",
    key: "key",
  };
  await expect(service.send(mail)).rejects.toMatchObject({
    message: "Email provider unavailable",
    retryable: true,
    retryAfterMs: 60000,
  });
  await expect(service.send(mail)).rejects.toMatchObject({ retryable: false });
});
it("requires verified production sender, hosted templates and webhook signing", () => {
  const prod = {
    ...base,
    NODE_ENV: "production",
    WEB_ORIGIN: "https://taskflow.example",
    JWT_SECRET: "production-random-secret-at-least-32-characters",
  };
  expect(() => parseEnv(prod)).toThrow();
  const valid = { ...prod, RESEND_WEBHOOK_SECRET: "whsec_c2VjcmV0" };
  expect(parseEnv(valid).EMAIL_FROM_NAME).toBe("TaskFlow");
  expect(() =>
    parseEnv({ ...valid, EMAIL_FROM: "onboarding@resend.dev" }),
  ).toThrow();
  expect(() => parseEnv({ ...base, EMAIL_FROM_NAME: "Bad\nSender" })).toThrow();
  expect(
    parseEnv({
      ...base,
      EMAIL_REPLY_TO: "",
      RESEND_WEBHOOK_SECRET: "",
      RESEND_TEMPLATE_PREFIX: "",
    }).EMAIL_REPLY_TO,
  ).toBeUndefined();
});
