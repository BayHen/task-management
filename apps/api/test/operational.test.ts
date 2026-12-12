import "reflect-metadata";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Logger } from "@nestjs/common";
import { OperationsService } from "../src/operations.service";
import { NotificationService } from "../src/notification.service";
import { correlationId, requestLog } from "../src/operational";
import { PrismaService } from "../src/prisma.service";
import { AuthController } from "../src/controllers";
import { AuthService } from "../src/auth.service";
import { GoogleIdentityService } from "../src/google-identity.service";
import { Env } from "../src/config";
import { AuthRequest } from "../src/guards";
import type { Response } from "express";

it.each(["stg", "prod"] as const)(
  "uses host-only %s cookies and rejects sibling-environment refresh cookies",
  async (target) => {
    const auth = {
      login: vi.fn().mockResolvedValue({
        refreshToken: "synthetic",
        accessToken: "access",
      }),
      refresh: vi.fn(),
    };
    const controller = new AuthController(
      auth as unknown as AuthService,
      {} as PrismaService,
      {} as GoogleIdentityService,
      { NODE_ENV: "production", TASKFLOW_ENV: target } as Env,
    );
    const response = { cookie: vi.fn() };
    await controller.login({}, response as unknown as Response);
    expect(response.cookie).toHaveBeenCalledWith(
      `__Host-taskflow_${target}_refresh`,
      "synthetic",
      {
        httpOnly: true,
        secure: true,
        sameSite: "strict",
        path: "/",
        maxAge: 7 * 86400000,
      },
    );
    const other = target === "stg" ? "prod" : "stg";
    await expect(
      controller.refresh(
        {
          cookies: { [`__Host-taskflow_${other}_refresh`]: "synthetic" },
        } as unknown as AuthRequest,
        response as unknown as Response,
      ),
    ).rejects.toThrow();
    expect(auth.refresh).not.toHaveBeenCalled();
  },
);
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});
describe("operational boundaries", () => {
  it("accepts bounded request IDs and replaces unsafe headers", () => {
    expect(correlationId("trace-123")).toBe("trace-123");
    for (const value of [
      "bad\r\nheader",
      "x".repeat(81),
      ["duplicate"],
      undefined,
    ])
      expect(correlationId(value)).toMatch(/^[a-f0-9-]{36}$/);
  });
  it("removes private search terms and query strings from structured logs", () => {
    const log = requestLog({
      url: "/api/workspaces/uuid/search?q=private-task",
      query: { q: "private-task" },
      method: "GET",
      headers: {
        authorization: "secret-access-token",
        cookie: "secret-refresh-token",
      },
      body: { password: "secret-password" },
    });
    expect(log.url).toBe("/api/workspaces/uuid/search");
    expect(log).not.toHaveProperty("query");
    expect(JSON.stringify(log)).not.toContain("private-task");
    expect(JSON.stringify(log)).not.toContain("secret-");
  });
  it("retries transient database startup failures, then stops at three attempts", async () => {
    vi.useFakeTimers();
    const db = new PrismaService();
    const connect = vi
      .spyOn(db, "$connect")
      .mockRejectedValueOnce(new Error("offline"))
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(undefined);
    const started = db.onModuleInit();
    await vi.runAllTimersAsync();
    await started;
    expect(connect).toHaveBeenCalledTimes(3);
    connect.mockReset().mockRejectedValue(new Error("offline"));
    const failed = expect(db.onModuleInit()).rejects.toThrow("offline");
    await vi.runAllTimersAsync();
    await failed;
    expect(connect).toHaveBeenCalledTimes(3);
  });
});

it("reports aggregate operations without request data and survives dependency failure", async () => {
  const log = vi
    .spyOn(Logger.prototype, "log")
    .mockImplementation(() => undefined);
  const query = vi
    .fn()
    .mockResolvedValue([{ connections: 3, active: 1, maximum: 100 }]);
  const queueHealth = vi.fn().mockResolvedValue({ ready: true, failed: 2 });
  const service = new OperationsService(
    { $queryRaw: query } as unknown as PrismaService,
    { queueHealth } as unknown as NotificationService,
  );
  service.observe(200, 10);
  service.observe(503, 30);
  await service.report();
  expect(log).toHaveBeenLastCalledWith(
    expect.objectContaining({
      event: "operations",
      requests: 2,
      errors: 1,
      meanLatencyMs: 20,
      database: { connections: 3, active: 1, maximum: 100 },
      queue: { ready: true, failed: 2 },
    }),
  );
  query.mockRejectedValue(new Error("private database URL"));
  queueHealth.mockRejectedValue(new Error("private Redis URL"));
  await service.report();
  expect(log).toHaveBeenLastCalledWith(
    expect.objectContaining({
      requests: 0,
      errors: 0,
      meanLatencyMs: 0,
      database: { ready: false },
      queue: { ready: false },
    }),
  );
  expect(JSON.stringify(log.mock.calls)).not.toContain("private");
  service.onModuleDestroy();
});
