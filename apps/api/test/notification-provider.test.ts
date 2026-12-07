import { afterEach, describe, expect, it, vi } from "vitest";
import { parseEnv } from "../src/config";
afterEach(() => vi.unstubAllGlobals());
import { EmailService } from "../src/email.service";
import {
  EmailNotificationProvider,
  ZaloNotificationProvider,
} from "../src/notification-provider";

describe("notification provider contracts", () => {
  it("passes a stable idempotency key to the mocked email transport", async () => {
    const send = vi.fn(async () => "provider-id");
    const provider = new EmailNotificationProvider({
      available: () => true,
      send,
    } as unknown as EmailService);
    expect(provider.available()).toBe(true);
    expect(
      await provider.send({
        to: "recipient@example.test",
        link: "https://example.test/workspaces/one",
        key: "event-1",
      }),
    ).toBe("provider-id");
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ to: "recipient@example.test", key: "event-1" }),
    );
  });
  it("keeps Zalo unavailable without approved consent and account linking", async () => {
    const provider = new ZaloNotificationProvider();
    expect(provider.available()).toBe(false);
    await expect(
      provider.send({
        to: "unlinked",
        templateData: {},
      }),
    ).rejects.toThrow();
  });
});

describe("official ZBS UID transport contract", () => {
  const config = {
    accessToken: "synthetic-access-token",
    templateId: "433555",
    approved: true,
  };
  const message = {
    to: "3485904339058348590",
    templateData: { customer: "Synthetic QA", amount: 100 },
  };
  it("uses approved template parameters and validates acknowledgment recipient", async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          error: 0,
          data: { message_id: "ack-1", user_id: message.to },
        }),
      ),
    );
    const provider = new ZaloNotificationProvider(config, transport);
    expect(provider.available()).toBe(true);
    expect(await provider.send(message)).toBe("ack-1");
    expect(transport).toHaveBeenCalledWith(
      "https://openapi.zalo.me/v3.0/oa/message/template",
      expect.objectContaining({
        method: "POST",
        headers: {
          access_token: config.accessToken,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          user_id: message.to,
          template_id: config.templateId,
          template_data: message.templateData,
        }),
      }),
    );
  });
  it.each([
    { status: 429, body: {} },
    { status: 200, body: { error: -201, message: "secret provider detail" } },
    {
      status: 200,
      body: { error: 0, data: { message_id: "ack", user_id: "another-user" } },
    },
    { status: 200, body: { error: 0 } },
  ])(
    "rejects failed or malformed acknowledgment without leaking provider details",
    async ({ status, body }) => {
      const provider = new ZaloNotificationProvider(
        config,
        vi
          .fn<typeof fetch>()
          .mockResolvedValue(new Response(JSON.stringify(body), { status })),
      );
      await expect(provider.send(message)).rejects.toThrow(
        "Zalo provider unavailable",
      );
    },
  );
  it("does not call transport without approval or for invalid input", async () => {
    const transport = vi.fn<typeof fetch>();
    await expect(
      new ZaloNotificationProvider(
        { ...config, approved: false },
        transport,
      ).send(message),
    ).rejects.toThrow();
    await expect(
      new ZaloNotificationProvider(config, transport).send({
        ...message,
        to: "invalid",
      }),
    ).rejects.toThrow();
    expect(transport).not.toHaveBeenCalled();
  });
  it("bounds transport duration and redacts network errors", async () => {
    const transport = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new Error("token-secret"));
    await expect(
      new ZaloNotificationProvider(config, transport).send(message),
    ).rejects.toThrow("Zalo provider unavailable");
    expect(transport.mock.calls[0]![1]?.signal).toBeInstanceOf(AbortSignal);
  });
});

describe("email transport", () => {
  const base = {
    WEB_ORIGIN: "http://localhost:3000",
    DATABASE_URL: "postgresql://localhost/test",
    REDIS_URL: "redis://localhost",
    JWT_SECRET: "synthetic-secret-at-least-32-characters",
  };
  const mail = {
    to: "synthetic@example.test",
    subject: "QA",
    text: "Synthetic",
    key: "stable-key",
  };
  it("requires a complete provider configuration", () => {
    expect(() =>
      parseEnv({ ...base, RESEND_API_KEY: "synthetic-key" }),
    ).toThrow();
    expect(() =>
      parseEnv({ ...base, EMAIL_FROM: "qa@example.test" }),
    ).toThrow();
  });
  it("sends a stable key and expected payload", async () => {
    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(JSON.stringify({ id: "mail-1" })));
    vi.stubGlobal("fetch", transport);
    const email = new EmailService(
      parseEnv({
        ...base,
        RESEND_API_KEY: "synthetic-key",
        EMAIL_FROM: "qa@example.test",
      }),
    );
    expect(await email.send(mail)).toBe("mail-1");
    expect(transport.mock.calls[0]![0]).toBe("https://api.resend.com/emails");
    const options = transport.mock.calls[0]![1]!;
    expect(new Headers(options.headers).get("Idempotency-Key")).toBe(
      "stable-key",
    );
    expect(JSON.parse(options.body as string)).toEqual({
      from: "TaskFlow <qa@example.test>",
      to: [mail.to],
      subject: mail.subject,
      text: mail.text,
    });
    expect(options.signal).toBeInstanceOf(AbortSignal);
  });
  it.each([429, 500, 401, 200])(
    "redacts failed/malformed transport response %s",
    async (status) => {
      vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>().mockResolvedValue(
          new Response(
            JSON.stringify({
              name: "application_error",
              statusCode: status,
              message: "secret",
            }),
            { status },
          ),
        ),
      );
      const email = new EmailService(
        parseEnv({
          ...base,
          RESEND_API_KEY: "synthetic-key",
          EMAIL_FROM: "qa@example.test",
        }),
      );
      const result = email.send(mail);
      await expect(result).rejects.toThrow("Email provider unavailable");
      await expect(result).rejects.toMatchObject({ retryable: status !== 401 });
    },
  );
});
