import "reflect-metadata";
import { afterEach, expect, it, vi } from "vitest";
import { parseEnv } from "../src/config";
import { EmailService } from "../src/email.service";
import { EmailOutboxService } from "../src/email-outbox.service";
import { EmailNotificationProvider } from "../src/notification-provider";
import { sealEmail } from "../src/email-payload";
import { SmtpEmailTransport } from "../src/smtp-email";

const mail = {
  to: "owner@example.test",
  subject: "QA",
  text: "Synthetic",
  key: "sandbox-test",
};
function environment(
  provider: "smtp" | "resend",
  role: "api" | "worker",
  recipients: string,
  target: "stg" | "prod" = "stg",
  allowAll = "false",
  overrides: Record<string, string> = {},
) {
  return parseEnv({
    NODE_ENV: "production",
    SERVICE_ROLE: role,
    TASKFLOW_ENV: target,
    WEB_ORIGIN: `https://${target}.taskflow.test`,
    TRUST_PROXY_HOPS: "1",
    DATABASE_URL: `postgresql://taskflow_${target}:${"a".repeat(64)}@postgres:5432/taskflow_${target}`,
    REDIS_URL: `redis://:${"b".repeat(64)}@redis:6379`,
    JWT_SECRET: "c".repeat(96),
    GOOGLE_CLIENT_ID: "synthetic.apps.googleusercontent.com",
    EMAIL_PROVIDER: provider,
    SMTP_HOST: "smtp.gmail.com",
    SMTP_PORT: "465",
    SMTP_USER: "sender@example.test",
    SMTP_PASSWORD: role === "api" ? "" : "synthetic-app-password",
    EMAIL_FROM: "sender@example.test",
    RESEND_API_KEY: "re_synthetic_only",
    RESEND_WEBHOOK_SECRET: "whsec_c3ludGhldGlj",
    RESEND_TEMPLATE_PREFIX: `taskflow-${target}`,
    EMAIL_ALLOWED_RECIPIENTS: recipients,
    EMAIL_ALLOW_ALL_RECIPIENTS: allowAll,
    ...overrides,
  });
}
function transports() {
  const smtp = vi
    .spyOn(SmtpEmailTransport.prototype, "send")
    .mockResolvedValue("smtp:synthetic");
  const resend = vi
    .fn<typeof fetch>()
    .mockImplementation(
      async () => new Response(JSON.stringify({ id: "synthetic" })),
    );
  vi.stubGlobal("fetch", resend);
  return { smtp, resend };
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

for (const provider of ["smtp", "resend"] as const) {
  for (const role of ["api", "worker"] as const) {
    it(`blocks every STG recipient with an empty allowlist: ${provider}/${role}`, async () => {
      const transport = transports();
      const service = new EmailService(environment(provider, role, ""));
      expect(service.available()).toBe(false);
      expect(service.recipientAllowed(mail.to)).toBe(false);
      await expect(service.send(mail)).rejects.toMatchObject({
        retryable: false,
      });
      expect(transport.smtp).not.toHaveBeenCalled();
      expect(transport.resend).not.toHaveBeenCalled();
    });
    it(`uses exact case-insensitive STG recipients before transport: ${provider}/${role}`, async () => {
      const transport = transports();
      const env = environment(provider, role, "OWNER@example.test");
      const service = new EmailService(env);
      expect(service.available()).toBe(true);
      for (const to of [
        "outsider@example.test",
        "owner+alias@example.test",
        "owner@example.test.evil",
        "owner@example.test,outsider@example.test",
        "owner@example.test\n",
      ])
        await expect(service.send({ ...mail, to })).rejects.toMatchObject({
          retryable: false,
        });
      expect(transport.smtp).not.toHaveBeenCalled();
      expect(transport.resend).not.toHaveBeenCalled();
      if (provider === "smtp" && role === "api") {
        expect(env.SMTP_PASSWORD).toBeUndefined();
        return; // The API enqueues allowed mail; it has no SMTP credentials.
      }
      await expect(
        service.send({ ...mail, to: "Owner@example.test" }),
      ).resolves.toBe(provider === "smtp" ? "smtp:synthetic" : "synthetic");
      expect(
        provider === "smtp" ? transport.smtp : transport.resend,
      ).toHaveBeenCalledOnce();
    });
  }
  it(`preserves Production email delivery with an empty allowlist: ${provider}`, async () => {
    transports();
    const service = new EmailService(
      environment(provider, "worker", "", "prod"),
    );
    expect(service.available()).toBe(true);
    await expect(service.send(mail)).resolves.toBe(
      provider === "smtp" ? "smtp:synthetic" : "synthetic",
    );
  });
  it(`enforces the application sandbox in notification delivery: ${provider}`, async () => {
    const transport = transports();
    const env = environment(provider, "worker", "owner@example.test");
    const service = new EmailNotificationProvider(new EmailService(env), env);
    await expect(
      service.send({
        to: "outsider@example.test",
        key: "notification",
        link: `${env.WEB_ORIGIN}/workspaces/one`,
      }),
    ).rejects.toMatchObject({ retryable: false });
    expect(transport.smtp).not.toHaveBeenCalled();
    expect(transport.resend).not.toHaveBeenCalled();
  });
  it(`blocks API enqueue before writing payloads and allows only listed mail: ${provider}`, async () => {
    for (const recipients of ["", "owner@example.test"]) {
      const env = environment(provider, "api", recipients);
      const tx = { emailOutbox: { createMany: vi.fn() } };
      const service = new EmailOutboxService(
        {} as never,
        new EmailService(env),
        {} as never,
        env,
      );
      await service.enqueue(tx as never, {
        ...mail,
        to: "outsider@example.test",
      });
      expect(tx.emailOutbox.createMany).not.toHaveBeenCalled();
      await service.enqueue(tx as never, mail);
      expect(tx.emailOutbox.createMany).toHaveBeenCalledTimes(
        recipients ? 1 : 0,
      );
    }
  });
}

it("rechecks a previously queued SMTP recipient in the worker and permanently denies it", async () => {
  const transport = transports();
  const env = environment("smtp", "worker", "owner@example.test");
  const queued = { ...mail, to: "outsider@example.test" };
  const claimed = {
    id: "synthetic-outbox",
    payload: sealEmail(queued, env.JWT_SECRET),
    claimedAt: new Date(),
    firstAttemptAt: null,
    attempts: 1,
    expiresAt: new Date(Date.now() + 3600000),
  };
  const tx = {
    $executeRaw: vi.fn().mockResolvedValue(0),
    $queryRaw: vi
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ day: 0 }])
      .mockResolvedValueOnce([{ id: claimed.id }]),
    emailOutbox: {
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      findUniqueOrThrow: vi.fn().mockResolvedValue(claimed),
      update: vi.fn().mockResolvedValue(claimed),
    },
  };
  const db = {
    $transaction: vi.fn(async (run: (transaction: typeof tx) => unknown) =>
      run(tx),
    ),
  };
  await new EmailOutboxService(
    db as never,
    new EmailService(env),
    {} as never,
    env,
  ).deliver();
  expect(tx.emailOutbox.updateMany).toHaveBeenLastCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({
        id: claimed.id,
        status: "SENDING",
        claimedAt: claimed.claimedAt,
      }),
      data: expect.objectContaining({
        status: "FAILED",
        payload: null,
        lastError: "Delivery denied",
      }),
    }),
  );
  expect(transport.smtp).not.toHaveBeenCalled();
  expect(transport.resend).not.toHaveBeenCalled();
});

it("preserves Production enqueue behavior for existing recipient restrictions", async () => {
  const env = environment("smtp", "api", "owner@example.test", "prod");
  const tx = { emailOutbox: { createMany: vi.fn() } };
  const service = new EmailOutboxService(
    {} as never,
    new EmailService(env),
    {} as never,
    env,
  );
  await service.enqueue(tx as never, { ...mail, to: "outsider@example.test" });
  expect(tx.emailOutbox.createMany).toHaveBeenCalledOnce();
});

for (const provider of ["smtp", "resend"] as const) {
  it(`delivers to arbitrary valid STG recipients with explicit unrestricted delivery: ${provider}`, async () => {
    const transport = transports();
    const env = environment(provider, "worker", "", "stg", "true");
    const service = new EmailService(env);
    expect(service.available()).toBe(true);
    for (const to of ["new-user@example.test", "person+tag@another.test"]) {
      expect(service.recipientAllowed(to)).toBe(true);
      await expect(service.send({ ...mail, to })).resolves.toBe(
        provider === "smtp" ? "smtp:synthetic" : "synthetic",
      );
    }
    expect(
      provider === "smtp" ? transport.smtp : transport.resend,
    ).toHaveBeenCalledTimes(2);
    for (const to of [
      "invalid",
      "one@example.test,two@example.test",
      "one@example.test\n",
    ]) {
      await expect(service.send({ ...mail, to })).rejects.toMatchObject({
        retryable: false,
      });
    }
    expect(
      provider === "smtp" ? transport.smtp : transport.resend,
    ).toHaveBeenCalledTimes(2);
  });
  it(`enqueues arbitrary valid STG recipients without a fixed list: ${provider}`, async () => {
    const env = environment(provider, "api", "", "stg", "true");
    const tx = { emailOutbox: { createMany: vi.fn() } };
    const service = new EmailOutboxService(
      {} as never,
      new EmailService(env),
      {} as never,
      env,
    );
    await service.enqueue(tx as never, {
      ...mail,
      to: "new-user@another.test",
    });
    expect(tx.emailOutbox.createMany).toHaveBeenCalledOnce();
    if (provider === "smtp") expect(env.SMTP_PASSWORD).toBeUndefined();
  });
}

it("rejects ambiguous or invalid unrestricted email configuration", () => {
  expect(() =>
    environment("smtp", "worker", "owner@example.test", "stg", "true"),
  ).toThrow();
  expect(() => environment("smtp", "worker", "", "stg", "TRUE")).toThrow();
  expect(() => environment("smtp", "worker", "", "stg", "*")).toThrow();
});

it("rejects unrestricted delivery while the Resend sandbox is enabled", () => {
  expect(() =>
    environment("resend", "worker", "", "stg", "true", {
      RESEND_SANDBOX_ENABLED: "true",
      RESEND_SANDBOX_RECIPIENTS: "owner@example.test",
      EMAIL_FROM: "onboarding@resend.dev",
    }),
  ).toThrow();
});
