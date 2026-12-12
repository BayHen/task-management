import "reflect-metadata";
import { JwtService } from "@nestjs/jwt";
import type { ExecutionContext } from "@nestjs/common";
import { AccessGuard } from "../src/guards";
import { PrismaService } from "../src/prisma.service";
import { describe, it, expect } from "vitest";
import { parseEnv } from "../src/config";
import {
  credentials,
  registration,
  hashToken,
  newToken,
} from "../src/security";
describe("security boundaries", () => {
  it("rejects short passwords and unknown input fields", () => {
    expect(
      credentials.safeParse({ email: "a@example.com", password: "short" })
        .success,
    ).toBe(false);
    expect(
      credentials.safeParse({
        email: "a@example.com",
        password: "long-password-123",
        role: "OWNER",
      }).success,
    ).toBe(false);
  });
  it("normalizes email and validates registration fields", () => {
    expect(
      credentials.parse({
        email: "UPPER@example.com",
        password: "long-password-123",
      }).email,
    ).toBe("upper@example.com");
    expect(
      registration.safeParse({
        email: "a@example.com",
        password: "long-password-123",
        name: " ",
        workspaceName: "x",
      }).success,
    ).toBe(false);
  });
  it("issues high entropy opaque tokens and stores deterministic hashes", () => {
    const a = newToken();
    expect(a.length).toBe(64);
    expect(a).not.toBe(newToken());
    expect(hashToken(a)).toHaveLength(64);
    expect(hashToken(a)).toBe(hashToken(a));
  });
  it("rejects an invalid service URL or port", () => {
    expect(() =>
      parseEnv({
        DATABASE_URL: "sqlite://test",
        REDIS_URL: "not-a-url",
        WEB_ORIGIN: "http://localhost:3000",
        JWT_SECRET: "x".repeat(48),
        PORT: "70000",
      }),
    ).toThrow();
  });
  it("fails closed for missing or placeholder secrets", () => {
    expect(() => parseEnv({})).toThrow();
    expect(() =>
      parseEnv({
        DATABASE_URL: "postgresql://localhost/test",
        REDIS_URL: "redis://localhost",
        WEB_ORIGIN: "http://localhost:3000",
        JWT_SECRET: "replace-with-a-random-secret-at-least-32-characters",
      }),
    ).toThrow();
  });
});

describe("deployment environment validation", () => {
  it("isolates VPS database identities, queue configuration and provider settings", () => {
    const deployed = {
      TASKFLOW_ENV: "stg",
      NODE_ENV: "production",
      TRUST_PROXY_HOPS: "1",
      DATABASE_URL: `postgresql://taskflow_stg:${"a".repeat(64)}@postgres:5432/taskflow_stg?connection_limit=5`,
      REDIS_URL: `redis://:${"b".repeat(64)}@redis:6379`,
      WEB_ORIGIN: "https://stg.taskflow.test",
      JWT_SECRET: "c".repeat(96),
      GOOGLE_CLIENT_ID: "synthetic.apps.googleusercontent.com",
      RESEND_API_KEY: "re_synthetic_test_only",
      EMAIL_FROM: "test@taskflow.test",
      RESEND_WEBHOOK_SECRET: "whsec_c3ludGhldGlj",
      RESEND_TEMPLATE_PREFIX: "taskflow-stg",
    };
    expect(parseEnv(deployed).TASKFLOW_ENV).toBe("stg");
    for (const overrides of [
      { TASKFLOW_ENV: "prod" },
      { NODE_ENV: "development" },
      { REDIS_URL: "redis://redis:6379" },
      { GOOGLE_CLIENT_ID: "" },
      { RESEND_TEMPLATE_PREFIX: "taskflow-prod" },
    ])
      expect(() => parseEnv({ ...deployed, ...overrides })).toThrow();
  });
  const valid = {
    DATABASE_URL: "postgresql://localhost/taskflow_test",
    REDIS_URL: "redis://localhost:6379",
    WEB_ORIGIN: "http://localhost:3000",
    JWT_SECRET: "random-test-secret-with-at-least-48-characters-123",
  };
  it("rejects URL protocols, paths and credentials masquerading as a web origin", () => {
    for (const WEB_ORIGIN of [
      "ftp://localhost",
      "https://example.com/path",
      "https://user:pass@example.com",
      "https://example.com/",
    ])
      expect(() => parseEnv({ ...valid, WEB_ORIGIN })).toThrow();
    expect(() =>
      parseEnv({ ...valid, REDIS_URL: "https://example.com" }),
    ).toThrow();
  });
  it("requires HTTPS and an independent secret in production", () => {
    expect(() => parseEnv({ ...valid, NODE_ENV: "production" })).toThrow();
    expect(() =>
      parseEnv({
        ...valid,
        NODE_ENV: "production",
        WEB_ORIGIN: "https://app.example.com",
        JWT_SECRET: "ci-only-secret-with-at-least-32-characters",
      }),
    ).toThrow();
    expect(
      parseEnv({
        ...valid,
        NODE_ENV: "production",
        WEB_ORIGIN: "https://app.example.com",
      }).NODE_ENV,
    ).toBe("production");
  });
});

describe("access guard error boundaries", () => {
  const env = parseEnv({
    DATABASE_URL: "postgresql://localhost/review_test",
    REDIS_URL: "redis://localhost",
    WEB_ORIGIN: "http://localhost:3000",
    JWT_SECRET: "guard-test-secret-with-at-least-48-characters-123",
  });
  const context = (token: string) =>
    ({
      switchToHttp: () => ({
        getRequest: () => ({ headers: { authorization: "Bearer " + token } }),
      }),
    }) as unknown as ExecutionContext;
  it("does not turn a database outage into a credential failure", async () => {
    const failure = new Error("Simulated infrastructure outage");
    const db = {
      session: {
        findUnique: async () => {
          throw failure;
        },
      },
    } as unknown as PrismaService;
    const jwt = new JwtService();
    const token = await jwt.signAsync(
      { sub: "user", sid: "11111111-1111-4111-8111-111111111111" },
      {
        secret: env.JWT_SECRET,
        issuer: "taskflow-api",
        audience: "taskflow-web",
        expiresIn: 60,
      },
    );
    await expect(
      new AccessGuard(jwt, db, env).canActivate(context(token)),
    ).rejects.toBe(failure);
  });
  it("rejects an invalid signature before accessing the database", async () => {
    const db = {
      session: {
        findUnique: async () => {
          throw new Error("Must not query");
        },
      },
    } as unknown as PrismaService;
    await expect(
      new AccessGuard(new JwtService(), db, env).canActivate(
        context("invalid"),
      ),
    ).rejects.toMatchObject({ status: 401 });
  });
});

describe("Resend HTTP provider boundary", () => {
  it("uses configured sender, authorization and idempotency without returning token text", async () => {
    const { EmailService } = await import("../src/email.service");
    const env = parseEnv({
      NODE_ENV: "test",
      WEB_ORIGIN: "http://localhost:3000",
      DATABASE_URL: "postgresql://localhost/test",
      REDIS_URL: "redis://localhost",
      JWT_SECRET: "test-" + "a".repeat(40),
      RESEND_API_KEY: "re_synthetic_test_key",
      EMAIL_FROM: "sender@example.test",
    });
    const original = globalThis.fetch;
    let captured: RequestInit | undefined;
    globalThis.fetch = async (_url, init) => {
      captured = init;
      return new Response(JSON.stringify({ id: "provider-test-id" }), {
        status: 200,
      });
    };
    try {
      const provider = new EmailService(env);
      expect(
        await provider.send({
          to: "recipient@example.test",
          subject: "Test",
          text: "Link",
          key: "invitation-fixture",
        }),
      ).toBe("provider-test-id");
      expect(new Headers(captured?.headers).get("Idempotency-Key")).toBe(
        "invitation-fixture",
      );
      expect(JSON.parse(captured!.body as string)).toEqual({
        from: "TaskFlow <sender@example.test>",
        to: ["recipient@example.test"],
        subject: "Test",
        text: "Link",
      });
      globalThis.fetch = async () =>
        new Response("private-provider-detail", { status: 500 });
      await expect(
        provider.send({
          to: "recipient@example.test",
          subject: "Test",
          text: "Link",
          key: "fail",
        }),
      ).rejects.toThrow("Email provider unavailable");
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe("project request invariants", () => {
  it("rejects unknown ownership fields on update and invalid statuses", async () => {
    const { projectUpdate, projectCreate } = await import(
      "../src/domain-input"
    );
    expect(
      projectUpdate.safeParse({
        version: 1,
        ownerId: "11111111-1111-4111-8111-111111111111",
      }).success,
    ).toBe(false);
    expect(
      projectCreate.safeParse({ name: "Plan", status: "invented" }).success,
    ).toBe(false);
  });
  it("checks partial date ranges and workflow transitions", async () => {
    const { dates, transition, projectTransitions } = await import(
      "../src/domain-input"
    );
    expect(() =>
      dates(new Date("2027-02-01"), new Date("2027-01-01")),
    ).toThrow();
    expect(() =>
      transition(projectTransitions, "PLANNED", "COMPLETED"),
    ).toThrow();
    expect(() =>
      transition(projectTransitions, "COMPLETED", "ACTIVE"),
    ).not.toThrow();
  });
});

it("does not insert create defaults into partial project/milestone updates", async () => {
  const { projectUpdate, milestoneUpdate } = await import(
    "../src/domain-input"
  );
  expect(projectUpdate.parse({ version: 2, name: "Changed" })).toEqual({
    version: 2,
    name: "Changed",
  });
  expect(milestoneUpdate.parse({ version: 2, completed: true })).toEqual({
    version: 2,
    completed: true,
  });
});

describe("canonical task request policy", () => {
  it("keeps partial updates sparse and rejects forged status/completion", async () => {
    const { taskCreate, taskUpdate } = await import("../src/domain-input");
    expect(taskUpdate.parse({ version: 2, title: "Changed" })).toEqual({
      version: 2,
      title: "Changed",
    });
    expect(
      taskCreate.safeParse({ title: "Task", status: "DONE" }).success,
    ).toBe(false);
    expect(
      taskUpdate.safeParse({ version: 1, completedAt: "2027-01-01T00:00:00Z" })
        .success,
    ).toBe(false);
  });
  it("rejects duplicate assignees and invalid ordering anchors", async () => {
    const { taskAssignment, taskOrder } = await import("../src/domain-input");
    const id = "11111111-1111-4111-8111-111111111111";
    expect(
      taskAssignment.safeParse({ version: 1, assigneeIds: [id, id] }).success,
    ).toBe(false);
    expect(
      taskOrder.safeParse({ version: 1, beforeId: id, afterId: id }).success,
    ).toBe(false);
  });
  it("permits moving between every valid task status", async () => {
    const { transition, taskTransitions, taskStatus } = await import(
      "../src/domain-input"
    );
    for (const from of taskStatus.options)
      for (const to of taskStatus.options)
        expect(() => transition(taskTransitions, from, to)).not.toThrow();
    expect(() => transition(taskTransitions, "DONE", "INVALID")).toThrow();
  });
});

it("strictly validates recovery inputs and enforces the shared password policy", async () => {
  const { recoveryRequest, recoveryReset } = await import(
    "../src/recovery.service"
  );
  expect(recoveryRequest.safeParse({ email: "QA@example.test" }).success).toBe(
    true,
  );
  expect(
    recoveryRequest.safeParse({ email: "qa@example.test", userId: "forged" })
      .success,
  ).toBe(false);
  expect(
    recoveryReset.safeParse({ token: "A".repeat(64), password: "short" })
      .success,
  ).toBe(false);
  expect(
    recoveryReset.safeParse({
      token: "A".repeat(64),
      password: "secure-password-12345",
    }).success,
  ).toBe(true);
});

describe("advanced canonical tasks", () => {
  it("validates effort, scoped label inputs and allowlisted ordering", async () => {
    const d = await import("../src/domain-input");
    expect(
      d.taskCreate.safeParse({ title: "Task", estimatedMinutes: -1 }).success,
    ).toBe(false);
    expect(
      d.taskCreate.safeParse({ title: "Task", estimatedMinutes: 45 }).success,
    ).toBe(true);
    expect(
      d.labelDefinition.safeParse({ name: "Urgent", color: "url(evil)" })
        .success,
    ).toBe(false);
    expect(
      d.workflowEdit.safeParse({ version: 1, category: "DONE" }).success,
    ).toBe(false);
    expect(d.taskQuery.safeParse({ sort: "passwordHash" }).success).toBe(false);
  });
  it("rejects removed task hierarchy inputs", async () => {
    const d = await import("../src/domain-input");
    expect(
      d.taskCreate.safeParse({ title: "Task", parentId: null }).success,
    ).toBe(false);
    expect(d.taskQuery.safeParse({ parentId: "root" }).success).toBe(false);
  });
});
describe("Kanban completion retention", () => {
  it("hides completed tasks only after seven full days and keeps reopened tasks visible", async () => {
    const { hiddenFromKanban } = await import("../src/task.service");
    const now = Date.parse("2026-12-07T12:00:00Z");
    const cutoff = now - 7 * 86400000;
    expect(
      hiddenFromKanban(
        { status: "DONE", completedAt: new Date(cutoff + 1) },
        now,
      ),
    ).toBe(false);
    expect(
      hiddenFromKanban({ status: "DONE", completedAt: new Date(cutoff) }, now),
    ).toBe(true);
    expect(
      hiddenFromKanban(
        { status: "DONE", completedAt: new Date(cutoff - 1) },
        now,
      ),
    ).toBe(true);
    expect(hiddenFromKanban({ status: "DONE", completedAt: null }, now)).toBe(
      false,
    );
    expect(
      hiddenFromKanban(
        { status: "TODO", completedAt: new Date(cutoff - 1) },
        now,
      ),
    ).toBe(false);
  });
});
