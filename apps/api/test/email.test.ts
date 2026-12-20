import { afterEach, expect, it, vi } from "vitest";
import { createHmac } from "node:crypto";
import type { Request } from "express";
import { ResendWebhookController } from "../src/email-webhook.controller";
import { PrismaService } from "../src/prisma.service";
import { EmailService, retryAfterMs } from "../src/email.service";
import { openEmail, sealEmail } from "../src/email-payload";
import {
  emailCopy,
  emailLocale,
  transactionalMail,
} from "../src/email-templates";
import { parseEnv, senderMailbox } from "../src/config";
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
const staging = {
  ...base,
  TASKFLOW_ENV: "stg",
  NODE_ENV: "production",
  TRUST_PROXY_HOPS: "1",
  DATABASE_URL: `postgresql://taskflow_stg:${"a".repeat(64)}@postgres:5432/taskflow_stg?connection_limit=5`,
  REDIS_URL: `redis://:${"b".repeat(64)}@redis:6379`,
  WEB_ORIGIN: "https://stg.taskflow.test",
  JWT_SECRET: "c".repeat(96),
  GOOGLE_CLIENT_ID: "synthetic.apps.googleusercontent.com",
  EMAIL_FROM: "TaskFlow Sandbox <ONBOARDING@RESEND.DEV>",
  RESEND_WEBHOOK_SECRET: "whsec_c3ludGhldGlj",
  RESEND_TEMPLATE_PREFIX: "taskflow-stg",
  RESEND_SANDBOX_ENABLED: "true",
  RESEND_SANDBOX_RECIPIENTS: "owner@custom.test,QA@CUSTOM.test",
  EMAIL_ALLOWED_RECIPIENTS: "owner@custom.test,QA@CUSTOM.test",
};
it.each([
  "qa@custom.test",
  "TaskFlow QA <qa@CUSTOM.test>",
  '"TaskFlow QA" <qa@custom.test>',
  '"QA, Team" <qa@custom.test>',
])("parses one custom sender mailbox: %s", (EMAIL_FROM) => {
  expect(senderMailbox(EMAIL_FROM)).toBe("qa@custom.test");
  expect(parseEnv({ ...base, EMAIL_FROM }).EMAIL_FROM).toBe(EMAIL_FROM);
});
it.each([
  "bad",
  "a@@custom.test",
  ".a@custom.test",
  "a..b@custom.test",
  "a@-custom.test",
  "a@custom",
  "Name <a@custom.test",
  "<a@custom.test>",
  "a@custom.test,b@custom.test",
  "Name <a@custom.test>, Other <b@custom.test>",
  "a@custom.test\r\nBcc: b@custom.test",
  "Name\0 <a@custom.test>",
  "Name <a@custom.test> trailing",
  "a@custom.test\n",
  '" " <a@custom.test>',
  " " + " <a@custom.test>",
  `${"a".repeat(65)}@custom.test`,
])("rejects malformed or injected senders: %j", (EMAIL_FROM) => {
  expect(senderMailbox(EMAIL_FROM)).toBeUndefined();
  expect(() => parseEnv({ ...base, EMAIL_FROM })).toThrow();
});
it("requires explicit STG sandbox configuration and preserves deployment secrets and webhook checks", () => {
  expect(parseEnv(staging).RESEND_SANDBOX_RECIPIENTS).toEqual([
    "owner@custom.test",
    "qa@custom.test",
  ]);
  expect(parseEnv({ ...base }).RESEND_SANDBOX_ENABLED).toBe(false);
  for (const overrides of [
    { RESEND_SANDBOX_ENABLED: undefined },
    { RESEND_SANDBOX_ENABLED: "TRUE" },
    { RESEND_SANDBOX_RECIPIENTS: "" },
    { RESEND_SANDBOX_RECIPIENTS: "*" },
    { RESEND_SANDBOX_RECIPIENTS: "QA <qa@custom.test>" },
    { RESEND_SANDBOX_RECIPIENTS: "qa@custom.test," },
    { RESEND_SANDBOX_RECIPIENTS: "qa@custom.test\n" },
    { EMAIL_FROM: "other@resend.dev" },
    { EMAIL_FROM: "qa@custom.test" },
    { TASKFLOW_ENV: "dev" },
    { TASKFLOW_ENV: undefined },
    { JWT_SECRET: "weak" },
    { RESEND_WEBHOOK_SECRET: "" },
    { RESEND_WEBHOOK_SECRET: "not-a-webhook-secret" },
    { REDIS_URL: "redis://redis:6379" },
    {
      DATABASE_URL: "postgresql://taskflow_stg:weak@postgres:5432/taskflow_stg",
    },
  ])
    expect(() => parseEnv({ ...staging, ...overrides })).toThrow();
  expect(() =>
    parseEnv({ ...base, RESEND_SANDBOX_RECIPIENTS: "qa@custom.test" }),
  ).toThrow();
  for (const EMAIL_FROM_NAME of [
    "Other <a@custom.test>",
    "a@custom.test, Team",
    "Bad\0Sender",
    "Bad\nSender",
  ])
    expect(() => parseEnv({ ...base, EMAIL_FROM_NAME })).toThrow();
});
it.each([
  "onboarding@resend.dev",
  "TaskFlow <onboarding@resend.dev>",
  "TaskFlow <ONBOARDING@RESEND.DEV>",
])("rejects sandbox sender without opt-in and in PROD: %s", (EMAIL_FROM) => {
  expect(() =>
    parseEnv({
      ...staging,
      EMAIL_FROM,
      RESEND_SANDBOX_ENABLED: "false",
      RESEND_SANDBOX_RECIPIENTS: "",
    }),
  ).toThrow();
  const prod = {
    ...staging,
    TASKFLOW_ENV: "prod",
    EMAIL_FROM,
    DATABASE_URL: staging.DATABASE_URL.replaceAll(
      "taskflow_stg",
      "taskflow_prod",
    ),
    RESEND_TEMPLATE_PREFIX: "taskflow-prod",
  };
  expect(() => parseEnv(prod)).toThrow();
  expect(() =>
    parseEnv({
      ...prod,
      RESEND_SANDBOX_ENABLED: "false",
      RESEND_SANDBOX_RECIPIENTS: "",
    }),
  ).toThrow();
  expect(() => parseEnv({ ...prod, EMAIL_FROM: "qa@custom.test" })).toThrow();
  expect(
    parseEnv({
      ...prod,
      EMAIL_FROM: "QA <qa@CUSTOM.test>",
      RESEND_SANDBOX_ENABLED: "false",
      RESEND_SANDBOX_RECIPIENTS: "",
    }).TASKFLOW_ENV,
  ).toBe("prod");
});
it("restricts sandbox recipients before transport and preserves provider-side denials", async () => {
  const transport = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(JSON.stringify({ id: "provider-id" })))
    .mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          name: "validation_error",
          statusCode: 403,
          message: "sandbox restriction",
        }),
        { status: 403 },
      ),
    );
  vi.stubGlobal("fetch", transport);
  const service = new EmailService(parseEnv(staging));
  const mail = {
    to: "outsider@custom.test",
    subject: "QA",
    text: "Synthetic",
    key: "sandbox-test",
  };
  for (const to of [
    mail.to,
    "qa@custom.test.evil",
    "owner+alias@custom.test",
    "owner@custom.test,qa@custom.test",
    "owner@custom.test\n",
  ])
    await expect(service.send({ ...mail, to })).rejects.toMatchObject({
      retryable: false,
    });
  expect(transport).not.toHaveBeenCalled();
  await expect(service.send({ ...mail, to: "QA@CUSTOM.test" })).resolves.toBe(
    "provider-id",
  );
  const payload = JSON.parse(
    transport.mock.calls[0]![1]!.body as string,
  ) as Record<string, unknown>;
  expect(payload.from).toBe(staging.EMAIL_FROM);
  expect(payload.to).toEqual(["QA@CUSTOM.test"]);
  await expect(
    service.send({ ...mail, to: "owner@custom.test" }),
  ).rejects.toMatchObject({ retryable: false });
  expect(transport).toHaveBeenCalledTimes(2);
});
it("sends display-name custom senders without double wrapping", async () => {
  const transport = vi
    .fn<typeof fetch>()
    .mockResolvedValue(new Response(JSON.stringify({ id: "provider-id" })));
  vi.stubGlobal("fetch", transport);
  await new EmailService(
    parseEnv({ ...base, EMAIL_FROM: "QA Team <qa@custom.test>" }),
  ).send({
    to: "recipient@custom.test",
    subject: "QA",
    text: "Synthetic",
    key: "display-test",
  });
  expect(JSON.parse(transport.mock.calls[0]![1]!.body as string)).toMatchObject(
    { from: "QA Team <qa@custom.test>" },
  );
});
it("preserves real webhook signature checks in STG sandbox mode", async () => {
  const secret = Buffer.from("synthetic-webhook-signature-test-key").toString(
    "base64",
  );
  const controller = new ResendWebhookController(
    {} as PrismaService,
    parseEnv({ ...staging, RESEND_WEBHOOK_SECRET: `whsec_${secret}` }),
  );
  const body = Buffer.from(JSON.stringify({ type: "unhandled.test.event" }));
  const id = "msg_synthetic_sandbox_test";
  const request = (age: number, corrupt = false) => {
    const timestamp = String(Math.floor(Date.now() / 1000) - age);
    const signature = createHmac("sha256", Buffer.from(secret, "base64"))
      .update(`${id}.${timestamp}.${body.toString()}`)
      .digest("base64");
    const headers: Record<string, string> = {
      "svix-id": id,
      "svix-timestamp": timestamp,
      "svix-signature": `v1,${corrupt ? "invalid" : signature}`,
    };
    return { body, get: (name: string) => headers[name] } as unknown as Request;
  };
  await expect(controller.receive(request(0))).resolves.toBeUndefined();
  await expect(controller.receive(request(0, true))).rejects.toThrow(
    "Invalid webhook",
  );
  await expect(controller.receive(request(3600))).rejects.toThrow(
    "Invalid webhook",
  );
  const missing = { body, get: () => undefined } as unknown as Request;
  await expect(controller.receive(missing)).rejects.toThrow("Invalid webhook");
});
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

it("rejects email invitations with 503 before persisting when the provider is unavailable", async () => {
  const { WorkspaceService } = await import("../src/workspace.service");
  type Dependencies = ConstructorParameters<typeof WorkspaceService>;
  const tx = {};
  const db = {
    $transaction: vi.fn(async (run: (value: typeof tx) => Promise<unknown>) =>
      run(tx),
    ),
  };
  const policy = {
    lockWorkspace: vi.fn().mockResolvedValue(undefined),
    workspace: vi.fn().mockResolvedValue({ role: "OWNER" }),
    memberChange: vi.fn(),
  };
  const mail = { available: vi.fn().mockReturnValue(false) };
  const enqueue = vi.fn();
  const service = new WorkspaceService(
    db as unknown as Dependencies[0],
    policy as unknown as Dependencies[1],
    mail as unknown as Dependencies[2],
    { enqueue } as unknown as Dependencies[3],
    parseEnv(base),
  );
  await expect(
    service.invite("workspace", "owner", {
      email: "invitee@example.test",
      role: "MEMBER",
      delivery: "EMAIL",
    }),
  ).rejects.toMatchObject({
    status: 503,
    message: "Email provider unavailable",
  });
  expect(policy.lockWorkspace).toHaveBeenCalledWith(tx, "workspace");
  expect(policy.workspace).toHaveBeenCalledWith(tx, "workspace", "owner");
  expect(policy.memberChange).toHaveBeenCalledWith("OWNER", "MEMBER", "MEMBER");
  expect(enqueue).not.toHaveBeenCalled();
});
