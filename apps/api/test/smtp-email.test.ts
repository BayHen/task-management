import { afterEach, expect, it, vi } from "vitest";
import { parseEnv, smtpPlaintextAllowed } from "../src/config";
import {
  deliveryError,
  EmailDeliveryError,
  EmailService,
  retryDelayMs,
} from "../src/email.service";
import {
  classifySmtpError,
  SmtpEmailTransport,
  smtpMessageId,
} from "../src/smtp-email";
import {
  emailCopy,
  escapeHtml,
  renderEmailHtml,
  transactionalMail,
} from "../src/email-templates";

const base = {
  WEB_ORIGIN: "http://localhost:3000",
  DATABASE_URL: "postgresql://localhost/taskflow_test",
  REDIS_URL: "redis://localhost",
  JWT_SECRET: "synthetic-secret-with-at-least-32-characters",
};
const smtp = {
  ...base,
  EMAIL_PROVIDER: "smtp",
  SMTP_HOST: "smtp.gmail.com",
  SMTP_PORT: "465",
  SMTP_USER: "sender@example.test",
  SMTP_PASSWORD: "synthetic-app-password",
  EMAIL_FROM: "TaskFlow <sender@example.test>",
};
const staging = {
  ...smtp,
  TASKFLOW_ENV: "stg",
  NODE_ENV: "production",
  TRUST_PROXY_HOPS: "1",
  DATABASE_URL: `postgresql://taskflow_stg:${"a".repeat(64)}@postgres:5432/taskflow_stg`,
  REDIS_URL: `redis://:${"b".repeat(64)}@redis:6379`,
  WEB_ORIGIN: "https://stg.taskflow.test",
  JWT_SECRET: "c".repeat(96),
  GOOGLE_CLIENT_ID: "synthetic.apps.googleusercontent.com",
  EMAIL_ALLOWED_RECIPIENTS: "owner@example.test",
};
afterEach(() => vi.restoreAllMocks());

it("keeps Resend as the default provider for existing configuration", () => {
  const env = parseEnv({
    ...base,
    RESEND_API_KEY: "synthetic-key",
    EMAIL_FROM: "qa@example.test",
  });
  expect(env.EMAIL_PROVIDER).toBe("resend");
  const mail = new EmailService(env);
  expect(mail.available()).toBe(true);
  expect(mail.idempotent()).toBe(true);
});

it("selects SMTP and accepts a complete Gmail configuration for STG without Resend", () => {
  const env = parseEnv(staging);
  expect(env.EMAIL_PROVIDER).toBe("smtp");
  expect(env.EMAIL_DAILY_LIMIT).toBe(400);
  const mail = new EmailService(env);
  expect(mail.available()).toBe(true);
  expect(mail.idempotent()).toBe(false);
  expect(() =>
    parseEnv({ ...staging, SMTP_PORT: "587", SMTP_SECURE: "false" }),
  ).not.toThrow();
});

it.each([
  [{ SMTP_HOST: "" }, "SMTP_HOST"],
  [{ SMTP_USER: "" }, "SMTP_USER"],
  [{ EMAIL_FROM: "" }, "EMAIL_FROM"],
  [{ SMTP_PASSWORD: "" }, "SMTP_PASSWORD"],
  [{ EMAIL_FROM: "TaskFlow <other@example.test>" }, "EMAIL_FROM"],
  [{ SMTP_PORT: "465", SMTP_SECURE: "false" }, "SMTP_SECURE"],
  [{ SMTP_PORT: "587", SMTP_SECURE: "true" }, "SMTP_SECURE"],
  [{ SMTP_ALLOWED_FROM: "a@b.test,bad" }, "SMTP_ALLOWED_FROM"],
  [{ RESEND_SANDBOX_ENABLED: "true" }, "RESEND_SANDBOX_ENABLED"],
])("rejects incomplete or unsafe SMTP configuration %#", (change, path) => {
  expect(() => parseEnv({ ...smtp, ...change })).toThrow(path);
});

it("bounds the SMTP budget the same way as deployment validation", () => {
  expect(
    parseEnv({
      ...smtp,
      EMAIL_DAILY_LIMIT: "100000",
      EMAIL_RATE_PER_MINUTE: "1000",
    }),
  ).toMatchObject({ EMAIL_DAILY_LIMIT: 100000, EMAIL_RATE_PER_MINUTE: 1000 });
  for (const change of [
    { EMAIL_DAILY_LIMIT: "100001" },
    { EMAIL_DAILY_LIMIT: "0" },
    { EMAIL_RATE_PER_MINUTE: "1001" },
    { EMAIL_RATE_PER_MINUTE: "0" },
  ])
    expect(() => parseEnv({ ...smtp, ...change })).toThrow(
      Object.keys(change)[0],
    );
});

it("accepts an explicitly allowed sender alias", () => {
  expect(
    parseEnv({
      ...smtp,
      EMAIL_FROM: "alias@example.test",
      SMTP_ALLOWED_FROM: "Alias@Example.test",
    }).EMAIL_FROM,
  ).toBe("alias@example.test");
});

it("lets the API role enqueue without receiving the SMTP password", () => {
  const env = parseEnv({ ...staging, SERVICE_ROLE: "api", SMTP_PASSWORD: "" });
  expect(env.SMTP_PASSWORD).toBeUndefined();
  expect(new EmailService(env).available()).toBe(true);
});

it("blocks real SMTP hosts in automated tests and plaintext outside local development", () => {
  expect(() => parseEnv({ ...smtp, NODE_ENV: "test" })).toThrow("SMTP_HOST");
  expect(
    parseEnv({
      ...smtp,
      NODE_ENV: "test",
      SMTP_HOST: "127.0.0.1",
      SMTP_PORT: "2525",
    }).SMTP_HOST,
  ).toBe("127.0.0.1");
  expect(
    smtpPlaintextAllowed({ NODE_ENV: "production", SMTP_HOST: "localhost" }),
  ).toBe(false);
  expect(
    smtpPlaintextAllowed({
      NODE_ENV: "development",
      SMTP_HOST: "smtp.gmail.com",
    }),
  ).toBe(false);
  expect(
    smtpPlaintextAllowed({ NODE_ENV: "development", SMTP_HOST: "localhost" }),
  ).toBe(true);
});

it("requires TLS with certificate validation for remote SMTP", () => {
  const options = (env: Record<string, string>) =>
    (
      new SmtpEmailTransport(parseEnv(env)) as unknown as {
        transporter: { options: Record<string, unknown> };
      }
    ).transporter.options;
  const implicit = options(smtp);
  expect(implicit).toMatchObject({
    secure: true,
    requireTLS: false,
    tls: { rejectUnauthorized: true },
  });
  expect(
    options({ ...smtp, SMTP_PORT: "587", SMTP_SECURE: "false" }),
  ).toMatchObject({ secure: false, requireTLS: true });
  expect(
    options({ ...smtp, SMTP_HOST: "localhost", SMTP_PORT: "1025" }),
  ).toMatchObject({ secure: false, requireTLS: false, ignoreTLS: true });
  expect(implicit.connectionTimeout).toBe(10000);
  expect(implicit.greetingTimeout).toBe(10000);
  expect(implicit.socketTimeout).toBe(20000);
  expect(implicit.logger).toBe(false);
});

it.each([
  [
    { code: "EAUTH", responseCode: 535, response: "535 5.7.8 Bad" },
    false,
    false,
  ],
  [
    { code: "EAUTH", responseCode: 454, response: "454 4.7.0 Try" },
    true,
    false,
  ],
  [
    { code: "EENVELOPE", responseCode: 550, response: "550 5.1.1 No" },
    false,
    false,
  ],
  [
    { code: "EENVELOPE", responseCode: 421, response: "421 4.7.0 Later" },
    true,
    false,
  ],
  [
    {
      code: "EMESSAGE",
      responseCode: 550,
      response: "550 5.4.5 Daily user sending limit exceeded",
    },
    true,
    false,
  ],
  [{ code: "ENOAUTH" }, false, false],
  [{ code: "ECONNECTION", originalCode: "ECONNREFUSED" }, true, false],
  [{ code: "EDNS" }, true, false],
  [{ code: "ETLS" }, true, false],
  [{ code: "ETIMEDOUT", timeoutType: "CONNECT_TIMEOUT" }, true, false],
  [{ code: "ETIMEDOUT", timeoutType: "SOCKET_TIMEOUT" }, false, true],
  [{ code: "ECONNECTION" }, false, true],
  [{ code: "ESOCKET", originalCode: "ECONNRESET" }, false, true],
  [new Error("unknown"), false, true],
])("classifies SMTP failure %#", (error, retryable, uncertain) => {
  const result = classifySmtpError(error);
  expect(result.retryable).toBe(retryable);
  expect(result.uncertain).toBe(uncertain);
});

it("uses jittered exponential backoff for ordinary 4xx replies", () => {
  const failure = classifySmtpError({
    responseCode: 451,
    response: "451 4.3.0 Temporary failure",
  });
  expect(failure.retryAfterMs).toBe(0);
  const error = new EmailDeliveryError(true, failure.retryAfterMs);
  const delays = [1, 2, 3, 4].map((attempt) => retryDelayMs(attempt, error));
  expect(new Set(delays).size).toBe(4);
  delays.forEach((delay, index) => {
    expect(delay).toBeGreaterThanOrEqual(1000 * 2 ** (index + 1) * 0.5);
    expect(delay).toBeLessThanOrEqual(1000 * 2 ** (index + 1));
  });
});

it("limits SMTP transport attempts per minute in the worker", async () => {
  const mail = new EmailService(
    parseEnv({ ...smtp, EMAIL_RATE_PER_MINUTE: "2" }),
  );
  vi.spyOn(SmtpEmailTransport.prototype, "send").mockRejectedValue(
    Object.assign(new Error("x"), { code: "EAUTH", responseCode: 535 }),
  );
  const message = { to: "a@example.test", subject: "s", text: "t", key: "k" };
  expect(mail.rateAvailable()).toBe(true);
  await mail.send(message).catch(() => undefined);
  await mail.send(message).catch(() => undefined);
  expect(mail.rateAvailable()).toBe(false);
  expect(mail.rateAvailable(Date.now() + 60001)).toBe(true);
});

it("waits an hour after a Gmail quota rejection", () => {
  expect(
    classifySmtpError({
      responseCode: 550,
      response: "550 5.4.5 Daily user sending limit exceeded",
    }).retryAfterMs,
  ).toBe(3600000);
});

it("maps SMTP errors to safe delivery errors without exposing provider text", async () => {
  const mail = new EmailService(parseEnv(smtp));
  const send = vi.spyOn(SmtpEmailTransport.prototype, "send");
  send.mockRejectedValueOnce(
    Object.assign(new Error("535 5.7.8 synthetic-app-password rejected"), {
      code: "EAUTH",
      responseCode: 535,
      response: "535 5.7.8 synthetic-app-password rejected",
    }),
  );
  const denied = await mail
    .send({ to: "a@example.test", subject: "s", text: "t", key: "k" })
    .catch((error: unknown) => error);
  expect(denied).toBeInstanceOf(EmailDeliveryError);
  expect((denied as EmailDeliveryError).retryable).toBe(false);
  expect(JSON.stringify(denied)).not.toContain("synthetic-app-password");
  expect(String((denied as Error).message)).not.toContain("synthetic");
  expect(deliveryError(denied)).toBe("Delivery denied");
  send.mockRejectedValueOnce(
    Object.assign(new Error("x"), { code: "ECONNECTION" }),
  );
  const uncertain = await mail
    .send({ to: "a@example.test", subject: "s", text: "t", key: "k" })
    .catch((error: unknown) => error);
  expect((uncertain as EmailDeliveryError).uncertain).toBe(true);
  expect(deliveryError(uncertain)).toBe("Delivery outcome unknown");
  send.mockResolvedValueOnce("smtp:abc");
  await expect(
    mail.send({ to: "a@example.test", subject: "s", text: "t", key: "k" }),
  ).resolves.toBe("smtp:abc");
});

it("restricts recipients before any transport is used", async () => {
  const mail = new EmailService(
    parseEnv({ ...smtp, EMAIL_ALLOWED_RECIPIENTS: "owner@example.test" }),
  );
  const send = vi
    .spyOn(SmtpEmailTransport.prototype, "send")
    .mockResolvedValue("smtp:x");
  await expect(
    mail.send({ to: "other@example.test", subject: "s", text: "t", key: "k" }),
  ).rejects.toMatchObject({ retryable: false });
  expect(send).not.toHaveBeenCalled();
  await expect(
    mail.send({ to: "Owner@example.test", subject: "s", text: "t", key: "k" }),
  ).resolves.toBe("smtp:x");
});

it("derives stable message ids that fit the provider id column", () => {
  const first = smtpMessageId("key-1", "TaskFlow <a@example.test>");
  expect(first).toEqual(smtpMessageId("key-1", "a@example.test"));
  expect(first.messageId).toMatch(/^<[a-f0-9]{40}@example\.test>$/);
  expect(first.providerId).toMatch(/^smtp:[a-f0-9]{40}$/);
  expect(first.providerId.length).toBeLessThanOrEqual(120);
  expect(smtpMessageId("key-2", "a@example.test").providerId).not.toBe(
    first.providerId,
  );
});

it("adds bounded jitter to exponential backoff and honours Retry-After", () => {
  vi.spyOn(Math, "random").mockReturnValue(0);
  expect(retryDelayMs(3, new Error())).toBe(4000);
  vi.spyOn(Math, "random").mockReturnValue(0.999999);
  expect(retryDelayMs(3, new Error())).toBeLessThanOrEqual(8000);
  expect(retryDelayMs(30, new Error())).toBeLessThanOrEqual(3600000);
  expect(retryDelayMs(1, new EmailDeliveryError(true, 3600000))).toBe(3600000);
});

it("escapes untrusted values in HTML", () => {
  expect(escapeHtml(`<a href="x">'&`)).toBe(
    "&lt;a href=&quot;x&quot;&gt;&#39;&amp;",
  );
  const html = renderEmailHtml(
    "en",
    "<script>",
    "x",
    "y",
    'https://app.test/?a="><img src=x>',
  );
  expect(html).not.toContain("<script>");
  expect(html).not.toContain('"><img');
});

it("renders every email type in Vietnamese and English with HTML and text", () => {
  const env = parseEnv(smtp);
  for (const locale of ["vi", "en"] as const)
    for (const kind of Object.keys(emailCopy[locale]) as Array<
      keyof (typeof emailCopy)["vi"]
    >) {
      const link = `${env.WEB_ORIGIN}/path?token=abc&x=1`;
      const mail = transactionalMail(
        env,
        kind,
        locale,
        "a@example.test",
        link,
        "k",
      );
      const [subject, description, action] = emailCopy[locale][kind];
      expect(mail.template).toBeUndefined();
      expect(mail.text).toBe(`${description}\n${link}`);
      expect(mail.html).toContain(`<html lang="${locale}">`);
      expect(mail.html).toContain(escapeHtml(subject));
      expect(mail.html).toContain(escapeHtml(description));
      expect(mail.html).toContain(escapeHtml(action));
      expect(mail.html).toContain(
        'href="http://localhost:3000/path?token=abc&amp;x=1"',
      );
    }
  expect(() =>
    transactionalMail(
      env,
      "welcome",
      "vi",
      "a@example.test",
      "https://evil.test/",
      "k",
    ),
  ).toThrow("Invalid email link");
});

it("ignores signed Resend events that name an SMTP provider id", async () => {
  const { createHmac } = await import("node:crypto");
  const { ResendWebhookController } = await import(
    "../src/email-webhook.controller"
  );
  const secret = Buffer.from("synthetic-webhook-signature-test-key").toString(
    "base64",
  );
  const db = {
    emailWebhookEvent: { findUnique: vi.fn() },
    $transaction: vi.fn(),
  };
  const controller = new ResendWebhookController(
    db as never,
    parseEnv({
      ...base,
      RESEND_API_KEY: "synthetic-key",
      EMAIL_FROM: "qa@example.test",
      RESEND_WEBHOOK_SECRET: `whsec_${secret}`,
    }),
  );
  const body = Buffer.from(
    JSON.stringify({
      type: "email.delivered",
      created_at: new Date().toISOString(),
      data: { email_id: "smtp:" + "a".repeat(40) },
    }),
  );
  const id = "msg_synthetic_smtp_collision";
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac("sha256", Buffer.from(secret, "base64"))
    .update(`${id}.${timestamp}.${body.toString()}`)
    .digest("base64");
  const headers: Record<string, string> = {
    "svix-id": id,
    "svix-timestamp": timestamp,
    "svix-signature": `v1,${signature}`,
  };
  await expect(
    controller.receive({
      body,
      get: (name: string) => headers[name],
    } as never),
  ).resolves.toBeUndefined();
  expect(db.$transaction).not.toHaveBeenCalled();
});
