import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout } from "node:timers/promises";
import { config } from "dotenv";
import { RedisRateLimitStorage } from "../src/rate-limit.storage";
config({ path: "../../.env", quiet: true });
async function run() {
  if (
    process.env.NODE_ENV === "production" ||
    !new URL(process.env.DATABASE_URL!).pathname.endsWith("_test")
  )
    throw new Error("Dedicated test environment required");
  const namespace = randomUUID();
  const first = new RedisRateLimitStorage(process.env.REDIS_URL!, namespace),
    second = new RedisRateLimitStorage(process.env.REDIS_URL!, namespace);
  const offline = new RedisRateLimitStorage(
    "redis://127.0.0.1:59998/15",
    randomUUID(),
  );
  try {
    for (
      let i = 0;
      i < 100 && (!first.distributedReady || !second.distributedReady);
      i++
    )
      await setTimeout(25);
    assert.ok(first.distributedReady && second.distributedReady);
    const key = randomUUID();
    assert.equal(
      (await first.increment(key, 1000, 2, 1000, "default")).totalHits,
      1,
    );
    assert.equal(
      (await second.increment(key, 1000, 2, 1000, "default")).totalHits,
      2,
    );
    assert.equal(
      (await first.increment(key, 1000, 2, 1000, "default")).isBlocked,
      true,
    );
    assert.equal(
      (await second.increment(key, 1000, 2, 1000, "default")).isBlocked,
      true,
    );
    const isolated = new RedisRateLimitStorage(
      process.env.REDIS_URL!,
      randomUUID(),
    );
    try {
      assert.equal(
        (await isolated.increment(key, 1000, 2, 1000, "default")).isBlocked,
        false,
      );
    } finally {
      await isolated.onApplicationShutdown();
    }
    assert.equal(
      (await offline.increment(key, 1000, 1, 1000, "default")).isBlocked,
      false,
    );
    assert.equal(
      (await offline.increment(key, 1000, 1, 1000, "default")).isBlocked,
      true,
    );
    console.log(
      "PASS: distributed Redis rate-limit across instances, namespace isolation and bounded local outage fallback",
    );
  } finally {
    await Promise.all([
      first.onApplicationShutdown(),
      second.onApplicationShutdown(),
      offline.onApplicationShutdown(),
    ]);
  }
}
void run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
