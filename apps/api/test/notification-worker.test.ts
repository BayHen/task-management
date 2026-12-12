import "reflect-metadata";
import { afterEach, expect, it, vi } from "vitest";
import { Queue, Worker } from "bullmq";
import { NotificationService } from "../src/notification.service";
import { PrismaService } from "../src/prisma.service";
import { PermissionService } from "../src/permission.service";
import { EmailService } from "../src/email.service";
import { parseEnv } from "../src/config";

vi.mock("bullmq", () => ({
  Queue: vi.fn(
    class {
      client = Promise.resolve({ status: "ready", disconnect: vi.fn() });
      waitUntilReady = vi.fn(async () => undefined);
      on = vi.fn();
      upsertJobScheduler = vi.fn(async () => undefined);
      close = vi.fn(async () => undefined);
    },
  ),
  Worker: vi.fn(
    class {
      client = Promise.resolve({ status: "ready" });
      waitUntilReady = vi.fn(async () => undefined);
      on = vi.fn();
      pause = vi.fn(async () => undefined);
      close = vi.fn(async () => undefined);
    },
  ),
}));
afterEach(() => {
  vi.clearAllMocks();
});

it("does not create connections when shutdown races initial readiness", async () => {
  const service = new NotificationService(
    {} as PrismaService,
    {} as PermissionService,
    {} as EmailService,
    { REDIS_URL: "redis://localhost" } as ReturnType<typeof parseEnv>,
  );
  service.onModuleInit();
  await service.onModuleDestroy();
  expect(Queue).not.toHaveBeenCalled();
  expect(Worker).not.toHaveBeenCalled();
});

it("schedules durable jobs, routes work and closes Redis resources", async () => {
  const service = new NotificationService(
    {} as PrismaService,
    {} as PermissionService,
    {} as EmailService,
    parseEnv({
      WEB_ORIGIN: "http://localhost:3000",
      DATABASE_URL: "postgresql://localhost/taskflow_test",
      REDIS_URL: "rediss://worker:p%40ss@localhost:6380/2",
      JWT_SECRET: "test-secret-with-at-least-32-characters",
    }),
  );
  const deliver = vi.spyOn(service, "deliver").mockResolvedValue();
  const reminders = vi.spyOn(service, "queueReminders").mockResolvedValue();
  await service.onModuleInit();
  await vi.waitFor(async () => expect(await service.workerReady()).toBe(true));
  expect(Queue).toHaveBeenCalledWith("taskflow-notifications", {
    prefix: "bull",
    connection: expect.objectContaining({
      url: "rediss://worker:p%40ss@localhost:6380/2",
      connectTimeout: 1000,
      maxRetriesPerRequest: 1,
    }),
  });
  const queue = vi.mocked(Queue).mock.instances[0]!;
  expect(queue.upsertJobScheduler).toHaveBeenCalledWith(
    "outbox",
    { every: 2000 },
    expect.objectContaining({ name: "outbox" }),
  );
  expect(queue.upsertJobScheduler).toHaveBeenCalledWith(
    "reminders",
    { every: 3600000 },
    expect.objectContaining({ name: "reminders" }),
  );
  const process = vi.mocked(Worker).mock.calls[0]![1];
  if (typeof process !== "function")
    throw new Error("Worker processor required");
  await process({ name: "outbox" } as Parameters<typeof process>[0]);
  await process({ name: "reminders" } as Parameters<typeof process>[0]);
  await process({ name: "zalo", data: { provider: "ZALO" } } as Parameters<
    typeof process
  >[0]);
  expect(deliver).toHaveBeenCalledTimes(2);
  expect(reminders).toHaveBeenCalledOnce();
  reminders.mockRejectedValueOnce(new Error("Database unavailable"));
  await expect(
    process({ name: "reminders" } as Parameters<typeof process>[0]),
  ).rejects.toThrow("Database unavailable");
  await service.onModuleDestroy();
  expect(vi.mocked(Worker).mock.instances[0]!.close).toHaveBeenCalledOnce();
  expect(queue.close).toHaveBeenCalledOnce();
});

it.each(["stg", "prod"] as const)(
  "uses a dedicated %s queue prefix for producer and worker",
  async (target) => {
    const service = new NotificationService(
      {} as PrismaService,
      {} as PermissionService,
      {} as EmailService,
      {
        TASKFLOW_ENV: target,
        REDIS_URL: "redis://localhost",
        SERVICE_ROLE: "worker",
        EMAIL_WORKER_CONCURRENCY: 1,
      } as ReturnType<typeof parseEnv>,
    );
    service.onModuleInit();
    await vi.waitFor(async () =>
      expect(await service.workerReady()).toBe(true),
    );
    expect(Queue).toHaveBeenCalledWith(
      "taskflow-notifications",
      expect.objectContaining({ prefix: `taskflow-${target}` }),
    );
    expect(Worker).toHaveBeenCalledWith(
      "taskflow-notifications",
      expect.any(Function),
      expect.objectContaining({ prefix: `taskflow-${target}` }),
    );
    await service.onModuleDestroy();
  },
);

it("propagates database failure for job retry and releases the local busy guard", async () => {
  const transaction = vi
    .fn()
    .mockRejectedValue(new Error("Database unavailable"));
  const service = new NotificationService(
    { $transaction: transaction } as unknown as PrismaService,
    {} as PermissionService,
    { available: () => false } as EmailService,
    {} as ReturnType<typeof parseEnv>,
  );
  await expect(service.deliver()).rejects.toThrow("Database unavailable");
  await expect(service.deliver()).rejects.toThrow("Database unavailable");
  expect(transaction).toHaveBeenCalledTimes(2);
});

it("keeps the API connected without starting a consumer or scheduler", async () => {
  const service = new NotificationService(
    {} as PrismaService,
    {} as PermissionService,
    {} as EmailService,
    { REDIS_URL: "redis://localhost", SERVICE_ROLE: "api" } as ReturnType<
      typeof parseEnv
    >,
  );
  service.onModuleInit();
  await vi.waitFor(async () => expect(await service.workerReady()).toBe(true));
  expect(Worker).not.toHaveBeenCalled();
  expect(
    vi.mocked(Queue).mock.instances[0]!.upsertJobScheduler,
  ).not.toHaveBeenCalled();
  await service.onModuleDestroy();
  expect(await service.workerReady()).toBe(false);
});
it("drains active database work before force-closing a disconnected worker", async () => {
  const service = new NotificationService(
    {} as PrismaService,
    {} as PermissionService,
    {} as EmailService,
    parseEnv({
      WEB_ORIGIN: "http://localhost:3000",
      DATABASE_URL: "postgresql://localhost/taskflow_test",
      REDIS_URL: "redis://localhost",
      JWT_SECRET: "synthetic-secret-at-least-32-characters",
    }),
  );
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.spyOn(service, "deliver").mockReturnValue(gate);
  service.onModuleInit();
  await vi.waitFor(async () => expect(await service.workerReady()).toBe(true));
  const worker = vi.mocked(Worker).mock.instances[0]!;
  const process = vi.mocked(Worker).mock.calls[0]![1];
  if (typeof process !== "function")
    throw new Error("Worker processor required");
  const active = process({ name: "outbox" } as Parameters<typeof process>[0]);
  const listener = vi
    .mocked(worker.on)
    .mock.calls.find(([name]) => name === "error")?.[1];
  if (typeof listener !== "function")
    throw new Error("Worker error handler required");
  (listener as (error: Error) => void)(new Error("Synthetic disconnect"));
  let finished = false;
  const closing = service.onModuleDestroy().then(() => {
    finished = true;
  });
  await vi.waitFor(() => expect(worker.pause).toHaveBeenCalledWith(true));
  expect(worker.close).not.toHaveBeenCalled();
  expect(finished).toBe(false);
  release();
  await active;
  await closing;
  expect(worker.close).toHaveBeenCalledWith(true);
  expect(finished).toBe(true);
});

it("exposes only supported channels and rejects obsolete preferences before writing", async () => {
  const upsert = vi.fn();
  const service = new NotificationService(
    { notificationPreference: { upsert } } as unknown as PrismaService,
    {} as PermissionService,
    { available: () => true } as EmailService,
    {} as ReturnType<typeof parseEnv>,
  );
  expect(service.providerStatus()).toEqual({ inApp: true, email: true });
  await expect(
    service.setPreference("user", {
      inApp: true,
      email: false,
      zalo: true,
    }),
  ).rejects.toThrow();
  expect(upsert).not.toHaveBeenCalled();
  await service.setPreference("user", { inApp: true, email: false });
  expect(upsert).toHaveBeenCalledWith({
    where: { userId: "user" },
    create: { userId: "user", inApp: true, email: false },
    update: { inApp: true, email: false },
  });
});

it("closes an idle worker without waiting for the BullMQ polling loop", async () => {
  const service = new NotificationService(
    {} as PrismaService,
    {} as PermissionService,
    {} as EmailService,
    { REDIS_URL: "redis://localhost" } as ReturnType<typeof parseEnv>,
  );
  service.onModuleInit();
  await vi.waitFor(async () => expect(await service.workerReady()).toBe(true));
  const worker = vi.mocked(Worker).mock.instances[0]!;
  vi.mocked(worker.close).mockImplementation(async (force) => {
    if (!force) await new Promise<void>(() => {});
  });
  const queue = vi.mocked(Queue).mock.instances[0]!;
  const client = await queue.client;
  vi.mocked(queue.close).mockImplementation(async () => {
    expect(client.disconnect).toHaveBeenCalledOnce();
  });
  await service.onModuleDestroy();
  expect(worker.pause).toHaveBeenCalledWith(true);
  expect(worker.close).toHaveBeenCalledWith(true);
}, 1000);

it("closes the queue even when its Redis readiness has failed", async () => {
  const service = new NotificationService(
    {} as PrismaService,
    {} as PermissionService,
    {} as EmailService,
    { REDIS_URL: "redis://localhost" } as ReturnType<typeof parseEnv>,
  );
  service.onModuleInit();
  await vi.waitFor(async () => expect(await service.workerReady()).toBe(true));
  const queue = vi.mocked(Queue).mock.instances[0]!;
  Object.defineProperty(queue, "client", {
    value: Promise.reject(new Error("Redis unavailable")),
  });
  await service.onModuleDestroy();
  expect(queue.close).toHaveBeenCalledOnce();
});
