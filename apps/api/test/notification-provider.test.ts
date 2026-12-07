import { afterEach, describe, expect, it, vi } from "vitest";
import { parseEnv } from "../src/config";
afterEach(() => vi.unstubAllGlobals());
import { EmailService } from "../src/email.service";
import { EmailNotificationProvider } from "../src/notification-provider";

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
