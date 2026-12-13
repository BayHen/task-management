import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { Queue, Worker } from "bullmq";

async function child(name: string, url: string) {
  const queue = new Queue(name, { connection: { url } });
  const worker = new Worker(name, async () => undefined, {
    connection: { url, maxRetriesPerRequest: null },
    autorun: false,
  });
  const errors: Error[] = [];
  worker.on("error", (error) => errors.push(error));
  let release!: () => void;
  let entered!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const scheduled = new Promise<void>((resolve) => {
    entered = resolve;
  });
  try {
    await queue.upsertJobScheduler(
      "outbox",
      { every: 2000 },
      { name: "outbox" },
    );
    const scheduler = await worker.jobScheduler;
    const upsert = scheduler.upsertJobScheduler.bind(scheduler);
    scheduler.upsertJobScheduler = async <T, R, N extends string>(
      ...args: Parameters<typeof upsert<T, R, N>>
    ) => {
      entered();
      await gate;
      return upsert<T, R, N>(...args);
    };
    const next = worker.getNextJob("shutdown-regression", { block: false });
    await scheduled;
    await worker.close(true);
    release();
    await next;
    assert.ok(
      errors.some((error) => error.message.includes("Connection is closed")),
    );
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
    console.log(
      "PASS: scheduler retry exits after forced worker closure; event loop remains responsive",
    );
  } finally {
    release();
    await worker.close(true);
    await queue.close();
  }
}

async function run() {
  const url = process.env.REDIS_URL;
  assert.ok(url, "Explicit isolated Redis test URL required");
  assert.ok(
    ["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname),
    "Local Redis test service required",
  );
  assert.notEqual(process.env.NODE_ENV, "production");
  const name = process.argv[2];
  if (name) {
    assert.match(name, /^taskflow-shutdown-test-[a-f0-9-]{36}$/);
    await child(name, url);
    return;
  }
  const queueName = `taskflow-shutdown-test-${randomUUID()}`;
  const queue = new Queue(queueName, { connection: { url } });
  try {
    await new Promise<void>((resolve, reject) => {
      const process = spawn(
        globalThis.process.execPath,
        [__filename, queueName],
        {
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true,
        },
      );
      let output = "";
      let timedOut = false;
      process.stdout.on("data", (data: Buffer) => {
        output += data.toString();
      });
      process.stderr.on("data", (data: Buffer) => {
        output += data.toString();
      });
      const timeout = setTimeout(() => {
        timedOut = true;
        process.kill("SIGKILL");
      }, 10000);
      process.once("error", (error) => {
        clearTimeout(timeout);
        reject(error);
      });
      process.once("exit", (code) => {
        clearTimeout(timeout);
        if (timedOut)
          reject(
            new Error(
              "Worker shutdown starved the event loop or failed to exit within 10 seconds",
            ),
          );
        else if (code !== 0 || !output.includes("PASS:"))
          reject(
            new Error(`Worker shutdown regression failed (${code}): ${output}`),
          );
        else {
          console.log(output.trim());
          resolve();
        }
      });
    });
  } finally {
    await queue.obliterate({ force: true });
    await queue.close();
  }
}

void run().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
